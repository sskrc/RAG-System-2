//! Audio / video uploaded ahead of the message that sends it
//! (chat-media-input-2026-09-25.md 3-A, 3-C).
//!
//! Images and documents ride in the chat request as data URLs, capped at
//! 12 MB. A phone video is ten times that, so media takes its own road: the
//! composer streams the file here, gets an id back, and the chat request
//! names the id. The file waits under the uploader's uid until the turn that
//! sends it files it under the conversation, keeping the id -- the model is
//! told `chat:<id>` before the message row exists.
//!
//! Transcription starts the moment the upload lands (the user asked for
//! exactly that, and it is the rule for every derivative: made by the upload,
//! never by a request for it). By the time the message is typed the words
//! are usually ready.

use super::*;
use crate::common::media_probe::probe_media;
use axum::extract::Multipart;

/// Staged uploads nobody sent are deleted after this long.
const STAGED_TTL_SECONDS: i64 = 24 * 3600;

/// How many recordings one user may have on their way at once. The composer
/// sends them one by one as the user picks them, a few at a time is its use.
const MAX_UPLOADS_AT_ONCE: usize = 3;

/// How many recordings one user may have waiting to be sent: each is up to
/// the size limit and stays a day.
const MAX_STAGED_UPLOADS: usize = 24;

fn max_upload_bytes() -> u64 {
    crate::common::env::env_positive_u64(
        "AI_CHAT_MEDIA_ATTACHMENT_MAX_BYTES",
        2 * 1024 * 1024 * 1024,
    )
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct UploadMeta {
    name: String,
    mime: String,
    size: u64,
    uid: u32,
    created_at: i64,
}

/// A recording sent ahead of its message (`ports::StagedFile`).
pub(super) type StagedUpload = super::ports::StagedFile;

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or(0)
}

/// Ids are ours (a simple uuid); anything else is somebody building a path.
pub(super) fn valid_upload_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|ch| ch.is_ascii_hexdigit())
}

/// One pool (the first online one) is enough for a file that is either sent
/// within the day or thrown away.
fn upload_dir(storage: &crate::storage::Storage, uid: u32) -> Option<PathBuf> {
    storage
        .area_dirs(crate::storage::PoolArea::ChatUploads)
        .into_iter()
        .next()
        .map(|root| root.join(uid.to_string()))
}

fn meta_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.json"))
}

pub(super) fn staged_upload(storage: &crate::storage::Storage, uid: u32, id: &str) -> Option<StagedUpload> {
    if !valid_upload_id(id) {
        return None;
    }
    let dir = upload_dir(storage, uid)?;
    let path = dir.join(id);
    if !path.is_file() {
        return None;
    }
    let meta: UploadMeta = serde_json::from_slice(&std::fs::read(meta_path(&dir, id)).ok()?).ok()?;
    if meta.uid != uid {
        return None;
    }
    Some(StagedUpload {
        path,
        name: meta.name,
        mime: meta.mime,
        size: meta.size,
    })
}

// ---------------------------------------------------------------------
// The background transcription's state, for the chip in the composer
// ---------------------------------------------------------------------

#[derive(Debug, Clone)]
enum UploadJob {
    Running(String),
    Failed(String),
}

/// The uploads' transcriptions running or failed, by upload id. In the
/// chat's state; the transcription's progress holds a handle to it.
#[derive(Clone, Default)]
pub(super) struct UploadJobs(Arc<parking_lot::Mutex<HashMap<String, UploadJob>>>);

impl UploadJobs {
    pub(super) fn note_progress(&self, id: &str, message: &str) {
        self.0.lock().insert(id.to_string(), UploadJob::Running(message.to_string()));
    }
}

fn spawn_upload_transcription(state: ChatContext, uid: u32, id: String) {
    let jobs = state.chat.uploads.clone();
    jobs.note_progress(&id, "文字起こしを待っています");
    tokio::spawn(async move {
        let outcome = async {
            let source = resolve_media_source(&state, uid, None, &super::chat_files::reference(&id)).await?;
            let probe = probe_media(&source.local_path).await;
            obtain_transcript(
                &state,
                &source,
                probe.as_ref(),
                None,
                &Progress::Upload { id: id.clone(), jobs: jobs.clone() },
            )
            .await
        }
        .await;
        let mut jobs = jobs.0.lock();
        match outcome {
            Ok(_) => {
                jobs.remove(&id);
            }
            Err(error) => {
                tracing::info!(upload_id = id, %error, "chat upload: transcription did not finish");
                jobs.insert(id, UploadJob::Failed(error));
            }
        }
    });
}

