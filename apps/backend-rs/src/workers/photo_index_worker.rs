use crate::api::files::generate_thumbnail_data;
use crate::common::config::Config;
use crate::common::config::{endpoints_for_service, resolve_ai_endpoints, AiEndpoint};
use crate::common::event::{FsEvent, PhotoEvent};
use crate::common::media_types::media_kind_for_name;
use crate::stores::config_store::ConfigStore;
use crate::stores::photo_store::{PhotoIndexFaceInput, PhotoIndexResult, PhotoStore};
use crate::storage::Storage;
use crate::workers::task_queue::{Task, TaskQueue};
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Arc;
use crate::common::converter::{Converter, Workspace};
use tokio::sync::broadcast;
use tokio::time::{sleep, Duration};

const PHOTO_INDEX_QUEUE_NAME_ENV: &str = "AI_PHOTO_INDEX_QUEUE";
const DEFAULT_PHOTO_INDEX_QUEUE_NAME: &str = "tasks:photo_index";
const PHOTO_VIDEO_MAX_FRAMES_ENV: &str = "PHOTO_VIDEO_MAX_FRAMES";
const DEFAULT_PHOTO_VIDEO_MAX_FRAMES: usize = 3;
const PHOTO_ANALYSIS_TIMEOUT_SECS: u64 = 300;
/// 1 リクエストに載せる画像枚数。CLIP はバッチで GPU 効率が桁違いに変わる一方、
/// チャット優先の譲渡 (`pause_photo_for_chat_priority`) とリース延長はバッチ境界
/// でしか行えないので、この 2 つの折り合いで 12 枚。
const PHOTO_ANALYZE_BATCH_SIZE: usize = 12;
/// 1 リクエストの生画像バイト数の上限。RAW/TIFF のような巨大な原本が並ぶと
/// base64 とリクエストボディの複製でメモリが数百 MB 単位に膨らむため、枚数より
/// 先にこちらでバッチを切る。
const PHOTO_ANALYZE_BATCH_MAX_BYTES: usize = 48 * 1024 * 1024;
/// バッチ 1 回の上限秒数。タスクリース (1800s) より必ず短く保つ。
const PHOTO_ANALYSIS_BATCH_TIMEOUT_MAX_SECS: u64 = 1200;

// SVG is vector: the AI worker's PIL cannot open it and answered "cannot
// identify image file", so an SVG never got a vector and its clip task was
// retried at every start. The thumbnail pipeline already rasterises it the
// same way.
const PHOTO_THUMBNAIL_REQUIRED_EXTENSIONS: &[&str] = &[
    "apng", "arw", "avif", "cr2", "cr3", "cur", "dds", "dng", "exr", "hdr", "heic", "heif",
    "icns", "j2c", "j2k", "jp2", "jpc", "jxl", "ktx", "ktx2", "nef", "orf", "pam", "pbm", "pgm",
    "pnm", "ppm", "psd", "psb", "raf", "rw2", "svg", "tga", "xcf", "xbm", "xpm", "jxr",
];

