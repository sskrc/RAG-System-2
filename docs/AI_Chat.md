# AI チャットのツールリファレンス

AI チャットのモデルは、ツールを呼んで結果を読み、また次のツールを呼ぶ往復を、回答を書き終えるまで続けます。この往復 (ループ) は **AI-Router** で動きます。RAG-System は、ターンを AI-Router に頼み、流れを画面へ中継し、会話を保存し、**ファイルのツール 17 個**を AI-Router の頼みで走らせる「呼び手」です。この文書は RAG-System が持つ部分 (ファイルのツールと、確認待ちのカードの流れ、会話の保存、添付) を書きます。

ツールが読み書きできるストレージのファイルは、チャットを使っているユーザーが Web から見られる・書き込めるものと同じ範囲で、権限の確かめ方も Web と共通です (後述「ツールとストレージの境界」)。

ファイルを作る・書き換える・移動する・削除するツールは、呼ばれた時点では何も変えず、変更の内容を確認待ちの操作 (`pending_operation`) として返します。権限モードが `ask` (既定) なら、ターンはそこで止まり、ユーザーが操作カードで「実行」を押すのを待ちます。

AI 機能全体 (RAG インデックス・AI-Router への接続・写真 AI) の概要は [ai-features.md](ai-features.md) を参照してください。

## AI-Router が持つもの

