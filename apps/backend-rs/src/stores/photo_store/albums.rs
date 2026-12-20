//! Albums and their ordered membership.
//!
//! Split out of the former single stores/photo_store.rs (5,401 lines).

use super::*;

impl PhotoStore {
    pub fn list_albums(
        &self,
        owner_uid: u32,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<PhotoAlbum>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            r#"
            SELECT
                a.id,
                a.owner_uid,
                a.title,
                a.description,
                COALESCE(
                    a.cover_asset_id,
                    (
                        SELECT i2.asset_id FROM photo_album_items i2
                        WHERE i2.album_id = a.id
                        ORDER BY i2.position ASC, i2.asset_id ASC
                        LIMIT 1
                    )
                ) AS cover_asset_id,
                COUNT(i.asset_id) AS item_count,
                a.created_at,
                a.updated_at
            FROM photo_albums a
            LEFT JOIN photo_album_items i ON i.album_id = a.id
            WHERE a.owner_uid = ?1
            GROUP BY a.id
            ORDER BY a.updated_at DESC, a.id DESC
            LIMIT ?2 OFFSET ?3
            "#,
        )?;
        let albums = stmt
            .query_map(
                params![owner_uid as i64, limit.clamp(1, 500), offset.max(0)],
                map_album,
            )?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(albums)
    }

    pub fn get_album(
        &self,
        album_id: i64,
        owner_uid: u32,
    ) -> Result<Option<PhotoAlbum>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        load_album(&conn, album_id, owner_uid).map_err(Into::into)
    }

    pub fn create_album(
        &self,
        owner_uid: u32,
        title: String,
        description: Option<String>,
    ) -> Result<PhotoAlbum, Box<dyn std::error::Error + Send + Sync>> {
        let now = unix_now();
        let conn = self.writer();
        conn.execute(
            r#"
            INSERT INTO photo_albums (
                owner_uid, title, description, created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?4)
            "#,
            params![owner_uid as i64, title, description, now],
        )?;
        let album_id = conn.last_insert_rowid();
        let album = load_album(&conn, album_id, owner_uid)?.ok_or("created photo album not found")?;
        drop(conn);
        self.tell_albums(owner_uid, album_id);
        Ok(album)
    }

    pub fn update_album(
        &self,
        album_id: i64,
        owner_uid: u32,
        title: String,
        description: Option<String>,
    ) -> Result<Option<PhotoAlbum>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        let changed = conn.execute(
            r#"
            UPDATE photo_albums
            SET title = ?1, description = ?2, updated_at = ?3
            WHERE id = ?4 AND owner_uid = ?5
            "#,
            params![title, description, unix_now(), album_id, owner_uid as i64],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        let album = load_album(&conn, album_id, owner_uid)?;
        drop(conn);
        self.tell_albums(owner_uid, album_id);
        Ok(album)
    }

    pub fn delete_album(
        &self,
        album_id: i64,
        owner_uid: u32,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.writer();
        let changed = conn.execute(
            "DELETE FROM photo_albums WHERE id = ?1 AND owner_uid = ?2",
            params![album_id, owner_uid as i64],
        )?;
        drop(conn);
        if changed > 0 {
            self.tell_albums(owner_uid, album_id);
        }
        Ok(changed > 0)
    }

    pub fn add_album_items(
        &self,
        album_id: i64,
        owner_uid: u32,
        asset_ids: &[i64],
    ) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        let mut seen = HashSet::new();
        let asset_ids = asset_ids
            .iter()
            .copied()
            .filter(|asset_id| *asset_id > 0 && seen.insert(*asset_id))
            .collect::<Vec<_>>();

        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if !album_owned_by(&tx, album_id, owner_uid)? {
            return Err("photo album not found".into());
        }
        let mut next_position = tx.query_row(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM photo_album_items WHERE album_id = ?1",
            params![album_id],
            |row| row.get::<_, i64>(0),
        )?;
        let now = unix_now();
        let mut added = 0usize;
        for asset_id in asset_ids {
            let changed = tx.execute(
                r#"
                INSERT OR IGNORE INTO photo_album_items (
                    album_id, asset_id, position, added_at
                ) VALUES (?1, ?2, ?3, ?4)
                "#,
                params![album_id, asset_id, next_position, now],
            )?;
            if changed > 0 {
                added += 1;
                next_position += 1;
            }
        }
        if added > 0 {
            tx.execute(
                "UPDATE photo_albums SET updated_at = ?1 WHERE id = ?2",
                params![now, album_id],
            )?;
        }
        tx.commit()?;
        drop(conn);
        if added > 0 {
            self.tell_albums(owner_uid, album_id);
        }
        Ok(added)
    }

    pub fn remove_album_items(
        &self,
        album_id: i64,
        owner_uid: u32,
        asset_ids: &[i64],
    ) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        let mut asset_ids = asset_ids
            .iter()
            .copied()
            .filter(|asset_id| *asset_id > 0)
            .collect::<Vec<_>>();
        asset_ids.sort_unstable();
        asset_ids.dedup();

        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if !album_owned_by(&tx, album_id, owner_uid)? {
            return Err("photo album not found".into());
        }
        let current_cover = tx.query_row(
            "SELECT cover_asset_id FROM photo_albums WHERE id = ?1",
            params![album_id],
            |row| row.get::<_, Option<i64>>(0),
        )?;
        let mut removed = 0usize;
        for asset_id in &asset_ids {
            removed += tx.execute(
                "DELETE FROM photo_album_items WHERE album_id = ?1 AND asset_id = ?2",
                params![album_id, asset_id],
            )?;
        }
        if removed > 0 {
            let now = unix_now();
            tx.execute(
                r#"
                UPDATE photo_albums
                SET cover_asset_id = ?1, updated_at = ?2
                WHERE id = ?3
                "#,
                params![
                    current_cover.filter(|cover| !asset_ids.contains(cover)),
                    now,
                    album_id
                ],
            )?;
        }
        tx.commit()?;
        drop(conn);
        if removed > 0 {
            self.tell_albums(owner_uid, album_id);
        }
        Ok(removed)
    }

    pub fn set_album_cover(
        &self,
        album_id: i64,
        owner_uid: u32,
        asset_id: Option<i64>,
    ) -> Result<Option<PhotoAlbum>, Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if !album_owned_by(&tx, album_id, owner_uid)? {
            return Ok(None);
        }
        if let Some(asset_id) = asset_id {
            let is_member = tx.query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM photo_album_items
                    WHERE album_id = ?1 AND asset_id = ?2
                )",
                params![album_id, asset_id],
                |row| row.get::<_, bool>(0),
            )?;
            if !is_member {
                return Err("cover asset is not in the photo album".into());
            }
        }
        tx.execute(
            "UPDATE photo_albums SET cover_asset_id = ?1, updated_at = ?2 WHERE id = ?3",
            params![asset_id, unix_now(), album_id],
        )?;
        tx.commit()?;
        drop(conn);
        self.tell_albums(owner_uid, album_id);
        self.get_album(album_id, owner_uid)
    }

    pub fn list_album_assets(
        &self,
        album_id: i64,
        owner_uid: u32,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let sql = format!(
            r#"
            SELECT {}
            FROM photo_album_items i
            JOIN photo_albums album ON album.id = i.album_id
            JOIN photo_asset_view a ON a.ino = i.asset_id
            WHERE i.album_id = ?1 AND album.owner_uid = ?2
            ORDER BY i.position ASC, i.asset_id ASC
            LIMIT ?3 OFFSET ?4
            "#,
            asset_select_columns("a.")
        );
        let mut stmt = conn.prepare(&sql)?;
        let assets = stmt
            .query_map(
                params![
                    album_id,
                    owner_uid as i64,
                    limit.clamp(1, 500),
                    offset.max(0)
                ],
                map_asset,
            )?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(assets)
    }

    pub fn list_album_asset_ids(
        &self,
        album_id: i64,
        owner_uid: u32,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            r#"
            SELECT i.asset_id
            FROM photo_album_items i
            JOIN photo_albums album ON album.id = i.album_id
            WHERE i.album_id = ?1 AND album.owner_uid = ?2
            ORDER BY i.position ASC, i.asset_id ASC
            "#,
        )?;
        let asset_ids = stmt
            .query_map(params![album_id, owner_uid as i64], |row| row.get(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(asset_ids)
    }

    /// The photos of an album that `gate` lets through, in the album's
    /// order, in one query: what a public album share lists, sums and
    /// matches names against. It used to read each photo's row, inode, ACL
    /// and index rules one after another on every request
    /// (security-review-2026-10-10.md SD-14). `gate` carries the album as its
    /// scope (`CatalogScope::Album`), so only its photos come.
    pub fn album_share_rows(
        &self,
        album_id: i64,
        gate: &AssetGate,
    ) -> Result<Vec<AlbumShareRow>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut sql = "SELECT id, ino, filename FROM photo_asset_view WHERE 1 = 1".to_string();
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        append_gate_conditions(&mut sql, &mut params, gate);
        sql.push_str(
            " ORDER BY (SELECT i.position FROM photo_album_items i
                        WHERE i.album_id = ? AND i.asset_id = photo_asset_view.id) ASC,
                       id ASC",
        );
        params.push(Box::new(album_id));
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params_from_iter(params.iter().map(|p| &**p)), |row| {
                Ok(AlbumShareRow {
                    asset_id: row.get(0)?,
                    ino: row.get::<_, i64>(1)? as u64,
                    filename: row.get(2)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// The sum of the sizes of the photos `gate` lets through, in one query.
    pub fn album_share_total_size(
        &self,
        gate: &AssetGate,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut sql = "SELECT COALESCE(SUM(size), 0) FROM photo_asset_view WHERE 1 = 1".to_string();
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        append_gate_conditions(&mut sql, &mut params, gate);
        let total: i64 =
            conn.query_row(&sql, params_from_iter(params.iter().map(|p| &**p)), |row| row.get(0))?;
        Ok(total.max(0) as u64)
    }

    /// Whether `asset_id` is in the album of `owner_uid`: one lookup.
    pub fn album_has_asset(
        &self,
        album_id: i64,
        owner_uid: u32,
        asset_id: i64,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let found = conn
            .query_row(
                "SELECT 1 FROM photo_album_items i
                 JOIN photo_albums album ON album.id = i.album_id
                 WHERE i.album_id = ?1 AND album.owner_uid = ?2 AND i.asset_id = ?3",
                params![album_id, owner_uid as i64, asset_id],
                |_| Ok(()),
            )
            .optional()?;
        Ok(found.is_some())
    }
}

/// A photo of a public album share: what the share's listing needs.
#[derive(Debug, Clone)]
pub struct AlbumShareRow {
    pub asset_id: i64,
    pub ino: u64,
    pub filename: String,
}

pub(super) fn map_album(row: &rusqlite::Row<'_>) -> rusqlite::Result<PhotoAlbum> {
    Ok(PhotoAlbum {
        id: row.get(0)?,
        owner_uid: row.get::<_, i64>(1)? as u32,
        title: row.get(2)?,
        description: row.get(3)?,
        cover_asset_id: row.get(4)?,
        item_count: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

pub(super) fn load_album(
    conn: &Connection,
    album_id: i64,
    owner_uid: u32,
) -> rusqlite::Result<Option<PhotoAlbum>> {
    conn.query_row(
        r#"
        SELECT
            a.id,
            a.owner_uid,
            a.title,
            a.description,
            COALESCE(
                a.cover_asset_id,
                (
                    SELECT i2.asset_id FROM photo_album_items i2
                    WHERE i2.album_id = a.id
                    ORDER BY i2.position ASC, i2.asset_id ASC
                    LIMIT 1
                )
            ) AS cover_asset_id,
            COUNT(i.asset_id) AS item_count,
            a.created_at,
            a.updated_at
        FROM photo_albums a
        LEFT JOIN photo_album_items i ON i.album_id = a.id
        WHERE a.id = ?1 AND a.owner_uid = ?2
        GROUP BY a.id
        "#,
        params![album_id, owner_uid as i64],
        map_album,
    )
    .optional()
}

pub(super) fn album_owned_by(conn: &Connection, album_id: i64, owner_uid: u32) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM photo_albums WHERE id = ?1 AND owner_uid = ?2
        )",
        params![album_id, owner_uid as i64],
        |row| row.get(0),
    )
}
