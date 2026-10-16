//! The two halves of photo search that are not the SQL filter bar: the
//! lexical index (`photo_search_fts`), and the bookkeeping for the image
//! vectors published to the photo vector collection.
//!
//! Neither talks to Qdrant or to the AI worker — `photo_search_index_worker`
//! does that and calls in here for the SQLite side, so a store test needs no
//! network.

use super::*;
use crate::common::text_tokens;

/// Lexical documents written between two bounded merge steps.
pub const SEARCH_MERGE_EVERY: usize = 50;

/// Pages of work one bounded merge step does at most.
pub const SEARCH_MERGE_PAGES: i64 = 64;

/// The most hits a public share's search looks through for words that still
/// match what the visitor sees: four of the usual 300-hit pages. Each hit
/// costs a read of everything the index holds about the photo, and a
/// visitor reaches this scan with no account, so it is a small fixed bound
/// and not the share (security-review-2026-10-12.md SE-5). Where hidden
/// folder names alone match more hits than this ahead of a visible one
/// (a word that is the share's own folder name, in a share of thousands of
/// photos), the visible one is not found: the search degrades, it does not
/// run on.
const SEARCH_SEEN_SCAN_MAX: i64 = 1_200;

/// One asset's image vector and the payload fields the vector collection
/// needs, read straight out of `photo_assets`.
#[derive(Debug, Clone)]
pub struct ClipPublishRow {
    pub ino: i64,
    pub file_uuid: String,
    pub model: String,
    pub embedding: Vec<f32>,
    pub media_type: String,
    pub captured_at: Option<i64>,
    /// The model whose vector of this asset is in the collection, `None`
    /// when none is. A new vector clears it, so `Some(model)` means this
    /// very vector is already there.
    pub published_model: Option<String>,
}

/// How many characters of caption and OCR text reach the lexical index.
///
/// A scanned page can run to tens of thousands of characters, and every one
/// of them becomes two bi-gram tokens. The cut keeps one pathological file
/// from dominating the index; the same text is still searchable through the
/// caption/OCR vectors, which have no such limit.
const SEARCH_TEXT_LIMIT: usize = 4_000;

/// `(frame_ms, embedding)` of one moment of a video.
pub type FrameVector = (i64, Vec<f32>);

/// The `photo_asset_view` columns [`PhotoStore::search_text_for_asset`] reads:
/// filename, virtual_path, place_label, full_address, postal_code,
/// camera_make, camera_model, lens_model, file_uuid.
type SearchTextRow = (
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    String,
);

impl PhotoStore {
    // ---------------------------------------------------------------- vectors

    /// Rows to publish, for the inos given, skipping anything with no vector.
    pub fn clip_publish_rows(
        &self,
        inos: &[i64],
    ) -> Result<Vec<ClipPublishRow>, Box<dyn std::error::Error + Send + Sync>> {
        if inos.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.reader();
        let mut sql = String::from(
            "SELECT a.ino, a.blob_id, a.image_embedding_model, a.image_embedding,
                    COALESCE(m.media_type, ''), m.captured_at, a.clip_published_model
             FROM photo_assets a
             LEFT JOIN media_metadata m ON m.blob_id = a.blob_id
             WHERE a.image_embedding IS NOT NULL
               AND a.image_embedding_model IS NOT NULL
               AND a.ino IN (",
        );
        append_placeholders(&mut sql, inos.len());
        sql.push(')');
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params_from_iter(inos.iter()), |row| {
                let blob: Vec<u8> = row.get(3)?;
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    blob,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows
            .into_iter()
            .filter_map(
                |(ino, file_uuid, model, blob, media_type, captured_at, published_model)| {
                    Some(ClipPublishRow {
                        ino,
                        file_uuid,
                        model,
                        embedding: blob_to_f32_vec(&blob)?,
                        media_type,
                        captured_at,
                        published_model,
                    })
                },
            )
            .collect())
    }

    /// Which model produced this asset's stored vector, if it has one.
    ///
    /// Kept off `PhotoAsset` on purpose: the row is read for every gallery
    /// page and this answer is only wanted by the index scan, which asks once
    /// per asset against the primary key.
    pub fn embedding_model_for(
        &self,
        ino: i64,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let model = conn
            .query_row(
                "SELECT image_embedding_model FROM photo_assets WHERE ino = ?1",
                params![ino],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
        Ok(model)
    }

    /// A video's per-moment vectors, oldest first. Empty for a still.
    ///
    /// Read back from SQLite rather than recomputed, so recovering from a
    /// deleted collection is a database scan and not a second pass over every
    /// video on the GPU.
    pub fn clip_publish_frames(
        &self,
        ino: i64,
    ) -> Result<Vec<FrameVector>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT frame_ms, embedding FROM photo_asset_frames WHERE ino = ?1 ORDER BY frame_ms",
        )?;
        let rows = stmt
            .query_map(params![ino], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows
            .into_iter()
            .filter_map(|(frame_ms, blob)| Some((frame_ms, blob_to_f32_vec(&blob)?)))
            .collect())
    }

