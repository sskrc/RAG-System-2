//! Asset rows: upsert, lookup, the big filtered list query, and index results.
//!
//! Split out of the former single stores/photo_store.rs (5,401 lines).

use super::*;

impl PhotoStore {
    /// Delete the photo of the file `ino` (a photo is its file: the row is
    /// keyed by the ino), for a file that is still there but no longer a
    /// photo. Its faces go by cascade (what a cluster holds is counted when
    /// read), and its search text by a trigger. The caller
    /// removes the face crops (`Storage::remove_photo_face_thumbnails`). A
    /// deleted file's asset goes with its inode instead. Whether there was one.
    pub fn delete_asset(&self, ino: i64) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        Ok(self.writer().execute("DELETE FROM photo_assets WHERE ino = ?1", params![ino])? > 0)
    }

    /// Take the tombstone of photo `ino`, if its file was deleted: what the
    /// trigger `inodes_leave_photo_tombstone` kept of the row that went with
    /// the inode.
    pub fn take_removed_photo(
        &self,
        ino: u64,
    ) -> Result<Option<RemovedPhoto>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(self
            .writer()
            .query_row(
                "DELETE FROM photo_assets_removed WHERE ino = ?1
                 RETURNING ino, file_uuid, extension, media_type, face_count",
                params![ino as i64],
                |row| {
                    Ok(RemovedPhoto {
                        ino: row.get::<_, i64>(0)? as u64,
                        file_uuid: row.get(1)?,
                        extension: row.get(2)?,
                        media_type: row.get(3)?,
                        face_count: row.get(4)?,
                    })
                },
            )
            .optional()?)
    }

    /// The photos whose tombstones nobody took: deletions whose events the
    /// bus dropped, for the catch-up pass.
    pub fn removed_photo_inos(&self) -> Result<Vec<u64>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare("SELECT ino FROM photo_assets_removed ORDER BY ino")?;
        let inos = stmt
            .query_map([], |row| row.get::<_, i64>(0))?
            .map(|ino| ino.map(|ino| ino as u64))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(inos)
    }

    pub fn list_all_assets(
        &self,
    ) -> Result<Vec<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(asset_select_sql("ORDER BY id ASC").as_str())?;
        let assets = stmt
            .query_map([], map_asset)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(assets)
    }

    /// Register (or refresh) the Photo Explorer row for one file. Content
    /// metadata is expected to be in `media_metadata` already (the media
    /// event worker writes it); this only records the photo-specific state.
    /// Its place name is the view's (`media_places`).
    pub fn upsert_asset(
        &self,
        asset: PhotoAssetUpsert,
    ) -> Result<PhotoAsset, Box<dyn std::error::Error + Send + Sync>> {
        let now = unix_now();
        let conn = self.writer();
        // Only for a file that is still there: one deleted while it was
        // being read has nothing to come back to.
        conn.execute(
            r#"
            INSERT INTO photo_assets (
                ino, extension,
                photo_index_status, last_indexed_at, last_error, created_at, updated_at
            )
            SELECT ?1, ?2, 'metadata', ?3, NULL, ?3, ?3
            WHERE EXISTS (SELECT 1 FROM inodes WHERE ino = ?1)
            ON CONFLICT(ino) DO UPDATE SET
                extension = excluded.extension,
                photo_index_status = excluded.photo_index_status,
                last_indexed_at = excluded.last_indexed_at,
                last_error = excluded.last_error,
                updated_at = excluded.updated_at
            "#,
            params![asset.ino as i64, asset.extension, now],
        )?;
        drop(conn);
        self.get_asset(asset.ino as i64)?
            .ok_or_else(|| format!("the file of photo {} is gone", asset.ino).into())
    }

    pub fn get_asset(
        &self,
        id: i64,
    ) -> Result<Option<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let asset = conn
            .query_row(
                asset_select_sql("WHERE ino = ?1").as_str(),
                params![id],
                map_asset,
            )
            .optional()?;
        Ok(asset)
    }

    pub fn get_asset_by_file_uuid(
        &self,
        file_uuid: &str,
    ) -> Result<Option<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let asset = conn
            .query_row(
                asset_select_sql("WHERE file_uuid = ?1").as_str(),
                params![file_uuid],
                map_asset,
            )
            .optional()?;
        Ok(asset)
    }

    /// Whether one of `inos` is a photo (live-sync-tail-2026-12-15.md T4).
    pub fn any_photo_among(&self, inos: &[u64]) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        for chunk in inos.chunks(500) {
            let marks = vec!["?"; chunk.len()].join(",");
            let mut stmt = conn.prepare_cached(&format!("SELECT 1 FROM photo_assets WHERE ino IN ({marks}) LIMIT 1"))?;
            if stmt.exists(rusqlite::params_from_iter(chunk.iter().map(|ino| *ino as i64)))? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Number of assets whose path is below `dir`. Paths are derived from the
    /// inode tree, so a directory rename needs no rewrite here; this only lets
    /// the event worker report how many assets moved.
    pub fn count_assets_under_path(
        &self,
        dir: &str,
    ) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        let dir = dir.trim_end_matches('/');
        if dir.is_empty() {
            return Ok(0);
        }
        let conn = self.reader();
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM photo_assets a
             JOIN inode_paths p ON p.ino = a.ino
             WHERE p.path >= ?1 || '/' AND p.path < ?1 || '0'",
            params![dir],
            |row| row.get(0),
        )?;
        Ok(count.max(0) as usize)
    }

    /// What the photo index left on record for every asset, by its id: the
    /// model of its vector, whether faces were looked for, and the content
    /// both are of.
    pub fn analyses_on_record(
        &self,
    ) -> Result<HashMap<i64, AnalysisOnRecord>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare("SELECT ino, image_embedding_model, faces_analyzed, analyzed_version FROM photo_assets")?;
        let records = stmt
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    AnalysisOnRecord {
                        image_embedding_model: row.get(1)?,
                        faces_analyzed: row.get::<_, i64>(2)? != 0,
                        analyzed_version: row.get(3)?,
                    },
                ))
            })?
            .collect::<Result<HashMap<_, _>, _>>()?;
        Ok(records)
    }

    pub fn mark_asset_index_queued(
        &self,
        asset_id: i64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        conn.execute(
            r#"
            UPDATE photo_assets
            SET photo_index_status = 'queued',
                last_error = NULL,
                updated_at = ?1
            WHERE ino = ?2
            "#,
            params![unix_now(), asset_id],
        )?;
        Ok(())
    }

    /// Record the derivative (preview) state of one asset. `status` must be
    /// one of [`derivative_status`]'s constants: the column carries a CHECK
    /// constraint, and a value outside it makes this return `Err` — which the
    /// worker used to swallow while writing "generating" and "missing", so
    /// the column never showed anything but `pending` → `ready`
    /// (photo-preview-cache-loss-2026-09-20.md).
    pub fn mark_asset_derivative_status(
        &self,
        asset_id: i64,
        status: &str,
        error: Option<&str>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        // Its class only; the caller logs the text (SC-65).
        let error = error.map(stored_failure);
        let conn = self.writer();
        conn.execute(
            r#"
            UPDATE photo_assets
            SET derivative_status = ?1,
                derivative_error = ?2,
                derivative_updated_at = ?3,
                updated_at = ?3
            WHERE ino = ?4
            "#,
            params![status, error, unix_now(), asset_id],
        )?;
        Ok(())
    }

    /// Set every asset's derivative status at once. Used when the derivative
    /// cache is dropped as a whole, so no row keeps claiming `ready` for a
    /// file that no longer exists (photo-preview-cache-loss-2026-09-20.md).
    /// Returns the number of rows touched.
    pub fn reset_all_derivative_status(
        &self,
        status: &str,
        error: Option<&str>,
    ) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        let changed = conn.execute(
            r#"
            UPDATE photo_assets
            SET derivative_status = ?1,
                derivative_error = ?2,
                derivative_updated_at = ?3,
                updated_at = ?3
            "#,
            params![status, error, unix_now()],
        )?;
        Ok(changed)
    }

    /// One page of asset ids (= inode numbers) above `after`, ascending. For
    /// sweeps over the whole library that must not load every row, with its
    /// embedding, in one go.
    pub fn list_asset_ids_after(
        &self,
        after: i64,
        limit: usize,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT ino FROM photo_assets WHERE ino > ?1 ORDER BY ino ASC LIMIT ?2",
        )?;
        let ids = stmt
            .query_map(params![after, limit as i64], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(ids)
    }

    /// Records what the photo index found in photo `asset_id`, if the file
    /// still has the content it was found in
    /// ([`PhotoStoreError::AnalysisOvertaken`]). A stage that did not run
    /// leaves what is on record of this same content, and clears what is there
    /// of an earlier one; only the faces themselves stay then, for the manual
    /// work on them, until they are looked for again.
    pub fn apply_index_result(
        &self,
        asset_id: i64,
        mut result: PhotoIndexResult,
    ) -> Result<PhotoIndexApplySummary, Box<dyn std::error::Error + Send + Sync>> {
        // Before the write lock is taken, not inside it (SD-28).
        result.check()?;
        // The text to the log, its class to the row (SC-65).
        if let Some(raw) = result.error.take() {
            let stored = stored_failure(&raw);
            if stored != raw {
                tracing::info!(asset_id, status = ?result.status, error = %raw, "photo index result with an error");
            }
            result.error = Some(stored);
        }
        // Matched on a read connection, checked under the lock
        // (face-cluster-match-outside-writer-2026-10-13.md).
        let prematch = match result.faces.as_deref() {
            Some(faces) => Some(prematch_face_clusters(&self.reader(), asset_id, faces)?),
            None => None,
        };
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let now = unix_now();

        let current = tx
            .query_row(
                r#"
                SELECT i.uuid, i.ino, i.content_version, a.analyzed_version
                FROM photo_assets a JOIN inodes i ON i.ino = a.ino
                WHERE a.ino = ?1
                "#,
                params![asset_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)? as u64,
                        row.get::<_, i64>(2)?,
                        row.get::<_, Option<i64>>(3)?,
                    ))
                },
            )
            .optional()?
            .ok_or(PhotoStoreError::AssetGone)?;

        let (current_uuid, current_ino, current_version, analyzed_version) = current;
        if result
            .file_uuid
            .as_ref()
            .is_some_and(|uuid| uuid != &current_uuid)
        {
            return Err("stale photo index result: file_uuid changed".into());
        }
        if result.ino.is_some_and(|ino| ino != current_ino) {
            return Err("stale photo index result: inode changed".into());
        }
        if result.source_version.is_some_and(|version| version != current_version) {
            return Err(PhotoStoreError::AnalysisOvertaken.into());
        }

        // Only the stages that ran touch what they produce (PA-24), unless
        // what is there is of an earlier content.
        let of_another_content = analyzed_version != Some(current_version);
        let replaces_clip = result.clip_ran() || of_another_content;
        if let Some(faces) = result.faces.as_ref() {
            replace_asset_faces(&tx, asset_id, faces, prematch.as_ref(), now)?;
        }

        let status = clean_string(result.status).unwrap_or_else(|| {
            if result.error.is_some() {
                "error".to_string()
            } else {
                "ready".to_string()
            }
        });
        let image_embedding_blob = result.image_embedding.as_ref().map(|v| f32_vec_to_blob(v));
        let perceptual_hash = clean_string(result.perceptual_hash);

        // A video's per-moment vectors, replaced wholesale: they are derived
        // from the file, so a re-index supersedes them rather than adding to
        // them. `clip_published_model` goes back to NULL in the same
        // statement below, which is what tells the search index worker that
        // this asset has to be published again.
        if replaces_clip {
            tx.execute(
                "DELETE FROM photo_asset_frames WHERE ino = ?1",
                params![asset_id],
            )?;
            for frame in &result.frame_embeddings {
                if frame.embedding.is_empty() {
                    continue;
                }
                tx.execute(
                    "INSERT OR REPLACE INTO photo_asset_frames (ino, frame_ms, embedding)
                     VALUES (?1, ?2, ?3)",
                    params![asset_id, frame.frame_ms, f32_vec_to_blob(&frame.embedding)],
                )?;
            }
        }

        // Columns of a stage that did not run keep their values: a skipped
        // or failed result only updates the status and the error.
        let face_count = result.faces.as_ref().map(|faces| faces.len() as i64);
        tx.execute(
            r#"
            UPDATE photo_assets
            SET image_embedding_model = CASE WHEN ?9 THEN ?1 ELSE image_embedding_model END,
                image_embedding = CASE WHEN ?9 THEN ?2 ELSE image_embedding END,
                clip_published_model = CASE WHEN ?9 THEN NULL ELSE clip_published_model END,
                perceptual_hash = CASE WHEN ?9 THEN ?3 ELSE perceptual_hash END,
                face_count = COALESCE(?4, face_count),
                faces_analyzed = CASE WHEN ?4 IS NOT NULL THEN 1 WHEN ?10 THEN 0 ELSE faces_analyzed END,
                analyzed_version = ?11,
                photo_index_status = ?5,
                last_indexed_at = ?6,
                last_error = ?7,
                updated_at = ?6
            WHERE ino = ?8
            "#,
            params![
                clean_string(result.image_embedding_model),
                image_embedding_blob,
                perceptual_hash,
                face_count,
                status,
                now,
                clean_string(result.error),
                asset_id,
                replaces_clip,
                of_another_content,
                current_version,
            ],
        )?;

        tx.commit()?;
        drop(conn);

        let asset = self
            .get_asset(asset_id)?
            .ok_or_else(|| "photo asset disappeared after index apply".to_string())?;
        Ok(PhotoIndexApplySummary {
            face_count: asset.face_count.max(0) as usize,
            asset,
        })
    }

    pub fn list_assets(
        &self,
        query: PhotoAssetQuery,
    ) -> Result<Vec<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        let (sql, params) = Self::asset_page_sql(query);
        let conn = self.reader();
        let mut stmt = conn.prepare(&sql)?;
        let assets = stmt
            .query_map(params_from_iter(params.iter().map(|p| &**p)), map_asset)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(assets)
    }

    /// The statement of [`Self::list_assets`] and what it is bound to.
    pub(super) fn asset_page_sql(query: PhotoAssetQuery) -> (String, Vec<Box<dyn ToSql>>) {
        // The page's ids first, their rows after: the view looks up a path, a
        // name and a place for each row it gives, and only the page's rows
        // need them (code-quality-review-2026-12-24.md Q11).
        let mut sql = String::from("WHERE id IN (SELECT id FROM photo_asset_view WHERE 1 = 1");
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();

        if let Some(uid) = query.index_uid {
            append_user_index_filter(&mut sql, &mut params, uid, "");
        }

        let file_uuids = dedupe_strings(query.file_uuids);
        if !file_uuids.is_empty() {
            sql.push_str(" AND file_uuid IN (");
            append_placeholders(&mut sql, file_uuids.len());
            sql.push(')');
            for file_uuid in file_uuids {
                params.push(Box::new(file_uuid));
            }
        }

        let mut inos = query.inos;
        inos.sort_unstable();
        inos.dedup();
        if !inos.is_empty() {
            sql.push_str(" AND id IN (");
            append_placeholders(&mut sql, inos.len());
            sql.push(')');
            for ino in inos {
                params.push(Box::new(ino));
            }
        }

        append_catalog_scope(&mut sql, &mut params, &query.scope);
        if let Some(visibility) = query.visibility {
            append_asset_visibility_filter(&mut sql, &mut params, visibility);
        }

        append_media_filter(&mut sql, &mut params, query.filter, &query.path_match);

        if let Some(q) = clean_optional(query.q) {
            let columns = [
                MatchColumn::Plain("filename"),
                MatchColumn::Path(&query.path_match),
                MatchColumn::Plain("place_label"),
                MatchColumn::Plain("full_address"),
                MatchColumn::Plain("postal_code"),
                MatchColumn::Plain("camera_make"),
                MatchColumn::Plain("camera_model"),
                MatchColumn::Plain("lens_model"),
            ];
            append_text_match_group_over(&mut sql, &mut params, std::slice::from_ref(&q), false, &columns);
        }

        // When each was taken (`photo_assets.taken_at`), through its index: a
        // page reads its own rows, not every photo.
        const ORDER: &str = " ORDER BY taken_at DESC, id DESC";
        sql.push_str(ORDER);
        sql.push_str(" LIMIT ? OFFSET ?)");
        sql.push_str(ORDER);
        params.push(Box::new(query.limit.clamp(1, 500)));
        params.push(Box::new(query.offset.max(0)));
        (asset_select_sql(&sql), params)
    }

    /// The catalog rows visible to the user, filtered in SQL.
    ///
    /// The Rust-side `.filter(asset_visible)` that used to follow
    /// `list_assets_for_index_catalog` cost one `get_inode()` — 3 queries —
    /// per asset. Callers that only need an aggregate
    /// should use one of the `group_catalog_*` methods instead, which never
    /// materialize a row.
    pub fn list_assets_for_index_catalog_visible(
        &self,
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
        scope: &CatalogScope,
    ) -> Result<Vec<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut sql = asset_select_sql("WHERE 1 = 1");
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        if let Some(uid) = index_uid {
            append_user_index_filter(&mut sql, &mut params, uid, "");
        }
        append_asset_visibility_filter(&mut sql, &mut params, visibility);
        append_catalog_scope(&mut sql, &mut params, scope);
        sql.push_str(" ORDER BY virtual_path COLLATE NOCASE ASC, id ASC");
        let params_ref = params.iter().map(|p| &**p);
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params_from_iter(params_ref), map_asset)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// The path, extension and media type of every photo `visibility` lets
    /// through, in path order: what the index settings are counted from.
    pub fn list_index_catalog_entries(
        &self,
        visibility: AssetVisibilityFilter,
    ) -> Result<Vec<IndexCatalogEntry>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut sql = String::from("SELECT virtual_path, extension, media_type FROM photo_asset_view WHERE 1 = 1");
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        append_asset_visibility_filter(&mut sql, &mut params, visibility);
        sql.push_str(" ORDER BY virtual_path COLLATE NOCASE ASC, id ASC");
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params_from_iter(params.iter().map(|p| &**p)), |row| {
                Ok(IndexCatalogEntry {
                    virtual_path: row.get(0)?,
                    extension: row.get(1)?,
                    media_type: row.get(2)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// `(camera_make, camera_model, asset_count)` over the visible catalog.
    ///
    /// Grouped on the raw columns: normalizing them (collapsing whitespace,
    /// case-folding) is the caller's job, and two raw pairs can normalize to
    /// the same option — so the caller merges, over the handful of distinct
    /// cameras rather than over every asset.
    pub fn group_catalog_cameras(
        &self,
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
        scope: &CatalogScope,
    ) -> Result<CameraGroups, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut sql = "SELECT camera_make, camera_model, COUNT(*) FROM photo_asset_view \
                       WHERE (camera_make IS NOT NULL OR camera_model IS NOT NULL)"
            .to_string();
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        if let Some(uid) = index_uid {
            append_user_index_filter(&mut sql, &mut params, uid, "");
        }
        append_asset_visibility_filter(&mut sql, &mut params, visibility);
        append_catalog_scope(&mut sql, &mut params, scope);
        sql.push_str(" GROUP BY camera_make, camera_model");
        let params_ref = params.iter().map(|p| &**p);
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params_from_iter(params_ref), |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// The `(ino, file uuid)` of every photo `gate` lets through, when there
    /// are at most `max` of them; `None` when there are more. For a search
    /// that has to ask its vector indexes about these photos only (SD-76).
    pub fn gated_asset_refs(
        &self,
        gate: &AssetGate,
        max: usize,
    ) -> Result<Option<AssetRefs>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut sql = "SELECT id, file_uuid FROM photo_asset_view WHERE 1 = 1".to_string();
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        append_gate_conditions(&mut sql, &mut params, gate);
        sql.push_str(" LIMIT ?");
        params.push(Box::new(max as i64 + 1));
        let mut stmt = conn.prepare(&sql)?;
        let refs = stmt
            .query_map(params_from_iter(params.iter().map(|p| &**p)), |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok((refs.len() <= max).then_some(refs))
    }

    /// `list_assets_for_index_catalog_visible(..).len()`, without
    /// materializing a single row: both the per-user index rules and the
    /// visibility check run as SQL predicates.
    pub fn count_assets_for_index_catalog(
        &self,
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
        scope: &CatalogScope,
    ) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut sql = "SELECT COUNT(*) FROM photo_asset_view WHERE 1 = 1".to_string();
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        if let Some(uid) = index_uid {
            append_user_index_filter(&mut sql, &mut params, uid, "");
        }
        append_asset_visibility_filter(&mut sql, &mut params, visibility);
        append_catalog_scope(&mut sql, &mut params, scope);
        let params_ref = params.iter().map(|p| &**p);
        let visible: i64 = conn.query_row(&sql, params_from_iter(params_ref), |row| row.get(0))?;
        Ok(visible.max(0) as usize)
    }
}

/// What is left of a photo whose file was deleted (`photo_assets_removed`).
#[derive(Debug, Clone, PartialEq)]
pub struct RemovedPhoto {
    pub ino: u64,
    pub file_uuid: String,
    pub extension: String,
    /// `media_metadata`'s, when the file had been read; else empty.
    pub media_type: String,
    pub face_count: i64,
}

/// A photo as [`PhotoStore::list_index_catalog_entries`] counts it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexCatalogEntry {
    pub virtual_path: String,
    pub extension: String,
    pub media_type: String,
}

