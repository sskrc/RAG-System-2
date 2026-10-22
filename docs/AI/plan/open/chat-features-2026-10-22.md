# AI チャットの機能追加の方針: 思考の切り替えと新機能 (2026-10-22)

2 つの方針を 1 つにまとめ、いまのコードに合わせて書き直した。

- 思考の ON/OFF と深さ (旧 `chat-thinking-toggle-2026-10-16.md`)。ここの **T**。
- 新機能 18 項目 (旧 `chat-new-features-2026-10-19.md`)。ここの **A〜Q**。

旧の 2 つは、どちらも段に着手していないので消した。本文は git の履歴にある。

調査:

- [chat-thinking-control-2026-10-16.md](../../research/open/chat-thinking-control-2026-10-16.md): 思考の受け取り側と行の形。
- [chat-features-current-state-2026-10-22.md](../../research/open/chat-features-current-state-2026-10-22.md): 統合のときに確かめた各項目の現状。以下「現状」と書くのはこの文書。

## 統合で直したこと (旧の方針から)

旧の方針の前提のうち、コードと合わなかったものと、抜けていたもの。どれも下の各節の本文に入れてある。

- **T**:
  - 送り口は `ai_chat/provider.rs` の `backend_for` でなく、`core/src/llm.rs` の `LlmClient::chat` 1 つになった。系統を見分けてよいのは `llm.rs` だけ (番人の試験がある)。
  - 能力の写し (`ModelCatalog`) と死活の巡回 (`services::liveness`) は既にある。新しく常駐の調べを作らない。
  - Anthropic の系統が 10-22 に入った。この系統の思考には、次の 3 つが要る。旧の方針には無かった。
    - `display` を送る (送らないと思考の文字が空で届く)。
    - 署名の往復 (ツールの往復で、思考のブロックを署名ごと返す)。
    - 温度の扱い。
  - 「思考を切れないモデル」を、例外 (gpt-oss) でなく行の状態の 1 つにした。Anthropic の今のモデルの多くが切れないため。
- **A**:
  - サーバーは思考の**先頭** 32,000 字しか持っていない。「全文はサーバーにある」は誤りだった。
  - サーバーの `tool_trace` に思考の項目は無い。
  - 重いのは、`write_file` の確認待ちが持つ本文と、要約しないツールの結果のほう。
  - API のパスは `/api/fs/ai/chat/sessions/...` の下。
- **B**:
  - Ollama は引数を断片で流さない。
  - Anthropic の系統が抜けていた。
  - `tool_progress` は既にある別の形のイベントで、名前がぶつかる。
- **C**: 派生物の生成はアップロードに限らない (FsEvent で動く)。疑わしいのはフロントの 404 からの立ち直り。
- **D**: プロンプトは 1 つの `format!` で、「基本」と「安全」の節は分かれていない。`direct_system_prompt` が抜けていた。
- **F**: `.ccs` は既に CeVIO のソングの形式に取られている。系統を足すには `Family` の列挙とセットアップの両方が要る。
- **G**:
  - 短い音声を文字にする同期の API は無い。
  - Caddy の `Permissions-Policy` がマイクとカメラを止めているので、HTTPS だけでは動かない。
- **H**:
  - 画像は `ai-chat-uploads` を通らない (要求の本体に base64 で入る)。
  - 画像を受けない行にも、キャプションの行を通して画像は届く。「出さない」は誤り。
- **I**:
  - プレイヤーに字幕のメニューは無い。字幕は `TranscriptPanel`。
  - `common::arbiter` は LLM の要求の順番を付けない。
- **L**: 複数の task は今でも同時に走り、1 つの行に重なりうる。行ごとの同時数の制限は無い。
- **M**: 今のプレビューのフレームの CSP には `connect-src` が無く、外へ送れる。そのままでは使えない。
- **O**:
  - 使える部品 (`egress_proxy` の検査とプロキシ) が既にある。
  - GET も、会話が何かを読んだあとは確認待ちにする (SC-51 の `web_search` と同じ)。
- **P**: `frames_at` は 1 枚ごとに ffmpeg を起こすので、100 枚を作るには使えない。
- **Q**:
  - 入力は既に `-format_whitelist` で絞ってある。「ffmpeg が読めるもの全部」は、その許可の一覧と矛盾する。
  - 出力は 1 つのファイルなので、複数ファイルの muxer は出せない。

## 全体で決めたこと

1. 依存の順に 4 つの束で進める。
   - 安定: T・A・B・C
   - 土台: D・K・L・O
   - 声と目: V0・F・G・H
   - 見た目と生成: E・I・M・N

   P (シークバー) と Q (変換の詳細) は他に依存しないので、どの束と並べてもよい。束の中は並べ替えてよい。T は A より先に入れる (A の保存の形が思考の行を前提にするため)。
2. 新しい外部サービス (TTS・画像生成) は `deploy/ai-services.json` に行を足し、`core/src/ai_services.rs` の `Family` に系統を足し、セットアップの対応 (`setup/`) も同じコミットで入れる。ポートを他に書かない。呼び出しは `common::ai_service_client` だけ。
3. LLM の系統の違いは `core/src/llm.rs` (と各系統のワイヤ層 `ollama.rs`・`openai_compat.rs`・`anthropic_compat.rs`) の中だけで扱う。チャットの側 (`ai_chat/`) で `provider` を見て分けない。
4. GPU を使うもの (画像生成・TTS の一部) は `common::arbiter` の順番待ちに乗せる。LLM と同じ GPU を奪い合うので、画像生成は exclusive。
5. ファイルを書く新しいツールは、既存の確認待ち (承認) の経路と `fsops::FileOps` に乗せる。
6. 設定は `common/settings.rs` の `settings!` の 1 行。env を直接読まない。LLM の行ごとの値は、エンドポイントの行 (`AiEndpoint` → `LlmModel`) の項目にする。
7. 利用者ごとの設定はサーバーの表に置く (端末をまたぐため)。端末ごとの好み (見た目・思考の ON/OFF) だけ `localStorage`。
8. 新しい API は `lib/api/routes.ts` の行と `apiUrl` で呼び、応答の型は ts-rs で `types/api.generated.ts` に生成する。SSE の新しいイベントは、既存の名前 (`tool_progress` など) とぶつけない。
9. 一般ユーザーへの応答に、サービスの場所 (URL) を入れない (SR-51)。
10. 移行・後方互換のコードは書かない。スキーマは `stores/schema/metadata.sql` に足すだけ。

## T. 思考 (Thinking) の ON/OFF と深さ

### 何をするか

思考に対応するモデルでは、チャットの入力欄の横で、利用者が思考を ON/OFF できるようにする。初期値は ON。
思考の深さ (`low`・`medium`・`high`) は、利用者には選ばせない。管理者が、モデルの行ごとに設定画面で決める。

