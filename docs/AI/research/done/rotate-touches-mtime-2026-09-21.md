# 写真を回転するとファイルの更新日時が「今」になる (2026-09-21)

全画面プレビューの回転ボタン/ジェスチャーを使うと、そのファイルの更新日時が操作した時刻に
書き換わる。ユーザーからの指摘を受けた調査。

## 結論

更新日時は**二重に**「今」へ動かされている。

1. `exiftool` が原本を書き直すので、物理ファイルの mtime が現在時刻になる
   (`-P` を渡していない)。
2. そのうえで回転ハンドラが背景タスクで `touched.mtime = SystemTime::now()` を
   **明示的に**書き、inode (= UI と SMB が見る更新日時) を現在時刻にしている。

2 のコメントは「サムネイル再生成と写真パイプラインを動かすため」と書いているが、後述のとおり
**それらは mtime を見ていない**。mtime に本当に依存しているのは 1 か所だけ (画像キャプションの
破棄) で、そこは明示的に消せば足りる。

## 経路

- [files.rs `rotate_image_file`](../../../../apps/backend-rs/src/api/files.rs) が
  [exif_orientation.rs `write_orientation`](../../../../apps/backend-rs/src/common/exif_orientation.rs)
  を呼ぶ。引数は `-n -Orientation=N -overwrite_original` のみで、`-P` (FileModifyDate 保持) が無い。
- 同じハンドラの `tokio::spawn` 内で inode を複製し、`size` を実ファイルから取り直したうえで
  `mtime` に現在時刻を入れて `save_inode`、`FsEvent::FileModified` を送っている。

## 何が壊れるか

| 見える場所 | 影響 |
| --- | --- |
| FileExplorer の「更新日時」列 / mtime ソート | 回転しただけのファイルが先頭に来る |
| 写真タイムラインの日付 | **撮影日時の無い写真が「今日」に飛ぶ** |
| SMB / WebDAV / FUSE から見た mtime | 差分バックアップが原本を再転送する |

タイムラインの経路: `photo_asset_view.modified_at` は
`COALESCE(m.modified_at, i.mtime_ns / 1000000000)`
([schema/metadata.sql](../../../../apps/backend-rs/src/stores/schema/metadata.sql)) で、
`m.modified_at` 自体も
[media_metadata.rs `ensure_media_metadata`](../../../../apps/backend-rs/src/stores/media_metadata.rs)
が `system_time_to_unix(inode.mtime)` から作っている。フロントは
[photoGallery.ts](../../../../apps/frontend-web/src/components/Photos/photoGallery.ts) で
`captured_at` を優先し、無ければ `modified_at` で日付の見出しと並び順を決める。
スクリーンショット・スキャン・SNS 保存画像のように `captured_at` が無い写真は、
**回転した瞬間にタイムラインの「今日」へ移動する**。

## mtime の bump が本当に必要だった相手 (1 件ずつ確認)

