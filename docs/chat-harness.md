# ハーネスの動き (ループ・MCP・`http_request`・エージェントの道具)

RAG-System のチャットのハーネス (`apps/backend-rs/chat/harness/`、クレート `ai-harness`) が、ターンの中でどう動くかを書きます。モデルに聞き、ツールを走らせ、結果を返す往復 (ループ)、外部の MCP サーバーとのつなぎ、`http_request`、`todo_write`・`ask_user`・`task`・デザインの道具、ツールの結果の形、定義を省くツール (`tool_search`) です。ハーネスはバックエンド (`fs`) の中のライブラリで、ファイルの道具・保存・認証はバックエンドが `ports` と `host_tools` の trait で渡します (`apps/backend-rs/src/ai_chat/turns/`)。ターンの流れと、ファイルの道具・写真検索・添付は [AI_Chat.md](AI_Chat.md) です。

> **この文書の来歴。** 2026-11-15 に別のチャットサーバー (ai-chat) の `docs/chat-harness.md` として AI-Router の `AI_Chat.md` から移され、2026-11-20 のチャットの戻し ([ai-chat-move-back-2026-11-20.md](AI/plan/done/ai-chat-move-back-2026-11-20.md)) で RAG-System の `docs/` に写して直しました (LC-10、[ai-chat-move-back-c11-2026-11-20.md](AI/prs/ai-chat-move-back-c11-2026-11-20.md))。
>
> - 設定は、RAG-System の設定の行 (`apps/backend-rs/core/src/settings.rs` の `ai_chat_*`。環境変数は `AI_CHAT_*`、設定の画面とインストーラの設定にも出る) の名前に直し、**名前・既定値・上限の数字は `settings.rs` と `chat/harness/src/` の定数に当たって確かめました** (`[harness]`・`[turns]`・`ai-chat.toml` はもうありません)。確かめた数字: 同時のターン 16・1 人 3、読み取りの並列 4 (上限 16)、子の並列 4 (上限 8)・子のステップ 12、ステップ 40、`todo_write` 30 件、`design_create` 200 KB、`http_request` の見出し 20・本文 256 KB・応答 1 MB・リダイレクト 5 回、ツール結果の切り詰め 24,000 / 4,000 字、MCP の `ping` 10 秒・メディア 32 MiB・uid の束 3,110,000 から 1024、MCP の設定の既定 (キャッシュ 60・タイムアウト 20・つなぎっぱなし 300 秒)。確かめていないもの: `http_request` の応答の本文 16,000 字、`ask_user` の各上限 (20 字・6 個・2,000 字)、画像 8 件、`agent_max_steps` の 0 以下が無制限になること。文の中身 (振る舞い) までは、1 文ずつ試験と突き合わせてはいません。食い違いを見つけたら、コードが正です。
> - AI-Router から見ると、ここに書いたものは何もありません。AI-Router は互換 API で LLM の行を渡すだけで、ハーネスを持ちません。
> - 呼び手のツールの取り決め (ai-chat の `chat-protocol.md`: トークン・`POST /v1/turns`・`/v1/capabilities`) は写していません。別のサーバーとの間の取り決めで、いまは同じプロセスの中の呼び出し (`ports`・`host_tools`) です (理由は [ai-chat-leftovers-2026-11-20.md](AI/plan/done/ai-chat-leftovers-2026-11-20.md) の LC-10)。

## 実行フロー

エージェントループ (モデルに聞き、ツールを走らせる往復) は、`ai-harness` の `run_turn` (`turn_loop.rs`) が動かします。ターンの始め方と流れの出来事は [AI_Chat.md](AI_Chat.md) の「ターンの流れ」です。使う LLM は、チャットの設定の接続 (`ai_chat_connections`) と AI-Router の行・束です (外部 API の接続は [AI_Chat.md](AI_Chat.md))。


モデルの応答にツール呼び出しがある限り、ツールを実行して結果を返すことを繰り返します。

**送信日時**: 利用者のメッセージの頭に「送信日時: 2026年11月23日 (月) 12:05 (Asia/Tokyo、UTC+09:00)」の 1 行が付きます (英語では `Sent: …`)。時間帯は画面が送るブラウザの IANA 名 (`ChatRequest.time_zone`) で、時間帯のデータベースに無い名前・無いときは UTC です (`src/ai_chat/sent_at.rs`)。行はアプリの知らせ (ターンの入力 `input.notes`) として、利用者の言葉の見出し (`ユーザー依頼:`) の外に置かれ、メッセージと一緒に記録に残ります。システムプロンプトには入れません (毎ターン変わる行が頭にあると、モデルのサーバーが前のプロンプトの計算を使い回せなくなるため)。chat-design-memory-schedule-2026-11-23.md T1。

ツールは毎回、API の `tools` パラメータとして渡し (native tool calling)、呼ぶかどうかはモデルが決めます。
これは Ollama (`/api/chat`) でも OpenAI 互換 API (`chat/completions`) でも同じで、JSON プロンプト方式への切り替えやフォールバックは無く、その設定もありません。

同時に走るターンは、この機械全体で設定 `ai_chat_max_turns` (既定 16)、1 人では `ai_chat_max_turns_per_user` (既定 3) までです。超えて始めるターンは、書き込む前に `busy` (`Retry-After: 5`) で断ります (`src/ai_chat/turns/run.rs`)。LLM の行の枠 (`max_parallel`) を渡す順番と、枠を待つ上限は AI-Router の互換 API の規則です (AI-Router の `docs/ai-router.md` の「束と行の選び方」。AI-Router の行を呼ぶときだけ)。

**読み取り系ツールの並列** (`ai-harness` の `agent_step.rs`): モデルが 1 回の返事で返した呼び出しは、前から順に 1 つずつ走ります。ただし、続いて並ぶ読み取り系 (`ToolSpec` の分類が `Read` のうち、進捗を出して長く待つ `media_transcript`・`video_frames` (`ToolSpec::heavy`) を除く) は、まとめて同時に走ります。上限は設定 `ai_chat_parallel_reads` (既定 4、1 で 1 つずつ)。

- 読み取り以外の呼び出し (編集・移動・`task`・`todo_write`・MCP のツールなど) が来たら、そこで区切ります。前の読み取りが全部終わってから、それを走らせ、その後ろの読み取りは次のまとまりになります。
- 外部 MCP のツールが入るのは、サーバーが `readOnlyHint` で「読むだけ」と言い、かつ管理者が確認なしで動かすと決めたもの (`requireApproval: false` か `autoApprove`) だけです。確認待ちのカードになるツールと、`readOnlyHint` の無いツールは入りません。ヒントはサーバーの言い分なので、確認なしにする許可の代わりにはしません。
- 確認待ちのカードになるもの (確認を求める行の読み取りなど) は、まとめに入れません。カードを作った時点で、今までと同じくそのターンは止まります。ループの番人が拒む呼び出しと、同じ呼び出しの繰り返しも入れません (番人は前の失敗を見てから次を見ます)。
- 結果は、モデルにも画面にも、記録の `tool_trace` にも、呼び出しの順で届きます。遅い読み取りが先頭にあると、その後ろの結果はその終わりを待ってから届きます。画面には、まとまりの `tool_start` が先に並び、続けて `tool_result` が呼び出しの順に並びます (画面は `call_id` で結び付けるので、順が混ざっても崩れません)。
- ターンの停止は、走っている読み取りを全部止めます。止められた読み取りはそれぞれ停止のエラーを返し、次のステップが始まる前にターンが止まります。失敗の数え方 (ループの番人・未完了の差し戻し) は、1 つずつ走るときと同じです。

**モデルの呼び出しの失敗と聞き直し** (`ai-harness` の `step_retry.rs`・`agent_step.rs`): 1 ステップのモデルの呼び出しが失敗したら、失敗の種類にかかわらず、同じステップを最大 10 回 (`STEP_RETRIES`) 聞き直します (利用者の指示、2026-12-09)。聞き直すのはここ 1 か所だけです (AI-Router は聞き直さず、互換 API の失敗の種類を返すだけ)。

