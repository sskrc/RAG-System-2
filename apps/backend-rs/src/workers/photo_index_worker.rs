use crate::common::thumbnail_maker::generate_whole_thumbnail_data;
use crate::workers::photo_similarity_worker::PhotoSimilarityJob;
use crate::common::settings::Settings;
use crate::common::event::{FsEvent, PhotoEvent};
use crate::common::media_types::media_kind_for_name;
use crate::stores::settings_store::SettingsStore;
use crate::stores::photo_store::{PhotoIndexFaceInput, PhotoIndexResult, PhotoStore, PhotoStoreError};
use crate::fsops::FileOps;
use crate::storage::Storage;
use crate::stores::task_kind::{Claim, PhotoIndexPayload, Stage, TaskKind};
use crate::stores::task_kind::Task;
use crate::services::task_queue::protocol::{Ack, ChildResult, ClaimRequest, QueueClient, WaitRequest};
use crate::workers::stage_batch::{fail_batch, release_unfinished, StageProcessor, StageRunner, StageWork, WindowTurn, BLOCKED_RETRY, UNREACHABLE_RELEASE_DELAY_SECONDS};
use ai_router_client::{CallOptions, Capabilities, Reach, RouterClient, ServiceKind};
use crate::stores::photo_store::FrameEmbedding;
use crate::stores::task_kind::{FailureCause, StageFailure};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Arc;
use crate::common::arbiter::media::MediaJobClass;
use crate::common::video_extract;
use tokio::sync::{broadcast, mpsc};
use tokio::time::{sleep, Duration};
use tokio_util::task::AbortOnDropHandle;
use futures::StreamExt;

const PHOTO_VIDEO_MAX_FRAMES_ENV: &str = "PHOTO_VIDEO_MAX_FRAMES";
const DEFAULT_PHOTO_VIDEO_MAX_FRAMES: usize = 3;
/// 1 リクエストに載せる画像枚数。CLIP はバッチで GPU 効率が桁違いに変わる一方、
/// チャット優先の譲渡 (`pause_photo_for_chat_priority`) とリース延長はバッチ境界
/// でしか行えないので、この 2 つの折り合いで 12 枚。
const PHOTO_ANALYZE_BATCH_SIZE: usize = 12;
/// 1 リクエストの生画像バイト数の上限。RAW/TIFF のような巨大な原本が並ぶと
/// base64 とリクエストボディの複製でメモリが数百 MB 単位に膨らむため、枚数より
/// 先にこちらでバッチを切る。
const PHOTO_ANALYZE_BATCH_MAX_BYTES: usize = 48 * 1024 * 1024;
#[derive(Debug, Clone, Default, Deserialize)]
struct PhotoAnalyzeResponse {
    image_embedding_model: Option<String>,
    image_embedding: Option<Vec<f32>>,
    perceptual_hash: Option<String>,
    #[serde(default)]
    faces: Vec<PhotoIndexFaceInput>,
    /// その 1 枚だけが失敗したときに入る。
    error: Option<String>,
}

/// 1 回の解析リクエストに載せる 1 枚分の入力。静止画なら 1 件、動画なら
/// サンプリングしたフレームごとに 1 件。
#[derive(Debug, Clone)]
struct PhotoAnalyzeInput {
    frame_ms: Option<i64>,
    bytes: Vec<u8>,
}

/// バッチに詰めるために入力まで用意し終えたタスク。
struct PreparedPhotoTask {
    /// 元の `batch` 内の位置 (サービス断でまとめて返すときに使う)。
    batch_index: usize,
    claim: Claim,
    context: PhotoIndexTaskContext,
    inputs: Vec<PhotoAnalyzeInput>,
}

/// 入力を先に用意しておくタスクの数。1 枚ずつ用意していたので、その間 GPU の窓を
/// 持ったまま待っていた (performance-2026-12-26.md)。用意は CPU とディスクの仕事で、
/// 送っている間も次のバッチの分が進む。
const PHOTO_PREPARE_AHEAD: usize = 4;

/// 1 件の入力。タスクの中身が読めなければ `Err`。
type PreparedInputs = Result<(PhotoIndexTaskContext, Result<Vec<PhotoAnalyzeInput>, String>), String>;

/// `batch` の入力を [`PHOTO_PREPARE_AHEAD`] 件ずつ並べて用意し、元の順で返す。
/// 流れを捨てると、途中の用意も止まる。
fn prepare_in_order(files: Arc<FileOps>, stage: Stage, batch: Vec<Task>) -> impl futures::Stream<Item = PreparedInputs> {
    futures::stream::iter(batch)
        .map(move |task| {
            let files = files.clone();
            async move {
                let preparing = AbortOnDropHandle::new(tokio::spawn(async move {
                    let context = resolve_task_context(&task)?;
                    let inputs = match stage {
                        Stage::Face => prepare_face_inputs(&files, &context).await,
                        _ => prepare_clip_inputs(&files, &context).await,
                    };
                    Ok((context, inputs))
                }));
                preparing.await.unwrap_or_else(|error| Err(format!("the pictures could not be prepared: {error}")))
            }
        })
        .buffered(PHOTO_PREPARE_AHEAD)
}

/// これ以上このバッチに画像を足さないか。最初の 1 件は上限を超えていても必ず
/// 入れる (単体で上限を超える巨大画像でも前に進めるように)。
fn photo_batch_is_full(prepared_tasks: usize, image_count: usize, byte_count: usize) -> bool {
    prepared_tasks > 0
        && (image_count >= PHOTO_ANALYZE_BATCH_SIZE || byte_count >= PHOTO_ANALYZE_BATCH_MAX_BYTES)
}

#[derive(Debug, Clone)]
struct PhotoIndexTaskContext {
    asset_id: i64,
    file_uuid: String,
    filename: String,
    media_type: String,
    extension: String,
    ino: u64,
    source_version: i64,
}

/// Why a request brought no results.
#[derive(Debug)]
struct AnalyzeFailure {
    detail: String,
    /// The token had no place for the request the whole time it waited: the
    /// pictures were not looked at.
    unsent: bool,
}

/// The face or clip service a photo batch runs on: AI-Router's, under the
/// window of the batch (`X-AI-Window`).
#[derive(Clone)]
struct PhotoIndexAiClient {
    router: RouterClient,
    options: CallOptions,
    kind: ServiceKind,
    /// The batch's window; none in a test that has only its name.
    turn: Option<Arc<WindowTurn>>,
}

impl PhotoIndexAiClient {
    fn under(router: RouterClient, turn: Arc<WindowTurn>, stage: Stage) -> Self {
        Self { turn: Some(turn.clone()), ..Self::new(router, turn.options(), stage) }
    }

    fn new(router: RouterClient, options: CallOptions, stage: Stage) -> Self {
        Self { router, options, turn: None, kind: if stage == Stage::Face { ServiceKind::Faces } else { ServiceKind::Clip } }
    }

    /// The analysis of `stage` for each input, in requests of at most
    /// `PHOTO_ANALYZE_BATCH_SIZE` images and `PHOTO_ANALYZE_BATCH_MAX_BYTES`
    /// bytes: the face service's faces, or the clip service's embedding and
    /// perceptual hash. An input that failed carries its `error`.
    async fn analyze_images(&self, stage: Stage, inputs: &[&PhotoAnalyzeInput]) -> Result<Vec<PhotoAnalyzeResponse>, AnalyzeFailure> {
        let mut results = Vec::with_capacity(inputs.len());
        let mut start = 0;
        while start < inputs.len() {
            let mut end = start + 1;
            let mut bytes = inputs[start].bytes.len();
            while end < inputs.len() && end - start < PHOTO_ANALYZE_BATCH_SIZE && bytes + inputs[end].bytes.len() <= PHOTO_ANALYZE_BATCH_MAX_BYTES {
                bytes += inputs[end].bytes.len();
                end += 1;
            }
            let chunk = &inputs[start..end];
            let times: Vec<Option<i64>> = chunk.iter().map(|input| input.frame_ms).collect();
            let uploads: Vec<ai_router_client::services::Upload> =
                chunk.iter().enumerate().map(|(index, input)| ai_router_client::services::Upload::bytes(&format!("image-{index}"), input.bytes.clone())).collect();
            let ask = || async {
                match stage {
                    Stage::Face => self.router.faces(uploads.clone(), &times, &self.options).await,
                    _ => self.router.clip_images(uploads.clone(), &times, true, &self.options).await,
                }
            };
            let must_stop = || self.turn.as_ref().is_some_and(|turn| turn.must_stop());
            let part: Vec<PhotoAnalyzeResponse> = crate::services::index_router::with_a_place(must_stop, ask)
                .await
                .map_err(|error| AnalyzeFailure { unsent: crate::services::index_router::has_no_place(&error), detail: format!("photo analysis failed: {error}") })?;
            if part.len() != chunk.len() {
                return Err(AnalyzeFailure { detail: format!("photo analysis failed: {} result(s) for {} image(s)", part.len(), chunk.len()), unsent: false });
            }
            results.extend(part);
            start = end;
        }
        Ok(results)
    }

    /// One input's analysis (the one-by-one retry after a batch failed).
    async fn analyze_image(&self, stage: Stage, input: &PhotoAnalyzeInput) -> Result<PhotoAnalyzeResponse, AnalyzeFailure> {
        let mut results = self.analyze_images(stage, &[input]).await?;
        Ok(results.remove(0))
    }

    /// Whether the router answers for the service, and a row of it is not
    /// found down.
    async fn reachable(&self) -> bool {
        matches!(tokio::time::timeout(Duration::from_secs(5), self.router.capabilities()).await, Ok(Ok(capabilities)) if capabilities.answers(self.kind))
    }
}

use crate::common::env::env_positive_usize;

/// Long edge for a frame shipped to the embedding service. The model resizes
/// to its own input anyway; anything larger is bytes on the wire.
const PHOTO_FRAME_EDGE: u32 = 256;

fn photo_video_keyframe_max_fps() -> f64 {
    crate::common::env::env_optional_f64("PHOTO_VIDEO_KEYFRAME_MAX_FPS")
        .filter(|value| *value >= 0.0)
        .unwrap_or(crate::common::video_frames::DEFAULT_KEYFRAME_MAX_FPS)
}

fn photo_video_max_frames() -> usize {
    env_positive_usize(PHOTO_VIDEO_MAX_FRAMES_ENV, DEFAULT_PHOTO_VIDEO_MAX_FRAMES)
}

/// A photo the AI worker cannot read as it is: it is analysed through the
/// raster the thumbnail pipeline makes (the row's `browser`).
fn thumbnail_required_extension(extension: &str) -> bool {
    !crate::common::media_types::ext_info(extension).is_some_and(|row| row.browser)
}

fn normalize_extension(filename: &str, extension: Option<&str>) -> String {
    if let Some(extension) = extension {
        let value = extension
            .trim()
            .trim_start_matches('.')
            .to_ascii_lowercase();
        if !value.is_empty() {
            return value;
        }
    }
    Path::new(filename)
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.trim_start_matches('.').to_ascii_lowercase())
        .unwrap_or_default()
}

fn normalize_media_type(media_type: Option<&str>, filename: &str) -> String {
    let media_type = media_type
        .map(|value| value.trim().to_ascii_lowercase())
        .filter(|value| !value.is_empty());
    if let Some(media_type) = media_type {
        return media_type;
    }
    media_kind_for_name(filename)
        .map(|value| value.to_string())
        .unwrap_or_default()
}

fn resolve_task_context(task: &Task) -> Result<PhotoIndexTaskContext, String> {
    let payload: PhotoIndexPayload = task.payload()?;
    let filename = if payload.filename.trim().is_empty() { payload.uuid.clone() } else { payload.filename };
    let extension = normalize_extension(&filename, Some(&payload.extension));
    let media_type = normalize_media_type(Some(&payload.media_type), &filename);
    Ok(PhotoIndexTaskContext {
        asset_id: payload.asset_id,
        file_uuid: payload.uuid,
        filename,
        media_type,
        extension,
        ino: payload.ino,
        source_version: payload.source_version,
    })
}

