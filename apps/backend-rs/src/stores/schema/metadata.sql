-- The whole runtime metadata database: every store (inodes, photos, media,
-- task queue, chat) shares this file.
--
-- This file is the schema, not the first of a chain of migrations: a change
-- goes straight in here, and nothing carries an existing database forward
-- (no deployment is kept across a schema change; db-redesign 2026-09-20,
-- architecture-review-2026-10-16.md 段 F2). `Database::open` builds this
-- schema into a new file, and refuses a file whose schema differs from it
-- with a message to delete the file, instead of failing later on a missing
-- column.
--
-- No PRAGMAs here: connection settings belong to stores/db.rs.

------------------------------------------------------------------------
-- Inode tree
------------------------------------------------------------------------
--
-- `dir_entries` is the only record of the hierarchy: an inode's parent and
-- name are *derived* from it (a hard-linked file has several entries), and
-- `nlink` is a COUNT over it. `inode_paths` materialises every absolute
-- path so path resolution, photo virtual paths and audit paths are one
-- indexed lookup; it is maintained in the same transaction as dir_entries.

-- `uuid` names the inode outside the tree: in every `/files/{uuid}` URL, and
-- for a native file its blob in the pools (`<pool>/<uuid>`). Every inode has
-- one, folders and empty files too, and it never changes: a hard link shares
-- the inode, an overwrite writes the blob in place.
CREATE TABLE inodes (
    ino               INTEGER PRIMARY KEY,
    uuid              TEXT    NOT NULL UNIQUE,
    kind              INTEGER NOT NULL CHECK (kind BETWEEN 0 AND 4), -- FileKind, see kind_to_int
    mode              INTEGER NOT NULL,
    uid               INTEGER NOT NULL,
    gid               INTEGER NOT NULL,
    size              INTEGER NOT NULL DEFAULT 0,
    atime_ns          INTEGER NOT NULL,
    mtime_ns          INTEGER NOT NULL,
    ctime_ns          INTEGER NOT NULL,
    crtime_ns         INTEGER NOT NULL,
    symlink_target    TEXT,
    acl_inherit       INTEGER NOT NULL DEFAULT 0 CHECK (acl_inherit IN (0, 1)),
    acl_inherit_owner INTEGER NOT NULL DEFAULT 0 CHECK (acl_inherit_owner IN (0, 1)),
    -- Who last wrote the content, when that was recorded (SR-12): the second
    -- principal a relative reference in the file must be readable by. NULL =
    -- not recorded; the owner stands in.
    content_writer_uid INTEGER,
    -- How many times the content was written: +1 on every write that changes
    -- it (InodeUpdate::content_written). What everything derived from the
    -- content records it was made from: nobody sets it by hand, and a
    -- rewrite in the same second with the same size still moves it, where
    -- `(size, mtime)` did neither.
    content_version INTEGER NOT NULL DEFAULT 0,
    -- Where the content lives (`mounts`): the native store's pools, or a
    -- mount of a host folder or a Drive. A new inode takes its parent's; a
    -- mount's root is the first of its mount.
    mount_id          INTEGER NOT NULL DEFAULT 1 REFERENCES mounts(id),
    CHECK ((kind = 2) = (symlink_target IS NOT NULL))
);

CREATE INDEX idx_inodes_mount ON inodes(mount_id);

-- The places in the tree whose content comes from one source. Row 1 is the
-- native store and its root is the tree's (`/`); the others are the host
-- folders and Drives the settings mount (`FS_BACKENDS`), one row per name
-- (`config_id`, the place in the tree) ever configured. A mount taken out of
-- the settings is detached (`attached = 0`, its root taken out of its
-- folder), not deleted: a mistyped setting must not cost the shares, pages
-- and photos of everything under it. Only an admin deletes the row.
-- `root_ino` names an inode of this mount; it is not a foreign key, since
-- the two refer to each other.
CREATE TABLE mounts (
    id          INTEGER PRIMARY KEY,
    config_id   TEXT    NOT NULL UNIQUE,
    kind        TEXT    NOT NULL CHECK (kind IN ('native', 'local_dir', 'drive')),
    root_ino    INTEGER NOT NULL,
    attached    INTEGER NOT NULL DEFAULT 1 CHECK (attached IN (0, 1)),
    -- What the background walk does: everything (`full`), the names and
    -- attributes only (`metadata`), or nothing (`none`).
    background  TEXT    NOT NULL DEFAULT 'full' CHECK (background IN ('full', 'metadata', 'none')),
    -- Where a source's own change feed stands (a Drive's page token).
    sync_cursor TEXT
);
INSERT INTO mounts (id, config_id, kind, root_ino) VALUES (1, '', 'native', 1);

-- What a mount's source says about each of its inodes, as last seen: the key
-- the source knows it by (a host file's `st_dev:st_ino`, a Drive file's id)
-- and its version (`size:mtime_ns`; a Drive file's version). A key seen under
-- another name is the same inode moved; a version that moved is new content.
CREATE TABLE external_entries (
    ino            INTEGER PRIMARY KEY REFERENCES inodes(ino) ON DELETE CASCADE,
    mount_id       INTEGER NOT NULL REFERENCES mounts(id),
    source_key     TEXT    NOT NULL,
    source_version TEXT    NOT NULL,
    checked_at     INTEGER NOT NULL,
    UNIQUE (mount_id, source_key)
);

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
-- Kept by the tree store in the same transaction as every change of the tree
-- or of an ACL; never stored on the inode itself.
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

-- What the pipeline extracted from a file's bytes (ffprobe and exiftool
-- output, a ZIP's listing) as JSON, and the content version of the file
-- (inodes.content_version) it describes; json is NULL when the extraction
-- found nothing. Made by the media metadata worker only; the rich-metadata
-- API reads it, never during directory listings.
CREATE TABLE inode_rich_metadata (
    ino            INTEGER PRIMARY KEY REFERENCES inodes(ino) ON DELETE CASCADE,
    source_version INTEGER NOT NULL,
    json           TEXT
);

-- Free-form runtime parameters (rebuild checkpoints and the like).
CREATE TABLE system_kv (
    key   TEXT PRIMARY KEY,
    value TEXT
);

-- Next inode number to hand out (one row). MAX(ino) is still consulted as a
-- guard because callers may save inodes with explicit numbers.
CREATE TABLE inode_sequence (
    id   INTEGER PRIMARY KEY CHECK (id = 1),
    next INTEGER NOT NULL
);

-- One shape for every entrance (common/audit.rs AuditEntry). `source` is
-- where the change came in or the job that wrote the row; `authority_uid`
-- whose rights it used and whose log shows it; `actor_uid` who did it, NULL
-- when nobody with an account did (a share's visitor, a job).
CREATE TABLE audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp INTEGER NOT NULL,
    source TEXT NOT NULL,
    action TEXT NOT NULL,
    authority_uid INTEGER NOT NULL,
    actor_uid INTEGER,
    actor_gid INTEGER,
    ino INTEGER,
    full_path TEXT NOT NULL,
    status INTEGER NOT NULL,
    detail TEXT
);
CREATE INDEX idx_audit_timestamp ON audit_logs(timestamp DESC);
-- An ordinary user's log view reads only its own rows (SR-13).
CREATE INDEX idx_audit_uid ON audit_logs(authority_uid, id);

-- A share exposes one of: an inode subtree, a photo album, or an AI chat
-- conversation (read only, with the files the conversation showed:
-- chat-share-link-2026-11-22.md). The shares go with what they expose.
CREATE TABLE shares (
    token TEXT PRIMARY KEY,
    inode_id INTEGER REFERENCES inodes(ino) ON DELETE CASCADE,
    photo_album_id INTEGER REFERENCES photo_albums(id) ON DELETE CASCADE,
    chat_session_id TEXT REFERENCES ai_chat_sessions(id) ON DELETE CASCADE,
    password_hash TEXT,
    expires_at INTEGER,
    created_at INTEGER NOT NULL,
    created_by INTEGER NOT NULL,
    allow_write INTEGER NOT NULL DEFAULT 0 CHECK (allow_write IN (0, 1)),
    allow_photo_mode INTEGER NOT NULL DEFAULT 0 CHECK (allow_photo_mode IN (0, 1)),
    CHECK ((inode_id IS NOT NULL) + (photo_album_id IS NOT NULL) + (chat_session_id IS NOT NULL) = 1)
);
CREATE INDEX idx_shares_inode ON shares(inode_id);
CREATE INDEX idx_shares_photo_album ON shares(photo_album_id);
CREATE INDEX idx_shares_chat_session ON shares(chat_session_id);

-- What the visitors of a share that allows writing have put there, counted
-- before each take-in by a conditional UPDATE: the base of the per-share
-- limits (FS_SHARE_UPLOAD_MAX_BYTES / _FILES). Anyone the link leaked to
-- could fill the data directory before (security-review-fixes-2026-10-07.md SC-40).
CREATE TABLE share_upload_usage (
    token TEXT PRIMARY KEY REFERENCES shares(token) ON DELETE CASCADE,
    bytes INTEGER NOT NULL DEFAULT 0 CHECK (bytes >= 0),
    files INTEGER NOT NULL DEFAULT 0 CHECK (files >= 0)
);

CREATE TABLE published_pages (
    slug TEXT PRIMARY KEY,
    inode_id INTEGER NOT NULL,
    owner_uid INTEGER NOT NULL DEFAULT 0,
    password_hash TEXT NULL,
    expires_at INTEGER NULL,
    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
    FOREIGN KEY (inode_id) REFERENCES inodes(ino) ON DELETE CASCADE
);
CREATE INDEX idx_published_inode ON published_pages(inode_id);

-- Login sessions (security-review-fixes-2026-10-06.md SR-48). The session cookie
-- carries only a random id; the row is what makes it a session, so a logout
-- (deleting the row) ends every copy of the cookie. `id_hash` is the SHA-256
-- of that id, so reading this file does not give a cookie. `oidc_sid` is the
-- IdP's session (the ID token's `sid`), for a front-channel logout that
-- arrives without our cookie. Lifetimes are judged on read against the
-- current settings; a new login sweeps out what has expired.
CREATE TABLE auth_sessions (
    id_hash    TEXT    PRIMARY KEY,
    uid        INTEGER NOT NULL,
    oidc_admin INTEGER NOT NULL CHECK (oidc_admin IN (0, 1)),
    issued_at  INTEGER NOT NULL,
    generation TEXT    NOT NULL,
    oidc_sid   TEXT
);
CREATE INDEX idx_auth_sessions_uid ON auth_sessions(uid, issued_at);
CREATE INDEX idx_auth_sessions_issued ON auth_sessions(issued_at);
CREATE INDEX idx_auth_sessions_oidc_sid ON auth_sessions(oidc_sid);

