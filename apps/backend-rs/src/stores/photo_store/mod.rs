use crate::common::media_values::{
    capture_epoch, capture_epoch_upper_bound, capture_text, format_exposure_time,
    format_f_number, format_focal_length, format_iso,
};
use crate::common::embedding_profile;
use crate::stores::db::Database;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, ToSql};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;


mod assets;
pub(crate) use assets::NO_VIDEO_STREAM;
mod albums;
mod faces;
mod people;
mod similarity;
mod places;
mod search;
mod settings;
mod sql;

// Private glob imports, not re-exports: they put every submodule's helpers in
// scope here, and each submodule's `use super::*` picks them back up — so the
// modules can call each other exactly as they did when this was one file,
// without widening anything beyond `photo_store`.
use assets::*;
use faces::*;
use settings::*;
use similarity::*;
use sql::*;

pub use assets::{AssetVisibilityFilter, CatalogScope, RemovedPhoto};
pub use faces::FACE_CLUSTERS_PAGE_MAX;
pub(crate) use faces::prune_empty_clusters;
pub use similarity::SIMILARITY_GROUPS_PAGE_MAX;
pub use people::GroupsToLeave;
pub use search::{ClipPublishRow, SearchMark, VectorMark};


// photo root 概念は廃止。写真インデックスは (photo explorer 有効時)
// オブジェクトストレージ上の全メディアを常に対象とする。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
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
    pub face_count: i64,
    pub photo_index_status: String,
    pub last_indexed_at: Option<i64>,
    pub last_error: Option<String>,
    pub derivative_status: String,
    pub derivative_error: Option<String>,
    pub derivative_updated_at: Option<i64>,
    /// The content version its media metadata was read from; -1 when there
    /// is none yet.
    #[serde(default, skip_serializing)]
    #[cfg_attr(test, ts(skip))]
    pub source_version: i64,
}

impl PhotoAsset {
    /// The bus's word that this photo changed, and why.
    pub fn changed(&self, reason: crate::common::event::AssetChange) -> crate::common::event::PhotoEvent {
        crate::common::event::PhotoEvent::AssetChanged {
            asset_id: self.id,
            ino: self.ino,
            file_uuid: self.file_uuid.clone(),
            virtual_path: self.virtual_path.clone(),
            media_type: self.media_type.clone(),
            status: self.photo_index_status.clone(),
            reason,
        }
    }
}

#[derive(Debug, Clone)]
pub struct PhotoGeocodeMetadata {
    pub cache_key: String,
    pub place_label: Option<String>,
    pub full_address: Option<String>,
    pub postal_code: Option<String>,
}

/// What a write of the photo store fails with that its caller answers
/// otherwise than a broken database.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PhotoStoreError {
    /// A person of that name already exists for the same creator (SD-26). The
    /// message holds nothing of the store's: the SQL error it replaces named
    /// the column of every person's names (SD-26).
    PersonNameTaken,
    /// The photo is not in the store: deleted since the caller looked.
    AssetGone,
    /// The file was written since the photo was read for its analysis: what
    /// was found is of a content that is no more.
    AnalysisOvertaken,
    /// A face cluster a person was to have is not in the store: merged or
    /// tidied away since the caller looked. Nothing was changed.
    ClusterGone,
}

impl PhotoStoreError {
    /// `error` is this one.
    pub fn is(error: &(dyn std::error::Error + 'static), which: Self) -> bool {
        error.downcast_ref::<Self>() == Some(&which)
    }
}

impl std::fmt::Display for PhotoStoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::PersonNameTaken => write!(f, "a person with that name already exists"),
            Self::AssetGone => write!(f, "photo asset not found"),
            Self::AnalysisOvertaken => write!(f, "the file was written since it was analysed"),
            Self::ClusterGone => write!(f, "face cluster not found"),
        }
    }
}

impl std::error::Error for PhotoStoreError {}

/// What `upsert_asset` stores of a photo. The row is keyed by the file's
/// inode; everything else about the file (its name, size, EXIF) lives in
/// `media_metadata` and the photo views read it there.
#[derive(Debug, Clone)]
pub struct PhotoAssetUpsert {
    pub ino: u64,
    pub extension: String,
}

impl PhotoAssetUpsert {
    pub fn from_media_metadata(metadata: &crate::stores::media_metadata::MediaMetadata) -> Self {
        Self {
            ino: metadata.ino,
            extension: metadata.extension.clone(),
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
    pub file_uuid: Option<String>,
    pub ino: Option<u64>,
    /// The content version the photo was read as (`PhotoAsset::source_version`).
    pub source_version: Option<i64>,
    pub status: Option<String>,
    pub error: Option<String>,
    pub image_embedding_model: Option<String>,
    pub image_embedding: Option<Vec<f32>>,
    /// One vector per kept keyframe, for a video. Empty for a still, whose
    /// single vector is `image_embedding` and needs no timestamp.
    #[serde(default)]
    pub frame_embeddings: Vec<FrameEmbedding>,
    pub perceptual_hash: Option<String>,
    /// `None`: face detection did not run, failed, or is switched off, and
    /// the faces on record (with the manual work on them) stay. `Some([])`:
    /// it ran and found nobody. A plain `Vec` could not tell the two apart,
    /// so a failed or skipped detector wiped them (PA-24).
    #[serde(default)]
    pub faces: Option<Vec<PhotoIndexFaceInput>>,
    /// Whether the CLIP stage (vector, perceptual hash) ran; when it did not,
    /// the vector and hash on record stay. Left out, it reads as "ran" when
    /// any of its outputs is present, which is what a caller of the HTTP
    /// endpoint sends.
    #[serde(default)]
    pub clip_analyzed: Option<bool>,
}

/// See [`PhotoStore::analyses_on_record`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnalysisOnRecord {
    pub image_embedding_model: Option<String>,
    pub faces_analyzed: bool,
    /// The content version it is of; none: not analysed.
    pub analyzed_version: Option<i64>,
}

/// The most faces taken from one image's analysis. A crowd has hundreds; the
/// result of an AI worker that was taken over could have millions, each one
/// matched against every cluster of its owner inside the one write
/// transaction (SD-28).
pub const MAX_FACES_PER_IMAGE: usize = 256;

/// The most per-moment vectors taken for one video.
pub const MAX_FRAME_EMBEDDINGS: usize = 512;

/// Longest perceptual hash and detector id taken as they are.
const MAX_HASH_CHARS: usize = 128;

/// An embedding the model could have produced: not empty, not longer than
/// [`crate::common::photo_embedding::MAX_EMBEDDING_DIM`], all finite.
fn plausible_embedding(vector: &[f32]) -> bool {
    !vector.is_empty()
        && vector.len() <= crate::common::photo_embedding::MAX_EMBEDDING_DIM
        && vector.iter().all(|value| value.is_finite())
}

impl PhotoIndexFaceInput {
    /// A box inside the image, in ratios of its width and height (the AI
    /// worker clips the detector's box and divides by the image's size), with
    /// a size. Anything else is not a face's box (SD-28).
    fn has_plausible_box(&self) -> bool {
        const SLACK: f64 = 0.01;
        let finite = [self.bbox_x, self.bbox_y, self.bbox_w, self.bbox_h].iter().all(|v| v.is_finite());
        finite
            && (0.0..=1.0).contains(&self.bbox_x)
            && (0.0..=1.0).contains(&self.bbox_y)
            && self.bbox_w > 0.0
            && self.bbox_h > 0.0
            && self.bbox_x + self.bbox_w <= 1.0 + SLACK
            && self.bbox_y + self.bbox_h <= 1.0 + SLACK
    }
}

impl PhotoIndexResult {
    /// Hold what an AI worker sent to what it can be (SD-28): the vectors to
    /// a plausible length and finite, the faces to a plausible box and to
    /// [`MAX_FACES_PER_IMAGE`] (the first of them, in the detector's order:
    /// manual work follows a face by that order and its embedding), the
    /// per-moment vectors to [`MAX_FRAME_EMBEDDINGS`]. A result with a
    /// vector that is not one is refused.
    pub fn check(&mut self) -> Result<(), String> {
        if self.image_embedding.as_deref().is_some_and(|vector| !plausible_embedding(vector)) {
            return Err("photo index result has an image embedding no model produced".to_string());
        }
        if self.perceptual_hash.as_deref().is_some_and(|hash| hash.chars().count() > MAX_HASH_CHARS) {
            return Err("photo index result has a perceptual hash that is too long".to_string());
        }
        if self.frame_embeddings.len() > MAX_FRAME_EMBEDDINGS
            || self.frame_embeddings.iter().any(|frame| !plausible_embedding(&frame.embedding))
        {
            return Err("photo index result has moment embeddings no model produced".to_string());
        }
        if let Some(faces) = self.faces.as_mut() {
            faces.retain(PhotoIndexFaceInput::has_plausible_box);
            faces.truncate(MAX_FACES_PER_IMAGE);
            for face in faces.iter_mut() {
                if face.embedding.as_deref().is_some_and(|vector| !plausible_embedding(vector)) {
                    return Err("photo index result has a face embedding no model produced".to_string());
                }
                face.confidence = face.confidence.filter(|confidence| confidence.is_finite());
                face.detector_face_id =
                    face.detector_face_id.take().map(|id| id.chars().take(MAX_HASH_CHARS).collect());
            }
        }
        Ok(())
    }

    pub fn clip_ran(&self) -> bool {
        self.clip_analyzed.unwrap_or(
            self.image_embedding_model.is_some()
                || self.image_embedding.is_some()
                || self.perceptual_hash.is_some(),
        )
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PhotoIndexApplySummary {
    pub asset: PhotoAsset,
    pub face_count: usize,
}

/// The path a viewer can see for a photo, and so the one a word typed by
/// that viewer may be matched against.
///
/// A public share answers with the path inside the share only
/// (`api::shares::share_relative_photo_path`). Matching the typed word
/// against the absolute path made the folders above the share an oracle: a
/// word that names one finds the photos, and a word that does not finds none
/// (security-review-2026-10-12.md SE-5).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum PathMatch {
    /// The whole path: the signed-in user's own gallery.
    #[default]
    Absolute,
    /// The path below a shared folder. A photo whose path is not below it
    /// (a hard link named elsewhere) shows its file name alone.
    BelowRoot(String),
    /// No folders at all, as for an album: the file name alone.
    Hidden,
}

impl PathMatch {
    /// The path text a word is matched against, as [`Self::sql_expression`]
    /// selects it in SQL.
    pub fn visible_path<'a>(&self, virtual_path: &'a str, filename: &'a str) -> &'a str {
        match self {
            Self::Absolute => virtual_path,
            Self::Hidden => filename,
            Self::BelowRoot(root) => {
                let root = root.trim_end_matches('/');
                if root.is_empty() {
                    return virtual_path.trim_start_matches('/');
                }
                match virtual_path
                    .strip_prefix(root)
                    .and_then(|rest| rest.strip_prefix('/'))
                {
                    Some(rest) if !rest.is_empty() => rest,
                    _ => filename,
                }
            }
        }
    }

    /// The SQL for [`Self::visible_path`] over the view's `virtual_path` and
    /// `filename`, with the values it binds, in order. Lengths are in
    /// characters, as SQLite's `substr` counts them.
    pub fn sql_expression(&self) -> (String, Vec<Box<dyn ToSql>>) {
        match self {
            Self::Absolute => ("virtual_path".to_string(), Vec::new()),
            Self::Hidden => ("filename".to_string(), Vec::new()),
            Self::BelowRoot(root) => {
                let root = root.trim_end_matches('/');
                if root.is_empty() {
                    return ("substr(virtual_path, 2)".to_string(), Vec::new());
                }
                let below = root.chars().count() as i64 + 1;
                (
                    "CASE WHEN substr(virtual_path, 1, ?) = ? AND length(virtual_path) > ? \
                     THEN substr(virtual_path, ?) ELSE filename END"
                        .to_string(),
                    vec![
                        Box::new(below),
                        Box::new(format!("{root}/")),
                        Box::new(below),
                        Box::new(below + 1),
                    ],
                )
            }
        }
    }
}

/// Whether a filter's values must all match (`all`) or one is enough (`any`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Match {
    #[default]
    #[serde(alias = "or")]
    Any,
    #[serde(alias = "and")]
    All,
}

/// What a photo list or search narrows to: the filter bar, a person's or a
/// place's page, a share's gallery and the chat's photo_search all send it,
/// and one SQL (`append_media_filter`) answers it
/// (architecture-review-photo-filter-2026-10-18.md). Each filter is one field:
/// a camera and a place were a singular field beside a plural one, and a
/// person three (`person_ids`, `person_match`, `person_id_groups`).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct MediaFilter {
    pub media_type: Option<String>,
    /// Words of the camera make, model or lens.
    pub cameras: Vec<String>,
    pub camera_match: Match,
    /// Words of the place name, address, postal code or path.
    pub places: Vec<String>,
    pub place_match: Match,
    /// Places of the place list: photos whose place name (`media_places`) is
    /// exactly one of these. The words above also match an address that
    /// names the place, so a place opened by its words showed more photos
    /// than the list counted.
    pub place_labels: Vec<String>,
    pub gps_bounds: Option<PhotoGpsBounds>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub dir_prefixes: Vec<String>,
    /// The people in the photo: every group is required, and any one person
    /// of a group will do (a name may resolve to several people). "A or B" is
    /// one group `[A, B]`; "A and B" two, `[A]` and `[B]`.
    pub person_groups: Vec<Vec<i64>>,
    /// Face clusters: any of them.
    pub cluster_ids: Vec<i64>,
}

#[derive(Debug, Clone, Default)]
pub struct PhotoAssetQuery {
    pub filter: MediaFilter,
    /// Words of the name, path, place or camera (the store's own listing;
    /// a search answers its words with the retrievers instead).
    pub q: Option<String>,
    pub file_uuids: Vec<String>,
    /// Restrict to these assets, in addition to every other filter. The
    /// unified search uses it to apply the filter bar to a fused candidate
    /// set; the caller keeps its own ordering, since SQL returns rows in the
    /// view's order and not the fusion's.
    pub inos: Vec<i64>,
    /// A share's subtree or album (`CatalogScope::Album` was `album_id` and
    /// `album_owner_uid`).
    pub scope: CatalogScope,
    /// Which path a `q` or `place` word is matched against. Set by the
    /// server, never by the caller: a public share's visitor sees only the
    /// path inside the share (security-review-2026-10-12.md SE-5).
    pub path_match: PathMatch,
    pub index_uid: Option<u32>,
    /// Who may see a row, decided in SQL. A page cut from the rows a viewer
    /// cannot see counted them in its `next_offset`, which told how many of
    /// someone else's photos matched any filter
    /// (security-review-fixes-2026-10-06.md SR-21). `None`: every row.
    pub visibility: Option<AssetVisibilityFilter>,
    pub limit: i64,
    pub offset: i64,
}

/// A listing's whole visibility rule, as SQL: the user's index rules, the
/// visibility predicate and the scope (SR-21). Built by
/// `api::photos::asset_gate`.
#[derive(Debug, Clone)]
pub struct AssetGate {
    pub index_uid: Option<u32>,
    pub visibility: AssetVisibilityFilter,
    pub scope: CatalogScope,
}

/// A moment in a video and what it looks like.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FrameEmbedding {
    pub frame_ms: i64,
    pub embedding: Vec<f32>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct PhotoGpsBounds {
    pub min_lat: f64,
    pub max_lat: f64,
    pub min_lon: f64,
    pub max_lon: f64,
}

impl PhotoGpsBounds {
    /// The latitudes in order and every value in range. Longitude order is
    /// kept: min > max is an area that crosses the antimeridian.
    pub fn normalized(self) -> Self {
        let (min_lat, max_lat) = if self.min_lat <= self.max_lat { (self.min_lat, self.max_lat) } else { (self.max_lat, self.min_lat) };
        Self {
            min_lat: min_lat.clamp(-90.0, 90.0),
            max_lat: max_lat.clamp(-90.0, 90.0),
            min_lon: self.min_lon.clamp(-180.0, 180.0),
            max_lon: self.max_lon.clamp(-180.0, 180.0),
        }
    }
}

