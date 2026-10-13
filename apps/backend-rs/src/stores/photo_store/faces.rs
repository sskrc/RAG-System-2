//! Face rows and clusters, and the manual corrections that reshape them.
//!
//! Split out of the former single stores/photo_store.rs (5,401 lines).

use super::*;

impl PhotoStore {
    pub fn list_asset_faces(
        &self,
        asset_id: i64,
    ) -> Result<Vec<PhotoAssetFace>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            asset_face_select_sql(
                "WHERE f.asset_id = ?1 ORDER BY COALESCE(f.frame_ms, 0), f.id ASC",
            )
            .as_str(),
        )?;
        let faces = stmt
            .query_map(params![asset_id], map_asset_face)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(faces)
    }

    /// The faces of every photo in `asset_ids`, in one statement, grouped
    /// by photo and in [`Self::list_asset_faces`]' order within each. A
    /// share's person list used to ask once per photo of the share
    /// (security-review-2026-10-07.md SC-10).
    pub fn list_faces_for_assets(
        &self,
        asset_ids: &[i64],
    ) -> Result<HashMap<i64, Vec<PhotoAssetFace>>, Box<dyn std::error::Error + Send + Sync>> {
        let mut faces: HashMap<i64, Vec<PhotoAssetFace>> = HashMap::new();
        if asset_ids.is_empty() {
            return Ok(faces);
        }
        let conn = self.reader();
        let mut stmt = conn.prepare(
            asset_face_select_sql(
                "WHERE f.asset_id IN (SELECT value FROM json_each(?1)) \
                 ORDER BY f.asset_id, COALESCE(f.frame_ms, 0), f.id ASC",
            )
            .as_str(),
        )?;
        let ids = serde_json::to_string(asset_ids)?;
        for face in stmt.query_map(params![ids], map_asset_face)? {
            let face = face?;
            faces.entry(face.asset_id).or_default().push(face);
        }
        Ok(faces)
    }

    /// The faces of `cluster_id` on photos `gate` lets through, one page of
    /// them. The page is cut in SQL from those, so its offsets count no one
    /// else's: cut over every face and filtered afterwards, an empty page at
    /// `limit=1` was a count of the faces the caller may not see (SD-24).
    pub fn list_faces_for_cluster(
        &self,
        cluster_id: i64,
        gate: &AssetGate,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<PhotoAssetFace>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut params: Vec<Box<dyn ToSql>> = vec![Box::new(cluster_id)];
        let mut tail = r#"
            WHERE COALESCE(f.manual_cluster_id, f.cluster_id) = ?
              AND f.manual_status NOT IN ('not_a_face', 'ignored')
              AND f.asset_id IN "#
            .to_string();
        push_gated_asset_ids(&mut tail, &mut params, gate);
        tail.push_str(
            "
            ORDER BY COALESCE(f.frame_ms, 0), f.updated_at DESC, f.id ASC
            LIMIT ? OFFSET ?",
        );
        params.push(Box::new(limit.clamp(1, 1000)));
        params.push(Box::new(offset.max(0)));
        let mut stmt = conn.prepare(asset_face_select_sql(&tail).as_str())?;
        let faces = stmt
            .query_map(params_from_iter(params.iter().map(|p| &**p)), map_asset_face)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(faces)
    }

    pub fn get_face(
        &self,
        face_id: i64,
    ) -> Result<Option<PhotoAssetFace>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let face = conn
            .query_row(
                asset_face_select_sql("WHERE f.id = ?1").as_str(),
                params![face_id],
                map_asset_face,
            )
            .optional()?;
        Ok(face)
    }

    /// The shown (not hidden) clusters with a face on a photo `gate` lets
    /// through, busiest first: a page cut in SQL from the visible ones only,
    /// so its offsets count nothing the caller cannot see. The listing used
    /// to cut every cluster and filter the page afterwards (SR-21).
    pub fn list_visible_face_clusters(
        &self,
        limit: i64,
        offset: i64,
        gate: &AssetGate,
    ) -> Result<Vec<PhotoFaceCluster>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut tail = "WHERE c.status != 'hidden' AND EXISTS (
                SELECT 1 FROM photo_asset_faces f
                WHERE COALESCE(f.manual_cluster_id, f.cluster_id) = c.id
                  AND f.manual_status NOT IN ('not_a_face', 'ignored')
                  AND f.asset_id IN "
            .to_string();
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        push_gated_asset_ids(&mut tail, &mut params, gate);
        tail.push_str(") ORDER BY c.face_count DESC, c.updated_at DESC LIMIT ? OFFSET ?");
        params.push(Box::new(limit.clamp(1, FACE_CLUSTERS_PAGE_MAX)));
        params.push(Box::new(offset.max(0)));
        let mut stmt = conn.prepare(face_cluster_select_sql(&tail).as_str())?;
        let clusters = stmt
            .query_map(params_from_iter(params.iter().map(|p| &**p)), map_face_cluster)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(clusters)
    }

    pub fn get_face_cluster(
        &self,
        cluster_id: i64,
    ) -> Result<Option<PhotoFaceCluster>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let cluster = conn
            .query_row(
                face_cluster_select_sql("WHERE c.id = ?1").as_str(),
                params![cluster_id],
                map_face_cluster,
            )
            .optional()?;
        Ok(cluster)
    }

    pub fn set_face_manual_status(
        &self,
        face_id: i64,
        status: &str,
        uid: u32,
        note: Option<String>,
    ) -> Result<Option<PhotoAssetFace>, Box<dyn std::error::Error + Send + Sync>> {
        let normalized_status = match status {
            "ignored" | "not_a_face" | "confirmed" => status,
            _ => return Err("invalid face manual status".into()),
        };
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let Some((asset_id, from_cluster_id)) = load_face_cluster_context(&tx, face_id)? else {
            return Ok(None);
        };
        let now = unix_now();
        let manual_cluster_id = if normalized_status == "confirmed" {
            from_cluster_id
        } else {
            None
        };
        tx.execute(
            r#"
            UPDATE photo_asset_faces
            SET manual_cluster_id = ?1,
                manual_status = ?2,
                updated_at = ?3
            WHERE id = ?4
            "#,
            params![manual_cluster_id, normalized_status, now, face_id],
        )?;
        record_face_correction(
            &tx,
            face_id,
            from_cluster_id,
            manual_cluster_id,
            normalized_status,
            uid,
            note.as_deref(),
            now,
        )?;
        if let Some(cluster_id) = from_cluster_id {
            recalculate_face_cluster(&tx, cluster_id, now)?;
        }
        if let Some(cluster_id) = manual_cluster_id {
            recalculate_face_cluster(&tx, cluster_id, now)?;
        }
        tx.commit()?;
        drop(conn);
        self.list_asset_faces(asset_id)
            .map(|faces| faces.into_iter().find(|face| face.id == face_id))
    }

    pub fn move_face_to_cluster(
        &self,
        face_id: i64,
        target_cluster_id: Option<i64>,
        uid: u32,
        note: Option<String>,
    ) -> Result<Option<PhotoAssetFace>, Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let Some((asset_id, from_cluster_id, embedding_model, embedding_blob)) =
            load_face_move_context(&tx, face_id)?
        else {
            return Ok(None);
        };
        let now = unix_now();
        let to_cluster_id = match target_cluster_id {
            Some(cluster_id) => {
                ensure_cluster_exists(&tx, cluster_id)?;
                cluster_id
            }
            None => create_face_cluster(
                &tx,
                embedding_model.as_deref(),
                embedding_blob.as_deref().unwrap_or(&[]),
                asset_id,
                now,
            )?,
        };
        tx.execute(
            r#"
            UPDATE photo_asset_faces
            SET manual_cluster_id = ?1,
                manual_status = 'moved',
                updated_at = ?2
            WHERE id = ?3
            "#,
            params![to_cluster_id, now, face_id],
        )?;
        record_face_correction(
            &tx,
            face_id,
            from_cluster_id,
            Some(to_cluster_id),
            "move",
            uid,
            note.as_deref(),
            now,
        )?;
        if let Some(cluster_id) = from_cluster_id {
            recalculate_face_cluster(&tx, cluster_id, now)?;
        }
        recalculate_face_cluster(&tx, to_cluster_id, now)?;
        tx.commit()?;
        drop(conn);
        self.list_asset_faces(asset_id)
            .map(|faces| faces.into_iter().find(|face| face.id == face_id))
    }

    pub fn merge_clusters(
        &self,
        target_cluster_id: i64,
        source_cluster_ids: Vec<i64>,
        uid: u32,
        note: Option<String>,
    ) -> Result<Option<PhotoFaceCluster>, Box<dyn std::error::Error + Send + Sync>> {
        let mut source_cluster_ids = source_cluster_ids
            .into_iter()
            .filter(|id| *id != target_cluster_id)
            .collect::<Vec<_>>();
        source_cluster_ids.sort_unstable();
        source_cluster_ids.dedup();
        if source_cluster_ids.is_empty() {
            return self.get_face_cluster(target_cluster_id);
        }

        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        ensure_cluster_exists(&tx, target_cluster_id)?;
        let now = unix_now();
        for source_id in &source_cluster_ids {
            ensure_cluster_exists(&tx, *source_id)?;
            let mut stmt = tx.prepare(
                r#"
                SELECT id
                FROM photo_asset_faces
                WHERE COALESCE(manual_cluster_id, cluster_id) = ?1
                  AND manual_status NOT IN ('not_a_face', 'ignored')
                "#,
            )?;
            let face_ids = stmt
                .query_map(params![source_id], |row| row.get::<_, i64>(0))?
                .collect::<Result<Vec<_>, _>>()?;
            drop(stmt);
            for face_id in face_ids {
                tx.execute(
                    "UPDATE photo_asset_faces SET manual_cluster_id = ?1, manual_status = 'moved', updated_at = ?2 WHERE id = ?3",
                    params![target_cluster_id, now, face_id],
                )?;
                record_face_correction(
                    &tx,
                    face_id,
                    Some(*source_id),
                    Some(target_cluster_id),
                    "merge",
                    uid,
                    note.as_deref(),
                    now,
                )?;
            }
            tx.execute(
                r#"
                INSERT OR IGNORE INTO photo_person_clusters (person_id, cluster_id, relation, created_at)
                SELECT person_id, ?1, relation, ?2 FROM photo_person_clusters WHERE cluster_id = ?3
                "#,
                params![target_cluster_id, now, source_id],
            )?;
            tx.execute(
                "DELETE FROM photo_person_clusters WHERE cluster_id = ?1",
                params![source_id],
            )?;
            tx.execute(
                "UPDATE photo_face_clusters SET status = 'hidden', updated_at = ?1 WHERE id = ?2",
                params![now, source_id],
            )?;
            recalculate_face_cluster(&tx, *source_id, now)?;
        }
        recalculate_face_cluster(&tx, target_cluster_id, now)?;
        tx.commit()?;
        drop(conn);
        self.get_face_cluster(target_cluster_id)
    }

    pub fn split_faces(
        &self,
        face_ids: Vec<i64>,
        uid: u32,
        note: Option<String>,
    ) -> Result<Option<PhotoFaceCluster>, Box<dyn std::error::Error + Send + Sync>> {
        let mut face_ids = face_ids;
        face_ids.sort_unstable();
        face_ids.dedup();
        if face_ids.is_empty() {
            return Ok(None);
        }
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let Some((asset_id, first_cluster_id, embedding_model, embedding_blob)) =
            load_face_move_context(&tx, face_ids[0])?
        else {
            return Ok(None);
        };
        let now = unix_now();
        let new_cluster_id = create_face_cluster(
            &tx,
            embedding_model.as_deref(),
            embedding_blob.as_deref().unwrap_or(&[]),
            asset_id,
            now,
        )?;
        let mut affected = HashSet::new();
        if let Some(cluster_id) = first_cluster_id {
            affected.insert(cluster_id);
        }
        for face_id in &face_ids {
            if let Some((_, from_cluster_id)) = load_face_cluster_context(&tx, *face_id)? {
                if let Some(cluster_id) = from_cluster_id {
                    affected.insert(cluster_id);
                }
                tx.execute(
                    "UPDATE photo_asset_faces SET manual_cluster_id = ?1, manual_status = 'moved', updated_at = ?2 WHERE id = ?3",
                    params![new_cluster_id, now, face_id],
                )?;
                record_face_correction(
                    &tx,
                    *face_id,
                    from_cluster_id,
                    Some(new_cluster_id),
                    "split",
                    uid,
                    note.as_deref(),
                    now,
                )?;
            }
        }
        for cluster_id in affected {
            recalculate_face_cluster(&tx, cluster_id, now)?;
        }
        recalculate_face_cluster(&tx, new_cluster_id, now)?;
        tx.commit()?;
        drop(conn);
        self.get_face_cluster(new_cluster_id)
    }
}