/// The SQL form of `services::access::check_visible` for one user, so catalog-wide
/// aggregates can filter in the database instead of calling `get_inode()`
/// (3 queries) per row. The API layer builds it, because it owns admin
/// resolution.
#[derive(Debug, Clone, Copy)]
pub struct AssetVisibilityFilter {
    /// Every asset is visible (admin): no per-inode predicate is emitted.
    pub unrestricted: bool,
    pub uid: u32,
}

/// An extra confinement on a catalog query, on top of the per-user index rules
/// and the visibility predicate.
///
/// This is `api::shares::SharePhotoScope` expressed for SQL: a public photo
/// share covers either a directory subtree or one album, and the share
/// endpoints used to apply that in Rust after loading every row.
#[derive(Debug, Clone, Default)]
pub enum CatalogScope {
    #[default]
    Everything,
    /// Assets at or below this virtual path. An empty path means everything,
    /// matching `SharePhotoScope::Directory` with an empty root.
    Directory(String),
    /// Assets in this album. The subquery is the one `list_assets` already uses
    /// for `album_id`, which is also what `list_album_asset_ids` selects.
    Album { album_id: i64, owner_uid: u32 },
}

pub(super) fn append_catalog_scope(sql: &mut String, params: &mut Vec<Box<dyn ToSql>>, scope: &CatalogScope) {
    match scope {
        CatalogScope::Everything => {}
        CatalogScope::Directory(path) => {
            let root = path.trim_end_matches('/');
            if root.is_empty() {
                return;
            }
            // Same shape as the index dir rules: equal, or a child of `root/`.
            sql.push_str(
                " AND (virtual_path = ? OR substr(virtual_path, 1, length(?) + 1) = ? || '/')",
            );
            for _ in 0..3 {
                params.push(Box::new(root.to_string()));
            }
        }
        CatalogScope::Album {
            album_id,
            owner_uid,
        } => {
            sql.push_str(
                " AND id IN (
                    SELECT i.asset_id
                    FROM photo_album_items i
                    JOIN photo_albums album ON album.id = i.album_id
                    WHERE i.album_id = ? AND album.owner_uid = ?
                )",
            );
            params.push(Box::new(*album_id));
            params.push(Box::new(*owner_uid as i64));
        }
    }
}

