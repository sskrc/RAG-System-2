# チャットで Mermaid を出すと画面の裏に「Syntax error in text」が積もる — 修正 (2026-10-05)

調査・計画の文書は無い (1 件の不具合を同じ作業で調べて直した)。

## 症状

AI チャットで Mermaid の図を答えさせると、アプリ全体の背後に mermaid の
「Syntax error in text / mermaid version 11.17.2」の絵が何十枚も縦に並んだ。サイドバーやチャットの
半透明の面越しに透けて見える。

## 原因

- チャットはトークンが届くたびに本文を描き直す。閉じていないコードフェンスも最後までコード
  ブロックになるので、書きかけの図が 1 トークンごとに `MermaidDiagram` の `chart` として届き、
  そのたびに `mermaid.render` が走っていた。書きかけの図はほぼ全部が構文エラーになる。
- mermaid 11 の `render` は `<body>` に作業用の `div#d<id>` を作って描く。構文エラーのときは
  そこにエラーの絵を描いたまま例外を投げ、`suppressErrorRendering` が無いと作業用の要素を消さない
  (`mermaid.core.mjs` の `parseEncounteredException` の分岐。`removeTempElements()` はその後ろ)。
  1 回失敗するたびに 1 枚が `<body>` に残る。
- テキストエディタで `.mmd` を打つときも、1 キーごとに同じことが起きていた。

## 変更

`components/Markdown/GrowiMarkdownPreview.tsx` の `MermaidDiagram`:

- `mermaid.initialize` に `suppressErrorRendering: true`。失敗しても mermaid が作業用の要素を消す。
  エラーはこれまでどおり、図の場所に原文と一緒に出す。
- `finally` で `#d<renderId>` を消す。mermaid が自分で消すのは失敗を想定した 2 か所だけなので、
  それ以外の場所で投げられても残らないようにした。
- 図は `chart` が 250ms (`MERMAID_SETTLE_MS`) 変わらなくなってから描く。ストリーム中は描かない
  ので、書きかけの図のエラー表示が点滅しない。描き直しの間は前の絵 (またはエラー) を出したまま
  にした。前は描き始めに `setError(null)` していたので、エラーから「読み込み中」へ戻っていた。

## 確認

無認証の dev (Vite) を headless Chrome で開き (611×997)、`/api/*` は CDP で模擬し、`POST /ai/chat`
は `window.fetch` を差し替えて 2 文字ずつ 40ms 間隔で SSE を流した (dev には書き込まない)。
ストリーム中は 80ms ごとに `<body>` の直下を数えた。

| 場面 | `<body>` に残った mermaid の要素 (ストリーム中の最大 / 終了後) | ストリーム中のエラー表示 | 終了後 |
| --- | --- | --- | --- |
| 正しい図 | 0 / 0 | 0 回 | 図が出る |
| 壊れた図 (`B(処理(括弧つき)]`) | 0 / 0 | 0 回 | 図の場所にエラーと原文 |
| 比較: 同じブラウザ・同じ mermaid で前の設定のまま書きかけの図を 3 回 `render` | 3 | — | — |

tsc・eslint・`src/components/Markdown` の vitest は通る。