fn build_base_result(context: &PhotoIndexTaskContext) -> PhotoIndexResult {
    PhotoIndexResult {
        file_uuid: Some(context.file_uuid.clone()),
        ino: Some(context.ino),
        source_version: Some(context.source_version),
        status: None,
        error: None,
        image_embedding_model: None,
        image_embedding: None,
        frame_embeddings: Vec::new(),
        perceptual_hash: None,
        // Nothing has run yet: a result built on this touches neither the
        // faces nor the vector on record (PA-24).
        faces: None,
        clip_analyzed: Some(false),
    }
}

fn build_skipped_result(context: &PhotoIndexTaskContext, error: String) -> PhotoIndexResult {
    let mut result = build_base_result(context);
    result.status = Some("skipped".to_string());
    result.error = Some(error);
    result
}

fn build_error_result(context: &PhotoIndexTaskContext, error: String) -> PhotoIndexResult {
    let mut result = build_base_result(context);
    result.status = Some("error".to_string());
    result.error = Some(error);
    result
}

async fn emit_photo_people_changed_for_asset(
    photo_store: &PhotoStore,
    event_tx: &broadcast::Sender<FsEvent>,
    asset_id: Option<i64>,
    reason: &str,
) {
    let (person_ids, cluster_ids) = asset_id
        .map(|id| photo_store.face_scope_ids(id))
        .unwrap_or_default();
    crate::common::event::send_photo_event(
        event_tx,
        PhotoEvent::PeopleChanged {
            asset_id,
            person_ids,
            cluster_ids,
            reason: reason.to_string(),
            actor: None,
            also_told: Default::default(),
        },
    );
}

async fn apply_index_result(
    photo_store: Arc<PhotoStore>,
    storage: &Storage,
    files: &FileOps,
    event_tx: &broadcast::Sender<FsEvent>,
    similarity_tx: &mpsc::Sender<PhotoSimilarityJob>,
    asset_id: i64,
    result: PhotoIndexResult,
) -> Result<(), PhotoTaskError> {
    let faces_replaced = result.faces.is_some();
    let apply_store = photo_store.clone();
    let summary =
        tokio::task::spawn_blocking(move || apply_store.apply_index_result(asset_id, result))
            .await
            .map_err(|error| PhotoTaskError::Failed(error.to_string()))?
            .map_err(|error| {
                let gone = [PhotoStoreError::AssetGone, PhotoStoreError::AnalysisOvertaken];
                if gone.into_iter().any(|which| PhotoStoreError::is(&*error, which)) {
                    PhotoTaskError::Gone
                } else {
                    PhotoTaskError::Failed(error.to_string())
                }
            })?;

    // The face crops belong to this stage: the thumbnail endpoint only serves
    // what is already on disk, so nothing else would ever cut them. New faces
    // are new rows: the old crops go first, or a crop of a face that is gone
    // stays on disk, and one whose id came back served the wrong face (PA-63).
    if faces_replaced {
        storage.remove_photo_face_thumbnails(&summary.asset.file_uuid).await;
    }
    generate_face_thumbnails(&photo_store, storage, files, &summary.asset).await;
    if faces_replaced {
        square_thumbnail_around_faces(&photo_store, storage, files, event_tx, &summary.asset).await;
    }

    crate::common::event::send_photo_event(event_tx, summary.asset.changed(crate::common::event::AssetChange::Analysed));
    emit_photo_people_changed_for_asset(
        &photo_store,
        event_tx,
        Some(summary.asset.id),
        "index_result",
    )
    .await;
    // Its similar-photo group is the similarity worker's to make (it alone
    // reads the switch); this worker made it here too, switch or no switch
    // (AR-73).
    if similarity_tx
        .send(PhotoSimilarityJob { asset_id: summary.asset.id })
        .await
        .is_err()
    {
        tracing::warn!(asset_id = summary.asset.id, "the photo similarity worker is gone");
    }
    Ok(())
}

/// The photo's square thumbnail again, now that its faces are known: the square
/// moved as far as it takes to hold them (thumbnail-square-faces-2026-11-24.md).
/// A photo with no face keeps the middle square it was given; one with no
/// thumbnail yet gets it from the thumbnail worker, which asks for the faces too.
async fn square_thumbnail_around_faces(
    photo_store: &PhotoStore,
    storage: &Storage,
    files: &FileOps,
    event_tx: &broadcast::Sender<FsEvent>,
    asset: &crate::stores::photo_store::PhotoAsset,
) {
    let uuid = asset.file_uuid.as_str();
    let faces = crate::workers::thumbnail_worker::face_boxes_of(photo_store, uuid);
    let paths = storage.get_thumbnail_paths(uuid);
    if faces.is_empty() || !paths.iter().any(|path| path.exists()) {
        return;
    }
    let Ok(readable) = files.read_uuid(uuid) else {
        return;
    };
    let read_path = readable.path().to_path_buf();
    let ext = asset.extension.trim_start_matches('.').to_ascii_lowercase();
    let _permit = crate::common::arbiter::media::acquire(crate::common::arbiter::media::MediaJobClass::Index).await;
    let Some(square) = crate::common::thumbnail_maker::generate_square_thumbnail(&read_path, &ext, faces).await else {
        return;
    };
    match crate::workers::thumbnail_worker::write_thumbnail(&paths, &square, &ext, uuid).await {
        // The listings ask for it again, as for a thumbnail the worker made
        // (`useLiveInodeSync` bumps the URL's nonce): the URL is the same, and a
        // page that drew the middle square a moment ago kept it.
        Ok(true) => {
            if let Ok(inode) = files.inode(asset.ino) {
                let _ = event_tx.send(FsEvent::AttributesChanged { ino: inode.id, parent_ino: inode.parent_id });
            }
        }
        Ok(false) => {}
        Err(error) => tracing::warn!(uuid, %error, "photo index worker: the square thumbnail around the faces was not written"),
    }
}

/// Cut and cache one WebP crop per detected face. Missing crops are written;
/// existing ones are left alone, so re-running a stage is cheap.
async fn generate_face_thumbnails(
    photo_store: &PhotoStore,
    storage: &Storage,
    files: &FileOps,
    asset: &crate::stores::photo_store::PhotoAsset,
) {
    let faces = match photo_store.list_asset_faces(asset.id) {
        Ok(faces) => faces,
        Err(error) => {
            tracing::warn!(asset_id = asset.id, %error, "photo index worker could not list faces");
            return;
        }
    };
    if faces.is_empty() {
        return;
    }

    // Held while the crops are cut: a host folder's file is read through
    // the descriptor it holds.
    let Ok(readable) = files.read_uuid(&asset.file_uuid) else {
        return;
    };
    let read_path = readable.path().to_path_buf();
    let is_heic = crate::services::photo_derivatives::is_heic_asset(asset);

    // The missing crops, by the picture they are cut from: a video's faces by
    // their frame, a photo's all from the photo.
    let is_video = asset.media_type == "video";
    let mut missing: std::collections::BTreeMap<Option<i64>, Vec<_>> = Default::default();
    for face in faces {
        let crop_paths = storage.get_photo_face_thumbnail_paths(&asset.file_uuid, face.id);
        if crop_paths.is_empty() {
            continue;
        }
        let already_cached = crop_paths.iter().all(|path| {
            path.exists()
                && (!is_heic
                    || crate::common::thumbnail::heic_primary_cache_marker_path(path).exists())
        });
        if !already_cached {
            missing.entry(face.frame_ms.filter(|_| is_video)).or_default().push(face);
        }
    }

    for (frame_ms, faces) in missing {
        let crops = crate::services::photo_derivatives::generate_face_thumbnails_of_picture(
            read_path.clone(),
            asset.extension.clone(),
            asset.media_type.clone(),
            frame_ms,
            faces,
        )
        .await;
        for (face_id, data) in crops {
            for path in &storage.get_photo_face_thumbnail_paths(&asset.file_uuid, face_id) {
                if let Some(parent) = path.parent() {
                    let _ = tokio::fs::create_dir_all(parent).await;
                }
                // The floor's room for the crop, as for a thumbnail: out of it, the
                // crop is left for a later pass (open-docs-cleanup-2026-11-24.md).
                let room = path.parent().map(|parent| crate::services::photo_derivatives::derivative_room(parent, data.len() as u64));
                if let Some(Err(error)) = &room {
                    tracing::warn!(uuid = asset.file_uuid, %error, "face crop: no room for it");
                    continue;
                }
                if tokio::fs::write(path, &data).await.is_ok() && is_heic {
                    let marker = crate::common::thumbnail::heic_primary_cache_marker_path(path);
                    let _ = tokio::fs::write(marker, b"").await;
                }
            }
        }
    }
}

/// The four switches the photo index answers to.
#[derive(Debug, Clone, Copy)]
pub(crate) struct PhotoIndexSwitches {
    pub(crate) face: bool,
    pub(crate) similarity: bool,
    pub(crate) semantic_search: bool,
    pub(crate) video: bool,
}

impl PhotoIndexSwitches {
    /// The switches of `settings`, which are the ones in effect: off where
    /// the AI-Router token may not use the service (`SettingsStore::in_effect`).
    pub(crate) fn from_settings(settings: &Settings) -> Self {
        Self {
            face: settings.photo_face_detection_enabled,
            similarity: settings.photo_similarity_detection_enabled,
            semantic_search: settings.photo_semantic_search_enabled,
            video: settings.photo_video_analysis_enabled,
        }
    }
}

/// Which analyses the photo index runs on one asset.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PhotoIndexWork {
    pub(crate) face: bool,
    /// The image vector (and, for a video, the per-moment ones). Both the
    /// duplicate detector and semantic search read it, so either asks for it.
    pub(crate) clip: bool,
}

impl PhotoIndexWork {
    pub(crate) fn any(self) -> bool {
        self.face || self.clip
    }
}

/// The one rule for what the photo index does with an asset.
///
/// The coordinator spawns its children by it, the two enqueue sites ask it
/// whether there is anything to do, and the boot scan asks it whether a
/// missing vector makes an asset stale. Kept apart, they drifted twice: the
/// door still wanted face detection for a video after its vector had been
/// cut loose from it (video-search 1-E), and a still got no vector with only
/// semantic search on, while the boot scan re-queued it on every start for
/// lacking one.
pub(crate) fn photo_index_work(
    is_image: bool,
    is_video: bool,
    switches: PhotoIndexSwitches,
) -> PhotoIndexWork {
    let wants_vector = switches.similarity || switches.semantic_search;
    if is_video {
        PhotoIndexWork {
            face: switches.video && switches.face,
            clip: switches.video && wants_vector,
        }
    } else if is_image {
        PhotoIndexWork {
            face: switches.face,
            clip: wants_vector,
        }
    } else {
        PhotoIndexWork {
            face: false,
            clip: false,
        }
    }
}

/// [`photo_index_work`] for a stored asset, which knows its kind by media
/// type alone.
pub(crate) fn photo_index_work_for_media_type(
    media_type: &str,
    switches: PhotoIndexSwitches,
) -> PhotoIndexWork {
    photo_index_work(
        media_type.eq_ignore_ascii_case("image"),
        media_type.eq_ignore_ascii_case("video"),
        switches,
    )
}