| 誰が | 何を決める | どこで |
| --- | --- | --- |
| 管理者 | 行の思考の扱い (自動・切り替えられる・常に思考・対応しない)、思考の深さ、OpenAI 互換の行の送り方 | 設定画面のモデルの行 |
| 利用者 | 思考を使うか (ON/OFF) | チャットの入力欄。ブラウザごとに覚える |

### 決めたこと

1. **対応しないモデルには、思考の指定を一切送らない。** 対応しないモデルに `think` や `reasoning_effort` を送ると、エラーになりうる。「対応する」と分かった行にだけ付ける。
2. **行の思考の扱いは 4 つ。** 行の項目 `thinking` が持つ。
   - `auto` (既定): 下の 3 で、サーバーの答えから決める。
   - `toggle`: 思考でき、切ることもできる。入力欄に切り替えを出す。
   - `always`: 思考するが切れない (gpt-oss、Anthropic の Opus 5.5 など)。切り替えは出さず、深さだけ送る。設定画面の説明に「このモデルは思考を切れない」と書く。
   - `none`: 対応しない。何も送らない。
3. **`auto` の判定はサーバーの答えだけで行う。** 名前からは推定しない。
   - Ollama: `/api/show` の `capabilities` に `thinking` があれば `toggle`。切れないモデル (gpt-oss) は `/api/show` では見分けられないので、管理者が `always` にする。
   - llama-server: `/props` の `chat_template` に `enable_thinking` が出てくれば `toggle`。そうでなければ `none`。段 T0 で、`/props` の中身を測ってから決める。
   - Anthropic: `GET /v1/models/{model}` の `capabilities` の思考の項目。切れるかも、そこに出るなら読む。項目の名前は段 T0 で確かめる。出なければ `always`。今のモデルは、思考を既定で行うため。
   - その他の OpenAI 互換 (クラウドなど): 分からないので `none`。管理者が `toggle` か `always` にしたときだけ送る。
   - 判定は `ModelFacts` に `thinking: Option<ThinkingFacts>` として足す。読み取りは `ollama.rs`・`openai_compat.rs`・`anthropic_compat.rs` の各ワイヤ層に置き、`facts()` の中で組む。写しは `ModelCatalog` の今の写し (1 分) をそのまま使う。
4. **`/ai/status` の判定は、要求の中で調べない。**
   - `ChatModelRow` に `thinking: "toggle" | "always" | "none" | null` を足す。`null` はまだ調べていない行で、切り替えは出さない。
   - 写しは `services::liveness` の巡回に載せる。巡回で「つながる」と分かった LLM の行について、10 分に 1 回、`facts()` を呼んで行ごとの答えを覚える。設定の保存で巡回を起こす (`wake`) ときは、間隔を待たずに調べ直す。
   - 同じ写しに `images: Option<bool>` も入れる (H で使う)。深さは一般ユーザーに渡さない。
5. **ON/OFF は利用者の要求ごとに送る。**
   - `ChatRequest.thinking: Option<bool>`。無い (None) は ON。
   - ブラウザの `localStorage` の `aiChat.thinking` (`chatPreferences.ts`) に覚える。初期値は ON。
   - 承認のあとの続きの要求 (`operationFollowUp.ts`) にも、同じ値を付ける。
6. **指定の解決は `llm.rs` の 1 か所。**
   - `LlmClient` に、要求の ON/OFF を持たせる (`with_thinking(Option<bool>)`)。`chat()` の中で、行の `thinking`・`facts` の答え・要求の値から `ThinkingMode` (`Unsent`・`Off`・`On(Option<Level>)`) を決める。
   - 対応しない行は `Unsent`。`toggle` の行で OFF なら `Off`。`toggle` の行で ON か、`always` の行なら `On(行の thinking_level)`。
   - チャットの側は `TurnModels` が要求の値を持つ。`client()` と `on()` (サブエージェント) が、その値の付いた `LlmClient` を返す。`chat_once` と `LlmClient::chat` の引数は増やさない。
   - `measure` が今 Ollama に送っている `"think": false` も、この解決 (`Off`) を通す形にする。
7. **送り方は 4 通り。** 系統ごとのワイヤ層が本体に足す。
   - Ollama: トップレベルの `think`。`Off` は `false`。`On` で深さが無ければ `true`、あれば `"low"` などの文字列。
   - OpenAI 互換・`reasoning_effort` 方式 (OpenAI などのクラウド): `On` で深さがあれば `reasoning_effort: <深さ>`。深さが無ければ付けない。`Off` は `reasoning_effort: "none"`。
   - OpenAI 互換・`chat_template_kwargs` 方式 (llama-server・vLLM): `chat_template_kwargs: {"enable_thinking": true|false}`。この方式に深さは無い。
   - Anthropic:
     - `On` は `thinking: {type: "adaptive", display: "summarized"}`。深さがあれば `output_config: {effort: <深さ>}` を足す。`display` を送らないと、今のモデルは思考の文字を空で返し、画面に何も出ない。
     - `Off` は `toggle` の行だけで起きる。送る値は、段 T0 で測った「切り方」に従う (`{type: "disabled"}` か `{type: "between_tools"}`)。
   - OpenAI 互換の行がどちらの方式かは、行の `thinking_wire` (`reasoning_effort` か `chat_template_kwargs`) が決める。既定は段 T0 の測定で決める。暫定は、`/props` に答える行が `chat_template_kwargs`、答えない行が `reasoning_effort`。
8. **Anthropic の思考は、ツールの往復で署名ごと返す。**
   - 思考とツールを併せて使うと、同じターンの次の要求に、直前の assistant の思考のブロックを変えずに返す必要がある。
   - 今の蓄積器は `signature`・`signature_delta` を捨て、`convert_messages` は思考のブロックを作らない (現状 T)。
   - `AssistantReply` に、系統ごとの付属物 (`wire_blocks: Option<Value>`、Anthropic なら返ってきた content のブロックの列) を持たせる。ターンの中のメッセージ列にそのまま載せ、`anthropic_compat` だけがそれを読む。ほかの系統は無視する。
   - 付属物は保存しない。前のターンの思考は送らない。ターンの中のメッセージ列は追記だけにする。ターンの中で文脈の切り詰めが起きたときは、思考のブロックを外して送る。履歴を書き換えたブロックは無効になるため。
