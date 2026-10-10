-- 0009: 人物の名前の一意性を、作った人ごとにする (security-review-2026-10-10.md SD-26)
--
-- photo_people.normalized_name は全利用者で 1 つの UNIQUE だった。人物の作成と
-- 改名が名前の衝突で失敗するかどうかで、他の人が非公開の写真に付けた人物の
-- 名前が (実名でも) あるかを確かめられ、先に取られた名前は誰も自分の人物に
-- 付けられなかった。
--
-- UNIQUE は列の制約で、SQLite は外せないので表を作り直す (12 段の手順の
-- 0001 と同じ列。これで 0001 の UNIQUE は無くなる)。photo_people は
-- photo_unnamed_people・photo_person_clusters・photo_person_group_memberships
-- から ON DELETE CASCADE で参照されている。外部キーを効かせたまま DROP すると
-- 子の行が消えるので、db.rs の移行が、この番号のあいだだけ外部キーを切り、
-- 終わりに子の表を検査してから戻す。
--
-- 一意性は (作った人, 正規化した名前) の組。作った人が記録されていない人物
-- (created_by が NULL) は、まとめて -1 の持ち主として 1 つの組にする。
CREATE TABLE photo_people_new (
    id INTEGER PRIMARY KEY,
    display_name TEXT NOT NULL,
    normalized_name TEXT NOT NULL,
    aliases TEXT,
    primary_cluster_id INTEGER,
    created_by INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY(primary_cluster_id) REFERENCES photo_face_clusters(id) ON DELETE SET NULL
);
INSERT INTO photo_people_new (
    id, display_name, normalized_name, aliases, primary_cluster_id, created_by, created_at, updated_at
)
    SELECT id, display_name, normalized_name, aliases, primary_cluster_id, created_by, created_at, updated_at
    FROM photo_people;
DROP TABLE photo_people;
ALTER TABLE photo_people_new RENAME TO photo_people;
CREATE INDEX idx_photo_people_primary_cluster ON photo_people(primary_cluster_id);
CREATE UNIQUE INDEX idx_photo_people_creator_name ON photo_people(COALESCE(created_by, -1), normalized_name);