#[derive(Debug, Clone, Default, Deserialize)]
struct PhotoIndexTaskPayload {
    asset_id: Option<i64>,
    uuid: Option<String>,
    ino: Option<u64>,
    filename: Option<String>,
    media_type: Option<String>,
    extension: Option<String>,
    size: Option<u64>,
    modified_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
struct PhotoAnalyzeRequest {
    image_b64: String,
    frame_ms: Option<i64>,
    include_embedding: bool,
    include_faces: bool,
    include_perceptual_hash: bool,
}

#[derive(Debug, Clone, Serialize)]
struct PhotoAnalyzeBatchItem {
    image_b64: String,
    frame_ms: Option<i64>,
}

/// `images[]` 形式のバッチ入力。単体形式 (`PhotoAnalyzeRequest`) も残っており、
/// バッチを解さない旧 ai-worker にはそちらで送り直す。
#[derive(Debug, Clone, Serialize)]
struct PhotoAnalyzeBatchRequest {
    images: Vec<PhotoAnalyzeBatchItem>,
    include_embedding: bool,
    include_faces: bool,
    include_perceptual_hash: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct PhotoAnalyzeResponse {
    image_embedding_model: Option<String>,
    image_embedding: Option<Vec<f32>>,
    perceptual_hash: Option<String>,
    #[serde(default)]
    faces: Vec<PhotoIndexFaceInput>,
    /// Why no faces were looked for (face detection is switched off): not
    /// the same as looking and finding nobody (PA-24).
    #[serde(default)]
    faces_skipped: Option<String>,
    /// バッチ応答で、その 1 枚だけが失敗したときに入る。単体形式では常に None
    /// (失敗は HTTP エラーになる)。
    error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct PhotoAnalyzeBatchResponse {
    results: Vec<PhotoAnalyzeResponse>,
}

/// An analysis reply of the AI worker, read to the end only up to
/// [`crate::common::http::AI_RESPONSE_MAX_BYTES`]. The worker may be one
/// that was taken over, and this process holds the web API, WebDAV and FUSE
/// as well (SD-28).
async fn read_analysis<T: serde::de::DeserializeOwned>(response: reqwest::Response) -> Result<T, String> {
    let text = crate::common::http::read_text_capped(response, crate::common::http::AI_RESPONSE_MAX_BYTES).await?;
    serde_json::from_str(&text).map_err(|error| error.to_string())
}

/// バッチ送信の失敗理由。`Unsupported` は「このエンドポイントは `images[]` を
/// 解さない」= 以後 1 枚ずつ送る、`Failed` は「今回のバッチが失敗した」=
/// 要素ごとに送り直す。
enum PhotoBatchError {
    Unsupported(String),
    Failed(String),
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
    task_id: String,
    context: PhotoIndexTaskContext,
    inputs: Vec<PhotoAnalyzeInput>,
}

/// 画像枚数に応じたリクエストタイムアウト。1 枚のときは従来どおり
/// PHOTO_ANALYSIS_TIMEOUT_SECS。
fn analysis_timeout(image_count: usize) -> Duration {
    let extra = 60u64.saturating_mul(image_count.saturating_sub(1) as u64);
    Duration::from_secs(
        PHOTO_ANALYSIS_TIMEOUT_SECS
            .saturating_add(extra)
            .min(PHOTO_ANALYSIS_BATCH_TIMEOUT_MAX_SECS),
    )
}

/// これ以上このバッチに画像を足さないか。最初の 1 件は上限を超えていても必ず
/// 入れる (単体で上限を超える巨大画像でも前に進めるように)。
fn photo_batch_is_full(prepared_tasks: usize, image_count: usize, byte_count: usize) -> bool {
    prepared_tasks > 0
        && (image_count >= PHOTO_ANALYZE_BATCH_SIZE || byte_count >= PHOTO_ANALYZE_BATCH_MAX_BYTES)
}

#[derive(Debug, Clone)]
struct PhotoIndexTaskContext {
    task_id: String,
    asset_id: i64,
    file_uuid: String,
    filename: String,
    media_type: String,
    extension: String,
    ino: Option<u64>,
    size: Option<u64>,
    modified_at: Option<i64>,
}

#[derive(Clone)]
struct PhotoIndexAiClient {
    client: Client,
    base_url: String,
    internal_token: Option<String>,
    /// 415 を一度でも受けたら以降は base64 JSON で送る。
    /// AI ノードはバックエンドと別に構築されるので、multipart を解さない
    /// 旧ワーカーが相手でも動き続ける必要がある。
    multipart_unsupported: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl PhotoIndexAiClient {
    fn new(base_url: String, internal_token: Option<String>) -> Result<Self, String> {
        // Default X-Internal-Token header: Ollama group-neighbor unloads and
        // reachability probes go through this client too, and a remote AI
        // gateway rejects them without the token.
        let client = crate::common::http::ai_client_builder(internal_token.as_deref())
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Self {
            client,
            base_url,
            internal_token,
            multipart_unsupported: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
        })
    }

    /// `/api/ai/photo/analyze` へ 1 往復。既定は multipart で、画像 1 枚あたり
    /// base64 の 33% 増と、ワーカー側で本文全体を JSON パースするときの
    /// ピーク (元サイズ × 約 2.33) が両方消える。415 が返ったワーカーは
    /// multipart を解さないので、その場で JSON に落として以後も JSON にする。
    async fn post_analyze(
        &self,
        form: impl Fn() -> reqwest::multipart::Form,
        json_body: impl Fn() -> serde_json::Value,
        timeout: Duration,
    ) -> Result<reqwest::Response, String> {
        let url = format!(
            "{}/api/ai/photo/analyze",
            self.base_url.trim_end_matches('/')
        );
        let send_json = || {
            let mut request = self
                .client
                .post(url.clone())
                .json(&json_body())
                .timeout(timeout);
            if let Some(token) = &self.internal_token {
                request = request.header("X-Internal-Token", token);
            }
            request.send()
        };
        if self
            .multipart_unsupported
            .load(std::sync::atomic::Ordering::Relaxed)
        {
            return send_json().await.map_err(|error| error.to_string());
        }
        let mut request = self
            .client
            .post(url.clone())
            .multipart(form())
            .timeout(timeout);
        if let Some(token) = &self.internal_token {
            request = request.header("X-Internal-Token", token);
        }
        let response = request.send().await.map_err(|error| error.to_string())?;
        if response.status() != reqwest::StatusCode::UNSUPPORTED_MEDIA_TYPE {
            return Ok(response);
        }
        tracing::info!(
            source = "PHOTO",
            url = %url,
            "AI worker does not accept multipart uploads; using base64 JSON for the rest of this process"
        );
        self.multipart_unsupported
            .store(true, std::sync::atomic::Ordering::Relaxed);
        send_json().await.map_err(|error| error.to_string())
    }

    /// multipart の 1 枚分のパート。ファイル名は拡張子でコーデックを選ばせる
    /// ためではなく (ワーカーは中身で判定する)、ログの読みやすさのため。
    fn image_part(index: usize, bytes: &[u8]) -> reqwest::multipart::Part {
        reqwest::multipart::Part::bytes(bytes.to_vec()).file_name(format!("image-{index}"))
    }

    /// 1 枚だけを解析する (従来形式)。バッチ非対応のエンドポイント向けの
    /// フォールバックと、要素ごとの再送に使う。
    async fn analyze_image(
        &self,
        image_bytes: &[u8],
        frame_ms: Option<i64>,
        include_embedding: bool,
        include_faces: bool,
        include_perceptual_hash: bool,
    ) -> Result<PhotoAnalyzeResponse, String> {
        let options = serde_json::json!({
            "batch": false,
            "frame_ms": [frame_ms],
            "include_embedding": include_embedding,
            "include_faces": include_faces,
            "include_perceptual_hash": include_perceptual_hash,
        });
        let form = || {
            reqwest::multipart::Form::new()
                .part("images", Self::image_part(0, image_bytes))
                .text("options", options.to_string())
        };
        let json_body = || {
            serde_json::to_value(PhotoAnalyzeRequest {
                image_b64: BASE64_STANDARD.encode(image_bytes),
                frame_ms,
                include_embedding,
                include_faces,
                include_perceptual_hash,
            })
            .unwrap_or_default()
        };

        let response = self
            .post_analyze(form, json_body, analysis_timeout(1))
            .await?;
        if !response.status().is_success() {
            let status = response.status();
            let detail = crate::common::http::read_error_body(response).await;
            return Err(format!(
                "photo analysis failed: HTTP {}{}{}",
                status.as_u16(),
                if detail.trim().is_empty() { "" } else { ": " },
                detail.trim()
            ));
        }

        read_analysis(response).await
    }

    /// 複数枚を 1 往復で解析する。CLIP はワーカー側で 1 回の forward にまとめ
    /// られる。`images[]` を解さない旧 ai-worker は 400/404/422 を返すので、
    /// それは `Unsupported` に畳んで呼び出し側の 1 枚ずつ送信へ落とす。
    async fn analyze_images(
        &self,
        inputs: &[&PhotoAnalyzeInput],
        include_embedding: bool,
        include_faces: bool,
        include_perceptual_hash: bool,
    ) -> Result<Vec<PhotoAnalyzeResponse>, PhotoBatchError> {
        let options = serde_json::json!({
            "batch": true,
            "frame_ms": inputs.iter().map(|input| input.frame_ms).collect::<Vec<_>>(),
            "include_embedding": include_embedding,
            "include_faces": include_faces,
            "include_perceptual_hash": include_perceptual_hash,
        });
        let form = || {
            let mut form = reqwest::multipart::Form::new();
            for (index, input) in inputs.iter().enumerate() {
                form = form.part("images", Self::image_part(index, &input.bytes));
            }
            form.text("options", options.to_string())
        };
        let json_body = || {
            serde_json::to_value(PhotoAnalyzeBatchRequest {
                images: inputs
                    .iter()
                    .map(|input| PhotoAnalyzeBatchItem {
                        image_b64: BASE64_STANDARD.encode(&input.bytes),
                        frame_ms: input.frame_ms,
                    })
                    .collect(),
                include_embedding,
                include_faces,
                include_perceptual_hash,
            })
            .unwrap_or_default()
        };

        let response = self
            .post_analyze(form, json_body, analysis_timeout(inputs.len()))
            .await
            .map_err(PhotoBatchError::Failed)?;
        let status = response.status();
        if !status.is_success() {
            let detail = crate::common::http::read_error_body(response).await;
            let detail = format!(
                "HTTP {}{}{}",
                status.as_u16(),
                if detail.trim().is_empty() { "" } else { ": " },
                detail.trim()
            );
            // 400 / 404 / 422 はリクエスト形式の不一致、つまりバッチ入力を
            // 知らないエンドポイント (古い ai-worker) の可能性が高い。
            return Err(if matches!(status.as_u16(), 400 | 404 | 422) {
                PhotoBatchError::Unsupported(detail)
            } else {
                PhotoBatchError::Failed(detail)
            });
        }

        let body = read_analysis::<PhotoAnalyzeBatchResponse>(response)
            .await
            // 単体形式の応答が返ってきた場合もここに落ちる = バッチ非対応。
            .map_err(|error| {
                PhotoBatchError::Unsupported(format!("unexpected batch response: {error}"))
            })?;
        if body.results.len() != inputs.len() {
            return Err(PhotoBatchError::Failed(format!(
                "batch response has {} result(s) for {} image(s)",
                body.results.len(),
                inputs.len()
            )));
        }
        Ok(body.results)
    }

    /// Whether the service process answers at all (see
    /// [`photo_service_reachable`]).
    async fn reachable(&self) -> bool {
        photo_service_reachable(&self.client, &self.internal_token, &self.base_url).await
    }

    /// Warm this service's model ahead of a batch.
    async fn load(&self) {
        let url = format!("{}/api/ai/load", self.base_url.trim_end_matches('/'));
        let mut request = self.client.post(url).timeout(Duration::from_secs(600));
        if let Some(token) = &self.internal_token {
            request = request.header("X-Internal-Token", token);
        }
        let _ = request.send().await;
    }

    /// Drop the AI worker's loaded models right away (used when yielding
    /// the GPU to an interactive chat turn).
    async fn unload(&self) {
        let url = format!("{}/api/ai/unload", self.base_url.trim_end_matches('/'));
        let mut request = self.client.post(url).timeout(Duration::from_secs(60));
        if let Some(token) = &self.internal_token {
            request = request.header("X-Internal-Token", token);
        }
        let _ = request.send().await;
    }
}

use crate::common::env::{env_positive_usize as env_usize, env_string};

fn photo_index_queue_name() -> String {
    env_string(PHOTO_INDEX_QUEUE_NAME_ENV, DEFAULT_PHOTO_INDEX_QUEUE_NAME)
}

/// Long edge for a frame shipped to the embedding service. The model resizes
/// to its own input anyway; anything larger is bytes on the wire.
const PHOTO_FRAME_EDGE: u32 = 256;

fn photo_video_keyframe_max_fps() -> f64 {
    crate::common::env::env_optional_f64("PHOTO_VIDEO_KEYFRAME_MAX_FPS")
        .filter(|value| *value >= 0.0)
        .unwrap_or(crate::common::video_frames::DEFAULT_KEYFRAME_MAX_FPS)
}

fn photo_video_max_frames() -> usize {
    env_usize(PHOTO_VIDEO_MAX_FRAMES_ENV, DEFAULT_PHOTO_VIDEO_MAX_FRAMES)
}

/// Credential for the outbound calls to face / CLIP services. The AI-node
/// token, not the full internal one: these go *to* the box we are containing.
fn internal_api_token() -> Option<String> {
    crate::common::http::ai_internal_api_token_from_env()
}

fn index_block_reason(
    config: &Config,
    conversion_manager: &crate::workers::ffmpeg_worker::ConversionManager,
    last_busy_end: &mut Option<std::time::Instant>,
) -> Option<String> {
    if !config.ai_index_require_idle.unwrap_or(true) {
        return None;
    }

    let activity = conversion_manager.get_activity();
    if activity.active > 0 {
        *last_busy_end = Some(std::time::Instant::now());
        return Some(format!("backend_active={}", activity.active));
    }

    if let Some(last_busy_end) = last_busy_end.as_ref() {
        let grace = Duration::from_secs(config
                .ai_index_idle_grace_seconds
                .unwrap_or(crate::common::config::DEFAULT_AI_INDEX_IDLE_GRACE_SECONDS));
        let elapsed = last_busy_end.elapsed();
        if elapsed < grace {
            return Some(format!("backend_grace={}s", (grace - elapsed).as_secs()));
        }
    }

    None
}

fn thumbnail_required_extension(extension: &str) -> bool {
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    PHOTO_THUMBNAIL_REQUIRED_EXTENSIONS.contains(&extension.as_str())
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
    let payload = serde_json::from_value::<PhotoIndexTaskPayload>(task.payload.clone())
        .map_err(|error| format!("invalid photo index payload: {}", error))?;
    let asset_id = payload
        .asset_id
        .ok_or_else(|| "missing asset_id".to_string())?;
    let file_uuid = payload.uuid.ok_or_else(|| "missing uuid".to_string())?;
    let filename = payload
        .filename
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| file_uuid.clone());
    let extension = normalize_extension(&filename, payload.extension.as_deref());
    let media_type = normalize_media_type(payload.media_type.as_deref(), &filename);

    Ok(PhotoIndexTaskContext {
        task_id: task.id.clone(),
        asset_id,
        file_uuid,
        filename,
        media_type,
        extension,
        ino: payload.ino,
        size: payload.size,
        modified_at: payload.modified_at,
    })
}

fn build_base_result(context: &PhotoIndexTaskContext) -> PhotoIndexResult {
    PhotoIndexResult {
        task_id: Some(context.task_id.clone()),
        file_uuid: Some(context.file_uuid.clone()),
        ino: context.ino,
        size: context.size,
        modified_at: context.modified_at,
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

async fn emit_photo_event(event_tx: &broadcast::Sender<FsEvent>, event: PhotoEvent) {
    let _ = event_tx.send(FsEvent::PhotoUpdate { event });
}

async fn emit_photo_asset_changed(
    event_tx: &broadcast::Sender<FsEvent>,
    asset: &crate::stores::photo_store::PhotoAsset,
    reason: &str,
) {
    emit_photo_event(
        event_tx,
        PhotoEvent::AssetChanged {
            asset_id: asset.id,
            ino: asset.ino,
            file_uuid: asset.file_uuid.clone(),
            virtual_path: asset.virtual_path.clone(),
            media_type: asset.media_type.clone(),
            status: asset.photo_index_status.clone(),
            reason: reason.to_string(),
        },
    )
    .await;
}

fn photo_face_scope_ids(photo_store: &PhotoStore, asset_id: i64) -> (Vec<i64>, Vec<i64>) {
    let faces = photo_store.list_asset_faces(asset_id).unwrap_or_default();
    let mut person_ids = faces
        .iter()
        .filter_map(|face| face.person_id)
        .collect::<Vec<_>>();
    person_ids.sort_unstable();
    person_ids.dedup();

    let mut cluster_ids = faces
        .iter()
        .filter(|face| face.manual_status != "not_a_face" && face.manual_status != "ignored")
        .filter_map(|face| face.effective_cluster_id.or(face.cluster_id))
        .collect::<Vec<_>>();
    cluster_ids.sort_unstable();
    cluster_ids.dedup();
    (person_ids, cluster_ids)
}

async fn emit_photo_people_changed_for_asset(
    photo_store: &PhotoStore,
    event_tx: &broadcast::Sender<FsEvent>,
    asset_id: Option<i64>,
    reason: &str,
) {
    let (person_ids, cluster_ids) = asset_id
        .map(|id| photo_face_scope_ids(photo_store, id))
        .unwrap_or_default();
    emit_photo_event(
        event_tx,
        PhotoEvent::PeopleChanged {
            asset_id,
            person_ids,
            cluster_ids,
            reason: reason.to_string(),
        },
    )
    .await;
}

async fn emit_similarity_changed(
    event_tx: &broadcast::Sender<FsEvent>,
    asset_id: Option<i64>,
    group_id: Option<i64>,
    reason: &str,
) {
    emit_photo_event(
        event_tx,
        PhotoEvent::SimilarityChanged {
            asset_id,
            group_id,
            status: Some("pending".to_string()),
            reason: reason.to_string(),
        },
    )
    .await;
}

async fn refresh_similarity_for_asset(
    photo_store: Arc<PhotoStore>,
    event_tx: &broadcast::Sender<FsEvent>,
    asset_id: i64,
) -> Result<(), String> {
    let photo_store_for_refresh = photo_store.clone();
    let result = tokio::task::spawn_blocking(move || {
        photo_store_for_refresh.refresh_similarity_for_asset_by_id(asset_id)
    })
    .await
    .map_err(|error| error.to_string())?;

    match result {
        Ok(Some(group_id)) => {
            emit_similarity_changed(
                event_tx,
                Some(asset_id),
                Some(group_id),
                "similarity_refreshed",
            )
            .await;
            Ok(())
        }
        Ok(None) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

async fn apply_index_result(
    photo_store: Arc<PhotoStore>,
    storage: &Storage,
    event_tx: &broadcast::Sender<FsEvent>,
    asset_id: i64,
    result: PhotoIndexResult,
) -> Result<(), String> {
    let faces_replaced = result.faces.is_some();
    let apply_store = photo_store.clone();
    let summary =
        tokio::task::spawn_blocking(move || apply_store.apply_index_result(asset_id, result))
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())?;

    // The face crops belong to this stage: the thumbnail endpoint only serves
    // what is already on disk, so nothing else would ever cut them. New faces
    // are new rows: the old crops go first, or a crop of a face that is gone
    // stays on disk, and one whose id came back served the wrong face (PA-63).
    if faces_replaced {
        storage.remove_photo_face_thumbnails(&summary.asset.file_uuid).await;
    }
    generate_face_thumbnails(&photo_store, storage, &summary.asset).await;

    emit_photo_asset_changed(event_tx, &summary.asset, "index_result").await;
    emit_photo_people_changed_for_asset(
        &photo_store,
        event_tx,
        Some(summary.asset.id),
        "index_result",
    )
    .await;
    if let Err(error) = refresh_similarity_for_asset(photo_store, event_tx, summary.asset.id).await
    {
        tracing::error!(
            asset_id = summary.asset.id,
            %error,
            "photo index worker similarity refresh failed"
        );
    }
    Ok(())
}

/// Cut and cache one WebP crop per detected face. Missing crops are written;
/// existing ones are left alone, so re-running a stage is cheap.
async fn generate_face_thumbnails(
    photo_store: &PhotoStore,
    storage: &Storage,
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

    let Some(read_path) = storage.get_read_path(&asset.file_uuid) else {
        return;
    };
    let is_heic = crate::api::photos::is_heic_asset(asset);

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
        if already_cached {
            continue;
        }

        let Some(data) = crate::api::photos::generate_face_thumbnail_data(
            read_path.clone(),
            asset.extension.clone(),
            asset.media_type.clone(),
            face,
        )
        .await
        else {
            continue;
        };

        for path in &crop_paths {
            if let Some(parent) = path.parent() {
                let _ = tokio::fs::create_dir_all(parent).await;
            }
            if tokio::fs::write(path, &data).await.is_ok() && is_heic {
                let marker = crate::common::thumbnail::heic_primary_cache_marker_path(path);
                let _ = tokio::fs::write(marker, b"").await;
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
    /// Every switch defaults to on, as the settings do; no stored config at
    /// all reads the same way.
    pub(crate) fn from_config(config: Option<&Config>) -> Self {
        let on = |read: fn(&Config) -> Option<bool>| config.and_then(read).unwrap_or(true);
        Self {
            face: on(|config| config.photo_face_detection_enabled),
            similarity: on(|config| config.photo_similarity_detection_enabled),
            semantic_search: on(|config| config.photo_semantic_search_enabled),
            video: on(|config| config.photo_video_analysis_enabled),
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

/// What a child's error says when the file itself could not be turned into
/// model input: a still that will not rasterise, a video with no decodable
/// frame. Retried like any failure (it can be a busy ffmpeg), but once the
/// retries are spent it is a fact about the file, and the parent records it
/// as such instead of an error the boot scan would retry on every start.
const INPUT_UNAVAILABLE: &str = "input unavailable: ";

/// The face child's answer when the ai-worker did not look for faces (face
/// detection is off there). Phase 2 leaves the faces on record alone.
const FACES_SKIPPED: &str = "faces skipped: ";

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
    storage: &Storage,
    file_uuid: &str,
    extension: &str,
) -> Result<Vec<u8>, String> {
    let read_path = storage
        .get_read_path(file_uuid)
        .ok_or_else(|| format!("photo file not found: {}", file_uuid))?;
    if thumbnail_required_extension(extension) {
        let _permit = crate::workers::media_jobs::acquire(
            crate::workers::media_jobs::MediaJobClass::Index,
        )
        .await;
        generate_thumbnail_data(&read_path, extension)
            .await
            .ok_or_else(|| format!("failed to generate thumbnail for {}", file_uuid))
    } else {
        // Read whole only when small enough to hold (SR-31).
        let bytes = tokio::task::spawn_blocking(move || crate::common::thumbnail::read_for_decode(&read_path))
            .await
            .map_err(|error| format!("photo read task failed: {error}"))?
            .ok_or_else(|| format!("photo file {file_uuid} is unreadable or too large to analyze"))?;
        downscale_for_analysis(bytes).await
    }
}

/// Longest edge of the image handed to face / CLIP. insightface detects at
/// 640 px and CLIP sees 224 px, so a 12 MP original is pure transfer and
/// decode cost — twice, once per worker process. Above this edge the image
/// is decoded once here, turned upright (the re-encode drops EXIF) and sent
/// as JPEG (efficiency-fixes-2026-09-19.md 段 3).
const PHOTO_ANALYSIS_MAX_EDGE: u32 = 1536;

async fn downscale_for_analysis(bytes: Vec<u8>) -> Result<Vec<u8>, String> {
    // Cheap header-only probe first; small images go through untouched
    // (with their EXIF, which the worker still honours).
    let dimensions = image::ImageReader::new(std::io::Cursor::new(&bytes))
        .with_guessed_format()
        .ok()
        .and_then(|reader| reader.into_dimensions().ok());
    let Some((width, height)) = dimensions else {
        return Ok(bytes);
    };
    if width.max(height) <= PHOTO_ANALYSIS_MAX_EDGE {
        return Ok(bytes);
    }
    tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let decoded = crate::common::thumbnail::decode_image(&bytes).map_err(|error| error.to_string())?;
        let orientation = crate::common::exif_orientation::read_orientation_from_bytes(&bytes)
            .unwrap_or(1);
        let upright = crate::common::exif_orientation::apply_orientation(decoded, orientation);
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

/// A header read (ffprobe), killed if it hangs.
async fn probe(command: Converter) -> Result<std::process::Output, String> {
    command.run(PROBE_LIMIT).await.map_err(|error| format!("ffprobe {error}"))
}

/// Frame extraction: at the media-job gate as index work, with a time limit,
/// the slot held until ffmpeg is gone (PA-254).
async fn extract(command: Converter, limit: Duration) -> Result<std::process::Output, String> {
    command
        .run_media(limit, crate::workers::media_jobs::MediaJobClass::Index)
        .await
        .map_err(|error| format!("ffmpeg {error}"))
}

const PROBE_LIMIT: Duration = Duration::from_secs(60);
/// One seeked frame: well under a second normally.
const FRAME_LIMIT: Duration = Duration::from_secs(120);
/// Every keyframe of the video in one pass: 8.6 s for 31 minutes measured.
const KEYFRAME_PASS_LIMIT: Duration = Duration::from_secs(30 * 60);

async fn video_duration_seconds(path: &Path) -> Result<Option<f64>, String> {
    let mut command = crate::common::ffmpeg::ffprobe(path);
    command.args([
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
    ]);
    let output = probe(command).await?;

    if !output.status.success() {
        return Ok(None);
    }

    let duration = String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse::<f64>()
        .ok();
    Ok(duration)
}

fn video_frame_timestamps(duration_seconds: Option<f64>, max_frames: usize) -> Vec<Option<f64>> {
    let Some(duration) = duration_seconds.filter(|value| *value > 0.0) else {
        return vec![None];
    };
    let count = max_frames.max(1);
    if count == 1 {
        return vec![Some(duration / 2.0)];
    }

    // Keep every requested timestamp strictly before the container duration.
    // Seeking to `duration - 0.001` can still land after the final decodable
    // frame (especially for variable-frame-rate MOV files), in which case
    // ffmpeg exits successfully but writes no image.
    let interval = duration / count as f64;
    (0..count)
        .map(|index| Some(index as f64 * interval))
        .collect()
}

async fn extract_video_frame(
    path: &Path,
    timestamp_seconds: Option<f64>,
) -> Result<Vec<u8>, String> {
    let mut command = crate::common::ffmpeg::ffmpeg();
    command.args(["-hide_banner", "-loglevel", "error"]);
    if let Some(timestamp_seconds) = timestamp_seconds {
        let timestamp = format!("{timestamp_seconds:.3}");
        command.args(["-ss", timestamp.as_str()]);
    }
    command
        .ffmpeg_input(path)
        .args(["-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"]);
    let output = extract(command, FRAME_LIMIT).await?;

    if !output.status.success() || output.stdout.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if stderr.is_empty() {
            return Err("ffmpeg failed to extract video frame".to_string());
        }
        return Err(format!("ffmpeg failed to extract video frame: {stderr}"));
    }

    Ok(output.stdout)
}

async fn extract_video_frames(path: &Path, max_frames: usize) -> Result<Vec<PhotoAnalyzeInput>, String> {
    let duration = video_duration_seconds(path).await?;
    let timestamps = video_frame_timestamps(duration, max_frames);
    let mut frames = Vec::with_capacity(timestamps.len());
    for timestamp in timestamps {
        let bytes = extract_video_frame(path, timestamp).await?;
        let frame_ms = timestamp.map(|value| (value * 1000.0).round() as i64);
        frames.push(PhotoAnalyzeInput { frame_ms, bytes });
    }
    Ok(frames)
}

/// 顔検出タスクの入力を用意する。動画はサンプリングした全フレームが対象。
async fn prepare_face_inputs(
    storage: &Storage,
    context: &PhotoIndexTaskContext,
) -> Result<Vec<PhotoAnalyzeInput>, String> {
    if is_video_media(&context.media_type, &context.filename) {
        let read_path = storage
            .get_read_path(&context.file_uuid)
            .ok_or_else(|| format!("photo file not found: {}", context.file_uuid))?;
        let frames = extract_video_frames(&read_path, photo_video_max_frames()).await?;
        if frames.is_empty() {
            return Err("no decodable frames".to_string());
        }
        Ok(frames)
    } else {
        Ok(vec![PhotoAnalyzeInput {
            frame_ms: None,
            bytes: load_image_bytes_for_analysis(storage, &context.file_uuid, &context.extension)
                .await?,
        }])
    }
}

/// Every keyframe of a video, small, as one ffmpeg pass.
///
/// `-skip_frame nokey` decodes only keyframes, which is where the speed comes
/// from: measured on a 31-minute file, 390 frames in 8.6 s against 46 s for
/// one frame every ten seconds, because that has to decode everything in
/// between. The frames are scaled here rather than shipped at native size —
/// the old single-frame path sent full-resolution PNGs, so 390 scaled JPEGs
/// are *fewer* bytes than the four PNGs they replace.
///
/// The VP9 decoder ignores `-skip_frame` and hands over every frame, so
/// `select=key` keeps only the keyframes whichever decoder ran, and
/// `showinfo` reports each kept frame's own time. Counting keyframes
/// separately and matching the two lists by position went wrong exactly
/// there: 996 decoded frames against 11 keyframes, so the times were spread
/// over the duration and landed seconds off. Passing every frame through
/// also broke the image muxer on a 67-minute webm (non-monotonic dts).
///
/// When the pass fails anyway, the video still gets a vector from frames
/// seeked to at an even interval: fewer moments, but not none.
async fn extract_video_keyframes(
    path: &Path,
    max_fps: f64,
) -> Result<Vec<PhotoAnalyzeInput>, String> {
    match extract_keyframes_in_one_pass(path, max_fps).await {
        Ok(inputs) => Ok(inputs),
        Err(error) => {
            tracing::warn!(
                path = %path.display(),
                %error,
                "keyframe pass failed; falling back to frames at an even interval"
            );
            extract_evenly_spaced_frames(path).await.map_err(|fallback| {
                format!("{error}; the even-interval fallback failed too: {fallback}")
            })
        }
    }
}

/// The scratch kind the keyframe pass wrote to before it moved into a
/// converter workspace (security-review-2026-10-06.md SR-44). Emptied when
/// the worker starts, for what a run before the move left there.
const PHOTO_INDEX_WORK_KIND: &str = "photo-index";

/// The largest keyframe the pass reads back: a JPEG at most
/// `PHOTO_FRAME_EDGE` wide.
const KEYFRAME_MAX_BYTES: u64 = 64 * 1024 * 1024;

/// The most frames one keyframe pass writes: four hours at the default rate
/// of two a second. A video past it is indexed by its first four hours; one
/// that is all keyframes and long no longer fills the disk.
const KEYFRAME_PASS_MAX_FRAMES: usize = 4 * 60 * 60 * 2;

/// The `select` filter of the keyframe pass. It does [`thin_by_rate`]'s
/// work as ffmpeg decodes, keeping a keyframe only when it is at least
/// `1 / max_fps` seconds after the last one kept, so the frames thinning
/// would drop are never written. `max_fps` of zero (or NaN) keeps every
/// keyframe, as thinning does.
///
/// [`thin_by_rate`]: crate::common::video_frames::thin_by_rate
fn keyframe_select_filter(max_fps: f64) -> String {
    if max_fps.is_nan() || max_fps <= 0.0 {
        return "select=key".to_string();
    }
    let gap = 1.0 / max_fps;
    format!("select='key*if(isnan(prev_selected_t),1,gte(t-prev_selected_t,{gap:.6}))'")
}

/// Write the keyframes of `path` worth keeping as JPEGs into `workspace`
/// (ffmpeg's, as the converter user), at most `max_frames`, never enlarged.
/// Returns their names in order and ffmpeg's stderr (where `showinfo`
/// reports their times).
async fn write_keyframes(
    path: &Path,
    workspace: &Arc<Workspace>,
    max_fps: f64,
    max_frames: usize,
) -> Result<(Vec<String>, String), String> {
    // `info`, because that is the level `showinfo` reports at; it comes after
    // the select, so it reports only the frames written.
    let mut command = crate::common::ffmpeg::ffmpeg_in(workspace);
    command
        .args(["-hide_banner", "-nostats", "-nostdin", "-loglevel", "info", "-skip_frame", "nokey"])
        .ffmpeg_input(path)
        .args([
            "-an",
            "-fps_mode", "passthrough",
            "-vf", &format!(
                "{},showinfo,scale='min({PHOTO_FRAME_EDGE},iw)':-2",
                keyframe_select_filter(max_fps)
            ),
            "-frames:v", &max_frames.max(1).to_string(),
            "-q:v", "4",
            // In the workspace, ffmpeg's working directory.
            "f_%06d.jpg",
        ]);
    let output = extract(command, KEYFRAME_PASS_LIMIT).await?;
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    if !output.status.success() {
        return Err(format!("ffmpeg failed to extract keyframes: {}", last_lines(&stderr, 3)));
    }
    let files: Vec<String> = workspace
        .names()
        .map_err(|error| format!("failed to read the frame directory: {error}"))?
        .into_iter()
        .filter(|name| name.starts_with("f_") && name.ends_with(".jpg"))
        .collect();
    Ok((files, stderr))
}

async fn extract_keyframes_in_one_pass(
    path: &Path,
    max_fps: f64,
) -> Result<Vec<PhotoAnalyzeInput>, String> {
    let workspace = Workspace::new().map_err(|error| format!("failed to create a frame directory: {error}"))?;
    let (files, stderr) =
        write_keyframes(path, &workspace, max_fps, KEYFRAME_PASS_MAX_FRAMES).await?;
    if files.is_empty() {
        return Err("no decodable keyframes".to_string());
    }

    let shown = showinfo_times_ms(&stderr);
    let timestamps: Vec<i64> = if shown.len() == files.len() {
        shown
    } else {
        // Should not happen: every frame the muxer wrote passed showinfo.
        // Spreading the times over the duration is wrong by a fraction of a
        // shot, which still points the viewer near the moment; refusing to
        // index would lose the video entirely.
        let duration_ms = video_duration_seconds(path)
            .await
            .ok()
            .flatten()
            .map(|seconds| (seconds * 1000.0).round() as i64)
            .unwrap_or(0);
        tracing::warn!(
            shown = shown.len(),
            extracted = files.len(),
            path = %path.display(),
            "keyframe times did not line up; spreading them over the duration"
        );
        spread_over(files.len(), duration_ms)
    };

    let keep = crate::common::video_frames::thin_by_rate(&timestamps, max_fps);
    let mut inputs = Vec::with_capacity(keep.len());
    for index in keep {
        let bytes = workspace
            .read(&files[index], KEYFRAME_MAX_BYTES)
            .map_err(|error| format!("failed to read a frame: {error}"))?;
        inputs.push(PhotoAnalyzeInput {
            frame_ms: Some(timestamps[index]),
            bytes,
        });
    }
    if inputs.is_empty() {
        return Err("no keyframes survived thinning".to_string());
    }
    Ok(inputs)
}

/// How many frames the even-interval fallback takes at most, and the closest
/// they come together. A seek per frame, so this bounds the cost on a long
/// file (60 seeks into a 67-minute webm) as much as the moments it finds.
const FALLBACK_FRAMES: usize = 60;
const FALLBACK_MIN_INTERVAL_MS: i64 = 2_000;

/// Frames at an even interval, each found by its own seek. Slower per frame
/// than the keyframe pass, but a seek does not go through the muxer that a
/// long stream with broken timestamps trips over.
async fn extract_evenly_spaced_frames(path: &Path) -> Result<Vec<PhotoAnalyzeInput>, String> {
    let duration_ms = video_duration_seconds(path)
        .await?
        .map(|seconds| (seconds * 1000.0).round() as i64)
        .unwrap_or(0);
    let mut inputs = Vec::new();
    let mut last_error = None;
    for frame_ms in even_interval_times_ms(duration_ms) {
        let _permit =
            crate::workers::media_jobs::acquire(crate::workers::media_jobs::MediaJobClass::Index)
                .await;
        match extract_scaled_frame_at(path, frame_ms).await {
            Ok(bytes) => inputs.push(PhotoAnalyzeInput {
                frame_ms: Some(frame_ms),
                bytes,
            }),
            Err(error) => last_error = Some(error),
        }
    }
    if inputs.is_empty() {
        return Err(last_error.unwrap_or_else(|| "no decodable frames".to_string()));
    }
    Ok(inputs)
}

fn even_interval_times_ms(duration_ms: i64) -> Vec<i64> {
    if duration_ms <= 0 {
        return vec![0];
    }
    let interval = (duration_ms / FALLBACK_FRAMES as i64).max(FALLBACK_MIN_INTERVAL_MS);
    (0..FALLBACK_FRAMES as i64)
        .map(|index| index * interval)
        .take_while(|frame_ms| *frame_ms < duration_ms)
        .collect()
}

fn spread_over(count: usize, duration_ms: i64) -> Vec<i64> {
    (0..count)
        .map(|index| {
            if count <= 1 || duration_ms <= 0 {
                0
            } else {
                duration_ms * index as i64 / (count as i64 - 1)
            }
        })
        .collect()
}

/// The `pts_time` of every frame `showinfo` passed, in order, in ms.
fn showinfo_times_ms(stderr: &str) -> Vec<i64> {
    stderr
        .lines()
        .filter(|line| line.contains("Parsed_showinfo") && line.contains(" n:"))
        .filter_map(|line| {
            let rest = &line[line.find("pts_time:")? + "pts_time:".len()..];
            let value = rest.split_whitespace().next()?;
            value.parse::<f64>().ok().map(|seconds| (seconds * 1000.0).round() as i64)
        })
        .collect()
}

fn last_lines(text: &str, count: usize) -> String {
    let lines: Vec<&str> = text.lines().filter(|line| !line.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(count)..].join(" / ")
}

async fn extract_scaled_frame_at(path: &Path, frame_ms: i64) -> Result<Vec<u8>, String> {
    let timestamp = format!("{:.3}", frame_ms as f64 / 1000.0);
    let mut command = crate::common::ffmpeg::ffmpeg();
    command
        .args(["-hide_banner", "-loglevel", "error", "-ss", timestamp.as_str()])
        .ffmpeg_input(path)
        .args([
            "-an",
            "-frames:v", "1",
            "-vf", &format!("scale={PHOTO_FRAME_EDGE}:-2"),
            "-q:v", "4",
            "-f", "image2pipe",
            "-vcodec", "mjpeg",
            "-",
        ]);
    let output = extract(command, FRAME_LIMIT).await?;
    if !output.status.success() || output.stdout.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ffmpeg failed to extract a frame: {}", last_lines(&stderr, 2)));
    }
    Ok(output.stdout)
}

/// Whether the file has a video stream at all, cover art aside. `None` when
/// ffprobe cannot say, which is not the same as "no": the analysis then runs
/// and fails on its own terms.
async fn video_stream_present(path: &Path) -> Option<bool> {
    let mut command = crate::common::ffmpeg::ffprobe(path);
    command.args([
        "-v", "error",
        "-select_streams", "v",
        "-show_entries", "stream=codec_type:stream_disposition=attached_pic",
        "-of", "csv=p=0",
    ]);
    let output = probe(command).await.ok()?;
    if !output.status.success() {
        return None;
    }
    Some(
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .any(|line| line.starts_with("video") && !line.trim_end().ends_with(",1")),
    )
}

/// CLIP タスクの入力。画像そのもの、動画は全キーフレーム。
async fn prepare_clip_inputs(
    storage: &Storage,
    context: &PhotoIndexTaskContext,
) -> Result<Vec<PhotoAnalyzeInput>, String> {
    if is_video_media(&context.media_type, &context.filename) {
        let read_path = storage
            .get_read_path(&context.file_uuid)
            .ok_or_else(|| format!("photo file not found: {}", context.file_uuid))?;
        return extract_video_keyframes(&read_path, photo_video_keyframe_max_fps()).await;
    }
    {
        Ok(vec![PhotoAnalyzeInput {
            frame_ms: None,
            bytes: load_image_bytes_for_analysis(storage, &context.file_uuid, &context.extension)
                .await?,
        }])
    }
}

/// 顔検出の子タスク結果を組み立てる。動画の一部フレームだけが失敗しても
/// 残りのフレームの顔は使う。全フレームが失敗したときだけタスクを失敗させる。
fn face_child_result(
    filename: &str,
    results: Vec<PhotoAnalyzeResponse>,
) -> Result<serde_json::Value, String> {
    if results.is_empty() {
        return Err("no analysis result".to_string());
    }
    let total = results.len();
    if let Some(reason) = results.iter().find_map(|result| result.faces_skipped.clone()) {
        return Err(format!("{FACES_SKIPPED}{reason}"));
    }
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
    Ok(serde_json::json!({ "faces": faces }))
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
) -> Result<serde_json::Value, String> {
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
    if first_embedding.is_none() {
        return Err(if errors.is_empty() {
            "no embedding was produced".to_string()
        } else {
            errors.join("; ")
        });
    }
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
    let frame_embeddings: Vec<serde_json::Value> = if frames.len() > 1 {
        crate::common::video_frames::dedupe_frames(
            frames,
            crate::common::video_frames::FRAME_DEDUPE_COSINE,
        )
        .into_iter()
        .map(|(frame_ms, embedding)| {
            serde_json::json!({ "frame_ms": frame_ms, "embedding": embedding })
        })
        .collect()
    } else {
        Vec::new()
    };

    Ok(serde_json::json!({
        "image_embedding_model": model,
        "image_embedding": first_embedding,
        "perceptual_hash": perceptual_hash,
        "frame_embeddings": frame_embeddings,
    }))
}

/// 1 枚ずつ送った結果と、サービスが途中で落ちたときの境目。
struct IndividualAnalysis {
    /// 送った入力の結果 (入力と同じ順)。
    results: Vec<PhotoAnalyzeResponse>,
    /// この位置から後ろの入力は、サービスが落ちていて送らなかった。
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
    inputs: &[&PhotoAnalyzeInput],
    include_embedding: bool,
    include_faces: bool,
    include_perceptual_hash: bool,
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
        let result = ai_client
            .analyze_image(
                &input.bytes,
                input.frame_ms,
                include_embedding,
                include_faces,
                include_perceptual_hash,
            )
            .await;
        match result {
            Ok(result) => analysis.results.push(result),
            Err(error) => {
                analysis.results.push(PhotoAnalyzeResponse {
                    error: Some(error),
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

/// A child's result with the file it analysed (as its task described it), so
/// phase 2 can tell whether it still describes the parent's file.
fn stamp_analyzed_file(mut result: serde_json::Value, context: &PhotoIndexTaskContext) -> serde_json::Value {
    if let Some(object) = result.as_object_mut() {
        object.insert(
            "analyzed".to_string(),
            serde_json::json!({
                "file_uuid": context.file_uuid,
                "size": context.size,
                "modified_at": context.modified_at,
            }),
        );
    }
    result
}

/// Whether every stamped result analysed the file `context` describes now.
/// Unstamped results (errors, and results from before the stamp) pass.
fn results_describe(results: &[(String, String)], context: &PhotoIndexTaskContext) -> bool {
    let current = serde_json::json!({
        "file_uuid": context.file_uuid,
        "size": context.size,
        "modified_at": context.modified_at,
    });
    results.iter().all(|(_, raw)| {
        serde_json::from_str::<serde_json::Value>(raw)
            .ok()
            .and_then(|value| value.get("analyzed").cloned())
            .is_none_or(|analyzed| analyzed == current)
    })
}

/// Phase 2 of a photo task: fold the children's answers into the asset's
/// index result.
fn combine_child_results(
    context: &PhotoIndexTaskContext,
    results: Vec<(String, String)>,
) -> PhotoIndexResult {
    let mut result = build_base_result(context);
    result.status = Some("ready".to_string());
    let mut errors: Vec<String> = Vec::new();
    let mut unavailable: Vec<String> = Vec::new();
    let mut any_success = false;
    for (kind, raw) in results {
        let value: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
        // A failed or skipped stage leaves what it produces as it was: its
        // field stays unset (PA-24).
        if let Some(error) = value.get("error").and_then(serde_json::Value::as_str) {
            // The marker stays in the text: what the row keeps of it is
            // its class (`stored_failure`, SC-65).
            if error.starts_with(FACES_SKIPPED) {
                unavailable.push(format!("{kind}: {error}"));
            } else if error.starts_with(INPUT_UNAVAILABLE) {
                unavailable.push(format!("{kind}: {error}"));
                // Analysed with today's model, and it has no vector to
                // give: not stale until the model changes.
                if kind == "clip" {
                    result.image_embedding_model = Some(crate::common::photo_embedding::model_id());
                    result.clip_analyzed = Some(true);
                }
            } else {
                errors.push(format!("{kind}: {error}"));
            }
            continue;
        }
        match kind.as_str() {
            "face" => {
                result.faces = Some(
                    value
                        .get("faces")
                        .cloned()
                        .and_then(|faces| serde_json::from_value(faces).ok())
                        .unwrap_or_default(),
                );
                any_success = true;
            }
            "clip" => {
                result.clip_analyzed = Some(true);
                result.image_embedding_model = value
                    .get("image_embedding_model")
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_string);
                result.image_embedding = value
                    .get("image_embedding")
                    .cloned()
                    .and_then(|embedding| serde_json::from_value(embedding).ok());
                result.perceptual_hash = value
                    .get("perceptual_hash")
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_string);
                result.frame_embeddings = value
                    .get("frame_embeddings")
                    .cloned()
                    .and_then(|frames| serde_json::from_value(frames).ok())
                    .unwrap_or_default();
                any_success = true;
            }
            _ => {}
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
    Completed(Result<(), String>),
    SpawnedChildren,
}

/// Phase 1: decide which model queues (face / clip) this asset needs and
/// fan out child tasks. Phase 2 (child results present): combine them into
/// the final index result and apply it.
async fn coordinate_photo_task(
    task_queue: &TaskQueue,
    config_store: &ConfigStore,
    photo_store: Arc<PhotoStore>,
    storage: &Storage,
    event_tx: &broadcast::Sender<FsEvent>,
    task: &Task,
) -> PhotoCoordinationOutcome {
    let context = match resolve_task_context(task) {
        Ok(context) => context,
        Err(error) => return PhotoCoordinationOutcome::Completed(Err(error)),
    };
    let config: Config = match config_store.load() {
        Ok(config) => config.unwrap_or_default(),
        Err(error) => return PhotoCoordinationOutcome::Completed(Err(error.to_string())),
    };

    // Phase 2: all child results are in — combine and apply. Results of an
    // analysis of other content than the task now describes (it was
    // enqueued again meanwhile) are not applied: phase 1 runs again (PA-62).
    let results = task_queue.child_results(&task.id).unwrap_or_default();
    if !results.is_empty() && results_describe(&results, &context) {
        let result = combine_child_results(&context, results);
        let applied =
            apply_index_result(photo_store, storage, event_tx, context.asset_id, result).await;
        return PhotoCoordinationOutcome::Completed(applied);
    }

    // Phase 1: the existing eligibility rules decide what to spawn.
    let apply_skip = |reason: String| async {
        let result = build_skipped_result(&context, reason);
        apply_index_result(
            photo_store.clone(),
            storage,
            event_tx,
            context.asset_id,
            result,
        )
        .await
    };

    if !config.ai_processing_enabled.unwrap_or(true) {
        return PhotoCoordinationOutcome::Completed(
            apply_skip("AI processing is disabled".to_string()).await,
        );
    }
    if !config.photo_explorer_enabled.unwrap_or(true) {
        return PhotoCoordinationOutcome::Completed(
            apply_skip("Photo Explorer is disabled".to_string()).await,
        );
    }

    let is_image = is_image_media(&context.media_type, &context.filename);
    let is_video = is_video_media(&context.media_type, &context.filename);
    let work = photo_index_work(is_image, is_video, PhotoIndexSwitches::from_config(Some(&config)));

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
        if let Some(path) = storage.get_read_path(&context.file_uuid) {
            if video_stream_present(&path).await == Some(false) {
                return PhotoCoordinationOutcome::Completed(
                    apply_skip("no video stream".to_string()).await,
                );
            }
        }
    }

    let mut children: Vec<(String, Task)> = Vec::new();
    let spawn = |model: &str| {
        (
            format!("tasks:{model}"),
            Task {
                id: format!("{}-{}", task.id, model),
                task_type: model.to_string(),
                payload: task.payload.clone(),
            },
        )
    };
    if work.face {
        children.push(spawn("face"));
    }
    if work.clip {
        children.push(spawn("clip"));
    }
    if children.is_empty() {
        return PhotoCoordinationOutcome::Completed(
            apply_skip("no Photo Explorer analysis features are enabled".to_string()).await,
        );
    }
    match task_queue.spawn_children(&task.id, &children) {
        Ok(()) => PhotoCoordinationOutcome::SpawnedChildren,
        Err(error) => PhotoCoordinationOutcome::Completed(Err(format!(
            "failed to spawn photo child tasks: {error}"
        ))),
    }
}

/// Pause between items while an interactive chat turn holds the GPU
/// priority claim, publishing a yield marker so the chat UI knows the GPU
/// is free even though this worker still holds its queue slot.
async fn pause_photo_for_chat_priority(
    task_queue: &TaskQueue,
    group: &str,
    worker_id: &str,
    ai_client: &PhotoIndexAiClient,
) {
    if !task_queue.group_priority_active(group).unwrap_or(false) {
        return;
    }
    tracing::info!("photo worker pausing: AI chat holds GPU priority");
    ai_client.unload().await;
    let yield_group = format!("yield:{group}");
    let _ = task_queue.acquire_slot(&yield_group, worker_id, u64::MAX, 120);
    loop {
        sleep(Duration::from_secs(2)).await;
        let _ = task_queue.acquire_slot(&yield_group, worker_id, u64::MAX, 120);
        if !task_queue.group_priority_active(group).unwrap_or(false) {
            let _ = task_queue.release_slot(&yield_group, worker_id);
            tracing::info!("photo worker resuming: GPU priority released");
            return;
        }
    }
}

/// Evict every OTHER endpoint sharing the chosen endpoint's group before a
/// batch starts: a group is one physical resource, so whatever another
/// service left resident there must go first.
async fn unload_group_neighbors(
    http: &Client,
    endpoints: &[AiEndpoint],
    chosen: &AiEndpoint,
    token: &Option<String>,
) {
    for endpoint in endpoints {
        if endpoint.group != chosen.group || endpoint.url == chosen.url {
            continue;
        }
        if endpoint.service == "openai" {
            // No unload API on an OpenAI-compatible server, and the ai-worker
            // unload call below must not be sent to a third party.
            continue;
        }
        if endpoint.service == "ollama" {
            // Ask Ollama which models are resident and evict them all.
            if let Ok(response) = http
                .get(format!("{}/api/ps", endpoint.url))
                .timeout(Duration::from_secs(10))
                .send()
                .await
            {
                if let Ok(payload) = crate::common::http::read_json_capped(
                    response,
                    crate::common::http::AI_RESPONSE_MAX_BYTES,
                )
                .await
                {
                    let models: Vec<String> = payload
                        .get("models")
                        .and_then(serde_json::Value::as_array)
                        .map(|models| {
                            models
                                .iter()
                                .filter_map(|model| {
                                    model.get("name").and_then(serde_json::Value::as_str)
                                })
                                .map(str::to_string)
                                .collect()
                        })
                        .unwrap_or_default();
                    for model in models {
                        let _ = http
                            .post(format!("{}/api/chat", endpoint.url))
                            .json(&serde_json::json!({
                                "model": model, "messages": [], "keep_alive": 0, "stream": false,
                            }))
                            .timeout(Duration::from_secs(60))
                            .send()
                            .await;
                    }
                }
            }
        } else {
            let mut request = http
                .post(format!("{}/api/ai/unload", endpoint.url))
                .timeout(Duration::from_secs(60));
            if let Some(token) = token {
                request = request.header("X-Internal-Token", token);
            }
            let _ = request.send().await;
        }
    }
}

/// 到達不能になったサービス待ちでタスクを返すときの再クレーム遅延。
const UNREACHABLE_RELEASE_DELAY_SECONDS: u64 = 60;

/// サービスプロセスが応答するかだけを確認する。HTTP ステータスは問わず、
/// トランスポートエラー (接続拒否/タイムアウト等) のみ false。
async fn photo_service_reachable(
    http: &reqwest::Client,
    token: &Option<String>,
    base_url: &str,
) -> bool {
    let url = format!("{}/api/ai/status", base_url.trim_end_matches('/'));
    let mut request = http.get(url).timeout(Duration::from_secs(5));
    if let Some(token) = token {
        request = request.header("X-Internal-Token", token);
    }
    request.send().await.is_ok()
}

/// タスクを attempt 消費なしでキューへ返す。サービスが到達不能な間は
/// 失敗扱いにせず、仕事をそのまま保存して復帰を待つ。
/// 渡してよいのは、一度も送っていないタスクだけ。送ったリクエストの直後に
/// サービスが落ちたタスクを渡すと、その入力が落とし続けても数えられない
/// (SE-56)。
fn release_photo_tasks(task_queue: &TaskQueue, tasks: &[Task], reason: &str) {
    for task in tasks {
        if let Err(error) = task_queue.release(&task.id, UNREACHABLE_RELEASE_DELAY_SECONDS) {
            tracing::error!(task_id = task.id, %error, "photo index worker failed to release a task");
        }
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
    /// この位置から後ろの入力は送らなかった (サービスが落ちていた)。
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
    model_queue: &str,
    prepared: &[PreparedPhotoTask],
    batch_input_supported: &mut bool,
    recovery_wait: Duration,
) -> PhotoAnalysisRound {
    let (include_embedding, include_faces, include_perceptual_hash) = match model_queue {
        "face" => (false, true, false),
        _ => (true, false, true),
    };
    let inputs: Vec<&PhotoAnalyzeInput> = prepared
        .iter()
        .flat_map(|prepared_task| prepared_task.inputs.iter())
        .collect();
    // 1 枚しかないならバッチ形式を使う理由がない。
    if *batch_input_supported && inputs.len() > 1 {
        match ai_client
            .analyze_images(&inputs, include_embedding, include_faces, include_perceptual_hash)
            .await
        {
            Ok(results) => {
                return PhotoAnalysisRound {
                    results,
                    unsent_from: None,
                    lost_at: None,
                };
            }
            Err(PhotoBatchError::Unsupported(detail)) => {
                *batch_input_supported = false;
                tracing::info!(
                    queue = model_queue,
                    detail,
                    "photo endpoint does not accept batched images; \
                     falling back to one image per request"
                );
            }
            Err(PhotoBatchError::Failed(detail)) => {
                tracing::warn!(
                    queue = model_queue,
                    images = inputs.len(),
                    detail,
                    "photo batch failed; retrying the images individually"
                );
                wait_for_photo_service(ai_client, recovery_wait).await;
            }
        }
    }
    let analysis = analyze_inputs_individually(
        ai_client,
        &inputs,
        include_embedding,
        include_faces,
        include_perceptual_hash,
    )
    .await;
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
    task_queue: &TaskQueue,
    model_queue: &str,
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
                task_queue,
                &batch[prepared_task.batch_index..],
                &format!("{model_queue} service was unreachable before the task was sent"),
            );
            return true;
        }
        let outcome = if lost {
            Err(task_results
                .iter()
                .rev()
                .find_map(|result| result.error.clone())
                .unwrap_or_else(|| format!("{model_queue} service stopped answering")))
        } else {
            match model_queue {
                "face" => face_child_result(&prepared_task.context.filename, task_results),
                _ => clip_child_result(&prepared_task.inputs, task_results),
            }
        };
        match outcome {
            Ok(result) => {
                let result = stamp_analyzed_file(result, &prepared_task.context);
                if let Err(error) =
                    task_queue.complete_child(&prepared_task.task_id, &result.to_string())
                {
                    tracing::error!(
                        queue = model_queue,
                        task_id = prepared_task.task_id,
                        %error,
                        "photo index worker failed to report a result"
                    );
                }
            }
            Err(error) => {
                tracing::error!(
                    queue = model_queue,
                    filename = prepared_task.context.filename,
                    %error,
                    "photo analysis failed"
                );
                // Retries with backoff; the terminal failure becomes an
                // error result so the parent still finalizes. The attempt
                // stays counted even when the service is gone now: this
                // task's own request is what it stopped answering after.
                let _ = task_queue.fail(&prepared_task.task_id, &error, true);
                // 落とした 1 枚の後ろは、まだ何も送っていない。リトライを
                // 消費せずキューへ返して復帰を待つ。境目は round が持つ
                // lost_at と unsent_from だけで決める。ここで改めて到達を
                // 確かめると、前にある別の失敗タスクの後ろで、落とした 1 枚
                // 自身が数えられずに返される (SE-56)。
                if lost {
                    release_photo_tasks(
                        task_queue,
                        &batch[prepared_task.batch_index + 1..],
                        &format!("{model_queue} service became unreachable"),
                    );
                    return true;
                }
            }
        }
    }
    false
}

pub async fn start_photo_index_worker(
    task_queue: Arc<TaskQueue>,
    config_store: Arc<ConfigStore>,
    photo_store: Arc<PhotoStore>,
    storage: Storage,
    conversion_manager: Arc<crate::workers::ffmpeg_worker::ConversionManager>,
    event_tx: broadcast::Sender<FsEvent>,
) {
    // 最後の砦のフォールバック用クライアント。実処理はタスクごとに選ばれた
    // エンドポイント (face/clip) のクライアントを使う。
    let ai_client = match PhotoIndexAiClient::new(
        crate::common::config::default_service_url("face").unwrap_or_default(),
        internal_api_token(),
    ) {
        Ok(client) => client,
        Err(error) => {
            tracing::error!(%error, "photo index worker failed to initialize the AI client");
            return;
        }
    };
    let queue_name = photo_index_queue_name();
    let mut last_busy_end: Option<std::time::Instant> = None;
    // Stable across restarts so a new incarnation reclaims its
    // predecessor's tasks and slots immediately.
    let worker_id = "photo-index-worker".to_string();
    // Frames a previous run was stopped in the middle of.
    crate::common::scratch::clear_work_dir(PHOTO_INDEX_WORK_KIND);
    if let Err(error) = task_queue.reset_worker(&worker_id) {
        tracing::error!(%error, "photo index worker startup reset failed");
    }
    // Long enough for multi-frame video analysis; expires automatically if
    // this process dies so the task is redelivered.
    const TASK_LEASE_SECONDS: u64 = 1800;

    tracing::info!(queue = queue_name, "photo index worker started, coordinating into the face/clip queues");

    loop {
        let config = config_store.load().ok().flatten().unwrap_or_default();
        if let Some(_reason) = index_block_reason(&config, &conversion_manager, &mut last_busy_end)
        {
            sleep(Duration::from_secs(2)).await;
            continue;
        }
        let batch_limit = config.ai_index_batch_size.unwrap_or(128).max(1) as usize;
        let all_endpoints = resolve_ai_endpoints(config.ai_endpoints.as_deref());
        let mut progressed = false;

        // Coordinator / finalize pass: fan assets out into the face / clip
        // queues, or apply the combined result once both models reported.
        // One transaction for the whole batch instead of one claim per task.
        let coordinator_batch = match task_queue.claim_many(
            &queue_name,
            &worker_id,
            TASK_LEASE_SECONDS,
            batch_limit,
        ) {
            Ok(batch) => batch,
            Err(error) => {
                tracing::error!(queue = queue_name, %error, "photo index worker queue error");
                Vec::new()
            }
        };
        for task in coordinator_batch {
            progressed = true;
            if task.task_type != "photo_index" {
                let _ = task_queue.fail(&task.id, "unsupported task type", false);
                continue;
            }
            match coordinate_photo_task(
                &task_queue,
                &config_store,
                photo_store.clone(),
                &storage,
                &event_tx,
                &task,
            )
            .await
            {
                PhotoCoordinationOutcome::Completed(Ok(())) => {
                    if let Err(error) = task_queue.complete(&task.id) {
                        tracing::error!(task_id = task.id, %error, "photo index worker failed to ack a task");
                    }
                }
                PhotoCoordinationOutcome::Completed(Err(error)) => {
                    // The asset/file being gone is a legitimate outcome
                    // (deleted while queued) — complete instead of parking a
                    // failed task.
                    if error.contains("photo asset not found")
                        || error.contains("photo file not found")
                    {
                        let _ = task_queue.complete(&task.id);
                        continue;
                    }
                    tracing::error!(task_id = task.id, %error, "photo index worker failed for a task");
                    // Transient failures (e.g. "database is locked" while the
                    // photo scan holds a write lock) must not park the task on
                    // the first hit: requeue with backoff until the queue's
                    // attempt limit parks it for inspection.
                    let _ = task_queue.fail(&task.id, &error, true);
                }
                PhotoCoordinationOutcome::SpawnedChildren => {}
            }
        }

        // Model queues: one model at a time, with that queue's own slot.
        for model_queue in ["face", "clip"] {
            let queue_key = format!("tasks:{model_queue}");
            let batch: Vec<Task> = match task_queue.claim_many(
                &queue_key,
                &worker_id,
                TASK_LEASE_SECONDS,
                batch_limit,
            ) {
                Ok(batch) => batch,
                Err(error) => {
                    tracing::error!(queue = %queue_key, %error, "photo index worker queue error");
                    Vec::new()
                }
            };
            if batch.is_empty() {
                continue;
            }
            progressed = true;
            tracing::info!(claimed = batch.len(), queue = model_queue, "photo index worker claimed tasks");

            // Pick an endpoint for this service whose resource group is
            // free; a group is one physical resource (concurrency 1).
            let service_endpoints = {
                let list = endpoints_for_service(&all_endpoints, model_queue);
                if list.is_empty() {
                    vec![AiEndpoint::new(
                        model_queue,
                        &crate::common::config::default_service_url(model_queue)
                            .unwrap_or_default(),
                        crate::common::config::DEFAULT_AI_ENDPOINT_GROUP,
                    )]
                } else {
                    list
                }
            };
            // 到達可能なエンドポイントだけ残す。全滅ならタスクを消費せず
            // キューへ返してサービス復帰を待つ。
            let service_endpoints = {
                let mut reachable = Vec::new();
                for endpoint in &service_endpoints {
                    if photo_service_reachable(
                        &ai_client.client,
                        &ai_client.internal_token,
                        &endpoint.url,
                    )
                    .await
                    {
                        reachable.push(endpoint.clone());
                    }
                }
                reachable
            };
            if service_endpoints.is_empty() {
                release_photo_tasks(
                    &task_queue,
                    &batch,
                    &format!("no reachable {model_queue} endpoint"),
                );
                continue;
            }
            let mut waited = 0u64;
            let chosen = loop {
                let mut chosen = None;
                for endpoint in &service_endpoints {
                    match task_queue.acquire_slot(
                        &endpoint.group,
                        &worker_id,
                        1,
                        TASK_LEASE_SECONDS,
                    ) {
                        Ok(Some(_)) => {
                            chosen = Some(endpoint.clone());
                            break;
                        }
                        Ok(None) => {}
                        Err(error) => {
                            tracing::warn!(%error, "photo index worker slot error");
                        }
                    }
                }
                if let Some(chosen) = chosen {
                    break chosen;
                }
                sleep(Duration::from_secs(2)).await;
                waited += 2;
                if waited.is_multiple_of(60) {
                    let ids: Vec<String> = batch.iter().map(|task| task.id.clone()).collect();
                    let _ = task_queue.heartbeat(&ids, &worker_id, TASK_LEASE_SECONDS);
                }
            };
            let slot_group = Some(chosen.group.clone());
            let task_ai_client = PhotoIndexAiClient::new(chosen.url.clone(), internal_api_token())
                .unwrap_or_else(|_| ai_client.clone());
            // Whatever another service left on this resource must go first;
            // then warm our own model.
            unload_group_neighbors(
                &task_ai_client.client,
                &all_endpoints,
                &chosen,
                &task_ai_client.internal_token,
            )
            .await;
            task_ai_client.load().await;

            // 画像をまとめて送る。チャット優先の譲渡とリース延長はバッチ境界
            // で行う (1 バッチは最大 PHOTO_ANALYZE_BATCH_SIZE 枚)。
            // このエンドポイントが images[] を解すか。古い ai-worker なら
            // 最初のバッチで判明し、以降はこの実行中ずっと 1 枚ずつ送る。
            let mut batch_input_supported = true;
            let mut next_task = 0usize;
            'batches: while next_task < batch.len() {
                if let Some(group) = slot_group.as_deref() {
                    pause_photo_for_chat_priority(&task_queue, group, &worker_id, &task_ai_client)
                        .await;
                    let _ =
                        task_queue.acquire_slot(group, &worker_id, u64::MAX, TASK_LEASE_SECONDS);
                }
                // 1 リクエストが最長 PHOTO_ANALYSIS_BATCH_TIMEOUT_MAX_SECS かかる
                // ので、リースはバッチごとに必ず延長する。
                let ids: Vec<String> = batch.iter().map(|task| task.id.clone()).collect();
                let _ = task_queue.heartbeat(&ids, &worker_id, TASK_LEASE_SECONDS);

                // 入力 (画像バイト列 / 動画フレーム) を用意してバッチに詰める。
                let mut prepared: Vec<PreparedPhotoTask> = Vec::new();
                let mut image_count = 0usize;
                let mut byte_count = 0usize;
                while next_task < batch.len()
                    && !photo_batch_is_full(prepared.len(), image_count, byte_count)
                {
                    let batch_index = next_task;
                    let task = &batch[batch_index];
                    next_task += 1;
                    let context = match resolve_task_context(task) {
                        Ok(context) => context,
                        Err(error) => {
                            let _ = task_queue.fail(&task.id, &error, false);
                            continue;
                        }
                    };
                    let inputs = match model_queue {
                        "face" => prepare_face_inputs(&storage, &context).await,
                        _ => prepare_clip_inputs(&storage, &context).await,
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
                                task_id: task.id.clone(),
                                context,
                                inputs,
                            });
                        }
                        Err(error) => {
                            tracing::error!(
                                queue = model_queue,
                                filename = context.filename,
                                %error,
                                "photo input preparation failed"
                            );
                            let _ = task_queue.fail(
                                &task.id,
                                &format!("{INPUT_UNAVAILABLE}{error}"),
                                true,
                            );
                        }
                    }
                }
                if prepared.is_empty() {
                    continue;
                }

                let round = analyze_prepared_photo_tasks(
                    &task_ai_client,
                    model_queue,
                    &prepared,
                    &mut batch_input_supported,
                    PHOTO_SERVICE_RECOVERY_WAIT,
                )
                .await;
                let released = settle_photo_results(
                    &task_queue,
                    model_queue,
                    &batch,
                    prepared,
                    round,
                )
                .await;
                if released {
                    break 'batches;
                }
            }

            // Free the model before releasing the resource to other queues.
            task_ai_client.unload().await;
            crate::common::mem::trim_heap_throttled();
            if let Some(group) = slot_group.as_deref() {
                let _ = task_queue.release_slot(group, &worker_id);
            }
        }

        if !progressed {
            // Woken early by any enqueue; the timeout only re-checks the
            // config gate and expired leases.
            task_queue.wait_for_work(Duration::from_secs(5)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        analysis_timeout, clip_child_result, combine_child_results, even_interval_times_ms,
        face_child_result, photo_batch_is_full, photo_index_work, photo_index_work_for_media_type,
        showinfo_times_ms, PhotoAnalyzeInput, PhotoIndexSwitches, PhotoIndexTaskContext,
        PhotoIndexWork, FACES_SKIPPED, INPUT_UNAVAILABLE,
        thumbnail_required_extension, video_frame_timestamps, PhotoAnalyzeResponse,
        PHOTO_ANALYSIS_BATCH_TIMEOUT_MAX_SECS, PHOTO_ANALYSIS_TIMEOUT_SECS,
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
        let response = reqwest::Client::new().get(format!("http://127.0.0.1:{port}/")).send().await.unwrap();
        let error = super::read_analysis::<PhotoAnalyzeResponse>(response).await.unwrap_err();
        assert!(error.contains("larger than"), "{error}");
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
            task_id: "photo_index:u".to_string(),
            asset_id: 1,
            file_uuid: "u".to_string(),
            filename: "a.svg".to_string(),
            media_type: "image".to_string(),
            extension: "svg".to_string(),
            ino: None,
            size: None,
            modified_at: None,
        }
    }

    fn failed(kind: &str, message: &str) -> (String, String) {
        (kind.to_string(), serde_json::json!({ "error": message }).to_string())
    }

    /// PA-62: a child's result names the file it analysed; phase 2 only
    /// takes results that still describe the task's file.
    #[test]
    fn results_of_other_content_are_not_applied() {
        let old = context();
        let stamped = super::stamp_analyzed_file(serde_json::json!({ "faces": [] }), &old);
        let results = vec![("face".to_string(), stamped.to_string())];
        assert!(super::results_describe(&results, &old));
        let mut changed = context();
        changed.size = Some(4096);
        assert!(!super::results_describe(&results, &changed));
        assert!(super::results_describe(&[failed("clip", "worker returned 500")], &changed));
    }

    /// PA-24: a face child that did not look (detection off on the worker)
    /// or failed leaves `faces` unset, so the faces on record stay; a clip
    /// child that worked still counts.
    #[test]
    fn a_stage_that_did_not_run_leaves_its_part_unset() {
        let clip_ok = (
            "clip".to_string(),
            serde_json::json!({ "image_embedding_model": "m", "image_embedding": [0.5], "perceptual_hash": "phash64:0" }).to_string(),
        );
        for face in [
            failed("face", &format!("{FACES_SKIPPED}face detection is disabled")),
            failed("face", "worker returned 500"),
        ] {
            let result = combine_child_results(&context(), vec![face, clip_ok.clone()]);
            assert_eq!(result.status.as_deref(), Some("ready"));
            assert!(result.faces.is_none());
            assert_eq!(result.clip_analyzed, Some(true));
        }
        let result = combine_child_results(
            &context(),
            vec![failed("face", &format!("{FACES_SKIPPED}face detection is disabled"))],
        );
        assert_eq!(result.status.as_deref(), Some("skipped"));
        assert!(result.faces.is_none());
        assert!(!result.clip_ran());

        let skipped = face_child_result(
            "a.jpg",
            vec![PhotoAnalyzeResponse {
                image_embedding_model: None,
                image_embedding: None,
                perceptual_hash: None,
                faces: Vec::new(),
                faces_skipped: Some("face detection is disabled".to_string()),
                error: None,
            }],
        );
        assert!(skipped.unwrap_err().starts_with(FACES_SKIPPED));
    }

    /// A file nothing can be read out of is skipped, which the boot scan
    /// leaves alone, rather than an error it retries on every start.
    #[test]
    fn a_file_no_child_could_read_is_skipped_not_failed() {
        let result = combine_child_results(
            &context(),
            vec![
                failed("face", &format!("{INPUT_UNAVAILABLE}failed to generate thumbnail")),
                failed("clip", &format!("{INPUT_UNAVAILABLE}failed to generate thumbnail")),
            ],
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
                ("face".to_string(), serde_json::json!({ "faces": [] }).to_string()),
                failed("clip", &format!("{INPUT_UNAVAILABLE}no decodable keyframes")),
            ],
        );
        assert_eq!(result.status.as_deref(), Some("ready"));
        assert_eq!(
            result.image_embedding_model,
            Some(crate::common::photo_embedding::model_id())
        );
        assert!(result.image_embedding.is_none());
    }

    /// A failure of the model itself is still an error, retried later.
    #[test]
    fn an_analysis_failure_stays_an_error() {
        let result = combine_child_results(&context(), vec![failed("clip", "worker returned 500")]);
        assert_eq!(result.status.as_deref(), Some("error"));
        assert!(result.image_embedding_model.is_none());
    }

    /// The time of each kept frame comes from the decoder, not from matching
    /// a separate keyframe list by position.
    #[test]
    fn showinfo_times_are_read_in_order() {
        let stderr = "\
[Parsed_showinfo_1 @ 0x5d] config in time_base: 1/1000, frame_rate: 30/1
[Parsed_showinfo_1 @ 0x5d] n:   0 pts:      0 pts_time:0       duration:     33 key:1
[Parsed_showinfo_1 @ 0x5d] n:   1 pts:    334 pts_time:0.334   duration:     33 key:1
[opus @ 0x58] Error parsing Opus packet header.
[Parsed_showinfo_1 @ 0x5d] n:   2 pts:   9843 pts_time:9.843   duration:     33 key:1
";
        assert_eq!(showinfo_times_ms(stderr), vec![0, 334, 9843]);
    }

    /// An all-keyframe video (four seconds at 25 frames a second, 100
    /// keyframes): ffmpeg writes only the frames thinning would keep, at most
    /// the cap, never enlarged, and the times it reports line up with them
    /// (security-review-2026-10-06.md SR-32).
    #[tokio::test]
    async fn the_keyframe_pass_writes_only_what_it_keeps() {
        use super::{keyframe_select_filter, write_keyframes, KEYFRAME_MAX_BYTES};
        use crate::common::converter::Workspace;
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "keyframe-test").unwrap();
        let video = dir.path().join("intra.mp4");
        let made = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=32x24:rate=25:duration=4"])
            .args(["-c:v", "mpeg4", "-g", "1"])
            .arg(&video)
            .status()
            .unwrap();
        assert!(made.success());

        let thinned = Workspace::new().unwrap();
        let (files, stderr) = write_keyframes(&video, &thinned, 2.0, 1000).await.unwrap();
        assert_eq!(files.len(), 8, "two a second over four seconds, not 100");
        // Frames come every 40 ms, so each kept one is the first at least
        // 500 ms after the last: 0, 520, 1040, ...
        let times = showinfo_times_ms(&stderr);
        assert_eq!(times.len(), 8);
        assert!(times.windows(2).all(|pair| (500..540).contains(&(pair[1] - pair[0]))), "{times:?}");
        assert_eq!(crate::common::video_frames::thin_by_rate(&times, 2.0).len(), 8, "thinning keeps them all");
        let frame = image::load_from_memory(&thinned.read(&files[0], KEYFRAME_MAX_BYTES).unwrap()).unwrap();
        assert_eq!((frame.width(), frame.height()), (32, 24), "a small frame is not enlarged");
        let workspace = thinned.path().to_path_buf();
        drop(thinned);
        assert!(!workspace.exists(), "the frames go with the workspace");

        let capped = Workspace::new().unwrap();
        let (files, _) = write_keyframes(&video, &capped, 0.0, 3).await.unwrap();
        assert_eq!(files.len(), 3, "the cap holds when thinning is off");

        assert_eq!(keyframe_select_filter(0.0), "select=key");
        assert_eq!(keyframe_select_filter(f64::NAN), "select=key");
        assert!(keyframe_select_filter(4.0).contains("gte(t-prev_selected_t,0.250000)"));
    }

    #[test]
    fn the_fallback_spreads_a_bounded_number_of_frames() {
        let long = even_interval_times_ms(67 * 60 * 1000);
        assert_eq!(long.len(), 60);
        assert!(long.windows(2).all(|pair| pair[1] > pair[0]));
        let short = even_interval_times_ms(9_000);
        assert_eq!(short, vec![0, 2000, 4000, 6000, 8000], "no closer than 2 s");
        assert_eq!(even_interval_times_ms(0), vec![0]);
    }

    #[test]
    fn thumbnail_required_extension_matches_expected_formats() {
        assert!(thumbnail_required_extension("heic"));
        assert!(thumbnail_required_extension(".tga"));
        assert!(thumbnail_required_extension("jxr"));
        assert!(thumbnail_required_extension("svg"));
        assert!(!thumbnail_required_extension("jpg"));
    }

    #[test]
    fn video_frame_timestamps_return_single_frame_without_duration() {
        let timestamps = video_frame_timestamps(None, 3);
        assert_eq!(timestamps, vec![None]);
    }

    #[test]
    fn video_frame_timestamps_spread_evenly_for_known_duration() {
        let timestamps = video_frame_timestamps(Some(10.0), 3);
        assert_eq!(timestamps.len(), 3);
        assert!((timestamps[0].unwrap() - 0.0).abs() < 1e-9);
        assert!((timestamps[1].unwrap() - (10.0 / 3.0)).abs() < 1e-6);
        assert!((timestamps[2].unwrap() - (20.0 / 3.0)).abs() < 1e-6);
        assert!(timestamps
            .iter()
            .flatten()
            .all(|timestamp| *timestamp < 10.0));
    }

    #[test]
    fn video_frame_timestamps_use_midpoint_for_single_frame() {
        assert_eq!(video_frame_timestamps(Some(10.0), 1), vec![Some(5.0)]);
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

    #[test]
    fn analysis_timeout_keeps_the_single_image_budget_and_caps_batches() {
        assert_eq!(analysis_timeout(1).as_secs(), PHOTO_ANALYSIS_TIMEOUT_SECS);
        assert!(analysis_timeout(PHOTO_ANALYZE_BATCH_SIZE).as_secs() > PHOTO_ANALYSIS_TIMEOUT_SECS);
        assert_eq!(
            analysis_timeout(10_000).as_secs(),
            PHOTO_ANALYSIS_BATCH_TIMEOUT_MAX_SECS
        );
    }

    #[test]
    fn face_child_result_keeps_frames_that_succeeded() {
        let result = face_child_result("clip.mp4", vec![analyze_ok("a"), analyze_err("boom")])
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
            .expect("first item is fine");
        assert_eq!(
            ok.get("perceptual_hash").and_then(|value| value.as_str()),
            Some("phash64:00")
        );
    }

    #[test]
    fn a_still_gets_no_per_frame_rows() {
        let ok = clip_child_result(&[frame_input(0)], vec![analyze_ok("phash64:00")]).unwrap();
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
        let ok = clip_child_result(&inputs, results).unwrap();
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
        let ok = clip_child_result(&inputs, results).unwrap();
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

    #[tokio::test]
    async fn large_images_are_sent_as_a_bounded_jpeg() {
        let bytes = png_bytes(4000, 3000);
        let out = downscale_for_analysis(bytes.clone()).await.unwrap();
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
        assert_eq!(downscale_for_analysis(small.clone()).await.unwrap(), small);
        let junk = b"not an image at all".to_vec();
        assert_eq!(downscale_for_analysis(junk.clone()).await.unwrap(), junk);
    }
}

/// SE-56: an input that kills the AI service must reach its parent as an
/// error result within `DEFAULT_MAX_ATTEMPTS` deliveries, and the other
/// inputs of the same claim must not pay for it.
#[cfg(test)]
mod photo_service_loss_tests {
    use super::*;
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
    }

    impl FakeService {
        async fn start(down_for: Duration) -> Self {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let down_until = Arc::new(Mutex::new(Instant::now()));
            let sent = Arc::new(Mutex::new(Vec::new()));
            let attempts = Arc::new(Mutex::new(Vec::new()));
            let (state, log, attempted) = (down_until.clone(), sent.clone(), attempts.clone());
            tokio::spawn(async move {
                while let Ok((mut stream, _)) = listener.accept().await {
                    let (state, log, attempted) = (state.clone(), log.clone(), attempted.clone());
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
                            let _ = stream.write_all(reply("{}").as_bytes()).await;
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
                        let batched = String::from_utf8_lossy(body).contains("\"batch\":true");
                        let text = if batched {
                            let count = String::from_utf8_lossy(body).matches("name=\"images\"").count();
                            let results = vec!["{\"faces\":[]}"; count].join(",");
                            format!("{{\"results\":[{results}]}}")
                        } else {
                            "{\"faces\":[]}".to_string()
                        };
                        log.lock().unwrap().push(if batched { "batch" } else { "single" }.to_string());
                        let _ = stream.write_all(reply(&text).as_bytes()).await;
                    });
                }
            });
            Self { url: format!("http://127.0.0.1:{port}"), down_until, sent, attempts }
        }

        fn is_up(&self) -> bool {
            Instant::now() >= *self.down_until.lock().unwrap()
        }
    }

    /// Long enough for the fake's 700 ms outage, short enough for the test
    /// that waits it out in vain.
    const RECOVERY_WAIT: Duration = Duration::from_secs(3);

    fn child(id: &str, bytes: &[u8]) -> Task {
        Task {
            id: format!("{id}:face"),
            task_type: "face".to_string(),
            payload: serde_json::json!({ "bytes": String::from_utf8_lossy(bytes) }),
        }
    }

    /// One pass of the model-queue loop for the `face` queue, after the
    /// claim and up to the settling of the results.
    async fn one_pass(queue: &TaskQueue, client: &PhotoIndexAiClient) -> usize {
        let batch = queue.claim_many("tasks:face", "w", 60, 128).unwrap();
        let prepared: Vec<PreparedPhotoTask> = batch
            .iter()
            .enumerate()
            .map(|(index, task)| PreparedPhotoTask {
                batch_index: index,
                task_id: task.id.clone(),
                context: PhotoIndexTaskContext {
                    task_id: task.id.clone(),
                    asset_id: index as i64,
                    file_uuid: task.id.clone(),
                    filename: format!("{}.jpg", task.id),
                    media_type: "image".to_string(),
                    extension: "jpg".to_string(),
                    ino: None,
                    size: None,
                    modified_at: None,
                },
                inputs: vec![PhotoAnalyzeInput {
                    frame_ms: None,
                    bytes: task.payload["bytes"].as_str().unwrap().as_bytes().to_vec(),
                }],
            })
            .collect();
        let mut batch_input_supported = true;
        let round = analyze_prepared_photo_tasks(
            client,
            "face",
            &prepared,
            &mut batch_input_supported,
            RECOVERY_WAIT,
        )
        .await;
        settle_photo_results(queue, "face", &batch, prepared, round).await;
        batch.len()
    }

    #[tokio::test]
    async fn an_input_that_kills_the_service_is_counted_and_the_rest_are_not() {
        let service = FakeService::start(Duration::from_millis(700)).await;
        let client = PhotoIndexAiClient::new(service.url.clone(), None).unwrap();
        let store = Arc::new(TaskQueueStore::new_in_memory().unwrap());
        let queue = TaskQueue::new(store.clone(), Arc::new(crate::workers::task_queue::NoOutcomes));

        let names = ["p1", "p2", "p3", "p4"];
        for name in names {
            let parent = Task {
                id: name.to_string(),
                task_type: "photo_index".to_string(),
                payload: serde_json::json!({}),
            };
            store.enqueue("tasks:photo_index", &parent).unwrap();
        }
        let parents = store.claim_many("tasks:photo_index", "parent", 60, 10).unwrap().tasks;
        assert_eq!(parents.len(), 4);
        for name in names {
            let bytes: &[u8] = if name == "p2" { POISON } else { b"fine-image" };
            store
                .spawn_children(name, &[("tasks:face".to_string(), child(name, bytes))])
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
        assert!(poisoned[0].1.contains("error"), "{poisoned:?}");
        // Behind the killing input, the others wait only until it is spent:
        // one more pass takes them.
        store.make_pending_claimable_for_tests();
        one_pass(&queue, &client).await;
        for name in ["p1", "p3", "p4"] {
            let results = store.child_results(name).unwrap();
            assert_eq!(results.len(), 1, "{name} did not finish: {results:?}");
            assert!(!results[0].1.contains("error"), "{name}: {results:?}");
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
        let client = PhotoIndexAiClient::new(service.url.clone(), None).unwrap();
        let store = Arc::new(TaskQueueStore::new_in_memory().unwrap());
        let queue = TaskQueue::new(store.clone(), Arc::new(crate::workers::task_queue::NoOutcomes));
        for name in ["p1", "p2"] {
            store
                .enqueue(
                    "tasks:photo_index",
                    &Task { id: name.to_string(), task_type: "photo_index".to_string(), payload: serde_json::json!({}) },
                )
                .unwrap();
        }
        store.claim_many("tasks:photo_index", "parent", 60, 2).unwrap();
        for name in ["p1", "p2"] {
            store
                .spawn_children(name, &[("tasks:face".to_string(), child(name, b"fine-image"))])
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
        let client = PhotoIndexAiClient::new(service.url.clone(), None).unwrap();
        let store = Arc::new(TaskQueueStore::new_in_memory().unwrap());
        let queue = TaskQueue::new(store.clone(), Arc::new(crate::workers::task_queue::NoOutcomes));
        for (name, bytes) in [("p1", BROKEN), ("p2", POISON)] {
            store
                .enqueue(
                    "tasks:photo_index",
                    &Task { id: name.to_string(), task_type: "photo_index".to_string(), payload: serde_json::json!({}) },
                )
                .unwrap();
            store.claim_many("tasks:photo_index", "parent", 60, 1).unwrap();
            store
                .spawn_children(name, &[("tasks:face".to_string(), child(name, bytes))])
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
        assert!(poisoned[0].1.contains("error"), "{poisoned:?}");
    }
}
