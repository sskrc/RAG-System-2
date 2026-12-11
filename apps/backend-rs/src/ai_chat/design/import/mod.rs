//! A slide deck made a new design (pptx-into-design-2026-12-11.md, Issue #39): each slide a
//! sheet of the page, its picture behind (the slide drawn without the words lifted out of
//! it), each shape's words a block placed on it that the user types over and the model
//! mends with `design_update`. What is written out of the design is what it always is
//! (`export.rs`): the deck is never written back as PowerPoint's shapes (decided 2026-11-23).
//!
//! - `deck.rs` opens the deck and reads its parts; `text.rs` lifts the words of each slide;
//!   `blank.rs` writes the deck again with those words emptied; `render.rs` draws that as
//!   the slides' pictures; `html.rs` writes the page.
//! - A `pptx` and its kin (`ppsx`, `potx`, `pptm`, `potm`) are read as they are, their
//!   macros never run; a `ppt`, a `pps` or an `odp` is made a `pptx` by soffice first.
//!   Every program runs as a converter, without the network, in one workspace (`document_pages`).

mod blank;
mod deck;
mod html;
mod render;
mod text;

use crate::common::converter::Workspace;
use ai_harness::{ImportedDeck, OutlineRow, SlidePicture};
use deck::DeckParts;
use std::path::{Path, PathBuf};

/// The decks that are read as they are.
const READ_AS_THEY_ARE: [&str; 5] = ["pptx", "ppsx", "potx", "pptm", "potm"];
/// The decks soffice makes a `pptx` first.
const MADE_PPTX_FIRST: [&str; 3] = ["ppt", "pps", "odp"];
/// The most slides one design takes in: the design's pictures (`designImages.ts`,
/// `design_view.rs`) and the sheets an export writes (`export.rs` `MAX_SHEETS`).
pub(crate) const MAX_SLIDES: usize = 60;
/// How many characters of a block's words the model is told in the outline.
const EXCERPT_CHARS: usize = 60;

/// Whether a file of `extension` can be made a design.
pub(crate) fn takes(extension: &str) -> bool {
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    READ_AS_THEY_ARE.contains(&extension.as_str()) || MADE_PPTX_FIRST.contains(&extension.as_str())
}

/// The deck at `path` (of type `extension`) made a design titled `title`: its slides
/// `slides` (from 1, both ends; all when none), the hidden ones left out. Converters run on
/// a blocking thread.
pub(crate) async fn import_deck(path: PathBuf, extension: String, title: String, slides: Option<(usize, usize)>) -> Result<ImportedDeck, String> {
    tokio::task::spawn_blocking(move || import_blocking(&path, &extension, &title, slides))
        .await
        .map_err(|error| format!("スライドを読み込む処理が終わりませんでした: {error}"))?
}

fn import_blocking(path: &Path, extension: &str, title: &str, slides: Option<(usize, usize)>) -> Result<ImportedDeck, String> {
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    if !takes(&extension) {
        return Err(format!("{extension} はデザインに読み込めません (読めるのは {} です)", READ_AS_THEY_ARE.iter().chain(&MADE_PPTX_FIRST).copied().collect::<Vec<_>>().join("・")));
    }
    if let Some((first, last)) = slides {
        if first == 0 || last < first {
            return Err(format!("slides の範囲 {first}-{last} が正しくありません (例: \"1-20\")"));
        }
    }
    let workspace = Workspace::new().map_err(|error| format!("作業場所を作れませんでした: {error}"))?;
    let deck_file = if MADE_PPTX_FIRST.contains(&extension.as_str()) {
        let input = format!("input.{extension}");
        workspace.copy_in(path, &input).map_err(|error| format!("スライドを写せませんでした: {error}"))?;
        let made = crate::common::document_pages::convert(&workspace, &input, "pptx", "pptx")?;
        workspace.open(&made).map_err(|error| format!("PPTX にしたものを開けませんでした: {error}"))?
    } else {
        std::fs::File::open(path).map_err(|error| format!("スライドを開けませんでした: {error}"))?
    };
    let reader = || deck_file.try_clone().map(std::io::BufReader::new).map_err(|error| format!("スライドを開けませんでした: {error}"));
    let converted = convert_deck(reader()?, title, slides)?;
    // The deck again, its lifted words emptied, in the workspace.
    let blanked = "blank.pptx";
    {
        let file = workspace.create_file(blanked).map_err(|error| format!("作業場所に書けませんでした: {error}"))?;
        blank::write_deck(reader()?, std::io::BufWriter::new(file), &converted.changed)?;
    }
    let pictures = render::pictures(&workspace, blanked, &converted.numbers)?;
    Ok(ImportedDeck {
        html: converted.page,
        pictures: pictures.into_iter().map(|picture| SlidePicture { slide: picture.slide, bytes: picture.bytes, mime: picture.mime }).collect(),
        outline: converted.outline,
        left_in_pictures: left_in_pictures(&converted.left),
        hidden: converted.hidden,
        total: converted.total,
    })
}

