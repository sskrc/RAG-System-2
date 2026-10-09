use crate::common::inode::Inode;
use crate::common::media_types::{extension_lower, media_kind_for_name};
use crate::common::media_values::{
    capture_epoch, capture_epoch_upper_bound, capture_text, exif_number, format_exposure_time,
    format_f_number, format_focal_length, format_iso,
};
use crate::common::metadata::MetadataStore;
use crate::stores::photo_store::AssetVisibilityFilter;
use crate::storage::Storage;
use crate::stores::db::Database;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, ToSql};

/// Which content a derived artefact was computed from.
///
/// A blob and an inode are 1:1 and overwriting a file in place keeps its uuid
/// (see [[vfs-fsevent-sqlite-writer]]), so "same uuid" does not mean "same
/// bytes". Size plus mtime is the same evidence rsync settles for: it misses a
/// rewrite that keeps both, which for media files written through the mount
/// does not happen — the mount stamps mtime on every write.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ContentFingerprint {
    pub size: u64,
    /// Seconds since the epoch; `mtime` before 1970 clamps to 0.
    pub mtime: i64,
}

impl ContentFingerprint {
    pub fn of(inode: &Inode) -> Self {
        Self {
            size: inode.size,
            mtime: inode
                .mtime
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0),
        }
    }

    /// Whether a stored `(size, mtime)` pair describes this same content.
    /// A row written before the columns existed carries `-1`, which never
    /// matches — such a row is treated as unusable rather than trusted.
    fn matches(self, size: i64, mtime: i64) -> bool {
        size >= 0 && mtime >= 0 && size == self.size as i64 && mtime == self.mtime
    }
}
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize)]
pub struct MediaMetadata {
    pub file_uuid: String,
    pub ino: u64,
    /// Derived from the inode store at read time, not persisted in media_metadata.
    pub virtual_path: String,
    /// Derived from the inode store at read time, not persisted in media_metadata.
    pub filename: String,
    pub media_type: String,
    pub mime: Option<String>,
    pub extension: String,
    pub size: u64,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub duration_ms: Option<i64>,
    pub captured_at: Option<String>,
    pub modified_at: Option<i64>,
    pub gps_lat: Option<f64>,
    pub gps_lon: Option<f64>,
    pub gps_alt: Option<f64>,
    pub place_label: Option<String>,
    pub full_address: Option<String>,
    pub postal_code: Option<String>,
    pub camera_make: Option<String>,
    pub camera_model: Option<String>,
    pub lens_model: Option<String>,
    pub iso: Option<String>,
    pub f_number: Option<String>,
    pub exposure_time: Option<String>,
    pub focal_length: Option<String>,
    pub orientation: Option<String>,
    #[serde(skip_serializing)]
    pub raw_metadata: Option<String>,
    pub extracted_at: Option<i64>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Default)]
pub struct MediaMetadataQuery {
    pub q: Option<String>,
    pub file_uuids: Vec<String>,
    pub media_type: Option<String>,
    pub camera: Option<String>,
    pub cameras: Vec<String>,
    pub camera_match_all: bool,
    pub place: Option<String>,
    pub places: Vec<String>,
    pub place_match_all: bool,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub dir_prefixes: Vec<String>,
    pub limit: i64,
    pub offset: i64,
}

/// The vision caption of one still image, as it is stored and handed back.
///
/// The video twin (`media_frame_captions`) keeps whole IndexUnits because a
/// video has many of them and their shape is the worker's business. A photo
/// has exactly one caption, and two readers that are not the RAG worker want
/// it — the lexical index and a later re-embedding — so the pieces are named
/// here instead of hidden inside a unit blob.
///
/// `keywords` is the "検索キーワード" line the caption prompt asks for, split
/// into terms. It is kept beside the text rather than carved out of it: the
/// lexical index wants the terms as separate tokens, while the Qdrant unit
/// must stay exactly the text the model wrote.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageCaptionRecord {
    pub caption_text: String,
    #[serde(default)]
    pub caption_model: String,
    #[serde(default)]
    pub caption_provider: String,
    #[serde(default)]
    pub keywords: Vec<String>,
}

pub struct MediaMetadataStore {
    /// Writes go through the process-wide writer connection owned by
    /// [`Database`] (shared with every other store on the same file).
    db: Arc<Database>,
}

