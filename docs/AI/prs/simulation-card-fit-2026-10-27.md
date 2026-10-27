# シミュレーションのカード: ボタンの不揃いとスクロールバー 2 本

## 症状
- 「コードを見る」が「止める」と形も大きさも違い、浮いていた。
- 枠の右に縦スクロールバーが 2 本出た。

## 原因
- 「コードを見る」は枠も余白もない `ui-quiet-action` で、ブラウザ既定の見た目が出ていた。
- `public/simulation-host.html` の iframe が inline で、下に行の隙間ができ、ホストのページ自体が縦に動いていた。シミュレーション本体のバーと合わせて 2 本になった。

## 修正
- 2 つのボタンを `ui-secondary-action` + 小さめの `.action` にそろえた。
- ホストの iframe を `display: block`、html/body を `overflow: hidden` にした。
- 枠の高さを 360px から `min(70vh, 560px)` にして、見切れを減らした。