------------------------------------------------------------------------
-- Media metadata (content-intrinsic, keyed by the file's uuid; dies with the file)
------------------------------------------------------------------------

CREATE TABLE media_metadata (
    blob_id TEXT PRIMARY KEY REFERENCES inodes(uuid) ON DELETE CASCADE,
    media_type TEXT NOT NULL,
    mime TEXT,
    extension TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    duration_ms INTEGER,
    captured_at INTEGER,                -- UTC seconds (EXIF times have no zone; treated as UTC)
    gps_lat REAL,
    gps_lon REAL,
    gps_alt REAL,
    place_label TEXT,
    full_address TEXT,
    postal_code TEXT,
    camera_make TEXT,
    camera_model TEXT,
    lens_model TEXT,
    iso REAL,
    f_number REAL,
    exposure_time REAL,                 -- seconds
    focal_length REAL,                  -- millimetres
    orientation TEXT,
    raw_metadata TEXT,
    extracted_at INTEGER,
    updated_at INTEGER NOT NULL,
    -- The inode's content_version the row was read from.
    source_version INTEGER NOT NULL DEFAULT -1,
    -- The spot the reverse geocoder is asked about, and its answer is kept
    -- under (`photo_geocode_cache.cache_key`).
    geocode_key TEXT GENERATED ALWAYS AS (
        CASE WHEN gps_lat IS NOT NULL AND gps_lon IS NOT NULL
             THEN printf('%.6f:%.6f', gps_lat, gps_lon) END) VIRTUAL
);
-- The photos of one spot, for the triggers on the geocoder's answers.
CREATE INDEX idx_media_metadata_geocode ON media_metadata(geocode_key) WHERE geocode_key IS NOT NULL;

-- Whisper output, keyed by content. `source_version` is the inode's
-- content_version when the text was stored: overwriting a file keeps its
-- uuid, so the row alone cannot say whether the text still describes what is
-- in the file. A reader compares it before reusing the text, and
-- media_metadata_event_worker deletes rows whose version is not the file's.
CREATE TABLE media_transcriptions (
    blob_id TEXT PRIMARY KEY REFERENCES inodes(uuid) ON DELETE CASCADE,
    transcription_json TEXT NOT NULL,
    source_version INTEGER NOT NULL DEFAULT -1
);

-- What a person corrected in the row above: the whole of it, corrected, in the
-- same shape. The models' own reading stays beside it, so it can be gone back
-- to, and a new run of the models does not write over the correction.
--
-- It counts while its version is the reading's (`media_words`). One of an
-- earlier content is kept, not used: the words were a person's work, and the
-- same content may come back (word-corrections-2026-12-28.md).
CREATE TABLE media_word_corrections (
    blob_id TEXT PRIMARY KEY REFERENCES inodes(uuid) ON DELETE CASCADE,
    corrected_json TEXT NOT NULL,
    source_version INTEGER NOT NULL,
    -- The reading it was made on (`word_corrections::reading_hash`): when the
    -- models read the same in a later content (its tags were edited), the
    -- correction is of that content too.
    reading_hash TEXT NOT NULL,
    corrected_at INTEGER NOT NULL
);

-- The words of a file, for every reader: the corrected ones, else the models'.
CREATE VIEW media_words AS
SELECT t.blob_id,
       COALESCE(c.corrected_json, t.transcription_json) AS words_json,
       t.source_version,
       c.blob_id IS NOT NULL                            AS corrected
FROM media_transcriptions t
LEFT JOIN media_word_corrections c ON c.blob_id = t.blob_id AND c.source_version = t.source_version;

-- Vision-model captions for sampled video frames, with the same fingerprint
-- rule as media_transcriptions above. They are kept here
-- rather than read back out of Qdrant because the Qdrant payload trims long
-- text and carries no fingerprint, so it cannot be replayed faithfully.
CREATE TABLE media_frame_captions (
    blob_id TEXT PRIMARY KEY REFERENCES inodes(uuid) ON DELETE CASCADE,
    units_json TEXT NOT NULL,
    source_version INTEGER NOT NULL DEFAULT -1,
    -- Where the captioned moments came from: the photo index's scenes, or an
    -- even spacing while it had none. Captions from a spacing stop being
    -- reusable once the video has scenes
    -- (architecture-review-video-frames-2026-10-18.md).
    frame_source TEXT NOT NULL CHECK (frame_source IN ('scenes', 'interval'))
);

-- The vision caption for a still image, with the same fingerprint rule as the
-- two tables above. Video frames go to media_frame_captions; this is the
-- single caption a photo gets. It is stored for two reasons the Qdrant payload
-- cannot serve: the lexical index (photo_search_fts) needs the text in SQL,
-- and re-embedding with a different model must not re-run the vision model.
-- `keywords_json` is the search-keyword line the caption prompt asks for,
-- split into an array, or `[]` when the model did not produce one.
CREATE TABLE media_image_captions (
    blob_id TEXT PRIMARY KEY REFERENCES inodes(uuid) ON DELETE CASCADE,
    caption_text TEXT NOT NULL,
    caption_model TEXT NOT NULL DEFAULT '',
    caption_provider TEXT NOT NULL DEFAULT '',
    keywords_json TEXT NOT NULL DEFAULT '[]',
    source_version INTEGER NOT NULL DEFAULT -1
);

------------------------------------------------------------------------
-- Photos
------------------------------------------------------------------------

-- Photo Explorer state for one file in the tree. Everything that describes
-- the *content* (EXIF, dimensions, camera, place) lives in media_metadata and
-- everything that describes the *tree position* (path, name, uuid, owner) in
-- the inode tables; photo_asset_view joins them back into the row shape the
-- API uses. The row goes with its inode, and its faces, frames, album and
-- similarity entries with it.
CREATE TABLE photo_assets (
    ino                   INTEGER PRIMARY KEY REFERENCES inodes(ino) ON DELETE CASCADE,
    extension             TEXT    NOT NULL,                -- name-derived, so it stays here
    image_embedding_model TEXT,
    image_embedding       BLOB,
    -- The model whose vector is currently published to the photo vector
    -- collection. NULL means "not published yet".
    clip_published_model  TEXT,
    perceptual_hash       TEXT,
    face_count            INTEGER NOT NULL DEFAULT 0,
    -- Whether face detection has looked at this asset. One indexed while it
    -- was switched off has no faces because nobody looked, which the
    -- reconcile tells apart from one with nobody in it (photo_reconcile).
    faces_analyzed        INTEGER NOT NULL DEFAULT 0 CHECK (faces_analyzed IN (0, 1)),
    photo_index_status    TEXT    NOT NULL DEFAULT 'metadata'
                          CHECK (photo_index_status IN ('metadata', 'queued', 'ready', 'error', 'skipped')),
    last_indexed_at       INTEGER,
    -- The content version (inodes.content_version) the vector, the hash, the
    -- frames and faces_analyzed are of. NULL: not analysed. What is on record
    -- of a stage never outlives the content it was made from
    -- (metadata-architecture-fixes-2026-12-28.md M4).
    analyzed_version      INTEGER,
    last_error            TEXT,
    derivative_status     TEXT    NOT NULL DEFAULT 'pending'
                          CHECK (derivative_status IN ('pending', 'ready', 'error')),
    derivative_error      TEXT,
    derivative_updated_at INTEGER,
    -- When it was taken, in UTC seconds: what the file says (media_metadata.
    -- captured_at), else the file's modification time. What every list of
    -- photos is ordered by, so it is kept here, where an index can hold it;
    -- only the triggers below write it (db-redesign-2026-12-28.md D4).
    taken_at              INTEGER NOT NULL DEFAULT 0,
    created_at            INTEGER NOT NULL,
    updated_at            INTEGER NOT NULL
);
CREATE INDEX idx_photo_assets_index_status ON photo_assets(photo_index_status);
CREATE INDEX idx_photo_assets_taken ON photo_assets(taken_at DESC, ino DESC);
CREATE INDEX idx_photo_assets_phash ON photo_assets(perceptual_hash);
-- "Which assets have a vector that is not published": asked when the picture
-- model is first known or changes, and counted for the image search's
-- progress. The partial index carries only the rows that can answer yes.
CREATE INDEX idx_photo_assets_clip_unpublished ON photo_assets(ino)
    WHERE image_embedding IS NOT NULL AND clip_published_model IS NULL;

CREATE TRIGGER photo_assets_taken_at AFTER INSERT ON photo_assets
BEGIN
    UPDATE photo_assets SET taken_at = COALESCE(m.captured_at, i.mtime_ns / 1000000000)
    FROM inodes i LEFT JOIN media_metadata m ON m.blob_id = i.uuid
    WHERE photo_assets.ino = NEW.ino AND i.ino = NEW.ino;
END;
CREATE TRIGGER media_metadata_taken_at_insert AFTER INSERT ON media_metadata
BEGIN
    UPDATE photo_assets SET taken_at = COALESCE(NEW.captured_at, i.mtime_ns / 1000000000)
    FROM inodes i WHERE i.uuid = NEW.blob_id AND photo_assets.ino = i.ino;
END;
CREATE TRIGGER media_metadata_taken_at_update AFTER UPDATE OF captured_at ON media_metadata
WHEN OLD.captured_at IS NOT NEW.captured_at
BEGIN
    UPDATE photo_assets SET taken_at = COALESCE(NEW.captured_at, i.mtime_ns / 1000000000)
    FROM inodes i WHERE i.uuid = NEW.blob_id AND photo_assets.ino = i.ino;
END;
CREATE TRIGGER media_metadata_taken_at_delete AFTER DELETE ON media_metadata
WHEN OLD.captured_at IS NOT NULL
BEGIN
    UPDATE photo_assets SET taken_at = i.mtime_ns / 1000000000
    FROM inodes i WHERE i.uuid = OLD.blob_id AND photo_assets.ino = i.ino;
END;
CREATE TRIGGER inodes_taken_at AFTER UPDATE OF mtime_ns ON inodes
WHEN OLD.mtime_ns / 1000000000 IS NOT NEW.mtime_ns / 1000000000
BEGIN
    UPDATE photo_assets SET taken_at = NEW.mtime_ns / 1000000000
    WHERE ino = NEW.ino
      AND NOT EXISTS (SELECT 1 FROM media_metadata m WHERE m.blob_id = NEW.uuid AND m.captured_at IS NOT NULL);
END;

-- What a photo whose file was deleted leaves for the photo event worker: the
-- row went with the inode, in the deleting transaction, but the stream still
-- has to say the photo went, and who could see it
-- only `FileDeleted` knows (photo_event_worker). Written by the trigger below
-- before the inode's row goes, while the photo's and the media's rows are
-- still there; taken by the worker when it has said so.
CREATE TABLE photo_assets_removed (
    ino        INTEGER PRIMARY KEY,
    file_uuid  TEXT    NOT NULL,
    extension  TEXT    NOT NULL,
    media_type TEXT    NOT NULL,
    face_count INTEGER NOT NULL,
    removed_at INTEGER NOT NULL
);

CREATE TRIGGER inodes_leave_photo_tombstone BEFORE DELETE ON inodes
BEGIN
    INSERT OR REPLACE INTO photo_assets_removed
        (ino, file_uuid, extension, media_type, face_count, removed_at)
    SELECT a.ino, OLD.uuid, a.extension,
           COALESCE((SELECT m.media_type FROM media_metadata m WHERE m.blob_id = OLD.uuid), ''),
           (SELECT COUNT(*) FROM photo_asset_faces f WHERE f.asset_id = a.ino),
           CAST(strftime('%s', 'now') AS INTEGER)
    FROM photo_assets a
    WHERE a.ino = OLD.ino;
END;

-- The search text is a virtual table, which no foreign key reaches.
CREATE TRIGGER photo_assets_drop_search_text AFTER DELETE ON photo_assets
BEGIN
    DELETE FROM photo_search_fts WHERE rowid = OLD.ino;
END;

-- One image vector per kept keyframe of a video, so a text query can reach
-- any moment in it rather than only the instant the poster frame caught.
--
-- Kept here as well as in the vector collection for one reason: republishing
-- after a lost or rebuilt collection is then a database read instead of a
-- second pass over the GPU. Stills have no row here; their single vector
-- lives on photo_assets.
--
-- The rows are already thinned (consecutive near-duplicate frames dropped),
-- which is what keeps this to tens of rows per video rather than thousands.
CREATE TABLE photo_asset_frames (
    ino       INTEGER NOT NULL REFERENCES photo_assets(ino) ON DELETE CASCADE,
    frame_ms  INTEGER NOT NULL,
    embedding BLOB    NOT NULL,
    PRIMARY KEY (ino, frame_ms)
) WITHOUT ROWID;

-- The lexical half of photo search: filename, path, place, camera, people,
-- caption and OCR text for one asset, pre-tokenised by common::text_tokens
-- (CJK character bigrams, Latin words whole) and joined by spaces.
--
-- unicode61 does not segment Japanese, and FTS5's own `trigram` tokeniser
-- cannot match a two-character query at all -- `MATCH '東京'` returned nothing
-- when it was measured on 2026-09-08, which is why the repo had no FTS table
-- until now. Pre-tokenising into bigrams moves the segmentation decision into
-- our code, where the query side can use the identical function, so a
-- two-character query is a one-token phrase and matches.
--
-- `kanji` holds every kanji of the same text, one token each. Bigrams
-- leave a one-kanji query nothing to match unless the kanji stood alone:
-- 犬の散歩 is stored as 犬の・の散・散歩, so 犬 missed it (PA-137). A query
-- word that is a single kanji is looked up in this column instead.
--
-- `rowid` is the asset's ino: FTS5 gives a virtual table a rowid for free and
-- deleting by it is an index lookup, while an UNINDEXED ino column would make
-- every delete a table scan.
CREATE VIRTUAL TABLE photo_search_fts USING fts5(grams, kanji, tokenize = 'unicode61');

-- What the reverse geocoder said for one spot (the coordinates to six
-- decimals, `media_places.geocode_key`). The geocoder's names live here only:
-- they were copied into media_metadata too, where the next read of the file
-- overwrote them, so a column held the file's name or the geocoder's by the
-- order the workers ran in (architecture-review-photo-places-2026-10-18.md).
CREATE TABLE photo_geocode_cache (
    cache_key TEXT PRIMARY KEY,
    place_label TEXT,
    full_address TEXT,
    postal_code TEXT,
    resolved_at INTEGER NOT NULL
);

-- Where a file was taken, by name: what the file says (media_metadata keeps
-- only that), else what the reverse geocoder said for its coordinates. The
-- one rule for every reader: the photo rows, the place list, the filter,
-- the search text and a file's media metadata.
CREATE VIEW media_places AS
SELECT m.blob_id,
       m.geocode_key,
       COALESCE(m.place_label, g.place_label)   AS place_label,
       COALESCE(m.full_address, g.full_address) AS full_address,
       COALESCE(m.postal_code, g.postal_code)   AS postal_code
FROM media_metadata m
LEFT JOIN photo_geocode_cache g ON g.cache_key = m.geocode_key;

-- The row shape photo_store reads (`ASSET_SELECT_COLUMNS`). `id` is the ino.
-- Its path and its name are of the file's first name, the tree's rule for a
-- file with several (`TreeStore::load_inodes`, `get_path`).
CREATE VIEW photo_asset_view AS
SELECT a.ino                                            AS id,
       i.uuid                                           AS file_uuid,
       a.ino                                            AS ino,
       COALESCE((SELECT CASE p.path WHEN '/' THEN '/' ELSE p.path || '/' END || d.name
                 FROM dir_entries d JOIN inode_paths p ON p.ino = d.parent_ino
                 WHERE d.child_ino = a.ino
                 ORDER BY d.parent_ino, d.name LIMIT 1), '')                     AS virtual_path,
       COALESCE((SELECT d.name FROM dir_entries d WHERE d.child_ino = a.ino
                 ORDER BY d.parent_ino, d.name LIMIT 1), '')                     AS filename,
       COALESCE(m.media_type, '')                       AS media_type,
       m.mime                                           AS mime,
       a.extension                                      AS extension,
       i.size                                           AS size,
       m.width, m.height, m.duration_ms, m.captured_at,
       i.mtime_ns / 1000000000                          AS modified_at,
       a.taken_at,
       m.gps_lat, m.gps_lon, m.gps_alt,
       (SELECT p.place_label FROM media_places p WHERE p.blob_id = i.uuid)  AS place_label,
       (SELECT p.full_address FROM media_places p WHERE p.blob_id = i.uuid) AS full_address,
       (SELECT p.postal_code FROM media_places p WHERE p.blob_id = i.uuid)  AS postal_code,
       m.camera_make, m.camera_model, m.lens_model, m.iso, m.f_number, m.exposure_time,
       m.focal_length, m.orientation,
       a.face_count, a.photo_index_status, a.last_indexed_at, a.last_error,
       a.derivative_status, a.derivative_error, a.derivative_updated_at,
       a.image_embedding_model, a.image_embedding, a.perceptual_hash,
       a.created_at, a.updated_at,
       COALESCE(m.source_version, -1)                   AS source_version
FROM photo_assets a
JOIN inodes i              ON i.ino = a.ino
LEFT JOIN media_metadata m ON m.blob_id = i.uuid;

-- A face cluster: who a face belongs to, before anyone named them. How many
-- faces it has and which one shows it are derived (photo_face_cluster_stats),
-- and what a new face is matched against is its exemplars
-- (photo_cluster_exemplars): the cluster stores no figure of its own to go
-- stale (architecture-review-face-clusters-2026-10-18.md).
CREATE TABLE photo_face_clusters (
    -- AUTOINCREMENT: one whose photos are gone is deleted, and a screen that
    -- still shows it must not reach another.
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cluster_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'hidden')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    -- The owner of the photos whose faces it holds. Automatic clustering
    -- stays within one owner's photos, so nobody sees the names others gave
    -- the faces in their private photos (security-review-2026-10-07.md SC-20).
    owner_uid INTEGER
);
CREATE INDEX idx_photo_face_clusters_owner ON photo_face_clusters(owner_uid, status);

