//! A person's correction of what the models read off a file: one line of a
//! transcript, or one block of the text of a picture.
//!
//! The corrected copy keeps the shape of the reading it corrects
//! (`media_transcriptions.transcription_json`), so whatever reads the one
//! reads the other. This is the edit alone, on the JSON; where the copy is
//! kept, and which of the two a reader is given, is the store's
//! (`media_word_corrections`, word-corrections-2026-12-28.md).

use serde::Deserialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

/// The longest text one edit may write.
pub const EDIT_TEXT_MAX_CHARS: usize = 20_000;

/// One edit: what stands at `at` is `text` from now on.
#[derive(Debug, Clone, Deserialize)]
pub struct WordEdit {
    /// Where in the reading, as the path of the item in its JSON:
    /// `/chunks/3`, `/layout/paragraphs/0`, `/layout/tables/0/cells/4`,
    /// `/layout/figures/1/paragraphs/0`, `/layout/words/7`.
    pub at: String,
    /// The last of the chunks the edit covers, when they are several: they
    /// become one, from the first one's start to this one's end.
    #[serde(default)]
    pub through: Option<usize>,
    /// What the editor was shown there. An edit of words that are no longer
    /// the ones there is refused, not written over them.
    pub was: String,
    /// What it says instead; empty takes the item out.
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EditRefusal {
    /// `at` names nothing an edit may change.
    NoSuchPlace,
    /// Something else is written there than the editor was shown.
    Changed,
    TooLong,
}

/// The keys an item's text is under (the OCR writes `contents` for a block
/// and `content` for a word).
const TEXT_KEYS: [&str; 3] = ["contents", "content", "text"];

/// `reading` with `edit` made.
pub fn apply(reading: &Value, edit: &WordEdit) -> Result<Value, EditRefusal> {
    if edit.text.chars().count() > EDIT_TEXT_MAX_CHARS {
        return Err(EditRefusal::TooLong);
    }
    let mut corrected = reading.clone();
    let place: Vec<&str> = edit.at.strip_prefix('/').ok_or(EditRefusal::NoSuchPlace)?.split('/').collect();
    let index = |text: &str| text.parse::<usize>().map_err(|_| EditRefusal::NoSuchPlace);
    match place.as_slice() {
        ["chunks", first] => {
            let first = index(first)?;
            edit_chunks(&mut corrected, first, edit.through.unwrap_or(first), edit)?;
        }
        _ if edit.through.is_some() => return Err(EditRefusal::NoSuchPlace),
        ["layout", list @ ("paragraphs" | "words"), at] => edit_block(&mut corrected, &format!("/layout/{list}"), index(at)?, edit)?,
        ["layout", "tables", table, "cells", at] => edit_block(&mut corrected, &format!("/layout/tables/{}/cells", index(table)?), index(at)?, edit)?,
        ["layout", "figures", figure, "paragraphs", at] => edit_block(&mut corrected, &format!("/layout/figures/{}/paragraphs", index(figure)?), index(at)?, edit)?,
        _ => return Err(EditRefusal::NoSuchPlace),
    }
    Ok(corrected)
}

/// The words of a reading and where they are, as one hash: two runs of the
/// models that read the same say the same, whatever else (the model, the
/// time it took) differs.
pub fn reading_hash(reading: &Value) -> String {
    let chunks: Vec<Value> = chunks_of(reading)
        .iter()
        .map(|chunk| Value::Array(["text", "start", "end"].iter().map(|key| chunk.get(*key).cloned().unwrap_or_default()).collect()))
        .collect();
    let said = Value::Array(vec![reading.get("text").cloned().unwrap_or_default(), Value::Array(chunks), reading.get("layout").cloned().unwrap_or_default()]);
    hex::encode(Sha256::digest(said.to_string()))
}

/// Whether the reading is a transcript, whose lines are placed in time.
pub fn is_transcript(reading: &Value) -> bool {
    reading.get("layout").is_none()
}

fn chunks_of(reading: &Value) -> &[Value] {
    reading.get("chunks").and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

fn chunk_text(chunk: &Value) -> &str {
    chunk.get("text").and_then(Value::as_str).unwrap_or_default().trim()
}

/// Whether two texts say the same, however they are broken into lines: the
/// screens join and trim what they show.
fn says_the_same(one: &str, other: &str) -> bool {
    one.chars().filter(|c| !c.is_whitespace()).eq(other.chars().filter(|c| !c.is_whitespace()))
}

fn edit_chunks(reading: &mut Value, first: usize, last: usize, edit: &WordEdit) -> Result<(), EditRefusal> {
    let chunks = chunks_of(reading);
    if first > last || last >= chunks.len() {
        return Err(EditRefusal::NoSuchPlace);
    }
    let standing: String = chunks[first..=last].iter().map(chunk_text).collect();
    if !says_the_same(&standing, &edit.was) {
        return Err(EditRefusal::Changed);
    }
    let said = edit.text.trim();
    let whole = reading.get("text").and_then(Value::as_str).unwrap_or_default();
    let place = place_in_text(whole, chunks, first, last);
    let end = chunks[last].get("end").cloned();
    let mut chunks = chunks.to_vec();
    if said.is_empty() {
        chunks.drain(first..=last);
    } else {
        chunks.drain(first + 1..=last);
        let kept = chunks[first].as_object_mut().ok_or(EditRefusal::NoSuchPlace)?;
        kept.insert("text".to_string(), Value::from(said));
        if let Some(end) = end {
            kept.insert("end".to_string(), end);
        }
    }
    let text = match place {
        Some((from, to)) => format!("{}{said}{}", &whole[..from], &whole[to..]),
        None => chunks.iter().map(chunk_text).filter(|text| !text.is_empty()).collect::<Vec<_>>().join("\n"),
    };
    let root = reading.as_object_mut().ok_or(EditRefusal::NoSuchPlace)?;
    root.insert("text".to_string(), Value::from(text.trim()));
    root.insert("chunk_count".to_string(), Value::from(chunks.len()));
    root.insert("chunks".to_string(), Value::Array(chunks));
    Ok(())
}

/// Where in `whole` the chunks `first..=last` are, when `whole` is the chunks
/// one after another with nothing but spaces between.
fn place_in_text(whole: &str, chunks: &[Value], first: usize, last: usize) -> Option<(usize, usize)> {
    let (mut at, mut from) = (0, None);
    for (index, chunk) in chunks.iter().enumerate().take(last + 1) {
        let said = chunk_text(chunk);
        let begins = at + (whole[at..].len() - whole[at..].trim_start().len());
        if !whole[begins..].starts_with(said) {
            return None;
        }
        if index == first {
            from = Some(begins);
        }
        at = begins + said.len();
    }
    from.map(|from| (from, at))
}

fn edit_block(reading: &mut Value, list: &str, at: usize, edit: &WordEdit) -> Result<(), EditRefusal> {
    let items = reading.pointer_mut(list).and_then(Value::as_array_mut).ok_or(EditRefusal::NoSuchPlace)?;
    let item = items.get_mut(at).and_then(Value::as_object_mut).ok_or(EditRefusal::NoSuchPlace)?;
    let standing = block_text(item);
    if !says_the_same(&standing, &edit.was) {
        return Err(EditRefusal::Changed);
    }
    let area = area_of(item);
    let said = edit.text.trim();
    if said.is_empty() {
        // Not left behind without a text: a reader would take the item's
        // other values (its role, its direction) for the words.
        items.remove(at);
    } else {
        let key = TEXT_KEYS.into_iter().find(|key| item.contains_key(*key)).unwrap_or(TEXT_KEYS[0]);
        TEXT_KEYS.iter().for_each(|other| drop(item.remove(*other)));
        item.insert(key.to_string(), Value::from(said));
    }
    // The single words under a corrected block still say what was misread,
    // and the smallest area under a finger is the one that is picked.
    if list != "/layout/words" {
        if let (Some(area), Some(words)) = (area, reading.pointer_mut("/layout/words").and_then(Value::as_array_mut)) {
            words.retain(|word| !word.as_object().and_then(area_of).is_some_and(|word| area.holds_middle_of(&word)));
        }
    }
    let whole = reading.get("text").and_then(Value::as_str).unwrap_or_default();
    let text = replace_block(whole, &standing, said);
    reading.as_object_mut().ok_or(EditRefusal::NoSuchPlace)?.insert("text".to_string(), Value::from(text));
    Ok(())
}

fn block_text(item: &Map<String, Value>) -> String {
    let said = TEXT_KEYS.iter().find_map(|key| item.get(*key).and_then(Value::as_str)).unwrap_or_default();
    said.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The whole text of the picture, with the block `standing` replaced. The
/// blocks are apart by an empty line, a table's cells by ` | ` and its rows
/// by a line, a figure's paragraphs by a space (the OCR's own composition),
/// so a block is looked for between those before inside a longer one.
fn replace_block(whole: &str, standing: &str, said: &str) -> String {
    if standing.is_empty() {
        return [whole, said].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join("\n\n");
    }
    let bounded = |tight: bool| {
        whole.match_indices(standing).map(|(from, _)| (from, from + standing.len())).find(|(from, to)| {
            let (before, after) = (&whole[..*from], &whole[*to..]);
            if tight {
                (before.is_empty() || before.ends_with('\n') || before.ends_with(" | ")) && (after.is_empty() || after.starts_with('\n') || after.starts_with(" | "))
            } else {
                !before.ends_with(|c: char| !c.is_whitespace()) && !after.starts_with(|c: char| !c.is_whitespace())
            }
        })
    };
    let place = bounded(true).or_else(|| bounded(false)).or_else(|| whole.find(standing).map(|from| (from, from + standing.len())));
    match place {
        Some((from, to)) => format!("{}{said}{}", &whole[..from], &whole[to..]).trim().to_string(),
        None => replace_block(whole, "", said),
    }
}

struct Area {
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
}

impl Area {
    fn holds_middle_of(&self, other: &Area) -> bool {
        let (x, y) = ((other.left + other.right) / 2.0, (other.top + other.bottom) / 2.0);
        x >= self.left && x <= self.right && y >= self.top && y <= self.bottom
    }
}

/// Where an item is, by its `box` or its corner `points`.
fn area_of(item: &Map<String, Value>) -> Option<Area> {
    let numbers = |value: &Value| value.as_array().map(|list| list.iter().filter_map(Value::as_f64).collect::<Vec<_>>());
    if let Some([left, top, right, bottom]) = item.get("box").and_then(numbers).as_deref() {
        return Some(Area { left: *left, top: *top, right: *right, bottom: *bottom });
    }
    let points: Vec<Vec<f64>> = item.get("points")?.as_array()?.iter().filter_map(numbers).filter(|point| point.len() >= 2).collect();
    let first = points.first()?;
    let start = Area { left: first[0], top: first[1], right: first[0], bottom: first[1] };
    Some(points.iter().fold(start, |area, point| Area {
        left: area.left.min(point[0]),
        top: area.top.min(point[1]),
        right: area.right.max(point[0]),
        bottom: area.bottom.max(point[1]),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn edit(at: &str, through: Option<usize>, was: &str, text: &str) -> WordEdit {
        WordEdit { at: at.to_string(), through, was: was.to_string(), text: text.to_string() }
    }

    fn spoken() -> Value {
        json!({
            "text": "はい。 今日は 関司会です。 はい。",
            "chunk_count": 4,
            "chunks": [
                {"text": "はい。", "start": 0.0, "end": 1.0},
                {"text": " 今日は", "start": 1.0, "end": 2.0},
                {"text": " 関司会です。", "start": 2.0, "end": 3.5},
                {"text": "はい。", "start": 4.0, "end": 5.0},
            ],
        })
    }

    #[test]
    fn a_line_of_a_transcript_is_corrected_in_its_place() {
        let corrected = apply(&spoken(), &edit("/chunks/2", None, "関司会です。", "関が司会です。")).unwrap();
        assert_eq!(corrected["chunks"][2], json!({"text": "関が司会です。", "start": 2.0, "end": 3.5}));
        assert_eq!(corrected["text"], "はい。 今日は 関が司会です。 はい。");
        // The same words said twice: the later one is the one corrected.
        let later = apply(&spoken(), &edit("/chunks/3", None, "はい。", "いいえ。")).unwrap();
        assert_eq!(later["text"], "はい。 今日は 関司会です。 いいえ。");
    }

    #[test]
    fn several_chunks_become_one_over_their_whole_time() {
        let corrected = apply(&spoken(), &edit("/chunks/1", Some(2), "今日は関司会です。", "今日は、関が司会です。")).unwrap();
        assert_eq!(corrected["chunks"].as_array().unwrap().len(), 3);
        assert_eq!(corrected["chunks"][1], json!({"text": "今日は、関が司会です。", "start": 1.0, "end": 3.5}));
        assert_eq!((corrected["chunk_count"].clone(), corrected["text"].clone()), (json!(3), json!("はい。 今日は、関が司会です。 はい。")));
    }

    /// Whisper says things over silence; taking the line out leaves the rest,
    /// down to a file in which nothing is said.
    #[test]
    fn an_empty_text_takes_the_line_out() {
        let corrected = apply(&spoken(), &edit("/chunks/0", Some(3), "はい。今日は関司会です。はい。", "  ")).unwrap();
        assert_eq!((corrected["chunks"].clone(), corrected["text"].clone()), (json!([]), json!("")));
        let last = apply(&spoken(), &edit("/chunks/3", None, "はい。", "")).unwrap();
        assert_eq!((last["chunks"].as_array().unwrap().len(), last["text"].clone()), (3, json!("はい。 今日は 関司会です。")));
    }

    /// A text that is not its chunks end to end is made from them again.
    #[test]
    fn a_text_of_another_composition_is_made_from_the_lines() {
        let mut reading = spoken();
        reading["text"] = json!("something else");
        let corrected = apply(&reading, &edit("/chunks/1", None, "今日は", "明日は")).unwrap();
        assert_eq!(corrected["text"], "はい。\n明日は\n関司会です。\nはい。");
    }

    #[test]
    fn an_edit_of_other_words_or_of_no_place_is_refused() {
        for (at, through, was, refusal) in [
            ("/chunks/2", None, "もう直した", EditRefusal::Changed),
            ("/chunks/4", None, "", EditRefusal::NoSuchPlace),
            ("/chunks/2", Some(1), "", EditRefusal::NoSuchPlace),
            ("/chunks/-1", None, "", EditRefusal::NoSuchPlace),
            ("/text", None, "", EditRefusal::NoSuchPlace),
            ("/provider", None, "", EditRefusal::NoSuchPlace),
            ("chunks/2", None, "", EditRefusal::NoSuchPlace),
            ("/layout/paragraphs/0", None, "", EditRefusal::NoSuchPlace),
        ] {
            assert_eq!(apply(&spoken(), &edit(at, through, was, "x")).unwrap_err(), refusal, "{at}");
        }
        let long = "あ".repeat(EDIT_TEXT_MAX_CHARS + 1);
        assert_eq!(apply(&spoken(), &edit("/chunks/2", None, "関司会です。", &long)).unwrap_err(), EditRefusal::TooLong);
    }

    /// The shapes the OCR answers with (yomitoku): a block of the page, a
    /// table's cell, and a figure's own paragraph.
    fn read() -> Value {
        json!({
            "text": "12 請求\n\n品名 | 12\n数量 | 3\n\n図の 12 文字",
            "layout": {
                "paragraphs": [{"box": [0.0, 0.0, 0.5, 0.1], "contents": "12 請求", "direction": "horizontal", "order": 0, "role": "section_headings"}],
                "tables": [{"box": [0.0, 0.2, 1.0, 0.5], "cells": [
                    {"row": 1, "col": 1, "box": [0.0, 0.2, 0.5, 0.3], "contents": "品名"},
                    {"row": 1, "col": 2, "box": [0.5, 0.2, 1.0, 0.3], "contents": "12"},
                ]}],
                "figures": [{"box": [0.0, 0.6, 1.0, 1.0], "paragraphs": [
                    {"box": [0.0, 0.6, 0.3, 0.7], "contents": "図の"},
                    {"box": [0.3, 0.6, 0.6, 0.7], "contents": "12"},
                ]}],
                "words": [
                    {"content": "12", "points": [[0.0, 0.0], [0.1, 0.0], [0.1, 0.1], [0.0, 0.1]]},
                    {"content": "請求", "points": [[0.2, 0.0], [0.4, 0.0], [0.4, 0.1], [0.2, 0.1]]},
                    {"content": "品名", "points": [[0.1, 0.22], [0.3, 0.22], [0.3, 0.28], [0.1, 0.28]]},
                ],
            },
        })
    }

    #[test]
    fn a_block_is_corrected_with_the_words_under_it() {
        let corrected = apply(&read(), &edit("/layout/paragraphs/0", None, "12 請求", "12月 請求書")).unwrap();
        assert_eq!(corrected["layout"]["paragraphs"][0]["contents"], "12月 請求書");
        assert_eq!(corrected["layout"]["paragraphs"][0]["role"], "section_headings");
        assert_eq!(corrected["layout"]["words"].as_array().unwrap().iter().map(|word| word["content"].as_str().unwrap()).collect::<Vec<_>>(), ["品名"]);
        assert_eq!(corrected["text"], "12月 請求書\n\n品名 | 12\n数量 | 3\n\n図の 12 文字");
    }

    /// A cell is found as a cell, not inside a heading that has the same
    /// digits, and a figure's paragraph between spaces.
    #[test]
    fn the_whole_text_changes_where_the_block_is() {
        let cell = apply(&read(), &edit("/layout/tables/0/cells/1", None, "12", "単価")).unwrap();
        assert_eq!(cell["text"], "12 請求\n\n品名 | 単価\n数量 | 3\n\n図の 12 文字");
        assert_eq!(cell["layout"]["tables"][0]["cells"][1]["contents"], "単価");
        let figure = apply(&read(), &edit("/layout/figures/0/paragraphs/0", None, "図の", "地図の")).unwrap();
        assert_eq!(figure["text"], "12 請求\n\n品名 | 12\n数量 | 3\n\n地図の 12 文字");
    }

    #[test]
    fn a_block_without_text_goes_and_one_not_read_is_added() {
        let gone = apply(&read(), &edit("/layout/paragraphs/0", None, "12 請求", "")).unwrap();
        assert_eq!(gone["layout"]["paragraphs"], json!([]));
        assert_eq!(gone["text"], "品名 | 12\n数量 | 3\n\n図の 12 文字");
        let mut blank = read();
        blank["layout"]["tables"][0]["cells"][0]["contents"] = json!("");
        let written = apply(&blank, &edit("/layout/tables/0/cells/0", None, "", "型番")).unwrap();
        assert!(written["text"].as_str().unwrap().ends_with("\n\n型番"));
    }

    #[test]
    fn the_hash_is_of_the_words_and_their_places() {
        let mut again = spoken();
        again["provider"] = json!("another model");
        again["chunks"][0]["avg_logprob"] = json!(-0.5);
        assert_eq!(reading_hash(&spoken()), reading_hash(&again));
        again["chunks"][0]["end"] = json!(1.5);
        assert_ne!(reading_hash(&spoken()), reading_hash(&again));
        // A picture turned round has its words elsewhere.
        let mut turned = read();
        turned["layout"]["paragraphs"][0]["box"] = json!([0.5, 0.9, 1.0, 1.0]);
        assert_ne!(reading_hash(&read()), reading_hash(&turned));
        assert!(is_transcript(&spoken()) && !is_transcript(&read()));
    }
}
