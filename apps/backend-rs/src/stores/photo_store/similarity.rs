//! Similarity groups: embedding cosine, perceptual hash, and pending-group upkeep.
//!
//! Split out of the former single stores/photo_store.rs (5,401 lines).

use super::*;

impl PhotoStore {
    pub fn refresh_similarity_for_asset_by_id(
        &self,
        asset_id: i64,
    ) -> Result<Option<i64>, Box<dyn std::error::Error + Send + Sync>> {
        // Looked for and scored on a reader: FUSE and every other store write
        // through the one writer, which is held for the group alone
        // (project-review-fixes-2026-12-26.md).
        let near = find_near_copies(&self.reader(), asset_id)?;
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        delete_pending_similarity_groups_for_asset(&tx, asset_id)?;
        let similarity_group_id = match near {
            Some(near) => group_near_copies(&tx, near, unix_now())?,
            None => None,
        };
        tx.commit()?;
        Ok(similarity_group_id)
    }

    #[cfg(test)]
    /// The newest groups, read-only. The upkeep this used to run on every
    /// pending listing - pruning, then up to 1,000 full-table candidate scans
    /// with the shared writer held - is photo_similarity_worker's now
    /// ([`Self::maintain_similarity_groups`], PA-25).
    pub fn list_similarity_groups(
        &self,
        status: Option<String>,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<PhotoSimilarityGroup>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let status = clean_optional(status);
        let mut sql = format!("{SIMILARITY_GROUP_SELECT} WHERE 1 = 1");
        let mut params_vec: Vec<Box<dyn ToSql>> = Vec::new();
        if let Some(status) = status {
            sql.push_str(" AND status = ?");
            params_vec.push(Box::new(status));
        }
        sql.push_str(" ORDER BY updated_at DESC, score DESC, id DESC LIMIT ? OFFSET ?");
        params_vec.push(Box::new(limit.clamp(1, SIMILARITY_GROUPS_PAGE_MAX)));
        params_vec.push(Box::new(offset.max(0)));
        let params_ref = params_vec.iter().map(|p| &**p);
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params_from_iter(params_ref), map_similarity_group_row)?
            .collect::<Result<Vec<_>, _>>()?;
        let mut groups = Vec::with_capacity(rows.len());
        for mut group in rows {
            group.items = load_similarity_items(&conn, group.id)?;
            // A deleted photo takes its item with it; one left is no group,
            // and the next upkeep removes it.
            if group.items.len() >= 2 {
                groups.push(group);
            }
        }
        Ok(groups)
    }

    /// [`Self::list_similarity_groups`], of the groups with two or more
    /// photos `gate` lets through, cut in SQL from those alone so its
    /// offsets count nothing the caller cannot see (SR-21). The items are
    /// all the group's: the caller still keeps only the ones it may show.
    pub fn list_visible_similarity_groups(
        &self,
        status: Option<String>,
        limit: i64,
        offset: i64,
        gate: &AssetGate,
    ) -> Result<Vec<PhotoSimilarityGroup>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let status = clean_optional(status);
        let mut sql = format!("{SIMILARITY_GROUP_SELECT} WHERE 1 = 1");
        let mut params_vec: Vec<Box<dyn ToSql>> = Vec::new();
        if let Some(status) = status {
            sql.push_str(" AND status = ?");
            params_vec.push(Box::new(status));
        }
        sql.push_str(
            " AND (SELECT COUNT(*) FROM photo_similarity_items it
                   JOIN photo_asset_view a ON a.ino = it.asset_id
                   WHERE it.group_id = photo_similarity_groups.id AND it.asset_id IN ",
        );
        push_gated_asset_ids(&mut sql, &mut params_vec, gate);
        sql.push_str(") >= 2");
        sql.push_str(" ORDER BY updated_at DESC, score DESC, id DESC LIMIT ? OFFSET ?");
        params_vec.push(Box::new(limit.clamp(1, SIMILARITY_GROUPS_PAGE_MAX)));
        params_vec.push(Box::new(offset.max(0)));
        let params_ref = params_vec.iter().map(|p| &**p);
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params_from_iter(params_ref), map_similarity_group_row)?
            .collect::<Result<Vec<_>, _>>()?;
        let mut groups = Vec::with_capacity(rows.len());
        for mut group in rows {
            group.items = load_similarity_items(&conn, group.id)?;
            groups.push(group);
        }
        Ok(groups)
    }

    /// Upkeep of the pending groups, run by photo_similarity_worker: drop
    /// the ones no longer valid, then try to form groups for recently
    /// indexed photos that have none, until `target` are pending. What to
    /// drop and what to group is worked out on readers; the writer (FUSE
    /// writes the same database) is taken for what changes alone, once per
    /// new group. `tried` keeps the photos that formed no group, so a later
    /// run does not look for them again (PA-25).
    pub fn maintain_similarity_groups(
        &self,
        target: usize,
        tried: &mut HashSet<i64>,
    ) -> Result<SimilarityUpkeep, Box<dyn std::error::Error + Send + Sync>> {
        let findings = judge_pending_similarity_groups(&self.reader())?;
        let pruned = if findings.is_empty() {
            0
        } else {
            let mut conn = self.writer();
            let tx = crate::stores::db::begin_write(&mut conn)?;
            let pruned = apply_group_findings(&tx, &findings)?;
            tx.commit()?;
            pruned
        };
        let (pending, candidates) = {
            let conn = self.reader();
            let pending = conn.query_row(
                "SELECT COUNT(*) FROM photo_similarity_groups WHERE status = 'pending'",
                [],
                |row| row.get::<_, i64>(0),
            )? as usize;
            let candidates = if pending >= target {
                Vec::new()
            } else {
                let mut stmt = conn.prepare(
                    r#"
                    SELECT id
                    FROM photo_asset_view
                    WHERE perceptual_hash IS NOT NULL
                      AND COALESCE(captured_at, modified_at) IS NOT NULL
                    ORDER BY COALESCE(last_indexed_at, updated_at, id) DESC
                    LIMIT ?1
                    "#,
                )?;
                let rows = stmt.query_map(
                    params![(target as i64 * 12).clamp(50, 1000)],
                    |row| row.get::<_, i64>(0),
                )?;
                rows.collect::<Result<Vec<_>, _>>()?
            };
            (pending, candidates)
        };
        let mut created = 0usize;
        for asset_id in candidates {
            if pending + created >= target {
                break;
            }
            if tried.contains(&asset_id) {
                continue;
            }
            let near = {
                let conn = self.reader();
                if asset_has_pending_similarity_group(&conn, asset_id)? {
                    continue;
                }
                find_near_copies(&conn, asset_id)?
            };
            // The writer only for a photo that has near copies: most have none.
            let formed = match near {
                None => None,
                Some(near) => {
                    let mut conn = self.writer();
                    let tx = crate::stores::db::begin_write(&mut conn)?;
                    let formed = group_near_copies(&tx, near, unix_now())?;
                    tx.commit()?;
                    formed
                }
            };
            match formed {
                Some(_) => created += 1,
                None => {
                    tried.insert(asset_id);
                }
            }
        }
        Ok(SimilarityUpkeep { pruned, created })
    }

    #[cfg(test)]
    /// One similarity group with its items, from a reader.
    pub fn get_similarity_group(
        &self,
        group_id: i64,
    ) -> Result<Option<PhotoSimilarityGroup>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let group = conn
            .query_row(
                &format!("{SIMILARITY_GROUP_SELECT} WHERE id = ?1"),
                params![group_id],
                map_similarity_group_row,
            )
            .optional()?;
        let Some(mut group) = group else {
            return Ok(None);
        };
        group.items = load_similarity_items(&conn, group.id)?;
        Ok(Some(group))
    }
}

