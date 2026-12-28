//! Where a person's corrections of a transcript or of a picture's text are
//! kept (`media_word_corrections`), beside the reading they correct. Every
//! reader gets the corrected words through the view `media_words`; this is
//! the writing, and what a file's correction is at the moment
//! (word-corrections-2026-12-28.md).

use super::media_metadata::{transcription_payload, ContentFingerprint, MediaMetadataStore};
use crate::common::word_corrections::{self as edits, EditRefusal, WordEdit};
use crate::stores::db::begin_write;
use crate::stores::task_kind::TaskKind;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

/// What a file's correction is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CorrectionState {
    /// The words are the models' own.
    None,
    /// The words are the corrected ones.
    InUse,
    /// Corrected, of an earlier content; the words are the models' own.
    Outdated,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct CorrectionStatus {
    pub state: CorrectionState,
    /// Whether an outdated correction may be used for the file as it is now
    /// ([`MediaMetadataStore::use_outdated_correction`]).
    pub reusable: bool,
}

#[derive(Debug)]
pub enum CorrectionError {
    /// The file has no words of its content as it is.
    NoReading,
    Refused(EditRefusal),
    Store(rusqlite::Error),
}

impl From<rusqlite::Error> for CorrectionError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Store(error)
    }
}

/// The models' reading of the content the file has now, and the words in use.
struct Standing {
    version: i64,
    reading: Value,
    words: Value,
}

fn payload(raw: &str) -> Option<Value> {
    transcription_payload(serde_json::from_str::<Value>(raw).ok().as_ref())
}