CREATE TABLE photo_asset_faces (
    -- AUTOINCREMENT: a face id is never handed out again, so a crop cached
    -- under a deleted face's id cannot come back as another face (PA-63).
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
    manual_status TEXT NOT NULL DEFAULT 'none'
        CHECK (manual_status IN ('none', 'moved', 'confirmed', 'ignored', 'not_a_face')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    -- The cluster the face is in (a move by hand wins over the clustering),
    -- and whether it counts (not marked "not a face" or ignored): the one
    -- definition every query reads (architecture-review-photo-faces-2026-10-18.md).
    -- Rust's is `ManualStatus::counted`, held to this by a test.
    effective_cluster_id INTEGER GENERATED ALWAYS AS (COALESCE(manual_cluster_id, cluster_id)) VIRTUAL,
    counted INTEGER GENERATED ALWAYS AS (manual_status NOT IN ('not_a_face', 'ignored')) VIRTUAL,
    FOREIGN KEY(asset_id) REFERENCES photo_assets(ino) ON DELETE CASCADE,
    FOREIGN KEY(cluster_id) REFERENCES photo_face_clusters(id) ON DELETE SET NULL,
    FOREIGN KEY(manual_cluster_id) REFERENCES photo_face_clusters(id) ON DELETE SET NULL
);
CREATE INDEX idx_photo_asset_faces_asset ON photo_asset_faces(asset_id);
CREATE INDEX idx_photo_asset_faces_effective_cluster ON photo_asset_faces(effective_cluster_id);

-- How many counted faces a cluster has, on how many photos, and the face
-- that shows it (the most confident counted one) with its photo. Derived:
-- the stored figures had to be recounted by every write that moved a face,
-- ten places and a trigger, and the screens counted again anyway.
CREATE VIEW photo_face_cluster_stats AS
SELECT c.id AS cluster_id,
       (SELECT COUNT(*) FROM photo_asset_faces f
        WHERE f.effective_cluster_id = c.id AND f.counted) AS face_count,
       (SELECT COUNT(DISTINCT f.asset_id) FROM photo_asset_faces f
        WHERE f.effective_cluster_id = c.id AND f.counted) AS asset_count,
       (SELECT f.id FROM photo_asset_faces f
        WHERE f.effective_cluster_id = c.id AND f.counted
        ORDER BY f.confidence DESC NULLS LAST, f.id ASC LIMIT 1) AS representative_face_id,
       (SELECT f.asset_id FROM photo_asset_faces f
        WHERE f.effective_cluster_id = c.id AND f.counted
        ORDER BY f.confidence DESC NULLS LAST, f.id ASC LIMIT 1) AS representative_asset_id
FROM photo_face_clusters c;

-- What a new face is matched against: the face a cluster began with, and the
-- faces moved into it, split off into it or confirmed in it by hand, the
-- newest seven of them. A face joins the cluster with the most similar
-- exemplar. The cluster kept the embedding of its first face only, so
-- correcting a cluster by hand never changed what joined it next. Copies of
-- the embeddings: a photo analysed again replaces its face rows, not what
-- its cluster is.
CREATE TABLE photo_cluster_exemplars (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    cluster_id      INTEGER NOT NULL REFERENCES photo_face_clusters(id) ON DELETE CASCADE,
    embedding_model TEXT,
    embedding       BLOB    NOT NULL,
    added_at        INTEGER NOT NULL
);
CREATE INDEX idx_photo_cluster_exemplars_cluster ON photo_cluster_exemplars(cluster_id);

-- A number that moves whenever what a face is matched against changes: an
-- exemplar added or dropped, a cluster hidden or given to another owner. A
-- match computed outside the write lock still holds under it when the number
-- is the one it was computed at (face-cluster-match-outside-writer-2026-10-13.md).
CREATE TABLE photo_face_match_version (
    id      INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL
);
INSERT INTO photo_face_match_version (id, version) VALUES (1, 0);
CREATE TRIGGER photo_cluster_exemplars_match_version_insert AFTER INSERT ON photo_cluster_exemplars
BEGIN
    UPDATE photo_face_match_version SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER photo_cluster_exemplars_match_version_delete AFTER DELETE ON photo_cluster_exemplars
BEGIN
    UPDATE photo_face_match_version SET version = version + 1 WHERE id = 1;
END;
CREATE TRIGGER photo_face_clusters_match_version AFTER UPDATE OF status, owner_uid ON photo_face_clusters
BEGIN
    UPDATE photo_face_match_version SET version = version + 1 WHERE id = 1;
END;

-- A name is unique per creator (idx_photo_people_creator_name), not over
-- everyone: whether a create or a rename failed on the name told anyone
-- that someone else had a person of that name in private photos
-- (security-review-2026-10-10.md SD-26).
CREATE TABLE photo_people (
    id INTEGER PRIMARY KEY,
    display_name TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    aliases TEXT,
    -- Who created it through the API (NULL: not recorded). A person with no
    -- cluster has no photo to decide who may change it, so its creator does
    -- (security-review-2026-10-06.md SR-22).
    created_by INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE photo_unnamed_people (
    person_id INTEGER PRIMARY KEY,
    FOREIGN KEY(person_id) REFERENCES photo_people(id) ON DELETE CASCADE
);

-- The clusters of a person (a cluster is one person's at most), and which
-- of them shows the person: `is_primary`, at most one per person. The person
-- row kept a primary cluster too, and the two were repaired back together.
CREATE TABLE photo_person_clusters (
    person_id INTEGER NOT NULL,
    cluster_id INTEGER NOT NULL,
    is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
    created_at INTEGER NOT NULL,
    PRIMARY KEY(person_id, cluster_id),
    UNIQUE(cluster_id),
    FOREIGN KEY(person_id) REFERENCES photo_people(id) ON DELETE CASCADE,
    FOREIGN KEY(cluster_id) REFERENCES photo_face_clusters(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX idx_photo_person_clusters_primary ON photo_person_clusters(person_id) WHERE is_primary;

CREATE TABLE photo_person_groups (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    -- Who made it: they, an admin, or whoever may change every member may
    -- rename, move or delete it (security-review-2026-10-07.md SC-61).
    created_by INTEGER,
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

CREATE TABLE photo_similarity_groups (
    id INTEGER PRIMARY KEY,
    group_key TEXT NOT NULL UNIQUE,
    reason TEXT NOT NULL,
    time_window_seconds INTEGER,
    representative_asset_id INTEGER,
    score REAL,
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
    FOREIGN KEY(asset_id) REFERENCES photo_assets(ino) ON DELETE CASCADE
);

CREATE TABLE photo_user_index_settings (
    uid INTEGER PRIMARY KEY,
    mode TEXT NOT NULL DEFAULT 'blacklist' CHECK (mode IN ('blacklist', 'whitelist')),
    updated_at INTEGER NOT NULL
);

-- Keyed by directory inode so the rule follows a rename; the path is
-- resolved through inode_paths when read.
CREATE TABLE photo_user_index_dir_rules (
    uid INTEGER NOT NULL,
    ino INTEGER NOT NULL REFERENCES inodes(ino) ON DELETE CASCADE,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(uid, ino)
);
CREATE INDEX idx_photo_user_index_dir_rules_ino ON photo_user_index_dir_rules(ino);

CREATE TABLE photo_user_index_extension_rules (
    uid INTEGER NOT NULL,
    extension TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(uid, extension)
);

CREATE TABLE photo_albums (
    -- AUTOINCREMENT: an album's id is never handed out again.
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_uid INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    cover_asset_id INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY(cover_asset_id) REFERENCES photo_assets(ino) ON DELETE SET NULL,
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
    FOREIGN KEY(asset_id) REFERENCES photo_assets(ino) ON DELETE CASCADE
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
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'waiting', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    claimed_by TEXT,
    -- Of the claim that runs it: a new one each time it is handed out, which
    -- what ends the run has to name. A worker whose lease ran out may still
    -- report, when the task is another run's (metadata-architecture-fixes-2026-12-28.md M3).
    claim_token TEXT,
    claimed_at INTEGER,
    lease_expires_at INTEGER,
    available_at INTEGER NOT NULL DEFAULT 0,
    parent_id TEXT,
    pending_children INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_error TEXT,
    -- Set when a task is enqueued again under the id of one that is running
    -- (or waiting for its children): what is running may be stale, so
    -- complete() puts the row back to pending once instead of deleting it
    -- (efficiency-fixes-2026-09-19.md 段 1).
    rerun INTEGER NOT NULL DEFAULT 0
);
-- claim's `ORDER BY created_at, id` read in index order. With available_at
-- (a range condition) before created_at, every claim sorted in a temp B-tree
-- (efficiency-fixes-2026-09-19.md 段 4).
CREATE INDEX idx_task_queue_claim_order ON task_queue(status, queue, created_at, id, available_at);
-- The parents that still have a child to wait for, read from the index alone
-- (`parents_with_children!`). Most rows have no parent and are not in it. The
-- status comes first: with parent_id first the planner passes the index over
-- for the one above, and reads every pending row.
CREATE INDEX idx_task_queue_parent ON task_queue(status, parent_id) WHERE parent_id IS NOT NULL;

CREATE TABLE task_results (
    parent_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    result TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (parent_id, kind)
);

-- What the RAG index knows about each blob, so a dropped event can be noticed.
--
-- The FsEvent bus is a lossy broadcast: under a bulk import a subscriber can
-- fall behind and miss events, and the files behind them then stay unindexed
-- until someone touches them again. Photos have `photo_index` scanning to fall
-- back on; RAG had nothing.
--
-- This table is that fallback's other half: `rag_reconcile_worker` joins it
-- against `inodes` and queues the files whose content has no vectors, or whose
-- vectors predate the bytes on disk. `status` distinguishes a successful index
-- from one that failed for good, so a file that can never be indexed is not
-- re-queued every cycle — its content has to change first.
CREATE TABLE rag_index_state (
    blob_id          TEXT    PRIMARY KEY REFERENCES inodes(uuid) ON DELETE CASCADE,
    -- 'ok' = vectors are current for the recorded content.
    -- 'failed' = the task exhausted its retries for this content.
    -- 'partial' = indexed, but a stage failed (caption / OCR / transcription);
    --             the reconcile pass runs it again after a while (PA-95).
    status           TEXT    NOT NULL CHECK (status IN ('ok', 'failed', 'partial')),
    indexed_at       INTEGER NOT NULL,
    -- The inode's content_version the task read. A later write moves the
    -- inode's, which is what makes the file stale again.
    indexed_version  INTEGER NOT NULL,
    -- For a video, where the moments its frame captions in the index came
    -- from (NULL: none were made). 'interval' is stale once the photo index
    -- has the video's scenes, and the run that describes them records
    -- 'scenes'; a run that makes no captions records NULL and ends it
    -- (architecture-review-video-frames-2026-10-18.md).
    frames           TEXT    CHECK (frames IN ('scenes', 'interval')),
    -- The model stages ('caption', 'ocr', 'transcription', comma-separated)
    -- the switches asked for but no row of the endpoint table served, so the
    -- run left them out (NULL: none). Stale once a row serves one of them
    -- (ai-feature-availability-2026-10-27.md).
    unserved         TEXT
);

-- What the RAG index's units say, as words, for the search that does not need
-- the embedding (ai-router-2026-11-01.md C2b). The vectors are in Qdrant and
-- need AI-Router to be asked for; these rows are the words of the same units,
-- written by the index worker with them (`POST /worker/files/:uuid/lexical`),
-- so a query is still answered when the router is away or its embedding is
-- another model than the index holds: the search takes the best words, then
-- reads the unit's payload from Qdrant by its point id, which is made of
-- (blob_id, unit_index, unit_type).
--
-- `id` is the rowid of the FTS table below (deleting by it is an index
-- lookup); a unit gone, replaced or cascaded with its inode takes its words
-- with it by the trigger.
CREATE TABLE rag_unit_texts (
    id         INTEGER PRIMARY KEY,
    blob_id    TEXT    NOT NULL REFERENCES inodes(uuid) ON DELETE CASCADE,
    unit_index INTEGER NOT NULL,
    unit_type  TEXT    NOT NULL,
    -- The unit's modality ('text', 'image', 'video', ...): the photo search
    -- asks for the units of images and videos only.
    modality   TEXT    NOT NULL,
    UNIQUE (blob_id, unit_index)
);
-- The words, as the photo search's are (`common::text_tokens`): two characters
-- at a time, and a column of single kanji for a one-kanji query word.
CREATE VIRTUAL TABLE rag_units_fts USING fts5(grams, kanji, tokenize = 'unicode61');
CREATE TRIGGER rag_unit_texts_words_gone AFTER DELETE ON rag_unit_texts BEGIN
    DELETE FROM rag_units_fts WHERE rowid = OLD.id;
END;

------------------------------------------------------------------------
-- AI chat
------------------------------------------------------------------------
--
-- The conversation is owned by the server, not by the browser.
--
-- Until 2026-09-23 the whole history lived in one IndexedDB entry keyed
-- `'default'`: one conversation per browser, invisible to any other device,
-- and gone when the tab's storage was cleared. Worse, what the *model* saw
-- was a separate thing -- the client posted the last 8 `{role, content}`
-- pairs, so every tool result, attachment and thought from an earlier turn
-- was dropped on the way back in (ai-chat-session-storage-2026-09-23.md).
--
-- These tables are the single copy: the chat loop writes each turn as it
-- runs, the next turn rebuilds its prompt from them, and the UI renders
-- them. Nothing about a conversation is kept client-side.

CREATE TABLE ai_chat_sessions (
    id                  TEXT    PRIMARY KEY,
    owner_uid           INTEGER NOT NULL,
    title               TEXT    NOT NULL DEFAULT '',
    -- 1 once the user renamed it: automatic naming must not overwrite that.
    title_overridden    INTEGER NOT NULL DEFAULT 0,
    -- Endpoint-table row this conversation is on, so switching model is per
    -- conversation rather than per browser (llm-provider-openai-compat).
    model_id            TEXT,
    pinned              INTEGER NOT NULL DEFAULT 0,
    -- The last step's window accounting, so reopening a conversation can
    -- redraw the composer's gauge without replaying the turn.
    last_prompt_tokens  INTEGER,
    last_context_length INTEGER,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL,
    -- 1 once the conversation has read anything (a file, a search, an MCP
    -- result, an attachment): web_search then asks before it runs (SC-51).
    -- Never cleared, since editing a message does not unread what was read
    -- (security-review-2026-10-10.md SD-65).
    has_read            INTEGER NOT NULL DEFAULT 0,
    -- 1 when a schedule's run answered in it and its owner has not opened it
    -- since (chat-design-memory-schedule-2026-11-23.md S1); opening clears it.
    unread              INTEGER NOT NULL DEFAULT 0 CHECK (unread IN (0, 1)),
    -- The places under which a card of this conversation writes, deletes or
    -- moves without a click, inside "ask" (Issue #28,
    -- github-issues-19-30-2026-12-04.md): a JSON array of absolute paths, as
    -- a schedule's `writable_places`. Only while the admin allows full access.
    writable_places     TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(writable_places) AND json_type(writable_places) = 'array'),
    CHECK (length(title) <= 200)
);
CREATE INDEX idx_ai_chat_sessions_owner
    ON ai_chat_sessions(owner_uid, pinned DESC, updated_at DESC, id DESC);

-- One turn's worth of one side of the conversation.
--
-- `content` and `model_content` are deliberately separate. What the user
-- typed is not what the model was given (attachments are folded into a
-- prompt block first), and what the model wrote is not what the UI draws
-- (the trace, sources and todos hang off the same row). Keeping both means
-- the next turn reconstructs exactly the prompt the previous one ran with,
-- instead of the approximation the client used to post back.
CREATE TABLE ai_chat_messages (
    id              TEXT    PRIMARY KEY,
    session_id      TEXT    NOT NULL REFERENCES ai_chat_sessions(id) ON DELETE CASCADE,
    -- Position within the session, 1-based. Editing a message truncates
    -- everything from its seq onwards.
    seq             INTEGER NOT NULL,
    role            TEXT    NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    -- What the UI puts in the bubble.
    content         TEXT    NOT NULL DEFAULT '',
    -- What the next turn hands the model. NULL = use `content`.
    model_content   TEXT,
    -- UI-only. The first MAX_THINKING_CHARS of the thinking; how long it
    -- was in all and its last line are kept beside it, because opening a
    -- conversation shows the last line and sends none of the text
    -- (chat-history-light-2026-10-23.md).
    thinking        TEXT,
    thinking_chars  INTEGER NOT NULL DEFAULT 0,
    thinking_tail   TEXT,
    -- UI-only, JSON.
    tool_trace      TEXT,
    sources         TEXT,
    presented_files TEXT,
    todos           TEXT,
    -- The follow-up instruction written after an approved operation
    -- (role='system'): part of the prompt, never a bubble.
    hidden          INTEGER NOT NULL DEFAULT 0,
    -- 'streaming' while the turn runs. A row left that way by a crash is
    -- swept to 'stopped' at startup.
    status          TEXT    NOT NULL DEFAULT 'complete'
                    CHECK (status IN ('complete', 'streaming', 'stopped', 'error')),
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    -- The endpoint-table row that answered (an assistant message). A model
    -- named by a bundle (llm_bundles) is one of its rows, so this is what
    -- the next turn keeps the conversation on and what the screen can say
    -- answered. NULL for the user's messages.
    row_id          TEXT,
    -- How fast the answer was written (an assistant message): the tokens
    -- written while the clock ran and the milliseconds it ran, the turns
    -- that continued it added in (chat-generation-speed-2026-11-26.md).
    -- NULL: not timed.
    generated_tokens INTEGER,
    generating_ms    INTEGER,
    -- What the turn added to what the model reads next time (an assistant
    -- message): the router's `transcript_append`, a JSON array of messages
    -- (the user's, the model's calls with the thinking's signatures, the
    -- tools' results, the answer), kept as it came and sent back as it is.
    -- A continuation after an approved card appends to the row's. NULL: no
    -- turn made it (a row the router's stream was lost for), and the next turn
    -- reads `model_content`/`content` of the pair instead.
    transcript      TEXT,
    -- A message the user edited and sent again is a new version beside the
    -- old one, which is kept (chat-message-edit-branch-2026-11-30.md). The
    -- conversation shows one line of them, in `seq` order: the rows whose
    -- `stashed_in` is NULL. The rest of a line the user left (from the
    -- version they edited on) is set aside under that version's id, and comes
    -- back when they pick it again; what was set aside inside it keeps its
    -- own mark, so a branch picked inside another is still picked there.
    stashed_in      TEXT,
    -- A version's group (a user message): the id of the first version of the
    -- message, on every later version. NULL on the first and on every other
    -- message.
    fork_of         TEXT,
    UNIQUE (session_id, seq)
);
-- The rows set aside under a version, which come back with it.
CREATE INDEX idx_ai_chat_messages_stashed ON ai_chat_messages(session_id, stashed_in);

-- A summary of the conversation's older part, which the model reads in place
-- of it (chat-context-compaction-2026-12-13.md, Issue #42): made by the turn
-- whose answer is `message_id` when the earlier turns did not fit the window,
-- and covering the rows up to `through_seq`. The next turns read the newest
-- summary on the line and the rows after it; a summary whose answer was set
-- aside by an edit is off the line with it.
CREATE TABLE ai_chat_compactions (
    message_id  TEXT    PRIMARY KEY REFERENCES ai_chat_messages(id) ON DELETE CASCADE,
    through_seq INTEGER NOT NULL,
    summary     TEXT    NOT NULL,
    created_at  INTEGER NOT NULL
);

-- What the user attached to a message. Metadata only: the bytes live under
-- `<pool>/ai-chat-attachments/<session_id>/<id>`, like every other
-- derivative, because this database is the whole VFS's metadata and a 12 MB
-- image per row would be paid for by every reader of it.
--
-- The UNIQUE doubles as the FK child index for message_id.
CREATE TABLE ai_chat_attachments (
    id         TEXT    PRIMARY KEY,
    message_id TEXT    NOT NULL REFERENCES ai_chat_messages(id) ON DELETE CASCADE,
    position   INTEGER NOT NULL,
    kind       TEXT    NOT NULL CHECK (kind IN ('image', 'text', 'document')),
    name       TEXT    NOT NULL,
    mime       TEXT    NOT NULL,
    size       INTEGER NOT NULL,
    truncated  INTEGER NOT NULL DEFAULT 0,
    -- First few hundred characters of a text attachment, so the chip in the
    -- bubble can show what it was without fetching the file back.
    preview    TEXT,
    created_at INTEGER NOT NULL,
    -- The id the chat server (ai-chat) keeps the file under, when the file was
    -- given to it for a turn (a picture or a recording the model reads by
    -- `chat:<id>`) or it made the file (a tool's output, taken in here under an
    -- id of ours). The id of this table is ours and stays ours; the model is
    -- told the chat server's, and the tools of both sides find the file by
    -- either.
    server_file TEXT,
    UNIQUE (message_id, position)
);
CREATE INDEX idx_ai_chat_attachments_server_file ON ai_chat_attachments(server_file) WHERE server_file IS NOT NULL;

-- Approval cards the model has asked for (operations that wait for a click).
-- They used to live in process memory, so a backend restart left every open
-- conversation with cards that answered "no such operation". The approve
-- endpoint runs `operation` exactly as registered here, never what the client
-- sends back; the owner is checked before a row is taken.
CREATE TABLE ai_chat_pending_operations (
    operation_id TEXT    PRIMARY KEY,
    owner_uid    INTEGER NOT NULL,
    session_id   TEXT    REFERENCES ai_chat_sessions(id) ON DELETE CASCADE,
    operation    TEXT    NOT NULL,
    created_at   INTEGER NOT NULL
);
CREATE INDEX idx_ai_chat_pending_operations_session ON ai_chat_pending_operations(session_id);
CREATE INDEX idx_ai_chat_pending_operations_created ON ai_chat_pending_operations(created_at);

-- The turns this process is reading from the chat server. A turn runs on the
-- chat server whether or not anyone reads it, so a restart of this process
-- leaves it running there (taking a place of the user's, and a model's time)
-- with nobody to answer its calls: the start-up stops each turn left in this
-- table and marks the conversation's row it was writing as interrupted
-- (ai-chat-s4-fixes-2026-11-14.md). A row is put when the turn is started and
-- removed when its stream is over; `message_id` is the assistant message the
-- turn writes, set when the turn opens it.
CREATE TABLE ai_chat_running_turns (
    turn_id    TEXT    PRIMARY KEY,
    owner_uid  INTEGER NOT NULL,
    message_id TEXT    REFERENCES ai_chat_messages(id) ON DELETE SET NULL,
    started_at INTEGER NOT NULL
);
CREATE INDEX idx_ai_chat_running_turns_message ON ai_chat_running_turns(message_id);

-- The chat's own turns run in this process (ai-chat-move-back-2026-11-20.md C2).
-- What a turn keeps outside the conversation's rows:
--
-- A card of the turn engine's own tools (its web search, the browser, the
-- media tools) that waits for a click. It outlives the turn and a restart; the
-- engine runs what is stored here, never what a click carries. Nobody but the
-- user whose turn made it takes it. (The cards of the app's own file tools are
-- `ai_chat_pending_operations`.)
CREATE TABLE ai_chat_engine_cards (
    -- The order the cards were made in: several are made in one second.
    seq        INTEGER PRIMARY KEY,
    id         TEXT    NOT NULL UNIQUE,
    owner_uid  INTEGER NOT NULL,
    -- The turn that made it.
    turn_id    TEXT,
    -- The card as JSON.
    body       TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX idx_ai_chat_engine_cards_owner ON ai_chat_engine_cards(owner_uid);
CREATE INDEX idx_ai_chat_engine_cards_expiry ON ai_chat_engine_cards(expires_at);

-- A copy in the turn engine's directory, under `blob`: a name made of the user
-- and the content (`files::blob_of`), so one copy serves the same content of one
-- user and is never shared with another. How much a user and the store hold is
-- counted from the copies some file holds. A row outlives the files that held it
-- until the copy is off the disk (`Files::let_go`): a conversation's files go by
-- cascade, and this row is what says there is a copy left to remove
-- (db-redesign-2026-12-28.md D9).
CREATE TABLE ai_chat_engine_blobs (
    blob      TEXT    PRIMARY KEY,
    owner_uid INTEGER NOT NULL,
    -- The SHA-256 of the content, in hex.
    sha256    TEXT    NOT NULL,
    bytes     INTEGER NOT NULL,
    -- What a file's row names, so that it holds no other user's copy.
    UNIQUE (blob, owner_uid)
) WITHOUT ROWID;

-- A file the turn engine keeps for a while: what the user gave a turn and what
-- its tools made, read by `chat:<id>` in its conversation alone. It belongs to a
-- conversation (`session_id`) and goes with it, or to a call that named none
-- (`call_id`, a random name of that call's: such calls do not see each other's).
CREATE TABLE ai_chat_engine_files (
    -- The order the files were kept in: a turn makes several in one second.
    seq        INTEGER PRIMARY KEY,
    id         TEXT    NOT NULL UNIQUE,
    owner_uid  INTEGER NOT NULL,
    session_id TEXT    REFERENCES ai_chat_sessions(id) ON DELETE CASCADE,
    call_id    TEXT,
    blob       TEXT    NOT NULL,
    -- The name to show (the last part of what the user called it); never a path.
    name       TEXT    NOT NULL,
    mime       TEXT    NOT NULL,
    -- `image`, `audio`, `video`, `text` or `document`.
    kind       TEXT    NOT NULL,
    -- `upload` (the user's) or `output` (what a tool made).
    origin     TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    CHECK ((session_id IS NULL) <> (call_id IS NULL)),
    FOREIGN KEY (blob, owner_uid) REFERENCES ai_chat_engine_blobs(blob, owner_uid)
);
CREATE INDEX idx_ai_chat_engine_files_owner ON ai_chat_engine_files(owner_uid);
CREATE INDEX idx_ai_chat_engine_files_session ON ai_chat_engine_files(session_id);
CREATE INDEX idx_ai_chat_engine_files_call ON ai_chat_engine_files(call_id);
CREATE INDEX idx_ai_chat_engine_files_blob ON ai_chat_engine_files(blob, owner_uid);
CREATE INDEX idx_ai_chat_engine_files_expiry ON ai_chat_engine_files(expires_at);

-- The chat's schedules (chat-design-memory-schedule-2026-11-23.md S1): at
-- the times set, the server sends `prompt` in the schedule's own conversation
-- as its owner, with nobody at the screen. The times are counted in
-- `time_zone` (an IANA name): `once` at `at_local`; `daily` at `time_of_day`;
-- `weekly` at `time_of_day` on the days of `weekdays` (bit 0 Monday … bit 6
-- Sunday); `hourly` every `every_hours` hours from `created_at`. `next_run_at`
-- is NULL when nothing is due. `no_auth`: made while sign-in was off; such a
-- schedule runs only while it stays off, and one made with sign-in only while
-- it stays on (the run is its owner's, with no session behind it).
CREATE TABLE ai_chat_schedules (
    id           TEXT    PRIMARY KEY,
    owner_uid    INTEGER NOT NULL,
    session_id   TEXT    NOT NULL REFERENCES ai_chat_sessions(id) ON DELETE CASCADE,
    title        TEXT    NOT NULL,
    prompt       TEXT    NOT NULL,
    repeat       TEXT    NOT NULL CHECK (repeat IN ('once', 'daily', 'weekly', 'hourly')),
    at_local     TEXT,
    time_of_day  TEXT,
    weekdays     INTEGER,
    every_hours  INTEGER,
    time_zone    TEXT    NOT NULL,
    model_id     TEXT,
    no_auth      INTEGER NOT NULL DEFAULT 0 CHECK (no_auth IN (0, 1)),
    enabled      INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    next_run_at  INTEGER,
    last_run_at  INTEGER,
    last_status  TEXT    CHECK (last_status IN ('ok', 'failed', 'busy', 'stopped')),
    last_error   TEXT,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    -- The folders a run may write, delete or move in without a click, a JSON
    -- array of paths ('/' is all of them) (schedule-unattended-access-2026-11-28.md).
    writable_places TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(writable_places) AND json_type(writable_places) = 'array'),
    CHECK (length(title) BETWEEN 1 AND 80),
    CHECK (length(prompt) BETWEEN 1 AND 4000),
    CHECK (weekdays IS NULL OR weekdays BETWEEN 1 AND 127),
    CHECK (every_hours IS NULL OR every_hours BETWEEN 1 AND 168)
);
CREATE INDEX idx_ai_chat_schedules_owner ON ai_chat_schedules(owner_uid, created_at);
CREATE INDEX idx_ai_chat_schedules_due ON ai_chat_schedules(enabled, next_run_at);
CREATE INDEX idx_ai_chat_schedules_session ON ai_chat_schedules(session_id);

-- What the chat remembers of each user across conversations
-- (chat-design-memory-schedule-2026-11-23.md M1): notes the model kept with
-- memory_save (or the user wrote), which every turn of the user's carries
-- as <user_memory>. The store keeps a user's notes within a total the
-- prompt can carry.
CREATE TABLE ai_chat_memories (
    id          TEXT    PRIMARY KEY,
    owner_uid   INTEGER NOT NULL,
    text        TEXT    NOT NULL,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    CHECK (length(text) BETWEEN 1 AND 400)
);
CREATE INDEX idx_ai_chat_memories_owner ON ai_chat_memories(owner_uid, created_at);

-- A user who turned the chat's memory off: no row = on. Their notes are kept
-- (not carried, not added to) until they remove them.
CREATE TABLE ai_chat_memory_off (
    uid         INTEGER PRIMARY KEY,
    since       INTEGER NOT NULL
);

-- What each user asks of the chat in every conversation (tone, format,
-- what to assume), put into the system prompt below the rules
-- (chat-features-2026-10-22.md D). Server-side so it follows the user to
-- every device. No row = none.
CREATE TABLE ai_chat_user_preferences (
    uid                 INTEGER PRIMARY KEY,
    custom_instructions TEXT    NOT NULL,
    updated_at          INTEGER NOT NULL,
    CHECK (length(custom_instructions) BETWEEN 1 AND 4000)
);

-- Full-text search over a user's conversations: one row per visible user or
-- assistant message. The text is split into bi-grams in Rust
-- (common::text_tokens), as for photo_search_fts, because unicode61 cannot
-- segment Japanese and trigram misses two-character words. `kanji` holds
-- every kanji of the same text, one token each, so a one-kanji query word
-- (犬) is found inside a longer word too (PA-328, as photo_search_fts).
--
-- `ai_chat_message_texts.id` is the rowid of the FTS table (as
-- `rag_unit_texts.id` is): deleting by it is an index lookup, where an id
-- kept as a column of the FTS table was found by reading all of it, for
-- every message deleted (chat-search-index-by-rowid-2026-12-27.md).
-- ai_chat_messages' own rowids do not serve: it has no INTEGER PRIMARY KEY,
-- so VACUUM may renumber them. A message gone takes its words with it.
CREATE TABLE ai_chat_message_texts (
    id         INTEGER PRIMARY KEY,
    message_id TEXT    NOT NULL UNIQUE REFERENCES ai_chat_messages(id) ON DELETE CASCADE
);
CREATE VIRTUAL TABLE ai_chat_messages_fts USING fts5(grams, kanji, tokenize = 'unicode61');
CREATE TRIGGER ai_chat_message_texts_words_gone AFTER DELETE ON ai_chat_message_texts BEGIN
    DELETE FROM ai_chat_messages_fts WHERE rowid = OLD.id;
END;

-- Indexes on the FK child columns.
--
-- `PRAGMA foreign_keys = ON` is set on every connection, so deleting a parent
-- row makes SQLite look up "child column = parent key" in each referencing
-- table. Without an index on that child column the lookup is a full scan of
-- the child table, on every deleted row.
--
-- `photo_asset_faces` is the one that hurts: it holds one row per detected
-- face (photos x people), and merging or deleting a face cluster is a routine
-- operation in people management. The existing
-- `idx_photo_asset_faces_effective_cluster` is on the generated
-- `effective_cluster_id`, which the FK check cannot use -- that needs a plain
-- single-column index on each of the two columns.
--
-- The rest are small tables today, but the scan is unbounded in principle and
-- an index here costs one B-tree per column.

-- ON DELETE SET NULL from photo_face_clusters; scanned on every cluster merge
-- or delete, twice (once per column).
CREATE INDEX idx_photo_asset_faces_cluster
    ON photo_asset_faces(cluster_id);
CREATE INDEX idx_photo_asset_faces_manual_cluster
    ON photo_asset_faces(manual_cluster_id);

-- ON DELETE CASCADE from photo_assets. The primary key is
-- (group_id, asset_id), so asset_id alone is not searchable through it.
CREATE INDEX idx_photo_similarity_items_asset
    ON photo_similarity_items(asset_id);

-- ON DELETE SET NULL from photo_assets / photo_face_clusters.
CREATE INDEX idx_photo_albums_cover_asset
    ON photo_albums(cover_asset_id);
-- A person no creator was recorded for counts as one creator (-1).
CREATE UNIQUE INDEX idx_photo_people_creator_name
    ON photo_people(COALESCE(created_by, -1), normalized_name);

-- The photos whose lexical document (photo_search_fts) is out of date, and
-- when they were last marked. Every table the document is made of marks the
-- photos it touches, by trigger, so a material written anywhere reaches the
-- index without its writer knowing; the search index worker rebuilds a
-- photo once its marks have settled, however many writes an import made
-- (architecture-review-photo-search-dirty-2026-10-18.md). The writers used
-- to queue a rebuild each, and one missed was not searchable until the next
-- start's reconcile.
--
-- A mark is taken off in the transaction that writes the document, and only
-- if its `stamp` is still the one the document was built after: a crash or a
-- failure leaves it, and a write in between puts another stamp.
CREATE TABLE photo_search_dirty (
    ino       INTEGER PRIMARY KEY REFERENCES photo_assets(ino) ON DELETE CASCADE,
    marked_at INTEGER NOT NULL,
    stamp     INTEGER NOT NULL
);
CREATE INDEX idx_photo_search_dirty_marked ON photo_search_dirty(marked_at);

-- A new photo.
CREATE TRIGGER photo_assets_search_dirty AFTER INSERT ON photo_assets
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT NEW.ino, unixepoch(), random()
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;

-- Its name and path (a folder renamed or moved rewrites the paths below it).
CREATE TRIGGER inode_paths_search_dirty_insert AFTER INSERT ON inode_paths
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM photo_assets a WHERE a.ino = NEW.ino
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER inode_paths_search_dirty_update AFTER UPDATE ON inode_paths
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM photo_assets a WHERE a.ino = NEW.ino
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER inode_paths_search_dirty_delete AFTER DELETE ON inode_paths
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM photo_assets a WHERE a.ino = OLD.ino
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;

-- Its content: what the models derived is read only for the bytes there now.
CREATE TRIGGER inodes_search_dirty AFTER UPDATE OF content_version ON inodes
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM photo_assets a WHERE a.ino = NEW.ino
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;

-- Its place, camera and container text, and the derived captions, OCR and
-- transcripts.
CREATE TRIGGER media_metadata_search_dirty_insert AFTER INSERT ON media_metadata
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM inodes i JOIN photo_assets a ON a.ino = i.ino WHERE i.uuid = NEW.blob_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER media_metadata_search_dirty_delete AFTER DELETE ON media_metadata
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM inodes i JOIN photo_assets a ON a.ino = i.ino WHERE i.uuid = OLD.blob_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER media_metadata_search_dirty_update AFTER UPDATE OF place_label, full_address, postal_code, camera_make, camera_model, lens_model, raw_metadata, gps_lat, gps_lon ON media_metadata
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM inodes i JOIN photo_assets a ON a.ino = i.ino WHERE i.uuid = NEW.blob_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER media_image_captions_search_dirty_insert AFTER INSERT ON media_image_captions
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM inodes i JOIN photo_assets a ON a.ino = i.ino WHERE i.uuid = NEW.blob_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER media_image_captions_search_dirty_delete AFTER DELETE ON media_image_captions
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM inodes i JOIN photo_assets a ON a.ino = i.ino WHERE i.uuid = OLD.blob_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER media_image_captions_search_dirty_update AFTER UPDATE ON media_image_captions
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM inodes i JOIN photo_assets a ON a.ino = i.ino WHERE i.uuid = NEW.blob_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER media_transcriptions_search_dirty_insert AFTER INSERT ON media_transcriptions
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM inodes i JOIN photo_assets a ON a.ino = i.ino WHERE i.uuid = NEW.blob_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER media_transcriptions_search_dirty_delete AFTER DELETE ON media_transcriptions
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM inodes i JOIN photo_assets a ON a.ino = i.ino WHERE i.uuid = OLD.blob_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER media_transcriptions_search_dirty_update AFTER UPDATE ON media_transcriptions
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM inodes i JOIN photo_assets a ON a.ino = i.ino WHERE i.uuid = NEW.blob_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER media_word_corrections_search_dirty_insert AFTER INSERT ON media_word_corrections
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM inodes i JOIN photo_assets a ON a.ino = i.ino WHERE i.uuid = NEW.blob_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER media_word_corrections_search_dirty_delete AFTER DELETE ON media_word_corrections
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM inodes i JOIN photo_assets a ON a.ino = i.ino WHERE i.uuid = OLD.blob_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER media_word_corrections_search_dirty_update AFTER UPDATE ON media_word_corrections
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM inodes i JOIN photo_assets a ON a.ino = i.ino WHERE i.uuid = NEW.blob_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER media_frame_captions_search_dirty_insert AFTER INSERT ON media_frame_captions
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM inodes i JOIN photo_assets a ON a.ino = i.ino WHERE i.uuid = NEW.blob_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER media_frame_captions_search_dirty_delete AFTER DELETE ON media_frame_captions
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM inodes i JOIN photo_assets a ON a.ino = i.ino WHERE i.uuid = OLD.blob_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER media_frame_captions_search_dirty_update AFTER UPDATE ON media_frame_captions
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM inodes i JOIN photo_assets a ON a.ino = i.ino WHERE i.uuid = NEW.blob_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;

-- A place name the reverse geocoder resolved, for every photo taken there.
CREATE TRIGGER photo_geocode_cache_search_dirty_insert AFTER INSERT ON photo_geocode_cache
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM media_metadata m JOIN inodes i ON i.uuid = m.blob_id JOIN photo_assets a ON a.ino = i.ino WHERE m.geocode_key = NEW.cache_key
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER photo_geocode_cache_search_dirty_update AFTER UPDATE ON photo_geocode_cache
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM media_metadata m JOIN inodes i ON i.uuid = m.blob_id JOIN photo_assets a ON a.ino = i.ino WHERE m.geocode_key = NEW.cache_key
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;

-- The people in it: a face moved, confirmed or marked, a cluster given to a
-- person or taken away, a person named, renamed or given aliases.
CREATE TRIGGER photo_asset_faces_search_dirty_insert AFTER INSERT ON photo_asset_faces
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT NEW.asset_id, unixepoch(), random()
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER photo_asset_faces_search_dirty_update AFTER UPDATE OF cluster_id, manual_cluster_id, manual_status ON photo_asset_faces
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT NEW.asset_id, unixepoch(), random()
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER photo_asset_faces_search_dirty_delete AFTER DELETE ON photo_asset_faces
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT a.ino, unixepoch(), random() FROM photo_assets a WHERE a.ino = OLD.asset_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER photo_person_clusters_search_dirty_insert AFTER INSERT ON photo_person_clusters
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT f.asset_id, unixepoch(), random() FROM photo_asset_faces f WHERE f.effective_cluster_id = NEW.cluster_id GROUP BY f.asset_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER photo_person_clusters_search_dirty_delete AFTER DELETE ON photo_person_clusters
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT f.asset_id, unixepoch(), random() FROM photo_asset_faces f WHERE f.effective_cluster_id = OLD.cluster_id GROUP BY f.asset_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER photo_people_search_dirty AFTER UPDATE OF display_name, aliases ON photo_people
BEGIN
    INSERT INTO photo_search_dirty (ino, marked_at, stamp)
    SELECT f.asset_id, unixepoch(), random() FROM photo_person_clusters pc JOIN photo_asset_faces f ON f.effective_cluster_id = pc.cluster_id WHERE pc.person_id = NEW.id GROUP BY f.asset_id
    ON CONFLICT(ino) DO UPDATE SET marked_at = excluded.marked_at, stamp = excluded.stamp;
END;

-- The files whose points in the photo vector collection are out of date: a
-- vector to publish, readers that changed, a photo that went. Marked by the
-- statement that makes them so, and taken off once the collection has
-- answered (`stamp` as in photo_search_dirty), so a crash or a vector store
-- that is away loses none (db-redesign-2026-12-28.md D2). Keyed by the uuid,
-- which the points carry, with no foreign key: a deleted file's mark has to
-- outlive it. `marked_at` is when it may next be tried.
CREATE TABLE photo_vector_dirty (
    file_uuid TEXT    PRIMARY KEY,
    ino       INTEGER NOT NULL,
    marked_at INTEGER NOT NULL,
    stamp     INTEGER NOT NULL
);
CREATE INDEX idx_photo_vector_dirty_marked ON photo_vector_dirty(marked_at, file_uuid);

-- A vector stored (the index writes it unpublished).
CREATE TRIGGER photo_assets_vector_dirty AFTER UPDATE OF image_embedding ON photo_assets
WHEN NEW.clip_published_model IS NULL AND (NEW.image_embedding IS NOT NULL OR OLD.image_embedding IS NOT NULL)
BEGIN
    INSERT INTO photo_vector_dirty (file_uuid, ino, marked_at, stamp)
    SELECT i.uuid, i.ino, unixepoch(), random() FROM inodes i WHERE i.ino = NEW.ino
    ON CONFLICT(file_uuid) DO UPDATE SET ino = excluded.ino, marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
-- Who reads the file (`acl::readers`: its owner, and every principal its ACL
-- grants Read), which the points carry for the search to filter on.
CREATE TRIGGER inodes_vector_dirty AFTER UPDATE OF uid ON inodes WHEN OLD.uid IS NOT NEW.uid
BEGIN
    INSERT INTO photo_vector_dirty (file_uuid, ino, marked_at, stamp)
    SELECT NEW.uuid, NEW.ino, unixepoch(), random() FROM photo_assets a WHERE a.ino = NEW.ino AND a.image_embedding IS NOT NULL
    ON CONFLICT(file_uuid) DO UPDATE SET ino = excluded.ino, marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER acls_vector_dirty_insert AFTER INSERT ON acls WHEN NEW.permission = 'read'
BEGIN
    INSERT INTO photo_vector_dirty (file_uuid, ino, marked_at, stamp)
    SELECT i.uuid, i.ino, unixepoch(), random() FROM photo_assets a JOIN inodes i ON i.ino = a.ino WHERE a.ino = NEW.ino AND a.image_embedding IS NOT NULL
    ON CONFLICT(file_uuid) DO UPDATE SET ino = excluded.ino, marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER acls_vector_dirty_delete AFTER DELETE ON acls WHEN OLD.permission = 'read'
BEGIN
    INSERT INTO photo_vector_dirty (file_uuid, ino, marked_at, stamp)
    SELECT i.uuid, i.ino, unixepoch(), random() FROM photo_assets a JOIN inodes i ON i.ino = a.ino WHERE a.ino = OLD.ino AND a.image_embedding IS NOT NULL
    ON CONFLICT(file_uuid) DO UPDATE SET ino = excluded.ino, marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
-- A photo that went: with its file, whose row is still there before it is
-- deleted, or on its own, the file no longer being one.
CREATE TRIGGER inodes_vector_dirty_delete BEFORE DELETE ON inodes
BEGIN
    INSERT INTO photo_vector_dirty (file_uuid, ino, marked_at, stamp)
    SELECT OLD.uuid, OLD.ino, unixepoch(), random() FROM photo_assets a WHERE a.ino = OLD.ino AND a.image_embedding IS NOT NULL
    ON CONFLICT(file_uuid) DO UPDATE SET ino = excluded.ino, marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
CREATE TRIGGER photo_assets_vector_dirty_delete AFTER DELETE ON photo_assets WHEN OLD.image_embedding IS NOT NULL
BEGIN
    INSERT INTO photo_vector_dirty (file_uuid, ino, marked_at, stamp)
    SELECT i.uuid, i.ino, unixepoch(), random() FROM inodes i WHERE i.ino = OLD.ino
    ON CONFLICT(file_uuid) DO UPDATE SET ino = excluded.ino, marked_at = excluded.marked_at, stamp = excluded.stamp;
END;