/// The most groups [`PhotoStore::list_similarity_groups`] returns at once.
pub const SIMILARITY_GROUPS_PAGE_MAX: i64 = 200;

/// What one [`PhotoStore::maintain_similarity_groups`] run changed.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct SimilarityUpkeep {
    pub pruned: usize,
    pub created: usize,
}

const SIMILARITY_GROUP_SELECT: &str = "SELECT id, group_key, reason, time_window_seconds,
       representative_asset_id, score, status, created_at, updated_at
FROM photo_similarity_groups";

/// A `SIMILARITY_GROUP_SELECT` row, without its items.
fn map_similarity_group_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<PhotoSimilarityGroup> {
    Ok(PhotoSimilarityGroup {
        id: row.get(0)?,
        group_key: row.get(1)?,
        reason: row.get(2)?,
        time_window_seconds: row.get(3)?,
        representative_asset_id: row.get(4)?,
        score: row.get(5)?,
        status: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        items: Vec::new(),
    })
}

const SIMILARITY_TIME_WINDOW_SECONDS: i64 = 60 * 60;
const SIMILARITY_PHASH_STRICT_DISTANCE_THRESHOLD: u32 = 6;
const SIMILARITY_PHASH_RELAXED_DISTANCE_THRESHOLD: u32 = 16;
const SIMILARITY_LEGACY_HASH_DISTANCE_THRESHOLD: u32 = 1;
const SIMILARITY_ASPECT_RATIO_TOLERANCE: f64 = 0.08;