/// Where the transcript of attachment `id` stands: a sidecar next to the
/// bytes (staged or filed) means it is done.
pub(crate) fn upload_status(state: &ChatContext, uid: u32, id: &str) -> Option<Value> {
    let media_path = match state.app.ai_chat_store.get_attachment(id, uid).ok().flatten() {
        Some((session_id, row)) => state
            .app.storage
            .ai_chat_attachment_paths(&session_id, &row.id)
            .into_iter()
            .find(|path| path.exists())?,
        None => staged_upload(&state.app.storage, uid, id)?.path,
    };
    if let Some(stored) = std::fs::read(transcript_sidecar(&media_path))
        .ok()
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
        .and_then(|payload| crate::common::transcription::transcription_from_stored(&payload))
    {
        return Some(json!({
            "transcript": "ready",
            "chunks": stored.chunks.len(),
            "chars": stored.text.chars().count(),
        }));
    }
    Some(match state.chat.uploads.0.lock().get(id) {
        Some(UploadJob::Running(message)) => json!({"transcript": "running", "detail": message}),
        Some(UploadJob::Failed(error)) => json!({"transcript": "failed", "detail": error}),
        None => json!({"transcript": "none"}),
    })
}

/// Every hour, drop every uid's staged uploads that were never sent. The
/// only sweep used to run for a uid when that same uid uploaded again, so a
/// 2 GiB video its owner never sent — and never followed with another —
/// stayed forever (PA-199).
pub(crate) async fn run_staged_upload_sweeper(state: ChatContext) {
    let mut every_hour = tokio::time::interval(Duration::from_secs(3600));
    loop {
        every_hour.tick().await;
        for root in state.app.storage.area_dirs(crate::storage::PoolArea::ChatUploads) {
            let Ok(mut uids) = fs::read_dir(&root).await else {
                continue;
            };
            while let Ok(Some(uid_dir)) = uids.next_entry().await {
                if uid_dir.file_type().await.map(|kind| kind.is_dir()).unwrap_or(false) {
                    sweep_stale_uploads(&uid_dir.path()).await;
                }
            }
        }
    }
}

/// Drop this uid's staged uploads that were never sent.
async fn sweep_stale_uploads(dir: &Path) {
    let Ok(mut entries) = fs::read_dir(dir).await else {
        return;
    };
    let cutoff = std::time::SystemTime::now()
        - Duration::from_secs(STAGED_TTL_SECONDS as u64);
    while let Ok(Some(entry)) = entries.next_entry().await {
        let Ok(metadata) = entry.metadata().await else {
            continue;
        };
        if metadata.modified().map(|modified| modified < cutoff).unwrap_or(false) {
            let _ = fs::remove_file(entry.path()).await;
        }
    }
}

/// The users' uploads in flight, by uid: the places they have taken
/// ([`MAX_UPLOADS_AT_ONCE`]). In the chat's state.
#[derive(Default)]
pub(super) struct UploadSlots(Arc<parking_lot::Mutex<HashMap<u32, usize>>>);

/// One place of a user's, given back when it is dropped however the upload
/// ended: finished, refused, or dropped with its connection.
pub(super) struct UploadSlot {
    slots: Arc<parking_lot::Mutex<HashMap<u32, usize>>>,
    uid: u32,
}

impl UploadSlots {
    fn take(&self, uid: u32) -> Option<UploadSlot> {
        let mut slots = self.0.lock();
        let taken = slots.entry(uid).or_insert(0);
        if *taken >= MAX_UPLOADS_AT_ONCE {
            return None;
        }
        *taken += 1;
        Some(UploadSlot { slots: self.0.clone(), uid })
    }
}

impl Drop for UploadSlot {
    fn drop(&mut self) {
        let mut slots = self.slots.lock();
        if let Some(taken) = slots.get_mut(&self.uid) {
            *taken = taken.saturating_sub(1);
            if *taken == 0 {
                slots.remove(&self.uid);
            }
        }
    }
}

