//! A deck opened (pptx-into-design-2026-12-11.md, step 1): the parts a slide's words are
//! read from, each read out of the zip within a limit and parsed only when it nests shallow
//! enough, and the way from a slide to its layout, its master and its theme.
//!
//! The order of the slides is `presentation.xml`'s list (`sldIdLst`), never the parts'
//! names (`slide10.xml` sorts before `slide2.xml`). A relationship's target is resolved
//! whether it is written relative to its part (`slides/slide1.xml`) or from the package's
//! root (`/ppt/slides/slide1.xml`: research §2.1 met both); an external one is no part.

use crate::common::xml_depth::{nesting_within, MAX_XML_NESTING};
use roxmltree::{Document, Node};
use std::collections::HashMap;
use std::io::{Read, Seek};

/// The most of one part and of all the parts read together that is decompressed: the
/// numbers of the words of a document (`document_text`, SR-30).
pub(super) const PART_MAX_BYTES: u64 = 32 * 1024 * 1024;
pub(super) const TOTAL_MAX_BYTES: u64 = 64 * 1024 * 1024;

pub(super) const NS_A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
pub(super) const NS_P: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";
pub(super) const NS_R: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
pub(super) const NS_MC: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const NS_PACKAGE_RELS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";

/// A slide of the deck, in the deck's order, and the parts it is drawn over.
#[derive(Debug, Clone)]
pub(super) struct SlideRef {
    /// From 1, in `sldIdLst`'s order: the number the user sees, and the page of the PDF.
    pub number: usize,
    pub part: String,
    pub layout: Option<String>,
    pub master: Option<String>,
    pub theme: Option<String>,
}

/// The deck's parts as text, read once: the documents parsed from them borrow it.
pub(super) struct DeckParts {
    /// The slide's size, in EMU.
    pub width: i64,
    pub height: i64,
    /// Every slide of the deck, in its order.
    pub slides: Vec<SlideRef>,
    pub presentation: String,
    texts: HashMap<String, String>,
}

/// The parts parsed.
pub(super) struct Deck<'a> {
    pub width: i64,
    pub height: i64,
    pub slides: &'a [SlideRef],
    presentation: Document<'a>,
    docs: HashMap<&'a str, Document<'a>>,
}

impl DeckParts {
    /// The deck in `reader`, with the parts of the slides `wanted` (numbers from 1) read
    /// out: their own, their layouts', their masters' and their themes'.
    pub fn read<R: Read + Seek>(reader: R, wanted: impl Fn(usize) -> bool) -> Result<DeckParts, String> {
        let archive = crate::common::zip_open::open(reader).map_err(|error| format!("PPTX を開けませんでした ({error})"))?;
        let mut parts = Parts { archive, budget: TOTAL_MAX_BYTES, texts: HashMap::new(), rels: HashMap::new() };
        let presentation_part = parts
            .rels("")?
            .into_iter()
            .find(|rel| rel.kind == "officeDocument")
            .map(|rel| rel.target)
            .unwrap_or_else(|| "ppt/presentation.xml".to_string());
        let presentation = parts.text(&presentation_part)?.ok_or("PPTX に presentation.xml がありません")?.to_string();
        let presentation_rels = parts.rels(&presentation_part)?;
        let (width, height, ids) = {
            let doc = parse(&presentation)?;
            let root = doc.root_element();
            let size = child(root, NS_P, "sldSz");
            let emu = |name: &str| size.and_then(|node| node.attribute(name)).and_then(|value| value.parse::<i64>().ok()).filter(|value| *value > 0);
            let (width, height) = (emu("cx").unwrap_or(9_144_000), emu("cy").unwrap_or(6_858_000));
            let ids: Vec<String> = child(root, NS_P, "sldIdLst")
                .map(|list| children(list, NS_P, "sldId").filter_map(|id| id.attribute((NS_R, "id")).map(str::to_string)).collect())
                .unwrap_or_default();
            (width, height, ids)
        };
        let mut slides = Vec::new();
        for (index, id) in ids.iter().enumerate() {
            let Some(rel) = presentation_rels.iter().find(|rel| &rel.id == id) else { continue };
            slides.push(SlideRef { number: index + 1, part: rel.target.clone(), layout: None, master: None, theme: None });
        }
        if slides.is_empty() {
            return Err("PPTX にスライドがありません".to_string());
        }
        for slide in slides.iter_mut().filter(|slide| wanted(slide.number)) {
            if parts.text(&slide.part)?.is_none() {
                return Err(format!("{} 枚目のスライドの部品 ({}) がありません", slide.number, slide.part));
            }
            slide.layout = parts.target_of(&slide.part, "slideLayout")?;
            if let Some(layout) = slide.layout.clone() {
                parts.text(&layout)?;
                slide.master = parts.target_of(&layout, "slideMaster")?;
            }
            if let Some(master) = slide.master.clone() {
                parts.text(&master)?;
                slide.theme = parts.target_of(&master, "theme")?;
            }
            if let Some(theme) = slide.theme.clone() {
                parts.text(&theme)?;
            }
        }
        Ok(DeckParts { width, height, slides, presentation, texts: parts.texts })
    }