#[derive(Debug, Clone)]
pub struct PhotoUserIndexSettings {
    pub mode: String,
    pub directory_rules: HashMap<String, bool>,
    pub extension_rules: HashMap<String, bool>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PhotoPerson {
    pub id: i64,
    pub display_name: String,
    pub is_unnamed: bool,
    pub normalized_name: String,
    pub aliases: Vec<String>,
    pub primary_cluster_id: Option<i64>,
    pub representative_face_id: Option<i64>,
    pub cluster_ids: Vec<i64>,
    pub asset_count: i64,
    pub face_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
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
#[cfg_attr(test, derive(ts_rs::TS))]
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

/// What a person said about a detected face (`photo_asset_faces.manual_status`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum ManualStatus {
    /// Nothing: the clustering decides.
    None,
    /// Moved to another person or cluster by hand.
    Moved,
    /// Confirmed as the cluster it is in.
    Confirmed,
    /// Left out of its cluster and its person.
    Ignored,
    /// Not a face at all.
    NotAFace,
}

impl ManualStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Moved => "moved",
            Self::Confirmed => "confirmed",
            Self::Ignored => "ignored",
            Self::NotAFace => "not_a_face",
        }
    }

    /// Whether the face counts in its cluster and its person. The SQL's is
    /// the generated column `photo_asset_faces.counted`; a test holds the two
    /// together (architecture-review-photo-faces-2026-10-18.md).
    #[cfg(test)]
    pub fn counted(self) -> bool {
        !matches!(self, Self::Ignored | Self::NotAFace)
    }

    const ALL: [Self; 5] = [Self::None, Self::Moved, Self::Confirmed, Self::Ignored, Self::NotAFace];
}

impl rusqlite::types::ToSql for ManualStatus {
    fn to_sql(&self) -> rusqlite::Result<rusqlite::types::ToSqlOutput<'_>> {
        Ok(self.as_str().into())
    }
}

impl rusqlite::types::FromSql for ManualStatus {
    fn column_result(value: rusqlite::types::ValueRef<'_>) -> rusqlite::types::FromSqlResult<Self> {
        let text = value.as_str()?;
        Self::ALL
            .into_iter()
            .find(|status| status.as_str() == text)
            .ok_or_else(|| rusqlite::types::FromSqlError::Other(format!("unknown face manual status {text:?}").into()))
    }
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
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
    pub manual_status: ManualStatus,
    /// Whether it counts in its cluster and person (`ManualStatus::counted`,
    /// read from the table's generated column): the screens filter on it.
    pub counted: bool,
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
    /// Writes go through the process-wide writer connection owned by
    /// [`Database`] (shared with every other store on the same file).
    db: Arc<Database>,
    /// Lexical documents written since the last bounded merge step of the
    /// full-text index (see `merge_search_index_step`).
    search_writes_since_merge: std::sync::atomic::AtomicUsize,
    /// Where a change to a user's own albums or index settings is told, for their other screens
    /// (live-sync-photos-2026-12-15.md P6). A store not given one tells no one.
    news: crate::common::user_news::UserNews,
}

#[cfg(test)]
impl PhotoStore {
    /// A face on `asset_id` in the cluster `cluster_key` (made if missing),
    /// for tests above the store that need people without face detection.
    /// Returns the cluster id.
    pub(crate) fn seed_face_for_tests(&self, asset_id: i64, cluster_key: &str) -> i64 {
        let conn = self.writer();
        let now = unix_now();
        conn.execute(
            "INSERT OR IGNORE INTO photo_face_clusters (cluster_key, created_at, updated_at) VALUES (?1, ?2, ?2)",
            params![cluster_key, now],
        )
        .unwrap();
        let cluster_id: i64 = conn
            .query_row(
                "SELECT id FROM photo_face_clusters WHERE cluster_key = ?1",
                params![cluster_key],
                |row| row.get(0),
            )
            .unwrap();
        conn.execute(
            "INSERT INTO photo_asset_faces (asset_id, cluster_id, bbox_x, bbox_y, bbox_w, bbox_h, created_at, updated_at) VALUES (?1, ?2, 0.1, 0.1, 0.2, 0.2, ?3, ?3)",
            params![asset_id, cluster_id, now],
        )
        .unwrap();
        cluster_id
    }

    /// Makes `face_id` its cluster's representative (the most confident
    /// counted face, `photo_face_cluster_stats`), for tests above the store.
    pub(crate) fn seed_cluster_representative_for_tests(&self, cluster_id: i64, face_id: i64) {
        let conn = self.writer();
        conn.execute("UPDATE photo_asset_faces SET confidence = 0.5 WHERE effective_cluster_id = ?1", params![cluster_id]).unwrap();
        conn.execute("UPDATE photo_asset_faces SET confidence = 0.99 WHERE id = ?1", params![face_id]).unwrap();
    }

    /// A pending similarity group of `asset_ids` (by ino), for tests above
    /// the store. Returns the group id.
    pub(crate) fn seed_similarity_group_for_tests(&self, group_key: &str, asset_ids: &[i64]) -> i64 {
        let conn = self.writer();
        let now = unix_now();
        conn.execute(
            "INSERT INTO photo_similarity_groups (group_key, reason, representative_asset_id, score, created_at, updated_at) VALUES (?1, 'test', ?2, 1.0, ?3, ?3)",
            params![group_key, asset_ids.first().copied(), now],
        )
        .unwrap();
        let group_id = conn.last_insert_rowid();
        for (rank, asset_id) in asset_ids.iter().enumerate() {
            conn.execute(
                "INSERT INTO photo_similarity_items (group_id, asset_id, score, rank, created_at) VALUES (?1, ?2, 1.0, ?3, ?4)",
                params![group_id, asset_id, rank as i64, now],
            )
            .unwrap();
        }
        group_id
    }
}

impl PhotoStore {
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

    /// The database itself, for what a test outside the store sets or reads.
    #[cfg(test)]
    pub(crate) fn test_db(&self) -> &Database {
        &self.db
    }

    /// Schema and PRAGMAs are owned by [`Database`].
    pub fn new(db: Arc<Database>) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        Ok(Self {
            db,
            search_writes_since_merge: std::sync::atomic::AtomicUsize::new(0),
            news: crate::common::user_news::UserNews::default(),
        })
    }

    /// The store, telling the users' screens on `news`.
    pub fn with_news(mut self, news: crate::common::user_news::UserNews) -> Self {
        self.news = news;
        self
    }

    fn tell_albums(&self, owner_uid: u32, album_id: i64) {
        self.news.album(owner_uid, album_id);
    }
}

/// The `derivative_status` values the schema accepts
/// (`CHECK (derivative_status IN ('pending', 'ready', 'error'))` in
/// `schema/metadata.sql`). `PENDING` covers everything from "just ingested" to
/// "queued for (re)generation"; there is no separate "generating" — a
/// preview takes seconds, and the row would lie for the length of a restart
/// anyway. An original that cannot be found is `ERROR` with a message, not a
/// fourth state.
pub mod derivative_status {
    pub const PENDING: &str = "pending";
    pub const READY: &str = "ready";
    pub const ERROR: &str = "error";
    /// `derivative_error` text for an asset whose original file is gone.
    pub const ORIGINAL_NOT_FOUND: &str = "Original file not found";
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stores::media_metadata::ContentFingerprint;
    use crate::common::inode::{Acl, FileKind, Inode, Permission};

    /// architecture-review-photo-faces-2026-10-18.md: the table's generated
    /// columns are the one definition of the face's cluster and of whether it
    /// counts, and Rust's `ManualStatus::counted` says the same for every
    /// status; a face's record carries both.
    #[test]
    fn whether_a_face_counts_is_one_definition() {
        let fx = fixture();
        let store = &fx.store;
        let asset = fx.seed(test_asset_upsert("counted", 502, "counted.jpg")).unwrap();
        let now = unix_now();
        let conn = store.writer();
        conn.execute("INSERT INTO photo_face_clusters (cluster_key, created_at, updated_at) VALUES ('a', ?1, ?1), ('b', ?1, ?1)", params![now]).unwrap();
        let first = conn.last_insert_rowid() - 1;
        for status in ManualStatus::ALL {
            let manual = (status == ManualStatus::Moved).then_some(first + 1);
            conn.execute(
                "INSERT INTO photo_asset_faces (asset_id, cluster_id, manual_cluster_id, manual_status, bbox_x, bbox_y, bbox_w, bbox_h, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, 0.1, 0.1, 0.2, 0.2, ?5, ?5)",
                params![asset.id, first, manual, status, now],
            )
            .unwrap();
        }
        drop(conn);
        let faces = store.list_asset_faces(asset.id).unwrap();
        assert_eq!(faces.len(), ManualStatus::ALL.len());
        for face in faces {
            assert_eq!(face.counted, face.manual_status.counted(), "{:?}", face.manual_status);
            let expected = if face.manual_status == ManualStatus::Moved { first + 1 } else { first };
            assert_eq!(face.effective_cluster_id, Some(expected));
        }
    }

