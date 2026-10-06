# 監査 段 18: 構築スクリプトと公開面 (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/done/project-audit-fixes-remaining-2026-09-28.md) の段 18。
調査: [project-audit-2026-09-25.md](../research/done/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## 共通部品

| 何を作ったか | どこ |
| --- | --- |
| 設定表の検査に (e) を足した: Rust のバイナリ (fs・rag_index_worker・whisper_service・llama-native-launcher) が読む名前は backend.env に、ai-worker が読む名前は ai-worker.env に書かれるか。書かれる名前は、表の書き込み先 (b / a) と、`write_backend_env` / `write_ai_env` が直に書く行 (RAG_DATA_DIR・FS_OIDC_* など) から取る。セットアップ中にだけ走るスクリプトは許可リストの `@setup-time`、わざと書かない読み手は `@env-exempt` で外す | `scripts/check-settings-registry.sh`、`scripts/settings-registry-allow.txt` |
| 同じく (f) を足した: 利用者向けの文書 (README・docs/*.md・rag-deploy.toml.example) に出てくる、表の名前と同じ接頭辞 (FS_・AI_・PHOTO_ …) の語が、表にも許可リストにも無ければ落とす。直す予定の既知のもの (PA-298・PA-299 の 9 件) は `@doc-stale <文書> <名前>` に書き、文書から消えたら行を消すよう促す | 同上 |
| env を読むヘルパの別名 (`use env_opt_out as env_flag_enabled`) もヘルパとして数える。これが無いと、別名で読む名前 (AI_YTDLP_ALLOW_PRIVATE_URLS など 7 件) が「読まれている」に入らなかった | `scripts/check-settings-registry.sh` |

CI の registry ジョブは前から `scripts/check-settings-registry.sh` を回しているので、(e)・(f) もそのまま CI で落ちる。

## PA-295 (low)・PA-248 (medium)・PA-302 (low): 設定表の書き込み先と既定値が読み手と合っていない

- PA-295: AI_VECTOR_SIZE・AI_YTDLP_ALLOW_PRIVATE_URLS・PHOTO_VIDEO_MAX_FRAMES・AI_INDEX_MAX_UNITS_PER_FILE は Rust が読むのに書き込み先が `ca` (ai-worker.env)、LLAMA_CPP_LIBRARY_PATH は `c` だけで、どれも backend.env に載らず、設定しても効かなかった。
- PA-248: 索引ワーカー (backend.env で起動) は INTERNAL_BACKEND_API_URL を読むのに、書き込み先は `ca` で、既定も固定の 3000 だった。FS_API_PORT を変えると、索引ワーカーは自分のバックエンドに届かなくなった。ai-worker の既定も 3000 の固定。
- PA-302: FS_OIDC_ADMIN_ROLES の既定は固定の RAG-Admin で、セットアップが作る管理者グループ (OIDC_ADMIN_GROUP) を変えると、管理者が 1 人もいなくなった。

| 何を変えたか | どこ |
| --- | --- |
| 4 件の書き込み先を `ca` → `cb`、LLAMA_CPP_LIBRARY_PATH を `c` → `cb` (ai-worker はどれも読まない) | `async-setup.sh` の settings_table |
| INTERNAL_BACKEND_API_URL を `cba` にし、既定を `http://127.0.0.1:${FS_API_PORT}/api/v1/internal` にした。FS_API_PORT は ai-worker の既定にも使うので `cba` | 同上 |
| 索引ワーカーの既定は `default_internal_api_url()` (FS_API_PORT から作る)。ai-worker の既定も FS_API_PORT から作る (空で書かれたときは AI ノードの印なので空のまま) | `workers/rag_index_worker/config.rs`、`apps/ai-worker/ai_worker_common.py` |
| FS_OIDC_ADMIN_ROLES の既定を `$OIDC_ADMIN_GROUP` にし、説明に「別名にするなら両方を書く」を足した | `async-setup.sh` の settings_table |
| (e) で見つかった同じ型の 1 件: バックエンドはログアウト後の戻り先に APP_PUBLIC_URL を読むが、書き込み先は `c` だった。戻り先は FS_OIDC_REDIRECT_URL (APP_PUBLIC_URL から作る) にも落ちるので結果は同じだったが、`cb` にした | 同上 |
| `docs/settings-reference.toml` を `./async-setup.sh settings --toml` で作り直した | `docs/settings-reference.toml` |

backend.env と ai-worker.env はセットアップが書くので、dev に効くのは次の dev のセットアップから。

### 確認

- `scripts/check-settings-registry.sh`: (a)〜(c)・(e)・(f) とも OK。直す前の表では (e) が上の 7 件 (PA-295 の 5 件・INTERNAL_BACKEND_API_URL・APP_PUBLIC_URL) を出し、(f) が AI_Chat.md の 8 件と ai-features.md の 1 件を出した。
- async-setup.sh を関数だけ読み込んで `apply_setting_defaults` を回し、FS_API_PORT=3100・OIDC_ADMIN_GROUP=Ops-Admin で INTERNAL_BACKEND_API_URL が `:3100`、FS_OIDC_ADMIN_ROLES が Ops-Admin になること、`settings_for_dest b` / `a` に新しい名前が入ることを見た。`bash -n` (ホスト側とコンテナ側のヒアドキュメント)。
- `cargo test --lib` 703 件 (足したもの 1 件: 既定の URL が FS_API_PORT に従う)。clippy 0 件。ai-worker の式は、未設定・FS_API_PORT=3100・空で書かれた場合の 3 通りを python3 で評価した。

## 共通部品 (続き): 秘密の扱いを 1 か所にする

| 何を作ったか | どこ |
| --- | --- |
| `resolve_setup_secrets`: 秘密 (表の `!secret`) をそろえる 1 本の手順。コンテナとデータのマウントの後に呼ぶ。(1) ノードの役割で持たない秘密は使わない (`role_secret_names`: AI ノードは FS_AI_INTERNAL_API_TOKEN だけ)、(2) 値が無いものはコンテナの写しから読み戻す、(3) `.toml` に切り替えた後なら同じ名前の `.env` の値を引き継ぐ、(4) それでも無いものだけを作る (AI ノードでは作らない)、(5) 2〜4 で埋めたものだけをホストの秘密ファイル (`.toml` はサイドカー、`.env` は本体) に書く | `async-setup.sh` |
| コンテナ側の写し `$RAG_CONTAINER_DATA_DIR/system/setup-secrets.env` (0600、値は base64)。コンテナのインストールスクリプトがデータの準備の直後に毎回書き直す。データと同じディスクなので、その秘密で作った Authentik の PostgreSQL と一緒に残る | 同上 (`write_setup_secrets_copy`) |
| 写しの読み戻しは source しない: コンテナは信頼できないファイルを解析するサービスが動くぶんホストより信用できないので、「表の秘密の名前=base64」の行だけを受け取る (`read_container_secret_copy`) | 同上 |
| `apply_setting_defaults` は秘密を埋めない。秘密は FS_ENV_DEFAULTED (PA-16 の「既定値」) にも数えない | 同上 |

## PA-162 (medium)・PA-294 (low)・PA-166 (high): 秘密の生成と保存がノードの役割とホストのファイル 1 つに頼っていた

- PA-162: AI ノードでは、`source_config` が FS_INTERNAL_API_TOKEN の有無を見た直後に既定値の適用がそれを自動生成し、秘密のファイルに書いた。2 回目の実行は自分が書いたその値で必ず止まった。
- PA-294: rag-deploy.toml.example の AI ノードの手順は FS_INTERNAL_API_TOKEN をコピーするよう書いており、その通りにすると止まった (正しくは FS_AI_INTERNAL_API_TOKEN)。
- PA-166: 自動生成した秘密はホストの `<設定名>.secrets.env` (`.env` なら本体) にしか無いのに、完了メッセージは「インストーラのディレクトリは消してよい」と案内した。消した後に再クローンして更新すると秘密が作り直され、Authentik が既存の PostgreSQL に接続できなくなった。`.env` から `.toml` に切り替えたときも同じことが起きた。

| 何を変えたか | どこ |
| --- | --- |
| AI ノードは秘密を作らない。FS_AI_INTERNAL_API_TOKEN 以外の秘密 (FS_INTERNAL_API_TOKEN のほか、写してきた FS_COOKIE_KEY など) は、書いてあっても空にして警告する。ホストの秘密ファイルにあればそこから消し、設定ファイル本体にあれば「消してください」と出す。止めるのは FS_AI_INTERNAL_API_TOKEN が設定にも写しにも無いときだけ (コンテナがまだ無ければ、コンテナを作る前に止める) | `async-setup.sh` (`role_secret_names`・`resolve_setup_secrets`・`source_config`) |
| 例の AI ノードの手順を FS_AI_INTERNAL_API_TOKEN にし、ほかの秘密は写さないと書いた。setup.md の「置くと止まる」も「使わずに空にし警告する」に直した | `rag-deploy.toml.example`、`docs/setup.md` |
| 秘密はコンテナにも写しを置き、ホストに無いものは読み戻す。`.toml` の横に同じ名前の `.env` があれば、その秘密を引き継ぐ。設定ファイル本体に書いた秘密はサイドカーに写さない (以前は写していたので、後から本体を書き換えてもサイドカーの古い値が勝った) | `async-setup.sh` |
| 完了メッセージは、秘密のホストのファイルとコンテナの写しの場所を示し、ホストのファイルを保管するよう案内する。Authentik の初期パスワードの場所もサイドカーを指す | 同上 (`print_summary`) |

コンテナの写しは次のセットアップで初めてできる (dev も同じ)。それまでは、ホストの秘密ファイルが唯一の保存先のまま。

### 確認

async-setup.sh を関数だけ読み込み、`lxc` を偽物 (コンテナの写しを一時ディレクトリに向ける) にして、`load_config_file` → `apply_setting_defaults` → `resolve_setup_secrets` → コンテナ側の `write_setup_secrets_copy` を回した。

- 新しいフルノード (TOML に OIDC_CLIENT_SECRET だけ書く): 12 個の秘密がそろい、サイドカー (0600) には作った 11 個だけが入る。コンテナの写し (0600) には 12 個。
- サイドカーを消して、写しのあるコンテナで再実行: 11 個とも写しから読み戻し、サイドカーは元と同じ中身に戻る。写しが無ければ作り直しになる (直す前の動き)。
- 改行・`'`・`"`・`$`・`` ` ``・`\` を含む値が、写しと読み戻しを通って変わらない。
- AI ノード: 前の実行が残した FS_INTERNAL_API_TOKEN と写してきた FS_COOKIE_KEY はサイドカーから消え、2 回目も止まらない。TOML 本体の FS_INTERNAL_API_TOKEN は空にして警告。TOML からトークンを消しても写しから読み戻す。設定にも写しにも無いときだけ止まる。
- `.env` から `.toml` に切り替えた場合: `.env` の AUTHENTIK_PG_PASS・AUTHENTIK_SECRET_KEY を引き継ぐ。`.env` の設定では、従来どおり本体に書く (0600)。
- `bash -n` (ホスト側とコンテナ側のヒアドキュメント)。実際のセットアップ (コンテナの作成) は通していない。

## PA-297 (low): Qdrant の API キーは自動生成すると書いてあるのに、生成も設定もされず無認証で動いていた

setup.md は QDRANT_API_KEY を自動生成する秘密に挙げていたが、設定表の既定は空で、compose の qdrant にもキーを渡していなかった。Qdrant は compose のネットワークの上で無認証のまま動き、Collabora が WOPISrc を取りに行く先 (PA-156) を含め、同じネットワークの誰でも読み書きできた。

| 何を変えたか | どこ |
| --- | --- |
| QDRANT_API_KEY を `!secret:36` にした (PA-166 の手順で作り、ホストとコンテナの写しに残す。AI ノードは作らない) | `async-setup.sh` の settings_table、`docs/settings-reference.toml` |
| compose の qdrant に `QDRANT__SERVICE__API_KEY` を渡す。バックエンドと索引ワーカーは前から backend.env の QDRANT_API_KEY を `api-key` ヘッダで送っている。サービス監視の `/healthz` はキー無しで通る | `async-setup.sh` (`write_support_compose`) |

効くのは次のセットアップから (dev も同じ)。そのセットアップの中では、compose が qdrant をキー付きで作り直してから systemd のユニットを再起動するまでの間、古いバックエンドはキー無しで 401 を受ける。

### 確認

- ホストで捨てる qdrant のコンテナをキー付きで起動し、`/healthz` はキー無しで 200、`/collections` はキー無しで 401・キー付きで 200 を返すことを見た (コンテナは消した)。
- `write_support_compose` を一時ディレクトリに向けて回し、できた compose を `docker compose config` で検証した (qdrant の environment にキーが入る)。
- 秘密の手順 (PA-166 の偽の `lxc` での試験) で、フルノードでは QDRANT_API_KEY ができてサイドカーに入り、AI ノードでは作られないことを見た。

## 共通部品 (続き): Caddy の中継の経路を 1 つの表から作り、Vite の表と突き合わせる

| 何を作ったか | どこ |
| --- | --- |
| `CADDY_PROXY_ROUTES` (1 行 1 経路: パス・行き先 backend / collabora・本文の上限) と、その 1 行を handle ブロックにする `caddy_proxy_handle`。経路ごとの違い (/api/fs の書き換え・/api/v1/public のアップロード除外・cool.html は転送ヘッダを Caddy に任せる・/cool の Origin・Collabora は Cookie を落とす) は `caddy_proxy_handle` の case だけに置いた。手で並べていた 12 本の handle と本番の /share をこれで作る | `async-setup.sh` (コンテナ側の `write_caddyfile`) |
| `scripts/check-proxy-routes.sh`: `CADDY_PROXY_ROUTES` と vite.config.ts の `server.proxy` のキーを突き合わせる。片方にしか無いのが正しい経路 (今は Caddy だけの /api/wopi: Collabora の WOPI 呼び出しは host.docker.internal 経由で Caddy に直に来る) はスクリプトの例外に理由付きで書く。CI の registry ジョブで回す | `scripts/check-proxy-routes.sh`、`.github/workflows/ci.yml` |

## PA-163 (medium): 本番の Caddy に /api/google-drive の経路が無く、Google Drive の OAuth 接続が 405 で失敗する

バックエンドは POST /api/google-drive/oauth/start と GET /api/google-drive/oauth/callback を持つが、本番の Caddy はこの経路を中継せず、最後の静的配信 (file_server) に落ちて POST が 405 になった。dev は Vite の server.proxy に経路があるので気づかなかった。

| 何を変えたか | どこ |
| --- | --- |
| `CADDY_PROXY_ROUTES` に `/api/google-drive backend 1MB` を足した (X-Forwarded-Proto / Host は公開 URL のもの。バックエンドは redirect_uri をこれから作る) | `async-setup.sh` |

Caddyfile はセットアップが書くので、dev に効くのは次の dev のセットアップから (dev では Caddy が /api/google-drive を Vite に回し、Vite がバックエンドへ中継するので、今も動いている)。

### 確認

- 直す前と後の async-setup.sh で、コンテナ側のスクリプトを読み込んで `write_caddyfile` を一時ファイルに向けて回し (本番と dev の両方)、できた Caddyfile を handle ブロックの集合として比べた。違いは /api/google-drive の 1 ブロックだけ (並びとコメントの位置は変わる。Caddy は path の handle を長い順に並べ直すので、並びは意味を持たない)。
- できた Caddyfile 2 つを rag-system-dev の caddy (2.6.2) で `caddy validate` (/root/pa-b/ の写しで。サービスには触れていない): どちらも Valid。
- `scripts/check-proxy-routes.sh`: 今の表で OK。表から /api/google-drive を消した写しでは「Vite にだけある: /api/google-drive」で落ちる。

## PA-156 (high): Collabora が認証なしで公開され、どの WOPI ホストも信頼したので、外から Collabora を踏み台に内部へ HTTP 要求を出させ、Office エンジンを無断で使えた

Caddy はアプリのサイトの /browser*・/hosting*・/cool* を認証なしで Collabora に中継する。compose の Collabora は `domain: '.*'` で全 WOPI ホストを信頼するつもりだった。WOPISrc に任意のホストを書いた /cool/<WOPISrc>/ws を開くと、Collabora は docker のネットワークの中からそのホストへ CheckFileInfo を取りに行った。/cool/convert-to などの REST 変換は coolwsd が送信元のアドレスでしか絞らず、Caddy と docker のネットワークを通ると誰でも private に見えるので、外から通った。

確かめて分かったこと: 今の coolwsd (26.04) は `--use-env-vars` の下で `domain` を読まず、既定の alias_groups mode="first" で動く。つまり「全部を信頼」ではなく「最初に来たホストだけを信頼」で、再起動の後に他人が先に接続すると、そのホストに固定される (dev では、いつも最初に来るのが自分のバックエンドなので動いていた)。

| 何を変えたか | どこ |
| --- | --- |
| `domain` をやめ、`aliasgroup1` に FS_WOPI_CALLBACK_URL の scheme://host:port (既定 `http://host.docker.internal:<APP_SERVICE_PORT>`) だけを書く。バックエンドは WOPISrc をいつもこの URL に書き換えるので、正しい WOPI ホストはこれ 1 つ | `async-setup.sh` (`write_support_compose`) |
| Caddy で `/cool/convert-to`・`/cool/extract`・`/cool/transform-document-structure`・`/cool/render-search-result`・`/cool/adminws`・`/cool/getMetrics`・`/browser/dist/admin` を 403 にする (`CADDY_BLOCKED_PATHS`)。どれも WOPI を通らずにファイルを受け取って変換・解析する REST か管理画面 | `async-setup.sh` (`write_caddyfile`) |

計画にあった「残る /browser・/cool に forward_auth でアプリのセッションを要求する」はしなかった。共有の閲覧者はログインせずに Collabora で Office を開く (PA-81 で直したもの。WOPI のトークンは共有の wopi-token が出す) ので、アプリのセッションを要求すると共有の Office の表示が壊れる。WOPI のホストを自分のバックエンドだけに絞れば、/cool から開けるのは有効な WOPI トークンを持つ文書だけになり (バックエンドが CheckFileInfo でトークンを検証する)、内部への要求と、トークン無しで Office エンジンを使う経路 (上の REST) はどちらも閉じる。

compose と Caddyfile はセットアップが書くので、dev に効くのは次の dev のセットアップから。

### 確認

ホストで捨てるコンテナ (collabora/code:latest = coolwsd 26.04.4.2、caddy 2.11.4 と 2.6.2) を立てて確かめた (コンテナは消した)。

- `domain=.*` の Collabora: WOPISrc を `http://evil.example.test:1234/...` にした /cool/.../ws で、Collabora は evil.example.test:1234 に接続しに行き (DNS で失敗)、ログに「Only allowed host is: evil.example.test:1234」が出た (mode="first")。
- `aliasgroup1=http://host.docker.internal:28080` の Collabora: 同じ要求は「No authorized hosts found matching the target host [evil.example.test]」で、HTTP の接続をせずに断る。WOPISrc が host.docker.internal:28080 のものは検査を通り、CheckFileInfo を取りに行く。
- 生成した Caddyfile (Collabora の上流だけ捨てる Collabora に向けた写し) を通して: Collabora へ直の `POST /cool/convert-to/pdf` は 200 (直す前の穴)、Caddy 経由は 403。`//cool/convert-to`・`/cool//convert-to`・`/cool/./convert-to`・`/cool/x/../convert-to`・`/cool/convert%2Dto`・`/cool/CONVERT-TO`・`/cool/extract-link-targets`・`/browser/dist/admin/admin.html` も 403。`/hosting/discovery` は 200 (バックエンドの Office の設定の取得とサービス監視が使う)、/cool/<WOPISrc>/ws は Collabora まで届く。2.6.2 でも 403 と 200 は同じ。
- 生成した compose を `docker compose config` で検証 (aliasgroup1 が入る)。生成した Caddyfile (本番・dev) を rag-system-dev の caddy 2.6.2 と caddy 2.11.4 で `caddy validate`: どちらも Valid。
- 途中で、compose のヒアドキュメントのコメントに書いたバッククォートが展開されることに、生成の試験で気づいて直した。

## 共通部品の手直し: 文書から消えた `@doc-stale` の行は落とさずに注意だけにする

段 20 の文書の修正 (PA-298・PA-299) は、許可リストの `@doc-stale` の行まで消すとは限らない。文書から名前が消えたのに行が残ったとき、(f) を落とすと、文書を正しく直したコミットで CI が赤くなる。残った行は害が無いので、「注意 (f) … 行を消す」を出すだけにした (`scripts/check-settings-registry.sh`)。

### 確認

HEAD の木に、作業中の docs/ai-features.md (AI_WORKER_URLS を消したもの) を重ねて回し、終了コード 0 で「注意 (f) … AI_WORKER_URLS」が出ることを見た。

## PA-165 (medium): backend.env / ai-worker.env を bash の `${var@Q}` で書いていたので、改行や ' を含む値が systemd で壊れて渡った

`write_backend_env` と `write_ai_env` は `printf '%s=%s\n' "$name" "${!name@Q}"` で書いていた。これを読むのは rag-backend・rag-index-worker・rag-whisper・rag-llama-embedding・rag-yomitoku・rag-face・rag-clip の `EnvironmentFile=` で、systemd は `$'…'` や `'\''` の連結を解釈しない。改行を含む値は `$'line1nline2'` に、`'` を含む値は `it''s a "quote"'` のようになって渡った。

| 何を変えたか | どこ |
| --- | --- |
| `env_quote` (値を二重引用符で囲み、`\`・`"`・`$`・`` ` `` の 4 つだけをエスケープする) と `env_line NAME 値` を足した。systemd の EnvironmentFile と bash の source は、二重引用符の中でこの 4 つだけをエスケープとして読み、ほかの `\` と改行はそのまま値に入るので、どちらでも同じ値になる | `async-setup.sh` (コンテナ側) |
| backend.env と ai-worker.env の全行 (表の設定・RAG_DATA_DIR・FS_ENV_DEFAULTED・MALLOC_ARENA_MAX・状態ディレクトリ・FS_OIDC_*) を `env_line` で書く | 同上 (`write_backend_env`・`write_ai_env`) |
| 設定表の検査 (e) が env ファイルに直に書かれる名前を拾うとき、`env_line NAME` も読む | `scripts/check-settings-registry.sh` |

bash だけが読むファイル (コンテナの /root/rag-dev.env、ホストの秘密ファイル) は今のまま (`@Q` / `%q`)。env ファイルはセットアップが書くので、dev に効くのは次の dev のセットアップから。

### 確認

- `write_backend_env` を一時ディレクトリに向けて回し、改行・`'`・`"`・`$5`・`${HOME}`・`` `id` ``・`\n`・末尾の `\`・前後の空白・`;` と `#`・空・タブを含む値を書いた。それを `bash` の `source` と、ホストの systemd 255 の `systemd-run --user -p EnvironmentFile=…` の両方で読み、どちらも元の値と一致した。前の `@Q` の形を同じく systemd で読むと、改行と `'` を含む値が壊れる (不具合の再現)。
- `scripts/check-settings-registry.sh`: (a)〜(c)・(e)・(f) とも OK (`env_line` で書いた RAG_DATA_DIR・FS_OIDC_* を、書かれる名前として拾う)。`bash -n` (ホスト側とコンテナ側のヒアドキュメント)。
- dev のコンテナの systemd 259 では試していない (共有の dev にユニットを作らないため)。

## PA-181 (low): realesrgan-ncnn-vulkan の zip をハッシュで確かめずに取得し、中のバイナリをバックエンド (root) から実行していた

| 何を変えたか | どこ |
| --- | --- |
| 取得した zip を固定の sha256 (`REALESRGAN_ZIP_SHA256`、v0.2.5.0 の realesrgan-ncnn-vulkan-20220424-ubuntu.zip) で確かめ、一致しなければ展開せずに止める | `async-setup.sh` (`install_realesrgan_native`) |

ハッシュは 2026-10-05 にリリースから取った zip で計った。GitHub の API はこの古い資産に digest を持たないので、中のバイナリの sha256 (22c2296a…cdbda9) が dev に以前から入っているもの (`/srv/rag-data/tools/realesrgan-ncnn-vulkan/realesrgan-ncnn-vulkan`) と一致することで、取得したものが前と同じだと確かめた。dev は既に入っているので、この取得は走らない (次に入れ直すときから効く)。

### 確認

- コンテナ側の `install_realesrgan_native` を一時ディレクトリに向けて回した: 本物の取得で展開でき、バイナリの sha256 が上と一致する。固定値を別の値に書き換えた写しでは「sha256 が固定値と一致しません」で止まり、バイナリは置かれない。
- `bash -n` (ホスト側とコンテナ側のヒアドキュメント)。

## PA-180 (low): native-stack-dist.sh fetch は展開先を消してからその場で展開し、ディレクトリがあれば中身を見ずにスキップしたので、初回の展開が途中で失敗すると壊れたバイナリ群が直らなかった

| 何を変えたか | どこ |
| --- | --- |
| 検証したアーカイブを同じディスクの一時ディレクトリ (`native-stack/.fetch-<木>.XXXXXX`) に展開し、最後まで展開できてから古い木と入れ替える。失敗したら一時ディレクトリを消して止まる (木は前のまま、無ければ無いまま)。入れ替えの間は古い木と新しい木が両方ディスクに載る | `scripts/native-stack-dist.sh` (`fetch_archive`) |
| 木ごとの完了の印 (`native-stack/.dist-complete/<木>`、中身はリリースタグ) を入れ替えの後にだけ書き、スキップはこの印がいまのタグのときだけにする。印が別のタグなら取り直す。前の実行が残した `.fetch-*` / `.old-*` は fetch の初めに消す | 同上 (`cmd_fetch`) |
| `pack` は手元の木に印を書く (その木がそのタグの中身そのもの) | 同上 (`cmd_pack`) |

印の無い木は、印を書く前の版で取ったものか、手元で作った木 (pack する側。このホストの native-stack も印が無い) で、どちらとも決められない。取り直すと 9.6GB を落とし直し、手元の木を上書きしてしまうので、印の無い木は前と同じく使い、「壊れていれば fetch --force」と出す。今の版の fetch は途中で止まっても木を残さないので、印の無い壊れた木はこれ以上できない。

### 確認

ダウンロードだけを手元のファイルの写しに替えた写しのスクリプトで、偽の manifest とアーカイブを使って回した。

1. 初回で prebuilt-binaries のアーカイブが壊れている (gzip の途中で切れる): 「展開に失敗しました」で止まり、`native-stack/` に prebuilt-binaries は無い (native だけが印付きで入る)。
2. 正しいアーカイブで再実行: native は印でスキップし、prebuilt-binaries を取って展開する (直す前はここで「存在するためスキップ」になり、壊れた木を使い続けた)。
3. 再実行: 両方とも印でスキップ。
4. タグと中身を変えた manifest: 両方を取り直して入れ替え、中身は新しいもの、印は新しいタグ、`.old-*` は残らない。
5. 印を消した木: 「完了の印が無い既存の木を使います」でスキップ。

`bash -n`。本物のリリースからの取得は試していない (このホストの native-stack は印が無いのでスキップされる)。

## PA-296 (low): 新しいクローンでは `./async-setup.sh` も `./async-setup.sh --dev` も「Config file not found: rag-deploy.env」で止まった

設定ファイルは `.toml` が無ければ `.env` を選んでいた。新しいクローンにはどちらも無いので `.env` が選ばれ、TOML のテンプレートをコピーする分岐に届かず、`.env` のテンプレート (`rag-deploy.env.example`、もう無い) を探して止まった。`--dev` も同じで、`rag-deploy.env` を土台に `rag-dev.env` を作ろうとして止まった。

| 何を変えたか | どこ |
| --- | --- |
| 既定は TOML。`.env` は、それしか無いときだけ選ぶ (本番は `rag-deploy.env` だけがあるとき、dev は `rag-dev.env` か、`rag-deploy.env` だけがあるとき)。どちらも無ければ `rag-deploy.toml` / `rag-dev.toml` | `async-setup.sh` (先頭の設定ファイルの選択) |
| 本番は前と同じく、テンプレートを写して「直してから再実行」で終わる。dev は `create_dev_toml_config` が `rag-deploy.toml` (無ければテンプレート) を写し、`.env` の版と同じ dev 用の値 (コンテナ名・バインド先・ポート・公開 URL・タイムゾーン・インスタンス名、`DEV_*` での上書き) を書いてそのまま続ける | 同上 (`ensure_config`) |
| `scripts/setup/set_toml_keys.py`: TOML のキーを値にする (行があれば書き換え、無ければ `[dev]` に足す)。`[env]` (表に無い環境変数の逃げ道) には足さない。書いた後に tomllib で読み直し、渡した値になっていなければ止める | `scripts/setup/set_toml_keys.py` |

### 確認

一時ディレクトリをカレントにして、async-setup.sh を読み込んで `ensure_config` を回した。

- 何も無い (本番): `rag-deploy.toml` をテンプレートから作り、「直してから再実行」で終わる。
- 何も無い (`--dev`): `rag-dev.toml` をテンプレートから作って続く。`load_toml_config.py` で読むと、コンテナ名 rag-system-dev・タイムゾーン Asia/Tokyo・公開 URL・インスタンス名が入っている。
- `--dev` で、運用者の `rag-deploy.toml` (PUBLIC_BIND_ADDRESS・CONTAINER_TIMEZONE・数値の APP_SERVICE_PORT と、最後に `[env]`) がある: 既存の 3 行は書き換え、残りは `[dev]` に足し、`[env]` は RAG_NATIVE_BACKEND だけのまま。公開 URL はその PUBLIC_BIND_ADDRESS から作る。
- `rag-deploy.env` だけがある: 本番は `rag-deploy.env`、dev は `rag-dev.env` を選ぶ (前と同じ)。
- `bash -n`。README と setup.md の書き方 (`rag-dev.toml` / `rag-deploy.toml`、「無ければ .env」) は、この動きと合う。

## PA-167 (medium): 設定から RAG_DATA_DIR が消えると、確認なしでホストのデータのマウントを外し、空のデータディレクトリで全サービスを作り直した

`configure_lxd_data_mount` は、RAG_DATA_DIR が空なら既存の rag-data ディスクデバイスをログ 1 行だけで外し、別のディレクトリなら黙って差し替えた。rag-deploy.env で運用中に rag-deploy.toml を置くと、TOML が優先されて .env の RAG_DATA_DIR が読まれなくなり、これが起きた。

| 何を変えたか | どこ |
| --- | --- |
| 既存のマウントを外す・差し替えるのは `ALLOW_DATA_MOUNT_CHANGE = true` のときだけにした。そうでなければ、今のマウント元と設定を並べて止める (外れる場合は、書くべき `RAG_DATA_DIR` を示す)。設定表に ALLOW_DATA_MOUNT_CHANGE (h、既定 false) を足した | `async-setup.sh` (`configure_lxd_data_mount`・settings_table)、`docs/settings-reference.toml` |
| `X.toml` と `X.env` が両方あれば止める (`check_single_config_format`、設定ファイルの準備の直後)。止める前に、.env にある自動生成の秘密を TOML のサイドカーへ移す (サイドカーに無いものだけ)。メッセージは、設定を TOML に移して .env を別名にするよう案内し、移した秘密の名前を出す | 同上 |
| PA-166 で `resolve_setup_secrets` に入れた「同じ名前の .env から秘密を引き継ぐ」は、上の停止の前に移すことにしたので消した (両方あるときは止まり、.env を別名にした後はもう読めないため) | 同上 |

### 確認

- 一時ディレクトリで `check_single_config_format`: rag-deploy.toml と rag-deploy.env (RAG_DATA_DIR と秘密 2 つ) があると止まり、秘密 2 つがサイドカー (0600) に移る。.env を別名にすると通り、秘密の手順 (偽の `lxc`) はサイドカーの値をそのまま使う。
- `lxc` を呼び出しを記録する偽物にして `configure_lxd_data_mount`: マウントがあって RAG_DATA_DIR が空 → 止まり、デバイスに触れない。同じで ALLOW_DATA_MOUNT_CHANGE=true → 外す。RAG_DATA_DIR が別のディレクトリ → 止まる。同じディレクトリ → そのまま使う。マウントが無い → 足す。
- `scripts/check-settings-registry.sh` は (a)〜(c)・(e)・(f) とも OK。`bash -n`。

## PA-314 (medium): セットアップは既にある Rust を上げないので、依存が求める rustc (今は 1.93) より古いホストでは、再セットアップでバックエンドのビルドが失敗した

`install_rust` は `cargo` があれば何もせずに戻ったので、rustup で入れた toolchain は最初のセットアップのときの stable のままだった。Cargo.toml に `rust-version` が無く、ロックした依存の rust-version (最大は sevenz-rust2 0.22.2 の 1.93) に届かない toolchain では、依存の側から分かりにくいエラーでビルドが止まった。

| 何を変えたか | どこ |
| --- | --- |
| Cargo.toml に `rust-version = "1.93"` (ロックした依存の最大)。古い toolchain では cargo が最初に「fs@0.1.0 requires rustc 1.93」と出して止まり、clippy (`incompatible_msrv`) もこれより新しい std の API を指摘する | `apps/backend-rs/Cargo.toml` |
| `install_rust` は、cargo が既にあっても rustup があれば `rustup update stable` する (失敗しても止めずに次の確認へ)。そのあと `rustc` の版を Cargo.toml の rust-version と比べ、足りなければビルドの前に、rustup なら update / default stable、apt の cargo なら rustup への入れ替えを案内して止める。PATH に `~/.cargo/bin` が無い非ログインのシェルでも、`~/.cargo/env` があれば読む | `async-setup.sh` (`install_rust`・`required_rust_version`) |

dev のコンテナ (rustc 1.98.1) では、次の dev のセットアップで `rustup update stable` が走る。

### 確認

- `cargo metadata --locked` で、ロックした依存の rust-version の最大が 1.93 (sevenz-rust2 0.22.2、次が 1.88) であることを数えた。
- HEAD の写しを、ホストに入れた 1.93 の toolchain で `cargo +1.93 check --lib --bins --locked`: 通る (言語機能も 1.93 で足りる)。1.92 では、コンパイルを始める前に「fs@0.1.0 requires rustc 1.93」で止まる。入れた 1.92 / 1.93 の toolchain は消した。
- dev のコンテナで `cargo clippy --all-targets --no-deps`: `incompatible_msrv` は 0 件 (ほかに出た警告 3 件は、別の作業中のファイル transcription.rs・media.rs のもの)。
- `install_rust` を、偽の rustc / cargo / rustup だけが見える PATH で回した: 1.80 + rustup → `rustup update stable` を呼んで通る。1.80 で rustup 無し → 案内を出して止まる。1.95 で rustup の更新が失敗 → 警告を出して通る。1.93.0 → 通る。1.92.9 → 止まる。

## PA-179 (low) の途中: 秘密がコンテナ内の誰でも読めるファイルや展開済みアーカイブに残った

compose (Authentik の初期トークンと PostgreSQL のパスワード) と SearXNG の settings.yml (secret_key) は 0644 で書かれ、リポジトリのアーカイブには rag-deploy.toml・rag-dev.toml・`*.secrets.env` が入った (展開するとホストの利用者の uid のまま、つまりコンテナの一般ユーザーのものになる)。確認の途中で、SearXNG の settings.yml が本物の secret_key ごと git で管理されていることも見つかっていた。

| 何を変えたか | どこ |
| --- | --- |
| アーカイブから `rag-*.toml`・`rag-*.env*` (rag-dev.env.bak も)・`*.secrets.env` と、引数で渡した設定ファイルとそのサイドカーを外す (例のテンプレート rag-deploy.toml.example は入る) | `async-setup.sh` (`build_and_push_payload_archive`) |
| SearXNG の設定は、ソースの木の外の `/etc/rag-system/searxng/settings.yml` に書く (dev はリポジトリを /opt/rag-system に重ねてマウントするので、木の中に置くとリポジトリのファイルが使われ、それがコミットされていた)。compose と settings.yml は `install -m 0600` で作ってから書く (SearXNG の entrypoint が設定のディレクトリを自分の利用者に chown するので、0600 でも読める) | `async-setup.sh` (`write_support_compose`) |
| `deploy/support-services/searxng/core-config/` を .gitignore に足した | `.gitignore` |

残り: コミットされている `deploy/support-services/searxng/core-config/settings.yml` を追跡から外す (`git rm --cached`)。ヘルパーは並べたパスを `git add` し直すので外せず、ファイルは SearXNG の uid 977 のもの (このユーザーでは消せない) で、今の dev の SearXNG がバインドマウント越しに読んでいるので消すこともしない。dev は次のセットアップから `/etc/rag-system/searxng` の設定 (rag-dev.secrets.env の SEARXNG_SECRET) を使うので、コミットされた鍵はそこで使われなくなる (作り直しに当たる)。

### 確認

- `write_support_compose` を一時ディレクトリに向けて回し、settings.yml と compose が 0600、compose の SearXNG のボリュームが `/etc/rag-system/searxng` を指し、`docker compose config` が通ることを見た。前回の 0644 のファイルがあっても 0600 で作り直す。
- 小さな偽のリポジトリで `build_and_push_payload_archive` を回し (`lxc` は偽物)、アーカイブには `apps/x.txt`・`rag-deploy.toml.example`・`sub/notes.toml` だけが入り、rag-dev.toml・rag-deploy.toml・`*.secrets.env`・rag-*.env・rag-dev.env.bak・引数の my-config.toml とそのサイドカーは入らないことを見た。
- `bash -n` (ホスト側とコンテナ側のヒアドキュメント)。

## PA-154 (high) の途中: ImageMagick のポリシーを硬くする

サムネイル・写真のプレビュー・高解像度化は、利用者がアップロードしたファイルをコンテナの root の ImageMagick に渡す。パッケージの policy.xml はコーダを何も絞らず (`@*` と URL / HTTP(S) のデリゲートだけが none)、ImageMagick は拡張子が知らない形式なら中身で形式を選ぶ。

確かめて分かったこと (調査では「テキストの秘密を読み出すところまでは実証できていない」とされていた): Ubuntu 26.04 の ImageMagick 7.1.2-18 で、`<image xlink:href="text:/root/secret.txt">` を持つ SVG をサムネイルと同じ引数で描くと、/root/secret.txt の文字 (`TOKEN=hunter2`) がそのまま画像に描かれた。`<image xlink:href="/srv/rag-data/files/…png">` なら他の利用者の画像が描き込まれ、この SVG は名前が `.heic` でも SVG として描かれた。

| 何を変えたか | どこ |
| --- | --- |
| `write_imagemagick_policy`: コンテナの `/etc/ImageMagick-7/policy.xml` (あれば -6 も) を書く。コーダは既定で全部 none にし、サムネイル・プレビュー・高解像度化が読む形式 (JPEG・GIF・BMP・ICO/CUR・TIFF・HEIC/HEIF/AVIF・JXL・JPEG 2000・PSD/PSB・XCF・XPM・XBM・PNM 系・EXR・DDS・TGA・HDR・カメラの RAW・EPS/PS) を読みだけ、出力の PNG と WebP を読み書きで許す。TEXT・MSL・MVG・SVG/MSVG・EPHEMERAL・URL 系・INLINE・MPC/MIFF・PDF/XPS は、上の一覧を広げても戻らないよう最後にもう一度 none と書く。資源の上限はパッケージの値 (memory・map・area・disk・width・height) に time 120 秒と list-length 1024 を足した。`@*` と URL 系のデリゲートは none のまま | `async-setup.sh` (コンテナ側、基本パッケージの直後) |

SVG は、この ImageMagick では内部で MVG に変換して描く (librsvg ではない) ので、計画どおり MVG を切ると SVG も描けない。SVG のサムネイルと写真のプレビューは、ImageMagick ではない描き手 (例: rsvg-convert) に移すまで作られない (ビューアの SVG の表示はブラウザが描くので変わらない)。

残り (Rust、この段の担当の外): 呼び出し側で形式を明示する (`heic:{path}[0]`・`psd:`・`eps:` など)。許した形式の間では今も中身で形式が選ばれ、たとえば EPS の中身を `.psd` の名前で置くと Ghostscript が走る。SVG を別の描き手に移すのも同じ側。

ポリシーはセットアップが書くので、dev に効くのは次の dev のセットアップから。

### 確認

ホストで捨てる ubuntu:26.04 のコンテナに imagemagick (7.1.2-18、dev と同じ)・heif-thumbnailer・libheif-plugin-libde265・ghostscript を入れ、サムネイルと同じ引数 (`-limit … <file>[0] -auto-orient -thumbnail 512x512> png:-`) で回した (コンテナと取得したイメージは消した)。

- パッケージのポリシー: 上の 2 つの SVG が、秘密の文字と他の利用者の画像をサムネイルに描いた (直す前の穴)。
- 新しいポリシー: JPEG・GIF・WebP・BMP・TIFF・ICO・XPM・XBM・PNM 4 種・PAM・EXR・DDS・TGA・PSD・JPEG 2000・AVIF・HEIC・HDR・EPS のサンプルと、thumbnail.rs の WebP の書き出し (`png:-` → `webp:-`) は前と同じく通る。SVG は通らない (上のとおり)。悪意のあるファイル (SVG の text: / ファイル参照、`.heic` の名前の SVG、MSL、MVG) はすべて断り、`text:`・`msl:`・`mvg:`・`svg:`・`inline:`・`pdf:` を明示しても「not allowed by the security policy」で止まる。`ephemeral:` は読むだけで、ファイルを消さない。
- `write_imagemagick_policy` を一時ディレクトリに向けて回し、書かれたファイルが試したポリシーと同じであることを見た。`bash -n`。

## PA-164 (medium): LXD の proxy デバイスを通ると全クライアントの送信元が 127.0.0.1 になり、パスワード付き共有の「クライアント別」の試行上限が全員で共通になった

公開ポートは `proxy listen=tcp:<PUBLIC_BIND_ADDRESS>:<port> connect=tcp:127.0.0.1:<port>` の既定のモードで、LXD の forkproxy がコンテナの中から 127.0.0.1 に接続し直すので、Caddy から見たピアはいつも 127.0.0.1 だった。Caddy が付ける X-Forwarded-For も 127.0.0.1 になり、バックエンドの `client_ip` (最後の要素を使う) で数えるクライアント別の上限は、全員で 1 つになった。

計画どおり LXD に `proxy_protocol=true`、Caddy に `listener_wrappers { proxy_protocol }` を足した。ただし Ubuntu 26.04 の caddy は 2.6.2 で、この listener wrapper (2.7 から) が無い (dev のコンテナで `caddy list-modules` に無いことを見た)。そのため Caddy を Caddy の公式の apt リポジトリから入れることにした。

| 何を変えたか | どこ |
| --- | --- |
| `ensure_caddy_repo`: Caddy の apt リポジトリ (dl.cloudsmith.io の caddy/stable) を足す。鍵は主鍵の指紋 (65760C51…CA56EA34、Caddy Web Server) で確かめ、違えば止める。基本パッケージの前に呼ぶので、`caddy` はこのリポジトリの版 (今は 2.11.7) になり、既にある 2.6.2 は上がる | `async-setup.sh` (コンテナ側) |
| `apt_fast_install` に `--force-confdef --force-confold` を足した。セットアップは /etc/caddy/Caddyfile などを自分で書くので、パッケージの入れ替えや更新で dpkg の conffile の問い合わせに止まらず、自分の設定を残す | 同上 |
| `caddy_global_options`: 書く Caddyfile のすべて (アプリ・Authentik・AI ゲートウェイ、AI ノードも) の先頭に `servers { listener_wrappers { proxy_protocol { allow 127.0.0.1/32 } } }` を置く。PROXY ヘッダを受けるのは 127.0.0.1 からの接続だけで、それにもヘッダは任意 (Caddy の "use") なので、ヘッダの無いコンテナ内からの接続はそのまま動く。この Caddy にモジュールが無ければ書かずに止まる | 同上 (`write_caddyfile`) |
| LXD の proxy デバイスに `proxy_protocol` を付ける (アプリ・Authentik・AI ゲートウェイ。SMB は付けない: smbd は解さない)。付けるのは、コンテナの Caddyfile が既に PROXY ヘッダを読めるときだけ: 古い Caddy にヘッダを送ると壊れた要求になる。最初のセットアップと古い版からの更新では、まず付けずに作り、コンテナのインストールが新しい Caddyfile を書いた後にもう一度作り直して付ける | `async-setup.sh` (ホスト側の `configure_lxd_proxies`・`upsert_proxy`・`main`) |

internal_caller_check の前提は変わらない (見直した結果、直すところは無い): バックエンドのピアは今もいつも Caddy (loopback) で、Caddy は公開サイトの要求に X-Forwarded-* を必ず付けて X-Internal-Token を剥がすので、公開経路からの内部トークンは前と同じく「proxied」で断られる。変わるのは X-Forwarded-For の最後の要素で、`client_ip` はそこから実際のクライアントを得る。Authentik (127.0.0.1:9000 を Caddy が中継) も、X-Forwarded-For で実際のクライアントを見るようになる。

効くのは次のセットアップから (dev も同じ。dev のコンテナの Caddy は 2.6.2 から上がる)。

### 確認

- 生成した Caddyfile (本番・dev・AI ノード) を caddy 2.11.4 で `caddy validate`: どれも Valid。Caddy にモジュールが無いと見せた場合は、Caddyfile を書かずに止まる。
- 使い捨ての LXD コンテナ (rag-setup-test-b、ubuntu:26.04、dev とは別。確認の後に消した) に Ubuntu の caddy 2.6.2 と自前の Caddyfile を置き、コンテナ側のスクリプトの `install_base_packages` を本物で回した: リポジトリを鍵の指紋の確認つきで足し、caddy を 2.11.7 に問い合わせ無しで上げ、自前の Caddyfile は残り、`caddy.listeners.proxy_protocol` がある。
- そのコンテナで、上の全体設定 + `{http.request.remote.host}` を返すサイト + X-Forwarded-For を返す裏のサーバーを動かし、ホストから LXD の proxy デバイス (ホストのブリッジのアドレスで待ち受け) 越しに読んだ: `proxy_protocol=true` では remote・X-Forwarded-For ともホストのアドレス (10.172.186.1)、`false` では 127.0.0.1 (直す前)。コンテナの中からヘッダ無しで繋いでも動く。許していない送信元から PROXY ヘッダ (203.0.113.9 を名乗る) を送っても無視され、実際の送信元になる。
- ホスト側の `configure_lxd_proxies` を、`lxc` を偽物にして回した: コンテナの Caddyfile が PROXY ヘッダを読めない間はどのデバイスも `proxy_protocol=false`、読めるようになると app・auth・ai が true、smb はいつも false。
- `bash -n` (ホスト側とコンテナ側のヒアドキュメント)。

## PA-324 (low): ai-worker のモデルを外すまでの秒数 (AI_WORKER_MODEL_IDLE_TIMEOUT) は、いつも既定の 120 秒だった

ai-worker の `model_idle_timeout_seconds` は `int_config("AI_WORKER_MODEL_IDLE_TIMEOUT", 120)` で、バックエンドから受け取る設定 (`/api/v1/internal/ai/worker-config`) か、ai-worker の既定値の表からしか読まない。バックエンドはこれを送らず、既定値の表にも無く、設定表にも無かったので、変える手段が無かった。あわせて、`common/config.rs` の `DEFAULT_AI_GPU_CONCURRENCY` はどこからも使われていなかった。

| 何を変えたか | どこ |
| --- | --- |
| 設定表に `AI_WORKER_MODEL_IDLE_TIMEOUT` (書き込み先 ca、既定 120) を足した。ai-worker.env に書かれる | `async-setup.sh` の settings_table、`docs/settings-reference.toml` |
| ai-worker の既定値の表 (`DEFAULT_REMOTE_CONFIG`) に、env から読んだ値を入れる (`AI_OCR_DEVICE` と同じ形)。バックエンドの設定はこのキーを持たないので上書きしない。読めない値は `int_config` が既定の 120 にする | `apps/ai-worker/ai_worker_common.py` |
| 使われていない `DEFAULT_AI_GPU_CONCURRENCY` を消した | `apps/backend-rs/src/common/config.rs` |

ai-worker.env はセットアップが書くので、dev に効くのは次の dev のセットアップから。

### 確認

- dev の ai-worker の venv の python で `ai_worker_common` を読み込み (サービスには触れていない)、env 無し → 120、`AI_WORKER_MODEL_IDLE_TIMEOUT=300` → 300、`abc` → 120 になり、バックエンドから設定を受け取った後 (このキーを持たない) も同じ値のままであることを見た。
- `scripts/check-settings-registry.sh`: (a)〜(c)・(e)・(f) とも OK (ai-worker が env で読むようになった名前が、表と ai-worker.env にある)。
- `cargo clippy --lib --tests` 0 件。`cargo test --lib` は 751 件のうち 1 件 (`api::shares` のソースを走査するテスト) が落ちたが、別の作業中の未コミットの shares.rs によるもので、この変更 (定数を 1 つ消しただけ) とは関係ない。

## PA-168 (medium): 本番の再セットアップは /opt/rag-system を丸ごと消してから展開したので、フロントのビルドの skip と ai-worker の venv の印が一度も効かず、その間フロントは 404、サービスは実体を失った

`unpack_repo` は `rm -rf /opt/rag-system` のあと tar を展開した。cargo の target・ai-worker の venv とその印・フロントの dist はどれも木の中にあったので、毎回消えて、毎回フルビルドになった。消してから作り直すまでの間、Caddy の配信先 (dist) とユニットの実行ファイル (target/release/…) は無かった。

| 何を変えたか | どこ |
| --- | --- |
| ビルドの成果物と状態を木の外 (`/var/lib/rag-system`) に置く: cargo は `CARGO_TARGET_DIR=/var/lib/rag-system/backend-target` (AI ノードの whisper_service も)、ai-worker の venv は `/var/lib/rag-system/ai-worker-venv` で印も同じ所、AI サービスの作業ディレクトリは `/var/lib/rag-system/ai-worker-runtime` (dev と同じ形)。本番のユニットの ExecStart はそれらを指す | `async-setup.sh` (コンテナ側 `build_backend`・`install_ai_worker`・`write_systemd_services`) |
| フロントは、vite の出力を `/var/lib/rag-system/frontend/bundle` に保ち (印が合えば作り直さない)、そこに public/ を合わせた新しい site ディレクトリを作ってから、Caddy の root の `current` を 1 回の rename で付け替える (public/ は木からハードリンク)。古い site は消す。バックエンドの /share のページは木の `apps/frontend-web/dist/index.html` を読むので、木の dist は `current` へのリンクにする | 同上 (`build_frontend`・`write_caddyfile`) |
| 展開は `/opt/rag-system.unpack` にしてから入れ替える。native-stack (約 9GB) は、アーカイブの native-stack.manifest.json が今の木と同じなら展開せず、今の木から移す (入れ替えにディスクが 2 倍要らない。印が変わったときだけ展開し直す)。/opt/rag-system がまだマウントポイント (dev のソースのマウント) なら止める (入れ替えるとホストのリポジトリを消すことになる) | 同上 (`unpack_repo`) |

この変更の後の最初のセットアップでは、置き場所が変わるので、cargo のフルビルド・venv の入れ直し・フロントのビルドが 1 回ずつ走る (古い木の中の target・.venv・dist は、木の入れ替えと一緒に消える)。dev はビルドを /var/lib/rag-system/dev の下で別にしているので、dev に効くのは展開の入れ替えとマウントポイントの確認だけ。

### 確認

コンテナ側のスクリプトを、/opt/rag-system・/var/lib/rag-system・/etc・/root を一時ディレクトリに向けた写しで読み込んで回した。

- `unpack_repo`: 初回は全部を展開する。native-stack の manifest が同じアーカイブでは、native-stack を展開せずに今の木から移し (同じ inode)、ほかのソースは新しくなる。manifest が変わると native-stack も展開し直す。どの回も `/opt/rag-system.unpack`・`.previous` は残らない。
- `build_frontend` (pnpm は dist を作るだけの偽物): 初回はビルドして bundle・site・`current`・木の dist のリンクを作る。木を入れ替えて同じソースならビルドせず (「up to date; skipping」)、新しい site に付け替える。ソースを変えるとビルドし直す。同じ木での 2 回目 (dist がリンク) もリンクの先を消さない。site は常に 1 つで、public/ のファイルは木とハードリンク。
- 生成した本番の Caddyfile の root が `/var/lib/rag-system/frontend/current` になり、caddy 2.11.4 で Valid。
- `write_systemd_services` (本番) が書いたユニット 7 つを、参照する実行ファイルを偽物で置いた一時ディレクトリで `systemd-analyze verify` (ホストの systemd 255): 指摘なし。ExecStart は `/var/lib/rag-system/backend-target/release/…` と `/var/lib/rag-system/ai-worker-venv/bin/python`、AI サービスの作業ディレクトリは `/var/lib/rag-system/ai-worker-runtime`。`bash -n` (ホスト側とコンテナ側)。本物のセットアップでのビルド・入れ替えは通していない。

## PA-178 (low): AI サービス (yomitoku / face / clip)・whisper・埋め込みサーバー・索引ワーカーがコンテナの root で動き、利用者がアップロードしたファイルを root で解析していた

| 何を変えたか | どこ |
| --- | --- |
| これら 6 つのユニット (rag-yomitoku・rag-face・rag-clip・rag-whisper・rag-llama-embedding・rag-index-worker) に `User=rag-ai` / `Group=rag-ai` と、あれば `SupplementaryGroups=video render` を付けた。rag-backend (FUSE のマウントと ACL を持つ) は root のまま | `async-setup.sh` (コンテナ側 `write_systemd_services`・`ai_service_user_lines`) |
| `ensure_ai_service_user`: システム利用者 rag-ai (HOME は `/var/lib/rag-ai`、0750) を作る。root で動いていた間に落としたモデル (`/root/.cache/huggingface`・`/root/.insightface`、dev で 2.7GB) は 1 回だけ HOME に移す (切り替えで落とし直さない)。書く場所 (`$RAG_CONTAINER_DATA_DIR/tmp/index`・`tmp/whisper`・`logs/native`) を rag-ai のものにする。バックエンドと共有する `/run/rag-system/native-backends/{llama,whisper}` は tmpfiles.d で rag-ai のものとして作る (起動のたびにも作られる) | 同上 |
| LXD の GPU デバイスを `mode=0666` で足す。LXD は既定で /dev/dri/* を root:root 0660 で作るので、root でないサービスは AMD / Intel の Vulkan・VA-API を使えなくなる (/dev/nvidia* は前から 0666) | `async-setup.sh` (ホスト側 `ensure_lxd_gpu_device`) |

計画の StateDirectory= の代わりに、HOME を持つシステム利用者にした: 6 つのユニットが同じ HOME (モデルのキャッシュ・LibreOffice のプロファイル) と同じ作業ディレクトリを共有するため (StateDirectory はユニットごとの持ち物になる)。どのプロセスも、ファイルは HTTP でバックエンドから受け取り、データベースもストレージのプールも開かないこと (アップロードのパスを受け取る口も無いこと) を、コードで確かめてから切り替えた。

効くのは次のセットアップから (dev も同じ。dev の AI サービスも同じユニットで動き、/root のモデルのキャッシュは /var/lib/rag-ai に移る)。

### 確認

使い捨ての LXD コンテナ (rag-setup-test-b、ubuntu:26.04、dev とは別。確認の後に消した) で、コンテナ側のスクリプトの関数を root で回した。

- `ensure_ai_service_user`: rag-ai (システム利用者) ができ、/root に置いたモデルのキャッシュ 2 つが /var/lib/rag-ai に移って rag-ai のものになり、root のものだった tmp/index の残りや logs/native のログも rag-ai のものになる。/run/rag-system/native-backends は root:rag-ai 0775、その下の llama・whisper は rag-ai。
- `write_systemd_services` (本番) が書いた 6 つのユニットに User=rag-ai・Group=rag-ai・SupplementaryGroups=video render が入り、`systemd-analyze verify` は指摘なし。
- 実行ファイルを、本物と同じ所に書く偽物に置き換えてユニットを起動した: rag-whisper・rag-yomitoku・rag-index-worker・rag-llama-embedding は rag-ai で動き (rag-backend は root のまま)、HOME は /var/lib/rag-ai。tmp/whisper・tmp/index・/run/rag-system/native-backends/whisper・HOME の .cache・logs/native/whisper-cpp のログに書け、/etc/rag-system/backend.env (0600) と /root は読めない。
- 別の使い捨てのコンテナで、GPU デバイスを `id=nvidia.com/gpu=all mode=0666` (dev と同じ CDI の指定) と、id 無しの両方で足し、/dev/dri の card1・renderD128 が 0666 になることを見た。
- 本物のモデルでの推論・GPU での推論は通していない (次の dev のセットアップで確かめる)。

## PA-154 (high) の残り: 呼び手が ImageMagick に形式を明示し、SVG は rsvg-convert で描く

ポリシー (上の節) は形式を絞ったが、許した形式の間では ImageMagick が今も中身で形式を選んでいた。サムネイルの「image クレートで読めなかった画像」の受け皿は拡張子を見ずに素のパスを渡していたので、中身が PostScript の `.jpg` は Ghostscript に渡った (下の確認で再現)。SVG はポリシーで描けなくなっていた。

| 何を変えたか | どこ |
| --- | --- |
| ImageMagick への入口を 1 つにした: 拡張子から形式 (コーダ) を決め、入力を `jpeg:/path`・`psd:/path[0]` の形で渡す。形式の無い拡張子は ImageMagick に渡さない。資源の上限 (`-limit`) もここ。表の形式がセットアップのポリシーで読めること (と最後の none に入っていないこと) と、サムネイルが ImageMagick に回す拡張子に形式があること (SVG と KTX を除く) をテストが async-setup.sh を読んで確かめる | `common/imagemagick.rs` (新規) |
| 呼び手 5 か所をそこへ寄せた: ファイルのサムネイル (ImageMagick の枝と、image クレートで読めなかった画像の受け皿)・HEIC の予備の経路 (`heic:`)・写真のプレビュー・顔の切り抜き・高解像度化の入力 (元のファイル名の拡張子)。写真のプレビューの ImageMagick は時間の上限が無かったので、上限 (300 秒) と資源の上限を付けた | `api/files.rs`、`common/thumbnail.rs`、`api/photos/preview.rs`、`workers/image_upscale_worker.rs` |
| SVG は `rsvg-convert` で描く (サムネイル 512、写真のプレビューは設定の長辺、無制限なら 2048)。SVG は標準入力から渡すので場所を持たず、librsvg は隣のファイルを読まない (`<image>` や XInclude で他の利用者の blob やホストのファイルを指しても何も描かない。`data:` の画像は描く)。64 MiB を超える SVG は描かない | `common/thumbnail.rs` (`render_svg_png`) |
| セットアップの基本パッケージに `librsvg2-bin` を足した | `async-setup.sh` |

### 確認

- `cargo test --lib` (足したもの: 形式の決め方 / 表とセットアップのポリシーの突き合わせ / 形式の無い拡張子はプレビューの引数を作らない。既存のプレビューの引数のテストは `png:` `psd:…[0]` に直した)。全体 756 件が通り、clippy 0 件。
- 捨てる ubuntu 26.04 のコンテナ (imagemagick 7.1.2-18・librsvg2-bin 2.61.3・ghostscript、async-setup.sh のポリシー) で、コードが組む引数のとおりに回した (コンテナは消した):
  - 中身が PostScript の `.jpg`: 素のパス (前の受け皿) では Ghostscript が走り、`jpeg:` を付けると JPEG の読み手が断る。
  - 中身が SVG の `.heic` は `heic:…[0]` で断られる。JPEG・PSD の 1 枚目・APNG (`png:`)・TIFF は通る。
  - 隣のファイル (`secret.png`) と `/root/secret.txt` を `<image>`・XInclude で指す SVG: パスで渡すと隣の画像が描き込まれ、標準入力から渡すと白い背景だけ (漏れない)。`data:` の画像を持つふつうの SVG は描ける。
- dev には rsvg-convert がまだ無い (次の dev のセットアップで入る)。それまで dev の SVG のサムネイルは作られない。

## PA-179 (low) の残り: コミットされていた SearXNG の settings.yml を追跡から外す

`deploy/support-services/searxng/core-config/settings.yml` (本物の secret_key を持つ、セットアップが生成したもの) を `git rm --cached` で追跡から外した。ファイル自体は消していない: 今の dev の SearXNG がバインドマウント越しに読んでいて、次の dev のセットアップから `/etc/rag-system/searxng/settings.yml` に切り替わる。ディレクトリは上の節で .gitignore に入っているので、もう一度コミットされることはない。テンプレート (`settings.yml.example`) の先頭の説明も、新しい置き場所に直した。

| 何を変えたか | どこ |
| --- | --- |
| 生成された設定を追跡から外す (ファイルは残す) | `deploy/support-services/searxng/core-config/settings.yml` |
| テンプレートの説明を `/etc/rag-system/searxng/settings.yml` に直す | `deploy/support-services/searxng/settings.yml.example` |

### 確認

- コミットされていた secret_key と、dev の設定の SEARXNG_SECRET (`rag-dev.secrets.env`) をハッシュで比べ、違う値であることを見た (値そのものは出していない)。次の dev のセットアップで SearXNG は後者を使うので、履歴に残る鍵は使われなくなる (作り直しに当たる)。
- 共有の作業ツリーのヘルパーは `git commit --only` で、追跡を外したパスを作業ツリーから足し直してしまう (小さな試しのリポジトリで確かめた)。そこで、ほかに何もステージされていないことを確かめてから、このコミットに入るパスだけをステージして通常のコミットにした。
