# 仮想 HDD とビューアの無い大きなファイルを開いても全量を読まない (2026-09-29)

方針: [virtual-disk-preview-oom-2026-09-29.md](../plan/done/virtual-disk-preview-oom-2026-09-29.md)
調査: [virtual-disk-preview-oom-2026-09-24.md](../research/done/virtual-disk-preview-oom-2026-09-24.md)

## 症状

- テキストかバイナリかを決めるためだけに、本文を全量読んでいた。上限は無かった。
- 読む場所は 2 つあった。`FullPreviewOverlay` の自前取得 (共有ページ・AI チャット・写真) と、
  エクスプローラの `openFullPreviewWithContent`。
- エクスプローラ側は独自のリストで判定していた。リストに仮想ディスクが無く、モデルは必ず読む条件だった。
  そのため v86 が開く `vhd` `img` `iso` も全量を読んでいた。
- dev で修正前に測った値 (エクスプローラから開く):

| ファイル | 転送 | 結果 |
| --- | --- | --- |
| 拡張子なしのバイナリ 33 MB | 33,626,344 B + 64 KiB | JS ヒープ 16→118 MB、レンダラ RSS 222→498 MB |
| 可変長 VHD 293 MB | 293,735,936 B | 約 20 秒でタブがクラッシュ (RSS 941 MB まで) |
| `vhdx` 2 GiB | 2,147,483,648 B | 文字列化に失敗し「Failed to load content.」を TextEditor に表示 (RSS 1,182 MB まで) |

## 変えたもの

| 項目 | 何を変えたか | どこ |
| --- | --- | --- |
| 読み込み口 | `loadPreviewText`: Range で先頭 64 KiB を読み、`isLikelyBinary` と同じ規則で判定する。バイナリなら止める。テキストは 8 MiB まで読み、超えたら `truncated`。サーバーが Range を無視しても本文は上限で `cancel` する。416 は空ファイル。`needsPreviewText` は overlay が持っていた条件を移したもの | `FileExplorer/utils/previewText.ts` (新規) |
| overlay | 本文を読むのはここだけ。親 (エクスプローラ) には `setEditContent` で渡す。結果はファイルのキーで持ち、読み込み中はそこから導く (`localPreviewLoading` は消した) | `FileExplorer/FullPreviewOverlay.tsx` |
| 上限超え | 先頭 8 MiB を読み取り専用で出し、上に `.vw-note` の注記「ファイルが大きいため、先頭 … だけを表示しています (全 …)」。文言は VCD の `truncatedBytes` に合わせた | 同上、`locales/*/translation.json` の `preview.textTruncated` |
| 先頭がバイナリ | テキストの拡張子でも Hex (最後の分岐)。判定はファイルごとに 1 回 | `FullPreviewOverlay.tsx` |
| エクスプローラ | 本文の取得と独自リスト (`hasDedicatedPreviewWithoutRawFetch`) を消した。アーカイブの一覧取得だけ残した | `FileExplorer/FileExplorer.tsx` |
| v86 | 起動前に先頭 4 KiB を見る。可変長 / 差分 VHD・VHDX・VMDK (sparse / 記述子)・VDI・qcow は起動せず、形式名と `qemu-img convert -O raw` を出す。URL は `useFileUrls` から取る | `Viewers/Specialized/V86Preview.tsx`、`Viewers/Specialized/v86/diskImageSniff.ts` (新規)、`preview.v86.notRaw*` |
| 文書 | 判定の読み方と上限、v86 が起動できる形式 | `docs/frontend-preview.md`、`Viewers/Specialized/README.md` |

## 判断

- **上限を超えたテキストは読み取り専用。** 切った本文を保存すると、切った先が消える。
  読み取り専用なら共同編集のセッションも張らない。張ると、サーバーが全量を読んで送り返す。
- **`bin` `exe` などバイナリの拡張子は読まない。** 表示は拡張子で BinaryPreview に決まる。`.dat` は読む。
- **エクスプローラから開いた JSON は整形しない。** 前は axios が JSON を解析し、2 字下げで書き直していた。
  共同編集のエディタは元からサーバーの生の本文を出していたので、表示はそちらに揃った。
- **BinaryPreview の先頭 64 KiB は 2 回読む** (overlay の判定と BinaryPreview 自身)。合わせて 128 KiB。受け渡しはしなかった。
- 行わないもの (ゲスト書き込みの上限、`vhdx` を `virtualDisk` に足す) の理由は方針の文書にある。

## 確認

- `tsc -p tsconfig.app.json --noEmit`: エラー 0。
- eslint (変えたファイル): エラー 0。警告は `FileExplorer.tsx` の `no-explicit-any` 7 件で、HEAD と同じ。
- vitest (コンテナ): 62 ファイル 937 件が通る。足したのは `previewText.test.ts` 26 件と `diskImageSniff.test.ts` 6 件。
  `previewText.test.ts` は偽のサーバー (Range に応じて遅延生成) で、2 GiB を 64 KiB で止めることと、Range を無視するサーバーを途中で切ることを見る。
- dev の実画面 (headless Chrome + CDP、エクスプローラから開く、修正後):

| ファイル | 本文の転送 | JS ヒープ (開く前 → 最大) | レンダラ RSS 最大 | 表示 |
| --- | --- | --- | --- | --- |
| 拡張子なしのバイナリ 33 MB | 131,072 B (64 KiB × 2) | 16.4 → 19.4 MB | 239 MB | Hex |
| 可変長 VHD 293 MB | 4,096 B | 16.7 → 20.0 MB | 243 MB | 「VHD (dynamic) のイメージは v86 では起動できません」 |
| `vhdx` 2 GiB | 131,072 B | 16.4 → 19.4 MB | 240 MB | Hex (先頭に `vhdxfile`) |
| `message.txt` 15 KB | 15,175 B (Range 1 回) | 16.4 → 41.1 MB | 327 MB | 編集できるエディタ。共同編集の WebSocket も今までどおり張る |

- dev に無いものは CDP の Fetch で模擬した (dev には届かない):
  - `big-mock.log` 20 MiB (エクスプローラ): Range 2 回で 8,388,608 B。注記が出て、Monaco は読み取り専用、共同編集の WebSocket は無し。
  - 共有リンク (overlay の自前取得の経路): 20 MiB のログ・2 GiB の `vhdx`・可変長 VHD で上と同じ結果。
    先頭がバイナリの `weird.txt` は Hex。raw の `disk.img` は v86 の iframe が立ち上がり、共有の URL に Range (0-0、0-511) を送る。
- dev に置いた `vdisk-oom-test-2026-09-29.vhdx` (2 GiB、スパース) は検証後に消した。`metadata/uuid` は 404。

## 見つけたもの (別件、直していない)

- 共同編集中にバックエンドが再起動すると、エディタの本文が 2 重になる。
  01:45:18 の再起動 (別の作業による) の間に `message.txt` を開いていた回で、Monaco のモデルが 8,713 → 17,426 文字になった。WebSocket は 3 本張られていた。
  再起動でできた新しい doc と、クライアントが持っていた古い doc がマージされたと見ている (推定。再現はしていない)。
  コード上、`handleSnapshot` はサーバーに無い更新を送り返すので、サーバーの doc も 2 重になるはず。保存しなければディスクは変わらない。
