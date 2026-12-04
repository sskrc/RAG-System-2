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