impl MediaMetadataStore {
    /// Lock the shared write connection. Never call another store while
    /// holding it (they share the mutex).
    #[track_caller]
    fn writer(&self) -> crate::stores::db::WriterGuard<'_> {
        self.db.writer()
    }

    /// A read-only connection from the shared pool ([`Database::reader`]).
    /// Never waits on the writer.
    fn reader(&self) -> parking_lot::MutexGuard<'_, Connection> {
        self.db.reader()
    }

    /// Schema and PRAGMAs are owned by [`Database`]. `media_metadata` is the
    /// RDB source of truth for file-intrinsic media metadata keyed by
    /// file_uuid; inode-derived presentation fields (filename, virtual_path)
    /// are resolved from the inode store when needed.
    pub fn new(db: Arc<Database>) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        Ok(Self {
            db,
        })
    }

    /// Drop derivatives — EXIF, transcriptions, frame and image captions —
    /// whose blob no inode has any more: left by an upsert that raced the
    /// file's deletion before PA-134. Run once at startup; returns how many
    /// rows went.
    pub fn remove_orphans(&self) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        let mut removed = 0;
        for table in ["media_metadata", "media_transcriptions", "media_frame_captions", "media_image_captions"] {
            removed += conn.execute(
                &format!(
                    "DELETE FROM {table} WHERE NOT EXISTS (SELECT 1 FROM inodes i WHERE i.blob_id = {table}.blob_id)"
                ),
                [],
            )?;
        }
        Ok(removed)
    }

    pub fn upsert(
        &self,
        metadata: &MediaMetadata,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        // Only for a blob a live file still has: a probe that finishes after
        // the file was deleted used to recreate its blob row, and the row
        // and its metadata stayed forever (PA-134).
        if !blob_has_inode(&conn, &metadata.file_uuid)? {
            return Ok(());
        }
        conn.execute(
            "INSERT OR IGNORE INTO blobs (blob_id, size, created_at) VALUES (?1, ?2, ?3)",
            params![metadata.file_uuid, metadata.size as i64, unix_now()],
        )?;
        conn.execute(
            r#"
            INSERT INTO media_metadata (
                blob_id, media_type, mime, extension, size,
                width, height, duration_ms, captured_at, modified_at, gps_lat, gps_lon,
                gps_alt, place_label, full_address, postal_code,
                camera_make, camera_model, lens_model, iso, f_number,
                exposure_time, focal_length, orientation, raw_metadata, extracted_at, updated_at
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
                ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25,
                ?26, ?27
            )
            ON CONFLICT(blob_id) DO UPDATE SET
                media_type = excluded.media_type,
                mime = excluded.mime,
                extension = excluded.extension,
                size = excluded.size,
                width = excluded.width,
                height = excluded.height,
                duration_ms = excluded.duration_ms,
                captured_at = excluded.captured_at,
                modified_at = excluded.modified_at,
                gps_lat = excluded.gps_lat,
                gps_lon = excluded.gps_lon,
                gps_alt = excluded.gps_alt,
                place_label = excluded.place_label,
                full_address = COALESCE(excluded.full_address, media_metadata.full_address),
                postal_code = COALESCE(excluded.postal_code, media_metadata.postal_code),
                camera_make = excluded.camera_make,
                camera_model = excluded.camera_model,
                lens_model = excluded.lens_model,
                iso = excluded.iso,
                f_number = excluded.f_number,
                exposure_time = excluded.exposure_time,
                focal_length = excluded.focal_length,
                orientation = excluded.orientation,
                raw_metadata = excluded.raw_metadata,
                extracted_at = excluded.extracted_at,
                updated_at = excluded.updated_at
            "#,
            params![
                metadata.file_uuid,
                metadata.media_type,
                metadata.mime,
                metadata.extension,
                metadata.size as i64,
                metadata.width,
                metadata.height,
                metadata.duration_ms,
                metadata.captured_at.as_deref().and_then(capture_epoch),
                metadata.modified_at,
                metadata.gps_lat,
                metadata.gps_lon,
                metadata.gps_alt,
                metadata.place_label,
                metadata.full_address,
                metadata.postal_code,
                metadata.camera_make,
                metadata.camera_model,
                metadata.lens_model,
                metadata.iso.as_deref().and_then(exif_number),
                metadata.f_number.as_deref().and_then(exif_number),
                metadata.exposure_time.as_deref().and_then(exif_number),
                metadata.focal_length.as_deref().and_then(exif_number),
                metadata.orientation,
                metadata.raw_metadata,
                metadata.extracted_at,
                metadata.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn update_orientation(
        &self,
        file_uuid: &str,
        orientation: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        conn.execute(
            "UPDATE media_metadata SET orientation = ?1, updated_at = ?2 WHERE blob_id = ?3",
            params![orientation, now, file_uuid],
        )?;
        Ok(())
    }

    pub fn get_by_uuid(
        &self,
        file_uuid: &str,
    ) -> Result<Option<MediaMetadata>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        Ok(conn
            .query_row(
                &media_metadata_select("WHERE m.blob_id = ?1"),
                params![file_uuid],
                map_media_metadata,
            )
            .optional()?)
    }

    /// Drop the metadata of the blob behind `ino`. Rows also disappear on
    /// their own when the blob is removed with its last inode.
    pub fn delete_by_ino(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        conn.execute(
            "DELETE FROM media_metadata
             WHERE blob_id IN (SELECT blob_id FROM inodes WHERE ino = ?1)",
            params![ino as i64],
        )?;
        Ok(())
    }

    pub fn upsert_transcription(
        &self,
        file_uuid: &str,
        ino: u64,
        transcription_json: &Value,
        source: ContentFingerprint,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let _ = ino; // transcriptions are a property of the content, not the tree position
        let conn = self.writer();
        // Only for a blob a live file still has (PA-134).
        if !blob_has_inode(&conn, file_uuid)? {
            return Ok(());
        }
        conn.execute(
            "INSERT OR IGNORE INTO blobs (blob_id, size, created_at) VALUES (?1, 0, ?2)",
            params![file_uuid, unix_now()],
        )?;
        conn.execute(
            r#"
            INSERT INTO media_transcriptions (blob_id, transcription_json, source_size, source_mtime)
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(blob_id) DO UPDATE SET
                transcription_json = excluded.transcription_json,
                source_size = excluded.source_size,
                source_mtime = excluded.source_mtime
            "#,
            params![
                file_uuid,
                transcription_json.to_string(),
                source.size as i64,
                source.mtime
            ],
        )?;
        Ok(())
    }

    pub fn get_transcription_by_uuid(
        &self,
        file_uuid: &str,
    ) -> Result<Option<Value>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let raw = conn
            .query_row(
                "SELECT transcription_json FROM media_transcriptions WHERE blob_id = ?1",
                params![file_uuid],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        Ok(raw.and_then(|raw| serde_json::from_str::<Value>(&raw).ok()))
    }

    /// The stored transcription, but only when it still describes the file's
    /// current content.
    ///
    /// Use this wherever the text would be *reused* instead of recomputed
    /// (remaining.md 5). `get_transcription_by_uuid` answers "what text do we
    /// have", which is right for showing a transcript that the user asked for
    /// and wrong for deciding not to run whisper: a file overwritten in place
    /// keeps its uuid, so the unchecked read can hand back text for content
    /// that is gone.
    pub fn get_fresh_transcription_by_uuid(
        &self,
        file_uuid: &str,
        current: ContentFingerprint,
    ) -> Result<Option<Value>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let row = conn
            .query_row(
                "SELECT transcription_json, source_size, source_mtime
                 FROM media_transcriptions WHERE blob_id = ?1",
                params![file_uuid],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                },
            )
            .optional()?;
        let Some((raw, size, mtime)) = row else {
            return Ok(None);
        };
        if !current.matches(size, mtime) {
            return Ok(None);
        }
        Ok(serde_json::from_str::<Value>(&raw).ok())
    }

    /// Store the frame captions for this content, replacing any earlier set.
    pub fn upsert_frame_captions(
        &self,
        file_uuid: &str,
        units_json: &Value,
        source: ContentFingerprint,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        // Only for a blob a live file still has (PA-134).
        if !blob_has_inode(&conn, file_uuid)? {
            return Ok(());
        }
        conn.execute(
            "INSERT OR IGNORE INTO blobs (blob_id, size, created_at) VALUES (?1, 0, ?2)",
            params![file_uuid, unix_now()],
        )?;
        conn.execute(
            r#"
            INSERT INTO media_frame_captions (blob_id, units_json, source_size, source_mtime)
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(blob_id) DO UPDATE SET
                units_json = excluded.units_json,
                source_size = excluded.source_size,
                source_mtime = excluded.source_mtime
            "#,
            params![
                file_uuid,
                units_json.to_string(),
                source.size as i64,
                source.mtime
            ],
        )?;
        Ok(())
    }

    /// The stored frame captions, only while they still describe the file's
    /// current content. See [`Self::get_fresh_transcription_by_uuid`].
    pub fn get_fresh_frame_captions_by_uuid(
        &self,
        file_uuid: &str,
        current: ContentFingerprint,
    ) -> Result<Option<Value>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let row = conn
            .query_row(
                "SELECT units_json, source_size, source_mtime
                 FROM media_frame_captions WHERE blob_id = ?1",
                params![file_uuid],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                },
            )
            .optional()?;
        let Some((raw, size, mtime)) = row else {
            return Ok(None);
        };
        if !current.matches(size, mtime) {
            return Ok(None);
        }
        Ok(serde_json::from_str::<Value>(&raw).ok())
    }

    /// Drop the frame captions when they no longer match the file's content.
    pub fn delete_stale_frame_captions(
        &self,
        file_uuid: &str,
        current: ContentFingerprint,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        let removed = conn.execute(
            "DELETE FROM media_frame_captions
             WHERE blob_id = ?1 AND (source_size != ?2 OR source_mtime != ?3)",
            params![file_uuid, current.size as i64, current.mtime],
        )?;
        Ok(removed > 0)
    }

    /// Store the caption of a still image, replacing any earlier one.
    pub fn upsert_image_caption(
        &self,
        file_uuid: &str,
        caption: &ImageCaptionRecord,
        source: ContentFingerprint,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        // `keywords` is an array in Rust and a JSON array in SQL; serialising
        // here (rather than storing a joined string) keeps the separator out
        // of the terms, which may themselves contain `、` inside a phrase.
        let keywords_json = serde_json::to_string(&caption.keywords)?;
        let conn = self.writer();
        // Same reason as the twins above: the blob row is normally already
        // there, but the FK must hold if the caption lands first.
        // Only for a blob a live file still has (PA-134).
        if !blob_has_inode(&conn, file_uuid)? {
            return Ok(());
        }
        conn.execute(
            "INSERT OR IGNORE INTO blobs (blob_id, size, created_at) VALUES (?1, 0, ?2)",
            params![file_uuid, unix_now()],
        )?;
        conn.execute(
            r#"
            INSERT INTO media_image_captions (
                blob_id, caption_text, caption_model, caption_provider,
                keywords_json, source_size, source_mtime
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
            ON CONFLICT(blob_id) DO UPDATE SET
                caption_text = excluded.caption_text,
                caption_model = excluded.caption_model,
                caption_provider = excluded.caption_provider,
                keywords_json = excluded.keywords_json,
                source_size = excluded.source_size,
                source_mtime = excluded.source_mtime
            "#,
            params![
                file_uuid,
                caption.caption_text,
                caption.caption_model,
                caption.caption_provider,
                keywords_json,
                source.size as i64,
                source.mtime
            ],
        )?;
        Ok(())
    }

    /// The stored image caption, only while it still describes the file's
    /// current content. See [`Self::get_fresh_transcription_by_uuid`].
    pub fn get_fresh_image_caption_by_uuid(
        &self,
        file_uuid: &str,
        current: ContentFingerprint,
    ) -> Result<Option<ImageCaptionRecord>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let row = conn
            .query_row(
                "SELECT caption_text, caption_model, caption_provider, keywords_json,
                        source_size, source_mtime
                 FROM media_image_captions WHERE blob_id = ?1",
                params![file_uuid],
                |row| {
                    Ok((
                        ImageCaptionRecord {
                            caption_text: row.get::<_, String>(0)?,
                            caption_model: row.get::<_, String>(1)?,
                            caption_provider: row.get::<_, String>(2)?,
                            // A row whose keywords never parsed is still a
                            // usable caption; only the terms are lost.
                            keywords: serde_json::from_str(&row.get::<_, String>(3)?)
                                .unwrap_or_default(),
                        },
                        row.get::<_, i64>(4)?,
                        row.get::<_, i64>(5)?,
                    ))
                },
            )
            .optional()?;
        let Some((caption, size, mtime)) = row else {
            return Ok(None);
        };
        if !current.matches(size, mtime) {
            return Ok(None);
        }
        Ok(Some(caption))
    }

    /// Drop the image caption whatever it was computed from.
    ///
    /// The fingerprint twin below is the usual way in: content changes come
    /// through the mount, which stamps the mtime, so "the pair moved" is the
    /// evidence that the caption is out of date. An EXIF rotation is the one
    /// write that deliberately keeps both (rotate-touches-mtime-2026-09-21.md),
    /// so it says so here instead of leaving the caption to look fresh — it
    /// describes the picture the vision model saw lying on its side.
    pub fn delete_image_caption(
        &self,
        file_uuid: &str,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        let removed = conn.execute(
            "DELETE FROM media_image_captions WHERE blob_id = ?1",
            params![file_uuid],
        )?;
        Ok(removed > 0)
    }

    /// Drop the image caption when it no longer matches the file's content.
    pub fn delete_stale_image_caption(
        &self,
        file_uuid: &str,
        current: ContentFingerprint,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        let removed = conn.execute(
            "DELETE FROM media_image_captions
             WHERE blob_id = ?1 AND (source_size != ?2 OR source_mtime != ?3)",
            params![file_uuid, current.size as i64, current.mtime],
        )?;
        Ok(removed > 0)
    }

    /// Drop the transcription when it no longer matches the file's content.
    /// Returns whether a row was removed.
    pub fn delete_stale_transcription(
        &self,
        file_uuid: &str,
        current: ContentFingerprint,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        let removed = conn.execute(
            "DELETE FROM media_transcriptions
             WHERE blob_id = ?1 AND (source_size != ?2 OR source_mtime != ?3)",
            params![file_uuid, current.size as i64, current.mtime],
        )?;
        Ok(removed > 0)
    }

    /// Whether the rows derived from `inode`'s content describe it as it is
    /// now: for a media file, a fresh metadata row and no transcription or
    /// caption of other content; for any other file, no rows at all. The
    /// media event worker asks it of every file after dropped events, and
    /// redoes the ones that answer no (PA-329).
    pub fn describes(&self, inode: &Inode) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let Some(file_uuid) = inode.file_uuid.as_deref() else {
            return Ok(true);
        };
        if media_kind_for_name(&inode.name).is_none() {
            let any_row: bool = self.reader().query_row(
                "SELECT EXISTS (SELECT 1 FROM media_metadata WHERE blob_id = ?1)
                     OR EXISTS (SELECT 1 FROM media_transcriptions WHERE blob_id = ?1)
                     OR EXISTS (SELECT 1 FROM media_frame_captions WHERE blob_id = ?1)
                     OR EXISTS (SELECT 1 FROM media_image_captions WHERE blob_id = ?1)",
                params![file_uuid],
                |row| row.get(0),
            )?;
            return Ok(!any_row);
        }
        let current = ContentFingerprint::of(inode);
        let stale: bool = self.reader().query_row(
            "SELECT EXISTS (SELECT 1 FROM media_transcriptions
                            WHERE blob_id = ?1 AND (source_size != ?2 OR source_mtime != ?3))
                 OR EXISTS (SELECT 1 FROM media_frame_captions
                            WHERE blob_id = ?1 AND (source_size != ?2 OR source_mtime != ?3))
                 OR EXISTS (SELECT 1 FROM media_image_captions
                            WHERE blob_id = ?1 AND (source_size != ?2 OR source_mtime != ?3))",
            params![file_uuid, current.size as i64, current.mtime],
            |row| row.get(0),
        )?;
        if stale {
            return Ok(false);
        }
        Ok(self
            .get_by_uuid(file_uuid)?
            .is_some_and(|existing| metadata_is_fresh(&existing, inode)))
    }

    pub fn get_transcription_by_ino(
        &self,
        ino: u64,
    ) -> Result<Option<Value>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let raw = conn
            .query_row(
                "SELECT transcription_json FROM media_transcriptions
                 WHERE blob_id IN (SELECT blob_id FROM inodes WHERE ino = ?1)",
                params![ino as i64],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        Ok(raw.and_then(|raw| serde_json::from_str::<Value>(&raw).ok()))
    }

    /// Forget everything derived from this inode's content: the transcription,
    /// the frame captions, and the image caption.
    ///
    /// All three are reused to skip GPU work (remaining.md 5), so a file that
    /// stops being media — or stops existing — has to take them with it, or
    /// the next file to land on the same blob would inherit them.
    pub fn delete_transcription_by_ino(
        &self,
        ino: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        for table in [
            "media_transcriptions",
            "media_frame_captions",
            "media_image_captions",
        ] {
            conn.execute(
                &format!(
                    "DELETE FROM {table}
                     WHERE blob_id IN (SELECT blob_id FROM inodes WHERE ino = ?1)"
                ),
                params![ino as i64],
            )?;
        }
        Ok(())
    }

    /// Media rows matching `query`, newest first.
    ///
    /// One sorted pass that stops once it has `offset + limit` rows (PA-87).
    /// The text query and the folder scope depend on each file's path, which
    /// comes from the inode tree, so the exact test stays in Rust; but both
    /// are first narrowed in SQL — the folders' subtrees, and (for a plain
    /// ASCII word) the rows whose name, ancestors or text columns can match —
    /// so the pass reads only rows that might qualify. The old loop re-ran
    /// the whole sorted query with a growing OFFSET for every batch until
    /// enough rows passed the Rust test: quadratic in the table for a query
    /// that matches little. Blocking; callers run it with spawn_blocking.
    ///
    /// Only the files `visibility` lets the caller see are rows, so the
    /// offset and the limit count those; a folder scope is only a folder
    /// `folder_visible` admits (security-review-2026-10-07.md SC-9).
    pub fn search(
        &self,
        metadata_store: &dyn MetadataStore,
        query: MediaMetadataQuery,
        visibility: AssetVisibilityFilter,
        folder_visible: &dyn Fn(u64) -> bool,
    ) -> Result<Vec<MediaMetadata>, Box<dyn std::error::Error + Send + Sync>> {
        let requested_limit = query.limit.clamp(1, 500);
        let requested_offset = query.offset.max(0);
        let target_count = (requested_offset + requested_limit) as usize;
        let q = clean_optional(query.q.clone());
        let dir_prefixes = normalize_dir_prefixes(query.dir_prefixes.clone());

        let scope = if dir_prefixes.is_empty() || dir_prefixes.iter().any(|prefix| prefix == "/") {
            None
        } else {
            let inos: Vec<u64> = dir_prefixes
                .iter()
                .filter_map(|prefix| resolve_directory(metadata_store, prefix))
                .filter(|ino| folder_visible(*ino))
                .collect();
            if inos.is_empty() {
                return Ok(Vec::new());
            }
            Some(inos)
        };
        let word = q.as_deref().and_then(prefilter_word);

        let (sql, params) = self.search_sql(&query, scope.as_deref(), word.as_deref(), visibility);
        let conn = self.reader();
        let mut stmt = conn.prepare(&sql)?;
        let mut rows = stmt.query(params_from_iter(params.iter().map(|value| &**value)))?;
        let mut collected = Vec::new();
        while let Some(row) = rows.next()? {
            let record = project_media_metadata(metadata_store, map_media_metadata(row)?);
            if !record_matches_scope(&record, q.as_deref(), &dir_prefixes) {
                continue;
            }
            collected.push(record);
            if collected.len() >= target_count {
                break;
            }
        }

        Ok(collected
            .into_iter()
            .skip(requested_offset as usize)
            .take(requested_limit as usize)
            .collect())
    }

    /// The candidate query: every SQL-side filter, sorted, unlimited (the
    /// caller stops reading when it has enough).
    fn search_sql(
        &self,
        query: &MediaMetadataQuery,
        scope: Option<&[u64]>,
        word: Option<&str>,
        visibility: AssetVisibilityFilter,
    ) -> (String, Vec<Box<dyn ToSql>>) {
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        // The folders' subtrees, and the entries a plain word can match by
        // name together with everything below them.
        let mut ctes: Vec<String> = Vec::new();
        if let Some(scope) = scope {
            let roots = vec!["SELECT ?"; scope.len()].join(" UNION ");
            ctes.push(format!(
                "scope(ino) AS ({roots} UNION SELECT d.child_ino FROM dir_entries d JOIN scope s ON d.parent_ino = s.ino)"
            ));
            for ino in scope {
                params.push(Box::new(*ino as i64));
            }
        }
        if let Some(word) = word {
            ctes.push(
                "named(ino) AS (SELECT child_ino FROM dir_entries WHERE name LIKE ? ESCAPE '\\' \
                 UNION SELECT d.child_ino FROM dir_entries d JOIN named n ON d.parent_ino = n.ino)"
                    .to_string(),
            );
            params.push(Box::new(escaped_like_pattern(word)));
        }
        let mut sql = if ctes.is_empty() {
            String::new()
        } else {
            format!("WITH RECURSIVE {} ", ctes.join(", "))
        };
        sql.push_str(&media_metadata_select("WHERE 1 = 1"));
        if scope.is_some() {
            sql.push_str(
                " AND EXISTS (SELECT 1 FROM inodes i JOIN dir_entries d ON d.child_ino = i.ino \
                 WHERE i.blob_id = m.blob_id AND d.parent_ino IN (SELECT ino FROM scope))",
            );
        }
        if let Some(word) = word {
            let pattern = escaped_like_pattern(word);
            let columns = [
                "m.place_label",
                "m.full_address",
                "m.postal_code",
                "m.camera_make",
                "m.camera_model",
                "m.lens_model",
            ];
            sql.push_str(" AND (EXISTS (SELECT 1 FROM inodes i WHERE i.blob_id = m.blob_id AND i.ino IN (SELECT ino FROM named))");
            for column in columns {
                sql.push_str(&format!(" OR {column} LIKE ? ESCAPE '\\'"));
                params.push(Box::new(pattern.clone()));
            }
            sql.push(')');
        }

        if let Some(media_type) = clean_optional(query.media_type.clone()) {
            sql.push_str(" AND media_type = ?");
            params.push(Box::new(media_type));
        }
        let file_uuids = clean_strings(query.file_uuids.clone());
        if !file_uuids.is_empty() {
            sql.push_str(" AND m.blob_id IN (");
            for index in 0..file_uuids.len() {
                if index > 0 {
                    sql.push_str(", ");
                }
                sql.push('?');
            }
            sql.push(')');
            for file_uuid in file_uuids {
                params.push(Box::new(file_uuid));
            }
        }
        if let Some(date_from) = clean_optional(query.date_from.clone())
            .as_deref()
            .and_then(capture_epoch)
        {
            sql.push_str(" AND captured_at >= ?");
            params.push(Box::new(date_from));
        }
        if let Some(date_to) = clean_optional(query.date_to.clone())
            .as_deref()
            .and_then(capture_epoch_upper_bound)
        {
            sql.push_str(" AND captured_at <= ?");
            params.push(Box::new(date_to));
        }
        let mut cameras = clean_strings(query.cameras.clone());
        if let Some(camera) = clean_optional(query.camera.clone()) {
            cameras.push(camera);
        }
        cameras = clean_strings(cameras);
        append_text_match_group(
            &mut sql,
            &mut params,
            &cameras,
            query.camera_match_all,
            &["camera_make", "camera_model", "lens_model"],
        );
        let mut places = clean_strings(query.places.clone());
        if let Some(place) = clean_optional(query.place.clone()) {
            places.push(place);
        }
        places = clean_strings(places);
        append_text_match_group(
            &mut sql,
            &mut params,
            &places,
            query.place_match_all,
            &["place_label", "full_address", "postal_code"],
        );

        crate::stores::photo_store::append_file_visibility_filter(
            &mut sql,
            &mut params,
            visibility,
            "i.blob_id = m.blob_id",
        );

        sql.push_str(" ORDER BY COALESCE(captured_at, 0) DESC, COALESCE(modified_at, 0) DESC, ino DESC");
        (sql, params)
    }
}