fn standing(conn: &Connection, file_uuid: &str) -> rusqlite::Result<Option<Standing>> {
    let row: Option<(i64, String, String)> = conn
        .query_row(
            "SELECT i.content_version, t.transcription_json, w.words_json
               FROM inodes i
               JOIN media_transcriptions t ON t.blob_id = i.uuid AND t.source_version = i.content_version
               JOIN media_words w ON w.blob_id = i.uuid
              WHERE i.uuid = ?1",
            params![file_uuid],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    Ok(row.and_then(|(version, reading, words)| Some(Standing { version, reading: payload(&reading)?, words: payload(&words)? })))
}

fn status(conn: &Connection, file_uuid: &str) -> rusqlite::Result<CorrectionStatus> {
    let kept: Option<(String, bool)> = conn
        .query_row(
            "SELECT c.corrected_json, c.source_version = i.content_version
               FROM media_word_corrections c JOIN inodes i ON i.uuid = c.blob_id
              WHERE c.blob_id = ?1",
            params![file_uuid],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    Ok(match kept {
        None => CorrectionStatus { state: CorrectionState::None, reusable: false },
        Some((_, true)) => CorrectionStatus { state: CorrectionState::InUse, reusable: false },
        Some((corrected, false)) => CorrectionStatus { state: CorrectionState::Outdated, reusable: may_be_reused(&corrected, standing(conn, file_uuid)?.as_ref()) },
    })
}

/// A transcript says when, and the times of a recording whose tags or
/// container changed are still right. A picture's words say where: turned or
/// cropped, they are elsewhere.
fn may_be_reused(corrected: &str, standing: Option<&Standing>) -> bool {
    standing.is_some_and(|standing| edits::is_transcript(&standing.reading)) && payload(corrected).is_some_and(|corrected| edits::is_transcript(&corrected))
}

/// Once the models read a content anew: a correction made on the same
/// reading of an earlier content is of this one too.
pub(super) fn follow_reading(conn: &Connection, file_uuid: &str, reading: &Value, source: ContentFingerprint) -> rusqlite::Result<()> {
    // Hashed only where there is a correction to follow: nearly no file has one.
    let made_on: Option<String> = conn
        .query_row(
            "SELECT reading_hash FROM media_word_corrections WHERE blob_id = ?1 AND source_version != ?2",
            params![file_uuid, source.version as i64],
            |row| row.get(0),
        )
        .optional()?;
    let read_now = transcription_payload(Some(reading));
    if made_on.is_some_and(|made_on| read_now.is_some_and(|reading| edits::reading_hash(&reading) == made_on)) {
        conn.execute("UPDATE media_word_corrections SET source_version = ?2 WHERE blob_id = ?1", params![file_uuid, source.version as i64])?;
    }
    Ok(())
}

/// The index of the file says the words of before: it is recorded as not
/// indexed (the reconcile finds it even if nothing queues it), and a run
/// under way, which may have read them already, runs once more.
fn forget_index(conn: &Connection, file_uuid: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM rag_index_state WHERE blob_id = ?1", params![file_uuid])?;
    conn.execute(
        "UPDATE task_queue SET rerun = 1 WHERE id = ?1 AND status IN ('running', 'waiting')",
        params![TaskKind::RagIndex.file_task_id(file_uuid)],
    )?;
    Ok(())
}

impl MediaMetadataStore {
    pub fn correction_status(&self, file_uuid: &str) -> Result<CorrectionStatus, CorrectionError> {
        Ok(status(&self.reader(), file_uuid)?)
    }

    /// Makes one edit of the words in use, on whatever they are by now: the
    /// edit names what it changes ([`WordEdit::was`]).
    pub fn correct_words(&self, file_uuid: &str, edit: &WordEdit) -> Result<CorrectionStatus, CorrectionError> {
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let standing = standing(&tx, file_uuid)?.ok_or(CorrectionError::NoReading)?;
        let corrected = edits::apply(&standing.words, edit).map_err(CorrectionError::Refused)?;
        tx.execute(
            "INSERT INTO media_word_corrections (blob_id, corrected_json, source_version, reading_hash, corrected_at)
             VALUES (?1, ?2, ?3, ?4, unixepoch())
             ON CONFLICT(blob_id) DO UPDATE SET
                corrected_json = excluded.corrected_json, source_version = excluded.source_version,
                reading_hash = excluded.reading_hash, corrected_at = excluded.corrected_at",
            params![file_uuid, corrected.to_string(), standing.version, edits::reading_hash(&standing.reading)],
        )?;
        forget_index(&tx, file_uuid)?;
        let now = status(&tx, file_uuid)?;
        tx.commit()?;
        Ok(now)
    }

    /// Goes back to the models' own reading.
    pub fn drop_correction(&self, file_uuid: &str) -> Result<CorrectionStatus, CorrectionError> {
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let was = status(&tx, file_uuid)?;
        tx.execute("DELETE FROM media_word_corrections WHERE blob_id = ?1", params![file_uuid])?;
        // One that was not in use was not in the index either.
        if was.state == CorrectionState::InUse {
            forget_index(&tx, file_uuid)?;
        }
        let now = status(&tx, file_uuid)?;
        tx.commit()?;
        Ok(now)
    }

    /// Takes the correction of an earlier content for the file as it is now.
    pub fn use_outdated_correction(&self, file_uuid: &str) -> Result<CorrectionStatus, CorrectionError> {
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let standing = standing(&tx, file_uuid)?.ok_or(CorrectionError::NoReading)?;
        if !status(&tx, file_uuid)?.reusable {
            return Err(CorrectionError::Refused(EditRefusal::NoSuchPlace));
        }
        tx.execute(
            "UPDATE media_word_corrections SET source_version = ?2, reading_hash = ?3 WHERE blob_id = ?1",
            params![file_uuid, standing.version, edits::reading_hash(&standing.reading)],
        )?;
        forget_index(&tx, file_uuid)?;
        let now = status(&tx, file_uuid)?;
        tx.commit()?;
        Ok(now)
    }

    /// Whether the words of the content `current` are corrected ones.
    pub fn words_are_corrected(&self, file_uuid: &str, current: ContentFingerprint) -> rusqlite::Result<bool> {
        self.reader().query_row(
            "SELECT EXISTS (SELECT 1 FROM media_words WHERE blob_id = ?1 AND source_version = ?2 AND corrected)",
            params![file_uuid, current.version as i64],
            |row| row.get(0),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::api::ApiState;
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;
    use serde_json::json;
    use std::sync::Arc;

    const UUID: &str = "uuid-5";

    fn with_a_recording() -> Arc<ApiState> {
        let state = test_state();
        state.metadata.save_inode(Arc::new(make_inode(5, ROOT_INODE, "talk.mp3", FileKind::File, 1000))).unwrap();
        state.metadata.link_child(ROOT_INODE, "talk.mp3", 5).unwrap();
        read(&state, "関司会です。", 0);
        state.system.record_rag_index_state(UUID, "ok", 0, None, &[]).unwrap();
        state
    }

    fn at(version: u64) -> ContentFingerprint {
        ContentFingerprint { version }
    }

    /// What the models read off the content `version`.
    fn read(state: &ApiState, line: &str, version: u64) {
        let reading = json!({"text": line, "mode": "full_file", "chunks": [{"text": line, "start": 0.0, "end": 2.0}]});
        state.media_metadata_store.upsert_transcription(UUID, 5, &reading, at(version)).unwrap();
    }

    /// The file is written, and the event worker drops what was read before.
    fn write_content(state: &ApiState, version: u64) {
        state.media_metadata_store.writer().execute("UPDATE inodes SET content_version = ?1 WHERE uuid = ?2", params![version as i64, UUID]).unwrap();
        state.media_metadata_store.delete_stale_transcription(UUID, at(version)).unwrap();
    }

    fn line(was: &str, text: &str) -> WordEdit {
        serde_json::from_value(json!({"at": "/chunks/0", "was": was, "text": text})).unwrap()
    }

    fn words(state: &ApiState) -> String {
        let stored = state.media_metadata_store.get_transcription_by_uuid(UUID).unwrap().unwrap();
        stored["text"].as_str().unwrap().to_string()
    }

    /// The corrected words are the ones every reader is given, a later run of
    /// the models does not change them, and the models' own come back.
    #[test]
    fn a_correction_outranks_the_models_until_it_is_dropped() {
        let state = with_a_recording();
        let store = &state.media_metadata_store;
        assert_eq!(store.correction_status(UUID).unwrap().state, CorrectionState::None);
        assert!(!store.words_are_corrected(UUID, at(0)).unwrap());
        assert_eq!(store.correct_words(UUID, &line("関司会です。", "関が司会です。")).unwrap().state, CorrectionState::InUse);
        assert_eq!(words(&state), "関が司会です。");
        assert_eq!(store.get_transcription_by_ino(5).unwrap().unwrap()["text"], "関が司会です。");
        assert_eq!(store.get_fresh_transcription_by_uuid(UUID, at(0)).unwrap().unwrap()["text"], "関が司会です。");
        assert!(store.words_are_corrected(UUID, at(0)).unwrap());

        read(&state, "菅司会です。", 0);
        assert_eq!(words(&state), "関が司会です。");
        // The next edit is of the corrected words; one of others is refused.
        assert!(matches!(store.correct_words(UUID, &line("関司会です。", "x")), Err(CorrectionError::Refused(EditRefusal::Changed))));
        store.correct_words(UUID, &line("関が司会です。", "関が司会を務めます。")).unwrap();
        assert_eq!(words(&state), "関が司会を務めます。");

        assert_eq!(store.drop_correction(UUID).unwrap().state, CorrectionState::None);
        assert_eq!(words(&state), "菅司会です。");
    }

    /// The index is told with the change itself: its record goes, and a run
    /// under way runs again.
    #[tokio::test]
    async fn the_index_of_the_file_is_out_of_date_with_the_edit() {
        let state = with_a_recording();
        let inode = state.metadata.get_inode(5).unwrap().unwrap();
        let task = crate::workers::rag_event_worker::rag_index_task(&state.metadata, &inode, false).unwrap();
        state.task_queue.enqueue(&task).await.unwrap();
        state.media_metadata_store.writer().execute("UPDATE task_queue SET status = 'running'", []).unwrap();
        state.media_metadata_store.correct_words(UUID, &line("関司会です。", "関が司会です。")).unwrap();
        assert!(state.system.get_rag_index_state(UUID).unwrap().is_none());
        let rerun: bool = state.media_metadata_store.reader().query_row("SELECT rerun FROM task_queue WHERE id = ?1", [&task.id], |row| row.get(0)).unwrap();
        assert!(rerun);
    }

    /// A new content is not given the words of the one before, which are
    /// kept: read the same again they are in use, read otherwise they wait
    /// for the person to say so.
    #[test]
    fn a_correction_follows_the_same_words_into_a_new_content() {
        let state = with_a_recording();
        let store = &state.media_metadata_store;
        store.correct_words(UUID, &line("関司会です。", "関が司会です。")).unwrap();

        write_content(&state, 1);
        assert_eq!(store.correction_status(UUID).unwrap(), CorrectionStatus { state: CorrectionState::Outdated, reusable: false });
        assert!(matches!(store.correct_words(UUID, &line("関司会です。", "x")), Err(CorrectionError::NoReading)));
        read(&state, "関司会です。", 1);
        assert_eq!((words(&state).as_str(), store.correction_status(UUID).unwrap().state), ("関が司会です。", CorrectionState::InUse));

        write_content(&state, 2);
        read(&state, "菅司会です。", 2);
        assert_eq!(words(&state), "菅司会です。");
        assert_eq!(store.correction_status(UUID).unwrap(), CorrectionStatus { state: CorrectionState::Outdated, reusable: true });
        assert_eq!(store.use_outdated_correction(UUID).unwrap().state, CorrectionState::InUse);
        assert_eq!(words(&state), "関が司会です。");
    }

    /// A picture's words are at a place of the picture, which a new content
    /// may have elsewhere.
    #[test]
    fn a_picture_s_outdated_correction_is_not_used_again() {
        let state = with_a_recording();
        let store = &state.media_metadata_store;
        let page = |said: &str| json!({"text": said, "layout": {"paragraphs": [{"box": [0.0, 0.0, 1.0, 1.0], "contents": said}]}});
        store.upsert_transcription(UUID, 5, &page("第三埠頭"), at(0)).unwrap();
        let edit: WordEdit = serde_json::from_value(json!({"at": "/layout/paragraphs/0", "was": "第三埠頭", "text": "第二埠頭"})).unwrap();
        store.correct_words(UUID, &edit).unwrap();
        write_content(&state, 1);
        store.upsert_transcription(UUID, 5, &page("第三埋頭"), at(1)).unwrap();
        assert_eq!(store.correction_status(UUID).unwrap(), CorrectionStatus { state: CorrectionState::Outdated, reusable: false });
        assert!(matches!(store.use_outdated_correction(UUID), Err(CorrectionError::Refused(EditRefusal::NoSuchPlace))));
        assert_eq!(words(&state), "第三埋頭");
    }

    /// The photo search reads the words through the same view, and a change
    /// of them marks the photo's document out of date.
    #[test]
    fn the_photo_search_finds_the_corrected_words() {
        let state = test_state();
        crate::api::test_support::seed_photo_asset(&state, 9, "sign.jpg", "image", None);
        let store = &state.media_metadata_store;
        store.upsert_transcription("uuid-9", 9, &json!({"text": "第三埋頭", "layout": {"paragraphs": [{"contents": "第三埋頭"}]}}), at(0)).unwrap();
        store.writer().execute("DELETE FROM photo_search_dirty", []).unwrap();
        let edit: WordEdit = serde_json::from_value(json!({"at": "/layout/paragraphs/0", "was": "第三埋頭", "text": "第三埠頭"})).unwrap();
        store.correct_words("uuid-9", &edit).unwrap();
        let marked: i64 = store.reader().query_row("SELECT count(*) FROM photo_search_dirty WHERE ino = 9", [], |row| row.get(0)).unwrap();
        assert_eq!(marked, 1);
    }
}
