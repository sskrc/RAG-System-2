# 音声入力と画像の説明の AI-Router 呼び出しを、短いトークンでなく `X-AI-End-User` に替えた (S2a、2026-11-14)

前の段は [ai-chat-turns-s3-2026-11-13.md](ai-chat-turns-s3-2026-11-13.md) と [ai-chat-s4-fixes-2026-11-14.md](ai-chat-s4-fixes-2026-11-14.md)。AI-Router の側の変更は、ai-router の `chat-product-split-a1-2026-11-14.md` (A1、ai-router `ef0ced3`) の「取り込む側 (Release) への影響」の 2。互換・旧名・移行のコードは書いていません (利用者の方針、2026-11-13)。dev のコンテナには触っていません。

## 何を替えたか

AI-Router は A1 で、短いトークン (`airs_`、`POST /v1/session-tokens`) を作る道を消しました。RAG-System の `ai_chat/router_user.rs` は、音声入力 (`voice.rs`) と画像の説明 (`router_vision.rs`) のために、利用者ごとの `airs_` を作って使っていたので、そのままでは動かなくなります。S2a は、**アプリのトークン (`air_`) と `X-AI-End-User`** で利用者を名乗る形に替えます。`ai-router-client` は v0.3.0 のまま (crate を替える段は別)。このクライアントは `CallOptions` に利用者の欄を持たないので、**利用者の名を持つ `reqwest::Client` をそのたびに作って**渡します。

| 場所 | 変更 |
| --- | --- |
| `core/src/http.rs` | `Clients::ai_with(headers)`: AI の種類のクライアントに、すべての要求へ付ける見出しを持たせて作る。作るのはここだけ (番人 `clients_are_made_here_…`)。試験の「プロキシを読まない」の表にも足した (7 → 8 つ) |
| `services/ai_router.rs` | `EndUser` (`parse`・`of_uid`)・`router_client_for(url, token, &EndUser)`。名の規則はここ 1 か所 |
| `ai_chat/router_user.rs` | 短いトークンの道 (`RouterSessions`・`session_token_trouble`・`SessionTokenRequest`) を消し、`router_line(state, uid)` を、`EndUser::of_uid(uid)` の名を持つクライアントを返す形に。`router_trouble` に 429 の 3 つの code と `invalid_end_user` の言葉を足し、最後の枝が client の `Display` を画面に出していた (S3 のレビューの A1) のを、code (短い語のときだけ) か状態だけにした |
| `ai_chat/voice.rs`・`router_vision.rs` | `router_line(state, uid)` を呼ぶ (もう `async` でない)。音声の失敗の言葉も `router_trouble` を通す (前は `transcription failed: {error}` と英語の `Display`) |
| `ai_chat/context.rs` | `router_sessions` の欄を消した |
| `services/fake_router.rs` | `/v1/session-tokens` と `airs_` を消し、`air_` 以外のトークンは 401 (新しい AI-Router と同じ)。`X-AI-End-User` を `Asked.end_user` に記録し、互換のチャットだけが読めない名を `400 invalid_end_user` で断る (本物と同じ)。`fail_code` を足した |
| `ai_chat/fake_chat_server.rs` | AI-Router の互換のチャットの偽物から `airs_` を消し、アプリのトークンと `X-AI-End-User` を記録・検めるようにした (`chat_end_users`・`chat_refusal`)。チャットサーバー側の `/v1/session-tokens` (`aics_`) はそのまま |
| `services/chat_server/mod.rs` | 番人: `RouterSessions`・`SessionTokenRequest`・`session_token_trouble`・`ai_router_client::session_tokens` を名指しすると落ちる。もう 1 つ、チャットが AI-Router の client を `router_client(`・`clients.ai`・`RouterClient::of(` で作らず、`router_client_for` を呼ぶのは `router_user.rs` だけ、と見張る |
| `docs/AI_Chat.md` | 「RAG-System が直に AI-Router を使う」の節に、名乗りの 1 段落 |

**`chat_server/` (`aics_`・`UserTokens`) は AI-Router とは別物なので触っていません** (S2 の続きで ai-chat の新しい crate に替える)。

## 設計の決めと理由