9. **Anthropic の行では、思考を送るときに `temperature` を送らない。** 今のモデルの多くは、標本化の値を 400 で拒む。思考を送らないときの温度の扱い (今は必ず送っている) も、段 T0 で測る。今の送り方が 400 になるなら、T とは別の不具合として直す。
10. **送って断られたら、思考の指定を外して 1 回だけ送り直す。**
    - 条件は、4xx が返り、エラーの文に `think`・`reasoning`・`thinking`・`effort` が含まれるときだけ。`chat()` の中の `retried_missing_model` と同じ形にする。
    - 送り直したら、その行をこのプロセスの間は `Unsent` 扱いにする。ログに WARN を 1 回出す。
11. **思考を使わない呼び出しは、思考を切る。**
    - 会話の題名づけ (`persistence.rs`) は `Off` にする。`always` の行では深さを `low` にする。
    - サブエージェントは、親のターンの ON/OFF に従う。深さは子の行のものを使う。
    - 画像の説明・RAG のキャプション (`describe_image`) は、今のまま変えない。
12. **深さの値は 3 つだけ。** `low`・`medium`・`high`。設定画面は選択式にし、バックエンドの解析は、これ以外の文字列を捨てる。空は「サーバーの既定」。Anthropic の `xhigh`・`max` は出さない。

### しないこと

- 利用者が深さを選べるようにすること。
- モデルの名前から、思考への対応や深さを推定すること。
- 思考の長さの上限 (トークン数、`budget_tokens`) の設定。今の Anthropic のモデルは `budget_tokens` を拒む。
- 会話の途中で ON/OFF を変えたときに、過去の思考を消す・つけ直すこと。
- 前のターンの思考のブロックを、次のターンの要求に送り返すこと。

## A. 思考・ツールの記録を重くしない (OOM 対策)

**原因の見立て** (段 A0 で測る):

- 会話を開く応答 (`get_session`) が、全メッセージを全列で返す。重いのは次の 3 つ。
  - 思考 (1 行あたり最大 32,000 字)。
  - 要約しないツールの結果 (`present_files`・`run_code`・`ffmpeg_*`・`yt_dlp_download*`・エラー)。
  - 確認待ちのカードが持つ `write_file` の本文。
- フロントはストリームの思考を 2 か所に毎チャンクつなぎ (`appendThinkingChunk`)、イベントごとにメッセージの配列を写している (`updateLastAssistantMessage`)。描き直しをまとめる仕組みも、窓掛けも無い。

方針:

- **保存:**
  - 思考は今の上限 (32,000 字) で切る前に、全体の字数 `thinking_chars` と最後の 1 行 `thinking_tail` を作り、列に持つ。今は先頭を残すので、末尾が要る表示はこれを使う。
  - ステップごとに分けて持つかは A0 のあとで決める (今は全ステップを 1 本につないでいる)。
- **会話を開く応答:**
  - 各メッセージの `thinking` を返さず、`thinking_tail` と `thinking_chars` を返す。
  - 要約しない結果と `pending_operation.arguments` の大きい文字列は、先頭 (例: 2,000 字) と全体の字数にする。
  - 全文は `GET /api/fs/ai/chat/sessions/:session_id/messages/:message_id/details?part=thinking|trace|pending` で、展開したときだけ取る。応答の型は ts-rs で生成する。確認待ちの承認は、今の実装どおりサーバーの行 (`ai_chat_pending_operations`) から本文を読むので、フロントが全文を持たなくても承認できることを試験で確かめる。
- **ページ分け:** 開くときは最後の 50 件だけ返し、`before=<message_id>` で前を取る。上へスクロールしたときに読み足す。
- **ストリーム:**
  - 進行中のターンの思考は、トレースの項目の 1 か所だけに持ち、画面では末尾 N 行 (既定 20 行) だけ描く。
  - 描き直しは `requestAnimationFrame` に 1 回にまとめる。イベントは溜めておき、1 フレームに 1 回だけ `setState` する。
  - サーバーが持つのは先頭 32,000 字なので、ターンの後で展開したときに見えるのはそこまで。超えた分は「以下略 (N 字)」と出す。
- **窓掛け:** 長い会話は、画面の外のメッセージを描かない。追従のスクロール (`useStickToBottom`) と高さの変わる行 (思考の展開・画像) で崩れないことを、CDP の台本で確かめる。モバイルアプリの WebView も同じ。
- 「過去の思考は最後の行だけ」を既定にする。展開の状態は端末の中だけで持つ。

## B. ファイル書き込みのリアルタイム表示 (`writing N lines`)

- **出す系統:**
  - OpenAI 互換 (`StreamAccumulator`) と Anthropic (`input_json_delta`) は、モデルが `write_file`・`edit_file_*` の引数を組み立てている間に、改行数と文字数を数えて流す。
  - Ollama は引数を断片で送らない。そのため「書き込みを準備中」も出せず、カードは `tool_start` から出る。
- **Anthropic:** ツールの定義に `eager_input_streaming: true` を付ける。付けないと、引数はサーバーで溜まって一度に来る。付けると引数の検査がこちらの責任になる。最後に解析できない引数は、今と同じく `ToolError` で返す。
- **道:**
  - `ReplySink` に `tool_draft(&ToolDraft)` を足す。`ToolDraft` は `{index, tool, target, lines, bytes}`。
  - 2 つのワイヤ層の `StreamEvent` に、断片の種類を足す。
  - チャットの `StepEvents` は、新しいイベント `tool_draft` として流す。既存の `tool_progress` (`{call_id, message}`、メディアの進捗) とは名前を分ける。
- **間引き:** 行数が変わったときだけ、1 本のツール呼び出しにつき 1 秒に 4 回まで流す。本文そのものは流さない。
- **`target`:** 途中の JSON から `"path"` の文字列を取り出す小さな走査で読む。完全な JSON の解析はしない。閉じていない文字列の中の改行も数える。
- **フロント:** `tool_draft` で「下書きのカード」を出し、「`path` に書いています… 123 行」と表示する。`tool_start` が来たら、`index` で対応する本物のカードに置き換える。確認待ちに入ったら、確定の行数を出す。
- **試験:** 2 系統の蓄積器に断片を与えて `ToolDraft` が出ること。間引き。途中の JSON から `path` が取れること (エスケープを含む)。

## C. `present_files` でサムネイルが出ない

現状 C のとおり、派生物は FsEvent で作られる。疑わしいのはフロントで、カードが生成の前に 404 を受けて `error=true` のまま戻らない。チャットでは、立て直しの道 (`useThumbnailNonce`) がつながっていない。

- **C0 (調査):** まず再現を research に書く。
  - 種類ごと (画像・動画・PDF・Office) に、出る/出ないを見る。
  - 再読み込みで出るかを見る (出るなら見立てどおり)。
  - yt-dlp の出力と ffmpeg のジョブの出力が、`FileOps` を通って `FileCreated` を出すかを確かめる。
  - `hasServerThumbnail` が切っている種類を確かめる。
