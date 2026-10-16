//! Audio and video in the chat: `media_transcript` and `video_frames`
//! (chat-media-input-2026-09-25.md).
//!
//! Almost every stored audio / video file is already transcribed by the
//! index, with timed chunks in the RDB; what the chat lacked was a way in.
//! So the transcript is *read* first and only *made* to fill a gap, and what
//! the chat makes goes back into the same row for the index to reuse.
//!
//! Frames are taken at moments that have been decided -- by the model after
//! reading the transcript, evenly across a range, or by matching the words
//! against the video's per-keyframe vectors -- rather than dumped wholesale:
//! each picture costs the model hundreds of tokens.

use super::*;
use super::runtime::{wait_for_batch_to_yield, ChatGpuPriorityGuard};
use crate::common::config::{endpoints_for_service, resolve_ai_endpoints, AiEndpoint};
use crate::common::media_probe::{clamp_seek, extract_frame_jpeg, probe_media, MediaProbe};
use crate::common::transcription::{
    extract_audio_for_transcription, media_transcription_payload, transcribe_via_whisper_service,
    transcription_from_stored, TranscriptionChunk, TranscriptionResult,
};
use crate::stores::media_metadata::ContentFingerprint;
use crate::workers::media_jobs::MediaJobClass;
use std::path::PathBuf;

pub(super) const MEDIA_TRANSCRIPT_TOOL: &str = "media_transcript";
pub(super) const VIDEO_FRAMES_TOOL: &str = "video_frames";

const DEFAULT_TRANSCRIPT_CHARS: usize = 8_000;
const DEFAULT_FRAME_COUNT: usize = 4;
/// Describing a frame for a model that cannot see is one vision call each.
const MAX_CAPTIONED_FRAMES: usize = 4;

/// Longest recording whisper runs on in one go from the chat (seconds of
/// media). Longer ones are transcribed a section at a time.
fn transcribe_max_seconds() -> f64 {
    crate::common::env::env_positive_u64("AI_CHAT_TRANSCRIBE_MAX_SECONDS", 3600) as f64
}

/// Long edge of a frame handed to the model.
fn frame_edge() -> u32 {
    crate::common::env::env_positive_u64("AI_CHAT_VIDEO_FRAME_EDGE", 1024).min(4096) as u32
}

/// Most frames one `video_frames` call returns.
fn frames_max() -> usize {
    crate::common::env::env_positive_usize("AI_CHAT_VIDEO_FRAMES_MAX", 8).min(32)
}

// ---------------------------------------------------------------------
// Where the media is
// ---------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum MediaKind {
    Audio,
    Video,
}

impl MediaKind {
    fn label(self) -> &'static str {
        match self {
            MediaKind::Audio => "音声",
            MediaKind::Video => "動画",
        }
    }
}

/// Audio or video, from the MIME type when there is one and the extension
/// otherwise.
pub(super) fn media_kind_of(name: &str, mime: Option<&str>) -> Option<MediaKind> {
    let mime = mime.unwrap_or("").trim().to_ascii_lowercase();
    if mime.starts_with("video/") {
        return Some(MediaKind::Video);
    }
    if mime.starts_with("audio/") {
        return Some(MediaKind::Audio);
    }
    match crate::common::media_types::conversion_media_type_for_extension(&file_ext_lower(name)) {
        Some("video") => Some(MediaKind::Video),
        Some("audio") => Some(MediaKind::Audio),
        _ => None,
    }
}

/// Audio or video by what ffprobe found in the file: a video stream (not
/// cover art), else an audio stream. `None` when it found neither, or could
/// not read the file as media at all.
pub(super) fn media_kind_from_probe(probe: Option<&MediaProbe>) -> Option<MediaKind> {
    let probe = probe?;
    if probe.has_video() {
        Some(MediaKind::Video)
    } else if probe.audio_codec.is_some() {
        Some(MediaKind::Audio)
    } else {
        None
    }
}

#[derive(Debug, Clone)]
pub(super) enum MediaOrigin {
    /// A file in the user's storage. `_held` is where `local_path` points,
    /// held for as long as the source is: for a file its backend opened,
    /// the path names the open descriptor (security-review-2026-10-06.md
    /// SR-93).
    Storage {
        inode: Arc<Inode>,
        uuid: String,
        path: String,
        _held: Arc<crate::storage::local_read::LocalRead>,
    },
    /// A file attached to a chat message (or uploaded for the next one).
    Attachment { id: String },
}

#[derive(Debug, Clone)]
pub(super) struct MediaSource {
    /// How to name it back to the model: a storage path or `attachment:<id>`.
    pub target: String,
    pub name: String,
    pub local_path: PathBuf,
    pub kind: MediaKind,
    pub origin: MediaOrigin,
}

impl MediaSource {
    fn flight_key(&self) -> String {
        match &self.origin {
            MediaOrigin::Storage { uuid, .. } => format!("file:{uuid}"),
            MediaOrigin::Attachment { id } => format!("attachment:{id}"),
        }
    }

    fn file_source(&self) -> Option<Value> {
        match &self.origin {
            MediaOrigin::Storage { inode, uuid, path, .. } => Some(build_file_source(
                path,
                &inode.name,
                Some(uuid),
                "file",
                Some(inode.size),
            )),
            MediaOrigin::Attachment { .. } => None,
        }
    }

    fn storage_uuid(&self) -> Option<&str> {
        match &self.origin {
            MediaOrigin::Storage { uuid, .. } => Some(uuid),
            MediaOrigin::Attachment { .. } => None,
        }
    }
}

/// `attachment:<id>` or a storage path (doc-code-mismatches-2026-10-06.md).
///
/// Storage goes through the same resolution and ACL check as every other
/// file tool; an attachment is found only among the conversations this uid
/// owns (or, before its message exists, this uid's own uploads).
pub(super) async fn resolve_media_source(
    state: &Arc<ApiState>,
    uid: u32,
    target: &str,
) -> Result<MediaSource, String> {
    let target = target.trim();
    if target.is_empty() {
        return Err("target is required".to_string());
    }
    if let Some(id) = target.strip_prefix("attachment:") {
        return resolve_attachment_source(state, uid, id.trim());
    }
    let inode = resolve_inode_by_path(state, target, uid).await?;
    if inode.kind == FileKind::Directory {
        return Err(format!("{target} はディレクトリです。音声か動画のファイルを指定してください"));
    }
    let kind = media_kind_of(&inode.name, None)
        .ok_or_else(|| format!("{} は音声・動画ファイルではありません", inode.name))?;
    let uuid = inode
        .file_uuid
        .clone()
        .ok_or_else(|| format!("{target} の file_uuid がありません"))?;
    let read = crate::storage::local_read::local_read(
        &state.storage,
        state.metadata.as_ref(),
        Some(&uuid),
        inode.id,
    )
    .ok_or_else(|| format!("{target} の実体が見つかりません"))?;
    let local_path = read.path().to_path_buf();
    let path = crate::util::get_full_path(state.metadata.as_ref(), inode.id)
        .unwrap_or_else(|_| target.to_string());
    Ok(MediaSource {
        target: path.clone(),
        name: inode.name.clone(),
        local_path,
        kind,
        origin: MediaOrigin::Storage { inode, uuid, path, _held: Arc::new(read) },
    })
}

fn resolve_attachment_source(
    state: &Arc<ApiState>,
    uid: u32,
    id: &str,
) -> Result<MediaSource, String> {
    if id.is_empty() {
        return Err("attachment id is required".to_string());
    }
    let (local_path, name, mime) = match state
        .ai_chat_store
        .get_attachment(id, uid)
        .map_err(|error| error.to_string())?
    {
        Some((session_id, row)) => {
            let path = state
                .storage
                .ai_chat_attachment_paths(&session_id, &row.id)
                .into_iter()
                .find(|path| path.exists())
                .ok_or_else(|| "添付の実体が見つかりません".to_string())?;
            (path, row.name, row.mime)
        }
        None => {
            let staged = staged_upload(state, uid, id)
                .ok_or_else(|| format!("attachment:{id} が見つかりません"))?;
            (staged.path, staged.name, staged.mime)
        }
    };
    let kind = media_kind_of(&name, Some(&mime))
        .ok_or_else(|| format!("{name} は音声・動画の添付ではありません"))?;
    Ok(MediaSource {
        target: format!("attachment:{id}"),
        name,
        local_path,
        kind,
        origin: MediaOrigin::Attachment { id: id.to_string() },
    })
}

// ---------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------

/// Where to say what a long step is doing. A transcription is minutes of
/// silence otherwise.
#[derive(Clone)]
pub(super) enum Progress {
    Silent,
    /// Inside a tool call: the running card in the UI shows the line.
    Tool { tx: mpsc::Sender<Value>, call_id: String },
    /// Before the first model step (an attachment being transcribed): the
    /// bubble's status line.
    Status { tx: mpsc::Sender<Value> },
    /// The transcription an upload started: the chip in the composer polls it.
    Upload { id: String },
}

