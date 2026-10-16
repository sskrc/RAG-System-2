//! Reverse-geocode metadata attached to assets.
//!
//! Split out of the former single stores/photo_store.rs (5,401 lines).

use super::*;

/// Cache key for a reverse-geocode lookup. Rounding to 6 decimals (~0.1 m)
/// keeps repeated shots from the same spot on one cache entry.
pub fn geocode_cache_key(lat: f64, lon: f64) -> String {
    format!("{lat:.6}:{lon:.6}")
}


impl PhotoStore {
    /// 永続化済みの逆ジオコーディング結果を返す。
    pub fn list_geocode_metadata(
        &self,
    ) -> Result<Vec<PhotoGeocodeMetadata>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT cache_key, place_label, full_address, postal_code FROM photo_geocode_cache",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok(PhotoGeocodeMetadata {
                    cache_key: row.get(0)?,
                    place_label: row.get(1)?,
                    full_address: row.get(2)?,
                    postal_code: row.get(3)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn list_place_geocode_candidates(
        &self,
    ) -> Result<Vec<(f64, f64)>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT DISTINCT a.gps_lat, a.gps_lon
             FROM photo_asset_view a
             LEFT JOIN photo_geocode_cache g ON g.cache_key = a.geocode_cache_key
             WHERE a.gps_lat IS NOT NULL AND a.gps_lon IS NOT NULL
               AND a.geocode_cache_key IS NOT NULL
               AND g.cache_key IS NULL",
        )?;
        let rows = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// The photos taken at one resolved place (one geocode cache key).
    pub fn inos_with_geocode_key(
        &self,
        cache_key: &str,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt =
            conn.prepare("SELECT ino FROM photo_assets WHERE geocode_cache_key = ?1 ORDER BY ino")?;
        let inos = stmt
            .query_map(params![cache_key], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(inos)
    }

    pub fn upsert_geocode_metadata(
        &self,
        metadata: &PhotoGeocodeMetadata,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        tx.execute(
            "INSERT INTO photo_geocode_cache (
                cache_key, place_label, full_address, postal_code, resolved_at
             ) VALUES (?1, ?2, ?3, ?4, strftime('%s', 'now'))
             ON CONFLICT(cache_key) DO UPDATE SET
                place_label = excluded.place_label,
                full_address = excluded.full_address,
                postal_code = excluded.postal_code,
                resolved_at = excluded.resolved_at",
            params![
                metadata.cache_key,
                metadata.place_label,
                metadata.full_address,
                metadata.postal_code,
            ],
        )?;

        // Place information is content metadata: write it once, on the blob.
        tx.execute(
            "UPDATE media_metadata
             SET place_label = COALESCE(?2, place_label),
                 full_address = COALESCE(?3, full_address),
                 postal_code = COALESCE(?4, postal_code),
                 updated_at = strftime('%s', 'now')
             WHERE blob_id IN (
                SELECT i.uuid FROM photo_assets a JOIN inodes i ON i.ino = a.ino
                WHERE a.geocode_cache_key = ?1
             )",
            params![
                metadata.cache_key,
                metadata.place_label,
                metadata.full_address,
                metadata.postal_code,
            ],
        )?;
        tx.commit()?;
        Ok(())
    }
}