/// What a photo stage child reports: the file it analysed, as its task
/// described it, so phase 2 can tell whether it still describes the
/// parent's file (PA-62), and what the stage made. A failure is the queue's
/// [`StageFailure`]: one of [`FailureCause::Input`] (a still that will not
/// rasterise, a video with no decodable frame) is a fact about the file,
/// which the parent records as such instead of an error the boot scan would
/// retry on every start. Both were the prefix of an error's text
/// (`input unavailable: `・`faces skipped: `, AR-8).
#[derive(Debug, Clone, Serialize, Deserialize)]
struct PhotoStageReport {
    analyzed: AnalyzedFile,
    output: PhotoStageOutput,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct AnalyzedFile {
    file_uuid: String,
    source_version: i64,
}

impl AnalyzedFile {
    fn of(context: &PhotoIndexTaskContext) -> Self {
        Self { file_uuid: context.file_uuid.clone(), source_version: context.source_version }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum PhotoStageOutput {
    /// The faces found, in every frame that answered.
    Faces { faces: Vec<PhotoIndexFaceInput> },
    /// The asset's vector (a video's first keyframe), its perceptual hash,
    /// and a video's per-moment vectors.
    Clip {
        image_embedding_model: Option<String>,
        image_embedding: Vec<f32>,
        perceptual_hash: Option<String>,
        frame_embeddings: Vec<FrameEmbedding>,
    },
}

fn is_supported_photo_media(media_type: &str, filename: &str) -> bool {
    media_type.eq_ignore_ascii_case("image")
        || media_type.eq_ignore_ascii_case("video")
        || media_kind_for_name(filename).is_some()
}

fn is_image_media(media_type: &str, filename: &str) -> bool {
    media_type.eq_ignore_ascii_case("image")
        || media_kind_for_name(filename).is_some_and(|kind| kind == "image")
}

fn is_video_media(media_type: &str, filename: &str) -> bool {
    media_type.eq_ignore_ascii_case("video")
        || media_kind_for_name(filename).is_some_and(|kind| kind == "video")
}

async fn load_image_bytes_for_analysis(
    files: &FileOps,
    file_uuid: &str,
    extension: &str,
) -> Result<Vec<u8>, String> {
    let readable = files.read_uuid(file_uuid).map_err(|_| format!("photo file not found: {}", file_uuid))?;
    let read_path = readable.path().to_path_buf();
    if thumbnail_required_extension(extension) {
        let _permit = crate::common::arbiter::media::acquire(
            crate::common::arbiter::media::MediaJobClass::Index,
        )
        .await;
        generate_whole_thumbnail_data(&read_path, extension)
            .await
            .ok_or_else(|| format!("failed to generate thumbnail for {}", file_uuid))
    } else {
        // Read whole only when small enough to hold (SR-31).
        downscale_for_analysis(read_path)
            .await
            .map_err(|error| format!("photo file {file_uuid} is unreadable or too large to analyze: {error}"))
    }
}

/// Longest edge of the image handed to face / CLIP. insightface detects at
/// 640 px and CLIP sees 224 px, so a 12 MP original is pure transfer and
/// decode cost — twice, once per worker process. Above this edge the image
/// is decoded once here, turned upright (the re-encode drops EXIF) and sent
/// as JPEG (efficiency-fixes-2026-09-19.md 段 3).
const PHOTO_ANALYSIS_MAX_EDGE: u32 = 1536;

pub(crate) async fn downscale_for_analysis(read_path: std::path::PathBuf) -> Result<Vec<u8>, String> {
    tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        // Cheap header-only probe first; small images go through untouched
        // (with their EXIF, which the worker still honours). The picture is
        // read by the parser helper, not by this process: a file the crate
        // does not read is sent on as it is, as it always was.
        let small = crate::common::parse_helper::image_size(&read_path)
            .map(|(width, height)| width.max(height) <= PHOTO_ANALYSIS_MAX_EDGE)
            .unwrap_or(true);
        if small {
            return crate::common::thumbnail::read_for_decode(&read_path).ok_or_else(|| "it cannot be read whole".to_string());
        }
        let decoded = crate::common::parse_helper::image(&read_path, PHOTO_ANALYSIS_MAX_EDGE)?;
        let upright = crate::common::exif_orientation::apply_orientation(decoded.image, decoded.orientation.unwrap_or(1));
        let resized = upright.thumbnail(PHOTO_ANALYSIS_MAX_EDGE, PHOTO_ANALYSIS_MAX_EDGE);
        let rgb = resized.to_rgb8();
        let mut out = std::io::Cursor::new(Vec::with_capacity(512 * 1024));
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90)
            .encode_image(&rgb)
            .map_err(|error| error.to_string())?;
        Ok(out.into_inner())
    })
    .await
    .map_err(|error| format!("downscale task failed: {error}"))?
}

fn analyze_input(frame: video_extract::VideoFrame) -> PhotoAnalyzeInput {
    PhotoAnalyzeInput { frame_ms: Some(frame.frame_ms), bytes: frame.bytes }
}

/// 顔検出タスクの入力を用意する。動画はサンプリングした全フレームが対象。
async fn prepare_face_inputs(
    files: &FileOps,
    context: &PhotoIndexTaskContext,
) -> Result<Vec<PhotoAnalyzeInput>, String> {
    if is_video_media(&context.media_type, &context.filename) {
        let readable = files
            .read_uuid(&context.file_uuid)
            .map_err(|_| format!("photo file not found: {}", context.file_uuid))?;
        let read_path = readable.path().to_path_buf();
        let duration = video_extract::duration_seconds(&read_path).await;
        let times = video_extract::spaced_times_ms(
            duration.map(|seconds| (seconds * 1000.0).round() as i64),
            photo_video_max_frames(),
            0,
        );
        let frames = video_extract::frames_at(&read_path, &times, duration, PHOTO_ANALYSIS_MAX_EDGE, MediaJobClass::Index).await?;
        Ok(frames.into_iter().map(analyze_input).collect())
    } else {
        Ok(vec![PhotoAnalyzeInput {
            frame_ms: None,
            bytes: load_image_bytes_for_analysis(files, &context.file_uuid, &context.extension)
                .await?,
        }])
    }
}

/// CLIP タスクの入力。画像そのもの、動画は全キーフレーム。
async fn prepare_clip_inputs(
    files: &FileOps,
    context: &PhotoIndexTaskContext,
) -> Result<Vec<PhotoAnalyzeInput>, String> {
    if is_video_media(&context.media_type, &context.filename) {
        let readable = files
            .read_uuid(&context.file_uuid)
            .map_err(|_| format!("photo file not found: {}", context.file_uuid))?;
        let read_path = readable.path().to_path_buf();
        let frames = video_extract::keyframes(&read_path, photo_video_keyframe_max_fps(), PHOTO_FRAME_EDGE).await?;
        return Ok(frames.into_iter().map(analyze_input).collect());
    }
    {
        Ok(vec![PhotoAnalyzeInput {
            frame_ms: None,
            bytes: load_image_bytes_for_analysis(files, &context.file_uuid, &context.extension)
                .await?,
        }])
    }
}

/// 顔検出の子タスク結果を組み立てる。動画の一部フレームだけが失敗しても
/// 残りのフレームの顔は使う。全フレームが失敗したときだけタスクを失敗させる。
fn face_child_result(
    filename: &str,
    results: Vec<PhotoAnalyzeResponse>,
) -> Result<PhotoStageOutput, String> {
    if results.is_empty() {
        return Err("no analysis result".to_string());
    }
    let total = results.len();
    let mut faces: Vec<PhotoIndexFaceInput> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    for result in results {
        match result.error {
            Some(error) => errors.push(error),
            None => faces.extend(result.faces),
        }
    }
    if errors.len() == total {
        return Err(errors.join("; "));
    }
    if !errors.is_empty() {
        tracing::warn!(
            skipped = errors.len(),
            total,
            filename,
            errors = %errors.join("; "),
            "photo face analysis skipped frames"
        );
    }
    Ok(PhotoStageOutput::Faces { faces })
}

/// CLIP の子タスク結果 (画像埋め込み + 知覚ハッシュ)。
///
/// A still has one frame and keeps the old shape. A video now has every
/// keyframe: the first becomes the asset's own vector so the duplicate
/// detector and the perceptual hash still have a partner, and the thinned
/// remainder become the per-moment vectors the search groups over.
fn clip_child_result(
    inputs: &[PhotoAnalyzeInput],
    results: Vec<PhotoAnalyzeResponse>,
) -> Result<PhotoStageOutput, String> {
    if results.is_empty() {
        return Err("no analysis result".to_string());
    }
    let total = results.len();
    let mut frames: Vec<(i64, Vec<f32>)> = Vec::new();
    let mut model = None;
    let mut first_embedding = None;
    let mut perceptual_hash = None;
    let mut errors = Vec::new();
    for (index, analysis) in results.into_iter().enumerate() {
        if let Some(error) = analysis.error {
            errors.push(error);
            continue;
        }
        if model.is_none() {
            model = analysis.image_embedding_model.clone();
        }
        if perceptual_hash.is_none() {
            perceptual_hash = analysis.perceptual_hash.clone();
        }
        let Some(embedding) = analysis.image_embedding else {
            continue;
        };
        if first_embedding.is_none() {
            first_embedding = Some(embedding.clone());
        }
        let frame_ms = inputs
            .get(index)
            .and_then(|input| input.frame_ms)
            .unwrap_or(0);
        frames.push((frame_ms, embedding));
    }
    let Some(first_embedding) = first_embedding else {
        return Err(if errors.is_empty() {
            "no embedding was produced".to_string()
        } else {
            errors.join("; ")
        });
    };
    if !errors.is_empty() {
        tracing::warn!(
            skipped = errors.len(),
            total,
            errors = %errors.join("; "),
            "photo embedding skipped frames"
        );
    }

    // Only a video has more than one, and only a video lands in the per-frame
    // table; a still is fully described by the column on photo_assets.
    let frame_embeddings: Vec<FrameEmbedding> = if frames.len() > 1 {
        crate::common::video_frames::dedupe_frames(
            frames,
            crate::common::video_frames::FRAME_DEDUPE_COSINE,
        )
        .into_iter()
        .map(|(frame_ms, embedding)| FrameEmbedding { frame_ms, embedding })
        .collect()
    } else {
        Vec::new()
    };

    Ok(PhotoStageOutput::Clip {
        image_embedding_model: model,
        image_embedding: first_embedding,
        perceptual_hash,
        frame_embeddings,
    })
}

/// 1 枚ずつ送った結果と、サービスが途中で落ちたときの境目。
struct IndividualAnalysis {
    /// 送った入力の結果 (入力と同じ順)。
    results: Vec<PhotoAnalyzeResponse>,
    /// この位置から後ろの入力は送らなかった (サービスが落ちていたか、同時の数の空きが出なかった)。
    unsent_from: Option<usize>,
    /// この位置の入力のリクエストの直後に、サービスが応答しなくなった
    /// (= その入力が落とした疑いがある)。
    lost_at: Option<usize>,
}

/// バッチが通らないときの 1 枚ずつ送信。失敗した要素だけが `error` を持つので
/// 隣の画像を巻き添えにしない。
///
/// 送る前に毎回サービスの到達を確かめる。落ちているなら残りは送らず、
/// 「送らなかった」位置を返す。送ったリクエストがエラーになり、その直後に
/// サービスが応答しないなら、落としたのはその 1 枚なので、その位置を返す
/// (SE-56)。
async fn analyze_inputs_individually(
    ai_client: &PhotoIndexAiClient,
    stage: Stage,
    inputs: &[&PhotoAnalyzeInput],
) -> IndividualAnalysis {
    let mut analysis = IndividualAnalysis {
        results: Vec::with_capacity(inputs.len()),
        unsent_from: None,
        lost_at: None,
    };
    // 直前のエラーの後の確認で、到達できると分かっている。
    let mut verified = false;
    for (index, input) in inputs.iter().enumerate() {
        if !verified && !ai_client.reachable().await {
            analysis.unsent_from = Some(index);
            break;
        }
        verified = false;
        let result = ai_client.analyze_image(stage, input).await;
        match result {
            Ok(result) => analysis.results.push(result),
            Err(failure) if failure.unsent => {
                analysis.unsent_from = Some(index);
                break;
            }
            Err(failure) => {
                analysis.results.push(PhotoAnalyzeResponse {
                    error: Some(failure.detail),
                    ..Default::default()
                });
                if !ai_client.reachable().await {
                    analysis.lost_at = Some(index);
                    if index + 1 < inputs.len() {
                        analysis.unsent_from = Some(index + 1);
                    }
                    break;
                }
                verified = true;
            }
        }
    }
    analysis
}