impl Progress {
    pub(super) fn say(&self, message: &str) {
        match self {
            Progress::Silent => {}
            Progress::Tool { tx, call_id } => {
                let _ = tx.try_send(json!({
                    "type": "tool_progress",
                    "call_id": call_id,
                    "message": message,
                }));
            }
            Progress::Status { tx } => {
                let _ = tx.try_send(json!({
                    "type": "status",
                    "stage": "transcribing",
                    "detail": message,
                }));
            }
            Progress::Upload { id } => note_upload_progress(id, message),
        }
    }
}

// ---------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------

/// `M:SS`, or `H:MM:SS` from an hour on.
pub(super) fn format_clock(seconds: f64) -> String {
    let total = seconds.max(0.0).floor() as u64;
    let (hours, minutes, secs) = (total / 3600, (total / 60) % 60, total % 60);
    if hours > 0 {
        format!("{hours}:{minutes:02}:{secs:02}")
    } else {
        format!("{minutes}:{secs:02}")
    }
}

/// `12m34s`: a timestamp that can sit in a file name.
fn clock_for_filename(seconds: f64) -> String {
    let total = seconds.max(0.0).floor() as u64;
    let (hours, minutes, secs) = (total / 3600, (total / 60) % 60, total % 60);
    if hours > 0 {
        format!("{hours}h{minutes:02}m{secs:02}s")
    } else {
        format!("{minutes}m{secs:02}s")
    }
}

/// Seconds from a number, `"83"`, `"83.5s"`, `"1:23"` or `"01:02:03"`.
pub(super) fn parse_clock(value: &Value) -> Option<f64> {
    let seconds = match value {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => parse_clock_text(text),
        _ => None,
    }?;
    (seconds.is_finite() && seconds >= 0.0).then_some(seconds)
}

fn parse_clock_text(text: &str) -> Option<f64> {
    let text = text
        .trim()
        .trim_end_matches(['s', '秒'])
        .trim();
    if text.is_empty() {
        return None;
    }
    if !text.contains(':') {
        return text.parse().ok();
    }
    let mut total = 0.0;
    let mut parts = 0;
    for part in text.split(':') {
        let value: f64 = part.trim().parse().ok()?;
        if value < 0.0 {
            return None;
        }
        total = total * 60.0 + value;
        parts += 1;
    }
    (parts <= 3).then_some(total)
}

/// Timestamps from `timestamps` / `times` / `at`: an array, one value, or a
/// comma-separated string.
fn timestamps_from_args(args: &Value) -> Vec<f64> {
    let Some(value) = ["timestamps", "times", "at", "timestamp"]
        .iter()
        .find_map(|key| args.get(*key))
    else {
        return Vec::new();
    };
    match value {
        Value::Array(items) => items.iter().filter_map(parse_clock).collect(),
        Value::String(text) => text
            .split([',', '、', ' '])
            .filter_map(parse_clock_text)
            .collect(),
        other => parse_clock(other).into_iter().collect(),
    }
}

/// `count` moments spread over `[start, end)`, each in the middle of its
/// slice so neither the black first frame nor the credits get picked.
pub(super) fn evenly_spaced(start: f64, end: f64, count: usize) -> Vec<f64> {
    if count == 0 || end <= start {
        return vec![start.max(0.0)];
    }
    let step = (end - start) / count as f64;
    (0..count)
        .map(|index| start + step * (index as f64 + 0.5))
        .collect()
}

// ---------------------------------------------------------------------
// Transcripts
// ---------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum TranscriptOrigin {
    Stored,
    Subtitles,
    Whisper,
}

#[derive(Debug, Clone)]
pub(super) struct Transcript {
    pub result: TranscriptionResult,
    pub origin: TranscriptOrigin,
    /// `Some` when only this `[start, end)` was transcribed.
    pub section: Option<(f64, f64)>,
}

impl Transcript {
    pub(super) fn describe(&self) -> String {
        // whisper.cpp reports its model as the path it loaded.
        let model = FsPath::new(self.result.model.trim())
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or("");
        let engine = [self.result.provider.as_str(), model]
            .iter()
            .filter(|part| !part.trim().is_empty())
            .copied()
            .collect::<Vec<_>>()
            .join(" ");
        let engine = if engine.is_empty() {
            String::new()
        } else {
            format!(" ({engine})")
        };
        match (self.origin, self.section) {
            (TranscriptOrigin::Stored, _) => format!("保存済みの文字起こし{engine}"),
            (TranscriptOrigin::Subtitles, _) => "動画に埋め込まれた字幕".to_string(),
            (TranscriptOrigin::Whisper, None) => format!("いま文字起こししたもの{engine}"),
            (TranscriptOrigin::Whisper, Some((start, end))) => format!(
                "{}–{} の区間だけいま文字起こししたもの{engine}",
                format_clock(start),
                format_clock(end)
            ),
        }
    }
}

/// The sidecar that holds an attachment's transcript: attachments never
/// change, so the file next to them needs no fingerprint.
pub(super) fn transcript_sidecar(media_path: &Path) -> PathBuf {
    let mut name = media_path.as_os_str().to_owned();
    name.push(".transcript.json");
    PathBuf::from(name)
}

fn stored_transcript(state: &Arc<ApiState>, source: &MediaSource) -> Option<TranscriptionResult> {
    match &source.origin {
        MediaOrigin::Storage { inode, uuid, .. } => {
            let stored = state
                .media_metadata_store
                .get_fresh_transcription_by_uuid(uuid, ContentFingerprint::of(inode))
                .ok()
                .flatten()?;
            let payload = crate::api::media_meta::extract_transcription_payload(Some(&stored))?;
            transcription_from_stored(&payload)
        }
        MediaOrigin::Attachment { .. } => {
            let raw = std::fs::read(transcript_sidecar(&source.local_path)).ok()?;
            let payload: Value = serde_json::from_slice(&raw).ok()?;
            transcription_from_stored(&payload)
        }
    }
}

/// Keep a whole-file transcript where the next reader looks first.
///
/// For storage that is the index's own row, fingerprinted with the content
/// the transcription started from; a file overwritten in the meantime is not
/// stamped with words it no longer contains. Writing the row does not need
/// write access to the file: it is a derivative of content the uid can read,
/// the same one the index would have made.
async fn save_transcript(
    state: &Arc<ApiState>,
    source: &MediaSource,
    started_from: Option<ContentFingerprint>,
    result: &TranscriptionResult,
) {
    if result.text.trim().is_empty() {
        return;
    }
    let payload = media_transcription_payload(result);
    match &source.origin {
        MediaOrigin::Storage { uuid, .. } => {
            let Some(started_from) = started_from else {
                return;
            };
            let current = match state.metadata.get_inode_by_uuid(uuid) {
                Ok(Some(inode)) => inode,
                _ => return,
            };
            if ContentFingerprint::of(&current) != started_from {
                tracing::info!(uuid, "chat transcript not saved: the file changed while it ran");
                return;
            }
            if let Err(error) = state.media_metadata_store.upsert_transcription(
                uuid,
                current.id,
                &payload,
                started_from,
            ) {
                tracing::warn!(uuid, %error, "chat transcript could not be saved");
                return;
            }
            crate::api::media_meta::enqueue_photo_search_text(state, uuid);
        }
        MediaOrigin::Attachment { .. } => {
            let sidecar = transcript_sidecar(&source.local_path);
            let bytes = serde_json::to_vec(&payload).unwrap_or_default();
            if let Err(error) = fs::write(&sidecar, bytes).await {
                tracing::warn!(?sidecar, %error, "chat attachment transcript could not be saved");
            }
        }
    }
}

/// One transcription per file at a time: two tool calls (or an upload and
/// the turn that sends it) asking for the same file share one whisper run.
fn flight_lock(key: &str) -> Arc<tokio::sync::Mutex<()>> {
    static FLIGHTS: OnceLock<parking_lot::Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
        OnceLock::new();
    let flights = FLIGHTS.get_or_init(|| parking_lot::Mutex::new(HashMap::new()));
    let mut flights = flights.lock();
    // Forget the locks nobody holds any more, so the map does not grow with
    // every file ever transcribed.
    flights.retain(|_, lock| Arc::strong_count(lock) > 1);
    flights
        .entry(key.to_string())
        .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
        .clone()
}