    /// The definition is not written again: the cluster of a face and whether
    /// it counts are read from the generated columns, not from copies of their
    /// expressions (the copies were some fifty).
    #[test]
    fn the_effective_face_expressions_are_written_once() {
        use crate::common::source_scan::{production_lines, rust_sources};
        let copies = ["COALESCE(manual_cluster_id", "COALESCE(f.manual_cluster_id", "NOT IN ('not_a_face'", "\"not_a_face\" | \"ignored\"", "!= \"not_a_face\""];
        let mut found = Vec::new();
        for (rel, file) in rust_sources() {
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in production_lines(&text) {
                if copies.iter().any(|copy| line.contains(copy)) {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        assert!(found.is_empty(), "read photo_asset_faces.effective_cluster_id / counted, or ManualStatus::counted:\n{}", found.join("\n"));
        let schema = include_str!("../schema/metadata.sql");
        assert_eq!(schema.matches("COALESCE(manual_cluster_id, cluster_id)").count(), 1, "the generated column only");
        assert_eq!(schema.matches("NOT IN ('not_a_face', 'ignored')").count(), 1, "the generated column only");
    }

    /// SC-65: what the error columns keep of a failure names no address,
    /// path or exception, per stage; this server's own messages stay.
    #[test]
    fn a_stored_failure_is_its_class() {
        use super::assets::stored_failure;
        assert_eq!(
            stored_failure("clip: error sending request for url (http://10.0.0.5:8601/api/ai/photo/analyze)"),
            "clip: AI service unreachable"
        );
        assert_eq!(
            stored_failure("face: HTTP 500 Internal Server Error: Traceback /opt/models/x.onnx; clip: operation timed out"),
            "face: AI service error (HTTP 500); clip: timed out"
        );
        assert_eq!(
            stored_failure("face: faces skipped: face detection is disabled"),
            "face: faces skipped"
        );
        assert_eq!(
            stored_failure("clip: input unavailable: ffmpeg failed: /var/lib/rag-system/tmp/x.jpg: Invalid data"),
            "clip: input unavailable"
        );
        assert_eq!(stored_failure("ffmpeg failed: /var/lib/rag-system/cache/p.webp: No such file"), "conversion failed");
        assert_eq!(stored_failure(derivative_status::ORIGINAL_NOT_FOUND), derivative_status::ORIGINAL_NOT_FOUND);
        assert_eq!(stored_failure("no video stream"), "no video stream");
        assert_eq!(stored_failure("unsupported photo media type: x-foo"), "unsupported photo media type");
        assert_eq!(stored_failure("KeyError: '/home/user/secret'"), "failed");
    }
    use crate::common::metadata::ROOT_INODE;
    use crate::storage::tree::TreeStore;
    use crate::stores::media_metadata::{MediaMetadata, MediaMetadataStore};
    use std::time::SystemTime;

    /// The three stores an asset spans: its inode (path/name), its content
    /// metadata, and the photo row itself.
    struct Fixture {
        store: PhotoStore,
        media: MediaMetadataStore,
        inodes: TreeStore,
    }

    fn fixture() -> Fixture {
        let db = Arc::new(Database::open_temp().unwrap());
        let inodes = TreeStore::new(db.clone()).unwrap();
        // Directories created by `ensure_dir` must not collide with the small
        // inode numbers tests hand-pick for their assets.
        inodes.set_next_inode(1_000_000).unwrap();
        Fixture {
            store: PhotoStore::new(db.clone()).unwrap(),
            media: MediaMetadataStore::new(db).unwrap(),
            inodes,
        }
    }

    fn test_inode(id: u64, kind: FileKind, file_uuid: String, size: u64) -> Inode {
        Inode {
            id,
            parent_id: 0,
            name: String::new(),
            kind,
            owner_uid: 1000,
            owner_gid: 1000,
            mode: 0o644,
            acl: Acl::default(),
            file_uuid,
            size,
            content_version: 0,
            mount_id: crate::common::inode::NATIVE_MOUNT,
            atime: SystemTime::UNIX_EPOCH,
            mtime: SystemTime::UNIX_EPOCH,
            ctime: SystemTime::UNIX_EPOCH,
            crtime: SystemTime::UNIX_EPOCH,
            nlink: 1,
            xattrs: HashMap::new(),
            symlink_target: None,
        }
    }

    impl Fixture {
        /// Create the directories of `path`, returning the ino of the last one.
        fn ensure_dir(&self, path: &str) -> u64 {
            let mut current = ROOT_INODE;
            for part in path.split('/').filter(|p| !p.is_empty()) {
                current = match self.inodes.lookup(current, part).unwrap() {
                    Some(ino) => ino,
                    None => {
                        let ino = self.inodes.next_inode().unwrap();
                        self.inodes
                            .save_inode(Arc::new(test_inode(ino, FileKind::Directory, uuid::Uuid::new_v4().to_string(), 0)))
                            .unwrap();
                        self.inodes.link_child(current, part, ino).unwrap();
                        ino
                    }
                };
            }
            current
        }

        /// Seed the inode, the content metadata and the photo row for `asset`,
        /// the way ingest does in production.
        fn seed(
            &self,
            asset: TestPhoto,
        ) -> Result<PhotoAsset, Box<dyn std::error::Error + Send + Sync>> {
            let dir = match asset.virtual_path.rfind('/') {
                Some(0) | None => "/".to_string(),
                Some(idx) => asset.virtual_path[..idx].to_string(),
            };
            let parent = self.ensure_dir(&dir);
            if self.inodes.get_inode(asset.ino)?.is_none() {
                self.inodes.save_inode(Arc::new(test_inode(
                    asset.ino,
                    FileKind::File,
                    asset.file_uuid.clone(),
                    asset.size,
                )))?;
                self.inodes
                    .link_child(parent, &asset.filename, asset.ino)?;
                if let Some(modified_at) = asset.modified_at {
                    let update = crate::common::metadata::InodeUpdate {
                        mtime: Some(std::time::UNIX_EPOCH + std::time::Duration::from_secs(modified_at as u64)),
                        ..Default::default()
                    };
                    self.inodes.update_inode(asset.ino, &update)?;
                }
            }
            let now = unix_now();
            self.media.upsert(&MediaMetadata {
                file_uuid: asset.file_uuid.clone(),
                ino: asset.ino,
                virtual_path: asset.virtual_path.clone(),
                filename: asset.filename.clone(),
                media_type: asset.media_type.clone(),
                mime: asset.mime.clone(),
                extension: asset.extension.clone(),
                size: asset.size,
                width: asset.width,
                height: asset.height,
                duration_ms: asset.duration_ms,
                captured_at: asset.captured_at.clone(),
                modified_at: asset.modified_at,
                gps_lat: asset.gps_lat,
                gps_lon: asset.gps_lon,
                gps_alt: asset.gps_alt,
                place_label: asset.place_label.clone(),
                full_address: asset.full_address.clone(),
                postal_code: asset.postal_code.clone(),
                camera_make: asset.camera_make.clone(),
                camera_model: asset.camera_model.clone(),
                lens_model: asset.lens_model.clone(),
                iso: asset.iso.clone(),
                f_number: asset.f_number.clone(),
                exposure_time: asset.exposure_time.clone(),
                focal_length: asset.focal_length.clone(),
                orientation: asset.orientation.clone(),
                raw_metadata: None,
                extracted_at: Some(now),
                updated_at: now,
                source_version: 0,
            })?;
            self.store.upsert_asset(asset.upsert())
        }
    }

    /// A photo for a test: the file, its metadata and its row, made by
    /// `Fixture::seed`. The row alone is `TestPhoto::upsert`.
    #[derive(Debug, Clone)]
    struct TestPhoto {
        file_uuid: String,
        ino: u64,
        virtual_path: String,
        filename: String,
        media_type: String,
        mime: Option<String>,
        extension: String,
        size: u64,
        width: Option<i64>,
        height: Option<i64>,
        duration_ms: Option<i64>,
        captured_at: Option<String>,
        modified_at: Option<i64>,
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

    impl TestPhoto {
        fn upsert(&self) -> PhotoAssetUpsert {
            PhotoAssetUpsert { ino: self.ino, extension: self.extension.clone() }
        }
    }

    fn test_asset_upsert(file_uuid: &str, ino: u64, filename: &str) -> TestPhoto {
        TestPhoto {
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
        }
    }

    // ---------------------------------------------------------------- search

    #[test]
    fn the_lexical_index_finds_two_character_japanese_and_exact_identifiers() {
        // The reason this index exists: FTS5's own tokenisers cannot answer
        // a two-character Japanese query, so the bi-gram split happens in
        // `common::text_tokens` on both the document and the query side.
        let fx = fixture();
        let mut tower = test_asset_upsert("uuid-tower", 21, "IMG_0001.jpg");
        tower.virtual_path = "/photos/2026/旅行/IMG_0001.jpg".to_string();
        tower.place_label = Some("東京タワー".to_string());
        tower.full_address = Some("東京都港区芝公園".to_string());
        tower.camera_model = Some("EOS R6".to_string());
        let mut sea = test_asset_upsert("uuid-sea", 22, "DSC_9000.jpg");
        sea.virtual_path = "/photos/2026/海/DSC_9000.jpg".to_string();
        sea.place_label = Some("松島".to_string());
        sea.camera_model = Some("ILCE-7M4".to_string());
        for asset in [tower.clone(), sea.clone()] {
            fx.seed(asset).unwrap();
        }
        for ino in [21_i64, 22] {
            let text = fx.store.search_text_for_asset(ino).unwrap().unwrap();
            fx.store.update_search_text(ino, &text).unwrap();
        }

        assert_eq!(fx.store.search_fts("東京", 10, None).unwrap(), vec![21]);
        assert_eq!(fx.store.search_fts("タワー", 10, None).unwrap(), vec![21]);
        assert_eq!(fx.store.search_fts("松島", 10, None).unwrap(), vec![22]);
        assert_eq!(fx.store.search_fts("IMG_0001.jpg", 10, None).unwrap(), vec![21]);
        assert_eq!(fx.store.search_fts("ILCE-7M4", 10, None).unwrap(), vec![22]);
        // Two words are ANDed, so a term from each photo matches neither.
        assert!(fx.store.search_fts("東京 松島", 10, None).unwrap().is_empty());
        // Nothing searchable in it, and that is not an error.
        assert!(fx.store.search_fts("の", 10, None).unwrap().is_empty());
        // One kanji finds it inside a word too (PA-137): 港 sits in 都港・港区,
        // 島 in 松島, and a lone 海 (a folder) is found either way.
        assert_eq!(fx.store.search_fts("港", 10, None).unwrap(), vec![21]);
        assert_eq!(fx.store.search_fts("島", 10, None).unwrap(), vec![22]);
        assert_eq!(fx.store.search_fts("海", 10, None).unwrap(), vec![22]);
        assert_eq!(fx.store.search_fts("港 東京", 10, None).unwrap(), vec![21]);
        assert!(fx.store.search_fts("港 島", 10, None).unwrap().is_empty());
    }

    #[test]
    fn a_three_character_place_and_a_named_person_are_searchable() {
        // The two seeds the original plan listed and the first test left out:
        // a ward name, which is three characters and so two overlapping
        // bi-grams, and a person, whose name only reaches the document
        // through face -> cluster -> person.
        let fx = fixture();
        let mut shot = test_asset_upsert("uuid-shibuya", 51, "IMG_5100.jpg");
        shot.full_address = Some("東京都渋谷区神南1丁目".to_string());
        fx.seed(shot).unwrap();
        let before = fx.store.search_text_for_asset(51).unwrap().unwrap();
        assert!(!before.contains("田中"), "no person yet: {before}");

        let now = unix_now();
        {
            let conn = fx.store.db.writer();
            conn.execute(
                "INSERT INTO photo_face_clusters (cluster_key, created_at, updated_at) VALUES ('tanaka', ?1, ?1)",
                params![now],
            )
            .unwrap();
            let cluster = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO photo_people (display_name, normalized_name, aliases, created_at, updated_at)
                 VALUES ('田中 花子', '田中 花子', '[\"はなちゃん\"]', ?1, ?1)",
                params![now],
            )
            .unwrap();
            let person = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO photo_person_clusters (person_id, cluster_id, created_at) VALUES (?1, ?2, ?3)",
                params![person, cluster, now],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO photo_asset_faces (asset_id, cluster_id, bbox_x, bbox_y, bbox_w, bbox_h, created_at, updated_at)
                 VALUES (51, ?1, 0.1, 0.1, 0.2, 0.2, ?2, ?2)",
                params![cluster, now],
            )
            .unwrap();
        }
        let text = fx.store.search_text_for_asset(51).unwrap().unwrap();
        fx.store.update_search_text(51, &text).unwrap();

        assert_eq!(fx.store.search_fts("渋谷区", 10, None).unwrap(), vec![51]);
        assert_eq!(fx.store.search_fts("田中", 10, None).unwrap(), vec![51]);
        assert_eq!(fx.store.search_fts("花子", 10, None).unwrap(), vec![51]);
        assert_eq!(fx.store.search_fts("はなちゃん", 10, None).unwrap(), vec![51]);
        // 渋谷 is there, 谷駅 is not: the bi-grams of one word must sit together.
        assert!(fx.store.search_fts("渋谷駅", 10, None).unwrap().is_empty());
    }

    /// With FTS5's automatic merging off, the writes leave their segments
    /// alone and the bounded steps fold them, a step at a time, without
    /// losing a document (sqlite-writer-hold-leftovers-2026-10-13.md).
    #[test]
    fn the_full_text_index_is_merged_in_bounded_steps() {
        use super::search::SEARCH_MERGE_EVERY;
        let fx = fixture();
        fx.store.configure_search_index().unwrap();
        let automerge: i64 = fx
            .store
            .reader()
            .query_row("SELECT v FROM photo_search_fts_config WHERE k = 'automerge'", [], |row| row.get(0))
            .unwrap();
        assert_eq!(automerge, 0);

        // One write short of a merge interval: no step has run yet.
        let docs = SEARCH_MERGE_EVERY as i64 - 1;
        for ino in 1..=docs {
            fx.store.update_search_text(ino, &format!("doc{ino} shared")).unwrap();
        }
        assert!(fx.store.merge_search_index_step().unwrap(), "the writes left segments to merge");
        let mut steps = 1;
        while fx.store.merge_search_index_step().unwrap() {
            steps += 1;
            assert!(steps < 100, "merging never finished");
        }
        assert_eq!(fx.store.search_fts("doc7", 10, None).unwrap(), vec![7]);
        assert_eq!(fx.store.search_fts("shared", 100, None).unwrap().len(), docs as usize);
    }

    #[test]
    fn a_deleted_asset_leaves_no_lexical_row() {
        let fx = fixture();
        fx.seed(test_asset_upsert("uuid-gone", 31, "gone.jpg")).unwrap();
        let text = fx.store.search_text_for_asset(31).unwrap().unwrap();
        fx.store.update_search_text(31, &text).unwrap();
        assert_eq!(fx.store.search_fts("gone.jpg", 10, None).unwrap(), vec![31]);

        fx.store.delete_asset(31).unwrap();
        // In the same statement, by the trigger: no job has to be told.
        assert!(fx.store.search_text_for_asset(31).unwrap().is_none());
        assert!(fx.store.search_fts("gone.jpg", 10, None).unwrap().is_empty());
        // And when the file goes, the row goes with it.
        fx.seed(test_asset_upsert("uuid-file", 32, "file.jpg")).unwrap();
        let text = fx.store.search_text_for_asset(32).unwrap().unwrap();
        fx.store.update_search_text(32, &text).unwrap();
        fx.inodes.remove_inode(32).unwrap();
        assert!(fx.store.search_fts("file.jpg", 10, None).unwrap().is_empty());
    }

    #[test]
    fn a_caption_and_its_keywords_become_searchable_text() {
        let fx = fixture();
        fx.seed(test_asset_upsert("uuid-cap", 41, "cap.jpg")).unwrap();
        let caption = |text: &str, keyword: &str, fingerprint: ContentFingerprint| {
            fx.store
                .writer()
                .execute(
                    "INSERT OR REPLACE INTO media_image_captions
                     (blob_id, caption_text, caption_model, caption_provider, keywords_json,
                      source_version)
                     VALUES ('uuid-cap', ?1, 'm', 'p', ?2, ?3)",
                    params![text, format!("[\"{keyword}\"]"), fingerprint.version as i64],
                )
                .unwrap();
        };
        let inode = (*fx.inodes.get_inode(41).unwrap().unwrap()).clone();
        caption("夜の展望台から見た街の明かり", "夜景", ContentFingerprint::of(&inode));
        let text = fx.store.search_text_for_asset(41).unwrap().unwrap();
        fx.store.update_search_text(41, &text).unwrap();
        assert_eq!(fx.store.search_fts("展望台", 10, None).unwrap(), vec![41]);
        assert_eq!(fx.store.search_fts("夜景", 10, None).unwrap(), vec![41]);

        // AR-74: overwritten in place (same uuid, other bytes). The caption
        // of the picture it used to be is no word of its document any more,
        // even before the media worker drops the row.
        let written = crate::common::metadata::InodeUpdate::content_written(Some(inode.size + 1), std::time::SystemTime::now());
        fx.inodes.update_inode(41, &written).unwrap();
        let inode = (*fx.inodes.get_inode(41).unwrap().unwrap()).clone();
        let text = fx.store.search_text_for_asset(41).unwrap().unwrap();
        fx.store.update_search_text(41, &text).unwrap();
        assert!(fx.store.search_fts("展望台", 10, None).unwrap().is_empty());
        caption("海辺の灯台", "灯台", ContentFingerprint::of(&inode));
        let text = fx.store.search_text_for_asset(41).unwrap().unwrap();
        fx.store.update_search_text(41, &text).unwrap();
        assert_eq!(fx.store.search_fts("灯台", 10, None).unwrap(), vec![41]);
    }

    #[test]
    fn publishing_a_vector_takes_it_off_the_waiting_count() {
        let fx = fixture();
        fx.seed(test_asset_upsert("uuid-vec", 51, "vec.jpg")).unwrap();
        // No vector yet: nothing to publish.
        assert_eq!(fx.store.count_unpublished_clip().unwrap(), 0);
        assert!(fx.store.due_vector_marks(10).unwrap().is_empty());

        {
            let conn = fx.store.db.writer();
            conn.execute(
                "UPDATE photo_assets SET image_embedding_model = 'test/model',
                 image_embedding = ?1 WHERE ino = 51",
                rusqlite::params![f32_vec_to_blob(&[0.0, 1.0])],
            )
            .unwrap();
        }
        assert_eq!(fx.store.due_vector_marks(10).unwrap()[0].ino, 51);
        assert_eq!(fx.store.count_unpublished_clip().unwrap(), 1);
        let rows = fx.store.clip_publish_rows(&[51]).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].model, "test/model");
        assert_eq!(rows[0].embedding, vec![0.0, 1.0]);
        assert_eq!(rows[0].file_uuid, "uuid-vec");

        // A vector that is no longer the stored one is not marked (PA-127).
        assert!(!fx.store.mark_clip_published(51, "test/model", &[1.0, 0.0]).unwrap());
        assert_eq!(fx.store.count_unpublished_clip().unwrap(), 1);
        assert!(fx.store.mark_clip_published(51, "test/model", &[0.0, 1.0]).unwrap());
        assert_eq!(fx.store.count_unpublished_clip().unwrap(), 0);
        assert_eq!(fx.store.clip_publish_rows(&[51]).unwrap()[0].published_model.as_deref(), Some("test/model"));

        assert_eq!(fx.store.clear_clip_published().unwrap(), 1);
        assert_eq!(fx.store.count_unpublished_clip().unwrap(), 1);
    }

    /// metadata-architecture-fixes-2026-12-28.md M8: every photo is marked
    /// again, those past the first step too.
    #[test]
    fn a_change_to_every_photo_reaches_past_a_step() {
        let fx = fixture();
        let count = 2001;
        {
            let mut conn = fx.store.db.writer();
            let tx = conn.transaction().unwrap();
            for ino in 1000..1000 + count {
                tx.execute(
                    "INSERT INTO inodes (ino, uuid, kind, uid, gid, mode, size, atime_ns, mtime_ns, ctime_ns, crtime_ns)
                     VALUES (?1, 'u' || ?1, 0, 0, 0, 0, 0, 0, 0, 0, 0)",
                    [ino],
                )
                .unwrap();
                tx.execute(
                    "INSERT INTO photo_assets (ino, extension, image_embedding, image_embedding_model, clip_published_model, created_at, updated_at)
                     VALUES (?1, 'jpg', x'00000000', 'm', 'm', 0, 0)",
                    [ino],
                )
                .unwrap();
            }
            tx.commit().unwrap();
        }
        let marks = || -> i64 { fx.store.reader().query_row("SELECT count(*) FROM photo_vector_dirty", [], |row| row.get(0)).unwrap() };
        assert_eq!(marks(), 0);
        assert_eq!(fx.store.clear_clip_published().unwrap(), count as usize);
        assert_eq!(marks(), count);
        fx.store.writer().execute("DELETE FROM photo_vector_dirty", []).unwrap();
        assert_eq!(fx.store.mark_unpublished_vectors().unwrap(), count as usize);
        assert_eq!(marks(), count);
    }

    /// PA-123: `_` and `%` in what was typed are matched as themselves.
    /// Escaped without an ESCAPE clause, `IMG_0001` matched nothing.
    #[test]
    fn underscores_and_percents_in_a_search_match_themselves() {
        let fx = fixture();
        let mut underscored = test_asset_upsert("uuid-u", 81, "IMG_0001.jpg");
        underscored.camera_model = Some("X_T5".to_string());
        fx.seed(underscored).unwrap();
        let mut plain = test_asset_upsert("uuid-p", 82, "IMGx0001.jpg");
        plain.camera_model = Some("XyT5".to_string());
        fx.seed(plain).unwrap();
        let inos = |query: PhotoAssetQuery| -> Vec<i64> {
            fx.store
                .list_assets(PhotoAssetQuery { limit: 10, ..query })
                .unwrap()
                .into_iter()
                .map(|asset| asset.id)
                .collect()
        };
        assert_eq!(inos(PhotoAssetQuery { q: Some("IMG_0001".to_string()), ..Default::default() }), vec![81]);
        assert_eq!(inos(PhotoAssetQuery { filter: MediaFilter { cameras: vec!["X_T".to_string()], ..Default::default() }, ..Default::default() }), vec![81]);
        assert!(inos(PhotoAssetQuery { q: Some("0%".to_string()), ..Default::default() }).is_empty());
        let named = fx.store.create_person("a_b".to_string(), Vec::new(), Vec::new()).unwrap();
        let other = fx.store.create_person("axb".to_string(), Vec::new(), Vec::new()).unwrap();
        let found = fx.store.people_named("_b", |ids| ids.iter().copied().collect()).unwrap();
        assert_eq!(found, vec![named.id]);
        assert!(!found.contains(&other.id));
    }