- 聞き直すのは、AI-Router に届かない・流れが途中で切れた・AI-Router のどのコード (`upstream_error`・`upstream_refused`・`upstream_silent`・混んでいるコードほか)・無応答の上限 (`ROUTER_IDLE`)・読めない答え、のすべてです。行の先のサーバーが自分の中の例外を 400 で返すことがあり (chat-retry-not-triggered-2026-12-09.md)、断りかどうかを種類で決められないためです。
- その代わり、本当に要求が誤っているとき (文脈の長すぎなど) も 10 回聞き直してから終わります。
- 間は 2・4・8・16 秒、その後は 30 秒ずつ (全部で約 3.5 分)。混んでいるコードでは、AI-Router が `Retry-After` で言う間 (5 秒など。コードごとの表で持つ) より短くは待ちません。ターンの停止は待っている間も効きます。
- 流れの途中で切れたステップの書きかけは、聞き直す前に画面から取り下げます (空の `assistant_text`)。画面には `status` の `step_retry` (`completed` が何回目か、`total` が 10、`step` が段の番号) が出て、画面はその段が流した考えと道具の下書きを消し、「AI の応答が途切れました。やり直しています (n/10)」と表示されます。
- 10 回とも通らなければ、最後の失敗をそのステップのエラーとしてターンを終えます。
- 考えのループ (`ThoughtLoop`) や同じ呼び出しの繰り返しで止めるのは、モデルの呼び出しの失敗ではなくハーネスの判断なので、ここでは数えません。

画面とチャットのサーバー (fs) の間が切れたときは、画面の側 (`src/chat/turnReconnect.ts`・`useChatThread.ts`) が、サーバーで走り続けるターンに最大 10 回つなぎ直します (`followTurn`。出来事を初めから読み直す)。ターンを始める要求が答え (HTTP の状態) つきで失敗したときは、どの状態でも、ターンが走っていないことを確かめてから最大 10 回送り直します (走っていれば付く)。ただし `turn_in_progress` (前の答えがまだ走っている) は失敗ではないので、送り直さずに言葉を入力欄へ返します。始める要求に答えが何も無かったときは、届いたか分からないので送り直さず、走っているターンがあれば付きます。経緯は chat-upstream-errors-2026-12-09.md と chat-retry-not-triggered-2026-12-09.md。

OpenAI 互換では、送信時にメッセージを写像します (user / tool の `images` → `image_url` part、tool 結果の画像は直後の user メッセージに、ツール引数はオブジェクト → JSON 文字列)。

1. LLM が本文 (`content`) と native の `tool_calls` を返す
2. エージェントループが `tool_calls` を先頭から順に実行する
3. ツールの実行結果を LLM に返す
4. 実行結果に `pending_operation` が含まれる場合、権限モードが `ask` (既定) ならその時点でループを止めてユーザーの確認待ちにする。`full` (入力欄の「フルアクセス」) か、その種別を「常に許可」済みなら、その場で実行して結果をツール結果として返し、ループを続ける (後述「確認の 2 段」)。`ask_user` の問いは、権限モードにかかわらずループを止める (後述「`ask_user`」)
5. LLM が次のツール呼び出し、または最終回答を返す
6. `tool_calls` が空になるまで繰り返す

`tool_calls` は配列形式で、1 回の LLM 応答に含まれる呼び出しは先頭から順にすべて実行します。途中の呼び出しが確認待ち (`ask` モードの `pending_operation`) になったときは、そこでターンを止め、同じ応答の残りの呼び出しは実行しません。

LLM の応答 (Ollama / OpenAI 互換の応答から読み取った形):

```json
{
  "content": "ユーザーに見せてもよい短い進捗、または最終回答",
  "tool_calls": [
    {
      "id": "call_1",
      "name": "tool_name",
      "arguments": {
        "key": "value"
      }
    }
  ]
}
```

上限:

- 最大ステップ数: `ai_chat_agent_max_steps`、既定値 `40` (`0` 以下で無制限)
- 1 ステップあたりのツール呼び出し数: 上限なし (確認待ちが出たところで打ち切り)。続いて並ぶ読み取り系ツールは、`ai_chat_parallel_reads` (既定 4) 本まで同時に走る (下の「読み取り系ツールの並列」)
- LLM に返すツール結果の長さ: `content` は 24,000 文字、`error` / `hint` は各 4,000 文字で切り詰める (固定。設定は無い)

## MCP Host

チャットのバックエンドは MCP Host として、外部の MCP サーバーに接続できます。
`transport` は `stdio`、`streamable_http`、旧式の `sse` に対応します。
設定された MCP サーバーに対して `tools/list` を実行し、見つかったツールを `mcp__server__tool` という名前で LLM に公開します。
一覧の取り直しでターンを待たせません。前の一覧があれば、期限が切れていてもそれをすぐ返し、裏で取り直します。一覧がまだ無いとき (起動後の最初のターン、定義を変えた直後) だけ待ちますが、そのときもサーバーは同時に問い合わせ、合計で設定 `ai_chat_mcp_timeout_seconds` までです。答えなかったサーバーは `errors` に載ります。
呼び出されたら `tools/call` を実行し、結果を通常のツール結果としてエージェントループに返します。
サーバーにはつなぎっぱなしにします。サーバーごとにクライアントを 1 つ持ち、一覧の取得も呼び出しも同じつなぎを使うので、`stdio` のプロセスは最初に 1 回だけ起動します。設定 `ai_chat_mcp_idle_seconds` (既定 300) のあいだ使われなかったつなぎは閉じ、次の呼び出しで開き直します。定義 (コマンド・引数・env・URL・見出し) を変えると、次の使用で新しい定義につなぎ直し、定義から外したサーバーは次の取り直しで閉じます。10 秒以上使われていないつなぎは、使う前に `ping` で生きているか確かめます。つなぎが切れていた (サーバーが死んだ・セッションが切れた) ときは、閉じて 1 回だけつなぎ直します。つなぎ直して送るのは、サーバーに届かなかったと言える失敗 (書き込みの失敗・セッション切れ) と、何度やっても同じ読み取り (一覧・`resources/read`・`prompts/get`・`readOnlyHint` のあるツール) だけです。届いたかもしれない呼び出し (実行中にサーバーが死んだ書き込みのツールなど) は、起きたとおりにエラーで返し、送り直しません。1 つのつなぎの上の同時の呼び出しは、SDK が要求の id で返事を結び付けるので、サーバーごとに順に流しません。
`resources/list` / `resources/read` と `prompts/list` / `prompts/get` も、サーバーごとのメタツールとして公開します。
サーバーがクライアントの roots を求めてきたときは、設定 `ai_chat_mcp_roots` で明示した root だけを返します。
`stdio` のサーバーは、バックエンドの環境を引き継がずに起動します (security-review-2026-10-06.md SR-69)。渡すのは `PATH`・`HOME`・`LANG` と、定義の `env` に書いた変数だけです。バックエンドの環境には鍵などの秘密があるためです。サーバーが要る変数 (API キーなど) は、定義の `env` に書いてください。
バックエンドが root で動くときは、`stdio` のサーバーを、サーバーごとの uid (束 3,110,000〜3,111,023、家 `/var/lib/rag-system-mcp/<名前>`) で、空のネットワークの名前空間の中に起動します (`network = true` のサーバーだけ、バックエンドの出口の代理 (`ai-chat-base` の `egress_proxy`、ポート 18411) を通って公開の Web の 80 と 443 に出られます)。環境を空にするのは、利用者を替える前です。サーバーが読むファイルは、その uid が読める場所に置いてください。家 `/var/lib/rag-system-mcp` はインストーラが作り (root 所有の 0711)、uid の取り合いの置き場は `/run/rag-system/mcp-uids`、18411 以外へ出さない nft の規則は `rag_loopback_guard` の表に入ります。バックエンドのユニットには、HTTP・SSE の MCP のクライアントのために `HTTP_PROXY`・`HTTPS_PROXY` (どちらも `http://127.0.0.1:18411`) を置きます。値は `setup/constants.json` の `RAG_SYSTEM_MCP_*` の 1 か所です ([ai-chat-move-back-c11b-2026-11-21.md](AI/prs/ai-chat-move-back-c11b-2026-11-21.md))。

設定 (管理者の設定画面の「チャット」の節、またはインストーラの設定の `AI_CHAT_*`。エンジンは設定を保存すると作り直されます):