/// `(camera_make, camera_model, asset_count)` rows, as they come out of SQL:
/// raw and ungrouped by normalization.
pub type CameraGroups = Vec<(Option<String>, Option<String>, i64)>;

/// What `last_error` and `derivative_error` keep of a failure: for each
/// stage (`face: ...; clip: ...`), a short class. They held the text of a
/// failed request to the AI node (its address and port), the AI worker's
/// exception and ffmpeg's stderr, and every viewer of the photo read them, a
/// public share's included (security-review-fixes-2026-10-07.md SC-65). Messages
/// this server writes itself name nothing and are kept.
pub(crate) fn stored_failure(raw: &str) -> String {
    raw.split("; ")
        .map(|part| match part.split_once(": ") {
            Some((stage, text)) if matches!(stage, "face" | "clip") => {
                format!("{stage}: {}", failure_class(text))
            }
            _ => failure_class(part),
        })
        .collect::<Vec<_>>()
        .join("; ")
}

/// What the index says of a video with no picture in it (a WebM of sound alone, before its head was read).
pub(crate) const NO_VIDEO_STREAM: &str = "no video stream";

/// Fixed messages of this server's own, kept as they are.
const PLAIN_FAILURES: &[&str] = &[
    derivative_status::ORIGINAL_NOT_FOUND,
    "AI processing is disabled",
    "Photo Explorer is disabled",
    "photo video analysis is disabled",
    NO_VIDEO_STREAM,
    "no Photo Explorer analysis features are enabled",
    "no analysis result",
];

