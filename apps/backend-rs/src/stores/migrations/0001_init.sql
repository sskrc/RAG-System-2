-- Schema version 1: the whole runtime metadata database in one place.
--
-- Every store (inodes, photos, media, task queue, dedup stats) shares this
-- file. No compatibility with databases created before 2026-09-06 is kept;
-- while the redesign (docs/db-redesign-proposal-2026-09-06.md) is in progress
-- this file is rewritten in place per stage instead of adding 0002, 0003, ...
--
-- Stage 1: one file, columns that used to arrive via ALTER TABLE folded in.
-- Stage 2 (this revision): the inode tree is reshaped (dir_entries as the
-- single source of the hierarchy, inode_paths, inode_visibility, lowercase
-- ACL permissions with CHECK). Stages 3-4 reshape blobs/media, photo_assets
-- and types.
--
-- No PRAGMAs here: connection settings belong to stores/db.rs and
-- journal_mode/foreign_keys cannot be changed inside the migration transaction.

------------------------------------------------------------------------
-- Inode tree
------------------------------------------------------------------------
--
-- `dir_entries` is the only record of the hierarchy: an inode's parent and
-- name are *derived* from it (a hard-linked file has several entries), and
-- `nlink` is a COUNT over it. `inode_paths` materialises every absolute
-- path so path resolution, photo virtual paths and audit paths are one
-- indexed lookup; it is maintained in the same transaction as dir_entries.

CREATE TABLE inodes (
    ino               INTEGER PRIMARY KEY,
    kind              INTEGER NOT NULL CHECK (kind BETWEEN 0 AND 6), -- FileKind, see kind_to_int
    mode              INTEGER NOT NULL,
    uid               INTEGER NOT NULL,
    gid               INTEGER NOT NULL,
    size              INTEGER NOT NULL DEFAULT 0,
    atime_ns          INTEGER NOT NULL,
    mtime_ns          INTEGER NOT NULL,
    ctime_ns          INTEGER NOT NULL,
    crtime_ns         INTEGER NOT NULL,
    file_uuid         TEXT,                          -- storage uuid; symlink target until stage 3
    content_hash      TEXT,
    inline_data       BLOB,
    acl_inherit       INTEGER NOT NULL DEFAULT 0 CHECK (acl_inherit IN (0, 1)),
    acl_inherit_owner INTEGER NOT NULL DEFAULT 0 CHECK (acl_inherit_owner IN (0, 1)),
    rich_metadata     TEXT                           -- moves to its own table in stage 2b
);
-- uuid -> inode resolution is the hot path of every /files/{uuid} style API.
-- Deliberately not UNIQUE: content-addressed dedup may point several inodes
-- at one storage uuid.
CREATE INDEX idx_inodes_file_uuid ON inodes(file_uuid);

CREATE TABLE dir_entries (
    parent_ino INTEGER NOT NULL REFERENCES inodes(ino) ON DELETE CASCADE,
    name       TEXT    NOT NULL,
    child_ino  INTEGER NOT NULL REFERENCES inodes(ino) ON DELETE CASCADE,
    PRIMARY KEY (parent_ino, name)
) WITHOUT ROWID;
CREATE INDEX idx_dir_entries_child ON dir_entries(child_ino);

CREATE TABLE inode_paths (
    path TEXT    PRIMARY KEY,                       -- "/" for the root; one row per hard link
    ino  INTEGER NOT NULL REFERENCES inodes(ino) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX idx_inode_paths_ino ON inode_paths(ino);

CREATE TABLE acls (
    ino        INTEGER NOT NULL REFERENCES inodes(ino) ON DELETE CASCADE,
    principal  TEXT    NOT NULL,                    -- uid as text, "*", or a group principal
    permission TEXT    NOT NULL
               CHECK (permission IN ('read', 'write', 'delete', 'admin', 'execute')),
    PRIMARY KEY (ino, principal, permission)
) WITHOUT ROWID;
CREATE INDEX idx_acls_principal ON acls(principal, permission);

-- Principals that can see something *below* a directory (ghost traversal).
-- Recomputed by MetadataStore::refresh_visibility when the tree or an ACL
-- changes; never stored on the inode itself.
CREATE TABLE inode_visibility (
    ino       INTEGER NOT NULL REFERENCES inodes(ino) ON DELETE CASCADE,
    principal TEXT    NOT NULL,
    PRIMARY KEY (ino, principal)
) WITHOUT ROWID;

CREATE TABLE xattrs (
    ino   INTEGER NOT NULL REFERENCES inodes(ino) ON DELETE CASCADE,
    name  TEXT    NOT NULL,
    value BLOB,
    PRIMARY KEY (ino, name)
) WITHOUT ROWID;

-- Content-addressed storage / deduplication
CREATE TABLE cas_blocks (
    hash TEXT PRIMARY KEY,
    storage_uuid TEXT NOT NULL UNIQUE,
    ref_count INTEGER NOT NULL DEFAULT 0,
    compressed_algo TEXT,
    original_size INTEGER NOT NULL
);

CREATE TABLE system_stats (
    key TEXT PRIMARY KEY,
    value_int INTEGER
);

CREATE TABLE system_params (
    key TEXT PRIMARY KEY,
    value TEXT
);

CREATE TABLE audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp INTEGER NOT NULL,
    uid INTEGER NOT NULL,
    gid INTEGER NOT NULL,
    action TEXT NOT NULL,
    path TEXT NOT NULL,
    status INTEGER NOT NULL,
    detail TEXT
);
CREATE INDEX idx_audit_timestamp ON audit_logs(timestamp DESC);

