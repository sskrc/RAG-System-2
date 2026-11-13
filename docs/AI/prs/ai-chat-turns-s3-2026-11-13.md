# チャットのターンをチャットサーバー (ai-chat) へつなぎ替えた (S3、2026-11-13)

方針は AI-Router のリポジトリの `chat-product-split-2026-11-07.md` の S3 の行です。前の段は [ai-chat-settings-s1-2026-11-12.md](ai-chat-settings-s1-2026-11-12.md) (設定 3 行) と [ai-assets-s2-rn12-2026-11-13.md](ai-assets-s2-rn12-2026-11-13.md) (資産の取り込み) で、この段の仕事の一覧は S2 の記録の「S3 に送ること」です。線の上の取り決めは ai-chat の `docs/chat-protocol.md` です。

チャットのターンは、AI-Router のターン API でなく、チャットサーバーの `/v1/turns` で動きます。AI-Router を直に叩くターンの道は消しました。互換の読み手・旧名の受け口・移行のコードはありません (利用者の方針、2026-11-13)。

## 何が変わったか

```
画面 ──POST /api/fs/ai/chat──▶ backend (ai_chat/chat_turn.rs) ──POST /v1/turns──▶ チャットサーバー ──▶ AI-Router か外部 API
     ◀── SSE (画面の出来事) ──          ◀── SSE (ターンの出来事)・host_tool_call ──
                                         ──POST /v1/turns/{id}/host-results──▶
```

| 仕事 | 前 | 今 |
| --- | --- | --- |
| ターン・流れ・ツールの結果・カードの答え・停止 | AI-Router の `/v1/turns` (`ai_router_client`、`airs_` の短いトークン) | チャットサーバーの `/v1/turns` (`services::chat_server`、`aics_` の短いトークン) |
| ターンのファイル (画像・録音を渡す、道具が作ったものを取り込む) | AI-Router の `/v1/files` | チャットサーバーの `/v1/files` (利用者の短いトークンで) |
| モデルの一覧 (`/ai/status`) | AI-Router の `capabilities` の LLM の行と束 | チャットサーバーの `capabilities.rows` |
| 「できること」 | 無し (S2 で断るようにした) | `GET /api/fs/ai/chat/capabilities` (チャットサーバーの `capabilities`) |
| ツールの方針の提供元 | `builtin:files`・`builtin:photos` (AI-Router の `ai-contract`) | `app:files`・`app:photos` (RAG-System 自身の分類、rag-core) |
| 音声入力の文字起こし・画像の説明 | AI-Router (利用者ごとの `airs_`) | 変えていない (`ai_chat/router_user.rs` に分けた) |

索引・写真・ジョブ・読み上げが AI-Router を使う道は、変えていません。

## 判断と理由

### 1. Rust からチャットサーバーを呼ぶ手段: RAG-System の中のクライアント

ai-chat の Release の crate は `ai-host-contract` (取り決めの型) だけで、Rust のクライアントはありません。3 つを比べました。

| 案 | 良い所 | 悪い所 |
| --- | --- | --- |
| A. `ai_router_client::RouterClient` を `ai_chat_url` に向ける | 書く量が最も少ない (線の上の形は今ほぼ同じ) | A1 で AI-Router から `turns`・短いトークンが消えると無くなる。誤りの文が「AI-Router」。`X-AI-End-User` を書けない。番号 0 からの `after`・`Retry-After` の読み方・誤りのコードの表が合わない。AI-Router のトークンとチャットサーバーのトークンを同じ型が持つ |
| B. RAG-System の中に小さなクライアントを置く (`services/chat_server/`) | 今すぐ作れる。URL の道とトークンを出さない決まりを、このアプリの番人で守れる | 取り決めが変わると、ai-chat の Release を上げるたびにこちらを手で合わせる (型は `ai-host-contract` から取るので、ずれるのは道と誤りの表) |
| C. ai-chat に Rust のクライアントの crate を足して Release に載せる | 取り決めの持ち主が 1 つ。2 つ目の Rust の呼び手 (DiscordMCP など) が同じものを使える | ai-chat の変更と Release が要る (この段は ai-chat を読むだけ) |

**B にしました。** 完成品としては C が上です (取り決めの番人 `check-protocol.py` の隣に Rust のクライアントがあるべき)。B のモジュールは `reqwest::Client` と `ai-host-contract` だけに依る形 (設定を読むのは `mod.rs` の `configured` だけ) なので、そのまま ai-chat へ移せます。**親に返すこと**: ai-chat に `ai-chat-client` を足すなら、`services/chat_server/{client,error,turns,files,tokens}.rs` が元になります。

置き場は `ai_chat/` でなく `services/chat_server/` です。死活の巡回 (`services::liveness`) が聞き、`/system/services` と設定の画面が読むので、`ai_chat` より下の層に要ります (層の検査 `layering`)。`ai_chat_url`・`ai_chat_token` を読むのは `services/chat_server/mod.rs` の `configured` (と、どちらが足りないかを言う `missing_of`) の 1 か所です。

### 2. トークン: 利用者ごとの短いトークン (`aics_`) で頼む

C5 の注記の 2 つの案 (短いトークンに `narrow.skip_confirmation` を書く / アプリのトークンで `end_user` を名指す) のうち、**短いトークン**にしました。