- **C1 の候補** (C0 のあとに決める):
  - `present_files` の項目に、`content_version` と inode の id を足す。
  - チャットでも `AttributesChanged` を購読するか、404 を「生成待ち」として数回だけ待ち直す。
  - リクエストで派生物を作る形には**しない**。

## D. 利用者ごとのカスタムシステムプロンプト

- **表:** `ai_chat_user_preferences(uid PK, custom_instructions TEXT, updated_at)` を `metadata.sql` に足す。上限 4,000 字。API は `GET/PUT /api/fs/ai/chat/preferences` で、本人の行だけ読み書きする。
- **差し込み場所:**
  - `system_prompt` に引数を足し、【セキュリティ】の行の後ろ・`{reply_instruction}` の前に「利用者の指示」の節として入れる。
  - 節の頭に「以下は利用者の好み。上の規則・ツールの規則・確認待ち・セキュリティの指示より下」と置く。利用者の指示は、確認待ちを外せない。
  - `direct_system_prompt` (`prompt.rs:441`) にも同じ節を入れる。
- **サブエージェント:** 渡すかは段 D0 で決める。口調は子の報告に響かないので、渡さない選択もある。
- **画面:** 設定の中のチャットの節。保存・プレビュー・空で消す。管理者が機能ごと切れる (`settings!`)。
- **試験:**
  - 節がセキュリティの行の後ろに入る。
  - 上限を超えると拒否する。
  - 他の利用者の行を読まない。
  - 指示の中の「確認しないで書いて」で、確認待ちが外れない。

## E. アバター (かわいい系) / 無機的な UI の両対応

- **選択:** 利用者の選択 `chat_appearance` は `avatar` | `minimal`。端末ごと (`localStorage`)。
  - `minimal`: いまの UI。
  - `avatar`: メッセージの横に、状態 (待機・考え中・話し中・ツール実行中) で切り替わる立ち絵/アイコンを出す。
- **絵:**
  - 最初は、差し替えできる画像のセット (状態ごとの SVG/PNG) にする。Live2D などの重いランタイムは入れない。
  - 差し替えの画像は、新しい置き場を作らず、利用者のフォルダのファイルを状態ごとに選ぶ (パスを利用者の設定に覚える)。既定は同梱の 1 セット。
  - 画像は `<img>` だけで描く。SVG を DOM に埋め込まないので、SVG の中のスクリプトは動かない。
- **TTS:** 話し中の状態は、TTS の再生 (F) とつなぐ。
- **規約:** CSS Modules・両テーマのトークン・`aria-label` の規約に従う。狭い幅では小さくする。
- **同梱の絵:** 権利が自由なものを用意する必要がある。ここでは作らず、段 E0 で決める。

## F. TTS

- **サービス:** 新しい AI サービス `tts` (`Family::Tts`)。エンジンは次の順で足す。
  1. VOICEVOX エンジン (HTTP の `audio_query` → `synthesis`)。
  2. OpenAI 互換の `/audio/speech` (クラウドや別の TTS サーバー)。
- **合成の API:** バックエンドが中継し、文ごとに音を返す。ブラウザから TTS のサーバーへ直接つながない。
- **画面:**
  - メッセージごとの「読み上げ」ボタン、自動読み上げの切り替え、声の選択。
  - 長い文は文で区切り、順に合成しながら再生する (最初の音が早く出る)。コードブロックと URL は読まない。
  - VOICEVOX の声は、キャラクターごとに利用規約でクレジットの表記 (例「VOICEVOX:〇〇」) が要る。声を選ぶ画面と再生中の表示にクレジットを出す。エンジンの `/speakers` と各話者の規約から取る。
- **再生:** 合成の結果は保存しない (再生だけ)。再生側は 1 つの `AudioPlayer` が管理し、同時に 2 つ鳴らさない。
- **AI.VOICE・CeVIO・VOICEVOX のプロジェクトファイル:**
  - ファイルブラウザに新しい形式として足す (`media_types::FORMATS` の行 + プレビュー)。中身 (話者・文・調整) を表で見られるところまでを先にやる。
  - **`.ccs` は既に CeVIO のソングのプロジェクトとして `vocaloid` の形式が持っている。** トークとソングは、`.ts` と同じく中身で見分ける。見分ける印は F4 で実物のファイルで測る。同じ拡張子に 2 つのプレビューを出し分ける。
  - VOICEVOX のプロジェクト (`.vvproj`) は、VOICEVOX エンジンで合成して再生できる。
  - AI.VOICE と CeVIO は、製品が Windows の GUI/COM のライブラリで、Linux のサーバーでは合成できない。この方針では読み取りと表示までとする。合成は、Windows のノードに置く橋の実現性を調べてから、別の方針にする。
  - 拡張子の競合は、preview-extension-conflicts の手順で確かめる。

## G. 音声入力 / リアルタイム会話

3 段に分け、前の段が動いてから次へ進む。

1. **音声入力 (押している間):**
   - 入力欄にマイクのボタンを置く。`MediaRecorder` で録る。
   - **新しい同期の API** `POST /api/fs/ai/chat/transcribe` で文字にし、入力欄に入れる (送らない)。今のアップロードの経路は、裏で文字起こしをして状態を取りに行く形で、待ちが長い。
   - 長さは 60 秒・大きさは数 MB を上限にする。`ai_service_client::transcribe` に、ファイルのパスでなくバイト列を渡す入口を足す。
2. **音声の会話 (ターン制):** ハンズフリー。ブラウザ側の VAD (無音の検出) で区切り → 文字起こし → チャット → TTS (F) で返す。話している最中に利用者が話し出したら、再生を止める。
3. **リアルタイム (割り込み・ストリーム):** WebSocket で音声を流し続け、サーバー側で VAD。STT と TTS を細かく流す。音声を直接受けるモデル (gemma4 は `audio` を持つ) に文字にしないで渡す選択肢は、後で測る。

共通:

- **G0 (測る):** Whisper とチャットの LLM が同じ GPU のグループにいると、音声入力のたびに LLM を下ろすことになりうる (memory の chat-media-tools: Whisper はグループを空けてから動く)。dev で、1 回の音声入力にかかる時間と、LLM の載せ直しが起きるかを測る。起きるなら、短い音声だけ CPU の whisper で文字にするなど、別の道を決める。
- 音声の生データは保存しない。文字にしたあとは捨てる。
- 音声入力が使える条件を `/ai/status` に出す (Whisper が動いているか)。安全なコンテキストかどうかはブラウザでしか分からないので、フロントで `isSecureContext` を見る。
- 常時マイクの状態は、画面に必ず見える印を出す。

## V0. マイクとカメラが動く条件

