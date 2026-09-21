# 写真を回転しても更新日時を動かさない (2026-09-21)

- 調査: [rotate-touches-mtime-2026-09-21.md](../research/done/rotate-touches-mtime-2026-09-21.md)
- 方針: [rotate-preserve-mtime-2026-09-21.md](../plan/done/rotate-preserve-mtime-2026-09-21.md)

回転は向きの付け替えであって中身の差し替えではないので、更新日時は原本のものを保つ。
そのぶん「中身が変わった」ことを mtime 経由で受け取っていた 4 か所は、回転ハンドラから
名指しで面倒を見る。

## 変えたところ

| ファイル | 内容 |
| --- | --- |
| `common/exif_orientation.rs` | `write_orientation` の exiftool に `-P` を足した。`-overwrite_original` は FileModifyDate を進めてしまう |
| `api/files.rs` | 回転ハンドラが inode の `mtime` を上書きするのをやめ、`ctime` だけ現在時刻にした。`size` は実ファイルから取り直すまま |
| `api/files.rs` | 回転時にキャプションと `rag_index_state` を明示的に落とす |
| `api/files.rs` | Orientation を**プール内の全ミラー**に書く。書けなかったコピーがあるときだけ、回復のために mtime を進める |
| `stores/media_metadata.rs` | `delete_image_caption` (指紋を見ない破棄) とテスト |

フロントは触っていない。回転表示は CSS 変換 + プレビュー URL 凍結で完結していて、
mtime を見ていない ([[photo-rotation-architecture]])。

## mtime に相乗りしていた 4 つと、その後始末

1. **サムネイル/プレビューの再生成** … もともと mtime を見ていない (FsEvent と
   `derivative_status` で動く)。何もしなくてよかった。
2. **写真インデックス (CLIP/顔)** … 同上。設定でしかゲートしていない。
3. **画像キャプション** … `ContentFingerprint(size, mtime)` で失効を判定していたので、
   回転ハンドラから `delete_image_caption` で落とす。
4. **RAG 再インデックス** … `rag_index_state` の `(indexed_size, indexed_mtime_ns)` で
   `already indexed ... SKIP` するので、`clear_rag_index_state` で行を落とす。
5. **プール間ミラー** … `sync_mirrors` は mtime が最新のコピーを複製元に選ぶ。全ミラーに
   同じタグを書けば差が出ないので、そもそも同期する仕事が無くなる。

3 と 4 は**セットで入れないと壊れる**。片方だけ入れた状態で dev を動かしたところ、
キャプションが消えたまま再インデックスが SKIP され、`media_image_captions` が空・
`rag_index_state` は `ok` という状態になった (下の実測 2 行目)。

## 実測 (dev, 2026-09-21)

対象は `IMG_4585.jpeg` (`captured_at` が無く、タイムラインの日付が `modified_at` で決まる写真)。

| 回転した時刻 | 入っていたもの | 物理 mtime | inode mtime | `photo_asset_view.modified_at` | キャプション |
| --- | --- | --- | --- | --- | --- |
| 18:53:05 | 修正前 | 18:42 → **18:53 に飛ぶ** | **飛ぶ** | **飛ぶ** | 破棄 → 再生成 |
| 18:55:30 | 段 1〜3 | 18:53 のまま | 変わらず | 変わらず | 破棄 → **SKIP で戻らない** |
| 19:01:02 | 段 1〜4 | 18:53 のまま | 変わらず | 変わらず | 破棄 → 再生成 (302 字) |
| 19:07:11 | 段 1〜5 | 18:53 のまま | 変わらず (ctime のみ 19:07) | 変わらず | 破棄 → 再生成 |

- サムネイルとプレビューは回転の 1 秒後に再生成され、`exiftool -s3 -ImageSize` で
  1523×1074 (横) → 903×1280 / 181×256 (縦) と縦横が入れ替わっていた。mtime に頼らずに
  更新できている。
- 再インデックスのログに SKIP は出ず、`stage=caption` が走った (gemma4:e4b, 約 24 秒)。
- ミラーの前提 ―「同じ入力に同じタグを独立に書けばバイト列が一致し、各コピーの mtime は
  保たれる」― は 2 つのコピーで確認した (`cmp` 一致、mtime 据え置き)。

## 測れていないところ

- **複数プール構成そのもの**は dev に無い (単一プールなので `sync_mirrors` は即 return する)。
  段 5 は上のバイト一致の実測とコードの読みから組んだもので、実機のミラー越しには踏んでいない。
- `exiftool -P` が戻す mtime は**秒精度**で、サブ秒が落ちる (18:53:05.599 → 18:53:05.000)。
  UI と写真タイムラインが見るのは inode 側の値 (サブ秒ごと保たれる) で、物理ファイルの
  mtime と inode の mtime を突き合わせている箇所は無いため、実害は見つかっていない。
