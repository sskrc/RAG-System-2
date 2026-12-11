//! The deck again with the lifted words emptied (pptx-into-design-2026-12-11.md, step 1):
//! what LibreOffice draws as the slides' pictures, so a word is in its block or in the
//! picture, never in both.
//!
//! Only the text of each lifted `a:t` goes: the part's bytes are cut where the parser said
//! the words lie (`Node::range`), and nothing else of the XML is written anew, so its
//! prefixes and `mc:Ignorable` stay as they were (research §2.3: emptying them moved
//! nothing that is not words). The parts not changed are copied as they are stored.

use std::io::{Read, Seek, Write};
use std::ops::Range;

/// `text` with the bytes of each of `ranges` taken out. The ranges do not overlap.
pub(super) fn emptied(text: &str, ranges: &[Range<usize>]) -> String {
    let mut ranges = ranges.to_vec();
    ranges.sort_by_key(|range| range.start);
    let mut out = String::with_capacity(text.len());
    let mut from = 0;
    for range in ranges {
        if range.start < from || range.end > text.len() {
            continue;
        }
        out.push_str(&text[from..range.start]);
        from = range.end;
    }
    out.push_str(&text[from..]);
    out
}

/// The deck in `reader` written to `to`, each part named in `changed` with its new text,
/// every other part copied as it was stored.
pub(super) fn write_deck<R: Read + Seek, W: Write + Seek>(reader: R, to: W, changed: &[(String, String)]) -> Result<(), String> {
    let mut archive = crate::common::zip_open::open(reader).map_err(|error| format!("PPTX を開けませんでした ({error})"))?;
    let mut writer = zip::ZipWriter::new(to);
    let failed = |error: zip::result::ZipError| format!("文字を空にした PPTX を書けませんでした ({error})");
    for index in 0..archive.len() {
        let entry = archive.by_index_raw(index).map_err(failed)?;
        let name = entry.name().map_err(failed)?.into_owned();
        match changed.iter().find(|(part, _)| *part == name) {
            Some((_, text)) => {
                drop(entry);
                let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
                writer.start_file(name.as_str(), options).map_err(failed)?;
                writer.write_all(text.as_bytes()).map_err(|error| format!("文字を空にした PPTX を書けませんでした ({error})"))?;
            }
            None => writer.raw_copy_file(entry).map_err(failed)?,
        }
    }
    writer.finish().map_err(failed)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_ranges_go() {
        let text = "<a:t>one</a:t><a:t>two &amp; three</a:t>";
        assert_eq!(emptied(text, &[19..34, 5..8]), "<a:t></a:t><a:t></a:t>");
        assert_eq!(emptied(text, &[]), text);
    }
}
