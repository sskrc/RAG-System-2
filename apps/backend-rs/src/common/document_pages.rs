//! The pages of a document (PDF, Office, OpenDocument) as pictures and words,
//! for a model to look at (chat-attachments-documents-office-2026-11-29.md B2).
//!
//! The words of a slide deck say little of it: its layout, charts and
//! pictures are what it is. A page is drawn by poppler's `pdftoppm` as a JPEG
//! no larger than the edge asked for; an Office document is made a PDF by
//! `soffice --convert-to pdf` first. Every program runs as a converter (a uid
//! of its own, no network: `common::converter`), in one workspace, so the
//! picture a model's server decodes is one our converter wrote, never the
//! document's own bytes (security-review-2026-10-07.md SC-25).

use crate::common::converter::{Converter, Workspace};
use crate::common::view_region::Region;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

/// The most one page's picture may be when it is read back.
const PAGE_MAX_BYTES: u64 = 8 * 1024 * 1024;
/// The most of the PDF's words read back.
const WORDS_MAX_BYTES: usize = 8 * 1024 * 1024;
/// How long one document's conversion to PDF may take.
const CONVERT_LIMIT: Duration = Duration::from_secs(180);
/// How long the drawing of the pages, and the reading of the words, may take.
const DRAW_LIMIT: Duration = Duration::from_secs(120);

/// One page drawn.
#[derive(Debug, Clone)]
pub struct Page {
    /// From 1.
    pub number: usize,
    /// A JPEG.
    pub jpeg: Vec<u8>,
    /// What the page says, as pdftotext reads it.
    pub words: String,
}

/// The pages drawn of a document, and how many it has.
#[derive(Debug, Clone)]
pub struct Pages {
    pub total: usize,
    pub pages: Vec<Page>,
}

/// Whether the pages of a file of `extension` can be drawn: a PDF, and the
/// documents soffice opens (Office, OpenDocument, RTF).
pub fn can_draw(extension: &str) -> bool {
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    extension == "pdf" || crate::common::media_types::is_document_extension(&extension)
}

/// What a model is told of the number of pages of a document of `extension`
/// that is made a PDF first (an Office or OpenDocument file): the count is our
/// converter's layout, and the app that shows it lays it out with other fonts
/// and another version. A Word file was "10 頁" in the chat and 11 in the
/// preview (Issue #24, github-issues-19-30-2026-12-04.md). Empty for a PDF,
/// whose pages are its own.
pub fn page_count_note(extension: &str) -> &'static str {
    if extension.trim_start_matches('.').eq_ignore_ascii_case("pdf") {
        ""
    } else {
        " 全頁数は、このサーバーで PDF に変換したときの数です。表示する道具 (Office・プレビュー) のフォントや版によって 1〜2 頁ずれることがあるので、頁数を答えるときはその旨を添えてください。"
    }
}

/// Pages `first..=last` (from 1; cut to the pages there are) of the document
/// at `path`, of type `extension`, each no larger than `edge` on its longer
/// side. Blocking: soffice and pdftoppm run up to their limits.
pub fn draw_pages(path: &Path, extension: &str, first: usize, last: usize, edge: u32) -> Result<Pages, String> {
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    if !can_draw(&extension) {
        return Err(format!("{extension} の頁は描けません"));
    }
    let workspace = Workspace::new().map_err(|error| format!("作業場所を作れませんでした: {error}"))?;
    // The converters read by name: the copy is `input.<ext>`, whatever the
    // file is kept as.
    let input = format!("input.{extension}");
    workspace.copy_in(path, &input).map_err(|error| format!("文書を写せませんでした: {error}"))?;
    if extension != "pdf" {
        to_pdf(&workspace, &input)?;
    }
    let words = pdf_words(&workspace)?;
    let total = words.len();
    if total == 0 {
        return Err("頁がありません".to_string());
    }
    let first = first.max(1);
    let last = last.min(total);
    if first > last {
        return Err(format!("{first} 頁はありません (全 {total} 頁)"));
    }
    draw(&workspace, "input.pdf", first, last, Size::Edge(edge), PAGE_FORMAT, "page")?;
    let mut drawn: Vec<(usize, String)> = workspace
        .names()
        .map_err(|error| format!("描いた頁を読めませんでした: {error}"))?
        .into_iter()
        .filter_map(|name| page_number(&name).map(|number| (number, name)))
        .filter(|(number, _)| (first..=last).contains(number))
        .collect();
    drawn.sort();
    let mut pages = Vec::with_capacity(drawn.len());
    for (number, name) in drawn {
        let jpeg = workspace.read(&name, PAGE_MAX_BYTES).map_err(|error| format!("{number} 頁を読めませんでした: {error}"))?;
        pages.push(Page { number, jpeg, words: words.get(number - 1).cloned().unwrap_or_default() });
    }
    if pages.is_empty() {
        return Err("頁を描けませんでした".to_string());
    }
    Ok(Pages { total, pages })
}