    /// The parts parsed (each measured first: a part that nests too deep is refused).
    pub fn parse(&self) -> Result<Deck<'_>, String> {
        let mut docs = HashMap::new();
        for (name, text) in &self.texts {
            docs.insert(name.as_str(), parse(text)?);
        }
        Ok(Deck { width: self.width, height: self.height, slides: &self.slides, presentation: parse(&self.presentation)?, docs })
    }

    /// The text of the part `name`, when it was read.
    pub fn text_of(&self, name: &str) -> Option<&str> {
        self.texts.get(name).map(String::as_str)
    }
}

impl<'a> Deck<'a> {
    /// The root element of the part `name`, when it was read.
    pub fn root(&self, name: &str) -> Option<Node<'_, 'a>> {
        self.docs.get(name).map(|doc| doc.root_element())
    }

    /// `presentation.xml`'s root.
    pub fn presentation(&self) -> Node<'_, 'a> {
        self.presentation.root_element()
    }
}

/// A part parsed, if it nests no deeper than any document is let to (SR-19).
fn parse(text: &str) -> Result<Document<'_>, String> {
    if !nesting_within(text, MAX_XML_NESTING) {
        return Err("PPTX の部品の入れ子が深すぎます".to_string());
    }
    Document::parse(text).map_err(|error| format!("PPTX の部品を読めませんでした ({error})"))
}

/// A relationship of a part: its id, its kind (the last word of its type) and the part it
/// leads to, resolved from the package's root.
#[derive(Debug, Clone)]
struct Rel {
    id: String,
    kind: String,
    target: String,
}

struct Parts<R> {
    archive: zip::ZipArchive<R>,
    budget: u64,
    texts: HashMap<String, String>,
    rels: HashMap<String, Vec<Rel>>,
}

impl<R: Read + Seek> Parts<R> {
    /// The text of the part `name`: `None` when the deck has no such part. A part past its
    /// limit, or past what is left of all the parts' limit, stops the reading.
    fn text(&mut self, name: &str) -> Result<Option<&str>, String> {
        if !self.texts.contains_key(name) {
            let Some(bytes) = self.bytes(name)? else { return Ok(None) };
            let text = String::from_utf8(bytes).map_err(|_| format!("PPTX の部品 {name} が UTF-8 ではありません"))?;
            self.texts.insert(name.to_string(), text);
        }
        Ok(self.texts.get(name).map(String::as_str))
    }

    fn bytes(&mut self, name: &str) -> Result<Option<Vec<u8>>, String> {
        // A part a C library would decompress is not read here (`zip_open::check_part_method`).
        crate::common::zip_open::check_part_method(&mut self.archive, name).map_err(|error| format!("PPTX の部品 {name} を読めませんでした ({error})"))?;
        let entry = match self.archive.by_name(name) {
            Ok(entry) => entry,
            Err(zip::result::ZipError::FileNotFound) => return Ok(None),
            Err(error) => return Err(format!("PPTX の部品 {name} を読めませんでした ({error})")),
        };
        let limit = PART_MAX_BYTES.min(self.budget);
        let mut bytes = Vec::new();
        // One byte past the limit tells "exactly at" from "over".
        entry.take(limit + 1).read_to_end(&mut bytes).map_err(|error| format!("PPTX の部品 {name} を読めませんでした ({error})"))?;
        if bytes.len() as u64 > limit {
            return Err(format!("PPTX の部品が大きすぎます ({name}。1 つ {PART_MAX_BYTES} バイト、合わせて {TOTAL_MAX_BYTES} バイトまで)"));
        }
        self.budget -= bytes.len() as u64;
        Ok(Some(bytes))
    }

