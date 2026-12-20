use crate::common::inode::Inode;
use crate::common::media_types::{extension_lower, media_kind_for_name};
use crate::common::media_values::{
    capture_epoch, capture_text, exif_number, format_exposure_time,
    format_f_number, format_focal_length, format_iso,
};
use crate::common::video_frames::FrameSource;
use crate::stores::db::Database;
use rusqlite::{params, Connection, OptionalExtension};

/// Which content a derived artefact was computed from: the inode's
/// `content_version` (`inodes.content_version`).
///
/// Overwriting a file in place keeps its uuid, so "same uuid" does not mean
/// "same bytes". The version moves on every write of the content and on
/// nothing else, where `(size, mtime)` missed a rewrite in the same second
/// with the same size (an EXIF rotation) and moved on a touch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ContentFingerprint {
    pub version: u64,
}

impl ContentFingerprint {
    pub fn of(inode: &Inode) -> Self {
        Self { version: inode.content_version }
    }

    /// Whether a stored version describes this same content. A row with no
    /// version carries `-1`, which never matches.
    fn matches(self, version: i64) -> bool {
        version >= 0 && version == self.version as i64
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
    /// The inode's `content_version` the row was read from.
    #[serde(skip)]
    pub source_version: i64,
}

/// A video's frame captions as they are stored and handed back: the units
/// (whole IndexUnits, the worker's shape), and where their moments came from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FrameCaptionsRecord {
    pub frame_source: FrameSource,
    pub units: Value,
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
    /// One lock per file uuid, held while its row is rebuilt from the file
    /// (`services::media_metadata::ensure_media_metadata`).
    probes: crate::common::keyed_locks::KeyedLocks<String>,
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
            probes: Default::default(),
        })
    }

    /// Held while the row of `file_uuid` is rebuilt from the file: two
    /// workers that see the same change wait for each other instead of both
    /// starting the probe tools.
    pub async fn lock_probe(&self, file_uuid: &str) -> tokio::sync::OwnedMutexGuard<()> {
        self.probes.lock(file_uuid.to_string()).await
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
            r#"
            INSERT INTO media_metadata (
                blob_id, media_type, mime, extension, size,
                width, height, duration_ms, captured_at, modified_at, gps_lat, gps_lon,
                gps_alt, place_label, full_address, postal_code,
                camera_make, camera_model, lens_model, iso, f_number,
                exposure_time, focal_length, orientation, raw_metadata, extracted_at, updated_at,
                source_version
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
                ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25,
                ?26, ?27, ?28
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
                full_address = excluded.full_address,
                postal_code = excluded.postal_code,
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
                updated_at = excluded.updated_at,
                source_version = excluded.source_version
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
                metadata.source_version,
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
             WHERE blob_id IN (SELECT uuid FROM inodes WHERE ino = ?1)",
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
        // Only for a file that is still there (PA-134).
        if !blob_has_inode(&conn, file_uuid)? {
            return Ok(());
        }
        conn.execute(
            r#"
            INSERT INTO media_transcriptions (blob_id, transcription_json, source_version)
            VALUES (?1, ?2, ?3)
            ON CONFLICT(blob_id) DO UPDATE SET
                transcription_json = excluded.transcription_json,
                source_version = excluded.source_version
            "#,
            params![
                file_uuid,
                transcription_json.to_string(),
                source.version as i64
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
    /// Use this wherever the text would be *reused* instead of recomputed.
    /// `get_transcription_by_uuid` answers "what text do we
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
                "SELECT transcription_json, source_version
                 FROM media_transcriptions WHERE blob_id = ?1",
                params![file_uuid],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                    ))
                },
            )
            .optional()?;
        let Some((raw, version)) = row else {
            return Ok(None);
        };
        if !current.matches(version) {
            return Ok(None);
        }
        Ok(serde_json::from_str::<Value>(&raw).ok())
    }

    /// Store the frame captions for this content, replacing any earlier set.
    pub fn upsert_frame_captions(
        &self,
        file_uuid: &str,
        captions: &FrameCaptionsRecord,
        source: ContentFingerprint,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        // Only for a file that is still there (PA-134).
        if !blob_has_inode(&conn, file_uuid)? {
            return Ok(());
        }
        conn.execute(
            r#"
            INSERT INTO media_frame_captions (blob_id, units_json, source_version, frame_source)
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(blob_id) DO UPDATE SET
                units_json = excluded.units_json,
                source_version = excluded.source_version,
                frame_source = excluded.frame_source
            "#,
            params![
                file_uuid,
                captions.units.to_string(),
                source.version as i64,
                captions.frame_source
            ],
        )?;
        Ok(())
    }

    /// The stored frame captions, only while they still describe the file's
    /// current content (see [`Self::get_fresh_transcription_by_uuid`]) and
    /// the moments worth describing: captions from an even spacing are not
    /// reused once the photo index has the video's scenes
    /// (architecture-review-video-frames-2026-10-18.md).
    pub fn get_fresh_frame_captions_by_uuid(
        &self,
        file_uuid: &str,
        current: ContentFingerprint,
    ) -> Result<Option<FrameCaptionsRecord>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let row = conn
            .query_row(
                "SELECT fc.units_json, fc.source_version, fc.frame_source,
                        EXISTS (SELECT 1 FROM inodes i JOIN photo_asset_frames f ON f.ino = i.ino
                                WHERE i.uuid = fc.blob_id)
                 FROM media_frame_captions fc WHERE fc.blob_id = ?1",
                params![file_uuid],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, FrameSource>(2)?,
                        row.get::<_, bool>(3)?,
                    ))
                },
            )
            .optional()?;
        let Some((raw, version, frame_source, has_scenes)) = row else {
            return Ok(None);
        };
        if !current.matches(version) || (frame_source == FrameSource::Interval && has_scenes) {
            return Ok(None);
        }
        Ok(serde_json::from_str::<Value>(&raw)
            .ok()
            .map(|units| FrameCaptionsRecord { frame_source, units }))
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
             WHERE blob_id = ?1 AND source_version != ?2",
            params![file_uuid, current.version as i64],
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
        // Only for a file that is still there (PA-134).
        if !blob_has_inode(&conn, file_uuid)? {
            return Ok(());
        }
        conn.execute(
            r#"
            INSERT INTO media_image_captions (
                blob_id, caption_text, caption_model, caption_provider,
                keywords_json, source_version
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6)
            ON CONFLICT(blob_id) DO UPDATE SET
                caption_text = excluded.caption_text,
                caption_model = excluded.caption_model,
                caption_provider = excluded.caption_provider,
                keywords_json = excluded.keywords_json,
                source_version = excluded.source_version
            "#,
            params![
                file_uuid,
                caption.caption_text,
                caption.caption_model,
                caption.caption_provider,
                keywords_json,
                source.version as i64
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
                        source_version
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
                    ))
                },
            )
            .optional()?;
        let Some((caption, version)) = row else {
            return Ok(None);
        };
        if !current.matches(version) {
            return Ok(None);
        }
        Ok(Some(caption))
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
             WHERE blob_id = ?1 AND source_version != ?2",
            params![file_uuid, current.version as i64],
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
             WHERE blob_id = ?1 AND source_version != ?2",
            params![file_uuid, current.version as i64],
        )?;
        Ok(removed > 0)
    }

    /// Whether the rows derived from `inode` describe it as it is now: no
    /// transcription or caption of other content (whatever the file is
    /// called, since those rows belong to the bytes), and a fresh metadata
    /// row exactly when the name is a photo or video kind. The media event
    /// worker asks it of every file after dropped events, and redoes the ones
    /// that answer no (PA-329).
    pub fn describes(&self, inode: &Inode) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let file_uuid = inode.file_uuid.as_str();
        let current = ContentFingerprint::of(inode);
        let stale: bool = self.reader().query_row(
            "SELECT EXISTS (SELECT 1 FROM media_transcriptions
                            WHERE blob_id = ?1 AND source_version != ?2)
                 OR EXISTS (SELECT 1 FROM media_frame_captions
                            WHERE blob_id = ?1 AND source_version != ?2)
                 OR EXISTS (SELECT 1 FROM media_image_captions
                            WHERE blob_id = ?1 AND source_version != ?2)",
            params![file_uuid, current.version as i64],
            |row| row.get(0),
        )?;
        if stale {
            return Ok(false);
        }
        let row = self.get_by_uuid(file_uuid)?;
        if media_kind_for_name(&inode.name).is_none() {
            return Ok(row.is_none());
        }
        // A name whose bytes say (a `.webm`): sound alone has no row, and the
        // file's own row says it was looked at (`needs_redo` of the worker).
        if crate::common::media_types::media_kind_by_head(&inode.name) && row.is_none() {
            return Ok(true);
        }
        Ok(row.is_some_and(|existing| metadata_is_fresh(&existing, inode)))
    }

    pub fn get_transcription_by_ino(
        &self,
        ino: u64,
    ) -> Result<Option<Value>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let raw = conn
            .query_row(
                "SELECT transcription_json FROM media_transcriptions
                 WHERE blob_id IN (SELECT uuid FROM inodes WHERE ino = ?1)",
                params![ino as i64],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        Ok(raw.and_then(|raw| serde_json::from_str::<Value>(&raw).ok()))
    }

}