pub(super) fn load_similarity_items(
    conn: &Connection,
    group_id: i64,
) -> rusqlite::Result<Vec<PhotoSimilarityItem>> {
    let sql = format!(
        r#"
        SELECT {}, i.score, i.rank
        FROM photo_similarity_items i
        JOIN photo_asset_view a ON a.ino = i.asset_id
        WHERE i.group_id = ?1
        ORDER BY COALESCE(i.rank, 0) ASC, i.score DESC
        "#,
        asset_select_columns("a.")
    );
    let mut stmt = conn.prepare(&sql)?;
    let items = stmt
        .query_map(params![group_id], |row| {
            let score_index = ASSET_SELECT_COLUMNS.len();
            Ok(PhotoSimilarityItem {
                asset: map_asset(row)?,
                score: row.get(score_index)?,
                rank: row.get(score_index + 1)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(items)
}

struct SimilarityPruneItem {
    asset_id: i64,
    rank: Option<i64>,
    perceptual_hash: Option<String>,
    image_embedding_model: Option<String>,
    image_embedding: Option<Vec<u8>>,
    width: Option<i64>,
    height: Option<i64>,
}

/// What the upkeep found of the pending groups: the ones to drop, and the
/// ones whose score is not the one on record.
#[derive(Default)]
struct GroupFindings {
    invalid: Vec<i64>,
    scores: Vec<(i64, f64)>,
}

impl GroupFindings {
    fn is_empty(&self) -> bool {
        self.invalid.is_empty() && self.scores.is_empty()
    }
}

/// Judge every pending near-copy group, changing nothing. One group's vectors
/// are held at a time.
fn judge_pending_similarity_groups(conn: &Connection) -> rusqlite::Result<GroupFindings> {
    let mut findings = GroupFindings::default();
    let mut member_sets: Vec<(i64, HashSet<i64>)> = Vec::new();
    let mut judge = |group_id: i64, on_record: Option<f64>, items: Vec<SimilarityPruneItem>| {
        match best_group_score(&items).map(f64::from) {
            Some(score) => {
                if on_record != Some(score) {
                    findings.scores.push((group_id, score));
                }
                member_sets.push((group_id, items.iter().map(|item| item.asset_id).collect()));
            }
            None => findings.invalid.push(group_id),
        }
    };
    let mut stmt = conn.prepare(
        r#"
        SELECT
            g.id,
            g.score,
            i.asset_id,
            i.rank,
            a.perceptual_hash,
            a.image_embedding,
            a.width,
            a.height,
            a.image_embedding_model
        FROM photo_similarity_groups g
        JOIN photo_similarity_items i ON i.group_id = g.id
        JOIN photo_asset_view a ON a.ino = i.asset_id
        WHERE g.status = 'pending'
          AND g.reason = 'near_duplicate'
        ORDER BY g.id ASC, COALESCE(i.rank, 0) ASC
        "#,
    )?;
    let mut rows = stmt.query([])?;
    let mut reading: Option<(i64, Option<f64>, Vec<SimilarityPruneItem>)> = None;
    while let Some(row) = rows.next()? {
        let group_id: i64 = row.get(0)?;
        let item = SimilarityPruneItem {
            asset_id: row.get(2)?,
            rank: row.get(3)?,
            perceptual_hash: row.get(4)?,
            image_embedding: row.get(5)?,
            width: row.get(6)?,
            height: row.get(7)?,
            image_embedding_model: row.get(8)?,
        };
        if let Some((_, _, items)) = reading.as_mut().filter(|(id, _, _)| *id == group_id) {
            items.push(item);
            continue;
        }
        if let Some((id, score, items)) = reading.replace((group_id, row.get(1)?, vec![item])) {
            judge(id, score, items);
        }
    }
    if let Some((id, score, items)) = reading {
        judge(id, score, items);
    }

    let redundant = redundant_groups(member_sets);
    findings.scores.retain(|(group_id, _)| !redundant.contains(group_id));
    findings.invalid.extend(redundant);
    Ok(findings)
}

/// 双方向登録で残った冗長グループ (メンバー集合が他グループの部分集合または同一)。
/// 同一集合は古い方を残す。
///
/// A group that holds all of a set holds its rarest member, so only the kept
/// groups of that one member are compared: every pair of groups was.
fn redundant_groups(mut member_sets: Vec<(i64, HashSet<i64>)>) -> HashSet<i64> {
    member_sets.sort_by(|left, right| {
        right.1.len().cmp(&left.1.len()).then(left.0.cmp(&right.0))
    });
    let mut kept_with: HashMap<i64, Vec<usize>> = HashMap::new();
    let mut redundant = HashSet::new();
    for (index, (group_id, members)) in member_sets.iter().enumerate() {
        let holders = members
            .iter()
            .map(|member| kept_with.get(member).map_or(&[][..], Vec::as_slice))
            .min_by_key(|holders| holders.len())
            .unwrap_or_default();
        if holders.iter().any(|&kept| members.is_subset(&member_sets[kept].1)) {
            redundant.insert(*group_id);
            continue;
        }
        for member in members {
            kept_with.entry(*member).or_default().push(index);
        }
    }
    redundant
}

/// The best score of a group's photos against its base photo; none when no
/// photo of it is a near copy of the base any more.
fn best_group_score(items: &[SimilarityPruneItem]) -> Option<f32> {
    let anchor = items
        .iter()
        .find(|item| item.rank == Some(0))
        .or_else(|| items.iter().min_by_key(|item| item.rank.unwrap_or(i64::MAX)))?;
    let anchor_hash = anchor.perceptual_hash.as_deref()?;
    let anchor_embedding = anchor
        .image_embedding
        .as_ref()
        .and_then(|blob| blob_to_f32_vec(blob));
    let mut best_score: Option<f32> = None;
    for candidate in items {
        if candidate.asset_id == anchor.asset_id {
            continue;
        }
        let Some(candidate_hash) = candidate.perceptual_hash.as_deref() else {
            continue;
        };
        if !aspect_ratio_similar(anchor.width, anchor.height, candidate.width, candidate.height) {
            continue;
        }
        let same_model = anchor.image_embedding_model.is_some()
            && candidate.image_embedding_model == anchor.image_embedding_model;
        let embedding_score = match (&anchor_embedding, candidate.image_embedding.as_ref()) {
            (Some(left), Some(blob)) if same_model => {
                same_picture_score(anchor.image_embedding_model.as_deref(), left, blob)
            }
            _ => None,
        };
        if let Some(score) = perceptual_similarity_score(anchor_hash, candidate_hash, embedding_score) {
            best_score = Some(best_score.map_or(score, |current| current.max(score)));
        }
    }
    best_score
}

/// Write down what [`judge_pending_similarity_groups`] found, of the groups
/// still pending: one a user settled meanwhile is theirs. Returns how many
/// groups it deleted.
fn apply_group_findings(conn: &Connection, findings: &GroupFindings) -> rusqlite::Result<usize> {
    for (group_id, score) in &findings.scores {
        conn.execute(
            "UPDATE photo_similarity_groups SET score = ?1 WHERE id = ?2 AND status = 'pending'",
            params![score, group_id],
        )?;
    }
    let mut deleted = 0;
    for group_id in &findings.invalid {
        deleted += conn.execute(
            "DELETE FROM photo_similarity_groups WHERE id = ?1 AND status = 'pending'",
            params![group_id],
        )?;
    }
    Ok(deleted)
}

pub(super) fn asset_has_pending_similarity_group(conn: &Connection, asset_id: i64) -> rusqlite::Result<bool> {
    let count = conn.query_row(
        r#"
        SELECT COUNT(*)
        FROM photo_similarity_items i
        JOIN photo_similarity_groups g ON g.id = i.group_id
        WHERE i.asset_id = ?1
          AND g.status = 'pending'
        "#,
        params![asset_id],
        |row| row.get::<_, i64>(0),
    )?;
    Ok(count > 0)
}

pub(super) fn f32_vec_to_blob(values: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(values.len() * 4);
    for value in values {
        out.extend_from_slice(&value.to_le_bytes());
    }
    out
}

pub(super) fn blob_to_f32_vec(blob: &[u8]) -> Option<Vec<f32>> {
    if !blob.len().is_multiple_of(4) {
        return None;
    }
    Some(
        blob.as_chunks::<4>().0.iter()
            .map(|chunk| f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]))
            .collect(),
    )
}

/// The cosine of two image vectors of `model`, when it says they are the
/// same picture (the model's `same_picture`, `common::embedding_profile`).
pub(super) fn same_picture_score(model: Option<&str>, left: &[f32], right_blob: &[u8]) -> Option<f32> {
    let same_picture = embedding_profile::image(model.unwrap_or_default()).same_picture;
    blob_to_f32_vec(right_blob)
        .and_then(|right| embedding_profile::cosine(left, &right))
        .filter(|score| *score >= same_picture)
        .map(|score| score as f32)
}

/// A photo and its near copies, best first: what a group would be made of,
/// as a reader saw them.
struct NearCopies {
    asset_id: i64,
    owner: i64,
    phash: String,
    /// At most 20, with their scores.
    copies: Vec<(i64, f32)>,
}

/// The near copies of photo `asset_id`; none when it has none, is not
/// analyzed, or is gone.
fn find_near_copies(conn: &Connection, asset_id: i64) -> rusqlite::Result<Option<NearCopies>> {
    let current = conn
        .query_row(
            r#"
            SELECT
                perceptual_hash,
                image_embedding,
                width,
                height,
                COALESCE(captured_at, modified_at),
                image_embedding_model
            FROM photo_asset_view
            WHERE ino = ?1
            "#,
            params![asset_id],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<Vec<u8>>>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            },
        )
        .optional()?;
    let Some((Some(phash), image_embedding_blob, width, height, Some(anchor_time), embedding_model)) =
        current
    else {
        return Ok(None);
    };
    let image_embedding = image_embedding_blob
        .as_ref()
        .and_then(|blob| blob_to_f32_vec(blob));

    // Among the photos of the base photo's owner only, as the face clusters
    // are (SC-20): a group of photos of two users showed each of them, in
    // the order of its items, that the other has a near copy of theirs, and
    // other people's photos took the 200 places of a busy hour (SD-75). One
    // with no inode has no owner and no group.
    let Some(owner) = super::faces::photo_owner_uid(conn, asset_id)? else {
        return Ok(None);
    };
    let mut candidates = Vec::new();
    add_near_candidates(
        conn,
        asset_id,
        owner,
        anchor_time,
        &phash,
        &image_embedding,
        &embedding_model,
        width,
        height,
        &mut candidates,
    )?;

    if candidates.is_empty() {
        return Ok(None);
    }

    candidates.sort_by(|left, right| right.1.total_cmp(&left.1));
    candidates.truncate(20);
    Ok(Some(NearCopies { asset_id, owner, phash, copies: candidates }))
}

/// Make the group of `near` in the caller's transaction, or answer the one
/// that holds its photos already. The photos were read before the lock: one
/// deleted, or given to another owner, since then is left out.
fn group_near_copies(
    conn: &Connection,
    near: NearCopies,
    now: i64,
) -> rusqlite::Result<Option<i64>> {
    let NearCopies { asset_id, owner, phash, copies } = near;
    if super::faces::photo_owner_uid(conn, asset_id)? != Some(owner) {
        return Ok(None);
    }
    let mut top_candidates = Vec::with_capacity(copies.len());
    for copy in copies {
        if super::faces::photo_owner_uid(conn, copy.0)? == Some(owner) {
            top_candidates.push(copy);
        }
    }
    if top_candidates.is_empty() {
        return Ok(None);
    }
    let mut member_ids: HashSet<i64> = top_candidates.iter().map(|(id, _)| *id).collect();
    member_ids.insert(asset_id);

    // 1↔2 の双方向登録で同一ペアが2グループ表示されるのを防ぐ:
    // 既存 pending グループが新メンバー集合を包含していれば作成をスキップし、
    // 逆に既存側が部分集合なら新グループで置き換える
    let existing_groups = existing_pending_groups(conn, &member_ids)?;
    if let Some((existing_id, _)) = existing_groups
        .iter()
        .find(|(_, members)| member_ids.is_subset(members))
    {
        return Ok(Some(*existing_id));
    }
    for (group_id, members) in &existing_groups {
        if members.is_subset(&member_ids) {
            conn.execute(
                "DELETE FROM photo_similarity_groups WHERE id = ?1",
                params![group_id],
            )?;
        }
    }

    let group_id = write_similarity_group(conn, asset_id, &phash, top_candidates, now)?;
    Ok(Some(group_id))
}

/// The photos of owner `?4` taken between `?2` and `?3`, nearest to `?5`
/// first. When a photo was taken is the view's `COALESCE(captured_at,
/// modified_at)`, which no index holds: each of its cases is a range of
/// `idx_media_metadata_capture` (a photo has its `media_metadata` row, see
/// `upsert_asset`). Asked of the view it read every photo, for each photo
/// (project-review-fixes-2026-12-26.md). The owner is `photo_owner_uid`'s
/// rule: the inode's uid.
pub(super) const NEAR_IN_TIME: &str = "
    WITH near(blob_id, taken) AS (
        SELECT blob_id, captured_at FROM media_metadata
        WHERE captured_at BETWEEN ?2 AND ?3
        UNION ALL
        SELECT blob_id, modified_at FROM media_metadata
        WHERE captured_at IS NULL AND modified_at BETWEEN ?2 AND ?3
        UNION ALL
        SELECT m.blob_id, i.mtime_ns / 1000000000 FROM media_metadata m
        JOIN inodes i ON i.uuid = m.blob_id
        WHERE m.captured_at IS NULL AND m.modified_at IS NULL
          AND i.mtime_ns / 1000000000 BETWEEN ?2 AND ?3
    )
    SELECT a.ino, a.perceptual_hash, a.image_embedding, m.width, m.height, a.image_embedding_model
    FROM near
    CROSS JOIN inodes i ON i.uuid = near.blob_id
    CROSS JOIN photo_assets a ON a.ino = i.ino
    CROSS JOIN media_metadata m ON m.blob_id = near.blob_id
    WHERE a.ino != ?1 AND a.perceptual_hash IS NOT NULL AND i.uid = ?4
    ORDER BY ABS(near.taken - ?5), a.ino LIMIT 200";

/// The base photo's near copies among its owner's photos of the same hour
/// (at most 200, nearest in time first), each with its score.
fn add_near_candidates(
    conn: &Connection,
    asset_id: i64,
    owner: i64,
    anchor_time: i64,
    phash: &str,
    image_embedding: &Option<Vec<f32>>,
    embedding_model: &Option<String>,
    width: Option<i64>,
    height: Option<i64>,
    candidates: &mut Vec<(i64, f32)>,
) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare_cached(NEAR_IN_TIME)?;
    let rows = stmt.query_map(
        params![
            asset_id,
            anchor_time - SIMILARITY_TIME_WINDOW_SECONDS,
            anchor_time + SIMILARITY_TIME_WINDOW_SECONDS,
            owner,
            anchor_time,
        ],
        |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<Vec<u8>>>(2)?,
                row.get::<_, Option<i64>>(3)?,
                row.get::<_, Option<i64>>(4)?,
                row.get::<_, Option<String>>(5)?,
            ))
        },
    )?;
    for row in rows {
        let (
            candidate_id,
            candidate_hash,
            candidate_embedding_blob,
            candidate_width,
            candidate_height,
            candidate_model,
        ) = row?;
        let Some(candidate_hash) = candidate_hash else {
            continue;
        };
        if !aspect_ratio_similar(width, height, candidate_width, candidate_height) {
            continue;
        }
        // Vectors of two models are not comparable: a model change leaves
        // photos analyzed before and after it side by side (AR-73).
        let same_model = embedding_model.is_some() && candidate_model == *embedding_model;
        let embedding_score = match (&image_embedding, candidate_embedding_blob.as_ref()) {
            (Some(left), Some(blob)) if same_model => same_picture_score(embedding_model.as_deref(), left, blob),
            _ => None,
        };
        let score = perceptual_similarity_score(phash, &candidate_hash, embedding_score);
        if let Some(score) = score {
            candidates.push((candidate_id, score));
        }
    }
    Ok(())
}

