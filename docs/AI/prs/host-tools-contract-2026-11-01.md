# 呼び手のツールの取り決め (段 B3a、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/open/ai-router-2026-11-01.md) の B3a (設計は §7 の `HostToolSpec`・確認待ちの流れ・カードの形)。調査は [ai-router-current-state-2026-11-01.md](../research/open/ai-router-current-state-2026-11-01.md)。
前の段は [tool-providers-and-policy-2026-11-01.md](tool-providers-and-policy-2026-11-01.md) (B1)。B1 の `Offer::policy` は、呼び手が `builtin` で狭めた方針を渡す入口として用意したもので、ここでは使っていない (R6 の範囲)。

## 何を変えたか

チャットを呼ぶアプリ (RAG-System のファイル、ほかのアプリのメモなど) は、自分のツールを持つ。ターンはそれを自分では動かさず、呼び手に頼む。その型と、ループの対応を `src/ai_chat/host_tools.rs` に置いた。ファイルのツールを載せ替えるのは B3b で、この段では今のまま。

| 何 | どこ |
| --- | --- |
| 呼び手との取り決め (serde で JSON になる型と trait。この crate の型を使わない) | `host_tools.rs` の `mod contract` |
| `HostToolSpec` (`name`・`description`・`input_schema`・`approval`: `none`/`always`/`after_read`・`reads`・`preview`・`defer`・`display`)、`HostToolCall` (`call_id`・`name`・`arguments`・`phase`: `preview`/`execute`・`operation_ref`)、`HostToolOutcome` (`preview`・`done`・`failed`)、汎用のカード `ApprovalCard` (`title`・`summary`・`preview` (`format`: `diff`/`markdown`/`json`/`text`)・`approval_key`・`kind`) | 同上 |
| trait `HostTools` (`id`・`tools`・`call`)。ターンは 0 個以上を持つ | 同上 |
| ターンが持つ組 `HostToolSet` (作るとき名前を検査)。ターンの `ChatRequest::host_tools` (`#[serde(skip)]`: HTTP の本文からは読まない) | `host_tools.rs`・`mod.rs` |
| 定義を組み込みの後ろに足す (`ToolSet::for_turn_with`)。`ToolDef::defer` で呼び手の `defer` を `tool_search` に渡す | `tool_set.rs`・`schema.rs` |
| 呼び出しの扱い (`AgentLoop::run_host_call`): 確認が要らなければすぐ `execute`、要れば `preview` でカードを作り `pending_operation` として返す。あとは今の `finish_call` → `settle_pending_result` | `agent_step.rs`・`host_tools.rs` |
| 承認されたカードの実行 (`execute_host_operation`、種別 `host_tool`)。`operation_ref` を付けて `execute` を頼む | `operations.rs`・`host_tools.rs` |
| 承認の後の続きのターン (`call_of`・`named_row`)。呼び手のツールの名前と引数で、呼び出しの写しを作る | `followup.rs` |
| ターンの呼び手を (利用者, id) で覚える `HostRegistry` | `context.rs` |
| カードの型 (`ApprovalCard` ほか 8 つ) を ts-rs で `hostTools.generated.ts` に書く試験 | `host_tools.rs`・`apps/frontend-web/src/types/hostTools.generated.ts` |
| `docs/AI_Chat.md` に「呼び手のツール」の節 | `docs/` |

### 確認が要るかどうか

`HostToolSpec::needs_card(has_read, confirm_reads)` の 1 つの関数で決める。

- `approval: always` は毎回、`after_read` は会話が何かを読んだ後 (添付・読むツールの結果・前のターンの読み) だけ、`none` は要らない。
- `reads: true` のツールは、結果を見るモデルの行が読みを確認する行 (別のノードの行。SR-25) のときも、カードにする。
- カードにした後、「承認の要否」は今の `settle_pending_result` が決める (フルアクセス・「常に許可」)。呼び手のカードのために新しい分岐は足していない。
- `reads: true` のツールを呼ぶと、会話は「読んだ」ことになる (`after_read` と、`web_search` の確認 (SC-51) に効く)。