/// [`draw_pages`] on a blocking thread.
pub async fn draw_pages_async(path: std::path::PathBuf, extension: String, first: usize, last: usize, edge: u32) -> Result<Pages, String> {
    tokio::task::spawn_blocking(move || draw_pages(&path, &extension, first, last, edge))
        .await
        .map_err(|error| format!("頁を描く処理が終わりませんでした: {error}"))?
}

/// The most a part of a page is magnified to: past it the picture of a small
/// part is left smaller than the edge asked for, not drawn at a resolution no
/// document holds.
const MAX_DPI: f64 = 1200.0;

/// A part of one page drawn.
#[derive(Debug, Clone)]
pub struct PagePart {
    /// The page, from 1.
    pub number: usize,
    /// How many pages the document has.
    pub total: usize,
    /// A JPEG of the part, its longer side `edge` (less when the part is so
    /// small that [`MAX_DPI`] holds it).
    pub jpeg: Vec<u8>,
    /// What the whole page says.
    pub words: String,
    /// The resolution it was drawn at, in dots per inch.
    pub dpi: u32,
}

/// The part `region` (ratios of the page as it is shown, turned as the
/// document says) of page `number` of the document at `path`, drawn anew at
/// the resolution that makes its longer side `edge`: not cut from a picture of
/// the whole page, so small words in it can be read
/// (chat-view-file-as-image-2026-12-01.md V1). Blocking.
pub fn draw_page_part(path: &Path, extension: &str, number: usize, region: Region, edge: u32) -> Result<PagePart, String> {
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    if !can_draw(&extension) {
        return Err(format!("{extension} の頁は描けません"));
    }
    let workspace = Workspace::new().map_err(|error| format!("作業場所を作れませんでした: {error}"))?;
    let input = format!("input.{extension}");
    workspace.copy_in(path, &input).map_err(|error| format!("文書を写せませんでした: {error}"))?;
    if extension != "pdf" {
        to_pdf(&workspace, &input)?;
    }
    let words = pdf_words(&workspace)?;
    let total = words.len();
    if total == 0 {
        return Err("頁がありません".to_string());
    }
    let number = number.max(1);
    if number > total {
        return Err(format!("{number} 頁はありません (全 {total} 頁)"));
    }
    let (width, height) = page_points(&workspace, number)?;
    let crop = Crop::of(region, width, height, edge);
    let mut command = Converter::in_workspace("pdftoppm", &workspace);
    command.args([
        "-f",
        &number.to_string(),
        "-l",
        &number.to_string(),
        "-r",
        &format!("{:.3}", crop.dpi),
        "-x",
        &crop.x.to_string(),
        "-y",
        &crop.y.to_string(),
        "-W",
        &crop.width.to_string(),
        "-H",
        &crop.height.to_string(),
        "-singlefile",
        "-jpeg",
        "-jpegopt",
        "quality=88",
        "input.pdf",
        "part",
    ]);
    let output = command.run_blocking(DRAW_LIMIT).map_err(|error| format!("pdftoppm {error}"))?;
    if !output.status.success() {
        return Err(format!("頁を描けませんでした: {}", last_line(&output.stderr)));
    }
    let jpeg = workspace.read("part.jpg", PAGE_MAX_BYTES).map_err(|error| format!("{number} 頁を読めませんでした: {error}"))?;
    Ok(PagePart { number, total, jpeg, words: words[number - 1].clone(), dpi: crop.dpi.round() as u32 })
}

