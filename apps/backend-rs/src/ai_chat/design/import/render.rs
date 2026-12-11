//! The slides' pictures (pptx-into-design-2026-12-11.md, step 1): the deck with its lifted
//! words emptied, made a PDF by soffice and drawn by pdftoppm, as converters in one
//! workspace (`document_pages`), so the pictures the page carries are ones our converter
//! wrote.
//!
//! The PDF has every slide, the hidden ones too (`ExportHiddenSlides`), so its page `n` is
//! the deck's slide `n` (research §2.7). Each slide is drawn as a PNG and as a JPEG and
//! kept as the smaller (a deck of flat colours is a quarter in PNG: §2.5), at twice the
//! slide's CSS size; when the pictures together pass [`PICTURES_MAX_BYTES`] they are drawn
//! again at 1.5 and at 1 times.

use crate::common::converter::Workspace;
use crate::common::document_pages::{convert, draw, drawn_page, Format, Size};
use std::sync::Arc;

/// The most the slides' pictures may be together: in base64 they are a third more, under
/// the 12 MiB the design's pictures are put in with for the model to see (`design_view.rs`).
pub(super) const PICTURES_MAX_BYTES: usize = 8 * 1024 * 1024;
/// The most one picture may be when it is read back (the design area's own limit).
const PICTURE_MAX_BYTES: u64 = 8 * 1024 * 1024;
/// soffice's `--convert-to` for a PDF of every slide, the hidden ones too.
const PDF_EVERY_SLIDE: &str = r#"pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}"#;
/// How many times the slide's CSS size it is drawn at, tried in turn.
const SCALES: [f64; 3] = [2.0, 1.5, 1.0];

/// A slide's picture.
#[derive(Debug, Clone)]
pub(super) struct Picture {
    pub slide: usize,
    pub bytes: Vec<u8>,
    pub mime: &'static str,
}

/// The pictures of the slides `slides` (numbers from 1, in order) of the deck `deck` in the
/// workspace.
pub(super) fn pictures(workspace: &Arc<Workspace>, deck: &str, slides: &[usize]) -> Result<Vec<Picture>, String> {
    let (Some(&first), Some(&last)) = (slides.iter().min(), slides.iter().max()) else { return Ok(Vec::new()) };
    let pdf = convert(workspace, deck, PDF_EVERY_SLIDE, "pdf")?;
    for (round, scale) in SCALES.iter().enumerate() {
        let dpi = 96.0 * scale;
        let (png, jpeg) = (format!("png{round}"), format!("jpg{round}"));
        draw(workspace, &pdf, first, last, Size::Dpi(dpi), Format::Png, &png)?;
        draw(workspace, &pdf, first, last, Size::Dpi(dpi), Format::Jpeg(80), &jpeg)?;
        let names = workspace.names().map_err(|error| format!("描いたスライドを読めませんでした: {error}"))?;
        let name_of = |prefix: &str, format: Format, slide: usize| names.iter().find(|name| drawn_page(name, prefix, format) == Some(slide)).cloned();
        let mut pictures = Vec::with_capacity(slides.len());
        for &slide in slides {
            let read = |name: Option<String>| name.and_then(|name| workspace.read(&name, PICTURE_MAX_BYTES).ok());
            let as_png = read(name_of(&png, Format::Png, slide));
            let as_jpeg = read(name_of(&jpeg, Format::Jpeg(80), slide));
            let picture = match (as_png, as_jpeg) {
                (Some(png), Some(jpeg)) if png.len() <= jpeg.len() => Picture { slide, bytes: png, mime: "image/png" },
                (_, Some(jpeg)) => Picture { slide, bytes: jpeg, mime: "image/jpeg" },
                (Some(png), None) => Picture { slide, bytes: png, mime: "image/png" },
                (None, None) => return Err(format!("{slide} 枚目のスライドを描けませんでした")),
            };
            pictures.push(picture);
        }
        for name in names.iter().filter(|name| name.starts_with(&png) || name.starts_with(&jpeg)) {
            let _ = workspace.remove_file(name);
        }
        if pictures.iter().map(|picture| picture.bytes.len()).sum::<usize>() <= PICTURES_MAX_BYTES {
            return Ok(pictures);
        }
    }
    Err(format!("スライドの絵が合わせて {} MiB を超えます。slides で範囲を分けて読み込んでください", PICTURES_MAX_BYTES / (1024 * 1024)))
}