/// What a user's staged recordings hold: their bytes (the partial ones too,
/// but not `skip`, the one being written) and how many of them are waiting.
async fn staged_held(dir: &Path, skip: Option<&Path>) -> (u64, usize) {
    let (mut bytes, mut waiting) = (0u64, 0usize);
    let Ok(mut entries) = fs::read_dir(dir).await else {
        return (0, 0);
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        if skip.is_some_and(|skip| skip == entry.path()) {
            continue;
        }
        let Ok(meta) = entry.metadata().await else { continue };
        if !meta.is_file() {
            continue;
        }
        bytes = bytes.saturating_add(meta.len());
        // An id has no extension; `.part` and `.json` are its companions.
        if !entry.file_name().to_string_lossy().contains('.') {
            waiting += 1;
        }
    }
    (bytes, waiting)
}

/// What one user may hold in the chat's files, in all, as the settings say
/// (`None`: no limit).
pub(super) fn chat_files_limit(state: &ChatContext) -> Option<u64> {
    match state.settings.current().ai_chat_files_max_bytes_per_user {
        0 => None,
        limit => Some(limit),
    }
}

/// What `uid` holds in the chat's files now: the recordings waiting to be
/// sent (less `skip`) and what their conversations hold.
pub(super) async fn chat_files_held(state: &ChatContext, uid: u32, skip: Option<&Path>) -> Result<u64, String> {
    let staged = match upload_dir(&state.app.storage, uid) {
        Some(dir) => staged_held(&dir, skip).await.0,
        None => 0,
    };
    let filed = state.app.ai_chat_store.attachment_bytes_of(uid).map_err(|error| error.to_string())?;
    Ok(staged.saturating_add(filed))
}

/// The refusals of the per-user limits, in both languages: the page shows
/// the words as they are.
fn too_many_at_once() -> String {
    format!(
        "同時に送れる録音は {MAX_UPLOADS_AT_ONCE} 件までです。終わってからやり直してください / \
         At most {MAX_UPLOADS_AT_ONCE} recordings can be sent at once; wait for one to finish"
    )
}

fn too_many_waiting() -> String {
    format!(
        "送信を待つ録音が {MAX_STAGED_UPLOADS} 件に達しています。送るか消してからやり直してください / \
         {MAX_STAGED_UPLOADS} recordings are already waiting to be sent; send or remove some first"
    )
}

pub(crate) fn chat_files_full() -> String {
    "チャットに置けるファイルの合計が上限に達しています。古い会話の添付を消してからやり直してください / \
     The files you hold in the chat have reached the limit; delete attachments of old conversations and try again"
        .to_string()
}

/// Why an upload was not taken.
#[derive(Debug)]
pub(crate) enum UploadRefusal {
    /// Too many at once, or waiting, for this user.
    TooMany(String),
    /// The user's chat files are at their limit.
    Quota(String),
    /// No pool to put it in.
    Unavailable(String),
    BadRequest(String),
    /// Not an audio or video file.
    NotMedia(String),
    TooLarge(String),
    /// The pool is at its free-space floor (SE-58).
    StorageFull(crate::common::disk_floor::StorageFull),
    Internal(String),
}

impl From<crate::common::disk_floor::StorageFull> for UploadRefusal {
    fn from(full: crate::common::disk_floor::StorageFull) -> Self {
        Self::StorageFull(full)
    }
}