/// A child's report: its output, with the file it analysed.
fn photo_report(output: PhotoStageOutput, context: &PhotoIndexTaskContext) -> serde_json::Value {
    let report = PhotoStageReport { analyzed: AnalyzedFile::of(context), output };
    serde_json::to_value(report).expect("a photo stage report serializes")
}

/// Whether every result analysed the file `context` describes now. A
/// failure analysed nothing, and passes.
fn results_describe(results: &[ChildResult], context: &PhotoIndexTaskContext) -> bool {
    let current = AnalyzedFile::of(context);
    results
        .iter()
        .all(|child| child.read::<PhotoStageReport>().map_or(true, |report| report.analyzed == current))
}

/// Phase 2 of a photo task: fold the children's answers into the asset's
/// index result.
fn combine_child_results(
    context: &PhotoIndexTaskContext,
    results: Vec<ChildResult>,
    clip_model: Option<String>,
) -> PhotoIndexResult {
    let mut result = build_base_result(context);
    result.status = Some("ready".to_string());
    let mut errors: Vec<String> = Vec::new();
    let mut unavailable: Vec<String> = Vec::new();
    let mut any_success = false;
    for child in results {
        let stage = child.stage;
        match child.read::<PhotoStageReport>().map(|report| report.output) {
            Ok(PhotoStageOutput::Faces { faces }) => {
                result.faces = Some(faces);
                any_success = true;
            }
            Ok(PhotoStageOutput::Clip { image_embedding_model, image_embedding, perceptual_hash, frame_embeddings }) => {
                result.clip_analyzed = Some(true);
                result.image_embedding_model = image_embedding_model;
                result.image_embedding = Some(image_embedding);
                result.perceptual_hash = perceptual_hash;
                result.frame_embeddings = frame_embeddings;
                any_success = true;
            }
            // A failed stage leaves what it produces as it was: its field
            // stays unset (PA-24).
            Err(failure) if failure.cause == FailureCause::Input => {
                unavailable.push(format!("{stage}: {failure}"));
                // Analysed with today's model, and it has no vector to
                // give: not stale until the model changes.
                if stage == Stage::Clip {
                    result.image_embedding_model = clip_model.clone();
                    result.clip_analyzed = Some(true);
                }
            }
            Err(failure) => errors.push(format!("{stage}: {failure}")),
        }
    }
    if any_success {
        let warnings: Vec<String> = errors.into_iter().chain(unavailable).collect();
        if !warnings.is_empty() {
            result.error = Some(warnings.join("; "));
        }
        result
    } else if errors.is_empty() && !unavailable.is_empty() {
        // Nothing could be read out of the file at all. `skipped` is what
        // the boot scan leaves alone; `error` it would retry forever.
        build_skipped_result(context, unavailable.join("; "))
    } else {
        let all: Vec<String> = errors.into_iter().chain(unavailable).collect();
        build_error_result(context, all.join("; "))
    }
}

enum PhotoCoordinationOutcome {
    Completed(Result<(), PhotoTaskError>),
    SpawnedChildren,
}

/// How a photo task that did not finish ended.
#[derive(Debug)]
enum PhotoTaskError {
    /// The photo is gone (deleted while queued), or the content that was
    /// analysed is (the file was written since, which queues it again, and
    /// the walk finds it if that news was lost): nothing is left to do, and the
    /// task completes instead of waiting as a failure.
    Gone,
    Failed(String),
}

/// Phase 1: decide which model queues (face / clip) this asset needs and
/// fan out child tasks. Phase 2 (child results present): combine them into
/// the final index result and apply it.
async fn coordinate_photo_task(
    queue: &dyn QueueClient,
    settings_store: &SettingsStore,
    photo_store: Arc<PhotoStore>,
    storage: &Storage,
    files: &FileOps,
    event_tx: &broadcast::Sender<FsEvent>,
    similarity_tx: &mpsc::Sender<PhotoSimilarityJob>,
    task: &Task,
) -> PhotoCoordinationOutcome {
    let context = match resolve_task_context(task) {
        Ok(context) => context,
        Err(error) => return PhotoCoordinationOutcome::Completed(Err(PhotoTaskError::Failed(error))),
    };
    let config = settings_store.in_effect();

    // Phase 2: all child results are in — combine and apply. Results of an
    // analysis of other content than the task now describes (it was
    // enqueued again meanwhile) are not applied: phase 1 runs again (PA-62).
    let results = queue.child_results(&task.id).await.unwrap_or_default();
    if !results.is_empty() && results_describe(&results, &context) {
        let result = combine_child_results(&context, results, settings_store.clip_model());
        if result.status.as_deref() == Some("error") {
            // No stage could analyse it: the photo has no faces and no
            // vector until it is written again.
            files.ops_log().file_failure("photo", context.ino, result.error.as_deref().unwrap_or_default());
        }
        let applied = apply_index_result(
            photo_store,
            storage,
            files,
            event_tx,
            similarity_tx,
            context.asset_id,
            result,
        )
        .await;
        return PhotoCoordinationOutcome::Completed(applied);
    }

    // Phase 1: the existing eligibility rules decide what to spawn.
    let apply_skip = |reason: String| async {
        let result = build_skipped_result(&context, reason);
        apply_index_result(
            photo_store.clone(),
            storage,
            files,
            event_tx,
            similarity_tx,
            context.asset_id,
            result,
        )
        .await
    };

    if !config.ai_processing_enabled {
        return PhotoCoordinationOutcome::Completed(
            apply_skip("AI processing is disabled".to_string()).await,
        );
    }
    if !config.photo_explorer_enabled {
        return PhotoCoordinationOutcome::Completed(
            apply_skip("Photo Explorer is disabled".to_string()).await,
        );
    }

    let is_image = is_image_media(&context.media_type, &context.filename);
    let is_video = is_video_media(&context.media_type, &context.filename);
    let work = photo_index_work(is_image, is_video, PhotoIndexSwitches::from_settings(&config));

    if is_video && !work.any() {
        return PhotoCoordinationOutcome::Completed(
            apply_skip("photo video analysis is disabled".to_string()).await,
        );
    }
    if !is_supported_photo_media(&context.media_type, &context.filename) {
        return PhotoCoordinationOutcome::Completed(
            apply_skip(format!(
                "unsupported photo media type: {}",
                if context.media_type.is_empty() {
                    context.extension.clone()
                } else {
                    context.media_type.clone()
                }
            ))
            .await,
        );
    }

    // A webm with only an audio track is still named and typed as a video.
    // Every frame extraction fails on it, so without this each start would
    // queue it again for a vector it can never have.
    if is_video {
        if let Ok(readable) = files.read_uuid(&context.file_uuid) {
            let probe = crate::common::media_probe::probe_media(readable.path()).await;
            if probe.is_some_and(|probe| !probe.has_video()) {
                return PhotoCoordinationOutcome::Completed(
                    apply_skip(crate::stores::photo_store::NO_VIDEO_STREAM.to_string()).await,
                );
            }
        }
    }

    let mut children: Vec<Task> = Vec::new();
    let spawn = |stage: Stage| Task::new(TaskKind::Stage(stage), format!("{}-{}", task.id, stage), &task.payload);
    if work.face {
        children.push(spawn(Stage::Face));
    }
    if work.clip {
        children.push(spawn(Stage::Clip));
    }
    if children.is_empty() {
        return PhotoCoordinationOutcome::Completed(
            apply_skip("no Photo Explorer analysis features are enabled".to_string()).await,
        );
    }
    match queue.spawn_children(&task.claim(), &children).await {
        Ok(()) => PhotoCoordinationOutcome::SpawnedChildren,
        Err(error) => PhotoCoordinationOutcome::Completed(Err(PhotoTaskError::Failed(format!(
            "failed to spawn photo child tasks: {error}"
        )))),
    }
}

/// タスクを attempt 消費なしでキューへ返す。サービスが到達不能な間は
/// 失敗扱いにせず、仕事をそのまま保存して復帰を待つ。
/// 渡してよいのは、一度も送っていないタスクだけ。送ったリクエストの直後に
/// サービスが落ちたタスクを渡すと、その入力が落とし続けても数えられない
/// (SE-56)。
async fn release_photo_tasks(queue: &dyn QueueClient, tasks: &[Task], reason: &str) {
    let claims = Task::claims(tasks);
    if let Err(error) = queue.release(&claims, UNREACHABLE_RELEASE_DELAY_SECONDS).await {
        tracing::error!(%error, "photo index worker failed to release its tasks");
    }
    tracing::warn!(
        released = tasks.len(),
        reason,
        "photo index worker released tasks back to the queue"
    );
}

/// 1 バッチ分の解析の結果。
struct PhotoAnalysisRound {
    /// 送った入力の結果 (入力と同じ順)。
    results: Vec<PhotoAnalyzeResponse>,
    /// この位置から後ろの入力は送らなかった (サービスが落ちていたか、同時の数の空きが出なかった)。
    unsent_from: Option<usize>,
    /// この位置の入力のリクエストの直後に、サービスが応答しなくなった。
    lost_at: Option<usize>,
}

/// バッチが失敗した後、1 枚ずつ送り直す前にサービスの復帰を待つ上限。
/// ユニットの RestartSec=5 とモデルの読み込みを見込む。
///
/// 前提: バッチを落とした入力は、サービスがこの間に戻れば 1 枚ずつの送り直しで
/// 特定されて数えられる。戻らなければ誰も数えられず、claim 全体が attempt を
/// 戻して返る (SE-56)。復帰がこれより長い配備では、落とす入力が数えられない
/// まま配り直され続けうる。
const PHOTO_SERVICE_RECOVERY_WAIT: Duration = Duration::from_secs(120);
const PHOTO_SERVICE_RECOVERY_POLL: Duration = Duration::from_millis(500);

/// サービスが応答するようになるまで、上限付きで待つ。
async fn wait_for_photo_service(ai_client: &PhotoIndexAiClient, limit: Duration) -> bool {
    let deadline = tokio::time::Instant::now() + limit;
    loop {
        if ai_client.reachable().await {
            return true;
        }
        if tokio::time::Instant::now() >= deadline {
            return false;
        }
        sleep(PHOTO_SERVICE_RECOVERY_POLL).await;
    }
}

/// 用意した入力を AI サービスへ送って結果を集める。バッチで送り、通らなければ
/// 1 枚ずつ送り直す。
///
/// バッチが落ちた原因の 1 枚は、バッチの応答からは分からない。サービスが
/// 落ちていたら、復帰を待ってから 1 枚ずつ送り直し、その中で落とした 1 枚を
/// 特定する (SE-56)。
async fn analyze_prepared_photo_tasks(
    ai_client: &PhotoIndexAiClient,
    stage: Stage,
    prepared: &[PreparedPhotoTask],
    recovery_wait: Duration,
) -> PhotoAnalysisRound {
    let inputs: Vec<&PhotoAnalyzeInput> = prepared
        .iter()
        .flat_map(|prepared_task| prepared_task.inputs.iter())
        .collect();
    // 1 枚しかないならバッチで送る意味がない。
    if inputs.len() > 1 {
        match ai_client.analyze_images(stage, &inputs).await {
            Ok(results) => {
                return PhotoAnalysisRound {
                    results,
                    unsent_from: None,
                    lost_at: None,
                };
            }
            // One by one they would wait for the same place: they all go back.
            Err(failure) if failure.unsent => return PhotoAnalysisRound { results: Vec::new(), unsent_from: Some(0), lost_at: None },
            Err(failure) => {
                tracing::warn!(
                    queue = %stage,
                    images = inputs.len(),
                    detail = failure.detail,
                    "photo batch failed; retrying the images individually"
                );
                wait_for_photo_service(ai_client, recovery_wait).await;
            }
        }
    }
    let analysis = analyze_inputs_individually(ai_client, stage, &inputs).await;
    PhotoAnalysisRound {
        results: analysis.results,
        unsent_from: analysis.unsent_from,
        lost_at: analysis.lost_at,
    }
}