pub(super) fn extract_face_keys(query: &str) -> Vec<String> {
    query
        .split(|ch: char| {
            ch.is_whitespace() || matches!(ch, ',' | ';' | '"' | '\'' | '(' | ')' | '[' | ']')
        })
        .filter_map(|part| {
            let value = part
                .strip_prefix("face=")
                .or_else(|| part.strip_prefix("{face="))
                .unwrap_or(part)
                .trim_matches(|ch| matches!(ch, '{' | '}' | '"' | '\''));
            if value.starts_with("face_") {
                Some(value.to_string())
            } else {
                None
            }
        })
        .collect()
}

pub(super) fn face_cluster_select_sql(tail: &str) -> String {
    format!(
        r#"
        SELECT
            c.id,
            c.cluster_key,
            c.representative_asset_id,
            c.representative_face_id,
            c.embedding_model,
            c.face_count,
            (
                SELECT COUNT(DISTINCT f.asset_id)
                FROM photo_asset_faces f
                WHERE COALESCE(f.manual_cluster_id, f.cluster_id) = c.id
                  AND f.manual_status NOT IN ('not_a_face', 'ignored')
            ) AS asset_count,
            c.status,
            (
                SELECT pc.person_id
                FROM photo_person_clusters pc
                WHERE pc.cluster_id = c.id
                ORDER BY CASE pc.relation WHEN 'primary' THEN 0 ELSE 1 END
                LIMIT 1
            ) AS person_id,
            (
                SELECT p.display_name
                FROM photo_person_clusters pc
                JOIN photo_people p ON p.id = pc.person_id
                WHERE pc.cluster_id = c.id
                ORDER BY CASE pc.relation WHEN 'primary' THEN 0 ELSE 1 END
                LIMIT 1
            ) AS person_name,
            c.created_at,
            c.updated_at
        FROM photo_face_clusters c
        {tail}
        "#
    )
}

