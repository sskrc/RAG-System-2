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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PhotoEvent {
    RootChanged {
        root_id: Option<i64>,
        action: String,
    },
    AssetChanged {
        asset_id: i64,
        root_id: i64,
        ino: u64,
        file_uuid: String,
        virtual_path: String,
        media_type: String,
        status: String,
        reason: String,
    },
    AssetDeleted {
        asset_id: i64,
        root_id: i64,
        ino: u64,
        file_uuid: String,
        virtual_path: String,
        media_type: String,
    },
    PeopleChanged {
        asset_id: Option<i64>,
        root_id: Option<i64>,
        person_ids: Vec<i64>,
        cluster_ids: Vec<i64>,
        reason: String,
    },
    SimilarityChanged {
        asset_id: Option<i64>,
        root_id: Option<i64>,
        group_id: Option<i64>,
        status: Option<String>,
        reason: String,
    },
    ScanCompleted {
        root_id: i64,
        scanned: usize,
        indexed: usize,
        queued: usize,
        skipped: usize,
    },
}
