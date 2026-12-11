# チャットのシミュレーションの道具を消し、デザインの道具で作る (2026-12-11)

調査は同じ名前の research。Issue #34 の利用者の案 (「いらなくね? デザインツールとかで行けそう」) を受け入れた。

## 決めたこと

1. `create_simulation`・`update_simulation` を道具として消す (定義・表の行・実行・案内・画面の組・訳語・試験)。
2. できることは残す: 物理・アルゴリズム・グラフなどを動かして見せる図解やシミュレーションは `design_create` で作る。定義の説明・
   案内・どのターンにも入る 1 行 (`POINTER`)・デザインの決まり (`MAKING`) にそう書く。決まりの「中身はスクリプトで後から作らない」には、
   動き自体が目的の図は canvas や SVG にスクリプトで描いてよい、ただし題・説明・操作の部品は HTML に書く、を足す。
3. 共有している物は残す: 保存・上限・版・枠 (`simulation-host.html`・`simulation-frame.html`)・出来事の `simulation`・
   `SimulationCard`・`SimulationOnCanvas`・`simulationPages.ts` ほか。ハーネスのファイルは `design_page.rs` に改め、
   `PageKind` はデザインだけになるので消す。`save_simulation_page` → `save_page`、`SIMULATION_MAX_BYTES` → `PAGE_MAX_BYTES`。
4. **古い会話**: 残るページは今までどおり描き、`simulation` として写しで開き、押すまで動かさない。道具の名前の集合
   (`simulationPages.ts`) は残す。開き方を `openingView` に出して単体の試験で固める。
5. `browser_preview_html` は会話の HTML ファイル (添付・`run_code` などが作ったもの) を開く道具として説明し直す (使い道が残る)。
6. `chatTools.generated.ts` は書く試験が無いので、手で 2 行を消す。

## 段

| # | 段 | 状態 |
| --- | --- | --- |
| S1 | ハーネス: 道具の行・定義・実行・試験を消し、試験をデザインの道具に向け直す。`design_page.rs`・`PageKind` を消す | ✅ 12-11。`cargo test -p ai-harness` 306 件 |
| S2 | fs: `browser_preview_html` の案内と定義、デザインの決まり (`POINTER`・`MAKING`)、`canvas.rs` の上限の名前 | ✅ 12-11。`cargo test -p fs --lib -- ai_chat::design ai_chat::browser_host ai_chat::turns` |
| S3 | 画面: 能力の組・訳語・`chatTools.generated.ts`・試験。`openingView` と古いシミュレーションの試験 | ✅ 12-11。vitest (`src/chat`・`src/components/Design`・枠の方針) 127 ファイル 961 件、tsc、eslint |
| S4 | 文書と e2e の言葉: `docs/chat-harness.md`・`docs/AI_Chat.md`・`docs/architecture.md`、`scenarios/chat.mjs` の名前の並び | ✅ 12-11 (e2e は流していない) |
| S5 | dev の画面で、古い会話のシミュレーションが写しで開くこと・デザインで動く図を作れることを目で確かめる | user-actions へ移す (coordinator) |
