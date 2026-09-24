# DICOM ビューアが開いた直後にエラーになる件を直す (2026-09-24)

## 症状

`.dcm` を開くと画像が出ず、`Cannot read properties of null (reading 'enableShortcuts')`
がステータスパネルに出る。dev (無認証) に手作りの 128×128 MONOCHROME2 / Explicit VR LE を
アップロードし、headless Chrome + CDP で実画面を開いて再現した。

## 原因

`DicomPreview.tsx` が `app.init(options)` の直後に
`app.getToolboxController().enableShortcuts(false)` を呼んでいた。dwv 0.36.3 の `App.init` は
`options.tools` が指定されたときだけ ToolboxController を作る。このビューアは tools を渡さないので
`getToolboxController()` は `null` で、そこで例外になり `loadFiles` まで到達しなかった。

tools が無ければツールボックスも無く、dwv のキーボードショートカットはツールボックスにしか
張られないので、無効化の呼び出しはもともと何もしないはずのものだった。

## 変えたもの

`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/DicomPreview.tsx`:
init 直後と cleanup の `enableShortcuts(false)` 2 箇所を削除し、null になる理由をコメントに残した。

## 検証

- 同じ CDP 手順で canvas が 1190×636 で描画され、グラデーションがそのまま表示されることを確認
  (エラーパネル無し)。
- `tsc -p tsconfig.app.json --noEmit` と対象ファイルの eslint が通る。
- テスト用の `test.dcm` は dev から削除済み。