## 判断

- **`ChatRequest::host_tools` は `#[serde(skip)]`。** 呼び手のツールをブラウザの本文から付けさせると、登録された呼び手を誰でも名指せる。ターンを始める側 (B3b のルート、R6 のターン API) がサーバーの中で付ける。
- **名前の検査は `HostToolSet::new` に置き、組を作れないことで「ターンを始めない」を表す。** 組み込みの名前 (`Tool::ALL`)・`mcp__` で始まる名前 (MCP のツールの名前はすべてこれ)・`tool_search`・呼び手どうしの重なり・モデルが呼べない綴り・スキーマが object でないもの・呼び手の id の重なり、を断つ。誤りは文でなくコード (`host_tool_name_taken` など) を `code()` で返す。
- **カードの `kind` は呼び手のもの、登録する操作の `kind` は常に `host_tool`。** 操作の `kind` は実行の振り分けに使うので、呼び手が付けた名前と混ざらないよう、呼び手の `kind` は `card.kind` に入れた。画面の描き方の登録は F4 の範囲。
- **「常に許可」の鍵は `host:<id>:<カードの approval_key>`、無ければ `host:<id>:<ツール名>`。** 呼び手が組み込みのツールの鍵 (たとえば `delete_file`) と同じ綴りを書いても、その「常に許可」で通らない。鍵はカードの `approval_key` に書かれて画面に出るので、画面はそれを覚えればよい。素の `host_tool` は鍵にならない (`mcp_call` と同じ)。
- **カードのクリックは別のリクエストなので、呼び手を覚える。** `run_operation` はターンの外で動き、呼び手のツールを持たない。ターンの頭で `HostRegistry` に (利用者, id) で覚え、承認されたカードは覚えた呼び手に `execute` を頼む。呼び手の id は利用者ごとなので、別の利用者のターンの呼び手は見つからない。再起動で消える (つながりは消えるものとした)。カードは SQLite に残るので、呼び手が戻れば押せる。戻っていなければ「つながっていません」で断り、カードは残る (`restore_pending_operation`)。この覚え方は B4・R6 (呼び手が遠隔のつながりになる) で見直す。
- **フルアクセスでも `preview` を呼ぶ。** `operation_ref` は `preview` の答えなので、フルアクセスや「常に許可」でも、`preview` → `execute` の順に頼む。今の組み込みのカード (提案を作ってから実行する) と同じ順。
- **`preview: false` のツールは、引数を JSON で見せるカードをターンが作り、`execute` を `operation_ref` なしで頼む。**
- **呼び手の答えが形違い (`preview` に `done` など) は、同じ呼び出しがまた通らない失敗** (`Failure::Final`)。10 分 (`HOST_CALL_TIMEOUT`) 答えなければ同じく最終の失敗。設定にはせず定数にした (R6 でターン API の要求の項目にするか決める)。承認後の `execute` の待ちも同じ定数。
- **呼び手の読むツールは、読むツールの並列 (A4) には入れない。** ツールの種類の表 (`ToolClass::Read`) にない名前なので 1 つずつ。呼び手の応答が遅いと並列にしたいところだが、呼び手の側の同時性を知らないので、この段では入れなかった。
- **タスクの子 (`task`) には渡さない。** 子の道 (`dispatch_tool`) は呼び手を知らない。必要になれば B5 で決める。
- **プロンプトの「確認待ち操作を返すツール」の一覧は変えていない。** 「`pending_operation` が返ったらそこで止めてユーザー確認を待ってください」の文が、呼び手のカードにも当たる。
- **`dead_code` は、まだ誰も組を作らない 4 つ (`HostToolSet::new`・`HostToolSpec::new`・`HostToolError`・`callable_name`) にだけ、本番ビルドで許した。** B3b・R6 が使う。clippy の `-D warnings` を通すため。

## 試験

