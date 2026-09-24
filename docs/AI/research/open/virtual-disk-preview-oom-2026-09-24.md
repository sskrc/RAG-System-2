# 仮想 HDD を開くと OOM になる件 (2026-09-24)

直し方は書かない。事実だけ。

## 経路ごとの結論

| 経路 | 全量をメモリに載せるか | 根拠 |
| --- | --- | --- |
| サーバー `GET files/{uuid}` (共有 `content` も同じ impl) | **載せない**。Range は seek + `take` を `ReaderStream` | `api/files.rs` `get_file_content_impl` |
| `metadata/rich` | 読まない。`extract_metadata` は対象外拡張子で `None` | `metadata_extractor.rs` |
| v86 (`img` `iso` `vhd` `vmdk` `vdi` `qcow2`) | **載せない**。`{ url, async: true }` で libv86 の URL バッファ (`ya`) を使う。`fixed_chunk_size` 無しなので読み取りはキャッシュせず、ゲストの**書き込みだけ** 256 B ブロックの `Map` に溜まる | `public/v86.html`、`public/lib/v86/libv86.js` |
| フロッピー判定の `img` (< 3 MB) | 全量同期読み。小さいので問題なし | `V86Preview.tsx` |
| **ビューアが無い拡張子 (`vhdx` など)** | **載せる**。`apiFetch(content)` → `res.text()` でファイル全体を文字列化してから `isLikelyBinary` で BinaryPreview に切り替える | `FullPreviewOverlay.tsx` の `shouldFetchRawContent = ... ((isText && !isModel) \|\| !viewer)` |

## 本命: ビューアなし → 全量 `res.text()`

- `virtualDisk` (`fileExtensions.ts`) に `vhdx` が無い。Hyper-V の標準形式なので、「仮想 HDD」はたいていこれ。
  `hdd` (Parallels)、`qcow`、`raw`、`dmg` なども同じ。
- 拡張子を宣言しないビューアは Registry に無いので、`findViewer` は `undefined` を返し、
  `!viewer` から全量取得に入る。**サイズの上限は無い**。
- 数 GB のファイルを `text()` すると、転送バッファに加えて UTF-16 の文字列 (V8 の上限は約 512 MB) を作る
  ことになり、タブが落ちる。
- 取得後に表示される BinaryPreview 自体は Range で先頭だけを読む (`BinaryPreview.tsx`)。
  全量取得は、何にも使われない前処理にすぎない。
- この問題は仮想ディスクに限らない。ビューアの無い大きなファイルならどれでも起きる。

## v86 側の残りのリスク (OOM の本命ではない)

- ゲストの RAM は、インラインで 64〜112 MB、専用タブでは最大 448 MB (`dedicatedGuestRamMb`)。
  インラインの iframe は同一オリジンなので、SPA と同じレンダラプロセスで動く。
- ゲストの書き込みは 256 B 単位の `Uint8Array` として `Map` に溜まり、解放されない。
  Windows のスワップやインストールのように長時間書き続けると、書き込んだ量の数倍のメモリを使う。
- `vmdk` `vdi` `qcow2`、および可変長の `vhd` は raw ではない。v86 は raw しか解釈しないので、
  メモリは食わないが起動もしない (「No bootable device」)。
