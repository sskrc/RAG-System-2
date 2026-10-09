-- 0006: 顔のクラスタを写真の持ち主ごとに分ける (SC-20)
--
-- 自動の顔クラスタは全利用者の写真の顔と照合していたので、同じ人を写した
-- 写真を 1 枚上げた利用者に、他人が自分の非公開の写真で付けた人物の名前と
-- 別名が見えた。クラスタに持ち主 (写真の inode の uid) を持たせ、照合は
-- 同じ持ち主のクラスタに限る。
--
-- 今あるクラスタは、顔の写真の持ち主が 1 人ならその人のものにする。持ち主の
-- 混ざったクラスタは NULL のまま残り、新しい顔はもう入らない (顔の解析を
-- やり直せば分かれる)。dev の DB にも要るので 0001 ではなく番号付きの
-- ファイルにした (0003〜0005 と同じ理由)。
ALTER TABLE photo_face_clusters ADD COLUMN owner_uid INTEGER;

UPDATE photo_face_clusters
SET owner_uid = (
    SELECT MIN(i.uid)
    FROM photo_asset_faces f
    JOIN inodes i ON i.ino = f.asset_id
    WHERE COALESCE(f.manual_cluster_id, f.cluster_id) = photo_face_clusters.id
)
WHERE (
    SELECT COUNT(DISTINCT i.uid)
    FROM photo_asset_faces f
    JOIN inodes i ON i.ino = f.asset_id
    WHERE COALESCE(f.manual_cluster_id, f.cluster_id) = photo_face_clusters.id
) = 1;

CREATE INDEX idx_photo_face_clusters_owner ON photo_face_clusters(owner_uid, status);