/// Whether the file `blob_id` (its uuid) is still there.
fn blob_has_inode(conn: &Connection, blob_id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM inodes WHERE uuid = ?1)",
        params![blob_id],
        |row| row.get(0),
    )
}

fn media_metadata_select(filter: &str) -> String {
    format!(
        r#"
        SELECT m.blob_id,
               COALESCE((SELECT i.ino FROM inodes i WHERE i.uuid = m.blob_id), 0) AS ino,
               m.media_type, m.mime, m.extension, m.size,
               m.width, m.height, m.duration_ms, m.captured_at, m.modified_at, m.gps_lat, m.gps_lon,
               m.gps_alt, p.place_label, p.full_address, p.postal_code,
               m.camera_make, m.camera_model, m.lens_model, m.iso, m.f_number,
               m.exposure_time, m.focal_length, m.orientation, m.raw_metadata, m.extracted_at, m.updated_at,
               m.source_version
        FROM media_metadata m
        JOIN media_places p ON p.blob_id = m.blob_id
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
        source_version: row.get(28)?,
    })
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

/// Whether `existing` was extracted from `inode` as it is now — the same
/// content version, the same mtime (the row keeps it as the file's date)
/// and kind of name — so [`ensure_media_metadata`] can skip the probe.
pub fn metadata_is_fresh(existing: &MediaMetadata, inode: &Inode) -> bool {
    let (Some(extension), Some(media_type)) =
        (extension_lower(&inode.name), media_kind_for_name(&inode.name))
    else {
        return false;
    };
    existing.ino == inode.id
        && existing.source_version == inode.content_version as i64
        && existing.modified_at == system_time_to_unix(inode.mtime)
        && existing.extension == extension
        && existing.media_type == media_type
        && existing.mime == derive_media_mime(&inode.name)
}

