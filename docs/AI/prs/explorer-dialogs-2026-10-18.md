# エクスプローラのダイアログの持ち主を useExplorerDialog の 1 つにした (段 B2、2026-10-18)

方針: [frontend-structure-followups-2026-10-15.md](../plan/open/frontend-structure-followups-2026-10-15.md) の段 B2。調査: [frontend-structure-followups-2026-10-15.md](../research/open/frontend-structure-followups-2026-10-15.md) の 3。前の段: `explorer-directory-listing-2026-10-18.md`。

エクスプローラのダイアログの持ち主が 3 つあった。

| ダイアログ | 持ち主 |
| --- | --- |
| 名前の変更・共有・ACL・変換・高解像度化・UtaFormatix | `useExplorerDialog` の共用体 |
| 削除の確認・移動・作成の名前の衝突 | `useFileOperations` の state (`deleteConfirmOpen`・`itemsToDelete`・`moveToModalOpen`・`itemsToMove`・`conflictInfo`) |
| アップロードの名前の衝突 | `FileUploadProvider` |

キーボードを持つ `modal` スコープを有効にする条件は、名前の変更・削除の確認・移動の 3 つだけだった。ほかのダイアログは、それぞれの部品の作りに任されていた (AR-92 のエクスプローラの分)。

## 変えたこと

- `useExplorerDialog` の共用体に、削除の確認 (`delete`、消すもの)・移動 (`move`、移すもの)・作成の名前の衝突 (`nameConflict`、名前と上書きの関数) を足した。開いているダイアログは、いつも 1 つで、ここだけが持つ。
- `useFileOperations` からダイアログの state を消した。
  - 削除は `deleteItems(items)` の 1 つになった。確認を経ても、Shift+Delete でも同じ。
  - 移動 (`handleBatchMove`) は、通ったかを返す。ダイアログは、通ったときだけ閉じる (前と同じ)。
  - 作成の名前の衝突は、引数の `onNameConflict(name, overwrite)` で知らせる。エクスプローラはそれでダイアログを開く。
- アップロードの名前の衝突は、アップロードの持ち物のまま残した。衝突のダイアログの部品は共有する。
- `modal` スコープは、ダイアログが開いているか (アップロードの衝突を含む) で決める。

## 確かめたこと

- tsc・eslint (変えたファイルにエラーと新しい警告なし) が通った。
- 画面の台本 (e2e): エクスプローラの台本に `dialog-owns-keys` を足した (共有のダイアログの下で F2 を押しても、名前の変更に替わらない)。前の版でも通る。前の版で漏れていたキーは見つからず、規則をそろえたことの番人として置く。エクスプローラの台本 17 件が全部通った。
- 画面の比較: 前の段 (B1) の版と、ダイアログを含む 15 場面で差は 0 だった。
- 模擬の API を直した: 変換と高解像度化のできることは `jobs/capabilities` の 1 つで答える (段 J8)。模擬は前の 2 つの経路で答えていたので、高解像度化のダイアログの場面 (`ex-upscale`) はどの版でも撮れず、変換のダイアログは中身が空だった。