fn failure_class(text: &str) -> String {
    let text = text.trim();
    if PLAIN_FAILURES.contains(&text) {
        return text.to_string();
    }
    if text.starts_with("unsupported photo media type") {
        return "unsupported photo media type".to_string();
    }
    if text.starts_with("faces skipped") {
        return "faces skipped".to_string();
    }
    if text.starts_with("input unavailable") {
        return "input unavailable".to_string();
    }
    let lower = text.to_ascii_lowercase();
    if lower.contains("timed out") || lower.contains("timeout") {
        return "timed out".to_string();
    }
    if lower.contains("error sending request") || lower.contains("connect") {
        return "AI service unreachable".to_string();
    }
    if let Some(code) = lower
        .find("http ")
        .map(|at| &lower[at + 5..])
        .and_then(|rest| rest.get(..3))
        .filter(|code| code.bytes().all(|b| b.is_ascii_digit()))
    {
        return format!("AI service error (HTTP {code})");
    }
    if lower.starts_with("ffmpeg ") || lower.contains("magick") {
        return "conversion failed".to_string();
    }
    "failed".to_string()
}

/// What `visibility.uid` reads of the photos (`common::acl::reads`): the
/// owner, or Read granted to a name of the caller's. Nothing for an
/// unrestricted filter. Photo assets are files, so a folder's ghost
/// traversal does not apply.
pub(super) fn append_asset_visibility_filter(
    sql: &mut String,
    params: &mut Vec<Box<dyn ToSql>>,
    visibility: AssetVisibilityFilter,
) {
    if visibility.unrestricted {
        return;
    }
    sql.push_str(" AND EXISTS (SELECT 1 FROM inodes i WHERE i.ino = photo_asset_view.ino");
    crate::common::acl::push_reads(sql, params, "i", crate::common::acl::Subject::of(visibility.uid));
    sql.push(')');
}

