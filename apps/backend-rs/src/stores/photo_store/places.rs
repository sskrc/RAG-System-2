//! What the reverse geocoder said for the spots the photos were taken at
//! (`photo_geocode_cache`), and the place facets of the photos.
//!
//! Split out of the former single stores/photo_store.rs (5,401 lines).

use super::*;

/// One place of the photos a gate lets through: its name (`media_places`),
/// how many, where on average, when, and its newest photo.
#[derive(Debug, Clone, PartialEq)]
pub struct PlaceFacet {
    pub label: String,
    pub asset_count: i64,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub cover_id: i64,
}

/// A spot the reverse geocoder is asked about: `(geocode_key, lat, lon)`.
pub type Spot = (String, f64, f64);

/// A photo with coordinates, as a point on the map.
#[derive(Debug, Clone, PartialEq)]
pub struct GeoPoint {
    pub id: i64,
    pub file_uuid: String,
    pub lat: f64,
    pub lon: f64,
    pub media_type: String,
    pub captured_at: Option<String>,
    pub place_label: Option<String>,
}

impl PhotoStore {
    /// The places of the photos `gate` lets through, most photos first,
    /// gathered in SQL. The name is the one the filter matches
    /// (`photo_asset_view.place_label`, from `media_places`), so a place
    /// opened from the list shows its photos.
    pub fn place_facets(&self, gate: &AssetGate) -> Result<Vec<PlaceFacet>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut visible = "SELECT id, place_label, gps_lat, gps_lon, captured_at, modified_at FROM photo_asset_view
                           WHERE place_label IS NOT NULL AND trim(place_label) != ''"
            .to_string();
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        append_gate_conditions(&mut visible, &mut params, gate);
        let sql = format!(
            "WITH named AS (
                 SELECT *, ROW_NUMBER() OVER (
                     PARTITION BY place_label
                     ORDER BY COALESCE(captured_at, 0) DESC, COALESCE(modified_at, 0) DESC, id DESC
                 ) AS newest
                 FROM ({visible})
             )
             SELECT place_label, COUNT(*), AVG(gps_lat), AVG(gps_lon), MIN(captured_at), MAX(captured_at),
                    MAX(CASE WHEN newest = 1 THEN id END)
             FROM named
             GROUP BY place_label
             ORDER BY COUNT(*) DESC, place_label COLLATE NOCASE"
        );
        let mut stmt = conn.prepare(&sql)?;
        let facets = stmt
            .query_map(params_from_iter(params.iter().map(|p| &**p)), |row| {
                Ok(PlaceFacet {
                    label: row.get(0)?,
                    asset_count: row.get(1)?,
                    lat: row.get(2)?,
                    lon: row.get(3)?,
                    date_from: row.get::<_, Option<i64>>(4)?.map(capture_text),
                    date_to: row.get::<_, Option<i64>>(5)?.map(capture_text),
                    cover_id: row.get(6)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(facets)
    }

    /// The photos `gate` lets through that have coordinates, newest first,
    /// at most `limit`, and how many there are in all.
    pub fn geo_points(&self, gate: &AssetGate, limit: usize) -> Result<(Vec<GeoPoint>, i64), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut condition = " WHERE gps_lat IS NOT NULL AND gps_lon IS NOT NULL".to_string();
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        append_gate_conditions(&mut condition, &mut params, gate);
        let total: i64 = conn.query_row(
            &format!("SELECT COUNT(*) FROM photo_asset_view{condition}"),
            params_from_iter(params.iter().map(|p| &**p)),
            |row| row.get(0),
        )?;
        let sql = format!(
            "SELECT id, file_uuid, gps_lat, gps_lon, media_type, captured_at, place_label FROM photo_asset_view{condition}
             ORDER BY COALESCE(captured_at, modified_at, 0) DESC, id DESC LIMIT ?"
        );
        params.push(Box::new(limit as i64));
        let mut stmt = conn.prepare(&sql)?;
        let points = stmt
            .query_map(params_from_iter(params.iter().map(|p| &**p)), |row| {
                Ok(GeoPoint {
                    id: row.get(0)?,
                    file_uuid: row.get(1)?,
                    lat: row.get(2)?,
                    lon: row.get(3)?,
                    media_type: row.get(4)?,
                    captured_at: row.get::<_, Option<i64>>(5)?.map(capture_text),
                    place_label: row.get(6)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok((points, total))
    }

    /// The spots of the photos `gate` lets through that the reverse geocoder
    /// has not answered: `(geocode_key, lat, lon)`, one per key.
    pub fn unresolved_spots(&self, gate: &AssetGate) -> Result<Vec<Spot>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut visible = "SELECT file_uuid, gps_lat, gps_lon FROM photo_asset_view WHERE gps_lat IS NOT NULL AND gps_lon IS NOT NULL".to_string();
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        append_gate_conditions(&mut visible, &mut params, gate);
        let sql = format!(
            "SELECT p.geocode_key, MIN(v.gps_lat), MIN(v.gps_lon)
             FROM ({visible}) v
             JOIN media_places p ON p.blob_id = v.file_uuid
             WHERE p.geocode_key IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM photo_geocode_cache g WHERE g.cache_key = p.geocode_key)
             GROUP BY p.geocode_key"
        );
        let mut stmt = conn.prepare(&sql)?;
        let spots = stmt
            .query_map(params_from_iter(params.iter().map(|p| &**p)), |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(spots)
    }

    /// The spots the reverse geocoder has not answered yet, among the photos:
    /// `(geocode_key, lat, lon)`, one per key. The key is the view's
    /// (`media_places.geocode_key`), and an answer is kept under it.
    pub fn list_place_geocode_candidates(
        &self,
    ) -> Result<Vec<Spot>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT p.geocode_key, MIN(m.gps_lat), MIN(m.gps_lon)
             FROM photo_assets a
             JOIN inodes i ON i.ino = a.ino
             JOIN media_metadata m ON m.blob_id = i.uuid
             JOIN media_places p ON p.blob_id = m.blob_id
             WHERE p.geocode_key IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM photo_geocode_cache g WHERE g.cache_key = p.geocode_key)
             GROUP BY p.geocode_key",
        )?;
        let rows = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// The photos taken at one spot (one geocode key).
    pub fn inos_with_geocode_key(
        &self,
        cache_key: &str,
    ) -> Result<Vec<i64>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT a.ino FROM photo_assets a
             JOIN inodes i ON i.ino = a.ino
             JOIN media_places p ON p.blob_id = i.uuid
             WHERE p.geocode_key = ?1
             ORDER BY a.ino",
        )?;
        let inos = stmt
            .query_map(params![cache_key], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(inos)
    }

    /// Keep what the geocoder said for a spot. The photos read it through
    /// `media_places`; nothing is copied onto them.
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
        tx.commit()?;
        Ok(())
    }
}


