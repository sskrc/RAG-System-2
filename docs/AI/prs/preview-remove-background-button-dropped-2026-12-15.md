# 画像の全画面プレビューの「背景を削除」ボタンを廃止 (2026-12-15)

利用者の指示 (2026-12-15): 「画像の全画面プレビューの上部のメニューに背景を削除ボタンをつけているがそれは廃止する」。

## 変えたこと

- `FullPreviewOverlay.tsx` の見出し (`PreviewHeader`) に出していた消しゴムのボタン `RemoveBackgroundAction` を外し、
  部品のファイル `Preview/RemoveBackgroundAction.tsx` を消した。足したのは `github-issues-ai-router-2026-12-04.md` (Issue #30)。
- 使う所がなくなった `PreviewHeader` の `actions` の欄も消した。
- 残したもの: エクスプローラーの詳細の横の面 (`FileDetailsSidebar`) の「背景を削除」、ジョブ `background-removal`、
  チャットの道具 `image_remove_background`。廃止を頼まれたのはプレビューの上部のメニューだけ。

## 確かめたこと

- dev のコンテナで `tsc --noEmit`・eslint (触った 2 ファイル) が通る。
- `vitest run src/__tests__ src/components/FileExplorer`: 落ちるのは前からある style の番人 3 件
  (`breakpoints`・`cssModules` の 2 件。`FileExplorer.module.css`・`PhotoFilterBar.module.css` など) だけ。
  変更前に同じ番人を流すと 4 件落ち、消えた 1 件は `RemoveBackgroundAction.tsx` が `PreviewHeader.module.css` を読んでいた
  「sheet と同じ名前の部品」の番人 (前の記録が「前からある失敗」と書いていたもの)。
- 画面だけの変更なので、dev の vite がそのまま出す。目で見るのは user-actions の U64。
