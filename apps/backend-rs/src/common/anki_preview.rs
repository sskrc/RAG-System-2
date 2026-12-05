//! A preview of an Anki package (`.apkg`, `.colpkg`): its decks, note types
//! and the first notes with their fields. The package is a ZIP holding the
//! collection, a SQLite file, and the uploader's: this runs in the parser
//! helper (`common::parse_run`), like the preview of any SQLite file
//! (`common::sqlite_preview`), whose limits and read-only open it takes.
//!
//! The collection is `collection.anki21b` (the newest: the SQLite file
//! compressed whole with zstd), `collection.anki21` or `collection.anki2`,
//! in that order: a package that holds a newer one also holds an `anki2`
//! that is a stub telling the old Anki to update. Two layouts of tables
//! carry the same facts. The older keeps the note types and the decks as
//! JSON in the one row of `col`; the newer keeps them in `notetypes`,
//! `fields` and `decks`. Their names are `COLLATE unicase`, a collation
//! this build of SQLite does not have, so those tables are read without
//! their indexes and never ordered or compared by a name: SQLite would
//! otherwise pick an index that needs the collation.

use super::sqlite_preview::{with_database, PreviewError, PREVIEW_CELL_BYTES, PREVIEW_MAX_BYTES, USER_DATABASE_BUDGET};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;

/// The most notes an answer carries; `total_notes` says how many there are.
const MAX_NOTES: usize = 500;
/// The most decks and note types named.
const MAX_NAMED: usize = 5_000;

#[derive(Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct AnkiDeck {
    pub name: String,
    pub cards: u64,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct AnkiModel {
    pub name: String,
    pub fields: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct AnkiNote {
    pub model: String,
    pub deck: String,
    /// The fields' text as stored (HTML): the page shows it as text.
    pub fields: Vec<String>,
    pub tags: String,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Default)]
pub struct AnkiCollection {
    /// Which file of the package the cards were read from.
    pub source: String,
    pub decks: Vec<AnkiDeck>,
    pub models: Vec<AnkiModel>,
    pub notes: Vec<AnkiNote>,
    pub total_notes: u64,
    pub total_cards: u64,
    /// Notes, decks or fields were left out to keep the answer small.
    #[serde(skip_serializing_if = "std::ops::Not::not", default)]
    pub truncated: bool,
}

/// The collections a package may hold, newest first.
const COLLECTIONS: [&str; 3] = ["collection.anki21b", "collection.anki21", "collection.anki2"];

/// The cards of the package `file`, whose collection may be at most
/// `limit` bytes (decompressed).
pub fn read_package(file: std::fs::File, limit: u64) -> Result<AnkiCollection, PreviewError> {
    let mut archive = super::zip_open::open(file).map_err(PreviewError::Open)?;
    let Some((name, index)) = COLLECTIONS.iter().find_map(|name| archive.index_for_name(name).map(|index| (*name, index))) else {
        return Err(PreviewError::Open("this package holds no collection".to_string()));
    };
    let work = super::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-anki").map_err(|error| PreviewError::Other(error.to_string()))?;
    let database = work.path().join("collection.sqlite");
    {
        let entry = archive.by_index(index).map_err(|error| PreviewError::Open(error.to_string()))?;
        if entry.size() > limit {
            return Err(PreviewError::Other("the collection is too large to preview".to_string()));
        }
        let mut out = std::fs::File::create(&database).map_err(|error| PreviewError::Other(error.to_string()))?;
        let mut reader: Box<dyn Read> = if name.ends_with("21b") {
            Box::new(zstd::stream::read::Decoder::new(entry).map_err(|error| PreviewError::Open(error.to_string()))?)
        } else {
            Box::new(entry)
        };
        // One byte more than the limit says it was cut.
        let copied = std::io::copy(&mut reader.by_ref().take(limit.saturating_add(1)), &mut out).map_err(|error| PreviewError::Open(error.to_string()))?;
        if copied > limit {
            return Err(PreviewError::Other("the collection is too large to preview".to_string()));
        }
    }
    let mut collection = with_database(&database, USER_DATABASE_BUDGET, read_collection)?;
    collection.source = name.to_string();
    Ok(collection)
}

/// The note types as the older layout keeps them in `col.models`: `{id: {name, flds: [{name, ord}]}}`.
fn json_models(text: &str) -> HashMap<i64, AnkiModel> {
    let Ok(serde_json::Value::Object(models)) = serde_json::from_str::<serde_json::Value>(text) else { return HashMap::new() };
    models
        .iter()
        .filter_map(|(id, model)| {
            let fields = model.get("flds")?.as_array()?.iter().filter_map(|field| field.get("name")?.as_str().map(str::to_string)).collect();
            Some((id.parse().ok()?, AnkiModel { name: model.get("name")?.as_str()?.to_string(), fields }))
        })
        .collect()
}

/// The decks as `col.decks` keeps them: `{id: {name}}`.
fn json_decks(text: &str) -> HashMap<i64, String> {
    let Ok(serde_json::Value::Object(decks)) = serde_json::from_str::<serde_json::Value>(text) else { return HashMap::new() };
    decks.iter().filter_map(|(id, deck)| Some((id.parse().ok()?, deck.get("name")?.as_str()?.to_string()))).collect()
}