/// [`draw_page_part`] on a blocking thread.
pub async fn draw_page_part_async(path: std::path::PathBuf, extension: String, number: usize, region: Region, edge: u32) -> Result<PagePart, String> {
    tokio::task::spawn_blocking(move || draw_page_part(&path, &extension, number, region, edge))
        .await
        .map_err(|error| format!("頁を描く処理が終わりませんでした: {error}"))?
}

/// The size of page `number` of `input.pdf` in points, turned as it is shown:
/// the page drawn at 72 dots per inch (a point a pixel), in grey, and its
/// size read from the picture's head. poppler's own `pdfinfo` is not one of
/// the converters' programs.
fn page_points(workspace: &Arc<Workspace>, number: usize) -> Result<(f64, f64), String> {
    let mut command = Converter::in_workspace("pdftoppm", workspace);
    command.args(["-f", &number.to_string(), "-l", &number.to_string(), "-r", "72", "-gray", "-singlefile", "input.pdf", "size"]);
    let output = command.run_blocking(DRAW_LIMIT).map_err(|error| format!("pdftoppm {error}"))?;
    if !output.status.success() {
        return Err(format!("頁の大きさを測れませんでした: {}", last_line(&output.stderr)));
    }
    let picture = workspace.read("size.pgm", PAGE_MAX_BYTES * 4).map_err(|error| format!("頁の大きさを測れませんでした: {error}"))?;
    pnm_size(&picture).map(|(width, height)| (f64::from(width), f64::from(height))).ok_or_else(|| "頁の大きさを測れませんでした".to_string())
}

/// The width and height a binary PNM's head (`P5\n<w> <h>\n<max>\n`) gives,
/// comments (`#` to the end of the line) left out.
fn pnm_size(bytes: &[u8]) -> Option<(u32, u32)> {
    let head = bytes.get(..bytes.len().min(512))?;
    if !head.starts_with(b"P5") && !head.starts_with(b"P6") {
        return None;
    }
    let mut fields = Vec::new();
    let mut at = 2;
    while fields.len() < 2 && at < head.len() {
        match head[at] {
            b'#' => {
                while at < head.len() && head[at] != b'\n' {
                    at += 1;
                }
            }
            byte if byte.is_ascii_digit() => {
                let start = at;
                while at < head.len() && head[at].is_ascii_digit() {
                    at += 1;
                }
                fields.push(std::str::from_utf8(&head[start..at]).ok()?.parse::<u32>().ok()?);
                continue;
            }
            byte if byte.is_ascii_whitespace() => {}
            _ => return None,
        }
        at += 1;
    }
    match fields[..] {
        [width, height] if width > 0 && height > 0 => Some((width, height)),
        _ => None,
    }
}

/// Where pdftoppm cuts a part of a page `width` × `height` points: the
/// resolution that makes the part's longer side `edge` pixels (no more than
/// [`MAX_DPI`]), and the part in pixels at it.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Crop {
    dpi: f64,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

