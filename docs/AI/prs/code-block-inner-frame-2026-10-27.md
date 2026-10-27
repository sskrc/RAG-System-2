# コードブロックの中に枠つきの箱が二重に出る

## 症状
チャットのコードブロック (JSON など) で、外側の角丸の中に、枠・角丸・余白つきの箱がもう一つ見えて角が崩れていた。

## 原因
`.growi-md-code-block pre` (markdown.css) と `.markdown-content pre` (index.css) は詳しさが同じで、
index.css のほうが後に読み込まれるため、後者の枠・角丸・背景・下余白が内側の `pre` に戻っていた。

## 修正
`markdown.css` の `.growi-md-code-block pre` と `.growi-md-code-block--single-line pre` に `.growi-markdown` を前置して詳しくした。