/// One async mutex per file uuid, held while its metadata is being probed.
/// Entries are dropped once nobody holds them, so the map stays small.
fn probe_lock_for(file_uuid: &str) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    > =
        std::sync::OnceLock::new();
    let locks = LOCKS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    let mut locks = locks.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if locks.len() > 256 {
        locks.retain(|_, lock| Arc::strong_count(lock) > 1);
    }
    locks
        .entry(file_uuid.to_string())
        .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
        .clone()
}

pub async fn ensure_media_metadata(
    store: &MediaMetadataStore,
    metadata_store: &dyn MetadataStore,
    storage: &Storage,
    inode: &Arc<Inode>,
) -> Result<Option<MediaMetadata>, Box<dyn std::error::Error + Send + Sync>> {
    let Some(file_uuid) = inode.file_uuid.clone() else {
        return Ok(None);
    };
    let Some(extension) = extension_lower(&inode.name) else {
        return Ok(None);
    };
    let Some(media_type) = media_kind_for_name(&inode.name) else {
        return Ok(None);
    };
    let modified_at = system_time_to_unix(inode.mtime);
    let virtual_path =
        crate::util::get_full_path(metadata_store, inode.id).unwrap_or_else(|_| inode.name.clone());
    let mime = derive_media_mime(&inode.name);

    let is_fresh = |existing: &MediaMetadata| metadata_is_fresh(existing, inode);
    if let Some(existing) = store.get_by_uuid(&file_uuid)? {
        if is_fresh(&existing) {
            return Ok(Some(project_media_metadata(metadata_store, existing)));
        }
    }

    // Two workers (media metadata, photo) debounce the same FsEvent for the
    // same 2 s and both land here; without this lock both saw "stale" and
    // both spawned exiftool / ffprobe. The second waits and re-reads
    // (efficiency-fixes-2026-09-19.md 段 2).
    let probe_lock = probe_lock_for(&file_uuid);
    let _probe_guard = probe_lock.lock().await;
    if let Some(existing) = store.get_by_uuid(&file_uuid)? {
        if is_fresh(&existing) {
            return Ok(Some(project_media_metadata(metadata_store, existing)));
        }
    }

    // media_metadata is the sole source of truth for image/video metadata.
    // Rebuild missing or stale rows from the file itself so this layer never
    // depends on Photo Explorer, RAG, or another metadata projection.
    // As its backend opened it (SR-91).
    let readable =
        crate::storage::local_read::local_read(storage, metadata_store, Some(&file_uuid), inode.id);
    let raw_metadata = match &readable {
        Some(readable) => {
            crate::common::metadata_extractor::extract_metadata(readable.path(), &inode.name).await
        }
        None => None,
    };

    let parsed = raw_metadata
        .as_deref()
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .map(|value| parse_media_metadata(&value, media_type))
        .unwrap_or_default();
    let now = unix_now();
    let record = MediaMetadata {
        file_uuid,
        ino: inode.id,
        virtual_path,
        filename: inode.name.clone(),
        media_type: media_type.to_string(),
        mime,
        extension,
        size: inode.size,
        width: parsed.width,
        height: parsed.height,
        duration_ms: parsed.duration_ms,
        captured_at: parsed.captured_at,
        modified_at,
        gps_lat: parsed.gps_lat,
        gps_lon: parsed.gps_lon,
        gps_alt: parsed.gps_alt,
        place_label: parsed.place_label,
        full_address: parsed.full_address,
        postal_code: parsed.postal_code,
        camera_make: parsed.camera_make,
        camera_model: parsed.camera_model,
        lens_model: parsed.lens_model,
        iso: parsed.iso,
        f_number: parsed.f_number,
        exposure_time: parsed.exposure_time,
        focal_length: parsed.focal_length,
        orientation: parsed.orientation,
        raw_metadata,
        extracted_at: Some(now),
        updated_at: now,
    };
    store.upsert(&record)?;
    Ok(Some(record))
}