pub(crate) fn system_time_to_unix(value: SystemTime) -> Option<i64> {
    value
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|duration| duration.as_secs() as i64)
}

pub(crate) fn derive_media_mime(filename: &str) -> Option<String> {
    crate::common::media_types::content_type_for_name_opt(filename)
}

/// The transcription (or OCR) a stored `raw_metadata` holds, however it was
/// written: under `transcription`, under `ocr`, or the row itself.
pub fn transcription_payload(raw: Option<&Value>) -> Option<Value> {
    let value = raw.cloned()?;
    let root = value.as_object()?;
    if let Some(transcription) = root.get("transcription").and_then(Value::as_object) {
        return Some(Value::Object(transcription.clone()));
    }
    if let Some(ocr) = root.get("ocr").and_then(Value::as_object) {
        return Some(Value::Object(ocr.clone()));
    }
    if root.contains_key("chunks")
        || root.contains_key("transcription_chunks")
        || root.contains_key("text")
        || root.contains_key("provider")
        || root.contains_key("transcription_provider")
    {
        return Some(value);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::tree::TreeStore;

    /// A file (inode) with `uuid` as its content, so derivatives of it are
    /// written (PA-134: none are for a blob no inode has).
    fn seed_file(db: &Arc<Database>, ino: u64, uuid: &str) {
        let inodes = TreeStore::new(db.clone()).unwrap();
        let inode = Inode {
            id: ino,
            parent_id: 1,
            name: format!("{uuid}.mp4"),
            kind: FileKind::File,
            owner_uid: 1000,
            owner_gid: 1000,
            mode: 0o644,
            acl: Acl::default(),
            file_uuid: uuid.to_string(),
            size: 1,
            content_version: 0,
            mount_id: crate::common::inode::NATIVE_MOUNT,
            atime: SystemTime::UNIX_EPOCH,
            mtime: SystemTime::UNIX_EPOCH,
            ctime: SystemTime::UNIX_EPOCH,
            crtime: SystemTime::UNIX_EPOCH,
            nlink: 1,
            xattrs: HashMap::new(),
            symlink_target: None,
        };
        inodes.save_inode(Arc::new(inode)).unwrap();
        inodes.link_child(1, &format!("{uuid}.mp4"), ino).unwrap();
    }

    /// PA-134: a derivative of a file that is gone is not written, and one
    /// written goes with the file.
    #[test]
    fn derivatives_of_a_deleted_file_are_not_kept() {
        let db = Arc::new(Database::open_temp().unwrap());
        let store = MediaMetadataStore::new(db.clone()).unwrap();
        let fp = ContentFingerprint { version: 0 };
        let text = serde_json::json!({"text": "gone", "chunks": []});
        store.upsert_transcription("deleted", 5, &text, fp).unwrap();
        assert_eq!(store.get_transcription_by_uuid("deleted").unwrap(), None);

        seed_file(&db, 20, "kept");
        store.upsert_transcription("kept", 20, &text, fp).unwrap();
        assert!(store.get_transcription_by_uuid("kept").unwrap().is_some());
        // The file goes, and its derivatives with its row.
        TreeStore::new(db.clone()).unwrap().remove_inode(20).unwrap();
        assert_eq!(store.get_transcription_by_uuid("kept").unwrap(), None);
    }
    use crate::common::inode::{Acl, FileKind, Inode};
        use std::collections::HashMap;
    use std::sync::Arc;
    use std::time::SystemTime;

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
        let original = ContentFingerprint { version: 1 };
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

        // Written again (whatever the size and the date say): not reusable,
        // even though the uuid and the row are unchanged.
        for changed in [ContentFingerprint { version: 2 }, ContentFingerprint { version: 3 }] {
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
                ContentFingerprint { version: 2 },
            )
            .unwrap();
        assert!(stale);
        assert_eq!(store.get_transcription_by_uuid("file-1").unwrap(), None);
    }

    /// architecture-review-video-frames-2026-10-18.md: captions of moments
    /// spaced evenly are reused only while the photo index has no scenes of
    /// the video; captions of its scenes stay.
    #[test]
    fn captions_from_a_spacing_are_not_reused_once_the_video_has_scenes() {
        let db = Arc::new(Database::open_temp().unwrap());
        let store = MediaMetadataStore::new(db.clone()).unwrap();
        seed_file(&db, 10, "file-1");
        let fp = ContentFingerprint { version: 0 };
        let captions = |frame_source| FrameCaptionsRecord { frame_source, units: serde_json::json!([{"source_text": "a cat"}]) };
        store.upsert_frame_captions("file-1", &captions(FrameSource::Interval), fp).unwrap();
        assert_eq!(store.get_fresh_frame_captions_by_uuid("file-1", fp).unwrap(), Some(captions(FrameSource::Interval)));

        db.writer()
            .execute_batch(
                "INSERT INTO photo_assets (ino, extension, created_at, updated_at) VALUES (10, 'mp4', 0, 0);
                 INSERT INTO photo_asset_frames (ino, frame_ms, embedding) VALUES (10, 0, x'00000000');",
            )
            .unwrap();
        assert_eq!(store.get_fresh_frame_captions_by_uuid("file-1", fp).unwrap(), None, "the scenes are there");
        store.upsert_frame_captions("file-1", &captions(FrameSource::Scenes), fp).unwrap();
        assert_eq!(store.get_fresh_frame_captions_by_uuid("file-1", fp).unwrap(), Some(captions(FrameSource::Scenes)));
    }

    /// Frame captions follow the same rule as the transcription, and the two
    /// are independent: re-running one must not drop the other.
    #[test]
    fn frame_captions_expire_with_the_content_and_independently() {
        let db = Arc::new(Database::open_temp().unwrap());
        let store = MediaMetadataStore::new(db.clone()).unwrap();
        seed_file(&db, 10, "file-1");
        seed_file(&db, 11, "file-2");
        let units = FrameCaptionsRecord {
            frame_source: FrameSource::Scenes,
            units: serde_json::json!([{"unit_type": "video_frame_caption", "source_text": "a cat"}]),
        };
        let text = serde_json::json!({"text": "meow", "chunks": []});
        let original = ContentFingerprint { version: 1 };
        let changed = ContentFingerprint { version: 2 };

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
        let original = ContentFingerprint { version: 1 };
        let changed = ContentFingerprint { version: 2 };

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
    }

    /// A row from before the fingerprint existed carries `-1`, which must read
    /// as "unknown", never as "matches".
    #[test]
    fn an_unfingerprinted_row_is_never_reused() {
        let db = Arc::new(Database::open_temp().unwrap());
        let store = MediaMetadataStore::new(db.clone()).unwrap();
        seed_file(&db, 13, "legacy");
        let conn = store.writer();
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
                    ContentFingerprint { version: 0 }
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
        let inode_store = TreeStore::new(db).unwrap();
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

        let fp = ContentFingerprint { version: 0 };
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
            file_uuid: "file-2".to_string(),
            size: 1,
            content_version: 0,
            mount_id: crate::common::inode::NATIVE_MOUNT,
            atime: SystemTime::UNIX_EPOCH,
            mtime: SystemTime::UNIX_EPOCH,
            ctime: SystemTime::UNIX_EPOCH,
            crtime: SystemTime::UNIX_EPOCH,
            nlink: 1,
            xattrs: HashMap::new(),
            symlink_target: None,
        };
        inode_store.save_inode(Arc::new(inode)).unwrap();
        assert_eq!(
            store.get_transcription_by_ino(10).unwrap(),
            Some(second.clone())
        );
        // Removing the last inode of a blob takes everything derived from its
        // content with it, not just the text.
        store
            .upsert_frame_captions(
                "file-2",
                &FrameCaptionsRecord { frame_source: FrameSource::Interval, units: serde_json::json!([{"source_text": "x"}]) },
                fp,
            )
            .unwrap();
        inode_store.remove_inode(10).unwrap();
        assert_eq!(store.get_transcription_by_uuid("file-2").unwrap(), None);
        assert_eq!(
            store
                .get_fresh_frame_captions_by_uuid("file-2", fp)
                .unwrap(),
            None
        );
    }
}
