//! The words of a slide lifted into blocks (pptx-into-design-2026-12-11.md, step 1;
//! research §2.1 (2)): each shape with words (`p:sp`) becomes one block, placed where the
//! slide puts it, its paragraphs styled as PowerPoint would style them.
//!
//! - The place: the shape's own `a:xfrm`, or its placeholder's on the layout (by `idx`,
//!   then by type), or on the master (by type); a group's `chOff`/`chExt` carry its
//!   children to the slide.
//! - A paragraph's style, folded in five layers: the master's `txStyles` (a placeholder's
//!   title, body or other) or `presentation.xml`'s `defaultTextStyle`; the master's
//!   placeholder's `lstStyle`; the layout's; the shape's; the paragraph's `a:pPr`/`a:rPr`.
//! - The body: its insets, `anchor`, `wrap`, and `normAutofit`'s `fontScale` and
//!   `lnSpcReduction` as PowerPoint wrote them.
//! - Colours: `srgbClr`, `schemeClr` through the master's `clrMap`, `sysClr`, `prstClr`,
//!   with `lumMod`, `lumOff`, `tint`, `shade` and `alpha`; the shape style's `fontRef`.
//!
//! What a block could not draw as the slide does stays in the slide's picture, its words
//! untouched there: a table, a chart or a SmartArt (`p:graphicFrame`), a turned shape or
//! group, vertical words, what is inside `mc:AlternateContent`, and a shape with a field
//! (a slide number, a date: LibreOffice may write a field's words anew, so emptying them might
//! not take them out of the picture). Each is counted, for the model to be told.

use super::deck::{at, child, children, int, Deck, NS_A, NS_MC, NS_P};
use roxmltree::Node;
use std::collections::{HashMap, HashSet};
use std::ops::Range;

/// EMU in a CSS pixel (96 to the inch).
pub(super) const EMU_PX: f64 = 9525.0;

/// A colour: its red, green and blue, and how opaque it is (1: wholly).
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Color {
    pub rgb: [u8; 3],
    pub alpha: f64,
}

/// What a run of words is drawn with, as the layers said it (the attributes as written).
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct RunProps {
    /// In hundredths of a point.
    pub sz: Option<i64>,
    pub b: Option<bool>,
    pub i: Option<bool>,
    pub u: Option<String>,
    pub baseline: Option<i64>,
    pub color: Option<Color>,
    pub latin: Option<String>,
    pub ea: Option<String>,
}

impl RunProps {
    pub fn bold(&self) -> bool {
        self.b == Some(true)
    }

    pub fn italic(&self) -> bool {
        self.i == Some(true)
    }

    /// The size in points.
    pub fn points(&self) -> f64 {
        self.sz.unwrap_or(1800) as f64 / 100.0
    }
}

/// A space before or after a paragraph, or between its lines.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Spacing {
    /// In thousandths of a percent (100000: the line's own height).
    Percent(i64),
    /// In hundredths of a point.
    Points(i64),
}

/// A paragraph's mark.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Bullet {
    Char(String),
    /// `type` (`arabicPeriod`, `alphaLcParenR`, ...) and the number it starts at.
    Number { kind: String, start: i64 },
}

/// A paragraph's style at one level of the list, as the layers fold it.
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct LevelProps {
    pub algn: Option<String>,
    /// EMU.
    pub mar_l: Option<i64>,
    pub indent: Option<i64>,
    pub line: Option<Spacing>,
    pub before: Option<Spacing>,
    pub after: Option<Spacing>,
    pub bullet: Option<Bullet>,
    pub bullet_color: Option<Color>,
    pub bullet_font: Option<String>,
    pub run: RunProps,
}

/// A shape's body: its insets (EMU), where its words sit, whether they wrap, and how
/// PowerPoint shrank them to fit (thousandths of a percent).
#[derive(Debug, Clone, PartialEq)]
pub(super) struct BodyProps {
    pub insets: [i64; 4],
    pub anchor: String,
    pub wrap: String,
    pub vert: String,
    pub font_scale: i64,
    pub line_reduction: i64,
}