/// 結果を子タスクへ振り分ける。サービスの接続断でバッチの残りをキューへ返した
/// ときは true。
///
/// attempt を戻して返すのは、一度も送らなかったタスクだけである。自分の
/// リクエストの直後にサービスが応答しなくなったタスクは、attempt を数えて
/// 返す。戻すと、サービスのプロセスを終わらせる入力が attempt 0 のまま
/// 約 60 秒ごとに配られ続け、退避されない (SE-56、SR-35 の上限と同じ形)。
async fn settle_photo_results(
    queue: &dyn QueueClient,
    stage: Stage,
    batch: &[Task],
    prepared: Vec<PreparedPhotoTask>,
    round: PhotoAnalysisRound,
) -> bool {
    let mut results = round.results.into_iter();
    // この入力の、バッチ全体の中での通し番号。
    let mut offset = 0usize;
    for prepared_task in prepared {
        let count = prepared_task.inputs.len();
        let range = offset..offset + count;
        offset += count;
        let task_results: Vec<PhotoAnalyzeResponse> = results.by_ref().take(count).collect();
        let lost = round.lost_at.is_some_and(|at| range.contains(&at));
        if !lost && round.unsent_from.is_some_and(|from| from < range.end) {
            // 送らなかった入力を持つタスクと、その後ろは、まだ何も
            // 起こしていない。
            release_photo_tasks(
                queue,
                &batch[prepared_task.batch_index..],
                &format!("{stage} service was unreachable, or had no place, before the task was sent"),
            )
            .await;
            return true;
        }
        let outcome = if lost {
            Err(task_results
                .iter()
                .rev()
                .find_map(|result| result.error.clone())
                .unwrap_or_else(|| format!("{stage} service stopped answering")))
        } else {
            match stage {
                Stage::Face => face_child_result(&prepared_task.context.filename, task_results),
                _ => clip_child_result(&prepared_task.inputs, task_results),
            }
        };
        match outcome {
            Ok(output) => {
                let result = photo_report(output, &prepared_task.context);
                if let Err(error) = queue.complete_child(&prepared_task.claim, &result).await {
                    tracing::error!(
                        queue = %stage,
                        task_id = prepared_task.claim.id,
                        %error,
                        "photo index worker failed to report a result"
                    );
                }
            }
            Err(error) => {
                tracing::error!(
                    queue = %stage,
                    filename = prepared_task.context.filename,
                    %error,
                    "photo analysis failed"
                );
                // Retries with backoff; the terminal failure becomes an
                // error result so the parent still finalizes. The attempt
                // stays counted even when the service is gone now: this
                // task's own request is what it stopped answering after.
                if let Err(error) = queue.fail(&prepared_task.claim, &StageFailure::processing(error), true).await {
                    // The task comes back when its lease runs out (github-issues-2-13-2026-11-24.md A12).
                    tracing::warn!(task_id = %prepared_task.claim.id, %error, "photo index worker: the queue did not take a task's outcome");
                }
                // 落とした 1 枚の後ろは、まだ何も送っていない。リトライを
                // 消費せずキューへ返して復帰を待つ。境目は round が持つ
                // lost_at と unsent_from だけで決める。ここで改めて到達を
                // 確かめると、前にある別の失敗タスクの後ろで、落とした 1 枚
                // 自身が数えられずに返される (SE-56)。
                if lost {
                    release_photo_tasks(
                        queue,
                        &batch[prepared_task.batch_index + 1..],
                        &format!("{stage} service became unreachable"),
                    )
                    .await;
                    return true;
                }
            }
        }
    }
    false
}

pub async fn start_photo_index_worker(
    app: Arc<crate::services::context::AppContext>,
    similarity_tx: mpsc::Sender<PhotoSimilarityJob>,
) {
    let task_queue = app.task_queue.clone();
    let settings_store = app.settings.clone();
    let photo_store = app.photo_store.clone();
    let storage = app.storage.clone();
    let files = app.files.clone();
    let event_tx = app.event_tx.clone();
    let queue_name = TaskKind::PhotoIndex.queue();
    // Stable across restarts so a new incarnation reclaims its
    // predecessor's tasks and slots immediately.
    let worker_id = "photo-index-worker".to_string();
    // The queue's operations, the ones the index worker calls over HTTP.
    let queue: &dyn QueueClient = task_queue.as_ref();
    let mut stages = StageRunner::new(task_queue.clone(), &worker_id, TASK_LEASE_SECONDS);
    if let Err(error) = queue.reset_worker(&worker_id).await {
        tracing::error!(%error, "photo index worker startup reset failed");
    }
    // Long enough for multi-frame video analysis; expires automatically if
    // this process dies so the task is redelivered.
    const TASK_LEASE_SECONDS: u64 = 1800;

    tracing::info!(queue = queue_name, "photo index worker started, coordinating into the face/clip queues");

    loop {
        let config = settings_store.current();
        let batch_limit = config.ai_index_batch_size as usize;
        let mut progressed = false;

        // Coordinator / finalize pass: fan assets out into the face / clip
        // queues, or apply the combined result once both models reported.
        // One transaction for the whole batch instead of one claim per task.
        let coordinator_batch = match claim_photo_batch(queue, queue_name, &worker_id, TASK_LEASE_SECONDS, batch_limit).await {
            Ok(batch) => batch,
            Err(error) => {
                tracing::error!(queue = queue_name, %error, "photo index worker queue error");
                Vec::new()
            }
        };
        for task in coordinator_batch {
            progressed = true;
            if task.kind != TaskKind::PhotoIndex {
                if let Err(error) = queue.fail(&task.claim(), &StageFailure::processing("unsupported task type"), false).await {
                    // The task comes back when its lease runs out (github-issues-2-13-2026-11-24.md A12).
                    tracing::warn!(task_id = %task.id, %error, "photo index worker: the queue did not take a task's outcome");
                }
                continue;
            }
            match coordinate_photo_task(
                queue,
                &settings_store,
                photo_store.clone(),
                &storage,
                &files,
                &event_tx,
                &similarity_tx,
                &task,
            )
            .await
            {
                PhotoCoordinationOutcome::Completed(Ok(())) => {
                    if let Err(error) = queue.complete(&task.claim(), Ack::OK).await {
                        tracing::error!(task_id = task.id, %error, "photo index worker failed to ack a task");
                    }
                }
                PhotoCoordinationOutcome::Completed(Err(PhotoTaskError::Gone)) => {
                    if let Err(error) = queue.complete(&task.claim(), Ack::OK).await {
                        // The task comes back when its lease runs out (github-issues-2-13-2026-11-24.md A12).
                        tracing::warn!(task_id = %task.id, %error, "photo index worker: the queue did not take a task's outcome");
                    }
                }
                PhotoCoordinationOutcome::Completed(Err(PhotoTaskError::Failed(error))) => {
                    tracing::error!(task_id = task.id, %error, "photo index worker failed for a task");
                    // Transient failures (e.g. "database is locked" while the
                    // photo scan holds a write lock) must not park the task on
                    // the first hit: requeue with backoff until the queue's
                    // attempt limit parks it for inspection.
                    if let Err(error) = queue.fail(&task.claim(), &StageFailure::processing(error), true).await {
                        // The task comes back when its lease runs out (github-issues-2-13-2026-11-24.md A12).
                        tracing::warn!(task_id = %task.id, %error, "photo index worker: the queue did not take a task's outcome");
                    }
                }
                PhotoCoordinationOutcome::SpawnedChildren => {}
            }
        }

        // Model queues (face, clip), through the runner both index workers
        // share (`workers::stage_batch`): a window from AI-Router, the batch
        // after it, the leases kept, the window given back when the router
        // asks for it.
        let processor = Arc::new(PhotoStages {
            queue: task_queue.clone(),
            files: files.clone(),
            photo_store: photo_store.clone(),
            router: crate::services::ai_router::router_client(&app.clients, &config.ai_router_url, config.worker_router_token()),
            capabilities: app.liveness.router().capabilities().cloned(),
        });
        let dispatched = stages.dispatch(processor, &Stage::PHOTO, batch_limit).await;
        progressed |= dispatched.progressed;
        if stages.busy() {
            // A batch runs: go round again soon, for the coordinator's work
            // and another stage's window.
            stages.wait_for_a_batch(Duration::from_secs(5)).await;
            continue;
        }

        if !progressed {
            // Woken early by any enqueue; a stage that waits for its window
            // asks again soon. The timeout only re-checks the config gate.
            let request = WaitRequest { queues: vec![queue_name.to_string()], wait_seconds: 5 };
            let waited = if !dispatched.blocked {
                queue.wait(&request).await.map(|_| ())
            } else {
                tokio::select! {
                    queued = queue.wait(&request) => queued.map(|_| ()),
                    _ = sleep(BLOCKED_RETRY) => Ok(()),
                }
            };
            if waited.is_err() {
                sleep(Duration::from_secs(2)).await;
            }
        }
    }
}

/// The photo index's stages (face, clip) for the shared runner
/// (`workers::stage_batch`).
struct PhotoStages {
    queue: Arc<dyn QueueClient>,
    files: Arc<FileOps>,
    photo_store: Arc<PhotoStore>,
    /// AI-Router, as the settings say; and what it last said the token has.
    router: Option<RouterClient>,
    capabilities: Option<Capabilities>,
}