- **利用者の分離をチャットサーバーが守る。** アプリのトークンは、どの利用者も名指せて、自分が始めたどのターンにも触れます (`docs/chat-protocol.md` 2.3)。短いトークンで始めたターン・置いたファイル・出たカードは、その利用者の短いトークンでしか触れず、別の利用者を名指すと `403 end_user_mismatch` です。RAG-System の側の取り違え (id の渡し間違い) が、利用者をまたぐ読み書きにならず、断られます。ターンの本文にも `end_user` を書くので、トークンと本文が食い違えば断られます。
- **画面は backend だけを呼ぶ**ので、短いトークンはブラウザに渡りません。backend のメモリにだけあります (DB・ログ・誤りに出ない)。S1 の「次の段へ」の「ブラウザへ渡すのは短い方」は、渡す先が無くなりました。
- **アプリのトークンが運ぶもの**: 短いトークンを作る・取り消す・`capabilities` を聞く、の 3 つだけです (試験 `a_turn_is_asked_of_the_chat_server_…` が、模擬のサーバーが見た道とトークンで確かめる)。
- **寿命と作り直し** (`services/chat_server/tokens.rs`): 30 分、残り 2 分で作り直し、401 でも 1 回だけ作り直してその呼び出しをやり直します。ターンがトークンの期限より長く走ったときは、期限のあとの `host-results`・流れの読み直し・停止が 401 になり、その場で作り直した新しいトークンでやり直します (チャットサーバーは、期限が来ただけのトークンで始めたターンを止めず、同じ利用者の新しいトークンを受ける)。模擬のサーバーでは確かめましたが (`a_short_token_that_ended_is_made_anew_and_the_turn_starts`・`tokens.rs` の試験)、28 分をまたぐ実物のターンは S4 で見ます。
- **置き換えた古いトークンは取り消しません** (レビューの B1)。初めの実装は、作り直すときに古いものを取り消していました。チャットサーバーは歩みとツールの前ごとにトークンの行を見るので、取り消すと、そのトークンで始めた走っているターンが、答えも誤りも無く終わります (残り 2 分の作り直しは、ターン自身の `host-results` の呼び出しが引き金になる)。今は期限に任せ、取り消すのは全端末ログアウトだけです。幅 (`skip_confirmation` の有無) ごとに 1 つずつ覚えるので、幅が行き来しても作るのは 2 つまでです。利用者あたりの上限 (`session_tokens_per_user`、既定 32) に当たると、作るのを断られ (`429 too_many_session_tokens`)、その文を画面に出します。場所を空けるための取り消しはしません。利用者ごとの枠に非同期のロックを持ち、「見る」と「作る」を 1 つの歩みにしています: 期限前でも 401 でも、同時の要求は 1 つのトークンを分け合います (SDK の `SessionTokens` の罠)。`forget(利用者)` はほかの利用者を残します。別のサーバー・別のアプリのトークンで作ったものは、ほかのサーバーへ送りません。サーバーが「別の利用者のもの」と答えたトークンは使いません。
- **`skip_confirmation`**: 短いトークンは「書かなければ `false`」なので、いつも書きます。値は、巡回が最後に聞いたアプリのトークンの `capabilities.token.skip_confirmation` です (分からなければ `false`)。`true` で頼んで `narrowing_widens` で断られたら (方針が後から狭められた)、`false` で作り直します。広げて作ることはしません。
- **確認を省くターン**: 画面の「フルアクセス」と「常に許可」は、短いトークンが `skip_confirmation` つきで作れたときだけ送ります (フルアクセスは、さらに `ai_chat_full_access_enabled`)。作れなければ送らず、ターンは 1 件ずつ確認します。送ると `403 approval_mode_not_allowed` でターンごと断られるので、**安全側 (確認する側) に倒して動く**形です (`chat_turn::Approval`)。
- **取り消し**: 利用者を全部の端末からログアウトさせる (`end_sessions_of`) と、その利用者の短いトークンをチャットサーバーで取り消します (`DELETE /v1/session-tokens?end_user=`)。チャットサーバーの側で走り続けているターンが、次の歩みの前に止まります。

失うもの: 短いトークンを作る数は、アプリのトークンの `rate_per_minute` と利用者ごとの `session_tokens_per_user` (既定 32) に数えられます。backend を 30 分に 32 回再起動すると、その利用者は期限が来るまで作れません (`429 too_many_session_tokens` を画面に出す)。

### 3. カード: 「出すか」はチャットサーバー、「何が動くか」は RAG-System

責任の分け方は変えていません (`ai_chat/chat_cards.rs` の冒頭に書いた)。