- `ai_chat_mcp_servers` (空なら MCP は使いません): サーバーの定義の JSON (名前をキーにした object)。1 サーバーが 1 つの object で、`command`・`args`・`env` (stdio)、または `transport = "streamable_http"` と `url`。`network` (stdio のサーバーが公開の Web に出てよいか、既定 `false`)。鍵が入りうるので設定の画面は伏せて返します (`Secret`)
- `ai_chat_mcp_enabled`: 使うサーバー名の一覧 (空は全部)
- `ai_chat_mcp_roots`: サーバーに教える root の path の配列
- `ai_chat_mcp_cache_seconds`: `tools/list` 結果のキャッシュ秒数。既定値 `60`
- `ai_chat_mcp_timeout_seconds`: MCP 操作のタイムアウト秒数。既定値 `20`。一覧の取得は、サーバーを同時に問い合わせて、全体でもこの秒数までです
- `ai_chat_mcp_idle_seconds`: つなぎっぱなしのサーバーを、使われないまま何秒で閉じるか。既定値 `300`

サーバーが答えなかったとき、設定の画面は失敗の種類を `invalid`・`blocked`・`not_started`・`unreachable`・`timeout`・`unauthorized`・`protocol` のコードで受け、種類ごとの日本語の文と、「詳しく」に生の文を出します (コードは `McpFailureCode`、型を見分ける場所は `chat/harness/src/mcp/connection.rs` の `connect_with` と `classify_sdk_error`。文面から決めません。ai-chat-move-back-c11-2026-11-20.md)。

ツールの結果の画像と音声のブロックは、会話のファイルとして取り込みます。
画像は、サーバーが送った形のままではなく、変換用の利用者の ImageMagick が作り直した JPEG (長辺 1536px まで・メタデータなし) を、ターンの assistant の行の添付 (`mcp-image-<n>.jpg`) として置きます (security-review-2026-10-07.md SC-25 と同じく、モデルのサーバーとブラウザが読むのは、こちらのエンコーダーが書いた形だけです)。ターンの行が画像を読めるときは、その JPEG をモデルに画像として渡します (`open_original_file` の画像と同じ渡し方)。読めない行には、`chat:<id>` を `open_original_file` に渡すよう伝えます。変換できなかった画像・大きすぎる画像 (変換後 `AI_CHAT_DIRECT_IMAGE_MAX_BYTES`)・9 件目からの分は、取り込まずに理由を結果に書きます。
音声は、中身の先頭のバイトが WAV・Ogg・FLAC・MP3・AAC・MP4・WebM のどれかのときだけ、その種類で会話のファイル (`mcp-audio-<n>.<拡張子>`) にします。サーバーが言った種類は信じません。モデルには、置いた場所 (`chat:<id>`) と、文字にするなら `media_transcript` に渡せることだけを伝え、音声は渡しません。1 件 32 MiB まで、画像と音声を合わせて 1 回 8 件までです。
結果の `raw` と記録のトレースには、画像と音声の base64 を入れません (長さだけ)。確認待ちのカードを押して走らせたときも、カードの載っている行に同じように置きます。このとき画像は、モデルへ直接は渡さず、次のターンのモデルが `chat:<id>` を開いて見ます。カードを押した画面は、再読み込みするまで、置いたファイルを描きません (記録のカードには `generated` として入っていて、再読み込みで出ます)。

サーバーの設定では `allowTools` / `denyTools` / `exposeResources` / `exposePrompts` / `requireApproval` / `autoApprove` を指定できます。
MCP のツールは、既定で全部が確認待ちです (`requireApproval` を書かなければ `true`。security-review-2026-10-07.md SC-19)。
読んだファイルや Web の中身に書かれた指示で、モデルが読んだ内容を引数に入れて外へ送る呼び出しを、利用者のクリック無しに走らせないためです。
確認なしで動かすツールは、管理者が定義で外します。サーバーごと外すなら `"requireApproval": false`、ツールを選ぶなら `"autoApprove": ["search", "list_resources"]` (サーバーの側のツール名。メタツールの `list_resources`・`read_resource`・`list_prompts`・`get_prompt` も同じ) です。
確認待ちのツールは、呼ばれた時点では実行せず、`kind` が `mcp_call` の確認待ちの操作 (`pending_operation`) を返します。
以後はファイル操作と同じく、権限モードが `ask` なら操作カードで「実行」を押すまで動かず、`full` か「常に許可」ならその場で実行します。
カードの `preview.arguments` には、送る引数を字下げした JSON で入れ、カードに「送る引数」として出します (security-review-2026-10-06.md SR-26)。長いものは 8 行か 800 文字で畳み、「全部表示」で開きます。`token` や `password` のような秘密らしいキーの値は「[伏せ字: N 文字]」にしますが、長さは見せます。そのキーの下に読んだファイルの中身を入れられても、長さで気づけるようにするためです。20,000 文字を超えた分はカードに出さず、残りの文字数を書きます。
MCP のカードの「常に許可」は、そのサーバーのそのツールだけに効きます (`approval_key` = `mcp_call:<サーバー>/<ツール>`、SR-66)。

MCP は外部コマンドを起動できるため、信頼できる MCP サーバーだけを設定してください。

### `http_request`

公開ウェブへ HTTP 要求を送るツールです (`curl` のようなもの。`apps/backend-rs/chat/harness/src/http_request.rs`)。運用者が設定 `ai_chat_http_request` (既定 false) を入れるまでは出ません。定義は省く側 (`tool_search` で読み込む) です。

- 引数: `url` (必須)・`method` (GET・HEAD・POST・PUT・PATCH・DELETE、既定 GET)・`headers` (名前: 値、20 個まで)・`body` (256 KB まで。GET と HEAD には付けられない)・`max_bytes` (テキストの応答を読む上限、既定と最大は 1 MB)・`save_as_file` (true ならテキストの応答もファイルとして置く、既定 false)。
- 行き先: `http`・`https` の完全な URL で、ポートは 80/443、認証情報なし、プライベート・ループバック・リンクローカルのアドレスを書いたものは不可 (`2130706433` や `0x7f.1` のような別の書き方も、URL の解釈で `127.0.0.1` になるので不可)。この検査を飛ばす設定はありません (yt-dlp も同じです)。
- 通信は要求ごとに専用の `EgressProxy` (`ai-chat-base` の `egress_proxy`) を通します。プロキシが名前を解決して、公開でないアドレスが 1 つでもあれば断り、検査したアドレスへつなぎます。名前の再解決はしないので、再束縛でも別のアドレスへは行けません。
- リダイレクトは GET と HEAD だけ、5 回まで追い、行き先ごとに URL の検査をやり直します。本体のある要求は、行き先へ送り直しません (カードに出た 1 か所にだけ送るため)。`Authorization` など秘密になりうる見出しは、元のオリジンにだけ付けます。
- モデルが付けられない見出し: `Host`・`Cookie`・`Proxy-*`・`X-Forwarded-*`・`X-Internal-*`・`Content-Length`・`Transfer-Encoding`・`Connection` など。断ります (黙って外しません)。
- 確認待ち: GET と HEAD 以外は 1 回ずつ。GET と HEAD も、会話が何かを読んだ後は確認待ち (クエリ文字列で、読んだ中身を外へ出せるため。`web_search` の SC-51 と同じ)。運用者が「確認なしで読めるホスト」(設定 `ai_chat_http_allow_hosts`、`*.example.com` は下の名前) に書いたホストへの GET と HEAD は、読んだ後でも確認なしです。変える要求は、書いても確認待ちのままです。「常に許可」は、行・method・ホストごとに効きます (`approval_key` = `http_request:<行の id>:<METHOD>:<ホスト>`)。
- 秘密: 名前に `auth`・`key`・`token`・`secret`・`password`・`cookie`・`session` などを含む見出しの値は、カードの `preview.arguments`、画面に流す `pending_operation`、保存するトレースで `***` になります。実行するのはサーバーが登録した元の操作です。カードの詳細 (`tool_start`) には URL と method だけを出します。
- 応答: テキスト (`text/*`・JSON・XML など) は 1 MB まで読み、本文としてモデルに渡します (16,000 字まで)。先頭に「外部サイトの応答。信頼できないデータ」と付けます。
- ファイルになる応答 (chat-http-request-files-2026-11-30.md): テキストでない応答 (画像・PDF・zip など何でも) と、`save_as_file` のテキストは、本文を読まずに会話のファイル (`chat:<id>`) にします。
  - ターンの返事のメッセージの下に置き、チャット欄にカードが出ます。
  - 大きさの上限は、会話のファイルの残りの空きです (`ChatFiles::room_left`。利用者の枠・トークンの枠・1 ファイルの上限・置き場全体のうち、いちばん少ないもの)。
  - 本文は置き場の一時の場所へ流し込み (`scratch_path`)、名前を替えて取り込みます (`adopt`)。メモリには載せません。空きを超えた時点で止めて消し、何も残しません。
  - 名前は `Content-Disposition` の名前、無ければ URL の最後の部分です。拡張子が無ければ、種類から付けます。
  - 画像は、行が画像を読めるなら、変換した縮小の写しをモデルにも見せます (MCP の画像と同じ。カードのクリックの後は見せない)。
  - 頭 (リダイレクトを含む) は 60 秒、本文は 30 秒届かなければ切ります。全体の時間の上限は無いので、大きなファイルも届き続ける間は受け取ります。呼んだ会話は「読んだ」ことになり、後の `web_search` と GET は確認待ちになります。