/// The conditions of a gate on `photo_asset_view`, as ` AND ...` terms:
/// the user's index rules, the visibility predicate and the scope.
pub(super) fn append_gate_conditions(
    sql: &mut String,
    params: &mut Vec<Box<dyn ToSql>>,
    gate: &super::AssetGate,
) {
    if let Some(uid) = gate.index_uid {
        append_user_index_filter(sql, params, uid, "");
    }
    append_asset_visibility_filter(sql, params, gate.visibility);
    append_catalog_scope(sql, params, &gate.scope);
}

/// `(SELECT id FROM photo_asset_view WHERE ...)`: the ids of the photos
/// `gate` lets through, for a listing of something made of photos (face
/// clusters, similarity groups) to ask about its own (SR-21).
pub(super) fn push_gated_asset_ids(sql: &mut String, params: &mut Vec<Box<dyn ToSql>>, gate: &super::AssetGate) {
    sql.push_str("(SELECT id FROM photo_asset_view WHERE 1 = 1");
    if let Some(uid) = gate.index_uid {
        append_user_index_filter(sql, params, uid, "");
    }
    append_asset_visibility_filter(sql, params, gate.visibility);
    append_catalog_scope(sql, params, &gate.scope);
    sql.push(')');
}

/// Photos by `(ino, file uuid)`.
pub type AssetRefs = Vec<(i64, String)>;