- チャットサーバーが決めること: 呼び出しをカードにするか (`approval`・会話が読んだか・`always_allow`・`full`)、利用者の答えの保管。
- RAG-System が決めること: 何が動くか。`preview` が操作を固定し (uuid・SHA-256・有無・作る予定: `operation_ref`)、`execute` は固定したものを安全層 (`safety.rs`: カードの後で変わっていないこと・バックアップ) に通して動かします。誰が通したか (クリック・「常に許可」・フルアクセス) によりません。
- **`operation_ref` つきの `execute` は、自分が出した操作だけを動かします** (レビューの M2、`chat_turn::Issued`)。初めの実装は、チャットサーバーが送ってきた `operation_ref` をそのまま信じていました。編集の前に読んでいること・SHA-256 の固定は `preview` の側の検査なので、`{"kind":"delete_file"}` のような作った印を `execute` で送ると、確認も読み取りも無しにファイルが消えました (`approval_mode: ask` のターンで。レビューが再現)。今は、そのターンの `preview` が出した印か、利用者がいま承認したカードの印で、**印・ツール・引数の 3 つが出したときと同じ**ときだけ、1 度だけ動かします。作った印・引数を変えたもの・2 度目・別の利用者のターンの印は断ります。クリックがもう動かした操作には、その結果を返すだけです (`take_ran`)。残り (V1): `FsHost::call` 自体は、印の形が合えば動かします (クリックの道 `run_own` が、自分の表から取り出した印で呼ぶため)。チャットサーバーからの呼び出しは、必ず `OurHost::answer` を通ります。
- カードの記録は `ai_chat_pending_operations` (SQLite、利用者ごと、再起動をまたぐ)。同じ id のカードがもう一度来ると、持ち主自身の行だけを置き換えます (別の利用者の行は置き換えない。レビューの M6)。
- `write_file` の行き先 (`write_file_destination`)・`filename` を出さないスキーマ・`create_directory` も確認待ち・`move_file` に read 強制を戻さない、は触っていません。試験 `the_tools_that_write_a_files_text_say_they_draft` が、どのツールのスキーマにも `filename` が無いこと、変えるツール 7 つだけが `approval: always`・`preview: true` であることを見ます。

### 4. 画面の経路: backend が仲立ちする (今までどおり)

ブラウザは `/api/fs/ai/chat/…` だけを叩きます。短いトークンをブラウザに渡して直に呼ぶ形は取りません。

- 直に呼ぶ形は、本番の CSP の `connect-src` にチャットサーバーの origin を足し、チャットサーバーのトークンの `cors_origins` を運用者が合わせる必要があり、利用者の認可 (RAG-System のセッション) とチャットサーバーの認可が 2 つになります。
- 仲立ちの形に要る中継は、もうあります: 画面への流れは backend が出来事を覚えて `GET /ai/chat/sessions/{id}/stream` で流し (`live_turns.rs`)、backend とチャットサーバーの間が切れたら `?after=` で読み直します。会話の持ち主の確認 (`start_turn`)・ターンの上限・セッションの終わりで止める、も今までどおりです。
- `deploy/content-security-policies.env` は変えていません。

### 5. フォルダのファイルを会話に渡すツール `copy_to_chat`

RAG-System のときの `run_code` のパス入力の代わりです (G11 の口 `HostToolOutcome::Done.files`)。

- `targets` (path、8 個まで) を、`read_file` と同じ引き方 (`resolve_inode_by_path`: 見えない名前は「無い」) で引き、`state.app.files.read` で開き、利用者の短いトークンでチャットサーバーの `/v1/files` に流し込み、id を結果の `files` に書きます。フォルダ・チャットサーバーの 1 ファイルの上限を超えるもの・見えないものは渡しません。
- `reads: true`・`approval: none`。読み取りを確かめる接続 (`confirm_reads`) では、チャットサーバーがカードにします。
- **会話の側に写しは持ちません。** 元はフォルダのファイルで、チャットサーバーの写しは期限つきです。チャットサーバーが `tool_end` に付ける `generated` (写しの行) は、このツールの分だけ画面へ流しません (`chat_screen.rs`): その id のファイルを backend は持たず、カードを開いても何も出ないためです。画面には、呼び出しの出典 (`sources`) としてフォルダのファイルが残ります。
- モデルへの案内 (`FileToolFacts::guide`): 返った `chat:<id>` はチャットサーバーの道具に渡し、このアプリのファイルの道具には元の path を使う。

### 6. ツールの分類と方針 (G10)

`ai_tool_policy` の型を、AI-Router の `ai-contract` のものから rag-core 自身のもの (`core/src/tool_policy.rs`) に替えました。

- アプリ自身のツールの分類は `app:files`・`app:photos` です。`builtin:` はチャットサーバーの組み込みの接頭辞で、チャットサーバーに `builtin:files` はありません (書くと、設定の検査が断ります)。
- チャットサーバーの提供元 (`builtin:media` ほか 5 つと `mcp:<サーバー>`) は、ターンの `builtin` で狭めます (`ToolPolicy::builtin`)。除外の特例 (`builtin_of` の `builtin:files`・`builtin:photos` を飛ばす行) は消えました。アプリのツールの名前は `builtin` に入れません (知らない名前は `400 invalid_builtin` でターンが断られる)。名前で on にできるのは、チャットサーバーが今出しているツール (`capabilities.tools.names`) だけです。
- 提供元の名前の一覧は rag-core に写しで持ち、`ai_host_contract::tool_policy::ToolProvider::ALL` と同じであることを fs の試験 (`the_chats_providers_are_the_contracts`) が見ます。rag-core は `ai-host-contract` に依りません。
- **限り**: on の提供元から、チャットサーバーのツールを 1 つだけ外すことは、`builtin` では言えません。チャットサーバーのトークンの方針 (`tools`) で行います。名前で off と書いてあると、ターンのたびに警告を 1 行ログに出します (`offs_without_effect`。レビューの M1)。
- **方針を当てられないときは断る** (M1): 方針がチャットサーバーの提供元を切っていて、チャットサーバーの `capabilities` がまだ無いと、`builtin` を作れません。そのままターンを頼むと、切ったはずの提供元つきで動くので、ターンを断って文で答えます。方針がチャットサーバーの側に何も言っていなければ、今までどおり頼みます。巡回は、失敗した回でも前の答えを持ち続けます (読めない答え・proxy のページ・5xx でも。同じサーバーの間)。捨てるのは、トークンを断られたとき (401) と、サーバーが替わったときだけです。1 回の失敗で、全員の短いトークンの幅が切り替わらないようにするためです。