/// `POST /ai/chat/uploads`: one multipart `file`, streamed to disk.
pub(crate) async fn receive_upload(
    state: ChatContext,
    uid: u32,
    mut multipart: Multipart,
) -> Result<Value, UploadRefusal> {
    let dir = upload_dir(&state.app.storage, uid).ok_or_else(|| {
        UploadRefusal::Unavailable("no storage pool for uploads".to_string())
    })?;
    fs::create_dir_all(&dir)
        .await
        .map_err(|error| UploadRefusal::Internal(error.to_string()))?;
    sweep_stale_uploads(&dir).await;

    // The user's own places: held until this upload ends, however it ends.
    let _slot = state.chat.upload_slots.take(uid).ok_or_else(|| UploadRefusal::TooMany(too_many_at_once()))?;
    let limit = max_upload_bytes();
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|error| UploadRefusal::BadRequest(error.to_string()))?
    {
        if field.name() != Some("file") {
            continue;
        }
        let name = field
            .file_name()
            .map(|name| name.trim().to_string())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| "media".to_string());
        let mime = field
            .content_type()
            .map(str::to_string)
            .filter(|mime| !mime.is_empty() && mime != "application/octet-stream")
            .or_else(|| crate::common::media_types::content_type_for_name_opt(&name))
            .unwrap_or_else(|| "application/octet-stream".to_string());
        let Some(kind) = media_kind_of(&name, Some(&mime)) else {
            return Err(UploadRefusal::NotMedia(format!("{name} は音声・動画ファイルではありません")));
        };
        let id = Uuid::new_v4().simple().to_string();
        // Removed however the upload ends — a dropped connection drops this
        // future, and the `.part` used to stay (PA-199).
        let partial = crate::common::scratch::ScratchPath::new(dir.join(format!("{id}.part")));
        // What this user may still add, before the first byte: how many wait,
        // and what their files come to in all (46b).
        let room = match chat_files_limit(&state) {
            None => u64::MAX,
            Some(max) => {
                let (_, waiting) = staged_held(&dir, None).await;
                if waiting >= MAX_STAGED_UPLOADS {
                    return Err(UploadRefusal::TooMany(too_many_waiting()));
                }
                let held = chat_files_held(&state, uid, None).await.map_err(UploadRefusal::Internal)?;
                match max.saturating_sub(held) {
                    0 => return Err(UploadRefusal::Quota(chat_files_full())),
                    room => room,
                }
            }
        };
        // The disk is the pool's, not the upload staging area's: measured
        // where the bytes land, before the first one (SE-58).
        let mut floor = crate::common::disk_floor::DiskFloor::enter_at(dir.clone(), 0)?;
        let mut file = fs::File::create(partial.path())
            .await
            .map_err(|error| UploadRefusal::Internal(error.to_string()))?;
        let mut size: u64 = 0;
        loop {
            let chunk = match field.chunk().await {
                Ok(Some(chunk)) => chunk,
                Ok(None) => break,
                Err(error) => {
                    return Err(UploadRefusal::BadRequest(error.to_string()));
                }
            };
            size += chunk.len() as u64;
            if size > limit {
                drop(file);
                return Err(UploadRefusal::TooLarge(format!("添付できる音声・動画は {} バイトまでです", limit)));
            }
            if size > room {
                drop(file);
                return Err(UploadRefusal::Quota(chat_files_full()));
            }
            floor.wrote(chunk.len() as u64)?;
            if let Err(error) = file.write_all(&chunk).await {
                return Err(UploadRefusal::Internal(error.to_string()));
            }
        }
        file.flush()
            .await
            .map_err(|error| UploadRefusal::Internal(error.to_string()))?;
        drop(file);
        // Looked at again where it ends: uploads that were on their way
        // together each saw the same room at their start.
        if let Some(max) = chat_files_limit(&state) {
            let held = chat_files_held(&state, uid, Some(partial.path())).await.map_err(UploadRefusal::Internal)?;
            if held.saturating_add(size) > max {
                return Err(UploadRefusal::Quota(chat_files_full()));
            }
        }
        let path = dir.join(&id);
        fs::rename(partial.path(), &path)
            .await
            .map_err(|error| UploadRefusal::Internal(error.to_string()))?;
        // Renamed into place: nothing left for the guard.
        let _ = partial.keep();
        let meta = UploadMeta {
            name: name.clone(),
            mime: mime.clone(),
            size,
            uid,
            created_at: now_secs(),
        };
        fs::write(meta_path(&dir, &id), serde_json::to_vec(&meta).unwrap_or_default())
            .await
            .map_err(|error| UploadRefusal::Internal(error.to_string()))?;

        let probe = probe_media(&path).await;
        spawn_upload_transcription(state.clone(), uid, id.clone());
        return Ok(json!({
            "upload_id": id,
            "name": name,
            "mime": mime,
            "size": size,
            "kind": match kind { MediaKind::Audio => "audio", MediaKind::Video => "video" },
            "duration": probe.as_ref().and_then(|probe| probe.duration),
            "has_video": probe.as_ref().map(|probe| probe.has_video()),
        }));
    }
    Err(UploadRefusal::BadRequest("multipart field 'file' is required".to_string()))
}