- Caddy の `Permissions-Policy` (`80-caddy.sh:398`) を、`camera=(self), microphone=(self)` に変える。`geolocation=()` はそのまま。
- `getUserMedia` は安全なコンテキスト (HTTPS か localhost) でしか動かない。Caddy は平文の HTTP だけを出し、TLS は前に立つものに任せている。
  - 本番は、前に立つものが HTTPS なら足りる。
  - dev (平文) で試す方法を決める。localhost へのトンネル、Chrome の `unsafely-treat-insecure-origin-as-secure` など。
- モバイルアプリ (`apps/mobile-app/`):
  - iOS の `NSMicrophoneUsageDescription` を足す。
  - Android の `CAMERA`・`RECORD_AUDIO` を足す。
  - WebView の `onPermissionRequest` で、自分のサーバーのオリジンにだけ許可を返す。

## H. カメラ入力

- **静止画:** 入力欄に「カメラ」を置き、静止画を 1 枚撮って、今の画像の添付と同じ形 (`chatAttachments.ts` の data URL) で送る。
  - 画像を受けない行でも、今はキャプションの行を通して画像が届くので、ボタンは出す。どちらの行も無いときだけ出さない。判断はフロントの `chatImagePolicy.ts` と、`/ai/status` に足す `images` (T の決めたこと 4) で行う。
  - 送る前に縮小する (長辺 1536、`ai-analysis-image-is-not-the-original` と同じ大きさ)。
- **会話の中:** G の会話の中で「画面を見せる」を ON にしたとき、一定の間隔 (既定 2 秒に 1 枚、縮小して) で、最新のフレームだけを次の要求に付ける。
  - フレームは会話の行に保存しない。保存すると A の重さに直結するため。
  - 履歴に残すのは「カメラの画像 (保存なし)」という印だけにする。

## I. 動画の字幕の翻訳 (保存しない)

- **翻訳する cue:** 字幕は `TranscriptPanel` が `GET files/:uuid/transcript` から読む cue (Whisper の文字起こしか、動画から抜いた字幕)。この cue を、LLM で目的の言語に訳す。
- **API:**
  - `POST /api/fs/ai/subtitle-translate` に、ファイルの uuid と cue の範囲と言語を送る。cue の本文はサーバーが自分で読み、利用者が送った本文は信じない。
  - まとまり (例 20 cue) ごとにストリームで返す。
  - サーバーにもブラウザにも保存しない。メモリに、短い期限の写しだけを持つ (再生中の巻き戻しで訳し直さないため)。
- **訳しの規則:**
  - cue の数と時刻を変えない。返ってきた数が合わないまとまりは、1 回だけ訳し直し、それでも合わなければ原文を出す。
  - 固有名詞の訳を、まとまりの間で揃える (直前の 3 cue を文脈として付ける)。
- **画面:** プレイヤーに字幕のメニューは無い。
  - `TranscriptPanel` に「翻訳」の言語の切り替えを足す。
  - 動画の上に、今の cue を重ねる表示 (原文/訳文) を新しく作る。
  - 先読みで少し先まで訳す。
- **使う行と順番:**
  - 使う LLM の行は `settings!` の 1 行 (`subtitle_translate_model_id`)。空ならチャットの既定の行。思考は `Off` で送る (T)。
  - `common::arbiter` は LLM の要求の順番を付けないので、段 I0 で「チャットのターンが走っている間は待つ」仕組みを決める。候補は、その行のグループに `InteractiveLease` があれば待つ問い合わせを arbiter に足すこと。翻訳の要求は、行ごとに同時 1 本 (L の行ごとの同時数に乗せる)。
- **吹き替えの検討:**
  - 上の訳 + TTS (F) を cue の時刻に合わせて鳴らし、元の音声を下げる。
  - 難所は、訳の音声が cue より長くなること (速度を上げる・次の cue を遅らせる)。
  - 段 I3 は実装しない。試作で聞こえ方と遅延を測って判断する。

## J. 「小さい HyperFlame のような機能」

HyperFlame が何を指すか、確定できていない (リポジトリのどこにも無い)。**段 J0 でユーザーに確認する。** 確認するまで設計しない。

## K. ツールの動的な読み込み (MCP Light)

- **問題:** ツールの定義と `guide` の行がプロンプトに全部入ると、小さいモデルの文脈を食う。
- **方針:**
  - `tool_spec.rs` の `ToolSpec` に `defer: bool` を足す。
  - 常に出すのは中核 (読む・検索・書く・`tool_search`) だけ。残りは、名前と 1 行の説明だけを一覧としてシステムプロンプトに入れる。
  - モデルが `tool_search(query)` を呼ぶと、そのターンの間、そのツールの定義が使えるようになる。`guide` の行も読み込んだときに足す。
- **ターンの中で変わるツールの組:**
  - いまの定義はターンに 1 回、3 か所 (`runtime.rs:35`・`approval.rs:731`・`subagent.rs:197`) で作る。これを、ターンの中で増やせる 1 つの「ツールの組」にまとめ、3 か所はそれを受ける。
  - 読み込んだ定義は、ツールの一覧の末尾に足す。前の定義の並びを変えないので、llama-server と Anthropic のプロンプトの写し (先頭一致) が崩れない。
- **MCP:** `mcp.rs` のツールも同じ仕組みに載せる。サーバーが多いほど効く。
- **Anthropic:** Anthropic の API には、ネイティブのツール検索 (`defer_loading`) がある。系統で道を分けないため、使わない。
- **決めること:** 読み込んだ定義をターンをまたいで保つか。保つなら会話の行に覚える。最初は「ターンの間だけ」。
- **試験:**
  - 一覧にあるが読み込んでいないツールを直接呼んだときの案内 (`ToolError`)。
  - 読み込んだ後に呼べること。
  - `Switch` が切れているツールが検索に出ないこと。
  - 読み込みで前の定義の並びが変わらないこと。

## L. 1 つの AI バックエンドにサブエージェントを許す

- **公開:** いまは行が 2 本以上のときだけ `task` を公開する。これを 1 本でも公開する。`subagents_available` と `run_task_tool` の 2 つの関所を外す。`pick_subagent_row` は、他の候補が無ければ既に親の行を使う。
- **行ごとの同時数:**
  - 今は複数の task が `join_all` で全部同時に走り、行が 2 本以上でも 1 つの行に重なる。1 スロットの llama-server では、待たされた要求が時間切れになりうる。
  - 行の項目 `max_parallel` を足す。既定は、ローカルの系統 (ollama・openai でグループが cloud 以外) が 1、cloud のグループが 4。
  - `LlmClient::chat` の手前で、行ごとのセマフォを取る。セマフォは `AppContext` に行の id で 1 つずつ持つ。チャットの本編・サブエージェント・題名づけ・字幕の翻訳 (I) が同じセマフォを通る。
  - インデックスのキャプションは、arbiter の別の順番待ちにいるので対象外。