/// Whether `existing` was extracted from `inode` as it is now — the same
/// size, mtime and kind of name — so [`ensure_media_metadata`] can skip the
/// probe.
fn metadata_is_fresh(existing: &MediaMetadata, inode: &Inode) -> bool {
    let (Some(extension), Some(media_type)) =
        (extension_lower(&inode.name), media_kind_for_name(&inode.name))
    else {
        return false;
    };
    existing.ino == inode.id
        && existing.size == inode.size
        && existing.modified_at == system_time_to_unix(inode.mtime)
        && existing.extension == extension
        && existing.media_type == media_type
        && existing.mime == derive_media_mime(&inode.name)
}

#[derive(Default)]
struct ParsedMediaMetadata {
    width: Option<i64>,
    height: Option<i64>,
    duration_ms: Option<i64>,
    captured_at: Option<String>,
    gps_lat: Option<f64>,
    gps_lon: Option<f64>,
    gps_alt: Option<f64>,
    place_label: Option<String>,
    full_address: Option<String>,
    postal_code: Option<String>,
    camera_make: Option<String>,
    camera_model: Option<String>,
    lens_model: Option<String>,
    iso: Option<String>,
    f_number: Option<String>,
    exposure_time: Option<String>,
    focal_length: Option<String>,
    orientation: Option<String>,
}

fn parse_media_metadata(value: &Value, media_type: &str) -> ParsedMediaMetadata {
    if media_type == "video" {
        parse_ffprobe_metadata(value)
    } else {
        parse_exif_metadata(value)
    }
}

fn parse_exif_metadata(value: &Value) -> ParsedMediaMetadata {
    ParsedMediaMetadata {
        width: get_i64(value, &["ImageWidth"]).or_else(|| get_i64(value, &["ExifImageWidth"])),
        height: get_i64(value, &["ImageHeight"]).or_else(|| get_i64(value, &["ExifImageHeight"])),
        captured_at: get_string(value, &["DateTimeOriginal"])
            .or_else(|| get_string(value, &["CreateDate"]))
            .or_else(|| get_string(value, &["ModifyDate"]))
            .map(|value| normalize_capture_date(&value)),
        gps_lat: parse_exif_coordinate(value, &["GPSLatitude"], &["GPSLatitudeRef"]),
        gps_lon: parse_exif_coordinate(value, &["GPSLongitude"], &["GPSLongitudeRef"]),
        gps_alt: get_f64(value, &["GPSAltitude"]),
        place_label: first_string(
            value,
            &[
                &["Location"],
                &["City"],
                &["State"],
                &["Country"],
                &["GPSPosition"],
            ],
        ),
        full_address: first_string(
            value,
            &[
                &["Address"],
                &["LocationShownLocationName"],
                &["LocationCreatedLocationName"],
            ],
        ),
        postal_code: first_string(
            value,
            &[
                &["PostalCode"],
                &["LocationShownPostalCode"],
                &["LocationCreatedPostalCode"],
            ],
        ),
        camera_make: get_string(value, &["Make"]),
        camera_model: get_string(value, &["Model"]),
        lens_model: get_string(value, &["LensModel"]).or_else(|| get_string(value, &["LensID"])),
        iso: get_string(value, &["ISO"]),
        f_number: get_string(value, &["FNumber"]),
        exposure_time: get_string(value, &["ExposureTime"]),
        focal_length: get_string(value, &["FocalLength"]),
        orientation: get_string(value, &["Orientation"]),
        ..ParsedMediaMetadata::default()
    }
}

fn parse_exif_coordinate(
    value: &Value,
    coordinate_path: &[&str],
    ref_path: &[&str],
) -> Option<f64> {
    let raw = get_value(value, coordinate_path)?;
    let ref_text = get_value(value, ref_path).and_then(value_text);
    value_text(raw).and_then(|text| parse_coordinate_text(&text, ref_text.as_deref()))
}

fn parse_ffprobe_metadata(value: &Value) -> ParsedMediaMetadata {
    let video_stream = value
        .get("streams")
        .and_then(Value::as_array)
        .and_then(|streams| {
            streams
                .iter()
                .find(|stream| stream.get("codec_type").and_then(Value::as_str) == Some("video"))
        });
    let format = value.get("format");
    let tags = format.and_then(|value| value.get("tags"));

    ParsedMediaMetadata {
        width: video_stream.and_then(|value| get_i64(value, &["width"])),
        height: video_stream.and_then(|value| get_i64(value, &["height"])),
        duration_ms: format
            .and_then(|value| get_f64(value, &["duration"]))
            .map(|seconds| (seconds * 1000.0).round() as i64),
        captured_at: tags
            .and_then(|value| get_string(value, &["creation_time"]))
            .map(|value| normalize_capture_date(&value)),
        place_label: tags.and_then(|value| {
            first_string(
                value,
                &[&["location"], &["com.apple.quicktime.location.ISO6709"]],
            )
        }),
        camera_make: tags.and_then(|value| {
            get_string(value, &["com.apple.quicktime.make"])
                .or_else(|| get_string(value, &["make"]))
        }),
        camera_model: tags.and_then(|value| {
            get_string(value, &["com.apple.quicktime.model"])
                .or_else(|| get_string(value, &["model"]))
        }),
        orientation: video_stream
            .and_then(|value| get_string(value, &["side_data_list", "0", "rotation"])),
        ..ParsedMediaMetadata::default()
    }
}

fn first_string(value: &Value, paths: &[&[&str]]) -> Option<String> {
    paths.iter().find_map(|path| get_string(value, path))
}

fn get_string(value: &Value, path: &[&str]) -> Option<String> {
    value_text(get_value(value, path)?)
}

