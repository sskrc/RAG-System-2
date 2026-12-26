//! A stand-in for the Google Drive and OAuth APIs, for the tests of a Drive
//! mount (architecture-review-2026-10-16.md 段 S14): files (get, list,
//! create, update, trash, delete), media (download, upload), the quota and
//! the change feed. It serves on a port of its own, from a thread with its
//! own runtime (the client is blocking).

use crate::storage::drive::{Drive, DriveEndpoints, DriveSettings};
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

const FOLDER: &str = "application/vnd.google-apps.folder";

#[derive(Clone, Debug)]
pub struct FakeFile {
    pub name: String,
    pub parent: Option<String>,
    pub mime: String,
    pub content: Vec<u8>,
    pub trashed: bool,
    pub revision: u64,
}

#[derive(Default)]
pub struct FakeDrive {
    pub files: Mutex<HashMap<String, FakeFile>>,
    /// The ids changed, in order; a page token is a position in it.
    changes: Mutex<Vec<String>>,
    next_id: AtomicUsize,
    pub downloads: AtomicUsize,
    pub lists: AtomicUsize,
    /// What files.get answers with instead, when set (a status).
    pub failing: Mutex<Option<(u16, &'static str)>>,
    /// What files.list answers with instead, when set (a status).
    pub refused_lists: Mutex<Option<u16>>,
}

impl FakeDrive {
    pub fn new() -> Arc<Self> {
        let drive = Arc::new(Self::default());
        drive.files.lock().insert(
            "myDriveRoot".to_string(),
            FakeFile { name: "My Drive".to_string(), parent: None, mime: FOLDER.to_string(), content: Vec::new(), trashed: false, revision: 1 },
        );
        drive
    }

    fn changed(&self, id: &str) {
        self.changes.lock().push(id.to_string());
    }

    fn new_id(&self) -> String {
        format!("id{:04}", self.next_id.fetch_add(1, Ordering::SeqCst) + 1)
    }

    /// A file put on the Drive from outside; returns its id.
    pub fn put(&self, parent: &str, name: &str, content: &[u8]) -> String {
        let id = self.new_id();
        self.files.lock().insert(
            id.clone(),
            FakeFile {
                name: name.to_string(),
                parent: Some(parent.to_string()),
                mime: "application/octet-stream".to_string(),
                content: content.to_vec(),
                trashed: false,
                revision: 1,
            },
        );
        self.changed(&id);
        id
    }

    pub fn put_folder(&self, parent: &str, name: &str) -> String {
        let id = self.new_id();
        self.files.lock().insert(
            id.clone(),
            FakeFile { name: name.to_string(), parent: Some(parent.to_string()), mime: FOLDER.to_string(), content: Vec::new(), trashed: false, revision: 1 },
        );
        self.changed(&id);
        id
    }

    /// A Google document: listed by Drive, with nothing to download.
    pub fn put_document(&self, parent: &str, name: &str) -> String {
        let id = self.put(parent, name, b"");
        self.files.lock().get_mut(&id).unwrap().mime = "application/vnd.google-apps.document".to_string();
        id
    }

    /// Changed from outside: `edit` on the file, a change in the feed.
    pub fn edit(&self, id: &str, edit: impl FnOnce(&mut FakeFile)) {
        let mut files = self.files.lock();
        let file = files.get_mut(id).unwrap();
        edit(file);
        file.revision += 1;
        drop(files);
        self.changed(id);
    }

    pub fn file(&self, id: &str) -> FakeFile {
        self.files.lock()[id].clone()
    }

    /// The ids of the files named `name` in `parent` (not in the trash).
    pub fn find(&self, parent: &str, name: &str) -> Vec<String> {
        self.files
            .lock()
            .iter()
            .filter(|(_, file)| !file.trashed && file.parent.as_deref() == Some(parent) && file.name == name)
            .map(|(id, _)| id.clone())
            .collect()
    }

    fn metadata(id: &str, file: &FakeFile) -> Value {
        let mut value = json!({
            "id": id,
            "name": file.name,
            "mimeType": file.mime,
            "modifiedTime": format!("2026-10-17T00:00:{:02}Z", file.revision % 60),
            "parents": file.parent.iter().collect::<Vec<_>>(),
            "trashed": file.trashed,
        });
        if file.mime != FOLDER {
            value["size"] = json!(file.content.len().to_string());
            value["md5Checksum"] = json!(format!("{:x}", md5_like(&file.content)));
        }
        value
    }

