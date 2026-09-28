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

## 追記 (2026-09-29): エクスプローラから開くと別の経路で全量を読む

- エクスプローラのダブルクリックは `FileExplorer.openFullPreviewWithContent` を通る。
  ここが `apiClient.get(files/{uuid})` で本文を**全量**取る。Range も上限も無い。
- 取る条件は `isText || isModelFile || !hasDedicatedPreviewWithoutRawFetch`。
  このリストに `isVirtualDiskFile` が無いので、v86 が開く `vhd` `img` `iso` なども全量を取る。
  モデル (`onnx` など) は条件に明記されていて、必ず全量を取る。
- 取り終わるまで `previewLoading` が立つので、ビューア (v86 を含む) はその後にしか出ない。
- 取った本文はレジストリのビューアに渡らない。使うのは TextEditor と `isLikelyBinary` だけ。
- この経路では親が `editContent` を渡すので、`FullPreviewOverlay` 自身の取得 (上の表の最後の行) は走らない。
  上の表の経路は、`editContent` を渡さない呼び出し元 (共有ページ・AI チャット・写真) のもの。

dev での実測 (修正前、headless Chrome + CDP、エクスプローラから開く):

| ファイル | 転送 | 結果 |
| --- | --- | --- |
| 拡張子なしのバイナリ 33 MB | 全量 33,626,344 B + BinaryPreview の Range 64 KiB | JS ヒープ 16→118 MB、レンダラ RSS 222→498 MB |
| 可変長 VHD 293 MB (`vhd`、v86 の対象) | 全量 293,735,936 B | 約 20 秒で**タブがクラッシュ**。RSS は 941 MB まで |
| `vhdx` 2 GB (スパース) | 全量 2,147,483,648 B (約 25 秒) | 文字列化に失敗し、TextEditor に「Failed to load content.」。RSS は 1,182 MB まで |

- dev の `Windows 98 Second Edition (Czech).vhd` は先頭が `conectix` で、ディスク種別が 3 (可変長)。
  v86 では起動できない形式。