impl Default for BodyProps {
    fn default() -> Self {
        // [left, top, right, bottom]: PowerPoint's own when the body says none.
        Self { insets: [91440, 45720, 91440, 45720], anchor: "t".to_string(), wrap: "square".to_string(), vert: "horz".to_string(), font_scale: 100000, line_reduction: 0 }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(super) enum Run {
    Text(String, RunProps),
    Break,
}

#[derive(Debug, Clone)]
pub(super) struct Paragraph {
    /// From 1.
    pub level: usize,
    pub props: LevelProps,
    pub runs: Vec<Run>,
}

impl Paragraph {
    pub fn has_text(&self) -> bool {
        self.runs.iter().any(|run| matches!(run, Run::Text(text, _) if !text.is_empty()))
    }
}

/// A shape's words, lifted.
#[derive(Debug, Clone)]
pub(super) struct Block {
    /// `s<slide>-<the shape's cNvPr id>`, `-2`, `-3` after it when the slide has the id twice.
    pub id: String,
    /// Left, top, width, height in CSS pixels.
    pub place: [f64; 4],
    pub body: BodyProps,
    pub paragraphs: Vec<Paragraph>,
    /// The colour the shape's style gives its words (`p:style/a:fontRef`).
    pub style_color: Option<Color>,
    /// Its words, a line for each paragraph.
    pub text: String,
}

/// The blocks of one slide.
#[derive(Debug, Clone)]
pub(super) struct SlideBlocks {
    pub number: usize,
    pub blocks: Vec<Block>,
}

/// What stays in the slides' pictures, by kind.
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct LeftInPictures {
    pub tables: usize,
    pub charts: usize,
    pub diagrams: usize,
    pub frames: usize,
    pub pictures: usize,
    pub turned: usize,
    pub vertical: usize,
    pub alternate: usize,
    pub fields: usize,
}

/// The slides lifted: their blocks, the hidden ones left out, what stays in the pictures,
/// and where in each slide's part the lifted words are (to be emptied: `blank.rs`).
#[derive(Debug, Default)]
pub(super) struct Lifted {
    pub slides: Vec<SlideBlocks>,
    pub hidden: Vec<usize>,
    pub left: LeftInPictures,
    pub blanks: Vec<(String, Vec<Range<usize>>)>,
}

/// The slides of `deck` that `wanted` takes (numbers from 1), lifted. A hidden slide is
/// left out and named.
pub(super) fn lift(deck: &Deck<'_>, wanted: impl Fn(usize) -> bool) -> Lifted {
    let mut lifted = Lifted::default();
    let default_style = child(deck.presentation(), NS_P, "defaultTextStyle");
    for slide in deck.slides.iter().filter(|slide| wanted(slide.number)) {
        let Some(root) = deck.root(&slide.part) else { continue };
        if root.attribute("show") == Some("0") {
            lifted.hidden.push(slide.number);
            continue;
        }
        let layout = slide.layout.as_deref().and_then(|part| deck.root(part));
        let master = slide.master.as_deref().and_then(|part| deck.root(part));
        let theme = Theme::of(master, slide.theme.as_deref().and_then(|part| deck.root(part)));
        let mut walker = Walker {
            number: slide.number,
            theme: &theme,
            layout_placeholders: placeholders(tree_of(layout)),
            master_placeholders: placeholders(tree_of(master)),
            styles: master.and_then(|master| child(master, NS_P, "txStyles")),
            default_style,
            blocks: Vec::new(),
            ids: HashSet::new(),
            blanks: Vec::new(),
            left: &mut lifted.left,
        };
        if let Some(tree) = tree_of(Some(root)) {
            walker.walk(tree, Transform::IDENTITY);
        }
        let (blocks, blanks) = (walker.blocks, walker.blanks);
        if !blanks.is_empty() {
            lifted.blanks.push((slide.part.clone(), blanks));
        }
        lifted.slides.push(SlideBlocks { number: slide.number, blocks });
    }
    lifted
}

/// A slide's, a layout's or a master's shapes.
fn tree_of<'a, 'i>(root: Option<Node<'a, 'i>>) -> Option<Node<'a, 'i>> {
    at(root?, &[(NS_P, "cSld"), (NS_P, "spTree")])
}

/// The theme of a master: its colours by name, its fonts, and the master's colour map.
struct Theme {
    colors: HashMap<String, [u8; 3]>,
    fonts: HashMap<&'static str, String>,
    map: HashMap<String, String>,
}

impl Theme {
    fn of(master: Option<Node<'_, '_>>, theme: Option<Node<'_, '_>>) -> Theme {
        let mut colors = HashMap::new();
        let mut fonts = HashMap::new();
        if let Some(theme) = theme {
            if let Some(scheme) = theme.descendants().find(|node| node.has_tag_name((NS_A, "clrScheme"))) {
                for entry in scheme.children().filter(Node::is_element) {
                    let Some(inner) = entry.children().find(Node::is_element) else { continue };
                    let value = match inner.tag_name().name() {
                        "srgbClr" => inner.attribute("val"),
                        "sysClr" => Some(inner.attribute("lastClr").unwrap_or("000000")),
                        _ => None,
                    };
                    if let Some(rgb) = value.and_then(hex_rgb) {
                        colors.insert(entry.tag_name().name().to_string(), rgb);
                    }
                }
            }
            if let Some(scheme) = theme.descendants().find(|node| node.has_tag_name((NS_A, "fontScheme"))) {
                for (kind, key) in [("majorFont", "mj"), ("minorFont", "mn")] {
                    let Some(font) = child(scheme, NS_A, kind) else { continue };
                    for (script, suffix) in [("latin", "lt"), ("ea", "ea")] {
                        let face = child(font, NS_A, script).and_then(|node| node.attribute("typeface")).unwrap_or("");
                        let name: &'static str = match (key, suffix) {
                            ("mj", "lt") => "mj-lt",
                            ("mj", _) => "mj-ea",
                            ("mn", "lt") => "mn-lt",
                            _ => "mn-ea",
                        };
                        fonts.insert(name, face.to_string());
                    }
                }
            }
        }
        let map = master
            .and_then(|master| child(master, NS_P, "clrMap"))
            .map(|node| node.attributes().map(|attr| (attr.name().to_string(), attr.value().to_string())).collect())
            .unwrap_or_default();
        Theme { colors, fonts, map }
    }

    fn scheme(&self, name: &str) -> Option<[u8; 3]> {
        let name = self.map.get(name).map(String::as_str).unwrap_or(name);
        self.colors.get(name).copied()
    }

    /// A typeface as a run names it: `+mj-lt` and the like are the theme's.
    fn font(&self, typeface: &str) -> String {
        match typeface.strip_prefix('+') {
            Some(key) => self.fonts.get(key).cloned().unwrap_or_default(),
            None => typeface.to_string(),
        }
    }
}

fn hex_rgb(value: &str) -> Option<[u8; 3]> {
    let value = value.trim();
    if value.len() != 6 || !value.is_ascii() {
        return None;
    }
    let byte = |at: usize| u8::from_str_radix(&value[at..at + 2], 16).ok();
    Some([byte(0)?, byte(2)?, byte(4)?])
}

/// The colour a colour element (`a:srgbClr`, `a:schemeClr`, ...) says, its modifiers applied.
fn color_in(node: Node<'_, '_>, theme: &Theme) -> Option<Color> {
    let base = match node.tag_name().name() {
        "srgbClr" => node.attribute("val").and_then(hex_rgb),
        "schemeClr" => theme.scheme(node.attribute("val")?),
        "sysClr" => hex_rgb(node.attribute("lastClr").unwrap_or("000000")),
        "prstClr" => Some(match node.attribute("val").unwrap_or("") {
            "white" => [255, 255, 255],
            "red" => [255, 0, 0],
            "blue" => [0, 0, 255],
            "green" => [0, 128, 0],
            _ => [0, 0, 0],
        }),
        _ => None,
    }?;
    let mut rgb = base.map(|value| f64::from(value) / 255.0);
    let mut alpha = 1.0;
    for modifier in node.children().filter(Node::is_element) {
        let value = int(modifier, "val").unwrap_or(0) as f64 / 100000.0;
        match modifier.tag_name().name() {
            name @ ("lumMod" | "lumOff") => {
                let (h, l, s) = rgb_to_hls(rgb);
                let l = if name == "lumMod" { l * value } else { (l + value).min(1.0) };
                rgb = hls_to_rgb(h, l, s);
            }
            "tint" => rgb = rgb.map(|c| c + (1.0 - c) * (1.0 - value)),
            "shade" => rgb = rgb.map(|c| c * value),
            "alpha" => alpha = value,
            _ => {}
        }
    }
    Some(Color { rgb: rgb.map(|c| (c * 255.0).round_ties_even().clamp(0.0, 255.0) as u8), alpha })
}

/// The colour of `parent`'s `a:solidFill`.
fn fill_color(parent: Option<Node<'_, '_>>, theme: &Theme) -> Option<Color> {
    let fill = child(parent?, NS_A, "solidFill")?;
    color_in(fill.children().find(Node::is_element)?, theme)
}

/// Python's `colorsys.rgb_to_hls`.
fn rgb_to_hls([r, g, b]: [f64; 3]) -> (f64, f64, f64) {
    let (max, min) = (r.max(g).max(b), r.min(g).min(b));
    let l = (max + min) / 2.0;
    if max == min {
        return (0.0, l, 0.0);
    }
    let range = max - min;
    let s = if l <= 0.5 { range / (max + min) } else { range / (2.0 - max - min) };
    let (rc, gc, bc) = ((max - r) / range, (max - g) / range, (max - b) / range);
    let h = if r == max {
        bc - gc
    } else if g == max {
        2.0 + rc - bc
    } else {
        4.0 + gc - rc
    };
    ((h / 6.0).rem_euclid(1.0), l, s)
}

/// Python's `colorsys.hls_to_rgb`.
fn hls_to_rgb(h: f64, l: f64, s: f64) -> [f64; 3] {
    if s == 0.0 {
        return [l, l, l];
    }
    let m2 = if l <= 0.5 { l * (1.0 + s) } else { l + s - l * s };
    let m1 = 2.0 * l - m2;
    let v = |hue: f64| {
        let hue = hue.rem_euclid(1.0);
        if hue < 1.0 / 6.0 {
            m1 + (m2 - m1) * hue * 6.0
        } else if hue < 0.5 {
            m2
        } else if hue < 2.0 / 3.0 {
            m1 + (m2 - m1) * (2.0 / 3.0 - hue) * 6.0
        } else {
            m1
        }
    };
    [v(h + 1.0 / 3.0), v(h), v(h - 1.0 / 3.0)]
}

/// `rpr` (an `a:rPr`, `a:defRPr`, `a:endParaRPr`) folded over `into`.
fn run_props(rpr: Option<Node<'_, '_>>, theme: &Theme, into: &RunProps) -> RunProps {
    let mut out = into.clone();
    let Some(rpr) = rpr else { return out };
    let flag = |name: &str| rpr.attribute(name).map(|value| matches!(value, "1" | "true"));
    if let Some(sz) = int(rpr, "sz") {
        out.sz = Some(sz);
    }
    if let Some(b) = flag("b") {
        out.b = Some(b);
    }
    if let Some(i) = flag("i") {
        out.i = Some(i);
    }
    if let Some(u) = rpr.attribute("u") {
        out.u = Some(u.to_string());
    }
    if let Some(baseline) = int(rpr, "baseline") {
        out.baseline = Some(baseline);
    }
    if let Some(color) = fill_color(Some(rpr), theme) {
        out.color = Some(color);
    }
    for (script, slot) in [("latin", &mut out.latin), ("ea", &mut out.ea)] {
        if let Some(face) = child(rpr, NS_A, script).and_then(|node| node.attribute("typeface")).filter(|face| !face.is_empty()) {
            *slot = Some(theme.font(face));
        }
    }
    out
}

/// `level` (an `a:lvlNpPr`, `a:defPPr`, `a:pPr`) folded over `into`.
fn level_props(level: Option<Node<'_, '_>>, theme: &Theme, into: &LevelProps) -> LevelProps {
    let mut out = into.clone();
    let Some(level) = level else { return out };
    if let Some(algn) = level.attribute("algn") {
        out.algn = Some(algn.to_string());
    }
    if let Some(mar_l) = int(level, "marL") {
        out.mar_l = Some(mar_l);
    }
    if let Some(indent) = int(level, "indent") {
        out.indent = Some(indent);
    }
    for (name, slot) in [("lnSpc", &mut out.line), ("spcBef", &mut out.before), ("spcAft", &mut out.after)] {
        let Some(inner) = child(level, NS_A, name).and_then(|node| node.children().find(Node::is_element)) else { continue };
        let value = int(inner, "val").unwrap_or(0);
        *slot = match inner.tag_name().name() {
            "spcPct" => Some(Spacing::Percent(value)),
            "spcPts" => Some(Spacing::Points(value)),
            _ => *slot,
        };
    }
    if child(level, NS_A, "buNone").is_some() {
        out.bullet = None;
    } else if let Some(bullet) = child(level, NS_A, "buChar") {
        out.bullet = Some(Bullet::Char(bullet.attribute("char").unwrap_or("•").to_string()));
    } else if let Some(bullet) = child(level, NS_A, "buAutoNum") {
        out.bullet = Some(Bullet::Number { kind: bullet.attribute("type").unwrap_or("arabicPeriod").to_string(), start: int(bullet, "startAt").unwrap_or(1) });
    }
    if let Some(color) = child(level, NS_A, "buClr").and_then(|node| node.children().find(Node::is_element)).and_then(|node| color_in(node, theme)) {
        out.bullet_color = Some(color);
    }
    if let Some(face) = child(level, NS_A, "buFont").and_then(|node| node.attribute("typeface")).filter(|face| !face.is_empty()) {
        out.bullet_font = Some(theme.font(face));
    }
    if let Some(defaults) = child(level, NS_A, "defRPr") {
        out.run = run_props(Some(defaults), theme, &out.run);
    }
    out
}

/// The nine levels of a list style (`a:lstStyle`, a `p:txStyles` style), folded over `levels`.
fn list_style(list: Option<Node<'_, '_>>, theme: &Theme, levels: &[LevelProps; 9]) -> [LevelProps; 9] {
    let Some(list) = list else { return levels.clone() };
    let defaults = child(list, NS_A, "defPPr");
    std::array::from_fn(|index| {
        let props = level_props(defaults, theme, &levels[index]);
        level_props(child(list, NS_A, &format!("lvl{}pPr", index + 1)), theme, &props)
    })
}

/// A placeholder: its type (`body` when it has an index and no type, `obj` with neither) and index.
type Placeholder = (String, Option<String>);

fn placeholder_of(shape: Node<'_, '_>) -> Option<Placeholder> {
    let ph = at(shape, &[(NS_P, "nvSpPr"), (NS_P, "nvPr"), (NS_P, "ph")])?;
    let idx = ph.attribute("idx");
    let kind = ph.attribute("type").unwrap_or(if idx.is_some() { "body" } else { "obj" });
    Some((kind.to_string(), idx.map(str::to_string)))
}

fn placeholders<'a, 'i>(tree: Option<Node<'a, 'i>>) -> Vec<(Placeholder, Node<'a, 'i>)> {
    let Some(tree) = tree else { return Vec::new() };
    tree.descendants().filter(|node| node.has_tag_name((NS_P, "sp"))).filter_map(|shape| Some((placeholder_of(shape)?, shape))).collect()
}

/// The placeholder of a layout or a master a slide's placeholder takes after: by index
/// (`by_index`), then by its type, then by its type's family.
fn matching<'a, 'i>(placeholder: &Placeholder, candidates: &[(Placeholder, Node<'a, 'i>)], by_index: bool) -> Option<Node<'a, 'i>> {
    let (kind, idx) = placeholder;
    if by_index {
        if let Some(idx) = idx {
            if let Some((_, shape)) = candidates.iter().find(|((_, other), _)| other.as_ref() == Some(idx)) {
                return Some(*shape);
            }
        }
    }
    if let Some((_, shape)) = candidates.iter().find(|((other, _), _)| other == kind) {
        return Some(*shape);
    }
    let family = |kind: &str| match kind {
        "ctrTitle" => "title".to_string(),
        "subTitle" | "obj" => "body".to_string(),
        other => other.to_string(),
    };
    candidates.iter().find(|((other, _), _)| family(other) == family(kind)).map(|(_, shape)| *shape)
}

/// A shape's place (EMU) and turn (60000ths of a degree).
#[derive(Debug, Clone, Copy)]
struct Xfrm {
    x: f64,
    y: f64,
    cx: f64,
    cy: f64,
    rot: i64,
}

fn xfrm_of(shape: Node<'_, '_>) -> Option<Xfrm> {
    let node = at(shape, &[(NS_P, "spPr"), (NS_A, "xfrm")])?;
    let (off, ext) = (child(node, NS_A, "off")?, child(node, NS_A, "ext")?);
    Some(Xfrm { x: int(off, "x")? as f64, y: int(off, "y")? as f64, cx: int(ext, "cx")? as f64, cy: int(ext, "cy")? as f64, rot: int(node, "rot").unwrap_or(0) })
}

/// A group's children carried to the slide: `slide = t + s * child`, on each axis.
#[derive(Debug, Clone, Copy)]
struct Transform {
    tx: f64,
    ty: f64,
    sx: f64,
    sy: f64,
}

impl Transform {
    const IDENTITY: Transform = Transform { tx: 0.0, ty: 0.0, sx: 1.0, sy: 1.0 };
}

struct Walker<'w, 'a, 'i> {
    number: usize,
    theme: &'w Theme,
    layout_placeholders: Vec<(Placeholder, Node<'a, 'i>)>,
    master_placeholders: Vec<(Placeholder, Node<'a, 'i>)>,
    styles: Option<Node<'a, 'i>>,
    default_style: Option<Node<'a, 'i>>,
    blocks: Vec<Block>,
    ids: HashSet<String>,
    blanks: Vec<Range<usize>>,
    left: &'w mut LeftInPictures,
}