    /// Serves on a port of its own; the endpoints to give the client.
    pub fn serve(self: &Arc<Self>) -> DriveEndpoints {
        let app = axum::Router::new()
            .route("/token", post(|| async { axum::Json(json!({"access_token": "t", "expires_in": 3600})) }))
            .route("/api/files", get(list).post(create_folder))
            .route("/api/files/:id", get(get_file).patch(update).delete(delete))
            .route("/api/about", get(|| async { axum::Json(json!({"storageQuota": {"limit": "1073741824", "usage": "1024"}})) }))
            .route("/api/changes/startPageToken", get(start_page_token))
            .route("/api/changes", get(changes))
            .route("/upload/files", post(create_file))
            .route("/upload/files/:id", axum::routing::patch(upload))
            .with_state(self.clone());
        let (sender, receiver) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
            runtime.block_on(async move {
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                sender.send(listener.local_addr().unwrap()).unwrap();
                axum::serve(listener, app).await.unwrap();
            });
        });
        let address = receiver.recv().unwrap();
        DriveEndpoints {
            api: format!("http://{address}/api"),
            upload: format!("http://{address}/upload"),
            token: format!("http://{address}/token"),
        }
    }

    /// A Drive source mounting `root` of this stand-in, its cache in `cache`
    /// with room for `budget` bytes.
    pub fn source(self: &Arc<Self>, root: &str, cache: &std::path::Path, budget: u64) -> Drive {
        let settings = DriveSettings {
            client_id: "id".to_string(),
            client_secret: "secret".to_string(),
            refresh_token: "refresh".to_string(),
            root_folder_id: root.to_string(),
            shared_drive_id: None,
            cache_dir: cache.to_path_buf(),
            cache_budget: budget,
        };
        Drive::with_endpoints(settings, self.serve()).unwrap()
    }
}

/// A checksum that moves with the content only, as Drive's md5 does: a
/// rename or a move leaves it.
fn md5_like(content: &[u8]) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    content.hash(&mut hasher);
    hasher.finish()
}

fn resolve(id: &str) -> String {
    if id == "root" {
        "myDriveRoot".to_string()
    } else {
        id.to_string()
    }
}

async fn get_file(State(drive): State<Arc<FakeDrive>>, UrlPath(id): UrlPath<String>, Query(query): Query<HashMap<String, String>>) -> Response {
    if let Some((status, reason)) = *drive.failing.lock() {
        let status = StatusCode::from_u16(status).unwrap();
        return (status, axum::Json(json!({"error": {"errors": [{"reason": reason}]}}))).into_response();
    }
    let id = resolve(&id);
    let Some(file) = drive.files.lock().get(&id).cloned() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if query.get("alt").map(String::as_str) == Some("media") {
        if file.mime.starts_with("application/vnd.google-apps.") {
            return StatusCode::FORBIDDEN.into_response();
        }
        drive.downloads.fetch_add(1, Ordering::SeqCst);
        return file.content.into_response();
    }
    axum::Json(FakeDrive::metadata(&id, &file)).into_response()
}

/// files.list for `'<id>' in parents and trashed = false`, two to a page.
async fn list(State(drive): State<Arc<FakeDrive>>, Query(query): Query<HashMap<String, String>>) -> Response {
    drive.lists.fetch_add(1, Ordering::SeqCst);
    if let Some(status) = *drive.refused_lists.lock() {
        return StatusCode::from_u16(status).unwrap().into_response();
    }
    let parent = query.get("q").and_then(|q| q.split('\'').nth(1)).unwrap_or_default().to_string();
    let parent = resolve(&parent);
    let mut found: Vec<(String, FakeFile)> = drive
        .files
        .lock()
        .iter()
        .filter(|(_, file)| !file.trashed && file.parent.as_deref() == Some(parent.as_str()))
        .map(|(id, file)| (id.clone(), file.clone()))
        .collect();
    found.sort_by(|a, b| a.0.cmp(&b.0));
    let start: usize = query.get("pageToken").and_then(|token| token.parse().ok()).unwrap_or(0);
    let page: Vec<Value> = found.iter().skip(start).take(2).map(|(id, file)| FakeDrive::metadata(id, file)).collect();
    let mut body = json!({ "files": page });
    if start + 2 < found.len() {
        body["nextPageToken"] = json!((start + 2).to_string());
    }
    axum::Json(body).into_response()
}