- **名は `rag-user-<uid>`**: uid はただの数なので、AI-Router の側の表で別のアプリの名と見分けがつくよう、接頭辞を付けた。uid は `u32` なので、10 進の数字だけが続き、AI-Router の規則 (1〜256 文字・制御文字なし・ASCII) に必ず合う。`of_uid` も同じ `parse` を通る (`Result` を返す。送る名は、必ず規則を通ったもの。clippy が、`parse` が使われないと落ちたので、そう直した)。**直さない**: 規則に合わない名は、文字を除く・前後の空白を削るといった「直し」をせず、作らない (直すと別の利用者が同じ名になり、AI-Router の行の枠が 1 つの席になる)。規則は 空・257 文字以上・前後に空白・制御文字・可視でない ASCII (非 ASCII、U+00A0 を含む)。
- **作ったクライアントを覚えない**: 利用者ごとにクライアントを作り、呼び出しごとに `uid` を渡す。覚えておく表を持たないので、前の利用者の名が次の呼び出しに混ざる道がない。1 回の作成の費用 (rustls の起動・接続の張り直し) は、音声入力と画像の説明の頻度では問題にならない。
- **トークンは 1 つだけ**: 使うのはアプリのトークン (設定の `ai_router_token`) だけ。`RouterClient` の `Debug` は鍵を隠す (試験で確かめた)。AI-Router の誤りを画面に出すときは code か状態だけで、アドレスも client の文面も出さない。
- **429 の言葉**: AI-Router が 429 で返す `too_many_running`・`rate_limited`・`queue_full` は、**アプリのトークンの上限** (`rate_per_minute` と同時に走る数) で、利用者ごとではありません (AI-Router に利用者ごとの上限は無い。S3 の `too_many_session_tokens` は、短いトークンの数の上限でなくなった)。画面には「このサーバーの AI-Router への要求が、AI-Router の上限に達しています (code)。しばらくしてからもう一度送ってください。」と出す。音声は `RouterBusy` (429 は一時的な失敗) で同じ言葉。
- **設計と食い違った所 (親へ)**: 依頼は「`X-AI-End-User` で公平分け・上限・順番待ち・監査に数える」と書くが、実物の AI-Router (A1 の `ef0ced3` も、その前の `cf1115e` も) が `X-AI-End-User` を読むのは**互換のチャット (`/v1/chat/completions`・`/v1/messages`) の行の枠の回し方と、束の前の行の覚えだけ**です (`completion.rs` の `end_user_of`)。**文字起こし (`/v1/audio/transcriptions`) は見出しを読まず**、利用者ごとの上限は元からありません (トークンごとだけ)。音声入力にも見出しを付けたのは、呼び出しごとに誰のためかを明示する決めのためで、AI-Router の今の動きは何も変えません。この点は `docs/AI_Chat.md` にもそう書いた。

## 名前の検めの規則 (`EndUser::parse`)

1. 空でない。 2. 256 文字以下。 3. 前後に空白がない (AI-Router は削るので、削った名と送った名が食い違わないように)。 4. 空白と ASCII の可視文字だけ (`is_ascii_graphic()` か ` `)。制御文字・非 ASCII を含めない (見出しは本文を読むとき `to_str()` を通すので、非 ASCII は `400 invalid_end_user`)。`of_uid` は `rag-user-` + `u32` の 10 進 (`parse` を通す) で、試験で `0`・`1`・`11`・`1000`・`65534`・`u32::MAX` が規則に合うことと、`1` と `11` が別の名なことを確かめた。

## 新旧の AI-Router での確認

本物の `ai_router` を、HEAD の前 (`git archive cf1115e`) と後 (`ef0ced3`) の両方で、使い捨てのデータの下に起こした (debug ビルド。ビルドは 1 つずつ、`flock` と 6〜9GB の枠で)。模擬は、文字起こしのワーカー (`/api/ai/transcribe`) と、OpenAI 互換のチャットサーバー (`/v1/chat/completions`、1 要求 1 秒) を Python で作り、AI-Router の行にした (LLM の行は `max_parallel = 1`)。RAG-System の側は、**この段の `transcribe_voice`・`router_vision::describe` を、そのまま**本物の AI-Router に向けた (使い捨ての試験を 1 つ書き、確認のあと消した。`capabilities` だけは、v0.3.0 の client が新しい AI-Router のを読めない (下) ので、試験の中で偽物を差した)。

