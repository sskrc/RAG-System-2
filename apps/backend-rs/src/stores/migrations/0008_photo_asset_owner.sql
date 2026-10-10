-- 0008: 写真に持ち主の uid を持たせる (security-review-2026-10-10.md SD-25・SD-29)
--
-- バックエンドが 2 つ以上の構成では、写真の ino は (idx+1)·2^48+local の
-- 大域の番号で、写真の DB の inodes に行が無い。顔のクラスタの持ち主
-- (0006) は inodes の uid から引いていたので、その構成では全部 NULL になり、
-- 他の利用者の写真の顔と同じクラスタに入った。可視性の SQL も、行の無い写真を
-- 全部「別のバックエンド」として 1 枚ずつ Rust で判定していた。
--
-- 持ち主は写真を登録するとき (upsert) に、写真の inode の uid から入れる。
-- 今ある行は inodes から埋める。inodes に行の無い写真 (複数バックエンド) は
-- NULL のまま残り、次の起動時の走査と、そのファイルのイベントで埋まる。
-- 持ち主の分からない写真は、顔のクラスタと照合しない。
ALTER TABLE photo_assets ADD COLUMN owner_uid INTEGER;

UPDATE photo_assets
SET owner_uid = (SELECT i.uid FROM inodes i WHERE i.ino = photo_assets.ino);

CREATE INDEX idx_photo_assets_owner ON photo_assets(owner_uid);