/// A deck read and its words lifted: the page, what the model is told, the slides taken
/// (their numbers, in order), and each changed part's text with the lifted words emptied.
struct Converted {
    page: String,
    outline: Vec<OutlineRow>,
    left: text::LeftInPictures,
    hidden: Vec<usize>,
    total: usize,
    numbers: Vec<usize>,
    changed: Vec<(String, String)>,
}

/// The deck in `reader` read, its slides `slides` lifted into the page titled `title`.
fn convert_deck<R: std::io::Read + std::io::Seek>(reader: R, title: &str, slides: Option<(usize, usize)>) -> Result<Converted, String> {
    let wanted = |number: usize| slides.is_none_or(|(first, last)| (first..=last).contains(&number));
    let parts = DeckParts::read(reader, wanted)?;
    let total = parts.slides.len();
    if let Some((first, _)) = slides {
        if first > total {
            return Err(format!("{first} 枚目はありません (全 {total} 枚)"));
        }
    }
    let deck = parts.parse()?;
    let lifted = text::lift(&deck, wanted);
    if lifted.slides.is_empty() {
        return Err("読み込める (隠していない) スライドがありません".to_string());
    }
    if lifted.slides.len() > MAX_SLIDES {
        return Err(format!(
            "見えるスライドが {} 枚あります。1 つのデザインに読み込めるのは {MAX_SLIDES} 枚までです。slides で範囲を選んでください (例: \"1-{MAX_SLIDES}\")",
            lifted.slides.len()
        ));
    }
    let changed = lifted
        .blanks
        .iter()
        .filter_map(|(part, ranges)| Some((part.clone(), blank::emptied(parts.text_of(part)?, ranges))))
        .collect();
    let (width, height) = (deck.width as f64 / text::EMU_PX, deck.height as f64 / text::EMU_PX);
    let page = html::page(title, width, height, &lifted.slides);
    let outline = lifted
        .slides
        .iter()
        .flat_map(|slide| slide.blocks.iter().map(move |block| OutlineRow { slide: slide.number, id: block.id.clone(), excerpt: excerpt(&block.text) }))
        .collect();
    let numbers = lifted.slides.iter().map(|slide| slide.number).collect();
    Ok(Converted { page, outline, left: lifted.left, hidden: lifted.hidden, total, numbers, changed })
}

/// A block's first words, on one line.
fn excerpt(text: &str) -> String {
    let line = text.split('\n').map(str::trim).filter(|line| !line.is_empty()).collect::<Vec<_>>().join(" / ");
    let mut cut: String = line.chars().take(EXCERPT_CHARS).collect();
    if line.chars().count() > EXCERPT_CHARS {
        cut.push('…');
    }
    cut
}

/// What stays in the pictures, in the model's words, the kinds there are none of left out.
fn left_in_pictures(left: &text::LeftInPictures) -> Vec<(String, usize)> {
    [
        ("表", left.tables),
        ("グラフ", left.charts),
        ("SmartArt", left.diagrams),
        ("その他の埋め込み", left.frames),
        ("写真・画像", left.pictures),
        ("回転した文字", left.turned),
        ("縦書きの文字", left.vertical),
        ("互換用の部品の中の文字", left.alternate),
        ("番号・日付の欄", left.fields),
    ]
    .into_iter()
    .filter(|(_, count)| *count > 0)
    .map(|(label, count)| (label.to_string(), count))
    .collect()
}

/// The app's converters lent to the chat's `design_import`.
pub(crate) struct FsImports;

#[async_trait::async_trait]
impl ai_harness::DesignImports for FsImports {
    async fn import(&self, path: &Path, extension: &str, title: &str, slides: Option<(usize, usize)>) -> Result<ImportedDeck, String> {
        import_deck(path.to_path_buf(), extension.to_string(), title.to_string(), slides).await
    }
}

#[cfg(test)]
mod tests;
