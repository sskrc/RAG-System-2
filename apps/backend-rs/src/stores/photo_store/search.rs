//! The two halves of photo search that are not the SQL filter bar: the
//! lexical index (`photo_search_fts`), and the bookkeeping for the image
//! vectors published to the photo vector collection.
//!
//! Neither talks to Qdrant or to the AI worker — `photo_search_index_worker`
//! does that and calls in here for the SQLite side, so a store test needs no
//! network.

use super::*;
use crate::common::text_tokens;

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
}

/// How many characters of caption and OCR text reach the lexical index.
///
/// A scanned page can run to tens of thousands of characters, and every one
/// of them becomes two bi-gram tokens. The cut keeps one pathological file
/// from dominating the index; the same text is still searchable through the
/// caption/OCR vectors, which have no such limit.
const SEARCH_TEXT_LIMIT: usize = 4_000;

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
                    COALESCE(m.media_type, ''), m.captured_at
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
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows
            .into_iter()
            .filter_map(|(ino, file_uuid, model, blob, media_type, captured_at)| {
                Some(ClipPublishRow {
                    ino,
                    file_uuid,
                    model,
                    embedding: blob_to_f32_vec(&blob)?,
                    media_type,
                    captured_at,
                })
            })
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
    ) -> Result<Vec<(i64, Vec<f32>)>, Box<dyn std::error::Error + Send + Sync>> {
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

    pub fn mark_clip_published(
        &self,
        ino: i64,
        model: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        conn.execute(
            "UPDATE photo_assets SET clip_published_model = ?2 WHERE ino = ?1",
            params![ino, model],
        )?;
        Ok(())
    }

    // ----------------------------------------------------------------- labels

    /// Replace every label on one asset. Scoring is all-or-nothing per asset,
    /// so a rewrite is a delete plus the new rows in one transaction.
    pub fn replace_asset_labels(
        &self,
        ino: i64,
        labels: &[(&str, f32)],
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        tx.execute("DELETE FROM photo_asset_labels WHERE ino = ?1", params![ino])?;
        for (key, score) in labels {
            tx.execute(
                "INSERT INTO photo_asset_labels (ino, label_key, score) VALUES (?1, ?2, ?3)",
                params![ino, key, *score as f64],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn labels_for_asset(
        &self,
        ino: i64,
    ) -> Result<Vec<(String, f32)>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT label_key, score FROM photo_asset_labels WHERE ino = ?1 ORDER BY score DESC",
        )?;
        let rows = stmt
            .query_map(params![ino], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, f64>(1)? as f32))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Label keys with how many visible assets carry them, for the chips.
    pub fn label_counts(
        &self,
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
    ) -> Result<Vec<(String, i64)>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut sql = String::from(
            "SELECT l.label_key, COUNT(*) FROM photo_asset_labels l
             WHERE l.ino IN (SELECT id FROM photo_asset_view WHERE 1 = 1",
        );
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        if let Some(uid) = index_uid {
            append_user_index_filter(&mut sql, &mut params, uid, "");
        }
        append_asset_visibility_filter(&mut sql, &mut params, visibility);
        sql.push_str(") GROUP BY l.label_key ORDER BY COUNT(*) DESC, l.label_key");
        let params_ref = params.iter().map(|p| &**p);
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params_from_iter(params_ref), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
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
        let conn = self.reader();
        let base: Option<(String, String, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, String)> = conn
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

        let mut parts: Vec<String> = vec![filename];
        // Only the tail of the path: the mount prefix is on every asset and
        // would match every query that happens to contain it.
        parts.extend(
            virtual_path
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

        let caption: Option<(String, String)> = conn
            .query_row(
                "SELECT caption_text, keywords_json FROM media_image_captions WHERE blob_id = ?1",
                params![&file_uuid],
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
                 FROM media_transcriptions WHERE blob_id = ?1",
                params![&file_uuid],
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
                "SELECT units_json FROM media_frame_captions WHERE blob_id = ?1",
                params![&file_uuid],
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

        let mut labels =
            conn.prepare("SELECT label_key FROM photo_asset_labels WHERE ino = ?1")?;
        let label_keys = labels
            .query_map(params![ino], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        for key in label_keys {
            if let Some(terms) = crate::common::photo_labels::label_terms(&key) {
                parts.push(terms.to_string());
            }
        }

        Ok(Some(parts.join(" ")))
    }

    /// Write one asset's tokenised document, replacing any previous row.
    pub fn update_search_text(
        &self,
        ino: i64,
        source_text: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let document = text_tokens::fts_document(source_text);
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        tx.execute("DELETE FROM photo_search_fts WHERE rowid = ?1", params![ino])?;
        if !document.is_empty() {
            tx.execute(
                "INSERT INTO photo_search_fts (rowid, grams) VALUES (?1, ?2)",
                params![ino, document],
            )?;
        }
        tx.commit()?;
        Ok(())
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
    /// No visibility filter: the caller intersects the result with the SQL
    /// filter pass, which is where the ACL and per-user index rules live.
    pub fn search_fts(
        &self,
        query: &str,
        limit: i64,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        let Some(expression) = text_tokens::fts_match_query(query) else {
            return Ok(Vec::new());
        };
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT rowid FROM photo_search_fts
             WHERE grams MATCH ?1
             ORDER BY bm25(photo_search_fts) LIMIT ?2",
        )?;
        let inos = match stmt.query_map(params![expression, limit.max(1)], |row| row.get(0)) {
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
    pub fn inos_for_file_uuids(
        &self,
        file_uuids: &[String],
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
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
            .filter_map(|uuid| by_uuid.get(uuid).copied())
            .collect())
    }

    /// Assets whose path starts with `prefix`, for re-indexing after a move.
    pub fn inos_under_path_prefix(
        &self,
        prefix: &str,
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
             WHERE p.path = ?1 OR p.path GLOB ?2
             LIMIT ?3",
        )?;
        let inos = stmt
            .query_map(
                params![prefix, format!("{prefix}/*"), limit.max(1)],
                |row| row.get::<_, i64>(0),
            )?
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