### 7. ファイルの行の形と id

`presented_files`・カードの `uploaded`・保存の答えは、1 つの関数 `app_file_row` (`fs_helpers.rs`) が作ります: チャットの欄 (`id`・`name`・`kind`・`size`・`place`・`note`) と、アプリ自身の欄 (`uuid`・`content_version`・`path`)。

id は 3 種類で、どれも別の場所を通るので混ざりません。

| 何の id | 値 | どこを通るか |
| --- | --- | --- |
| アプリのファイル (`AppFile`: `presented_files`・`uploaded`・`sources`) | inode の番号の文字 | アプリの部品 (`FilePreview`・`FileThumbnail`・`showInApp`。開くときは行の `uuid`) |
| ジョブが作ったファイル (`ChatJobOutput.id`) | ファイルの uuid | `transport.fileUrl(id)` (`/api/fs/files/{uuid}`) |
| 会話のファイル (`generated`・添付) | チャットの id (自分の id か、チャットサーバーの id。`server_file` 列でどちらでも引ける) | `transport.attachmentUrl(id)` |

- パスが解けなかった行は、作りません (前は `uuid: ""` の行)。chat-ui は `id` の無い行を持たないので、S2 のレビューの指摘 (uuid の無い行がチャットに届く) は起きません。
- `search_rag` の当たりと、ファイルのツールの出典 (`sources`) は、`name` と、inode が分かるものは `id` を持ちます。
- カードの記録のジョブの欄 (`job_id`・`output_filename`・`save_to_storage`・`jobs`) は消しました。backend で動くカードはファイルのツールのもので、ジョブを始めるものはありません (チャットのジョブはチャットサーバーの道具で、その行の `save_to_app` はチャットサーバーが書きます)。`source_uuid`・`source_path` を書く所は残っていません。アプリ自身の `/api/fs/jobs` の `save_to_storage`・`source_uuid` は、アプリの API の名前なのでそのままです (`chatJobs.ts` が読み替える)。
- `ChatModelRow` の `url`・`group` は空のままです (チャットサーバーも行の場所を言いません)。`id` は、ターンの `model` に書く名前 (`rows[].name`) です。

### 8. URL とトークンの片方だけのとき

両方があるときだけ、チャットサーバーがあります。片方だけ・どちらも無いときは、チャットは使えません: ターンは「チャットサーバーがつながっていません。…URL とトークンの両方を入れてください」と答え (行は書かない)、モデルの一覧は空、`/ai/chat/capabilities` は 503、設定の画面のチャットサーバーの節が「未設定」と、どちらが足りないか (`missing: url | token`) を出します。AI-Router のトークンがチャットサーバーの代わりになることはありません。インストーラは、今までどおり片方だけも通します (チャットが使えないだけで、ほかは動く)。

## 消したもの

- `ai_chat/router_turn.rs`・`router_files.rs`・`router_cards.rs`・`router_screen.rs`・`router_tests.rs`・`fake_turns.rs` (中身は `chat_turn.rs`・`chat_turn_files.rs`・`chat_cards.rs`・`chat_screen.rs`・`chat_turn_tests.rs`・`fake_chat_server.rs` に、チャットサーバー向けに書き直して移した)。
- `ai_chat` から `ai_router_client` のターン・ファイルの呼び出し。`ai_chat` で `ai_router_client` を使うのは `voice.rs`・`router_vision.rs`・`router_user.rs` だけです。
- `provider.rs` の `router_model_rows`・`router_offers`・`default_router_model`。
- 列 `ai_chat_attachments.router_file` → `server_file` (スキーマは `metadata.sql` 1 本。前の形の DB は開くときに `SchemaMismatch` で止まります)。カードの記録の `router_card`・`router_kind`。
- `builtin_of` の `builtin:files`・`builtin:photos` の除外、`ToolPolicy` の `ai-contract` からの取り込み。
- 保存してある前の形の会話・カードは読みません (dev の会話は作り直す)。

## 足したもの (バックエンド)

- `services/chat_server/`: `client.rs` (呼び方 1 つ・origin だけを見せる・道に入れる id の検査)・`error.rs` (誤りのコード・一時的かどうか・`Retry-After`)・`turns.rs` (SSE・ターンの 5 つの道)・`files.rs`・`tokens.rs` (`UserTokens`・`UserLine`)・`mod.rs` (`configured`・`ChatServerState`・`ask`・`ChatServerStatus`・番人)。
- `services/liveness.rs`: 巡回がチャットサーバーの `capabilities` も聞き、`/system/services` に `ai-chat` の行を出します (URL は origin)。
- `ai_chat/chat_line.rs` (利用者の線・誤りの言葉・ログアウトでの取り消し)・`router_user.rs` (AI-Router を利用者として呼ぶ、音声と画像の説明の分)。
- `api`: `GET /api/fs/ai/chat/capabilities`、`/config/ai-backends` の `chat_server`。