/// The transcript of `source`, from the cheapest place that has one.
///
/// `requested` is the range the caller wants to read. It only matters when
/// nothing is stored and the file is too long to transcribe whole: then just
/// that range is transcribed, and not kept.
pub(super) async fn obtain_transcript(
    state: &Arc<ApiState>,
    source: &MediaSource,
    probe: Option<&MediaProbe>,
    requested: Option<(f64, f64)>,
    progress: &Progress,
) -> Result<Transcript, String> {
    let stored = |result| Transcript {
        result,
        origin: TranscriptOrigin::Stored,
        section: None,
    };
    if let Some(result) = stored_transcript(state, source) {
        return Ok(stored(result));
    }
    let flight = flight_lock(&source.flight_key());
    let _guard = flight.lock().await;
    // Whoever held the lock before may just have made it.
    if let Some(result) = stored_transcript(state, source) {
        return Ok(stored(result));
    }

    let started_from = match &source.origin {
        MediaOrigin::Storage { inode, .. } => Some(ContentFingerprint::of(inode)),
        MediaOrigin::Attachment { .. } => None,
    };
    if probe.map(|probe| probe.subtitle_tracks > 0).unwrap_or(true) {
        progress.say("埋め込み字幕を探しています");
        if let Some(result) =
            crate::common::subtitles::transcription_from_subtitles(
                &source.local_path,
                &source.name,
                MediaJobClass::ConvertMedia,
            )
                .await
        {
            save_transcript(state, source, started_from, &result).await;
            return Ok(Transcript {
                result,
                origin: TranscriptOrigin::Subtitles,
                section: None,
            });
        }
    }

    let app = crate::api::config::resolve_app_config(state);
    if !app.whisper_transcription_enabled {
        return Err(
            "このファイルにはまだ文字起こしが無く、管理者設定で Whisper の文字起こしが無効になっているため作れません"
                .to_string(),
        );
    }
    let duration = probe.and_then(|probe| probe.duration);
    let max_seconds = transcribe_max_seconds();
    if let Some(duration) = duration.filter(|duration| *duration <= max_seconds) {
        let (result, _) =
            run_whisper(state, &app.ai_endpoints, source, None, Some(duration), progress).await?;
        save_transcript(state, source, started_from, &result).await;
        return Ok(Transcript {
            result,
            origin: TranscriptOrigin::Whisper,
            section: None,
        });
    }

    // Too long to transcribe whole, or of unknown length (a recording made
    // in the browser has none in its header, and the whole of it went to
    // Whisper whatever the cap, PA-250): one section of the cap at a time,
    // on fixed boundaries, kept for the next page (PA-200).
    let start = match (requested, duration) {
        (Some((start, _)), _) => start.max(0.0),
        (None, None) => 0.0,
        (None, Some(duration)) => {
            return Err(format!(
                "{} は長さが {} あり、まとめて文字起こしできる上限 ({}) を超えています。start と end で読みたい区間を指定してください (1 回 {} まで)",
                source.name,
                format_clock(duration),
                format_clock(max_seconds),
                format_clock(max_seconds)
            ));
        }
    };
    if duration.is_some_and(|duration| start >= duration) {
        return Err("指定の区間はファイルの長さの外です".to_string());
    }
    let index = (start / max_seconds).floor() as u64;
    let section_start = index as f64 * max_seconds;
    let mut section_end = section_start + max_seconds;
    if let Some(duration) = duration {
        section_end = section_end.min(duration);
    }
    let content_key = match (&source.origin, started_from) {
        (MediaOrigin::Storage { .. }, Some(fingerprint)) => {
            format!("{}:{}:{}", source.flight_key(), fingerprint.size, fingerprint.mtime)
        }
        _ => source.flight_key(),
    };
    let key = (content_key, index);
    if let Some(result) = cached_section(&key) {
        return Ok(Transcript {
            result,
            origin: TranscriptOrigin::Whisper,
            section: Some((section_start, section_end)),
        });
    }
    let (result, extracted) = run_whisper(
        state,
        &app.ai_endpoints,
        source,
        Some((section_start, section_end)),
        Some(section_end - section_start),
        progress,
    )
    .await?;
    // The first section of a file of unknown length came out shorter than
    // the cap: it was the whole file, and is kept like one.
    if index == 0 && duration.is_none() && extracted.is_some_and(|seconds| seconds < max_seconds - 1.0) {
        save_transcript(state, source, started_from, &result).await;
        return Ok(Transcript {
            result,
            origin: TranscriptOrigin::Whisper,
            section: None,
        });
    }
    keep_section(key, &result);
    Ok(Transcript {
        result,
        origin: TranscriptOrigin::Whisper,
        section: Some((section_start, section_end)),
    })
}

/// Whisper's turn on its GPU group. Whisper empties the group (it unloads
/// the other models there) for the length of a transcription, so the batch
/// work on the group stands aside first, by the rules a chat turn follows
/// (AR-43): the chat's priority claim, with its switch
/// (`AI_CHAT_GPU_PRIORITY`) and the group's break after a long run of claims
/// (SR-68); and when that is off or on its break, a plain slot in the group,
/// taken the way a batch worker takes one, so whisper waits for the batch
/// instead of pulling its models out from under it. The tool used to raise a
/// claim of its own with neither the switch nor the break.
enum WhisperTurn {
    /// Held for its drop, which lets the claim go.
    Priority { _guard: ChatGpuPriorityGuard },
    /// Held for its drop, which gives the slot back.
    Slot { _slot: GroupSlot },
}

/// A slot in a GPU group, renewed while held and given back when dropped.
struct GroupSlot {
    state: Arc<ApiState>,
    group: String,
    holder: String,
    refresher: tokio::task::JoinHandle<()>,
}

impl Drop for GroupSlot {
    fn drop(&mut self) {
        self.refresher.abort();
        let _ = self.state.task_queue.release_slot(&self.group, &self.holder);
    }
}

const WHISPER_SLOT_LEASE_SECONDS: u64 = 60;

impl WhisperTurn {
    /// Take the turn, waiting at most `limit` for the batch work.
    async fn take(
        state: &Arc<ApiState>,
        group: &str,
        progress: &Progress,
        limit: Duration,
    ) -> Result<Self, String> {
        let waiting = || progress.say("インデックス処理が GPU を空けるのを待っています");
        if let Some(guard) = ChatGpuPriorityGuard::start_for_group(state.clone(), group.to_string()) {
            if guard.claimed {
                wait_for_batch_to_yield(state, group, limit, waiting).await;
                return Ok(Self::Priority { _guard: guard });
            }
        }
        let holder = format!("ai-chat-media-{}", Uuid::new_v4().simple());
        let deadline = Instant::now() + limit;
        let mut said = false;
        loop {
            match state
                .task_queue
                .acquire_slot(group, &holder, 1, WHISPER_SLOT_LEASE_SECONDS)
            {
                Ok(Some(_)) => break,
                Ok(None) => {}
                Err(error) => return Err(format!("GPU の順番を取れませんでした: {error}")),
            }
            if Instant::now() >= deadline {
                return Err(
                    "GPU をインデックス処理が使っています。しばらくしてからもう一度試してください"
                        .to_string(),
                );
            }
            if !said {
                waiting();
                said = true;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        let refresher = tokio::spawn({
            let (state, group, holder) = (state.clone(), group.to_string(), holder.clone());
            async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(WHISPER_SLOT_LEASE_SECONDS / 3)).await;
                    let _ = state
                        .task_queue
                        .acquire_slot(&group, &holder, 1, WHISPER_SLOT_LEASE_SECONDS);
                }
            }
        });
        Ok(Self::Slot {
            _slot: GroupSlot {
                state: state.clone(),
                group: group.to_string(),
                holder,
                refresher,
            },
        })
    }
}

async fn whisper_busy(state: &ApiState, whisper: &AiEndpoint) -> bool {
    let Ok(response) = state
        .ai_client
        .get(format!("{}/api/ai/status", whisper.url.trim_end_matches('/')))
        .timeout(Duration::from_secs(5))
        .send()
        .await
    else {
        return false;
    };
    crate::common::http::read_status_json(response)
        .await
        .and_then(|status| status.get("busy").and_then(Value::as_bool))
        .unwrap_or(false)
}