/// Move a staged upload under its conversation and give it its row.
///
/// The row keeps the upload's id, so `chat:<id>` -- already in the
/// prompt -- keeps pointing at it. The transcript sidecar moves with it.
/// Returns false when there was nothing staged under that id for this uid.
pub(super) async fn file_staged_upload(
    state: &ChatContext,
    uid: u32,
    session_id: &str,
    message_id: &str,
    position: i64,
    id: &str,
) -> bool {
    let Some(staged) = staged_upload(&state.app.storage, uid, id) else {
        return false;
    };
    let Some(target) = state
        .app.storage
        .ai_chat_attachment_paths(session_id, id)
        .into_iter()
        .next()
    else {
        return false;
    };
    if let Some(parent) = target.parent() {
        if let Err(error) = fs::create_dir_all(parent).await {
            tracing::warn!(?parent, %error, "chat upload: creating the session dir failed");
            return false;
        }
    }
    if let Err(error) = move_file(&staged.path, &target).await {
        tracing::warn!(upload_id = id, %error, "chat upload: filing the media failed");
        return false;
    }
    let sidecar = transcript_sidecar(&staged.path);
    if sidecar.exists() {
        let _ = move_file(&sidecar, &transcript_sidecar(&target)).await;
    }
    if let Some(dir) = upload_dir(&state.app.storage, uid) {
        let _ = fs::remove_file(meta_path(&dir, id)).await;
    }
    if let Err(error) = state.app.ai_chat_store.add_attachment_with_id(
        id,
        message_id,
        position,
        "document",
        &staged.name,
        &staged.mime,
        staged.size as i64,
    ) {
        tracing::warn!(upload_id = id, %error, "chat upload: recording the attachment failed");
        return false;
    }
    true
}

/// `rename`, or copy and delete when the two paths are on different devices.
/// The copy writes bytes to the other disk, so it is held to that disk's
/// free-space floor first, as an upload is (open-research-priority-fixes-2026-10-26.md).
async fn move_file(from: &Path, to: &Path) -> std::io::Result<()> {
    match fs::rename(from, to).await {
        Ok(()) => Ok(()),
        Err(_) => {
            let size = fs::metadata(from).await?.len();
            let dir = to.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("."));
            let _room = crate::common::disk_floor::admit_server_write(dir, size)
                .map_err(|full| std::io::Error::new(std::io::ErrorKind::StorageFull, full.to_string()))?;
            fs::copy(from, to).await?;
            fs::remove_file(from).await
        }
    }
}

/// Transcript text inlined into the prompt for an attached recording. Past
/// this the model gets the opening and is told how to read on: the block is
/// part of the message the history re-sends on every later turn.
const INLINE_TRANSCRIPT_CHARS: usize = 6_000;

