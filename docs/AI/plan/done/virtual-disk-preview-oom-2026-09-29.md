# 仮想 HDD とビューアの無い大きなファイルを開いても全量を読まない (2026-09-29)

元の調査: [research/done/virtual-disk-preview-oom-2026-09-24.md](../../research/done/virtual-disk-preview-oom-2026-09-24.md)

## 方針

- 本文を読む口を 1 つにする。`FileExplorer/utils/previewText.ts` の `loadPreviewText`。
- 最初に Range で先頭 64 KiB だけ読む。BinaryPreview の 1 回目と同じ大きさ。
- 判定は今と同じ `isLikelyBinary` (先頭 1024 文字)。全量で判定しても先頭しか見ていなかった。
- バイナリなら本文は読まない。表示は BinaryPreview に任せる (自分で Range を読む)。
- テキストは 8 MiB まで読む。超えたら先頭 8 MiB を**読み取り専用**で出し、上に注記を出す。
- 注記の言い方は VCD ビューアの `truncatedBytes` (「ファイルが大きいため、先頭 … だけを表示しています」) に合わせる。
- 読み取り専用にするのは、切った本文を保存するとファイルの後ろが消えるため。
  読み取り専用なら共同編集セッションも張らない (サーバーが全量を読んで送るのを避ける)。
- サーバーが Range を無視して 200 を返しても、本文は上限までしか読まずに `cancel` する。
- エクスプローラ (`FileExplorer.openFullPreviewWithContent`) は本文を読まない。読むのは `FullPreviewOverlay` だけにする。
  読んだ本文は今と同じ `setEditContent` で親に渡す (保存の経路は変えない)。
- 読む対象の判定は `FullPreviewOverlay` が持っていた条件のまま (`needsPreviewText`)。
  エクスプローラ側の独自リスト (`hasDedicatedPreviewWithoutRawFetch`) は消す。
- ただし `bin` `exe` などバイナリの拡張子は読まない。表示は拡張子で BinaryPreview に決まっていて、先頭を見ても変わらない。
  `.dat` はテキストの拡張子でもあるので読む。
- 先頭がバイナリなら、テキストの拡張子でも最後の分岐で Hex にする (本文を持たないため)。
  判定はファイルごとに 1 回。編集中に中身で Hex に切り替わることはない (`.dat` の既存の判定はそのまま)。
- v86 は先頭 4 KiB を見て、raw でない形式は起動しない。形式名と「raw に変換すれば起動できる」を出す。

## 進捗

| # | 項目 | 状態 |
| --- | --- | --- |
| 1 | `previewText.ts` — 先頭で判定・上限付きで読む。`previewText.test.ts` | ✅ |
| 2 | `FullPreviewOverlay` — `loadPreviewText` に載せ替え。上限超えは読み取り専用 + 注記 | ✅ |
| 3 | `FileExplorer` — 本文の全量取得と独自リストを消す | ✅ |
| 4 | `V86Preview` — 先頭を見て raw 以外は起動しない。`diskImageSniff.ts` + テスト | ✅ |
| 5 | v86 のゲスト書き込みに上限・追い出しを付ける | 行わない |
| 6 | `vhdx` などを `virtualDisk` に足す | 行わない |
| 7 | 検証 — tsc / eslint / vitest / dev の実画面で転送量とヒープ | ✅ |

## 行わないもの

### 5. ゲスト書き込みの上限・追い出し

- 追い出しはできない。書き込んだブロックはサーバーに書き戻さないので、`Map` の中が唯一の写し。
  捨てるとゲストから見たディスクが壊れる。
- 上限で止めるには libv86 の内部 (minified の `ya.prototype.set` と `block_cache`) を差し替えることになる。
  この版は `disk_images` も外に出していない。ライブラリを入れ替えると黙って外れる。
- 増える量はゲストが書いた量に比例する。開いただけでは増えない。今回の OOM とは別の経路。

### 6. `vhdx` などを `virtualDisk` に足す

- v86 はどれも起動できない。足しても出るのは「起動できない」の案内だけ。
- 足さなければ、項目 1〜3 のあとは BinaryPreview が先頭 64 KiB の Hex を出す。ヘッダが見えるほうが役に立つ。
- 拡張子表を変えると、アイコン・サムネ・`isPreviewable` まで動く。