    /// The relationships of the part `part` (`""`: the package's own).
    fn rels(&mut self, part: &str) -> Result<Vec<Rel>, String> {
        if let Some(found) = self.rels.get(part) {
            return Ok(found.clone());
        }
        let (folder, base) = part.rsplit_once('/').unwrap_or(("", part));
        let name = if folder.is_empty() { format!("_rels/{base}.rels") } else { format!("{folder}/_rels/{base}.rels") };
        let mut found = Vec::new();
        if let Some(bytes) = self.bytes(&name)? {
            let text = String::from_utf8(bytes).map_err(|_| format!("PPTX の部品 {name} が UTF-8 ではありません"))?;
            let doc = parse(&text)?;
            for rel in doc.root_element().children().filter(|node| node.has_tag_name((NS_PACKAGE_RELS, "Relationship"))) {
                if rel.attribute("TargetMode") == Some("External") {
                    continue;
                }
                let (Some(id), Some(kind), Some(target)) = (rel.attribute("Id"), rel.attribute("Type"), rel.attribute("Target")) else { continue };
                found.push(Rel { id: id.to_string(), kind: kind.rsplit('/').next().unwrap_or(kind).to_string(), target: resolve(folder, target) });
            }
        }
        self.rels.insert(part.to_string(), found.clone());
        Ok(found)
    }

    /// The part the first relationship of `kind` of `part` leads to.
    fn target_of(&mut self, part: &str, kind: &str) -> Result<Option<String>, String> {
        Ok(self.rels(part)?.into_iter().find(|rel| rel.kind == kind).map(|rel| rel.target))
    }
}

/// `target` of a part in `folder`, from the package's root: `/` starts it at the root,
/// anything else is relative to the folder (`..` steps out of it).
fn resolve(folder: &str, target: &str) -> String {
    let joined = match target.strip_prefix('/') {
        Some(rooted) => rooted.to_string(),
        None if folder.is_empty() => target.to_string(),
        None => format!("{folder}/{target}"),
    };
    let mut out: Vec<&str> = Vec::new();
    for segment in joined.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out.join("/")
}

/// The first child element of `node` named `name` in `ns`.
pub(super) fn child<'a, 'i>(node: Node<'a, 'i>, ns: &str, name: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|child| child.has_tag_name((ns, name)))
}

/// The child elements of `node` named `name` in `ns`.
pub(super) fn children<'a, 'i: 'a>(node: Node<'a, 'i>, ns: &'a str, name: &'a str) -> impl Iterator<Item = Node<'a, 'i>> + 'a {
    node.children().filter(move |child| child.has_tag_name((ns, name)))
}

/// The element at the end of `path`: each step (a namespace and a name) a child of the one before.
pub(super) fn at<'a, 'i>(node: Node<'a, 'i>, path: &[(&str, &str)]) -> Option<Node<'a, 'i>> {
    path.iter().try_fold(node, |node, (ns, name)| child(node, ns, name))
}

/// An attribute as a whole number.
pub(super) fn int(node: Node<'_, '_>, name: &str) -> Option<i64> {
    node.attribute(name).and_then(|value| value.trim().parse::<i64>().ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_target_is_resolved_from_its_part_or_from_the_root() {
        assert_eq!(resolve("ppt", "slides/slide1.xml"), "ppt/slides/slide1.xml");
        assert_eq!(resolve("ppt/slides", "../slideLayouts/slideLayout2.xml"), "ppt/slideLayouts/slideLayout2.xml");
        assert_eq!(resolve("ppt", "/ppt/slides/slide1.xml"), "ppt/slides/slide1.xml");
        assert_eq!(resolve("", "ppt/presentation.xml"), "ppt/presentation.xml");
        assert_eq!(resolve("ppt", "../../../etc/passwd"), "etc/passwd", "a name of the zip, never a path of the machine");
    }
}