pub(super) fn map_face_cluster(row: &rusqlite::Row<'_>) -> rusqlite::Result<PhotoFaceCluster> {
    Ok(PhotoFaceCluster {
        id: row.get(0)?,
        cluster_key: row.get(1)?,
        representative_asset_id: row.get(2)?,
        representative_face_id: row.get(3)?,
        embedding_model: row.get(4)?,
        face_count: row.get(5)?,
        asset_count: row.get(6)?,
        status: row.get(7)?,
        person_id: row.get(8)?,
        person_name: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

pub(super) fn asset_face_select_sql(tail: &str) -> String {
    format!(
        r#"
        SELECT
            f.id,
            f.asset_id,
            f.frame_ms,
            f.cluster_id,
            c.cluster_key,
            COALESCE(f.manual_cluster_id, f.cluster_id) AS effective_cluster_id,
            ec.cluster_key AS effective_cluster_key,
            (
                SELECT pc.person_id
                FROM photo_person_clusters pc
                WHERE pc.cluster_id = COALESCE(f.manual_cluster_id, f.cluster_id)
                ORDER BY CASE pc.relation WHEN 'primary' THEN 0 ELSE 1 END
                LIMIT 1
            ) AS person_id,
            (
                SELECT p.display_name
                FROM photo_person_clusters pc
                JOIN photo_people p ON p.id = pc.person_id
                WHERE pc.cluster_id = COALESCE(f.manual_cluster_id, f.cluster_id)
                ORDER BY CASE pc.relation WHEN 'primary' THEN 0 ELSE 1 END
                LIMIT 1
            ) AS person_name,
            EXISTS(
                SELECT 1
                FROM photo_person_clusters pc
                JOIN photo_unnamed_people unnamed ON unnamed.person_id = pc.person_id
                WHERE pc.cluster_id = COALESCE(f.manual_cluster_id, f.cluster_id)
                LIMIT 1
            ) AS person_is_unnamed,
            f.detector_face_id,
            f.bbox_x,
            f.bbox_y,
            f.bbox_w,
            f.bbox_h,
            f.confidence,
            f.embedding_model,
            f.manual_cluster_id,
            f.manual_status,
            f.created_at,
            f.updated_at
        FROM photo_asset_faces f
        LEFT JOIN photo_face_clusters c ON c.id = f.cluster_id
        LEFT JOIN photo_face_clusters ec ON ec.id = COALESCE(f.manual_cluster_id, f.cluster_id)
        {tail}
        "#
    )
}

pub(super) fn map_asset_face(row: &rusqlite::Row<'_>) -> rusqlite::Result<PhotoAssetFace> {
    Ok(PhotoAssetFace {
        id: row.get(0)?,
        asset_id: row.get(1)?,
        frame_ms: row.get(2)?,
        cluster_id: row.get(3)?,
        cluster_key: row.get(4)?,
        effective_cluster_id: row.get(5)?,
        effective_cluster_key: row.get(6)?,
        person_id: row.get(7)?,
        person_name: row.get(8)?,
        person_is_unnamed: row.get(9)?,
        detector_face_id: row.get(10)?,
        bbox_x: row.get(11)?,
        bbox_y: row.get(12)?,
        bbox_w: row.get(13)?,
        bbox_h: row.get(14)?,
        confidence: row.get(15)?,
        embedding_model: row.get(16)?,
        manual_cluster_id: row.get(17)?,
        manual_status: row.get(18)?,
        created_at: row.get(19)?,
        updated_at: row.get(20)?,
    })
}

/// A face on record that carries manual work (a move to a person, a
/// confirmation, not-a-face), with what recognises it after the photo is
/// analysed again.
pub(super) struct ManualFace {
    frame_ms: Option<i64>,
    bbox: [f64; 4],
    embedding: Option<Vec<f32>>,
    pub(super) manual_cluster_id: Option<i64>,
    pub(super) manual_status: String,
}

pub(super) fn load_manual_faces(conn: &Connection, asset_id: i64) -> rusqlite::Result<Vec<ManualFace>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT frame_ms, bbox_x, bbox_y, bbox_w, bbox_h, embedding, manual_cluster_id, manual_status
        FROM photo_asset_faces
        WHERE asset_id = ?1
          AND manual_status != 'none'
        "#,
    )?;
    let faces = stmt
        .query_map(params![asset_id], |row| {
            Ok(ManualFace {
                frame_ms: row.get(0)?,
                bbox: [row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?],
                embedding: row
                    .get::<_, Option<Vec<u8>>>(5)?
                    .and_then(|blob| blob_to_f32_vec(&blob)),
                manual_cluster_id: row.get(6)?,
                manual_status: row.get(7)?,
            })
        })?
        .collect();
    faces
}

/// Least cosine similarity between two face embeddings to call them the
/// same face. The same person re-detected scores well above; two people
/// rarely reach it.
const SAME_FACE_COSINE: f64 = 0.6;
/// Least box overlap (IoU) when a detection has no embedding to compare.
const SAME_FACE_IOU: f64 = 0.5;

fn box_iou(a: [f64; 4], b: [f64; 4]) -> f64 {
    let x = (a[0] + a[2]).min(b[0] + b[2]) - a[0].max(b[0]);
    let y = (a[1] + a[3]).min(b[1] + b[3]) - a[1].max(b[1]);
    if x <= 0.0 || y <= 0.0 {
        return 0.0;
    }
    let overlap = x * y;
    let union = a[2] * a[3] + b[2] * b[3] - overlap;
    if union <= 0.0 { 0.0 } else { overlap / union }
}

/// For each new face, the manual face it continues, one to one and best
/// match first: the embeddings when both have one, the boxes otherwise, and
/// only within the same video frame. The detector's `insightface:{ms}:{n}`
/// id is its output order (by score), so after a rotation or an edit the
/// order changes and a person, a confirmation or a not-a-face went to
/// another face (PA-61).
pub(super) fn match_manual_faces(old: &[ManualFace], new: &[PhotoIndexFaceInput]) -> Vec<Option<usize>> {
    let mut pairs = Vec::new();
    for (new_index, face) in new.iter().enumerate() {
        for (old_index, manual) in old.iter().enumerate() {
            if manual.frame_ms != face.frame_ms {
                continue;
            }
            let score = match (&manual.embedding, &face.embedding) {
                (Some(left), Some(right)) => cosine_similarity(left, right)
                    .map(f64::from)
                    .filter(|score| *score >= SAME_FACE_COSINE),
                _ => Some(box_iou(manual.bbox, [face.bbox_x, face.bbox_y, face.bbox_w, face.bbox_h]))
                    .filter(|score| *score >= SAME_FACE_IOU),
            };
            if let Some(score) = score {
                pairs.push((score, new_index, old_index));
            }
        }
    }
    pairs.sort_by(|left, right| right.0.total_cmp(&left.0));
    let mut matched = vec![None; new.len()];
    let mut taken = vec![false; old.len()];
    for (_, new_index, old_index) in pairs {
        if matched[new_index].is_none() && !taken[old_index] {
            matched[new_index] = Some(old_index);
            taken[old_index] = true;
        }
    }
    matched
}

pub(super) fn load_face_cluster_context(
    conn: &Connection,
    face_id: i64,
) -> rusqlite::Result<Option<(i64, Option<i64>)>> {
    conn.query_row(
        r#"
        SELECT asset_id, COALESCE(manual_cluster_id, cluster_id)
        FROM photo_asset_faces
        WHERE id = ?1
        "#,
        params![face_id],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, Option<i64>>(1)?)),
    )
    .optional()
}

