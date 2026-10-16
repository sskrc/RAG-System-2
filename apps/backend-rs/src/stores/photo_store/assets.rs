//! Asset rows: upsert, lookup, the big filtered list query, and index results.
//!
//! Split out of the former single stores/photo_store.rs (5,401 lines).

use super::*;

impl PhotoStore {
    pub fn delete_assets_by_ino(
        &self,
        ino: u64,
    ) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        self.delete_asset_row(ino as i64)
    }

    pub fn delete_asset(
        &self,
        asset_id: i64,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        Ok(self.delete_asset_row(asset_id)? > 0)
    }

    /// Delete one asset (its faces go by cascade) and recount the clusters
    /// it had faces in, in one transaction. A cluster whose representative
    /// face was on this photo used to keep pointing at the deleted face, so
    /// the person's icon was a 404 (PA-121). The caller removes the face
    /// crops (`Storage::remove_photo_face_thumbnails`).
    fn delete_asset_row(&self, asset_id: i64) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let clusters = distinct_effective_cluster_ids(&tx, asset_id)?;
        let changed = tx.execute("DELETE FROM photo_assets WHERE ino = ?1", params![asset_id])?;
        let now = unix_now();
        for cluster_id in clusters {
            recalculate_face_cluster(&tx, cluster_id, now)?;
        }
        tx.commit()?;
        Ok(changed)
    }

    /// Record `owner_uid` as the owner of photo `ino` when the row has a
    /// different one (0008). Reads first, so the many files that already
    /// agree take no write. Returns whether the row changed.
    pub fn sync_asset_owner(
        &self,
        ino: u64,
        owner_uid: u32,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let current: Option<Option<i64>> = self
            .reader()
            .query_row(
                "SELECT owner_uid FROM photo_assets WHERE ino = ?1",
                params![ino as i64],
                |row| row.get(0),
            )
            .optional()?;
        match current {
            Some(current) if current != Some(i64::from(owner_uid)) => {
                self.writer().execute(
                    "UPDATE photo_assets SET owner_uid = ?2 WHERE ino = ?1",
                    params![ino as i64, i64::from(owner_uid)],
                )?;
                Ok(true)
            }
            _ => Ok(false),
        }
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
    /// event worker writes it); this only records the photo-specific state
    /// and applies any cached reverse-geocode result to the content row.
    pub fn upsert_asset(
        &self,
        asset: PhotoAssetUpsert,
    ) -> Result<PhotoAsset, Box<dyn std::error::Error + Send + Sync>> {
        let now = unix_now();
        let geocode_key = asset
            .gps_lat
            .zip(asset.gps_lon)
            .filter(|(lat, lon)| lat.is_finite() && lon.is_finite())
            .map(|(lat, lon)| geocode_cache_key(lat, lon));
        let conn = self.writer();
        conn.execute(
            r#"
            INSERT INTO photo_assets (
                ino, blob_id, extension, geocode_cache_key,
                photo_index_status, last_indexed_at, last_error, created_at, updated_at,
                owner_uid
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9)
            ON CONFLICT(ino) DO UPDATE SET
                owner_uid = COALESCE(excluded.owner_uid, owner_uid),
                blob_id = excluded.blob_id,
                extension = excluded.extension,
                geocode_cache_key = excluded.geocode_cache_key,
                photo_index_status = excluded.photo_index_status,
                last_indexed_at = excluded.last_indexed_at,
                last_error = excluded.last_error,
                updated_at = excluded.updated_at
            "#,
            params![
                asset.ino as i64,
                asset.file_uuid,
                asset.extension,
                geocode_key,
                asset.photo_index_status,
                Some(now),
                asset.last_error,
                now,
                asset.owner_uid.map(i64::from),
            ],
        )?;
        if let Some(key) = &geocode_key {
            conn.execute(
                "UPDATE media_metadata
                 SET place_label = COALESCE((
                        SELECT g.place_label FROM photo_geocode_cache g WHERE g.cache_key = ?1
                     ), place_label),
                     full_address = COALESCE((
                        SELECT g.full_address FROM photo_geocode_cache g WHERE g.cache_key = ?1
                     ), full_address),
                     postal_code = COALESCE((
                        SELECT g.postal_code FROM photo_geocode_cache g WHERE g.cache_key = ?1
                     ), postal_code)
                 WHERE blob_id = ?2",
                params![key, asset.file_uuid],
            )?;
        }
        drop(conn);
        self.get_asset(asset.ino as i64)?
            .ok_or_else(|| "upserted photo asset not found".into())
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

    pub fn list_assets_by_file_uuid(
        &self,
        file_uuid: &str,
    ) -> Result<Vec<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            asset_select_sql(
                "WHERE file_uuid = ?1 ORDER BY COALESCE(captured_at, 0) DESC, COALESCE(modified_at, 0) DESC, id DESC",
            )
            .as_str(),
        )?;
        let assets = stmt
            .query_map(params![file_uuid], map_asset)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(assets)
    }

    pub fn list_assets_by_ino(
        &self,
        ino: u64,
    ) -> Result<Vec<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            asset_select_sql(
                "WHERE ino = ?1 ORDER BY COALESCE(captured_at, 0) DESC, COALESCE(modified_at, 0) DESC, id DESC",
            )
            .as_str(),
        )?;
        let assets = stmt
            .query_map(params![ino as i64], map_asset)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(assets)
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

    /// What the photo index left on record for an asset: the model of its
    /// vector and whether faces were looked for. `None` when it is gone.
    pub fn analysis_on_record(
        &self,
        ino: i64,
    ) -> Result<Option<AnalysisOnRecord>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(self
            .reader()
            .query_row(
                "SELECT image_embedding_model, faces_analyzed FROM photo_assets WHERE ino = ?1",
                params![ino],
                |row| {
                    Ok(AnalysisOnRecord {
                        image_embedding_model: row.get(0)?,
                        faces_analyzed: row.get::<_, i64>(1)? != 0,
                    })
                },
            )
            .optional()?)
    }

    pub fn mark_asset_index_queued(
        &self,
        asset_id: i64,
        task_id: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        conn.execute(
            r#"
            UPDATE photo_assets
            SET photo_index_status = 'queued',
                photo_index_task_id = ?1,
                last_error = NULL,
                updated_at = ?2
            WHERE ino = ?3
            "#,
            params![task_id, unix_now(), asset_id],
        )?;
        Ok(())
    }

    pub fn update_asset_orientation(
        &self,
        asset_id: i64,
        orientation: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        conn.execute(
            "UPDATE media_metadata SET orientation = ?1, updated_at = ?2
             WHERE blob_id = (SELECT blob_id FROM photo_assets WHERE ino = ?3)",
            params![orientation, unix_now(), asset_id],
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
                SELECT file_uuid, ino, size, modified_at
                FROM photo_asset_view
                WHERE ino = ?1
                "#,
                params![asset_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)? as u64,
                        row.get::<_, i64>(2)? as u64,
                        row.get::<_, Option<i64>>(3)?,
                    ))
                },
            )
            .optional()?
            .ok_or_else(|| "photo asset not found".to_string())?;

        let (current_uuid, current_ino, current_size, current_modified_at) = current;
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
        if result.size.is_some_and(|size| size != current_size) {
            return Err("stale photo index result: file size changed".into());
        }
        if result.modified_at.is_some()
            && current_modified_at.is_some()
            && result.modified_at != current_modified_at
        {
            return Err("stale photo index result: modified time changed".into());
        }

        // Only the stages that ran touch what they produce (PA-24).
        let clip_ran = result.clip_ran();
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
        if !result.frame_embeddings.is_empty() {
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
            SET image_embedding_model = CASE WHEN ?11 THEN ?1 ELSE image_embedding_model END,
                image_embedding = CASE WHEN ?11 THEN ?2 ELSE image_embedding END,
                clip_published_model = CASE WHEN ?11 THEN NULL ELSE clip_published_model END,
                perceptual_hash = CASE WHEN ?11 THEN ?3 ELSE perceptual_hash END,
                photo_index_task_id = COALESCE(?4, photo_index_task_id),
                has_faces = COALESCE(?5, has_faces),
                face_count = COALESCE(?6, face_count),
                faces_analyzed = CASE WHEN ?6 IS NULL THEN faces_analyzed ELSE 1 END,
                photo_index_status = ?7,
                last_indexed_at = ?8,
                last_error = ?9,
                updated_at = ?8
            WHERE ino = ?10
            "#,
            params![
                clean_string(result.image_embedding_model),
                image_embedding_blob,
                perceptual_hash,
                clean_string(result.task_id),
                face_count.map(|count| bool_to_i64(count > 0)),
                face_count,
                status,
                now,
                clean_string(result.error),
                asset_id,
                clip_ran,
            ],
        )?;

        let cluster_keys = load_asset_cluster_keys(&tx, asset_id)?;
        tx.commit()?;
        drop(conn);

        let asset = self
            .get_asset(asset_id)?
            .ok_or_else(|| "photo asset disappeared after index apply".to_string())?;
        Ok(PhotoIndexApplySummary {
            face_count: asset.face_count.max(0) as usize,
            asset,
            cluster_keys,
            similarity_group_id: None,
        })
    }

    pub fn list_assets(
        &self,
        query: PhotoAssetQuery,
    ) -> Result<Vec<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut sql = asset_select_sql("WHERE 1 = 1");
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();

        if let Some(uid) = query.index_uid {
            append_user_index_filter(&mut sql, &mut params, uid, "");
        }

        if let Some(media_type) = clean_optional(query.media_type) {
            sql.push_str(" AND media_type = ?");
            params.push(Box::new(media_type));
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
            append_asset_visibility_admitting(&mut sql, &mut params, visibility, &query.visible_foreign);
        }

        if let Some(date_from) = clean_optional(query.date_from)
            .as_deref()
            .and_then(capture_epoch)
        {
            sql.push_str(" AND captured_at >= ?");
            params.push(Box::new(date_from));
        }

        if let Some(date_to) = clean_optional(query.date_to)
            .as_deref()
            .and_then(capture_epoch_upper_bound)
        {
            sql.push_str(" AND captured_at <= ?");
            params.push(Box::new(date_to));
        }

        let mut cameras = dedupe_strings(query.cameras);
        if let Some(camera) = clean_optional(query.camera) {
            cameras.push(camera);
        }
        cameras = dedupe_strings(cameras);
        append_text_match_group(
            &mut sql,
            &mut params,
            &cameras,
            query.camera_match_all,
            &["camera_make", "camera_model", "lens_model"],
        );

        let mut places = dedupe_strings(query.places);
        if let Some(place) = clean_optional(query.place) {
            places.push(place);
        }
        places = dedupe_strings(places);
        append_text_match_group_over(
            &mut sql,
            &mut params,
            &places,
            query.place_match_all,
            &[
                MatchColumn::Plain("place_label"),
                MatchColumn::Plain("full_address"),
                MatchColumn::Plain("postal_code"),
                MatchColumn::Path(&query.path_match),
            ],
        );

        if let Some(bounds) = query.gps_bounds {
            sql.push_str(
                " AND gps_lat IS NOT NULL AND gps_lon IS NOT NULL AND gps_lat >= ? AND gps_lat <= ?",
            );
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

        let dir_prefixes = normalize_dir_prefixes(query.dir_prefixes);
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

        let mut cluster_keys = query.cluster_keys;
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
            cluster_keys.extend(extract_face_keys(&q));
        }

        let mut person_ids = query.person_ids;
        person_ids.sort_unstable();
        person_ids.dedup();
        if !person_ids.is_empty() {
            // A photo can contain several faces for one person. Count distinct
            // people so "all" means every requested person is in the same asset.
            sql.push_str(" AND id IN (SELECT f.asset_id FROM photo_asset_faces f JOIN photo_person_clusters pc ON pc.cluster_id = COALESCE(f.manual_cluster_id, f.cluster_id) WHERE f.manual_status NOT IN ('not_a_face', 'ignored') AND pc.person_id IN (");
            append_placeholders(&mut sql, person_ids.len());
            sql.push_str(") GROUP BY f.asset_id");
            if query.person_match_all {
                sql.push_str(" HAVING COUNT(DISTINCT pc.person_id) = ?");
            }
            sql.push(')');
            for person_id in &person_ids {
                params.push(Box::new(*person_id));
            }
            if query.person_match_all {
                params.push(Box::new(person_ids.len() as i64));
            }
        }

        // Each group represents one requested person name. A group can contain
        // several IDs when a partial name or alias is ambiguous; matching every
        // group means "佐藤 AND 鈴木" without requiring every person named 佐藤.
        for mut person_id_group in query.person_id_groups {
            person_id_group.sort_unstable();
            person_id_group.dedup();
            if person_id_group.is_empty() {
                continue;
            }
            sql.push_str(" AND id IN (SELECT DISTINCT f.asset_id FROM photo_asset_faces f JOIN photo_person_clusters pc ON pc.cluster_id = COALESCE(f.manual_cluster_id, f.cluster_id) WHERE f.manual_status NOT IN ('not_a_face', 'ignored') AND pc.person_id IN (");
            append_placeholders(&mut sql, person_id_group.len());
            sql.push_str("))");
            for person_id in person_id_group {
                params.push(Box::new(person_id));
            }
        }

        if !query.cluster_ids.is_empty() {
            sql.push_str(" AND id IN (SELECT DISTINCT asset_id FROM photo_asset_faces WHERE manual_status NOT IN ('not_a_face', 'ignored') AND COALESCE(manual_cluster_id, cluster_id) IN (");
            append_placeholders(&mut sql, query.cluster_ids.len());
            sql.push_str("))");
            for cluster_id in query.cluster_ids {
                params.push(Box::new(cluster_id));
            }
        }

        cluster_keys = dedupe_strings(cluster_keys);
        if !cluster_keys.is_empty() {
            sql.push_str(" AND id IN (SELECT DISTINCT f.asset_id FROM photo_asset_faces f JOIN photo_face_clusters c ON c.id = COALESCE(f.manual_cluster_id, f.cluster_id) WHERE f.manual_status NOT IN ('not_a_face', 'ignored') AND c.cluster_key IN (");
            append_placeholders(&mut sql, cluster_keys.len());
            sql.push_str("))");
            for cluster_key in cluster_keys {
                params.push(Box::new(cluster_key));
            }
        }

        // Sort by the effective capture time: captured_at when present and
        // parseable, otherwise modified_at. Sorting the raw string instead
        // would rank every captured asset above every non-captured one and
        // break the timeline's date ordering.
        sql.push_str(
            " ORDER BY COALESCE(captured_at, modified_at, 0) DESC, id DESC LIMIT ? OFFSET ?",
        );
        params.push(Box::new(query.limit.clamp(1, 500)));
        params.push(Box::new(query.offset.max(0)));

        let params_ref = params.iter().map(|p| &**p);
        let mut stmt = conn.prepare(&sql)?;
        let assets = stmt
            .query_map(params_from_iter(params_ref), map_asset)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(assets)
    }

    /// `list_assets_for_index_catalog(uid).filter(visible).count()`, without
    /// materializing a single row: both the per-user index rules and the
    /// visibility check run as SQL predicates.
    ///
    /// The visibility predicate needs an `inodes` row, so assets owned by
    /// another `StorageBackend`'s database land in
    /// [`AssetCatalogCount::foreign`] for the caller to resolve through the
    /// routing `MetadataStore` (see [`AssetVisibilityFilter`]).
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
    ) -> Result<CatalogAggregate<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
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
        let foreign = self.undecidable_catalog_assets(&conn, index_uid, visibility, scope)?;
        Ok(CatalogAggregate { rows, foreign })
    }

    /// `(camera_make, camera_model, asset_count)` over the visible catalog.
    ///
    /// Grouped on the raw columns: normalizing them (collapsing whitespace,
    /// case-folding) is the caller's job, and two raw pairs can normalize to
    /// the same option — so the caller merges, over the handful of distinct
    /// cameras rather than over every asset.
    ///
    /// `idx_media_metadata_camera` does *not* serve this: the group is on the
    /// view, which reaches `media_metadata` through a LEFT JOIN from
    /// `photo_assets`, so SQLite scans the assets and sorts into a temp B-tree
    /// (confirmed with EXPLAIN QUERY PLAN). Driving from `media_metadata`
    /// instead would change which rows are considered — `photo_assets` is the
    /// catalog. The win here is that the rows never leave SQLite.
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
        let foreign = self.undecidable_catalog_assets(&conn, index_uid, visibility, scope)?;
        Ok(CatalogAggregate { rows, foreign })
    }

    /// `(directory path, asset_count)` over the visible catalog, one row per
    /// distinct directory rather than per file. The caller expands each into
    /// its ancestor chain.
    ///
    /// `rtrim(path, replace(path, '/', ''))` keeps the path up to and
    /// including its last `/`: `replace` strips every slash, so no slash is in
    /// the trim set and `rtrim` stops at the last one.
    pub fn group_catalog_directories(
        &self,
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
        scope: &CatalogScope,
    ) -> Result<CatalogAggregate<(String, i64)>, Box<dyn std::error::Error + Send + Sync>> {
        let mut sql = "SELECT rtrim(virtual_path, replace(virtual_path, '/', '')), COUNT(*) \
                       FROM photo_asset_view WHERE 1 = 1"
            .to_string();
        self.group_catalog_text(&mut sql, index_uid, visibility, scope, "1")
    }

    /// Shared tail of the single-text-column groupings above.
    fn group_catalog_text(
        &self,
        sql: &mut String,
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
        scope: &CatalogScope,
        group_by: &str,
    ) -> Result<CatalogAggregate<(String, i64)>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        if let Some(uid) = index_uid {
            append_user_index_filter(sql, &mut params, uid, "");
        }
        append_asset_visibility_filter(sql, &mut params, visibility);
        append_catalog_scope(sql, &mut params, scope);
        sql.push_str(&format!(" GROUP BY {group_by}"));
        let params_ref = params.iter().map(|p| &**p);
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt
            .query_map(params_from_iter(params_ref), |row| {
                Ok((row.get(0)?, row.get(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let foreign = self.undecidable_catalog_assets(&conn, index_uid, visibility, scope)?;
        Ok(CatalogAggregate { rows, foreign })
    }

    /// The catalog assets whose inode row is not in this database, so the SQL
    /// visibility predicate could not judge them. Empty for an unrestricted
    /// filter, which emits no predicate at all.
    fn undecidable_catalog_assets(
        &self,
        conn: &Connection,
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
        scope: &CatalogScope,
    ) -> Result<Vec<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        if visibility.unrestricted {
            return Ok(Vec::new());
        }
        let mut sql = asset_select_sql(&format!("WHERE {}", undecided_by_sql(visibility)));
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        if let Some(uid) = index_uid {
            append_user_index_filter(&mut sql, &mut params, uid, "");
        }
        append_catalog_scope(&mut sql, &mut params, scope);
        let params_ref = params.iter().map(|p| &**p);
        let mut stmt = conn.prepare(&sql)?;
        let foreign = stmt
            .query_map(params_from_iter(params_ref), map_asset)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(foreign)
    }

    /// The photos on another backend that `index_uid`'s index rules and
    /// `scope` let through: the rows the SQL visibility cannot judge, for
    /// the caller to (`api::photos::asset_gate`). Empty for an unrestricted
    /// filter.
    pub fn foreign_catalog_assets(
        &self,
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
        scope: &CatalogScope,
    ) -> Result<Vec<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        self.undecidable_catalog_assets(&conn, index_uid, visibility, scope)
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

    pub fn count_assets_for_index_catalog(
        &self,
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
        scope: &CatalogScope,
    ) -> Result<AssetCatalogCount, Box<dyn std::error::Error + Send + Sync>> {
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

        let foreign = self.undecidable_catalog_assets(&conn, index_uid, visibility, scope)?;
        Ok(AssetCatalogCount { visible, foreign })
    }

}

/// The SQL form of `api::util::check_visible` for one user, so catalog-wide
/// aggregates can filter in the database instead of calling `get_inode()`
/// (3 queries) per row. The API layer builds it, because it owns admin
/// resolution and the `FS_PHYSICAL_STORAGE_ACL_BYPASS` switch.
#[derive(Debug, Clone, Copy)]
pub struct AssetVisibilityFilter {
    /// Every asset is visible (admin): no per-inode predicate is emitted.
    pub unrestricted: bool,
    pub uid: u32,
    /// `FS_PHYSICAL_STORAGE_ACL_BYPASS`: inodes whose UUID is purely numeric
    /// (physical storage) bypass ACLs.
    pub physical_storage_bypass: bool,
}

/// Outcome of a catalog-wide count. `visible` is what SQL decided on its own;
/// `foreign` holds the assets whose inode row is *not* in this database, which
/// only the routing `MetadataStore` can resolve. `foreign` is always empty for
/// an unrestricted filter, because then the count needs no inode at all.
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
pub type CameraGroups = CatalogAggregate<(Option<String>, Option<String>, i64)>;

/// A catalog aggregate, plus the rows SQL could not decide the visibility of.
/// `foreign` holds assets whose inode lives in another backend's database; the
/// caller resolves those through the routing `MetadataStore` and folds them in.
/// It is always empty for an unrestricted filter.
#[derive(Debug, Default)]
pub struct CatalogAggregate<T> {
    pub rows: Vec<T>,
    pub foreign: Vec<PhotoAsset>,
}

#[derive(Debug, Default)]
pub struct AssetCatalogCount {
    pub visible: i64,
    pub foreign: Vec<PhotoAsset>,
}

/// What `last_error` and `derivative_error` keep of a failure: for each
/// stage (`face: ...; clip: ...`), a short class. They held the text of a
/// failed request to the AI node (its address and port), the AI worker's
/// exception and ffmpeg's stderr, and every viewer of the photo read them, a
/// public share's included (security-review-2026-10-07.md SC-65). Messages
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

/// Fixed messages of this server's own, kept as they are.
const PLAIN_FAILURES: &[&str] = &[
    derivative_status::ORIGINAL_NOT_FOUND,
    "AI processing is disabled",
    "Photo Explorer is disabled",
    "photo video analysis is disabled",
    "no video stream",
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

/// SQL twin of `api::util::check_visible`, for photo assets only.
///
/// Photo assets are always files, so `check_visible`'s directory-only ghost
/// traversal branch (`inode_visibility`) cannot apply and is not emitted.
pub(super) fn append_asset_visibility_filter(
    sql: &mut String,
    params: &mut Vec<Box<dyn ToSql>>,
    visibility: AssetVisibilityFilter,
) {
    if visibility.unrestricted {
        return;
    }
    sql.push_str(" AND ");
    push_asset_visibility_predicate(sql, params, visibility);
}

/// [`append_asset_visibility_filter`], letting through the photos on another
/// backend named in `visible_foreign` (which it would drop: there is no
/// inode row here to judge them by).
pub(super) fn append_asset_visibility_admitting(
    sql: &mut String,
    params: &mut Vec<Box<dyn ToSql>>,
    visibility: AssetVisibilityFilter,
    visible_foreign: &[i64],
) {
    if visibility.unrestricted {
        return;
    }
    if visible_foreign.is_empty() {
        append_asset_visibility_filter(sql, params, visibility);
        return;
    }
    sql.push_str(" AND (");
    push_asset_visibility_predicate(sql, params, visibility);
    sql.push_str(
        " OR (NOT EXISTS (SELECT 1 FROM inodes i WHERE i.ino = photo_asset_view.ino)
              AND photo_asset_view.ino IN (SELECT value FROM json_each(?))))",
    );
    params.push(Box::new(
        serde_json::to_string(visible_foreign).unwrap_or_else(|_| "[]".to_string()),
    ));
}

/// The conditions of a gate on `photo_asset_view`, as ` AND ...` terms:
/// the user's index rules, the visibility predicate (letting the photos on
/// another backend that the gate admits through) and the scope.
pub(super) fn append_gate_conditions(
    sql: &mut String,
    params: &mut Vec<Box<dyn ToSql>>,
    gate: &super::AssetGate,
) {
    if let Some(uid) = gate.index_uid {
        append_user_index_filter(sql, params, uid, "");
    }
    append_asset_visibility_admitting(sql, params, gate.visibility, &gate.visible_foreign);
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
    append_asset_visibility_admitting(sql, params, gate.visibility, &gate.visible_foreign);
    append_catalog_scope(sql, params, &gate.scope);
    sql.push(')');
}

/// The visibility predicate on `photo_asset_view`. A photo whose inode is not
/// in this database (a second backend: its ino is a global number) is judged
/// by the owner its row recorded, which is what `check_visible` lets through
/// for an owner whatever the mode. The photos of others on another backend
/// are left to the caller ([`undecided_by_sql`]).
fn push_asset_visibility_predicate(
    sql: &mut String,
    params: &mut Vec<Box<dyn ToSql>>,
    visibility: AssetVisibilityFilter,
) {
    sql.push('(');
    push_file_visibility_predicate(sql, params, visibility, "i.ino = photo_asset_view.ino");
    sql.push_str(
        " OR (NOT EXISTS (SELECT 1 FROM inodes i WHERE i.ino = photo_asset_view.ino)
              AND EXISTS (SELECT 1 FROM photo_assets own
                          WHERE own.ino = photo_asset_view.ino AND own.owner_uid = ?)))",
    );
    params.push(Box::new(visibility.uid as i64));
}