fn get_i64(value: &Value, path: &[&str]) -> Option<i64> {
    let value = get_value(value, path)?;
    value
        .as_i64()
        .or_else(|| value.as_u64().map(|value| value as i64))
        .or_else(|| value.as_f64().map(|value| value.round() as i64))
        .or_else(|| value.as_str().and_then(|value| value.trim().parse().ok()))
}

fn get_f64(value: &Value, path: &[&str]) -> Option<f64> {
    let value = get_value(value, path)?;
    value
        .as_f64()
        .or_else(|| value.as_i64().map(|value| value as f64))
        .or_else(|| value.as_u64().map(|value| value as f64))
        .or_else(|| value.as_str().and_then(parse_f64_prefix))
}

fn value_text(value: &Value) -> Option<String> {
    match value {
        Value::String(value) => clean_optional(Some(value.clone())),
        Value::Number(value) => Some(value.to_string()),
        Value::Bool(value) => Some(value.to_string()),
        _ => None,
    }
}

fn get_value<'a>(value: &'a Value, path: &[&str]) -> Option<&'a Value> {
    let mut current = value;
    for part in path {
        current = match current {
            Value::Object(map) => map.get(*part)?,
            Value::Array(values) => values.get(part.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    Some(current)
}

fn parse_coordinate_text(value: &str, ref_text: Option<&str>) -> Option<f64> {
    let hemisphere = parse_hemisphere(ref_text).or_else(|| parse_hemisphere(Some(value)));
    let numbers = extract_numeric_values(value);
    if numbers.is_empty() {
        return None;
    }

    let lower = value.to_ascii_lowercase();
    let has_dms_markers = value.contains('°')
        || value.contains('º')
        || value.contains('′')
        || value.contains('"')
        || value.contains('″')
        || lower.contains("deg")
        || lower.contains("degree");

    let mut coordinate = if numbers.len() >= 3 || (has_dms_markers && numbers.len() >= 2) {
        let degrees = numbers[0];
        let minutes = numbers.get(1).copied().unwrap_or(0.0);
        let seconds = numbers.get(2).copied().unwrap_or(0.0);
        let sign = if degrees < 0.0 { -1.0 } else { 1.0 };
        sign * (degrees.abs() + (minutes / 60.0) + (seconds / 3600.0))
    } else {
        numbers[0]
    };

    if let Some(sign) = hemisphere {
        coordinate = if sign < 0 {
            -coordinate.abs()
        } else {
            coordinate.abs()
        };
    }

    Some(coordinate)
}

fn parse_hemisphere(value: Option<&str>) -> Option<i8> {
    let text = value?.trim().to_uppercase();
    for token in text.split(|ch: char| !ch.is_ascii_alphabetic()) {
        match token {
            "N" | "NORTH" | "E" | "EAST" => return Some(1),
            "S" | "SOUTH" | "W" | "WEST" => return Some(-1),
            _ => {}
        }
    }
    None
}

fn extract_numeric_values(value: &str) -> Vec<f64> {
    let mut numbers = Vec::new();
    let mut current = String::new();

    for ch in value.chars() {
        if ch.is_ascii_digit() || matches!(ch, '.' | '-' | '+') {
            current.push(ch);
        } else if !current.is_empty() {
            if let Ok(parsed) = current.parse::<f64>() {
                numbers.push(parsed);
            }
            current.clear();
        }
    }

    if !current.is_empty() {
        if let Ok(parsed) = current.parse::<f64>() {
            numbers.push(parsed);
        }
    }

    numbers
}

fn parse_f64_prefix(value: &str) -> Option<f64> {
    let trimmed = value.trim();
    if let Ok(parsed) = trimmed.parse::<f64>() {
        return Some(parsed);
    }
    let prefix: String = trimmed
        .chars()
        .take_while(|ch| ch.is_ascii_digit() || matches!(ch, '.' | '-' | '+'))
        .collect();
    prefix.parse::<f64>().ok()
}

fn normalize_capture_date(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.len() >= 19 {
        let bytes = trimmed.as_bytes();
        if bytes.get(4) == Some(&b':') && bytes.get(7) == Some(&b':') {
            return format!(
                "{}-{}-{}T{}",
                &trimmed[0..4],
                &trimmed[5..7],
                &trimmed[8..10],
                &trimmed[11..19]
            );
        }
    }
    trimmed.replace(' ', "T")
}

/// Whether some inode still has `blob_id` as its content.
fn blob_has_inode(conn: &Connection, blob_id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM inodes WHERE blob_id = ?1)",
        params![blob_id],
        |row| row.get(0),
    )
}

fn media_metadata_select(filter: &str) -> String {
    format!(
        r#"
        SELECT m.blob_id,
               COALESCE((SELECT MIN(i.ino) FROM inodes i WHERE i.blob_id = m.blob_id), 0) AS ino,
               m.media_type, m.mime, m.extension, m.size,
               m.width, m.height, m.duration_ms, m.captured_at, m.modified_at, m.gps_lat, m.gps_lon,
               m.gps_alt, m.place_label, m.full_address, m.postal_code,
               m.camera_make, m.camera_model, m.lens_model, m.iso, m.f_number,
               m.exposure_time, m.focal_length, m.orientation, m.raw_metadata, m.extracted_at, m.updated_at
        FROM media_metadata m
        {filter}
        "#
    )
}

fn map_media_metadata(row: &rusqlite::Row<'_>) -> rusqlite::Result<MediaMetadata> {
    Ok(MediaMetadata {
        file_uuid: row.get(0)?,
        ino: row.get::<_, i64>(1)? as u64,
        virtual_path: String::new(),
        filename: String::new(),
        media_type: row.get(2)?,
        mime: row.get(3)?,
        extension: row.get(4)?,
        size: row.get::<_, i64>(5)? as u64,
        width: row.get(6)?,
        height: row.get(7)?,
        duration_ms: row.get(8)?,
        captured_at: row.get::<_, Option<i64>>(9)?.map(capture_text),
        modified_at: row.get(10)?,
        gps_lat: row.get(11)?,
        gps_lon: row.get(12)?,
        gps_alt: row.get(13)?,
        place_label: row.get(14)?,
        full_address: row.get(15)?,
        postal_code: row.get(16)?,
        camera_make: row.get(17)?,
        camera_model: row.get(18)?,
        lens_model: row.get(19)?,
        iso: row.get::<_, Option<f64>>(20)?.map(format_iso),
        f_number: row.get::<_, Option<f64>>(21)?.map(format_f_number),
        exposure_time: row.get::<_, Option<f64>>(22)?.map(format_exposure_time),
        focal_length: row.get::<_, Option<f64>>(23)?.map(format_focal_length),
        orientation: row.get(24)?,
        raw_metadata: row.get(25)?,
        extracted_at: row.get(26)?,
        updated_at: row.get(27)?,
    })
}

