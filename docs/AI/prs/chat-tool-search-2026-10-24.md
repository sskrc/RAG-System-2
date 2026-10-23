# ツールの動的な読み込み (`tool_search`) (2026-10-24、段 K1・K2)

方針: [chat-features-2026-10-22.md](../plan/open/chat-features-2026-10-22.md) の K。

## 何を変えたか

| 変えたこと | 場所 |
| --- | --- |
| `ToolSpec::defer`。省く行は yt-dlp の 4 つ・`ffmpeg_convert`・`image_upscale`・`run_code`・`task`。中核 (読む・探す・書く・ファイル操作・`present_files`・`todo_write`・`web_search`・`photo_search`・音声と動画を読む) は省かない。新しいツール (O・M・N・R・U) は行を足すときに `defer: true` にする | `backend-rs/src/ai_chat/tool_spec.rs` |
| 表の行 `tool_search` (`Bookkeeping`)。定義は `schema.rs` | `tool_spec.rs`・`schema.rs` |
| ターンの中で増える「ツールの組」`ToolSet`: 中核の定義・省いたツールの一覧・読み込み (末尾に足す)・`check` (読み込んでいないツールを名前で呼ぶと、その場で読み込んで再試行できる失敗)・`search` (名前の一致、なければ説明の語、語の無い日本語の句は 2 字の切れ端で探す。使い方の行は結果に入れる)・`retain` (子の分)・`load_called` (承認したカードの続きのターンは、カードのツールを読み込んでおく) | `backend-rs/src/ai_chat/tool_set.rs` (新規) |
| 定義を作る 3 か所 (会話の `runtime.rs`・子の `subagent.rs`・試験の `approval.rs`) と試験の `agent_step.rs` が `ToolSet` を受ける。`AgentLoop` は `tool_defs`/`tool_schema` の借用の代わりに `ToolSet` を持ち、`route` の最初で `check` と `tool_search` を行う。`runtime.rs` の `offered_tool` は `ToolSet::check` に入れた (AR-61 の試験も移した) | `runtime.rs`・`agent_step.rs`・`subagent.rs`・`approval.rs`・`operations.rs`・`tools.rs` |
| システムプロンプト: 使い方の行は読み込んだツールの分だけ、その後に省いたツールの一覧。子のプロンプトにも同じ一覧 | `prompt.rs` (`tool_guide_lines`)・`subagent.rs` |
| K2: MCP のツールは全部、省く側から始める (`starts_deferred`)。名前がぶつかる外しは今のまま (`build_tool_definitions`) | `tool_set.rs` |
| 説明 | `docs/AI_Chat.md` |

決めたこと:

- 読み込んだ定義はターンの間だけ保つ (方針の「最初は」のとおり)。次のターンは中核から。
- システムプロンプトはターンの初めのまま変えない。読み込んだツールの使い方の行は `tool_search` の結果に入れる (プロンプトの前の部分を変えると、写しが崩れるため)。
- 名前で直接呼ばれた省いたツールは、断るだけでなく読み込む。モデルは一覧で名前を知っているので、`tool_search` を挟む 1 歩を省ける。推し量った引数は定義と合わないことがあるので、実行はせず呼び直させる。
- `tool_search` は省いたツールがあるときだけ出す。

## 試験

- `ai_chat::tool_set`: 中核と一覧・名前で呼ぶと読み込んで再試行できる失敗・出していないツールは最終の失敗で使えるものを名乗る・読み込みは末尾に足し前の並びを変えない・名前と語での検索と既に使えるものの案内・承認したカードのツールの読み込み・子の分。
- `ai_chat::tool_spec::the_prompt_guides_the_tools_offered`: 省いた `image_upscale` の使い方の行はプロンプトに無く一覧に名前があり、読み込むと結果に出る (モデルの一覧が入る)。スイッチの切れた `photo_search` は出ない。
- `cargo test -p fs --lib ai_chat`: 265 件が通った。

### K2: 送る量の前後 (実機の代わりの見積もり)

共有の dev のチャットに書けないので、実機の会話の代わりに、最初の 1 歩が送るシステムプロンプトとツールの定義 (JSON) の大きさを試験の中で数えた (`the_core_sends_less_than_everything`、全部のスイッチを入れ、説明と 4 つの引数を持つ MCP のツールを 10 個足した)。トークン数はチャットの見積もり (`estimate_tokens`) による。

| | ツールの定義 | 文字数 | トークン (見積もり) |
| --- | --- | --- | --- |
| 前 (全部を渡す) | 37 | 26,244 | 約 13,059 |
| 後 (中核と一覧) | 20 | 16,491 | 約 8,660 |

約 34% 減った。MCP のサーバーが多いほど差は大きくなる (1 つのツールが一覧の 1 行になる)。

## 実機で確かめていないこと

- dev の実物のモデル (gemma4:e4b など) が、一覧を見て `tool_search` を呼び、読み込んだツールを使えるか。小さいモデルが一覧から選べないときは、中核を広げるか一覧の文を直す。
- llama-server の行で、読み込んだ後の要求のプロンプトの写しが効くか (`timings` の `prompt_n` の前後)。
