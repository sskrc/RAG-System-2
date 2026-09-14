-- Indexes on the FK child columns that had none
-- (docs/problem/whole-repo-audit-2026-09-12.md 11).
--
-- `PRAGMA foreign_keys = ON` is set on every connection, so deleting a parent
-- row makes SQLite look up "child column = parent key" in each referencing
-- table. Without an index on that child column the lookup is a full scan of
-- the child table, on every deleted row.
--
-- `photo_asset_faces` is the one that hurts: it holds one row per detected
-- face (photos x people), and merging or deleting a face cluster is a routine
-- operation in people management. The existing
-- `idx_photo_asset_faces_effective_cluster` is an expression index on
-- COALESCE(manual_cluster_id, cluster_id), which the FK check cannot use --
-- that needs a plain single-column index on each of the two columns.
--
-- The rest are small tables today, but the scan is unbounded in principle and
-- an index here costs one B-tree per column.

-- ON DELETE SET NULL from photo_face_clusters; scanned on every cluster merge
-- or delete, twice (once per column).
CREATE INDEX IF NOT EXISTS idx_photo_asset_faces_cluster
    ON photo_asset_faces(cluster_id);
CREATE INDEX IF NOT EXISTS idx_photo_asset_faces_manual_cluster
    ON photo_asset_faces(manual_cluster_id);

-- ON DELETE CASCADE from photo_asset_faces; scanned on every face delete.
CREATE INDEX IF NOT EXISTS idx_photo_face_corrections_face
    ON photo_face_corrections(face_id);

-- ON DELETE CASCADE from photo_assets. The primary key is
-- (group_id, asset_id), so asset_id alone is not searchable through it.
CREATE INDEX IF NOT EXISTS idx_photo_similarity_items_asset
    ON photo_similarity_items(asset_id);

-- ON DELETE SET NULL from photo_assets / photo_face_clusters.
CREATE INDEX IF NOT EXISTS idx_photo_albums_cover_asset
    ON photo_albums(cover_asset_id);
CREATE INDEX IF NOT EXISTS idx_photo_people_primary_cluster
    ON photo_people(primary_cluster_id);