/// The pending near-copy groups that hold any of `member_ids`, with their
/// members.
fn existing_pending_groups(
    conn: &Connection,
    member_ids: &HashSet<i64>,
) -> rusqlite::Result<HashMap<i64, HashSet<i64>>> {
    let mut existing_groups: HashMap<i64, HashSet<i64>> = HashMap::new();
    {
        let placeholders = vec!["?"; member_ids.len()].join(", ");
        let sql = format!(
            r#"
            SELECT g.id, i.asset_id
            FROM photo_similarity_groups g
            JOIN photo_similarity_items i ON i.group_id = g.id
            WHERE g.status = 'pending'
              AND g.reason = 'near_duplicate'
              AND g.id IN (
                  SELECT DISTINCT group_id
                  FROM photo_similarity_items
                  WHERE asset_id IN ({placeholders})
              )
            "#
        );
        let member_params: Vec<i64> = member_ids.iter().copied().collect();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(member_params.iter()), |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
        })?;
        for row in rows {
            let (group_id, member_id) = row?;
            existing_groups.entry(group_id).or_default().insert(member_id);
        }
    }
    Ok(existing_groups)
}

/// Writes the new group: the base photo first, then the candidates by
/// score. Its id.
fn write_similarity_group(
    conn: &Connection,
    asset_id: i64,
    phash: &str,
    top_candidates: Vec<(i64, f32)>,
    now: i64,
) -> rusqlite::Result<i64> {
    let best_score = top_candidates
        .first()
        .map(|(_, score)| *score as f64)
        .unwrap_or(0.0);
    let hash_prefix = perceptual_hash_key(phash).unwrap_or_else(|| {
        phash
            .chars()
            .filter(|ch| ch.is_ascii_alphanumeric())
            .take(12)
            .collect()
    });
    let group_key = format!("similar_{}_{}", asset_id, hash_prefix);
    conn.execute(
        "DELETE FROM photo_similarity_groups WHERE group_key = ?1",
        params![group_key],
    )?;
    conn.execute(
        r#"
        INSERT INTO photo_similarity_groups (
            group_key, reason, time_window_seconds, representative_asset_id,
            score, status, created_at, updated_at
        ) VALUES (?1, 'near_duplicate', ?2, ?3, ?4, 'pending', ?5, ?5)
        "#,
        params![
            group_key,
            SIMILARITY_TIME_WINDOW_SECONDS,
            asset_id,
            best_score,
            now,
        ],
    )?;
    let group_id = conn.last_insert_rowid();
    conn.execute(
        r#"
        INSERT INTO photo_similarity_items (group_id, asset_id, score, rank, created_at)
        VALUES (?1, ?2, 1.0, 0, ?3)
        "#,
        params![group_id, asset_id, now],
    )?;
    for (rank, (candidate_id, score)) in top_candidates.into_iter().enumerate() {
        conn.execute(
            r#"
            INSERT INTO photo_similarity_items (group_id, asset_id, score, rank, created_at)
            VALUES (?1, ?2, ?3, ?4, ?5)
            "#,
            params![group_id, candidate_id, score as f64, rank as i64 + 1, now],
        )?;
    }
    Ok(group_id)
}