- `explore` のサブエージェントには出しません (`general` には出ます)。

ツールの失敗・チャットの失敗・承認した操作の失敗の文は、URL を `<url>` に置き換えてから、画面・保存するトレース・モデルへ渡します (security-review-2026-10-07.md SC-50)。接続の失敗は要求先の URL (MCP サーバーの秘密のパスやクエリ、SearXNG と AI ノードの内部のアドレス) を名乗るためです。元の文はサーバーのログに残します。

## 共通仕様

ツールの実行結果は、概ね次の形で LLM に戻ります。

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

実際の `tool` メッセージの本文は `{"tool_result": …, "workflow_state": …}` で、上の形は `tool_result` の部分です。
`workflow_state` には、そのターンで見つけた根拠・提示したファイル・確認待ちの操作・作業リスト・失敗した呼び出しを、毎回入れ直します。
ツールが内部に持つ詳細 (`raw`) はモデルには送らず、画面へのイベント (SSE) とトレースにだけ載せます。

`retryable` は失敗の型 (`ToolError` の `Failure`) で決まります。権限が無い・スイッチが切られている・テキストでないファイル・件数や大きさの上限など、同じ呼び出しがまた失敗するものは `false` です (前は文言の印で決めていました)。

同じツールを同じ引数で 2 回失敗した場合、3 回目からは実行せず、前回のエラーを添えて「これ以上同じ引数では実行しません」を返します (`retryable: false`。この断り自体は失敗として数えません)。LLM は `error`、`retryable`、`hint` を見て、検索語・URL・path・ツールを変えて再試行します。

- 「同じ引数」は書き込む中身を除いて比べます (`write_file` の `content`、`edit_file_replace` の `replace`、`edit_file_lines` の `replacement`)。中身だけ書き直した再試行は、場所が同じなら同じ失敗になるためです。
- 確認なしで操作が実行されたとき (フルアクセス・常に許可) は数え直します。フォルダを作った後など、前に失敗した呼び出しが通るようになっていることがあるためです。

モデルがツールを呼ばずに最終回答を返したとき、次のどちらかがあれば 1 ターンに 1 回だけ回答を差し戻し、続けるか、できなかったことをそのまま答えるよう求めます (`chat/harness/src/loop_guard.rs`)。

- 失敗したまま、後で成功していないファイル操作 (`write_file` / 編集 / `move_file` / `delete_file` / `create_directory`)。同じ path か、その中のファイルへの同じ種類の操作が成功すれば解消したとみなします (`write_file` 同士・編集系は互いに代わりになる)
- `todo_write` の作業リストに `pending` / `in_progress` の項目が残っている

2 回目の回答はそのまま受け取ります。最大ステップの最後の 1 手では差し戻しません。

回答はモデルが書くそばから回答欄に流れます (`draft_token`)。SSE の粒度は、モデルのストリームの 1 チャンクが 1 イベントです (分け直さない)。

画面へ流す出来事の型は、Rust の `apps/backend-rs/chat/contract/src/wire.rs` (`ai-host-contract` の `LoopEvent`) と、ツールの結果 `ToolResult` から試験が書き出します (`apps/frontend-web/src/chat/types/turn.generated.ts` の `ScreenEvent`。書く試験は `src/ai_chat/turns/wire.rs` のものです)。チャットの画面は、この型で出来事を読みます (`apps/frontend-web/src/chat/chatStreamEvents.ts`)。ループが作る出来事は `thinking`・`tool_draft`・`tool_start`・`assistant_text`・`context`・`todo`・`status`・`subagent_*` と、回答の流れ (`draft_token`・`token`)・ツールの結果 (`tool_result`・`tool_error`)・確認のカード (`pending_operation`) です。会話の行を書く側が足す `session`・`tool_progress`・`metadata`・`done` もあります。
そのステップがツールを呼んだとき、または上の差し戻しに当たったときは、流した文章を回答欄から外してトレースに移します (`assistant_text`)。差し戻したものは点線の枠に理由を添えて表示し、読み込み直しても残ります。
この流し方を変える設定はありません。

### 定義を省くツール (`tool_search`)

ツールの定義と使い方の行を全部プロンプトに入れると、小さいモデルの文脈を食います。ローカルの AI が前提なので、**ツールは全部、後で読み込みます**。例外は `tool_search` 自身と、アプリがそのターンだけ最初から渡すと言ったツール (`HostToolSpec::up_front`) です。今それを言うのは、ブラウザのページが開いている会話でのブラウザの主な 10 の道具だけです (下の「ブラウザ操作」)。ツールが自分で「後で読む」と言う旗はありません (chat-tools-on-demand-2026-11-30.md)。
読み込む前のツールは、システムプロンプトに名前と 1 行 (説明の最初の文、90 字まで) だけを並べます。モデルはこの 1 行で道具を選ぶので、全部の道具の最初の文が切れずに用途を言うことを試験で押さえています (ハーネスの `every_built_in_tool_is_named_by_a_whole_first_sentence`、アプリの `every_tool_is_named_by_a_whole_first_sentence`)。
モデルが `tool_search` を呼ぶと、当てはまるツール (名前の一致、または説明に語が入っているもの。最大 5 つ) の定義を読み込み、そのターンの間、次の呼び出しから使えます。ツールの使い方の行 (表の行の `guide` と、アプリの `tool_guides`) は、その結果に入ります (システムプロンプトはターンの初めのまま)。最初から渡すツールの使い方の行は、アプリが規則 (`rules`) に置きます。
読み込んでいないツールを名前で直接呼ぶと、その場で読み込み、「次の呼び出しから使える」と再試行できる失敗で返します (使い方の行は添えません。`tool_search` の答えにだけ入ります)。出していないツール (スイッチが切れているものなど) は、使えるツールと読み込めるツールの名前を添えた失敗です。
読み込んだ定義はツールの一覧の末尾に足し、前の定義の並びは変えません。前から一致を見るプロンプトの写し (llama-server・Anthropic) が崩れないためです。次のターンは初めの状態から始めます。承認したカードの続きのターンは、カードのツールを読み込んだ状態で始めます (要求にその呼び出しが入るため)。
サブエージェントも同じ仕組みです (子に許すツールのうち、省いたものを名前で並べる)。Anthropic のネイティブのツール検索 (`defer_loading`) は、系統で道を分けないため使いません。

## エージェントのツール

### `todo_write`

複数手順の依頼で、モデル自身が作業リストを持つためのツールです (OpenCode の `todowrite` に倣う)。毎回リスト全体を送り (差分ではない)、サーバーはそのターンの `ChatSessionState.todos` を置き換えて `{"type":"todo","items":[...]}` を SSE で流します。UI は吹き出しの上にチェックリストとして表示し、以後のツール結果の `workflow_state.todos` にも入ります。

引数: `todos` — `{id?, content, status: pending|in_progress|completed|cancelled, priority?}` の配列 (最大 30 件)。実装は `apps/backend-rs/chat/harness/src/todo_tool.rs`。

### `ask_user`

モデルが作業の途中でユーザーに質問し、答えを待つためのツールです (chat-ask-user-2026-10-29.md)。実装は `apps/backend-rs/chat/harness/src/ask_user.rs`、画面は `apps/frontend-web/src/chat/QuestionCard.tsx`。
依頼の解釈で結果が変わる分かれ目があり、ツールで調べても決められないときだけ使うよう、プロンプトで案内します (調べれば分かることを聞かない・確認待ちになる操作の前に「実行してよいか」を聞かない・秘密を聞かない)。