#[async_trait::async_trait]
impl StageProcessor for PhotoStages {
    fn name(&self) -> &'static str {
        "photo index worker"
    }

    fn router(&self) -> Option<RouterClient> {
        self.router.clone()
    }

    /// The first row of the stage's kind that is not found down. None at
    /// all: the token has no such service, and the tasks end here. Rows that
    /// are all down: the work waits in the queue.
    fn work(&self, stage: Stage) -> StageWork {
        let kind = if stage == Stage::Face { ServiceKind::Faces } else { ServiceKind::Clip };
        let Some(capabilities) = &self.capabilities else {
            return StageWork::Down;
        };
        let mut rows = capabilities.rows_of(kind).peekable();
        if rows.peek().is_none() {
            return StageWork::NoRow;
        }
        match rows.find(|row| row.state != Reach::Down) {
            Some(row) => StageWork::Window(ai_router_client::windows::WindowWork::Row(row.id.clone())),
            None => StageWork::Down,
        }
    }

    /// A token with no row for the service has no such service: the tasks
    /// end here, as no new ones are made for it (AR-40).
    async fn without_endpoint(&self, stage: Stage, batch: Vec<Task>) {
        let service = stage.service().unwrap_or("?");
        fail_batch(self.queue.as_ref(), &batch, &format!("AI-Router has no {service} row")).await;
    }

    async fn run(&self, stage: Stage, turn: Arc<WindowTurn>, batch: Vec<Task>) {
        let Some(router) = self.router.clone() else {
            release_photo_tasks(self.queue.as_ref(), &batch, "no AI-Router is set").await;
            return;
        };
        let task_ai_client = PhotoIndexAiClient::under(router, turn.clone(), stage);

        // 画像をまとめて送る。チャット優先の譲渡とリース延長はバッチ境界
        // で行う (1 バッチは最大 PHOTO_ANALYZE_BATCH_SIZE 枚)。
        let mut next_task = 0usize;
        let mut ready = std::pin::pin!(prepare_in_order(self.files.clone(), stage, batch.clone()));
        'batches: while next_task < batch.len() {
            // The router asked the window back (a chat, or a job a person
            // waits for, needs the room): what is not begun goes back, and
            // the batch takes it up again under the next window.
            if turn.must_stop() {
                release_unfinished(self.queue.as_ref(), &batch[next_task..], "AI-Router asked the window back").await;
                break;
            }

            // 入力 (画像バイト列 / 動画フレーム) を用意してバッチに詰める。
            let mut prepared: Vec<PreparedPhotoTask> = Vec::new();
            let mut image_count = 0usize;
            let mut byte_count = 0usize;
            while next_task < batch.len()
                && !photo_batch_is_full(prepared.len(), image_count, byte_count)
            {
                let batch_index = next_task;
                let task = &batch[batch_index];
                let Some(prepared_inputs) = ready.next().await else {
                    break;
                };
                next_task += 1;
                let (context, inputs) = match prepared_inputs {
                    Ok(prepared) => prepared,
                    Err(error) => {
                        if let Err(error) = self.queue.fail(&task.claim(), &StageFailure::processing(error), false).await {
                            // The task comes back when its lease runs out (github-issues-2-13-2026-11-24.md A12).
                            tracing::warn!(task_id = %task.id, %error, "photo index worker: the queue did not take a task's outcome");
                        }
                        continue;
                    }
                };
                match inputs {
                    Ok(inputs) => {
                        image_count += inputs.len();
                        byte_count += inputs
                            .iter()
                            .map(|input| input.bytes.len())
                            .sum::<usize>();
                        prepared.push(PreparedPhotoTask {
                            batch_index,
                            claim: task.claim(),
                            context,
                            inputs,
                        });
                    }
                    Err(error) => {
                        // A file deleted since it was queued (its photo
                        // went with it): nothing to look at, now or later.
                        if matches!(self.photo_store.get_asset(context.asset_id), Ok(None)) {
                            tracing::debug!(queue = %stage, filename = context.filename, "photo deleted before its analysis");
                            if let Err(error) = self.queue.fail(&task.claim(), &StageFailure::input("the file was deleted"), false).await {
                                // The task comes back when its lease runs out (github-issues-2-13-2026-11-24.md A12).
                                tracing::warn!(task_id = %task.id, %error, "photo index worker: the queue did not take a task's outcome");
                            }
                            continue;
                        }
                        tracing::error!(
                            queue = %stage,
                            filename = context.filename,
                            %error,
                            "photo input preparation failed"
                        );
                        if let Err(error) = self.queue.fail(&task.claim(), &StageFailure::input(error), true).await {
                            // The task comes back when its lease runs out (github-issues-2-13-2026-11-24.md A12).
                            tracing::warn!(task_id = %task.id, %error, "photo index worker: the queue did not take a task's outcome");
                        }
                    }
                }
            }
            if prepared.is_empty() {
                continue;
            }

            let round = analyze_prepared_photo_tasks(
                &task_ai_client,
                stage,
                &prepared,
                PHOTO_SERVICE_RECOVERY_WAIT,
            )
            .await;
            let released = settle_photo_results(
                self.queue.as_ref(),
                stage,
                &batch,
                prepared,
                round,
            )
            .await;
            if released {
                break 'batches;
            }
        }
    }
}

/// Claim up to `limit` tasks from `queue_name` now.
async fn claim_photo_batch(
    queue: &dyn QueueClient,
    queue_name: &str,
    worker_id: &str,
    lease_seconds: u64,
    limit: usize,
) -> Result<Vec<Task>, String> {
    let request = ClaimRequest {
        queues: vec![queue_name.to_string()],
        worker_id: worker_id.to_string(),
        lease_seconds,
        limit,
        wait_seconds: 0,
    };
    queue.claim(&request).await
}

#[cfg(test)]
mod tests {
    use crate::services::task_queue::protocol::ChildResult;
    use crate::stores::task_kind::{Stage, StageFailure, StageReport};
    use super::{
clip_child_result, combine_child_results,
        face_child_result, photo_batch_is_full, photo_index_work, photo_index_work_for_media_type,
        PhotoAnalyzeInput, PhotoIndexSwitches, PhotoIndexTaskContext,
        PhotoIndexWork, PhotoStageOutput,
        thumbnail_required_extension, PhotoAnalyzeResponse,
        PHOTO_ANALYZE_BATCH_MAX_BYTES, PHOTO_ANALYZE_BATCH_SIZE,
    };

    /// SD-28: a reply of the AI worker is read only up to a limit. An endless
    /// one is refused instead of being held in this process's memory.
    #[tokio::test]
    async fn an_endless_analysis_reply_is_refused() {
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut request = [0u8; 4096];
                    let _ = tokio::io::AsyncReadExt::read(&mut stream, &mut request).await;
                    let head = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{\"faces\":[";
                    let _ = stream.write_all(head.as_bytes()).await;
                    let chunk = [b' '; 65536];
                    while stream.write_all(&chunk).await.is_ok() {}
                });
            }
        });
        let client = super::PhotoIndexAiClient::new(
            ai_router_client::RouterClient::of(&crate::common::http::Clients::new(None).unwrap().ai, &format!("http://127.0.0.1:{port}"), "air_x").unwrap(),
            ai_router_client::CallOptions::in_window("win_1"),
            crate::stores::task_kind::Stage::Face,
        );
        let input = super::PhotoAnalyzeInput { frame_ms: None, bytes: b"image".to_vec() };
        let error = client.analyze_images(crate::stores::task_kind::Stage::Face, &[&input]).await.unwrap_err();
        assert!(error.detail.contains("larger than") && !error.unsent, "{error:?}");
    }

    fn switches(face: bool, similarity: bool, semantic_search: bool, video: bool) -> PhotoIndexSwitches {
        PhotoIndexSwitches {
            face,
            similarity,
            semantic_search,
            video,
        }
    }

    #[test]
    fn a_video_is_indexed_for_its_vector_even_with_face_detection_off() {
        let only_vector = PhotoIndexWork {
            face: false,
            clip: true,
        };
        let semantic_only = switches(false, false, true, true);
        assert_eq!(photo_index_work_for_media_type("video", semantic_only), only_vector);
        assert_eq!(
            photo_index_work_for_media_type("video", switches(false, true, false, true)),
            only_vector
        );
        assert!(!photo_index_work_for_media_type("video", switches(true, true, true, false)).any());
        assert!(!photo_index_work_for_media_type("video", switches(false, false, false, true)).any());
        assert!(!photo_index_work_for_media_type("audio", switches(true, true, true, true)).any());
    }

    /// With the duplicate detector off and semantic search on, a still used
    /// to get no vector at all, while the boot scan re-queued it on every
    /// start for lacking one. Both now read this answer.
    #[test]
    fn a_still_gets_its_vector_with_only_semantic_search_on() {
        let work = photo_index_work(true, false, switches(false, false, true, true));
        assert_eq!(
            work,
            PhotoIndexWork {
                face: false,
                clip: true
            }
        );
        assert!(!photo_index_work(true, false, switches(true, false, false, true)).clip);
    }

    fn context() -> PhotoIndexTaskContext {
        PhotoIndexTaskContext {
            asset_id: 1,
            file_uuid: "u".to_string(),
            filename: "a.svg".to_string(),
            media_type: "image".to_string(),
            extension: "svg".to_string(),
            ino: 0,
            source_version: 0,
        }
    }

    fn failed(stage: Stage, message: &str) -> ChildResult {
        ChildResult { stage, report: StageReport::Failed(StageFailure::processing(message)) }
    }

    fn unreadable(stage: Stage, message: &str) -> ChildResult {
        ChildResult { stage, report: StageReport::Failed(StageFailure::input(message)) }
    }

    fn done(stage: Stage, output: PhotoStageOutput, context: &PhotoIndexTaskContext) -> ChildResult {
        ChildResult { stage, report: StageReport::Done(super::photo_report(output, context)) }
    }

    fn clip_ok() -> PhotoStageOutput {
        PhotoStageOutput::Clip {
            image_embedding_model: Some("m".into()),
            image_embedding: vec![0.5],
            perceptual_hash: Some("phash64:0".into()),
            frame_embeddings: Vec::new(),
        }
    }

    /// PA-62: a child's result names the file it analysed; phase 2 only
    /// takes results that still describe the task's file.
    #[test]
    fn results_of_other_content_are_not_applied() {
        let old = context();
        let results = vec![done(Stage::Face, PhotoStageOutput::Faces { faces: Vec::new() }, &old)];
        assert!(super::results_describe(&results, &old));
        let mut changed = context();
        changed.source_version = 1;
        assert!(!super::results_describe(&results, &changed));
        assert!(super::results_describe(&[failed(Stage::Clip, "worker returned 500")], &changed));
    }

    /// PA-24: a face child that failed leaves `faces` unset, so the faces on
    /// record stay; a clip child that worked still counts.
    #[test]
    fn a_stage_that_did_not_run_leaves_its_part_unset() {
        let clip = done(Stage::Clip, clip_ok(), &context());
        let result = combine_child_results(&context(), vec![failed(Stage::Face, "worker returned 500"), clip], None);
        assert_eq!(result.status.as_deref(), Some("ready"));
        assert!(result.faces.is_none());
        assert_eq!(result.clip_analyzed, Some(true));
        assert_eq!(result.image_embedding, Some(vec![0.5]));
    }

    /// A file nothing can be read out of is skipped, which the boot scan
    /// leaves alone, rather than an error it retries on every start.
    #[test]
    fn a_file_no_child_could_read_is_skipped_not_failed() {
        let result = combine_child_results(
            &context(),
            vec![
                unreadable(Stage::Face, "failed to generate thumbnail"),
                unreadable(Stage::Clip, "failed to generate thumbnail"),
            ],
            None,
        );
        assert_eq!(result.status.as_deref(), Some("skipped"));
        assert!(result.error.unwrap().contains("failed to generate thumbnail"));
    }

    /// Faces found, but no vector could be made: ready, and marked as
    /// analysed by today's model so the boot scan does not call it stale.
    #[test]
    fn a_vector_that_cannot_be_made_is_recorded_against_the_model() {
        let result = combine_child_results(
            &context(),
            vec![
                done(Stage::Face, PhotoStageOutput::Faces { faces: Vec::new() }, &context()),
                unreadable(Stage::Clip, "no decodable keyframes"),
            ],
            Some(crate::common::photo_embedding::TEST_MODEL.to_string()),
        );
        assert_eq!(result.status.as_deref(), Some("ready"));
        assert_eq!(
            result.image_embedding_model,
            Some(crate::common::photo_embedding::TEST_MODEL.to_string())
        );
        assert!(result.image_embedding.is_none());
    }

    /// A failure of the model itself is still an error, retried later.
    #[test]
    fn an_analysis_failure_stays_an_error() {
        let result = combine_child_results(&context(), vec![failed(Stage::Clip, "worker returned 500")], None);
        assert_eq!(result.status.as_deref(), Some("error"));
        assert!(result.image_embedding_model.is_none());
    }

    #[test]
    fn thumbnail_required_extension_matches_expected_formats() {
        assert!(thumbnail_required_extension("heic"));
        assert!(thumbnail_required_extension(".tga"));
        assert!(thumbnail_required_extension("jxr"));
        assert!(thumbnail_required_extension("svg"));
        assert!(!thumbnail_required_extension("jpg"));
    }

    fn analyze_ok(perceptual_hash: &str) -> PhotoAnalyzeResponse {
        PhotoAnalyzeResponse {
            perceptual_hash: Some(perceptual_hash.to_string()),
            image_embedding_model: Some("test/model".to_string()),
            image_embedding: Some(vec![1.0, 0.0]),
            ..Default::default()
        }
    }

    fn analyze_vector(values: &[f32]) -> PhotoAnalyzeResponse {
        PhotoAnalyzeResponse {
            image_embedding_model: Some("test/model".to_string()),
            image_embedding: Some(values.to_vec()),
            ..Default::default()
        }
    }

    fn frame_input(frame_ms: i64) -> PhotoAnalyzeInput {
        PhotoAnalyzeInput {
            frame_ms: Some(frame_ms),
            bytes: Vec::new(),
        }
    }

    /// An output as its report carries it.
    fn as_json(output: PhotoStageOutput) -> serde_json::Value {
        serde_json::to_value(output).unwrap()
    }

    fn analyze_err(error: &str) -> PhotoAnalyzeResponse {
        PhotoAnalyzeResponse {
            error: Some(error.to_string()),
            ..Default::default()
        }
    }

    #[test]
    fn photo_batch_is_full_always_admits_the_first_task() {
        assert!(!photo_batch_is_full(
            0,
            PHOTO_ANALYZE_BATCH_SIZE * 4,
            PHOTO_ANALYZE_BATCH_MAX_BYTES * 4
        ));
        assert!(!photo_batch_is_full(1, PHOTO_ANALYZE_BATCH_SIZE - 1, 1024));
        assert!(photo_batch_is_full(1, PHOTO_ANALYZE_BATCH_SIZE, 1024));
        assert!(photo_batch_is_full(1, 1, PHOTO_ANALYZE_BATCH_MAX_BYTES));
    }

    /// A batch sends in requests of at most `PHOTO_ANALYZE_BATCH_SIZE`
    /// images, under the window, as `batch`; the results come back in input order.
    #[tokio::test]
    async fn photos_go_under_the_window_in_requests_of_a_dozen() {
        let fake = crate::services::fake_router::FakeRouter::start().await;
        let window = crate::services::index_router::HeldWindow::open(
            &fake.client(),
            &ai_router_client::windows::WindowWork::Row("clip".to_string()),
            ai_router_client::windows::Demand::default(),
            std::time::Duration::ZERO,
            std::time::Duration::from_secs(20),
        )
        .await
        .unwrap()
        .unwrap();
        let client = super::PhotoIndexAiClient::new(fake.client(), ai_router_client::CallOptions::in_window(window.id()), Stage::Clip);
        let inputs: Vec<PhotoAnalyzeInput> = (0..(PHOTO_ANALYZE_BATCH_SIZE + 5)).map(|_| PhotoAnalyzeInput { frame_ms: None, bytes: b"jpeg".to_vec() }).collect();
        let refs: Vec<&PhotoAnalyzeInput> = inputs.iter().collect();
        let results = client.analyze_images(Stage::Clip, &refs).await.unwrap();
        assert_eq!(results.len(), inputs.len());
        assert_eq!(results[0].image_embedding_model.as_deref(), Some("fake-clip"));
        let asked = fake.asked("images");
        assert_eq!(asked.iter().map(|asked| asked.inputs).collect::<Vec<_>>(), [PHOTO_ANALYZE_BATCH_SIZE, 5]);
        assert!(asked.iter().all(|asked| asked.class.as_deref() == Some("batch") && asked.window.as_deref() == Some(window.id())));
        assert!(client.reachable().await);
    }

    #[test]
    fn face_child_result_keeps_frames_that_succeeded() {
        let result = face_child_result("clip.mp4", vec![analyze_ok("a"), analyze_err("boom")])
            .map(as_json)
            .expect("partial frame failure must not fail the task");
        assert!(result.get("faces").is_some());
    }

    #[test]
    fn face_child_result_fails_when_every_frame_failed() {
        let error = face_child_result("clip.mp4", vec![analyze_err("boom"), analyze_err("bang")])
            .expect_err("all frames failed");
        assert!(error.contains("boom") && error.contains("bang"));
        assert!(face_child_result("clip.mp4", Vec::new()).is_err());
    }

    #[test]
    fn clip_child_result_propagates_a_per_item_error() {
        let one = [frame_input(0)];
        assert_eq!(
            clip_child_result(&one, vec![analyze_err("decode failed")]).unwrap_err(),
            "decode failed"
        );
        let ok = clip_child_result(&one, vec![analyze_ok("phash64:00")])
            .map(as_json)
            .expect("first item is fine");
        assert_eq!(
            ok.get("perceptual_hash").and_then(|value| value.as_str()),
            Some("phash64:00")
        );
    }

    #[test]
    fn a_still_gets_no_per_frame_rows() {
        let ok = as_json(clip_child_result(&[frame_input(0)], vec![analyze_ok("phash64:00")]).unwrap());
        assert_eq!(
            ok.get("frame_embeddings").and_then(|value| value.as_array()),
            Some(&Vec::new())
        );
        assert!(ok.get("image_embedding").is_some_and(|v| !v.is_null()));
    }

    #[test]
    fn a_video_keeps_one_row_per_distinct_shot_with_its_timestamp() {
        let inputs = [
            frame_input(0),
            frame_input(1_000),
            frame_input(2_000),
            frame_input(3_000),
        ];
        let results = vec![
            analyze_vector(&[1.0, 0.0]),
            analyze_vector(&[1.0, 0.0]),
            analyze_vector(&[0.0, 1.0]),
            analyze_vector(&[0.0, 1.0]),
        ];
        let ok = as_json(clip_child_result(&inputs, results).unwrap());
        let frames = ok
            .get("frame_embeddings")
            .and_then(|value| value.as_array())
            .expect("frames");
        let stamps: Vec<i64> = frames
            .iter()
            .filter_map(|frame| frame.get("frame_ms").and_then(serde_json::Value::as_i64))
            .collect();
        assert_eq!(stamps, vec![0, 2_000]);
        // The asset's own vector is the first frame, so the duplicate
        // detector and the perceptual hash still have something to compare.
        assert_eq!(
            ok.get("image_embedding")
                .and_then(serde_json::Value::as_array)
                .map(Vec::len),
            Some(2)
        );
    }

    #[test]
    fn a_video_whose_middle_frames_failed_still_indexes_the_rest() {
        let inputs = [frame_input(0), frame_input(1_000), frame_input(2_000)];
        let results = vec![
            analyze_vector(&[1.0, 0.0]),
            analyze_err("decode failed"),
            analyze_vector(&[0.0, 1.0]),
        ];
        let ok = as_json(clip_child_result(&inputs, results).unwrap());
        let frames = ok
            .get("frame_embeddings")
            .and_then(|value| value.as_array())
            .expect("frames");
        assert_eq!(frames.len(), 2);
    }
}


