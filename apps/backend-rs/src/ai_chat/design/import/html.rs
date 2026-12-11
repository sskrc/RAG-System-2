//! The design's page written from the lifted blocks (pptx-into-design-2026-12-11.md, step 1):
//! a sheet (`data-design-page`) for each slide, its picture behind, each block a box placed
//! on it whose words can be typed over.
//!
//! The page is kept small: only a block's place is written on it (`style`); everything
//! else is a class the whole deck shares (`.b<n>` a block, `.p<n>` a paragraph, `.r<n>` a
//! run), and each list of fonts a variable of `:root`, a Japanese font always at its end.
//! A paragraph is one line of the page, so the model reads and mends it by lines.
//! A paragraph's mark is the paragraph's class's `::before` (an automatic number a CSS
//! counter), never a word of the paragraph: a paragraph the model adds in the same class has
//! its mark, and the export leaves marks in the slide's picture as it does any `::before`.
//!
//! Nothing of the deck goes into the page but words, escaped, and numbers: a colour is six
//! hex digits, a font's name loses every character that could end a CSS string or rule.
//! A link's address is not carried (its words are).

use super::text::{Block, Bullet, Color, Paragraph, Run, RunProps, SlideBlocks, Spacing, EMU_PX};
use std::collections::HashMap;
use std::fmt::Write;

/// Where a slide's picture is named before it is a file of the conversation: the harness
/// puts each picture's id in its place (`ai_harness::with_slide_pictures`).
pub(super) fn picture_marker(slide: usize) -> String {
    format!("chat:{{{{bg:{slide}}}}}")
}

const JAPANESE_SANS: &str = "'Hiragino Sans','Noto Sans JP','Yu Gothic UI',sans-serif";

/// Rules shared by the deck, named in the order they were first asked for.
#[derive(Default)]
struct Classes {
    prefix: &'static str,
    by_rule: HashMap<(String, String), String>,
    order: Vec<(String, String)>,
}

impl Classes {
    fn new(prefix: &'static str) -> Self {
        Self { prefix, ..Default::default() }
    }

    /// The class of `css` (and of `before`, its `::before`): none for nothing.
    fn of(&mut self, css: String, before: String) -> Option<String> {
        if css.is_empty() && before.is_empty() {
            return None;
        }
        let key = (css, before);
        if let Some(name) = self.by_rule.get(&key) {
            return Some(name.clone());
        }
        let name = format!("{}{}", self.prefix, self.order.len() + 1);
        self.by_rule.insert(key.clone(), name.clone());
        self.order.push(key);
        Some(name)
    }

    fn rules(&self, selector: &str, out: &mut String) {
        for key in &self.order {
            let name = &self.by_rule[key];
            if !key.0.is_empty() {
                let _ = writeln!(out, "{selector}.{name}{{{}}}", key.0);
            }
            if !key.1.is_empty() {
                let _ = writeln!(out, "{selector}.{name}::before{{{}}}", key.1);
            }
        }
    }
}

/// Each list of fonts the deck uses, a variable of `:root`.
#[derive(Default)]
struct Fonts {
    by_stack: HashMap<String, String>,
    order: Vec<String>,
}

/// A font's name as it may stand in a CSS string: nothing that ends the string or the rule.
fn font_name(name: &str) -> String {
    name.chars().filter(|ch| !matches!(ch, '\'' | '"' | ';' | '{' | '}' | '<' | '>' | '\\') && !ch.is_control()).take(64).collect::<String>().trim().to_string()
}

impl Fonts {
    fn of(&mut self, run: &RunProps) -> String {
        let mut names: Vec<String> = Vec::new();
        for name in [&run.latin, &run.ea].into_iter().flatten().map(|name| font_name(name)) {
            if !name.is_empty() && !names.contains(&name) {
                names.push(name);
            }
        }
        let mut stack: String = names.iter().map(|name| format!("'{name}',")).collect();
        stack.push_str(JAPANESE_SANS);
        let count = self.by_stack.len();
        let variable = self.by_stack.entry(stack.clone()).or_insert_with(|| {
            self.order.push(stack);
            format!("--f{}", count + 1)
        });
        format!("var({variable})")
    }

    fn root(&self) -> String {
        self.order.iter().map(|stack| format!("{}:{stack};", self.by_stack[stack])).collect()
    }
}