/// Transcribe `source` (or one section of it) on the whisper service.
///
/// The group whisper runs in is emptied first and whisper is unloaded after,
/// exactly as the batch scheduler does around its whisper stage: the chat
/// model in the same group is evicted for the duration and reloads on the
/// next step, which costs seconds, where sharing the device risks an OOM.
/// The transcript of `source` (of `section` only, when given), and how many
/// seconds of audio the extraction gave — less than asked for when the file
/// ended sooner.
async fn run_whisper(
    state: &Arc<ApiState>,
    endpoints_spec: &str,
    source: &MediaSource,
    section: Option<(f64, f64)>,
    audio_seconds: Option<f64>,
    progress: &Progress,
) -> Result<(TranscriptionResult, Option<f64>), String> {
    let endpoints = resolve_ai_endpoints(Some(endpoints_spec));
    let whisper = endpoints_for_service(&endpoints, "whisper")
        .into_iter()
        .next()
        .ok_or_else(|| "whisper サービスが AI エンドポイント表にありません".to_string())?;

    progress.say(if section.is_some() {
        "区間の音声を取り出しています"
    } else {
        "音声を取り出しています"
    });
    let scratch = crate::common::scratch::ScratchPath::new(
        std::env::temp_dir().join(format!("rag-chat-audio-{}.flac", Uuid::new_v4().simple())),
    );
    extract_audio_for_transcription(
        &source.local_path,
        scratch.path(),
        section.map(|(start, end)| (start, end - start)),
        MediaJobClass::ConvertMedia,
    )
    .await?;
    let extracted_seconds = probe_media(scratch.path()).await.and_then(|probe| probe.duration);

    let turn = WhisperTurn::take(state, &whisper.group, progress, Duration::from_secs(120)).await?;
    progress.say("GPU を空けています");
    crate::common::gpu_group::unload_group_endpoints(
        &state.ai_client,
        &None,
        &endpoints,
        &whisper.group,
        &["whisper"],
    )
    .await;
    if whisper_busy(state, &whisper).await {
        progress.say("Whisper が別のファイルを文字起こし中です。終わるのを待っています");
    }

    let started = Instant::now();
    let length = audio_seconds
        .map(|seconds| format!(" / 音声 {}", format_clock(seconds)))
        .unwrap_or_default();
    progress.say(&format!("文字起こし中{length}"));
    let request = transcribe_via_whisper_service(
        &state.ai_client,
        &None,
        &whisper.url,
        scratch.path(),
        "audio.flac",
    );
    tokio::pin!(request);
    let mut ticker = tokio::time::interval(Duration::from_secs(5));
    ticker.tick().await;
    let outcome = loop {
        tokio::select! {
            outcome = &mut request => break outcome,
            _ = ticker.tick() => progress.say(&format!(
                "文字起こし中 (経過 {} 秒{length})",
                started.elapsed().as_secs()
            )),
        }
    };
    crate::common::gpu_group::unload_service(&state.ai_client, &None, &whisper.url).await;
    drop(turn);
    tracing::info!(
        target = %source.target,
        section = ?section,
        elapsed_ms = started.elapsed().as_millis() as u64,
        ok = outcome.is_ok(),
        "chat transcription finished"
    );
    let result = outcome?;
    let result = match section {
        Some((start, _)) => result.shifted(start),
        None => result,
    };
    Ok((result, extracted_seconds))
}

/// Sections of files too long to transcribe whole (or of unknown length),
/// kept for a while: reading such a file page by page transcribed the same
/// hour again for every page (PA-200). A section starts at a multiple of the
/// cap, so every page inside it finds it. Keyed by the content, not the name.
type SectionCache = std::sync::Mutex<HashMap<(String, u64), (Instant, TranscriptionResult)>>;

fn section_cache() -> &'static SectionCache {
    static CACHE: std::sync::OnceLock<SectionCache> = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

/// How long a transcribed section is kept, and how many at most.
const SECTION_CACHE_TTL: Duration = Duration::from_secs(6 * 60 * 60);
const SECTION_CACHE_ENTRIES: usize = 32;

fn cached_section(key: &(String, u64)) -> Option<TranscriptionResult> {
    let mut cache = section_cache().lock().ok()?;
    cache.retain(|_, (at, _)| at.elapsed() < SECTION_CACHE_TTL);
    cache.get(key).map(|(_, result)| result.clone())
}

fn keep_section(key: (String, u64), result: &TranscriptionResult) {
    let Ok(mut cache) = section_cache().lock() else {
        return;
    };
    if cache.len() >= SECTION_CACHE_ENTRIES && !cache.contains_key(&key) {
        if let Some(oldest) = cache.iter().min_by_key(|(_, (at, _))| *at).map(|(key, _)| key.clone()) {
            cache.remove(&oldest);
        }
    }
    cache.insert(key, (Instant::now(), result.clone()));
}

/// What `media_transcript` shows of a transcript.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct RenderedTranscript {
    pub text: String,
    pub shown: usize,
    /// Chunks inside the requested range (and matching the query, if any).
    pub selected: usize,
    /// Where to continue from when the page was full.
    pub next_start: Option<f64>,
}

/// Timed lines for the chunks in `[start, end)`, or only those matching
/// `query` with one chunk of context on each side, cut at `max_chars`.
pub(super) fn render_transcript(
    chunks: &[TranscriptionChunk],
    start: f64,
    end: Option<f64>,
    query: Option<&str>,
    max_chars: usize,
) -> RenderedTranscript {
    let in_range: Vec<usize> = chunks
        .iter()
        .enumerate()
        .filter(|(_, chunk)| chunk.end > start && end.is_none_or(|end| chunk.start < end))
        .map(|(index, _)| index)
        .collect();
    let selected: Vec<usize> = match query.map(str::trim).filter(|query| !query.is_empty()) {
        Some(query) => {
            let terms: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
            let hits: HashSet<usize> = in_range
                .iter()
                .enumerate()
                .filter(|(_, index)| {
                    let text = chunks[**index].text.to_lowercase();
                    terms.iter().any(|term| text.contains(term.as_str()))
                })
                .flat_map(|(position, _)| {
                    let from = position.saturating_sub(1);
                    let to = (position + 1).min(in_range.len() - 1);
                    (from..=to).map(|neighbour| in_range[neighbour])
                })
                .collect();
            let mut hits: Vec<usize> = hits.into_iter().collect();
            hits.sort_unstable();
            hits
        }
        None => in_range,
    };

    let mut text = String::new();
    let mut chars = 0usize;
    let mut shown = 0usize;
    let mut next_start = None;
    let mut previous: Option<usize> = None;
    for &index in &selected {
        let chunk = &chunks[index];
        let mut line = String::new();
        if previous.is_some_and(|previous| index > previous + 1) {
            line.push_str("…\n");
        }
        line.push_str(&format!(
            "[{}–{}] {}\n",
            format_clock(chunk.start),
            format_clock(chunk.end),
            chunk.text.trim()
        ));
        let length = line.chars().count();
        if shown > 0 && chars + length > max_chars {
            next_start = Some(chunk.start);
            break;
        }
        text.push_str(&line);
        chars += length;
        shown += 1;
        previous = Some(index);
    }
    RenderedTranscript {
        text: text.trim_end().to_string(),
        shown,
        selected: selected.len(),
        next_start,
    }
}

pub(super) fn describe_media(kind: MediaKind, probe: Option<&MediaProbe>) -> String {
    let Some(probe) = probe else {
        return kind.label().to_string();
    };
    let mut parts = vec![kind.label().to_string()];
    if let Some(duration) = probe.duration {
        parts.push(format!("長さ {}", format_clock(duration)));
    }
    if let Some((width, height, codec)) = probe.video.as_ref() {
        parts.push(format!("{width}x{height} {codec}"));
    }
    if let Some(codec) = probe.audio_codec.as_deref() {
        parts.push(format!("音声 {codec}"));
    } else if kind == MediaKind::Video {
        parts.push("音声なし".to_string());
    }
    parts.join(" / ")
}

fn chapter_lines(probe: Option<&MediaProbe>, limit: usize) -> Vec<String> {
    let Some(probe) = probe else {
        return Vec::new();
    };
    let mut lines: Vec<String> = probe
        .chapters
        .iter()
        .take(limit)
        .map(|chapter| {
            let title = if chapter.title.is_empty() {
                "(無題)"
            } else {
                chapter.title.as_str()
            };
            format!("- {} {title}", format_clock(chapter.start))
        })
        .collect();
    if probe.chapters.len() > limit {
        lines.push(format!("- … ほか {} 件", probe.chapters.len() - limit));
    }
    lines
}

