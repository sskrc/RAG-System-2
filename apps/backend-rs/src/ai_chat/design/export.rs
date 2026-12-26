//! A design written out as PDF, PNG, PPTX or DOCX
//! (chat-attachments-documents-office-2026-11-29.md C1).
//!
//! What is written out is what the canvas draws: the page posts the copy it
//! shows (the design without its scripts, its `chat:<id>` pictures carried in
//! it). The user's browser on the server draws it in a page of its own
//! ([`EXPORT_PAGE`]), with its network shut as a preview's is, so the export
//! is the browser's own drawing of the design:
//!
//! - **PDF**: printed (`Page.printToPDF`, the design's `@page` size and
//!   `@media print` rules).
//! - **PNG**: a picture of each sheet (`[data-design-page]`; the whole page
//!   when it has none), in a zip when there are more than one.
//! - **PPTX**: a slide for each sheet, the slide the first sheet's shape, its
//!   words in text boxes that can be edited, over a picture of the sheet without
//!   them (design-export-editable-pptx-2026-11-30.md). The page lifts each block's
//!   words out (its place, alignment, lines and the style of each run) and hides
//!   them before the picture is taken, so each word is in a box or in the
//!   picture, never both. Words a box cannot draw as they are (turned, in an
//!   SVG, a background in their shape) stay in the picture, as do the layout,
//!   the pictures and the shapes: the design is not made into PowerPoint's
//!   shapes, which do not keep its layout (decided 2026-11-23).
//! - **DOCX**: the design opened by LibreOffice Writer as HTML, as a converter
//!   (`soffice`): its words can be edited, and its layout is Writer's reading of it.

use crate::common::converter::{Converter, Workspace};
use crate::services::browser::tab::{LiftLimits, Sheet};
use crate::services::browser::Limits;
use std::io::Write;
use std::time::Duration;

/// The page of the user's browser a design is drawn in for its export: not a
/// conversation's, so the page the user watches is left as it is.
const EXPORT_PAGE: &str = "design-export";
/// The most a design posted for its export may be (its pictures are in it).
pub(crate) const EXPORT_HTML_MAX_BYTES: usize = 24 * 1024 * 1024;
/// The width a design is drawn at: a desktop's, as the canvas draws it.
const DRAW_WIDTH: u32 = 1280;
/// Device pixels to a CSS pixel in the pictures (sharp on a projector and a
/// phone), held so that no side passes [`MAX_PICTURE_SIDE`].
const PICTURE_SCALE: f64 = 2.0;
const MAX_PICTURE_SIDE: f64 = 8000.0;
/// The most sheets one export draws.
const MAX_SHEETS: usize = 60;
/// The most the sheets' pictures hold together: they are in memory until the file is
/// made of them, and once more in it.
const MAX_PICTURES_BYTES: usize = 256 * 1024 * 1024;
/// The most words a PPTX's sheets are lifted out as: a box past these stays in the picture.
const LIFT_LIMITS: LiftLimits = LiftLimits { boxes: 3000, chars: 200_000, runs: 400, run_chars: 20_000 };
/// How long LibreOffice may take to write a DOCX.
const DOCX_LIMIT: Duration = Duration::from_secs(120);
const DOCX_MAX_BYTES: u64 = 256 * 1024 * 1024;

/// The forms a design is written out in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ExportFormat {
    Pdf,
    Png,
    Pptx,
    Docx,
}

/// A design written out: its bytes, their type and the file's extension.
#[derive(Debug)]
pub(crate) struct Exported {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
    pub extension: &'static str,
}