/// Photos by `(ino, file uuid)`.
pub type AssetRefs = Vec<(i64, String)>;

/// The photos [`push_asset_visibility_predicate`] cannot judge and the
/// caller has to ask the routing metadata about: those whose inode is not in
/// this database and that are not the caller's own. A condition with no
/// placeholder (the uid is a number), so it fits where a caller builds its
/// parameters in another order (SD-29).
pub(super) fn undecided_by_sql(visibility: AssetVisibilityFilter) -> String {
    format!(
        "(NOT EXISTS (SELECT 1 FROM inodes i WHERE i.ino = photo_asset_view.ino)
          AND NOT EXISTS (SELECT 1 FROM photo_assets own
                          WHERE own.ino = photo_asset_view.ino AND own.owner_uid = {}))",
        visibility.uid
    )
}

/// [`append_asset_visibility_filter`] for a table other than
/// `photo_asset_view`: `inode_match` picks the file's row of `inodes` (as
/// `i`). Rows whose inode is not in this database are dropped. Searches
/// that counted their offset and limit over every user's rows and filtered
/// afterwards told how many of others' files matched
/// (security-review-2026-10-07.md SC-9).
pub(crate) fn append_file_visibility_filter(
    sql: &mut String,
    params: &mut Vec<Box<dyn ToSql>>,
    visibility: AssetVisibilityFilter,
    inode_match: &str,
) {
    if visibility.unrestricted {
        return;
    }
    sql.push_str(" AND ");
    push_file_visibility_predicate(sql, params, visibility, inode_match);
}