async fn create_folder(State(drive): State<Arc<FakeDrive>>, axum::Json(body): axum::Json<Value>) -> Response {
    let parent = resolve(body["parents"][0].as_str().unwrap_or("root"));
    let id = drive.put_folder(&parent, body["name"].as_str().unwrap_or_default());
    let file = drive.file(&id);
    axum::Json(FakeDrive::metadata(&id, &file)).into_response()
}

/// The multipart create: the metadata part names the file; the content is
/// sent after, by the media upload.
async fn create_file(State(drive): State<Arc<FakeDrive>>, body: axum::body::Bytes) -> Response {
    let text = String::from_utf8_lossy(&body);
    let Some(metadata) = text.lines().find(|line| line.starts_with('{')).and_then(|line| serde_json::from_str::<Value>(line).ok()) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let parent = resolve(metadata["parents"][0].as_str().unwrap_or("root"));
    let id = drive.put(&parent, metadata["name"].as_str().unwrap_or_default(), b"");
    let file = drive.file(&id);
    axum::Json(FakeDrive::metadata(&id, &file)).into_response()
}

async fn upload(State(drive): State<Arc<FakeDrive>>, UrlPath(id): UrlPath<String>, body: axum::body::Bytes) -> Response {
    if !drive.files.lock().contains_key(&id) {
        return StatusCode::NOT_FOUND.into_response();
    }
    drive.edit(&id, |file| file.content = body.to_vec());
    let file = drive.file(&id);
    axum::Json(FakeDrive::metadata(&id, &file)).into_response()
}

/// A new name, a move (`addParents`/`removeParents`), or the trash.
async fn update(
    State(drive): State<Arc<FakeDrive>>,
    UrlPath(id): UrlPath<String>,
    Query(query): Query<HashMap<String, String>>,
    axum::Json(body): axum::Json<Value>,
) -> Response {
    if !drive.files.lock().contains_key(&id) {
        return StatusCode::NOT_FOUND.into_response();
    }
    drive.edit(&id, |file| {
        if let Some(name) = body["name"].as_str() {
            file.name = name.to_string();
        }
        if body["trashed"].as_bool() == Some(true) {
            file.trashed = true;
        }
        if let Some(to) = query.get("addParents") {
            file.parent = Some(to.clone());
        }
    });
    let file = drive.file(&id);
    axum::Json(FakeDrive::metadata(&id, &file)).into_response()
}

async fn delete(State(drive): State<Arc<FakeDrive>>, UrlPath(id): UrlPath<String>) -> Response {
    let removed = drive.files.lock().remove(&id);
    match removed {
        Some(_) => {
            drive.changed(&id);
            StatusCode::NO_CONTENT.into_response()
        }
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn start_page_token(State(drive): State<Arc<FakeDrive>>) -> Response {
    axum::Json(json!({ "startPageToken": drive.changes.lock().len().to_string() })).into_response()
}

async fn changes(State(drive): State<Arc<FakeDrive>>, Query(query): Query<HashMap<String, String>>) -> Response {
    let Some(start) = query.get("pageToken").and_then(|token| token.parse::<usize>().ok()) else {
        return (StatusCode::BAD_REQUEST, axum::Json(json!({"error": {"errors": [{"reason": "invalid"}]}}))).into_response();
    };
    let ids: Vec<String> = drive.changes.lock().iter().skip(start).cloned().collect();
    let end = start + ids.len();
    let files = drive.files.lock();
    let changes: Vec<Value> = ids
        .iter()
        .map(|id| match files.get(id) {
            Some(file) => json!({ "fileId": id, "removed": false, "file": FakeDrive::metadata(id, file) }),
            None => json!({ "fileId": id, "removed": true }),
        })
        .collect();
    axum::Json(json!({ "changes": changes, "newStartPageToken": end.to_string() })).into_response()
}