引数: `questions` — 1〜3 個の問いの配列。

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `question` | Yes | 問いの文 |
| `header` | No | カードの短い見出し (例: 形式、保存先)。20 字まで |
| `options` | No | 選択肢 `{label, description?}` の配列 (6 個まで)。`label` が答えとして返る。省くと自由記述だけの問い |
| `multi_select` | No | 複数選べるとき `true` |
| `pick` | No | `folder` か `file`。アプリのフォルダかファイルを木から選ばせる (`options` は付けない) |

小さいモデルの書き方も受けます (問いを 1 つだけ上の階層に書く・選択肢を文字列で並べる・`multiSelect`)。「その他」の選択肢は落とします (自由に書く欄は画面が必ず付けるため)。

振る舞い:

- 呼ぶとターンが止まり、確認待ちの操作と同じ表 (`ai_chat_pending_operations`、種別 `ask_user`) に問いを登録します。再起動をまたぎ、会話を消すと一緒に消えます。
- **フルアクセスでも「常に許可」でも止まります。** 問いに答えられるのはユーザーだけです。`/ai/operations/execute` も問いを断ります。
- カードで答えると、画面は続きのターン (`operation_followup` の `outcome: "answered"` と `answers: [{selected, text, path?}]`) を送ります。サーバーは登録した問いと突き合わせ、出した選択肢だけを残し (1 つ選ぶ問いは 1 つ)、自由記述を 2,000 字で切り、`path` をユーザーの権限で引き直します (見えない・種類が違うときは `path_error` を添える)。答えはこの呼び出しの結果としてモデルに渡り、ユーザー メッセージの頭にも「[直前の質問への回答]」として残ります (後のターンが読むため。問いの文はモデルの書いた文なので入れません)。
- 問いが開いたまま入力欄からメッセージを送ると、その問いは「入力欄で回答」になり (`outcome: "skipped"`)、モデルには「カードで答えずにメッセージを送った」と伝えます。答えか話題の切り替えかは、モデルがメッセージを読んで決めます。音声会話の発話と添付も、この道で届きます。
- 1 つの問いで 1 つ選ぶだけなら、選択肢を押した時点で答えます。それ以外は「回答する」(または欄で Enter)。
- 音声会話は、ターンの答えの後に問いと選択肢を読み上げます。
- ループの番人: 答えた (または入力欄で通り過ぎた) 直後に同じ問いを出すと断ります。retryable な失敗の直後の問いは、1 ターンに 1 回、先に別の引数や別のツールを試すよう差し戻します。
- `task` の子には渡しません。子は迷った点を報告に書き、親が聞きます。

### `task` (サブエージェント)

委任できる LLM 行が 2 本以上あるときだけ公開されます。別の行 (別 GPU グループなど) で独立した文脈のループを回し、最終報告だけが親のツール結果として返ります (OpenCode の `task` と `explore` / `general` エージェントに倣う)。実装は `apps/backend-rs/chat/harness/src/subagent.rs`。

委任できる行は、会話のモデルの行で決まります (`delegable_rows`、security-review-2026-10-06.md SR-45)。この機械の行と、ほかのノードの行 (私設のアドレスや、ドットの無い名前・`.local`・`.lan`・`.internal`・`.ts.net` などの名前) には、いつでも委任できます。外部の API の行 (公開のアドレスやドット付きの名前) へは、会話のモデルが同じ API (スキーム・ホスト・ポートが同じ) の行のときだけ委任できます。子は利用者のファイルを読み、読んだ内容をその行へ送ります。会話に選んだのと別の提供元へ、それを持ち出させないためです。外部の API へ委任したいときは、チャットのモデルにその行を選びます。モデルが `model_id` で外部の API の行を名指ししても、エラーを返します。

引数:

| 引数 | 必須 | 説明 |
| --- | --- | --- |
| `prompt` | Yes | 子への依頼。前提・対象 path・期待する報告の形を具体的に |
| `description` | No | UI に出る短い見出し |
| `agent` | No | `explore` (既定・読み取り専用: 検索 / 一覧 / 読み取り / grep / web 検索) または `general` (編集を含む全ツール。`task` / `todo_write` / `present_files` は除く) |
| `model_id` | No | 使う LLM 行の id。委任できる行の中から選ぶ。省略時は親と別グループの行 → 親以外の行 → 親の行の順で選ぶ |
| `tasks` | No | 上の 4 項目を持つオブジェクトの配列。最大 設定 `ai_chat_parallel_subagents` (既定 4、1〜8) 件を並列に実行する |

振る舞い:

- 子のステップ上限は 設定 `ai_chat_subagent_max_steps` (既定 12)
- 子の破壊的なツールは親と同じ権限モードに従う。`full` なら即実行、`ask` なら**最初の確認待ちで子を止め**、その `pending_operation` を親のツール結果 (`task` の確認待ち) として持ち上げる。ユーザーが「実行」を押すと、いつもの流れで親が再開する
- 子のツールのイベントは親と同じ SSE に `agent_id` / `agent_label` 付きで流れ、`subagent_start` / `subagent_done` で囲まれる。UI はこれを 1 枚のカードに畳む
- 親への戻り値は task ごとの「見出し — モデル [グループ] (agent, steps, tool calls, ms)」と報告本文。全件失敗のときだけ `tool_error`

### ページを動かす枠 (`simulation-host.html` → `simulation-frame.html`)

デザインの道具 (下の節) が会話に置いたページは、デザイン領域の中のこの 2 重の枠で動きます。名前に simulation が残っているのは、この枠を初めに使ったツール `create_simulation`・`update_simulation` のためです。この 2 つは 2026-12-11 に消し、動かして見せる図解やシミュレーションも `design_create` で作ります (chat-simulation-tool-removed-2026-12-11.md)。古い会話に残るそのページは、今もデザイン領域に描かれ、利用者が動かすまではスクリプトを動かしません (画面の `simulationPages.ts` が道具の名前で見分ける)。

動かす枠は 2 重です。