fn push_file_visibility_predicate(
    sql: &mut String,
    params: &mut Vec<Box<dyn ToSql>>,
    visibility: AssetVisibilityFilter,
    inode_match: &str,
) {
    // `api::util::is_physical_storage`: a non-empty, purely numeric UUID.
    let bypass = if visibility.physical_storage_bypass {
        " OR (i.blob_id IS NOT NULL AND i.blob_id <> '' AND NOT i.blob_id GLOB '*[^0-9]*')"
    } else {
        ""
    };
    sql.push_str(&format!(
        r#"
        EXISTS (
            SELECT 1
            FROM inodes i
            WHERE {inode_match}
              AND (
                i.uid = ?
                OR EXISTS (
                    SELECT 1 FROM acls ac
                    WHERE ac.ino = i.ino
                      AND ac.principal IN (?, '*')
                      AND ac.permission = 'read'
                )
                {bypass}
              )
        )
        "#
    ));
    params.push(Box::new(visibility.uid as i64));
    params.push(Box::new(visibility.uid.to_string()));
}

/// The rows whose photo `filter.uid` may *not* write, of those in this
/// database: the SQL side of `api::photos::asset_writable_by` (the owner,
/// ACL Write for the uid or `*`, the physical-storage bypass), negated. A
/// photo whose inode is on another backend is left out (no row to judge);
/// the caller asks about those itself. Emits nothing for an unrestricted
/// filter, which may write everything: callers check that first.
pub(super) fn append_asset_unwritable_filter(
    sql: &mut String,
    params: &mut Vec<Box<dyn ToSql>>,
    filter: AssetVisibilityFilter,
) {
    let bypass = if filter.physical_storage_bypass {
        " OR (i.blob_id IS NOT NULL AND i.blob_id <> '' AND NOT i.blob_id GLOB '*[^0-9]*')"
    } else {
        ""
    };
    sql.push_str(&format!(
        r#"
        AND EXISTS (SELECT 1 FROM inodes i WHERE i.ino = photo_asset_view.ino)
        AND NOT EXISTS (
            SELECT 1
            FROM inodes i
            WHERE i.ino = photo_asset_view.ino
              AND (
                i.uid = ?
                OR EXISTS (
                    SELECT 1 FROM acls ac
                    WHERE ac.ino = i.ino
                      AND ac.principal IN (?, '*')
                      AND ac.permission = 'write'
                )
                {bypass}
              )
        )
        "#
    ));
    params.push(Box::new(filter.uid as i64));
    params.push(Box::new(filter.uid.to_string()));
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
    "has_faces",
    "face_count",
    "photo_index_status",
    "last_indexed_at",
    "last_error",
    "derivative_status",
    "derivative_error",
    "derivative_updated_at",
];