impl Crop {
    fn of(region: Region, width: f64, height: f64, edge: u32) -> Crop {
        let longest = (region.width * width).max(region.height * height).max(1e-6);
        let dpi = (f64::from(edge) * 72.0 / longest).min(MAX_DPI);
        let scale = dpi / 72.0;
        // poppler rounds a page's pixels up; the float's own error is not a pixel more.
        let (page_width, page_height) = ((width * scale - 1e-6).ceil().max(1.0), (height * scale - 1e-6).ceil().max(1.0));
        let x = (region.x * width * scale).floor().clamp(0.0, page_width - 1.0);
        let y = (region.y * height * scale).floor().clamp(0.0, page_height - 1.0);
        let part_width = (region.width * width * scale).round().clamp(1.0, page_width - x);
        let part_height = (region.height * height * scale).round().clamp(1.0, page_height - y);
        Crop { dpi, x: x as u32, y: y as u32, width: part_width as u32, height: part_height as u32 }
    }
}

/// soffice's `--convert-to` for a PDF of every page as it is shown.
pub(crate) const PDF: &str = "pdf";

/// `input` converted by soffice, in the workspace, as `convert_to` says (`pdf`, a PDF
/// filter with its options, `pptx`): the file it wrote, `input`'s stem with `extension`.
/// Its profile is new, in the workspace, each run (SC-15), as for its words (`document_text`).
pub(crate) fn convert(workspace: &Arc<Workspace>, input: &str, convert_to: &str, extension: &str) -> Result<String, String> {
    let mut command = Converter::in_workspace("soffice", workspace);
    command.args(["-env:UserInstallation=file://$HOME/profile", "--headless", "--convert-to", convert_to, "--outdir", ".", input]);
    let output = command.run_blocking(CONVERT_LIMIT).map_err(|error| format!("soffice {error}"))?;
    let made = format!("{}.{extension}", input.rsplit_once('.').map_or(input, |(stem, _)| stem));
    if !output.status.success() || workspace.open(&made).is_err() {
        return Err(format!("{} にできませんでした: {}", extension.to_ascii_uppercase(), last_line(&output.stderr)));
    }
    Ok(made)
}

/// `input` made `input.pdf` by soffice, in the workspace.
fn to_pdf(workspace: &Arc<Workspace>, input: &str) -> Result<(), String> {
    convert(workspace, input, PDF, "pdf").map(drop)
}

/// The words of each page of `input.pdf`: pdftotext ends each page with a form feed.
fn pdf_words(workspace: &Arc<Workspace>) -> Result<Vec<String>, String> {
    let mut command = Converter::in_workspace("pdftotext", workspace);
    command.limit_stdout(WORDS_MAX_BYTES).args(["-layout", "-enc", "UTF-8", "input.pdf", "-"]);
    let output = command.run_blocking(DRAW_LIMIT).map_err(|error| format!("pdftotext {error}"))?;
    if !output.status.success() {
        return Err(format!("PDF を読めませんでした: {}", last_line(&output.stderr)));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut pages: Vec<String> = text.split('\u{c}').map(|page| page.trim().to_string()).collect();
    // The text ends with a form feed: what follows the last is no page.
    if pages.last().is_some_and(String::is_empty) {
        pages.pop();
    }
    Ok(pages)
}

/// How large pdftoppm draws a page.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Size {
    /// The longer side, in pixels.
    Edge(u32),
    /// Dots per inch (a point is 1/72 inch).
    Dpi(f64),
}

/// What pdftoppm writes a page as.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Format {
    /// At a quality (0 to 100).
    Jpeg(u8),
    Png,
}

impl Format {
    /// The extension pdftoppm gives the files.
    pub(crate) fn extension(self) -> &'static str {
        match self {
            Format::Jpeg(_) => "jpg",
            Format::Png => "png",
        }
    }
}

