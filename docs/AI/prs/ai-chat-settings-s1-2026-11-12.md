# チャットサーバーの設定 `ai_chat_url`・`ai_chat_token` を足した (S1、2026-11-12)

方針: AI-Router のリポジトリの `docs/AI/plan/open/chat-product-split-2026-11-07.md` の S1 (「RAG-System: 設定 `ai_chat_url`・`ai_chat_token` (秘密。`ai_router_url`・`ai_router_token` と対)・インストーラ・セットアップの画面」)。§1 のとおり、RAG-System は 2 か所につなぐ。チャットはチャットサーバー (ai-chat) へ、インデックス・検索・ジョブは AI-Router へ。この段は、チャットサーバーの**つなぐ先を受けて検査するだけ**で、チャットサーバーへつなぐコード (S3) は書いていない。`ai_chat_url` が空なら今までどおりで、空でなくても、今は何も変わらない (チャットは AI-Router のターン API のまま)。

RAG-System は AI らしい動作をしない ([installer-without-ai-2026-11-07.md](installer-without-ai-2026-11-07.md)・[ai-router-switch-2026-11-02.md](../plan/done/ai-router-switch-2026-11-02.md)) という形は変えていない。足したのは、別のコンテナのサーバーの URL とトークンの欄だけ。

## 足した設定

| 設定 (env) | 型・種類 | 既定 | 検査 |
| --- | --- | --- | --- |
| `ai_chat_url` (`AI_CHAT_URL`) | `ServiceUrl` (中身は文字列)・`[Secret]` | 空 | 空か、ホストのある `http(s)` の URL。利用者名・パスワード・問い合わせ (`?`) は `secret_in_url`、`#`・ほかの scheme・ホストの無いもの・空白や制御文字や `\` のあるものは `malformed`。ほかの機械への平文の `http://` は `ai_chat_allow_plaintext` が無ければ `plaintext_off_machine`。`ai_chat_token` を含めば (書いたまま・URL の読み手が読んだ形・`%XX` を読んだ形のどれでも、大文字と小文字を区別せず) `secret_in_url` |
| `ai_chat_token` (`AI_CHAT_TOKEN`) | 文字列・`[Secret]` | 空 | 空か、空白の無い印字できる ASCII で 256 文字まで (外れると `malformed`。Bearer のヘッダに入るもの)。そのうえで `aic_` で始まる 47 文字以上 (外れると `not_a_chat_token`)。`ai_router_token`・`ai_router_worker_token` と同じ値も `not_a_chat_token` |
| `ai_chat_allow_plaintext` (`AI_CHAT_ALLOW_PLAINTEXT`) | 真偽 | false | — (`ai_router_allow_plaintext` とは別。片方の許可はもう片方に効かない) |

- `Invalid` に `SecretInUrl` (`secret_in_url`) と `NotAChatToken` (`not_a_chat_token`) を足した。画面の訳は `settings.invalid.secret_in_url`・`settings.invalid.not_a_chat_token` (ja・en)。後者の訳は「`air_` は AI-Router のトークン、`aics_` は期限つきの短いトークン」と言う。
- トークンの形は `setup/constants.json` の 3 つの値で、バックエンドの検査 (`common::setup_constants`) とインストーラの検査 (同名のシェルの変数) が同じ値を読む。

  | 定数 | 値 | 出どころ (ai-chat の `apps/backend-rs/server/src/tokens.rs`) |
  | --- | --- | --- |
  | `AI_CHAT_TOKEN_PREFIX` | `aic_` | `TOKEN_PREFIX`。AI-Router のトークンは `air_`、ai-chat の期限つきの短いトークンは `aics_1.<claims>.<tag>` で、どちらも `aic_` では始まらない |
  | `AI_CHAT_TOKEN_MIN_CHARS` | 47 | `aic_` (4 文字) と、32 バイトの乱数を base64url (詰め物なし) にした 43 文字。ai-chat が作るトークンはちょうどこの長さなので、これより短いものは途中で切れたものか、ai-chat のトークンではない |
  | `AI_CHAT_TOKEN_MAX_CHARS` | 256 | `MAX_TOKEN_CHARS` (サーバーがヘッダから読む長さの上限) |

  上限を 47 に固定しなかったのは、ai-chat が乱数の長さを伸ばしても読める長さ (256) までは受けるため。
