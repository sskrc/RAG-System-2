# 書いている途中の行数を、AI-Router を通るチャットでも出す (2026-12-21)

調査・方針は `chat-tool-drafts-router-2026-12-21.md` (research・plan)。AI-Router の側の記録は `tool-draft-events-2026-12-21.md` (prs)。
利用者の頼み: ファイルもデザインも、書いている途中から「N 行」を出す。

## 変えたもの

- **AI-Router を v0.16.0 に** (`ai-router-assets.manifest.json`・`package.json`・`apps/frontend-web/package.json`・`pnpm-lock.yaml`・
  `Cargo.lock`・`CLAUDE.md` の版)。v0.16.0 は、`eager_input_streaming` の道具の呼び出しを書いている間、
  `event: ai_router_tool_draft` (`index`・`tool`・`target`・`lines`・`bytes`) を流す。
- **ハーネス** (`router_call.rs`): `Waits::other_event` が `ai_router_client::extensions::Draft::of` で知らせを読み、
  `ToolDraft` にして `tool_draft` に渡す。知らせを 1 つでも受けた流れでは、呼び出しが丸ごと届いたときの `llm-wire` の下書きを捨てる
  (番号が違い、画面に 2 本並ぶため)。
- **試験の偽の AI-Router** (`testing.rs`): `FakeRouter::call_drafted` (文のあとに呼び出し。道具に `eager_input_streaming` が付いていれば、
  書いている間の知らせを流す)。
- 画面は変えていない (下書きの行は道具を区別しない)。

## 確かめたこと

- `a_draft_ai_router_tells_is_the_calls_draft` (`router_call.rs`): 知らせが下書きになり、丸ごと届いたときの下書きは並ばない。
  知らせの無い流れでは、前のとおり `llm-wire` の下書き。
- `a_call_ai_router_holds_is_drafted_as_it_tells` (`llm_calls.rs`): 偽の AI-Router で、要求の道具に `eager_input_streaming` が付き、
  ターンの `tool_draft` が同じ呼び出しで 0・12・40 行と増え、2 本目が出ない。
- `ai-harness` 321・`fs` の `ai_chat` 422 が通った。`cargo check -p fs --tests` もきれい。
- clippy (`ai-harness --all-targets`) は、前からある `design_page.rs` の `type_complexity` 1 件だけ (12-11 のコミット。今回は触れていない)。

## 残り

- dev の AI-Router と dev の backend にはまだ入れていない。実画面の確かめは user-actions の U88。
- dev の行が道具の引数を断片で流すかは、まだ見ていない (調査の「確かめていないこと」)。