/// Pages `first..=last` of `pdf` as `<prefix>-<n>.<jpg|png>` in the workspace.
pub(crate) fn draw(workspace: &Arc<Workspace>, pdf: &str, first: usize, last: usize, size: Size, format: Format, prefix: &str) -> Result<(), String> {
    let mut command = Converter::in_workspace("pdftoppm", workspace);
    command.args(["-f", &first.to_string(), "-l", &last.to_string()]);
    match size {
        Size::Edge(edge) => command.args(["-scale-to", &edge.to_string()]),
        Size::Dpi(dpi) => command.args(["-r", &format!("{dpi:.3}")]),
    };
    match format {
        Format::Jpeg(quality) => command.args(["-jpeg", "-jpegopt", &format!("quality={quality}")]),
        Format::Png => command.arg("-png"),
    };
    command.args([pdf, prefix]);
    let output = command.run_blocking(DRAW_LIMIT).map_err(|error| format!("pdftoppm {error}"))?;
    if !output.status.success() {
        return Err(format!("頁を描けませんでした: {}", last_line(&output.stderr)));
    }
    Ok(())
}

/// The page a picture pdftoppm wrote is of: `page-7.jpg`, `page-07.jpg` (it
/// pads the number to the digits of the last page).
pub(crate) fn drawn_page(name: &str, prefix: &str, format: Format) -> Option<usize> {
    name.strip_prefix(prefix)?.strip_prefix('-')?.strip_suffix(format.extension())?.strip_suffix('.')?.parse().ok()
}

fn page_number(name: &str) -> Option<usize> {
    drawn_page(name, "page", PAGE_FORMAT)
}

/// How a page a model looks at is drawn.
const PAGE_FORMAT: Format = Format::Jpeg(85);