#[cfg(test)]
mod downscale_tests {
    use super::{downscale_for_analysis, PHOTO_ANALYSIS_MAX_EDGE};

    fn png_bytes(width: u32, height: u32) -> Vec<u8> {
        let image = image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(
            width,
            height,
            image::Rgb([20, 120, 220]),
        ));
        let mut out = std::io::Cursor::new(Vec::new());
        image.write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    fn stored(name: &str, bytes: &[u8]) -> (crate::common::scratch::ScratchPath, std::path::PathBuf) {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-downscale").unwrap();
        let path = dir.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        (dir, path)
    }

    #[tokio::test]
    async fn large_images_are_sent_as_a_bounded_jpeg() {
        let bytes = png_bytes(4000, 3000);
        let (_dir, path) = stored("big.png", &bytes);
        let out = downscale_for_analysis(path).await.unwrap();
        assert_ne!(out, bytes);
        let decoded = image::load_from_memory(&out).unwrap();
        assert_eq!(decoded.width().max(decoded.height()), PHOTO_ANALYSIS_MAX_EDGE);
        assert_eq!(decoded.width(), PHOTO_ANALYSIS_MAX_EDGE);
        assert_eq!(decoded.height(), 1152);
        assert_eq!(image::guess_format(&out).unwrap(), image::ImageFormat::Jpeg);
        assert!(out.len() < bytes.len());
    }

    #[tokio::test]
    async fn small_and_undecodable_inputs_pass_through_unchanged() {
        let small = png_bytes(800, 600);
        let (_dir, path) = stored("small.png", &small);
        assert_eq!(downscale_for_analysis(path).await.unwrap(), small);
        let junk = b"not an image at all".to_vec();
        let (_junk_dir, junk_path) = stored("junk.png", &junk);
        assert_eq!(downscale_for_analysis(junk_path).await.unwrap(), junk);
    }
}

/// SE-56: an input that kills the AI service must reach its parent as an
/// error result within `DEFAULT_MAX_ATTEMPTS` deliveries, and the other
/// inputs of the same claim must not pay for it.
#[cfg(test)]
mod photo_service_loss_tests {
    use super::*;
    use crate::services::task_queue::TaskQueue;
    use crate::stores::task_queue_store::{TaskQueueStore, DEFAULT_MAX_ATTEMPTS};
    use std::sync::Mutex;
    use std::time::Instant;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    const POISON: &[u8] = b"POISON-INPUT";
    /// An input the service answers with an error status, as for a broken
    /// image: it does not kill the process.
    const BROKEN: &[u8] = b"BROKEN-INPUT";

    /// A stand-in for rag-face. A request carrying POISON kills it: the
    /// connection is dropped without a reply and everything is refused for
    /// `down_for` (the unit's RestartSec).
    struct FakeService {
        url: String,
        down_until: Arc<Mutex<Instant>>,
        /// How many requests carried each kind of input, to see what was sent.
        sent: Arc<Mutex<Vec<String>>>,
        /// The method of every request that reached the service, answered
        /// or refused, to see what was sent while it was down.
        attempts: Arc<Mutex<Vec<String>>>,
        /// How many of the next analyses are answered that there is no place.
        busy: Arc<Mutex<usize>>,
    }

