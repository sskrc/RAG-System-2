# チャットの表示の直し: Issue #21・#23・#24-2〜5 (2026-12-04)

方針は `github-issues-19-30-2026-12-04.md` (plan)、事実は同じ名前の research にある。

## #21 吹き出しで `<script>` から後ろが消える

- `apps/frontend-web/src/chat/ui/markdown/rehypeRawAsText.ts` (新規)。生の HTML の片を、`rehype-raw` が解く前に文字にする rehype のプラグイン。
  - 既定では、中身を文字として読む要素 (`script`・`style`・`textarea` ほか) を開く片だけを文字にする。閉じていない `<script>` が後ろを全部飲み込み、それを sanitizer が中身ごと消していた。
  - `all: true` では、生の HTML の片を全部文字にする。
- `ChatMarkdown.tsx`: プラグインを `rehype-raw` の前に入れた。`rawHtml` (既定 true) を足した。false のときは HTML を解かず、全部文字で描く。
- `ChatMessage.tsx`: 利用者の吹き出しは `rawHtml={false}`。打った `<script>` や `<b>` は、打ったとおりの文字で出る。Markdown (太字・リスト・数式) はそのまま効く。
- 答えでも、閉じていない `<script>`・`<style>`・`<textarea>` の後ろが消えなくなった。そのタグは文字として見え、何も動かない。
- 試験: `chatMarkdown.test.tsx` に Issue の文をそのまま描く試験を足した。フォームの試験は、`<textarea>` の行が文字で出るようになったので、属性ではなくタグの中を見るように直した。

## #23 出典に無関係なファイルが混ざる

- `apps/backend-rs/src/search/rag/units.rs`: `select_unit_contexts` に相対の足切り `RELATIVE_RELEVANCE_FLOOR` (0.6) を足した。
  - 最上位の当たりの relevance の 6 割に届かない当たりは、文脈にも出典にも入れない。
  - ファイル名で当たった問い (ファイル名の加点 0.18 が付く) では、語が 1〜2 つ重なっただけの別のファイルが落ちる。
  - 名前で何にも当たらない問いでは、当たりの点が近いので、全部残る。
- 複数の問いを `all`/`any` で組む検索 (`boolean.rs`) は、問いごとの一致で選ぶので変えていない。
- 試験: `relevance_floor_tests` を 1 つ足した。

## #24-2 Thinking の「ツールを探す query: list_files 0 ms」

- 思考をそのまま出すのは設計のまま (`chat-answer-unboxed-thinking-ticker-2026-10-29.md`)。直したのは道具の行の見た目だけ。
- `apps/frontend-web/src/chat/traceTimeline.ts`
  - `callEntries` は、成功した `tool_search` (ハーネスが道具を名前から読み込む段) の行を描かない。失敗したもの・走っているものは描く。
  - `SHOWN_DURATION_MIN_MS` (50 ms) を足した。
- `ToolTraceView.tsx`: 50 ms 未満の時間は出さない (行・畳んだ行・サブエージェントの見出し)。サーバーの中の仕事の「0 ms」は不具合に見えていた。
- 試験: `traceTimeline.test.ts` に `tool_search` の試験を 1 つ足した。