fn clean_optional(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// `%value%` for `LIKE … ESCAPE '\\'`, with the value's own `%`, `_` and
/// `\\` taken literally. Every `LIKE` over text a person typed uses this and
/// [`LIKE_ESCAPE`], here and in the photo store: escaped without the
/// `ESCAPE` clause, `IMG_0001` matched nothing, and unescaped, `_` matched
/// any character (PA-123).
pub(crate) fn escaped_like_pattern(value: &str) -> String {
    let mut pattern = String::from("%");
    for c in value.chars() {
        if matches!(c, '%' | '_' | '\\') {
            pattern.push('\\');
        }
        pattern.push(c);
    }
    pattern.push('%');
    pattern
}

/// The clause that makes `\` the escape of [`escaped_like_pattern`]. SQLite
/// has no default escape character.
pub(crate) const LIKE_ESCAPE: &str = " ESCAPE '\\'";

/// The text query, when SQL can narrow by it without losing a match the
/// exact Rust test would keep: one ASCII word (SQLite's LIKE folds ASCII
/// case only, and a space or `/` can span fields or path components in the
/// Rust haystack).
fn prefilter_word(q: &str) -> Option<String> {
    let q = q.trim();
    (!q.is_empty() && q.is_ascii() && !q.contains(char::is_whitespace) && !q.contains('/'))
        .then(|| q.to_string())
}

/// The directory at a normalized virtual path (`/a/b`), if there is one.
fn resolve_directory(metadata_store: &dyn MetadataStore, path: &str) -> Option<u64> {
    let mut ino = crate::common::metadata::ROOT_INODE;
    for component in path.split('/').filter(|component| !component.is_empty()) {
        ino = metadata_store.lookup(ino, component).ok().flatten()?;
    }
    Some(ino)
}

fn normalize_dir_prefixes(values: Vec<String>) -> Vec<String> {
    let mut normalized = Vec::new();
    for value in values {
        let value = value.trim();
        if value.is_empty() {
            continue;
        }
        let value = if value.starts_with('/') {
            value.trim_end_matches('/').to_string()
        } else {
            format!("/{}", value.trim_end_matches('/'))
        };
        let value = if value.is_empty() {
            "/".to_string()
        } else {
            value
        };
        if !normalized.contains(&value) {
            normalized.push(value);
        }
    }
    normalized
}

fn append_text_match_group(
    sql: &mut String,
    params: &mut Vec<Box<dyn ToSql>>,
    values: &[String],
    match_all: bool,
    columns: &[&str],
) {
    if values.is_empty() || columns.is_empty() {
        return;
    }
    sql.push_str(" AND (");
    for (value_index, value) in values.iter().enumerate() {
        if value_index > 0 {
            sql.push_str(if match_all { " AND " } else { " OR " });
        }
        sql.push('(');
        for (column_index, column) in columns.iter().enumerate() {
            if column_index > 0 {
                sql.push_str(" OR ");
            }
            sql.push_str(column);
            sql.push_str(" LIKE ?");
            sql.push_str(LIKE_ESCAPE);
        }
        sql.push(')');
        let pattern = escaped_like_pattern(value.trim());
        for _ in columns {
            params.push(Box::new(pattern.clone()));
        }
    }
    sql.push(')');
}

fn clean_strings(values: Vec<String>) -> Vec<String> {
    let mut cleaned = Vec::new();
    for value in values {
        if let Some(value) = clean_optional(Some(value)) {
            if !cleaned.contains(&value) {
                cleaned.push(value);
            }
        }
    }
    cleaned
}

fn system_time_to_unix(value: SystemTime) -> Option<i64> {
    value
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_secs() as i64)
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn derive_media_mime(filename: &str) -> Option<String> {
    crate::common::media_types::content_type_for_name_opt(filename)
}

fn project_media_metadata(
    metadata_store: &dyn MetadataStore,
    mut metadata: MediaMetadata,
) -> MediaMetadata {
    if let Some(inode) = metadata_store.get_inode(metadata.ino).ok().flatten() {
        metadata.filename = inode.name.clone();
        metadata.virtual_path = crate::util::get_full_path(metadata_store, metadata.ino)
            .unwrap_or_else(|_| inode.name.clone());
    } else {
        metadata.filename.clear();
        metadata.virtual_path.clear();
    }

    metadata
}

fn record_matches_scope(record: &MediaMetadata, q: Option<&str>, dir_prefixes: &[String]) -> bool {
    if !dir_prefixes.is_empty() && !dir_prefixes.iter().any(|prefix| prefix == "/") {
        let matches_dir = dir_prefixes.iter().any(|prefix| {
            let trimmed = prefix.trim_end_matches('/');
            record.virtual_path == *prefix
                || record.virtual_path.starts_with(&format!("{}/", trimmed))
        });
        if !matches_dir {
            return false;
        }
    }

    if let Some(q) = q {
        let q = q.trim();
        if !q.is_empty() && !record_matches_query_text(record, q) {
            return false;
        }
    }

    true
}

fn record_matches_query_text(record: &MediaMetadata, q: &str) -> bool {
    let needle = q.trim().to_lowercase();
    if needle.is_empty() {
        return true;
    }

    let haystack = [
        record.filename.as_str(),
        record.virtual_path.as_str(),
        record.place_label.as_deref().unwrap_or(""),
        record.full_address.as_deref().unwrap_or(""),
        record.postal_code.as_deref().unwrap_or(""),
        record.camera_make.as_deref().unwrap_or(""),
        record.camera_model.as_deref().unwrap_or(""),
        record.lens_model.as_deref().unwrap_or(""),
    ]
    .join(" ")
    .to_lowercase();

    haystack.contains(&needle)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Everything visible, as for an admin.
    const ALL: AssetVisibilityFilter = AssetVisibilityFilter {
        unrestricted: true,
        uid: 0,
        physical_storage_bypass: false,
    };

    /// A file (inode) with `uuid` as its content, so derivatives of it are
    /// written (PA-134: none are for a blob no inode has).
    fn seed_file(db: &Arc<Database>, ino: u64, uuid: &str) {
        let inodes = SqliteMetadataStore::new(db.clone()).unwrap();
        let inode = Inode {
            id: ino,
            parent_id: 1,
            name: format!("{uuid}.mp4"),
            kind: FileKind::File,
            owner_uid: 1000,
            owner_gid: 1000,
            mode: 0o644,
            acl: Acl::default(),
            file_uuid: Some(uuid.to_string()),
            size: 1,
            atime: SystemTime::UNIX_EPOCH,
            mtime: SystemTime::UNIX_EPOCH,
            ctime: SystemTime::UNIX_EPOCH,
            crtime: SystemTime::UNIX_EPOCH,
            nlink: 1,
            rdev: 0,
            xattrs: HashMap::new(),
            flags: 0,
            inline_pattern: None,
            symlink_target: None,
            storage_mode: Some(StorageMode::Object),
        };
        inodes.save_inode(Arc::new(inode)).unwrap();
        inodes.link_child(1, &format!("{uuid}.mp4"), ino).unwrap();
    }

    /// PA-134: a derivative of a blob no file has is not written, and the
    /// startup sweep removes ones written before.
    #[test]
    fn derivatives_of_a_deleted_file_are_not_kept() {
        let db = Arc::new(Database::open_temp().unwrap());
        let store = MediaMetadataStore::new(db.clone()).unwrap();
        let fp = ContentFingerprint { size: 1, mtime: 0 };
        let text = serde_json::json!({"text": "gone", "chunks": []});
        store.upsert_transcription("deleted", 5, &text, fp).unwrap();
        assert_eq!(store.get_transcription_by_uuid("deleted").unwrap(), None);

        seed_file(&db, 20, "kept");
        store.upsert_transcription("kept", 20, &text, fp).unwrap();
        // One written the old way, for a blob no inode has.
        db.writer()
            .execute_batch(
                "INSERT INTO blobs (blob_id, size, created_at) VALUES ('orphan', 0, 0);
                 INSERT INTO media_transcriptions (blob_id, transcription_json) VALUES ('orphan', '{}');",
            )
            .unwrap();
        assert_eq!(store.remove_orphans().unwrap(), 1);
        assert!(store.get_transcription_by_uuid("kept").unwrap().is_some());
        assert_eq!(store.get_transcription_by_uuid("orphan").unwrap(), None);
    }
    use crate::common::inode::{Acl, FileKind, Inode, StorageMode};
    use crate::stores::metadata_store_sqlite::SqliteMetadataStore;
    use std::collections::HashMap;
    use std::sync::Arc;
    use std::time::{Duration, SystemTime};

    #[test]
    fn parses_exif_fields_into_normalized_metadata() {
        let value = serde_json::json!({
            "ImageWidth": 4032,
            "ImageHeight": 3024,
            "DateTimeOriginal": "2026:07:13 12:34:56",
            "GPSLatitude": "35 deg 39' 43.00\" N",
            "GPSLatitudeRef": "N",
            "GPSLongitude": "139 deg 41' 30.00\" E",
            "GPSLongitudeRef": "E",
            "Address": "東京都千代田区千代田1-1",
            "PostalCode": "100-8111",
            "Make": "Canon",
            "Model": "EOS R5",
            "LensModel": "RF24-70mm F2.8 L IS USM",
            "ISO": 400,
            "FNumber": 2.8,
            "ExposureTime": "1/250",
            "FocalLength": "50.0 mm"
        });

        let parsed = parse_media_metadata(&value, "image");
        assert_eq!(parsed.width, Some(4032));
        assert_eq!(parsed.captured_at.as_deref(), Some("2026-07-13T12:34:56"));
        assert!((parsed.gps_lat.expect("latitude") - 35.661_944_444_4).abs() < 1e-6);
        assert!((parsed.gps_lon.expect("longitude") - 139.691_666_666_7).abs() < 1e-6);
        assert_eq!(
            parsed.full_address.as_deref(),
            Some("東京都千代田区千代田1-1")
        );
        assert_eq!(parsed.postal_code.as_deref(), Some("100-8111"));
        assert_eq!(parsed.camera_model.as_deref(), Some("EOS R5"));
        assert_eq!(parsed.iso.as_deref(), Some("400"));
    }

    #[test]
    fn parses_southern_and_western_gps_coordinates_with_refs() {
        let value = serde_json::json!({
            "GPSLatitude": "37 deg 46' 30.0\"",
            "GPSLatitudeRef": "S",
            "GPSLongitude": "122 deg 25' 10.0\"",
            "GPSLongitudeRef": "W",
        });

        let parsed = parse_media_metadata(&value, "image");
        assert!((parsed.gps_lat.expect("latitude") + 37.775).abs() < 1e-6);
        assert!((parsed.gps_lon.expect("longitude") + 122.419_444_444_4).abs() < 1e-6);
    }

    #[test]
    fn stores_and_filters_media_metadata_without_photo_tables() {
        let db = Arc::new(Database::open_temp().unwrap());
        let store = MediaMetadataStore::new(db.clone()).unwrap();

        let inode_store = SqliteMetadataStore::new(db).unwrap();

        fn test_inode(id: u64, file_uuid: &str, name: &str, size: u64) -> Inode {
            Inode {
                id,
                parent_id: 1,
                name: name.to_string(),
                kind: FileKind::File,
                owner_uid: 1000,
                owner_gid: 1000,
                mode: 0o644,
                acl: Acl::default(),
                file_uuid: Some(file_uuid.to_string()),
                size,
                atime: SystemTime::UNIX_EPOCH + Duration::from_secs(1),
                mtime: SystemTime::UNIX_EPOCH + Duration::from_secs(1),
                ctime: SystemTime::UNIX_EPOCH + Duration::from_secs(1),
                crtime: SystemTime::UNIX_EPOCH + Duration::from_secs(1),
                nlink: 1,
                rdev: 0,
                xattrs: HashMap::new(),
                flags: 0,
                inline_pattern: None,
                symlink_target: None,
                storage_mode: Some(StorageMode::Object),
            }
        }

        inode_store
            .save_inode(Arc::new(test_inode(10, "file-1", "photo.jpg", 100)))
            .unwrap();
        inode_store.link_child(1, "photo.jpg", 10).unwrap();
        inode_store
            .save_inode(Arc::new(test_inode(11, "file-2", "photo-2.jpg", 100)))
            .unwrap();
        inode_store.link_child(1, "photo-2.jpg", 11).unwrap();

        let metadata = MediaMetadata {
            file_uuid: "file-1".to_string(),
            ino: 10,
            virtual_path: "/archive/trip/photo.jpg".to_string(),
            filename: "photo.jpg".to_string(),
            media_type: "image".to_string(),
            mime: Some("image/jpeg".to_string()),
            extension: "jpg".to_string(),
            size: 100,
            width: Some(1000),
            height: Some(800),
            duration_ms: None,
            captured_at: Some("2026-07-13T12:00:00".to_string()),
            modified_at: Some(1),
            gps_lat: None,
            gps_lon: None,
            gps_alt: None,
            place_label: Some("Tokyo".to_string()),
            full_address: Some("東京都千代田区千代田1-1".to_string()),
            postal_code: Some("100-8111".to_string()),
            camera_make: Some("Canon".to_string()),
            camera_model: Some("EOS R5".to_string()),
            lens_model: None,
            iso: Some("100".to_string()),
            f_number: Some("2.8".to_string()),
            exposure_time: Some("1/250".to_string()),
            focal_length: Some("50 mm".to_string()),
            orientation: None,
            raw_metadata: Some(r#"{"Make":"Canon"}"#.to_string()),
            extracted_at: Some(1),
            updated_at: 1,
        };
        store.upsert(&metadata).unwrap();
        let second = MediaMetadata {
            file_uuid: "file-2".to_string(),
            ino: 11,
            virtual_path: "/archive/osaka/photo-2.jpg".to_string(),
            filename: "photo-2.jpg".to_string(),
            place_label: Some("Osaka".to_string()),
            camera_make: Some("Nikon".to_string()),
            camera_model: Some("Z8".to_string()),
            ..metadata.clone()
        };
        store.upsert(&second).unwrap();

        let found = store
            .search(
                &inode_store,
                MediaMetadataQuery {
                    camera: Some("EOS".to_string()),
                    date_to: Some("2026-07-13".to_string()),
                    limit: 20,
                    ..MediaMetadataQuery::default()
                },
                ALL,
                &|_| true,
            )
            .unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].file_uuid, "file-1");
        assert_eq!(found[0].filename, "photo.jpg");
        assert_eq!(found[0].virtual_path, "/photo.jpg");

        let filename_search = store
            .search(
                &inode_store,
                MediaMetadataQuery {
                    q: Some("photo-2".to_string()),
                    limit: 20,
                    ..MediaMetadataQuery::default()
                },
                ALL,
                &|_| true,
            )
            .unwrap();
        assert_eq!(filename_search.len(), 1);
        assert_eq!(filename_search[0].file_uuid, "file-2");
        assert_eq!(filename_search[0].filename, "photo-2.jpg");

        let camera_any = store
            .search(
                &inode_store,
                MediaMetadataQuery {
                    cameras: vec!["Canon".to_string(), "Nikon".to_string()],
                    limit: 20,
                    ..MediaMetadataQuery::default()
                },
                ALL,
                &|_| true,
            )
            .unwrap();
        assert_eq!(camera_any.len(), 2);

        let camera_all = store
            .search(
                &inode_store,
                MediaMetadataQuery {
                    cameras: vec!["Canon".to_string(), "EOS".to_string()],
                    camera_match_all: true,
                    limit: 20,
                    ..MediaMetadataQuery::default()
                },
                ALL,
                &|_| true,
            )
            .unwrap();
        assert_eq!(camera_all.len(), 1);
        assert_eq!(camera_all[0].file_uuid, "file-1");

        // `_` and `%` are characters, not wildcards (PA-123): "Z_" is not
        // the Nikon's "Z8".
        for literal in ["Z_", "Z%"] {
            let found = store
                .search(
                    &inode_store,
                    MediaMetadataQuery {
                        cameras: vec![literal.to_string()],
                        limit: 20,
                        ..MediaMetadataQuery::default()
                    },
                    ALL,
                    &|_| true,
                )
                .unwrap();
            assert!(found.is_empty(), "{literal}");
        }

        let place_any = store
            .search(
                &inode_store,
                MediaMetadataQuery {
                    places: vec!["Tokyo".to_string(), "Osaka".to_string()],
                    limit: 20,
                    ..MediaMetadataQuery::default()
                },
                ALL,
                &|_| true,
            )
            .unwrap();
        assert_eq!(place_any.len(), 2);

        let normalized_response = serde_json::to_value(&found[0]).unwrap();
        assert!(normalized_response.get("raw_metadata").is_none());
    }

    /// PA-87: one pass with the folder scope and the word narrowed in SQL
    /// gives what the exact path-based test gives — by folder, by an
    /// ancestor's name, by a text column, with `%` taken literally, and
    /// paged — among many rows that do not match.
    #[test]
    fn search_narrows_in_sql_and_keeps_the_exact_matches() {
        let db = Arc::new(Database::open_temp().unwrap());
        let store = MediaMetadataStore::new(db.clone()).unwrap();
        let inodes = SqliteMetadataStore::new(db).unwrap();
        let mut next_ino = 100u64;
        let mut node = |parent: u64, name: &str, uuid: Option<&str>| -> u64 {
            next_ino += 1;
            let kind = if uuid.is_some() { FileKind::File } else { FileKind::Directory };
            let mut inode = Inode {
                id: next_ino,
                parent_id: parent,
                name: name.to_string(),
                kind,
                owner_uid: 1000,
                owner_gid: 1000,
                mode: 0o755,
                acl: Acl::default(),
                file_uuid: uuid.map(str::to_string),
                size: 1,
                atime: SystemTime::UNIX_EPOCH,
                mtime: SystemTime::UNIX_EPOCH,
                ctime: SystemTime::UNIX_EPOCH,
                crtime: SystemTime::UNIX_EPOCH,
                nlink: 1,
                rdev: 0,
                xattrs: HashMap::new(),
                flags: 0,
                inline_pattern: None,
                symlink_target: None,
                storage_mode: Some(StorageMode::Object),
            };
            if uuid.is_none() {
                inode.file_uuid = None;
            }
            inodes.save_inode(Arc::new(inode)).unwrap();
            inodes.link_child(parent, name, next_ino).unwrap();
            next_ino
        };
        let trips = node(1, "trips", None);
        let kyoto = node(trips, "kyoto", None);
        let other = node(1, "other", None);
        let mut add = |parent: u64, name: &str, uuid: &str, captured: u32, place: Option<&str>| {
            let ino = node(parent, name, Some(uuid));
            store
                .upsert(&MediaMetadata {
                    file_uuid: uuid.to_string(),
                    ino,
                    virtual_path: String::new(),
                    filename: name.to_string(),
                    media_type: "image".to_string(),
                    mime: None,
                    extension: "jpg".to_string(),
                    size: 1,
                    width: None,
                    height: None,
                    duration_ms: None,
                    captured_at: Some(format!("2026-01-01T00:{:02}:{:02}", captured / 60, captured % 60)),
                    modified_at: Some(1),
                    gps_lat: None,
                    gps_lon: None,
                    gps_alt: None,
                    place_label: place.map(str::to_string),
                    full_address: None,
                    postal_code: None,
                    camera_make: None,
                    camera_model: None,
                    lens_model: None,
                    iso: None,
                    f_number: None,
                    exposure_time: None,
                    focal_length: None,
                    orientation: None,
                    raw_metadata: None,
                    extracted_at: None,
                    updated_at: 1,
                })
                .unwrap();
        };
        for index in 0..300 {
            add(other, &format!("noise-{index}.jpg"), &format!("noise-{index}"), index, None);
        }
        add(kyoto, "a.jpg", "in-kyoto-1", 400, None);
        add(kyoto, "b.jpg", "in-kyoto-2", 401, None);
        add(trips, "c.jpg", "in-trips", 402, Some("Nara"));
        add(other, "100%.jpg", "percent", 403, None);
        let search = |query: MediaMetadataQuery| -> Vec<String> {
            store.search(&inodes, query, ALL, &|_| true).unwrap().into_iter().map(|row| row.file_uuid).collect()
        };
        let query = |q: Option<&str>, dirs: &[&str], limit: i64, offset: i64| MediaMetadataQuery {
            q: q.map(str::to_string),
            dir_prefixes: dirs.iter().map(|dir| dir.to_string()).collect(),
            limit,
            offset,
            ..MediaMetadataQuery::default()
        };
        assert_eq!(search(query(None, &["/trips"], 20, 0)), ["in-trips", "in-kyoto-2", "in-kyoto-1"]);
        assert_eq!(search(query(None, &["/trips/kyoto/"], 20, 0)), ["in-kyoto-2", "in-kyoto-1"]);
        assert!(search(query(None, &["/nowhere"], 20, 0)).is_empty());
        assert_eq!(search(query(Some("kyoto"), &[], 20, 0)), ["in-kyoto-2", "in-kyoto-1"], "an ancestor's name");
        assert_eq!(search(query(Some("NARA"), &[], 20, 0)), ["in-trips"], "a text column, any case");
        assert_eq!(search(query(Some("100%"), &[], 20, 0)), ["percent"], "% is literal");
        assert_eq!(search(query(Some("trips/kyoto"), &[], 20, 0)), ["in-kyoto-2", "in-kyoto-1"], "across components, in Rust");
        assert_eq!(search(query(Some("kyoto"), &[], 1, 1)), ["in-kyoto-1"], "paged");
    }

    /// The invariant item 5 rests on: reuse is allowed only while the stored
    /// text still describes what is in the file. A blob and an inode are 1:1
    /// and an overwrite keeps the uuid, so without the fingerprint the reader
    /// cannot tell.
    #[test]
    fn a_transcription_is_only_reusable_while_the_content_matches() {
        let db = Arc::new(Database::open_temp().unwrap());
        let store = MediaMetadataStore::new(db.clone()).unwrap();
        seed_file(&db, 10, "file-1");
        seed_file(&db, 11, "file-2");
        let text = serde_json::json!({"text": "hello", "chunks": []});
        let original = ContentFingerprint { size: 4096, mtime: 1_700_000_000 };
        store
            .upsert_transcription("file-1", 10, &text, original)
            .unwrap();

        // Same content: reusable.
        assert_eq!(
            store
                .get_fresh_transcription_by_uuid("file-1", original)
                .unwrap(),
            Some(text.clone())
        );

        // Overwritten with different bytes, or touched: not reusable, even
        // though the uuid and the row are unchanged.
        for changed in [
            ContentFingerprint { size: 8192, mtime: 1_700_000_000 },
            ContentFingerprint { size: 4096, mtime: 1_700_000_900 },
        ] {
            assert_eq!(
                store
                    .get_fresh_transcription_by_uuid("file-1", changed)
                    .unwrap(),
                None,
                "changed content must not reuse the old transcription"
            );
            // ...and the unchecked read still returns it, which is why the
            // index worker must not use that one.
            assert_eq!(
                store.get_transcription_by_uuid("file-1").unwrap(),
                Some(text.clone())
            );
        }

        // The cleanup path removes exactly the stale rows.
        let unchanged = store
            .delete_stale_transcription("file-1", original)
            .unwrap();
        assert!(!unchanged, "matching content must not be deleted");
        let stale = store
            .delete_stale_transcription(
                "file-1",
                ContentFingerprint { size: 8192, mtime: 1_700_000_000 },
            )
            .unwrap();
        assert!(stale);
        assert_eq!(store.get_transcription_by_uuid("file-1").unwrap(), None);
    }

    /// Frame captions follow the same rule as the transcription, and the two
    /// are independent: re-running one must not drop the other.
    #[test]
    fn frame_captions_expire_with_the_content_and_independently() {
        let db = Arc::new(Database::open_temp().unwrap());
        let store = MediaMetadataStore::new(db.clone()).unwrap();
        seed_file(&db, 10, "file-1");
        seed_file(&db, 11, "file-2");
        let units = serde_json::json!([
            {"unit_type": "video_frame_caption", "source_text": "a cat"}
        ]);
        let text = serde_json::json!({"text": "meow", "chunks": []});
        let original = ContentFingerprint { size: 512, mtime: 1_700_000_000 };
        let changed = ContentFingerprint { size: 512, mtime: 1_700_000_001 };

        store
            .upsert_frame_captions("file-1", &units, original)
            .unwrap();
        store
            .upsert_transcription("file-1", 1, &text, original)
            .unwrap();

        assert_eq!(
            store
                .get_fresh_frame_captions_by_uuid("file-1", original)
                .unwrap(),
            Some(units.clone())
        );
        assert_eq!(
            store
                .get_fresh_frame_captions_by_uuid("file-1", changed)
                .unwrap(),
            None
        );

        // Dropping the stale captions leaves the transcription alone.
        assert!(store
            .delete_stale_frame_captions("file-1", changed)
            .unwrap());
        assert_eq!(
            store
                .get_fresh_transcription_by_uuid("file-1", original)
                .unwrap(),
            Some(text)
        );
    }

    /// The image caption obeys the same rule as the other two derived texts,
    /// and is independent of them: dropping a stale caption must not take the
    /// OCR text with it, because the two are written by different passes and
    /// only one of them may have gone stale in the reader's eyes.
    #[test]
    fn image_caption_expires_with_the_content_and_independently() {
        let db = Arc::new(Database::open_temp().unwrap());
        let store = MediaMetadataStore::new(db.clone()).unwrap();
        seed_file(&db, 10, "file-1");
        seed_file(&db, 11, "file-2");
        let caption = ImageCaptionRecord {
            caption_text: "白い猫がソファに座っている\n検索キーワード: 猫, ソファ".to_string(),
            caption_model: "qwen2.5vl:7b".to_string(),
            caption_provider: "ollama".to_string(),
            keywords: vec!["猫".to_string(), "ソファ".to_string()],
        };
        let text = serde_json::json!({"text": "meow", "chunks": []});
        let original = ContentFingerprint { size: 512, mtime: 1_700_000_000 };
        let changed = ContentFingerprint { size: 512, mtime: 1_700_000_001 };

        store
            .upsert_image_caption("file-1", &caption, original)
            .unwrap();
        store
            .upsert_transcription("file-1", 1, &text, original)
            .unwrap();

        // Round-trips whole, keywords included.
        assert_eq!(
            store
                .get_fresh_image_caption_by_uuid("file-1", original)
                .unwrap(),
            Some(caption.clone())
        );
        assert_eq!(
            store
                .get_fresh_image_caption_by_uuid("file-1", changed)
                .unwrap(),
            None
        );

        // Dropping the stale caption leaves the transcription alone.
        assert!(store.delete_stale_image_caption("file-1", changed).unwrap());
        assert_eq!(
            store
                .get_fresh_image_caption_by_uuid("file-1", original)
                .unwrap(),
            None
        );
        assert_eq!(
            store
                .get_fresh_transcription_by_uuid("file-1", original)
                .unwrap(),
            Some(text)
        );
        // ...and matching content is never swept.
        store
            .upsert_image_caption("file-1", &caption, original)
            .unwrap();
        assert!(!store
            .delete_stale_image_caption("file-1", original)
            .unwrap());

        // The unconditional twin is what an EXIF rotation uses: the bytes
        // changed while the fingerprint deliberately did not, so the caption
        // has to go even though it still looks fresh.
        assert!(store.delete_image_caption("file-1").unwrap());
        assert_eq!(
            store
                .get_fresh_image_caption_by_uuid("file-1", original)
                .unwrap(),
            None
        );
        assert!(!store.delete_image_caption("file-1").unwrap());
    }

    /// A row from before the fingerprint existed carries `-1`, which must read
    /// as "unknown", never as "matches".
    #[test]
    fn an_unfingerprinted_row_is_never_reused() {
        let db = Arc::new(Database::open_temp().unwrap());
        let store = MediaMetadataStore::new(db.clone()).unwrap();
        let conn = store.writer();
        conn.execute(
            "INSERT INTO blobs (blob_id, size, created_at) VALUES ('legacy', 0, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO media_transcriptions (blob_id, transcription_json) VALUES ('legacy', ?1)",
            params![serde_json::json!({"text": "old"}).to_string()],
        )
        .unwrap();
        drop(conn);

        assert_eq!(
            store
                .get_fresh_transcription_by_uuid(
                    "legacy",
                    ContentFingerprint { size: 0, mtime: 0 }
                )
                .unwrap(),
            None
        );
    }

    #[test]
    fn stores_and_replaces_media_transcriptions_by_uuid_and_ino() {
        let db = Arc::new(Database::open_temp().unwrap());
        let store = MediaMetadataStore::new(db.clone()).unwrap();
        seed_file(&db, 12, "file-1");
        // Ino 10 is file-2's, as the inode saved below says.
        seed_file(&db, 10, "file-2");
        let inode_store = SqliteMetadataStore::new(db).unwrap();
        let first = serde_json::json!({
            "text": "hello",
            "chunks": [
                {"text": "he", "start": 0.0, "end": 0.5},
                {"text": "llo", "start": 0.5, "end": 1.0}
            ]
        });
        let second = serde_json::json!({
            "text": "world",
            "chunks": [
                {"text": "world", "start": 0.0, "end": 1.0}
            ]
        });

        let fp = ContentFingerprint { size: 1, mtime: 0 };
        store.upsert_transcription("file-1", 10, &first, fp).unwrap();
        assert_eq!(
            store.get_transcription_by_uuid("file-1").unwrap(),
            Some(first.clone())
        );

        // Transcriptions belong to the content (blob), so a second blob keeps
        // its own row and the first is untouched.
        store.upsert_transcription("file-2", 10, &second, fp).unwrap();
        assert_eq!(
            store.get_transcription_by_uuid("file-1").unwrap(),
            Some(first.clone())
        );
        assert_eq!(
            store.get_transcription_by_uuid("file-2").unwrap(),
            Some(second.clone())
        );

        // Deleting by inode resolves the blob through the inode store.
        let inode = Inode {
            id: 10,
            parent_id: 0,
            name: "clip.mp4".to_string(),
            kind: FileKind::File,
            owner_uid: 1000,
            owner_gid: 1000,
            mode: 0o644,
            acl: Acl::default(),
            file_uuid: Some("file-2".to_string()),
            size: 1,
            atime: SystemTime::UNIX_EPOCH,
            mtime: SystemTime::UNIX_EPOCH,
            ctime: SystemTime::UNIX_EPOCH,
            crtime: SystemTime::UNIX_EPOCH,
            nlink: 1,
            rdev: 0,
            xattrs: HashMap::new(),
            flags: 0,
            inline_pattern: None,
            symlink_target: None,
            storage_mode: Some(StorageMode::Object),
        };
        inode_store.save_inode(Arc::new(inode)).unwrap();
        assert_eq!(
            store.get_transcription_by_ino(10).unwrap(),
            Some(second.clone())
        );
        // Everything derived from the content goes with it, not just the text.
        store
            .upsert_frame_captions("file-2", &serde_json::json!([{"source_text": "x"}]), fp)
            .unwrap();
        store.delete_transcription_by_ino(10).unwrap();
        assert_eq!(store.get_transcription_by_uuid("file-2").unwrap(), None);
        assert_eq!(
            store
                .get_fresh_frame_captions_by_uuid("file-2", fp)
                .unwrap(),
            None
        );

        // Removing the last inode of a blob takes the blob's rows with it.
        store.upsert_transcription("file-2", 10, &second, fp).unwrap();
        inode_store.remove_inode(10).unwrap();
        assert_eq!(store.get_transcription_by_uuid("file-2").unwrap(), None);
    }
}