/// A deck name as shown: the newer layout separates the levels of `A::B` with 0x1f.
fn deck_name(name: &str) -> String {
    name.replace('\u{1f}', "::")
}

fn cut_text(text: &str) -> String {
    if text.len() <= PREVIEW_CELL_BYTES {
        return text.to_string();
    }
    let mut end = PREVIEW_CELL_BYTES;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &text[..end])
}

fn read_collection(conn: &Connection) -> Result<AnkiCollection, PreviewError> {
    let tables = super::sqlite_preview::table_names(conn)?;
    let has = |name: &str| tables.iter().any(|table| table == name);
    if !has("notes") || !has("cards") {
        return Err(PreviewError::Open("this is not an Anki collection".to_string()));
    }
    let mut truncated = false;

    let (models, decks): (HashMap<i64, AnkiModel>, HashMap<i64, String>) = if has("notetypes") {
        let mut models: HashMap<i64, AnkiModel> = HashMap::new();
        let mut stmt = conn.prepare(&format!("SELECT id, name FROM notetypes NOT INDEXED LIMIT {MAX_NAMED}"))?;
        for row in stmt.query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)))? {
            let (id, name) = row?;
            models.insert(id, AnkiModel { name, fields: Vec::new() });
        }
        let mut stmt = conn.prepare(&format!("SELECT ntid, ord, name FROM fields NOT INDEXED LIMIT {}", MAX_NAMED * 50))?;
        let mut fields: Vec<(i64, i64, String)> = Vec::new();
        for row in stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))? {
            fields.push(row?);
        }
        fields.sort();
        for (ntid, _, name) in fields {
            if let Some(model) = models.get_mut(&ntid) {
                model.fields.push(name);
            }
        }
        let mut decks = HashMap::new();
        let mut stmt = conn.prepare(&format!("SELECT id, name FROM decks NOT INDEXED LIMIT {MAX_NAMED}"))?;
        for row in stmt.query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)))? {
            let (id, name) = row?;
            decks.insert(id, deck_name(&name));
        }
        (models, decks)
    } else if has("col") {
        let (models, decks): (String, String) = conn.query_row("SELECT models, decks FROM col LIMIT 1", [], |row| Ok((row.get(0)?, row.get(1)?)))?;
        (json_models(&models), json_decks(&decks).into_iter().map(|(id, name)| (id, deck_name(&name))).collect())
    } else {
        return Err(PreviewError::Open("this is not an Anki collection".to_string()));
    };

    let total_notes: i64 = conn.query_row("SELECT COUNT(*) FROM notes", [], |row| row.get(0))?;
    let total_cards: i64 = conn.query_row("SELECT COUNT(*) FROM cards", [], |row| row.get(0))?;

    let mut counts: HashMap<i64, u64> = HashMap::new();
    let mut stmt = conn.prepare("SELECT did, COUNT(*) FROM cards GROUP BY did")?;
    for row in stmt.query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))? {
        let (did, count) = row?;
        counts.insert(did, count.max(0) as u64);
    }
    let mut deck_list: Vec<AnkiDeck> = decks.iter().map(|(id, name)| AnkiDeck { name: name.clone(), cards: counts.get(id).copied().unwrap_or(0) }).collect();
    deck_list.sort_by(|a, b| a.name.cmp(&b.name));

    let mut notes = Vec::new();
    let mut text_bytes = 0usize;
    let mut first_deck = conn.prepare("SELECT did FROM cards WHERE nid = ?1 LIMIT 1")?;
    let mut stmt = conn.prepare(&format!("SELECT id, mid, flds, tags FROM notes NOT INDEXED ORDER BY id LIMIT {MAX_NOTES}"))?;
    let mut cursor = stmt.query([])?;
    while let Some(row) = cursor.next()? {
        if text_bytes > PREVIEW_MAX_BYTES {
            truncated = true;
            break;
        }
        let id: i64 = row.get(0)?;
        let mid: i64 = row.get(1)?;
        let flds: String = row.get(2)?;
        let tags: String = row.get(3)?;
        let did: Option<i64> = first_deck.query_row([id], |row| row.get(0)).ok();
        let fields: Vec<String> = flds.split('\u{1f}').map(cut_text).collect();
        text_bytes += fields.iter().map(String::len).sum::<usize>();
        notes.push(AnkiNote {
            model: models.get(&mid).map(|model| model.name.clone()).unwrap_or_default(),
            deck: did.and_then(|did| decks.get(&did).cloned()).unwrap_or_default(),
            fields,
            tags: tags.trim().to_string(),
        });
    }
    if total_notes as usize > notes.len() {
        truncated = true;
    }
    let mut model_list: Vec<AnkiModel> = models.into_values().collect();
    model_list.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(AnkiCollection { source: String::new(), decks: deck_list, models: model_list, notes, total_notes: total_notes.max(0) as u64, total_cards: total_cards.max(0) as u64, truncated })
}