/// A length in CSS pixels, to a tenth.
fn px(value: f64) -> String {
    let text = format!("{value:.1}");
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

fn size_px(run: &RunProps, scale: f64) -> f64 {
    run.points() * 96.0 / 72.0 * scale
}

fn color_css(color: &Color) -> String {
    let [r, g, b] = color.rgb;
    if color.alpha >= 0.995 {
        format!("#{r:02x}{g:02x}{b:02x}")
    } else {
        let alpha = format!("{:.3}", color.alpha.clamp(0.0, 1.0));
        format!("rgba({r},{g},{b},{})", alpha.trim_end_matches('0').trim_end_matches('.'))
    }
}

/// The CSS of `run` where it differs from `parent`.
fn run_css(run: &RunProps, scale: f64, parent: &RunProps, fonts: &mut Fonts) -> String {
    let mut out = Vec::new();
    let size = size_px(run, scale);
    if (size - size_px(parent, scale)).abs() > 0.05 {
        out.push(format!("font-size:{}px", px(size)));
    }
    if run.bold() != parent.bold() {
        out.push(format!("font-weight:{}", if run.bold() { 700 } else { 400 }));
    }
    if run.italic() != parent.italic() {
        out.push(format!("font-style:{}", if run.italic() { "italic" } else { "normal" }));
    }
    if run.u.as_deref().is_some_and(|u| u != "none") && run.u != parent.u {
        out.push("text-decoration:underline".to_string());
    }
    if let Some(color) = &run.color {
        if run.color != parent.color {
            out.push(format!("color:{}", color_css(color)));
        }
    }
    let family = fonts.of(run);
    if family != fonts.of(parent) {
        out.push(format!("font-family:{family}"));
    }
    if let Some(baseline) = run.baseline.filter(|baseline| *baseline != 0) {
        out.push(format!("vertical-align:{};font-size:{}px", if baseline > 0 { "super" } else { "sub" }, px(size * 0.7)));
    }
    out.join(";")
}

/// `run` with the shape style's colour when the layers gave it none.
fn styled(run: &RunProps, block: &Block) -> RunProps {
    let mut run = run.clone();
    if run.color.is_none() {
        run.color = block.style_color;
    }
    run
}

/// The run most of the block's words are in: what the block itself carries.
fn common_run(block: &Block) -> RunProps {
    let mut weights: Vec<(RunProps, usize)> = Vec::new();
    for para in &block.paragraphs {
        for run in &para.runs {
            let Run::Text(text, props) = run else { continue };
            if text.is_empty() {
                continue;
            }
            let props = styled(props, block);
            let same = |other: &RunProps| other.sz == props.sz && other.b == props.b && other.i == props.i && other.color == props.color && other.latin == props.latin && other.ea == props.ea;
            match weights.iter_mut().find(|(other, _)| same(other)) {
                Some((_, weight)) => *weight += text.chars().count(),
                None => weights.push((props, text.chars().count())),
            }
        }
    }
    // The first of the heaviest.
    let mut best: Option<(RunProps, usize)> = None;
    for (props, weight) in weights {
        if best.as_ref().is_none_or(|(_, most)| weight > *most) {
            best = Some((props, weight));
        }
    }
    match best {
        Some((props, _)) => props,
        None => block.paragraphs.first().map(|para| para.props.run.clone()).unwrap_or_default(),
    }
}

/// HTML's escape of words.
fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            ch if ch.is_control() && ch != '\t' => {}
            ch => out.push(ch),
        }
    }
    out
}

/// A CSS string of `text`: every character written as its code, so nothing ends the string.
fn css_string(text: &str) -> String {
    let mut out = String::from("\"");
    for ch in text.chars().filter(|ch| !ch.is_control()) {
        let _ = write!(out, "\\{:x} ", ch as u32);
    }
    out.push('"');
    out
}

/// A symbol font's mark as the Unicode character it draws (the fonts are not on every
/// device; the marks PowerPoint's own lists use).
fn mark_of(char: &str, font: Option<&str>) -> String {
    let font = font.unwrap_or("").to_ascii_lowercase();
    if font.starts_with("wingdings") {
        return match char {
            "§" | "n" => "■",
            "l" => "●",
            "Ø" => "➢",
            "ü" => "✓",
            "q" => "❑",
            "v" => "❖",
            "Ÿ" => "•",
            other => other,
        }
        .to_string();
    }
    if font == "symbol" && char == "·" {
        return "•".to_string();
    }
    char.to_string()
}

/// The counter style and the words round an automatic number (`buAutoNum`'s type).
fn number_format(kind: &str) -> (&'static str, &'static str, &'static str) {
    let style = if kind.starts_with("alphaLc") {
        "lower-alpha"
    } else if kind.starts_with("alphaUc") {
        "upper-alpha"
    } else if kind.starts_with("romanLc") {
        "lower-roman"
    } else if kind.starts_with("romanUc") {
        "upper-roman"
    } else {
        "decimal"
    };
    if kind.ends_with("ParenBoth") {
        (style, "(", ")")
    } else if kind.ends_with("ParenR") {
        (style, "", ")")
    } else if kind.ends_with("Plain") {
        (style, "", "")
    } else {
        (style, "", ".")
    }
}

