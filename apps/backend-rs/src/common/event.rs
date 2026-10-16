use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum FsEvent {
    FileCreated {
        ino: u64,
        parent_ino: u64,
        name: String,
    },
    FileDeleted {
        ino: u64,
        parent_ino: u64,
        name: String,
        /// CAS uuid of the deleted file. The inode is already gone when
        /// subscribers run, so cleanup keyed on the uuid (Qdrant vectors via
        /// rag_delete) must receive it in the event itself.
        #[serde(default)]
        file_uuid: Option<String>,
        /// Who could see the file: its owner and the principals its ACL gave
        /// Read (`Inode::direct_visible_principals`). For the same reason as
        /// the uuid: the photo stream tells only them of the deletion
        /// (security-review-fixes-2026-10-06.md SR-62). Never sent to a client.
        #[serde(default, skip_serializing)]
        readers: Vec<String>,
        /// Where the file was (`/folder/name`), for what a subscriber files
        /// by path: the photo stream's filters (`photo_basic_event_matches`).
        /// Like the readers, never sent to a client.
        #[serde(default, skip_serializing)]
        path: String,
    },
    FileModified {
        ino: u64,
        parent_ino: u64,
    },
    DirectoryCreated {
        ino: u64,
        parent_ino: u64,
        name: String,
    },
    DirectoryDeleted {
        ino: u64,
        parent_ino: u64,
        name: String,
    },
    Renamed {
        ino: u64,
        old_parent_ino: u64,
        new_parent_ino: u64,
        old_name: String,
        new_name: String,
    },
    AclUpdated {
        ino: u64,
        parent_ino: u64,
    },
    /// Inode metadata changed without touching content or permissions
    /// (utimens, flags, non-ACL xattrs, WebDAV dead properties). Content
    /// pipelines (RAG / thumbnails / photo) ignore it; listing clients refresh.
    AttributesChanged {
        ino: u64,
        parent_ino: u64,
    },
    SummaryUpdate {
        file_uuid: String,
        event: SummaryEvent,
    },
    PhotoUpdate {
        event: PhotoEvent,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum SummaryEvent {
    Queued,
    Generating,
    Token { text: String },
    Completed { summary: String },
    Error { message: String },
}

// photo root 概念は廃止済み: 写真インデックスは (photo explorer 有効時)
// オブジェクトストレージ上の全メディアを常に対象とし、表示のみ
// ユーザーごとの index-settings で絞る。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PhotoEvent {
    AssetChanged {
        asset_id: i64,
        ino: u64,
        file_uuid: String,
        virtual_path: String,
        media_type: String,
        status: String,
        reason: String,
    },
    AssetDeleted {
        asset_id: i64,
        ino: u64,
        file_uuid: String,
        virtual_path: String,
        media_type: String,
        /// Who could see the photo, from its file's `FileDeleted` (empty when
        /// not known: then only admins hear of it). The asset and the inode
        /// are gone, so nothing else can say (SR-62). Never sent to a client.
        #[serde(default, skip_serializing)]
        readers: Vec<String>,
    },
    PeopleChanged {
        asset_id: Option<i64>,
        person_ids: Vec<i64>,
        cluster_ids: Vec<i64>,
        reason: String,
    },
    SimilarityChanged {
        asset_id: Option<i64>,
        group_id: Option<i64>,
        status: Option<String>,
        reason: String,
    },
    ScanCompleted {
        scanned: usize,
        indexed: usize,
        queued: usize,
        skipped: usize,
    },
    /// A directory was renamed or moved, so the path of every asset below it
    /// changed (paths come from the inode tree). Clients should reload any
    /// path-scoped listing instead of patching assets one by one. `count`
    /// is what the worker found below the folder; a photo stream sends 0
    /// (the signal alone, SD-27).
    AssetsMoved {
        old_path: String,
        new_path: String,
        count: usize,
    },
    /// The derivative cache (previews and/or HEIC high-quality PNGs) was
    /// dropped as a whole, e.g. a preview setting changed. `count` assets
    /// went back to `generating`; the preview worker's reconcile pass
    /// rebuilds them and each one announces itself with
    /// `AssetChanged("preview_ready")`. Clients reload their listing so the
    /// status they show stops pointing at a `preview_url` that now 404s.
    DerivativesInvalidated { count: usize, reason: String },
}