## 足したもの (画面)

- `ragChatTransport.fetchCapabilities` は backend に聞きます (`routes.aiChatCapabilities`)。
- 設定の画面のチャットサーバーの節 (`ChatServerPart.tsx`) に死活の表示: つながっているか・origin・版・トークンの名前・モデルと組み込みツールの数・足りない設定・チャットサーバーから見た AI-Router・確認を省けないこと。
- `fileToolLabels.ts` に `copy_to_chat`。生成物 `api.generated.ts` (`ChatServerStatus`・`MissingSetting`)・`fileTools.generated.ts`・`settings.generated.ts`。
- `useRagChatHost`・`RagFilePreview`・`presentedFileInode` ほかは、S2 で新しい形にしてあり、バックエンドの行がそれに合ったので変えていません。
- e2e の模擬 (`e2e/scenarios/chat.mjs`・`admin.mjs`): ファイルの行を `app_file_row` の形に、ツールの記録のジョブを `save_to_app` に、`/api/fs/ai/chat/capabilities` を足し、設定の報告に `chat_server` を足しました。

## 秘密の扱いと、探した結果

- 出る所: URL の origin だけ (`ChatServerStatus.origin`・`/system/services` の行・`Debug`)。トークンは、設定の表 (と backend.env) のほかには出ません。短いトークンはメモリだけです。
- 誤りの文: サーバーのコード (小文字と数字と `_` の 64 字までの語だけをコードと読む) を、こちらの言葉にします。接続の誤りは `reqwest::Error::without_url()` を通してから文にします。チャットサーバーの答えの本文は、コードのほかは読みません。
- リダイレクト: `Clients.ai` は従いません。試験 `a_redirect_is_not_followed_with_the_token` (巡回) と下の探索 (ターン) が、3xx の先に何も届かないことを見ます。
- 道に入れる id (`turn_…`・`file_…`・短いトークンの id) は、英数字と `_`・`-` だけを通します (別の道を指せない)。

**探索** (試験 `nothing_of_the_address_or_the_tokens_is_told_anywhere`、プロセスの中): 秘密に見える値 (アプリのトークン `aic_…` 47 字・道の鍵 `k-PATHKEY…`) を設定に入れ、模擬のチャットサーバーに対して、通るターン (ツールの呼び出し・カード)・断られる始まり 4 種 (`approval_mode_not_allowed`・`router_unavailable`・`model_not_found`・`internal`)・死んだ短いトークン・作れない短いトークン (401)・届かないサーバー・リダイレクトするサーバーを流し、次を全部つないで探しました: 画面に流した出来事・`ChatServerState` の `Debug`・`status`・`health`・`/ai/status`・`/ai/chat/capabilities`・`chat_line` と短いトークンの `Debug`・`settings` 以外の全部の表の全部の値・TRACE までのログ。アプリのトークン・道の鍵・短いトークン (`aics_1.`)・`Bearer `・origin より先のアドレスは、どれも 0 件です。

この探索は、試験のバイナリを自分でもう 1 つ起こして、その中で流します (レビューの M3)。初めはスレッドごとの購読 (`set_default`) でログを捕まえていて、ほかの試験と並べて流すと DEBUG の行を取りこぼしました (短いトークンを `debug!` に出す変異が、全件の流しでは通ってしまう)。今は、探索だけのプロセスで、プロセスに 1 つの購読 (`set_global_default`) を置き、DEBUG と WARN の行が実際に入っていることも確かめます。`apps/backend-rs/tests/` に置かなかったのは、fs のクレートの中身が外から見えないためです (`entry` のほかは非公開)。`#[ignore]` の試験が 1 つ増えています (親の試験が起こす側)。

チャットサーバーの答えにも上限を置きました (M5): 1 つの出来事の `data:` は 64 MiB まで (超えたら、その流れを読むのをやめる)・JSON の読み手の誤りは「どこで止まったか」だけを文にする (本文を引かない)・状態に出す誤りの文は 300 字まで。`Retry-After` は、流れの読み直しを断られたときの待ち時間に使います (10 秒まで。M6)。

起動した `fs` での探索はしていません: ターンを流すには FUSE の mount が要り、ホストに mount しない決まりです (S1 の探索はセットアップの画面のモードで、ターンは流れない)。dev への反映 (S4) で、実物のログと DB を同じ語で探してください。

## 番人

`services/chat_server/mod.rs` の `guards`:

- `ai_chat_url`・`ai_chat_token` を読むのは `services/chat_server/mod.rs` だけ (設定の定義と検査の `core/src/settings.rs` を除く)。
- アプリのトークンのクライアントを作るのは、巡回 (`services/chat_server/mod.rs`) と `ai_chat/chat_line.rs` だけ。`ai_chat` の中のターンとファイルの呼び出しは、利用者の線が渡すクライアント (`line.call(|server| …)`) の上だけ。
- アドレス (`self.base`) とトークン (`self.token`) を読むのは、要求を作る所とクライアントの比較の 2 か所だけ。ほかのファイルはアドレスを名指さない。
- 前の道の名前 (`router_turn`・`router_files`・`router_cards`・`router_screen`・`fake_turns`・`router_file`・`router_card`・`ai_router_client::turns`・`builtin:files`・`builtin:photos` ほか) が、試験を含む全部の Rust のソースとスキーマに戻らない。
- `ai_chat` が `ai_router_client` を使うのは、音声・画像の説明・その利用者の線の 3 ファイルだけ。
- チャットサーバーの提供元の写しが取り決めと同じで、アプリの分類がチャットサーバーの提供元の名前でない。