/// `(asset_id, cluster_id, embedding_model, embedding)` of one face.
pub(super) type FaceMoveContext = (i64, Option<i64>, Option<String>, Option<Vec<u8>>);

pub(super) fn load_face_move_context(
    conn: &Connection,
    face_id: i64,
) -> rusqlite::Result<Option<FaceMoveContext>> {
    conn.query_row(
        r#"
        SELECT asset_id, COALESCE(manual_cluster_id, cluster_id), embedding_model, embedding
        FROM photo_asset_faces
        WHERE id = ?1
        "#,
        params![face_id],
        |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<Vec<u8>>>(3)?,
            ))
        },
    )
    .optional()
}

pub(super) fn ensure_cluster_exists(conn: &Connection, cluster_id: i64) -> rusqlite::Result<()> {
    let exists = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM photo_face_clusters WHERE id = ?1)",
        params![cluster_id],
        |row| row.get::<_, i64>(0),
    )? != 0;
    if exists {
        Ok(())
    } else {
        Err(rusqlite::Error::QueryReturnedNoRows)
    }
}

pub(super) fn record_face_correction(
    conn: &Connection,
    face_id: i64,
    from_cluster_id: Option<i64>,
    to_cluster_id: Option<i64>,
    action: &str,
    uid: u32,
    note: Option<&str>,
    now: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        r#"
        INSERT INTO photo_face_corrections (
            face_id, from_cluster_id, to_cluster_id, action, created_by, created_at, note
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
        "#,
        params![
            face_id,
            from_cluster_id,
            to_cluster_id,
            action,
            uid as i64,
            now,
            clean_string_ref(note),
        ],
    )?;
    Ok(())
}

pub(super) fn distinct_effective_cluster_ids(conn: &Connection, asset_id: i64) -> rusqlite::Result<Vec<i64>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT DISTINCT COALESCE(manual_cluster_id, cluster_id)
        FROM photo_asset_faces
        WHERE asset_id = ?1 AND COALESCE(manual_cluster_id, cluster_id) IS NOT NULL
        "#,
    )?;
    let cluster_ids = stmt
        .query_map(params![asset_id], |row| row.get::<_, i64>(0))?
        .collect();
    cluster_ids
}

/// The clusters a face of model `?1` on a photo of owner `?2` can join, with
/// an id in `(?3, ?4]`, oldest first: of equal scores the older cluster wins.
const FACE_CLUSTER_CANDIDATES_SQL: &str = r#"
    SELECT id, embedding
    FROM photo_face_clusters
    WHERE status = 'active'
      AND owner_uid = ?2
      AND (
        embedding_model = ?1 OR (embedding_model IS NULL AND ?1 IS NULL)
      )
      AND embedding IS NOT NULL
      AND id > ?3 AND id <= ?4
    ORDER BY id
"#;

fn keep_best(best: &mut Option<(i64, f32)>, cluster_id: i64, score: Option<f32>) {
    if let Some(score) = score {
        if best.is_none_or(|(_, best_score)| score > best_score) {
            *best = Some((cluster_id, score));
        }
    }
}

/// What one photo's faces matched among its owner's clusters, read before
/// the write lock is taken (face-cluster-match-outside-writer-2026-10-13.md).
/// Matching reads and compares every active cluster of the owner; under the
/// shared write connection that held every other metadata write for as long,
/// and grew with the clusters.
///
/// What was read still holds under the lock but for two things, which
/// [`find_or_create_face_cluster`] checks: a cluster made since, and a merge
/// that hid the best one. A cluster's embedding, model and owner are written
/// once when it is made, a hidden cluster never comes back, and no cluster is
/// deleted, so every cluster made after the read has an id above
/// `seen_up_to` (a rowid is one more than the largest when it is taken, and
/// SQLite commits one write at a time).
#[derive(Debug, Clone)]
pub(super) struct FaceClusterPrematch {
    pub(super) owner: Option<i64>,
    pub(super) seen_up_to: i64,
    /// Per face, in the order given: the best `(cluster, score)` among the
    /// clusters up to `seen_up_to`, `None` when none could be compared.
    pub(super) best: Vec<Option<(i64, f32)>>,
}

impl FaceClusterPrematch {
    pub(super) fn for_face(&self, index: usize) -> Option<PriorFaceMatch> {
        self.best.get(index).map(|best| PriorFaceMatch {
            owner: self.owner,
            seen_up_to: self.seen_up_to,
            best: *best,
        })
    }
}

/// One face's share of a [`FaceClusterPrematch`].
#[derive(Debug, Clone, Copy)]
pub(super) struct PriorFaceMatch {
    pub(super) owner: Option<i64>,
    pub(super) seen_up_to: i64,
    pub(super) best: Option<(i64, f32)>,
}

