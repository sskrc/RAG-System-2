# 回転しても更新日時を動かさない (2026-09-21)

調査: [rotate-touches-mtime-2026-09-21.md](../../research/done/rotate-touches-mtime-2026-09-21.md)

## 方針

回転は**向きの付け替え**であって中身の差し替えではない。更新日時は原本のものを保つ。
そのぶん「中身が変わった」ことを mtime で伝えていた 1 箇所 (画像キャプション) は、
回転ハンドラから明示的に破棄する。

mtime を凍らせるのは `ContentFingerprint` の前提 (「マウント経由の書き込みは必ず mtime を刻む」)
から外れる行為なので、**外れる側が後始末をする**という形にする。暗黙に mtime へ相乗りしている
利用者を増やさないため、破棄は "stale なら消す" ではなく "無条件に消す" を使う。

`ctime` は現在時刻にする。POSIX で mtime を保ったまま属性を書き換えたときと同じ扱いで、
「バイト列は変わった」ことは残る (物理ファイルの ctime は exiftool が書いた時点で動くので、
そちらとも揃う)。

## 段

| # | 内容 | 状態 |
| --- | --- | --- |
| 1 | `write_orientation` に `-P` を足し、物理ファイルの mtime を保つ | ✅ |
| 2 | 回転ハンドラが inode の `mtime` を上書きするのをやめる (`size` は取り直し、`ctime` は現在時刻) | ✅ |
| 3 | 画像キャプションを回転時に明示的に破棄する (`delete_image_caption`) | ✅ |
| 4 | RAG インデックスの早期スキップを外す (`clear_rag_index_state`) | ✅ |
| 5 | 全ミラーに Orientation を書き、書けなかったときだけ mtime を進めて回復させる | ✅ |
| 6 | 検証: 回転して mtime が動かないこと・サムネイル/プレビューが更新されること・キャプションが引き直されること | ✅ |

## 段 1 — exiftool に `-P`

[exif_orientation.rs `write_orientation`](../../../../apps/backend-rs/src/common/exif_orientation.rs)
の引数に `-P` を追加する。なぜ必要かはコメントに残す (`-overwrite_original` は
FileModifyDate を保たない)。

## 段 2 — inode を触る範囲を絞る

[files.rs `rotate_image_file`](../../../../apps/backend-rs/src/api/files.rs) の背景タスク:

- `touched.size` … 実ファイルから取り直す (初回の回転でタグの分だけ増える)。残す
- `touched.mtime = now()` … **消す**
- `touched.ctime = now()` … 追加
- `FsEvent::FileModified` … 残す (サムネイル/写真インデックス/RAG 再インデックスの起動条件)

コメントを「mtime を刻むため」から「exiftool が VFS を迂回して書いたので size を合わせ、
変更を知らせるため」に書き換える。

## 段 3 — キャプションの破棄

`MediaMetadataStore` に `delete_image_caption(blob_id)` を足し (既存の
`delete_stale_image_caption` の無条件版)、回転の背景タスクから呼ぶ。
`EXIF_ROTATABLE_EXTENSIONS` は静止画だけなので、文字起こし・フレームキャプションは対象外。

## 段 4 — RAG インデックスの早期スキップ (dev の実測で判明)

段 1〜3 を入れて dev で回転したところ、次の再インデックスが

```
SKIP ... already indexed; size and mtime unchanged since the last successful run
```

で丸ごと飛んだ。[ingestion.rs](../../../../apps/backend-rs/src/workers/rag_index_worker/ingestion.rs)
が `rag_index_state.(indexed_size, indexed_mtime_ns)` と突き合わせて、変わっていなければ
ビジョンモデルを回さずに戻る。段 3 でキャプションを消したまま再インデックスが飛ぶと、
**キャプションが消えたきり戻らない**ので、段 3 とセットで塞ぐ必要がある。

回転ハンドラから既存の `clear_rag_index_state(blob_id)` を呼び、行ごと落とす。
「最後に成功した索引付け」が無くなるので、この FsEvent で走る再インデックスは素通りせず、
取りこぼしても照合パス (rag_reconcile_worker) が拾う。

## 段 5 — プール間ミラー

`sync_mirrors` は複製元を mtime で選ぶので、mtime を止めると回転がミラーに伝播しない
(初回の回転ではサイズ差のせいで**巻き戻る**こともある)。回転ハンドラが
`get_mirrors_for_uuid` の**全コピーに同じ Orientation を書く**。同じ入力に同じタグを書けば
出力は 1 バイト違わず、各コピーは自分の mtime を保ったままなので、`sync_mirrors` は
「差が無い」と判断して何もしない (実測で確認)。

どれか 1 つでも書けなかったときだけ、書けたコピーの mtime を現在時刻にする。プールが
食い違ったまま放置されるより、日付が動くほうがましだから — という順序をコメントに残す。

## 段 6 — 検証

- `cargo check` / 既存テスト
- dev で回転 → `dir_entries`/`inodes` の `mtime_ns` が変わらないこと、`photo_asset_view.modified_at`
  が動かないこと
- 回転後にサムネイルとプレビューが新しい向きになること (mtime に頼らない経路が効いていること)
- 回転後に `media_image_captions` の行が消え、再インデックスで入り直すこと