pub(super) fn delete_pending_similarity_groups_for_asset(
    conn: &Connection,
    asset_id: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        r#"
        DELETE FROM photo_similarity_groups
        WHERE status = 'pending'
          AND representative_asset_id = ?1
        "#,
        params![asset_id],
    )?;
    Ok(())
}

pub(super) fn perceptual_similarity_score(
    left_hash: &str,
    right_hash: &str,
    embedding_score: Option<f32>,
) -> Option<f32> {
    let (algorithm, distance) = hamming_perceptual_hash(left_hash, right_hash)?;
    let accepted = match algorithm.as_str() {
        "phash64" => {
            distance <= SIMILARITY_PHASH_STRICT_DISTANCE_THRESHOLD
                || (distance <= SIMILARITY_PHASH_RELAXED_DISTANCE_THRESHOLD
                    && embedding_score.is_some())
        }
        "ahash64" => distance <= SIMILARITY_LEGACY_HASH_DISTANCE_THRESHOLD,
        _ => false,
    };
    if !accepted {
        return None;
    }

    let hash_score = 1.0 - (distance as f32 / 64.0);
    Some(match embedding_score {
        Some(embedding_score) => (hash_score * 0.75 + embedding_score * 0.25).min(1.0),
        None => hash_score,
    })
}