struct Writer {
    blocks: Classes,
    paragraphs: Classes,
    runs: Classes,
    fonts: Fonts,
}

impl Writer {
    fn block(&mut self, block: &Block, out: &mut String) {
        let body = &block.body;
        let scale = body.font_scale as f64 / 100000.0;
        let reduce = body.line_reduction as f64 / 100000.0;
        let base = common_run(block);
        let [left, top, right, bottom] = body.insets.map(|inset| px(inset as f64 / EMU_PX));
        let mut css = vec![format!("padding:{top}px {right}px {bottom}px {left}px")];
        match body.anchor.as_str() {
            "ctr" => css.push("justify-content:center".to_string()),
            "b" => css.push("justify-content:flex-end".to_string()),
            _ => {}
        }
        if body.wrap == "none" {
            css.push("white-space:nowrap".to_string());
        }
        css.push(format!("font-size:{}px", px(size_px(&base, scale))));
        css.push(format!("font-family:{}", self.fonts.of(&base)));
        if let Some(color) = &base.color {
            css.push(format!("color:{}", color_css(color)));
        }
        if base.bold() {
            css.push("font-weight:700".to_string());
        }
        if base.italic() {
            css.push("font-style:italic".to_string());
        }
        let class = self.blocks.of(css.join(";"), String::new()).unwrap_or_default();
        let [x, y, w, h] = block.place;
        let _ = writeln!(out, "<div class=\"t {class}\" data-design-id=\"{}\" style=\"left:{}px;top:{}px;width:{}px;height:{}px\">", block.id, px(x), px(y), px(w), px(h));
        // The levels whose numbering has begun in this block.
        let mut numbered = [false; 9];
        for para in &block.paragraphs {
            self.paragraph(block, para, &base, scale, reduce, &mut numbered, out);
        }
        out.push_str("</div>\n");
    }

    #[allow(clippy::too_many_arguments)]
    fn paragraph(&mut self, block: &Block, para: &Paragraph, base: &RunProps, scale: f64, reduce: f64, numbered: &mut [bool; 9], out: &mut String) {
        let props = &para.props;
        let own_run = styled(&props.run, block);
        let mut css = Vec::new();
        match props.algn.as_deref().unwrap_or("l") {
            "ctr" => css.push("text-align:center".to_string()),
            "r" => css.push("text-align:right".to_string()),
            "just" | "dist" => css.push("text-align:justify".to_string()),
            _ => {}
        }
        let (mar_l, indent) = (props.mar_l.unwrap_or(0), props.indent.unwrap_or(0));
        if mar_l != 0 {
            css.push(format!("padding-left:{}px", px(mar_l as f64 / EMU_PX)));
        }
        if indent != 0 {
            css.push(format!("text-indent:{}px", px(indent as f64 / EMU_PX)));
        }
        let font_px = size_px(&own_run, scale);
        let line = match props.line {
            Some(Spacing::Points(points)) => {
                css.push(format!("line-height:{}px", px(points as f64 / 100.0 * 96.0 / 72.0)));
                None
            }
            Some(Spacing::Percent(percent)) => Some(1.2 * percent as f64 / 100000.0),
            None => Some(1.2),
        };
        if let Some(line) = line.map(|line| line * (1.0 - reduce)) {
            if (line - 1.2).abs() > 0.005 {
                let text = format!("{line:.3}");
                css.push(format!("line-height:{}", text.trim_end_matches('0').trim_end_matches('.')));
            }
        }
        for (spacing, name) in [(props.before, "margin-top"), (props.after, "margin-bottom")] {
            let amount = match spacing {
                Some(Spacing::Percent(percent)) => font_px * percent as f64 / 100000.0,
                Some(Spacing::Points(points)) => points as f64 / 100.0 * 96.0 / 72.0,
                None => continue,
            } * (1.0 - reduce);
            if amount > 0.05 {
                css.push(format!("{name}:{}px", px(amount)));
            }
        }
        // The paragraph's own run style, against the block's: its runs' when they all agree.
        let texts: Vec<RunProps> = para.runs.iter().filter_map(|run| if let Run::Text(text, props) = run { (!text.is_empty()).then(|| styled(props, block)) } else { None }).collect();
        let own_base = match texts.first() {
            Some(first) if texts.iter().all(|run| run_css(run, scale, first, &mut self.fonts).is_empty()) => first.clone(),
            _ => own_run.clone(),
        };
        let own = run_css(&own_base, scale, base, &mut self.fonts);
        if !own.is_empty() {
            css.push(own);
        }
        // The mark, for a paragraph with words.
        let mut before = String::new();
        if let (Some(bullet), true) = (&props.bullet, para.has_text()) {
            let counter = format!("n{}", para.level);
            let content = match bullet {
                Bullet::Char(char) => css_string(&mark_of(char, props.bullet_font.as_deref())),
                Bullet::Number { kind, start } => {
                    let (style, open, close) = number_format(kind);
                    // The first numbered paragraph of its level in the block starts the count.
                    if !std::mem::replace(&mut numbered[para.level - 1], true) {
                        css.push(format!("counter-reset:{counter} {}", start - 1));
                    }
                    css.push(format!("counter-increment:{counter}"));
                    format!("{}counter({counter},{style}){}", if open.is_empty() { String::new() } else { format!("{} ", css_string(open)) }, if close.is_empty() { String::new() } else { format!(" {}", css_string(close)) })
                }
            };
            // PowerPoint hangs the mark: it sits at marL+indent, the words at marL.
            let width = if indent < 0 { format!("width:{}px;", px(-indent as f64 / EMU_PX)) } else { String::new() };
            let face = match props.bullet_font.as_deref().map(font_name).filter(|name| !name.is_empty() && !name.to_ascii_lowercase().starts_with("wingdings") && !name.eq_ignore_ascii_case("symbol")) {
                Some(name) => format!("'{name}',Arial,sans-serif"),
                None => "Arial,sans-serif".to_string(),
            };
            let color = props.bullet_color.as_ref().map(|color| format!(";color:{}", color_css(color))).unwrap_or_default();
            before = format!("content:{content};display:inline-block;{width}min-width:.6em;text-indent:0;font-family:{face}{color}");
        }
        let class = self.paragraphs.of(css.join(";"), before);
        let mut inner = String::new();
        for run in &para.runs {
            match run {
                Run::Break => inner.push_str("<br>"),
                Run::Text(text, _) if text.is_empty() => {}
                Run::Text(text, props) => {
                    let props = styled(props, block);
                    let css = run_css(&props, scale, &own_base, &mut self.fonts);
                    match self.runs.of(css, String::new()) {
                        Some(class) => {
                            let _ = write!(inner, "<span class=\"{class}\">{}</span>", escape(text));
                        }
                        None => inner.push_str(&escape(text)),
                    }
                }
            }
        }
        if inner.is_empty() {
            inner.push_str("<br>");
        }
        match class {
            Some(class) => {
                let _ = writeln!(out, "<p class=\"{class}\">{inner}</p>");
            }
            None => {
                let _ = writeln!(out, "<p>{inner}</p>");
            }
        }
    }
}