CREATE TABLE shares (
    token TEXT PRIMARY KEY,
    inode_id INTEGER NOT NULL,
    password_hash TEXT,
    expires_at INTEGER,
    created_at INTEGER NOT NULL,
    created_by INTEGER NOT NULL,
    allow_write INTEGER NOT NULL DEFAULT 0,
    allow_photo_mode INTEGER NOT NULL DEFAULT 0,
    photo_album_id INTEGER,
    FOREIGN KEY (inode_id) REFERENCES inodes(ino) ON DELETE CASCADE
);
CREATE INDEX idx_shares_inode ON shares(inode_id);
CREATE INDEX idx_shares_photo_album ON shares(photo_album_id);

CREATE TABLE published_pages (
    slug TEXT PRIMARY KEY,
    inode_id INTEGER NOT NULL,
    is_dir INTEGER NOT NULL,
    owner_uid INTEGER NOT NULL DEFAULT 0,
    password_hash TEXT NULL,
    expires_at INTEGER NULL,
    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
    FOREIGN KEY (inode_id) REFERENCES inodes(ino) ON DELETE CASCADE
);
CREATE INDEX idx_published_inode ON published_pages(inode_id);

------------------------------------------------------------------------
-- Media metadata (content-intrinsic, keyed by storage uuid)
------------------------------------------------------------------------