- `ServiceUrl` は、渡された文字列ではなく、URL の読み手 (url crate) が読んだ結果を、最後の `/` を除いて持つ。url crate はタブと改行を黙って取り除き、`\` を `/` と読むので、文字列のままで持つと、書いてある先と要求が実際に向かう先が食い違う。ホストの大文字や既定のポート (`https://Chat.example.com:443/`) も読んだ形 (`https://chat.example.com`) になるので、道の無い URL を「道を隠した」とは言わない。空白・制御文字・`\` のある文字列と、ホストのある `http(s)` の URL でない文字列は、渡されたまま持ち、検査が `malformed` で断る。
- URL の中のトークンを探すのは、トークンが `aic_` の形のときだけにした。形の外れた短い値 (`h` など) はどの URL にも含まれるので、トークンの誤り 1 つに URL の誤りが重なって出ていた。
- `ai_router_url` の検査 (`http_url_or_empty`) は変えていない。平文の判定の関数は 2 つの行で使うので `router_url_is_plaintext_off_machine` から `is_plaintext_off_machine` に名前を替えた (中身は同じ)。

## 入口ごとの入れ方

| 入口 | 変えたもの |
| --- | --- |
| 設定の表 | `apps/backend-rs/core/src/settings.rs` の `settings!` に 3 行。型 `ServiceUrl` (`SettingValue`: `normalized` は前後の空白を落とし、URL の読み手が読んだ形 (最後の `/` なし) にする・`redacted` は origin・`or_configured` は「見せた origin がそのまま返ってきたら、設定済みの URL (道ごと)」)。検査は行の `service_url`・`chat_token` と、`Settings::validate()` の平文・トークンの入った URL・AI-Router のトークンと同じ値。`for_index_worker()` は `ai_chat_url` と `ai_chat_token` を空にする |
| env の伝搬 | `setup/host/10-settings.sh` の `settings_table` に 3 行。書き込み先は `cb` (コンテナの設定と backend.env)。**`i` (index-worker.env) は付けない** |
| TOML | 表の行がそのまま TOML のキー。`rag-deploy.toml.example` の `[ai]` に例、`docs/settings-reference.toml` は `./async-setup.sh settings --toml` の出力に書き直した |
| インストーラの入力の検め | `setup/host/20-config.sh` の `source_config` の最後に `validate_chat_token AI_CHAT_TOKEN …` と `validate_service_url AI_CHAT_URL …`。Rust の検査と同じこと (トークンの形と AI-Router のトークンとの一致・scheme・`@`・`?`・`#`・空白と制御文字と `\`・トークンを含む (`%XX` を読んだ形も)・ホストとポートの形・ポートは 65535 まで・平文) を、何も書く前に止める。シェルの側は Rust より厳しい: 印字できる ASCII だけを受けるので別の文字のホスト (IDN) を断り、ホストは英数字と `._~%-` か角括弧の IPv6 だけで、`127.1` や 10 進の IP をループバックと読まない。**止めるときの文は設定の名前だけを言い、値を繰り返さない** |
| `apply-config`・`render` | 表から作るので変えていない (backend.env に 3 行が載る。`apply-config` は `INSTALL_*` 以外を当て直すだけ) |
| 完了の表示 | `setup/host/70-summary.sh` に `print_ai_chat_summary`: 設定があるときだけ `Chat server:   <origin>  (token: set)`。道とトークンは出さない |
| 共有の値 | `setup/constants.json` に `AI_CHAT_TOKEN_PREFIX`・`AI_CHAT_TOKEN_MIN_CHARS`・`AI_CHAT_TOKEN_MAX_CHARS`。コンテナのインストーラの束 (`setup/bundle-container.sh`) は定数を全部書き込むが、この 3 つを読むのはホストの検査だけなので、束の中の `AI_CHAT_TOKEN_*` の行の前にだけ、shellcheck の SC2034 (使われない変数) を外す 1 行を置く。ほかの定数が使われなくなれば、今までどおり shellcheck が言う |
| セットアップの画面 (無認証) | `/api/setup/defaults` は `Settings::redacted()` を返すので、`ai_chat_url` は origin だけ、`ai_chat_token` は `""`。`configured_secrets` に、設定済みの側 (道のある URL・トークン) の名前が出る |
| 画面 | `ChatServerPart.tsx` (AI バックエンドの節の、AI-Router の下)。URL・平文の許可・トークン (`type="password"`・`autocomplete="new-password"`。AI-Router のトークンの欄も `new-password` に揃えた)。セットアップの画面では、`configured_secrets` に `ai_chat_token` があれば「設定済み (空欄のままなら変更しない)」、`ai_chat_url` があれば「道は出していない。この origin のままなら変えない」。env が決める行は触れない (3 つの行のどれか 1 つでも env が決めていれば部品ごと。`aiBackendsReport.ts` の `CHAT_SERVER_SETTINGS` と `anyPinned`) |
| 「空欄のままなら変えない」の文 | トークンの欄の説明 (`chat.tokenHint`・`router.tokenHint`) から「空欄のままなら変えない」を外し、別のキー (`tokenKeptHint`) にして、セットアップの画面で `configured_secrets` にその行があるときだけ出す。管理者の設定の画面は本物のトークンを欄に入れ、PATCH は `or_configured` を当てないので、空にして保存するとトークンは消える。前の文は、その画面でも「変えない」と言っていた (AI-Router の欄は前から) |
| AI-Router のトークンの欄 | セットアップの画面で「設定済み」が出ていなかった (`AiRouterPart.tsx` は死活の答え `status?.configured` を見ていたが、セットアップの画面には死活の答えが無い)。`isConfiguredSecret(config, 'ai_router_token')` を読む形にした |
| e2e の模擬 | `apps/frontend-web/e2e/scenarios/admin.mjs` の `setupDefaults` (セットアップの画面) と `runtimeConfig` (管理者の設定) に、`ai_router_*` の 4 行と `ai_chat_*` の 3 行を、サーバーの答えの形で足した。前者はトークンが空・チャットの URL は origin・`configured_secrets` に 4 つの名前、後者は全部の値 |
| 画面の型 | `UnifiedConfig` の `oidc_client_secret_configured` を `configured_secrets: SecretSettingKey[]` にした (`isConfiguredSecret`)。OIDC のシークレットの欄も同じ印を読む。送るときは `settingsOf` が外す (サーバーは知らないキーを断る) |
| 文書 | `docs/setup.md` (「チャットサーバーにつなぐ」と設定の分類の表)・`docs/ai-features.md` (「チャットサーバーへの接続」)・`docs/architecture.md` (トークンを索引のワーカーに渡さないこと) |

DB のスキーマは変わらない (設定は表 `settings` の行。キーが 3 つ増えるだけ)。移行のコードは書いていない。

### セットアップの画面で URL を origin だけにした理由と、往復

URL の検査は利用者名・パスワード・問い合わせを断るが、前にプロキシを置く構成では道 (パス) に鍵があり得る。サインインの前に開く画面と、その API の答えには origin だけを出す。そのために `ai_chat_url` を `[Secret]` にし、`redacted` を origin にした。フォームが origin をそのまま送り返したら、設定済みの URL を道ごと残す。違う値・空は、フォームの値として受ける (空はチャットサーバーなし)。一つだけ、設定済みの URL から道だけを外したいときに、origin を送ると「変えない」と読まれる (そのときは管理者の設定の画面で直す。管理者の画面は URL を全部見せる)。

管理者の設定の画面 (`GET /api/fs/config`、管理者だけ) は、ほかの秘密 (`ai_router_token`・OIDC のシークレット・Drive の鍵) と同じく、`ai_chat_token` と URL の全部を返す。これは変えていない (下の「決めたこと」の 3)。

## 秘密の扱い

- **出る所**: backend.env (0600) とコンテナの設定のファイル、管理者の `GET /api/fs/config` だけ。
- **出ない所**: セットアップの画面と `/api/setup/defaults` (origin と `configured_secrets` だけ)・公開の設定 (`/api/v1/public/config/shell`、`[Public]` でない)・索引のワーカーの設定 (`/api/v1/worker/config` の `for_index_worker`) と index-worker.env・`/config/ai-backends` (`pinned` は名前だけ)・検査の誤り (`{field, code}` だけ)・env を読むときの警告 (`checked` は行の名前と `invalid` だけ)・監査 (「Updated one or more…」の文だけ)・インストーラの止める文・`render` の出力・完了の表示 (origin と set/not set)。

### 探した結果

秘密に見える値 (トークン `aic_…SECRET…`・道の鍵 `k-…KEY…`) を入れて、全部の答えとログを探した。本物の dev には書いていない。

1. **起動したサーバー (セットアップの画面のモード)**: 一時のディレクトリに設定 DB を置き、env に `AI_CHAT_URL`・`AI_CHAT_TOKEN`・鍵の入った `AI_CHAT_URL` (env の検査で断られる側) を渡して `fs` を起こした (FUSE の前で止まる、セットアップの画面のモード)。`/api/setup/defaults`・`/api/setup/status`・`/api/fs/config`・`/api/v1/public/config/shell`・知らない道・トークン無しと誤ったトークンの POST・検査で断られる POST (トークンの入った URL) の答えと、標準出力・標準エラー (ログ) を `rg` で探して、値は 0 件。結果は下の「確かめたこと」。
2. **アプリの答え (試験)**: `api::config` の試験 `the_chat_servers_token_is_in_the_admins_settings_only` が、管理者の `GET /config` だけが値を持ち、ワーカー・公開・AI の報告・管理者でない利用者への答え・断られた PATCH に値も道も無いことを見る。`bootstrap::setup` の試験 `the_setup_page_is_told_the_chat_servers_origin_and_never_its_token` が、セットアップの画面の答え・断られた POST に値が無く、見せた origin と空のトークンを送り返すと設定済みの値が残ることを見る。
3. **インストーラ (試験)**: `setup_script` の試験が、`render` の書いたファイルのうちトークンを持つのは backend.env (0600) だけ・index-worker.env に `AI_CHAT_` が無い・`render` の出力に値が無いこと、止める 21 通りの文に値が無いこと、完了の表示が origin だけであることを見る。

1 の起動したサーバーでの探索は、レビューの直しの前に行った (そのときのトークンは今の形の検査の前のもの)。直しは検査を厳しくしただけで、値を外へ書く所を増やしていない。直しの後は 2 と 3 の試験を、今の形のトークン (`aic_` と 43 文字) で流し直した。1 は流し直していない。

## 番人

- `scripts/check-settings-registry.sh` の (b2) (「設定の表の行だが、値を誰も使わない」) は、S3 までバックエンドの本番のコードが 3 行を読まないので気にした。設定の画面がキーを書く (`ChatServerPart.tsx`) ので、(b2) の定義 (「フロントが欄の名前を書く」) どおり通る。許可リスト (`settings-registry-allow.txt`) に足す道は無い (表にある名前を許可リストに書くと (d) が落ちる)。**(b2) は `settings.generated.ts` が全部のキーを書くので、どの行でも必ず通る** (気づいた弱さ。この段では直していない。「次の段へ」)。
- `the_setup_table_writes_the_defaults_of_the_settings` (表の既定値の一致)・`the_variables_of_the_settings_are_read_here_only`・`the_installer_carries_the_constants` (`AI_CHAT_TOKEN_MAX_CHARS` も束に入る)・`the_frontend_types_are_generated_from_the_settings` (書き直した)・`secrets_are_not_shown_and_a_blank_one_keeps_the_configured` (チャットの 2 行を足した)・画面の `cssModuleClasses`・`cssModules`・`translationKeys`。

## 足した試験

| 場所 | 試験 |
| --- | --- |
| `core/src/settings.rs` | `the_chat_server_rows_are_an_address_without_a_key_and_a_secret` (新。レビューの後に、読んだ形で持つこと・タブと改行と `\`・`%XX` で書いたトークン・トークンの形と AI-Router のトークンとの一致・形の外れたトークンを URL から探さないこと・送り返された origin の読み (別のポート・道つき・大文字) を足した)・`secrets_are_not_shown_and_a_blank_one_keeps_the_configured` (2 行足した) |
| `core/src/setup_script.rs` | `the_chat_servers_token_goes_to_the_backend_only`・`the_setup_refuses_a_chat_server_address_with_a_key_and_does_not_repeat_it`・`the_setups_summary_names_the_chat_servers_origin_only` (新)・`the_setup_runs_no_ai` (backend.env の 3 行)。`rendered` は出力を `render.log` に残す (`render_log`) |
| `src/bootstrap/setup.rs` | `the_setup_page_is_told_the_chat_servers_origin_and_never_its_token` (新) |
| `src/api/config.rs` | `the_chat_servers_token_is_in_the_admins_settings_only` (新) |
| 画面 | `ChatServerPart.test.tsx` (4 件、新)・`configService.test.ts` の「the secrets the setup page is not sent」(2 件、新)。レビューの後: `AiRouterPart.test.tsx` (「設定済み」の試験を、セットアップの画面と設定の画面の 2 件に分けた)・`UnifiedConfigForm.test.tsx` の「OIDC client secret」(1 件、新)・`aiBackendsReport.test.ts` (2 件、新) |

## 変異

### 初めの 15 個 (レビューの前)

15 個を 1 つずつ入れ、その変異を見るはずの試験を流して、全部が落ちることを確かめた。毎回、元のファイルを写しから戻して `touch` し、最後に全部のファイルが入れる前と同じ sha256 であることを確かめてから、下の「確かめたこと」を流し直した。

| 変異 | 落ちた試験 |
| --- | --- |
| `ai_chat_token` を `[Secret]` にしない | `secrets_are_not_shown…`・`the_chat_server_rows…`・`the_frontend_types…`・`the_setup_page_is_told_the_chat_servers_origin…` |
| `ServiceUrl::redacted` が URL を全部返す | `secrets_are_not_shown…`・`the_chat_server_rows…`・`the_setup_page_is_told…` |
| 利用者名・パスワード・問い合わせを URL に許す | `the_chat_server_rows…` |
| トークンの入った URL を通す | `the_chat_server_rows…`・`the_setup_page_is_told…`・`the_chat_servers_token_is_in_the_admins_settings_only` |
| チャットサーバーの平文の検査をしない | `the_chat_server_rows…` |
| `for_index_worker` がチャットのトークンを残す | `the_chat_server_rows…`・`the_chat_servers_token_is_in_the_admins_settings_only` |
| 表の `AI_CHAT_TOKEN` から `b` を外す (env の伝搬を外す) | `the_chat_servers_token_goes_to_the_backend_only`・`the_setup_runs_no_ai`・`check-settings-registry.sh` の (e) |
| 表の `AI_CHAT_TOKEN` に `i` を足す (索引のワーカーへ) | `the_chat_servers_token_goes_to_the_backend_only` |
| インストーラが URL を検めない | `the_setup_refuses_a_chat_server_address…` |
| インストーラの止める文が URL を繰り返す | `the_setup_refuses_a_chat_server_address…` |
| インストーラがトークンを検めない | `the_setup_refuses_a_chat_server_address…` |
| 完了の表示が URL を全部出す | `the_setups_summary_names_the_chat_servers_origin_only` |
| 画面のトークンの欄を `type="text"`・`autoComplete="on"` に | `ChatServerPart` の「asks for a token the browser neither fills in nor keeps」 |
| 画面が設定済みのトークンを言わない | `ChatServerPart` の「on the setup page, says a token is set…」 |
| フォームが `configured_secrets` を送り返す (サーバーは知らないキーを断る) | `configService` の「are named on the form, and left out of what it sends back」 |

### レビューの後の 28 個

レビュー役は、試験が全部通ったまま生き残る変異を 4 つ見つけた (下の表の ★)。試験を足し、直した所ごとの変異と合わせて 28 個を 1 つずつ入れて、全部が落ちることを確かめた。入れ方は同じ (写しから戻して `touch`、最後に 33 のパスの sha256 が入れる前と同じ)。

| 変異 | 落ちた試験 |
| --- | --- |
| Rust: トークンの接頭辞を見ない | `the_chat_server_rows…` (`air_…`) |
| Rust: トークンの最小の長さを見ない | `the_chat_server_rows…` (`aic_short`) |
| Rust: AI-Router のトークンと同じ値を通す | `the_chat_server_rows…` |
| Rust: `ServiceUrl` が読んだ形でなく文字列を持つ | `the_chat_server_rows…` (`Chat.Example.COM:443`) |
| Rust: `service_url` が空白・制御文字・`\` を見ない | `the_chat_server_rows…` (タブ) |
| Rust: トークンを `%XX` を読んだ形で探さない | `the_chat_server_rows…` (`%5F`) |
| Rust: 形の外れたトークンも URL から探す | `the_chat_server_rows…` (`h`) |
| ★ Rust: `or_configured` が、送られた値が設定済みの URL の接頭辞なら設定済みを残す | `the_chat_server_rows…` (別のポートの origin) |
| シェル: トークンの形の検めを全部外す / 接頭辞だけ外す / 最小の長さだけ外す (3 個) | `the_setup_refuses_a_chat_server_address…` |
| シェル: AI-Router のトークンとの一致を見ない / `AI_ROUTER_WORKER_TOKEN` だけ見ない (2 個) | `the_setup_refuses_a_chat_server_address…` |
| シェル: ポートの上限を見ない | `the_setup_refuses_a_chat_server_address…` (`:70000`) |
| シェル: 空白・制御文字・`\` を見ない / `\` だけ見ない (2 個) | `the_setup_refuses_a_chat_server_address…` |
| シェル: トークンを `%XX` を読んだ形で探さない | `the_setup_refuses_a_chat_server_address…` |
| ★ シェル: トークンが空のときも URL の中を探す (`-z "$token"` を外す) | `the_setup_refuses_a_chat_server_address…` (URL があってトークンが無い、通る側の例) |
| シェル: 止める文がトークンを繰り返す | `the_setup_refuses_a_chat_server_address…` |
| 束: `AI_CHAT_TOKEN_*` の行の前の SC2034 の行を出さない | `scripts/check-shell.sh` (束ねたインストーラに SC2034 が出る) |
| 画面: AI-Router の「設定済み」を死活の答えから読む (前の形) | `AiRouterPart` の 2 件 |
| 画面: AI-Router の「空欄のままなら変えない」をいつも出す | `AiRouterPart` の「on the settings screen, does not say an emptied token is kept」 |
| 画面: AI-Router のトークンの欄を `autoComplete="off"` に戻す | `AiRouterPart` の「on the setup page, says a configured token is set…」 |
| 画面: チャットの「空欄のままなら変えない」をいつも出す | `ChatServerPart` の「says nothing of a path or a token the server does not hold」 |
| ★ 画面: OIDC のシークレットの「設定済み」を出さない / どれかの秘密があれば出す (2 個) | `UnifiedConfigForm` の「says a configured secret is set when the server names it, and only then」 |
| ★ 画面: `pinned` の一覧から 1 行を落とす / 全部が env のときだけ鍵をかける (2 個) | `aiBackendsReport` の「by any one of its settings the environment sets」 |

## 確かめたこと

レビューの直しの後に、全部を流し直した (2026-11-13)。ホストで流した (`cargo` は `vendor/ai-router-crates` の Release の資産で組む。重いコマンドは `flock` と `systemd-run --scope -p MemoryMax=9G` で包み、始める前の available は 15〜17 GB)。

- Rust: `cargo test --workspace --locked --no-fail-fast` が全部通る (fs 1,413・ignore 1、rag-core 284。レビューの直しは今ある試験の中に例を足したので、数は変わらない)。今回は揺れも出なかった (レビューの前の 1 回目の全体の実行では `api::files::delete_name_tests::a_folder_of_the_callers_own_is_deleted_whole` が 1 回落ちた。この段と関係の無いファイルの削除の試験で、単独では 3 回とも通った)。`cargo clippy --workspace --all-targets --no-deps --locked -- -D warnings` 警告 0。`cargo check --workspace --bins --locked` (rag-core を試験の feature なしで組む)。
- 画面 (`apps/frontend-web`、ホストで): `vitest run --configLoader runner` 225 ファイル 1,824 件が通る (レビューの前は 224 ファイル 1,820 件)。`tsc -p tsconfig.app.json --noEmit`。`eslint .` は誤り 0 (警告 103 は前からのもの。足したファイルには無い)。`vite build` (`e2e/build.sh WORKTREE`) が通る。Node のヒープは 3 GB では足りず落ち、7 GB で通った (`NODE_OPTIONS=--max-old-space-size=7000`。前からの大きさで、この段のせいではない)。
- CI の registry の仕事と同じもの: `bash -n` (入口・`setup/`・束ねたインストーラ)・`scripts/check-shell.sh` (shellcheck 0.11.0)・`LC_ALL=C scripts/check-settings-registry.sh` (全部 OK)・`./async-setup.sh settings --toml` と `docs/settings-reference.toml` が同じ・`scripts/check-doc-links.py`・`scripts/check-code-doc-refs.py`・`scripts/check-collabora-gate.sh`・`python3 -m unittest discover -s scripts/tests` (15 件)。
- `docs/settings-reference.toml` は、HEAD で表とずれていた (`ENABLE_GPU` の説明)。書き直した出力にはその行も入っている。
- 秘密の探索: 上の「探した結果」。起動したサーバーは 2 通り (道に鍵のある URL とトークン・env の検査で断られる値)。どちらも、答え 9 つ (`/api/setup/defaults` は `"ai_chat_url":"https://chat.example.com:8443"`・`"ai_chat_token":""`・`configured_secrets` に 2 つの名前)・ログ・設定のディレクトリのどこにも、値は無かった。env の検査で断られた値のログは `setting="ai_chat_url" … invalid=SecretInUrl` と `setting="ai_chat_token" … invalid=Malformed` だけ。アプリのモード (FUSE を張った後) は、このホストで FUSE と既定の局所のポートに触れることになるので起こしていない。そのかわりに、本番のコードで `ai_chat_url`・`ai_chat_token` を読むのは `settings.rs` だけ (`rg`)、`Settings` を丸ごと答えに書くのは管理者の `GET /config`・ワーカーの設定 (`for_index_worker`)・セットアップの画面 (`redacted`)・公開の行 (`public`) の 4 か所だけであることを確かめ、4 つ全部を試験が見る。

### 画面を実物のブラウザで見た

作業ツリーをビルドして `e2e/serve.mjs` で配り、headless Chrome で、e2e の模擬の API (`scenarios/admin.mjs` の `setup` と `settings`) を相手に、セットアップの画面と管理者の設定の画面を、広い幅とスマホの幅で 1 度ずつ開いた (4 回)。欄の値と説明は DOM から読んだ。

| 見たもの | セットアップの画面 (サインインの前) | 管理者の設定の画面 |
| --- | --- | --- |
| チャットサーバーの URL の欄 | `https://chat.lab.example.org` (origin)。「道は出していない。この origin のままなら変えない」が出る | `https://chat.lab.example.org/via-proxy` (道ごと)。その文は出ない |
| チャットサーバーのトークンの欄 | 空。placeholder は「設定済み (空欄のままなら変更しない)」。「空欄のままなら変えません」が出る | 模擬のトークン (`type="password"` で伏せ字)。placeholder は `aic_…`。「空欄のままなら変えません」は出ない |
| AI-Router のトークンの欄 | 空。「設定済み」と「空欄のままなら変えません」が出る (直しの前は出なかった) | 模擬のトークン。「空欄のままなら変えません」は出ない |
| OIDC のシークレットの欄 | 空。「設定済み」 | 模擬の値。placeholder なし |
| ページの HTML に模擬のトークン・道があるか | 無い | ある (管理者には全部を返す) |

どの回も、トークンの 2 つの欄は `autocomplete="new-password"`、訳の無いキー (`settings.aiBackends.…` がそのまま出る) は 0、横のはみ出しは 0。設定の画面のコンソールの誤りは 0。セットアップの画面のコンソールには、模擬がセットアップのモードを作るために返す 404 (`/config`) と 503 (`/user/info`) の誤りが出る (前からの模擬の形)。画像はここに貼っていない。

### 足した試験の数

- レビューの前: Rust 6 件 (rag-core 4・fs 2)、画面 6 件。広げたもの 3 件 (`secrets_are_not_shown_and_a_blank_one_keeps_the_configured`・`the_setup_runs_no_ai`・`configService` の「goes with every change the wizard makes」)。
- レビューの後: 画面 4 件 (`AiRouterPart` の 1 件を 2 件に分けた分の 1・`UnifiedConfigForm` 1・`aiBackendsReport` 2)。Rust は件数を足さず、`the_chat_server_rows…`・`the_setup_refuses_a_chat_server_address…` (止める例 9 → 21、通る例 9)・`the_setup_page_is_told…`・`the_chat_servers_token_is_in_the_admins_settings_only` の中の例を足し、トークンを今の形 (`aic_` と 43 文字) にした。
- 合わせて: Rust 6 件、画面 10 件。変異は 15 + 28 = 43 個で、全部が落ちた。

## 決めたこと

レビューの前に「親に確かめたいこと」として挙げた 6 つは、次のとおり決まった。

1. **`ai_chat_allow_plaintext` を 3 つ目の行として足したのは、そのまま** (方針の S1 の行は URL とトークンの 2 つ)。平文の検査 (RS-10) をチャットサーバーにも効かせるためで、`ai_router_allow_plaintext` を流用すると、片方の許可がもう片方を開く。
2. **`ai_router_url` を `ServiceUrl` にしてインストーラで検めるのは、別の段**。今は、無認証のセットアップの画面に URL の全体が出ていて、`20-config.sh` は `AI_ROUTER_URL` を検めない (`http_url_or_empty` は利用者名・問い合わせも通す)。
3. **管理者の `GET /api/fs/config` が秘密をそのまま返すのは、V1 で扱う** (前からの決まりで、全部の秘密の行にかかる。無認証の構成では、届く全員が管理者)。この段では変えていない。
4. **(b2) の番人の弱さは、V1 で扱う** (`settings.generated.ts` が全部のキーを書くので、どの行でも通る。生成物を外すと、今は `AI_ROUTER_WORKER_TOKEN` だけが当たる。試験のコードも「使う」に数える)。
5. **AI-Router のトークンの欄の「設定済み」は、直した** (上の「入口ごとの入れ方」)。
6. **AI-Router のトークンを `AI_CHAT_TOKEN` に書いたら断る** (`aic_` で始まらないもの、`ai_router_token`・`ai_router_worker_token` と同じ値)。書き間違えると、S3 から AI-Router の鍵がチャットサーバーに送られるため。

方針 (AI-Router のリポジトリの `chat-product-split-2026-11-07.md`) の S1 の ✅ は、親が付ける。この段は AI-Router のリポジトリに触れていない。

## 次の段へ

- **S3 (チャットサーバーへつなぐ)**:
  - `ai_chat_url`・`ai_chat_token` を読んでチャットサーバーへつなぐ (`router_turn.rs`・`router_files.rs`・`router_cards.rs` の相手を替える)。`ai_chat_*` の本番の読み手ができたら、(b2) の話のうちこの 3 行の分は消える。
  - ログと誤りに書くのは `ai_chat_url` の origin だけ (道に鍵があり得る)。トークンはどこにも書かない。
  - reqwest のリダイレクトが、別の origin へ `Authorization` を運ばないことを確かめる。
  - URL とトークンの片方だけがあるときの意味を決める (今はどちらも通る。インストーラも「URL があってトークンが無い」を通す)。空のときの意味 (チャットを出さない) と、完了の表示・画面の「空ならつなぎません」の文、AI-Router の節と同じ死活の表示 (`AiRouterStatus` に当たるもの) も。
  - アプリのトークン (`aic_`) で短いトークン (`aics_`) を作る形 (ブラウザへ渡すのは短い方)。
- **S2 (資産の表を 3 つにする)**: `aic_` と 256 を、`setup/constants.json` に写すのでなく、ai-chat の Release の crate の定数 (`tokens::TOKEN_PREFIX`・`MAX_TOKEN_CHARS`) から取るかを決める。今は写しで、ai-chat が形を変えても、こちらの試験は気づかない。
- **別の段**: `ai_router_url` を `ServiceUrl` にし、インストーラで検める (「決めたこと」の 2)。
- **V1**:
  - 管理者の `GET /api/fs/config` の平文 (「決めたこと」の 3)。
  - `Settings` の `Debug` は秘密をそのまま出す (`{:?}` で書けば出る。今、書いている所は無い)。
  - (b2) の番人から生成物と試験を外す (「決めたこと」の 4)。
  - TOML の `\u0000` を bash が黙って取り除く (値の中の NUL は、検めの前に消える)。
  - 型の違う値を送ったときの 422 の本文と TRACE のログに、送り手自身の値が出る (前から)。
- **セットアップの画面で道だけを外す**: 設定済みの URL から道だけを外したいとき、origin を送ると「変えない」と読まれる。管理者の設定の画面で直す (上の「往復」)。
- **dev (`rag-system-dev`)**: `rag-dev.toml` に `AI_CHAT_*` は書いていない (ai-chat の dev が無い。S3 で書く)。

## dev への反映

コミット 51db3d81 を push したあと、`rag-system-dev` の release のバイナリを作り直した (2026-11-13)。

- バックエンドの材料 (`apps/backend-rs`・`deploy/content-security-policies.env`・`setup/constants.json`) が HEAD と同じであること (`scripts/build-info.sh` が `RAG_BUILD_DIRTY=0`) と、コンテナでほかの cargo が動いていないことを確かめ、インストーラの `cargo_build` と同じ形 (利用者 `rag-dev-build`・`CARGO_TARGET_DIR=/var/lib/rag-system/dev/backend-target`・`cargo build --release --locked --workspace --bins`) で、共有の木 (`/opt/rag-system`) からビルドした (2 分 21 秒)。
- 再起動したのは `rag-backend` だけ。`GET /api/fs/system/version` は、前が `c44a0dd2…` (11-07)、後が `{"commit":"51db3d818d95ed07751de6d736428d5e959ecdf6","committed_at":"2026-11-13T20:42:01+09:00","dirty":false}`。起動のログの WARN は、無認証の構成の知らせ 1 行だけ (前から)。
- 管理者の `GET /api/fs/config` に 3 行が出る (`ai_chat_url` は空・`ai_chat_token` は空・`ai_chat_allow_plaintext` は false)。dev の設定・データ・利用者は変えていない。
- `rag_index_worker` のバイナリも同じビルドで新しくなったが、`rag-index-worker` は再起動していない (この段はワーカーの動きを変えていない。次に起動したときに新しいバイナリになる)。
- `ai-router-dev` には触れていない。

## 範囲の外で気づいたこと (直していない)

- `apps/frontend-web/src/locales/__tests__/translationKeys.test.ts` は、きれいな checkout (CI) で 2 件落ちる。HEAD に無い `apps/ui-kit/src/`・`apps/chat-ui/src/` を読むためで、手元ではほかのセッションの追跡外のディレクトリがあるので通る (上の 1,824 件は、それがある手元の数)。
- `scripts/check-settings-registry.sh` は、ホストの ja のロケールで `comm: … is not in sorted order` を出す。`LC_ALL=C` を付ければ出ない (CI は C)。
- `vite build` は Node のヒープ 3 GB では落ちる (上の「確かめたこと」)。

## 後始末

`cargo test` は `/tmp` に試験の置き場 (`rag-setup-render-*`・`rag-db-*`・`rag-test-pool-*`・`rag-setup-test-*`・`rag-durable-*`) を残す。**消していない。** 持ち主はどれも同じ利用者で、作った実行は時刻でしか分けられず (この段の実行は 11-12 の 20 時〜22 時台と 11-13 の 20 時台。11-07 のものはほかの実行)、共有の `/tmp` をまとめて消す操作は権限の仕組みが断った。中身は試験が作った一時のディレクトリで、秘密に見える値は試験用の作り物だけ。出どころの分からない `/tmp/rag-chat-heavy-opening.json` にも触れていない。