rag-core の `http.rs` の名簿 (`AI_SERVICE_FILES`・`BOUNDED_READ_FILES`・`NO_REPLY_READ`) に、クライアントの 5 ファイルを足しました。答えは自分の上限つきの読み手 (`client::read_capped`) で読み、流れは `ByteLineBuffer` を通します。rag-core の読み手を使わないのは、誤りの文から URL を除くためです。

## 確かめたこと

コミットの前の、作業ツリーでの結果です (★: 親のレビューの後にコミットする)。

| 検査 | 結果 |
| --- | --- |
| `cargo test --workspace --locked --no-fail-fast` | fs 1,471 (ignore 2: 1 つは探索の中身で、親の試験が別のプロセスで流す)・rag-core 290。レビューの前は 1,461・290、この段の前は 1,414・287 |
| `cargo clippy --workspace --all-targets --locked -- -D warnings` | 警告 0 |
| `cargo check --workspace --bins --locked` | 通る |
| 画面 (写し `~/rag-s2-verify`): `tsc -b`・vitest・ESLint・`vite build` | `tsc -b` 通る・vitest 228 ファイル 1,840 件 (前は 1,838)・ESLint 誤り 0 (警告 103。この段が足したものかは比べていない)・`vite build` 通る |
| `scripts/tests`・`check-shell.sh` (shellcheck 0.11)・`LC_ALL=C check-settings-registry.sh`・`check-collabora-gate.sh`・`check-doc-links.py`・`check-code-doc-refs.py`・`settings --toml` の差・`assets-dist.py verify` (3 つ)・`vendor-packages.py check` | どれも通る |

レビューの後の画面の流しで、vitest の `kicadPcbLayers.test.ts` の時間を測る試験 (SE-10、「線形の時間」) が 1 回落ちました。この段が触っていない試験で、単独では 7 件とも通ります (ほかの重い仕事と並べたときのゆらぎ。範囲の外)。

fs の全件を 6 回流したうちの 1 回、`api::files::delete_name_tests::a_folder_of_the_callers_own_is_deleted_whole` が落ちました。この段が触っていないファイルの試験で、単独で 3 回流して 3 回通ります (並べて流したときのゆらぎ。範囲の外)。

流していないもの: e2e の台本 (`checks.mjs`・`screens.mjs`。模擬は直した)・実ブラウザ・dev の実機・起動した `fs` での探索 (上の「探索」)。

### 足した試験

- `services/chat_server/`: client 4・error 3・turns 3・files 1・tokens 11 (1 つの作り直しを分け合う 2 件・近い期限・`forget`・幅・別の利用者のトークン・別のサーバー・取り消し・表示)・mod 4 (片方だけの設定・origin だけを見せる・居ない間と断られたとき・リダイレクト)・番人 6。
- `ai_chat/chat_turn_tests.rs`: 前の 15 件をチャットサーバー向けに直し、足したのは、短いトークンを作れないとき・チャットサーバーが無いとき・利用者ごとのトークン・死んだトークンの作り直し・確認を省く 3 つの条件・方針と `builtin`・`drafts` と承認の表・`copy_to_chat` (権限・フォルダ・上限・利用者のトークンで置く)・2 度届いた呼び出し・秘密の探索。
- `provider.rs` 3・`status_payload.rs` (形・モデルが無いとき・`capabilities`)・`chat_line.rs` 2・`chat_screen.rs` 1・`chat_turn_files.rs` 1・`fs_helpers.rs` (行の形)・`core/src/tool_policy.rs` 4。
- 画面: `ChatServerPart.test.tsx` に 2 件、`ragChatTransport.test.ts` の 1 件を書き直し。

### 変異 (入れて落ちることを見て、戻した)

24 個。1 つずつ入れて `ai_chat::` と `services::chat_server` (rag-core の分は `tool_policy`) を流し、どれも落ちました。初めは 23 個で、「2 度届いた呼び出しを 2 度動かす」が通ってしまったので (2 度目の実行が答える前にターンが終わっていた)、試験を後ろの呼び出しを待つ形に直して、落ちることを見ました。