1. アプリが枠に入れるのは `simulation-host.html` (サンドボックス、opaque origin。アプリが決めた URL)。ここは、中の枠 (`simulation-frame.html`) を作って文書を渡す自分の小さなスクリプトだけを動かし、`frame-src 'self'` を持つ。ページが自分の枠を別のアドレスへ送る (`location.href = 'https://…?d=読んだ中身'`) のは、CSP の指示では止められず、**その枠を持つページの `frame-src` だけが止める** (試験で確かめた。Navigation API は、サンドボックスの枠の cross-origin の移動では発火しないので使えない)。そのためにアプリが直接ではなく、このページを挟む。
2. その中の `simulation-frame.html` が、モデルの書いたページを書き込まれて動く。サンドボックスに `allow-same-origin` が無く (セッションもストレージも親の文書も読めない)、ポップアップ・フォーム・上の画面の移動も無い。CSP は `default-src 'none'` で、インラインのスクリプト (`eval` も) とスタイル、`data:`・`blob:` の画像・音・フォント、そして `https:` のアドレスのスクリプト・スタイルシート・フォント・画像 (CDN のライブラリ。利用者の求め、Issue #36、html-external-scripts-2026-12-11.md) を許す。`fetch`・XHR・WebSocket・EventSource・ビーコン・フレーム・ワーカー・フォームの送信と、`http:` の読み込みは外へ出ない。`https:` の読み込みのアドレスはページのスクリプトが選べるので、ページの中身 (会話が読んだものを含みうる) をそこに載せて外へ送れ、読み込まれたサーバーは開いた人を知る。利用者はこれを受け入れた。`connect-src` は開けない (読める答えと本文つきの要求が増え、`design_run_script` から確認なしにウェブへ届くため)。

2 つのページ (とホストページの `simulation-host.js`) は `apps/frontend-web/src/chat/assets/` にあります。`apps/frontend-web/vite.config.ts` の `chatSimulationPagesPlugin` が、この 3 つのファイルを束 (dev ではサーバーの応答) に入れ、サイトのルートに置きます。置き場所は画面が `useRagChatHost` の `simulationPage` で渡します。ページの方針 (CSP) はアプリの持ち物で、Caddy がヘッダーで付けます (次の段落と、`simulationFrame.test.ts` がページと突き合わせます)。

両方の方針は `deploy/content-security-policies.env` の `SIMULATION_HOST_CONTENT_SECURITY_POLICY`・`SIMULATION_FRAME_CONTENT_SECURITY_POLICY` に 1 つずつあり、Caddy (`80-caddy.sh` の `FRONTEND_OWN_POLICY_FILES`) が 2 つのページに付けます。DNS の先読みと `Referer` も止めるため、`X-DNS-Prefetch-Control: off`・`Referrer-Policy: no-referrer` を付けます。vite の開発サーバーはヘッダーを送らないので、各ページが同じ方針を `<meta>` にも持ち、試験が 2 つを突き合わせています。

残る危険: `<link rel="preconnect">` が名前の解決だけを外へ送る道は、ブラウザの実装によって CSP が止めない (本文は送れず、名前だけ。試験では確かめていない)。ページが親へ送る `postMessage` は、ホストのページが `simulation:` で始まる型だけを上 (アプリ) へ渡し、アプリはそれを聞いていない。

### スライド・PDF 出力

`design_create` で 16:9 の HTML スライドを作り、デザイン領域から PDF・PowerPoint に書き出せます。`run_code` の中で `matplotlib.backends.backend_pdf.PdfPages` を使えば、複数ページの PDF を `chat:<id>` のファイルとして作れます。

### デザイン (`design_create`・`design_update`) とデザイン領域

デザインはブラウザと同じく道具の組の 1 つです (design-workspace-2026-11-23.md、chat-design-memory-schedule-2026-11-23.md I1〜I3)。`design_create` は画面の試作・LP・ダッシュボード・スライド・ポスター、動かして見せる図解やシミュレーションを 1 つの HTML で作り (`apps/backend-rs/chat/harness/src/design_page.rs`。引数は `title` 80 字まで・`html` 200 KB まで)、`design_update` は `source_id` の版を search/replace で直して新しい版にします。ページは会話のメッセージの添付 (`kind=document`、`text/html`) として置き、トレースには id・題・大きさだけを入れます (出来事の `simulation`。直した版は元の版の id を `source` に持つ。`run_code` の図と同じく、トレースの列は 512K 字を超えると列ごと消えるため)。添付の配信は HTML をダウンロードとして返すので、そのアドレスを開いてもページとして動きません。保存されていない会話では作れません。どちらも後から読む道具です。会話の種類は無く、どの会話でも作れます。
チャットの頁では、会話のページ (デザインもシミュレーションも) は右のデザイン領域に描かれ、ブラウザの欄と同じに動きます: 会話にページがあれば自分で開き (広い画面だけ)、見出しの「デザイン」ボタンはページがあるときだけ出て、閉じると次のページが来るまで閉じたままです。開いている間は、会話は細い列に、会話の一覧は引き出しになります。横のチャット (Ctrl+L) にはデザイン領域が無く、ページはカードのままです。

- デザインの決まり (`ai_chat/design/mod.rs` の `tool_guides`) は、アプリの決まりの `tool_guides` で `design_create`・`design_update` の案内の後ろに付きます。モデルはその道具を読んだとき (`tool_search` の答え、読んだ後のターンのシステムプロンプト) だけこれを読むので、作品を作らないターンは重くなりません。どのターンにも、アプリの決まりに「見た目の作品はファイルに書かず `design_create` で作る (定義が無ければ `tool_search` で読む)」の 1 行 (`design::POINTER`) が入ります (無いと、モデルは LP を利用者のファイルに書こうとした)。
- デザインシステム (DESIGN.md) や「方向性」を選ぶ仕組みはありません。利用者の指示で消しました (design-direction-removal-and-canvas-scroll-2026-11-23.md)。色・字・余白は、依頼に合わせてモデルが 1 つの調子にまとめます。
- デザイン領域は、作品 (デザインの道具で作ったもの) を開いたときから上の 2 重の枠で**スクリプトを動かして**見せ (`DesignRun.tsx`、design-scripts-run-2026-12-09.md)、ページのエラーを `simulation:error` で受けて件数と一覧を出し、会話へ送れます。枠は別の origin なので、コメント・直接の編集・つまみ・印刷・書き出しは、**スクリプトを抜いた写し**を `sandbox="allow-same-origin"` だけの枠に描いて行います (「スクリプトを止める」で切り替わる)。写しは DOMPurify と offline の CSP で何も読み込まず、どこへも行きません。アプリのスクリプトが枠の文書に触れて、要素へのコメントの印を付けます。古い会話のシミュレーション (消した `create_simulation` のページ) は写しで出し、利用者が「スクリプトを動かす」を押したときだけ動きます (RS-28)。
- 会話の列では、ページの行は「右に開く」だけになり、会話の中では動かしません。
- 利用者はデザイン領域で、文字だけの要素を直接書き換え、ページが宣言したつまみ (`<script type="application/json" id="design-tweaks">`) を動かせます。残すと、写しではなくモデルの書いたページに同じ変更を当て、`POST /api/fs/ai/chat/sessions/:id/designs` で新しい版にします (モデルを通さない)。
- ページの `chat:<id>` の画像は、デザイン領域が会話から読んで `data:` にして描きます。PDF はデザイン領域の枠の印刷 (`allow-modals`) です。
- `design_create`・`design_update` は、出したページをデザイン領域が見せるとおり (スクリプトを動かして) 撮った絵を `llm_images` で、描く間のコンソールのエラーと警告を言葉で返します (`design_view.rs`、design-capture-for-model-2026-12-01.md・design-scripts-run-2026-12-09.md)。ハーネスは `chat:<id>` の画像を `data:` に入れてから、アプリの口 `DesignViews` に描かせます。fs はサーバーのブラウザで画面の `/design-view` に写しと紙の幅を作らせ、作品そのものを `Tab::draw_running` (枠と同じ方針 `running_policy` の下で、枠と同じ保存先の代わりを先に入れる) で描き、ページの `https:` の読み込みが落ち着くのを待って (15 秒まで。超えたらその時の姿を撮り、そう言う) 0.7 秒待ちます。`https:` の読み込みは、ブラウザでなくサーバーが取って渡します (`services/browser/web.rs`: ブラウザのクッキーは付かず残らず、`EgressClient::public_web` の出口を通るので公開のアドレスの 80・443 だけ、リダイレクトも 1 回ずつ確かめる。`GET` 以外・ページの移動・`http:` は断る)。ページの描画のスレッドが 3 秒答えなければ (終わらないスクリプト)、スクリプトを止めて写しを `draw_static` で描き、そう言います。撮れなくても道具は成功し、理由を言葉で返します。
- `design_import` (後から読む道具。読む引数は `source`) は、会話のスライドを新しいデザインにします (pptx-into-design-2026-12-11.md)。変換はアプリの口 `DesignImports` で、fs の `ai_chat/design/import/` が行います: 山の部品を上限 (1 つ 32 MiB・合計 64 MiB) と入れ子の深さを確かめて読み、文字のある図形を継承 (レイアウト・マスター・`txStyles`) どおりのブロックにし、抜いた `a:t` の中身だけをバイトの範囲で空にした山を、変換用の利用者の soffice (`ExportHiddenSlides`) と pdftoppm でスライドの絵 (PNG と JPEG の小さい方、2 倍から。合わせて 8 MiB まで) にします。`ppt`・`pps`・`odp` は先に `pptx` にします。ハーネスは絵を答えのメッセージに置き、ページの目印 (`chat:{{bg:<n>}}`) を id に替えて `save_page` で置き、出来事の `simulation.pictures` に絵の id を書きます (画面はそれを吹き出しの下に並べない)。非表示のスライドは入れず、見えるスライドが 60 枚を超える山は `slides` で範囲を選ばせます。画面の「デザインで開く」は `POST /api/fs/ai/chat/sessions/:id/designs/import` で、同じ変換を canvas の行 (「PPTX から読み込み」) として置きます。デザインが入れる画像の上限は 60 枚 (`designImages.ts` と `design_view.rs`、試験が 2 つを揃える) です。
- `design_run_script` (後から読む道具) は、版 (`source_id`) を同じように描き、モデルの JavaScript を `Runtime.evaluate` の `replMode` (最上位の `await`・最後の式の値) で 1 回動かし (10 秒で止める)、値・その時までのコンソール (ログも)・その後の絵を返します。何も残さず、次の呼び出しは読み込み直します。カードは出しません: ページは会話のものでないサーバーのページで、ログインは無く (要求にブラウザのクッキーは付かない)、要求はすべてサーバーが答えるか断ります。外へ出る道は、`https:` の読み込みのアドレスと、WebRTC の TCP の TURN がブラウザの出口のプロキシを通ることで、利用者のブラウザで作品が動くのと同じです (利用者が受け入れた)。定期実行のターンでも同じで、確認なしの外への道です。
- サーバーのブラウザのプレビュー (`Tab::preview`) は、方針の `<meta>` を doctype の後に置きます (`under_policy`)。前は doctype より前に置いていて、ページが互換モードで組まれていました (デザインの絵・書き出し・`browser_preview_html`)。

### ブラウザ操作 (`browser_*`) と視覚的自己検証 (`browser_preview_html`)

ブラウザの道具は、**サーバーで利用者ごとに動く Chromium** を操作します (browser-server-chromium-2026-11-29.md。`apps/backend-rs/src/services/browser/`、道具は `src/ai_chat/browser_host.rs`)。会話ごとに 1 ページ (タブ) を持ち、同じ利用者の会話どうしはクッキー (ログイン) を共有し、別の利用者とは分かれます。設定 `ai_chat_browser` (既定 true) で出し入れし、ログインの無い構成では使えません (誰もが同じ利用者になり、残ったログインを他人が使えるため)。

- **提供ツール** (browser-tools-more-2026-11-29.md・chat-tools-on-demand-2026-11-30.md): ほかのツールと同じく、全部を後で読み込みます。ただし、ターンの初めにその会話のページがブラウザに開いている (`Browsers::has_page`) ときは、ページを操作する主な道具 `browser_navigate` / `browser_snapshot` / `browser_click` / `browser_type` / `browser_scroll` / `browser_press` / `browser_select` / `browser_history` / `browser_wait` / `browser_handoff` を最初から渡し (`browser_host::give_up_front`)、その説明の行を規則 (`rules`) に置きます。小さいモデル (Gemma4-E4B) は `tool_search` で探さずに `web_search` で答えたことがあり、ページを開いている会話はページの話だからです。`browser_hover` / `browser_drag` / `browser_fill_form` / `browser_file_upload` / `browser_screenshot` / `browser_pdf` / `browser_console` / `browser_network` / `browser_evaluate` / `browser_preview_html` は、いつも後で読み込み、説明の行は道具の案内 (`tool_guides`) に置きます。
- **読み方** (browser-tools-vs-playwright-mcp-2026-12-11.md): `browser_snapshot` はページを Playwright MCP と同じ形の木で返します (`- 役割 "名前" [状態] [ref=e3] [cursor=pointer]`、文字は `- text:`、リンクの先は `- /url:`。`services/browser/outline.rs`)。役割と名前は明示の role・暗黙の役割と、aria-labelledby・aria-label・label・alt などの順で決め (`scripts.rs` の `roleOf`・`nameOf`)、状態は checked・selected・expanded・disabled・required・pressed・level です。番号 (`ref`) は押せる役割・入力欄と、`cursor:pointer` で親が押せない要素に付け、要素の `data-rag-ref` に残して**同じ要素に付いたまま、二度と別の要素に使いません** (数え始めは会話ごとに覚え、ページを作り直しても続きから)。写された要素の番号は読む前に消します。隠れた所 (aria-hidden・inert・display:none・visibility) は読まず、同じオリジンの iframe と shadow root の中も同じ木に入れます (別オリジンの枠は「中は読めない」と 1 行)。長いページは 20,000 字ずつ行の `offset` で読み、`query` で語を含む行 (とそれを含む要素の行、前後 2 行) だけ、`ref_id` でその要素の中だけを読めます。
- **操作の後の変化**: 読む操作の道具 (`navigate`・`click`・`type`・`fill_form`・`press`・`select`・`drag`・`file_upload`・`history`・`handoff`) の結果には、直前に読んだ木 (同じ文書のとき) と操作の後の木の差分が付きます (`- ` 消えた行・`+ ` 出た行、変わらない兄弟は `...`。3,000 字を超えたら「大きく変わった」とだけ)。文書が変わったときは新しいページの木の先頭 (4,000 字) が付きます。`hover`・`wait`・`scroll` は付けません。
- **操作の道具**: `browser_click` (`button` で右・中、`double`、`modifiers` で Shift などを押しながら)・`browser_type` (`slowly` で 1 文字ずつキーを押す。キーで打てない文字は `Input.insertText`)・`browser_press` (Enter・Escape・矢印・`Control+A` の形の組み合わせ)・`browser_select` (`<select>` を値か表示名で。複数選べる欄は配列で)・`browser_hover`・`browser_drag` (HTML の drag and drop は `Input.setInterceptDrags` と `dispatchDragEvent`)・`browser_history` (戻る・進む・再読み込み)・`browser_wait` (文字か要素が出る・消えるまで、30 秒まで。`seconds` だけならその秒数)・`browser_fill_form` (`fields` の欄を役割で入れ分ける: 入力欄は入力、チェックボックス・ラジオボタンは `"true"`/`"false"` と違うときだけ押す、`<select>` は表示名で。止まったら何番目の欄かを言う)・`browser_file_upload` (下の「ファイルを渡す」)。キーが文書に届くよう `Emulation.setFocusEmulationEnabled` を入れています。`browser_click {x, y}` は**直前の表示範囲の `browser_screenshot` の画素**で押します。スクリーンショットは CSS ピクセルで長い辺 1536 まで (モデルに渡る写しと同じ大きさ) に撮り、その倍率をタブに覚えて戻します。切り抜きは文書の座標なので、見えている所の位置 (`cssVisualViewport` の `pageX`・`pageY`) と縮小表示の倍率を足します。撮った後に画面の大きさが変わった・画像の外・ページ全体の画像 (`full_page`、縦 8000 まで) では押せず、画像を読めない行では座標を断ります。
- **引き継ぎ**: `browser_handoff {reason}` はログイン・CAPTCHA・支払いを利用者に頼むカードです (`owner_only`: 確認を省く設定でも「常に許可」でも本人のクリックだけ)。カードがある間はブラウザ欄が自分でライブを開いて帯に理由を出し、帯の「済んだ」がカードの承認、「やめる」が却下です。承認の後の結果はその時のページ。
- **ダウンロードと PDF**: ダウンロードはブラウザのホームの下に受け (`Browser.setDownloadBehavior allowAndName`、256MiB を超えたら止める)、済んだものはその会話のタブの次の道具の結果で会話のファイルに入れます (`Done` の `files`。確認カードを通った道具でも、エンジンの `with_handed_files` が `generated` の行をカードの結果に載せる)。`browser_pdf` は `Page.printToPDF` で、名前はページの題。どちらも結果に「画面に出ているので present_files は要らない」と書きます (present_files は `chat:<id>` を受けない)。
- **開発の道具**: `browser_console` (コンソールの出力と例外)・`browser_network` (要求の URL・状態・種類・失敗。ヘッダと本文は持たない) は、最初に呼んだときに記録を始めます (普段のページに自動操作の印を足さないため。最初の呼び出しは「始めた」とだけ返る)。記録はタブごとに 200 件。`browser_evaluate {expression}` は毎回カードで `owner_only`、コードをカードに見せます (ログイン済みのページで任意の JS が走るため)。
- **エンジン**: Chrome for Testing の `chrome-headless-shell` (版と sha256 はインストーラが固定、`/opt/rag-system-browser/current/`)。CDP はポートでなくパイプ (`--remote-debugging-pipe`、fd 3 と 4)。
- **閉じ込め**: MCP のサーバーと同じ仕組み (`ai_chat_base::confine` の `BROWSER` のプール)。利用者ごとに固定の uid (3130000〜)・ホーム `/var/lib/rag-system-browser/<利用者の uid>/` (プロファイル、0700)・cgroup (メモリは `FS_BROWSER_MEMORY_MB`、タスク 2048、CPU 2 コア。全ブラウザの親で CPU 4 コア)・mount/IPC/PID の名前空間・自前の `/dev` (shm 512m)・空の `/run`・データの置き場を覆う・`no_new_privs`・変換器と同じ seccomp。Chromium 自身のサンドボックスは seccomp が user namespace を禁じるので切ってあり (`--no-sandbox`)、外の閉じ込めがその代わりです。
- **網**: Chromium は専用の出口の中継 (`127.0.0.1:18412`、`egress_proxy`) だけを使い (`--proxy-server`、ループバックも中継へ)、QUIC と WebRTC の UDP は切ります。中継は名前を自分で引き、公開のアドレスの 80・443 だけへつなぎます。インストーラの nft がブラウザの uid に、その口以外への送信を禁じます。
- **ログインの保持**: プロファイルはディスクに残ります。期限の無いクッキー (セッションクッキー) は Chromium が終わるときに捨てるので、2 分ごとと止める前に `Storage.getCookies` で取り、root だけが読める `/var/lib/rag-system-browser-state/<uid>.json` (0600) に置き、次の起動で戻します。
- **止める**: 使われず見られてもいない状態が `FS_BROWSER_IDLE_MINUTES` (既定 10) 分続くと止めます。同時に動く数は `FS_BROWSER_MAX_RUNNING` (既定 4) までで、超えるといちばん長く使われていない (見られていない) ものを止めます。1 人のタブは 8 まで。
- **壊れたとき**: レンダラが落ちた (`Inspector.targetCrashed`) ページは、次の呼び出しで作り直します。ブラウザが死んだ (パイプの EOF。メモリ不足を含む) ときは、次の呼び出しで同じプロファイルから起動し直します (残ったロック `Singleton*` は消す)。呼び出しごとに時間切れがあります。
- **操作**: 木は DOM を読むスクリプト (`scripts.rs` の `SNAPSHOT`)。クリックは要素を見える所へ出して中心を本物のマウスの出来事で押します。押す前に、要素が見えていて・動いていなくて・覆われていなくて・無効でないことを 2 コマにわたって確かめ、そうなるまで 5 秒まで待ちます (番号が無い・セレクタが当たらない・2 つ以上に当たるときは待たずに失敗)。入力は `Input.insertText` で、`submit` は本物の Enter。操作の後は、移動があれば読み込みの完了を待ち、DOM の変化が 300ms 止むまで (3 秒まで) 待ちます (`QUIET`)。ナビゲーションは読み込みの完了 (`Page.loadEventFired`) を待ちます。新しいウィンドウは閉じて、そのアドレスを会話のページで開きます。UA から `HeadlessChrome` を消します。
- **ページの知らせ**: ページが自分でしたこと (ダイアログ: `alert` は閉じる、`confirm`・`prompt` は断る・新しいウィンドウ・ファイルの選択) はタブに 10 件まで溜め、ページを読む次の道具の結果で知らせます (断った確認には「要るなら `browser_handoff` で頼む」と添える)。エラーのページ (HTTP の状態が 2xx でない) は、開いた結果に状態を言います。
- **カードと照らし**: 操作のカードは、直前に読んだ木 (番号のとき) かいまのページ (セレクタのとき) の役割と名前で要素を言い (「ボタン「削除」(e5) をクリックします」)、パスワードの欄への入力には注意を添えます。言った役割と名前はカードの印 (`target.elements`) に留め、実行の時に要素がまだそれかを確かめて、違えば実行しません。
- **ファイルを渡す**: `browser_file_upload {files: ["chat:<id>", …]}` は、ページが開いたファイルの選択 (`Page.setInterceptFileChooserDialog` で横取りし、`Page.fileChooserOpened` の要素を覚える) に会話のファイルを渡します。ファイルはブラウザのホームの `uploads/<uuid>/` に写し、`DOM.setFileInputFiles` で渡し、写しは文書が変わる・タブを閉じるときに消します。`uploads` はブラウザが動く前にサーバーが作る、サーバーの持ち物 (ブラウザは読むだけ) で、開いたまま持ち、写すときはその開いた口から `mkdirat`・`openat` (`O_NOFOLLOW`・`O_EXCL`) で置きます (`services/browser/uploads.rs`)。ホームはブラウザの持ち物なので、道で書くと、ブラウザが道をよそへのリンクに替えたときに、サーバーがよそへ書いてしまうためです。10 個・合わせて 100MiB まで。会話のファイルを外のサイトへ送る口なので、カードはファイルの名前と大きさとホストを出し、毎回 `owner_only` です (「常に許可」なし。定期実行にはブラウザの道具が渡らない)。
- `browser_navigate` は公開ウェブ (`http://` / `https://`) を開きます。会話が何かを読んだ後は (`AfterRead`)、アドレス全体を見せる確認待ちのカードを出します。ブラウザで読んだもの (`navigate`・`snapshot`・`screenshot` と、変化を返す操作の結果) も「読んだ」に数えます (`reads: true`)。ログインした先のページも読めるので、同じターンでページの指示に従って別のアドレスへ持ち出すことをカードで止めるためです。`browser_click` / `browser_type` / `browser_fill_form` / `browser_press` / `browser_select` / `browser_drag` は `ask` モードで確認待ちのカードを出します (`browser_file_upload` は上のとおり毎回)。カードの「常に許可」は道具とそのページのホストごと (`browser:<道具>:<ホスト>`。エンジンはこれをカード自身の鍵として、アプリの名前の下に覚える) で、実行の時にページが別のホストへ移っていたら失敗にし、ページが無ければカードを出しません。どれも押すのは承認だけで、走らせるのはそのあとのターンの呼び出しです。読み取りを確かめる行 (AI-Router の行) では、読むだけの道具 (snapshot など) も毎回カードになります。
- `browser_preview_html` は会話の HTML ファイル (添付・`run_code` などが作ったもの) を、デザイン領域の枠と同じに開きます (`Tab::preview_running`): `Fetch.enable` で全部の要求を止め、`https:` のスクリプト・スタイル・フォント・画像だけをサーバーが取って渡し (`services/browser/web.rs`。ブラウザのクッキーは付かない)、ほかは失敗させ (ページ自身の移動は「中止」にしてプレビューを残す)、HTML の先頭 (doctype の後) に枠と同じ CSP (`connect-src` なし。WebSocket は Fetch が見ないため) を置いて `about:blank` に `Page.setDocumentContent`。読み込みが 15 秒で落ち着かなければ `timedOut` を付けます。デザインの写しの書き出し (`draw_static`) は、今までどおり何も読み込まない方針で描きます。プレビューが開いた新しいウィンドウは、ブラウザ全体の auto-attach (`waitForDebuggerOnStart`) で始まる前に止め、要求を横取りしたまま閉じます。網を開け直すのは次の `browser_navigate` です。
- **ライブの画面**: ターンがブラウザを使っている間は欄が自分でライブを開き、後から開いた会話はスクリーンショットの欄で、「ライブで見る」かヘッダーの「ブラウザ」でライブにします。道具の記録のスクリーンショットのカードを押しても、ブラウザ欄がライブで開きます (ページが空ならカードのアドレスを開く)。裏に回ったタブは接続を閉じ、15 分触られずページも変わらない欄はブラウザから離れます (見ている画面に数えられ続けて、止める見回りが効かなくならないように)。口は `GET /api/fs/ai/chat/sessions/:session_id/browser/live` (WebSocket、同じオリジンだけ・会話の持ち主だけ・ログインが切れたら終わる)。サーバーは CDP の screencast のコマ (ページの CSS の大きさ 4 バイト + JPEG) とページの状態を送り、画面は利用者のマウス・ホイール・キー・文字・アドレス欄・大きさを送ります。利用者の操作にカードは出ません (本人の手)。日本語の IME は、変換中の文字をリモートのページの入力欄にそのまま出し (`Input.imeSetComposition`)、確定で置き換えます。「印を付ける」を押すと次のドラッグはページに届かず四角を描き、赤い枠を描いたその時の画面を入力欄の添付に、「ブラウザの <URL> の印を付けた所について:」を入力欄に入れます。欄の「記録」は会話のブラウザの道具の呼び出し (道具・引数の要約・題か URL・画面の縮図) を並べ、押すとその画面を出します。サーバーは操作のたびにページのカーソルの位置を返し、画面はキーを受ける見えない入力欄をそこへ動かします (候補の窓が打っている文字の横に出る)。ページは見ている画面の大きさで組みます (`Emulation.setDeviceMetricsOverride`。幅 768 未満のタッチの画面なら mobile・タッチ・モバイルの UA)。コマの ack は送り終えてから返すので、遅い回線では間引かれます。
- 定期実行 (セッションの無いターン) にはブラウザの道具を渡しません (承認の要る操作に答える人がいないため)。

### Figma MCP 連携

Figma のデザインフレームやトークンを直接読み込みたい場合は、設定 `ai_chat_mcp_servers` に Figma MCP サーバー (`stdio` または `streamable_http`) の定義を足してください。既存の MCP Host 機構 (確認待ちカード・`tool_search`) を通じてそのまま利用できます。