/// The rows whose photo `filter.uid` may *not* write (`common::acl::writes`,
/// negated). An unrestricted filter may write everything: callers check that
/// first.
pub(super) fn append_asset_unwritable_filter(
    sql: &mut String,
    params: &mut Vec<Box<dyn ToSql>>,
    filter: AssetVisibilityFilter,
) {
    sql.push_str(" AND EXISTS (SELECT 1 FROM inodes i WHERE i.ino = photo_asset_view.ino");
    crate::common::acl::push_writes(sql, params, "i", crate::common::acl::Subject::of(filter.uid), true);
    sql.push(')');
}

pub(super) const ASSET_SELECT_COLUMNS: [&str; 36] = [
    "id",
    "file_uuid",
    "ino",
    "virtual_path",
    "filename",
    "media_type",
    "mime",
    "extension",
    "size",
    "width",
    "height",
    "duration_ms",
    "captured_at",
    "modified_at",
    "gps_lat",
    "gps_lon",
    "gps_alt",
    "place_label",
    "full_address",
    "postal_code",
    "camera_make",
    "camera_model",
    "lens_model",
    "iso",
    "f_number",
    "exposure_time",
    "focal_length",
    "orientation",
    "face_count",
    "photo_index_status",
    "last_indexed_at",
    "last_error",
    "derivative_status",
    "derivative_error",
    "derivative_updated_at",
    "source_version",
];