/// The page of `slides` (`width` × `height` CSS pixels each), its pictures named by
/// [`picture_marker`].
pub(super) fn page(title: &str, width: f64, height: f64, slides: &[SlideBlocks]) -> String {
    let mut writer = Writer { blocks: Classes::new("b"), paragraphs: Classes::new("p"), runs: Classes::new("r"), fonts: Fonts::default() };
    let mut body = String::new();
    for slide in slides {
        let _ = writeln!(body, "<section data-design-page data-design-id=\"s{}\" class=\"slide\" style=\"width:{}px;height:{}px\">", slide.number, px(width), px(height));
        let _ = writeln!(body, "<img class=\"bg\" src=\"{}\" alt=\"\">", picture_marker(slide.number));
        for block in &slide.blocks {
            writer.block(block, &mut body);
        }
        body.push_str("</section>\n");
    }
    let mut head = String::new();
    let _ = writeln!(head, "<!doctype html>\n<html lang=\"ja\"><head><meta charset=\"utf-8\"><title>{}</title>\n<style>", escape(title));
    let _ = writeln!(head, ":root{{--desk:#d1d5db;{}}}", writer.fonts.root());
    head.push_str("html,body{margin:0;background:var(--desk)}\n");
    head.push_str("body{display:flex;flex-direction:column;align-items:center;gap:24px;padding:24px 0}\n");
    head.push_str(".slide{position:relative;flex:none;overflow:hidden;background:#fff}\n");
    head.push_str(".slide>img.bg{position:absolute;inset:0;width:100%;height:100%;display:block}\n");
    head.push_str(".t{position:absolute;box-sizing:border-box;display:flex;flex-direction:column;overflow-wrap:break-word;line-height:1.2}\n");
    head.push_str(".t p{margin:0}\n");
    writer.blocks.rules(".t", &mut head);
    writer.paragraphs.rules(".t p", &mut head);
    writer.runs.rules(".t span", &mut head);
    let _ = writeln!(head, "@page{{size:{}px {}px;margin:0}}", px(width), px(height));
    head.push_str("@media print{body{padding:0;gap:0;background:none}.slide{break-after:page;print-color-adjust:exact;-webkit-print-color-adjust:exact}}\n");
    head.push_str("</style></head><body>\n");
    head + &body + "</body></html>\n"
}