| 見たこと | cf1115e (前) | ef0ced3 (後) |
| --- | --- | --- |
| 音声入力 (利用者 1000・1001) | 文字起こしが返る | 同じ |
| 画像の説明 (A が 1 件、続いて A の 2 件目と B の 1 件が待つ) の、上流への届く順 | A1 → **B1 → A2** | A1 → **B1 → A2** |
| 同じ呼び出しを、名乗りなし (`vision_no_name` の変異) にしたとき (対照) | | A1 → A2 → B1 |
| 手で送った `X-AI-End-User: rag-user-1` | 200 | 200 |
| 手で送った `X-AI-End-User: 太郎` (バイト列) | 400 | 400 |
| 上限の小さいトークン (`rate_per_minute` 3) の 4 回目 | `rate_limited` を、画面の言葉で | 同じ |
| 上流 (行のサーバー・ワーカー) に届いた `X-AI-End-User`・`Authorization` | どちらも無し (AI-Router は行のサーバーへ送らない) | 同じ |
| v0.3.0 の `RouterClient::capabilities()` | 読める | **`missing field 'tools'`** (A1 の記録のとおり。この段では直さない) |

つまり、**この段の RAG-System は、新旧どちらの AI-Router とも、音声入力と画像の説明が同じに動き**、AI-Router は RAG-System の名乗りを利用者ごとの順番に数えている。AI-Router を先に新しくしても、RAG-System を先に替えても、この 2 つの経路は壊れない。壊れるのは `capabilities` の読み (巡回・ワーカー) で、それは次の段 (下)。

## 試験

先に書いて落ちることを確かめる、という作法のうち、**「変える前のコードで落ちる」ことは分けて流せなかった** (共有のビルドの順番待ちが長く、順番を待つ間に変えてしまったため)。代わりに、変える前の動き (見出しなし・利用者の名を渡さない・`airs_` を使う) を戻す変異を、下のとおり本流の試験に当てた。

足した試験 (10) と消した試験 (2):

| 場所 | 試験 | 見ること |
| --- | --- | --- |
| `core/src/http.rs` | `an_ai_client_with_headers_carries_them_and_the_shared_one_does_not` | 見出し付きの client は、その見出しをどの要求にも付け、共有の AI client と別の client は付けない |
| `services/ai_router.rs` | `a_name_is_taken_as_it_is_or_not_at_all` | 名の規則 (通るもの・通らないもの 16 通り) |
| 同上 | `a_user_of_ours_is_a_valid_name_of_its_own` | `of_uid` の名が規則に合い、利用者ごとに別 |
| 同上 | `a_client_for_a_user_names_that_user_in_every_call` | 2 人の client を交互に使っても、それぞれの名だけを付ける。アプリの client は付けない。空の URL・トークンは client なし。トークンを `Debug` に出さない |
| `ai_chat/router_user.rs` | `the_words_are_the_routers_codes_and_never_an_address` | 429 の 3 つの code・各 code の言葉・アドレスと client の文面を出さない・作り話の code を出さない |
| 同上 | `a_line_needs_an_address_and_a_token_and_does_not_show_the_token` | URL かトークンが無ければ client なし。トークンを出さない |
| `ai_chat/voice.rs` | `each_recording_is_asked_in_the_name_of_its_own_user` | 続けて・同時に、利用者ごとの名 (`rag-user-1000`・`…7`・`…4294967295`) で届く |
| 同上 | `a_token_the_router_refuses_is_told_in_words_without_the_token` | AI-Router が断るトークンは、言葉で言い、トークンもアドレスも出さない |
| `ai_chat/chat_turn_tests.rs` | `a_pictures_words_are_asked_in_the_name_of_the_user_it_is_for` | 3 回の説明がそれぞれの利用者の名・アプリのトークン・短いトークンを作る呼び出し無し。429 の言葉。`invalid_end_user` の言葉 |
| `services/chat_server/mod.rs` | `the_chat_asks_ai_router_in_a_users_name_and_never_in_the_apps` | 番人 |

| 消した試験 | 理由 |
| --- | --- |
| `ai_chat::voice::tests::a_router_that_will_not_make_the_short_token_is_not_asked_to_transcribe` | 短いトークンを作る道が無い |
| `ai_chat::chat_turn_tests::the_short_token_is_the_only_way_to_the_user_scoped_calls_too` | 同上 |