    impl FakeService {
        async fn start(down_for: Duration) -> Self {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let down_until = Arc::new(Mutex::new(Instant::now()));
            let sent = Arc::new(Mutex::new(Vec::new()));
            let attempts = Arc::new(Mutex::new(Vec::new()));
            let busy = Arc::new(Mutex::new(0usize));
            let (state, log, attempted, no_place) = (down_until.clone(), sent.clone(), attempts.clone(), busy.clone());
            tokio::spawn(async move {
                while let Ok((mut stream, _)) = listener.accept().await {
                    let (state, log, attempted, no_place) = (state.clone(), log.clone(), attempted.clone(), no_place.clone());
                    tokio::spawn(async move {
                        let mut buffer = Vec::new();
                        let mut chunk = [0u8; 8192];
                        let (head_end, content_length) = loop {
                            let n = stream.read(&mut chunk).await.unwrap_or(0);
                            if n == 0 {
                                return;
                            }
                            buffer.extend_from_slice(&chunk[..n]);
                            if let Some(at) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
                                let head = String::from_utf8_lossy(&buffer[..at]).to_lowercase();
                                let length = head
                                    .lines()
                                    .find_map(|line| line.strip_prefix("content-length:"))
                                    .and_then(|value| value.trim().parse::<usize>().ok());
                                break (at + 4, length);
                            }
                        };
                        let head = String::from_utf8_lossy(&buffer[..head_end]).to_string();
                        attempted.lock().unwrap().push(head.split(' ').next().unwrap_or_default().to_string());
                        if Instant::now() < *state.lock().unwrap() {
                            return; // refused: the connection is dropped
                        }
                        loop {
                            let body = &buffer[head_end..];
                            let done = match content_length {
                                Some(length) => body.len() >= length,
                                None => head.starts_with("GET") || body.ends_with(b"0\r\n\r\n"),
                            };
                            if done {
                                break;
                            }
                            let n = stream.read(&mut chunk).await.unwrap_or(0);
                            if n == 0 {
                                break;
                            }
                            buffer.extend_from_slice(&chunk[..n]);
                        }
                        let body = &buffer[head_end..];
                        let reply = |text: &str| {
                            format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                text.len(),
                                text
                            )
                        };
                        if head.starts_with("GET") {
                            // Reachable: the router's `capabilities`, with a face service up.
                            let capabilities = crate::services::fake_router::capabilities(&[("faces", "face", None)]).to_string();
                            let _ = stream.write_all(reply(&capabilities).as_bytes()).await;
                            return;
                        }
                        let refused = {
                            let mut left = no_place.lock().unwrap();
                            let refused = *left > 0;
                            *left = left.saturating_sub(1);
                            refused
                        };
                        if refused {
                            let text = "{\"error\":{\"code\":\"too_many_running\",\"message\":\"\"}}";
                            let reply = format!(
                                "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                text.len(),
                                text
                            );
                            let _ = stream.write_all(reply.as_bytes()).await;
                            return;
                        }
                        if body.windows(BROKEN.len()).any(|w| w == BROKEN) {
                            let text = "bad image";
                            let reply = format!(
                                "HTTP/1.1 500 Internal Server Error\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                text.len(),
                                text
                            );
                            let _ = stream.write_all(reply.as_bytes()).await;
                            return;
                        }
                        if body.windows(POISON.len()).any(|w| w == POISON) {
                            log.lock().unwrap().push("poison".to_string());
                            *state.lock().unwrap() = Instant::now() + down_for;
                            return; // the process dies mid-request
                        }
                        let count = String::from_utf8_lossy(body).matches("name=\"images\"").count();
                        let batched = count > 1;
                        let results = vec!["{\"faces\":[]}"; count].join(",");
                        let text = format!("{{\"results\":[{results}]}}");
                        log.lock().unwrap().push(if batched { "batch" } else { "single" }.to_string());
                        let _ = stream.write_all(reply(&text).as_bytes()).await;
                    });
                }
            });
            Self { url: format!("http://127.0.0.1:{port}"), down_until, sent, attempts, busy }
        }

        fn is_up(&self) -> bool {
            Instant::now() >= *self.down_until.lock().unwrap()
        }
    }

    /// Long enough for the fake's 700 ms outage, short enough for the test
    /// that waits it out in vain.
    const RECOVERY_WAIT: Duration = Duration::from_secs(3);

    /// The face service of the fake, as the router's: under a window.
    fn router_client(service: &FakeService) -> PhotoIndexAiClient {
        PhotoIndexAiClient::new(
            ai_router_client::RouterClient::of(&crate::common::http::Clients::new(None).unwrap().ai, &service.url, "air_x").unwrap(),
            ai_router_client::CallOptions::in_window("win_1"),
            Stage::Face,
        )
    }

    fn child(id: &str, bytes: &[u8]) -> Task {
        Task {
            id: format!("{id}:face"),
            kind: TaskKind::Stage(Stage::Face),
            payload: serde_json::json!({ "bytes": String::from_utf8_lossy(bytes) }),
            claim_token: String::new(),
        }
    }

    /// One pass of the model-queue loop for the `face` queue, after the
    /// claim and up to the settling of the results.
    async fn one_pass(queue: &TaskQueue, client: &PhotoIndexAiClient) -> usize {
        let request = ClaimRequest {
            queues: vec!["tasks:face".to_string()],
            worker_id: "w".to_string(),
            lease_seconds: 60,
            limit: 128,
            wait_seconds: 0,
        };
        let batch = queue.claim(&request).await.unwrap();
        let prepared: Vec<PreparedPhotoTask> = batch
            .iter()
            .enumerate()
            .map(|(index, task)| PreparedPhotoTask {
                batch_index: index,
                claim: task.claim(),
                context: PhotoIndexTaskContext {
                    asset_id: index as i64,
                    file_uuid: task.id.clone(),
                    filename: format!("{}.jpg", task.id),
                    media_type: "image".to_string(),
                    extension: "jpg".to_string(),
                    ino: 0,
                    source_version: 0,
                },
                inputs: vec![PhotoAnalyzeInput {
                    frame_ms: None,
                    bytes: task.payload["bytes"].as_str().unwrap().as_bytes().to_vec(),
                }],
            })
            .collect();
        let round = analyze_prepared_photo_tasks(
            client,
            Stage::Face,
            &prepared,
            RECOVERY_WAIT,
        )
        .await;
        settle_photo_results(queue, Stage::Face, &batch, prepared, round).await;
        batch.len()
    }

    /// A router with no place for the request is asked again after the time it
    /// names: the batch goes through whole, and no picture is failed for it.
    #[tokio::test]
    async fn a_batch_with_no_place_waits_and_is_sent_again() {
        let service = FakeService::start(Duration::from_secs(3600)).await;
        *service.busy.lock().unwrap() = 2;
        let client = router_client(&service);
        let picture = PhotoAnalyzeInput { frame_ms: None, bytes: b"fine-image".to_vec() };
        let started = Instant::now();
        let results = client.analyze_images(Stage::Face, &[&picture, &picture]).await.unwrap();
        assert_eq!(results.len(), 2);
        assert!(started.elapsed() >= Duration::from_secs(2), "it waited what it was told to");
        assert_eq!(*service.sent.lock().unwrap(), ["batch"]);
    }

    /// A batch that waits for a place when the router asks its window back was
    /// not looked at: all of it is unsent, and no picture is failed for it.
    #[tokio::test]
    async fn a_batch_that_found_no_place_is_unsent() {
        let fake = crate::services::fake_router::FakeRouter::start().await;
        let work = ai_router_client::windows::WindowWork::Row("clip".to_string());
        let window = crate::services::index_router::HeldWindow::open(&fake.client(), &work, Default::default(), Duration::ZERO, Duration::from_millis(20)).await.unwrap().unwrap();
        let turn = Arc::new(WindowTurn::new(window, Stage::Clip));
        {
            let mut script = fake.script.lock();
            (script.fail_with, script.fail_code, script.yield_windows) = (Some(429), Some("too_many_running".to_string()), true);
        }
        let client = PhotoIndexAiClient::under(fake.client(), turn.clone(), Stage::Clip);
        let picture = || PhotoAnalyzeInput { frame_ms: None, bytes: b"fine-image".to_vec() };
        let failure = client.analyze_images(Stage::Clip, &[&picture()]).await.unwrap_err();
        assert!(failure.unsent && turn.must_stop(), "{failure:?}");
        let one_by_one = analyze_inputs_individually(&client, Stage::Clip, &[&picture(), &picture()]).await;
        assert_eq!((one_by_one.results.len(), one_by_one.unsent_from, one_by_one.lost_at), (0, Some(0), None));
    }

    #[tokio::test]
    async fn an_input_that_kills_the_service_is_counted_and_the_rest_are_not() {
        let service = FakeService::start(Duration::from_millis(700)).await;
        let client = router_client(&service);
        let store = Arc::new(TaskQueueStore::new_in_memory().unwrap());
        let queue = TaskQueue::new(store.clone(), Arc::new(crate::services::task_queue::NoOutcomes));

        let names = ["p1", "p2", "p3", "p4"];
        for name in names {
            let parent = Task {
                id: name.to_string(),
                kind: TaskKind::PhotoIndex,
                payload: serde_json::json!({}),
                claim_token: String::new(),
            };
            store.enqueue(&parent).unwrap();
        }
        let parents = store.claim_many("tasks:photo_index", "parent", 60, 10).unwrap().tasks;
        assert_eq!(parents.len(), 4);
        for name in names {
            let bytes: &[u8] = if name == "p2" { POISON } else { b"fine-image" };
            store
                .spawn_children(&store.claim_for_tests(name), &[child(name, bytes)])
                .unwrap();
        }

        let mut passes = 0;
        while store.status_and_attempts_for_tests("p2:face").is_some() && passes < 12 {
            passes += 1;
            while !service.is_up() {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            store.make_pending_claimable_for_tests();
            one_pass(&queue, &client).await;
        }

        assert!(
            passes <= DEFAULT_MAX_ATTEMPTS as usize,
            "the killing input was handed out {passes} times; it must reach its parent within {DEFAULT_MAX_ATTEMPTS}"
        );
        assert!(
            store.status_and_attempts_for_tests("p2:face").is_none(),
            "the killing input is still queued"
        );
        let poisoned = store.child_results("p2").unwrap();
        assert_eq!(poisoned.len(), 1, "{poisoned:?}");
        assert!(matches!(poisoned[0].report, crate::stores::task_kind::StageReport::Failed(_)), "{poisoned:?}");
        // Behind the killing input, the others wait only until it is spent:
        // one more pass takes them.
        store.make_pending_claimable_for_tests();
        one_pass(&queue, &client).await;
        for name in ["p1", "p3", "p4"] {
            let results = store.child_results(name).unwrap();
            assert_eq!(results.len(), 1, "{name} did not finish: {results:?}");
            assert!(matches!(results[0].report, crate::stores::task_kind::StageReport::Done(_)), "{name}: {results:?}");
        }
    }

    /// The fix's other half: a task that was never sent (the service was
    /// down when its turn came) gets its attempt back, however long the
    /// service stays down. Two tasks: the batch is tried once, and after the
    /// wait nothing more is posted.
    #[tokio::test]
    async fn tasks_that_were_never_sent_keep_their_attempts() {
        // A service that never comes back within the test.
        let service = FakeService::start(Duration::from_secs(3600)).await;
        *service.down_until.lock().unwrap() = Instant::now() + Duration::from_secs(3600);
        let client = router_client(&service);
        let store = Arc::new(TaskQueueStore::new_in_memory().unwrap());
        let queue = TaskQueue::new(store.clone(), Arc::new(crate::services::task_queue::NoOutcomes));
        for name in ["p1", "p2"] {
            store
                .enqueue(&Task { id: name.to_string(), kind: TaskKind::PhotoIndex, payload: serde_json::json!({}), claim_token: String::new() })
                .unwrap();
        }
        store.claim_many("tasks:photo_index", "parent", 60, 2).unwrap();
        for name in ["p1", "p2"] {
            store
                .spawn_children(&store.claim_for_tests(name), &[child(name, b"fine-image")])
                .unwrap();
        }
        for pass in 0..(DEFAULT_MAX_ATTEMPTS as usize + 2) {
            store.make_pending_claimable_for_tests();
            assert_eq!(one_pass(&queue, &client).await, 2);
            for name in ["p1:face", "p2:face"] {
                let (status, attempts) = store.status_and_attempts_for_tests(name).unwrap();
                assert_eq!((status.as_str(), attempts), ("pending", 0), "{name} after pass {pass}");
            }
        }
        assert!(service.sent.lock().unwrap().is_empty());
        // The batch is the only POST of each pass: the service was found
        // down before any one-by-one request went out.
        let posts = service.attempts.lock().unwrap().iter().filter(|method| *method == "POST").count();
        assert_eq!(posts, DEFAULT_MAX_ATTEMPTS as usize + 2, "{:?}", service.attempts.lock().unwrap());
    }

    /// A broken image ahead of the killing input in one claim answers with an
    /// error as a plain failure, and the one behind it is still counted: the
    /// boundary comes from where the service stopped answering, not from a
    /// probe made after the earlier task failed (the service is restarting
    /// by then).
    #[tokio::test]
    async fn a_failed_task_ahead_does_not_hide_the_one_that_killed_the_service() {
        let service = FakeService::start(Duration::from_millis(700)).await;
        let client = router_client(&service);
        let store = Arc::new(TaskQueueStore::new_in_memory().unwrap());
        let queue = TaskQueue::new(store.clone(), Arc::new(crate::services::task_queue::NoOutcomes));
        for (name, bytes) in [("p1", BROKEN), ("p2", POISON)] {
            store
                .enqueue(&Task { id: name.to_string(), kind: TaskKind::PhotoIndex, payload: serde_json::json!({}), claim_token: String::new() })
                .unwrap();
            store.claim_many("tasks:photo_index", "parent", 60, 1).unwrap();
            store
                .spawn_children(&store.claim_for_tests(name), &[child(name, bytes)])
                .unwrap();
        }
        let mut passes = 0;
        while store.status_and_attempts_for_tests("p2:face").is_some() && passes < 12 {
            passes += 1;
            while !service.is_up() {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            store.make_pending_claimable_for_tests();
            one_pass(&queue, &client).await;
        }
        assert!(
            passes <= DEFAULT_MAX_ATTEMPTS as usize,
            "the killing input behind a failed one was handed out {passes} times; it must reach its parent within {DEFAULT_MAX_ATTEMPTS}"
        );
        let poisoned = store.child_results("p2").unwrap();
        assert_eq!(poisoned.len(), 1, "{poisoned:?}");
        assert!(matches!(poisoned[0].report, crate::stores::task_kind::StageReport::Failed(_)), "{poisoned:?}");
    }
}