| 変異 | 落ちた試験 (数) |
| --- | --- |
| 401 の作り直しを要求ごとに行う | `a_refused_token_is_made_anew_once_for_the_calls_refused_together` |
| 短いトークンを覚えない (毎回作る) | 10 |
| サーバーが別の利用者のものと答えたトークンを使う | `a_token_for_another_user_is_not_used` |
| いつも `skip_confirmation: true` で頼む | 3 |
| 別のサーバーで作ったトークンを送る | `a_token_of_one_server_is_not_sent_to_another` |
| トークンを URL (問い合わせ) に書く | 32 |
| 接続の誤りの文に URL を残す | 探索・`what_was_said_stays…` |
| `end_user` を別の利用者にする (線・本文) | 4・16 |
| 短いトークンが省けなくても `full`・`always_allow` を送る | `confirmations_are_skipped_only_when…` |
| アプリのスイッチが off でも `full` を送る | 同上 |
| `drafts` を言わない | `the_tools_that_write_a_files_text_say_they_draft` |
| `copy_to_chat` が権限を見ない | `a_file_of_the_folders_is_handed…` |
| 2 度届いた出来事を 2 度扱う | `a_call_that_comes_twice_is_run_once` (試験を直した後) |
| 読み直しを最初から行う | `a_broken_stream_is_taken_up_again…` |
| AI-Router のトークンをチャットサーバーへ送る | 22 |
| 前の道の名前を戻す | 番人 |
| 設定をほかの所で読む | 番人 |
| `capabilities` にトークンの名前を残す | `the_capabilities_are_the_chat_servers_without_the_tokens_name` |
| リダイレクトに従うクライアントを使う | 探索・`a_redirect_is_not_followed_with_the_token` |
| 渡した写しの行を画面に流す | `the_copies_of_handed_files_are_not_drawn…` |
| ターンをアプリのトークンで始める | 20 (番人を含む) |
| `builtin` にアプリのツールの名前を入れる | `a_turns_builtin_names_the_chat_servers_alone` |
| 足りない設定を言わない | `one_setting_alone_is_no_chat_server` |

### レビューの後 (2026-11-14)

読むだけの子のレビュー (本物の `ai_chat`・起動した `fs`・変異 29 個) の指摘を直しました。B1 (置き換えたトークンの取り消し)・B2 (実装と食い違う文書と見本: `rag-deploy.toml.example`・`docs/setup.md`・`settings.rs` の説明と生成物・`docs/AI_Chat.md`)・M1〜M6 は、上の各節に書いたとおりです。

足した試験 (fs): `an_execute_runs_only_an_operation_this_turn_issued`・`a_tool_the_policy_took_out_is_refused_when_called`・`a_policy_that_cannot_be_applied_refuses_the_turn`・`a_stream_that_gave_nothing_is_followed_from_the_first_event`・`a_tool_is_not_run_after_the_session_ended`・`the_end_of_a_users_sessions_revokes_their_short_tokens`・`a_card_under_another_users_id_does_not_replace_it`・`tokens.rs` の `…the_old_one_is_left_alone`・`past_the_bound_on_a_users_tokens_the_refusal_is_the_answer`・`turns.rs` の `an_event_past_the_bound_is_not_held`。広げた試験: トークンの幅の行き来 (6 回呼んで作るのは 2 つ・取り消し 0)・巡回 (読めない 20 万字の答えで前の答えを持ち続け、誤りの文は 300 字まで)・方針 (`offs_without_effect`・`cuts_a_chat_provider`)・番人 (設定の 2 つの名前を、分配束縛でも拾う)。

変異 (レビューの後の分、1 つずつ入れて落ちることを見た):

21 個、全部落ちました (初めの 24 個と合わせて 45 個)。初めは 19 個で、「短いトークンをログに出す」は変異が組めておらず、「誤りの文の上限を外す」は通ってしまったので、変異を書き直し、試験 `the_words_of_a_failure_are_bounded` を足して、落ちることを見ました。「短いトークンをログに出す」は、`ai_chat::` と `services::chat_server` の全部を並べて流した中で落ちます (M3)。

| 変異 | 落ちた試験 |
| --- | --- |
| 置き換えたトークンを取り消す (B1) | `a_token_near_its_end_is_made_anew_and_the_old_one_is_left_alone` |
| 幅ごとに覚えない (B1) | `a_token_skips_confirmations_only_when_the_apps_may` |
| 作った印の `execute` を動かす・印だけで照合する・1 度きりにしない (M2、3 個) | `an_execute_runs_only_an_operation_this_turn_issued` |
| capabilities が無くても方針を素通りする (M1) | `a_policy_that_cannot_be_applied_refuses_the_turn` |
| 失敗のたびに capabilities を捨てる・断られたトークンでも持ち続ける (M1、2 個) | `what_was_said_stays_while_the_server_is_away_and_goes_with_the_token` |
| 効かない off を言わない (M1) | `a_turns_builtin_names_the_chat_servers_alone` |
| 短いトークンを `debug!` に出す (M3) | `nothing_of_the_address_or_the_tokens_is_told_anywhere` |
| 何も読んでいないのに `after=0` を送る (M4) | `a_stream_that_gave_nothing_is_followed_from_the_first_event` |
| ログアウトでチャットサーバーの取り消しをしない・`end_sessions_of` が呼ばない・忘れない (M4、3 個) | `the_end_of_a_users_sessions_revokes_their_short_tokens` |
| `FsHost::call` が方針を見ない (M4) | `a_tool_the_policy_took_out_is_refused_when_called` |
| セッションが終わってもツールを動かす (M4) | `a_tool_is_not_run_after_the_session_ended` |
| 設定を分配束縛で取り出す (M4) | 番人 `the_chat_servers_settings_are_read_in_one_place` |
| 出来事の上限を外す・誤りの文の上限を外す・読み手の誤りに本文を引く (M5、3 個) | `an_event_past_the_bound_is_not_held`・`the_words_of_a_failure_are_bounded`・`what_was_said_stays…` |
| 別の利用者のカードを置き換える (M6) | `a_card_under_another_users_id_does_not_replace_it` |