/// The detector's faces for `asset_id` replace the ones on record; the
/// manual work on the old ones (moves, confirmations, not-a-face) is carried
/// over to the new ones. A cluster's figures follow by themselves
/// (`photo_face_cluster_stats`). Only called when face detection actually
/// ran (PA-24). `prematch` is [`prematch_face_clusters`] of the same `faces`;
/// it is used while it holds, asked before the photo's own writes.
fn replace_asset_faces(
    tx: &rusqlite::Transaction<'_>,
    asset_id: i64,
    faces: &[PhotoIndexFaceInput],
    prematch: Option<&FaceClusterPrematch>,
    now: i64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let prematch = match prematch {
        Some(prematch) if prematch.holds(tx, photo_owner_uid(tx, asset_id)?)? => Some(prematch),
        _ => None,
    };
    let manual_faces = load_manual_faces(tx, asset_id)?;
    let continued = match_manual_faces(&manual_faces, faces);
    tx.execute(
        "DELETE FROM photo_asset_faces WHERE asset_id = ?1",
        params![asset_id],
    )?;

    for (index, face) in faces.iter().enumerate() {
        let embedding_blob = face.embedding.as_ref().map(|v| f32_vec_to_blob(v));
        let cluster_id = match embedding_blob.as_ref() {
            Some(blob) => Some(find_or_create_face_cluster(
                tx,
                face.embedding_model.as_deref(),
                blob,
                asset_id,
                now,
                prematch.and_then(|prematch| prematch.for_face(index)),
            )?),
            None => None,
        };
        let detector_face_id = clean_string_ref(face.detector_face_id.as_deref());
        let manual_override = continued[index].map(|old| &manual_faces[old]);
        let manual_cluster_id = manual_override.and_then(|manual| manual.manual_cluster_id);
        let manual_status = manual_override.map_or(ManualStatus::None, |manual| manual.manual_status);

        tx.execute(
            r#"
            INSERT INTO photo_asset_faces (
                asset_id, frame_ms, cluster_id, detector_face_id,
                bbox_x, bbox_y, bbox_w, bbox_h, confidence,
                embedding_model, embedding, manual_cluster_id, manual_status, created_at, updated_at
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14
            )
            "#,
            params![
                asset_id,
                face.frame_ms,
                cluster_id,
                detector_face_id,
                face.bbox_x,
                face.bbox_y,
                face.bbox_w,
                face.bbox_h,
                face.confidence,
                clean_string_ref(face.embedding_model.as_deref()),
                embedding_blob,
                manual_cluster_id,
                manual_status,
                now,
            ],
        )?;
    }
    Ok(())
}

pub(super) fn asset_dir_path(path: &str) -> String {
    let normalized = normalize_index_dir_path(path).unwrap_or_else(|| "/".to_string());
    match normalized.rfind('/') {
        Some(0) | None => "/".to_string(),
        Some(index) => normalized[..index].to_string(),
    }
}

pub(super) fn asset_select_sql(tail: &str) -> String {
    format!(
        r#"
        SELECT {}
        FROM photo_asset_view
        {tail}
        "#,
        asset_select_columns("")
    )
}

pub(super) fn asset_select_columns(prefix: &str) -> String {
    ASSET_SELECT_COLUMNS
        .iter()
        .map(|column| format!("{}{}", prefix, column))
        .collect::<Vec<_>>()
        .join(", ")
}

pub(super) fn map_asset(row: &rusqlite::Row<'_>) -> rusqlite::Result<PhotoAsset> {
    Ok(PhotoAsset {
        id: row.get(0)?,
        file_uuid: row.get(1)?,
        ino: row.get::<_, i64>(2)? as u64,
        virtual_path: row.get(3)?,
        filename: row.get(4)?,
        media_type: row.get(5)?,
        mime: row.get(6)?,
        extension: row.get(7)?,
        size: row.get::<_, i64>(8)? as u64,
        width: row.get(9)?,
        height: row.get(10)?,
        duration_ms: row.get(11)?,
        captured_at: row.get::<_, Option<i64>>(12)?.map(capture_text),
        modified_at: row.get(13)?,
        gps_lat: row.get(14)?,
        gps_lon: row.get(15)?,
        gps_alt: row.get(16)?,
        place_label: row.get(17)?,
        full_address: row.get(18)?,
        postal_code: row.get(19)?,
        camera_make: row.get(20)?,
        camera_model: row.get(21)?,
        lens_model: row.get(22)?,
        iso: row.get::<_, Option<f64>>(23)?.map(format_iso),
        f_number: row.get::<_, Option<f64>>(24)?.map(format_f_number),
        exposure_time: row.get::<_, Option<f64>>(25)?.map(format_exposure_time),
        focal_length: row.get::<_, Option<f64>>(26)?.map(format_focal_length),
        orientation: row.get(27)?,
        face_count: row.get(28)?,
        photo_index_status: row.get(29)?,
        last_indexed_at: row.get(30)?,
        // Rows written before SC-65 hold the text itself.
        last_error: row.get::<_, Option<String>>(31)?.as_deref().map(stored_failure),
        derivative_status: row.get(32)?,
        derivative_error: row.get::<_, Option<String>>(33)?.as_deref().map(stored_failure),
        derivative_updated_at: row.get(34)?,
        source_version: row.get(35)?,
    })
}