| 相手 | 起動条件 | mtime を見るか |
| --- | --- | --- |
| サムネイル再生成 | `FsEvent::FileModified` → [thumbnail_worker.rs `generate_for_inode`](../../../../apps/backend-rs/src/workers/thumbnail_worker.rs) | 見ない。無条件に消して作り直す |
| サムネイルの画面更新 | worker が書き終えてから出す `AttributesChanged` → [useThumbnailNonce.ts](../../../../apps/frontend-web/src/hooks/useThumbnailNonce.ts) | 見ない。nonce で `<img>` の src が変わる |
| サムネイル配信のキャッシュ | ETag は**サムネイルファイル自身**の mtime/size + `no-cache` | inode の mtime は無関係 |
| 写真プレビュー再生成 | 回転ハンドラが `derivative_status=pending` + キャッシュ削除 + `?v=derivative_updated_at` | 見ない |
| 写真インデックス (CLIP/顔) | `FileModified` → [photo_event_worker.rs](../../../../apps/backend-rs/src/workers/photo_event_worker.rs) が無条件に再キュー | 見ない (ゲートは設定だけ) |
| media_metadata の再抽出 | `(size, modified_at)` が変わったときだけ | **見る**。ただし Orientation は回転ハンドラが `update_orientation` で直接書いているので、再抽出されなくても困らない |
| 画像キャプションの破棄 | `ContentFingerprint(size, mtime)` → `delete_stale_image_caption` / `get_fresh_image_caption_by_uuid` | **見る** |
| RAG 再インデックスの早期 SKIP | `rag_index_state.(indexed_size, indexed_mtime_ns)` → [ingestion.rs](../../../../apps/backend-rs/src/workers/rag_index_worker/ingestion.rs) `is_indexed_and_current` | **見る** |
| プール間ミラーの同期 | [rebuild_worker.rs `sync_mirrors`](../../../../apps/backend-rs/src/workers/rebuild_worker.rs) が**物理ファイルの mtime が一番新しいコピー**を複製元に選ぶ | **見る** |

つまり mtime を止めると、

- **回転前の向きで作ったキャプションが「まだ有効」と判定されて再利用される**
  ([units.rs `reusable_image_caption`](../../../../apps/backend-rs/src/workers/rag_index_worker/units.rs))。
- さらに再インデックス自体が
  `already indexed; size and mtime unchanged since the last successful run` で丸ごと飛ぶ。

この 2 つは連動する。キャプションだけ消して再インデックスが飛ぶと、**キャプションが消えたきり
戻らない**ので、止めるなら両方に手を入れる必要がある。下の「検証」のとおり、後者は dev で
実際に踏んで初めて見つかった (コードを読んだだけの一覧では取りこぼしていた)。

OCR は `use_ocr` が立っていれば毎回引き直すので、再インデックスさえ走れば影響を受けない。

### プール間ミラー

回転は `get_read_path` が返す**1 つのコピーにしか書かない**。複数プールをミラーする構成では、
残りは `rebuild_worker` が追従させる ― その複製元の選び方が「mtime が一番新しいコピー」。
いまは exiftool が mtime を進めるので回転後のコピーが必ず一番新しく、正しく伝播している。
mtime を止めると全コピーの mtime が並ぶので、

- サイズも同じ (2 回目以降の回転) なら**どのプールも「新しくない」ことになり、伝播しない**。
- サイズが変わった (初回の回転) 場合は、複製元が列挙順で決まるため、**古いコピーが複製元に
  選ばれて回転が巻き戻る**ことがある。

単一プールの構成 (dev がそう) では `paths.len() < 2` で即 return するため、この経路は踏まない。

## サイズは当てにならない

`ContentFingerprint` は `(size, mtime)` なので「サイズが変われば気づく」ように見えるが、実測では
Orientation タグが既にあるファイルはサイズが動かない。

```
$ touch -d '2020-01-02 03:04:05' t.jpg; stat -c '%y %s' t.jpg
2020-01-02 03:04:05 653
$ exiftool -n -Orientation=6 -overwrite_original -P t.jpg
2020-01-02 03:04:05 753   # mtime そのまま、初回はタグの分だけ増える
$ exiftool -n -Orientation=8 -overwrite_original t.jpg
2026-09-21 18:48:00 753   # -P 無しだと mtime が動く。サイズは動かない
```

`exiftool -P` が mtime を保つことと、2 回目以降の回転はサイズが 1 バイトも動かないことの両方が、
この 1 回の実測で確かめられる (exiftool 12.76)。

## 関連

- 設計の全体は [[photo-rotation-architecture]] (回転はクライアント CSS + サーバー EXIF 書換)。
- `ContentFingerprint` のコメントは「マウント経由の書き込みは必ず mtime を刻むから
  size+mtime で足りる」と書いている。回転はマウントを迂回する唯一の書き込みなので、
  この前提から外れる側に回る。
