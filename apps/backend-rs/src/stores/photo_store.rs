use rusqlite::{params, params_from_iter, Connection, OptionalExtension, ToSql};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Mutex;

const FACE_CLUSTER_COSINE_THRESHOLD: f32 = 0.55;
const SIMILARITY_TIME_WINDOW_SECONDS: i64 = 60 * 60;
const SIMILARITY_PHASH_STRICT_DISTANCE_THRESHOLD: u32 = 6;
const SIMILARITY_PHASH_RELAXED_DISTANCE_THRESHOLD: u32 = 16;
const SIMILARITY_LEGACY_HASH_DISTANCE_THRESHOLD: u32 = 1;
const SIMILARITY_EMBEDDING_CONFIRM_THRESHOLD: f32 = 0.960;
const SIMILARITY_ASPECT_RATIO_TOLERANCE: f64 = 0.08;

pub fn geocode_cache_key(lat: f64, lon: f64) -> String {
    format!("{lat:.6}:{lon:.6}")
}

#[derive(Debug, Clone)]
pub struct PhotoGeocodeMetadata {
    pub cache_key: String,
    pub place_label: Option<String>,
    pub full_address: Option<String>,
    pub postal_code: Option<String>,
}

const ASSET_SELECT_COLUMNS: [&str; 36] = [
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

// photo root 概念は廃止。写真インデックスは (photo explorer 有効時)
// オブジェクトストレージ上の全メディアを常に対象とする。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhotoAsset {
    pub id: i64,
    pub file_uuid: String,
    pub ino: u64,
    pub virtual_path: String,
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
    pub has_faces: bool,
    pub face_count: i64,
    pub photo_index_status: String,
    pub last_indexed_at: Option<i64>,
    pub last_error: Option<String>,
    pub derivative_status: String,
    pub derivative_error: Option<String>,
    pub derivative_updated_at: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct PhotoAssetUpsert {
    pub file_uuid: String,
    pub ino: u64,
    pub virtual_path: String,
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
    pub photo_index_status: String,
    pub last_error: Option<String>,
}

impl PhotoAssetUpsert {
    pub fn from_media_metadata(metadata: &crate::media_metadata::MediaMetadata) -> Self {
        // photo_assets is a Photo Explorer projection, not the metadata source
        // of truth. Keeping these columns locally makes timeline/filter queries
        // fast while RAG remains free to read media_metadata directly.
        Self {
            file_uuid: metadata.file_uuid.clone(),
            ino: metadata.ino,
            virtual_path: metadata.virtual_path.clone(),
            filename: metadata.filename.clone(),
            media_type: metadata.media_type.clone(),
            mime: metadata.mime.clone(),
            extension: metadata.extension.clone(),
            size: metadata.size,
            width: metadata.width,
            height: metadata.height,
            duration_ms: metadata.duration_ms,
            captured_at: metadata.captured_at.clone(),
            modified_at: metadata.modified_at,
            gps_lat: metadata.gps_lat,
            gps_lon: metadata.gps_lon,
            gps_alt: metadata.gps_alt,
            place_label: metadata.place_label.clone(),
            full_address: metadata.full_address.clone(),
            postal_code: metadata.postal_code.clone(),
            camera_make: metadata.camera_make.clone(),
            camera_model: metadata.camera_model.clone(),
            lens_model: metadata.lens_model.clone(),
            iso: metadata.iso.clone(),
            f_number: metadata.f_number.clone(),
            exposure_time: metadata.exposure_time.clone(),
            focal_length: metadata.focal_length.clone(),
            orientation: metadata.orientation.clone(),
            photo_index_status: "metadata".to_string(),
            last_error: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhotoIndexFaceInput {
    pub frame_ms: Option<i64>,
    pub detector_face_id: Option<String>,
    pub bbox_x: f64,
    pub bbox_y: f64,
    pub bbox_w: f64,
    pub bbox_h: f64,
    pub confidence: Option<f64>,
    pub embedding_model: Option<String>,
    pub embedding: Option<Vec<f32>>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PhotoIndexResult {
    pub task_id: Option<String>,
    pub file_uuid: Option<String>,
    pub ino: Option<u64>,
    pub size: Option<u64>,
    pub modified_at: Option<i64>,
    pub status: Option<String>,
    pub error: Option<String>,
    pub image_embedding_model: Option<String>,
    pub image_embedding: Option<Vec<f32>>,
    pub perceptual_hash: Option<String>,
    #[serde(default)]
    pub faces: Vec<PhotoIndexFaceInput>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PhotoIndexApplySummary {
    pub asset: PhotoAsset,
    pub face_count: usize,
    pub cluster_keys: Vec<String>,
    pub similarity_group_id: Option<i64>,
}

#[derive(Debug, Clone, Default)]
pub struct PhotoAssetQuery {
    pub media_type: Option<String>,
    pub q: Option<String>,
    pub file_uuids: Vec<String>,
    pub camera: Option<String>,
    pub cameras: Vec<String>,
    pub camera_match_all: bool,
    pub place: Option<String>,
    pub places: Vec<String>,
    pub place_match_all: bool,
    pub gps_bounds: Option<PhotoGpsBounds>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub dir_prefixes: Vec<String>,
    pub person_ids: Vec<i64>,
    pub person_match_all: bool,
    pub person_id_groups: Vec<Vec<i64>>,
    pub cluster_ids: Vec<i64>,
    pub cluster_keys: Vec<String>,
    pub album_id: Option<i64>,
    pub album_owner_uid: Option<u32>,
    pub index_uid: Option<u32>,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Debug, Clone, Copy)]
pub struct PhotoGpsBounds {
    pub min_lat: f64,
    pub max_lat: f64,
    pub min_lon: f64,
    pub max_lon: f64,
}

#[derive(Debug, Clone)]
pub struct PhotoUserIndexSettings {
    pub uid: u32,
    pub mode: String,
    pub directory_rules: HashMap<String, bool>,
    pub extension_rules: HashMap<String, bool>,
    pub updated_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PhotoPerson {
    pub id: i64,
    pub display_name: String,
    pub is_unnamed: bool,
    pub normalized_name: String,
    pub aliases: Vec<String>,
    pub primary_cluster_id: Option<i64>,
    pub representative_face_id: Option<i64>,
    pub cluster_ids: Vec<i64>,
    pub cluster_keys: Vec<String>,
    pub asset_count: i64,
    pub face_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct PhotoPersonGroup {
    pub id: i64,
    pub name: String,
    pub description: Option<String>,
    pub parent_group_ids: Vec<i64>,
    pub child_group_ids: Vec<i64>,
    pub members: Vec<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct PhotoFaceCluster {
    pub id: i64,
    pub cluster_key: String,
    pub representative_asset_id: Option<i64>,
    pub representative_face_id: Option<i64>,
    pub embedding_model: Option<String>,
    pub face_count: i64,
    pub asset_count: i64,
    pub status: String,
    pub person_id: Option<i64>,
    pub person_name: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct PhotoAssetFace {
    pub id: i64,
    pub asset_id: i64,
    pub frame_ms: Option<i64>,
    pub cluster_id: Option<i64>,
    pub cluster_key: Option<String>,
    pub effective_cluster_id: Option<i64>,
    pub effective_cluster_key: Option<String>,
    pub person_id: Option<i64>,
    pub person_name: Option<String>,
    pub person_is_unnamed: bool,
    pub detector_face_id: Option<String>,
    pub bbox_x: f64,
    pub bbox_y: f64,
    pub bbox_w: f64,
    pub bbox_h: f64,
    pub confidence: Option<f64>,
    pub embedding_model: Option<String>,
    pub manual_cluster_id: Option<i64>,
    pub manual_status: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct PhotoSimilarityItem {
    pub asset: PhotoAsset,
    pub score: Option<f64>,
    pub rank: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PhotoSimilarityGroup {
    pub id: i64,
    pub group_key: String,
    pub reason: String,
    pub time_window_seconds: Option<i64>,
    pub representative_asset_id: Option<i64>,
    pub score: Option<f64>,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub items: Vec<PhotoSimilarityItem>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PhotoAlbum {
    pub id: i64,
    pub owner_uid: u32,
    pub title: String,
    pub description: Option<String>,
    pub cover_asset_id: Option<i64>,
    pub item_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

pub struct PhotoStore {
    conn: Mutex<Connection>,
}

impl PhotoStore {
    pub fn new(path: PathBuf) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let conn = Connection::open(path)?;
        conn.execute_batch(
            r#"
            PRAGMA foreign_keys = ON;
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA busy_timeout = 5000;

            CREATE TABLE IF NOT EXISTS photo_assets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                file_uuid TEXT NOT NULL,
                ino INTEGER NOT NULL,
                virtual_path TEXT NOT NULL,
                filename TEXT NOT NULL,
                media_type TEXT NOT NULL,
                mime TEXT,
                extension TEXT NOT NULL,
                size INTEGER NOT NULL,
                width INTEGER,
                height INTEGER,
                duration_ms INTEGER,
                captured_at TEXT,
                modified_at INTEGER,
                gps_lat REAL,
                gps_lon REAL,
                gps_alt REAL,
                place_label TEXT,
                full_address TEXT,
                postal_code TEXT,
                geocode_cache_key TEXT,
                camera_make TEXT,
                camera_model TEXT,
                lens_model TEXT,
                iso TEXT,
                f_number TEXT,
                exposure_time TEXT,
                focal_length TEXT,
                orientation TEXT,
                image_embedding_model TEXT,
                image_embedding BLOB,
                perceptual_hash TEXT,
                photo_index_task_id TEXT,
                has_faces INTEGER NOT NULL DEFAULT 0,
                face_count INTEGER NOT NULL DEFAULT 0,
                photo_index_status TEXT NOT NULL DEFAULT 'metadata',
                last_indexed_at INTEGER,
                last_error TEXT,
                derivative_status TEXT NOT NULL DEFAULT 'pending',
                derivative_error TEXT,
                derivative_updated_at INTEGER,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                UNIQUE(file_uuid)
            );

            CREATE INDEX IF NOT EXISTS idx_photo_assets_date
                ON photo_assets(captured_at DESC, modified_at DESC);
            CREATE INDEX IF NOT EXISTS idx_photo_assets_media_type
                ON photo_assets(media_type);
            CREATE INDEX IF NOT EXISTS idx_photo_assets_camera
                ON photo_assets(camera_make, camera_model, lens_model);
            CREATE INDEX IF NOT EXISTS idx_photo_assets_index_status
                ON photo_assets(photo_index_status);
            CREATE INDEX IF NOT EXISTS idx_photo_assets_phash
                ON photo_assets(perceptual_hash);
            CREATE TABLE IF NOT EXISTS photo_face_clusters (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                cluster_key TEXT NOT NULL UNIQUE,
                representative_asset_id INTEGER,
                representative_face_id INTEGER,
                embedding_model TEXT,
                embedding BLOB,
                face_count INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'active',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS photo_asset_faces (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset_id INTEGER NOT NULL,
                frame_ms INTEGER,
                cluster_id INTEGER,
                detector_face_id TEXT,
                bbox_x REAL NOT NULL,
                bbox_y REAL NOT NULL,
                bbox_w REAL NOT NULL,
                bbox_h REAL NOT NULL,
                confidence REAL,
                embedding_model TEXT,
                embedding BLOB,
                manual_cluster_id INTEGER,
                manual_status TEXT NOT NULL DEFAULT 'none',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                FOREIGN KEY(asset_id) REFERENCES photo_assets(id) ON DELETE CASCADE,
                FOREIGN KEY(cluster_id) REFERENCES photo_face_clusters(id) ON DELETE SET NULL,
                FOREIGN KEY(manual_cluster_id) REFERENCES photo_face_clusters(id) ON DELETE SET NULL
            );
            CREATE INDEX IF NOT EXISTS idx_photo_asset_faces_asset
                ON photo_asset_faces(asset_id);
            CREATE INDEX IF NOT EXISTS idx_photo_asset_faces_effective_cluster
                ON photo_asset_faces(COALESCE(manual_cluster_id, cluster_id));

            CREATE TABLE IF NOT EXISTS photo_people (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                display_name TEXT NOT NULL,
                normalized_name TEXT NOT NULL UNIQUE,
                aliases TEXT,
                primary_cluster_id INTEGER,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                FOREIGN KEY(primary_cluster_id) REFERENCES photo_face_clusters(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS photo_unnamed_people (
                person_id INTEGER PRIMARY KEY,
                FOREIGN KEY(person_id) REFERENCES photo_people(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS photo_person_clusters (
                person_id INTEGER NOT NULL,
                cluster_id INTEGER NOT NULL,
                relation TEXT NOT NULL DEFAULT 'confirmed',
                created_at INTEGER NOT NULL,
                PRIMARY KEY(person_id, cluster_id),
                UNIQUE(cluster_id),
                FOREIGN KEY(person_id) REFERENCES photo_people(id) ON DELETE CASCADE,
                FOREIGN KEY(cluster_id) REFERENCES photo_face_clusters(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS photo_person_groups (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                description TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                CHECK(length(trim(name)) BETWEEN 1 AND 100)
            );

            CREATE TABLE IF NOT EXISTS photo_person_group_edges (
                parent_group_id INTEGER NOT NULL,
                child_group_id INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                PRIMARY KEY(parent_group_id, child_group_id),
                FOREIGN KEY(parent_group_id) REFERENCES photo_person_groups(id) ON DELETE CASCADE,
                FOREIGN KEY(child_group_id) REFERENCES photo_person_groups(id) ON DELETE CASCADE,
                CHECK(parent_group_id != child_group_id)
            );
            CREATE INDEX IF NOT EXISTS idx_photo_person_group_edges_child
                ON photo_person_group_edges(child_group_id);

            CREATE TABLE IF NOT EXISTS photo_person_group_memberships (
                group_id INTEGER NOT NULL,
                person_id INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                PRIMARY KEY(group_id, person_id),
                FOREIGN KEY(group_id) REFERENCES photo_person_groups(id) ON DELETE CASCADE,
                FOREIGN KEY(person_id) REFERENCES photo_people(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_photo_person_group_memberships_person
                ON photo_person_group_memberships(person_id);

            CREATE TABLE IF NOT EXISTS photo_face_corrections (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                face_id INTEGER NOT NULL,
                from_cluster_id INTEGER,
                to_cluster_id INTEGER,
                action TEXT NOT NULL,
                created_by INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                note TEXT,
                FOREIGN KEY(face_id) REFERENCES photo_asset_faces(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS photo_similarity_groups (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                group_key TEXT NOT NULL UNIQUE,
                reason TEXT NOT NULL,
                time_window_seconds INTEGER,
                representative_asset_id INTEGER,
                score REAL,
                status TEXT NOT NULL DEFAULT 'pending',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS photo_similarity_items (
                group_id INTEGER NOT NULL,
                asset_id INTEGER NOT NULL,
                score REAL,
                rank INTEGER,
                created_at INTEGER NOT NULL,
                PRIMARY KEY(group_id, asset_id),
                FOREIGN KEY(group_id) REFERENCES photo_similarity_groups(id) ON DELETE CASCADE,
                FOREIGN KEY(asset_id) REFERENCES photo_assets(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS photo_user_index_settings (
                uid INTEGER PRIMARY KEY,
                mode TEXT NOT NULL DEFAULT 'blacklist',
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS photo_user_index_dir_rules (
                uid INTEGER NOT NULL,
                path TEXT NOT NULL,
                enabled INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY(uid, path)
            );

            CREATE TABLE IF NOT EXISTS photo_user_index_extension_rules (
                uid INTEGER NOT NULL,
                extension TEXT NOT NULL,
                enabled INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY(uid, extension)
            );

            CREATE TABLE IF NOT EXISTS photo_geocode_cache (
                cache_key TEXT PRIMARY KEY,
                place_label TEXT,
                full_address TEXT,
                postal_code TEXT,
                resolved_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS photo_albums (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_uid INTEGER NOT NULL,
                title TEXT NOT NULL,
                description TEXT,
                cover_asset_id INTEGER,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                FOREIGN KEY(cover_asset_id) REFERENCES photo_assets(id) ON DELETE SET NULL,
                CHECK(length(trim(title)) BETWEEN 1 AND 100)
            );
            CREATE INDEX IF NOT EXISTS idx_photo_albums_owner_updated
                ON photo_albums(owner_uid, updated_at DESC, id DESC);

            CREATE TABLE IF NOT EXISTS photo_album_items (
                album_id INTEGER NOT NULL,
                asset_id INTEGER NOT NULL,
                position INTEGER NOT NULL,
                added_at INTEGER NOT NULL,
                PRIMARY KEY(album_id, asset_id),
                FOREIGN KEY(album_id) REFERENCES photo_albums(id) ON DELETE CASCADE,
                FOREIGN KEY(asset_id) REFERENCES photo_assets(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_photo_album_items_order
                ON photo_album_items(album_id, position, asset_id);
            CREATE INDEX IF NOT EXISTS idx_photo_album_items_asset
                ON photo_album_items(asset_id, album_id);
            "#,
        )?;
        ensure_column(
            &conn,
            "photo_assets",
            "image_embedding_model",
            "image_embedding_model TEXT",
        )?;
        ensure_column(
            &conn,
            "photo_assets",
            "image_embedding",
            "image_embedding BLOB",
        )?;
        ensure_column(
            &conn,
            "photo_assets",
            "perceptual_hash",
            "perceptual_hash TEXT",
        )?;
        ensure_column(
            &conn,
            "photo_assets",
            "photo_index_task_id",
            "photo_index_task_id TEXT",
        )?;
        ensure_column(
            &conn,
            "photo_assets",
            "derivative_status",
            "derivative_status TEXT NOT NULL DEFAULT 'pending'",
        )?;
        ensure_column(
            &conn,
            "photo_assets",
            "derivative_error",
            "derivative_error TEXT",
        )?;
        ensure_column(
            &conn,
            "photo_assets",
            "derivative_updated_at",
            "derivative_updated_at INTEGER",
        )?;
        migrate_drop_photo_roots(&conn)?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_photo_assets_geocode_key
             ON photo_assets(geocode_cache_key)",
            [],
        )?;

        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn delete_assets_by_ino(
        &self,
        ino: u64,
    ) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let changed = conn.execute(
            "DELETE FROM photo_assets WHERE ino = ?1",
            params![ino as i64],
        )?;
        Ok(changed)
    }

    pub fn delete_asset(
        &self,
        asset_id: i64,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let changed = conn.execute("DELETE FROM photo_assets WHERE id = ?1", params![asset_id])?;
        Ok(changed > 0)
    }

    pub fn list_albums(
        &self,
        owner_uid: u32,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<PhotoAlbum>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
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
        let conn = self.conn.lock().unwrap();
        load_album(&conn, album_id, owner_uid).map_err(Into::into)
    }

    pub fn create_album(
        &self,
        owner_uid: u32,
        title: String,
        description: Option<String>,
    ) -> Result<PhotoAlbum, Box<dyn std::error::Error + Send + Sync>> {
        let now = unix_now();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT INTO photo_albums (
                owner_uid, title, description, created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?4)
            "#,
            params![owner_uid as i64, title, description, now],
        )?;
        let album_id = conn.last_insert_rowid();
        load_album(&conn, album_id, owner_uid)?
            .ok_or_else(|| "created photo album not found".into())
    }

    pub fn update_album(
        &self,
        album_id: i64,
        owner_uid: u32,
        title: String,
        description: Option<String>,
    ) -> Result<Option<PhotoAlbum>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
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
        load_album(&conn, album_id, owner_uid).map_err(Into::into)
    }

    pub fn delete_album(
        &self,
        album_id: i64,
        owner_uid: u32,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let changed = conn.execute(
            "DELETE FROM photo_albums WHERE id = ?1 AND owner_uid = ?2",
            params![album_id, owner_uid as i64],
        )?;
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

        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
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

        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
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
        Ok(removed)
    }

    pub fn set_album_cover(
        &self,
        album_id: i64,
        owner_uid: u32,
        asset_id: Option<i64>,
    ) -> Result<Option<PhotoAlbum>, Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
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
        self.get_album(album_id, owner_uid)
    }

    pub fn list_album_assets(
        &self,
        album_id: i64,
        owner_uid: u32,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let sql = format!(
            r#"
            SELECT {}
            FROM photo_album_items i
            JOIN photo_albums album ON album.id = i.album_id
            JOIN photo_assets a ON a.id = i.asset_id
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
        let conn = self.conn.lock().unwrap();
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

    /// 永続化済みの逆ジオコーディング結果を返す。
    pub fn list_geocode_metadata(
        &self,
    ) -> Result<Vec<PhotoGeocodeMetadata>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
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
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT DISTINCT a.gps_lat, a.gps_lon
             FROM photo_assets a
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

    pub fn upsert_geocode_metadata(
        &self,
        metadata: &PhotoGeocodeMetadata,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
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

        let _ = tx.execute(
            "UPDATE media_metadata
             SET place_label = COALESCE(?2, place_label),
                 full_address = COALESCE(?3, full_address),
                 postal_code = COALESCE(?4, postal_code),
                 updated_at = strftime('%s', 'now')
             WHERE file_uuid IN (
                SELECT file_uuid FROM photo_assets WHERE geocode_cache_key = ?1
             )",
            params![
                metadata.cache_key,
                metadata.place_label,
                metadata.full_address,
                metadata.postal_code,
            ],
        );
        tx.execute(
            "UPDATE photo_assets
             SET place_label = COALESCE(?2, place_label),
                 full_address = COALESCE(?3, full_address),
                 postal_code = COALESCE(?4, postal_code),
                 updated_at = strftime('%s', 'now')
             WHERE geocode_cache_key = ?1",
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

    pub fn list_all_assets(
        &self,
    ) -> Result<Vec<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(asset_select_sql("ORDER BY id ASC").as_str())?;
        let assets = stmt
            .query_map([], map_asset)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(assets)
    }

    pub fn get_user_index_settings(
        &self,
        uid: u32,
    ) -> Result<PhotoUserIndexSettings, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let row = conn
            .query_row(
                "SELECT mode, updated_at FROM photo_user_index_settings WHERE uid = ?1",
                params![uid as i64],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
            )
            .optional()?;
        let (mode, updated_at) = row
            .map(|(mode, updated_at)| (normalize_index_mode(&mode), Some(updated_at)))
            .unwrap_or_else(|| ("blacklist".to_string(), None));

        let mut directory_rules = HashMap::new();
        let mut dir_stmt = conn.prepare(
            "SELECT path, enabled FROM photo_user_index_dir_rules WHERE uid = ?1 ORDER BY path ASC",
        )?;
        for row in dir_stmt.query_map(params![uid as i64], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? != 0))
        })? {
            let (path, enabled) = row?;
            directory_rules.insert(path, enabled);
        }

        let mut extension_rules = HashMap::new();
        let mut ext_stmt = conn.prepare(
            "SELECT extension, enabled FROM photo_user_index_extension_rules WHERE uid = ?1 ORDER BY extension ASC",
        )?;
        for row in ext_stmt.query_map(params![uid as i64], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? != 0))
        })? {
            let (extension, enabled) = row?;
            extension_rules.insert(extension, enabled);
        }

        Ok(PhotoUserIndexSettings {
            uid,
            mode,
            directory_rules,
            extension_rules,
            updated_at,
        })
    }

    pub fn save_user_index_settings(
        &self,
        uid: u32,
        mode: String,
        directory_rules: Vec<(String, bool)>,
        extension_rules: Vec<(String, bool)>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mode = normalize_index_mode(&mode);
        let now = unix_now();
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            r#"
            INSERT INTO photo_user_index_settings (uid, mode, updated_at)
            VALUES (?1, ?2, ?3)
            ON CONFLICT(uid) DO UPDATE SET
                mode = excluded.mode,
                updated_at = excluded.updated_at
            "#,
            params![uid as i64, mode, now],
        )?;
        tx.execute(
            "DELETE FROM photo_user_index_dir_rules WHERE uid = ?1",
            params![uid as i64],
        )?;
        tx.execute(
            "DELETE FROM photo_user_index_extension_rules WHERE uid = ?1",
            params![uid as i64],
        )?;

        let mut seen_dirs = HashSet::new();
        for (path, enabled) in directory_rules {
            let Some(path) = normalize_index_dir_path(&path) else {
                continue;
            };
            if !seen_dirs.insert(path.clone()) {
                continue;
            }
            tx.execute(
                r#"
                INSERT INTO photo_user_index_dir_rules (uid, path, enabled, updated_at)
                VALUES (?1, ?2, ?3, ?4)
                "#,
                params![uid as i64, path, bool_to_i64(enabled), now],
            )?;
        }

        let mut seen_exts = HashSet::new();
        for (extension, enabled) in extension_rules {
            let Some(extension) = normalize_index_extension(&extension) else {
                continue;
            };
            if !seen_exts.insert(extension.clone()) {
                continue;
            }
            tx.execute(
                r#"
                INSERT INTO photo_user_index_extension_rules (uid, extension, enabled, updated_at)
                VALUES (?1, ?2, ?3, ?4)
                "#,
                params![uid as i64, extension, bool_to_i64(enabled), now],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn asset_index_visible_for_user(
        &self,
        uid: u32,
        asset: &PhotoAsset,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let settings = self.get_user_index_settings(uid)?;
        Ok(asset_index_visible_with_settings(&settings, asset))
    }

    pub fn effective_index_dir_enabled(
        mode: &str,
        rules: &HashMap<String, bool>,
        path: &str,
    ) -> bool {
        effective_dir_enabled(mode, rules, path)
    }

    pub fn effective_index_extension_enabled(
        mode: &str,
        rules: &HashMap<String, bool>,
        extension: &str,
    ) -> bool {
        let default_enabled = index_default_enabled(mode);
        normalize_index_extension(extension)
            .and_then(|extension| rules.get(&extension).copied())
            .unwrap_or(default_enabled)
    }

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
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT INTO photo_assets (
                file_uuid, ino, virtual_path, filename, media_type, mime, extension, size,
                width, height, duration_ms, captured_at, modified_at, gps_lat, gps_lon, gps_alt,
                place_label, full_address, postal_code, geocode_cache_key,
                camera_make, camera_model, lens_model, iso, f_number, exposure_time,
                focal_length, orientation, photo_index_status, last_indexed_at, last_error,
                created_at, updated_at
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
                ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16,
                ?17, ?18, ?19, ?20, ?21, ?22, ?23,
                ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?32
            )
            ON CONFLICT(file_uuid) DO UPDATE SET
                ino = excluded.ino,
                virtual_path = excluded.virtual_path,
                filename = excluded.filename,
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
                full_address = COALESCE(excluded.full_address, photo_assets.full_address),
                postal_code = COALESCE(excluded.postal_code, photo_assets.postal_code),
                geocode_cache_key = excluded.geocode_cache_key,
                camera_make = excluded.camera_make,
                camera_model = excluded.camera_model,
                lens_model = excluded.lens_model,
                iso = excluded.iso,
                f_number = excluded.f_number,
                exposure_time = excluded.exposure_time,
                focal_length = excluded.focal_length,
                orientation = excluded.orientation,
                photo_index_status = excluded.photo_index_status,
                last_indexed_at = excluded.last_indexed_at,
                last_error = excluded.last_error,
                updated_at = excluded.updated_at
            "#,
            params![
                asset.file_uuid,
                asset.ino as i64,
                asset.virtual_path,
                asset.filename,
                asset.media_type,
                asset.mime,
                asset.extension,
                asset.size as i64,
                asset.width,
                asset.height,
                asset.duration_ms,
                asset.captured_at,
                asset.modified_at,
                asset.gps_lat,
                asset.gps_lon,
                asset.gps_alt,
                asset.place_label,
                asset.full_address,
                asset.postal_code,
                geocode_key,
                asset.camera_make,
                asset.camera_model,
                asset.lens_model,
                asset.iso,
                asset.f_number,
                asset.exposure_time,
                asset.focal_length,
                asset.orientation,
                asset.photo_index_status,
                Some(now),
                asset.last_error,
                now,
            ],
        )?;
        let file_uuid = asset.file_uuid;

        conn.execute(
            "UPDATE photo_assets
             SET place_label = COALESCE((
                    SELECT place_label FROM photo_geocode_cache
                    WHERE cache_key = photo_assets.geocode_cache_key
                 ), place_label),
                 full_address = COALESCE((
                    SELECT full_address FROM photo_geocode_cache
                    WHERE cache_key = photo_assets.geocode_cache_key
                 ), full_address),
                 postal_code = COALESCE((
                    SELECT postal_code FROM photo_geocode_cache
                    WHERE cache_key = photo_assets.geocode_cache_key
                 ), postal_code)
             WHERE file_uuid = ?1",
            params![file_uuid],
        )?;
        let _ = conn.execute(
            "UPDATE media_metadata
             SET place_label = COALESCE((
                    SELECT place_label FROM photo_assets WHERE file_uuid = ?1
                 ), place_label),
                 full_address = COALESCE((
                    SELECT full_address FROM photo_assets WHERE file_uuid = ?1
                 ), full_address),
                 postal_code = COALESCE((
                    SELECT postal_code FROM photo_assets WHERE file_uuid = ?1
                 ), postal_code)
             WHERE file_uuid = ?1",
            params![file_uuid],
        );
        drop(conn);
        self.get_asset_by_file_uuid(&file_uuid)?
            .ok_or_else(|| "upserted photo asset not found".into())
    }

    pub fn get_asset(
        &self,
        id: i64,
    ) -> Result<Option<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let asset = conn
            .query_row(
                asset_select_sql("WHERE id = ?1").as_str(),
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
        let conn = self.conn.lock().unwrap();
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
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            asset_select_sql(
                "WHERE file_uuid = ?1 ORDER BY COALESCE(captured_at, '') DESC, COALESCE(modified_at, 0) DESC, id DESC",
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
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            asset_select_sql(
                "WHERE ino = ?1 ORDER BY COALESCE(captured_at, '') DESC, COALESCE(modified_at, 0) DESC, id DESC",
            )
            .as_str(),
        )?;
        let assets = stmt
            .query_map(params![ino as i64], map_asset)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(assets)
    }

    pub fn mark_asset_index_queued(
        &self,
        asset_id: i64,
        task_id: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            UPDATE photo_assets
            SET photo_index_status = 'queued',
                photo_index_task_id = ?1,
                last_error = NULL,
                updated_at = ?2
            WHERE id = ?3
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
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE photo_assets SET orientation = ?1, updated_at = ?2 WHERE id = ?3",
            params![orientation, unix_now(), asset_id],
        )?;
        Ok(())
    }

    pub fn mark_asset_derivative_status(
        &self,
        asset_id: i64,
        status: &str,
        error: Option<&str>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            UPDATE photo_assets
            SET derivative_status = ?1,
                derivative_error = ?2,
                derivative_updated_at = ?3,
                updated_at = ?3
            WHERE id = ?4
            "#,
            params![status, error, unix_now(), asset_id],
        )?;
        Ok(())
    }

    pub fn apply_index_result(
        &self,
        asset_id: i64,
        result: PhotoIndexResult,
    ) -> Result<PhotoIndexApplySummary, Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let now = unix_now();

        let current = tx
            .query_row(
                r#"
                SELECT file_uuid, ino, size, modified_at
                FROM photo_assets
                WHERE id = ?1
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

        let old_cluster_ids = distinct_effective_cluster_ids(&tx, asset_id)?;
        let manual_overrides = load_manual_face_overrides(&tx, asset_id)?;
        tx.execute(
            "DELETE FROM photo_asset_faces WHERE asset_id = ?1",
            params![asset_id],
        )?;

        let mut affected_cluster_ids = old_cluster_ids;
        for face in &result.faces {
            let embedding_blob = face.embedding.as_ref().map(|v| f32_vec_to_blob(v));
            let cluster_id = if let Some(blob) = embedding_blob.as_ref() {
                let cluster_id = find_or_create_face_cluster(
                    &tx,
                    face.embedding_model.as_deref(),
                    blob,
                    asset_id,
                    now,
                )?;
                if !affected_cluster_ids.contains(&cluster_id) {
                    affected_cluster_ids.push(cluster_id);
                }
                Some(cluster_id)
            } else {
                None
            };
            let detector_face_id = clean_string_ref(face.detector_face_id.as_deref());
            let manual_override = detector_face_id
                .as_ref()
                .and_then(|id| manual_overrides.get(id));
            let manual_cluster_id = manual_override.and_then(|(cluster_id, _)| *cluster_id);
            let manual_status = manual_override
                .map(|(_, status)| status.as_str())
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
            recalculate_face_cluster(&tx, cluster_id, now)?;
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
        tx.execute(
            r#"
            UPDATE photo_assets
            SET image_embedding_model = ?1,
                image_embedding = ?2,
                perceptual_hash = ?3,
                photo_index_task_id = COALESCE(?4, photo_index_task_id),
                has_faces = ?5,
                face_count = ?6,
                photo_index_status = ?7,
                last_indexed_at = ?8,
                last_error = ?9,
                updated_at = ?8
            WHERE id = ?10
            "#,
            params![
                clean_string(result.image_embedding_model),
                image_embedding_blob,
                perceptual_hash,
                clean_string(result.task_id),
                bool_to_i64(!result.faces.is_empty()),
                result.faces.len() as i64,
                status,
                now,
                clean_string(result.error),
                asset_id,
            ],
        )?;

        let cluster_keys = load_asset_cluster_keys(&tx, asset_id)?;
        tx.commit()?;
        drop(conn);

        let asset = self
            .get_asset(asset_id)?
            .ok_or_else(|| "photo asset disappeared after index apply".to_string())?;
        Ok(PhotoIndexApplySummary {
            asset,
            face_count: result.faces.len(),
            cluster_keys,
            similarity_group_id: None,
        })
    }

    pub fn refresh_similarity_for_asset_by_id(
        &self,
        asset_id: i64,
    ) -> Result<Option<i64>, Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let exists = tx
            .query_row(
                "SELECT 1 FROM photo_assets WHERE id = ?1",
                params![asset_id],
                |row| row.get::<_, i64>(0),
            )
            .optional()?;
        if exists.is_none() {
            tx.commit()?;
            return Ok(None);
        }
        let similarity_group_id = refresh_similarity_for_asset(&tx, asset_id, unix_now())?;
        tx.commit()?;
        Ok(similarity_group_id)
    }

    pub fn list_assets(
        &self,
        query: PhotoAssetQuery,
    ) -> Result<Vec<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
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

        if let (Some(album_id), Some(owner_uid)) = (query.album_id, query.album_owner_uid) {
            sql.push_str(
                " AND id IN (
                    SELECT i.asset_id
                    FROM photo_album_items i
                    JOIN photo_albums album ON album.id = i.album_id
                    WHERE i.album_id = ? AND album.owner_uid = ?
                )",
            );
            params.push(Box::new(album_id));
            params.push(Box::new(owner_uid as i64));
        }

        if let Some(date_from) = clean_optional(query.date_from) {
            sql.push_str(" AND captured_at >= ?");
            params.push(Box::new(date_from));
        }

        if let Some(date_to) = clean_optional(query.date_to).map(inclusive_date_upper_bound) {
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
        append_text_match_group(
            &mut sql,
            &mut params,
            &places,
            query.place_match_all,
            &["place_label", "full_address", "postal_code", "virtual_path"],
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
                sql.push_str("(virtual_path = ? OR virtual_path LIKE ?)");
            }
            sql.push(')');
            for prefix in dir_prefixes {
                let exact = prefix.clone();
                let like = format!("{}/%", prefix.trim_end_matches('/'));
                params.push(Box::new(exact));
                params.push(Box::new(like));
            }
        }

        let mut cluster_keys = query.cluster_keys;
        if let Some(q) = clean_optional(query.q) {
            sql.push_str(
                " AND (filename LIKE ? OR virtual_path LIKE ? OR place_label LIKE ? OR full_address LIKE ? OR postal_code LIKE ? OR camera_make LIKE ? OR camera_model LIKE ? OR lens_model LIKE ?)",
            );
            let pattern = like_pattern(&q);
            for _ in 0..8 {
                params.push(Box::new(pattern.clone()));
            }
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
            " ORDER BY COALESCE(CAST(strftime('%s', captured_at) AS INTEGER), modified_at, 0) DESC, id DESC LIMIT ? OFFSET ?",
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

    pub fn list_assets_for_index_catalog(
        &self,
        index_uid: Option<u32>,
    ) -> Result<Vec<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let mut sql = asset_select_sql("WHERE 1 = 1");
        let mut params: Vec<Box<dyn ToSql>> = Vec::new();
        if let Some(uid) = index_uid {
            append_user_index_filter(&mut sql, &mut params, uid, "");
        }
        sql.push_str(" ORDER BY virtual_path COLLATE NOCASE ASC, id ASC");
        let params_ref = params.iter().map(|p| &**p);
        let mut stmt = conn.prepare(&sql)?;
        let assets = stmt
            .query_map(params_from_iter(params_ref), map_asset)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(assets)
    }

    pub fn list_asset_faces(
        &self,
        asset_id: i64,
    ) -> Result<Vec<PhotoAssetFace>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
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

    pub fn list_faces_for_cluster(
        &self,
        cluster_id: i64,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<PhotoAssetFace>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            asset_face_select_sql(
                r#"
                WHERE COALESCE(f.manual_cluster_id, f.cluster_id) = ?1
                  AND f.manual_status NOT IN ('not_a_face', 'ignored')
                ORDER BY COALESCE(f.frame_ms, 0), f.updated_at DESC, f.id ASC
                LIMIT ?2 OFFSET ?3
                "#,
            )
            .as_str(),
        )?;
        let faces = stmt
            .query_map(
                params![cluster_id, limit.clamp(1, 1000), offset.max(0)],
                map_asset_face,
            )?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(faces)
    }

    pub fn get_face(
        &self,
        face_id: i64,
    ) -> Result<Option<PhotoAssetFace>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let face = conn
            .query_row(
                asset_face_select_sql("WHERE f.id = ?1").as_str(),
                params![face_id],
                map_asset_face,
            )
            .optional()?;
        Ok(face)
    }

    pub fn list_face_clusters(
        &self,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<PhotoFaceCluster>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(face_cluster_select_sql("WHERE c.status != 'hidden' ORDER BY c.face_count DESC, c.updated_at DESC LIMIT ?1 OFFSET ?2").as_str())?;
        let clusters = stmt
            .query_map(
                params![limit.clamp(1, 500), offset.max(0)],
                map_face_cluster,
            )?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(clusters)
    }

    pub fn get_face_cluster(
        &self,
        cluster_id: i64,
    ) -> Result<Option<PhotoFaceCluster>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let cluster = conn
            .query_row(
                face_cluster_select_sql("WHERE c.id = ?1").as_str(),
                params![cluster_id],
                map_face_cluster,
            )
            .optional()?;
        Ok(cluster)
    }

    pub fn list_people(
        &self,
    ) -> Result<Vec<PhotoPerson>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt =
            conn.prepare("SELECT id FROM photo_people ORDER BY display_name COLLATE NOCASE ASC")?;
        let ids = stmt
            .query_map([], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut people = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(person) = load_person(&conn, id)? {
                people.push(person);
            }
        }
        Ok(people)
    }

    pub fn list_person_groups(
        &self,
    ) -> Result<Vec<PhotoPersonGroup>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt =
            conn.prepare("SELECT id FROM photo_person_groups ORDER BY updated_at DESC, id ASC")?;
        let ids = stmt
            .query_map([], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut groups = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(group) = load_person_group(&conn, id)? {
                groups.push(group);
            }
        }
        Ok(groups)
    }

    pub fn create_person_group(
        &self,
        name: String,
        description: Option<String>,
        parent_group_ids: Vec<i64>,
        members: Vec<i64>,
    ) -> Result<PhotoPersonGroup, Box<dyn std::error::Error + Send + Sync>> {
        self.create_person_group_with_membership_mode(
            name,
            description,
            parent_group_ids,
            members,
            false,
        )
    }

    pub fn create_person_group_with_exclusive_members(
        &self,
        name: String,
        description: Option<String>,
        parent_group_ids: Vec<i64>,
        members: Vec<i64>,
    ) -> Result<PhotoPersonGroup, Box<dyn std::error::Error + Send + Sync>> {
        self.create_person_group_with_membership_mode(
            name,
            description,
            parent_group_ids,
            members,
            true,
        )
    }

    fn create_person_group_with_membership_mode(
        &self,
        name: String,
        description: Option<String>,
        parent_group_ids: Vec<i64>,
        members: Vec<i64>,
        exclusive_members: bool,
    ) -> Result<PhotoPersonGroup, Box<dyn std::error::Error + Send + Sync>> {
        let name = clean_group_name(name)?;
        let description = clean_optional(description);
        let now = unix_now();
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            r#"
            INSERT INTO photo_person_groups (
                name, description, created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?3)
            "#,
            params![name, description, now],
        )?;
        let group_id = tx.last_insert_rowid();
        replace_person_group_parents(&tx, group_id, &parent_group_ids, now)?;
        if exclusive_members {
            move_people_to_person_group(&tx, group_id, &members, now)?;
        } else {
            replace_person_group_members(&tx, group_id, &members, now)?;
        }
        let group = load_person_group(&tx, group_id)?
            .ok_or_else(|| "created person group not found".to_string())?;
        tx.commit()?;
        Ok(group)
    }

    pub fn update_person_group(
        &self,
        group_id: i64,
        name: Option<String>,
        description: Option<String>,
        parent_group_ids: Option<Vec<i64>>,
        members: Option<Vec<i64>>,
    ) -> Result<Option<PhotoPersonGroup>, Box<dyn std::error::Error + Send + Sync>> {
        self.update_person_group_with_membership_mode(
            group_id,
            name,
            description,
            parent_group_ids,
            members,
            false,
        )
    }

    pub fn update_person_group_with_exclusive_members(
        &self,
        group_id: i64,
        name: Option<String>,
        description: Option<String>,
        parent_group_ids: Option<Vec<i64>>,
        members: Option<Vec<i64>>,
    ) -> Result<Option<PhotoPersonGroup>, Box<dyn std::error::Error + Send + Sync>> {
        self.update_person_group_with_membership_mode(
            group_id,
            name,
            description,
            parent_group_ids,
            members,
            true,
        )
    }

    fn update_person_group_with_membership_mode(
        &self,
        group_id: i64,
        name: Option<String>,
        description: Option<String>,
        parent_group_ids: Option<Vec<i64>>,
        members: Option<Vec<i64>>,
        exclusive_members: bool,
    ) -> Result<Option<PhotoPersonGroup>, Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let Some(current) = load_person_group(&tx, group_id)? else {
            return Ok(None);
        };
        let next_name = match name {
            Some(value) => clean_group_name(value)?,
            None => current.name,
        };
        let next_description = description
            .map(|value| clean_optional(Some(value)))
            .unwrap_or(current.description);
        let now = unix_now();
        tx.execute(
            r#"
            UPDATE photo_person_groups
            SET name = ?1, description = ?2, updated_at = ?3
            WHERE id = ?4
            "#,
            params![next_name, next_description, now, group_id],
        )?;
        if let Some(parent_group_ids) = parent_group_ids {
            replace_person_group_parents(&tx, group_id, &parent_group_ids, now)?;
        }
        if let Some(members) = members {
            if exclusive_members {
                replace_person_group_members(&tx, group_id, &members, now)?;
                move_people_to_person_group(&tx, group_id, &members, now)?;
            } else {
                replace_person_group_members(&tx, group_id, &members, now)?;
            }
        }
        let group = load_person_group(&tx, group_id)?;
        tx.commit()?;
        Ok(group)
    }

    pub fn move_people_to_person_group(
        &self,
        group_id: i64,
        person_ids: Vec<i64>,
    ) -> Result<Option<PhotoPersonGroup>, Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        if load_person_group(&tx, group_id)?.is_none() {
            return Ok(None);
        }
        let now = unix_now();
        move_people_to_person_group(&tx, group_id, &person_ids, now)?;
        let group = load_person_group(&tx, group_id)?;
        tx.commit()?;
        Ok(group)
    }

    pub fn unassign_people_from_person_groups(
        &self,
        person_ids: Vec<i64>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        unassign_people_from_person_groups(&tx, &person_ids, unix_now())?;
        tx.commit()?;
        Ok(())
    }

    pub fn delete_person_group(
        &self,
        group_id: i64,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        Ok(conn.execute(
            "DELETE FROM photo_person_groups WHERE id = ?1",
            params![group_id],
        )? > 0)
    }

    pub fn create_person(
        &self,
        display_name: String,
        aliases: Vec<String>,
        cluster_ids: Vec<i64>,
    ) -> Result<PhotoPerson, Box<dyn std::error::Error + Send + Sync>> {
        self.create_person_with_unnamed_state(display_name, aliases, cluster_ids, false)
    }

    pub fn create_unnamed_person(
        &self,
        display_name: String,
        aliases: Vec<String>,
        cluster_ids: Vec<i64>,
    ) -> Result<PhotoPerson, Box<dyn std::error::Error + Send + Sync>> {
        self.create_person_with_unnamed_state(display_name, aliases, cluster_ids, true)
    }

    fn create_person_with_unnamed_state(
        &self,
        display_name: String,
        aliases: Vec<String>,
        cluster_ids: Vec<i64>,
        is_unnamed: bool,
    ) -> Result<PhotoPerson, Box<dyn std::error::Error + Send + Sync>> {
        let display_name = display_name.trim().to_string();
        if display_name.is_empty() {
            return Err("display_name is required".into());
        }
        let normalized_name = normalize_person_name(&display_name);
        let aliases = clean_aliases(aliases);
        let aliases_json = serde_json::to_string(&aliases)?;
        let primary_cluster_id = cluster_ids.first().copied();
        let now = unix_now();
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            r#"
            INSERT INTO photo_people (
                display_name, normalized_name, aliases, primary_cluster_id, created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
            "#,
            params![
                display_name,
                normalized_name,
                aliases_json,
                primary_cluster_id,
                now
            ],
        )?;
        let person_id = tx.last_insert_rowid();
        if is_unnamed {
            tx.execute(
                "INSERT INTO photo_unnamed_people (person_id) VALUES (?1)",
                params![person_id],
            )?;
        }
        replace_person_clusters(&tx, person_id, primary_cluster_id, &cluster_ids, now)?;
        let person =
            load_person(&tx, person_id)?.ok_or_else(|| "created person not found".to_string())?;
        tx.commit()?;
        Ok(person)
    }

    pub fn update_person(
        &self,
        person_id: i64,
        display_name: Option<String>,
        aliases: Option<Vec<String>>,
        primary_cluster_id: Option<i64>,
        cluster_ids: Option<Vec<i64>>,
    ) -> Result<Option<PhotoPerson>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let Some(current) = load_person(&conn, person_id)? else {
            return Ok(None);
        };
        let has_explicit_name = display_name
            .as_ref()
            .map(|value| !value.trim().is_empty())
            .unwrap_or(false);
        let next_display = display_name
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or(current.display_name);
        let next_aliases = aliases.map(clean_aliases).unwrap_or(current.aliases);
        let next_primary = primary_cluster_id.or(current.primary_cluster_id);
        let aliases_json = serde_json::to_string(&next_aliases)?;
        let now = unix_now();
        conn.execute(
            r#"
            UPDATE photo_people
            SET display_name = ?1,
                normalized_name = ?2,
                aliases = ?3,
                primary_cluster_id = ?4,
                updated_at = ?5
            WHERE id = ?6
            "#,
            params![
                next_display,
                normalize_person_name(&next_display),
                aliases_json,
                next_primary,
                now,
                person_id
            ],
        )?;
        if has_explicit_name {
            conn.execute(
                "DELETE FROM photo_unnamed_people WHERE person_id = ?1",
                params![person_id],
            )?;
        }
        if let Some(cluster_ids) = cluster_ids {
            replace_person_clusters(&conn, person_id, next_primary, &cluster_ids, now)?;
        }
        Ok(load_person(&conn, person_id)?)
    }

    pub fn resolve_people(
        &self,
        query: &str,
    ) -> Result<Vec<PhotoPerson>, Box<dyn std::error::Error + Send + Sync>> {
        let needle = normalize_person_name(query);
        if needle.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().unwrap();
        let pattern = like_pattern(&needle);
        let mut stmt = conn.prepare(
            r#"
            SELECT id
            FROM photo_people
            WHERE normalized_name = ?1
               OR normalized_name LIKE ?2
               OR aliases LIKE ?2
            ORDER BY CASE WHEN normalized_name = ?1 THEN 0 ELSE 1 END, display_name COLLATE NOCASE
            LIMIT 20
            "#,
        )?;
        let ids = stmt
            .query_map(params![needle, pattern], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut people = Vec::new();
        for id in ids {
            if let Some(person) = load_person(&conn, id)? {
                people.push(person);
            }
        }
        Ok(people)
    }

    pub fn assign_cluster_to_person(
        &self,
        person_id: i64,
        cluster_id: i64,
        relation: &str,
    ) -> Result<Option<PhotoPerson>, Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        if load_person(&tx, person_id)?.is_none() {
            return Ok(None);
        }
        ensure_cluster_exists(&tx, cluster_id)?;
        let now = unix_now();
        let mut owner_stmt = tx.prepare(
            "SELECT person_id FROM photo_person_clusters WHERE cluster_id = ?1 AND person_id != ?2",
        )?;
        let previous_owner_ids = owner_stmt
            .query_map(params![cluster_id, person_id], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        drop(owner_stmt);
        tx.execute(
            "DELETE FROM photo_person_clusters WHERE cluster_id = ?1 AND person_id != ?2",
            params![cluster_id, person_id],
        )?;
        tx.execute(
            r#"
            INSERT INTO photo_person_clusters (person_id, cluster_id, relation, created_at)
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(person_id, cluster_id) DO UPDATE SET relation = excluded.relation
            "#,
            params![person_id, cluster_id, clean_relation(relation), now],
        )?;
        tx.execute(
            "UPDATE photo_people SET primary_cluster_id = COALESCE(primary_cluster_id, ?1), updated_at = ?2 WHERE id = ?3",
            params![cluster_id, now, person_id],
        )?;
        repair_people_primary_clusters(&tx, &previous_owner_ids, now)?;
        let person = load_person(&tx, person_id)?;
        tx.commit()?;
        Ok(person)
    }

    pub fn merge_people(
        &self,
        source_person_id: i64,
        target_person_id: i64,
    ) -> Result<Option<PhotoPerson>, Box<dyn std::error::Error + Send + Sync>> {
        if source_person_id == target_person_id {
            let conn = self.conn.lock().unwrap();
            return load_person(&conn, target_person_id).map_err(|e| e.into());
        }

        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let Some(source) = load_person(&tx, source_person_id)? else {
            return Ok(None);
        };
        let Some(target) = load_person(&tx, target_person_id)? else {
            return Ok(None);
        };

        let mut merged_aliases = target.aliases.clone();
        merged_aliases.push(source.display_name.clone());
        merged_aliases.extend(source.aliases.clone());
        let merged_aliases = clean_aliases(merged_aliases);

        let mut merged_cluster_ids = target.cluster_ids.clone();
        merged_cluster_ids.extend(source.cluster_ids.iter().copied());
        merged_cluster_ids.sort_unstable();
        merged_cluster_ids.dedup();

        let next_primary = target
            .primary_cluster_id
            .or(source.primary_cluster_id)
            .or(merged_cluster_ids.first().copied());
        let aliases_json = serde_json::to_string(&merged_aliases)?;
        let now = unix_now();

        tx.execute(
            r#"
            UPDATE photo_people
            SET aliases = ?1,
                primary_cluster_id = ?2,
                updated_at = ?3
            WHERE id = ?4
            "#,
            params![aliases_json, next_primary, now, target_person_id],
        )?;
        replace_person_clusters(
            &tx,
            target_person_id,
            next_primary,
            &merged_cluster_ids,
            now,
        )?;
        tx.execute(
            r#"
            INSERT INTO photo_person_group_memberships (group_id, person_id, created_at)
            SELECT group_id, ?1, ?2
            FROM photo_person_group_memberships
            WHERE person_id = ?3
            ON CONFLICT(group_id, person_id) DO NOTHING
            "#,
            params![target_person_id, now, source_person_id],
        )?;
        tx.execute(
            "DELETE FROM photo_people WHERE id = ?1",
            params![source_person_id],
        )?;

        let merged = load_person(&tx, target_person_id)?;
        tx.commit()?;
        Ok(merged)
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
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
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
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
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

        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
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
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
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

    pub fn list_similarity_groups(
        &self,
        status: Option<String>,
        limit: i64,
    ) -> Result<Vec<PhotoSimilarityGroup>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let status = clean_optional(status);
        if status.as_deref().map_or(true, |status| status == "pending") {
            prune_invalid_pending_similarity_groups(&conn)?;
            backfill_missing_pending_similarity_groups(&conn, limit.clamp(1, 200) as usize)?;
        }
        let mut sql = String::from(
            r#"
            SELECT id, group_key, reason, time_window_seconds,
                   representative_asset_id, score, status, created_at, updated_at
            FROM photo_similarity_groups
            WHERE 1 = 1
            "#,
        );
        let mut params_vec: Vec<Box<dyn ToSql>> = Vec::new();
        if let Some(status) = status {
            sql.push_str(" AND status = ?");
            params_vec.push(Box::new(status));
        }
        sql.push_str(" ORDER BY updated_at DESC, score DESC LIMIT ?");
        params_vec.push(Box::new(limit.clamp(1, 200)));
        let params_ref = params_vec.iter().map(|p| &**p);
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params_from_iter(params_ref), |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                    row.get::<_, Option<f64>>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, i64>(7)?,
                    row.get::<_, i64>(8)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut groups = Vec::with_capacity(rows.len());
        for row in rows {
            let (
                id,
                group_key,
                reason,
                time_window_seconds,
                representative_asset_id,
                score,
                status,
                created_at,
                updated_at,
            ) = row;
            groups.push(PhotoSimilarityGroup {
                id,
                group_key,
                reason,
                time_window_seconds,
                representative_asset_id,
                score,
                status,
                created_at,
                updated_at,
                items: load_similarity_items(&conn, id)?,
            });
        }
        Ok(groups)
    }

    pub fn update_similarity_group_status(
        &self,
        group_id: i64,
        status: String,
    ) -> Result<Option<PhotoSimilarityGroup>, Box<dyn std::error::Error + Send + Sync>> {
        let status = match status.as_str() {
            "pending" | "notified" | "accepted" | "dismissed" => status,
            _ => return Err("invalid similarity group status".into()),
        };
        let conn = self.conn.lock().unwrap();
        let changed = conn.execute(
            "UPDATE photo_similarity_groups SET status = ?1, updated_at = ?2 WHERE id = ?3",
            params![status, unix_now(), group_id],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        drop(conn);
        let group = self
            .list_similarity_groups(None, 500)?
            .into_iter()
            .find(|group| group.id == group_id);
        Ok(group)
    }
}

fn append_placeholders(sql: &mut String, count: usize) {
    for index in 0..count {
        if index > 0 {
            sql.push_str(", ");
        }
        sql.push('?');
    }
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
        }
        sql.push(')');
        let pattern = like_pattern(value);
        for _ in columns {
            params.push(Box::new(pattern.clone()));
        }
    }
    sql.push(')');
}

fn dedupe_strings(values: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for value in values {
        let value = value.trim().to_string();
        if value.is_empty() || !seen.insert(value.clone()) {
            continue;
        }
        out.push(value);
    }
    out
}

fn map_album(row: &rusqlite::Row<'_>) -> rusqlite::Result<PhotoAlbum> {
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

fn load_album(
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

fn album_owned_by(conn: &Connection, album_id: i64, owner_uid: u32) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM photo_albums WHERE id = ?1 AND owner_uid = ?2
        )",
        params![album_id, owner_uid as i64],
        |row| row.get(0),
    )
}

fn extract_face_keys(query: &str) -> Vec<String> {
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

fn clean_aliases(values: Vec<String>) -> Vec<String> {
    dedupe_strings(
        values
            .into_iter()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .collect(),
    )
}

fn normalize_person_name(value: &str) -> String {
    value
        .trim()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn aliases_from_db(value: Option<String>) -> Vec<String> {
    value
        .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
        .unwrap_or_default()
}

fn clean_group_name(value: String) -> Result<String, &'static str> {
    let value = value.trim().to_string();
    if value.is_empty() || value.chars().count() > 100 {
        return Err("group name must contain between 1 and 100 characters");
    }
    Ok(value)
}

fn clean_relation(value: &str) -> &str {
    match value {
        "primary" | "alias" | "confirmed" => value,
        _ => "confirmed",
    }
}

fn load_person_group(
    conn: &Connection,
    group_id: i64,
) -> rusqlite::Result<Option<PhotoPersonGroup>> {
    let base = conn
        .query_row(
            r#"
            SELECT id, name, description, created_at, updated_at
            FROM photo_person_groups
            WHERE id = ?1
            "#,
            params![group_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            },
        )
        .optional()?;
    let Some((id, name, description, created_at, updated_at)) = base else {
        return Ok(None);
    };
    let mut parent_stmt = conn.prepare(
        "SELECT parent_group_id FROM photo_person_group_edges WHERE child_group_id = ?1 ORDER BY parent_group_id",
    )?;
    let parent_group_ids = parent_stmt
        .query_map(params![id], |row| row.get::<_, i64>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    let mut child_stmt = conn.prepare(
        "SELECT child_group_id FROM photo_person_group_edges WHERE parent_group_id = ?1 ORDER BY child_group_id",
    )?;
    let child_group_ids = child_stmt
        .query_map(params![id], |row| row.get::<_, i64>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    let mut member_stmt = conn.prepare(
        r#"
        SELECT person_id
        FROM photo_person_group_memberships
        WHERE group_id = ?1
        ORDER BY person_id
        "#,
    )?;
    let members = member_stmt
        .query_map(params![id], |row| row.get::<_, i64>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Some(PhotoPersonGroup {
        id,
        name,
        description,
        parent_group_ids,
        child_group_ids,
        members,
        created_at,
        updated_at,
    }))
}

fn ensure_person_group_exists(
    conn: &Connection,
    group_id: i64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let exists = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM photo_person_groups WHERE id = ?1)",
        params![group_id],
        |row| row.get::<_, bool>(0),
    )?;
    if !exists {
        return Err(format!("person group {group_id} not found").into());
    }
    Ok(())
}

fn replace_person_group_parents(
    conn: &Connection,
    group_id: i64,
    parent_group_ids: &[i64],
    now: i64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    conn.execute(
        "DELETE FROM photo_person_group_edges WHERE child_group_id = ?1",
        params![group_id],
    )?;
    let mut parents = parent_group_ids.to_vec();
    parents.sort_unstable();
    parents.dedup();
    for parent_id in parents {
        ensure_person_group_exists(conn, parent_id)?;
        if parent_id == group_id {
            return Err("a group cannot be its own parent".into());
        }
        let creates_cycle = conn.query_row(
            r#"
            WITH RECURSIVE descendants(id) AS (
                SELECT child_group_id
                FROM photo_person_group_edges
                WHERE parent_group_id = ?1
                UNION
                SELECT edge.child_group_id
                FROM photo_person_group_edges edge
                JOIN descendants ON edge.parent_group_id = descendants.id
            )
            SELECT EXISTS(SELECT 1 FROM descendants WHERE id = ?2)
            "#,
            params![group_id, parent_id],
            |row| row.get::<_, bool>(0),
        )?;
        if creates_cycle {
            return Err("group hierarchy cannot contain a cycle".into());
        }
        conn.execute(
            r#"
            INSERT INTO photo_person_group_edges (parent_group_id, child_group_id, created_at)
            VALUES (?1, ?2, ?3)
            "#,
            params![parent_id, group_id, now],
        )?;
    }
    Ok(())
}

fn replace_person_group_members(
    conn: &Connection,
    group_id: i64,
    members: &[i64],
    now: i64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    conn.execute(
        "DELETE FROM photo_person_group_memberships WHERE group_id = ?1",
        params![group_id],
    )?;
    let mut seen = HashSet::new();
    for person_id in members {
        if !seen.insert(*person_id) {
            continue;
        }
        let person_exists = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM photo_people WHERE id = ?1)",
            params![person_id],
            |row| row.get::<_, bool>(0),
        )?;
        if !person_exists {
            return Err(format!("person {person_id} not found").into());
        }
        conn.execute(
            r#"
            INSERT INTO photo_person_group_memberships (group_id, person_id, created_at)
            VALUES (?1, ?2, ?3)
            "#,
            params![group_id, person_id, now],
        )?;
    }
    Ok(())
}

fn move_people_to_person_group(
    conn: &Connection,
    group_id: i64,
    person_ids: &[i64],
    now: i64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let target_exists = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM photo_person_groups WHERE id = ?1)",
        params![group_id],
        |row| row.get::<_, bool>(0),
    )?;
    if !target_exists {
        return Err(format!("person group {group_id} not found").into());
    }

    let mut seen = HashSet::new();
    let mut people = Vec::new();
    let mut affected_group_ids = HashSet::from([group_id]);
    for person_id in person_ids {
        if !seen.insert(*person_id) {
            continue;
        }
        let person_exists = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM photo_people WHERE id = ?1)",
            params![person_id],
            |row| row.get::<_, bool>(0),
        )?;
        if !person_exists {
            return Err(format!("person {person_id} not found").into());
        }
        let mut stmt = conn
            .prepare("SELECT group_id FROM photo_person_group_memberships WHERE person_id = ?1")?;
        let existing_group_ids = stmt
            .query_map(params![person_id], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        affected_group_ids.extend(existing_group_ids);
        people.push(*person_id);
    }

    for person_id in people {
        conn.execute(
            "DELETE FROM photo_person_group_memberships WHERE person_id = ?1",
            params![person_id],
        )?;
        conn.execute(
            r#"
            INSERT INTO photo_person_group_memberships (group_id, person_id, created_at)
            VALUES (?1, ?2, ?3)
            "#,
            params![group_id, person_id, now],
        )?;
    }
    for affected_group_id in affected_group_ids {
        conn.execute(
            "UPDATE photo_person_groups SET updated_at = ?1 WHERE id = ?2",
            params![now, affected_group_id],
        )?;
    }
    delete_empty_person_groups(conn, Some(group_id))?;
    Ok(())
}

fn unassign_people_from_person_groups(
    conn: &Connection,
    person_ids: &[i64],
    now: i64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let mut seen = HashSet::new();
    let mut people = Vec::new();
    let mut affected_group_ids = HashSet::new();
    for person_id in person_ids {
        if !seen.insert(*person_id) {
            continue;
        }
        let person_exists = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM photo_people WHERE id = ?1)",
            params![person_id],
            |row| row.get::<_, bool>(0),
        )?;
        if !person_exists {
            return Err(format!("person {person_id} not found").into());
        }
        let mut stmt = conn
            .prepare("SELECT group_id FROM photo_person_group_memberships WHERE person_id = ?1")?;
        let existing_group_ids = stmt
            .query_map(params![person_id], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        affected_group_ids.extend(existing_group_ids);
        people.push(*person_id);
    }

    for person_id in people {
        conn.execute(
            "DELETE FROM photo_person_group_memberships WHERE person_id = ?1",
            params![person_id],
        )?;
    }
    for group_id in affected_group_ids {
        conn.execute(
            "UPDATE photo_person_groups SET updated_at = ?1 WHERE id = ?2",
            params![now, group_id],
        )?;
    }
    delete_empty_person_groups(conn, None)?;
    Ok(())
}

fn delete_empty_person_groups(
    conn: &Connection,
    protected_group_id: Option<i64>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    loop {
        let deleted = conn.execute(
            r#"
            DELETE FROM photo_person_groups
            WHERE (?1 IS NULL OR id != ?1)
              AND NOT EXISTS (
                  SELECT 1
                  FROM photo_person_group_memberships membership
                  WHERE membership.group_id = photo_person_groups.id
              )
              AND NOT EXISTS (
                  SELECT 1
                  FROM photo_person_group_edges edge
                  WHERE edge.parent_group_id = photo_person_groups.id
              )
            "#,
            params![protected_group_id],
        )?;
        if deleted == 0 {
            break;
        }
    }
    Ok(())
}

fn replace_person_clusters(
    conn: &Connection,
    person_id: i64,
    primary_cluster_id: Option<i64>,
    cluster_ids: &[i64],
    now: i64,
) -> rusqlite::Result<()> {
    let mut affected_people = HashSet::new();
    affected_people.insert(person_id);
    conn.execute(
        "DELETE FROM photo_person_clusters WHERE person_id = ?1",
        params![person_id],
    )?;
    let mut all = cluster_ids.to_vec();
    if let Some(primary) = primary_cluster_id {
        all.push(primary);
    }
    all.sort_unstable();
    all.dedup();
    for cluster_id in all {
        let mut owner_stmt = conn.prepare(
            "SELECT person_id FROM photo_person_clusters WHERE cluster_id = ?1 AND person_id != ?2",
        )?;
        let previous_owner_ids = owner_stmt
            .query_map(params![cluster_id, person_id], |row| row.get::<_, i64>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        drop(owner_stmt);
        affected_people.extend(previous_owner_ids);
        conn.execute(
            "DELETE FROM photo_person_clusters WHERE cluster_id = ?1 AND person_id != ?2",
            params![cluster_id, person_id],
        )?;
        let relation = if Some(cluster_id) == primary_cluster_id {
            "primary"
        } else {
            "confirmed"
        };
        conn.execute(
            r#"
            INSERT OR IGNORE INTO photo_person_clusters (person_id, cluster_id, relation, created_at)
            VALUES (?1, ?2, ?3, ?4)
            "#,
            params![person_id, cluster_id, relation, now],
        )?;
    }
    repair_people_primary_clusters(conn, &affected_people.into_iter().collect::<Vec<_>>(), now)?;
    Ok(())
}

fn repair_people_primary_clusters(
    conn: &Connection,
    person_ids: &[i64],
    now: i64,
) -> rusqlite::Result<()> {
    for person_id in person_ids {
        conn.execute(
            r#"
            UPDATE photo_people
            SET primary_cluster_id = (
                    SELECT cluster_id
                    FROM photo_person_clusters
                    WHERE person_id = ?1
                    ORDER BY CASE relation WHEN 'primary' THEN 0 ELSE 1 END, created_at, cluster_id
                    LIMIT 1
                ),
                updated_at = ?2
            WHERE id = ?1
              AND (
                    primary_cluster_id IS NULL
                    OR NOT EXISTS (
                        SELECT 1
                        FROM photo_person_clusters
                        WHERE person_id = ?1 AND cluster_id = photo_people.primary_cluster_id
                    )
              )
            "#,
            params![person_id, now],
        )?;
    }
    Ok(())
}

fn load_person(conn: &Connection, person_id: i64) -> rusqlite::Result<Option<PhotoPerson>> {
    let base = conn
        .query_row(
            r#"
            SELECT
                p.id,
                p.display_name,
                EXISTS(SELECT 1 FROM photo_unnamed_people unnamed WHERE unnamed.person_id = p.id),
                p.normalized_name,
                p.aliases,
                p.primary_cluster_id,
                p.created_at,
                p.updated_at
            FROM photo_people p
            WHERE p.id = ?1
            "#,
            params![person_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, bool>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, i64>(7)?,
                ))
            },
        )
        .optional()?;
    let Some((
        id,
        display_name,
        is_unnamed,
        normalized_name,
        aliases,
        primary_cluster_id,
        created_at,
        updated_at,
    )) = base
    else {
        return Ok(None);
    };

    let mut stmt = conn.prepare(
        r#"
        SELECT c.id, c.cluster_key, c.representative_face_id
        FROM photo_person_clusters pc
        JOIN photo_face_clusters c ON c.id = pc.cluster_id
        WHERE pc.person_id = ?1
        ORDER BY CASE pc.relation WHEN 'primary' THEN 0 ELSE 1 END, c.face_count DESC, c.id ASC
        "#,
    )?;
    let clusters = stmt
        .query_map(params![id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<i64>>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let cluster_ids = clusters
        .iter()
        .map(|(cluster_id, _, _)| *cluster_id)
        .collect::<Vec<_>>();
    let representative_face_id = clusters
        .iter()
        .find_map(|(_, _, representative_face_id)| *representative_face_id);
    let cluster_keys = clusters
        .into_iter()
        .map(|(_, cluster_key, _)| cluster_key)
        .collect::<Vec<_>>();
    let face_count = conn.query_row(
        r#"
        SELECT COUNT(*)
        FROM photo_asset_faces f
        JOIN photo_person_clusters pc ON pc.cluster_id = COALESCE(f.manual_cluster_id, f.cluster_id)
        WHERE pc.person_id = ?1
          AND f.manual_status NOT IN ('not_a_face', 'ignored')
        "#,
        params![id],
        |row| row.get::<_, i64>(0),
    )?;
    let asset_count = conn.query_row(
        r#"
        SELECT COUNT(DISTINCT f.asset_id)
        FROM photo_asset_faces f
        JOIN photo_person_clusters pc ON pc.cluster_id = COALESCE(f.manual_cluster_id, f.cluster_id)
        WHERE pc.person_id = ?1
          AND f.manual_status NOT IN ('not_a_face', 'ignored')
        "#,
        params![id],
        |row| row.get::<_, i64>(0),
    )?;
    Ok(Some(PhotoPerson {
        id,
        display_name,
        is_unnamed,
        normalized_name,
        aliases: aliases_from_db(aliases),
        primary_cluster_id,
        representative_face_id,
        cluster_ids,
        cluster_keys,
        asset_count,
        face_count,
        created_at,
        updated_at,
    }))
}

fn face_cluster_select_sql(tail: &str) -> String {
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

fn map_face_cluster(row: &rusqlite::Row<'_>) -> rusqlite::Result<PhotoFaceCluster> {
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

fn asset_face_select_sql(tail: &str) -> String {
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

fn map_asset_face(row: &rusqlite::Row<'_>) -> rusqlite::Result<PhotoAssetFace> {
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

fn load_manual_face_overrides(
    conn: &Connection,
    asset_id: i64,
) -> rusqlite::Result<HashMap<String, (Option<i64>, String)>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT detector_face_id, manual_cluster_id, manual_status
        FROM photo_asset_faces
        WHERE asset_id = ?1
          AND detector_face_id IS NOT NULL
          AND manual_status != 'none'
        "#,
    )?;
    let mut overrides = HashMap::new();
    let rows = stmt.query_map(params![asset_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, Option<i64>>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    for row in rows {
        let (detector_face_id, manual_cluster_id, manual_status) = row?;
        overrides.insert(detector_face_id, (manual_cluster_id, manual_status));
    }
    Ok(overrides)
}

fn load_face_cluster_context(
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

fn load_face_move_context(
    conn: &Connection,
    face_id: i64,
) -> rusqlite::Result<Option<(i64, Option<i64>, Option<String>, Option<Vec<u8>>)>> {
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

fn ensure_cluster_exists(conn: &Connection, cluster_id: i64) -> rusqlite::Result<()> {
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

fn record_face_correction(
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

fn load_similarity_items(
    conn: &Connection,
    group_id: i64,
) -> rusqlite::Result<Vec<PhotoSimilarityItem>> {
    let sql = format!(
        r#"
        SELECT {}, i.score, i.rank
        FROM photo_similarity_items i
        JOIN photo_assets a ON a.id = i.asset_id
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
    image_embedding: Option<Vec<u8>>,
    width: Option<i64>,
    height: Option<i64>,
}

fn prune_invalid_pending_similarity_groups(conn: &Connection) -> rusqlite::Result<()> {
    let mut groups: HashMap<i64, Vec<SimilarityPruneItem>> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            r#"
            SELECT
                g.id,
                i.asset_id,
                i.rank,
                a.perceptual_hash,
                a.image_embedding,
                a.width,
                a.height
            FROM photo_similarity_groups g
            JOIN photo_similarity_items i ON i.group_id = g.id
            JOIN photo_assets a ON a.id = i.asset_id
            WHERE g.status = 'pending'
              AND g.reason = 'near_duplicate'
            ORDER BY g.id ASC, COALESCE(i.rank, 0) ASC
            "#,
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                SimilarityPruneItem {
                    asset_id: row.get(1)?,
                    rank: row.get(2)?,
                    perceptual_hash: row.get(3)?,
                    image_embedding: row.get(4)?,
                    width: row.get(5)?,
                    height: row.get(6)?,
                },
            ))
        })?;
        for row in rows {
            let (group_id, item) = row?;
            groups.entry(group_id).or_default().push(item);
        }
    }

    // 双方向登録で残った冗長グループ(メンバー集合が他グループの
    // 部分集合または同一)を削除対象にする。同一集合は古い方を残す
    let mut member_sets: Vec<(i64, HashSet<i64>)> = groups
        .iter()
        .map(|(group_id, items)| {
            (
                *group_id,
                items.iter().map(|item| item.asset_id).collect(),
            )
        })
        .collect();
    member_sets.sort_by(|left, right| {
        right.1.len().cmp(&left.1.len()).then(left.0.cmp(&right.0))
    });
    let mut invalid_group_ids = Vec::new();
    let mut kept_indices: Vec<usize> = Vec::new();
    for idx in 0..member_sets.len() {
        let (group_id, members) = &member_sets[idx];
        if kept_indices
            .iter()
            .any(|&kept| members.is_subset(&member_sets[kept].1))
        {
            invalid_group_ids.push(*group_id);
        } else {
            kept_indices.push(idx);
        }
    }
    for group_id in &invalid_group_ids {
        groups.remove(group_id);
    }

    let mut score_updates = Vec::new();
    for (group_id, items) in groups {
        let Some(anchor) = items.iter().find(|item| item.rank == Some(0)).or_else(|| {
            items
                .iter()
                .min_by_key(|item| item.rank.unwrap_or(i64::MAX))
        }) else {
            invalid_group_ids.push(group_id);
            continue;
        };
        let Some(anchor_hash) = anchor.perceptual_hash.as_deref() else {
            invalid_group_ids.push(group_id);
            continue;
        };
        let anchor_embedding = anchor
            .image_embedding
            .as_ref()
            .and_then(|blob| blob_to_f32_vec(blob));
        let mut best_score: Option<f32> = None;
        for candidate in &items {
            if candidate.asset_id == anchor.asset_id {
                continue;
            }
            let Some(candidate_hash) = candidate.perceptual_hash.as_deref() else {
                continue;
            };
            if !aspect_ratio_similar(
                anchor.width,
                anchor.height,
                candidate.width,
                candidate.height,
            ) {
                continue;
            }
            let embedding_score = match (&anchor_embedding, candidate.image_embedding.as_ref()) {
                (Some(left), Some(blob)) => blob_to_f32_vec(blob)
                    .and_then(|right| cosine_similarity(left, &right))
                    .filter(|score| *score >= SIMILARITY_EMBEDDING_CONFIRM_THRESHOLD),
                _ => None,
            };
            if let Some(score) =
                perceptual_similarity_score(anchor_hash, candidate_hash, embedding_score)
            {
                best_score = Some(best_score.map_or(score, |current| current.max(score)));
            }
        }
        if let Some(score) = best_score {
            score_updates.push((group_id, score));
        } else {
            invalid_group_ids.push(group_id);
        }
    }

    for (group_id, score) in score_updates {
        conn.execute(
            "UPDATE photo_similarity_groups SET score = ?1 WHERE id = ?2",
            params![score as f64, group_id],
        )?;
    }
    for group_id in invalid_group_ids {
        conn.execute(
            "DELETE FROM photo_similarity_groups WHERE id = ?1",
            params![group_id],
        )?;
    }
    Ok(())
}

fn backfill_missing_pending_similarity_groups(
    conn: &Connection,
    target_group_count: usize,
) -> rusqlite::Result<()> {
    let pending_count = conn.query_row(
        "SELECT COUNT(*) FROM photo_similarity_groups WHERE status = 'pending'",
        [],
        |row| row.get::<_, i64>(0),
    )? as usize;
    if pending_count >= target_group_count {
        return Ok(());
    }

    let mut assets = Vec::new();
    {
        let mut stmt = conn.prepare(
            r#"
            SELECT id
            FROM photo_assets
            WHERE perceptual_hash IS NOT NULL
              AND COALESCE(CAST(strftime('%s', captured_at) AS INTEGER), modified_at) IS NOT NULL
            ORDER BY COALESCE(last_indexed_at, updated_at, id) DESC
            LIMIT ?1
            "#,
        )?;
        let rows = stmt.query_map(
            params![(target_group_count as i64 * 12).clamp(50, 1000)],
            |row| row.get::<_, i64>(0),
        )?;
        for row in rows {
            assets.push(row?);
        }
    }

    let mut created = 0usize;
    let now = unix_now();
    for asset_id in assets {
        if pending_count + created >= target_group_count {
            break;
        }
        if asset_has_pending_similarity_group(conn, asset_id)? {
            continue;
        }
        if refresh_similarity_for_asset(conn, asset_id, now)?.is_some() {
            created += 1;
        }
    }

    Ok(())
}

fn asset_has_pending_similarity_group(conn: &Connection, asset_id: i64) -> rusqlite::Result<bool> {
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

fn ensure_column(conn: &Connection, table: &str, column: &str, ddl: &str) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({})", table))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        if name == column {
            return Ok(());
        }
    }
    conn.execute(&format!("ALTER TABLE {} ADD COLUMN {}", table, ddl), [])?;
    Ok(())
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({})", table))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        if name == column {
            return Ok(true);
        }
    }
    Ok(false)
}

/// photo root 概念の廃止に伴うスキーマ移行。
/// 旧スキーマ (photo_assets.root_id / photo_similarity_groups.root_id /
/// photo_roots テーブル) を検出したら root_id 抜きのテーブルへ再構築する。
/// 行 id は維持するので photo_asset_faces / photo_similarity_items の参照は
/// 壊れない。file_uuid 重複 (複数 root に同一ファイルが載っていた場合) は
/// 先勝ちで 1 行に畳む。
fn migrate_drop_photo_roots(conn: &Connection) -> rusqlite::Result<()> {
    if !column_exists(conn, "photo_assets", "root_id")? {
        conn.execute_batch("DROP TABLE IF EXISTS photo_roots;")?;
        return Ok(());
    }
    conn.execute_batch(
        r#"
        PRAGMA foreign_keys = OFF;
        BEGIN;

        CREATE TABLE photo_assets_migrated (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            file_uuid TEXT NOT NULL,
            ino INTEGER NOT NULL,
            virtual_path TEXT NOT NULL,
            filename TEXT NOT NULL,
            media_type TEXT NOT NULL,
            mime TEXT,
            extension TEXT NOT NULL,
            size INTEGER NOT NULL,
            width INTEGER,
            height INTEGER,
            duration_ms INTEGER,
            captured_at TEXT,
            modified_at INTEGER,
            gps_lat REAL,
            gps_lon REAL,
            gps_alt REAL,
            place_label TEXT,
            full_address TEXT,
            postal_code TEXT,
            geocode_cache_key TEXT,
            camera_make TEXT,
            camera_model TEXT,
            lens_model TEXT,
            iso TEXT,
            f_number TEXT,
            exposure_time TEXT,
            focal_length TEXT,
            orientation TEXT,
            image_embedding_model TEXT,
            image_embedding BLOB,
            perceptual_hash TEXT,
            photo_index_task_id TEXT,
            has_faces INTEGER NOT NULL DEFAULT 0,
            face_count INTEGER NOT NULL DEFAULT 0,
            photo_index_status TEXT NOT NULL DEFAULT 'metadata',
            last_indexed_at INTEGER,
            last_error TEXT,
            derivative_status TEXT NOT NULL DEFAULT 'pending',
            derivative_error TEXT,
            derivative_updated_at INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            UNIQUE(file_uuid)
        );
        INSERT OR IGNORE INTO photo_assets_migrated (
            id, file_uuid, ino, virtual_path, filename, media_type, mime, extension,
            size, width, height, duration_ms, captured_at, modified_at,
            gps_lat, gps_lon, gps_alt, place_label,
            full_address, postal_code, geocode_cache_key,
            camera_make, camera_model, lens_model, iso, f_number, exposure_time,
            focal_length, orientation, image_embedding_model, image_embedding,
            perceptual_hash, photo_index_task_id, has_faces, face_count,
            photo_index_status, last_indexed_at, last_error,
            derivative_status, derivative_error, derivative_updated_at,
            created_at, updated_at
        )
        SELECT
            id, file_uuid, ino, virtual_path, filename, media_type, mime, extension,
            size, width, height, duration_ms, captured_at, modified_at,
            gps_lat, gps_lon, gps_alt, place_label,
            NULL, NULL, NULL,
            camera_make, camera_model, lens_model, iso, f_number, exposure_time,
            focal_length, orientation, image_embedding_model, image_embedding,
            perceptual_hash, photo_index_task_id, has_faces, face_count,
            photo_index_status, last_indexed_at, last_error,
            derivative_status, derivative_error, derivative_updated_at,
            created_at, updated_at
        FROM photo_assets ORDER BY id ASC;
        DROP TABLE photo_assets;
        ALTER TABLE photo_assets_migrated RENAME TO photo_assets;

        CREATE TABLE photo_similarity_groups_migrated (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            group_key TEXT NOT NULL UNIQUE,
            reason TEXT NOT NULL,
            time_window_seconds INTEGER,
            representative_asset_id INTEGER,
            score REAL,
            status TEXT NOT NULL DEFAULT 'pending',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        INSERT INTO photo_similarity_groups_migrated (
            id, group_key, reason, time_window_seconds, representative_asset_id,
            score, status, created_at, updated_at
        )
        SELECT
            id, group_key, reason, time_window_seconds, representative_asset_id,
            score, status, created_at, updated_at
        FROM photo_similarity_groups;
        DROP TABLE photo_similarity_groups;
        ALTER TABLE photo_similarity_groups_migrated RENAME TO photo_similarity_groups;

        DROP TABLE IF EXISTS photo_roots;

        CREATE INDEX IF NOT EXISTS idx_photo_assets_date
            ON photo_assets(captured_at DESC, modified_at DESC);
        CREATE INDEX IF NOT EXISTS idx_photo_assets_media_type
            ON photo_assets(media_type);
        CREATE INDEX IF NOT EXISTS idx_photo_assets_camera
            ON photo_assets(camera_make, camera_model, lens_model);
        CREATE INDEX IF NOT EXISTS idx_photo_assets_index_status
            ON photo_assets(photo_index_status);
        CREATE INDEX IF NOT EXISTS idx_photo_assets_phash
            ON photo_assets(perceptual_hash);

        COMMIT;
        PRAGMA foreign_keys = ON;
        "#,
    )?;
    Ok(())
}

fn normalize_dir_prefixes(values: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    for value in values {
        let mut trimmed = value.trim().to_string();
        if trimmed.is_empty() {
            continue;
        }
        if !trimmed.starts_with('/') {
            trimmed.insert(0, '/');
        }
        while trimmed.len() > 1 && trimmed.ends_with('/') {
            trimmed.pop();
        }
        if !out.contains(&trimmed) {
            out.push(trimmed);
        }
    }
    out
}

fn clean_string(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn clean_string_ref(value: Option<&str>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn f32_vec_to_blob(values: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(values.len() * 4);
    for value in values {
        out.extend_from_slice(&value.to_le_bytes());
    }
    out
}

fn blob_to_f32_vec(blob: &[u8]) -> Option<Vec<f32>> {
    if blob.len() % 4 != 0 {
        return None;
    }
    Some(
        blob.chunks_exact(4)
            .map(|chunk| f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]))
            .collect(),
    )
}

fn cosine_similarity(a: &[f32], b: &[f32]) -> Option<f32> {
    if a.len() != b.len() || a.is_empty() {
        return None;
    }
    let mut dot = 0.0f32;
    let mut norm_a = 0.0f32;
    let mut norm_b = 0.0f32;
    for (left, right) in a.iter().zip(b.iter()) {
        dot += left * right;
        norm_a += left * left;
        norm_b += right * right;
    }
    if norm_a <= f32::EPSILON || norm_b <= f32::EPSILON {
        return None;
    }
    Some(dot / (norm_a.sqrt() * norm_b.sqrt()))
}

fn distinct_effective_cluster_ids(conn: &Connection, asset_id: i64) -> rusqlite::Result<Vec<i64>> {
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

fn find_or_create_face_cluster(
    conn: &Connection,
    embedding_model: Option<&str>,
    embedding_blob: &[u8],
    representative_asset_id: i64,
    now: i64,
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

    let mut best: Option<(i64, f32)> = None;
    let mut stmt = conn.prepare(
        r#"
        SELECT id, embedding
        FROM photo_face_clusters
        WHERE status = 'active'
          AND (
            embedding_model = ?1 OR (embedding_model IS NULL AND ?1 IS NULL)
          )
          AND embedding IS NOT NULL
        "#,
    )?;
    let rows = stmt.query_map(params![embedding_model], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?))
    })?;
    for row in rows {
        let (cluster_id, cluster_blob) = row?;
        let Some(cluster_embedding) = blob_to_f32_vec(&cluster_blob) else {
            continue;
        };
        let Some(score) = cosine_similarity(&embedding, &cluster_embedding) else {
            continue;
        };
        if best.map_or(true, |(_, best_score)| score > best_score) {
            best = Some((cluster_id, score));
        }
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

fn create_face_cluster(
    conn: &Connection,
    embedding_model: Option<&str>,
    embedding_blob: &[u8],
    representative_asset_id: i64,
    now: i64,
) -> rusqlite::Result<i64> {
    let raw = uuid::Uuid::new_v4().simple().to_string();
    let cluster_key = format!("face_{}", &raw[..12]);
    conn.execute(
        r#"
        INSERT INTO photo_face_clusters (
            cluster_key, representative_asset_id, embedding_model, embedding,
            face_count, status, created_at, updated_at
        ) VALUES (?1, ?2, ?3, ?4, 0, 'active', ?5, ?5)
        "#,
        params![
            cluster_key,
            representative_asset_id,
            embedding_model,
            embedding_blob,
            now
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

fn recalculate_face_cluster(conn: &Connection, cluster_id: i64, now: i64) -> rusqlite::Result<()> {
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

fn load_asset_cluster_keys(conn: &Connection, asset_id: i64) -> rusqlite::Result<Vec<String>> {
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

fn refresh_similarity_for_asset(
    conn: &Connection,
    asset_id: i64,
    now: i64,
) -> rusqlite::Result<Option<i64>> {
    let current = conn
        .query_row(
            r#"
            SELECT
                perceptual_hash,
                image_embedding,
                width,
                height,
                COALESCE(CAST(strftime('%s', captured_at) AS INTEGER), modified_at)
            FROM photo_assets
            WHERE id = ?1
            "#,
            params![asset_id],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<Vec<u8>>>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                ))
            },
        )
        .optional()?;
    delete_pending_similarity_groups_for_asset(conn, asset_id)?;
    let Some((Some(phash), image_embedding_blob, width, height, Some(anchor_time))) = current
    else {
        return Ok(None);
    };
    let image_embedding = image_embedding_blob
        .as_ref()
        .and_then(|blob| blob_to_f32_vec(blob));

    let mut candidates = Vec::new();
    let mut sql = String::from(
        r#"
        SELECT
            id,
            perceptual_hash,
            image_embedding,
            width,
            height,
            COALESCE(CAST(strftime('%s', captured_at) AS INTEGER), modified_at)
        FROM photo_assets
        WHERE id != ?1
          AND perceptual_hash IS NOT NULL
        "#,
    );
    let mut params_vec: Vec<Box<dyn ToSql>> = vec![Box::new(asset_id)];
    sql.push_str(" AND COALESCE(CAST(strftime('%s', captured_at) AS INTEGER), modified_at) BETWEEN ?2 AND ?3");
    params_vec.push(Box::new(anchor_time - SIMILARITY_TIME_WINDOW_SECONDS));
    params_vec.push(Box::new(anchor_time + SIMILARITY_TIME_WINDOW_SECONDS));
    sql.push_str(" LIMIT 200");

    let params_ref = params_vec.iter().map(|p| &**p);
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(params_ref), |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, Option<Vec<u8>>>(2)?,
            row.get::<_, Option<i64>>(3)?,
            row.get::<_, Option<i64>>(4)?,
        ))
    })?;
    for row in rows {
        let (
            candidate_id,
            candidate_hash,
            candidate_embedding_blob,
            candidate_width,
            candidate_height,
        ) = row?;
        let Some(candidate_hash) = candidate_hash else {
            continue;
        };
        if !aspect_ratio_similar(width, height, candidate_width, candidate_height) {
            continue;
        }
        let embedding_score = match (&image_embedding, candidate_embedding_blob.as_ref()) {
            (Some(left), Some(blob)) => blob_to_f32_vec(blob)
                .and_then(|right| cosine_similarity(left, &right))
                .filter(|score| *score >= SIMILARITY_EMBEDDING_CONFIRM_THRESHOLD),
            _ => None,
        };
        let score = perceptual_similarity_score(&phash, &candidate_hash, embedding_score);
        if let Some(score) = score {
            candidates.push((candidate_id, score));
        }
    }

    if candidates.is_empty() {
        return Ok(None);
    }

    candidates.sort_by(|left, right| right.1.total_cmp(&left.1));
    let top_candidates: Vec<(i64, f32)> = candidates.into_iter().take(20).collect();
    let mut member_ids: HashSet<i64> = top_candidates.iter().map(|(id, _)| *id).collect();
    member_ids.insert(asset_id);

    // 1↔2 の双方向登録で同一ペアが2グループ表示されるのを防ぐ:
    // 既存 pending グループが新メンバー集合を包含していれば作成をスキップし、
    // 逆に既存側が部分集合なら新グループで置き換える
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

    let best_score = top_candidates
        .first()
        .map(|(_, score)| *score as f64)
        .unwrap_or(0.0);
    let hash_prefix = perceptual_hash_key(&phash).unwrap_or_else(|| {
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
    Ok(Some(group_id))
}

fn delete_pending_similarity_groups_for_asset(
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

fn perceptual_similarity_score(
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

fn hamming_perceptual_hash(left: &str, right: &str) -> Option<(String, u32)> {
    let (left_algorithm, left_bits) = parse_perceptual_hash(left)?;
    let (right_algorithm, right_bits) = parse_perceptual_hash(right)?;
    if left_algorithm != right_algorithm {
        return None;
    }
    Some((left_algorithm, (left_bits ^ right_bits).count_ones()))
}

fn parse_perceptual_hash(value: &str) -> Option<(String, u64)> {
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

fn perceptual_hash_key(value: &str) -> Option<String> {
    let (algorithm, bits) = parse_perceptual_hash(value)?;
    Some(format!("{}_{:012x}", algorithm, bits >> 16))
}

fn aspect_ratio_similar(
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

fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn bool_to_i64(value: bool) -> i64 {
    if value {
        1
    } else {
        0
    }
}

fn clean_optional(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn like_pattern(value: &str) -> String {
    format!("%{}%", value.replace('%', "\\%").replace('_', "\\_"))
}

fn inclusive_date_upper_bound(value: String) -> String {
    if value.len() == 10 && value.as_bytes().get(4) == Some(&b'-') {
        format!("{value}T23:59:59.999999")
    } else {
        value
    }
}

fn normalize_index_mode(mode: &str) -> String {
    match mode.trim().to_ascii_lowercase().as_str() {
        "whitelist" => "whitelist".to_string(),
        _ => "blacklist".to_string(),
    }
}

fn index_default_enabled(mode: &str) -> bool {
    normalize_index_mode(mode) != "whitelist"
}

fn append_user_index_filter(
    sql: &mut String,
    params: &mut Vec<Box<dyn ToSql>>,
    uid: u32,
    prefix: &str,
) {
    let extension_col = format!("{prefix}extension");
    let path_col = format!("{prefix}virtual_path");
    sql.push_str(&format!(
        r#"
        AND COALESCE(
            (
                SELECT er.enabled
                FROM photo_user_index_extension_rules er
                WHERE er.uid = ? AND er.extension = LOWER({extension_col})
                LIMIT 1
            ),
            CASE COALESCE(
                (SELECT s.mode FROM photo_user_index_settings s WHERE s.uid = ?),
                'blacklist'
            ) WHEN 'whitelist' THEN 0 ELSE 1 END
        ) != 0
        "#
    ));
    params.push(Box::new(uid as i64));
    params.push(Box::new(uid as i64));

    sql.push_str(&format!(
        r#"
        AND COALESCE(
            (
                SELECT dr.enabled
                FROM photo_user_index_dir_rules dr
                WHERE dr.uid = ?
                  AND (
                    dr.path = '/'
                    OR {path_col} = dr.path
                    OR substr({path_col}, 1, length(dr.path) + 1) = dr.path || '/'
                  )
                ORDER BY length(dr.path) DESC
                LIMIT 1
            ),
            CASE COALESCE(
                (SELECT s.mode FROM photo_user_index_settings s WHERE s.uid = ?),
                'blacklist'
            ) WHEN 'whitelist' THEN 0 ELSE 1 END
        ) != 0
        "#
    ));
    params.push(Box::new(uid as i64));
    params.push(Box::new(uid as i64));
}

fn asset_index_visible_with_settings(
    settings: &PhotoUserIndexSettings,
    asset: &PhotoAsset,
) -> bool {
    let extension_enabled = PhotoStore::effective_index_extension_enabled(
        &settings.mode,
        &settings.extension_rules,
        &asset.extension,
    );
    let directory_enabled = effective_dir_enabled(
        &settings.mode,
        &settings.directory_rules,
        &asset_dir_path(&asset.virtual_path),
    );
    extension_enabled && directory_enabled
}

fn effective_dir_enabled(mode: &str, rules: &HashMap<String, bool>, path: &str) -> bool {
    let default_enabled = index_default_enabled(mode);
    let Some(mut current) = normalize_index_dir_path(path) else {
        return default_enabled;
    };
    loop {
        if let Some(enabled) = rules.get(&current) {
            return *enabled;
        }
        if current == "/" {
            return default_enabled;
        }
        current = parent_index_dir(&current);
    }
}

fn normalize_index_dir_path(path: &str) -> Option<String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed == "/" {
        return Some("/".to_string());
    }
    let joined = trimmed
        .trim_matches('/')
        .split('/')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("/");
    if joined.is_empty() {
        Some("/".to_string())
    } else {
        Some(format!("/{joined}"))
    }
}

fn normalize_index_extension(extension: &str) -> Option<String> {
    let value = extension
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase();
    if value.is_empty() {
        None
    } else {
        Some(value)
    }
}

fn asset_dir_path(path: &str) -> String {
    let normalized = normalize_index_dir_path(path).unwrap_or_else(|| "/".to_string());
    match normalized.rfind('/') {
        Some(0) | None => "/".to_string(),
        Some(index) => normalized[..index].to_string(),
    }
}

fn parent_index_dir(path: &str) -> String {
    if path == "/" {
        return "/".to_string();
    }
    match path.rfind('/') {
        Some(0) | None => "/".to_string(),
        Some(index) => path[..index].to_string(),
    }
}

fn asset_select_sql(tail: &str) -> String {
    format!(
        r#"
        SELECT {}
        FROM photo_assets
        {tail}
        "#,
        asset_select_columns("")
    )
}

fn asset_select_columns(prefix: &str) -> String {
    ASSET_SELECT_COLUMNS
        .iter()
        .map(|column| format!("{}{}", prefix, column))
        .collect::<Vec<_>>()
        .join(", ")
}

fn map_asset(row: &rusqlite::Row<'_>) -> rusqlite::Result<PhotoAsset> {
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
        captured_at: row.get(12)?,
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
        iso: row.get(23)?,
        f_number: row.get(24)?,
        exposure_time: row.get(25)?,
        focal_length: row.get(26)?,
        orientation: row.get(27)?,
        has_faces: row.get::<_, i64>(28)? != 0,
        face_count: row.get(29)?,
        photo_index_status: row.get(30)?,
        last_indexed_at: row.get(31)?,
        last_error: row.get(32)?,
        derivative_status: row.get(33)?,
        derivative_error: row.get(34)?,
        derivative_updated_at: row.get(35)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_legacy_root_id_schema() {
        let path = std::env::temp_dir().join(format!(
            "photo_store_migration_test_{}.db",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        {
            // 旧スキーマ (photo_roots + root_id 付き photo_assets) を再現する
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE photo_roots (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    root_ino INTEGER NOT NULL UNIQUE,
                    root_uuid TEXT,
                    virtual_path TEXT NOT NULL,
                    enabled INTEGER NOT NULL DEFAULT 1,
                    recursive INTEGER NOT NULL DEFAULT 1,
                    created_by INTEGER NOT NULL,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                INSERT INTO photo_roots VALUES (1, 1, NULL, '/', 1, 1, 0, 0, 0);
                CREATE TABLE photo_assets (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    root_id INTEGER NOT NULL,
                    file_uuid TEXT NOT NULL,
                    ino INTEGER NOT NULL,
                    virtual_path TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    media_type TEXT NOT NULL,
                    mime TEXT,
                    extension TEXT NOT NULL,
                    size INTEGER NOT NULL,
                    width INTEGER,
                    height INTEGER,
                    duration_ms INTEGER,
                    captured_at TEXT,
                    modified_at INTEGER,
                    gps_lat REAL,
                    gps_lon REAL,
                    gps_alt REAL,
                    place_label TEXT,
                    camera_make TEXT,
                    camera_model TEXT,
                    lens_model TEXT,
                    iso TEXT,
                    f_number TEXT,
                    exposure_time TEXT,
                    focal_length TEXT,
                    orientation TEXT,
                    image_embedding_model TEXT,
                    image_embedding BLOB,
                    perceptual_hash TEXT,
                    photo_index_task_id TEXT,
                    has_faces INTEGER NOT NULL DEFAULT 0,
                    face_count INTEGER NOT NULL DEFAULT 0,
                    photo_index_status TEXT NOT NULL DEFAULT 'metadata',
                    last_indexed_at INTEGER,
                    last_error TEXT,
                    derivative_status TEXT NOT NULL DEFAULT 'pending',
                    derivative_error TEXT,
                    derivative_updated_at INTEGER,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    UNIQUE(root_id, file_uuid)
                );
                INSERT INTO photo_assets (
                    id, root_id, file_uuid, ino, virtual_path, filename, media_type,
                    extension, size, created_at, updated_at
                ) VALUES
                    (10, 1, 'uuid-a', 100, '/photos/a.jpg', 'a.jpg', 'image', 'jpg', 1, 0, 0),
                    (11, 1, 'uuid-b', 101, '/photos/b.jpg', 'b.jpg', 'image', 'jpg', 1, 0, 0),
                    (12, 2, 'uuid-a', 100, '/photos/a.jpg', 'a.jpg', 'image', 'jpg', 1, 0, 0);
                CREATE TABLE photo_similarity_groups (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    root_id INTEGER NOT NULL,
                    group_key TEXT NOT NULL UNIQUE,
                    reason TEXT NOT NULL,
                    time_window_seconds INTEGER,
                    representative_asset_id INTEGER,
                    score REAL,
                    status TEXT NOT NULL DEFAULT 'pending',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    FOREIGN KEY(root_id) REFERENCES photo_roots(id) ON DELETE CASCADE
                );
                INSERT INTO photo_similarity_groups VALUES
                    (5, 1, 'legacy-group', 'near_duplicate', 60, 10, 0.9, 'pending', 0, 0);
                "#,
            )
            .unwrap();
        }

        let store = PhotoStore::new(path.clone()).unwrap();
        // root_id 重複 (uuid-a が root 1/2 の両方にある) は 1 行に畳まれ、id は維持
        let assets = store.list_all_assets().unwrap();
        assert_eq!(assets.len(), 2);
        assert_eq!(assets[0].id, 10);
        assert_eq!(assets[0].file_uuid, "uuid-a");
        assert_eq!(assets[1].id, 11);
        // 類似グループも root_id 抜きで引き継がれる
        let groups = store.list_similarity_groups(None, 10).unwrap();
        assert!(groups.iter().any(|g| g.id == 5));
        // photo_roots テーブルは消えている
        {
            let conn = store.conn.lock().unwrap();
            let count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='photo_roots'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(count, 0);
        }
        drop(store);
        let _ = std::fs::remove_file(&path);
    }

    fn test_asset_upsert(file_uuid: &str, ino: u64, filename: &str) -> PhotoAssetUpsert {
        PhotoAssetUpsert {
            file_uuid: file_uuid.to_string(),
            ino,
            virtual_path: format!("/photos/{filename}"),
            filename: filename.to_string(),
            media_type: "image".to_string(),
            mime: Some("image/jpeg".to_string()),
            extension: "jpg".to_string(),
            size: 2048,
            width: Some(1600),
            height: Some(1200),
            duration_ms: None,
            captured_at: Some("2026-07-06T12:00:00Z".to_string()),
            modified_at: Some(1_783_334_400),
            gps_lat: None,
            gps_lon: None,
            gps_alt: None,
            place_label: None,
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
            photo_index_status: "metadata".to_string(),
            last_error: None,
        }
    }

    #[test]
    fn geocode_metadata_is_persisted_on_photo_assets() {
        let store = PhotoStore::new(PathBuf::from(":memory:")).unwrap();
        let mut input = test_asset_upsert("tokyo", 100, "tokyo.jpg");
        input.gps_lat = Some(35.685_175);
        input.gps_lon = Some(139.752_8);
        let asset = store.upsert_asset(input).unwrap();
        assert!(asset.full_address.is_none());

        let cache_key = geocode_cache_key(35.685_175, 139.752_8);
        store
            .upsert_geocode_metadata(&PhotoGeocodeMetadata {
                cache_key,
                place_label: Some("東京都千代田区".to_string()),
                full_address: Some("東京都千代田区千代田1-1".to_string()),
                postal_code: Some("100-8111".to_string()),
            })
            .unwrap();

        let updated = store.get_asset(asset.id).unwrap().unwrap();
        assert_eq!(updated.place_label.as_deref(), Some("東京都千代田区"));
        assert_eq!(
            updated.full_address.as_deref(),
            Some("東京都千代田区千代田1-1")
        );
        assert_eq!(updated.postal_code.as_deref(), Some("100-8111"));
        assert!(store.list_place_geocode_candidates().unwrap().is_empty());
    }

    #[test]
    fn person_match_all_requires_every_person_in_the_same_asset() {
        let store = PhotoStore::new(PathBuf::from(":memory:")).unwrap();
        let together = store
            .upsert_asset(test_asset_upsert("together", 101, "together.jpg"))
            .unwrap();
        let alice_only = store
            .upsert_asset(test_asset_upsert("alice", 102, "alice.jpg"))
            .unwrap();
        let bob_only = store
            .upsert_asset(test_asset_upsert("bob", 103, "bob.jpg"))
            .unwrap();

        let now = unix_now();
        let conn = store.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO photo_face_clusters (cluster_key, created_at, updated_at) VALUES ('alice-cluster', ?1, ?1)",
            params![now],
        )
        .unwrap();
        let alice_cluster = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO photo_face_clusters (cluster_key, created_at, updated_at) VALUES ('bob-cluster', ?1, ?1)",
            params![now],
        )
        .unwrap();
        let bob_cluster = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO photo_people (display_name, normalized_name, created_at, updated_at) VALUES ('Alice', 'alice', ?1, ?1)",
            params![now],
        )
        .unwrap();
        let alice = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO photo_people (display_name, normalized_name, created_at, updated_at) VALUES ('Bob', 'bob', ?1, ?1)",
            params![now],
        )
        .unwrap();
        let bob = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO photo_person_clusters (person_id, cluster_id, created_at) VALUES (?1, ?2, ?3)",
            params![alice, alice_cluster, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO photo_person_clusters (person_id, cluster_id, created_at) VALUES (?1, ?2, ?3)",
            params![bob, bob_cluster, now],
        )
        .unwrap();
        for (asset_id, cluster_id) in [
            (together.id, alice_cluster),
            (together.id, alice_cluster),
            (together.id, bob_cluster),
            (alice_only.id, alice_cluster),
            (bob_only.id, bob_cluster),
        ] {
            conn.execute(
                "INSERT INTO photo_asset_faces (asset_id, cluster_id, bbox_x, bbox_y, bbox_w, bbox_h, created_at, updated_at) VALUES (?1, ?2, 0.1, 0.1, 0.2, 0.2, ?3, ?3)",
                params![asset_id, cluster_id, now],
            )
            .unwrap();
        }
        drop(conn);

        let any = store
            .list_assets(PhotoAssetQuery {
                person_ids: vec![alice, bob],
                limit: 20,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(any.len(), 3);

        let all = store
            .list_assets(PhotoAssetQuery {
                person_ids: vec![alice, bob],
                person_match_all: true,
                limit: 20,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].file_uuid, "together");

        let grouped_all = store
            .list_assets(PhotoAssetQuery {
                person_id_groups: vec![vec![alice], vec![bob]],
                limit: 20,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(grouped_all.len(), 1);
        assert_eq!(grouped_all[0].file_uuid, "together");
    }

    #[test]
    fn combined_metadata_filters_support_partial_place_or_camera_and_date_range() {
        let store = PhotoStore::new(PathBuf::from(":memory:")).unwrap();

        let mut chiba = test_asset_upsert("chiba", 201, "chiba.jpg");
        chiba.camera_make = Some("nubia".to_string());
        chiba.camera_model = Some("nubia Z80 Ultra".to_string());
        chiba.place_label = Some("日本, 千葉県, 千葉市, 千葉港".to_string());
        chiba.captured_at = Some("2026-05-10T12:00:00Z".to_string());
        store.upsert_asset(chiba).unwrap();

        let mut kanagawa = test_asset_upsert("kanagawa", 202, "kanagawa.jpg");
        kanagawa.camera_make = Some("Apple".to_string());
        kanagawa.camera_model = Some("iPhone 16 Pro".to_string());
        kanagawa.place_label = Some("日本, 神奈川県, 横浜市".to_string());
        kanagawa.captured_at = Some("2026-06-10T12:00:00Z".to_string());
        store.upsert_asset(kanagawa).unwrap();

        let mut tokyo = test_asset_upsert("tokyo", 203, "tokyo.jpg");
        tokyo.camera_make = Some("nubia".to_string());
        tokyo.camera_model = Some("nubia Z80 Ultra".to_string());
        tokyo.place_label = Some("日本, 東京都".to_string());
        tokyo.captured_at = Some("2025-05-10T12:00:00Z".to_string());
        store.upsert_asset(tokyo).unwrap();

        let place_or_camera_or = store
            .list_assets(PhotoAssetQuery {
                cameras: vec!["nubia Z80 Ultra".into(), "iPhone 16 Pro".into()],
                places: vec!["千葉県".into(), "神奈川県".into()],
                date_from: Some("2026-01-01".into()),
                date_to: Some("2026-12-31".into()),
                limit: 20,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            place_or_camera_or
                .iter()
                .map(|asset| asset.file_uuid.as_str())
                .collect::<HashSet<_>>(),
            HashSet::from(["chiba", "kanagawa"])
        );

        let camera_terms_all = store
            .list_assets(PhotoAssetQuery {
                cameras: vec!["nubia".into(), "Z80".into()],
                camera_match_all: true,
                places: vec!["千葉".into()],
                limit: 20,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(camera_terms_all.len(), 1);
        assert_eq!(camera_terms_all[0].file_uuid, "chiba");

        let rag_candidates_intersect_metadata = store
            .list_assets(PhotoAssetQuery {
                file_uuids: vec!["chiba".into(), "tokyo".into()],
                places: vec!["千葉県".into()],
                limit: 20,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(rag_candidates_intersect_metadata.len(), 1);
        assert_eq!(rag_candidates_intersect_metadata[0].file_uuid, "chiba");
    }

    #[test]
    fn load_similarity_items_reads_score_after_all_asset_columns() {
        let store = PhotoStore::new(PathBuf::from(":memory:")).unwrap();
        let asset = store
            .upsert_asset(test_asset_upsert("photo-1", 100, "photo-1.jpg"))
            .unwrap();
        let now = unix_now();
        let conn = store.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT INTO photo_similarity_groups (
                group_key, reason, time_window_seconds, representative_asset_id,
                score, status, created_at, updated_at
            ) VALUES ('test-group', 'near_duplicate', 60, ?1, 0.87, 'pending', ?2, ?2)
            "#,
            rusqlite::params![asset.id, now],
        )
        .unwrap();
        let group_id = conn.last_insert_rowid();
        conn.execute(
            r#"
            INSERT INTO photo_similarity_items (group_id, asset_id, score, rank, created_at)
            VALUES (?1, ?2, 0.87, 2, ?3)
            "#,
            rusqlite::params![group_id, asset.id, now],
        )
        .unwrap();

        let items = load_similarity_items(&conn, group_id).unwrap();

        assert_eq!(items.len(), 1);
        assert_eq!(items[0].asset.derivative_status, "pending");
        assert_eq!(items[0].score, Some(0.87));
        assert_eq!(items[0].rank, Some(2));
    }

    #[test]
    fn refresh_similarity_does_not_create_mirrored_duplicate_groups() {
        let store = PhotoStore::new(PathBuf::from(":memory:")).unwrap();
        let first = store
            .upsert_asset(test_asset_upsert("dup-a", 401, "dup-a.jpg"))
            .unwrap();
        let second = store
            .upsert_asset(test_asset_upsert("dup-b", 402, "dup-b.jpg"))
            .unwrap();
        {
            let conn = store.conn.lock().unwrap();
            conn.execute(
                "UPDATE photo_assets SET perceptual_hash = 'phash64:00000000000000ff'",
                [],
            )
            .unwrap();
        }

        let first_group = store.refresh_similarity_for_asset_by_id(first.id).unwrap();
        assert!(first_group.is_some());
        // 逆方向 (2 に対する類似として 1) は既存グループに包含されるので再利用される
        let second_group = store.refresh_similarity_for_asset_by_id(second.id).unwrap();
        assert_eq!(second_group, first_group);

        let conn = store.conn.lock().unwrap();
        let pending: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM photo_similarity_groups WHERE status = 'pending'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(pending, 1);
    }

    #[test]
    fn prune_removes_mirrored_duplicate_similarity_groups() {
        let store = PhotoStore::new(PathBuf::from(":memory:")).unwrap();
        let first = store
            .upsert_asset(test_asset_upsert("mirror-a", 501, "mirror-a.jpg"))
            .unwrap();
        let second = store
            .upsert_asset(test_asset_upsert("mirror-b", 502, "mirror-b.jpg"))
            .unwrap();
        let now = unix_now();
        {
            let conn = store.conn.lock().unwrap();
            conn.execute(
                "UPDATE photo_assets SET perceptual_hash = 'phash64:00000000000000ff'",
                [],
            )
            .unwrap();
            // 双方向登録で残ってしまった鏡像グループを再現する
            for (key, representative, other) in [
                ("mirror-group-a", first.id, second.id),
                ("mirror-group-b", second.id, first.id),
            ] {
                conn.execute(
                    r#"
                    INSERT INTO photo_similarity_groups (
                        group_key, reason, time_window_seconds, representative_asset_id,
                        score, status, created_at, updated_at
                    ) VALUES (?1, 'near_duplicate', 3600, ?2, 0.9, 'pending', ?3, ?3)
                    "#,
                    params![key, representative, now],
                )
                .unwrap();
                let group_id = conn.last_insert_rowid();
                for (asset_id, rank) in [(representative, 0), (other, 1)] {
                    conn.execute(
                        r#"
                        INSERT INTO photo_similarity_items (group_id, asset_id, score, rank, created_at)
                        VALUES (?1, ?2, 0.9, ?3, ?4)
                        "#,
                        params![group_id, asset_id, rank, now],
                    )
                    .unwrap();
                }
            }
        }

        let groups = store.list_similarity_groups(None, 10).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].items.len(), 2);
    }

    #[test]
    fn photo_album_crud_preserves_order_and_isolates_owners() {
        let store = PhotoStore::new(PathBuf::from(":memory:")).unwrap();
        let first = store
            .upsert_asset(test_asset_upsert("album-first", 301, "first.jpg"))
            .unwrap();
        let second = store
            .upsert_asset(test_asset_upsert("album-second", 302, "second.jpg"))
            .unwrap();

        let album = store
            .create_album(1000, "旅行".to_string(), Some("夏休み".to_string()))
            .unwrap();
        assert_eq!(album.item_count, 0);
        assert!(store.get_album(album.id, 2000).unwrap().is_none());
        assert!(store.list_albums(2000, 20, 0).unwrap().is_empty());

        assert_eq!(
            store
                .add_album_items(album.id, 1000, &[second.id, first.id, second.id])
                .unwrap(),
            2
        );
        assert_eq!(
            store.add_album_items(album.id, 1000, &[second.id]).unwrap(),
            0
        );
        let assets = store.list_album_assets(album.id, 1000, 20, 0).unwrap();
        assert_eq!(
            assets.iter().map(|asset| asset.id).collect::<Vec<_>>(),
            vec![second.id, first.id]
        );
        assert_eq!(
            store.list_album_asset_ids(album.id, 1000).unwrap(),
            vec![second.id, first.id]
        );
        let scoped_assets = store
            .list_assets(PhotoAssetQuery {
                album_id: Some(album.id),
                album_owner_uid: Some(1000),
                limit: 20,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            scoped_assets
                .iter()
                .map(|asset| asset.id)
                .collect::<HashSet<_>>(),
            HashSet::from([first.id, second.id])
        );
        assert!(store
            .list_assets(PhotoAssetQuery {
                album_id: Some(album.id),
                album_owner_uid: Some(2000),
                limit: 20,
                ..Default::default()
            })
            .unwrap()
            .is_empty());

        // No explicit cover set: defaults to the first item in the album.
        let defaulted = store.get_album(album.id, 1000).unwrap().unwrap();
        assert_eq!(defaulted.cover_asset_id, Some(second.id));

        let covered = store
            .set_album_cover(album.id, 1000, Some(first.id))
            .unwrap()
            .unwrap();
        assert_eq!(covered.cover_asset_id, Some(first.id));
        assert!(store
            .set_album_cover(album.id, 2000, Some(second.id))
            .unwrap()
            .is_none());

        // Clearing the explicit cover falls back to the default again.
        let cleared = store
            .set_album_cover(album.id, 1000, None)
            .unwrap()
            .unwrap();
        assert_eq!(cleared.cover_asset_id, Some(second.id));

        store
            .set_album_cover(album.id, 1000, Some(second.id))
            .unwrap()
            .unwrap();
        assert_eq!(
            store
                .remove_album_items(album.id, 1000, &[second.id])
                .unwrap(),
            1
        );
        // Removing the explicit cover falls back to the remaining first item.
        let after_remove = store.get_album(album.id, 1000).unwrap().unwrap();
        assert_eq!(after_remove.cover_asset_id, Some(first.id));
        assert_eq!(after_remove.item_count, 1);

        store.delete_asset(first.id).unwrap();
        assert_eq!(
            store.get_album(album.id, 1000).unwrap().unwrap().item_count,
            0
        );
        assert!(store.delete_album(album.id, 1000).unwrap());
        assert!(store.get_album(album.id, 1000).unwrap().is_none());
    }

    #[test]
    fn person_groups_support_multiple_memberships_parents_and_unbounded_depth() {
        let store = PhotoStore::new(PathBuf::from(":memory:")).unwrap();
        let alice = store
            .create_person("Alice".to_string(), Vec::new(), Vec::new())
            .unwrap();
        let root_family = store
            .create_person_group("Family".to_string(), None, Vec::new(), vec![alice.id])
            .unwrap();
        let root_friends = store
            .create_person_group("Friends".to_string(), None, Vec::new(), vec![alice.id])
            .unwrap();
        let child = store
            .create_person_group(
                "Tokyo".to_string(),
                None,
                vec![root_family.id, root_friends.id],
                Vec::new(),
            )
            .unwrap();
        let grandchild = store
            .create_person_group("School".to_string(), None, vec![child.id], Vec::new())
            .unwrap();

        let groups = store.list_person_groups().unwrap();
        let loaded_child = groups.iter().find(|group| group.id == child.id).unwrap();
        assert_eq!(
            loaded_child.parent_group_ids,
            vec![root_family.id, root_friends.id]
        );
        assert_eq!(
            groups
                .iter()
                .filter(|group| { group.members.contains(&alice.id) })
                .count(),
            2
        );

        let cycle =
            store.update_person_group(root_family.id, None, None, Some(vec![grandchild.id]), None);
        assert!(cycle.is_err());
        assert!(cycle.unwrap_err().to_string().contains("cycle"));

        assert!(store.delete_person_group(child.id).unwrap());
        let groups = store.list_person_groups().unwrap();
        let loaded_grandchild = groups
            .iter()
            .find(|group| group.id == grandchild.id)
            .unwrap();
        assert!(loaded_grandchild.parent_group_ids.is_empty());
        assert!(store
            .list_people()
            .unwrap()
            .iter()
            .any(|person| person.id == alice.id));
    }

    #[test]
    fn exclusive_person_group_actions_move_members_between_groups() {
        let store = PhotoStore::new(PathBuf::from(":memory:")).unwrap();
        let alice = store
            .create_person("Alice".to_string(), Vec::new(), Vec::new())
            .unwrap();
        let bob = store
            .create_person("Bob".to_string(), Vec::new(), Vec::new())
            .unwrap();
        let first = store
            .create_person_group("First".to_string(), None, Vec::new(), vec![alice.id])
            .unwrap();
        let second = store
            .create_person_group("Second".to_string(), None, Vec::new(), vec![bob.id])
            .unwrap();

        store
            .move_people_to_person_group(second.id, vec![alice.id])
            .unwrap()
            .unwrap();
        let groups = store.list_person_groups().unwrap();
        assert!(groups.iter().all(|group| group.id != first.id));
        let loaded_second = groups.iter().find(|group| group.id == second.id).unwrap();
        assert!(loaded_second.members.contains(&alice.id));
        assert!(loaded_second.members.contains(&bob.id));

        let third = store
            .create_person_group_with_exclusive_members(
                "Third".to_string(),
                None,
                Vec::new(),
                vec![alice.id, bob.id],
            )
            .unwrap();
        let groups = store.list_person_groups().unwrap();
        assert!(groups.iter().all(|group| group.id != second.id));
        assert_eq!(
            groups
                .iter()
                .find(|group| group.id == third.id)
                .unwrap()
                .members
                .len(),
            2
        );

        let fourth = store
            .create_person_group("Fourth".to_string(), None, Vec::new(), Vec::new())
            .unwrap();
        store
            .update_person_group_with_exclusive_members(
                fourth.id,
                None,
                None,
                None,
                Some(vec![alice.id]),
            )
            .unwrap()
            .unwrap();
        let groups = store.list_person_groups().unwrap();
        assert_eq!(
            groups
                .iter()
                .filter(|group| group.members.contains(&alice.id))
                .count(),
            1
        );
        assert!(groups
            .iter()
            .find(|group| group.id == fourth.id)
            .unwrap()
            .members
            .contains(&alice.id));
        assert!(groups
            .iter()
            .find(|group| group.id == third.id)
            .unwrap()
            .members
            .contains(&bob.id));

        store
            .unassign_people_from_person_groups(vec![bob.id])
            .unwrap();
        let groups = store.list_person_groups().unwrap();
        assert!(groups.iter().all(|group| group.id != third.id));
        assert_eq!(
            groups
                .iter()
                .filter(|group| group.members.contains(&bob.id))
                .count(),
            0
        );

        let unnamed = store
            .create_unnamed_person("face_internal".to_string(), Vec::new(), Vec::new())
            .unwrap();
        assert!(unnamed.is_unnamed);
        assert!(!alice.is_unnamed);
        let renamed = store
            .update_person(
                unnamed.id,
                Some("Named person".to_string()),
                None,
                None,
                None,
            )
            .unwrap()
            .unwrap();
        assert!(!renamed.is_unnamed);
    }

    #[test]
    fn face_correction_actions_release_connection_before_reloading_results() {
        let store = PhotoStore::new(PathBuf::from(":memory:")).unwrap();
        let asset = store
            .upsert_asset(test_asset_upsert(
                "face-corrections",
                501,
                "face-corrections.jpg",
            ))
            .unwrap();
        let now = unix_now();
        let (cluster_ids, face_ids) = {
            let conn = store.conn.lock().unwrap();
            let mut cluster_ids = Vec::new();
            let mut face_ids = Vec::new();
            for index in 0..3 {
                conn.execute(
                    "INSERT INTO photo_face_clusters (cluster_key, created_at, updated_at) VALUES (?1, ?2, ?2)",
                    params![format!("correction-cluster-{index}"), now],
                )
                .unwrap();
                let cluster_id = conn.last_insert_rowid();
                conn.execute(
                    "INSERT INTO photo_asset_faces (asset_id, cluster_id, bbox_x, bbox_y, bbox_w, bbox_h, created_at, updated_at) VALUES (?1, ?2, 0.1, 0.1, 0.2, 0.2, ?3, ?3)",
                    params![asset.id, cluster_id, now],
                )
                .unwrap();
                cluster_ids.push(cluster_id);
                face_ids.push(conn.last_insert_rowid());
            }
            (cluster_ids, face_ids)
        };

        let confirmed = store
            .set_face_manual_status(face_ids[0], "confirmed", 1000, None)
            .unwrap()
            .unwrap();
        assert_eq!(confirmed.manual_status, "confirmed");

        let moved = store
            .move_face_to_cluster(face_ids[0], Some(cluster_ids[1]), 1000, None)
            .unwrap()
            .unwrap();
        assert_eq!(moved.effective_cluster_id, Some(cluster_ids[1]));

        let merged = store
            .merge_clusters(cluster_ids[1], vec![cluster_ids[2]], 1000, None)
            .unwrap()
            .unwrap();
        assert_eq!(merged.id, cluster_ids[1]);

        let split = store
            .split_faces(vec![face_ids[0]], 1000, None)
            .unwrap()
            .unwrap();
        assert_ne!(split.id, cluster_ids[1]);
        assert_eq!(split.face_count, 1);
        assert_eq!(store.list_asset_faces(asset.id).unwrap().len(), 3);
    }

    #[test]
    fn assigning_a_face_cluster_moves_it_between_people() {
        let store = PhotoStore::new(PathBuf::from(":memory:")).unwrap();
        let now = unix_now();
        let cluster_id = {
            let conn = store.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO photo_face_clusters (cluster_key, created_at, updated_at) VALUES ('movable-cluster', ?1, ?1)",
                params![now],
            )
            .unwrap();
            conn.last_insert_rowid()
        };
        let alice = store
            .create_person("Alice".to_string(), Vec::new(), vec![cluster_id])
            .unwrap();
        let bob = store
            .create_person("Bob".to_string(), Vec::new(), vec![cluster_id])
            .unwrap();

        let people = store.list_people().unwrap();
        assert!(people
            .iter()
            .find(|person| person.id == alice.id)
            .unwrap()
            .cluster_ids
            .is_empty());
        assert_eq!(
            people
                .iter()
                .find(|person| person.id == bob.id)
                .unwrap()
                .cluster_ids,
            vec![cluster_id]
        );

        store
            .assign_cluster_to_person(alice.id, cluster_id, "confirmed")
            .unwrap();
        let people = store.list_people().unwrap();
        assert_eq!(
            people
                .iter()
                .find(|person| person.id == alice.id)
                .unwrap()
                .cluster_ids,
            vec![cluster_id]
        );
        assert!(people
            .iter()
            .find(|person| person.id == bob.id)
            .unwrap()
            .cluster_ids
            .is_empty());
    }

    #[test]
    fn perceptual_similarity_requires_hash_gate_for_phash() {
        assert!(perceptual_similarity_score(
            "phash64:ffffffffffffffff",
            "phash64:0000000000000000",
            Some(1.0),
        )
        .is_none());

        assert!(perceptual_similarity_score(
            "phash64:ffffffffffffffff",
            "phash64:fffffffffffffff0",
            None,
        )
        .is_some());

        assert!(perceptual_similarity_score(
            "phash64:ffffffffffffffff",
            "phash64:ffffffffffffff00",
            None,
        )
        .is_none());

        assert!(perceptual_similarity_score(
            "phash64:ffffffffffffffff",
            "phash64:ffffffffffffff00",
            Some(SIMILARITY_EMBEDDING_CONFIRM_THRESHOLD),
        )
        .is_some());
    }

    #[test]
    fn perceptual_similarity_treats_legacy_hashes_as_strict_only() {
        assert!(
            perceptual_similarity_score("ffffffffffffffff", "fffffffffffffffe", None).is_some()
        );
        assert!(
            perceptual_similarity_score("ffffffffffffffff", "fffffffffffffff0", Some(1.0))
                .is_none()
        );
        assert!(hamming_perceptual_hash("ffffffffffffffff", "phash64:ffffffffffffffff").is_none());
    }

    #[test]
    fn aspect_ratio_filter_allows_unknowns_and_rejects_clear_mismatch() {
        assert!(aspect_ratio_similar(Some(4000), Some(3000), None, None));
        assert!(aspect_ratio_similar(
            Some(4000),
            Some(3000),
            Some(2000),
            Some(1500)
        ));
        assert!(!aspect_ratio_similar(
            Some(4000),
            Some(3000),
            Some(3000),
            Some(4000)
        ));
    }
}