/// The detector's faces for `asset_id` replace the ones on record; the
/// manual work on the old ones (moves, confirmations, not-a-face) is carried
/// over to the new ones, and every cluster that lost or gained a face is
/// recounted. Only called when face detection actually ran (PA-24).
/// `prematch` is [`prematch_face_clusters`] of the same `faces`.
fn replace_asset_faces(
    tx: &rusqlite::Transaction<'_>,
    asset_id: i64,
    faces: &[PhotoIndexFaceInput],
    prematch: Option<&FaceClusterPrematch>,
    now: i64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let old_cluster_ids = distinct_effective_cluster_ids(tx, asset_id)?;
    let manual_faces = load_manual_faces(tx, asset_id)?;
    let continued = match_manual_faces(&manual_faces, faces);
    tx.execute(
        "DELETE FROM photo_asset_faces WHERE asset_id = ?1",
        params![asset_id],
    )?;

    let mut affected_cluster_ids = old_cluster_ids;
    for (index, face) in faces.iter().enumerate() {
        let embedding_blob = face.embedding.as_ref().map(|v| f32_vec_to_blob(v));
        let cluster_id = if let Some(blob) = embedding_blob.as_ref() {
            let cluster_id = find_or_create_face_cluster(
                tx,
                face.embedding_model.as_deref(),
                blob,
                asset_id,
                now,
                prematch.and_then(|prematch| prematch.for_face(index)),
            )?;
            if !affected_cluster_ids.contains(&cluster_id) {
                affected_cluster_ids.push(cluster_id);
            }
            Some(cluster_id)
        } else {
            None
        };
        let detector_face_id = clean_string_ref(face.detector_face_id.as_deref());
        let manual_override = continued[index].map(|old| &manual_faces[old]);
        let manual_cluster_id = manual_override.and_then(|manual| manual.manual_cluster_id);
        let manual_status = manual_override
            .map(|manual| manual.manual_status.as_str())
            .unwrap_or("none");
        if let Some(cluster_id) = manual_cluster_id {
            if !affected_cluster_ids.contains(&cluster_id) {
                affected_cluster_ids.push(cluster_id);
            }
        }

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

    for cluster_id in affected_cluster_ids {
        recalculate_face_cluster(tx, cluster_id, now)?;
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
        has_faces: row.get::<_, i64>(28)? != 0,
        face_count: row.get(29)?,
        photo_index_status: row.get(30)?,
        last_indexed_at: row.get(31)?,
        // Rows written before SC-65 hold the text itself.
        last_error: row.get::<_, Option<String>>(32)?.as_deref().map(stored_failure),
        derivative_status: row.get(33)?,
        derivative_error: row.get::<_, Option<String>>(34)?.as_deref().map(stored_failure),
        derivative_updated_at: row.get(35)?,
    })
}
