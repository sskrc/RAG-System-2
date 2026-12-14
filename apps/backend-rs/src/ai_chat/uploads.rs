//! Files uploaded ahead of the message that sends them
//! (chat-media-input-2026-09-25.md 3-A, chat-attachments-documents-office-2026-11-29.md A1).
//!
//! Small text and small pictures ride in the chat request (as words and data
//! URLs). Everything else -- a recording, a document of any size, a picture
//! past the request's size, a file of any other kind -- takes this road: the
//! composer streams the file here, gets an id back, and the chat request
//! names the id. The file waits under the uploader's uid until the turn that
//! sends it files it under the conversation, keeping the id -- the model is
//! told `chat:<id>` before the message row exists.
//!
//! One file is held to `AI_CHAT_ATTACHMENT_MAX_BYTES` (5 GiB, as one file of
//! the engine's store), and what a user holds in all to the chat files'
//! limit per user: the user asked that a file be taken until that is reached.

use super::*;
use crate::common::media_probe::probe_media;
use axum::extract::Multipart;

/// Staged uploads nobody sent are deleted after this long.
const STAGED_TTL_SECONDS: i64 = 24 * 3600;

/// How many files one user may have on their way at once. The composer
/// sends them this many at a time, the rest after.
const MAX_UPLOADS_AT_ONCE: usize = 3;

/// The most one file may be (`AI_CHAT_ATTACHMENT_MAX_BYTES`, 5 GiB).
pub(super) fn max_upload_bytes() -> u64 {
    crate::common::env::env_positive_u64("AI_CHAT_ATTACHMENT_MAX_BYTES", 5 * 1024 * 1024 * 1024)
}

/// What a file sent ahead is, as the turn treats it: a recording (read by
/// the router's tools), a picture (shown to the model as a converted copy),
/// a document (its words go in the message), text (its start goes in the
/// message), or any other file (named to the model, for its tools).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum StagedKind {
    Media(MediaKind),
    Image,
    Document,
    Text,
    File,
}

impl StagedKind {
    pub(super) fn of(name: &str, mime: &str) -> Self {
        if let Some(kind) = media_kind_of(name, Some(mime)) {
            return Self::Media(kind);
        }
        let ext = file_ext_lower(name);
        let mime = mime.trim().to_ascii_lowercase();
        if mime.starts_with("image/") || crate::common::media_types::ext_info(&ext).is_some_and(|row| row.kind == crate::common::media_types::Kind::Image) {
            Self::Image
        } else if crate::common::media_types::is_document_extension(&ext) {
            Self::Document
        } else if mime.starts_with("text/") || crate::common::media_types::is_text_extension(&ext) {
            Self::Text
        } else {
            Self::File
        }
    }

    /// The word the composer is told.
    fn word(self) -> &'static str {
        match self {
            Self::Media(MediaKind::Audio) => "audio",
            Self::Media(MediaKind::Video) => "video",
            Self::Image => "image",
            Self::Document => "document",
            Self::Text => "text",
            Self::File => "file",
        }
    }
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
pub(super) type StagedUpload = StagedFile;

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

