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
        /// Read (`common::acl::readers`). For the same reason as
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

/// Who hears a people change besides who sees the people it names (`PhotoEvent::PeopleChanged`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum AlsoTold {
    #[default]
    Nobody,
    /// Who saw a person the change removed: a person with no face is its creator's alone (SE-1),
    /// and once an admin deleted it, or merged it into someone the creator does not see, nothing
    /// is left to judge by.
    Users(Vec<u32>),
    /// Every signed-in listener: the change is to a person group with no one in it, before or
    /// after, which every user's list shows (`group_listed_for`).
    Everyone,
}

impl AlsoTold {
    pub fn tells(&self, uid: u32) -> bool {
        match self {
            Self::Nobody => false,
            Self::Users(uids) => uids.contains(&uid),
            Self::Everyone => true,
        }
    }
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
    /// Who may read a photo, or a folder with photos below it, changed (its owner, mode or ACL):
    /// which photos each listener sees may have changed. Every listener reads again; it goes out
    /// as `{"type":"resync"}` (live-sync-tail-2026-12-15.md T4).
    AccessChanged,
    AssetChanged {
        asset_id: i64,
        ino: u64,
        file_uuid: String,
        virtual_path: String,
        media_type: String,
        status: String,
        reason: AssetChange,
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
        /// Who made the change, when a person did (not a worker): their own screens hear of it even
        /// when they see none of the people it names any more, a person they deleted
        /// (live-sync-photos-2026-12-15.md P3). Never sent to a client.
        #[serde(default, skip_serializing)]
        actor: Option<u32>,
        /// Who else hears it, besides who sees one of the people it names: what was seen before the
        /// change and cannot be judged after it (live-sync-tail-2026-12-15.md T1). Never sent to a
        /// client.
        #[serde(skip)]
        also_told: AlsoTold,
    },
    SimilarityChanged {
        asset_id: Option<i64>,
        group_id: Option<i64>,
        status: Option<String>,
        reason: String,
    },
    /// The catch-up walk is over (it runs at every start): the photo files it
    /// saw, the ones queued to be read again, and the ones gone.
    ScanCompleted {
        scanned: usize,
        changed: usize,
        removed: usize,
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

/// The bus the tree's changes are told on, with the one folder whose changes
/// are not told: the mount's benchmark folder, whose file no background task
/// is to take up (architecture-review-benchmark-2026-10-17.md, AR-23).
/// FileOps tells through it, and so does the tree's own news of what each
/// inode's readers are (`TreeStore::announce_visibility_to`), so neither
/// passes the folder on.
pub struct EventBus {
    sender: tokio::sync::broadcast::Sender<FsEvent>,
    /// The benchmark folder's inode; 0 for none.
    quiet_folder: std::sync::atomic::AtomicU64,
}

impl EventBus {
    pub fn new(sender: tokio::sync::broadcast::Sender<FsEvent>) -> Self {
        Self { sender, quiet_folder: std::sync::atomic::AtomicU64::new(0) }
    }

    pub fn sender(&self) -> &tokio::sync::broadcast::Sender<FsEvent> {
        &self.sender
    }

    pub fn quiet_folder(&self) -> Option<u64> {
        Some(self.quiet_folder.load(std::sync::atomic::Ordering::Relaxed)).filter(|ino| *ino != 0)
    }

    pub fn set_quiet_folder(&self, ino: u64) {
        self.quiet_folder.store(ino, std::sync::atomic::Ordering::Relaxed);
    }

    /// Tells the bus of `event`, unless it happened in the quiet folder, or
    /// is the folder's own news of readers (they change as its file comes
    /// and goes, and a task that hears it walks the folder). A move into or
    /// out of the folder is told as the move it is.
    pub fn announce(&self, event: FsEvent) {
        let quiet = self.quiet_folder().is_some_and(|folder| match &event {
            FsEvent::AclUpdated { ino, .. } if *ino == folder => true,
            FsEvent::FileCreated { parent_ino, .. }
            | FsEvent::FileDeleted { parent_ino, .. }
            | FsEvent::FileModified { parent_ino, .. }
            | FsEvent::DirectoryCreated { parent_ino, .. }
            | FsEvent::DirectoryDeleted { parent_ino, .. }
            | FsEvent::AclUpdated { parent_ino, .. }
            | FsEvent::AttributesChanged { parent_ino, .. } => *parent_ino == folder,
            _ => false,
        });
        if !quiet {
            let _ = self.sender.send(event);
        }
    }
}

/// Why a photo's row changed (`PhotoEvent::AssetChanged`), and with it who has
/// work to do: the receivers ask [`AssetChange::route`], not the name. The
/// reason was a free string, and each receiver read its own prefix out of it
/// (`preview_`), so a new reason made previews or vectors again, or did not,
/// by how it happened to be spelt
/// (architecture-review-photo-search-dirty-2026-10-18.md AR-72).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AssetChange {
    /// Its file was made, written or renamed (the photo event worker).
    FileEvent,
    /// The rescan found it changed.
    Rescan,
    /// The photo index wrote its analysis (faces, vector, caption).
    Analysed,
    /// Someone asked for its previews to be made again (the regenerate
    /// endpoint, a rotation).
    PreviewRequested,
    /// The preview worker's own progress.
    PreviewGenerating,
    PreviewReady,
    PreviewMissing,
    PreviewError,
}

/// Who acts on an [`AssetChange`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AssetChangeRoute {
    /// The preview worker makes its previews.
    pub preview: bool,
    /// The search index publishes its image vector (unchanged ones are not
    /// sent again).
    pub vector: bool,
}

impl AssetChange {
    pub fn route(self) -> AssetChangeRoute {
        use AssetChange::*;
        match self {
            FileEvent | Rescan | Analysed => AssetChangeRoute { preview: true, vector: true },
            PreviewRequested => AssetChangeRoute { preview: true, vector: false },
            // Its own progress does not start it again.
            PreviewGenerating | PreviewReady | PreviewMissing | PreviewError => AssetChangeRoute { preview: false, vector: false },
        }
    }
}

/// Put a photo event on the bus (nobody listening is not an error).
pub fn send_photo_event(event_tx: &tokio::sync::broadcast::Sender<FsEvent>, event: PhotoEvent) {
    let _ = event_tx.send(FsEvent::PhotoUpdate { event });
}
