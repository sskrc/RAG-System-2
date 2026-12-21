# AI-Router を通るチャットでは、書いている途中の行数が出ていなかった (2026-12-21)

利用者の報告 (2026-12-21): デザインの道具で書いている間も、ファイルの書き込みと同じに「N 行」を出してほしい。
確かめると、書いている途中の行数はファイルでもデザインでも出ていなかった。利用者の答えは「書いている途中でも出せるようにしてほしい。ファイルもデザインも」。
AI-Router の側の調査は `tool-draft-events-2026-12-21.md` (research)。方針は `chat-tool-drafts-router-2026-12-21.md` (plan)。

## 見たこと

- 下書き (`tool_draft`) の仕組みは `chat-tool-drafts-all-2026-12-11.md` のとおり。どの道具も下書きの対象で
  (`ToolSet::drafted`)、ハーネスは AI-Router への要求で、その道具に `eager_input_streaming: true` を付けている
  (`router_call.rs` → `llm_wire::anthropic_compat::build_chat_body_with`)。
- 行数は `llm_wire::tool_draft::DraftScan` が、届いた引数の断片の中の改行を数える。デザインの HTML も同じに数えられる。
- AI-Router (v0.15.0 まで) は行の答えの引数の断片を捨て、段の答えが全部そろってから、呼び出しを 1 つの `input_json_delta` で出していた
  (向こうの `anthropic_wire::Stream::calls`)。このため、ハーネスの読み手が引数を受けるのは段の終わりの 1 回だけで、
  下書きは `tool_start` の直前に一瞬出るだけだった。
- チャットが行のモデルを直接呼んでいた頃 (`chat-features-2026-10-22.md` の B) は、行が流す断片で行数が増えていた。
  チャットが AI-Router を通るようになって (2026-11) から出なくなっていた。12-11 の `chat-tool-drafts-all-2026-12-11.md` (prs) の
  「デザインの道具は HTML の行数が増えていく」は、AI-Router を通ると成り立っていなかった (U50 は確かめる前だった)。
- 画面 (`ToolTraceView.tsx` の `ToolDraftLine`・`chatStreamEvents.ts` の `withToolDraft`) は道具を区別しない。直す所は画面には無い。

## 確かめていないこと

- dev の行 (llama-server) が道具の引数を断片で流すか。行の鍵で直に呼ぶ確かめは、このセッションでは止められた。
  断片で流さない行では、AI-Router を直しても行数は終わりに 1 回だけになる。