/// Whether anything under `node` has words.
fn has_words(node: Node<'_, '_>) -> bool {
    node.descendants().any(|node| node.has_tag_name((NS_A, "t")) && node.text().is_some_and(|text| !text.trim().is_empty()))
}

impl<'a, 'i> Walker<'_, 'a, 'i> {
    fn walk(&mut self, tree: Node<'a, 'i>, transform: Transform) {
        for node in tree.children().filter(Node::is_element) {
            let ns = node.tag_name().namespace();
            match (ns, node.tag_name().name()) {
                (Some(NS_P), "grpSp") => self.group(node, transform),
                (Some(NS_P), "sp") => self.shape(node, transform),
                (Some(NS_P), "pic") => self.left.pictures += 1,
                (Some(NS_P), "graphicFrame") => {
                    let uri = node.descendants().find(|node| node.has_tag_name((NS_A, "graphicData"))).and_then(|data| data.attribute("uri")).unwrap_or("");
                    match uri.rsplit('/').next().unwrap_or("") {
                        "table" => self.left.tables += 1,
                        "chart" => self.left.charts += 1,
                        "diagram" => self.left.diagrams += 1,
                        _ => self.left.frames += 1,
                    }
                }
                (Some(NS_MC), "AlternateContent") if has_words(node) => self.left.alternate += 1,
                _ => {}
            }
        }
    }

    fn group(&mut self, group: Node<'a, 'i>, transform: Transform) {
        let Some(xfrm) = at(group, &[(NS_P, "grpSpPr"), (NS_A, "xfrm")]) else {
            return self.walk(group, transform);
        };
        if int(xfrm, "rot").unwrap_or(0) != 0 {
            if has_words(group) {
                self.left.turned += 1;
            }
            return;
        }
        let point = |name: &str, x: &str, y: &str| child(xfrm, NS_A, name).map(|node| (int(node, x).unwrap_or(0) as f64, int(node, y).unwrap_or(0) as f64));
        let (Some((gx, gy)), Some((gcx, gcy))) = (point("off", "x", "y"), point("ext", "cx", "cy")) else {
            return self.walk(group, transform);
        };
        let (cx0, cy0) = point("chOff", "x", "y").unwrap_or((gx, gy));
        let (ccx, ccy) = point("chExt", "cx", "cy").unwrap_or((gcx, gcy));
        let (kx, ky) = (gcx / ccx.max(1.0), gcy / ccy.max(1.0));
        let Transform { tx, ty, sx, sy } = transform;
        // A child's x in the group is gx + (x - cx0) * kx; then the parent's transform.
        let inner = Transform { tx: tx + sx * (gx - cx0 * kx), ty: ty + sy * (gy - cy0 * ky), sx: sx * kx, sy: sy * ky };
        self.walk(group, inner);
    }

    fn shape(&mut self, shape: Node<'a, 'i>, transform: Transform) {
        let Some(body) = child(shape, NS_P, "txBody") else { return };
        let paragraphs: Vec<Node<'a, 'i>> = children(body, NS_A, "p").collect();
        let text = paragraphs
            .iter()
            .map(|para| para.descendants().filter(|node| node.has_tag_name((NS_A, "t"))).filter_map(|node| node.text()).collect::<String>())
            .collect::<Vec<_>>()
            .join("\n");
        if text.trim().is_empty() {
            return;
        }
        if body.descendants().any(|node| node.has_tag_name((NS_A, "fld"))) {
            self.left.fields += 1;
            return;
        }
        let placeholder = placeholder_of(shape);
        let layout_shape = placeholder.as_ref().and_then(|ph| matching(ph, &self.layout_placeholders, true));
        let master_shape = placeholder.as_ref().and_then(|ph| matching(ph, &self.master_placeholders, false));
        let Some(xfrm) = xfrm_of(shape).or_else(|| layout_shape.and_then(xfrm_of)).or_else(|| master_shape.and_then(xfrm_of)) else {
            return;
        };
        if xfrm.rot % 21_600_000 != 0 {
            self.left.turned += 1;
            return;
        }
        // The body: master, layout, then the shape's own.
        let mut props = BodyProps::default();
        for source in [master_shape, layout_shape, Some(shape)].into_iter().flatten() {
            let Some(body_pr) = at(source, &[(NS_P, "txBody"), (NS_A, "bodyPr")]) else { continue };
            for (index, name) in ["lIns", "tIns", "rIns", "bIns"].iter().enumerate() {
                if let Some(value) = int(body_pr, name) {
                    props.insets[index] = value;
                }
            }
            for (name, slot) in [("anchor", &mut props.anchor), ("wrap", &mut props.wrap), ("vert", &mut props.vert)] {
                if let Some(value) = body_pr.attribute(name) {
                    *slot = value.to_string();
                }
            }
            if let Some(fit) = child(body_pr, NS_A, "normAutofit") {
                props.font_scale = int(fit, "fontScale").unwrap_or(100000);
                props.line_reduction = int(fit, "lnSpcReduction").unwrap_or(0);
            } else if source == shape && (child(body_pr, NS_A, "noAutofit").is_some() || child(body_pr, NS_A, "spAutoFit").is_some()) {
                props.font_scale = 100000;
                props.line_reduction = 0;
            }
        }
        if props.vert != "horz" {
            self.left.vertical += 1;
            return;
        }
        // The levels: the base, then the master's placeholder, the layout's, the shape's.
        let base = match placeholder.as_ref().map(|(kind, _)| kind.as_str()) {
            Some("title" | "ctrTitle") => self.styles.and_then(|styles| child(styles, NS_P, "titleStyle")),
            Some("dt" | "ftr" | "sldNum" | "hdr") => self.styles.and_then(|styles| child(styles, NS_P, "otherStyle")),
            Some(_) => self.styles.and_then(|styles| child(styles, NS_P, "bodyStyle")),
            None => self.default_style,
        };
        let theme = self.theme;
        let mut levels = list_style(base, theme, &Default::default());
        for source in [master_shape, layout_shape, Some(shape)].into_iter().flatten() {
            levels = list_style(at(source, &[(NS_P, "txBody"), (NS_A, "lstStyle")]), theme, &levels);
        }
        let style_color = at(shape, &[(NS_P, "style"), (NS_A, "fontRef")]).and_then(|font| font.children().find(Node::is_element)).and_then(|node| color_in(node, theme));
        let Transform { tx, ty, sx, sy } = transform;
        let place = [(tx + sx * xfrm.x) / EMU_PX, (ty + sy * xfrm.y) / EMU_PX, sx * xfrm.cx / EMU_PX, sy * xfrm.cy / EMU_PX];
        let raw_id = at(shape, &[(NS_P, "nvSpPr"), (NS_P, "cNvPr")]).and_then(|node| node.attribute("id")).unwrap_or("0");
        // Only what an id may hold in an attribute and a selector.
        let raw_id: String = raw_id.chars().filter(char::is_ascii_alphanumeric).take(16).collect();
        let mut id = format!("s{}-{raw_id}", self.number);
        let mut again = 2;
        while self.ids.contains(&id) {
            id = format!("s{}-{raw_id}-{again}", self.number);
            again += 1;
        }
        self.ids.insert(id.clone());
        let mut lifted = Vec::new();
        for para in paragraphs {
            let ppr = child(para, NS_A, "pPr");
            let level = ppr.and_then(|ppr| int(ppr, "lvl")).map_or(1, |lvl| (lvl + 1).clamp(1, 9) as usize);
            let props = level_props(ppr, theme, &levels[level - 1]);
            let mut runs = Vec::new();
            for node in para.children().filter(Node::is_element) {
                match node.tag_name().name() {
                    "r" => {
                        let rp = run_props(child(node, NS_A, "rPr"), theme, &props.run);
                        let t = child(node, NS_A, "t");
                        runs.push(Run::Text(t.and_then(|t| t.text()).unwrap_or("").to_string(), rp));
                        if let Some(range) = t.and_then(inner_range) {
                            self.blanks.push(range);
                        }
                    }
                    "br" => runs.push(Run::Break),
                    _ => {}
                }
            }
            lifted.push(Paragraph { level, props, runs });
        }
        self.blocks.push(Block { id, place, body: props, paragraphs: lifted, style_color, text });
    }
}

/// Where the words of an `a:t` lie in its part's text: between the end of its start tag
/// and the start of its end tag. None for one written empty (`<a:t/>`).
fn inner_range(t: Node<'_, '_>) -> Option<Range<usize>> {
    let range = t.range();
    let raw = t.document().input_text().get(range.clone())?;
    if raw.ends_with("/>") {
        return None;
    }
    let mut quote = None;
    let mut start_end = None;
    for (at, byte) in raw.bytes().enumerate() {
        match (quote, byte) {
            (Some(open), _) if byte == open => quote = None,
            (Some(_), _) => {}
            (None, b'"' | b'\'') => quote = Some(byte),
            (None, b'>') => {
                start_end = Some(at + 1);
                break;
            }
            _ => {}
        }
    }
    let (start, end) = (start_end?, raw.rfind("</")?);
    (start < end).then(|| range.start + start..range.start + end)
}