/// The prompt block for one attached recording: what it is, how to refer to
/// it, and its words -- waiting for the transcription the upload started.
pub(super) async fn media_attachment_block(
    state: &ChatContext,
    uid: u32,
    id: &str,
    progress: &Progress,
) -> String {
    let target = super::chat_files::reference(id);
    let source = match resolve_media_source(state, uid, None, &target).await {
        Ok(source) => source,
        Err(error) => return format!("添付ファイル ({target}): 読めませんでした ({error})"),
    };
    let probe = probe_media(&source.local_path).await;
    let mut lines = vec![
        format!("添付ファイル: {}", source.name),
        format!(
            "種類: {}",
            describe_media(source.kind, probe.as_ref())
        ),
        format!(
            "参照: {target} (media_transcript{} の target にそのまま使えます)",
            if source.kind == MediaKind::Video { " / video_frames" } else { "" }
        ),
    ];
    match obtain_transcript(state, &source, probe.as_ref(), None, progress).await {
        Ok(transcript) if transcript.result.text.trim().is_empty() => {
            lines.push("文字起こし: 音声から言葉を検出できませんでした。".to_string());
        }
        Ok(transcript) => {
            let rendered = render_transcript(
                &transcript.result.chunks,
                0.0,
                None,
                None,
                INLINE_TRANSCRIPT_CHARS,
            );
            lines.push(format!(
                "文字起こし ({} / 全 {} 区間):",
                transcript.describe(),
                transcript.result.chunks.len()
            ));
            if rendered.shown == 0 {
                lines.push(trim_text(transcript.result.text.trim(), INLINE_TRANSCRIPT_CHARS));
            } else {
                lines.push(rendered.text);
            }
            if let Some(next) = rendered.next_start {
                lines.push(format!(
                    "(ここまで。続きは media_transcript target={target} start={} で読めます)",
                    format_clock(next)
                ));
            }
        }
        Err(error) => lines.push(format!(
            "文字起こし: できませんでした ({error})。必要なら media_transcript target={target} で区間を指定して試してください。"
        )),
    }
    if source.kind == MediaKind::Video {
        lines.push(format!(
            "画面を確かめるときは video_frames target={target} で、発話の時刻や timestamps を指定してフレームを取ってください。"
        ));
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stores::ai_chat_store::{MessageRole, MessageStatus};

    #[test]
    fn only_our_own_ids_name_a_staged_file() {
        assert!(valid_upload_id("0123456789abcdef0123456789abcdef"));
        assert!(!valid_upload_id(""));
        assert!(!valid_upload_id("../1000/abc"));
        assert!(!valid_upload_id("abc.json"));
    }

    async fn media_upload(
        state: &ChatContext,
        uid: u32,
        size: usize,
    ) -> Result<Value, UploadRefusal> {
        use axum::extract::FromRequest;
        let mut body = b"--b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.mp3\"\r\nContent-Type: audio/mpeg\r\n\r\n".to_vec();
        body.extend(std::iter::repeat_n(0u8, size));
        body.extend_from_slice(b"\r\n--b--\r\n");
        let request = axum::http::Request::post("/")
            .header("content-type", "multipart/form-data; boundary=b")
            .body(axum::body::Body::from(body))
            .unwrap();
        let multipart = Multipart::from_request(request, &()).await.unwrap();
        receive_upload(state.clone(), uid, multipart).await
    }

    /// SE-58: the chat's media upload keeps the free-space floor the other
    /// uploads keep (SC-40): refused with 507 before a byte is written, and
    /// nothing is left in the pool, not even the `.part`.
    #[tokio::test]
    async fn a_media_upload_keeps_the_disks_floor() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        {
            let _floor = crate::common::disk_floor::FloorForTest::set(1 << 60);
            let refused = media_upload(&state, 1000, 1024).await.unwrap_err();
            assert!(matches!(refused, UploadRefusal::StorageFull(_)), "{refused:?}");
            let left: Vec<_> = std::fs::read_dir(pool.join("ai-chat-uploads/1000"))
                .map(|entries| entries.flatten().map(|entry| entry.file_name()).collect())
                .unwrap_or_default();
            assert!(left.is_empty(), "nothing is kept: {left:?}");
        }
        // Above the floor it is taken as before.
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let taken = media_upload(&state, 1000, 1024).await.unwrap();
        let id = taken["upload_id"].as_str().unwrap();
        assert_eq!(std::fs::metadata(pool.join("ai-chat-uploads/1000").join(id)).unwrap().len(), 1024);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SE-58: an upload that finds the disk above the floor at its start and
    /// under it a little way into the body is stopped there (507), and what
    /// it wrote is not kept. The disk is scripted: room at the start, none at
    /// the first look while the body is written.
    #[tokio::test]
    async fn a_media_upload_is_stopped_when_the_disk_reaches_the_floor_while_it_is_written() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let _looks = crate::common::disk_floor::LooksForTest::set(1, &[1 << 40, 0]);
        let refused = media_upload(&state, 1000, 4096).await.unwrap_err();
        assert!(matches!(refused, UploadRefusal::StorageFull(_)), "{refused:?}");
        let left: Vec<_> = std::fs::read_dir(pool.join("ai-chat-uploads/1000"))
            .map(|entries| entries.flatten().map(|entry| entry.file_name()).collect())
            .unwrap_or_default();
        assert!(left.is_empty(), "the part is not kept: {left:?}");
        let _ = std::fs::remove_dir_all(&pool);
    }

    fn set_chat_files_limit(state: &ChatContext, bytes: u64) {
        let mut layer = state.app.settings.stored();
        layer.ai_chat_files_max_bytes_per_user = Some(bytes);
        state.app.settings.save(&layer).unwrap();
    }

    /// 46b: what one user holds in the chat's files is limited: the next
    /// upload is refused (507) when it would pass it, before and in the body,
    /// nothing of it is left, another user is not held up, the files the
    /// conversations hold count too, and 0 is no limit.
    #[tokio::test]
    async fn a_users_chat_files_are_limited_in_all() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        set_chat_files_limit(&state, 3000);
        // Two recordings waiting already (written as an upload leaves them),
        // 2048 bytes of 3000.
        let dir = pool.join("ai-chat-uploads/1000");
        std::fs::create_dir_all(&dir).unwrap();
        for index in 0..2 {
            std::fs::write(dir.join(format!("{index:032x}")), vec![0u8; 1024]).unwrap();
        }
        let refused = media_upload(&state, 1000, 1024).await.unwrap_err();
        assert!(matches!(refused, UploadRefusal::Quota(_)), "{refused:?}");
        let left: Vec<String> = std::fs::read_dir(pool.join("ai-chat-uploads/1000"))
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        assert!(left.iter().all(|name| !name.ends_with(".part")), "no partial file is left: {left:?}");
        let other = media_upload(&state, 1001, 1024).await.expect("another user is not held up");
        assert_eq!(other["size"], 1024);
        // What a conversation holds counts toward the same limit.
        let session = state.app.ai_chat_store.create_session(1002, None, None).unwrap();
        let (message, _) = state
            .app.ai_chat_store
            .append_message(&session.id, 1002, MessageRole::User, "x", None, MessageStatus::Complete, false)
            .unwrap();
        state.app.ai_chat_store.add_attachment(&message, 0, "document", "big.pdf", "application/pdf", 2500, false, None).unwrap();
        let refused = media_upload(&state, 1002, 1024).await.unwrap_err();
        assert!(matches!(refused, UploadRefusal::Quota(_)), "{refused:?}");
        set_chat_files_limit(&state, 0);
        let refused = media_upload(&state, 1002, 1024).await;
        assert!(!matches!(refused, Err(UploadRefusal::Quota(_))), "0 is no limit: {refused:?}");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// 46b: only so many recordings are on their way at once for one user,
    /// and only so many wait to be sent; the place a refused or finished
    /// upload held is given back.
    #[tokio::test]
    async fn a_user_has_only_so_many_uploads_on_their_way_and_waiting() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let held: Vec<UploadSlot> = (0..MAX_UPLOADS_AT_ONCE).map(|_| state.chat.upload_slots.take(1000).unwrap()).collect();
        assert!(state.chat.upload_slots.take(1000).is_none());
        assert!(state.chat.upload_slots.take(1001).is_some(), "another user has their own places");
        let refused = media_upload(&state, 1000, 16).await.unwrap_err();
        assert!(matches!(refused, UploadRefusal::TooMany(_)), "{refused:?}");
        drop(held);
        let again = state.chat.upload_slots.take(1000);
        assert!(again.is_some(), "the places are given back");
        drop(again);
        assert!(state.chat.upload_slots.0.lock().is_empty(), "nothing is kept for a user with none");

        let dir = pool.join("ai-chat-uploads/1003");
        std::fs::create_dir_all(&dir).unwrap();
        for index in 0..MAX_STAGED_UPLOADS {
            std::fs::write(dir.join(format!("{index:032x}")), b"x").unwrap();
        }
        let refused = media_upload(&state, 1003, 16).await.unwrap_err();
        assert!(matches!(refused, UploadRefusal::TooMany(_)), "{refused:?}");
        std::fs::remove_file(dir.join(format!("{:032x}", 0))).unwrap();
        let after = media_upload(&state, 1003, 16).await;
        assert!(!matches!(after, Err(UploadRefusal::TooMany(_))), "one sent makes room: {after:?}");
        let _ = std::fs::remove_dir_all(&pool);
    }
}