pub(super) async fn media_transcript_impl(
    state: &Arc<ApiState>,
    uid: u32,
    call: &ParsedToolCall,
    step: usize,
    progress: Progress,
) -> Result<ToolResult, String> {
    let args = &call.arguments;
    let target = field_str_any(args, &["target", "path", "file", "source", "uuid"])
        .ok_or_else(|| "target is required".to_string())?;
    let source = resolve_media_source(state, uid, target).await?;
    let start = args.get("start").and_then(parse_clock).unwrap_or(0.0);
    let end = args.get("end").and_then(parse_clock);
    if end.is_some_and(|end| end <= start) {
        return Err("end は start より後の時刻にしてください".to_string());
    }
    let query = field_str(args, "query").map(str::trim).filter(|query| !query.is_empty());
    let max_chars = as_usize(args.get("max_chars"), DEFAULT_TRANSCRIPT_CHARS).clamp(500, 32_000);

    let probe = probe_media(&source.local_path).await;
    let duration = probe.as_ref().and_then(|probe| probe.duration);
    let requested = (start > 0.0 || end.is_some()).then(|| {
        (
            start,
            end.or(duration)
                .unwrap_or(start + transcribe_max_seconds()),
        )
    });
    let transcript = obtain_transcript(state, &source, probe.as_ref(), requested, &progress).await?;

    let mut lines = vec![
        format!("media_transcript: {}", source.target),
        describe_media(source.kind, probe.as_ref()),
        format!(
            "出どころ: {} / 全 {} 区間",
            transcript.describe(),
            transcript.result.chunks.len()
        ),
    ];
    let chapters = chapter_lines(probe.as_ref(), 20);
    if !chapters.is_empty() && start == 0.0 && end.is_none() && query.is_none() {
        lines.push("チャプター:".to_string());
        lines.extend(chapters);
    }
    let range_label = match (start > 0.0, end) {
        (false, None) => None,
        (_, end) => Some(format!(
            "範囲: {}–{}",
            format_clock(start),
            end.map(format_clock).unwrap_or_else(|| "終わり".to_string())
        )),
    };
    if let Some(range_label) = range_label.as_ref() {
        lines.push(range_label.clone());
    }
    if let Some(query) = query {
        lines.push(format!("絞り込み: 「{query}」を含む区間と前後 1 区間"));
    }

    let rendered = if transcript.result.chunks.is_empty() {
        None
    } else {
        Some(render_transcript(
            &transcript.result.chunks,
            start,
            end,
            query,
            max_chars,
        ))
    };
    lines.push(String::new());
    match rendered.as_ref() {
        _ if transcript.result.text.trim().is_empty() => {
            lines.push("音声から言葉を検出できませんでした (無音、音楽のみ、または聞き取れない音声)。".to_string());
        }
        None => lines.push(trim_text(transcript.result.text.trim(), max_chars)),
        Some(rendered) if rendered.shown == 0 => lines.push(if query.is_some() {
            "この範囲に一致する発話はありません。query を変えるか外してください。".to_string()
        } else {
            "この範囲に発話はありません。".to_string()
        }),
        Some(rendered) => {
            lines.push(rendered.text.clone());
            if let Some(next) = rendered.next_start {
                lines.push(String::new());
                lines.push(format!(
                    "(ここで文字数の上限です。{} 区間中 {} 区間を表示しました。続きがあります: 全体について答えるときは start={} から続けて読んでください)",
                    rendered.selected,
                    rendered.shown,
                    format_clock(next)
                ));
            }
        }
    }

    // The section transcribed ends before what was asked for (and before
    // the file does): say where the next one starts.
    if let Some((_, section_end)) = transcript.section {
        let page_full = rendered.as_ref().is_some_and(|rendered| rendered.next_start.is_some());
        let more_asked = end.is_none_or(|end| end > section_end + 0.5);
        let more_in_file = duration.is_none_or(|duration| section_end + 0.5 < duration);
        if !page_full && more_asked && more_in_file {
            lines.push(String::new());
            lines.push(format!(
                "(一度に文字起こしできるのは {} までなので、ここまでは {} までの区間です。続きは start={} で読んでください)",
                format_clock(transcribe_max_seconds()),
                format_clock(section_end),
                format_clock(section_end)
            ));
        }
    }

    let summary = match rendered.as_ref() {
        Some(rendered) => format!(
            "{} / {} 区間中 {} 区間{}",
            transcript.describe(),
            transcript.result.chunks.len(),
            rendered.shown,
            range_label
                .as_deref()
                .map(|range| format!(" ({range})"))
                .unwrap_or_default()
        ),
        None => transcript.describe(),
    };
    let mut result = ToolResult::ok(&call.name, &call.id, step, lines.join("\n"));
    result.summary = Some(summary);
    result.unit_count = rendered.as_ref().map(|rendered| rendered.shown);
    if let Some(source_value) = source.file_source() {
        result.sources = vec![source_value];
        result.source_count = Some(1);
    }
    result.raw = Some(json!({
        "target": source.target,
        "origin": format!("{:?}", transcript.origin).to_lowercase(),
        "duration": duration,
        "chunk_count": transcript.result.chunks.len(),
        "shown": rendered.as_ref().map(|rendered| rendered.shown),
        "next_start": rendered.as_ref().and_then(|rendered| rendered.next_start),
        "section": transcript.section,
    }));
    Ok(result)
}

// ---------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let (mut dot, mut na, mut nb) = (0.0f32, 0.0f32, 0.0f32);
    for (x, y) in a.iter().zip(b) {
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    if na == 0.0 || nb == 0.0 {
        0.0
    } else {
        dot / (na.sqrt() * nb.sqrt())
    }
}

/// The `count` best-scoring moments, at least `min_gap` seconds apart,
/// in time order. `scored` is `(seconds, score)`.
pub(super) fn pick_best_moments(
    mut scored: Vec<(f64, f32)>,
    count: usize,
    min_gap: f64,
) -> Vec<(f64, f32)> {
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let mut picked: Vec<(f64, f32)> = Vec::new();
    for candidate in scored {
        if picked.len() >= count {
            break;
        }
        if picked
            .iter()
            .all(|(seconds, _)| (seconds - candidate.0).abs() >= min_gap)
        {
            picked.push(candidate);
        }
    }
    picked.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    picked
}

/// Which of one video's frames count as showing `query` (SigLIP 2 cosines).
///
/// The photo search's cut (`search_unified.rs`: a floor, or 1.5x the
/// query's own median) is too loose inside a single video, whose frames all
/// resemble each other. Measured on a 13-minute dev video (ino 9): "地図",
/// which it never shows, topped out at 0.077 over a 0.045 median (1.7x);
/// "ミラーボール" hit its one disco-ball frame at 0.162 over 0.070 (2.3x);
/// "飛行機" found its two aeroplane frames at 0.107 / 0.102 (3x). And
/// "ゆっくり霊夢と魔理沙", who are on screen throughout, scored 0.15-0.18
/// everywhere -- a flat distribution that is flat because it matches, not
/// because nothing does. So a frame is kept when it stands clearly above
/// this video's median, *or* is high in absolute terms.
const QUERY_MIN_SCORE: f32 = 0.06;
const QUERY_MEDIAN_RATIO: f32 = 2.0;
const QUERY_CLEAR_SCORE: f32 = 0.12;

pub(super) fn query_cut(scores: &[f32]) -> f32 {
    let mut sorted: Vec<f32> = scores.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median = sorted.get(sorted.len() / 2).copied().unwrap_or(0.0);
    QUERY_MIN_SCORE.max(median * QUERY_MEDIAN_RATIO).min(QUERY_CLEAR_SCORE)
}

/// What a `query` found: the kept moments, or why none were.
pub(super) enum QueryMoments {
    Found(Vec<(f64, f32)>),
    NoneAbove { best: f32, cut: f32 },
}

/// Moments whose picture matches `query`, from the video's own keyframe
/// vectors (video-search-2026-09-20.md). Only an indexed storage video has
/// those; everything else is told to name the times instead.
async fn moments_matching_query(
    state: &Arc<ApiState>,
    source: &MediaSource,
    query: &str,
    count: usize,
    range: (f64, Option<f64>),
) -> Result<QueryMoments, String> {
    let fallback = "timestamps か start / end / count で時刻を指定してください";
    let MediaOrigin::Storage { inode, .. } = &source.origin else {
        return Err(format!(
            "query で場面を探せるのは索引済みのストレージの動画だけです。{fallback}"
        ));
    };
    let ino = inode.id as i64;
    let frames = state
        .photo_store
        .clip_publish_frames(ino)
        .map_err(|error| error.to_string())?;
    if frames.is_empty() {
        return Err(format!(
            "この動画にはまだ場面ごとの索引がありません。{fallback}"
        ));
    }
    let stored_model = state
        .photo_store
        .embedding_model_for(ino)
        .map_err(|error| error.to_string())?;
    let (model, vectors) =
        crate::common::photo_embedding::encode_texts(state, &[query.to_string()]).await?;
    if stored_model.as_deref().is_some_and(|stored| stored != model) {
        return Err(format!(
            "この動画の索引は別のモデル ({}) で作られているため query で照合できません。{fallback}",
            stored_model.unwrap_or_default()
        ));
    }
    let query_vector = vectors
        .into_iter()
        .next()
        .flatten()
        .ok_or_else(|| "query をベクトルにできませんでした".to_string())?;
    let (start, end) = range;
    let scored: Vec<(f64, f32)> = frames
        .iter()
        .map(|(frame_ms, vector)| (*frame_ms as f64 / 1000.0, cosine(&query_vector, vector)))
        .filter(|(seconds, _)| *seconds >= start && end.is_none_or(|end| *seconds < end))
        .collect();
    if scored.is_empty() {
        return Err(format!("指定の範囲に索引済みの場面がありません。{fallback}"));
    }
    let cut = query_cut(&scored.iter().map(|(_, score)| *score).collect::<Vec<_>>());
    let best = scored.iter().map(|(_, score)| *score).fold(f32::MIN, f32::max);
    let kept: Vec<(f64, f32)> = scored.into_iter().filter(|(_, score)| *score >= cut).collect();
    if kept.is_empty() {
        return Ok(QueryMoments::NoneAbove { best, cut });
    }
    Ok(QueryMoments::Found(pick_best_moments(kept, count, 2.0)))
}

