# AI チャットの URL と共有リンク: 残り (2026-11-22)

> **2026-11-24 に done へ** (`open-docs-cleanup-2026-11-24.md`、利用者の指示「今の状態が正しい・必要なものだけ・利用者の操作が要るものだけ残す」): 1 は済み。3 の「`sources` を含めるか」は 11-24 に利用者が「出してよい」と決めた。「共有に要る権利」は今の形 (読めれば出す) が正しい。2 (dev で通す) は `user-actions-2026-11-24.md` の U3 へ。


元の方針: `chat-share-link-2026-11-22.md` (plan、段 1〜8 は済み)。調べたこと: 同名の research。

## 1. dev・demo に入れる (スキーマが変わった)

`shares` に `chat_session_id` が増え、CHECK が変わった。スキーマの違う `metadata.db` は起動のときに断られる
(`db.rs` の `ensure_schema`)。移行のコードは書かない約束なので、入れ替えるときは止めてから `shares` だけを
作り直す。下の手順は 11-22 に、古いスキーマで作った DB に当てて、新しいスキーマと `ensure_schema` と同じ比べ方で
差が 0・行と `share_upload_usage` が残る・外部キーの違反が 0 なのを確かめた。DB は先に写しておく。

```sql
PRAGMA foreign_keys = OFF;
PRAGMA legacy_alter_table = ON;   -- share_upload_usage の REFERENCES shares を書き換えさせない
BEGIN IMMEDIATE;
ALTER TABLE shares RENAME TO shares_old;
DROP INDEX IF EXISTS idx_shares_inode;
DROP INDEX IF EXISTS idx_shares_photo_album;
-- CREATE TABLE shares (...) は metadata.sql の文面のまま
INSERT INTO shares (token, inode_id, photo_album_id, password_hash, expires_at, created_at, created_by, allow_write, allow_photo_mode)
    SELECT token, inode_id, photo_album_id, password_hash, expires_at, created_at, created_by, allow_write, allow_photo_mode FROM shares_old;
DROP TABLE shares_old;
CREATE INDEX idx_shares_inode ON shares(inode_id);
CREATE INDEX idx_shares_photo_album ON shares(photo_album_id);
CREATE INDEX idx_shares_chat_session ON shares(chat_session_id);
COMMIT;
PRAGMA foreign_key_check;
```

## 2. dev で通す

- ログインした持ち主: `/chat/<id>` の再読み込み・戻る/進む・削除のあと・他人の id・ログアウト中に開いて
  ログインのあとその会話に着くか (`return_to`)。
- 共有リンクを作って、ログインしていない窓で開く。パスワード・期限。
- 共有の token で断られるもの (curl): 会話に出ていない uuid、`/children`、`/download?uuid=<フォルダ>`、
  `/files/<uuid>/relative`、写真の道、アップロード。

## 3. 利用者に決めてもらうこと

- **共有に要る権利。** ファイル・アルバムの共有は、共有するものへの書き込みの権利を要る (SR-57)。会話の共有は、
  持ち主が読めるだけのファイル (共有フォルダのもの・他人のファイルで読みだけ許されたもの) も、会話に出ていれば
  ログイン不要のリンクに載せる。いまは「読めれば出す」。書き込みの権利を要るようにもできる (出ていても書けない
  ファイルは共有先では開けない)。
- **`sources` を含めるか。** いまは画面と同じく、検索で使ったファイル (`sources`) も共有先が開ける。AI が見せた
  (`presented_files`・カードの `uploaded`) ものだけにもできる。

| 項目 | 状態 |
| --- | --- |
| 1 dev に入れる | ✅ 2026-11-23 `edd37af1` (デザインの頁と一緒)。`shares` は上の手順でなく、変わった表を `metadata.sql` の形に組み直す使い捨ての道具で作り直した (行は 0 件でそのまま・`ensure_schema` と同じ比べ方で差 0・外部キーの違反 0)。記録は `design-workspace-2026-11-23.md` (prs) |
| 1 demo に入れる | ✅ 2026-11-23 同じ (`/system/version` が `edd37af1`・`dirty: false`) |
| 2 dev で通す | |
| 3 共有に要る権利 (利用者の決め) | |
| 3 `sources` を含めるか (利用者の決め) | |