/// Match `faces` of photo `asset_id` against its owner's clusters, on a read
/// connection. Each cluster is read once for all the faces of its model.
pub(super) fn prematch_face_clusters(
    conn: &Connection,
    asset_id: i64,
    faces: &[PhotoIndexFaceInput],
) -> rusqlite::Result<FaceClusterPrematch> {
    // Before the scan: a cluster committed after this has a higher id
    // whether or not the scan sees it.
    let seen_up_to: i64 =
        conn.query_row("SELECT COALESCE(MAX(id), 0) FROM photo_face_clusters", [], |row| row.get(0))?;
    let owner = photo_owner_uid(conn, asset_id)?;
    let mut best = vec![None; faces.len()];
    let Some(owner_uid) = owner else {
        return Ok(FaceClusterPrematch { owner, seen_up_to, best });
    };
    let mut models: Vec<Option<&str>> = Vec::new();
    for face in faces.iter().filter(|face| face.embedding.is_some()) {
        let model = face.embedding_model.as_deref();
        if !models.contains(&model) {
            models.push(model);
        }
    }
    let mut stmt = conn.prepare(FACE_CLUSTER_CANDIDATES_SQL)?;
    for model in models {
        let wanted: Vec<(usize, &[f32])> = faces
            .iter()
            .enumerate()
            .filter(|(_, face)| face.embedding_model.as_deref() == model)
            .filter_map(|(index, face)| face.embedding.as_deref().map(|embedding| (index, embedding)))
            .collect();
        let rows = stmt.query_map(params![model, owner_uid, i64::MIN, seen_up_to], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?))
        })?;
        for row in rows {
            let (cluster_id, cluster_blob) = row?;
            let Some(cluster_embedding) = blob_to_f32_vec(&cluster_blob) else {
                continue;
            };
            for &(index, embedding) in &wanted {
                keep_best(&mut best[index], cluster_id, cosine_similarity(embedding, &cluster_embedding));
            }
        }
    }
    Ok(FaceClusterPrematch { owner, seen_up_to, best })
}

/// The cluster for one face, under the write lock. With `prior` from
/// [`prematch_face_clusters`] only the clusters made since are read; without
/// it, or when it no longer holds, all of the owner's.
pub(super) fn find_or_create_face_cluster(
    conn: &Connection,
    embedding_model: Option<&str>,
    embedding_blob: &[u8],
    representative_asset_id: i64,
    now: i64,
    prior: Option<PriorFaceMatch>,
) -> rusqlite::Result<i64> {
    let Some(embedding) = blob_to_f32_vec(embedding_blob) else {
        return create_face_cluster(
            conn,
            embedding_model,
            embedding_blob,
            representative_asset_id,
            now,
        );
    };

    // Among the photo's owner's clusters only. Matched against everyone's,
    // a face joined another user's cluster, and the name and aliases they
    // gave its person on their private photos showed on this one
    // (security-review-2026-10-07.md SC-20).
    // A photo whose owner is not known matches nothing: `owner_uid IS NULL`
    // would join it to every NULL cluster, which hold other users' photos'
    // faces (SD-25). It starts a cluster of its own, which no later face
    // joins either.
    let Some(owner) = photo_owner_uid(conn, representative_asset_id)? else {
        return create_face_cluster(
            conn,
            embedding_model,
            embedding_blob,
            representative_asset_id,
            now,
        );
    };
    // The prematch stands for the clusters up to its `seen_up_to` while the
    // photo has the owner it matched for and its best is still active.
    let still_holds = match prior {
        Some(prior) if prior.owner == Some(owner) => match prior.best {
            Some((cluster_id, _)) => conn
                .query_row(
                    "SELECT status = 'active' FROM photo_face_clusters WHERE id = ?1",
                    params![cluster_id],
                    |row| row.get::<_, bool>(0),
                )
                .optional()?
                .unwrap_or(false),
            None => true,
        },
        _ => false,
    };
    let (mut best, after) = match prior {
        Some(prior) if still_holds => (prior.best, prior.seen_up_to),
        _ => (None, i64::MIN),
    };
    let mut stmt = conn.prepare(FACE_CLUSTER_CANDIDATES_SQL)?;
    let rows = stmt.query_map(params![embedding_model, owner, after, i64::MAX], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?))
    })?;
    for row in rows {
        let (cluster_id, cluster_blob) = row?;
        let Some(cluster_embedding) = blob_to_f32_vec(&cluster_blob) else {
            continue;
        };
        keep_best(&mut best, cluster_id, cosine_similarity(&embedding, &cluster_embedding));
    }

    if let Some((cluster_id, score)) = best {
        if score >= FACE_CLUSTER_COSINE_THRESHOLD {
            return Ok(cluster_id);
        }
    }

    create_face_cluster(
        conn,
        embedding_model,
        embedding_blob,
        representative_asset_id,
        now,
    )
}