書き替えた試験: `a_short_recording_comes_back_as_words_and_is_not_kept` (`airs_1000` を見ていたのを、名を見る形に)・`a_picture_is_described_by_the_routers_model` (同様)・`a_recording_over_the_limits_…` (429 の言葉を足した)。`the_old_road_of_the_turns_does_not_come_back` の表に 4 語を足した。

### 変異

使い捨てのスイッチ (環境変数 `S2A_MUT`) を 1 回のビルドに入れて、変異ごとに試験の束 (上の試験と、書き替えた試験) を流した。**全部落ちた** (数は落ちた試験の数)。スイッチは確認のあと元の版に戻した (`git diff` に残っていない)。

| 変異 | 落ちた数 | 見ていた試験 |
| --- | --- | --- |
| 見出しを付けない (`EndUser::header` が空) | 5 | 音声・画像・client |
| 別の利用者の名を渡す (`of_uid(uid ^ 1)`) | 5 | 同上・`of_uid` |
| 接頭辞を外す (数だけの名) | 5 | 同上 |
| 検めを外す (`parse` がなんでも通す) | 1 | 名の規則 |
| 検めを「直し」に替える (前後の空白を削る) | 1 | 名の規則 |
| 短いトークン (`airs_<名>`) を使う | 7 | 音声・画像・client・`router_line` |
| 最初の client を覚えて使い回す | 6 | 音声・画像・`router_line` |
| 429 の言葉を外す | 3 | 429 の言葉・音声・画像 |
| 最後の枝が client の `Display` を出す | 4 | 言葉・音声・画像 |
| 音声だけ名乗りを外す | 2 | 音声 |
| 画像だけ名乗りを外す | 2 | 画像 |
| `Clients::ai_with` が見出しを無視する | 5 + core 1 | client・音声・画像・core |

**落ちなかった変異は無い。ただし、足りないもの**: 名の規則は、規則ごと (空・長さ・前後の空白・非 ASCII) の変異を 1 つずつは入れていない (規則の変異は「全部外す」と「直しに替える」の 2 つ。規則ごとの入力は試験の一覧に全部ある)。

## `Capabilities.tools` の使い手

`ai_router_client::Capabilities.tools` (と `mcp_servers`) を**読む本番のコードは、RAG-System に無い**。`ai_chat/chat_turn.rs` の `capabilities.tools.names`・`.providers` と `services/chat_server/mod.rs` の `capabilities.tools.names.len()` は、**チャットサーバーの答え** (`ai_host_contract::capabilities::Capabilities`) を読んでいる。AI-Router の `Capabilities` の `tools` は、試験の偽物の JSON が v0.3.0 の必須の欄を満たすために持っているだけ: `services/fake_router.rs` (2 か所)・`services/ai_router.rs` の試験・`services/user_jobs/mod.rs` の試験の JSON。crate を替えるとき (`tools` が無い新しい `Capabilities`)、この JSON の `tools` は消せる (消さなくても新しい client は読み飛ばす)。

## S2 の続き (新しい Release の crate に替える段) への引き継ぎ

1. 新しい AI-Router の `GET /v1/capabilities` には `tools` が無く、v0.3.0 の client は読めない (上で本物で確かめた)。RAG-System の巡回 (`services::liveness`)・インデックスのワーカー (`worker_router_token`)・`/ai/status` が、AI-Router を先に新しくすると止まる。**RAG-System を先に新しい crate に替える**こと (新しい client は古い AI-Router とも話せる)。
2. 新しい crate の `CallOptions`・`Extensions` が利用者の名を持つなら、`EndUser::header` と `Clients::ai_with` と `router_client_for` は、その口を使う形に替えられる (使い回しの client を作らずに済む)。持たないなら、今のままでよい。`extensions::END_USER` の綴りは v0.3.0 にもあるので、名乗りの見出しの綴りは今も client crate のものを使っている。
3. 偽物 (`fake_router.rs`) の `tools` の欄と、各試験の JSON の `tools` を消す。
4. `chat_server/` (チャットサーバーの `aics_`・`UserTokens`) の新しい crate への替えは別。この段は触っていない。

## 見られなかったこと

- 変える前のコードでの「落ちる」試験の実行 (上のとおり)。
- 実機 (dev の `example-dev`・`example-ai-router`) での音声入力・画像の説明。dev には触れていない。親が反映したあとの確認が要る。
- 名の規則の、規則ごとの変異。
- 実物の Whisper・実物のモデルを前にした、公平分けの順の確認 (使ったのは模擬の上流)。