/// `html`, the design as the canvas draws it, written out as `format` by
/// `uid`'s browser on the server (LibreOffice for a DOCX).
pub(crate) async fn export_design(app: &crate::services::context::AppContext, uid: u32, html: &str, format: ExportFormat) -> Result<Exported, String> {
    if html.len() > EXPORT_HTML_MAX_BYTES {
        return Err("デザインが大きすぎます".to_string());
    }
    if format == ExportFormat::Docx {
        let html = html.to_string();
        let bytes = tokio::task::spawn_blocking(move || docx_of(&html)).await.map_err(|error| error.to_string())??;
        return Ok(Exported { bytes, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", extension: "docx" });
    }
    let settings = app.settings.current();
    // The page is drawn by the chat's browser: where it is off, so is this (a DOCX needs none).
    if !settings.ai_chat_browser {
        return Err("このサーバーではチャットのブラウザが無効なので、PDF・PNG・PPTX には書き出せません (DOCX は書き出せます)".to_string());
    }
    let limits = Limits::from_settings(&settings);
    // One export at a time for a user: they share the one page, and a second
    // drawn into it would be captured by the first.
    let turn = app.browsers.page_turn(uid, EXPORT_PAGE);
    let _held = turn.lock().await;
    let tab = app.browsers.tab(uid, EXPORT_PAGE, limits).await.map_err(|error| error.to_string())?;
    tab.draw_static(html, DRAW_WIDTH).await.map_err(|error| error.to_string())?;
    if format == ExportFormat::Pdf {
        let bytes = tab.pdf().await.map_err(|error| error.to_string())?;
        return Ok(Exported { bytes, mime: "application/pdf", extension: "pdf" });
    }
    // A PPTX's words are lifted out of the page first, so its pictures are taken without them.
    let sheets = if format == ExportFormat::Pptx { tab.lift_words(LIFT_LIMITS).await } else { tab.sheets().await };
    let sheets = sheets.map_err(|error| error.to_string())?;
    if sheets.is_empty() {
        return Err("描くものがありません".to_string());
    }
    let mut pictures = Vec::with_capacity(sheets.len().min(MAX_SHEETS));
    let mut held = 0;
    for sheet in sheets.iter().take(MAX_SHEETS) {
        let png = tab.shot_of_area(sheet.area, scale_for(sheet)).await.map_err(|error| error.to_string())?;
        held = held_with(held, png.len())?;
        pictures.push(png);
    }
    match format {
        ExportFormat::Png if pictures.len() == 1 => Ok(Exported { bytes: pictures.remove(0), mime: "image/png", extension: "png" }),
        ExportFormat::Png => Ok(Exported { bytes: zip_of_pictures(&pictures)?, mime: "application/zip", extension: "zip" }),
        _ => Ok(Exported {
            bytes: pptx_of(&sheets[..pictures.len()], &pictures)?,
            mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            extension: "pptx",
        }),
    }
}

/// What the pictures hold with one more of `more` bytes, held to [`MAX_PICTURES_BYTES`].
fn held_with(held: usize, more: usize) -> Result<usize, String> {
    let held = held.saturating_add(more);
    if held > MAX_PICTURES_BYTES {
        return Err(format!("デザインの絵が大きすぎて書き出せません (合わせて {} MiB まで)。ページを分けるか、細かい模様や写真を減らしてください", MAX_PICTURES_BYTES / (1024 * 1024)));
    }
    Ok(held)
}

/// The scale a sheet's picture is taken at: [`PICTURE_SCALE`], less when a side would pass
/// [`MAX_PICTURE_SIDE`].
fn scale_for(sheet: &Sheet) -> f64 {
    let longest = sheet.area[2].max(sheet.area[3]).max(1.0);
    PICTURE_SCALE.min(MAX_PICTURE_SIDE / longest)
}

fn zip_of_pictures(pictures: &[Vec<u8>]) -> Result<Vec<u8>, String> {
    let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    // PNG is compressed already.
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let digits = pictures.len().to_string().len().max(2);
    for (at, png) in pictures.iter().enumerate() {
        writer.start_file(format!("page-{:0digits$}.png", at + 1), stored).map_err(|error| error.to_string())?;
        writer.write_all(png).map_err(|error| error.to_string())?;
    }
    Ok(writer.finish().map_err(|error| error.to_string())?.into_inner())
}

/// The design as a DOCX: LibreOffice Writer's reading of its HTML, as a converter.
fn docx_of(html: &str) -> Result<Vec<u8>, String> {
    let workspace = Workspace::new().map_err(|error| format!("作業場所を作れませんでした: {error}"))?;
    let mut input = workspace.create_file("design.html").map_err(|error| error.to_string())?;
    input.write_all(html.as_bytes()).map_err(|error| error.to_string())?;
    drop(input);
    let mut command = Converter::in_workspace("soffice", &workspace);
    command.args([
        "-env:UserInstallation=file://$HOME/profile",
        "--headless",
        // Writer, not Writer/Web: a web page has no export to Word.
        "--infilter=HTML (StarWriter)",
        "--convert-to",
        "docx:MS Word 2007 XML",
        "--outdir",
        ".",
        "design.html",
    ]);
    let output = command.run_blocking(DOCX_LIMIT).map_err(|error| format!("soffice {error}"))?;
    match workspace.read("design.docx", DOCX_MAX_BYTES) {
        Ok(bytes) if output.status.success() && !bytes.is_empty() => Ok(bytes),
        _ => Err(format!(
            "Word の形式にできませんでした: {}",
            String::from_utf8_lossy(&output.stderr).lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("").trim()
        )),
    }
}

/// EMU (English Metric Units) to a CSS pixel (1/96 inch).
const EMU_PER_PX: f64 = 9525.0;
/// A slide's width: 13.333 in, PowerPoint's own for 16:9.
const SLIDE_WIDTH_EMU: i64 = 12_192_000;

/// A PPTX of `pictures` (PNGs), one slide each, the slide the shape of the
/// first sheet, each picture fitted in its slide and centered, and the sheet's
/// text boxes over it, placed and sized by the same fit.
pub(crate) fn pptx_of(sheets: &[Sheet], pictures: &[Vec<u8>]) -> Result<Vec<u8>, String> {
    let first = sheets.first().ok_or("描くものがありません")?;
    let (cx, cy) = slide_size(first.area[2], first.area[3]);
    let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let deflated = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut put = |name: &str, bytes: &[u8], options| -> Result<(), String> {
        writer.start_file(name, options).map_err(|error| error.to_string())?;
        writer.write_all(bytes).map_err(|error| error.to_string())
    };
    let count = pictures.len();
    put("[Content_Types].xml", content_types(count).as_bytes(), deflated)?;
    put("_rels/.rels", ROOT_RELS.as_bytes(), deflated)?;
    put("ppt/presentation.xml", presentation(count, cx, cy).as_bytes(), deflated)?;
    put("ppt/_rels/presentation.xml.rels", presentation_rels(count).as_bytes(), deflated)?;
    put("ppt/slideMasters/slideMaster1.xml", SLIDE_MASTER.as_bytes(), deflated)?;
    put("ppt/slideMasters/_rels/slideMaster1.xml.rels", SLIDE_MASTER_RELS.as_bytes(), deflated)?;
    put("ppt/slideLayouts/slideLayout1.xml", SLIDE_LAYOUT.as_bytes(), deflated)?;
    put("ppt/slideLayouts/_rels/slideLayout1.xml.rels", SLIDE_LAYOUT_RELS.as_bytes(), deflated)?;
    put("ppt/theme/theme1.xml", THEME.as_bytes(), deflated)?;
    for (at, (sheet, png)) in sheets.iter().zip(pictures).enumerate() {
        let n = at + 1;
        put(&format!("ppt/slides/slide{n}.xml"), slide(n, sheet, cx, cy).as_bytes(), deflated)?;
        put(&format!("ppt/slides/_rels/slide{n}.xml.rels"), slide_rels(n).as_bytes(), deflated)?;
        put(&format!("ppt/media/image{n}.png"), png, stored)?;
    }
    Ok(writer.finish().map_err(|error| error.to_string())?.into_inner())
}

/// The slide's size for a sheet `width` × `height` (CSS pixels): PowerPoint's
/// width, the sheet's shape, within the sizes PowerPoint takes (1 in to 56 in).
fn slide_size(width: f64, height: f64) -> (i64, i64) {
    const MIN: i64 = 914_400;
    const MAX: i64 = 51_206_400;
    let ratio = (height / width.max(1.0)).clamp(0.05, 20.0);
    let (cx, cy) = if ratio <= 1.0 { (SLIDE_WIDTH_EMU, (SLIDE_WIDTH_EMU as f64 * ratio) as i64) } else { ((SLIDE_WIDTH_EMU as f64 / ratio) as i64, SLIDE_WIDTH_EMU) };
    (cx.clamp(MIN, MAX), cy.clamp(MIN, MAX))
}

/// A sheet `width` × `height` fitted in a slide `cx` × `cy` (EMU), centered:
/// `(x, y, width, height)` in EMU.
fn fitted(width: f64, height: f64, cx: i64, cy: i64) -> (i64, i64, i64, i64) {
    let (w, h) = (width.max(1.0) * EMU_PER_PX, height.max(1.0) * EMU_PER_PX);
    let fit = (cx as f64 / w).min(cy as f64 / h);
    let (fw, fh) = ((w * fit).round() as i64, (h * fit).round() as i64);
    ((cx - fw) / 2, (cy - fh) / 2, fw, fh)
}

const NS: &str = r#"xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main""#;
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const XML_HEAD: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#;

fn content_types(slides: usize) -> String {
    let overrides: String = (1..=slides)
        .map(|n| format!(r#"<Override PartName="/ppt/slides/slide{n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>"#))
        .collect();
    format!(
        r#"{XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>{overrides}</Types>"#
    )
}

const ROOT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>"#;

fn presentation(slides: usize, cx: i64, cy: i64) -> String {
    let ids: String = (1..=slides).map(|n| format!(r#"<p:sldId id="{}" r:id="rId{}"/>"#, 255 + n, n + 2)).collect();
    format!(
        r#"{XML_HEAD}<p:presentation {NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>{ids}</p:sldIdLst><p:sldSz cx="{cx}" cy="{cy}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:defPPr><a:defRPr lang="ja-JP"/></a:defPPr></p:defaultTextStyle></p:presentation>"#
    )
}

fn presentation_rels(slides: usize) -> String {
    let rels: String = (1..=slides).map(|n| format!(r#"<Relationship Id="rId{}" Type="{REL}/slide" Target="slides/slide{n}.xml"/>"#, n + 2)).collect();
    format!(
        r#"{XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL}/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId2" Type="{REL}/theme" Target="theme/theme1.xml"/>{rels}</Relationships>"#
    )
}

const EMPTY_TREE: &str = r#"<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>"#;

const SLIDE_MASTER: &str = concat!(
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
    r#"<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">"#,
    r#"<p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>"#,
    r#"<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>"#,
    r#"<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>"#,
    r#"<p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="4400"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="2800"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles>"#,
    r#"</p:sldMaster>"#
);

const SLIDE_MASTER_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/></Relationships>"#;

const SLIDE_LAYOUT: &str = concat!(
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
    r#"<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">"#,
    r#"<p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>"#,
    r#"<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>"#
);

const SLIDE_LAYOUT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>"#;

/// The least theme PowerPoint opens: the twelve colours, the fonts, and three
/// of each style.
const THEME: &str = concat!(
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
    r#"<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Design"><a:themeElements>"#,
    r#"<a:clrScheme name="Design"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F2937"/></a:dk2><a:lt2><a:srgbClr val="F3F4F6"/></a:lt2>"#,
    r#"<a:accent1><a:srgbClr val="2563EB"/></a:accent1><a:accent2><a:srgbClr val="DC2626"/></a:accent2><a:accent3><a:srgbClr val="16A34A"/></a:accent3><a:accent4><a:srgbClr val="CA8A04"/></a:accent4><a:accent5><a:srgbClr val="9333EA"/></a:accent5><a:accent6><a:srgbClr val="0891B2"/></a:accent6>"#,
    r#"<a:hlink><a:srgbClr val="2563EB"/></a:hlink><a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink></a:clrScheme>"#,
    r#"<a:fontScheme name="Design"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface="Noto Sans CJK JP"/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface="Noto Sans CJK JP"/><a:cs typeface=""/></a:minorFont></a:fontScheme>"#,
    r#"<a:fmtScheme name="Design"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>"#,
    r#"<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>"#,
    r#"<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>"#,
    r#"<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>"#,
    r#"</a:themeElements></a:theme>"#
);

/// A slide: the sheet's picture fitted in it, its text boxes over the picture.
fn slide(n: usize, sheet: &Sheet, cx: i64, cy: i64) -> String {
    let (x, y, width, height) = fitted(sheet.area[2], sheet.area[3], cx, cy);
    // EMU to a CSS pixel of the sheet, as the picture is fitted.
    let emu = width as f64 / sheet.area[2].max(1.0);
    let place = Placement { x0: x as f64 - sheet.area[0] * emu, y0: y as f64 - sheet.area[1] * emu, emu };
    let boxes: String = sheet.boxes.iter().enumerate().filter_map(|(at, text)| text_box(at + 3, text, &place)).collect();
    format!(
        r#"{XML_HEAD}<p:sld {NS}><p:cSld><p:spTree>{EMPTY_TREE}<p:pic><p:nvPicPr><p:cNvPr id="2" name="Page {n}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{width}" cy="{height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>{boxes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"#
    )
}

/// Where a sheet's CSS pixels land on its slide: `x0 + x * emu`.
struct Placement {
    x0: f64,
    y0: f64,
    /// EMU to a CSS pixel.
    emu: f64,
}

/// A text box (`p:sp`, shape `id`) of `text`, or none when it is not one that can be drawn.
fn text_box(id: usize, text: &crate::services::browser::tab::TextBox, place: &Placement) -> Option<String> {
    let [x, y, w, h] = text.area;
    if ![x, y, w, h].iter().all(|value| value.is_finite()) || w <= 0.0 || h <= 0.0 {
        return None;
    }
    let off_x = (place.x0 + x * place.emu).round() as i64;
    let off_y = (place.y0 + y * place.emu).round() as i64;
    let (cx, cy) = (((w * place.emu).round() as i64).max(1), ((h * place.emu).round() as i64).max(1));
    // A CSS pixel at the slide's scale, in hundredths of a point (a pixel is 3/4 of a point at 1:1).
    let hundredths = |px: f64| px * place.emu / EMU_PER_PX * 75.0;
    let align = match text.align.as_str() {
        "ctr" => "ctr",
        "r" => "r",
        "just" => "just",
        _ => "l",
    };
    let spacing = text.line.filter(|line| line.is_finite() && *line > 0.0).map(|line| format!(r#"<a:lnSpc><a:spcPts val="{}"/></a:lnSpc>"#, (hundredths(line).round() as i64).clamp(0, 158_400))).unwrap_or_default();
    let mut runs = String::new();
    let mut last_size = None;
    // The page leaves a box past [`LIFT_LIMITS`] in the picture, so all of a box is written.
    for run in &text.runs {
        let properties = run_properties(run, &hundredths);
        last_size = Some(size_of(run, &hundredths));
        if run.br {
            runs.push_str(&format!("<a:br>{properties}</a:br>"));
            continue;
        }
        if run.text.is_empty() {
            continue;
        }
        runs.push_str(&format!("<a:r>{properties}<a:t>{}</a:t></a:r>", crate::common::xml_text::escape(&run.text)));
    }
    if runs.is_empty() {
        return None;
    }
    let end = last_size.map(|size| format!(r#" sz="{size}""#)).unwrap_or_default();
    let wrap = if text.wrap { "square" } else { "none" };
    Some(format!(
        r#"<p:sp><p:nvSpPr><p:cNvPr id="{id}" name="Text {id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{off_x}" y="{off_y}"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="{wrap}" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="t"><a:spAutoFit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="{align}">{spacing}<a:buNone/></a:pPr>{runs}<a:endParaRPr lang="ja-JP" altLang="en-US"{end} dirty="0"/></a:p></p:txBody></p:sp>"#
    ))
}

/// A run's size in hundredths of a point, within PowerPoint's (1 to 4000 points).
fn size_of(run: &crate::services::browser::tab::TextRun, hundredths: &dyn Fn(f64) -> f64) -> i64 {
    let size = if run.size.is_finite() && run.size > 0.0 { run.size } else { 16.0 };
    (hundredths(size).round() as i64).clamp(100, 400_000)
}

/// A run's `a:rPr`: its size, weight, slant, lines, spacing and raise, then its colour and font.
fn run_properties(run: &crate::services::browser::tab::TextRun, hundredths: &dyn Fn(f64) -> f64) -> String {
    let mut attributes = format!(r#" lang="ja-JP" altLang="en-US" sz="{}""#, size_of(run, hundredths));
    if run.bold {
        attributes.push_str(r#" b="1""#);
    }
    if run.italic {
        attributes.push_str(r#" i="1""#);
    }
    if run.underline {
        attributes.push_str(r#" u="sng""#);
    }
    if run.strike {
        attributes.push_str(r#" strike="sngStrike""#);
    }
    if run.spacing.is_finite() && run.spacing != 0.0 {
        attributes.push_str(&format!(r#" spc="{}""#, (hundredths(run.spacing).round() as i64).clamp(-400_000, 400_000)));
    }
    if run.shift != 0 {
        attributes.push_str(&format!(r#" baseline="{}""#, i64::from(run.shift.clamp(-100, 100)) * 1000));
    }
    let color = if run.color.len() == 6 && run.color.bytes().all(|byte| byte.is_ascii_hexdigit()) { run.color.to_ascii_uppercase() } else { "000000".to_string() };
    let alpha = if run.alpha.is_finite() && run.alpha < 0.995 { format!(r#"<a:alpha val="{}"/>"#, (run.alpha.max(0.0) * 100_000.0).round() as i64) } else { String::new() };
    let font = typeface(&run.font).map(|name| {
        let name = crate::common::xml_text::escape(&name);
        format!(r#"<a:latin typeface="{name}"/><a:ea typeface="{name}"/><a:cs typeface="{name}"/>"#)
    });
    format!(r#"<a:rPr{attributes} dirty="0"><a:solidFill><a:srgbClr val="{color}">{alpha}</a:srgbClr></a:solidFill>{}</a:rPr>"#, font.unwrap_or_default())
}

/// Fonts that come with Windows or Office, where PowerPoint is opened.
const OFFICE_FONTS: &[&str] = &[
    "Yu Gothic UI", "Yu Gothic", "游ゴシック", "Meiryo", "Meiryo UI", "メイリオ", "MS PGothic", "MS Gothic", "BIZ UDPGothic", "BIZ UDGothic",
    "Yu Mincho", "游明朝", "MS PMincho", "MS Mincho", "BIZ UDPMincho", "BIZ UDMincho", "Arial", "Calibri", "Cambria", "Segoe UI", "Aptos",
    "Times New Roman", "Georgia", "Verdana", "Tahoma", "Trebuchet MS", "Century Gothic", "Consolas", "Courier New",
];

/// The font a run is written in, of its CSS list: the first that comes with Windows
/// or Office; else what the list's kind is there (a gothic, a mincho, a fixed width);
/// else the first it names. None for an empty list (the theme's).
fn typeface(css: &str) -> Option<String> {
    let names: Vec<String> = css.split(',').map(|name| name.trim().trim_matches(|c| c == '"' || c == '\'').trim().to_string()).filter(|name| !name.is_empty() && name.len() <= 64).collect();
    if let Some(name) = names.iter().find(|name| OFFICE_FONTS.iter().any(|office| office.eq_ignore_ascii_case(name))) {
        return Some(name.clone());
    }
    let generic = |name: &str| match name.to_ascii_lowercase().as_str() {
        "serif" | "ui-serif" => Some("Yu Mincho"),
        "monospace" | "ui-monospace" => Some("Consolas"),
        "sans-serif" | "ui-sans-serif" | "system-ui" | "-apple-system" | "blinkmacsystemfont" | "cursive" | "fantasy" | "ui-rounded" => Some("Yu Gothic"),
        _ => None,
    };
    if let Some(kind) = names.iter().find_map(|name| generic(name)) {
        return Some(kind.to_string());
    }
    names.into_iter().next()
}

fn slide_rels(n: usize) -> String {
    format!(
        r#"{XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="{REL}/image" Target="../media/image{n}.png"/></Relationships>"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::services::browser::tab::{TextBox, TextRun};

    fn run(text: &str, size: f64) -> TextRun {
        TextRun { text: text.to_string(), size, color: "1f2937".to_string(), alpha: 1.0, font: "\"Hiragino Sans\", \"Noto Sans JP\", \"Yu Gothic UI\", sans-serif".to_string(), ..TextRun::default() }
    }

    fn sheet(width: f64, height: f64, words: &str) -> Sheet {
        let boxes = vec![TextBox { area: [100.0, 50.0, 400.0, 60.0], align: "ctr".to_string(), wrap: false, line: Some(40.0), runs: vec![run(words, 32.0)] }];
        Sheet { area: [0.0, 0.0, width, height], boxes }
    }

    /// The pictures of an export are held to a total, not only each to its own size.
    #[test]
    fn the_pictures_are_held_to_a_total() {
        assert_eq!(held_with(10, 5), Ok(15));
        assert_eq!(held_with(MAX_PICTURES_BYTES - 1, 1), Ok(MAX_PICTURES_BYTES));
        assert!(held_with(MAX_PICTURES_BYTES, 1).unwrap_err().contains("256 MiB"));
        assert!(held_with(usize::MAX, usize::MAX).is_err());
    }

    /// A slide is the first sheet's shape at PowerPoint's width (a tall one at
    /// its height), and a sheet of another shape is fitted in it, centered.
    #[test]
    fn a_slide_is_the_sheets_shape_and_a_sheet_is_fitted_in_it() {
        assert_eq!(slide_size(1920.0, 1080.0), (12_192_000, 6_858_000));
        let (cx, cy) = slide_size(794.0, 1123.0);
        assert_eq!(cy, SLIDE_WIDTH_EMU, "a tall sheet: PowerPoint's width is its height");
        assert!((cx as f64 / cy as f64 - 794.0 / 1123.0).abs() < 0.001);
        let (x, y, w, h) = fitted(1000.0, 1000.0, 12_192_000, 6_858_000);
        assert_eq!((w, h), (6_858_000, 6_858_000));
        assert_eq!((x, y), ((12_192_000 - 6_858_000) / 2, 0));
    }

    /// The PPTX is a package of the parts PowerPoint reads, a slide for each
    /// picture with the picture in its media, and the words of each sheet in
    /// text boxes over it, written as XML.
    #[test]
    fn a_pptx_has_a_slide_for_each_picture_and_its_words() {
        let sheets = [sheet(1920.0, 1080.0, "表紙 <A&B> \"引用\""), sheet(1920.0, 1080.0, "二枚目")];
        let pictures = [b"\x89PNG one".to_vec(), b"\x89PNG two".to_vec()];
        let bytes = pptx_of(&sheets, &pictures).unwrap();
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        let read = |archive: &mut zip::ZipArchive<std::io::Cursor<Vec<u8>>>, name: &str| {
            let mut text = String::new();
            std::io::Read::read_to_string(&mut archive.by_name(name).unwrap(), &mut text).unwrap();
            text
        };
        for part in [
            "[Content_Types].xml",
            "_rels/.rels",
            "ppt/presentation.xml",
            "ppt/slideMasters/slideMaster1.xml",
            "ppt/slideLayouts/slideLayout1.xml",
            "ppt/theme/theme1.xml",
            "ppt/slides/slide2.xml",
            "ppt/slides/_rels/slide2.xml.rels",
        ] {
            assert!(archive.by_name(part).is_ok(), "{part}");
        }
        let types = read(&mut archive, "[Content_Types].xml");
        assert!(types.contains("/ppt/slides/slide1.xml") && types.contains("/ppt/slides/slide2.xml"), "{types}");
        let presentation = read(&mut archive, "ppt/presentation.xml");
        assert!(presentation.contains(r#"<p:sldSz cx="12192000" cy="6858000"/>"#), "{presentation}");
        assert_eq!(presentation.matches("<p:sldId ").count(), 2);
        let first = read(&mut archive, "ppt/slides/slide1.xml");
        assert!(first.contains("<a:t>表紙 &lt;A&amp;B&gt; &quot;引用&quot;</a:t>"), "{first}");
        assert!(first.find("<p:pic>").unwrap() < first.find("<p:sp>").unwrap(), "the words are over the picture");
        assert!(first.contains(r#"<p:cNvSpPr txBox="1"/>"#) && first.contains(r#"<a:pPr algn="ctr">"#), "{first}");
        let mut media = Vec::new();
        std::io::Read::read_to_end(&mut archive.by_name("ppt/media/image2.png").unwrap(), &mut media).unwrap();
        assert_eq!(media, b"\x89PNG two");
    }

    /// A box is placed and its words sized by the sheet's fit in its slide: a
    /// 1920-pixel sheet is 2/3 of a 1280-pixel one, a pixel 3/4 of a point.
    #[test]
    fn a_box_is_placed_and_sized_by_the_sheets_fit() {
        let place = Placement { x0: 0.0, y0: 0.0, emu: 12_192_000.0 / 1920.0 };
        let mut text = sheet(1920.0, 1080.0, "x").boxes.remove(0);
        text.runs.push(TextRun { br: true, size: 32.0, ..TextRun::default() });
        text.runs.push(TextRun { bold: true, underline: true, alpha: 0.5, spacing: 2.0, shift: 30, color: "zz<>".to_string(), ..run("y", 48.0) });
        let shape = text_box(7, &text, &place).unwrap();
        // 100 px at 6350 EMU a pixel; 32 px is 16 pt at 2/3 (24 pt × 2/3).
        assert!(shape.contains(r#"<a:off x="635000" y="317500"/>"#), "{shape}");
        assert!(shape.contains(r#"sz="1600""#) && shape.contains(r#"sz="2400""#), "{shape}");
        assert!(shape.contains(r#"<a:spcPts val="2000"/>"#), "40 px a line: {shape}");
        assert!(shape.contains(r#"<p:cNvPr id="7""#) && shape.contains(r#"wrap="none""#), "{shape}");
        assert!(shape.contains(r#" b="1" u="sng" spc="100" baseline="30000""#), "{shape}");
        assert!(shape.contains(r#"<a:srgbClr val="000000"><a:alpha val="50000"/></a:srgbClr>"#), "a colour not hex is black: {shape}");
        assert!(shape.contains("<a:br><a:rPr"), "{shape}");
        assert!(shape.contains(r#"<a:latin typeface="Yu Gothic UI"/>"#), "{shape}");
        let empty = TextBox { runs: vec![], ..text.clone() };
        assert!(text_box(8, &empty, &place).is_none());
        let broken = TextBox { area: [f64::NAN, 0.0, 1.0, 1.0], ..text };
        assert!(text_box(9, &broken, &place).is_none());
    }

    /// A run's font: the first of its list that Windows or Office has, else its kind's there,
    /// else the first named.
    #[test]
    fn a_runs_font_is_one_powerpoint_has() {
        assert_eq!(typeface(r#""Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", sans-serif"#).as_deref(), Some("Yu Gothic UI"));
        assert_eq!(typeface(r#""Hiragino Mincho ProN", "Noto Serif JP", serif"#).as_deref(), Some("Yu Mincho"));
        assert_eq!(typeface("ui-monospace, monospace").as_deref(), Some("Consolas"));
        assert_eq!(typeface("'Inter', Arial").as_deref(), Some("Arial"));
        assert_eq!(typeface("\"My Brand\"").as_deref(), Some("My Brand"));
        assert_eq!(typeface(""), None);
    }

    /// A Word file is made of a design's HTML by LibreOffice, where the machine has it.
    #[test]
    fn a_designs_html_becomes_a_docx() {
        if !crate::common::converter::can_start() || !crate::common::converter::installed("soffice") {
            return;
        }
        let docx = docx_of("<!doctype html><html><body><h1>見出し</h1><p>Hello docx export</p></body></html>").unwrap();
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(docx)).unwrap();
        let mut document = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("word/document.xml").unwrap(), &mut document).unwrap();
        assert!(document.contains("Hello docx export") && document.contains("見出し"), "{document}");
    }
}
