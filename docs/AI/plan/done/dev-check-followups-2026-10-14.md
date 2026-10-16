# dev の確認で見つけた 4 つを直す (2026-10-14)

調査:
- [dev-live-check-findings-2026-10-14.md](../../research/done/dev-live-check-findings-2026-10-14.md) (1・2)
- [unnamed-icon-buttons-remaining-2026-10-14.md](../../research/done/unnamed-icon-buttons-remaining-2026-10-14.md) (3〜6、追加の調査を含む)

記録: [prs/dev-check-followups-2026-10-14.md](../../prs/dev-check-followups-2026-10-14.md)。扱わなかったもの: [keyboard-unreachable-controls-2026-10-14.md](../../research/done/keyboard-unreachable-controls-2026-10-14.md)。

## 方針

- **トラッカー**: ランタイムの URL をオリジン付きの絶対 URL にする。Vite の開発サーバーは、`/` か `.` で始まる `import()` の URL にだけ `?import` を付けて public のファイルを拒む。オリジン付きなら付けず、本番のビルドの動きも変わらない。それでも平文 HTTP では AudioWorklet が無いので、そのときは HTTPS で接続するよう案内する。
- **サムネイル**: サーバーがサムネイルを作る拡張子 (`common/media_types.rs` の `is_thumbnail_supported_extension`、7 つの表の和) を `fileExtensions.ts` に写し、サムネイルの部品は表に無い形式とフォルダを取りに行かない。写しが Rust の表とずれないことはテストが Rust のソースを読んで確かめる。画面の側に表を持つのは、一覧の描画を待たせないためと、共有ページでも同じに効くためである。
- **ダイアログ**: 共有のフック `useModalLayer` を作り、モーダルのダイアログは全部これを使う。
  - 開いている間、後ろの画面を `inert` にする。`inert` にするのは、アプリ本体 (`#root`) と、下に重なっているダイアログだけ。portal でなくアプリの中に描くダイアログは、祖先をたどって兄弟を `inert` にする。body の子を全部ではないのは、ダイアログの中の部品が body に描くもの (メニューなど) を巻き込まないためである。
  - 重なったダイアログの片方が先に閉じても壊れないように、要素ごとに数を数えて外す。
  - 開くとダイアログの器 (`tabIndex={-1}`) へ焦点を移し、閉じると開く前の要素へ焦点を戻す。器の焦点には全体の輪が出ない (`[tabindex='-1']` は輪の規則の外)。
  - ダイアログには名前を付ける (題名を `aria-labelledby` で結ぶか `aria-label`)。
- **UtaFormatix**: 節の切り替えは `role="switch"` の `button`、出力形式のカードは `aria-pressed` の `button` にする。
- **番人**: `aria-modal` を持つ要素は名前を持ち、そのファイルは `useModalLayer` を使う。背景の幕 (`modal-backdrop`) を描くファイルは `role="dialog"` か `role="alertdialog"` を持つ。
- **残りのクリックだけで動く要素** (61 個) は、それぞれキーボードでの動かし方を決める必要があるので、この計画では扱わない。調査の文書に分類を残す。

## 進捗

| # | 対象 | 状態 |
| --- | --- | --- |
| 1 | トラッカーのランタイムをオリジン付きの URL で読み、安全でない接続 (AudioWorklet が無い) では理由を出す | ✅ |
| 2 | サムネイルの部品が、サーバーがサムネイルを作らない形式とフォルダを取りに行かない。Rust の表と突き合わせるテスト | ✅ |
| 3 | `useModalLayer` を作り、プレビューの器を `role="dialog"`・`aria-modal`・名前付きにする | ✅ |
| 4 | ほかのモーダルのダイアログ全部に `useModalLayer` と名前 (`role` の無いものは足す) | ✅ |
| 5 | UtaFormatix の節の切り替えと出力形式のカードを button に | ✅ |
| 6 | 番人のテスト `src/__tests__/modalDialogs.test.ts` (ダイアログ) | ✅ |
