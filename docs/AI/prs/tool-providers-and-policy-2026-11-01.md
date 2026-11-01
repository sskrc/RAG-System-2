# ツールの提供元と方針 (段 B1、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/done/ai-router-2026-11-01.md) の B1 (設計は §7 の「組み込みツールの方針」と §5 の `tools`)。調査は [ai-router-current-state-2026-11-01.md](../research/done/ai-router-current-state-2026-11-01.md) の §5。
前の段は [chat-mcp-connections-2026-11-01.md](chat-mcp-connections-2026-11-01.md) (A6)。MCP のつなぎっぱなしのホストの方針も、ここで提供元 `mcp:<サーバー>` で切れるようにした。

## 何を変えたか

ツールを出すかどうかは、設定の行ごとのスイッチ (`code_sandbox_enabled` など) と、MCP の `allowTools`・`denyTools` に散らばっていた。どの機能の束かを表す欄が無く、「web に出ていくものを全部切る」を 1 か所で言えなかった。AI-Router のトークンごとの方針 (§5 の `tools`) の元になる型として、提供元と方針を 1 つ作った。

| 何 | どこ |
| --- | --- |
| `ToolProvider` (`builtin:files`・`photos`・`media`・`web`・`generate`・`code`・`agent` の 7 つ)・`mcp_provider(server)` (`mcp:<サーバー>`)・方針の型 `ToolPolicy { providers, tools }` (名前 → bool)・`allows(provider, tool)` (ツール自身の指定 → 提供元の指定 → on の順)・`check_tool_policy` (提供元の名前が `builtin:` の 7 つでも `mcp:<名前>` でもなければ `Invalid::Malformed`) | `core/src/tool_policy.rs` (新規。AI-Router も同じ型を使う) |
| 設定の行 `ai_tool_policy` (env `AI_TOOL_POLICY`、JSON、既定は空 = 全部 on。画面には出さない)・`Settings::validate` の検査・設定の表 (`setup/host/10-settings.sh`)・参照用 TOML・`rag-deploy.toml.example` | `core/src/settings.rs`・ほか |
| `ToolSpec` に `provider` の欄。全 38 行に 1 つずつ (型で必須) | `ai_chat/tool_spec.rs` |
| `Offer` に `policy` を足し、`Offer::new(settings, liveness, delegable)` で設定の方針を入れる。`Tool::refusal(offer)` が「スイッチが切れている」と「方針が切っている」を 1 つの問いで答え、ターンに出す (`offered_tools`)・名前で呼ばれた実行 (`dispatch_tool`)・カードを押した実行 (`execute_pending_operation_in`) の 3 か所が同じ関数を使う | `tool_spec.rs`・`tools.rs`・`operations.rs` |
| 外部 MCP: `McpToolMapping` に公開名 `exposed_name` を足し、`tool_definitions(policy)` が切ったサーバー・ツールを一覧から外す。`call_tool`・`execute_operation` も方針を受け、切ったツールは確認待ちのカードを作る前に断り、切る前に作ったカードのクリックも実行しない。`call_tool`・`execute_operation` の失敗は `ToolError` で返す (方針の拒否は「同じ呼び出しはもう通らない」) | `ai_chat/mcp.rs`・`mod.rs` |
| 画面の表 `CHAT_TOOLS` に `provider` を足した (`ToolProvider` の型つき)。設定の型 `ToolPolicy` も生成した型に入った | `chatTools.generated.ts`・`settings.generated.ts` |
| `docs/AI_Chat.md` に「ツールの提供元と方針」の節 | `docs/` |

## 判断

- **方針は出すツールを減らすだけ。** 今のスイッチと `allowTools`・`denyTools` は残し、どちらかが off なら出さない (方針の文に従った)。方針の `tools: {run_code: true}` で、`code_sandbox_enabled` が切れている `run_code` が出ることはない。試験で固定した。
- **yt-dlp は `builtin:web`。** `builtin:media` は「メディアの中身を扱う」束で、yt-dlp はモデルが選んだサイトへ要求を送る道具。「外へ出る道具を切る」と言ったときに `http_request` と同じ側にあるべきなので、web に入れた。`web_search` と `http_request` も同じ。
- **`create_simulation` は `builtin:generate`。** 動かして見せるページをモデルが作るもので、コードを動かすのは画面の枠の中。`builtin:code` は `run_code` (サーバー側のサンドボックス) だけ。
- **`present_files`・`save_chat_files`・`list_chat_files` は `builtin:files`。** 会話のファイルとフォルダのファイルの橋渡しで、ファイルを扱う束と考えた。
- **`tool_search` は方針で切れない。** 提供元は `builtin:agent` だが、出したツールの定義を読み込むだけで、出していないツールは渡さない。これを切ると、省いたツールの一覧 (プロンプトの「`tool_search` で読み込んでください」) だけが残って道が無くなる。`Tool::refusal` に 1 か所だけ例外を書き、理由をコメントに書いた。
- **ツールの名前は検査しない。** MCP のツールや、AI-Router で増えるツールがあるので、知らない名前も受ける。綴りの誤りは効かないだけで、on のまま (安全側ではない)。提供元の名前の誤りは、効かないまま on になるのを避けて保存を断る。
- **`ToolPolicy` は `providers`・`tools` の両方を常に書き出す。** 空でも `{providers: {}, tools: {}}`。読むときはどちらを省いてもよい。ts-rs が `Option` でない欄を省略可にできないため。
- **MCP のツールの名前は公開名 `mcp__<サーバー>__<ツール>`。** 名前が重なって接尾辞が付いたものは、付いた後の名前。提供元はサーバーの設定名 (公開名の中の記号を直したものではない)。

