-- Give every directory a URL UUID (docs/problem/remaining.md W-6).
--
-- `inode_for_response` used to mint one lazily when a directory had none,
-- which made read-only API handlers take the global write mutex and open a
-- write transaction per listed subdirectory. Directories now get their UUID
-- where they are created; this backfills the ones that already exist.
--
-- Only FUSE `mkdir` ever skipped it: the API, WebDAV MKCOL and the local_fs
-- backend all assigned one. The root inode is deliberately left without one,
-- which is what the old lazy path did too.
--
-- `Inode::file_uuid` is stored in `inodes.blob_id`, which is UNIQUE and
-- REFERENCES blobs(blob_id) with foreign keys on, so each directory needs its
-- own value and a matching `blobs` row -- the same pair `save_inode` writes.

-- The assignment is materialized first: `randomblob()` is evaluated per
-- reference, so generating the value inline in both statements would put a
-- different UUID in `blobs` than in `inodes`.
CREATE TEMP TABLE directory_url_uuid_backfill AS
SELECT
    ino,
    lower(
        hex(randomblob(4)) || '-' ||
        hex(randomblob(2)) || '-4' ||
        substr(hex(randomblob(2)), 2) || '-' ||
        substr('89ab', abs(random()) % 4 + 1, 1) ||
        substr(hex(randomblob(2)), 2) || '-' ||
        hex(randomblob(6))
    ) AS blob_id
FROM inodes
WHERE kind = 1          -- FileKind::Directory, see SqliteMetadataStore::kind_to_int
  AND blob_id IS NULL
  AND ino != 1;         -- ROOT_INODE keeps having no URL UUID

INSERT INTO blobs (blob_id, size, created_at)
SELECT blob_id, 0, CAST(strftime('%s', 'now') AS INTEGER)
FROM directory_url_uuid_backfill;

UPDATE inodes
SET blob_id = (
    SELECT b.blob_id FROM directory_url_uuid_backfill b WHERE b.ino = inodes.ino
)
WHERE ino IN (SELECT ino FROM directory_url_uuid_backfill);

DROP TABLE directory_url_uuid_backfill;