    /// Assets that hold a vector nobody has published yet.
    ///
    /// This is the startup reconcile, not a migration: it recovers the jobs a
    /// full queue dropped and the points a deleted collection took with it.
    pub fn unpublished_clip_inos(
        &self,
        limit: i64,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT ino FROM photo_assets
             WHERE image_embedding IS NOT NULL AND clip_published_model IS NULL
             ORDER BY ino LIMIT ?1",
        )?;
        let inos = stmt
            .query_map(params![limit.max(1)], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(inos)
    }

    /// How many vectors are waiting to be published — the number that says
    /// whether the image search has caught up with the library. Library-wide:
    /// the caller decides who may see it.
    pub fn count_unpublished_clip(&self) -> Result<i64, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let count = conn.query_row(
            "SELECT COUNT(*) FROM photo_assets
             WHERE image_embedding IS NOT NULL AND clip_published_model IS NULL",
            [],
            |row| row.get::<_, i64>(0),
        )?;
        Ok(count)
    }

    /// Record that `embedding` is the vector of `ino` in the collection.
    ///
    /// Only while it still is the stored one: a re-index that lands while the
    /// publish runs clears the mark and stores a new vector, and marking that
    /// one published would keep it out of the collection for good, since a
    /// published asset is not sent again (PA-127). Returns whether it marked.
    pub fn mark_clip_published(
        &self,
        ino: i64,
        model: &str,
        embedding: &[f32],
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        let changed = conn.execute(
            "UPDATE photo_assets SET clip_published_model = ?2
             WHERE ino = ?1 AND image_embedding_model = ?2 AND image_embedding = ?3",
            params![ino, model, f32_vec_to_blob(embedding)],
        )?;
        Ok(changed > 0)
    }

    /// Take the published mark off before the asset's points are replaced,
    /// so a publish that fails half-way (old points deleted, new ones not
    /// written) leaves an asset the reconcile retries (PA-127).
    pub fn mark_clip_unpublished(
        &self,
        ino: i64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        conn.execute(
            "UPDATE photo_assets SET clip_published_model = NULL WHERE ino = ?1",
            params![ino],
        )?;
        Ok(())
    }

    /// Forget every published mark: the collection is gone, and with it the
    /// points the marks speak for. Returns how many assets now wait.
    pub fn clear_clip_published(&self) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        let changed = conn.execute(
            "UPDATE photo_assets SET clip_published_model = NULL
             WHERE clip_published_model IS NOT NULL",
            [],
        )?;
        Ok(changed)
    }

    /// Whether this asset has points in the collection.
    pub fn is_clip_published(&self, ino: i64) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let published = conn
            .query_row(
                "SELECT clip_published_model IS NOT NULL FROM photo_assets WHERE ino = ?1",
                params![ino],
                |row| row.get::<_, bool>(0),
            )
            .optional()?
            .unwrap_or(false);
        Ok(published)
    }

    // ------------------------------------------------------------ lexical index

    /// Everything about one asset that a person might type into the search
    /// box, as one string, ready for [`text_tokens::fts_document`].
    ///
    /// Returns `None` when the asset is gone, so the caller deletes the index
    /// row instead of writing an empty one.
    pub fn search_text_for_asset(
        &self,
        ino: i64,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        self.search_text_for_asset_seen_as(ino, &PathMatch::Absolute)
    }

    /// [`Self::search_text_for_asset`] with only the path `path_match` lets a
    /// viewer see: what a public share's visitor may be matched on.
    pub fn search_text_for_asset_seen_as(
        &self,
        ino: i64,
        path_match: &PathMatch,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let base: Option<SearchTextRow> = conn
            .query_row(
                "SELECT filename, virtual_path, place_label, full_address, postal_code,
                        camera_make, camera_model, lens_model, file_uuid
                 FROM photo_asset_view WHERE id = ?1",
                params![ino],
                |row| {
                    Ok((
                        row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?,
                        row.get(5)?, row.get(6)?, row.get(7)?, row.get(8)?,
                    ))
                },
            )
            .optional()?;
        let Some((
            filename,
            virtual_path,
            place_label,
            full_address,
            postal_code,
            camera_make,
            camera_model,
            lens_model,
            file_uuid,
        )) = base
        else {
            return Ok(None);
        };

        let mut parts: Vec<String> = vec![filename.clone()];
        // Only the tail of the path: the mount prefix is on every asset and
        // would match every query that happens to contain it.
        parts.extend(
            path_match
                .visible_path(&virtual_path, &filename)
                .rsplit('/')
                .filter(|segment| !segment.is_empty())
                .take(3)
                .map(str::to_string),
        );
        for value in [
            place_label,
            full_address,
            postal_code,
            camera_make,
            camera_model,
            lens_model,
        ]
        .into_iter()
        .flatten()
        {
            parts.push(value);
        }

        let mut people = conn.prepare(
            "SELECT DISTINCT p.display_name, p.aliases
             FROM photo_asset_faces f
             JOIN photo_person_clusters pc
               ON pc.cluster_id = COALESCE(f.manual_cluster_id, f.cluster_id)
             JOIN photo_people p ON p.id = pc.person_id
             WHERE f.asset_id = ?1 AND f.manual_status NOT IN ('not_a_face', 'ignored')",
        )?;
        let person_rows = people
            .query_map(params![ino], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        for (display_name, aliases) in person_rows {
            parts.push(display_name);
            if let Some(aliases) = aliases {
                // Stored as JSON when the UI wrote it and as free text when a
                // migration did; either way the tokeniser only needs the words.
                parts.push(aliases.replace(['[', ']', '"', ','], " "));
            }
        }

        // What the models derived is read only while it describes the bytes
        // there now: a row of the content before an overwrite stays until the
        // media worker drops it, and a document built meanwhile would answer
        // for the old picture. The fingerprint is `ContentFingerprint::of`'s,
        // in SQL; a row without one (-1) matches nothing.
        let fingerprint: Option<(i64, i64)> = conn
            .query_row(
                "SELECT size, MAX(mtime_ns, 0) / 1000000000 FROM inodes WHERE ino = ?1",
                params![ino],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let (source_size, source_mtime) = fingerprint.unwrap_or((-2, -2));

        let caption: Option<(String, String)> = conn
            .query_row(
                "SELECT caption_text, keywords_json FROM media_image_captions
                 WHERE blob_id = ?1 AND source_size = ?2 AND source_mtime = ?3",
                params![&file_uuid, source_size, source_mtime],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((caption_text, keywords_json)) = caption {
            parts.push(truncate_chars(&caption_text, SEARCH_TEXT_LIMIT));
            parts.push(keywords_json.replace(['[', ']', '"', ','], " "));
        }

        // `media_transcriptions` holds whatever was read *off* the file: the
        // OCR layout for a still, the spoken words for a video. Both expose
        // `.text`, and both are things a person types into the search box, so
        // one query serves both — but the name has to say that, because
        // reading it as "OCR" is what left the video branch unexamined.
        let read_text: Option<Option<String>> = conn
            .query_row(
                "SELECT json_extract(transcription_json, '$.text')
                 FROM media_transcriptions
                 WHERE blob_id = ?1 AND source_size = ?2 AND source_mtime = ?3",
                params![&file_uuid, source_size, source_mtime],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(Some(text)) = read_text {
            parts.push(truncate_chars(&text, SEARCH_TEXT_LIMIT));
        }

        // A video's captions live in `media_frame_captions` (one entry per
        // sampled frame) rather than in `media_image_captions`, so the still
        // query above never sees them. Without this a video was findable by
        // what was said in it but not by anything the vision model saw.
        let frame_captions: Option<String> = conn
            .query_row(
                "SELECT units_json FROM media_frame_captions
                 WHERE blob_id = ?1 AND source_size = ?2 AND source_mtime = ?3",
                params![&file_uuid, source_size, source_mtime],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(units_json) = frame_captions {
            parts.push(truncate_chars(
                &frame_caption_text(&units_json),
                SEARCH_TEXT_LIMIT,
            ));
        }

        // Chapter titles and subtitle-track names, straight out of the
        // container probe. Somebody wrote them, they name what is in the
        // video, and they cost nothing to index.
        let raw_metadata: Option<Option<String>> = conn
            .query_row(
                "SELECT raw_metadata FROM media_metadata WHERE blob_id = ?1",
                params![&file_uuid],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(Some(raw_metadata)) = raw_metadata {
            let container = container_text(&raw_metadata);
            if !container.is_empty() {
                parts.push(container);
            }
        }

        Ok(Some(parts.join(" ")))
    }

    /// Write one asset's tokenised document, replacing any previous row.
    ///
    /// Every [`SEARCH_MERGE_EVERY`] documents it also runs one bounded merge
    /// step, in a transaction of its own, so the segments these writes leave
    /// behind are folded together a little at a time.
    pub fn update_search_text(
        &self,
        ino: i64,
        source_text: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let document = text_tokens::fts_document(source_text);
        let kanji = text_tokens::fts_kanji(source_text);
        {
            let mut conn = self.writer();
            let tx = crate::stores::db::begin_write(&mut conn)?;
            tx.execute("DELETE FROM photo_search_fts WHERE rowid = ?1", params![ino])?;
            if !document.is_empty() {
                tx.execute(
                    "INSERT INTO photo_search_fts (rowid, grams, kanji) VALUES (?1, ?2, ?3)",
                    params![ino, document, kanji],
                )?;
            }
            tx.commit()?;
        }
        let written = self
            .search_writes_since_merge
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            + 1;
        if written >= SEARCH_MERGE_EVERY {
            self.search_writes_since_merge
                .store(0, std::sync::atomic::Ordering::Relaxed);
            self.merge_search_index_step()?;
        }
        Ok(())
    }

    /// Turn off FTS5's automatic merging for the full-text index.
    ///
    /// FTS5 writes every commit's changes as a new small segment and, by
    /// default, merges segments inside the write that leaves four of them on
    /// one level: that one write then holds the shared writer for the merge,
    /// not just for its document. During a photo import it was the longest
    /// writer on dev (994 ms). With automatic merging off, the merging is done
    /// by [`Self::merge_search_index_step`] instead (sqlite-writer-hold-leftovers-2026-10-13.md).
    /// The setting is stored in the index itself; setting it again is a no-op.
    pub fn configure_search_index(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.writer().execute(
            "INSERT INTO photo_search_fts (photo_search_fts, rank) VALUES ('automerge', 0)",
            [],
        )?;
        Ok(())
    }

    /// One bounded merge step of the full-text index, in its own transaction:
    /// about [`SEARCH_MERGE_PAGES`] pages of work, over levels that hold four
    /// or more segments. Returns whether it merged anything.
    ///
    /// It has to keep up: FTS5 still merges a whole level inside a write when
    /// sixteen segments pile up on it (`crisismerge`). One step per
    /// [`SEARCH_MERGE_EVERY`] documents does, with room to spare.
    pub fn merge_search_index_step(&self) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        let before: i64 = conn.query_row("SELECT total_changes()", [], |row| row.get(0))?;
        conn.execute(
            "INSERT INTO photo_search_fts (photo_search_fts, rank) VALUES ('merge', ?1)",
            params![SEARCH_MERGE_PAGES],
        )?;
        let after: i64 = conn.query_row("SELECT total_changes()", [], |row| row.get(0))?;
        // FTS5: a difference of less than two means the step was a no-op.
        Ok(after - before >= 2)
    }

    pub fn delete_search_text(
        &self,
        ino: i64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        conn.execute("DELETE FROM photo_search_fts WHERE rowid = ?1", params![ino])?;
        Ok(())
    }

    /// Inos best-match first, or an empty list when the query has nothing
    /// searchable in it (a lone kana, punctuation).
    ///
    /// The best `limit` of the photos `gate` lets through: cut from every
    /// user's photos and filtered afterwards, the cut and the count told
    /// how many of others' photos held a word
    /// (security-review-2026-10-07.md SC-22). `None` only where every row
    /// may be seen (tests).
    pub fn search_fts(
        &self,
        query: &str,
        limit: i64,
        gate: Option<&super::AssetGate>,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        self.search_fts_page(query, limit, 0, gate)
    }

    /// [`Self::search_fts`] for a viewer who sees only the path `path_match`
    /// allows. The stored documents carry the two folders above each photo,
    /// so a word naming a folder above a public share found the share's
    /// photos while the response named none of them
    /// (security-review-2026-10-12.md SE-5). A hit is kept only if the query
    /// still matches the document made from what the viewer sees, judged by
    /// an FTS5 table of the same tokenizer, so the two cannot disagree on
    /// what a word is.
    ///
    /// The hits are taken a page at a time until `limit` of them have held,
    /// because a word that is only a hidden folder name would fill a fixed
    /// cut with photos to drop. It stops at `SEARCH_SEEN_SCAN_MAX` hits,
    /// and a caller reached without an account runs it inside the heavy-read
    /// gate (`lexical_candidates`).
    pub fn search_fts_seen_as(
        &self,
        query: &str,
        limit: i64,
        gate: Option<&super::AssetGate>,
        path_match: &PathMatch,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        self.search_fts_seen_as_within(query, limit, gate, path_match, SEARCH_SEEN_SCAN_MAX)
    }

    /// [`Self::search_fts_seen_as`] looking through at most `scan_max` hits
    /// (the bound is a parameter so a test need not seed a thousand photos).
    pub fn search_fts_seen_as_within(
        &self,
        query: &str,
        limit: i64,
        gate: Option<&super::AssetGate>,
        path_match: &PathMatch,
        scan_max: i64,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        if *path_match == PathMatch::Absolute {
            return self.search_fts(query, limit, gate);
        }
        let Some(expression) = text_tokens::fts_match_query_with_kanji(query, "grams", "kanji")
        else {
            return Ok(Vec::new());
        };
        let limit = limit.max(1);
        // One table for every page, so the scan builds it once.
        let mut seen = Connection::open_in_memory()?;
        seen.execute_batch(
            "CREATE VIRTUAL TABLE seen USING fts5(grams, kanji, tokenize = 'unicode61');",
        )?;
        let mut kept: Vec<i64> = Vec::new();
        let mut offset = 0;
        loop {
            // The last page is cut at the bound, so no more than `scan_max`
            // hits are ever read.
            let page_size = limit.min(scan_max - offset);
            if page_size <= 0 {
                break;
            }
            let page = self.search_fts_page(query, page_size, offset, gate)?;
            let taken = page.len() as i64;
            kept.extend(self.hits_matching_as_seen(&mut seen, &expression, &page, path_match)?);
            offset += taken;
            if kept.len() as i64 >= limit || taken < page_size {
                break;
            }
        }
        kept.truncate(limit as usize);
        Ok(kept)
    }

    /// The inos of `inos` whose document as `path_match` shows it matches
    /// `expression`, in the order given. `seen` is the in-memory table the
    /// documents are added to.
    fn hits_matching_as_seen(
        &self,
        seen: &mut Connection,
        expression: &str,
        inos: &[i64],
        path_match: &PathMatch,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        if inos.is_empty() {
            return Ok(Vec::new());
        }
        let tx = seen.transaction()?;
        for ino in inos {
            let Some(text) = self.search_text_for_asset_seen_as(*ino, path_match)? else {
                continue;
            };
            tx.execute(
                "INSERT OR REPLACE INTO seen (rowid, grams, kanji) VALUES (?1, ?2, ?3)",
                params![ino, text_tokens::fts_document(&text), text_tokens::fts_kanji(&text)],
            )?;
        }
        let matching: HashSet<i64> = {
            let mut stmt = tx.prepare("SELECT rowid FROM seen WHERE seen MATCH ?1")?;
            let rows = stmt
                .query_map(params![expression], |row| row.get::<_, i64>(0))?
                .collect::<Result<HashSet<_>, _>>()?;
            rows
        };
        Ok(inos.iter().copied().filter(|ino| matching.contains(ino)).collect())
    }

    fn search_fts_page(
        &self,
        query: &str,
        limit: i64,
        offset: i64,
        gate: Option<&super::AssetGate>,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        // A one-kanji word is looked up in `kanji`, every other word in
        // `grams` (PA-137); the expression names the columns, so the MATCH
        // is against the table.
        let Some(expression) = text_tokens::fts_match_query_with_kanji(query, "grams", "kanji")
        else {
            return Ok(Vec::new());
        };
        let mut sql = String::from("SELECT rowid FROM photo_search_fts WHERE photo_search_fts MATCH ?");
        let mut values: Vec<Box<dyn ToSql>> = vec![Box::new(expression.clone())];
        if let Some(gate) = gate {
            sql.push_str(" AND rowid IN ");
            super::assets::push_gated_asset_ids(&mut sql, &mut values, gate);
        }
        sql.push_str(" ORDER BY bm25(photo_search_fts), rowid LIMIT ? OFFSET ?");
        values.push(Box::new(limit.max(1)));
        values.push(Box::new(offset.max(0)));
        let conn = self.reader();
        let mut stmt = conn.prepare(&sql)?;
        let inos = match stmt.query_map(params_from_iter(values.iter().map(|value| &**value)), |row| row.get(0)) {
            Ok(rows) => rows.collect::<Result<Vec<i64>, _>>()?,
            // A malformed MATCH is a user-input problem, not a server error:
            // the search still has two other retrievers.
            Err(error) => {
                tracing::debug!(%error, %expression, "photo lexical query rejected");
                Vec::new()
            }
        };
        Ok(inos)
    }

    /// Map file uuids to asset inos, keeping the caller's order and dropping
    /// uuids with no asset (the RAG collection also holds documents).
    /// One slot per input uuid, `None` where the RAG collection holds a
    /// document for a file this gallery has no asset for. Aligned rather
    /// than compacted because the caller carries a score per uuid.
    pub fn inos_for_file_uuids_in_order(
        &self,
        file_uuids: &[String],
    ) -> Result<Vec<Option<i64>>, Box<dyn std::error::Error + Send + Sync>> {
        if file_uuids.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.reader();
        let mut sql = String::from("SELECT blob_id, ino FROM photo_assets WHERE blob_id IN (");
        append_placeholders(&mut sql, file_uuids.len());
        sql.push(')');
        let mut stmt = conn.prepare(&sql)?;
        let pairs = stmt
            .query_map(params_from_iter(file_uuids.iter()), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let by_uuid: HashMap<String, i64> = pairs.into_iter().collect();
        Ok(file_uuids
            .iter()
            .map(|uuid| by_uuid.get(uuid).copied())
            .collect())
    }

    /// Assets at `prefix` or below it, for re-indexing after a move: the
    /// next `limit` of them after `after_ino`, by ino, so a caller can walk
    /// a folder of any size a page at a time (PA-126).
    ///
    /// "Below" is a range on the `inode_paths` key (`'0'` is the character
    /// after `'/'`), as the filter bar's folder filter does. A `GLOB` took
    /// the folder name as a pattern: `[` in it matched nothing, and `*` or
    /// `?` matched other folders (PA-124).
    pub fn inos_under_path_prefix(
        &self,
        prefix: &str,
        after_ino: i64,
        limit: i64,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        let prefix = prefix.trim_end_matches('/');
        if prefix.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT DISTINCT p.ino FROM inode_paths p
             JOIN photo_assets a ON a.ino = p.ino
             WHERE (p.path = ?1 OR (p.path >= ?1 || '/' AND p.path < ?1 || '0'))
               AND p.ino > ?2
             ORDER BY p.ino
             LIMIT ?3",
        )?;
        let inos = stmt
            .query_map(params![prefix, after_ino, limit.max(1)], |row| {
                row.get::<_, i64>(0)
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(inos)
    }

    /// Assets with a face in one of `cluster_ids`, or in a cluster of one of
    /// `person_ids`: the ones whose lexical document carries a person's
    /// name. The next `limit` after `after_ino`, by ino.
    ///
    /// Both columns of a face are looked at, so an asset is found whether it
    /// reaches the cluster by detection or by a manual move.
    pub fn asset_inos_for_people(
        &self,
        person_ids: &[i64],
        cluster_ids: &[i64],
        after_ino: i64,
        limit: i64,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        if person_ids.is_empty() && cluster_ids.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.reader();
        // As JSON arrays, so a person with many clusters cannot run past
        // SQLite's limit on bound parameters.
        let clusters = serde_json::to_string(cluster_ids)?;
        let people = serde_json::to_string(person_ids)?;
        let mut stmt = conn.prepare(
            "WITH wanted(cluster_id) AS (
                 SELECT value FROM json_each(?1)
                 UNION
                 SELECT pc.cluster_id FROM photo_person_clusters pc
                 WHERE pc.person_id IN (SELECT value FROM json_each(?2))
             )
             SELECT DISTINCT f.asset_id FROM photo_asset_faces f
             WHERE f.asset_id > ?3
               AND (f.cluster_id IN (SELECT cluster_id FROM wanted)
                    OR f.manual_cluster_id IN (SELECT cluster_id FROM wanted))
             ORDER BY f.asset_id
             LIMIT ?4",
        )?;
        let inos = stmt
            .query_map(params![clusters, people, after_ino, limit.max(1)], |row| {
                row.get::<_, i64>(0)
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(inos)
    }

    /// Indexed assets with no lexical row yet (the startup reconcile).
    pub fn inos_missing_search_text(
        &self,
        limit: i64,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT a.ino FROM photo_assets a
             WHERE NOT EXISTS (SELECT 1 FROM photo_search_fts f WHERE f.rowid = a.ino)
             ORDER BY a.ino LIMIT ?1",
        )?;
        let inos = stmt
            .query_map(params![limit.max(1)], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(inos)
    }

    /// Every asset after `after_ino`, a page at a time: the catch-up pass
    /// rebuilds all documents (PA-329).
    pub fn asset_inos_after(
        &self,
        after_ino: i64,
        limit: i64,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        self.inos_after(
            "SELECT ino FROM photo_assets WHERE ino > ?1 ORDER BY ino LIMIT ?2",
            after_ino,
            limit,
        )
    }

    /// The assets with points in the collection, after `after_ino`: the
    /// catch-up pass rewrites who may see them (PA-329).
    pub fn published_clip_inos_after(
        &self,
        after_ino: i64,
        limit: i64,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        self.inos_after(
            "SELECT ino FROM photo_assets
             WHERE clip_published_model IS NOT NULL AND ino > ?1
             ORDER BY ino LIMIT ?2",
            after_ino,
            limit,
        )
    }

    fn inos_after(
        &self,
        sql: &str,
        after_ino: i64,
        limit: i64,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(sql)?;
        let inos = stmt
            .query_map(params![after_ino, limit.max(1)], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(inos)
    }

    /// Drop the lexical rows of assets that are gone — what a dropped
    /// `AssetDeleted` left (PA-329). Returns how many went.
    pub fn delete_orphan_search_text(&self) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        let removed = conn.execute(
            "DELETE FROM photo_search_fts WHERE rowid NOT IN (SELECT ino FROM photo_assets)",
            [],
        )?;
        Ok(removed)
    }
}

/// Chapter titles and subtitle-track names from an ffprobe dump.
///
/// Both are already in `raw_metadata` because the probe asks for chapters and
/// for every stream; this only lifts the human-written parts out of it.
fn container_text(raw_metadata: &str) -> String {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(raw_metadata) else {
        return String::new();
    };
    let mut parts = Vec::new();
    if let Some(chapters) = value.get("chapters").and_then(serde_json::Value::as_array) {
        for chapter in chapters {
            if let Some(title) = chapter
                .pointer("/tags/title")
                .and_then(serde_json::Value::as_str)
            {
                let title = title.trim();
                if !title.is_empty() {
                    parts.push(title.to_string());
                }
            }
        }
    }
    if let Some(streams) = value.get("streams").and_then(serde_json::Value::as_array) {
        for stream in streams {
            if stream.get("codec_type").and_then(serde_json::Value::as_str) != Some("subtitle") {
                continue;
            }
            for key in ["title", "language"] {
                if let Some(text) = stream
                    .pointer(&format!("/tags/{key}"))
                    .and_then(serde_json::Value::as_str)
                {
                    let text = text.trim();
                    if !text.is_empty() {
                        parts.push(text.to_string());
                    }
                }
            }
        }
    }
    parts.join(" ")
}

/// The caption prose out of a stored frame-caption unit array.
///
/// The units are serialised index units, so the caption is in the metadata
/// map beside the provider and the model. Anything unparseable yields an
/// empty string rather than an error: a malformed cache must not stop an
/// asset being indexed by everything else about it.
fn frame_caption_text(units_json: &str) -> String {
    let Ok(units) = serde_json::from_str::<serde_json::Value>(units_json) else {
        return String::new();
    };
    let Some(units) = units.as_array() else {
        return String::new();
    };
    let mut parts = Vec::new();
    for unit in units {
        let caption = unit
            .get("metadata")
            .and_then(|metadata| metadata.get("caption_text"))
            .and_then(serde_json::Value::as_str)
            .or_else(|| unit.get("summary").and_then(serde_json::Value::as_str));
        if let Some(caption) = caption {
            let caption = caption.trim();
            if !caption.is_empty() {
                parts.push(caption.to_string());
            }
        }
    }
    parts.join(" ")
}

fn truncate_chars(value: &str, limit: usize) -> String {
    if value.chars().count() <= limit {
        return value.to_string();
    }
    value.chars().take(limit).collect()
}