## 試験

- `cargo test -p rag-core --lib tool_policy`・`settings`: 新規 5 + 1 件 (ツールの指定が提供元に勝つ・MCP のサーバーが提供元・JSON の読みと綴り違いを断る・知らない提供元がエラー・名前の整え・設定の行が空で始まる)。生成した型の一致も通る。
- `cargo test -p fs --lib ai_chat`: 388 件。新規:
  - `every_tool_has_one_of_the_providers` (番人): どの提供元にもツールがあり、web・media・generate・code・photos・agent の中身が決めた通り。
  - `the_policy_takes_a_provider_or_a_tool_out_of_the_offer`: 提供元を切ると、その提供元のツールだけが出ない・ツールを切るとそれだけ・提供元を切ってもツールの on が残す・知らない提供元とツールは何も変えない。
  - `the_switch_comes_before_the_policy`: スイッチが切れていれば方針が on でも出ない・`tool_search` は切れない。
  - `the_policy_takes_tools_out_of_the_list_the_call_and_the_card` (`tools.rs`): 提供元を切ると一覧から消え、名前で呼んでも断られ (最終の失敗)、切る前に作ったカードのクリックも断られる。ツールの指定が戻す。読み取りのツール (`list_files`) も名前で断られる。
  - `the_policy_takes_a_server_or_a_tool_out` / `a_card_of_a_tool_the_policy_took_out_runs_nothing` (`mcp.rs`): 実際に stdio の試験用サーバーを起動し、切ったサーバーは一覧に出ず、呼び出しはサーバーへ届かず (`call` が 0 回)、確認待ちのツールはカードが作られず、切る前のカードのクリックも実行されない。
- `cargo clippy --workspace --all-targets -- -D warnings`: 前から落ちる `subtitle_translate.rs` の `await_holding_lock` 1 件だけ。
- 画面: `tsc -p tsconfig.app.json --noEmit` 0 件。
- `scripts/check-settings-registry.sh`: 全部 OK。`./async-setup.sh settings --toml` と `docs/settings-reference.toml` の差は 0。

## 残したこと・気づいたこと

- **`cargo test -p rag-core --lib` は 1 件落ちる**: `converter_sandbox::tests::a_directory_holding_the_converters_own_program_is_not_covered`。マウントの名前空間を作れないこのホストの環境の問題で、この段の変更とは無関係 (`MountPlan::for_workspace(...).expect("a mount namespace here")`)。
- トークンごとの方針 (§5)・呼び手の要求の `builtin` による絞り込み (§7) は、R6・B3a の範囲。型 `ToolPolicy` と `Offer::policy` がその入口になる (呼び手が狭めた方針を `Offer { policy: &狭めた方針, .. }` で渡せる)。
- `/ai/status` の MCP の欄 (`mcp_host_status`) は、方針で切ったサーバーも設定にあるものとして数える。画面に出すツールの数は変えていない。
- 方針の設定は画面に出していない。変えるときは設定の表 (`AI_TOOL_POLICY`) か保存した設定の行を書き換える。

## dev での確かめ

- コミット `a3db4c96` の `git archive HEAD` を別名の clean-src (`clean-src-b1`) に展開して `fs`・`rag_index_worker`・`rag_parse` を作り直し (2 分 28 秒)、`rag-backend` と `rag-index-worker` を入れ直した。`/api/fs/system/version` が `a3db4c96`・`dirty: false`。スキーマは変えていない。作業ツリーの書きかけ (F3) は入っていない。展開した木は確かめた後に消した。
- 方針の既定 (空) で、`/api/fs/ai/status` の `tools` に yt-dlp の 4 つを含む組み込みツールが出る。
- `backend.env` に一時的に `AI_TOOL_POLICY={"providers":{"builtin:web":false,"builtin:code":false},"tools":{"http_request":true}}` を足して `rag-backend` を再起動すると、`tools` から yt-dlp の 4 つが消え、`http_request` だけが web から残った (`run_code` は dev では元から切れている)。確かめた後、`backend.env` を元に戻して再起動し、方針の行が無いこと・`tools` が元の 28 個に戻ることを確かめた。
- 会話を通した確かめ (モデルが切ったツールを名前で呼ぶ・MCP のサーバーを切る) は、dev の DB に試験の会話を書かないため行っていない。同じ経路は試験が通している。