pub(super) fn create_face_cluster(
    conn: &Connection,
    embedding_model: Option<&str>,
    embedding_blob: &[u8],
    representative_asset_id: i64,
    now: i64,
) -> rusqlite::Result<i64> {
    let raw = uuid::Uuid::new_v4().simple().to_string();
    let cluster_key = format!("face_{}", &raw[..12]);
    let owner = photo_owner_uid(conn, representative_asset_id)?;
    conn.execute(
        r#"
        INSERT INTO photo_face_clusters (
            cluster_key, representative_asset_id, embedding_model, embedding,
            face_count, status, created_at, updated_at, owner_uid
        ) VALUES (?1, ?2, ?3, ?4, 0, 'active', ?5, ?5, ?6)
        "#,
        params![
            cluster_key,
            representative_asset_id,
            embedding_model,
            embedding_blob,
            now,
            owner
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

/// The owner of photo `asset_id`'s file, whose clusters its faces go to
/// (SC-20). The inode's uid when this database has the inode; the owner the
/// photo row recorded when it does not, which is every photo once there are
/// two backends and the ino is a global number (SD-25). `None` for a photo
/// whose owner is not known at all.
pub(super) fn photo_owner_uid(conn: &Connection, asset_id: i64) -> rusqlite::Result<Option<i64>> {
    let from_inode: Option<i64> = conn
        .query_row("SELECT uid FROM inodes WHERE ino = ?1", params![asset_id], |row| row.get(0))
        .optional()?;
    if from_inode.is_some() {
        return Ok(from_inode);
    }
    Ok(conn
        .query_row("SELECT owner_uid FROM photo_assets WHERE ino = ?1", params![asset_id], |row| {
            row.get::<_, Option<i64>>(0)
        })
        .optional()?
        .flatten())
}

pub(super) fn recalculate_face_cluster(conn: &Connection, cluster_id: i64, now: i64) -> rusqlite::Result<()> {
    let face_count = conn.query_row(
        r#"
        SELECT COUNT(*)
        FROM photo_asset_faces
        WHERE COALESCE(manual_cluster_id, cluster_id) = ?1
          AND manual_status NOT IN ('not_a_face', 'ignored')
        "#,
        params![cluster_id],
        |row| row.get::<_, i64>(0),
    )?;
    let representative = conn
        .query_row(
            r#"
            SELECT id, asset_id
            FROM photo_asset_faces
            WHERE COALESCE(manual_cluster_id, cluster_id) = ?1
              AND manual_status NOT IN ('not_a_face', 'ignored')
            ORDER BY confidence DESC NULLS LAST, id ASC
            LIMIT 1
            "#,
            params![cluster_id],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()?;
    let (representative_face_id, representative_asset_id) = representative
        .map(|(face_id, asset_id)| (Some(face_id), Some(asset_id)))
        .unwrap_or((None, None));
    conn.execute(
        r#"
        UPDATE photo_face_clusters
        SET face_count = ?1,
            representative_face_id = ?2,
            representative_asset_id = ?3,
            updated_at = ?4
        WHERE id = ?5
        "#,
        params![
            face_count,
            representative_face_id,
            representative_asset_id,
            now,
            cluster_id
        ],
    )?;
    Ok(())
}

pub(super) fn load_asset_cluster_keys(conn: &Connection, asset_id: i64) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT DISTINCT c.cluster_key
        FROM photo_asset_faces f
        JOIN photo_face_clusters c ON c.id = COALESCE(f.manual_cluster_id, f.cluster_id)
        WHERE f.asset_id = ?1
          AND f.manual_status NOT IN ('not_a_face', 'ignored')
        ORDER BY c.cluster_key ASC
        "#,
    )?;
    let cluster_keys = stmt
        .query_map(params![asset_id], |row| row.get::<_, String>(0))?
        .collect();
    cluster_keys
}

/// A face to show for a thumbnail request ([`PhotoStore::representative_face_in_scope`]):
/// `face_id` if SQL found one, and the faces on another backend's photos that
/// SQL could not judge, for the caller to.
#[derive(Debug, Default)]
pub struct ScopedFace {
    pub face_id: Option<i64>,
    pub foreign: Vec<i64>,
}

/// Which of the requested people or face clusters a user can see a photo of.
/// `visible` is decided in SQL (`append_asset_visibility_filter` and the
/// user's index rules); `foreign` holds, for the other ids, the assets whose
/// inode lives on another backend, which only the routing `MetadataStore`
/// can judge (the caller runs `check_visible` on them).
#[derive(Debug, Default)]
pub struct VisibleIds {
    pub visible: HashSet<i64>,
    pub foreign: Vec<(i64, PhotoAsset)>,
}

#[derive(Clone, Copy)]
enum FaceOwner {
    Cluster,
    Person,
}

/// A person's or cluster's faces as one user sees them: on the photos the
/// user can see, inside a scope (a public share's).
#[derive(Debug, Default, Clone, PartialEq)]
pub struct SeenFaces {
    pub assets: i64,
    pub faces: i64,
    /// The stored representative when its photo is among those, else the
    /// first face that is.
    pub representative_face_id: Option<i64>,
    pub representative_asset_id: Option<i64>,
}

/// [`SeenFaces`] for each id SQL could count, and the faces on another
/// backend's photos, `(id, face id, photo)`, for the caller to judge and add.
#[derive(Debug, Default)]
pub struct SeenFaceCounts {
    pub counts: HashMap<i64, SeenFaces>,
    pub foreign: Vec<(i64, i64, PhotoAsset)>,
}

/// The most clusters [`PhotoStore::list_visible_face_clusters`] returns at once.
pub const FACE_CLUSTERS_PAGE_MAX: i64 = 500;

/// Bound on the ids in one statement, well under SQLite's variable limit.
const VISIBLE_IDS_CHUNK: usize = 500;

impl PhotoStore {
    /// A face of the cluster `representative_ref` stands for (its
    /// representative face or photo, as a thumbnail request names it), on a
    /// photo `scope` covers and the user can see; the representative itself
    /// when it qualifies. One query: a public share's request used to list
    /// 500 clusters and then up to 1,000 faces, checking each one's photo
    /// with its own queries (security-review-2026-10-06.md SR-58).
    pub fn representative_face_in_scope(
        &self,
        representative_ref: i64,
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
        scope: &CatalogScope,
    ) -> Result<ScopedFace, Box<dyn std::error::Error + Send + Sync>> {
        // The cluster the old scan found first: the busiest one shown.
        const CLUSTER: &str = "(SELECT id FROM photo_face_clusters
                 WHERE status != 'hidden' AND (representative_face_id = ? OR representative_asset_id = ?)
                 ORDER BY face_count DESC, updated_at DESC LIMIT 1)";
        let conn = self.reader();
        let faces_where = |assets: &str| {
            let mut sql = format!(
                "SELECT f.id
                 FROM photo_asset_faces f
                 JOIN photo_face_clusters c ON c.id = COALESCE(f.manual_cluster_id, f.cluster_id)
                 WHERE c.id = {CLUSTER}
                   AND f.manual_status NOT IN ('not_a_face', 'ignored')
                   AND f.asset_id IN (SELECT id FROM photo_asset_view WHERE {assets}"
            );
            let mut params: Vec<Box<dyn ToSql>> =
                vec![Box::new(representative_ref), Box::new(representative_ref)];
            if let Some(uid) = index_uid {
                append_user_index_filter(&mut sql, &mut params, uid, "");
            }
            (sql, params)
        };

        let (mut sql, mut params) = faces_where("1 = 1");
        append_asset_visibility_filter(&mut sql, &mut params, visibility);
        append_catalog_scope(&mut sql, &mut params, scope);
        sql.push_str(") ORDER BY (f.id = c.representative_face_id) DESC, f.id LIMIT 1");
        let face_id = conn
            .query_row(&sql, params_from_iter(params.iter().map(|p| &**p)), |row| row.get::<_, i64>(0))
            .optional()?;
        if face_id.is_some() || visibility.unrestricted {
            return Ok(ScopedFace { face_id, foreign: Vec::new() });
        }

        let (mut sql, mut params) =
            faces_where(&undecided_by_sql(visibility));
        append_catalog_scope(&mut sql, &mut params, scope);
        sql.push_str(") ORDER BY (f.id = c.representative_face_id) DESC, f.id LIMIT 1000");
        let mut stmt = conn.prepare(&sql)?;
        let foreign = stmt
            .query_map(params_from_iter(params.iter().map(|p| &**p)), |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(ScopedFace { face_id: None, foreign })
    }

    /// The ids in `cluster_ids` with a face on a photo the user can see.
    /// One EXISTS-style query per chunk of ids. It replaced "list the newest
    /// 24 photos of the cluster, then `check_visible` each", which hid a
    /// cluster whose visible photos were all older than 24 others (PA-58).
    pub fn clusters_with_visible_assets(
        &self,
        cluster_ids: &[i64],
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
    ) -> Result<VisibleIds, Box<dyn std::error::Error + Send + Sync>> {
        self.ids_with_visible_assets(FaceOwner::Cluster, cluster_ids, index_uid, visibility)
    }

    /// The ids in `person_ids` with a face on a photo the user can see (a
    /// person with no cluster has no photo, so it is never in the answer).
    pub fn people_with_visible_assets(
        &self,
        person_ids: &[i64],
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
    ) -> Result<VisibleIds, Box<dyn std::error::Error + Send + Sync>> {
        self.ids_with_visible_assets(FaceOwner::Person, person_ids, index_uid, visibility)
    }

    /// Each cluster's faces and photos counted over what the user sees
    /// within `scope`. The lists returned the counts, the representative
    /// and the hidden ids from every user's photos as they were
    /// (security-review-2026-10-06.md SR-63).
    pub fn seen_cluster_faces(
        &self,
        cluster_ids: &[i64],
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
        scope: &CatalogScope,
    ) -> Result<SeenFaceCounts, Box<dyn std::error::Error + Send + Sync>> {
        self.seen_faces(FaceOwner::Cluster, cluster_ids, index_uid, visibility, scope)
    }

    /// [`Self::seen_cluster_faces`] for people, through their clusters (a
    /// photo with two of a person's clusters counts once).
    pub fn seen_person_faces(
        &self,
        person_ids: &[i64],
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
        scope: &CatalogScope,
    ) -> Result<SeenFaceCounts, Box<dyn std::error::Error + Send + Sync>> {
        self.seen_faces(FaceOwner::Person, person_ids, index_uid, visibility, scope)
    }

    fn seen_faces(
        &self,
        owner: FaceOwner,
        ids: &[i64],
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
        scope: &CatalogScope,
    ) -> Result<SeenFaceCounts, Box<dyn std::error::Error + Send + Sync>> {
        let mut ids = ids.to_vec();
        ids.sort_unstable();
        ids.dedup();
        let (id_expr, join) = match owner {
            FaceOwner::Cluster => (
                "COALESCE(f.manual_cluster_id, f.cluster_id)",
                "JOIN photo_face_clusters c ON c.id = COALESCE(f.manual_cluster_id, f.cluster_id)",
            ),
            FaceOwner::Person => (
                "pc.person_id",
                "JOIN photo_person_clusters pc ON pc.cluster_id = COALESCE(f.manual_cluster_id, f.cluster_id)
                 JOIN photo_face_clusters c ON c.id = pc.cluster_id",
            ),
        };
        let conn = self.reader();
        let mut seen = SeenFaceCounts::default();
        for chunk in ids.chunks(VISIBLE_IDS_CHUNK) {
            let from_where = |columns: &str, assets: &str| {
                let mut sql = format!(
                    "SELECT {columns}
                     FROM photo_asset_faces f
                     {join}
                     WHERE f.manual_status NOT IN ('not_a_face', 'ignored') AND {id_expr} IN ("
                );
                append_placeholders(&mut sql, chunk.len());
                sql.push_str(&format!(") AND f.asset_id IN (SELECT id FROM photo_asset_view WHERE {assets}"));
                let mut params: Vec<Box<dyn ToSql>> =
                    chunk.iter().map(|id| Box::new(*id) as Box<dyn ToSql>).collect();
                if let Some(uid) = index_uid {
                    append_user_index_filter(&mut sql, &mut params, uid, "");
                }
                (sql, params)
            };

            let (mut sql, mut params) = from_where(
                &format!(
                    "{id_expr} AS owner_id, COUNT(DISTINCT f.asset_id) AS assets, COUNT(*) AS faces,
                     COALESCE(MIN(CASE WHEN f.id = c.representative_face_id THEN f.id END), MIN(f.id)) AS face_id"
                ),
                "1 = 1",
            );
            append_asset_visibility_filter(&mut sql, &mut params, visibility);
            append_catalog_scope(&mut sql, &mut params, scope);
            sql.push_str(&format!(") GROUP BY {id_expr}"));
            let sql = format!(
                "SELECT g.owner_id, g.assets, g.faces, g.face_id,
                        (SELECT asset_id FROM photo_asset_faces WHERE id = g.face_id)
                 FROM ({sql}) g"
            );
            let mut stmt = conn.prepare(&sql)?;
            for row in stmt.query_map(params_from_iter(params.iter().map(|p| &**p)), |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    SeenFaces {
                        assets: row.get(1)?,
                        faces: row.get(2)?,
                        representative_face_id: row.get(3)?,
                        representative_asset_id: row.get(4)?,
                    },
                ))
            })? {
                let (id, faces) = row?;
                seen.counts.insert(id, faces);
            }

            if visibility.unrestricted {
                continue;
            }
            let columns = format!("{id_expr}, f.id, f.asset_id");
            let (mut sql, mut params) = from_where(&columns, &undecided_by_sql(visibility));
            append_catalog_scope(&mut sql, &mut params, scope);
            sql.push(')');
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt
                .query_map(params_from_iter(params.iter().map(|p| &**p)), |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            drop(stmt);
            for (id, face_id, asset_id) in rows {
                if let Some(asset) = conn
                    .query_row(&asset_select_sql("WHERE id = ?1"), params![asset_id], map_asset)
                    .optional()?
                {
                    seen.foreign.push((id, face_id, asset));
                }
            }
        }
        Ok(seen)
    }

    /// The ids in `cluster_ids` with a face on a photo the user may not
    /// write: the clusters the user may not change. Seeing one photo of a
    /// cluster was enough to rename, merge or empty it, and a cluster
    /// gathers matching faces from every user's photos
    /// (security-review-2026-10-06.md SR-22). In the answer, `visible`
    /// holds these ids and `foreign` the photos on another backend, for the
    /// caller to judge.
    pub fn clusters_with_unwritable_assets(
        &self,
        cluster_ids: &[i64],
        filter: AssetVisibilityFilter,
    ) -> Result<VisibleIds, Box<dyn std::error::Error + Send + Sync>> {
        self.ids_with_unwritable_assets(FaceOwner::Cluster, cluster_ids, filter)
    }

    /// [`Self::clusters_with_unwritable_assets`] for people, through their
    /// clusters.
    pub fn people_with_unwritable_assets(
        &self,
        person_ids: &[i64],
        filter: AssetVisibilityFilter,
    ) -> Result<VisibleIds, Box<dyn std::error::Error + Send + Sync>> {
        self.ids_with_unwritable_assets(FaceOwner::Person, person_ids, filter)
    }

    /// Every face counts, not only the shown ones: a merge moves the faces
    /// marked as not a face along with the rest.
    fn ids_with_unwritable_assets(
        &self,
        owner: FaceOwner,
        ids: &[i64],
        filter: AssetVisibilityFilter,
    ) -> Result<VisibleIds, Box<dyn std::error::Error + Send + Sync>> {
        let mut ids = ids.to_vec();
        ids.sort_unstable();
        ids.dedup();
        let mut found = VisibleIds::default();
        if filter.unrestricted {
            return Ok(found);
        }
        let (id_expr, join) = match owner {
            FaceOwner::Cluster => ("COALESCE(f.manual_cluster_id, f.cluster_id)", ""),
            FaceOwner::Person => (
                "pc.person_id",
                " JOIN photo_person_clusters pc ON pc.cluster_id = COALESCE(f.manual_cluster_id, f.cluster_id)",
            ),
        };
        let conn = self.reader();
        for chunk in ids.chunks(VISIBLE_IDS_CHUNK) {
            let from_where = |columns: &str| {
                let mut sql = format!(
                    "SELECT DISTINCT {columns}
                     FROM photo_asset_faces f
                     JOIN photo_asset_view ON photo_asset_view.id = f.asset_id{join}
                     WHERE {id_expr} IN ("
                );
                append_placeholders(&mut sql, chunk.len());
                sql.push(')');
                let params: Vec<Box<dyn ToSql>> =
                    chunk.iter().map(|id| Box::new(*id) as Box<dyn ToSql>).collect();
                (sql, params)
            };

            let (mut sql, mut params) = from_where(id_expr);
            append_asset_unwritable_filter(&mut sql, &mut params, filter);
            let mut stmt = conn.prepare(&sql)?;
            for id in stmt.query_map(params_from_iter(params.iter().map(|p| &**p)), |row| {
                row.get::<_, i64>(0)
            })? {
                found.visible.insert(id?);
            }

            let columns = format!("{}, {id_expr}", asset_select_columns("photo_asset_view."));
            let (mut sql, params) = from_where(&columns);
            sql.push_str(&format!(" AND {}", undecided_by_sql(filter)));
            let mut stmt = conn.prepare(&sql)?;
            for row in stmt.query_map(params_from_iter(params.iter().map(|p| &**p)), |row| {
                Ok((row.get::<_, i64>(ASSET_SELECT_COLUMNS.len())?, map_asset(row)?))
            })? {
                let (id, asset) = row?;
                if !found.visible.contains(&id) {
                    found.foreign.push((id, asset));
                }
            }
        }
        Ok(found)
    }

    fn ids_with_visible_assets(
        &self,
        owner: FaceOwner,
        ids: &[i64],
        index_uid: Option<u32>,
        visibility: AssetVisibilityFilter,
    ) -> Result<VisibleIds, Box<dyn std::error::Error + Send + Sync>> {
        let mut ids = ids.to_vec();
        ids.sort_unstable();
        ids.dedup();
        let (id_expr, join) = match owner {
            FaceOwner::Cluster => ("COALESCE(f.manual_cluster_id, f.cluster_id)", ""),
            FaceOwner::Person => (
                "pc.person_id",
                " JOIN photo_person_clusters pc ON pc.cluster_id = COALESCE(f.manual_cluster_id, f.cluster_id)",
            ),
        };
        let conn = self.reader();
        let mut found = VisibleIds::default();
        for chunk in ids.chunks(VISIBLE_IDS_CHUNK) {
            let from_where = |columns: &str| {
                let mut sql = format!(
                    "SELECT DISTINCT {columns}
                     FROM photo_asset_faces f
                     JOIN photo_asset_view ON photo_asset_view.id = f.asset_id{join}
                     WHERE f.manual_status NOT IN ('not_a_face', 'ignored') AND {id_expr} IN ("
                );
                append_placeholders(&mut sql, chunk.len());
                sql.push(')');
                let params: Vec<Box<dyn ToSql>> =
                    chunk.iter().map(|id| Box::new(*id) as Box<dyn ToSql>).collect();
                (sql, params)
            };

            let (mut sql, mut params) = from_where(id_expr);
            if let Some(uid) = index_uid {
                append_user_index_filter(&mut sql, &mut params, uid, "photo_asset_view.");
            }
            append_asset_visibility_filter(&mut sql, &mut params, visibility);
            let mut stmt = conn.prepare(&sql)?;
            for id in stmt.query_map(params_from_iter(params.iter().map(|p| &**p)), |row| {
                row.get::<_, i64>(0)
            })? {
                found.visible.insert(id?);
            }

            if visibility.unrestricted {
                continue;
            }
            let columns = format!("{}, {id_expr}", asset_select_columns("photo_asset_view."));
            let (mut sql, mut params) = from_where(&columns);
            sql.push_str(&format!(" AND {}", undecided_by_sql(visibility)));
            if let Some(uid) = index_uid {
                append_user_index_filter(&mut sql, &mut params, uid, "photo_asset_view.");
            }
            let mut stmt = conn.prepare(&sql)?;
            for row in stmt.query_map(params_from_iter(params.iter().map(|p| &**p)), |row| {
                Ok((row.get::<_, i64>(ASSET_SELECT_COLUMNS.len())?, map_asset(row)?))
            })? {
                let (id, asset) = row?;
                if !found.visible.contains(&id) {
                    found.foreign.push((id, asset));
                }
            }
        }
        Ok(found)
    }
}

#[cfg(test)]
mod faces_for_assets_tests {
    use crate::api::test_support::{seed_photo_asset, test_state};

    /// SC-10: one statement gives every photo's faces, the same as asking
    /// photo by photo.
    #[test]
    fn the_faces_of_many_photos_come_back_as_one_photo_at_a_time() {
        let state = test_state();
        for (ino, name) in [(10, "a.jpg"), (11, "b.jpg"), (12, "c.jpg")] {
            seed_photo_asset(&state, ino, name, "image", None);
        }
        state.photo_store.seed_face_for_tests(10, "face_x");
        state.photo_store.seed_face_for_tests(10, "face_y");
        state.photo_store.seed_face_for_tests(12, "face_x");

        let store = &state.photo_store;
        let all = store.list_faces_for_assets(&[10, 11, 12]).unwrap();
        for asset_id in [10, 12] {
            let one = store.list_asset_faces(asset_id).unwrap();
            let ids = |faces: &[crate::stores::photo_store::PhotoAssetFace]| faces.iter().map(|f| f.id).collect::<Vec<_>>();
            assert_eq!(ids(&all[&asset_id]), ids(&one));
        }
        assert_eq!(all[&10].len(), 2);
        assert!(!all.contains_key(&11));
        assert!(store.list_faces_for_assets(&[]).unwrap().is_empty());
    }
}