/// A file the conversation keeps at `source`, staged again as if it were sent
/// ahead (a hard link where the disk allows, else a copy): the edited message's
/// files go with its new version this way (chat-message-edit-branch-2026-11-30.md).
/// The upload's id.
pub(super) async fn stage_again(storage: &crate::storage::Storage, uid: u32, source: &Path, name: &str, mime: &str) -> Result<String, String> {
    let dir = upload_dir(storage, uid).ok_or_else(|| "no place for the chat's uploads".to_string())?;
    fs::create_dir_all(&dir).await.map_err(|error| error.to_string())?;
    let id = Uuid::new_v4().simple().to_string();
    let path = dir.join(&id);
    if fs::hard_link(source, &path).await.is_err() {
        fs::copy(source, &path).await.map_err(|error| error.to_string())?;
    }
    let size = fs::metadata(&path).await.map(|meta| meta.len()).map_err(|error| error.to_string())?;
    let meta = UploadMeta { name: name.to_string(), mime: mime.to_string(), size, uid, created_at: now_secs() };
    fs::write(meta_path(&dir, &id), serde_json::to_vec(&meta).unwrap_or_default()).await.map_err(|error| error.to_string())?;
    Ok(id)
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

/// Where the words of attachment `id` stand, for the chip in the composer.
/// The words of a recording are made when the model asks for them (the
/// router's `media_transcript`), not when it is uploaded, so there is nothing
/// of them to wait for: the file is there, or it is not.
pub(crate) fn upload_status(state: &ServerChat, uid: u32, id: &str) -> Option<Value> {
    // A recording is staged until a message carries it: the status is of the
    // staged one (the user's own); one on a message is read through its conversation.
    staged_upload(&state.app.storage, uid, id)?;
    Some(json!({"transcript": "none"}))
}

/// Every hour, drop every uid's staged uploads that were never sent. The
/// only sweep used to run for a uid when that same uid uploaded again, so a
/// 2 GiB video its owner never sent — and never followed with another —
/// stayed forever (PA-199).
pub(crate) async fn run_staged_upload_sweeper(state: ServerChat) {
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
/// but not `skip`, the one being written).
async fn staged_held(dir: &Path, skip: Option<&Path>) -> u64 {
    let mut bytes = 0u64;
    let Ok(mut entries) = fs::read_dir(dir).await else {
        return 0;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        if skip.is_some_and(|skip| skip == entry.path()) {
            continue;
        }
        let Ok(meta) = entry.metadata().await else { continue };
        if meta.is_file() {
            bytes = bytes.saturating_add(meta.len());
        }
    }
    bytes
}

/// What one user may hold in the chat's files, in all, as the settings say
/// (`None`: no limit).
pub(super) fn chat_files_limit(state: &ServerChat) -> Option<u64> {
    match state.settings.current().ai_chat_files_max_bytes_per_user {
        0 => None,
        limit => Some(limit),
    }
}

/// What `uid` holds in the chat's files now: the recordings waiting to be
/// sent (less `skip`) and what their conversations hold.
pub(super) async fn chat_files_held(state: &ServerChat, uid: u32, skip: Option<&Path>) -> Result<u64, String> {
    let staged = match upload_dir(&state.app.storage, uid) {
        Some(dir) => staged_held(&dir, skip).await,
        None => 0,
    };
    let filed = state.app.ai_chat_store.attachment_bytes_of(uid).map_err(|error| error.to_string())?;
    Ok(staged.saturating_add(filed))
}

/// The refusals of the per-user limits, in both languages: the page shows
/// the words as they are.
fn too_many_at_once() -> String {
    format!(
        "同時に送れるファイルは {MAX_UPLOADS_AT_ONCE} 件までです。終わってからやり直してください / \
         At most {MAX_UPLOADS_AT_ONCE} files can be sent at once; wait for one to finish"
    )
}

/// One file past the limit, in GiB when it is a whole number of them.
fn too_large(limit: u64) -> String {
    const GIB: u64 = 1024 * 1024 * 1024;
    let shown = if limit.is_multiple_of(GIB) { format!("{} GiB", limit / GIB) } else { format!("{limit} bytes") };
    format!("添付できるファイルは 1 件 {shown} までです / A file can be at most {shown}")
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
    state: ServerChat,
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
            .unwrap_or_else(|| "file".to_string());
        let mut mime = field
            .content_type()
            .map(str::to_string)
            .filter(|mime| !mime.is_empty() && mime != "application/octet-stream")
            .or_else(|| crate::common::media_types::content_type_for_name_opt(&name))
            .unwrap_or_else(|| "application/octet-stream".to_string());
        let mut kind = StagedKind::of(&name, &mime);
        let id = Uuid::new_v4().simple().to_string();
        // Removed however the upload ends — a dropped connection drops this
        // future, and the `.part` used to stay (PA-199).
        let partial = crate::common::scratch::ScratchPath::new(dir.join(format!("{id}.part")));
        // What this user may still add, before the first byte: what their
        // files come to in all (46b). Not how many wait: a message carries as
        // many as the quota holds (Issue #27).
        let room = match chat_files_limit(&state) {
            None => u64::MAX,
            Some(max) => {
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
                return Err(UploadRefusal::TooLarge(too_large(limit)));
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
        // A WebM of sound alone is the recording it is, whatever the browser called it (`video/webm`
        // for every `.webm` file): its card plays it as sound (webm-audio-only-2026-12-15.md W3).
        if kind == StagedKind::Media(MediaKind::Video)
            && crate::common::media_types::extension_lower(&name).as_deref() == Some("webm")
            && crate::common::media_types::ext_info_at_async("webm", &path)
                .await
                .is_some_and(|row| row.kind == crate::common::media_types::Kind::Audio)
        {
            mime = "audio/webm".to_string();
            kind = StagedKind::Media(MediaKind::Audio);
        }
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

        // Only a recording has a length to tell.
        let probe = match kind {
            StagedKind::Media(_) => probe_media(&path).await,
            _ => None,
        };
        return Ok(json!({
            "upload_id": id,
            "name": name,
            "mime": mime,
            "size": size,
            "kind": kind.word(),
            "duration": probe.as_ref().and_then(|probe| probe.duration),
            "has_video": probe.as_ref().map(|probe| probe.has_video()),
        }));
    }
    Err(UploadRefusal::BadRequest("multipart field 'file' is required".to_string()))
}

/// Move a staged upload under its conversation and give it its row.
///
/// The row has the id the router gave the file when the turn put it there
/// (`as_id`), so `chat:<id>` -- already in the prompt -- points at it on both
/// sides; the upload's own id is only what it waited under. The transcript sidecar moves with it.
/// Returns false when there was nothing staged under that id for this uid.
pub(super) async fn file_staged_upload(
    state: &ServerChat,
    uid: u32,
    session_id: &str,
    message_id: &str,
    position: i64,
    id: &str,
    as_id: &str,
) -> bool {
    let Some(staged) = staged_upload(&state.app.storage, uid, id) else {
        return false;
    };
    let Some(target) = state
        .app.storage
        .ai_chat_attachment_paths(session_id, as_id)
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
        as_id,
        message_id,
        position,
        // The column knows three kinds: a recording is a `document` with its
        // own MIME type, as is any file that is not a picture.
        if StagedKind::of(&staged.name, &staged.mime) == StagedKind::Image { "image" } else { "document" },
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
        state: &ServerChat,
        uid: u32,
        size: usize,
    ) -> Result<Value, UploadRefusal> {
        upload_named(state, uid, "a.mp3", "audio/mpeg", size).await
    }

    async fn upload_named(state: &ServerChat, uid: u32, name: &str, mime: &str, size: usize) -> Result<Value, UploadRefusal> {
        use axum::extract::FromRequest;
        let mut body = format!("--b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: {mime}\r\n\r\n").into_bytes();
        body.extend(std::iter::repeat_n(0u8, size));
        body.extend_from_slice(b"\r\n--b--\r\n");
        let request = axum::http::Request::post("/")
            .header("content-type", "multipart/form-data; boundary=b")
            .body(axum::body::Body::from(body))
            .unwrap();
        let multipart = Multipart::from_request(request, &()).await.unwrap();
        receive_upload(state.clone(), uid, multipart).await
    }

    /// webm-audio-only-2026-12-15.md W3: a `.webm` the browser calls `video/webm` is said to be the
    /// sound it is when it has no picture; one with a picture stays a video.
    #[tokio::test]
    async fn a_webm_of_sound_alone_is_taken_as_audio() {
        use axum::extract::FromRequest;
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        for (name, bytes, kind, mime) in [
            ("song.webm", &include_bytes!("../../core/tests/fixtures/webm/opus-only.webm")[..], "audio", "audio/webm"),
            ("clip.webm", &include_bytes!("../../core/tests/fixtures/webm/vp9-opus.webm")[..], "video", "video/webm"),
        ] {
            let mut body = format!("--b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: video/webm\r\n\r\n").into_bytes();
            body.extend_from_slice(bytes);
            body.extend_from_slice(b"\r\n--b--\r\n");
            let request = axum::http::Request::post("/")
                .header("content-type", "multipart/form-data; boundary=b")
                .body(axum::body::Body::from(body))
                .unwrap();
            let multipart = Multipart::from_request(request, &()).await.unwrap();
            let taken = receive_upload(state.clone(), 1000, multipart).await.unwrap();
            assert_eq!(taken["kind"], kind, "{name}");
            assert_eq!(taken["mime"], mime, "{name}");
        }
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// Any file is taken ahead of its message, not only a recording, and the
    /// composer is told what it is (chat-attachments-documents-office-2026-11-29.md A1).
    #[tokio::test]
    async fn a_file_of_any_kind_is_taken_and_said_what_it_is() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        for (name, mime, kind) in [
            ("a.pdf", "application/pdf", "document"),
            ("deck.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "document"),
            ("big.png", "image/png", "image"),
            ("data.csv", "text/csv", "text"),
            ("tools.zip", "application/zip", "file"),
            ("noname", "application/octet-stream", "file"),
            ("a.mp3", "audio/mpeg", "audio"),
        ] {
            let taken = upload_named(&state, 1000, name, mime, 64).await.unwrap_or_else(|refusal| panic!("{name}: {refusal:?}"));
            assert_eq!(taken["kind"], kind, "{name}");
            assert_eq!(taken["size"], 64, "{name}");
            if kind != "audio" {
                assert!(taken["duration"].is_null(), "only a recording is probed: {name}");
            }
        }
        let _ = std::fs::remove_dir_all(&pool);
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

    fn set_chat_files_limit(state: &ServerChat, bytes: u64) {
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

    /// 46b: only so many recordings are on their way at once for one user;
    /// the place a refused or finished upload held is given back. How many
    /// wait to be sent is not counted (Issue #27).
    #[tokio::test]
    async fn a_user_has_only_so_many_uploads_on_their_way() {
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

        let _ = std::fs::remove_dir_all(&pool);
    }
}