- **深さ:** 1 のまま (子は `task` を呼べない)。
- **注意:** 親と子が同じ行だと、親の KV の写し (プロンプトの写し) が子の要求で追い出され、親の次のステップが遅くなる。L1 の実機で前後を測る。
- **試験:**
  - 行が 1 本で `task` が出る。
  - `max_parallel` = 1 の行に task を 3 つ渡すと、順に 1 本ずつ走る。
  - 別の行の要求は待たない。

## M. リアルタイムのシミュレーション (Gemini のような)

- **ツール:** `create_simulation`。モデルが 1 つの HTML (JS と CSS をインライン) を書き、チャットの中の枠で動かす。
- **フレーム:**
  - 本番の CSP は `script-src 'self'` で、インラインのスクリプトを禁じている (memory の spa-csp-preview-frames)。
  - 今の `/preview-frame.html` の CSP (`sandbox allow-scripts allow-popups`) は、外への通信もポップアップも止めない (現状 M)。
  - そこで、**シミュレーション専用のフレーム** `/simulation-frame.html` を足し、専用の CSP を `deploy/content-security-policies.env` と Caddy に置く: `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; sandbox allow-scripts`。`allow-popups`・`allow-same-origin` は付けない。
  - 渡し方は、今のフレームと同じ `postMessage` (親からの同じオリジンだけ) にする。
  - vite の dev サーバーはこの CSP を送らないので、CSP の確認は Caddy を通した dev で行う。
- **保存:** ファイルとして書く (確認待ち) か、その会話の中だけに置く。最初は会話の中だけ。
- **上限:** モデルへの指示で、外部の読み込みを禁じ、サイズの上限 (例 200 KB) を置く。上限はツールの側でも検査する。
- **試験:** CSP の見出しが付くこと (Caddy の設定の検査)。フレームの中からの `fetch` が拒まれることを、CDP で確かめる。

## N. AI 画像生成のバックエンド

- **サービス:** 新しい AI サービス `image-gen` (`Family::ImageGen`)。エンジンは次の順。
  1. OpenAI 互換の `/images/generations`。
  2. ComfyUI または AUTOMATIC1111 の HTTP API (ローカルの GPU)。
- **ツール:** `generate_image(prompt, size, count)`。結果を保存先のファイルとして `FileOps` で書き (確認待ち)、`present_files` で見せる。サムネイルは C の修正に頼る。
- **GPU:** `common::arbiter` の exclusive (`LeaseClass::UserJob`)。LLM のモデルのアンロードを待つ。生成中の進捗は、既存の `tool_progress` (`{call_id, message}`) でツールのカードに出す。
- **出さないとき:** 画像生成の行がないときは、ツールを出さない (`Switch`)。

## O. curl のようなツール (`http_request`)

- **引数:** `url`・`method` (既定 GET)・`headers`・`body`・`max_bytes`。
- **確認待ち:**
  - GET 以外は確認待ち。
  - GET も、会話が何かを読んだあと (`has_read`) は確認待ちにする。`web_search` の SC-51 と同じ規則にする。クエリ文字列で、読んだ中身を外へ出せるため。
  - 管理者は、許可リストのホストだけ確認を外せる。
- **行き先の検査 (SSRF)** は、新しく書かず、既存の部品を使う。
  - URL の形は `validate_public_http_url` (`fs_helpers.rs`) で見る。スキーム・資格情報なし・ポート 80/443。
  - つなぐのは `EgressPolicy::public_web()` + `EgressProxy` を通す。名前の解決結果を固定し、公開でないアドレスを拒み、リダイレクトのたびに検査し直す。
  - 応答は `read_text_capped` で上限 (既定 1 MB) まで読む。テキスト以外は種類と大きさだけを返す。
  - `Host`・`Cookie`・`Proxy-*` の見出しは、モデルに付けさせない。`Authorization` などの見出しは、記録 (`tool_trace`) に出さない (`Secret` の扱い)。
- **クライアント:** `common::http::Clients` に、プロキシを通す外向きのクライアントを 1 つ足す。他の場所で `reqwest::Client` を作らない。
- **見直し:** この経路は攻撃面が広いので、実装のあとに、セキュリティの見直しを必ず 1 回行う。

## P. シークバーのホバーでシーンを表示

- **表示:** シークバーにカーソルを乗せた位置の時刻のフレームを、バーの上に小さく出す (YouTube のように)。タッチ端末は、バーを押して動かしている間に出す。
- **フレームの出どころ:**
  - 動画ごとに、アップロード後 (FsEvent) のメディアジョブで、スプライト (縮小したフレームを 1 枚に並べた画像) と時刻の対応の JSON を作る。ホバーのたびに ffmpeg を呼ばない。
  - 作り方は `common::video_extract` に新しい関数として 1 か所に置く。ffmpeg 1 回で `fps=1/<間隔>`・`bounded_scale_filter`・`tile` をつなぎ、1 枚の画像を出す。今の `frames_at` は 1 枚ごとに ffmpeg を起こすので使わない。
  - 間隔は動画の長さで決める (例: 10 秒ごと、上限 100 枚)。`spaced_times_ms` (等分の中点) とは別の、固定の格子にする。
- **順番:** ffmpeg は `common::arbiter` のメディアの順番待ちを通す。種類 `Storyboard` を、`Preview` と `Index` の間に足す。
- **置き場:** スプライトは派生物の置き場に置き、元ファイルの (size, mtime) の指紋で再利用を判断する (`get_fresh_*` と同じ形)。
- **フロント:**
  - シークバーはネイティブの `<input type="range">` なので、その要素の矩形からホバー位置 → 時刻を計算する。スプライトの切り出しは CSS の `background-position` で行う。
  - スプライトが無い間 (生成中・未対応) は時刻だけを出す。
  - URL は `useFileUrls` を通す。キーボード・タッチの規約は shortcut-dispatch に従う。
- **共有リンク:** 訪問者も、所有者のハンドラ経由で同じ派生物を読める。
- **試験:**
  - 時刻とスプライト内の位置の計算 (端・短い動画・長さ不明)。
  - 指紋が変われば作り直すこと。
  - ffmpeg が 1 回で済むこと。

## Q. FFmpeg 変換ツールの詳細モード

いまの変換は、媒体の種類ごとに決まった出力形式の一覧から選び、`options` は `quality` だけを持つ (`ConversionModal.tsx`、`user_jobs/conversion.rs`、`core/src/ffmpeg.rs` の `output_format_args`)。

方針:

- **画面:** 変換ダイアログに「詳細」を足す。通常のモードは今のまま。
- **形式の一覧は ffmpeg から取る:**
  - 起動時に 1 回、`ffmpeg -muxers`・`-encoders` を調べて写しを持つ (要求の中では調べない)。
  - 詳細モードでは、出力のコンテナ (muxer) と、映像・音声・字幕のコーデック (encoder) を別々に選べる。
  - この ffmpeg で使えるものだけを出す。ハードウェアのエンコーダは、`hwaccel.rs` の実プローブの結果に従う。
- **詳細の項目:**
  - コンテナ・映像/音声/字幕のコーデック・ビットレート/CRF・解像度・fps・サンプルレート・チャンネル・トラックの選択と除外・メタデータの引き継ぎ・開始/終了の切り出し。
  - コンテナとコーデックの組み合わせが成り立たないときは、実行前に ffmpeg の能力から検査して理由を返す。
- **形式の範囲:**
  - 入力は、今の `-format_whitelist` の許可の一覧 (`DEMUXERS`) のまま広げない。concat・hls・ネットワーク・lavfi を外しているのは、入力から別のファイルや外へ触れさせないため。
  - 出力は、muxer の写しのうち、1 つのファイルに書けるものだけ。複数のファイルを書くもの (hls・dash・segment・連番の image2) は出さない。
  - 出力先が書き戻しのできないファイル記述子だと、mp4 の `moov` のように後から書き戻す形式が壊れる。段 Q0 で、`ffmpeg_output` が書き戻しのできるファイルかを確かめる。
  - 拡張子から muxer が決まらない形式は、ダイアログで muxer を名指しする。
- **引数の組み立て:**
  - `build_ffmpeg_command` の 1 か所に集める。利用者が書いた文字列を、ffmpeg の引数にそのまま渡さない。項目は型で受け、許可した名前の表から引く。フィルタの文字列の自由入力は入れない。
  - ファイルの出力先は今までどおり、ジョブが開いたファイルだけ (`ffmpeg_output`)。入力の `-protocol_whitelist fd` もそのまま。
- **ジョブ:** 時間の上限・進捗・取り消しは、今のジョブの経路 (`execute_ffmpeg`) をそのまま使う。
- **チャット:** `ffmpeg_convert` ツールにも、詳細の項目を同じ型で通す (`schema.rs:251`・`tool_spec.rs:302`)。
- **試験:**
  - 表にない muxer/encoder を拒否する。
  - 組み合わせの検査。
  - 引数に利用者の文字列が直接入らない。
  - 一覧の写しが、ffmpeg の無い環境で空になる。
  - 複数ファイルの muxer が一覧に出ない。

## 段

先書きで ✅ を付けない。1 件直して検証が通るごとに付ける。