/// [`MediaFilter`] as SQL over `photo_asset_view`: the one place a filter is
/// turned into a condition (architecture-review-photo-filter-2026-10-18.md).
/// `path_match` is which path a place word is matched against (a share's
/// visitor sees the path inside the share only, SE-5).
pub(super) fn append_media_filter(sql: &mut String, params: &mut Vec<Box<dyn ToSql>>, filter: MediaFilter, path_match: &PathMatch) {
    if let Some(media_type) = clean_optional(filter.media_type) {
        sql.push_str(" AND media_type = ?");
        params.push(Box::new(media_type));
    }
    if let Some(date_from) = clean_optional(filter.date_from).as_deref().and_then(capture_epoch) {
        sql.push_str(" AND captured_at >= ?");
        params.push(Box::new(date_from));
    }
    if let Some(date_to) = clean_optional(filter.date_to).as_deref().and_then(capture_epoch_upper_bound) {
        sql.push_str(" AND captured_at <= ?");
        params.push(Box::new(date_to));
    }
    append_text_match_group(
        sql,
        params,
        &dedupe_strings(filter.cameras),
        filter.camera_match == Match::All,
        &["camera_make", "camera_model", "lens_model"],
    );
    append_text_match_group_over(
        sql,
        params,
        &dedupe_strings(filter.places),
        filter.place_match == Match::All,
        &[
            MatchColumn::Plain("place_label"),
            MatchColumn::Plain("full_address"),
            MatchColumn::Plain("postal_code"),
            MatchColumn::Path(path_match),
        ],
    );
    let place_labels = dedupe_strings(filter.place_labels);
    if !place_labels.is_empty() {
        sql.push_str(" AND place_label IN (");
        append_placeholders(sql, place_labels.len());
        sql.push(')');
        for label in place_labels {
            params.push(Box::new(label));
        }
    }
    if let Some(bounds) = filter.gps_bounds.map(PhotoGpsBounds::normalized) {
        sql.push_str(" AND gps_lat IS NOT NULL AND gps_lon IS NOT NULL AND gps_lat >= ? AND gps_lat <= ?");
        params.push(Box::new(bounds.min_lat));
        params.push(Box::new(bounds.max_lat));
        if bounds.min_lon <= bounds.max_lon {
            sql.push_str(" AND gps_lon >= ? AND gps_lon <= ?");
        } else {
            // The selected area crosses the antimeridian.
            sql.push_str(" AND (gps_lon >= ? OR gps_lon <= ?)");
        }
        params.push(Box::new(bounds.min_lon));
        params.push(Box::new(bounds.max_lon));
    }
    let dir_prefixes = normalize_dir_prefixes(filter.dir_prefixes);
    if !dir_prefixes.is_empty() && !dir_prefixes.iter().any(|prefix| prefix == "/") {
        sql.push_str(" AND (");
        for (idx, _) in dir_prefixes.iter().enumerate() {
            if idx > 0 {
                sql.push_str(" OR ");
            }
            // Range on the inode_paths primary key ('0' is the character
            // after '/'), instead of a LIKE that cannot use the index.
            sql.push_str(
                "EXISTS (SELECT 1 FROM inode_paths p WHERE p.ino = photo_asset_view.ino
                         AND (p.path = ? OR (p.path >= ? || '/' AND p.path < ? || '0')))",
            );
        }
        sql.push(')');
        for prefix in dir_prefixes {
            let dir = prefix.trim_end_matches('/').to_string();
            params.push(Box::new(dir.clone()));
            params.push(Box::new(dir.clone()));
            params.push(Box::new(dir));
        }
    }
    // Every group is required, any person of a group will do. A photo with
    // several faces of one person is one photo.
    for mut group in filter.person_groups {
        group.sort_unstable();
        group.dedup();
        if group.is_empty() {
            continue;
        }
        sql.push_str(" AND id IN (SELECT f.asset_id FROM photo_asset_faces f JOIN photo_person_clusters pc ON pc.cluster_id = f.effective_cluster_id WHERE f.counted AND pc.person_id IN (");
        append_placeholders(sql, group.len());
        sql.push_str("))");
        for person_id in group {
            params.push(Box::new(person_id));
        }
    }
    let mut cluster_ids = filter.cluster_ids;
    cluster_ids.sort_unstable();
    cluster_ids.dedup();
    if !cluster_ids.is_empty() {
        sql.push_str(" AND id IN (SELECT asset_id FROM photo_asset_faces WHERE counted AND effective_cluster_id IN (");
        append_placeholders(sql, cluster_ids.len());
        sql.push_str("))");
        for cluster_id in cluster_ids {
            params.push(Box::new(cluster_id));
        }
    }
}