CREATE TABLE media_metadata (
    file_uuid TEXT PRIMARY KEY,
    ino INTEGER NOT NULL,
    media_type TEXT NOT NULL,
    mime TEXT,
    extension TEXT NOT NULL,
    size INTEGER NOT NULL,
    width INTEGER,
    height INTEGER,
    duration_ms INTEGER,
    captured_at TEXT,
    modified_at INTEGER,
    gps_lat REAL,
    gps_lon REAL,
    gps_alt REAL,
    place_label TEXT,
    full_address TEXT,
    postal_code TEXT,
    camera_make TEXT,
    camera_model TEXT,
    lens_model TEXT,
    iso TEXT,
    f_number TEXT,
    exposure_time TEXT,
    focal_length TEXT,
    orientation TEXT,
    raw_metadata TEXT,
    extracted_at INTEGER,
    updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_media_metadata_ino ON media_metadata(ino);
CREATE INDEX idx_media_metadata_capture ON media_metadata(captured_at DESC, modified_at DESC);
CREATE INDEX idx_media_metadata_camera ON media_metadata(camera_make, camera_model, lens_model);
CREATE INDEX idx_media_metadata_type ON media_metadata(media_type);

CREATE TABLE media_transcriptions (
    file_uuid TEXT PRIMARY KEY,
    ino INTEGER NOT NULL,
    transcription_json TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_media_transcriptions_ino ON media_transcriptions(ino);

------------------------------------------------------------------------
-- Photos
------------------------------------------------------------------------

CREATE TABLE photo_assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_uuid TEXT NOT NULL,
    ino INTEGER NOT NULL,
    virtual_path TEXT NOT NULL,
    filename TEXT NOT NULL,
    media_type TEXT NOT NULL,
    mime TEXT,
    extension TEXT NOT NULL,
    size INTEGER NOT NULL,
    width INTEGER,
    height INTEGER,
    duration_ms INTEGER,
    captured_at TEXT,
    modified_at INTEGER,
    gps_lat REAL,
    gps_lon REAL,
    gps_alt REAL,
    place_label TEXT,
    full_address TEXT,
    postal_code TEXT,
    geocode_cache_key TEXT,
    camera_make TEXT,
    camera_model TEXT,
    lens_model TEXT,
    iso TEXT,
    f_number TEXT,
    exposure_time TEXT,
    focal_length TEXT,
    orientation TEXT,
    image_embedding_model TEXT,
    image_embedding BLOB,
    perceptual_hash TEXT,
    photo_index_task_id TEXT,
    has_faces INTEGER NOT NULL DEFAULT 0,
    face_count INTEGER NOT NULL DEFAULT 0,
    photo_index_status TEXT NOT NULL DEFAULT 'metadata',
    last_indexed_at INTEGER,
    last_error TEXT,
    derivative_status TEXT NOT NULL DEFAULT 'pending',
    derivative_error TEXT,
    derivative_updated_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(file_uuid)
);
CREATE INDEX idx_photo_assets_ino ON photo_assets(ino);
CREATE INDEX idx_photo_assets_date ON photo_assets(captured_at DESC, modified_at DESC);
CREATE INDEX idx_photo_assets_media_type ON photo_assets(media_type);
CREATE INDEX idx_photo_assets_camera ON photo_assets(camera_make, camera_model, lens_model);
CREATE INDEX idx_photo_assets_index_status ON photo_assets(photo_index_status);
CREATE INDEX idx_photo_assets_phash ON photo_assets(perceptual_hash);
CREATE INDEX idx_photo_assets_geocode_key ON photo_assets(geocode_cache_key);

CREATE TABLE photo_face_clusters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cluster_key TEXT NOT NULL UNIQUE,
    representative_asset_id INTEGER,
    representative_face_id INTEGER,
    embedding_model TEXT,
    embedding BLOB,
    face_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE photo_asset_faces (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_id INTEGER NOT NULL,
    frame_ms INTEGER,
    cluster_id INTEGER,
    detector_face_id TEXT,
    bbox_x REAL NOT NULL,
    bbox_y REAL NOT NULL,
    bbox_w REAL NOT NULL,
    bbox_h REAL NOT NULL,
    confidence REAL,
    embedding_model TEXT,
    embedding BLOB,
    manual_cluster_id INTEGER,
    manual_status TEXT NOT NULL DEFAULT 'none',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY(asset_id) REFERENCES photo_assets(id) ON DELETE CASCADE,
    FOREIGN KEY(cluster_id) REFERENCES photo_face_clusters(id) ON DELETE SET NULL,
    FOREIGN KEY(manual_cluster_id) REFERENCES photo_face_clusters(id) ON DELETE SET NULL
);
CREATE INDEX idx_photo_asset_faces_asset ON photo_asset_faces(asset_id);
CREATE INDEX idx_photo_asset_faces_effective_cluster
    ON photo_asset_faces(COALESCE(manual_cluster_id, cluster_id));

CREATE TABLE photo_people (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    display_name TEXT NOT NULL,
    normalized_name TEXT NOT NULL UNIQUE,
    aliases TEXT,
    primary_cluster_id INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY(primary_cluster_id) REFERENCES photo_face_clusters(id) ON DELETE SET NULL
);

CREATE TABLE photo_unnamed_people (
    person_id INTEGER PRIMARY KEY,
    FOREIGN KEY(person_id) REFERENCES photo_people(id) ON DELETE CASCADE
);

CREATE TABLE photo_person_clusters (
    person_id INTEGER NOT NULL,
    cluster_id INTEGER NOT NULL,
    relation TEXT NOT NULL DEFAULT 'confirmed',
    created_at INTEGER NOT NULL,
    PRIMARY KEY(person_id, cluster_id),
    UNIQUE(cluster_id),
    FOREIGN KEY(person_id) REFERENCES photo_people(id) ON DELETE CASCADE,
    FOREIGN KEY(cluster_id) REFERENCES photo_face_clusters(id) ON DELETE CASCADE
);

CREATE TABLE photo_person_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    CHECK(length(trim(name)) BETWEEN 1 AND 100)
);

CREATE TABLE photo_person_group_edges (
    parent_group_id INTEGER NOT NULL,
    child_group_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(parent_group_id, child_group_id),
    FOREIGN KEY(parent_group_id) REFERENCES photo_person_groups(id) ON DELETE CASCADE,
    FOREIGN KEY(child_group_id) REFERENCES photo_person_groups(id) ON DELETE CASCADE,
    CHECK(parent_group_id != child_group_id)
);
CREATE INDEX idx_photo_person_group_edges_child ON photo_person_group_edges(child_group_id);