**起動した `fs` と本物の `ai_chat` での確かめ (B1・M2) は、私はしていません。** レビュー役の手順 (`unshare` の中の一時の `fs` と `ai_chat`) の道具が手元に無く、作り直していません。B1 と M2 は、模擬のチャットサーバーに対する試験と変異で確かめただけです。レビュー役の道具で、直した後をもう一度流してください。

## 次の段へ

- **S4 で見ること (レビューから)**: 28 分をまたぐ長いターン (期限のあとの `host-results` が 401 → 作り直して続くこと)・AI-Router の接続は `confirm_reads` が既定で有効なので、読むツール (と `copy_to_chat`) が全部カードになること (使い心地)・途中の `generated` はターンが終わるまで 404・画面の「フルアクセス」は省けないときも出る・e2e の台本・実ブラウザ・B1 と M2 の実物での確かめ直し。
- **A1 (レビューから)**: `router_user.rs` (音声入力と画像の説明の `airs_`) は、この段のチャットサーバーの線より弱い: 作り直しをまとめない (同時に何本も作る)・401 の作り直しが無い・ログアウトで忘れも取り消しもしない・`router_trouble` の最後の枝がクライアントの `Display` を画面に出す。A1 でアプリのトークンに替えるとき、一緒に消える。
- **V1 (レビューから)**: M2 の残り (`FsHost::call` の印の照合)・`/ai/chat/capabilities` の `tools.providers` を方針で off の提供元について false にする・`/ai/status` の `provider` と `capabilities` の `connections[].name` に接続の名前が全利用者に出ること・英語固定と日本語固定の文・「{{n}} models」の複数形。
- **ai-chat に Rust のクライアントを移すとき (案 C) に直す所**: `tokens.rs` の `crate::common::util::unix_now_secs_i64` への依存・`ai-host-contract` にターンの本文・短いトークン・`FileObject` の型が無く、本文を `json!` の手書きで作っていること (型を契約に足す)・`data:` の上限と誤りの文の長さの決まり。
- **S4 (dev の実機)**: `rag-dev.toml` に `AI_CHAT_URL`・`AI_CHAT_TOKEN` (と、同じホストの別コンテナなら `AI_CHAT_ALLOW_PLAINTEXT`) を書く。チャットサーバーのトークンの方針に、接続・組み込みツール・`skip_confirmation`・`files_bytes` を入れる。**DB の形が変わった** (`server_file`) ので、dev の DB は作り直す (会話は消える)。release の作り直しと `node_modules` の入れ直し。実物で: ファイルのツール・確認待ちのカード (クリック → 続きのターン)・`ask_user`・`copy_to_chat` → `run_code` → 図を `save_chat_files`・つなぎ直し・止める・「できること」・設定の画面の死活。秘密の探索を実物のログと DB で。e2e の台本 (`checks.mjs`・`screens.mjs`) は、この段では流していません (模擬は新しい形に替えた)。
- **設定の画面のチャットの既定のモデル**: 選べるのは AI-Router のモデル (`/config/ai-backends` の `models`) のままです。チャットサーバーの AI-Router の接続の行は同じ名前なので効きますが、外部 API の接続の行は選べません (ターンは、チャットサーバーが持たない名前を既定に読み替える)。チャットの行だけ、チャットサーバーの `rows` から選ぶ形にする。
- **画面の「フルアクセス」の切り替え**: 出すかどうかは `ai_chat_full_access_enabled` だけで決まります。チャットサーバーのトークンが確認を省けないときも切り替えは出て、押しても 1 件ずつ確認されます (設定の画面には、省けないことを出す)。`ChatHost.fullAccessEnabled` に、チャットサーバーの答えも掛ける。
- **「できること」の道具の一覧**: `ai_tool_policy` で提供元を切っても、`/ai/chat/capabilities` の `tools.names` には残ります (`capabilities` はツールと提供元の対応を言わない)。
- **会話のファイルの中継**: チャットサーバーの道具が作ったファイルは、ターンの終わりに会話へ取り込むまで、画面から読めません (前から)。`attachmentUrl` の先で、持っていない id をチャットサーバーへ中継する形 (`docs/chat-protocol.md` 5.1 の見出しの強制つき) にすると、途中の図も `copy_to_chat` の写しも読めます。
- **A1 のとき**: AI-Router から短いトークンが消えると、`ai_chat/router_user.rs` (音声入力・画像の説明) を、アプリのトークンで頼む形に直す。
- **ai-chat への提案 (親へ)**: Rust のクライアントの crate (上の 1)。`capabilities` にツールと提供元の対応があれば、「できること」を方針に合わせられる。

## 範囲の外で気づいたこと (直していない)

- `TARGET_ARGS` (やり残しの台帳が読む引数の名前) に `filename` があります。スキーマには出していないので、`ai-edit-tool-safety` の決まり (スキーマに `filename` を戻さない) には当たりませんが、読む名前としては要りません。
- chat-ui には「チャットが設定されていない」ことを出す場所がありません (`AiStatus` に欄が無い)。今は、送ったときの答えと設定の画面で分かります。
