# チャットのシミュレーションの道具 (create_simulation・update_simulation) の今 (2026-12-11)

Issue #34 (利用者): 「シミュレーション: 物理・アルゴリズム・グラフなどの動くシミュレーションを会話の中に作成・更新します
（「動かす」を押すまで実行されません）。これいらなくね? デザインツールとかで行けそう」。

直し方は同じ名前の plan。ここには調べた事実だけを書く。

## 1. 2 つの道具とデザインの道具は、同じ仕組みの上にある

- 道具の定義・実行は `apps/backend-rs/chat/harness/src/simulation.rs` の 1 つのファイルにあった。`create_simulation` と
  `design_create` は同じ `create_page_impl` を、`update_simulation` と `design_update` は同じ `update_page_impl` を通り、
  違いは `PageKind` (Simulation・Design) だけだった。保存 (`save_simulation_page`: 会話の添付、トレースには id・題・大きさ)・
  上限 (200 KB)・版の `source` は共通。
- 違い: Simulation は結果に絵を付けない (スクリプトを抜くと何も描かないため)。Design はデザイン領域が描くとおりに撮った絵と
  コンソールを付ける (`design_view.rs`)。
- 道具の表の行: `tool_spec.rs` (`Tool::CreateSimulation`・`Tool::UpdateSimulation`)、定義 `schema.rs` の `defs::create_simulation`・
  `defs::update_simulation`、実行 `dispatch.rs`。試験は `simulation.rs` の 6 本と `prompt.rs` の 1 本 (見本の道具として)。

## 2. 画面では、シミュレーションもデザイン領域に出る

- トレースの `simulation` を持つ行は、どれも `simulationPagesOf` (`src/chat/simulationPages.ts`) がデザイン領域の版として拾う。
  種類 (`kind`) はトレースの道具の名前で決まる: `create_simulation`・`update_simulation` なら `simulation`、ほかは `design`。
- デザイン領域の開き方 (`DesignWorkspace.tsx` の `home`): デザインは動く枠で開き、シミュレーションはスクリプトを抜いた写しで開く
  (「動かす」を押すまで動かさない、RS-28)。この決まりを固めた単体の試験は無かった (e2e の `checks/design.mjs` だけ)。
- 種類の読み分けは `designVersions.test.ts` の「what a design is made as」が固めていた。
- 道具の名前が出る所: 能力の案内 (`capabilityGuide.ts` の組 `simulation`)・訳語 (`chat.capabilities.groups.simulation`・
  `chat.capabilities.tools.*`・`chat.tools.*`、ja・en)・`chatTools.generated.ts`。
- `chatTools.generated.ts` の頭書きは「`ai-chat-server` の試験 `the_frontend_table_of_the_chat_tools_is_generated` が書く」と言うが、
  そのクレートと試験はもう無い (このリポジトリのどこにも無い)。表は手で直すしかない。

## 3. 道具を消したとき、古い会話はどう見えるか

- 古い会話のトレースには `tool: "create_simulation"` と `simulation: {id, title, size}` が残る。画面はトレースの `simulation` で
  カード (`SimulationCard`・`SimulationOnCanvas`) を出すので、道具の表に名前が無くても描かれる。名前の表示 (`toolLabel`) は、表に無い
  道具ではサーバーの送った名前 (`create_simulation`) になる。
- `simulationPages.ts` の道具の名前の集合を残せば、古いページは `simulation` のまま、写しで開き、押すまで動かない。

## 4. ほかに名前が出る所

- `browser_preview_html` (fs `ai_chat/browser_host.rs`) の案内・定義は「create_simulation・update_simulation で作った HTML を開く」と
  言っていた。実際には `source_id` で会話の HTML ファイルなら何でも開ける (`find_in` と、そのターンに作ったファイル)。
- デザインの決まり (`ai_chat/design/mod.rs`) の冒頭の説明、`chat/contract` のコメント 2 か所。
- 文書: `docs/chat-harness.md` (節 `create_simulation`・`update_simulation`)・`docs/AI_Chat.md`・`docs/architecture.md`。
- e2e: `scenarios/chat.mjs` の能力の名前の並び、`checks/chat.mjs` の `simulation-runs-on-request` と `checks/design.mjs` の
  `madeAs = 'simulation'` は、古い会話のシミュレーションの姿を確かめている。`checks/simulation.mjs` は枠の方針を確かめるもので、道具の名前は使わない。