CREATE TABLE photo_person_group_memberships (
    group_id INTEGER NOT NULL,
    person_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(group_id, person_id),
    FOREIGN KEY(group_id) REFERENCES photo_person_groups(id) ON DELETE CASCADE,
    FOREIGN KEY(person_id) REFERENCES photo_people(id) ON DELETE CASCADE
);
CREATE INDEX idx_photo_person_group_memberships_person
    ON photo_person_group_memberships(person_id);

CREATE TABLE photo_face_corrections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    face_id INTEGER NOT NULL,
    from_cluster_id INTEGER,
    to_cluster_id INTEGER,
    action TEXT NOT NULL,
    created_by INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    note TEXT,
    FOREIGN KEY(face_id) REFERENCES photo_asset_faces(id) ON DELETE CASCADE
);

CREATE TABLE photo_similarity_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_key TEXT NOT NULL UNIQUE,
    reason TEXT NOT NULL,
    time_window_seconds INTEGER,
    representative_asset_id INTEGER,
    score REAL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE photo_similarity_items (
    group_id INTEGER NOT NULL,
    asset_id INTEGER NOT NULL,
    score REAL,
    rank INTEGER,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(group_id, asset_id),
    FOREIGN KEY(group_id) REFERENCES photo_similarity_groups(id) ON DELETE CASCADE,
    FOREIGN KEY(asset_id) REFERENCES photo_assets(id) ON DELETE CASCADE
);

CREATE TABLE photo_user_index_settings (
    uid INTEGER PRIMARY KEY,
    mode TEXT NOT NULL DEFAULT 'blacklist',
    updated_at INTEGER NOT NULL
);

CREATE TABLE photo_user_index_dir_rules (
    uid INTEGER NOT NULL,
    path TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(uid, path)
);

CREATE TABLE photo_user_index_extension_rules (
    uid INTEGER NOT NULL,
    extension TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(uid, extension)
);

CREATE TABLE photo_geocode_cache (
    cache_key TEXT PRIMARY KEY,
    place_label TEXT,
    full_address TEXT,
    postal_code TEXT,
    resolved_at INTEGER NOT NULL
);

CREATE TABLE photo_albums (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_uid INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    cover_asset_id INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY(cover_asset_id) REFERENCES photo_assets(id) ON DELETE SET NULL,
    CHECK(length(trim(title)) BETWEEN 1 AND 100)
);
CREATE INDEX idx_photo_albums_owner_updated ON photo_albums(owner_uid, updated_at DESC, id DESC);

CREATE TABLE photo_album_items (
    album_id INTEGER NOT NULL,
    asset_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    added_at INTEGER NOT NULL,
    PRIMARY KEY(album_id, asset_id),
    FOREIGN KEY(album_id) REFERENCES photo_albums(id) ON DELETE CASCADE,
    FOREIGN KEY(asset_id) REFERENCES photo_assets(id) ON DELETE CASCADE
);
CREATE INDEX idx_photo_album_items_order ON photo_album_items(album_id, position, asset_id);
CREATE INDEX idx_photo_album_items_asset ON photo_album_items(asset_id, album_id);

------------------------------------------------------------------------
-- Durable task queue
------------------------------------------------------------------------

CREATE TABLE task_queue (
    id TEXT PRIMARY KEY,
    queue TEXT NOT NULL,
    task_type TEXT NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    claimed_by TEXT,
    claimed_at INTEGER,
    lease_expires_at INTEGER,
    available_at INTEGER NOT NULL DEFAULT 0,
    parent_id TEXT,
    pending_children INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_error TEXT
);
CREATE INDEX idx_task_queue_claim ON task_queue(status, queue, available_at, created_at);

CREATE TABLE queue_slots (
    group_name TEXT NOT NULL,
    holder TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    slot_index INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (group_name, holder)
);

CREATE TABLE task_results (
    parent_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    result TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (parent_id, kind)
);

------------------------------------------------------------------------
-- Deduplication statistics
------------------------------------------------------------------------

CREATE TABLE dedup_stats_global (
    key TEXT PRIMARY KEY,
    value INTEGER NOT NULL
);

CREATE TABLE dedup_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp TEXT NOT NULL,
    path TEXT NOT NULL,
    saved_bytes INTEGER NOT NULL,
    event_type TEXT NOT NULL
);