/// File the frames on the assistant message, like `run_code`'s charts: the
/// trace keeps ids, the bytes stay out of its JSON column.
async fn store_frames(
    state: &Arc<ApiState>,
    turn: Option<&TurnRecord>,
    source: &MediaSource,
    frames: &[(f64, Vec<u8>)],
) -> Vec<Value> {
    let Some(turn) = turn else {
        return Vec::new();
    };
    let stem = FsPath::new(&source.name)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("frame")
        .to_string();
    let mut stored = Vec::new();
    for (seconds, bytes) in frames {
        let name = format!("{stem} {}.jpg", clock_for_filename(*seconds));
        let attachment_id = match state.ai_chat_store.append_attachment(
            &turn.assistant_message_id,
            "image",
            &name,
            "image/jpeg",
            bytes.len() as i64,
        ) {
            Ok(id) => id,
            Err(error) => {
                tracing::warn!(%error, "video_frames: recording a frame failed");
                continue;
            }
        };
        if !write_attachment_bytes(state, &turn.session_id, &attachment_id, bytes).await {
            tracing::warn!(attachment_id, "video_frames: frame bytes went nowhere");
            continue;
        }
        stored.push(json!({
            "id": attachment_id,
            "name": name,
            "mime": "image/jpeg",
            "size": bytes.len(),
            "kind": "image",
            "seconds": seconds,
            "label": format_clock(*seconds),
            "source_uuid": source.storage_uuid(),
            "source_target": source.target,
        }));
    }
    stored
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn video_frames_impl(
    state: &Arc<ApiState>,
    uid: u32,
    call: &ParsedToolCall,
    step: usize,
    chat_model_id: Option<&str>,
    turn: Option<&TurnRecord>,
    language: super::language::ReplyLanguage,
    progress: Progress,
) -> Result<ToolResult, String> {
    let args = &call.arguments;
    let target = field_str_any(args, &["target", "path", "file", "source", "uuid"])
        .ok_or_else(|| "target is required".to_string())?;
    let source = resolve_media_source(state, uid, target).await?;
    if source.kind != MediaKind::Video {
        return Err(format!(
            "{} は音声ファイルなので映像がありません。media_transcript を使ってください",
            source.name
        ));
    }
    let probe = probe_media(&source.local_path)
        .await
        .ok_or_else(|| format!("{} を動画として読めませんでした", source.name))?;
    if !probe.has_video() {
        return Err(format!(
            "{} には映像トラックがありません。media_transcript を使ってください",
            source.name
        ));
    }
    let duration = probe.duration;
    let limit = frames_max();
    let count = as_usize(args.get("count"), DEFAULT_FRAME_COUNT).clamp(1, limit);
    let start = args.get("start").and_then(parse_clock).unwrap_or(0.0);
    let end = args.get("end").and_then(parse_clock).or(duration);
    let query = field_str(args, "query").map(str::trim).filter(|query| !query.is_empty());

    let mut notes = Vec::new();
    let explicit = timestamps_from_args(args);
    let (moments, how): (Vec<(f64, Option<f32>)>, String) = if !explicit.is_empty() {
        if explicit.len() > limit {
            notes.push(format!(
                "1 回に取れるのは {limit} 枚までなので、{} 件の時刻のうち最初の {limit} 件だけ取りました",
                explicit.len()
            ));
        }
        (
            explicit.into_iter().take(limit).map(|seconds| (seconds, None)).collect(),
            "指定の時刻".to_string(),
        )
    } else if let Some(query) = query {
        let range_end = args.get("end").and_then(parse_clock);
        match moments_matching_query(state, &source, query, count, (start, range_end)).await? {
            QueryMoments::Found(moments) => (
                moments
                    .into_iter()
                    .map(|(seconds, score)| (seconds, Some(score)))
                    .collect(),
                format!("「{query}」に近い場面"),
            ),
            // Not an error: "it is not in there" is the answer, and an error
            // would send the model looking for another way to find it.
            QueryMoments::NoneAbove { best, cut } => {
                let mut result = ToolResult::ok(
                    &call.name,
                    &call.id,
                    step,
                    format!(
                        "video_frames: {}\nこの動画に「{query}」が映っている場面は見つかりませんでした (最も近い場面の一致度 {best:.3} が目安 {cut:.3} に届きません)。別の言い方で探すか、media_transcript で発話から時刻を探してください。",
                        source.target
                    ),
                );
                result.summary = Some(format!("「{query}」に一致する場面なし"));
                if let Some(source_value) = source.file_source() {
                    result.sources = vec![source_value];
                    result.source_count = Some(1);
                }
                return Ok(result);
            }
        }
    } else {
        let end = end.unwrap_or(start + 60.0);
        (
            evenly_spaced(start, end, count)
                .into_iter()
                .map(|seconds| (seconds, None))
                .collect(),
            format!("{}–{} を均等に", format_clock(start), format_clock(end)),
        )
    };

    progress.say(&format!("{} 枚のフレームを取り出しています", moments.len()));
    let edge = frame_edge();
    let mut frames: Vec<(f64, Vec<u8>)> = Vec::new();
    let mut scores: Vec<Option<f32>> = Vec::new();
    for (seconds, score) in moments {
        match extract_frame_jpeg(
            &source.local_path,
            seconds,
            duration,
            edge,
            MediaJobClass::ConvertImage,
        )
        .await
        {
            Ok(bytes) => {
                frames.push((clamp_seek(seconds, duration), bytes));
                scores.push(score);
            }
            Err(error) => notes.push(format!("{}: {error}", format_clock(seconds))),
        }
    }
    if frames.is_empty() {
        return Err(format!(
            "フレームを 1 枚も取り出せませんでした: {}",
            notes.join(" / ")
        ));
    }

    let figures = store_frames(state, turn, &source, &frames).await;
    // The operator's switch for handing images to the chat model itself
    // (`AI_CHAT_DIRECT_IMAGE_INPUT`) covers frames as it covers opened images.
    let vision =
        direct_image_input_enabled() && chat_model_supports_images(state, chat_model_id).await;
    let mut lines = vec![
        format!("video_frames: {}", source.target),
        describe_media(source.kind, Some(&probe)),
        format!("選び方: {how} / {} 枚", frames.len()),
    ];
    let label = |index: usize, seconds: f64| {
        let score = scores
            .get(index)
            .copied()
            .flatten()
            .map(|score| format!(" (一致度 {score:.3})"))
            .unwrap_or_default();
        format!("{}{score}", format_clock(seconds))
    };
    let mut llm_images = Vec::new();
    if vision {
        for (index, (seconds, bytes)) in frames.iter().enumerate() {
            lines.push(format!("画像 {}: {}", index + 1, label(index, *seconds)));
            llm_images.push(BASE64_STANDARD.encode(bytes));
        }
        lines.push(
            "各フレームをこの tool 結果に上の順で直接添付しました。自分の目で確認して答えてください。"
                .to_string(),
        );
    } else {
        progress.say("フレームの内容を説明文にしています");
        let context = query.unwrap_or("この場面に何が映っているか");
        match resolve_image_model(state, chat_model_id).await {
            Ok(model) => {
                for (index, (seconds, bytes)) in frames.iter().enumerate() {
                    if index >= MAX_CAPTIONED_FRAMES {
                        lines.push(format!(
                            "{}: (説明は最初の {MAX_CAPTIONED_FRAMES} 枚だけです)",
                            label(index, *seconds)
                        ));
                        continue;
                    }
                    let prompt = language.image_description_prompt(&format!(
                        "動画 {} の {} の場面。{context}",
                        source.name,
                        format_clock(*seconds)
                    ));
                    let caption = analyze_image(state, &model, bytes, "image/jpeg", &prompt)
                    .await
                    .unwrap_or_else(|error| format!("(説明できませんでした: {error})"));
                    lines.push(format!("{}: {}", label(index, *seconds), caption.trim()));
                }
            }
            Err(error) => {
                lines.push(format!(
                    "このチャットモデルは画像を見られず、説明用の画像モデルもありません ({error})。取り出した時刻: {}",
                    frames
                        .iter()
                        .enumerate()
                        .map(|(index, (seconds, _))| label(index, *seconds))
                        .collect::<Vec<_>>()
                        .join(", ")
                ));
            }
        }
    }
    if scores.iter().any(Option::is_some) {
        lines.push(
            "一致度は場面選びの目安にすぎません。探している内容が本当に映っているかを画像で確かめ、映っていなければそう答えてください。"
                .to_string(),
        );
    }
    if !figures.is_empty() {
        lines.push("(フレームはユーザーの画面にも表示されています)".to_string());
    }
    for note in notes {
        lines.push(format!("注記: {note}"));
    }

    let mut result = ToolResult::ok(&call.name, &call.id, step, lines.join("\n"));
    result.summary = Some(format!(
        "{} 枚 ({})",
        frames.len(),
        frames
            .iter()
            .map(|(seconds, _)| format_clock(*seconds))
            .collect::<Vec<_>>()
            .join(", ")
    ));
    result.file_count = Some(frames.len());
    result.llm_images = llm_images;
    result.figures = figures;
    if let Some(source_value) = source.file_source() {
        result.sources = vec![source_value];
        result.source_count = Some(1);
    }
    result.raw = Some(json!({
        "target": source.target,
        "duration": duration,
        "seconds": frames.iter().map(|(seconds, _)| *seconds).collect::<Vec<_>>(),
    }));
    Ok(result)
}

// ---------------------------------------------------------------------
// open_original_file / read_file on media
// ---------------------------------------------------------------------

/// What `open_original_file` (and `read_file`) say about an audio / video
/// file instead of its bytes read as text, which is what they used to return.
pub(super) async fn media_overview(
    state: &ApiState,
    inode: &Inode,
    local_path: &Path,
    display_path: &str,
) -> Option<String> {
    // The extension only says it may be: `.ts` is TypeScript as often as an
    // MPEG transport stream, `go.mod` and a device tree's `.dts` are text.
    // It is media when ffprobe finds a stream to play (PA-198).
    media_kind_of(&inode.name, None)?;
    let probe = probe_media(local_path).await;
    let kind = media_kind_from_probe(probe.as_ref())?;
    let mut lines = vec![format!("{display_path}: {}", describe_media(kind, probe.as_ref()))];
    let chapters = chapter_lines(probe.as_ref(), 20);
    if !chapters.is_empty() {
        lines.push("チャプター:".to_string());
        lines.extend(chapters);
    }
    let fingerprint = ContentFingerprint::of(inode);
    let uuid = inode.file_uuid.as_deref().unwrap_or("");
    let transcript = state
        .media_metadata_store
        .get_fresh_transcription_by_uuid(uuid, fingerprint)
        .ok()
        .flatten()
        .and_then(|stored| crate::api::media_meta::extract_transcription_payload(Some(&stored)))
        .and_then(|payload| transcription_from_stored(&payload));
    match transcript {
        Some(transcript) => {
            lines.push(format!(
                "文字起こし: 保存済み ({} 区間 / {} 字)。冒頭: {}",
                transcript.chunks.len(),
                transcript.text.chars().count(),
                trim_text(&normalize_whitespace(&transcript.text), 300)
            ));
        }
        None => lines.push(
            "文字起こし: まだありません (media_transcript を呼ぶとその場で作ります)".to_string(),
        ),
    }
    if kind == MediaKind::Video {
        let captions = state
            .media_metadata_store
            .get_fresh_frame_captions_by_uuid(uuid, fingerprint)
            .ok()
            .flatten();
        let caption_lines: Vec<String> = captions
            .as_ref()
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|unit| {
                let seconds = unit
                    .pointer("/metadata/frame_seconds")
                    .and_then(Value::as_f64)?;
                let text = unit
                    .get("source_text")
                    .and_then(Value::as_str)
                    .or_else(|| unit.pointer("/metadata/caption_text").and_then(Value::as_str))?;
                Some(format!("- {} {}", format_clock(seconds), trim_text(text.trim(), 120)))
            })
            .take(12)
            .collect();
        if !caption_lines.is_empty() {
            lines.push("場面の説明 (インデックスのフレームキャプション):".to_string());
            lines.extend(caption_lines);
        }
    }
    lines.push(String::new());
    lines.push(match kind {
        MediaKind::Video => format!(
            "発話は media_transcript target={display_path} (start / end / query で範囲を絞れる)、画面は video_frames target={display_path} (timestamps か query) で確認してください。"
        ),
        MediaKind::Audio => format!(
            "発話は media_transcript target={display_path} (start / end / query で範囲を絞れる) で確認してください。"
        ),
    });
    Some(lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chunk(text: &str, start: f64, end: f64) -> TranscriptionChunk {
        TranscriptionChunk {
            text: text.to_string(),
            start,
            end,
        }
    }

    #[test]
    fn clocks_read_and_write_the_way_people_write_them() {
        assert_eq!(format_clock(0.0), "0:00");
        assert_eq!(format_clock(83.9), "1:23");
        assert_eq!(format_clock(3723.0), "1:02:03");
        assert_eq!(parse_clock(&json!(83.5)), Some(83.5));
        assert_eq!(parse_clock(&json!("83")), Some(83.0));
        assert_eq!(parse_clock(&json!("83s")), Some(83.0));
        assert_eq!(parse_clock(&json!("1:23")), Some(83.0));
        assert_eq!(parse_clock(&json!("01:02:03")), Some(3723.0));
        assert_eq!(parse_clock(&json!("1:23.5")), Some(83.5));
        assert_eq!(parse_clock(&json!("-3")), None);
        assert_eq!(parse_clock(&json!("abc")), None);
        assert_eq!(parse_clock(&json!("1:2:3:4")), None);
        assert_eq!(clock_for_filename(754.0), "12m34s");
    }

    #[test]
    fn timestamps_come_as_a_list_one_value_or_a_string() {
        assert_eq!(timestamps_from_args(&json!({"timestamps": [10, "1:00"]})), vec![10.0, 60.0]);
        assert_eq!(timestamps_from_args(&json!({"at": "0:30, 1:30"})), vec![30.0, 90.0]);
        assert_eq!(timestamps_from_args(&json!({"timestamp": 5})), vec![5.0]);
        assert!(timestamps_from_args(&json!({})).is_empty());
    }

    #[test]
    fn evenly_spaced_moments_sit_in_the_middle_of_their_slice() {
        assert_eq!(evenly_spaced(0.0, 40.0, 4), vec![5.0, 15.0, 25.0, 35.0]);
        assert_eq!(evenly_spaced(10.0, 10.0, 3), vec![10.0]);
    }

    #[test]
    fn media_kind_prefers_the_mime_type() {
        assert_eq!(media_kind_of("a.mp4", None), Some(MediaKind::Video));
        assert_eq!(media_kind_of("a.m4a", None), Some(MediaKind::Audio));
        assert_eq!(media_kind_of("a.bin", Some("audio/ogg")), Some(MediaKind::Audio));
        assert_eq!(media_kind_of("a.txt", None), None);
    }

    #[test]
    fn a_transcript_page_is_range_query_and_length_bounded() {
        let chunks = vec![
            chunk("はじめに", 0.0, 5.0),
            chunk("今日は天気の話", 5.0, 10.0),
            chunk("雨が降りそう", 10.0, 15.0),
            chunk("次は料理", 15.0, 20.0),
            chunk("カレーを作る", 20.0, 25.0),
            chunk("おわり", 25.0, 30.0),
        ];
        let all = render_transcript(&chunks, 0.0, None, None, 10_000);
        assert_eq!(all.shown, 6);
        assert!(all.text.starts_with("[0:00–0:05] はじめに"));
        assert_eq!(all.next_start, None);

        let window = render_transcript(&chunks, 12.0, Some(21.0), None, 10_000);
        assert_eq!(window.shown, 3);
        assert!(window.text.starts_with("[0:10–0:15] 雨が降りそう"));

        // A hit plus one chunk either side, with a gap marker between runs.
        let found = render_transcript(&chunks, 0.0, None, Some("天気 カレー"), 10_000);
        assert_eq!(found.selected, 6);
        let found = render_transcript(&chunks, 0.0, None, Some("はじめに"), 10_000);
        assert_eq!(found.shown, 2);
        let found = render_transcript(&chunks, 0.0, None, Some("おわり"), 10_000);
        assert_eq!(found.shown, 2);
        assert!(found.text.starts_with("[0:20–0:25] カレーを作る"));
        let apart = vec![
            chunk("A", 0.0, 1.0),
            chunk("x", 1.0, 2.0),
            chunk("y", 2.0, 3.0),
            chunk("z", 3.0, 4.0),
            chunk("B", 4.0, 5.0),
        ];
        let runs = render_transcript(&apart, 0.0, None, Some("A B"), 10_000);
        assert_eq!(runs.shown, 4);
        assert!(runs.text.contains("…"));

        // The page ends where the next line would not fit, and says where.
        let short = render_transcript(&chunks, 0.0, None, None, 40);
        assert!(short.shown >= 1 && short.shown < 6);
        assert_eq!(short.next_start, Some(chunks[short.shown].start));
    }

    #[test]
    fn the_best_moments_are_spread_out_and_in_time_order() {
        let scored = vec![(10.0, 0.9), (10.5, 0.89), (30.0, 0.5), (50.0, 0.8), (70.0, 0.1)];
        let picked = pick_best_moments(scored, 3, 2.0);
        assert_eq!(picked.iter().map(|(s, _)| *s).collect::<Vec<_>>(), vec![10.0, 30.0, 50.0]);
    }

    #[test]
    fn the_query_cut_follows_the_measured_videos() {
        // Shapes from the dev measurement in the `QUERY_*` comment.
        let absent = [0.077, 0.071, 0.066, 0.06, 0.045, 0.045, 0.044, 0.04, 0.03];
        assert!(absent.iter().all(|score| *score < query_cut(&absent)));
        let one_hit = [0.162, 0.094, 0.094, 0.093, 0.07, 0.07, 0.07, 0.06, 0.05];
        let cut = query_cut(&one_hit);
        assert!(0.162 >= cut && 0.094 < cut);
        let everywhere = [0.177, 0.174, 0.174, 0.17, 0.16, 0.155, 0.155, 0.15, 0.15];
        assert!(everywhere.iter().all(|score| *score >= query_cut(&everywhere)));
    }

    #[test]
    fn the_sidecar_sits_next_to_the_attachment() {
        assert_eq!(
            transcript_sidecar(Path::new("/pool/ai-chat-attachments/s/abc")),
            PathBuf::from("/pool/ai-chat-attachments/s/abc.transcript.json")
        );
    }
}

#[cfg(test)]
mod whisper_turn_tests {
    use super::*;

    /// AR-43: with the chat's GPU priority off, the media tool does not
    /// raise a claim of its own. It waits for a plain slot in the group like
    /// a batch worker, gives up when the batch keeps it, and gives the slot
    /// back when done.
    #[tokio::test]
    async fn with_the_priority_off_whisper_takes_a_plain_slot() {
        crate::common::env::set_for_test("AI_CHAT_GPU_PRIORITY", Some("off"));
        let state = crate::api::test_support::test_state();
        let group = "gpu-test";
        let quick = Duration::from_millis(600);

        // A batch worker holds the group: the tool waits, then gives up.
        assert!(state.task_queue.acquire_slot(group, "batch", 1, 60).unwrap().is_some());
        let refused = WhisperTurn::take(&state, group, &Progress::Silent, quick).await;
        assert!(refused.is_err());
        assert!(!state.task_queue.group_priority_active(group).unwrap(), "no claim was raised");
        state.task_queue.release_slot(group, "batch").unwrap();

        // Free: the tool holds the slot, so a batch worker cannot take it.
        let turn = WhisperTurn::take(&state, group, &Progress::Silent, quick).await.unwrap();
        assert!(matches!(turn, WhisperTurn::Slot { .. }));
        assert!(state.task_queue.acquire_slot(group, "batch", 1, 60).unwrap().is_none());
        drop(turn);
        assert!(state.task_queue.acquire_slot(group, "batch", 1, 60).unwrap().is_some());
        crate::common::env::set_for_test("AI_CHAT_GPU_PRIORITY", None);
    }
}

#[cfg(test)]
mod media_overview_tests {
    use super::*;

    /// A whisper service that answers one chunk per second of the audio it
    /// is sent, and counts the transcriptions.
    async fn fake_whisper(calls: std::sync::Arc<std::sync::atomic::AtomicUsize>) -> String {
        use axum::routing::{get, post};
        let app = axum::Router::new()
            .route(
                "/api/ai/transcribe",
                post(move |mut multipart: axum::extract::Multipart| {
                    let calls = calls.clone();
                    async move {
                        calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        let mut bytes = Vec::new();
                        while let Ok(Some(field)) = multipart.next_field().await {
                            bytes = field.bytes().await.unwrap_or_default().to_vec();
                        }
                        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "fake-whisper").unwrap();
                        let audio = dir.path().join("audio.flac");
                        std::fs::write(&audio, &bytes).unwrap();
                        let seconds = probe_media(&audio).await.and_then(|probe| probe.duration).unwrap_or(0.0);
                        let chunks: Vec<Value> = (0..seconds.round() as usize)
                            .map(|n| json!({"text": format!("s{n}"), "start": n as f64, "end": n as f64 + 1.0}))
                            .collect();
                        axum::Json(json!({"text": "spoken", "chunks": chunks}))
                    }
                }),
            )
            .route("/api/ai/status", get(|| async { axum::Json(json!({})) }))
            .route("/api/ai/unload", post(|| async { "" }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}")
    }

    fn sine(path: &Path, seconds: u32, piped_webm: bool) {
        let mut command = std::process::Command::new("ffmpeg");
        command.args(["-v", "quiet", "-f", "lavfi", "-i", &format!("sine=frequency=440:duration={seconds}")]);
        if piped_webm {
            // Written to a pipe, a WebM has no duration in its header, like a
            // recording made in the browser.
            command.args(["-c:a", "libopus", "-f", "webm", "pipe:1"]);
            let output = command.output().unwrap();
            std::fs::write(path, output.stdout).unwrap();
        } else {
            command.arg("-y").arg(path);
            assert!(command.status().unwrap().success());
        }
    }

    /// PA-200 / PA-250: a file longer than the cap is transcribed a fixed
    /// section at a time and each section is reused by the pages inside it;
    /// one whose length is unknown gets at most the cap, and is kept whole
    /// when it turns out shorter.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn long_files_go_a_section_at_a_time() {
        crate::common::env::set_for_test("AI_CHAT_TRANSCRIBE_MAX_SECONDS", Some("2"));
        let calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let whisper = fake_whisper(calls.clone()).await;
        let state = crate::api::test_support::test_state();
        let mut config = state.config_store.load().unwrap().unwrap_or_default();
        config.ai_endpoints =
            Some(json!([{"service": "whisper", "url": whisper, "group": "gpu-test"}]).to_string());
        config.whisper_transcription_enabled = Some(true);
        state.config_store.save(&config).unwrap();
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "pa200").unwrap();
        let source = |name: &str, path: PathBuf| MediaSource {
            target: format!("attachment:{name}"),
            name: name.to_string(),
            local_path: path,
            kind: MediaKind::Audio,
            origin: MediaOrigin::Attachment { id: name.to_string() },
        };
        let count = || calls.load(std::sync::atomic::Ordering::SeqCst);

        // 5 seconds, cap 2: sections [0,2) [2,4) [4,5).
        let long = dir.path().join("long.wav");
        sine(&long, 5, false);
        let long = source("long", long);
        let probe = probe_media(&long.local_path).await;
        let first = obtain_transcript(&state, &long, probe.as_ref(), Some((0.5, 1.5)), &Progress::Silent).await.unwrap();
        assert_eq!(first.section, Some((0.0, 2.0)));
        let again = obtain_transcript(&state, &long, probe.as_ref(), Some((1.0, 2.0)), &Progress::Silent).await.unwrap();
        assert_eq!((again.section, count()), (Some((0.0, 2.0)), 1), "the next page reuses the section");
        let later = obtain_transcript(&state, &long, probe.as_ref(), Some((4.2, 5.0)), &Progress::Silent).await.unwrap();
        assert_eq!((later.section, count()), (Some((4.0, 5.0)), 2));
        assert!(later.result.chunks.iter().all(|chunk| chunk.start >= 4.0), "{:?}", later.result.chunks);

        // Unknown length, longer than the cap: the first 2 seconds only.
        let unknown = dir.path().join("rec.webm");
        sine(&unknown, 3, true);
        let unknown = source("rec", unknown);
        let probe = probe_media(&unknown.local_path).await;
        assert!(probe.as_ref().and_then(|probe| probe.duration).is_none(), "the recording has no length");
        let part = obtain_transcript(&state, &unknown, probe.as_ref(), None, &Progress::Silent).await.unwrap();
        assert_eq!(part.section, Some((0.0, 2.0)));
        assert!(part.result.chunks.len() <= 2, "{:?}", part.result.chunks);

        // Unknown length, shorter than the cap: that was all of it, kept.
        crate::common::env::set_for_test("AI_CHAT_TRANSCRIBE_MAX_SECONDS", Some("10"));
        let short = dir.path().join("memo.webm");
        sine(&short, 3, true);
        let short = source("memo", short);
        let probe = probe_media(&short.local_path).await;
        let whole = obtain_transcript(&state, &short, probe.as_ref(), None, &Progress::Silent).await.unwrap();
        assert_eq!(whole.section, None);
        let stored = obtain_transcript(&state, &short, probe.as_ref(), None, &Progress::Silent).await.unwrap();
        assert!(matches!(stored.origin, TranscriptOrigin::Stored));
        crate::common::env::set_for_test("AI_CHAT_TRANSCRIBE_MAX_SECONDS", None);
    }

    /// PA-198: a file is described as audio / video only when ffprobe finds
    /// a stream in it — TypeScript in a `.ts` file is read as text.
    #[tokio::test]
    async fn only_a_file_with_a_stream_is_media() {
        let state = crate::api::test_support::test_state();
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "pa198").unwrap();
        let source = dir.path().join("app.ts");
        std::fs::write(&source, "export const answer: number = 42;\n").unwrap();
        let inode = crate::api::test_support::make_inode(30, 1, "app.ts", FileKind::File, 1000);
        assert!(media_overview(&state, &inode, &source, "/app.ts").await.is_none());

        let wav = dir.path().join("tone.wav");
        let made = std::process::Command::new("ffmpeg")
            .args(["-v", "quiet", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-y"])
            .arg(&wav)
            .status()
            .unwrap();
        assert!(made.success());
        let inode = crate::api::test_support::make_inode(31, 1, "tone.wav", FileKind::File, 1000);
        let overview = media_overview(&state, &inode, &wav, "/tone.wav").await.expect("audio");
        assert!(overview.contains("音声"), "{overview}");
    }
}

#[cfg(test)]
mod se60_tests {
    use super::*;
    use crate::common::http::{endless_server, AI_STATUS_MAX_BYTES};

    /// SE-60: whisper's `/api/ai/status` is read up to the status limit.
    #[tokio::test]
    async fn an_endless_whisper_status_is_cut_at_the_limit() {
        let state = crate::api::test_support::test_state();
        let server = endless_server::serve().await;
        let whisper: AiEndpoint = serde_json::from_value(
            json!({"service": "whisper", "url": server.url, "group": "gpu1"}),
        )
        .unwrap();
        assert!(!endless_server::within(whisper_busy(&state, &whisper)).await);
        server.assert_read_at_most(AI_STATUS_MAX_BYTES);
    }
}