- `cargo test -p fs --lib host_tools`: 新規 11 件。
  - JSON の形 (欠けた欄の既定・`phase`・`status` の 3 通り)・確認が要るかの表 (7 通り)。
  - 名前が 2 つのツールになりうる組は作れない (組み込みの 38 個すべて・`tool_search`・`mcp__`・重なり・綴り・スキーマ・id の重なり)。
  - 呼び手のツールは組み込みの後ろに出て、`defer` の 1 つは定義でなくプロンプトに 1 行だけあり、`tool_search` か名前で読み込める。
  - 試験用の呼び手 (読む 1・確認の要る書く 1・`after_read` 1・`defer` 1・カードを作らせる 1) と、偽の LLM (`recording_model`) で、全部の道を通す: 読む → 書く提案 (`preview`) → カード・ターンが止まる → 承認 (`run_operation`) → `execute` が `operation_ref` 付き → 続きのターンの要求にその呼び出しと結果が入る。
  - フルアクセスは `preview` → `execute` をターンの中で行い (`auto_approved: full_access`)、「常に許可」はカードの鍵でだけ効く (組み込みの鍵・別の呼び手の鍵・素の `host_tool` では効かない)。
  - `after_read` は何も読む前は即実行、読んだ後はカード。引数から作ったカードと `operation_ref` なし。
  - 読みを確認する行では、呼び手の読むツールもカードで、カードは行を名指し、その行にだけ結果が渡る。
  - `preview` の失敗 (やり直せる)・形違いの答え (やり直せない)・答えない (時間切れ、モデルに返して続く)。
  - `execute` の失敗はカードを戻して次のクリックで通る・呼び手がつながっていない・別の利用者のものではない。
  - 型の生成の試験 (`RAG_WRITE_GENERATED=1` で書いた `hostTools.generated.ts` と一致)。
- `cargo test -p fs --lib ai_chat`: 399 件通過。
- `cargo clippy -p fs --all-targets -- -D warnings`: 前から落ちる `subtitle_translate.rs` の `await_holding_lock` 1 件だけ。ワークスペース全体では、R4 が書きかけの `router/src/embeddings.rs` の指摘 (`redundant_closure`) も出る (この段の外)。
- `rag-core` は変えていない。

## 残したこと・気づいたこと

- **`builtin` による組み込みツールの絞り込み**・要求の `tools`・`end_user`・`always_allow` の受け取りは R6 (ターン API)。`Offer::policy` の入口は B1 のまま。
- 画面は、種別 `host_tool` のカードを描かない (F4 が汎用のカードを描く)。呼び手を渡す道がまだ無いので、いまの画面には出ない。
- 呼び手が返す `content` の長さの上限は、組み込みの読むツールの上限 (承認の続きでは 4,000 文字) のまま。長い結果を返す呼び手が現れたら、`result_chars` に種別を足す。
- 呼び手の `display` を `tool_start` の `label` に使う。呼び手のツールの `detail` は、引数の JSON をそのまま出す (組み込みのような専用の短い行は無い)。

## dev での確かめ

- コミット `13bc0d92` の `git archive HEAD` を別名の clean-src (`clean-src-b3a`) に展開し、`fs`・`rag_index_worker`・`rag_parse` を `RAG_BUILD_*` を渡して作り直した (2 分 54 秒)。`rag-backend` と `rag-index-worker` を入れ直し、`/api/fs/system/version` が `13bc0d92`・`dirty: false`。スキーマは変えていない。展開した木は確かめた後に消した。
- `/api/fs/ai/status` の `tools` は前と同じ 28 個。呼び手のツールを渡す道が無いので、この段の挙動は呼び手が空のときと変わらないことの確かめ。無認証 dev の `POST /api/fs/ai/chat` (会話を作らない) にひとこと挨拶を頼み、`thinking`・`draft_token`・`context`・`metadata`・`done` が返って、ターンが前どおり通ることを確かめた。
- 呼び手を実際につないだ確かめは、渡す道ができる B3b (ファイルのツール) 以降。この段の全部の道は試験の呼び手と偽の LLM が通している。