次は AI-Router のリポジトリ ([sskrc/ai-router](https://github.com/sskrc/ai-router)、非公開) の `docs/ai-router.md` に書かれています。RAG-System は持ちません。

- ターンのループ (ツールの並列・ステップの上限・ループの番人・未完了の差し戻し・ツール結果の長さの切り詰め)・プロンプトと、モデルの行・束の選び方・枠
- 組み込みのツール: `web_search`・`http_request`・yt-dlp の 4 つ・`run_code` (コード実行のサンドボックス)・`todo_write`・`ask_user`・`task` (サブエージェント)・`tool_search`・`create_simulation`・音声と動画のツール (`media_transcript`・`video_frames`)・`ffmpeg_convert`・`image_upscale`・`separate_audio`・生成のツール (`generate_image`・`generate_music`・`generate_music_turbo`・`cover_music`)
- 外部 MCP サーバーへの接続 (MCP Host) と、その確認待ちの規則
- チャットの画面の部品 (`@sskrc/chat-ui`、カスタム要素 `<ai-chat>`) と、画面の共通の部品 (`@sskrc/ui-kit`)。このリポジトリは、それぞれの Release (ai-chat と `sskrc/ui-kit`) の tarball で使います ([architecture.md](architecture.md))
- どのツールが使えるかを決めるのは、AI-Router の設定とトークンの方針です。画面の「できること」の案内は、チャットサーバーの `GET /v1/capabilities` から作ります (RAG-System のバックエンドがターンを回している間は、一般の文だけ)

RAG-System が AI-Router に渡す設定と、受ける答えは、次の「AI-Router で動くターン」です。


## AI-Router で動くターン

設計は [ai-router-2026-11-01.md](AI/plan/done/ai-router-2026-11-01.md) の §7、記録は [chat-on-ai-router-2026-11-01.md](AI/prs/chat-on-ai-router-2026-11-01.md)。API は AI-Router のリポジトリの `docs/ai-router.md` の「ターン API」。

```
画面 ──POST /ai/chat──▶ backend (router_turn.rs) ──POST /v1/turns──▶ AI-Router (ハーネス・組み込みツール・MCP)
      ◀── 画面の出来事 ──   中継・会話の保存        ◀── SSE: content / tool_* / host_tool_call / approval_required / turn_end
                            ファイルのツール (FsHost) ── POST /v1/turns/{id}/host-results ─▶
```

- **ターンの前**: `ai_router_url`・`ai_router_token` が無ければ、答えに「AI-Router がつながっていません」を出し (行は書かない)、モデルは `model_id` (AI-Router の行か束。知らない `id` は既定にする)、無ければ設定の既定 (`ai_assignments.chat`、AI-Router のモデルの `id`。落ちていないとき) 、無ければ最初の束か行です (`services::assignments`)。利用者ごとに AI-Router の短いトークン (`end_user` = 利用者の id) を作って使い (作れなければ自分のトークンと `end_user`)、AI-Router の公平な順番・仮置きのファイル・カードは利用者のものになります。添付のうち画像と先に上げた録音は AI-Router の仮置きに置き (`router_files.rs`)、文書・テキスト・カメラの 1 枚はこれまでどおり文にします (カメラの 1 枚の説明は、画像を読める AI-Router の行が作る)。
- **前のやり取り**: AI-Router は会話を持たないので、各ターンの `turn_end` の `transcript_append` (ユーザーのメッセージ・モデルの呼び出しと思考の署名・ツールの結果・答え) を、そのターンのアシスタントの行の `transcript` に保存し、次のターンの `messages` にそのまま足して送ります (`AiChatStore::transcript_for_prompt`)。承認の続きのターンは同じ行の記録に足します。記録の無い行 (流れを失ったターン) は、行の本文から作ります。
- **中継** (`router_screen.rs`): 画面が読む出来事は変えていません。AI-Router の `content` は `draft_token` (段あり) か `token`、`tool_end` と続くカード (`approval_required`・`ask_user`) は `pending_operation` つきの `tool_result`/`tool_error` にします。`session`・`metadata`・`done` は backend が作ります。会話の行は `turn_started` の行 (答える行) が分かってから開きます。
- **ファイルのツール**: `host_tool_call` が来たら、`FsHost` で実行して `/host-results` に返します (同時に来たものは並べて走らせる)。引数・権限・読んでから編集の規則・カードは `FsHost` のままです。
- **カード**: 変えるツールは、`phase: preview` の答え (カードと `operation_ref`) から AI-Router が `approval_required` を出します。画面には、これまでと同じ操作 (カードの `fields`) を、AI-Router のカードの id と鍵で見せます。クリックは `POST /ai/operations/execute`: ファイルのカードはここで実行し (結果は今までどおりカードに出る。失敗ならカードは戻る)、実行の結果を `operation_ref` で覚えます。AI-Router 自身のツールのカード (Web 検索・MCP・委任) はここでは実行せず「承認した」とだけ答えます。続きのターン (`operation_followup`) で、backend は決定 (`approved`・`rejected`・`answered`・`skipped`) を `POST /v1/turns/{id}/decisions` に送ります。承認なら AI-Router が `phase: execute` を頼み、覚えておいた結果を返します (ファイルを 2 回変えない)。質問 (`ask_user`) は、保存先の `pick` を backend が確かめてから送ります。カードは `ai_chat_pending_operations` に残り、backend を再起動しても押せます。
- **停止・つなぎ直し**: 停止は AI-Router の `/stop` に送り、そこまでの答えを行に残して `stopped` にします。画面の再接続は、これまでどおり backend が出来事を覚えていて、`GET /ai/chat/sessions/{id}/stream` で最初から流します。backend と AI-Router の間が切れたときは、最後に読んだ番号の次から `GET /v1/turns/{id}/stream?after=` でつなぎ直します (5 回まで)。backend を再起動するとターンは失われます (行は起動のとき `stopped` になる)。
- **ファイルの id**: 会話のファイル (`ai-chat-attachments`) は自分の id を持ち続けます。AI-Router に渡したファイルと、AI-Router が作って取り込んだファイル (`files` の出来事) は、AI-Router の id を `router_file` 列に覚えます。モデルには AI-Router の id が `chat:<id>` で伝わり、AI-Router のツールにも `FsHost` のツールにも同じ名前で渡せます (`FsHost` は、AI-Router の id でも自分の id でも引く。同じ中身を 2 つの会話に付けて同じ id になっても、会話ごとに自分のファイルを引く)。
- **モデルの一覧**: `/ai/status` の `models.chat.available` は、AI-Router の `GET /v1/capabilities` の LLM の行と束です (落ちているものは出ない)。`/ai/status` は、ツールの名前を返しません (チャットの取り決め `ai_host_contract::chat_api` の形です)。画面の「できること」の案内は、チャットサーバーの `GET /v1/capabilities` から作るもので、RAG-System のバックエンドがターンを回している間は、一般の文だけを出します。
- **アプリの規則**: 誰か・ファイル引数の決まり・ファイルのツールの案内の文は、要求の `app_prompt` (規則の枠、利用者の指示より上) で送ります。`instructions` には利用者の好みだけを入れます。
- **未完了の差し戻し**: `FsHost` のツールは `target_args` (変える場所を指す引数)・`family` (編集のツールは互いに代わる) を持ち、AI-Router のハーネスは失敗したまま同じ場所で成功していない呼びがあるうちは、ターンが答えで終わるのを一度だけ差し戻します。

渡す設定:

| RAG-System の設定 | AI-Router へ |
| --- | --- |
| `ai_tool_policy` | 提供元の on/off を `builtin` (トークンの方針の内側で狭める) にします。ツール単位の off は渡せないので、トークンの方針 (`tools`) に書きます |
| `ai_chat_full_access_enabled` | 許可した上で、画面が `full` を求めたときだけ `approval_mode: full` |
| `ai_chat_max_turns`・`ai_chat_max_turns_per_user` | これまでどおり backend が、ターンを頼む前に守ります (`429 chat_busy`) |
| `ai_chat_max_parallel_reads`・`..._subagents`・ステップ数・`http_request`・yt-dlp・`run_code` の入れ物・外部 MCP | AI-Router の TOML (`[harness]`・`[turns]`)。RAG-System の設定はチャットに効きません (段 C5 で画面から消す) |
| 利用者ごとのターンの上限 (`ai_chat_max_turns_per_user`) | RAG-System が頼む前に守ります。AI-Router の公平な順番は同じ利用者 (`end_user`) の中で 1 つの枠として回すので、上限の分の同時ターンは、AI-Router の中で他の利用者と公平に順番を待ちます |


### 利用者ごとの指示

利用者はチャットの会話の一覧の下の「AI への指示」(歯車) から、全部の会話で AI に伝えておきたいこと (口調・答えの形・前提) を 4,000 字まで書けます。サーバーの表 `ai_chat_user_preferences` に置くので、どの端末から使っても同じです (`GET`/`PUT /api/fs/ai/chat/preferences`、本人の行だけを読み書きする)。
AI-Router へは、要求の `instructions` に利用者の好みだけを入れて送ります。システムプロンプトのどこに入れるか (規則・ツールの規則・確認待ち・セキュリティの指示より下) と、サブエージェントには渡さないことは、AI-Router が決めます。確認待ちにするかは `ApprovalPolicy` が決めるので、指示に「確認しないで書いて」と書いても、確認待ちは外れません。
管理者は設定「AI チャット › 利用者ごとの指示を使う」(`FS_AI_CHAT_CUSTOM_INSTRUCTIONS_ENABLED`、既定 true) で機能ごと切れます。切ると、誰の指示もターンに入らず、設定の欄も消えます。



## 共通仕様

ファイルのツールの実行結果は、概ね次の形で呼び手 (`FsHost`) から AI-Router に戻ります (型は AI-Router の `ai-host-contract` の `ToolResult` と `ToolError`)。

```json
{
  "tool_call_id": "call_1",
  "tool": "tool_name",
  "status": "ok",
  "content": "LLM が読むための結果本文",
  "sources": []
}
```

失敗時:

```json
{
  "tool_call_id": "call_1",
  "tool": "tool_name",
  "status": "error",
  "error": "失敗内容",
  "retryable": true,
  "hint": "再試行のヒント",
  "sources": []
}
```

`retryable` は失敗の型 (`ToolError` の `Failure`) で決まります。権限が無い・スイッチが切られている・テキストでないファイル・件数や大きさの上限など、同じ呼び出しがまた失敗するものは `false` です (前は文言の印で決めていました)。

同じ引数の失敗の繰り返しの打ち切り・最終回答の差し戻し・ステップの上限・ツール結果の長さの切り詰めは、AI-Router のループの決まりです (AI-Router の `docs/ai-router.md`)。ファイルのツールの側では、`target_args` (変える場所を指す引数) と `family` (編集のツールは互いに代わる) を持ち、AI-Router がそれで「失敗したまま、後で成功していない操作」を数えます。

## ツール一覧

RAG-System の呼び手 (`FsHost`、`apps/backend-rs/src/ai_chat/fs_host.rs`) が持つツールは次の 17 個です。モデルには、ターンの要求のたびに、`ai_tool_policy` と各ツールのスイッチを通ったものだけが渡ります。

| ツール | 分類 | 提供元 | 主な用途 |
| --- | --- | --- | --- |
| `search_rag` | RAG検索 | `builtin:files` | Qdrant のベクトル検索で関連チャンクやファイル候補を探す |
| `search_files` | 一般ファイル検索 | `builtin:files` | ファイル名/パス/ワイルドカードで仮想ファイルを探す |
| `list_files` | 一般ファイル操作 | `builtin:files` | 仮想ディレクトリの中身を一覧する |
| `list_chat_files` | 会話のファイル | `builtin:files` | この会話の添付と、ツールが会話に作ったファイルを一覧する |
| `read_file` | 一般ファイル操作 | `builtin:files` | 仮想ファイル本文を読む (音声/動画は概要を返す) |
| `open_original_file` | 一般ファイル操作 | `builtin:files` | 画像をモデルに直接見せる。音声/動画は長さ・チャプター・文字起こしの有無の概要を返す |
| `inspect_file` | 一般ファイル操作 | `builtin:files` | ファイル/ディレクトリのメタデータを見る |
| `grep_files` | 一般ファイル検索 | `builtin:files` | 本文を正規表現で検索する (grep 相当)。結果の行番号は `read_file` / `edit_file_lines` にそのまま渡せる |
| `present_files` | UI表示 | `builtin:files` | ユーザーに提示すべきファイルだけをチャットカードとして表示する |
| `edit_file_replace` | ファイル編集 | `builtin:files` | SEARCH/REPLACE または search/replace で部分置換する |
| `edit_file_lines` | ファイル編集 | `builtin:files` | 指定行範囲を置換する |
| `write_file` | ファイル編集 | `builtin:files` | テキストファイルを新規作成、または全体上書きする |
| `move_file` | ファイル操作 | `builtin:files` | ファイル/ディレクトリを移動またはリネームする |
| `delete_file` | ファイル操作 | `builtin:files` | ファイル/ディレクトリを削除する |
| `create_directory` | ファイル操作 | `builtin:files` | フォルダを作成する (途中のフォルダもまとめて作る) |
| `save_chat_files` | 会話のファイル | `builtin:files` | `output=chat` で作って会話に置いたファイルを、フォルダに保存する (定義を後から読むツール) |
| `photo_search` | 統合写真検索 | `builtin:photos` (`photo_explorer_enabled` のときだけ) | 画像の内容、カメラ、登録人物/顔、場所、撮影日を組み合わせて写真を探す |

`list_chat_files` の使い方の行・`photo_search` の使い方の行など、モデルへの案内の文は `fs_host.rs` の `FileToolFacts::guide` にあり、そのツールを渡しているときだけプロンプトに入ります。

AI-Router 自身のツール (Web 検索・コード実行・MCP・サブエージェント・ffmpeg による変換・音の分離・高解像度化・生成・音声と動画を読むツールほか) は、AI-Router のリポジトリに書かれています。RAG-System が決めるのは、`ai_tool_policy` で出す・出さないを狭めることと、チャットの上限 (`AI_CHAT_MAX_TURNS`) だけです。

### ツールの提供元と方針

ツールの行は、どの機能の束かを表す提供元を 1 つ持ちます。ファイルのツールは `builtin:files`、`photo_search` は `builtin:photos` です。AI-Router のツールの提供元 (`builtin:media`・`builtin:web`・`builtin:generate`・`builtin:code`・`builtin:agent`・外部 MCP の `mcp:<サーバー名>`) は、AI-Router が決めます。

方針は設定 `ai_tool_policy` (env `AI_TOOL_POLICY`、JSON。設定画面には出さない) に書きます。

```json
{"providers": {"builtin:web": false, "mcp:mail": false},
 "tools": {"http_request": true, "mcp__mail__list": true}}
```

- `providers` は提供元ごとの on/off、`tools` はツールごとの on/off です。ツールの名前は、組み込みはその名前、MCP は `mcp__<サーバー>__<ツール>` (モデルに見える名前) です。
- ツール自身の指定が提供元の指定に勝ちます。書かないものは on です。既定は空 (全部 on)。
- 方針は出すツールを減らすだけです。AI-Router のスイッチ (`code_sandbox`・`yt_dlp`・`http_request`・SearXNG・MCP の `allowTools`・`denyTools` など) はそのまま残り、どちらかが off のツールは、方針が on でも出ません。
- ファイルのツールについては、同じ判定が 3 か所で使われます (`FileTool::refusal`)。ターンに出すツール (定義とプロンプト)、モデルが名前で呼んだときの実行、確認待ちのカードを押したときの実行です。切ったツールを名前で呼ぶと「<ツール> は方針で使えません」と断り (同じ呼び出しはもう通らない失敗)、切る前に作ったカードを押しても何も実行しません。
- RAG-System は AI-Router のターンを頼むとき、提供元の on/off を `builtin` (トークンの方針の内側で狭める) にして渡します。ツール単位の off は渡せないので、AI-Router のツールをツール単位で切るには、トークンの方針 (`tools`) に書きます。
- 提供元の名前に誤りがあると (`builtin:` の綴り違いなど) 保存を断ります (`invalid_settings`)。ツールの名前は、将来のツールもあるので、知らない名前も受けます。


### 呼び手のツール

チャットを呼ぶアプリは、組み込みのツールのほかに、自分のツールをターンに渡せます (ai-router-2026-11-01.md B3a。取り決めの型は AI-Router の `ai-host-contract` の `HostToolSpec` ほか)。ファイルのツール (`search_rag`・`read_file`・`edit_file_*`・`write_file`・`move_file`・`delete_file`・`create_directory`・`photo_search`・`save_chat_files`・`present_files` など 17 個) も、この形で渡しています (B3b、サーバー自身の呼び手 `FsHost`、`apps/backend-rs/src/ai_chat/fs_host.rs`。下の「ファイルのツールは `FsHost`」)。アプリが渡す道は、AI-Router のターン API の `tools` です (RAG-System も `FsHost` をこの道で渡します)。画面や RAG-System の API からは、アプリのツールは渡せません。

- ツール 1 つは `HostToolSpec`: `name`・`description`・`input_schema` に、`approval` (`none`・`always`・`after_read`)・`reads` (呼ぶと「読んだ」ことになるか)・`preview` (確認待ちのカードの中身を呼び手が作るか)・`defer` (定義を `tool_search` で後から読むか)・`display` (画面での名前) を持ちます。
- 名前が組み込みのツール・MCP のツール (`mcp__…`)・`tool_search` とぶつかる、呼び手の間で重なる、モデルが呼べない綴り (`[A-Za-z0-9_-]` で 64 文字まで) の場合、`HostToolSet::new` が断り、ターンは始まりません (`host_tool_name_taken`・`host_tool_duplicate`・`host_tool_invalid_name`・`host_tool_invalid_schema`・`host_duplicate`)。
- ターンは呼び手に `HostToolCall` (`call_id`・`name`・`arguments`・`phase`・`operation_ref`) を送り、`HostToolOutcome` (`preview`・`done`・`failed`) を受けます。確認が要るかは `approval` と `reads` で決まります。`always` は毎回、`after_read` は会話が何かを読んだ後 (添付・読むツールの結果) だけ、`reads` のツールは、結果を見るモデルの行が読みを確認する行 (別のノード) のときです。
- 確認が要るとき: `preview` のツールには `phase: preview` で呼び、カード (`ApprovalCard`: `title`・`summary`・`preview` (`format`: `diff`・`markdown`・`json`・`text`)・`approval_key`・`kind`) と `operation_ref` を受けて、ほかの確認待ちと同じ表に登録し、ターンを止めます。`preview` でないツールは、引数から作ったカードで、`operation_ref` なしです。押す (承認する) と `phase: execute` で、`operation_ref` を付けて呼びます。フルアクセスと「常に許可」の判定は、ほかのカードと同じ `settle_pending_result` の 1 か所です。
- 確認が要らないときは、すぐ `phase: execute` で呼びます。呼び手が 10 分以内に答えなければ、モデルに「答えませんでした」と返して続けます。
- 「常に許可」の鍵は `host:<呼び手の id>:<カードの approval_key>` です (カードに書かれている。`approval_key` が無ければツールの名前)。呼び手が組み込みのツールの鍵と同じ綴りを書いても、通りません。
- カードのクリックは、ターンとは別のリクエストです。ターンが始まるとき、そのターンの呼び手を (利用者, 呼び手の id) で覚え、カードを承認すると、その呼び手に `execute` を頼みます。再起動すると呼び手のつながりは消えるので、再起動の前に作ったカードは「つながっていません」で断り、カードは残ります。
- 型 (`ApprovalCard` ほか) は `hostTools.generated.ts` (`@sskrc/chat-types`。ai-chat のリポジトリの `ai-host-contract` の試験が書き出す) にあります。
- 画面は、カードを次のように描きます (ai-router-2026-11-01.md F4、`@sskrc/chat-ui` の `ApprovalCard.tsx`)。見出し (「実行確認が必要です」) と「実行」「常に許可」「却下」のボタンはチャットのもので、どのカードも同じです。その間の本文は、`ChatHost.cardKinds` (種類 → 描く部品) に登録された描き方で描きます。引く名前は、アプリのカード (`host_tool`) ではそのアプリが付けた `ApprovalCard::kind`、サーバー自身の確認待ち (編集・移動・MCP など) ではその操作の `kind` です。登録の無い種類は、汎用の描き方で `title`・`summary`・`preview` を描きます。`preview` は `format` で描き分け、`diff` は差分 (+/− の行数つき)、`markdown` は返事と同じ Markdown (画像は、チャットが読み込んでよい所のものだけ)、`json` は送る引数、`text` はそのままの文字です。長い中身は 8 行か 800 文字から先を畳みます。`json` は、キーの名前に `secret`・`token`・`password`・`api_key`・`authorization`・`cookie`・`session`・`credential` などを含む値を `[伏せ字: N 文字]` に伏せます (MCP のカードと同じ決まり)。RAG-System は、自分の操作の種類 (ファイルのツール・MCP・生成など) を `components/RagSystemChat/ragCardKinds.ts` で登録しています。
- 呼び手の答えには、ほかに次の欄があります。`done` の `sources` (答えの根拠として画面に並べるもの)・`images` (モデルに見せる画像、base64)・`data` (結果のほかの欄。画面のイベントにそのまま出る)、`failed` の `message_without_content` (読みを確認する行へは、ファイルの中身を引いた文)、カードの `fields` (呼び手が自分の描き方を登録した `kind` の、描くための欄)。`preview` への `done` は「承認するものが無い」(フォルダが既にある、など) で、カードは作りません。
- AI-Router の `task` の子には、サーバー自身の呼び手 (ファイル) のツールだけを渡し、アプリが渡したツールは渡しません。


#### ファイルのツールは `FsHost`

ファイルのツールは、組み込みのツールの表 (`ToolSpec`) の行ではなく、サーバー自身の呼び手 `FsHost` (`fs_host.rs`) のツールです。ターンは、アプリのツールと同じに扱います (定義を出し、`HostTools::call` で頼み、変えるツールは `preview` → `execute`)。中身は組み込みだったときのままで、引数・ACL の確かめ方・ファイルを uuid と SHA-256 で固定するカード・読んでから編集の規則・カードの差分・結果は変わりません。

- `FsHost` は `in_process` の呼び手です。呼び出しに時間の上限は付けず、カードは画面が知っている `kind` (`edit_file_replace`・`move_file` など) と欄 (`ApprovalCard::fields` にそのカードを丸ごと) で出し、「常に許可」の鍵はその `kind` のままです (`host:<id>:…` にはしません)。カードを押したときは、ターンを持たない `FsHost` を作って実行します (再起動の後でも押せます)。
- `operation_ref` は、カードを作ったときに固定した欄 (`operation_id`・`kind`・`target`・`expected_sha256`・`expected_absent`・`create_plan`) の JSON です。引数は押したときにカードから戻ります。画面に出すカードには `operation_ref` を載せません。
- カードに載るのは、それまでと同じ `kind`・`arguments`・`target`・`preview` に、押したときに誰が実行するかを表す `host_call` (`host`・`tool`・`call_id`) を足したものです。
- 読むツールは、読みを確認する行ではループが `read_tool` のカードで止めます (鍵は行ごと)。続けて読むツールは同時に走ります。
- 変えるツール (`edit_file_*`・`write_file`・`move_file`・`delete_file`・`create_directory`・`save_chat_files`) は `approval: always`・`preview: true`、読むツールは `approval: none`・`reads: true`、`save_chat_files` だけが `defer: true` です。ツールの行 (種類・提供元・スイッチ・案内の文・実行中の 1 行) は `fs_host.rs` の `FileTool::spec` に置き、`spec_of` が表の行と同じに引きます。


## RAG 検索ツール

### `search_rag`

RAG/Qdrant のベクトル検索を行います。ファイル名で探す一般ファイル検索 (`search_files`) とは別のツールです。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `query` | 条件付き | 検索語 |
| `queries` | 条件付き | 複数の検索語。`query` か `queries` のどちらかが必要。重複を除いて先頭の 8 件だけを検索し、残りは結果の注記で知らせる (security-review-2026-10-06.md SR-75) |
| `query_match` | No | `queries` の結び方。`any` (OR、既定) または `all` (AND) |
| `top_k` | No | 返す候補数。既定値 `3`、最大 `10` |

できること:

- Qdrant に登録された文書チャンクをベクトル検索する (検索語はそのまま。人物名や顔の鍵を検索語に足すことはしない。写真の人物で絞るのは `search_photos`)
- 検索結果の `sources[].path` を `read_file`、`open_original_file` に渡せる (AI-Router のツールにも渡せる)
- 検索結果、ファイル候補、統計情報を `raw` に入れる (モデルには送らない)

主な戻り値:

- `content`: LLM が読む検索コンテキスト。確認を勧める候補があれば、上位 3 件とその理由を先頭に書く
- `sources`: RAG 検索で見つかった根拠 (チャンクやファイル)
- `raw.files`: 関連ファイル候補
- `raw.stats`: 検索統計
- `raw.review_targets`: 確認を勧める候補ファイル

## 一般ファイルのツール

一般ファイルのツールが対象の指定に使えるのは、ストレージ抽象化上の絶対 path だけです。

- `/path/to/file.txt`

path の解決と権限の確認は、backend の中で Web の API と同じ関数が行います (後述「ツールとストレージの境界」)。

UUID、inode、`file_uuid`、`source_uuid`、`job_id`、確認待ちの `operation_id` は内部実装用です。モデルに渡すツール結果・`workflow_state`・確認なしで実行した操作の結果では、これらのキー (と、ジョブの状態確認の URL、RAG のチャンクの `source_key`) をキーの名前で落とします (`prompt.rs` の `is_internal_id_key`)。画面はツールのイベントから同じ値を受け取ります。ツールの引数としても受け付けません。例外はチャットに添付した音声・動画を指す `attachment:<id>` だけです。path が分からないときは、`search_files` か `list_files` で path を確かめてから次のツールを呼びます。

検索・一覧・読み取りで触れただけのファイルは、チャットの末尾に自動では表示しません。ユーザーが次に開くべき成果物や候補は、積極的に `present_files` で明示します。

### `search_files`

ファイル名・パスで検索します。RAG 検索とは別に、ファイルシステム上の名前やパスを直接探します。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `query` | Yes | ファイル名、パス、またはワイルドカード |
| `max_results` | No | 最大件数。既定値 `12`、最大 `25` |
| `max_scan_dirs` | No | 走査するディレクトリ数の上限。既定値 `500`、最大 `5000` |
| `max_depth` | No | ルートから辿る深さの上限。既定値 `8`、最大 `64` |
| `exact_name` | No | `true` のとき、名前か path の全体が `query` と一致するものだけを返す (大文字小文字は区別しない)。既定値 `false` |
| `include_dirs` | No | `false` のとき、ディレクトリを結果に含めない。既定値 `true` |

できること:

- ファイル名の部分一致検索
- 仮想パスの部分一致検索
- `*`、`?`、`[]` を使ったワイルドカード検索
- ディレクトリも検索対象に含める

制限:

- 走査はルートからの幅優先で、`max_depth` より深いディレクトリは辿らない
- `max_results` 件そろうか、`max_scan_dirs` 個のディレクトリを見た時点で走査を止める。辿っていないディレクトリが残っていれば、結果に「走査上限に達したため結果は一部です」と書く

### `list_files`

仮想ディレクトリの中身を一覧します。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `target` | No | `/` から始まるストレージ抽象化 path。省略時 `/` |
| `max_entries` | No | 最大表示件数。既定値 `80`、最大 `200` |

できること:

- ディレクトリ配下のファイル/ディレクトリ一覧を返す
- ファイルを指定した場合、その親ディレクトリを一覧する
- 各項目の path、サイズ、種別を返す

### `read_file`

テキスト中心の仮想ファイル本文を読みます。画像の確認は `open_original_file`、音声/動画の中身は `media_transcript` / `video_frames` を使います。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `target` | Yes | `/` から始まるストレージ抽象化 path |
| `query` | No | 関連箇所抽出に使う検索語 |
| `start_line` | No | 1-based の開始行。指定すると範囲を行番号付き (`番号| 内容`) で返す。別名 `offset` |
| `end_line` | No | 終了行 (inclusive)。`limit` (行数) でも指定できる |
| `line_numbers` | No | 範囲指定なしでも行番号を付ける |
| `max_chars` | No | 最大文字数。既定値 `16000` (LLM に返すときは上の 24,000 文字でも切る)。範囲読みで超えた場合は「続きは start_line=N」と打ち切り位置を返す |

できること:

- テキストファイルの本文を、ストレージ上の実体から読む
- 行範囲を行番号付きで読む。行頭の `番号|` は表示用でファイルの内容ではない (system prompt でモデルにも伝えている)。`grep_files` の `path:行番号` をそのまま `start_line` に使える
- 音声/動画はバイト列を読まず、`open_original_file` と同じ概要 (長さ・チャプター・文字起こしの有無・フレームキャプション) と、`media_transcript` / `video_frames` への案内を返す
- 対象がディレクトリならエラーを返す (`list_files` を使う)
- PDF・Office・OpenDocument・RTF は、本文を取り出して返す。RAG のインデックスと同じ取り出し (`common/document_text.rs`、変換器の別の uid) で、チャットの添付 (`chat:<id>`) と、ストレージの文書 (`read_file`・`open_original_file`) に効く。取り出せなければ、バイト列は返さずにエラー (繰り返さない種類) を返す。読める大きさの上限 (`AI_READ_TOOL_MAX_FILE_BYTES`、既定 16 MiB) を超える文書も、切らずに断る
- そのほかの非テキスト形式は、バイト列を UTF-8 として読める範囲で返す

制限:

- 読み取りバイト数の上限は `AI_READ_TOOL_MAX_FILE_BYTES`、既定値 16 MiB。超えた部分は読まない
- 本文を展開できるのは、`apps/backend-rs/src/ai_chat/util.rs` の `is_text_extension` が挙げるテキストの拡張子 (と `.log` / `.json`)
- `target` は path の完全一致で解決する (名前から候補を探すことはしない)

### `open_original_file`

画像と音声/動画を、モデルが確認できる形で開きます。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `target` | Yes | `/` から始まるストレージ抽象化 path |
| `query` | No | 確認したい観点や検索語 |
| `max_chars` | No | 最大文字数。既定値 `16000` |

できること:

- 画像は、チャットモデルが画像入力対応なら、縮小したコピーを base64 でツール結果のメッセージに直接添付し、モデル自身が確認できる (RAG 検索でヒットした画像がユーザーの探しているものかの確認などに使える)
- モデルに渡すのは、保存されたバイト列ではなく、変換器 (ImageMagick、HEIC は heif-thumbnailer。`common/converter.rs` の別の uid・ネットワーク無し) が読んで作り直したコピー: 1 枚目のフレームだけ、向きを正し、長辺 1536 px まで、メタデータ無しの JPEG (HEIC は PNG)。モデルのサーバー (Ollama の画像の読み込み) が読むのは、こちらのエンコーダが書いたものだけになる (security-review-2026-10-07.md SC-25)。チャットの添付画像のキャプションも同じコピーから作る。座標や大きさは元の画像のものではないので、モデルには比率で言うように伝える
- チャットモデルが画像非対応の場合は、ビジョンモデルによるキャプションと OCR のテキストにフォールバックする。説明に使う行は、インデックスのキャプションに割り当てた行、次にほかの行の順に、画像を受ける最初の行。ただし `task` の委任先と同じ規則で、会話の行と別の外部の API の行は使わない (security-review-2026-10-07.md SC-54)。画像と、モデルが問いに入れた文が送られるためです。そういう行しか無ければ、説明は失敗にする
- 音声/動画は概要を返す: 長さ・解像度・コーデック、チャプター、保存済み文字起こしの有無 (区間数・字数・冒頭)、インデックスのフレームキャプション (時刻付き、最大 12 件)、`media_transcript` / `video_frames` への案内。中身そのものはこの 2 つで読む
- 対象がディレクトリならエラーを返す
- 会話の文書の添付 (`chat:<id>`、PDF / Office / OpenDocument / RTF) は本文を取り出して返す。取り出せなければエラー (壊れている、または文字のない文書) を返し、バイト列は返さない
- ストレージの PDF / Office / OpenDocument / RTF も、同じ本文の取り出しで返す。文書でないそのほかの形式は、バイト列を UTF-8 として読める範囲で返す

画像の直接添付の制御:

- `AI_CHAT_DIRECT_IMAGE_INPUT=0` で無効化(常にキャプション方式になる。`video_frames` のフレームも同じ)
- `AI_CHAT_DIRECT_IMAGE_MAX_BYTES` で直接添付する最大バイト数を指定(既定 20MB。縮小したコピーがこれを超えたらキャプション方式にフォールバック。元の画像が 64MB とこの値の大きい方を超えたらエラーにする)
- 直接添付した base64 画像は SSE イベントやフロントエンドには送られず、LLM へのツール結果のメッセージにだけ含まれる

### `inspect_file`

ファイルまたはディレクトリのメタデータを確認します。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `target` | Yes | `/` から始まるストレージ抽象化 path |

できること:

- 仮想パス、名前、種類、サイズ、更新日時、所有者とグループ (ユーザー名・グループ名。名前が引けないときだけ番号) を返す
- 本文を読まずに対象の存在確認や変換対象確認ができる

### `grep_files`

ファイル本文を正規表現で検索します (grep 相当)。`search_rag` (意味検索) と `search_files` (名前検索) の間を埋めるもので、識別子・設定キー・固定の文言など字句が分かっているとき、またはインデックス未完のファイルを探すときに使います。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `pattern` | Yes | 正規表現 (Rust regex)。無効な正規表現は文字列として検索し、結果にその旨を書く |
| `path` | No | 検索起点 (ディレクトリまたはファイル)。省略時 `/` |
| `glob` | No | ファイル名のワイルドカード (例: `*.md`) |
| `case_sensitive` | No | 既定 `false` |
| `max_results` | No | 一致行の上限。既定 `50`、最大 `200` |
| `max_files` | No | 走査ファイル数の上限。既定 `1500`、最大 `5000` |
| `max_depth` | No | 既定 `16` |
| `context_lines` | No | 一致行の前後に付ける行数 (0〜3) |

結果は `path:行番号: 行` (文脈行は `path-行番号- 行`) で返り、走査したディレクトリ / ファイル数と打ち切りの有無を先頭に書きます。

制限:

- 走査は `search_files` と同じ BFS で、`check_visible` を通った項目だけを見る
- 対象はテキスト拡張子 (`is_text_extension`) と `Dockerfile` / `Makefile` 等の拡張子なし定番、サイズは `AI_EDIT_TOOL_MAX_FILE_BYTES` (既定 2MB) まで
- 1 回の走査は `AI_GREP_TOOL_TIME_BUDGET_MS` (既定 8000) で打ち切り、「一部の結果」として返す
- 実装は `apps/backend-rs/src/ai_chat/grep_tool.rs`

### `present_files`

ユーザーにチャット上でファイルカードとして提示すべきファイルだけを明示します。
探索中に見ただけのファイルには使わず、ユーザーが開くべき成果物・候補・確認対象にだけ使います。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `path` | 条件付き | 1件の絶対 path |
| `paths` | 条件付き | 複数の絶対 path |
| `note` | No | 表示カードに添える短い説明 |

`path` または `paths` のどちらかが必要です。UUID、inode、job_id は受け付けません。

## ファイル編集・破壊的操作のツール

これらのツールも、一般ファイルのツールと同じく仮想ファイルシステム上の path で対象を指し、Web の操作と同じ関数で書き込みます。

呼び出された時点では実行せず、`pending_operation` と差分/操作のプレビューを返します。権限モードが `ask` なら、フロントエンドの操作カードの「実行」が `/api/fs/ai/operations/execute` を呼んだ時点で実行されます。

### 確認の 2 段 (ask / full) と「常に許可」

入力欄のチップで権限モードを切り替えます (`ChatRequest.permission_mode`。判定は AI-Router のハーネス (`approval.rs`) と RAG-System の `ApprovalPolicy`)。

| モード | 破壊的なツールの振る舞い |
| --- | --- |
| `ask` (既定・「許可を求める」) | `pending_operation` を返してターンを終える。ユーザーが操作カードの「実行」を押すと `/api/fs/ai/operations/execute` が走り、フロントが「続けてください」で次のターンを開く |
| `full` (「フルアクセス」) | 同じ操作を**その場で** `execute_pending_operation` に通し、`operation_result` と `auto_approved="full_access"` を付けたツール結果をモデルに返してループを続ける。1 ターンで複数の編集・削除が完結する |

`ask` の操作カードには「常に許可」もあります。押した操作種別 (`kind`) はそのブラウザのタブを開いている間 `auto_approve_kinds` としてリクエストに載り、サーバーは同じ即実行経路 (`auto_approved="always"`) で処理します。タブの `sessionStorage` に利用者ごとに置くので、接続が切れてページを読み直しても残り、タブを閉じると消えます (chat-ui-feedback-2026-10-29.md U3a。前はページのメモリだけで、読み直すと同じ種別をまた聞かれました)。
カードが `approval_key` を持つときは、`kind` ではなくそれを覚えます。MCP のカードは `mcp_call:<サーバー>/<ツール>` を持ち、1 つのツールを許しても、ほかのツールやほかのサーバーのツールは確認待ちのままです。`approval_key` の無い `mcp_call` は、`auto_approve_kinds` に `mcp_call` があっても即実行しません。

どちらの経路も `execute_pending_operation` を通るので、後述の SHA-256 照合・read 強制・編集/削除前バックアップは、操作カードから実行したときと同じように行われます。省かれるのはユーザーのクリックだけです。

カードの「実行」の結果 (成功・失敗) と却下は、サーバーが会話の記録のカードにも書きます (`persistence.rs` の `record_card_outcome`。成功はジョブ・保存したファイル・結果を入れて `pending_operation` を外し、失敗は確認待ちに戻すので残します)。前は押した画面の状態にだけ入り、開き直すとカードが確認待ちに戻って、押すと 409 でした (chat-ui-feedback-2026-10-29.md U3b)。

カードに答えた後の次のターンで、フロントが送るのは `operation_followup` (`operation_id` と `approved` / `rejected` / `error`) だけです (security-review-2026-10-07.md SC-56)。モデルへ伝える文はサーバーが組みます (AI-Router のハーネスの `followup.rs`)。`/api/fs/ai/operations/execute` が実行の結果を `operation_id` で 1 時間覚えておき、却下ならまだ登録されているカードを取り出します。`system` の役で保存するのは、承認・却下・失敗ごとの固定の文だけです。カードの種別・概要・対象と結果 (読み取り・検索・委任は 16,000 文字、ほかは 4,000 文字、失敗は 700 文字まで) は、ツールの結果として渡します。カードの道具を呼んだ assistant のメッセージと、その結果の tool のメッセージの組を、そのターンの user のメッセージの前に合成します (security-review-2026-10-10.md SD-70。前は user のメッセージの先頭に文字でつないでいて、結果が `ユーザー依頼:` と書けば利用者の依頼と見分けが付きませんでした)。user のメッセージには利用者が送った文だけが残り、結果は以後のターンの履歴には戻りません。前はフロントが組んだ文を `system_followup` で送り、読んだファイルや外部の返した文が、以後の毎ターン `system` の権威で入っていました。

管理者は設定「AI チャット › チャットの『フルアクセス』を許可」(`FS_AI_CHAT_FULL_ACCESS_ENABLED`、既定 true) で `full` を無効化できます。無効のときはリクエストの `full` を `ask` として扱い、UI のチップは無効表示になります。

#### 読み取りの確認 (モデルの行ごと)

AI-Router の LLM の行は `confirm_reads` を持てます (security-review-2026-10-06.md SR-25。AI-Router の管理画面の行の「読み取りの確認」)。有効な行でチャットすると、ファイルを読む・探すツール (`search_rag`・`search_files`・`list_files`・`read_file`・`open_original_file`・`inspect_file`・`grep_files`・`photo_search`・`media_search`・`photo_people`・`media_transcript`・`video_frames`、`input_files` 付きの `run_code`) も、`kind` が `read_tool` の確認待ちの操作になります。ツールの結果は、そのままモデルの行へ送られます。別のノードのモデルは、そのノードが乗っ取られると、何を聞かれても読み取りを返して、利用者が見られるファイルを読み出せてしまうためです。

- 既定 (未設定) は、行の URL がほかのノード (私設のアドレス、ドットの無い名前、`.local`・`.lan`・`.ts.net` など) を指すときだけ有効です。この機械の行と外部の API の行は既定で無効です。行ごとに「確認する」「確認しない」を選べます
- カードには、読むツールの引数が「送る引数」として出ます。「実行」の後に読み、結果 (16,000 文字まで) を次のメッセージでモデルに渡します。画像はこの経路では渡せないので、そう書き添えます
- 権限の分岐はほかのカードと同じです。フルアクセスなら確認なしで読み、「常に許可」はツールと行ごとに効きます (`approval_key` = `read_tool:<行の id>:<ツール>`。子のカードは親の行と子の行の id を `+` でつなぎます)。`web_search:<行の id>`、`task_delegate:<行の id>` も同じで、ある行に許した読み取り・検索・委任は、ほかの行にはカード無しで流れません (security-review-2026-10-10.md SD-73)。フロントは行の入った鍵に、許した会話とモデルを添えて持ち、今の会話とモデルに合う鍵だけを送ります (替えれば効かず、戻れば効きます)
- 親の行が有効なら、`task` の子も、どの行で走っていても読み取りを確かめます。子の報告で読み取りを持ち出させないためです。子の読み取りのカードは、承認した結果が続きのターンで渡る親の行の名前を出します (security-review-2026-10-10.md SD-69)
- 編集のカードの差分 (`preview.diff`、置き換える前の行) と、`edit_file_replace` の不一致のヒント (近い箇所の本文) は、画面にだけ出し、モデルへの結果からは外します (security-review-2026-10-07.md SC-57)。読み取りのカードを通らずにファイルの今の中身が渡るためです。編集の失敗 (一致しない・複数に一致する・変わらない・行範囲の外・`expected_text` の不一致) は、この行では引用も行番号も違いも持たない固定の文 (「編集を適用できませんでした。read_file で今の内容を確かめ…」) になり、ツールの結果・`failed_calls`・再試行と未完了の催促・同じ引数の拒否のどれにも同じ文が入ります (SD-66)。画面とログは全文のままです。また、編集の道具の呼び出しも「読んだ」ことに数え、そのあとの `web_search` はカードになります (SD-67)。件数 (`added_lines` / `removed_lines`) は渡します
- 逆に、子の行が有効なら、`task` の委任そのものが `kind` が `task_delegate` の確認待ちの操作になります (security-review-2026-10-07.md SC-59)。依頼文は親のモデルが書くもので、読んだ中身を入れられるためです。カードには子ごとの依頼文と行が出ます。「実行」の後は、カードに出した行で子を走らせ、報告 (16,000 文字まで) を次のメッセージでモデルに渡します。子が自分の確認待ちの操作を作ったら、そこで止まります

操作カードには `preview.diff` (unified 形式、文脈 3 行、最大 160 行) と `added_lines` / `removed_lines` が入り、「実行」を押す前に変更内容を確かめられます。

確認待ちの操作はサーバー側にも保存されます。実行のエンドポイントは、クライアントが送る operation JSON を実行内容としては信頼せず、`operation_id` でサーバー側に登録済みの内容を照合して実行します。クライアント側で書き換えた内容は実行されず、1 つの登録は 1 回だけ実行できます (実行に失敗したときは、もう一度「実行」を押せます)。登録の有効期限は `AI_PENDING_OPERATION_TTL_SECS` (既定 6 時間) です。

既存ファイルの編集/上書きは、確認待ちを作った時点の SHA-256 を保持します。「実行」までの間に対象ファイルが変更されていた場合、実行時に stale conflict として止めます。

編集系のツールに共通の安全機構:

- read 強制: `edit_file_replace` / `edit_file_lines` / 既存ファイルへの `write_file` は、事前に `read_file` (または `open_original_file`) で対象を読んでいないと提案自体が失敗します。読んだ後に対象が変更された場合も再読込を要求します。`AI_EDIT_REQUIRE_READ=0` で無効化できます。
  - `delete_file` も、対象がファイルなら事前の read を要求します (ハッシュ比較なし、ディレクトリは対象外)。
  - `move_file` は要求しません。内容を変えずに戻せる操作で、主な対象が動画や画像など `read_file` できないファイルだからです。
- 非 UTF-8 拒否: UTF-8 として読めないファイル (バイナリや別エンコーディング) への編集は、内容を壊さないよう拒否します。
- 編集/削除前バックアップ: 上書き・削除の直前に、物理ファイルを `AI_EDIT_BACKUP_DIR` (未指定なら最初のストレージプールの `ai_backups/`、プールが無い構成では `$RAG_DATA_DIR/ai_backups/`。後者はバックエンド自身の 0700 のディレクトリで、他の利用者が先に作っていたら使わず、操作を止めます) へコピーします。`AI_EDIT_BACKUP_ENABLED=0` で無効化できます。
  - uuid ごとに直近 `AI_EDIT_BACKUP_KEEP` (既定 5) 世代を保持し、`index.jsonl` に記録します。
  - 1 ファイルが `AI_EDIT_BACKUP_MAX_FILE_BYTES` (既定 100MB) を超えるとバックアップしません。ディレクトリ削除時は、合計 `AI_EDIT_BACKUP_MAX_TOTAL_BYTES` (既定 500MB) まで再帰的にバックアップします。

### `edit_file_replace`

SEARCH/REPLACE 形式、または `search` / `replace` で部分置換します。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `target` | Yes | `/` から始まるストレージ抽象化 path |
| `search` | 条件付き | 置換前のテキスト。別名 `old` / `oldString` / `old_string` |
| `replace` | 条件付き | 置換後テキスト。別名 `new` / `newString` / `new_string` |
| `patch` | 条件付き | `<<<<<<< SEARCH` / `=======` / `>>>>>>> REPLACE` 形式。複数ブロック可 |
| `replace_all` | No | 同じ SEARCH が複数一致した場合に全置換する。既定値 `false`。別名 `replaceAll` |

一致の自動回復 (`apps/backend-rs/src/ai_chat/edit_match.rs`。OpenCode の `edit` ツールの順に倣う):

| 順 | 戦略 | 何を許すか |
| --- | --- | --- |
| 1 | `exact` | バイト一致 |
| 2 | `indentation` | 両側の共通インデントを剥がして一致。置換後のテキストはファイル側の深さに揃え直す (OpenCode はここまでしない) |
| 3 | `line_trimmed` | 各行の行頭・行末の空白を無視 |
| 4 | `whitespace` | 各行の空白の並びを 1 つに潰して比較 |
| 5 | `anchor` | 3 行以上のブロックで、先頭行と末尾行が一致し、中間行の類似度 (Levenshtein) が平均 0.65 以上 |

最初に当たった戦略で決まり、`exact` 以外で当たったときは summary に「インデントを合わせて一致」等の注記が付きます (`preview.strategies` / 実行結果の `strategies`)。

制限:

- 対象はテキストファイルのみ
- 対象サイズ上限は `AI_EDIT_TOOL_MAX_FILE_BYTES`、既定値 `2MB`
- `replace_all=false` で同じ戦略が複数箇所に一致した場合は、一致した行番号を列挙して失敗する (前後の行を足して一意にするか `replace_all=true`)
- どの戦略でも 0 件の場合、ファイル内の最も近い箇所 (類似行) を行番号つきでエラーに含めて返し、モデルが自分で引数を直せるようにする
- 確認待ちには `preview.diff` (unified 形式) が入る

### `edit_file_lines`

1-based inclusive の行範囲を置換します。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `target` | Yes | `/` から始まるストレージ抽象化 path |
| `start_line` | Yes | 置換開始行 |
| `end_line` | Yes | 置換終了行 |
| `replacement` | No | 置換後テキスト。空なら範囲削除 |
| `expected_text` | No | 置換対象範囲の現内容。指定すると照合し、行番号ズレによる誤編集を防ぐ (推奨) |

### `write_file`

テキストファイルを新規作成、または既存ファイルを全文上書きします。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `target` | Yes | 作成/上書きするファイルの、ファイル名まで含めた完全な path (`/サイト/index.html`) |
| `content` | Yes | 書き込むテキスト全文 |
| `overwrite` | No | 既存ファイルの上書きを許可する。既定値 `false` (明示した場合のみ全文上書き可) |

スキーマに載せている場所の引数は `target` だけです。モデルが `target` と `filename` を並べて送ってきたときは、`target` をフォルダ、`filename` をその中のファイル名として読みます。`filename` を捨てて `target` だけを見ると、フォルダに書き込もうとして「target is a directory」で失敗するためです。

| 送られた引数 | 書き込み先 |
| --- | --- |
| `target=/サイト/index.html` | `/サイト/index.html` |
| `target=/サイト`, `filename=index.html` | `/サイト/index.html` |
| `target=/サイト/index.html`, `filename=index.html` (名前の重複) | `/サイト/index.html` |
| `target=/サイト`, `filename=/サイト/index.html` | `/サイト/index.html` |
| `filename=/サイト/index.html` だけ | `/サイト/index.html` |
| `filename=index.html` だけ | 拒否。保存先が分からないので完全な path を求める (ルート直下の `/index.html` とは読まない) |
| `target=/サイト` だけ (既存のフォルダ) | 拒否。`/サイト/index.html` のようにファイル名まで含めるよう返す |
| `target` と `filename` が別の場所 (`/a` と `/b/c.txt`)、`filename` にフォルダを含む (`css/site.css`) | 拒否 |

書き込み先は確認待ちを作るときに決め、操作カードの `arguments.target` に書き戻します (`filename` は残さない)。「実行」の後も同じ関数 (`write_file_destination`) を通るので、カードの path と実際に書かれる path は一致します。

制限:

- テキストのみ
- `content` の大きさの上限は無い。既存のファイルを上書きするときは、その既存のファイルが `AI_EDIT_TOOL_MAX_FILE_BYTES` (既定 2MB) を超えると失敗する (差分と照合のために読むため)
- 新規作成のときは保存先フォルダを提案の時点で確かめる。無ければ「先に `create_directory` で作成してください」で失敗する (「実行」を押してから失敗するカードは出さない)
- 既存ファイルを `overwrite=true` で指したのに読んでいないときは、「既にあるファイルです」と「新しいファイルを作るつもりなら、まだ無い path を」を添えて失敗する

### `move_file`

ファイルまたはディレクトリを移動/リネームします。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `target` | Yes | 移動元のストレージ抽象化 path |
| `destination` | 条件付き | 移動先ディレクトリ、または存在しない移動先パス (移動と同時に名前を変える) |
| `new_name` | No | リネーム後の名前 (フォルダは含めない)。移動なしリネームにも使える |

`destination` の読み方:

| `destination` | 結果 |
| --- | --- |
| 既存のフォルダ | その中へ移動 (`new_name` があればその名前で) |
| 存在しないパス `/a/b.mp4` | `/a` の中へ `b.mp4` という名前で移動 |
| 存在しないパスで、末尾が `/`・`new_name` と併用・移動元の拡張子が消える名前 (`/a/2026`) のどれか | 拒否。フォルダのつもりと読めるので、`create_directory` で先に作るよう返す (「親フォルダ + 新しい名前」と読むと、移動元が拡張子の無い `2026` という名前のファイルになる) |

制限:

- 事前の `read_file` は不要 (動画・画像・アーカイブなど読めないファイルもそのまま移動できる)
- 行き先は提案の時点で解決し、操作カードに移動後のフルパスを出す (`preview.destination`)。失敗する移動はカードを出す前に失敗する
- 既定では必ず確認待ち

### `delete_file`

ファイルまたはディレクトリを削除します。ディレクトリは backend の再帰削除を使います。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `target` | Yes | 削除対象のストレージ抽象化 path |

制限:

- ルートディレクトリは削除できない
- ファイル対象は事前に `read_file` (または `open_original_file`) で読んでいないと提案が失敗する (`AI_EDIT_REQUIRE_READ=0` で無効化)。ディレクトリは対象外
- 削除前にバックアップ機構 (前述) で物理ファイルを退避し、実行結果に `backed_up` / `skipped` 件数を返す
- 既定では必ず確認待ち

### `create_directory`

フォルダを作成します。途中のフォルダが無ければまとめて作ります (`mkdir -p`)。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `target` | Yes | 作成するフォルダのストレージ抽象化 path。別名 `path` / `directory` / `dir` |

動作:

- 作るフォルダが無い (全部既にある) ときは確認待ちにせず、「既に存在します」を普通の結果で返す
- 作るものがあれば確認待ち。カードの summary と `preview.directories` に作成するパスを上から順に全部並べる
- 途中または末端が同名のファイルなら拒否。名前は `validate_component_name` を通す (`.` / `..` / 区切り文字は不可)
- 書き込み権限は、既にある一番深いフォルダに対して提案時と実行時の両方で確かめ、作った各段でも確かめ直す
- 所有者・グループ・モード・ACL は Web のフォルダ作成・フォルダのアップロードと同じ規則 (ACL 継承、`inherit_owner`、親の SGID で `0o2755`)。作るごとに `DirectoryCreated` を送る
- read 強制・バックアップの対象外 (何も上書き・削除しない)


## 統合写真検索のツール

写真検索のツールは、写真機能 (`photo_explorer_enabled`) が有効なときだけ公開され、画像の内容とメタデータの条件を組み合わせて写真を絞り込みます。
モデルに見せる検索条件と結果は、ストレージ抽象化上の `path`、カメラ名、登録人物/顔、場所、撮影日時など、人が読める情報が中心です。
ファイルの指定に UUID や inode は使いません。
写真以外 (一般文書など) も含めて RAG 検索するときは `search_rag`、ファイル名や path で探すときは `search_files` を使います。

### `photo_search`

写真画面の検索と同じ統合検索 (画像そのものの埋め込み・キャプションと OCR の埋め込み・ファイル名などの字句インデックスの順位を統合する) と、カメラ・登録人物/顔・場所・撮影日の絞り込みを 1 回で行います。異なるカテゴリの条件は常に AND で結びます。同じカテゴリの中は `*_match` で OR / AND を選べます。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `query` | 条件付き | 画像内容、被写体、行動、OCRなどを探す自然言語 |
| `queries` | 条件付き | 複数の画像内容条件 |
| `query_match` | No | `any` (OR、既定) または `all` (AND) |
| `cameras` | 条件付き | カメラのメーカー名や機種名の配列。部分一致 |
| `camera_match` | No | カメラ条件内の `any` / `all` |
| `people` | 条件付き | 登録済み人物名または alias の配列。完全一致を優先し、候補がなければ部分一致 |
| `people_match` | No | 人物条件内の `any` / `all` |
| `places` | 条件付き | 都道府県、市区町村、施設名などの配列。`place_label` と path に部分一致 |
| `place_match` | No | 場所条件内の `any` / `all` |
| `date_from` | 条件付き | 撮影日時の開始。日付だけの指定も可能 |
| `date_to` | 条件付き | 撮影日時の終了。日付だけならその日の終端を含む |
| `media_type` | No | `image` または `video` |
| `dir_prefixes` | No | 検索対象を絞るストレージ抽象化上のディレクトリ path の配列。どれかの下にあるものを返す |
| `limit` | No | 最大件数。既定値 `20`、最大 `80` |

`query`/`queries`、カメラ、人物、場所、撮影日のいずれかが必要です。`media_type`、`dir_prefixes` は補助条件です。

表の名前はモデルに見せるスキーマの名前です。ハンドラは次の別名も受け付けます (スキーマには載せない。モデルが別名で呼んでも断らないため)。

| スキーマの名前 | 別名 |
| --- | --- |
| `queries` | `q` |
| `cameras` | `camera`、`camera_model` |
| `people` | `person`、`person_name`、`person_names` |
| `people_match` | `person_match` |
| `places` | `place`、`location` |
| `date_from` / `date_to` | `from` / `to` |
| `dir_prefixes` | `dir_prefix` |
| `limit` | `max_results` |
配列と `*_match` の代わりに、単一文字列の `千葉県or神奈川県`、`佐藤 and 鈴木`、`||`、`&&`、`または`、`かつ` も解釈します。曖昧さを避けるには配列と `*_match` を推奨します。

できること:

- `queries=["船の前", "ピースしている"]`, `query_match=all` で複数の画像内容を満たす候補を探す
- `cameras=["nubia Z80 Ultra", "iPhone 16 Pro"]`, `camera_match=any` でカメラのOR検索を行う
- `people=["佐藤", "鈴木"]`, `people_match=all` で両者が同じ写真に写ることを要求する
- `places=["千葉県", "神奈川県"]`, `place_match=any` で地名・施設名の部分一致OR検索を行う
- `date_from` / `date_to` で撮影日時範囲を指定する
- 結果の `path` を `read_file` や `present_files` に渡せる

例の「nubia Z80 Ultraで千葉県で撮影した、佐藤と鈴木が船の前でピースしている画像」は、`people=["佐藤","鈴木"]`, `people_match=all`, `cameras=["nubia Z80 Ultra"]`, `places=["千葉県"]`, `queries=["船の前","ピースしている"]`, `query_match=all` として検索します。


## チャットへの添付

### チャットへの音声・動画の添付

画像・文書は data URL でリクエストに入れますが、音声・動画は別の経路を通ります (12 MB の上限に収まらないため)。

文書 (PDF・Office・OpenDocument・RTF) の添付は、サーバーが本文を取り出してそのターンの文に入れます (6,000 字まで。続きは `read_file` に `chat:<id>` を渡して読む)。取り出しは RAG のインデックスと同じで、変換器の別の uid で走ります (タイムアウトは `AI_DOCUMENT_PDFTOTEXT_TIMEOUT_SECONDS`・`AI_DOCUMENT_SOFFICE_TIMEOUT_SECONDS`)。取り出せなかったときは、そう書いた 1 行をモデルに渡します。

1. 入力欄に添付すると、`POST /api/fs/ai/chat/uploads` にストリームで送る
   (上限 `AI_CHAT_MEDIA_ATTACHMENT_MAX_BYTES`、既定 2 GiB)。
   ファイルは `<pool>/ai-chat-uploads/<uid>/<id>` に仮置きされる。
   1 人が同時に送れるのは 3 件、送信を待てるのは 24 件までで、超えると 429 を返す。
   チャットに置けるファイルの合計 (仮置きの録音・添付・AI が作ったもの) は `AI_CHAT_FILES_MAX_BYTES_PER_USER` (既定 20 GiB。0 で検査しない) までで、
   超える録音と添付は 507 で断る。リクエストに入れる添付は 32 件・合計 32 MiB まで (1 件 12 MiB)、超えると 413 を返す。
2. アップロードが済んだ時点で、サーバーが文字起こしを始める。
   入力欄のチップが `GET /api/fs/ai/chat/uploads/:id` を見て、「文字起こし中 → 文字起こし済み」を出す。
3. 送信すると、リクエストは `upload_id` だけを持つ。
   サーバーは文字起こしを待ち (吹き出しに「文字起こし中」を出す)、
   次の内容をユーザーメッセージに入れる。
   - 添付の概要と `attachment:<id>`
   - 文字起こし (6,000 字まで。それを超えたら冒頭と、続きの読み方)
4. ターンが始まると、ファイルは同じ id のまま会話 (`ai-chat-attachments/<session>/<id>`) に移る。
   吹き出しではプレーヤーで再生できる (添付の配信は Range 対応)。
5. 送られなかった仮置きは 24 時間を過ぎると消える (全ユーザーの分を 1 時間ごとに掃除するほか、同じユーザーの次のアップロードのときにも掃除する)。

メッセージを編集しても、音声・動画の添付は入力欄に戻りません。もう一度添付してください。


## ツールとストレージの境界

ファイルに触れるツールは backend のプロセスの中で動き、Web の API の処理と同じ関数で path を解決し、権限を確かめ、書き込みます。
ツール専用のストレージの経路を持たないので、ACL や保存先の判断は、同じ操作を Web からしたときと一致します。

- path の解決: 仮想パスをルートから 1 段ずつ辿り、各段で `check_visible` を通す (`fs_helpers.rs` の `resolve_inode_by_path`)
- 書き込みの権限: `check_writable`。移動と削除は `authorize_unlink` (どちらも `api/util.rs`)
- 名前を外す・動かす操作: 確かめた ino を渡す `unlink_child_if`・`remove_empty_directory`・`rename_entry_if` (`common/metadata.rs`)。名前だけで外す `unlink_child`・`rename_entry` は呼ばない。認可と実行の間に名前が別の ino に替わると、確かめていないものを外すため (`common/metadata.rs` の試験が呼び手を検査する)
- 新しいファイルの保存 (`write_file` の新規作成・AI-Router のツールが取ったファイルの保存): アップロードと同じ `import_uploaded_file` (`api/upload.rs`)
- 削除: Web・WebDAV と同じ `delete_and_announce` (`api/files.rs`)
- 変換・高解像度化: Web の `/api/fs/jobs` と同じ `services::user_jobs::start_job`
- 写真検索: 写真画面と同じ統合検索 (`api/photos/search_unified.rs`)


## 生ログ

チャットメッセージの「詳細を表示」(モデルの生の出力・提示したツール定義・MCP の状態を JSON で出す開発用の表示) は 2026-10-28 に廃止しました。終わりの `metadata` イベントは、答えの出典 (`sources`)・提示したファイル (`presented_files`)・文脈の使用量 (`context_usage`) だけを運びます (chat-media-output-and-noise-2026-10-28.md)。

ツールの実行結果は、メッセージのトレース (`tool_trace`) に入ります。

秘密を伏せる処理は、キーの名前だけで判断します。トレースのツールカードに出す引数の要約 (`runtime.rs`) からは、名前に `token` / `secret` / `password` / `authorization` / `cookie` / `api_key` を含むキーを除きます。値の中身から秘密を見分ける処理 (高エントロピーの文字列の検出など) はありません。

## 現在の注意点

- ファイル系のツールは backend のストレージ抽象化を通して読み書きします。各ストレージバックエンドで正しく動くかどうかは、そのストレージ抽象化の実装に依存します。
- AI-Router のツールの注意点 (yt-dlp の外部サイトへのアクセス・ffmpeg の変換ジョブ・MCP は外部コマンドを起動できることなど) は、AI-Router のリポジトリの文書にあります。
