# 詳細サイドバーのダウンロードと「その他」ボタンの高さをそろえた

## 何が起きていたか

ファイル詳細サイドバーで、「ダウンロード」ボタン (`ui-outline-action`) と縦三点のボタン (`ui-icon-button--bordered`) の高さと角丸が違っていた。

## 変更

`FileDetailsSidebar.module.css` だけ。

- `.fileActions` を `align-items: stretch` にした。
- `.moreMenuAnchor` を `display: flex` にして、中のボタンが行の高さまで伸びるようにした。
- `.moreMenuButton` の角丸を `--radius-2` にして、ダウンロードボタンとそろえた。