fn last_line(stderr: &[u8]) -> String {
    String::from_utf8_lossy(stderr).lines().rev().map(str::trim).find(|line| !line.is_empty()).unwrap_or("").chars().take(300).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pictures_page_is_read_from_its_name() {
        assert_eq!(page_number("page-7.jpg"), Some(7));
        assert_eq!(page_number("page-012.jpg"), Some(12));
        assert_eq!(page_number("page-x.jpg"), None);
        assert_eq!(page_number("input.pdf"), None);
        assert_eq!(drawn_page("png-03.png", "png", Format::Png), Some(3));
        assert_eq!(drawn_page("png-03.png", "jpg", Format::Jpeg(80)), None);
    }

    #[test]
    fn a_pdf_and_the_documents_soffice_opens_are_drawn() {
        for extension in ["pdf", "PPTX", ".docx", "xlsx", "odp", "ppt"] {
            assert!(can_draw(extension), "{extension}");
        }
        for extension in ["png", "txt", "zip", ""] {
            assert!(!can_draw(extension), "{extension}");
        }
    }

    /// A real PDF's pages, drawn as converters do: where the machine has
    /// poppler (the dev container, the installed server).
    #[test]
    fn a_pdfs_pages_come_out_as_pictures_with_their_words() {
        if !crate::common::converter::can_start() || which("pdftoppm").is_none() || which("pdftotext").is_none() {
            return;
        }
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "pages").unwrap();
        let path = dir.path().join("doc");
        std::fs::write(&path, crate::common::document_text::pdf_saying("Hello pages")).unwrap();
        let pages = draw_pages(&path, "pdf", 1, 5, 400).unwrap();
        assert_eq!(pages.total, 1);
        assert_eq!(pages.pages.len(), 1);
        assert_eq!(pages.pages[0].number, 1);
        assert!(pages.pages[0].jpeg.starts_with(&[0xFF, 0xD8]), "a JPEG");
        assert!(pages.pages[0].words.contains("Hello pages"), "{}", pages.pages[0].words);
        assert!(draw_pages(&path, "pdf", 3, 4, 400).unwrap_err().contains("3 頁はありません"));
    }

    /// A document soffice opens is made a PDF first, then drawn: where the
    /// machine has soffice.
    #[test]
    fn an_office_documents_pages_come_out_through_a_pdf() {
        if !crate::common::converter::can_start() || which("soffice").is_none() || which("pdftoppm").is_none() {
            return;
        }
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "pages").unwrap();
        // Kept under an id, with no extension, as a chat file is.
        let path = dir.path().join("0123abcd");
        std::fs::write(&path, br"{\rtf1\ansi Hello office pages\par}").unwrap();
        let pages = draw_pages(&path, "rtf", 1, 6, 400).unwrap();
        assert_eq!(pages.total, 1);
        assert!(pages.pages[0].jpeg.starts_with(&[0xFF, 0xD8]), "a JPEG");
        assert!(pages.pages[0].words.contains("Hello office pages"), "{}", pages.pages[0].words);
    }

    #[test]
    fn a_pnm_head_gives_its_size() {
        assert_eq!(pnm_size(b"P5\n595 842\n255\n\0\0"), Some((595, 842)));
        assert_eq!(pnm_size(b"P5 # poppler\n12\n34 255\n"), Some((12, 34)));
        assert_eq!(pnm_size(b"P6\n# c\n7 9\n255\n"), Some((7, 9)));
        assert_eq!(pnm_size(b"\xFF\xD8 not one"), None);
        assert_eq!(pnm_size(b"P5\n0 10\n255\n"), None);
    }

    /// The part's longer side is the edge: a quarter of an A4 page is drawn
    /// at twice the resolution of the whole page.
    #[test]
    fn a_part_is_drawn_at_the_resolution_that_fills_the_edge() {
        let whole = Crop::of(Region::WHOLE, 595.0, 842.0, 1024);
        assert_eq!(whole.height, 1024);
        assert_eq!((whole.x, whole.y), (0, 0));
        let quarter = Crop::of(Region { x: 0.5, y: 0.5, width: 0.5, height: 0.5 }, 595.0, 842.0, 1024);
        assert!((quarter.dpi - whole.dpi * 2.0).abs() < 1e-9, "{quarter:?} {whole:?}");
        assert_eq!(quarter.height, 1024);
        assert_eq!(quarter.x, (0.5 * 595.0 * quarter.dpi / 72.0).floor() as u32);
        // A tiny part stops at the most resolution, smaller than the edge.
        let tiny = Crop::of(Region { x: 0.0, y: 0.0, width: 0.01, height: 0.01 }, 595.0, 842.0, 1024);
        assert_eq!(tiny.dpi, MAX_DPI);
        assert!(tiny.width < 1024 && tiny.width >= 1);
        // The part never passes the page's edge.
        let edge = Crop::of(Region { x: 0.9, y: 0.9, width: 0.1, height: 0.1 }, 595.0, 842.0, 1024);
        let page = (595.0 * edge.dpi / 72.0 - 1e-6).ceil() as u32;
        assert!(edge.x + edge.width <= page, "{edge:?}");
    }

    /// A part of a real PDF's page: where the machine has poppler.
    #[test]
    fn a_part_of_a_pdfs_page_comes_out_as_a_picture() {
        if !crate::common::converter::can_start() || which("pdftoppm").is_none() || which("pdftotext").is_none() {
            return;
        }
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "pages").unwrap();
        let path = dir.path().join("doc");
        std::fs::write(&path, crate::common::document_text::pdf_saying("Hello part")).unwrap();
        let part = draw_page_part(&path, "pdf", 1, Region { x: 0.0, y: 0.0, width: 0.5, height: 0.25 }, 600).unwrap();
        assert_eq!((part.number, part.total), (1, 1));
        assert!(part.jpeg.starts_with(&[0xFF, 0xD8]), "a JPEG");
        let picture = image::load_from_memory(&part.jpeg).unwrap();
        assert_eq!(picture.width().max(picture.height()), 600, "{}x{}", picture.width(), picture.height());
        assert!(part.words.contains("Hello part"));
        assert!(draw_page_part(&path, "pdf", 2, Region::WHOLE, 600).unwrap_err().contains("2 頁はありません"));
    }

    fn which(program: &str) -> Option<std::path::PathBuf> {
        std::env::split_paths(&std::env::var_os("PATH")?).map(|dir| dir.join(program)).find(|path| path.exists())
    }
}