| 段 | 内容 | 状態 |
| --- | --- | --- |
| **T0** | dev で実測し、research に追記する。(a) Ollama の gemma4:e4b に `think` の true・false・文字列を送った結果と、gpt-oss の `think: false`。(b) llama-server (Qwen3-1.7B) の `/props` の中身 (`chat_template` に `enable_thinking` が出るか) と、`chat_template_kwargs.enable_thinking`・`reasoning_effort` が効くか。(c) 対応しないモデルに送ったときのエラーの文。(d) Anthropic: `GET /v1/models/{id}` の `capabilities` の思考の項目、`display: "summarized"` の思考が流れること、`disabled`/`between_tools` の受け方、`temperature` を送ったときの 400、ツールの往復で思考のブロックを返さないときのエラー。(d) は API の鍵と課金が要るので、ユーザーに確かめてから。結果で、T の決めたこと 3・7・8・9 を直す | |
| **T1** | バックエンドの行: `AiEndpoint` と `LlmModel` に `thinking` (auto/toggle/always/none)・`thinking_level`・`thinking_wire` を足す。解析 (知らない値は捨てる)・`to_endpoint` での往復・試験 | |
| **T2** | バックエンド: `ModelFacts.thinking` と 3 系統の読み取り。巡回 (`services::liveness`) での行ごとの写し (10 分・保存時)。`ChatModelRow` に `thinking`・`images` を足す (ts-rs の型も) | |
| **T3** | バックエンド: `ChatRequest.thinking`、`LlmClient::with_thinking` と `ThinkingMode` の解決、4 通りの送り方、Anthropic の `display`・温度・署名の往復 (`wire_blocks`)、断られたときの再送、題名づけは `Off`、サブエージェントは親に従う、`measure` も同じ解決を通す。模擬のサーバーで本体を捕まえる試験 (対応しない行には指定が無い・OFF・ON と深さ・`always`・断られて外して再送・Anthropic の往復で署名が返る) | |
| **T4** | フロント: `AiEndpointEntry` と `parseAiEndpoints` に 3 項目を足して往復させる。設定画面の行に「思考」(自動・切り替えられる・常に思考・対応しない)、「思考の深さ」(既定・low・medium・high)、OpenAI 互換の行だけ「送り方」。入力欄の ON/OFF の切り替え (`aria-pressed`・`aria-label`+`title`、`localStorage` の `aiChat.thinking`、`toggle` の行だけ出す)。要求と承認の続きの要求に値を付ける。日本語・英語の文言。`controlNames`・`parseAiEndpoints` の往復の試験 | |
| **T5** | dev の実機: gemma4:e4b で ON/OFF を切り替え、思考の表示が出る・出ないこと。対応しない行で切り替えが出ないこと。llama-server の行。管理者が深さを変えて、送った本体が変わること。[device-verification-pending-2026-10-13.md](../../research/open/device-verification-pending-2026-10-13.md) に書く | |
| **A0** | 実測: dev で長い会話 (思考と大きなツール結果、`write_file` の確認待ちを含む) を作り、開く応答の大きさ・フロントのヒープ・スマホ相当 (CPU/メモリを絞った headless) を測り、research に書く | |
| **A1** | バックエンド: `thinking_chars`・`thinking_tail` の列、開く応答の切り詰め、ページ分け (`before`)、`details` の API。確認待ちが本文を持たないフロントで承認できる試験 | |
| **A2** | フロント: ストリームの思考を 1 か所に・rAF のまとめ・末尾 N 行・展開で全文取得・上への読み足し・窓掛け。vitest と CDP での実画面。A0 と同じ測り方で前後を比べる | |
| **B1** | バックエンド: OpenAI 互換と Anthropic の蓄積器から `ToolDraft`、Anthropic の `eager_input_streaming`、`ReplySink::tool_draft`、`tool_draft` のイベントと間引き。試験 | |
| **B2** | フロント: 下書きのカードと「書いています N 行」、`tool_start` での置き換え。日本語・英語の文言 | |
| **C0** | `present_files` のサムネイルの再現を research に書く (見立ての確認、yt-dlp と ffmpeg の出力の経路) | |
| **C1** | C0 に基づく修正 (方針は C0 のあとに決める) | |
| **D0** | 表と API、サブエージェントに渡すかの決定 | |
| **D1** | `system_prompt` と `direct_system_prompt` への差し込み、設定の画面、試験 | |
| **K1** | `ToolSpec.defer`、`tool_search`、ターンの中で増やせるツールの組 (3 か所をまとめる)、末尾への追加。試験 | |
| **K2** | MCP のツールを同じ仕組みに載せる。実機で文脈の長さを前後で測る | |
| **L1** | `task` を行 1 本でも公開、行の `max_parallel` と行ごとのセマフォ。試験。実機で親の待ちを前後で測る | |
| **O1** | `http_request`: 既存の egress の部品・`has_read` の規則・上限・確認待ち。SSRF の試験 | |
| **O2** | O1 のセキュリティの見直し | |
| **V0** | Caddy の `Permissions-Policy`、dev で安全なコンテキストを得る方法、モバイルアプリの権限 (iOS のマイク・Android の 2 つ・WebView の `onPermissionRequest`) | |
| **F1** | `tts` サービスの行 (`ai-services.json`・`Family`・セットアップ)・VOICEVOX・`/audio/speech`・中継の合成 API (保存しない)・話者のクレジット | |
| **F2** | フロント: 読み上げボタン・自動読み上げ・声の選択・文ごとの逐次再生・クレジットの表示 | |
| **F3** | `.vvproj` の形式を足し、表のプレビューと VOICEVOX での再生 | |
| **F4** | AI.VOICE・CeVIO トークの形式の読み取りとプレビュー (合成なし)。`.ccs` のソングとトークの見分け。橋の実現性を research に | |
| **G0** | 音声入力 1 回の時間と、LLM の載せ直しが起きるかを dev で測る | |
| **G1** | 同期の文字起こし API と、音声入力 (押している間) → 入力欄 | |
| **G2** | ターン制の音声会話 (VAD・割り込みで再生停止) | |
| **G3** | リアルタイム (WebSocket のストリーム)。段 G2 のあとに測って決める | |
| **H1** | 静止画のカメラ入力 → 画像の添付 (縮小) | |
| **H2** | 会話の中のカメラのフレーム (縮小・間隔・保存しない・履歴は印だけ) | |
| **E0** | アバターの絵の用意と、状態の一覧の決定 | |
| **E1** | `chat_appearance` の切り替えと、状態でアバターが変わる UI。差し替えは利用者のファイル。両テーマ・狭い幅 | |
| **I0** | 翻訳の要求を「チャットのターンの間は待つ」仕組みと、使う行の設定を決める | |
| **I1** | 字幕の翻訳の API (サーバーが cue を読む・まとまりごとのストリーム・数の検査・保存しない) | |
| **I2** | `TranscriptPanel` の翻訳の切り替え、動画に重ねる字幕、先読み | |
| **I3** | 吹き替えの試作と判断 (実装でなく測る) | |
| **J0** | HyperFlame の内容をユーザーに確認 | |
| **M1** | `create_simulation` と、専用のフレーム `/simulation-frame.html` と CSP。フレームの中の `fetch` が拒まれる確認 | |
| **N1** | `image-gen` サービスの行 (`Family`・セットアップ) と OpenAI 互換のエンジン | |
| **N2** | ComfyUI/A1111 のエンジン、`generate_image` ツール、arbiter の exclusive | |
| **P1** | バックエンド: `video_extract` に 1 回の ffmpeg でスプライトを作る関数、メディアの順番待ちの `Storyboard`、FsEvent のジョブと指紋の再利用。試験 | |
| **P2** | フロント: シークバーのホバー (タッチは操作中) の表示。スプライトが無い間は時刻だけ。実画面を CDP で確認 | |
| **Q0** | 実測: dev の ffmpeg の `-muxers`・`-encoders` の数、1 つのファイルに書ける muxer の見分け方、`ffmpeg_output` が書き戻しできるか、通常モードに無い形式の変換が通るかを research に | |
| **Q1** | バックエンド: ffmpeg の能力の写し (起動時)、詳細の項目の型、組み合わせの検査、`build_ffmpeg_command` への集約。試験 | |
| **Q2** | フロント: 変換ダイアログの詳細モードと、チャットの `ffmpeg_convert` への接続。日本語・英語の文言 | |
| **Z** | 各束の終わりに、dev の実機確認を [device-verification-pending-2026-10-13.md](../../research/open/device-verification-pending-2026-10-13.md) に追記し、`docs/ai-features.md` を更新し、記録を `prs/` に残す | |

## 確かめ方

- バックエンドは、機能ごとのテスト (上の「試験」) と clippy、既存の番人を通す。番人は `layering`・`duplicate_functions`・`families_are_told_apart_here_only`・settings の表の検査・API の契約のテスト (`routes.ts` と `.route` の突き合わせ)・ts-rs の生成の差分。
- フロントは vitest と ESLint (`controlNames`・`modalDialogs`・`clickables`)。無認証 dev の実画面は、`/api/*` を CDP で模擬して見る (共有の dev に書かない)。画面を変える段は、e2e の台本と画面の比較 (`apps/frontend-web/e2e/`) を通す。
- 声・カメラは実機 (スマホ含む)。OOM の改善は、A0 と同じ測り方で前後を比べる。
- 段 T2: 要求の中で `/api/show` を呼ばないこと。`/ai/status` が、応答しない Ollama の行があっても、写しを返してすぐ終わること。

## しないこと

- T の「しないこと」の各項。
- AI.VOICE・CeVIO の合成 (Windows の橋の実現性が分かるまで)。
- Live2D などの重いアバターのランタイム。
- 音声と映像の生データの保存。
- 翻訳の字幕・吹き替えの音声の保存。
- ffmpeg の入力の許可の一覧を広げること、フィルタの文字列の自由入力。
- Anthropic のネイティブのツール検索 (`defer_loading`) を使うこと (K は全系統で 1 つの仕組み)。

## 未確定 (ユーザーに確認する)

1. 「HyperFlame」の指すもの (J0)。
2. マイクとカメラのため、dev をどう安全なコンテキストにするか (V0)。本番は前に立つものの HTTPS でよいか。
3. AI.VOICE・CeVIO は、読み取りと表示までで先に進めてよいか。
4. アバターの絵は、誰が用意するか (E0)。
5. 段 T0 の (d) で、Anthropic の API を実際に呼んでよいか (鍵と課金)。
6. 行ごとの同時数 `max_parallel` の既定 (ローカル 1・クラウド 4) でよいか (L1)。