    #[test]
    fn restricting_to_a_candidate_set_still_applies_the_other_filters() {
        let fx = fixture();
        let mut canon = test_asset_upsert("uuid-c", 71, "c.jpg");
        canon.camera_model = Some("EOS R6".to_string());
        let mut sony = test_asset_upsert("uuid-s", 72, "s.jpg");
        sony.camera_model = Some("ILCE-7M4".to_string());
        fx.seed(canon).unwrap();
        fx.seed(sony).unwrap();

        let both = fx
            .store
            .list_assets(PhotoAssetQuery {
                inos: vec![71, 72],
                limit: 10,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(both.len(), 2);

        let filtered = fx
            .store
            .list_assets(PhotoAssetQuery {
                inos: vec![71, 72],
                filter: MediaFilter { cameras: vec!["EOS".to_string()], ..Default::default() },
                limit: 10,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].id, 71);

        // An ino outside the candidate set is never reachable, filters or not.
        let outside = fx
            .store
            .list_assets(PhotoAssetQuery {
                inos: vec![71],
                limit: 10,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(outside.len(), 1);
        assert_eq!(outside[0].id, 71);
    }

    #[test]
    fn file_uuids_map_to_inos_in_the_order_the_caller_asked() {
        let fx = fixture();
        fx.seed(test_asset_upsert("uuid-a", 81, "a.jpg")).unwrap();
        fx.seed(test_asset_upsert("uuid-b", 82, "b.jpg")).unwrap();
        let order = vec![
            "uuid-b".to_string(),
            "uuid-missing".to_string(),
            "uuid-a".to_string(),
        ];
        // Rank order is the product here, and the RAG collection also holds
        // documents that map to no asset — the gap stays in place because the
        // caller has a score lined up against each slot.
        assert_eq!(
            fx.store.inos_for_file_uuids_in_order(&order).unwrap(),
            vec![Some(82), None, Some(81)]
        );
    }

    #[test]
    fn asset_paths_follow_the_inode_tree() {
        let fx = fixture();
        let mut inside = test_asset_upsert("uuid-inside", 11, "a.jpg");
        inside.virtual_path = "/trips/2026/a.jpg".to_string();
        let mut nested = test_asset_upsert("uuid-nested", 12, "b.jpg");
        nested.virtual_path = "/trips/2026/day1/b.jpg".to_string();
        let mut sibling = test_asset_upsert("uuid-sibling", 13, "c.jpg");
        sibling.virtual_path = "/trips/2026-old/c.jpg".to_string();
        let mut elsewhere = test_asset_upsert("uuid-elsewhere", 14, "d.jpg");
        elsewhere.virtual_path = "/other/d.jpg".to_string();
        for asset in [inside, nested, sibling, elsewhere] {
            fx.seed(asset).unwrap();
        }
        assert_eq!(fx.store.count_assets_under_path("/trips/2026").unwrap(), 2);

        // Renaming the directory in the tree is enough: paths are derived.
        let trips = fx.inodes.lookup(ROOT_INODE, "trips").unwrap().unwrap();
        fx.inodes
            .rename_entry(trips, "2026", trips, "2027")
            .unwrap();

        let mut paths: Vec<(String, String)> = fx
            .store
            .list_all_assets()
            .unwrap()
            .into_iter()
            .map(|asset| (asset.file_uuid, asset.virtual_path))
            .collect();
        paths.sort();
        assert_eq!(
            paths,
            vec![
                ("uuid-elsewhere".to_string(), "/other/d.jpg".to_string()),
                ("uuid-inside".to_string(), "/trips/2027/a.jpg".to_string()),
                ("uuid-nested".to_string(), "/trips/2027/day1/b.jpg".to_string()),
                ("uuid-sibling".to_string(), "/trips/2026-old/c.jpg".to_string()),
            ]
        );
        assert_eq!(fx.store.count_assets_under_path("/trips/2026").unwrap(), 0);
        assert_eq!(fx.store.count_assets_under_path("/trips/2027").unwrap(), 2);

        // Directory filter uses the derived paths too.
        let under = fx
            .store
            .list_assets(PhotoAssetQuery {
                filter: MediaFilter { dir_prefixes: vec!["/trips/2027".to_string()], ..Default::default() },
                limit: 20,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(under.len(), 2);
        let listed = fx.store.get_asset(11).unwrap().unwrap();
        assert_eq!(listed.filename, "a.jpg");
        assert_eq!(listed.id, 11);
    }

    /// architecture-review-photo-places-2026-10-18.md: a photo's place name
    /// is the file's when it has a readable one, else the geocoder's for its
    /// spot, read through `media_places`; the geocoder's answer stays in its
    /// own table and the file's columns keep what the file says.
    #[test]
    fn a_place_name_is_the_files_else_the_geocoders() {
        let fx = fixture();
        let store = &fx.store;
        let mut input = test_asset_upsert("tokyo", 100, "tokyo.jpg");
        input.gps_lat = Some(35.685_175);
        input.gps_lon = Some(139.752_8);
        let asset = fx.seed(input).unwrap();
        assert!(asset.place_label.is_none() && asset.full_address.is_none());
        let mut named = test_asset_upsert("named", 102, "named.jpg");
        named.gps_lat = Some(35.685_175);
        named.gps_lon = Some(139.752_8);
        named.place_label = Some("皇居".to_string());
        let named = fx.seed(named).unwrap();

        // The spot the geocoder is asked about, and the photos taken there.
        let candidates = store.list_place_geocode_candidates().unwrap();
        assert_eq!(candidates.len(), 1, "{candidates:?}");
        let (cache_key, lat, lon) = candidates[0].clone();
        assert_eq!(cache_key, "35.685175:139.752800");
        assert_eq!((lat, lon), (35.685_175, 139.752_8));
        // Resolving the spot marks both photos' lexical documents.
        store.writer().execute("DELETE FROM photo_search_dirty", []).unwrap();
        store
            .upsert_geocode_metadata(&PhotoGeocodeMetadata {
                cache_key,
                place_label: Some("東京都千代田区".to_string()),
                full_address: Some("東京都千代田区千代田1-1".to_string()),
                postal_code: Some("100-8111".to_string()),
            })
            .unwrap();

        let mut marked = store.settled_search_dirty(-1, None, 100).unwrap().iter().map(|mark| mark.ino).collect::<Vec<_>>();
        marked.sort();
        assert_eq!(marked, vec![asset.id, named.id]);
        let updated = store.get_asset(asset.id).unwrap().unwrap();
        assert_eq!(updated.place_label.as_deref(), Some("東京都千代田区"));
        assert_eq!(updated.full_address.as_deref(), Some("東京都千代田区千代田1-1"));
        assert_eq!(updated.postal_code.as_deref(), Some("100-8111"));
        let kept = store.get_asset(named.id).unwrap().unwrap();
        assert_eq!(kept.place_label.as_deref(), Some("皇居"), "the file's own name wins");
        assert_eq!(kept.full_address.as_deref(), Some("東京都千代田区千代田1-1"), "the geocoder fills what the file lacks");
        let stored: Option<String> = store
            .reader()
            .query_row("SELECT place_label FROM media_metadata WHERE blob_id = 'tokyo'", [], |row| row.get(0))
            .unwrap();
        assert_eq!(stored, None, "the geocoder's name is not copied onto the file");
        assert!(store.list_place_geocode_candidates().unwrap().is_empty());

        // The place list and the filter read the same name.
        let gate = AssetGate { index_uid: None, visibility: AssetVisibilityFilter { unrestricted: true, uid: 0 }, scope: CatalogScope::Everything };
        let facets = store.place_facets(&gate).unwrap();
        let labels: Vec<(&str, i64)> = facets.iter().map(|facet| (facet.label.as_str(), facet.asset_count)).collect();
        assert_eq!(labels, vec![("東京都千代田区", 1), ("皇居", 1)]);
        let opened = |filter: MediaFilter| {
            store
                .list_assets(PhotoAssetQuery { filter, limit: 10, ..Default::default() })
                .unwrap()
                .iter()
                .map(|asset| asset.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(opened(MediaFilter { place_labels: vec![facets[0].label.clone()], ..Default::default() }), vec![asset.id]);
        // The words match the other photo's address too.
        assert_eq!(opened(MediaFilter { places: vec![facets[0].label.clone()], ..Default::default() }).len(), 2);
        let (points, total) = store.geo_points(&gate, 10).unwrap();
        assert_eq!((points.len(), total), (2, 2));
        assert!(store.unresolved_spots(&gate).unwrap().is_empty());

        // What the Text job the resolve now enqueues does: the address
        // reaches the lexical index.
        let text = store.search_text_for_asset(asset.id).unwrap().unwrap();
        store.update_search_text(asset.id, &text).unwrap();
        assert_eq!(store.search_fts("東京", 10, None).unwrap(), vec![asset.id]);
    }

    #[test]
    fn person_match_all_requires_every_person_in_the_same_asset() {
        let fx = fixture();
        let store = &fx.store;
        let together = fx.seed(test_asset_upsert("together", 101, "together.jpg"))
            .unwrap();
        let alice_only = fx.seed(test_asset_upsert("alice", 102, "alice.jpg"))
            .unwrap();
        let bob_only = fx.seed(test_asset_upsert("bob", 103, "bob.jpg"))
            .unwrap();

        let now = unix_now();
        let conn = store.writer();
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
                filter: MediaFilter { person_groups: vec![vec![alice, bob]], ..Default::default() },
                limit: 20,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(any.len(), 3);

        let all = store
            .list_assets(PhotoAssetQuery {
                filter: MediaFilter { person_groups: vec![vec![alice], vec![bob]], ..Default::default() },
                limit: 20,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].file_uuid, "together");

        let grouped_all = store
            .list_assets(PhotoAssetQuery {
                filter: MediaFilter { person_groups: vec![vec![alice], vec![bob]], ..Default::default() },
                limit: 20,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(grouped_all.len(), 1);
        assert_eq!(grouped_all[0].file_uuid, "together");
    }

    #[test]
    fn combined_metadata_filters_support_partial_place_or_camera_and_date_range() {
        let fx = fixture();
        let store = &fx.store;

        let mut chiba = test_asset_upsert("chiba", 201, "chiba.jpg");
        chiba.camera_make = Some("nubia".to_string());
        chiba.camera_model = Some("nubia Z80 Ultra".to_string());
        chiba.place_label = Some("日本, 千葉県, 千葉市, 千葉港".to_string());
        chiba.captured_at = Some("2026-05-10T12:00:00Z".to_string());
        fx.seed(chiba).unwrap();

        let mut kanagawa = test_asset_upsert("kanagawa", 202, "kanagawa.jpg");
        kanagawa.camera_make = Some("Apple".to_string());
        kanagawa.camera_model = Some("iPhone 16 Pro".to_string());
        kanagawa.place_label = Some("日本, 神奈川県, 横浜市".to_string());
        kanagawa.captured_at = Some("2026-06-10T12:00:00Z".to_string());
        fx.seed(kanagawa).unwrap();

        let mut tokyo = test_asset_upsert("tokyo", 203, "tokyo.jpg");
        tokyo.camera_make = Some("nubia".to_string());
        tokyo.camera_model = Some("nubia Z80 Ultra".to_string());
        tokyo.place_label = Some("日本, 東京都".to_string());
        tokyo.captured_at = Some("2025-05-10T12:00:00Z".to_string());
        fx.seed(tokyo).unwrap();

        let place_or_camera_or = store
            .list_assets(PhotoAssetQuery {
                filter: MediaFilter {
                    cameras: vec!["nubia Z80 Ultra".into(), "iPhone 16 Pro".into()],
                    places: vec!["千葉県".into(), "神奈川県".into()],
                    date_from: Some("2026-01-01".into()),
                    date_to: Some("2026-12-31".into()),
                    ..Default::default()
                },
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
                filter: MediaFilter {
                    cameras: vec!["nubia".into(), "Z80".into()],
                    camera_match: Match::All,
                    places: vec!["千葉".into()],
                    ..Default::default()
                },
                limit: 20,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(camera_terms_all.len(), 1);
        assert_eq!(camera_terms_all[0].file_uuid, "chiba");

        let rag_candidates_intersect_metadata = store
            .list_assets(PhotoAssetQuery {
                file_uuids: vec!["chiba".into(), "tokyo".into()],
                filter: MediaFilter { places: vec!["千葉県".into()], ..Default::default() },
                limit: 20,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(rag_candidates_intersect_metadata.len(), 1);
        assert_eq!(rag_candidates_intersect_metadata[0].file_uuid, "chiba");
    }

    #[test]
    fn load_similarity_items_reads_score_after_all_asset_columns() {
        let fx = fixture();
        let store = &fx.store;
        let asset = fx.seed(test_asset_upsert("photo-1", 100, "photo-1.jpg"))
            .unwrap();
        let now = unix_now();
        let conn = store.writer();
        conn.execute(
            r#"
            INSERT INTO photo_similarity_groups (
                group_key, reason, time_window_seconds, representative_asset_id,
                score, created_at, updated_at
            ) VALUES ('test-group', 'near_duplicate', 60, ?1, 0.87, ?2, ?2)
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
        let fx = fixture();
        let store = &fx.store;
        let first = fx.seed(test_asset_upsert("dup-a", 401, "dup-a.jpg"))
            .unwrap();
        let second = fx.seed(test_asset_upsert("dup-b", 402, "dup-b.jpg"))
            .unwrap();
        {
            let conn = store.writer();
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

        let conn = store.writer();
        let pending: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM photo_similarity_groups",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(pending, 1);
    }

    /// AR-73: two photos whose hashes are only near are grouped on the
    /// strength of their image vectors, and two models' vectors are not
    /// comparable. After a model change the same pair is no group until both
    /// are analyzed by one model.
    #[test]
    fn near_hashes_are_confirmed_only_by_vectors_of_one_model() {
        let fx = fixture();
        let store = &fx.store;
        let first = fx.seed(test_asset_upsert("model-a", 411, "model-a.jpg")).unwrap();
        let second = fx.seed(test_asset_upsert("model-b", 412, "model-b.jpg")).unwrap();
        let vector = similarity::f32_vec_to_blob(&[0.6, 0.8, 0.0]);
        let set = |id: i64, hash: &str, model: &str| {
            store
                .writer()
                .execute(
                    "UPDATE photo_assets SET perceptual_hash = ?2, image_embedding = ?3, image_embedding_model = ?4 WHERE ino = ?1",
                    params![id, hash, vector, model],
                )
                .unwrap();
        };
        // Eight bits apart: near, not the same picture by hash alone.
        set(first.id, "phash64:00000000000000ff", "clip-a");
        set(second.id, "phash64:0000000000000000", "clip-b");
        assert!(store.refresh_similarity_for_asset_by_id(first.id).unwrap().is_none(), "two models: no group");

        set(second.id, "phash64:0000000000000000", "clip-a");
        assert!(store.refresh_similarity_for_asset_by_id(first.id).unwrap().is_some(), "one model: a group");
    }

    /// SD-75: a similarity group is made of one owner's photos. The same
    /// picture on 2000's photo is no member of 1000's group.
    #[test]
    fn a_similarity_group_holds_one_owners_photos() {
        let fx = fixture();
        let store = &fx.store;
        let mut ids = Vec::new();
        for (ino, owner) in [(601u64, 1000u32), (602, 2000), (603, 1000)] {
            let asset = fx.seed(test_asset_upsert(&format!("own-{ino}"), ino, &format!("own-{ino}.jpg"))).unwrap();
            let mut inode = (*fx.inodes.get_inode(ino).unwrap().unwrap()).clone();
            inode.owner_uid = owner;
            fx.inodes.save_inode(Arc::new(inode)).unwrap();
            ids.push(asset.id);
        }
        store
            .writer()
            .execute("UPDATE photo_assets SET perceptual_hash = 'phash64:00000000000000ff'", [])
            .unwrap();

        let group = store.refresh_similarity_for_asset_by_id(ids[0]).unwrap().expect("1000 has two");
        let members = store.get_similarity_group(group).unwrap().unwrap().items.into_iter().map(|item| item.asset.id).collect::<HashSet<_>>();
        assert_eq!(members, HashSet::from([ids[0], ids[2]]), "not 2000's photo");
        assert!(store.refresh_similarity_for_asset_by_id(ids[1]).unwrap().is_none(), "2000 has no other photo");
    }

    fn plan_of(conn: &Connection, sql: &str, params: impl rusqlite::Params) -> Vec<String> {
        let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
        let steps = stmt.query_map(params, |row| row.get::<_, String>(3)).unwrap();
        steps.collect::<Result<_, _>>().unwrap()
    }

    /// db-redesign-2026-12-28.md D7: a file with several names is shown by one
    /// of them, its path and its name of the same one, as the tree says.
    #[test]
    fn a_photo_with_two_names_shows_the_path_of_the_name_it_shows() {
        let fx = fixture();
        let mut photo = test_asset_upsert("two-names", 612, "foo.jpg");
        photo.virtual_path = "/z/foo.jpg".to_string();
        fx.seed(photo).unwrap();
        let other = fx.ensure_dir("/a");
        fx.inodes.link_child(other, "bar.jpg", 612).unwrap();
        let shown = fx.store.get_asset(612).unwrap().unwrap();
        assert!(shown.virtual_path.ends_with(&format!("/{}", shown.filename)), "{} / {}", shown.virtual_path, shown.filename);
        let inode = fx.inodes.get_inode(612).unwrap().unwrap();
        assert_eq!(shown.filename, inode.name);
        assert_eq!(shown.virtual_path, fx.inodes.full_path(612).unwrap());
    }

    /// db-redesign-2026-12-28.md D6: the faces of deleted photos leave no
    /// cluster behind, but for one that was named or hidden.
    #[test]
    fn a_cluster_nobody_is_in_goes_unless_it_was_named_or_hidden() {
        let fx = fixture();
        let store = &fx.store;
        let faces = [(613, "gone"), (614, "named"), (615, "hidden"), (616, "fresh"), (617, "here")];
        let mut ids = HashMap::new();
        for (ino, key) in faces {
            fx.seed(test_asset_upsert(&format!("face-{ino}"), ino, &format!("{ino}.jpg"))).unwrap();
            ids.insert(key, store.seed_face_for_tests(ino as i64, &format!("face_{key}")));
        }
        store.create_person("山田".to_string(), Vec::new(), vec![ids["named"]]).unwrap();
        for ino in [613, 614, 615, 616] {
            fx.inodes.remove_inode(ino).unwrap();
        }
        let conn = store.writer();
        conn.execute("UPDATE photo_face_clusters SET updated_at = CASE WHEN id = ?1 THEN unixepoch() ELSE 0 END", [ids["fresh"]]).unwrap();
        conn.execute("UPDATE photo_face_clusters SET status = 'hidden' WHERE id = ?1", [ids["hidden"]]).unwrap();
        assert_eq!(prune_empty_clusters(&conn).unwrap(), 1);
        let gone: bool = conn.query_row("SELECT NOT EXISTS (SELECT 1 FROM photo_face_clusters WHERE id = ?1)", [ids["gone"]], |row| row.get(0)).unwrap();
        assert!(gone);
    }

    /// db-redesign-2026-12-28.md D4: when a photo was taken is its capture
    /// time, else its file's date as it is now, whichever is written last.
    #[test]
    fn when_a_photo_was_taken_follows_the_file_and_what_it_says() {
        let fx = fixture();
        let mut photo = test_asset_upsert("when", 611, "when.jpg");
        photo.captured_at = None;
        photo.modified_at = Some(500);
        fx.seed(photo.clone()).unwrap();
        let taken = || -> i64 { fx.store.reader().query_row("SELECT taken_at FROM photo_assets WHERE ino = 611", [], |row| row.get(0)).unwrap() };
        let dated = |secs: u64| {
            let update = crate::common::metadata::InodeUpdate {
                mtime: Some(std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs)),
                ..Default::default()
            };
            fx.inodes.update_inode(611, &update).unwrap();
        };
        assert_eq!(taken(), 500);
        dated(700);
        assert_eq!(taken(), 700, "a date set on the file alone");
        assert_eq!(fx.store.get_asset(611).unwrap().unwrap().modified_at, Some(700));
        photo.captured_at = Some("1970-01-01T00:10:00Z".to_string());
        fx.seed(photo.clone()).unwrap();
        assert_eq!(taken(), 600);
        dated(800);
        assert_eq!(taken(), 600, "the capture time stands");
        fx.media.delete_by_ino(611).unwrap();
        assert_eq!(taken(), 800);
    }

    /// A page of photos is read in index order: no sort of the whole library
    /// (db-redesign-2026-12-28.md D4), for everyone and for one viewer.
    #[test]
    fn a_page_of_photos_reads_the_index_in_order() {
        let fx = fixture();
        let viewer = AssetVisibilityFilter { unrestricted: false, uid: 1000 };
        // The one sort is of the page's own rows; a user's folder rules add
        // the sort that finds the nearest one.
        for (visibility, index_uid, sorts) in [(None, None, 1), (Some(viewer), None, 1), (Some(viewer), Some(1000), 2)] {
            let query = PhotoAssetQuery { visibility, index_uid, limit: 50, ..Default::default() };
            let (sql, params) = PhotoStore::asset_page_sql(query);
            let plan = plan_of(&fx.store.reader(), &sql, params_from_iter(params.iter().map(|p| &**p)));
            assert!(plan.iter().any(|step| step.contains("SCAN a USING") && step.contains("idx_photo_assets_taken")), "{plan:?}");
            assert_eq!(plan.iter().filter(|step| step.contains("TEMP B-TREE FOR ORDER BY")).count(), sorts, "{plan:?}");
        }
    }

    /// An answer of the geocoder looks up the photos of its spot by index,
    /// not by reading every photo while holding the writer
    /// (db-redesign-2026-12-28.md D5).
    #[test]
    fn a_geocoder_answer_finds_its_photos_by_index() {
        let fx = fixture();
        let conn = fx.store.reader();
        let names = ["photo_geocode_cache_search_dirty_insert", "photo_geocode_cache_search_dirty_update"];
        for name in names {
            let sql: String = conn.query_row("SELECT sql FROM sqlite_master WHERE name = ?1", [name], |row| row.get(0)).unwrap();
            let start = sql.find("SELECT").unwrap();
            let select = sql[start..sql.find("ON CONFLICT").unwrap()].replace("NEW.cache_key", "?1");
            let plan = plan_of(&conn, &select, ["35.000000:139.000000"]);
            assert!(plan[0].contains("idx_media_metadata_geocode") && !plan.iter().any(|step| step.starts_with("SCAN")), "{plan:?}");
        }
    }

    /// The near copies are looked for by when a photo was taken: its capture
    /// time, else its file's, through the index, and not by reading every
    /// photo (project-review-fixes-2026-12-26.md).
    #[test]
    fn near_copies_are_found_by_each_kind_of_time_through_the_index() {
        let fx = fixture();
        let store = &fx.store;
        const TAKEN: i64 = 1_783_339_200; // 2026-07-06T12:00:00Z
        let seed = |ino: u64, captured: Option<&str>, modified: Option<i64>| {
            let mut photo = test_asset_upsert(&format!("time-{ino}"), ino, &format!("time-{ino}.jpg"));
            photo.captured_at = captured.map(str::to_string);
            photo.modified_at = modified;
            fx.seed(photo).unwrap().id
        };
        let base = seed(621, Some("2026-07-06T12:00:00Z"), None);
        let captured = seed(622, Some("2026-07-06T12:59:00Z"), Some(1));
        let modified = seed(623, None, Some(TAKEN - 60));
        let by_file = seed(624, None, None);
        // Captured on another day: when it was written says nothing then.
        seed(625, Some("2026-07-07T12:00:00Z"), Some(TAKEN));
        seed(626, None, Some(TAKEN + 7200));
        {
            let conn = store.writer();
            conn.execute("UPDATE photo_assets SET perceptual_hash = 'phash64:00000000000000ff'", []).unwrap();
            conn.execute("UPDATE inodes SET mtime_ns = ?1 WHERE ino = 624", params![TAKEN * 1_000_000_000]).unwrap();
        }
        let group = store.refresh_similarity_for_asset_by_id(base).unwrap().expect("near copies");
        let members = store.get_similarity_group(group).unwrap().unwrap().items.into_iter().map(|item| item.asset.id).collect::<HashSet<_>>();
        assert_eq!(members, HashSet::from([base, captured, modified, by_file]));

        let plan = plan_of(&store.reader(), similarity::NEAR_IN_TIME, params![base, 0i64, 1i64, 1000i64, 0i64]);
        assert!(plan[0].contains("idx_photo_assets_taken"), "{plan:?}");
        assert!(!plan.iter().any(|step| step.starts_with("SCAN")), "{plan:?}");
    }

    /// The upkeep writes what changed and nothing else: over groups that are
    /// as they should be it changes no row (project-review-fixes-2026-12-26.md).
    #[test]
    fn similarity_upkeep_leaves_groups_that_are_right_alone() {
        let fx = fixture();
        let store = &fx.store;
        for ino in [631u64, 632] {
            fx.seed(test_asset_upsert(&format!("still-{ino}"), ino, &format!("still-{ino}.jpg"))).unwrap();
        }
        store.writer().execute("UPDATE photo_assets SET perceptual_hash = 'phash64:00000000000000ff'", []).unwrap();
        let mut tried = HashSet::new();
        assert_eq!(store.maintain_similarity_groups(10, &mut tried).unwrap(), SimilarityUpkeep { pruned: 0, created: 1 });
        let changes = || -> i64 { store.writer().query_row("SELECT total_changes()", [], |row| row.get(0)).unwrap() };
        let before = changes();
        assert_eq!(store.maintain_similarity_groups(10, &mut tried).unwrap(), SimilarityUpkeep::default());
        assert_eq!(changes(), before, "no row was written");

        // A score that is not the photos' is put right, and is not a prune.
        let score = |conn: &Connection| -> f64 {
            conn.query_row("SELECT score FROM photo_similarity_groups", [], |row| row.get(0)).unwrap()
        };
        let right = score(&store.reader());
        store.writer().execute("UPDATE photo_similarity_groups SET score = 0.5", []).unwrap();
        assert_eq!(store.maintain_similarity_groups(10, &mut tried).unwrap(), SimilarityUpkeep::default());
        assert_eq!(score(&store.reader()), right);
    }

    #[test]
    fn prune_removes_mirrored_duplicate_similarity_groups() {
        let fx = fixture();
        let store = &fx.store;
        let first = fx.seed(test_asset_upsert("mirror-a", 501, "mirror-a.jpg"))
            .unwrap();
        let second = fx.seed(test_asset_upsert("mirror-b", 502, "mirror-b.jpg"))
            .unwrap();
        let now = unix_now();
        {
            let conn = store.writer();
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
                        score, created_at, updated_at
                    ) VALUES (?1, 'near_duplicate', 3600, ?2, 0.9, ?3, ?3)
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

        // The listing only reads; the worker's upkeep drops the redundant one.
        store
            .maintain_similarity_groups(10, &mut HashSet::new())
            .unwrap();
        let groups = store.list_similarity_groups(10, 0).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].items.len(), 2);
    }

    #[test]
    fn photo_album_crud_preserves_order_and_isolates_owners() {
        let fx = fixture();
        let store = &fx.store;
        let first = fx.seed(test_asset_upsert("album-first", 301, "first.jpg"))
            .unwrap();
        let second = fx.seed(test_asset_upsert("album-second", 302, "second.jpg"))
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
                scope: CatalogScope::Album { album_id: album.id, owner_uid: 1000 },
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
                scope: CatalogScope::Album { album_id: album.id, owner_uid: 2000 },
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
        let fx = fixture();
        let store = &fx.store;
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

    /// PA-122: moving or unassigning people deletes only the groups it
    /// emptied (and a parent emptied with them), not every empty group.
    #[test]
    fn only_the_groups_an_operation_empties_are_deleted() {
        let fx = fixture();
        let store = &fx.store;
        let alice = store.create_person("Alice".into(), Vec::new(), Vec::new()).unwrap();
        let bob = store.create_person("Bob".into(), Vec::new(), Vec::new()).unwrap();
        let untouched = store.create_person_group("Kept empty".into(), None, Vec::new(), Vec::new()).unwrap();
        let parent = store.create_person_group("Parent".into(), None, Vec::new(), Vec::new()).unwrap();
        let child = store
            .create_person_group("Child".into(), None, vec![parent.id], vec![alice.id])
            .unwrap();
        let target = store.create_person_group("Target".into(), None, Vec::new(), vec![bob.id]).unwrap();

        store.move_people_to_person_group(target.id, vec![alice.id], GroupsToLeave::All).unwrap().unwrap();
        let ids = store.list_person_groups().unwrap().into_iter().map(|group| group.id).collect::<HashSet<_>>();
        assert!(!ids.contains(&child.id), "emptied by the move");
        assert!(!ids.contains(&parent.id), "its only child went");
        assert!(ids.contains(&untouched.id), "empty, but not this move's");
        assert!(ids.contains(&target.id));

        store.unassign_people_from_person_groups(vec![alice.id, bob.id], GroupsToLeave::All).unwrap();
        let ids = store.list_person_groups().unwrap().into_iter().map(|group| group.id).collect::<HashSet<_>>();
        assert_eq!(ids, HashSet::from([untouched.id]));
    }

    #[test]
    fn exclusive_person_group_actions_move_members_between_groups() {
        let fx = fixture();
        let store = &fx.store;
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
            .move_people_to_person_group(second.id, vec![alice.id], GroupsToLeave::All)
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
                GroupsToLeave::All,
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
                GroupsToLeave::All,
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
            .unassign_people_from_person_groups(vec![bob.id], GroupsToLeave::All)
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
        let fx = fixture();
        let store = &fx.store;
        let asset = fx.seed(test_asset_upsert(
                "face-corrections",
                501,
                "face-corrections.jpg",
            ))
            .unwrap();
        let now = unix_now();
        let (cluster_ids, face_ids) = {
            let conn = store.writer();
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
            .set_face_manual_status(face_ids[0], ManualStatus::Confirmed)
            .unwrap()
            .unwrap();
        assert_eq!(confirmed.manual_status, ManualStatus::Confirmed);

        let moved = store
            .move_face_to_cluster(face_ids[0], Some(cluster_ids[1]))
            .unwrap()
            .unwrap();
        assert_eq!(moved.effective_cluster_id, Some(cluster_ids[1]));

        assert_eq!(store.list_asset_faces(asset.id).unwrap().len(), 3);
    }

    #[test]
    fn assigning_a_face_cluster_moves_it_between_people() {
        let fx = fixture();
        let store = &fx.store;
        let now = unix_now();
        let cluster_id = {
            let conn = store.writer();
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
            .assign_cluster_to_person(alice.id, cluster_id, false)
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

    /// An update naming a cluster that is gone changes nothing: the person
    /// keeps its name and its clusters, and so does whoever had the other
    /// clusters it named (project-review-fixes-2026-12-26.md).
    #[test]
    fn a_refused_person_update_changes_nothing() {
        let fx = fixture();
        let store = &fx.store;
        let mut clusters = Vec::new();
        for (ino, key) in [(911, "a"), (912, "b"), (913, "c")] {
            let asset = fx.seed(test_asset_upsert(key, ino, &format!("{key}.jpg"))).unwrap();
            clusters.push(store.seed_face_for_tests(asset.id, key));
        }
        let alice = store.create_person("アリス".to_string(), Vec::new(), clusters[..2].to_vec()).unwrap();
        let bob = store.create_person("ボブ".to_string(), Vec::new(), vec![clusters[2]]).unwrap();
        let gone = clusters.iter().max().unwrap() + 1;
        for (primary, ids) in [(None, Some(vec![clusters[2], gone])), (Some(gone), None)] {
            let refused = store
                .update_person(alice.id, Some("別の名前".to_string()), None, primary, ids)
                .unwrap_err();
            assert!(PhotoStoreError::is(&*refused, PhotoStoreError::ClusterGone), "{refused}");
            for before in [&alice, &bob] {
                let after = store.get_person(before.id).unwrap().unwrap();
                assert_eq!(after.display_name, before.display_name);
                assert_eq!(after.cluster_ids, before.cluster_ids);
                assert_eq!(after.primary_cluster_id, before.primary_cluster_id);
            }
        }
        let refused = store.create_person("キャロル".to_string(), Vec::new(), vec![gone]).unwrap_err();
        assert!(PhotoStoreError::is(&*refused, PhotoStoreError::ClusterGone), "{refused}");
        assert_eq!(store.list_people().unwrap().len(), 2);
    }

    /// architecture-review-face-clusters-2026-10-18.md: a person's primary
    /// cluster is one row (`is_primary`), at most one per person. When it
    /// goes to someone else the person's oldest remaining cluster takes over;
    /// asking for another makes that one primary; and a cluster's figures
    /// follow its faces with no recount.
    #[test]
    fn a_person_has_one_primary_cluster_and_the_figures_are_derived() {
        let fx = fixture();
        let store = &fx.store;
        let mut clusters = Vec::new();
        for (ino, key) in [(901, "first"), (902, "second"), (903, "third")] {
            let asset = fx.seed(test_asset_upsert(key, ino, &format!("{key}.jpg"))).unwrap();
            clusters.push(store.seed_face_for_tests(asset.id, key));
        }
        let alice = store.create_person("アリス".to_string(), Vec::new(), clusters[..2].to_vec()).unwrap();
        assert_eq!(alice.primary_cluster_id, Some(clusters[0]), "the first one given");
        let bob = store.create_person("ボブ".to_string(), Vec::new(), vec![clusters[2]]).unwrap();

        store.assign_cluster_to_person(bob.id, clusters[0], false).unwrap();
        assert_eq!(store.get_person(alice.id).unwrap().unwrap().primary_cluster_id, Some(clusters[1]), "what is left");
        assert_eq!(store.get_person(bob.id).unwrap().unwrap().primary_cluster_id, Some(clusters[2]), "bob keeps his");

        store.assign_cluster_to_person(bob.id, clusters[0], true).unwrap();
        assert_eq!(store.get_person(bob.id).unwrap().unwrap().primary_cluster_id, Some(clusters[0]));
        let primaries: i64 = store
            .reader()
            .query_row("SELECT COUNT(*) FROM photo_person_clusters WHERE person_id = ?1 AND is_primary", params![bob.id], |row| row.get(0))
            .unwrap();
        assert_eq!(primaries, 1);

        // A face marked as not a face leaves the figures by itself.
        let face = store.list_asset_faces(901).unwrap()[0].id;
        assert_eq!(store.get_face_cluster(clusters[0]).unwrap().unwrap().face_count, 1);
        store.set_face_manual_status(face, ManualStatus::NotAFace).unwrap();
        let cluster = store.get_face_cluster(clusters[0]).unwrap().unwrap();
        assert_eq!((cluster.face_count, cluster.representative_face_id), (0, None));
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
            Some(embedding_profile::image("google/siglip2-base-patch16-256").same_picture as f32),
        )
        .is_some());
    }

    #[test]
    fn a_hash_that_does_not_name_its_algorithm_is_like_no_other() {
        assert!(perceptual_similarity_score("ffffffffffffffff", "ffffffffffffffff", None).is_none());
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

    /// PA-58: the people / cluster gate used to look at the newest 24 photos
    /// only. Here 1000's one photo of the cluster is older than 29 private
    /// photos of someone else, and it still counts.
    #[test]
    fn a_cluster_is_visible_through_any_photo_not_only_the_newest() {
        let fx = fixture();
        let store = &fx.store;
        let now = unix_now();
        let insert_cluster = |key: &str| {
            let conn = store.writer();
            conn.execute(
                "INSERT INTO photo_face_clusters (cluster_key, created_at, updated_at) VALUES (?1, ?2, ?2)",
                params![key, now],
            )
            .unwrap();
            conn.last_insert_rowid()
        };
        let add_face = |asset_id: i64, cluster_id: i64| {
            store
                .writer()
                .execute(
                    "INSERT INTO photo_asset_faces (asset_id, cluster_id, bbox_x, bbox_y, bbox_w, bbox_h, created_at, updated_at) VALUES (?1, ?2, 0.1, 0.1, 0.2, 0.2, ?3, ?3)",
                    params![asset_id, cluster_id, now],
                )
                .unwrap();
        };
        let seed_owned = |ino: u64, owner: u32| {
            let asset = fx
                .seed(test_asset_upsert(&format!("uuid-{ino}"), ino, &format!("p{ino}.jpg")))
                .unwrap();
            let mut inode = (*fx.inodes.get_inode(ino).unwrap().unwrap()).clone();
            inode.owner_uid = owner;
            inode.mode = 0o600;
            fx.inodes.save_inode(Arc::new(inode)).unwrap();
            asset
        };

        let shared = insert_cluster("shared");
        let theirs = insert_cluster("theirs");
        // Same capture time for all, so the newest are the highest ids.
        add_face(seed_owned(100, 1000).id, shared);
        for ino in 101..130 {
            add_face(seed_owned(ino, 2000).id, shared);
        }
        add_face(seed_owned(130, 2000).id, theirs);
        let person = store
            .create_person("Alice".to_string(), Vec::new(), vec![shared])
            .unwrap();
        let other = store
            .create_person("Bob".to_string(), Vec::new(), vec![theirs])
            .unwrap();

        let as_1000 = AssetVisibilityFilter {
            unrestricted: false,
            uid: 1000,
        };
        let clusters = store
            .clusters_with_visible_assets(&[shared, theirs, 9999], Some(1000), as_1000)
            .unwrap();
        assert_eq!(clusters, HashSet::from([shared]));
        let people = store
            .people_with_visible_assets(&[person.id, other.id], Some(1000), as_1000)
            .unwrap();
        assert_eq!(people, HashSet::from([person.id]));

        let admin = AssetVisibilityFilter {
            unrestricted: true,
            ..as_1000
        };
        let clusters = store
            .clusters_with_visible_assets(&[shared, theirs], Some(1000), admin)
            .unwrap();
        assert_eq!(clusters, HashSet::from([shared, theirs]));
    }

    /// security-review-fixes-2026-10-06.md SR-21: a listing decides
    /// visibility in SQL.
    #[test]
    fn a_listing_shows_in_sql_only_what_the_user_sees() {
        let fx = fixture();
        let store = &fx.store;
        let mine = fx.seed(test_asset_upsert("uuid-300", 300, "mine.jpg")).unwrap().id;
        let theirs = fx.seed(test_asset_upsert("uuid-301", 301, "theirs.jpg")).unwrap().id;
        let mut private = (*fx.inodes.get_inode(301).unwrap().unwrap()).clone();
        private.owner_uid = 2000;
        private.mode = 0o600;
        fx.inodes.save_inode(Arc::new(private)).unwrap();
        let as_1000 = AssetVisibilityFilter {
            unrestricted: false,
            uid: 1000,
        };
        let listed = |visibility: Option<AssetVisibilityFilter>| {
            let mut ids = store
                .list_assets(PhotoAssetQuery {
                    visibility,
                    limit: 50,
                    ..Default::default()
                })
                .unwrap()
                .into_iter()
                .map(|asset| asset.id)
                .collect::<Vec<_>>();
            ids.sort_unstable();
            ids
        };
        assert_eq!(listed(None), vec![mine, theirs]);
        assert_eq!(listed(Some(as_1000)), vec![mine]);
        let admin = AssetVisibilityFilter { unrestricted: true, ..as_1000 };
        assert_eq!(listed(Some(admin)), vec![mine, theirs]);
    }

    /// security-review-fixes-2026-10-06.md SR-58: the face a share's thumbnail
    /// request stands for is picked in SQL, inside the share's scope and
    /// what its owner sees: the representative when it qualifies, another
    /// face of the cluster when not, none when no face does.
    #[test]
    fn a_thumbnail_request_finds_the_clusters_face_inside_the_scope() {
        let fx = fixture();
        let store = &fx.store;
        let at = |ino: u64, path: &str| {
            let mut upsert = test_asset_upsert(&format!("uuid-{ino}"), ino, path.rsplit('/').next().unwrap());
            upsert.virtual_path = path.to_string();
            fx.seed(upsert).unwrap().id
        };
        let a = at(200, "/trips/a.jpg");
        let b = at(201, "/trips/b.jpg");
        let c = at(202, "/home/c.jpg");
        let cluster = store.seed_face_for_tests(a, "face_trip");
        store.seed_face_for_tests(b, "face_trip");
        store.seed_face_for_tests(c, "face_trip");
        let face_of = |asset_id: i64| store.list_asset_faces(asset_id).unwrap()[0].id;
        store.seed_cluster_representative_for_tests(cluster, face_of(c));
        let as_1000 = AssetVisibilityFilter {
            unrestricted: false,
            uid: 1000,
        };
        let trips = CatalogScope::Directory("/trips".to_string());
        let pick = |reference: i64, scope: &CatalogScope| {
            store
                .representative_face_in_scope(reference, Some(1000), as_1000, scope)
                .unwrap()
        };

        assert_eq!(pick(face_of(c), &CatalogScope::Everything), Some(face_of(c)), "the representative");
        assert_eq!(pick(face_of(c), &trips), Some(face_of(a)), "outside the share: another face");
        assert_eq!(pick(c, &trips), Some(face_of(a)), "named by its photo");
        let mut private = (*fx.inodes.get_inode(200).unwrap().unwrap()).clone();
        private.owner_uid = 2000;
        private.mode = 0o600;
        fx.inodes.save_inode(Arc::new(private)).unwrap();
        assert_eq!(pick(c, &trips), Some(face_of(b)), "not one the owner cannot see");
        assert_eq!(pick(9999, &trips), None);
        store
            .writer()
            .execute("UPDATE photo_face_clusters SET status = 'hidden' WHERE id = ?1", params![cluster])
            .unwrap();
        assert_eq!(pick(c, &trips), None, "a hidden cluster");
    }

    /// PA-25: the listing only reads. A group whose photo was deleted down
    /// to one is left out; the worker's upkeep remembers a photo that formed
    /// no group and does not scan for it again.
    #[test]
    fn similarity_upkeep_is_the_workers_and_converges() {
        let fx = fixture();
        let store = &fx.store;
        let lonely = fx.seed(test_asset_upsert("lonely", 701, "lonely.jpg")).unwrap();
        let other = fx.seed(test_asset_upsert("other", 702, "other.jpg")).unwrap();
        // Hashed, in no group, and like nothing else.
        let alone = fx.seed(test_asset_upsert("alone", 703, "alone.jpg")).unwrap();
        store
            .writer()
            .execute(
                "UPDATE photo_assets SET perceptual_hash = 'phash:ffffffffffffffff' WHERE ino = ?1",
                params![alone.id],
            )
            .unwrap();
        let group = store.seed_similarity_group_for_tests("pair", &[lonely.id, other.id]);
        assert_eq!(store.list_similarity_groups(10, 0).unwrap().len(), 1);
        store
            .writer()
            .execute("DELETE FROM photo_similarity_items WHERE asset_id = ?1", params![other.id])
            .unwrap();
        assert!(store.list_similarity_groups(10, 0).unwrap().is_empty(), "one photo is no group");
        assert!(store.get_similarity_group(group).unwrap().is_some(), "listing deleted nothing");

        let mut tried = HashSet::new();
        let first = store.maintain_similarity_groups(10, &mut tried).unwrap();
        assert_eq!(first.created, 0);
        assert!(tried.contains(&alone.id), "{tried:?}");
        let second = store.maintain_similarity_groups(10, &mut tried).unwrap();
        assert_eq!(second, SimilarityUpkeep::default());
    }

    /// PA-121: deleting a photo recounts the clusters it had faces in, so a
    /// person's representative face is never the deleted one.
    #[test]
    fn deleting_a_photo_recounts_its_clusters() {
        let fx = fixture();
        let store = &fx.store;
        let first = fx.seed(test_asset_upsert("first", 811, "first.jpg")).unwrap();
        let second = fx.seed(test_asset_upsert("second", 812, "second.jpg")).unwrap();
        let cluster = store.seed_face_for_tests(first.id, "face_shared");
        store.seed_face_for_tests(second.id, "face_shared");
        let deleted_face = store.list_asset_faces(first.id).unwrap()[0].id;
        let kept_face = store.list_asset_faces(second.id).unwrap()[0].id;

        assert!(store.delete_asset(first.id).unwrap());
        let counted = store.get_face_cluster(cluster).unwrap().unwrap();
        assert_eq!(counted.face_count, 1);
        assert_eq!(counted.representative_face_id, Some(kept_face));
        assert_ne!(counted.representative_face_id, Some(deleted_face));

        // Deleting the file does the same, in the deleting statement, and
        // leaves the worker a tombstone to announce.
        fx.inodes.remove_inode(second.ino).unwrap();
        assert!(store.get_asset(second.id).unwrap().is_none());
        let counted = store.get_face_cluster(cluster).unwrap().unwrap();
        assert_eq!((counted.face_count, counted.representative_face_id), (0, None));
        let removed = store.take_removed_photo(second.ino).unwrap().unwrap();
        assert_eq!(
            (removed.file_uuid.as_str(), removed.media_type.as_str(), removed.face_count),
            ("second", "image", 1)
        );
        assert_eq!(store.removed_photo_inos().unwrap(), Vec::<u64>::new(), "taken");
        assert!(store.take_removed_photo(first.ino).unwrap().is_none(), "not a deleted file");
    }

    /// PA-63: a re-detected face is a new id, never the one a deleted face
    /// had (its crop would be served for the new face).
    #[test]
    fn a_face_id_is_never_handed_out_twice() {
        let fx = fixture();
        let store = &fx.store;
        let asset = fx.seed(test_asset_upsert("again", 813, "again.jpg")).unwrap();
        let face = PhotoIndexFaceInput {
            frame_ms: None,
            detector_face_id: Some("insightface:0:0".to_string()),
            bbox_x: 0.1,
            bbox_y: 0.1,
            bbox_w: 0.2,
            bbox_h: 0.2,
            confidence: Some(0.9),
            embedding_model: None,
            embedding: None,
        };
        let result = PhotoIndexResult {
            file_uuid: None,
            ino: None,
            source_version: None,
            status: Some("ready".to_string()),
            error: None,
            image_embedding_model: None,
            image_embedding: None,
            frame_embeddings: Vec::new(),
            perceptual_hash: None,
            faces: Some(vec![face]),
            clip_analyzed: Some(false),
        };
        store.apply_index_result(asset.id, result.clone()).unwrap();
        let before = store.list_asset_faces(asset.id).unwrap()[0].id;
        store.apply_index_result(asset.id, result).unwrap();
        let after = store.list_asset_faces(asset.id).unwrap()[0].id;
        assert!(after > before, "{after} reused {before}");
    }

    /// SC-20: a face goes into its photo's owner's clusters only. The same
    /// face on 1000's and 2000's photos makes two clusters, and 1000's next
    /// photo of it joins 1000's.
    #[test]
    fn a_face_joins_its_owners_clusters_only() {
        let fx = fixture();
        let store = &fx.store;
        let face = PhotoIndexFaceInput {
            frame_ms: None,
            detector_face_id: Some("insightface:0:0".to_string()),
            bbox_x: 0.1,
            bbox_y: 0.1,
            bbox_w: 0.2,
            bbox_h: 0.2,
            confidence: Some(0.9),
            embedding_model: Some("arcface".to_string()),
            embedding: Some(vec![1.0, 0.0, 0.0]),
        };
        let indexed = |ino: u64, owner: u32| {
            let asset = fx.seed(test_asset_upsert(&format!("owner-{ino}"), ino, &format!("{ino}.jpg"))).unwrap();
            let mut inode = (*fx.inodes.get_inode(ino).unwrap().unwrap()).clone();
            inode.owner_uid = owner;
            fx.inodes.save_inode(Arc::new(inode)).unwrap();
            store
                .apply_index_result(
                    asset.id,
                    PhotoIndexResult {
                        file_uuid: None,
                        ino: None,
                        source_version: None,
                        status: Some("ready".to_string()),
                        error: None,
                        image_embedding_model: None,
                        image_embedding: None,
                        frame_embeddings: Vec::new(),
                        perceptual_hash: None,
                        faces: Some(vec![face.clone()]),
                        clip_analyzed: Some(false),
                    },
                )
                .unwrap();
            store.list_asset_faces(asset.id).unwrap()[0].cluster_id.unwrap()
        };
        let first = indexed(901, 1000);
        let theirs = indexed(902, 2000);
        let again = indexed(903, 1000);
        assert_ne!(first, theirs, "another user's photo of the same face");
        assert_eq!(first, again);
    }

    /// SD-28: what an AI worker sends is held to what it can be before it is
    /// written: a crowd's worth of faces and no more, boxes inside the image,
    /// vectors of a model's length, and a result that has a vector that is
    /// not one is refused.
    #[test]
    fn an_index_result_is_held_to_what_a_model_could_send() {
        let face = |x: f64, w: f64, embedding: Vec<f32>| PhotoIndexFaceInput {
            frame_ms: None,
            detector_face_id: Some("insightface:0:0".to_string()),
            bbox_x: x,
            bbox_y: 0.1,
            bbox_w: w,
            bbox_h: 0.2,
            confidence: Some(0.9),
            embedding_model: Some("arcface".to_string()),
            embedding: Some(embedding),
        };
        let result = |faces: Vec<PhotoIndexFaceInput>| PhotoIndexResult {
            file_uuid: None,
            ino: None,
            source_version: None,
            status: Some("ready".to_string()),
            error: None,
            image_embedding_model: None,
            image_embedding: None,
            frame_embeddings: Vec::new(),
            perceptual_hash: None,
            faces: Some(faces),
            clip_analyzed: Some(false),
        };

        // Too many faces: the first of them, in the detector's order.
        let mut crowd = result((0..MAX_FACES_PER_IMAGE + 50).map(|_| face(0.1, 0.2, vec![1.0, 0.0])).collect());
        crowd.check().unwrap();
        assert_eq!(crowd.faces.as_ref().unwrap().len(), MAX_FACES_PER_IMAGE);

        // A box that is not inside the image is not a face.
        let mut boxes = result(vec![
            face(0.1, 0.2, vec![1.0]),
            face(f64::NAN, 0.2, vec![1.0]),
            face(-5.0, 0.2, vec![1.0]),
            face(0.1, 1e30, vec![1.0]),
            face(0.1, 0.0, vec![1.0]),
            face(0.95, 0.2, vec![1.0]),
        ]);
        boxes.check().unwrap();
        assert_eq!(boxes.faces.as_ref().unwrap().len(), 1);

        // A vector no model sends refuses the whole result.
        for bad in [vec![], vec![0.0; crate::common::photo_embedding::MAX_EMBEDDING_DIM + 1], vec![f32::NAN]] {
            assert!(result(vec![face(0.1, 0.2, bad.clone())]).check().is_err());
            let mut image = result(Vec::new());
            image.image_embedding = Some(bad.clone());
            assert!(image.check().is_err());
            let mut frames = result(Vec::new());
            frames.frame_embeddings = vec![FrameEmbedding { frame_ms: 0, embedding: bad }];
            assert!(frames.check().is_err());
        }
        let mut videos = result(Vec::new());
        videos.frame_embeddings = (0..MAX_FRAME_EMBEDDINGS as i64 + 1)
            .map(|frame_ms| FrameEmbedding { frame_ms, embedding: vec![1.0] })
            .collect();
        assert!(videos.check().is_err());
        let mut hash = result(Vec::new());
        hash.perceptual_hash = Some("f".repeat(5000));
        assert!(hash.check().is_err());

        // And the store refuses it too, before it takes the write lock.
        let fx = fixture();
        let asset = fx.seed(test_asset_upsert("checked", 51, "checked.jpg")).unwrap();
        assert!(fx.store.apply_index_result(asset.id, result(vec![face(0.1, 0.2, vec![f32::NAN])])).is_err());
        assert!(fx.store.list_asset_faces(asset.id).unwrap().is_empty());
    }

    /// SD-25: a photo's faces go to the clusters of its file's owner as the
    /// inode says now. After a chown, the photo's next faces join the new
    /// owner's clusters, with nothing to bring up to date first.
    #[test]
    fn a_photos_faces_follow_a_chown_of_its_file() {
        let fx = fixture();
        let store = &fx.store;
        let face = PhotoIndexFaceInput {
            frame_ms: None,
            detector_face_id: Some("insightface:0:0".to_string()),
            bbox_x: 0.1,
            bbox_y: 0.1,
            bbox_w: 0.2,
            bbox_h: 0.2,
            confidence: Some(0.9),
            embedding_model: Some("arcface".to_string()),
            embedding: Some(vec![1.0, 0.0, 0.0]),
        };
        let chown = |ino: u64, owner: u32| {
            let mut inode = (*fx.inodes.get_inode(ino).unwrap().unwrap()).clone();
            inode.owner_uid = owner;
            fx.inodes.save_inode(Arc::new(inode)).unwrap();
        };
        let index = |asset_id: i64| {
            store
                .apply_index_result(
                    asset_id,
                    PhotoIndexResult {
                        file_uuid: None,
                        ino: None,
                        source_version: None,
                        status: Some("ready".to_string()),
                        error: None,
                        image_embedding_model: None,
                        image_embedding: None,
                        frame_embeddings: Vec::new(),
                        perceptual_hash: None,
                        faces: Some(vec![face.clone()]),
                        clip_analyzed: Some(false),
                    },
                )
                .unwrap();
            store.list_asset_faces(asset_id).unwrap()[0].cluster_id.unwrap()
        };
        let owner_of = |cluster: i64| {
            store
                .reader()
                .query_row("SELECT owner_uid FROM photo_face_clusters WHERE id = ?1", params![cluster], |row| {
                    row.get::<_, Option<i64>>(0)
                })
                .unwrap()
        };
        let moved = fx.seed(test_asset_upsert("moved", 921, "moved.jpg")).unwrap();
        let theirs = fx.seed(test_asset_upsert("theirs", 922, "theirs.jpg")).unwrap();
        chown(922, 2000);
        let before = index(moved.id);
        let their_cluster = index(theirs.id);
        assert_ne!(before, their_cluster);
        assert_eq!((owner_of(before), owner_of(their_cluster)), (Some(1000), Some(2000)));

        chown(921, 2000);
        assert_eq!(index(moved.id), their_cluster, "the new owner's cluster");
    }

    /// PA-61: the detector's ids are its output order, which a rotation
    /// changes. Manual work follows the face by embedding, not by that order;
    /// a face that matches nothing on record starts clean.
    #[test]
    fn manual_face_work_follows_the_face_not_the_detector_order() {
        let fx = fixture();
        let store = &fx.store;
        let asset = fx.seed(test_asset_upsert("faces", 802, "faces.jpg")).unwrap();
        let face = |index: usize, embedding: Vec<f32>, x: f64| PhotoIndexFaceInput {
            frame_ms: None,
            detector_face_id: Some(format!("insightface:0:{index}")),
            bbox_x: x,
            bbox_y: 0.1,
            bbox_w: 0.2,
            bbox_h: 0.2,
            confidence: Some(0.9),
            embedding_model: Some("arcface".to_string()),
            embedding: Some(embedding),
        };
        let result = |faces: Vec<PhotoIndexFaceInput>| PhotoIndexResult {
            file_uuid: None,
            ino: None,
            source_version: None,
            status: Some("ready".to_string()),
            error: None,
            image_embedding_model: None,
            image_embedding: None,
            frame_embeddings: Vec::new(),
            perceptual_hash: None,
            faces: Some(faces),
            clip_analyzed: Some(false),
        };
        let alice = vec![1.0, 0.0, 0.0];
        let poster = vec![0.0, 1.0, 0.0];
        store
            .apply_index_result(asset.id, result(vec![face(0, alice.clone(), 0.1), face(1, poster.clone(), 0.6)]))
            .unwrap();
        let before = store.list_asset_faces(asset.id).unwrap();
        let id_of = |faces: &[PhotoAssetFace], x: f64| faces.iter().find(|f| (f.bbox_x - x).abs() < 1e-9).unwrap().id;
        store.set_face_manual_status(id_of(&before, 0.1), ManualStatus::Confirmed).unwrap();
        store.set_face_manual_status(id_of(&before, 0.6), ManualStatus::NotAFace).unwrap();

        // Rotated: the same two faces come back in the other order (and
        // other boxes), plus one new face.
        store
            .apply_index_result(
                asset.id,
                result(vec![
                    face(0, vec![0.05, 0.99, 0.0], 0.3),
                    face(1, vec![0.99, 0.05, 0.0], 0.7),
                    face(2, vec![0.0, 0.0, 1.0], 0.75),
                ]),
            )
            .unwrap();
        let after = store.list_asset_faces(asset.id).unwrap();
        let status_at = |x: f64| after.iter().find(|f| (f.bbox_x - x).abs() < 1e-9).unwrap().manual_status;
        assert_eq!(status_at(0.7), ManualStatus::Confirmed, "alice's confirmation followed alice");
        assert_eq!(status_at(0.3), ManualStatus::NotAFace, "the poster stayed not-a-face");
        assert_eq!(status_at(0.75), ManualStatus::None, "a new face starts clean");
    }

    /// PA-24: a result whose face stage did not run keeps the faces and the
    /// manual work on them; one whose clip stage did not run keeps the vector
    /// and the hash.
    #[test]
    fn a_stage_that_did_not_run_leaves_its_data_alone() {
        let fx = fixture();
        let store = &fx.store;
        let asset = fx.seed(test_asset_upsert("keep", 801, "keep.jpg")).unwrap();
        let base = PhotoIndexResult {
            file_uuid: None,
            ino: None,
            source_version: None,
            status: Some("ready".to_string()),
            error: None,
            image_embedding_model: Some("clip-model".to_string()),
            image_embedding: Some(vec![0.25, 0.5]),
            frame_embeddings: Vec::new(),
            perceptual_hash: Some("phash64:00ff".to_string()),
            faces: Some(vec![PhotoIndexFaceInput {
                frame_ms: None,
                detector_face_id: Some("insightface:0:0".to_string()),
                bbox_x: 0.1,
                bbox_y: 0.1,
                bbox_w: 0.2,
                bbox_h: 0.2,
                confidence: Some(0.9),
                embedding_model: None,
                embedding: None,
            }]),
            clip_analyzed: Some(true),
        };
        store.apply_index_result(asset.id, base.clone()).unwrap();
        let face = store.list_asset_faces(asset.id).unwrap()[0].clone();
        store.set_face_manual_status(face.id, ManualStatus::Confirmed).unwrap();

        // Face detection off, clip failed: a skipped result.
        let skipped = PhotoIndexResult {
            status: Some("skipped".to_string()),
            error: Some("face: face detection is disabled".to_string()),
            image_embedding_model: None,
            image_embedding: None,
            perceptual_hash: None,
            faces: None,
            clip_analyzed: Some(false),
            ..base.clone()
        };
        store.apply_index_result(asset.id, skipped).unwrap();
        let faces = store.list_asset_faces(asset.id).unwrap();
        assert_eq!(faces.len(), 1, "the face stays");
        assert_eq!(faces[0].manual_status, ManualStatus::Confirmed, "and so does the manual work");
        let kept = store.get_asset(asset.id).unwrap().unwrap();
        assert_eq!(kept.face_count, 1);
        assert_eq!(kept.photo_index_status, "skipped");
        let (hash, has_vector): (Option<String>, bool) = store
            .reader()
            .query_row(
                "SELECT perceptual_hash, image_embedding IS NOT NULL FROM photo_assets WHERE ino = ?1",
                params![asset.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!((hash.as_deref(), has_vector), (Some("phash64:00ff"), true));

        // Clip ran again, faces did not: the faces still stay.
        let clip_only = PhotoIndexResult { faces: None, perceptual_hash: Some("phash64:0f0f".to_string()), ..base };
        store.apply_index_result(asset.id, clip_only).unwrap();
        assert_eq!(store.list_asset_faces(asset.id).unwrap().len(), 1);
    }

    /// metadata-architecture-fixes-2026-12-28.md M4: what is on record is of
    /// the content the file has. A result of an earlier content is not taken,
    /// and one of the content written since clears what its stages did not
    /// make again; a video's moments go with every analysis of its pictures.
    #[test]
    fn an_analysis_is_of_the_content_the_file_has() {
        let fx = fixture();
        let store = &fx.store;
        let asset = fx.seed(test_asset_upsert("clip", 901, "clip.mp4")).unwrap();
        let version = |by: i64| {
            store.writer().execute("UPDATE inodes SET content_version = content_version + ?1 WHERE ino = 901", [by]).unwrap();
            store.reader().query_row("SELECT content_version FROM inodes WHERE ino = 901", [], |row| row.get::<_, i64>(0)).unwrap()
        };
        let result = |source_version: i64, value: serde_json::Value| {
            let mut result: PhotoIndexResult = serde_json::from_value(value).unwrap();
            result.source_version = Some(source_version);
            result
        };
        let on_record = || {
            store
                .reader()
                .query_row(
                    "SELECT image_embedding IS NOT NULL, perceptual_hash, faces_analyzed, analyzed_version,
                            (SELECT COUNT(*) FROM photo_asset_frames f WHERE f.ino = a.ino)
                       FROM photo_assets a WHERE ino = 901",
                    [],
                    |row| Ok((row.get::<_, bool>(0)?, row.get::<_, Option<String>>(1)?, row.get::<_, bool>(2)?, row.get::<_, Option<i64>>(3)?, row.get::<_, i64>(4)?)),
                )
                .unwrap()
        };
        let whole = || {
            serde_json::json!({
                "status": "ready", "image_embedding_model": "m", "image_embedding": [0.5], "perceptual_hash": "phash64:0",
                "clip_analyzed": true, "faces": [], "frame_embeddings": [{"frame_ms": 0, "embedding": [0.5]}, {"frame_ms": 9000, "embedding": [0.5]}],
            })
        };
        let first = version(0);
        store.apply_index_result(asset.id, result(first, whole())).unwrap();
        assert_eq!(on_record(), (true, Some("phash64:0".into()), true, Some(first), 2));

        // Written again: the late result of the old content is not taken.
        let second = version(1);
        let late = store.apply_index_result(asset.id, result(first, whole())).unwrap_err();
        assert!(PhotoStoreError::is(&*late, PhotoStoreError::AnalysisOvertaken));
        // Of the new content only the faces were looked for.
        store.apply_index_result(asset.id, result(second, serde_json::json!({ "status": "ready", "clip_analyzed": false, "faces": [] }))).unwrap();
        assert_eq!(on_record(), (false, None, true, Some(second), 0));

        // A stage that did not run on the same content leaves what is there.
        store.apply_index_result(asset.id, result(second, whole())).unwrap();
        store.apply_index_result(asset.id, result(second, serde_json::json!({ "status": "ready", "clip_analyzed": false }))).unwrap();
        assert_eq!(on_record(), (true, Some("phash64:0".into()), true, Some(second), 2));
        // The pictures looked at again and no moment kept: the old ones go.
        store
            .apply_index_result(asset.id, result(second, serde_json::json!({ "status": "ready", "image_embedding_model": "m", "clip_analyzed": true })))
            .unwrap();
        assert_eq!(on_record(), (false, None, true, Some(second), 0));
        // Skipped, of a content written since: nothing of the old one stays.
        store.apply_index_result(asset.id, result(second, whole())).unwrap();
        let third = version(1);
        store.apply_index_result(asset.id, result(third, serde_json::json!({ "status": "skipped", "clip_analyzed": false }))).unwrap();
        assert_eq!(on_record(), (false, None, false, Some(third), 0));
    }

    /// `count_assets_for_index_catalog` replaced a Rust-side
    /// `.filter(check_visible)`, so its SQL predicate has to agree with the
    /// ACL rules `services::access::check_visible` applies.
    #[test]
    fn catalog_count_applies_the_same_acl_rules_as_check_visible() {
        let fx = fixture();
        // (ino, owner, mode, acl principal): the branches of `check_visible`
        // (the owner whatever the mode since PA-130) and one that must fail.
        let cases: [(u64, &str, u32, u32, Option<&str>); 5] = [
            (11, "own.jpg", 10000, 0o644, None),
            (12, "other.jpg", 12000, 0o600, None),
            (13, "acl.jpg", 12000, 0o600, Some("10000")),
            (14, "world.jpg", 12000, 0o600, Some("*")),
            (15, "write-only.jpg", 10000, 0o200, None),
        ];
        for (ino, filename, owner, mode, principal) in cases {
            fx.seed(test_asset_upsert(&format!("uuid-{ino}"), ino, filename))
                .unwrap();
            let mut inode = (*fx.inodes.get_inode(ino).unwrap().unwrap()).clone();
            inode.owner_uid = owner;
            inode.mode = mode;
            if let Some(principal) = principal {
                inode
                    .acl
                    .entries
                    .insert(principal.to_string(), vec![Permission::Read]);
            }
            fx.inodes.save_inode(Arc::new(inode)).unwrap();
        }

        let restricted = AssetVisibilityFilter {
            unrestricted: false,
            uid: 10000,
        };
        let counted = fx
            .store
            .count_assets_for_index_catalog(Some(10000), restricted, &CatalogScope::Everything)
            .unwrap();
        // own.jpg and write-only.jpg (the owner), acl.jpg (uid entry),
        // world.jpg ("*"); not other.jpg.
        assert_eq!(counted, 4);

        // Admin: no predicate at all, so every row counts.
        let counted = fx
            .store
            .count_assets_for_index_catalog(
                Some(10000),
                AssetVisibilityFilter {
                    unrestricted: true,
                    ..restricted
                },
                &CatalogScope::Everything,
            )
            .unwrap();
        assert_eq!(counted, 5);
    }

    /// SD-78: the 20 people a search word names are cut from the people the
    /// caller may see. Cut from everyone's, 20 names of other people's that
    /// came first hid the caller's own.
    #[test]
    fn the_people_a_word_names_are_cut_from_those_allowed() {
        let fx = fixture();
        let store = &fx.store;
        let mut others = HashSet::new();
        for index in 0..25 {
            let person = store.create_person(format!("Aaa taro {index:02}"), Vec::new(), Vec::new()).unwrap();
            others.insert(person.id);
        }
        let mine = store.create_person("Zzz taro".to_string(), Vec::new(), Vec::new()).unwrap();
        let everyone = others.iter().copied().chain([mine.id]).collect::<HashSet<_>>();
        let found = |allowed: &HashSet<i64>| {
            store
                .people_named("taro", |ids| ids.iter().copied().filter(|id| allowed.contains(id)).collect())
                .unwrap()
        };
        assert_eq!(found(&everyone).len(), 20);
        assert!(!found(&everyone).contains(&mine.id), "cut by the 20 before it");
        assert_eq!(found(&[mine.id].into()), vec![mine.id]);
        assert!(found(&HashSet::new()).is_empty());
    }

    /// architecture-review-person-names-2026-10-18.md: a text names people by
    /// one rule. An exact name or alias first, then the names it mentions
    /// (a Latin name as a word, and not inside another person's longer name),
    /// then the names it is part of; only the best kind, and the kind is
    /// picked among the people the caller may see.
    #[test]
    fn a_text_names_people_by_one_rule() {
        let fx = fixture();
        let store = &fx.store;
        let person = |name: &str, aliases: &[&str]| {
            store
                .create_person(name.to_string(), aliases.iter().map(|alias| alias.to_string()).collect(), Vec::new())
                .unwrap()
                .id
        };
        let sato = person("佐藤", &[]);
        let hanako = person("佐藤 花子", &["はなちゃん"]);
        let ann = person("Ann", &["アン"]);
        let everyone = |ids: &[i64]| ids.iter().copied().collect::<HashSet<_>>();
        let named = |text: &str| store.people_named(text, everyone).unwrap();

        assert_eq!(named("佐藤"), vec![sato], "exact, not the longer name it is part of");
        assert_eq!(named("  ANN "), vec![ann], "case and spaces");
        assert_eq!(named("佐藤 花子と海"), vec![hanako], "mentioned: 佐藤 is inside the longer name");
        assert_eq!(named("佐藤と佐藤 花子"), vec![sato, hanako], "each mentioned on its own");
        assert_eq!(named("はなちゃんの誕生日"), vec![hanako], "an alias");
        assert_eq!(named("アンの写真"), vec![ann]);
        assert_eq!(named("ann's trip"), vec![ann], "a word");
        assert!(named("planning").is_empty(), "not inside another word");
        assert_eq!(named("花子"), vec![hanako], "part of a name");
        assert!(named("鈴木").is_empty());

        // 佐藤 exactly, but the caller may not see 佐藤: the name they may see
        // that the text is part of answers, as if 佐藤 were not there.
        let without_sato = |ids: &[i64]| ids.iter().copied().filter(|id| *id != sato).collect::<HashSet<_>>();
        assert_eq!(store.people_named("佐藤", without_sato).unwrap(), vec![hanako]);
    }

    /// SD-26: a name is taken per creator. Two people of different creators
    /// share a name; the same creator's second one is refused with the
    /// store's own error, not SQLite's text.
    #[test]
    fn a_name_is_taken_per_creator() {
        let fx = fixture();
        let store = &fx.store;
        let mine = store.create_person_as(Some(1000), "Mother".to_string(), Vec::new(), Vec::new()).unwrap();
        let theirs = store.create_person_as(Some(2000), " mother ".to_string(), Vec::new(), Vec::new()).unwrap();
        assert_ne!(mine.id, theirs.id);
        let again = store.create_person_as(Some(1000), "MOTHER".to_string(), Vec::new(), Vec::new());
        assert!(PhotoStoreError::is(&*again.unwrap_err(), PhotoStoreError::PersonNameTaken));
        // A rename into a name of the same creator's is refused the same way.
        let other = store.create_person_as(Some(1000), "Father".to_string(), Vec::new(), Vec::new()).unwrap();
        let renamed = store.update_person(other.id, Some("mother".to_string()), None, None, None);
        assert!(PhotoStoreError::is(&*renamed.unwrap_err(), PhotoStoreError::PersonNameTaken));
        // And another creator's rename to it is not (theirs has "mother" too).
        assert_eq!(store.people_named_by(Some(1000), "Mother", Some(mine.id)).unwrap().len(), 0);
        assert_eq!(store.people_named_by(Some(1000), "Mother", None).unwrap().len(), 1);
        assert_eq!(store.people_named_by(Some(2000), "mother", None).unwrap().len(), 1);
        // People with no recorded creator share one space among themselves.
        store.create_person("Uncle".to_string(), Vec::new(), Vec::new()).unwrap();
        assert!(store.create_person("uncle".to_string(), Vec::new(), Vec::new()).is_err());
        store.create_person_as(Some(1000), "Uncle".to_string(), Vec::new(), Vec::new()).unwrap();
    }

    /// SD-76: the photos a gate lets through, named for the vector indexes,
    /// and `None` for a scope too large to name.
    #[test]
    fn the_photos_of_a_scope_are_named_unless_there_are_too_many() {
        let fx = fixture();
        for ino in [61u64, 62, 63] {
            fx.seed(test_asset_upsert(&format!("scope-{ino}"), ino, &format!("{ino}.jpg"))).unwrap();
        }
        let gate = AssetGate {
            index_uid: Some(1000),
            visibility: AssetVisibilityFilter { unrestricted: true, uid: 1000 },
            scope: CatalogScope::Everything,
        };
        let mut refs = fx.store.gated_asset_refs(&gate, 3).unwrap().expect("three fit");
        refs.sort();
        assert_eq!(
            refs,
            vec![(61, "scope-61".to_string()), (62, "scope-62".to_string()), (63, "scope-63".to_string())]
        );
        assert!(fx.store.gated_asset_refs(&gate, 2).unwrap().is_none(), "one too many");
    }

    /// The catalog aggregates replaced "load every row, filter in Rust, count
    /// in a BTreeMap", so they have to agree with that loop
    /// — including which rows the visibility predicate drops.
    #[test]
    fn catalog_groups_agree_with_counting_the_rows_in_rust() {
        let fx = fixture();
        let seed = |ino: u64, path: &str, make: Option<&str>, model: Option<&str>| {
            let filename = path.rsplit('/').next().unwrap().to_string();
            let mut asset = test_asset_upsert(&format!("uuid-{ino}"), ino, &filename);
            asset.virtual_path = path.to_string();
            asset.camera_make = make.map(str::to_string);
            asset.camera_model = model.map(str::to_string);
            fx.seed(asset).unwrap();
        };
        seed(20, "/trips/2026/a.jpg", Some("Canon"), Some("EOS R5"));
        seed(21, "/trips/2026/b.jpg", Some("Canon"), Some("EOS R5"));
        // Same camera, but spelled with extra whitespace: SQL sees two groups,
        // the caller's normalization merges them into one option.
        seed(22, "/trips/2026/day1/c.jpg", Some("Canon"), Some("EOS  R5"));
        seed(23, "/other/d.jpg", None, None);
        seed(24, "/root.jpg", Some("Nikon"), None);
        // Not visible to uid 1001: owner-only, no ACL.
        seed(25, "/trips/secret.jpg", Some("Leica"), Some("M11"));
        let mut hidden = (*fx.inodes.get_inode(25).unwrap().unwrap()).clone();
        hidden.owner_uid = 2000;
        hidden.mode = 0o600;
        fx.inodes.save_inode(Arc::new(hidden)).unwrap();

        let visibility = AssetVisibilityFilter {
            unrestricted: false,
            uid: 1000,
        };

        // Cameras: grouped on the raw columns, so "EOS R5" and "EOS  R5" stay
        // apart here and the hidden Leica is absent.
        let cameras = fx.store.group_catalog_cameras(Some(1000), visibility, &CatalogScope::Everything).unwrap();
        let mut got: Vec<(String, String, i64)> = cameras
            .into_iter()
            .map(|(make, model, count)| {
                (make.unwrap_or_default(), model.unwrap_or_default(), count)
            })
            .collect();
        got.sort();
        assert_eq!(
            got,
            vec![
                ("Canon".to_string(), "EOS  R5".to_string(), 1),
                ("Canon".to_string(), "EOS R5".to_string(), 2),
                ("Nikon".to_string(), String::new(), 1),
            ]
        );

        // The row list uses the same predicate, so the totals line up.
        let rows = fx
            .store
            .list_assets_for_index_catalog_visible(Some(1000), visibility, &CatalogScope::Everything)
            .unwrap();
        assert_eq!(rows.len(), 5);
        assert!(!rows.iter().any(|asset| asset.id == 25));
        assert_eq!(
            fx.store
                .count_assets_for_index_catalog(Some(1000), visibility, &CatalogScope::Everything)
                .unwrap(),
            5
        );

        // Admin sees the hidden one through every entry point.
        let unrestricted = AssetVisibilityFilter {
            unrestricted: true,
            ..visibility
        };
        assert_eq!(
            fx.store
                .list_assets_for_index_catalog_visible(Some(1000), unrestricted, &CatalogScope::Everything)
                .unwrap()
                .len(),
            6
        );
    }

    /// `CatalogScope` は `api::shares::SharePhotoScope::contains` を SQL にした
    /// もの。共有経路の 3 ハンドラがこれに乗ったので、
    /// ディレクトリ前置とアルバム所属の判定が Rust 版と一致する必要がある。
    #[test]
    fn catalog_scope_confines_like_share_photo_scope_contains() {
        let fx = fixture();
        let seed = |ino: u64, path: &str, make: Option<&str>| {
            let filename = path.rsplit('/').next().unwrap().to_string();
            let mut asset = test_asset_upsert(&format!("uuid-{ino}"), ino, &filename);
            asset.virtual_path = path.to_string();
            asset.camera_make = make.map(str::to_string);
            asset.camera_model = Some("X".to_string());
            fx.seed(asset).unwrap()
        };
        let inside = seed(30, "/share/a.jpg", Some("Canon"));
        let nested = seed(31, "/share/sub/b.jpg", Some("Canon"));
        // 前置が文字列として似ているだけの兄弟: `/share` の子ではない。
        let sibling = seed(32, "/share-other/c.jpg", Some("Nikon"));
        let outside = seed(33, "/elsewhere/d.jpg", Some("Nikon"));

        let visibility = AssetVisibilityFilter {
            unrestricted: true,
            uid: 1000,
        };
        let ids = |scope: &CatalogScope| {
            let mut got = fx
                .store
                .list_assets_for_index_catalog_visible(Some(1000), visibility, scope)
                .unwrap()
                .into_iter()
                .map(|asset| asset.id)
                .collect::<Vec<_>>();
            got.sort();
            got
        };

        // ディレクトリ: 自身と子孫だけ。`/share-other` は入らない。
        assert_eq!(ids(&CatalogScope::Directory("/share".to_string())), vec![30, 31]);
        // 末尾スラッシュの有無で結果が変わらないこと。
        assert_eq!(ids(&CatalogScope::Directory("/share/".to_string())), vec![30, 31]);
        // 空パスは「全部」— SharePhotoScope::contains の root_path.is_empty() と同じ。
        assert_eq!(
            ids(&CatalogScope::Directory(String::new())),
            vec![30, 31, 32, 33]
        );
        assert_eq!(ids(&CatalogScope::Everything), vec![30, 31, 32, 33]);

        // アルバム: 入れた 2 枚だけ。
        let album = fx
            .store
            .create_album(1000, "a".to_string(), None)
            .unwrap();
        fx.store
            .add_album_items(album.id, 1000, &[inside.id, sibling.id])
            .unwrap();
        let album_scope = CatalogScope::Album {
            album_id: album.id,
            owner_uid: 1000,
        };
        assert_eq!(ids(&album_scope), vec![30, 32]);
        // 別ユーザーのアルバムとしては引けない。
        assert!(ids(&CatalogScope::Album {
            album_id: album.id,
            owner_uid: 2000,
        })
        .is_empty());

        // 集計もカウントも同じスコープに従う。
        assert_eq!(
            fx.store
                .count_assets_for_index_catalog(Some(1000), visibility, &album_scope)
                .unwrap(),
            2
        );
        let mut cameras = fx
            .store
            .group_catalog_cameras(Some(1000), visibility, &album_scope)
            .unwrap()
            .into_iter()
            .map(|(make, _, count)| (make.unwrap_or_default(), count))
            .collect::<Vec<_>>();
        cameras.sort();
        assert_eq!(
            cameras,
            vec![("Canon".to_string(), 1), ("Nikon".to_string(), 1)]
        );
        let _ = (nested, outside);
    }

    #[test]
    fn derivative_status_reset_and_id_paging_cover_every_asset() {
        let fx = fixture();
        let a = fx
            .seed(test_asset_upsert("uuid-a", 30, "a.jpg"))
            .unwrap();
        let b = fx
            .seed(test_asset_upsert("uuid-b", 10, "b.jpg"))
            .unwrap();
        let c = fx
            .seed(test_asset_upsert("uuid-c", 20, "c.jpg"))
            .unwrap();
        for asset in [&a, &b, &c] {
            fx.store
                .mark_asset_derivative_status(asset.id, "ready", None)
                .unwrap();
        }

        // Paging walks ids ascending and terminates with an empty page.
        assert_eq!(fx.store.list_asset_ids_after(0, 2).unwrap(), vec![10, 20]);
        assert_eq!(fx.store.list_asset_ids_after(20, 2).unwrap(), vec![30]);
        assert!(fx.store.list_asset_ids_after(30, 2).unwrap().is_empty());

        // Dropping the cache flips every row, not just the ones a listing
        // happened to show.
        assert_eq!(
            fx.store
                .reset_all_derivative_status(derivative_status::PENDING, None)
                .unwrap(),
            3
        );
        for asset in [&a, &b, &c] {
            let row = fx.store.get_asset(asset.id).unwrap().unwrap();
            assert_eq!(row.derivative_status, derivative_status::PENDING);
            assert_eq!(row.derivative_error, None);
        }
    }

    #[test]
    fn every_derivative_status_constant_passes_the_schema_check() {
        let fx = fixture();
        let asset = fx
            .seed(test_asset_upsert("uuid-a", 30, "a.jpg"))
            .unwrap();
        for status in [
            derivative_status::PENDING,
            derivative_status::READY,
            derivative_status::ERROR,
        ] {
            fx.store
                .mark_asset_derivative_status(asset.id, status, None)
                .unwrap_or_else(|e| panic!("{status}: {e}"));
            assert_eq!(
                fx.store.get_asset(asset.id).unwrap().unwrap().derivative_status,
                status
            );
        }
        // The values the worker used to write. The CHECK rejects them, and
        // that rejection is what silently kept the column at `ready`.
        for rejected in ["generating", "missing"] {
            assert!(
                fx.store
                    .mark_asset_derivative_status(asset.id, rejected, None)
                    .is_err(),
                "{rejected} should not pass the schema CHECK"
            );
        }
    }

    /// face-cluster-match-outside-writer-2026-10-13.md, with the version of
    /// architecture-review-face-clusters-2026-10-18.md: a photo's faces are
    /// matched against the owner's exemplars on a read connection before the
    /// write lock. Under it the match is used while the version is the one it
    /// was read at, and then only the exemplars added since are read; a
    /// cluster made in between, an exemplar added by hand, or another owner
    /// moves the version, and the face is matched again in full.
    #[test]
    fn a_face_matched_before_the_lock_sees_what_changed_under_it() {
        let fx = fixture();
        let store = &fx.store;
        let (alice, bob, carol) = (vec![1.0, 0.0, 0.0], vec![0.0, 1.0, 0.0], vec![0.0, 0.0, 1.0]);
        let face = |index: usize, embedding: &[f32]| PhotoIndexFaceInput {
            frame_ms: None,
            detector_face_id: Some(format!("insightface:0:{index}")),
            bbox_x: 0.1 + index as f64 * 0.3,
            bbox_y: 0.1,
            bbox_w: 0.2,
            bbox_h: 0.2,
            confidence: Some(0.9),
            embedding_model: Some("arcface".to_string()),
            embedding: Some(embedding.to_vec()),
        };
        let index = |asset_id: i64, faces: Vec<PhotoIndexFaceInput>| {
            store
                .apply_index_result(
                    asset_id,
                    PhotoIndexResult {
                        file_uuid: None,
                        ino: None,
                        source_version: None,
                        status: Some("ready".to_string()),
                        error: None,
                        image_embedding_model: None,
                        image_embedding: None,
                        frame_embeddings: Vec::new(),
                        perceptual_hash: None,
                        faces: Some(faces),
                        clip_analyzed: Some(false),
                    },
                )
                .unwrap();
            store.list_asset_faces(asset_id).unwrap().iter().map(|f| f.cluster_id.unwrap()).collect::<Vec<_>>()
        };
        let prematch = |asset_id: i64, embedding: &[f32]| {
            prematch_face_clusters(&store.reader(), asset_id, &[face(0, embedding)]).unwrap()
        };
        let under_lock = |asset_id: i64, embedding: &[f32], prior: Option<PriorFaceMatch>| {
            let mut conn = store.writer();
            let tx = crate::stores::db::begin_write(&mut conn).unwrap();
            let cluster =
                find_or_create_face_cluster(&tx, Some("arcface"), &f32_vec_to_blob(embedding), asset_id, 1, prior)
                    .unwrap();
            tx.commit().unwrap();
            cluster
        };
        let photo = fx.seed(test_asset_upsert("late", 830, "late.jpg")).unwrap();
        let owner = |asset_id: i64| photo_owner_uid(&store.reader(), asset_id).unwrap();

        // The second face of one photo joins the cluster its first face made
        // under the same lock, which the prematch could not have seen.
        let twice = fx.seed(test_asset_upsert("twice", 831, "twice.jpg")).unwrap();
        let alices = index(twice.id, vec![face(0, &alice), face(1, &alice)]);
        assert_eq!(alices[0], alices[1]);
        let alice_cluster = alices[0];

        // A cluster made between the prematch and the lock: the version moved,
        // the match no longer holds, and the full match joins it.
        let before_bob = prematch(photo.id, &bob);
        assert!(before_bob.best[0].is_some_and(|(_, score)| score < 0.5), "only alice's, below the threshold");
        let bob_photo = fx.seed(test_asset_upsert("bob", 832, "bob.jpg")).unwrap();
        let bob_cluster = index(bob_photo.id, vec![face(0, &bob)])[0];
        assert!(!before_bob.holds(&store.reader(), owner(photo.id)).unwrap());
        assert_eq!(under_lock(photo.id, &bob, None), bob_cluster);

        // While it holds, the exemplars it saw are not read again: a prematch
        // that found nothing for carol stands, though alice's exemplar is
        // among those it saw.
        let none_for_carol = prematch(photo.id, &carol);
        assert!(none_for_carol.holds(&store.reader(), owner(photo.id)).unwrap());
        let stale = PriorFaceMatch { best: None, ..none_for_carol.for_face(0).unwrap() };
        let trusted = under_lock(photo.id, &alice, Some(stale));
        assert_ne!(trusted, alice_cluster, "a new cluster, not alice's");
        // ...not for a photo of another owner than the one it was matched for.
        assert!(!none_for_carol.holds(&store.reader(), Some(2000)).unwrap());

        // A face moved by hand becomes an exemplar of the cluster it went to:
        // the version moves, and the next face like it joins that cluster,
        // not the one it was first matched to.
        let carols = index(fx.seed(test_asset_upsert("carol", 833, "carol.jpg")).unwrap().id, vec![face(0, &carol)]);
        let near_bob = vec![0.6, 0.8, 0.0];
        let near_bob_face = fx.seed(test_asset_upsert("near-bob", 834, "near-bob.jpg")).unwrap();
        index(near_bob_face.id, vec![face(0, &near_bob)]);
        let before_move = prematch(photo.id, &carol);
        let moved_face = store.list_asset_faces(near_bob_face.id).unwrap()[0].id;
        store.move_face_to_cluster(moved_face, Some(carols[0])).unwrap();
        assert!(!before_move.holds(&store.reader(), owner(photo.id)).unwrap());
        let again = fx.seed(test_asset_upsert("near-bob-2", 835, "near-bob-2.jpg")).unwrap();
        assert_eq!(index(again.id, vec![face(0, &near_bob)])[0], carols[0], "matched to the exemplar moved by hand");
    }
}