pub(super) fn hamming_perceptual_hash(left: &str, right: &str) -> Option<(String, u32)> {
    let (left_algorithm, left_bits) = parse_perceptual_hash(left)?;
    let (right_algorithm, right_bits) = parse_perceptual_hash(right)?;
    if left_algorithm != right_algorithm {
        return None;
    }
    Some((left_algorithm, (left_bits ^ right_bits).count_ones()))
}

pub(super) fn parse_perceptual_hash(value: &str) -> Option<(String, u64)> {
    let value = value.trim();
    let (algorithm, hex) = if let Some((algorithm, hex)) = value.split_once(':') {
        (algorithm.trim().to_ascii_lowercase(), hex.trim())
    } else {
        ("ahash64".to_string(), value)
    };
    if hex.len() != 16 || !hex.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return None;
    }
    let bits = u64::from_str_radix(hex, 16).ok()?;
    Some((algorithm, bits))
}

pub(super) fn perceptual_hash_key(value: &str) -> Option<String> {
    let (algorithm, bits) = parse_perceptual_hash(value)?;
    Some(format!("{}_{:012x}", algorithm, bits >> 16))
}

pub(super) fn aspect_ratio_similar(
    left_width: Option<i64>,
    left_height: Option<i64>,
    right_width: Option<i64>,
    right_height: Option<i64>,
) -> bool {
    let (Some(left_width), Some(left_height), Some(right_width), Some(right_height)) =
        (left_width, left_height, right_width, right_height)
    else {
        return true;
    };
    if left_width <= 0 || left_height <= 0 || right_width <= 0 || right_height <= 0 {
        return true;
    }
    let left = left_width as f64 / left_height as f64;
    let right = right_width as f64 / right_height as f64;
    ((left - right).abs() / left.max(right)) <= SIMILARITY_ASPECT_RATIO_TOLERANCE
}
