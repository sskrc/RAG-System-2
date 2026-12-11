# チャットのシミュレーションの道具を消した・動く図もデザインで作る (2026-12-11)

Issue #34。方針は `chat-simulation-tool-removed-2026-12-11.md` (plan)、調査は同じ名前の research。
利用者の案: 「シミュレーション …これいらなくね? デザインツールとかで行けそう」。

## 変えたこと

### ハーネス (`chat/harness`)

- `create_simulation`・`update_simulation` を消した: `tool_spec.rs` の行 (`Tool::CreateSimulation`・`Tool::UpdateSimulation`)、
  `schema.rs` の定義、`dispatch.rs` の実行、定義の関数と実行の関数。
- `simulation.rs` を `design_page.rs` に改めた (中身はデザインの道具だけ)。`PageKind` は消し (ページはデザインだけ)、
  `save_simulation_page` → `save_page`、`SIMULATION_MAX_BYTES` → `PAGE_MAX_BYTES`。保存されていない会話などの言葉を「デザイン」に。
- `design_create` の説明と案内に「動く図解やシミュレーション」を足した。
- 試験: `simulation.rs` の試験はデザインの道具に向け直した (会話に置く・空や大きすぎを断る・差分の版・見つからない search)。
  `prompt.rs` の見本の道具を `design_create` に。

### fs

- デザインの決まり (`ai_chat/design/mod.rs`): どのターンにも入る 1 行 (`POINTER`) に「動かして見せる図解・シミュレーション」、
  `MAKING` に 1 行 (動き自体が目的の図は canvas や SVG をスクリプトで描いてよい。題・説明・凡例・操作の部品は HTML に書き、
  スクリプトを抜いた写しでも何の図か分かるように)。
- `browser_preview_html`: 案内と定義を「会話の HTML ファイル (添付・`run_code` などが作ったもの) を開く」に。中の関数名も
  `conversation_html` に。`browser_host.rs` のほかの道具の案内には触れていない (`browser_console` の案内に「シミュレーション」の語が残る)。
- `design/canvas.rs`: 上限の名前。

### 画面

- 能力の案内の組 `simulation` と、訳語 (`chat.capabilities.groups.simulation`・`chat.capabilities.tools.{create,update}_simulation`・
  `chat.tools.{create,update}_simulation`、ja・en) を消した。組 `design` の説明に動く図を足した。`browser_preview_html` の英語の説明を直した。
- `chatTools.generated.ts` から 2 行を手で消した。頭書きの言う試験 (`ai-chat-server` の `the_frontend_table_of_the_chat_tools_is_generated`)
  はもう無く、書き直す手段が無い。
- `DesignWorkspace.tsx` の開き方を `designVersions.ts` の `openingView` に出した。

## 古い会話

古い会話のトレースに残る `create_simulation`・`update_simulation` のページは今までどおり描く。`simulationPages.ts` の道具の名前の集合は
残し、そのページは `simulation` として、デザイン領域でスクリプトを抜いた写しで開き、利用者が動かすまで動かさない。
新しい試験 `opens a design running, and an old conversation's simulation without its scripts` が、`create_simulation`・
`update_simulation` のページが `simulation` になって写しで開き、デザインは動く枠で開くことを固める。名前の表示は、表に無い道具として
サーバーの送った名前 (`create_simulation`) になる。

## 確かめたこと

- `cargo test -p ai-harness`: 306 件。初めは `every_built_in_tool_is_named_by_a_whole_first_sentence` が `design_create` の最初の文
  (99 字) で落ちたので 88 字に縮めた。
- `cargo test -p fs --lib -- ai_chat::design ai_chat::browser_host ai_chat::turns`: 79 件。
- 画面: `tsc -p tsconfig.app.json --noEmit` 0 件。vitest (`src/chat`・`src/components/Design`・`simulationFrame`・`caddyFrontendPolicy`)
  127 ファイル・961 件。触ったファイルの eslint 0 件。
- e2e は流していない。`checks/chat.mjs` の `simulation-runs-on-request` と `checks/design.mjs` のシミュレーションの道は、古い会話の姿を
  確かめるものとして残し、言葉だけ直した。

## 残り

- dev の画面で、古い会話のシミュレーションが写しで開くこと・`design_create` で動く図を作れることを目で確かめる (user-actions へ)。
