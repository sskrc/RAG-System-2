# dev の 3 つのコンテナに、新しい版を入れて実機で確かめた (2026-11-15)

前の反映は [ai-chat-dev-s4b-2026-11-14.md](ai-chat-dev-s4b-2026-11-14.md) (ai-chat-dev と example-dev) と、ai-router のリポジトリの `example-ai-router-rebuild-2026-11-09.md` (example-ai-router) です。この段はコードを変えていません。コンテナは作り直さず、インストーラを流し直しました。秘密 (トークン・鍵) は、この文書にもコミットにも書いていません。

## 入れた版

| コンテナ | 入れた版 | 入れ方 | バイナリ |
| --- | --- | --- | --- |
| `ai-chat-dev` | ai-chat `207e344` (S2b。RS5・AC1・U1c1〜U1c3 を含む) | `~/ai-chat-dev-2026-11-14-clean` の追跡ファイルを消して HEAD の `git archive` を展開し 1 つのコミット (`1e1e25e`) にした (`git ls-tree -r` が HEAD と一致、850 ファイル)。`./ai-chat-setup.sh --dev` を流し直した (1 分 36 秒、Rust のビルド 1 分 7 秒) | `ai_chat` 06:26 |
| `example-dev` | RAG-System `5145001d` (F2a〜F2d・S2a・S2b を含む) | HEAD の `git archive` (`apps/backend-rs`・`deploy`・`setup/constants.json`・`scripts/build-info.sh`) と、ホストの `vendor/ai-router-crates` (v0.4.0 の束と一致を確認)・`vendor/ai-chat-crates` を `/var/lib/rag-system/dev/clean-src` に展開し、`RAG_BUILD_COMMIT`・`RAG_BUILD_COMMITTED_AT`・`RAG_BUILD_DIRTY=0` を渡して、利用者 `rag-dev-build` で `cargo build --release --locked --workspace --bins` (3 分 1 秒) | `fs` 06:34・`rag_index_worker` 06:33 |
| `example-ai-router` | AI-Router `5f81f81` (`v0.4.0` からの差は文書だけ。ソースは A1・A2 の `ef0ced3` と同じ) | `~/ai-router-2026-11-09-clean` を同じやり方で HEAD に (`c2af52f`、`git ls-tree -r` が一致)。`./ai-router-setup.sh --dev` を流し直した (4 分 19 秒) | `ai_router` 06:39 |

反映の順は、頼まれたとおり ai-chat-dev → example-dev → example-ai-router。`GET /api/fs/system/version` は `commit: 5145001d…`・`dirty: false`。DB の形は RAG-System も ai-chat も変わっていない (`git log -- stores/schema` が空) ので、RAG-System の DB は作り直していない。

### 前との差 (入れ方)

- **ai-chat-dev**: `render` の差を先に見た (`diff -r`)。ユニット `ai-chat.service` に `Environment=HTTP_PROXY`・`HTTPS_PROXY` (`http://127.0.0.1:18411`)、`static.nft` に `meta skuid 3110000-3111023 ip daddr 127.0.0.1 tcp dport 18411 accept` と、同じ束の `drop` が入るだけだった。流した後、`nft list ruleset` に 2 行・ユニットに環境が入り、`Delegate=yes`・`/var/lib/ai-chat-mcp` は `drwx--x--x root`。`ai-chat-mcp` の利用者はそのまま残っている (インストーラは消さない。使われない)。
- **example-ai-router**: `render` の差は、`ai-router.toml` から `[harness]` の節が消え、`After=` の並びが変わるだけ。**`[turns]`・`[harness]`・`AI_ROUTER_YT_DLP` を書いた deploy ファイルは無かった** (`example-ai-router.toml` は `[deploy]`・`[router]`・`[install]`・`[dev]` だけ。`/etc/ai-router/ai-router.toml` の `[harness]` は前のインストーラが書いた生成物で、今回のインストーラが書き直した)。
- **example-ai-router の `AI_ROUTER_APP_TOKENS`** を `rag-system:app,rag-index:index` から `rag-system:app,rag-index:index,ai-chat-dev:app` に替えた (git の外の `example-ai-router.toml`。前の版は `ai-chat-dev` を手で作ってあった。今の app の方針は `tools`・`skip_confirmation` を持たないので、インストーラで作れる)。
- **RAG-System のフロント**: dev の `/opt/rag-system` はホストの作業ツリーの bind mount で、Vite (5173) はそこから配る。「ソースを同期する」は要らない。反映時に `git status apps/frontend-web` は空 (HEAD と同じ)。

## 設定とトークンの作り直し (値は書かない)

AI-Router の DB は `SchemaMismatch` で起動できない形 (`cards` 表が無い) なので、手順は次のとおり。

1. `systemctl stop ai-router`。`router.db` を `sqlite3` の backup で `router.db.bak-2026-11-15` (0600) に撮り、`router.db`・`-shm`・`-wal` を `/root/old-router-db/` に退避した。
2. インストーラを流した (新しい DB を作り、`admin`・`rag-system` (`app`)・`rag-index` (`index`)・`ai-chat-dev` (`app`) を作った)。**管理トークンは完了の表示に 1 回出る**。ログから 0600 のファイルに移し、ログは消した (`~/ai-router-2026-11-09-clean/example-ai-router-admin-token.secrets.env`、git の外・追跡されない)。
3. **トークンを移さず作り直した理由**: 古い方針に `tools`・`skip_confirmation`・`session_tokens_per_user`・`mcp_servers` が入っていて、新しい AI-Router は名指しされた古い欄を読み飛ばさず断る (`chat_removed.rs`)。行を写す道はとらなかった。
4. モデルの行は、古い DB の `endpoints` を JSON にして `ai_router endpoints import -` で戻した (9 行。`dev-qwen3` を含む。埋め込みの鍵は `example-ai-router.secrets.env` のものが残っていて同じ)。束は 0 件。
5. 新しいトークンを、コンテナの `/etc/ai-router/tokens/<名前>` (インストーラが置く) から値を出さずに読んで差し替えた。
   - `ai-chat-dev`: ホストの `ai-chat-dev.secrets.env` の `AI_ROUTER_TOKEN` (新しい `ai-chat-dev`)。`chat.db` の結び付けは `ai_chat token set-router-token example-dev -`・`dev-check -` (標準入力から)。`admin` は結び付けなし。**チャットのトークンの値は変わっていない** (RAG-System 側の `ai_chat_token` は触れていない)。
   - `example-dev`: ホストの `rag-dev.toml` の `AI_ROUTER_TOKEN` (新しい `rag-system`)・`AI_ROUTER_WORKER_TOKEN` (新しい `rag-index`)、コンテナの `/etc/rag-system/backend.env` の同じ 2 行 (**元の行は値を `"` で囲んでいる**。最初に囲まずに書いてしまい、`sed` で囲み直した)。`rag-backend`・`rag-index-worker` を起こし直した (設定 DB の行は起動のとき環境の値で書き換わる)。
6. 新しい AI-Router (v0.4.0) の前、つまり example-ai-router が v0.3.0 のままのときに、新しい RAG-System を動かして確かめた (下の表 g)。

dev の公開の口は変えていない。**ただし、インストーラ (`ai-chat-setup.sh` の流し直しと `apply-config`、`ai-router-setup.sh` の流し直し) は、そのたびに proxy デバイス `ai_chat`・`ai_router` の `listen` を toml の `PUBLIC_BIND_ADDRESS` (`192.0.2.10`) に戻す** (`chat-admin`・`router-admin` は触らない)。手で足してある `0.0.0.0` に戻すため、流すたびに `lxc config device set <コンテナ> ai_chat|ai_router listen tcp:0.0.0.0:<ポート>` を打った。最後の状態は、3 つのコンテナとも運用の形のまま (example-ai-router: 28190・28191、ai-chat-dev: 28210・28211 が `0.0.0.0`、example-dev は変えていない)。

## 実機の確かめ

使い捨ての台本 (Python・Node) はコンテナにもリポジトリにも残していない。RAG-System への呼び出しは、画面と同じ `POST /api/fs/ai/chat` (SSE)・`POST /api/fs/ai/operations/execute`・続きのターン。モデルは `dev-qwen3` (`qwen3:1.7b`)。

| 確かめたこと | 結果 | 備考 |
| --- | --- | --- |
| (a) 3 つのコンテナの単位 | 全部 active。`systemctl --failed` は `ai-chat-dev` の `logrotate`・`example-dev` の `man-db` だけ (理由は下の「見つけたこと」の 4) | |
| (a) `/healthz` | ai-router 200・ai-chat `{"status":"ok","version":"0.1.0"}` | |
| (a) AI-Router の `GET /v1/capabilities` | 200。`bundles`・`router`・`rows`・`services`・`token` で **`tools` が無い**・`router.version` 0.4.0。サービスは `image-gen`・`music` が `unavailable`、ほかの 10 種は `up` | |
| (a) RAG-System の `/system/version` | `commit: 5145001d…`・`dirty: false` | |
| (a) ai-chat の `GET /v1/capabilities` | `router.state: up`・行 2 つ (`router/6600b5867acd`・`router/dev-qwen3`) が up・ツール 17 | 新しい AI-Router の背後で動く |
| (b) AI-Router `/v1/models` | `6600b5867acd`・`dev-qwen3` | |
| (b) `/v1/chat/completions` | 200 (`reasoning_effort: none`・`max_tokens` 600 で `stop` と頼んだ語) | |
| (b) `/v1/embeddings` (`bge-m3`) | 200・1,024 次元 | |
| (b) `/v1/engines` | 200 (分離・読み上げの欄) | |
| (b) 管理画面 (`:28191/ui/`) | 開く。管理トークンで入れる。トークンの一覧に 4 つ (`admin`・`rag-system`・`rag-index`・`ai-chat-dev`)・「方針を編集する」のダイアログに、確認を省く・短いトークン・MCP の欄が無い (A2)・コンソールの誤り 0 | headless Chrome (CDP) |
| (b) `POST /v1/turns`・`/v1/session-tokens` | どちらも 404 | |
| (b) `airs_` のトークン・トークン無し | どちらも 401 | |
| (c) ai-chat の管理画面 (`:28211/ui/`) | 開く。一時の管理トークンで入れ、トークンの一覧・編集のダイアログ・コンソールの誤り 0。一時のトークンは取り消した | |
| (c) `systemctl show ai-chat` | `Delegate=yes`・cgroup は `converters`・`main`・`mcp` を持つ。`mcp` は `cpu.max 200000 100000`・`memory.max` 3 GiB・`pids.max 2048`。サーバーごとの `mcp/<uid>` は `cpu.max 100000 100000` | RS5 |
| (c) RS5 の封じ込め (`network = false`) | 使い捨ての stdio の MCP サーバー (標準入出力で話す Python 1 本) を、`AI_CHAT_EXTRA_TOML` で足して確かめた (終わって消した)。子は uid・gid `3110000`・`NoNewPrivs 1`・`Seccomp 2`・補助グループなし・自分の net・mnt・pid の名前空間 (`nsenter` で `lo` が DOWN の 1 つだけ)・cgroup `mcp/3110000`。家は `/var/lib/ai-chat-mcp/<名前>` (0700 の自分の uid)。**子の側から**: `/run` は空・LAN・メタデータ・ループバックの Caddy・公開アドレスへの直の接続は全部 `Network is unreachable`・`/var/lib/ai-chat-mcp` は一覧できない (EACCES)・`chat.db` は読めない・proxy の環境変数は無い。確認のカードを承認して (ターンの `decisions`) 動かした | モデルが道具を呼ぶまでに `tool_search` が要る |
| (c) RS5 の `network = true` と egress proxy | 2 つ目のサーバー (`network = true`) は uid `3110001` (別の uid)。直の接続は LAN・メタデータ・ループバック・公開のどれも timeout (nft の `drop`)。proxy (`127.0.0.1:18411`) の `CONNECT` は、公開の `example.com:443` が `200 Connection established`、LAN (`192.0.2.10:28190`)・`169.254.169.254:80`・`127.0.0.1:18410` は `403 Forbidden`。環境に `HTTP(S)_PROXY`・`ALL_PROXY`・`NODE_USE_ENV_PROXY=1` | |
| (c) チャットサーバーの CPU (標準エラーの空回り) | stdio の子が 2 つつながっている間、`ai_chat` の `utime+stime` は **10 秒で 0 tick** (RSS 21 MB) | RS5 の N1 |
| (c) `run_code` (gVisor) | `print(6*7)` が `正常終了 (410 ms)`・`stdout: 42` | RAG-System 経由 |
| (d) 通しのチャット | RAG-System → ai-chat → AI-Router (v0.4.0) で、「1+1は?」に答えが返った | |
| (d) 読むツールのカード | `list_files /s4-check` が `host_read:router/dev-qwen3:app:list_files` のカード → 承認 → 続きのターンでモデルが実際のファイル名 (`memo.txt`・`sales.csv`・`speech.wav`…) を答えた (`presented_files` に `memo.txt` ほか) | |
| (d) `copy_to_chat` | カード → 承認 (`deferred: true`) → 続きの会話で、モデルが `chat:file_86b2fe…` を答えた (本文が会話のファイルになった) | |
| (d) つなぎ直し | ターンの途中 (15 個目の出来事) で `POST /ai/chat` の流れを切り、`GET …/sessions/{id}/stream` で入り直すと 190 個の出来事が来て `done`。保存された答えは 1 つ・本文は流れの 324 文字と同じ・`complete` | |
| (d) チャットサーバーの前の Caddy を再起動 | `run_code` (`sleep(14)`) の途中で `ai-chat-dev` の Caddy を再起動しても、backend は続きを読み、`tool_result` と答え (「777」) が来て `complete` | Caddy の停止は SSE の接続が残っていて 90 秒の時間切れ後に kill (journal に出る。設定の誤りではない) |
| (d) `rag-backend` の再起動 | `run_code` (`sleep(24)`) の途中で再起動 → 答えは `status: stopped`「サーバーが再起動したため、このターンは中断されました」 (FX3) | |
| (e) 音声入力 (S2a) | `speech.wav` (dev の読み上げの英語、約 5 秒) を `POST /api/fs/ai/chat/transcribe` に送ると 200・`Hello, this is a test recording for the chat server. The password is orange.` | |
| (e) 音声入力が `air_` と `X-AI-End-User` で出る | `example-dev` の中で `tcpdump` した (`tcp dst port 28190`、`Authorization` の値は伏せた): 要求の見出しに `x-ai-end-user: rag-user-1000`・`Authorization: Bearer air_…` (`airs_` ではない)。AI-Router は 200 | |
| (e) 画像の説明 (S2a) が出る | 画像つきのターンを承認した (`open_original_file`) 後の `POST /v1/chat/completions` の見出しに `x-ai-end-user: rag-user-1000`・`air_` | 説明を作る行は既定の `6600b5867acd` (モデルを取り込んでいないので上流は 502。下の 3) |
| (e) AI-Router の `/v1/*` の監査・ログに `rag-user-<uid>` が出ること | **見られなかった**。AI-Router の journal は info で何も書かず、監査の表も無い。互換のチャットが `X-AI-End-User` を読むのは行の枠の回し方と前の行の覚えだけで、文字起こしは見出しを読まない (S2a の記録のとおり) | 上の `tcpdump` で線の上では確かめた |
| (f) FM 音源ビューア (`http://192.0.2.13:28080`・headless Chrome・`isSecureContext: false`) | `/s4-check` に `rc-LOFI3.M2` (F2a の fixture の `LOFI3.M2`) をアップロードして開く: ビューアが出る (「A Day at the Beach」・Ian Johnson・PMD YM2608・3:19)・「音は出ません。再生には HTTPS (または localhost) での接続が必要で…」の表示・**「無音で再生 (状態だけ進める)」で時刻が 0:03 → 0:05 と進み、メーター・鍵盤が動き、音色パネルが出る**・「読めませんでした」は出ない。「このプレイヤーについて」を開くと KAJA・BSD-2-Clause・98fmplayer・再実装・2019-12-25・`pmd_ssgeff.h` が出て、11 本のリンクは全部 https か束の相対で `noopener` と `_blank`。コンソールの誤り 0 | |
| (f) `.m` (MATLAB のテキスト) | `rc-plot.m` がテキスト (Monaco) で開く。FM ビューアも「読めませんでした」も出ない | |
| (f) `.m2` (Macaulay2 風のテキスト) | `rc-ring.m2` がテキストで開く。FM ビューアも「読めませんでした」も出ない | |
| (g) 新しい RAG-System を古い AI-Router (v0.3.0) の前に | `/system/services` は `office`・`qdrant`・`ai-router` (`version: 0.3.0`・`reach: up`・12 種のサービス)・`ai-chat` が全部 `up`。`/ai/status` は `online`・`voice_input: true`・`speech_output: true`。journal の warning 0 | AI-Router を替える前 |
| (g) 新しい AI-Router (v0.4.0) の後 | `/system/services` は `ai-router` が `up`・`version: 0.4.0`。`/ai/status` は同じ | トークンを差し替えるまでは 401 になる |

アップロードした `rc-*` の 3 つ (`rc-LOFI3.M2`・`rc-plot.m`・`rc-ring.m2`、いずれも `/s4-check`) は、確かめた後に消した (`DELETE` 200 が 3 つ、一覧に残っていない)。確かめのための ai-chat のトークン (`redeploy-admin`・`rs5-check`) は取り消した。`ai-chat-dev.toml` は MCP の定義を消して `apply-config` を流し直した (`/etc/ai-chat/ai-chat.toml` に `mcp_servers` は無い・MCP の家 `probe`・`probenet` も消した)。

## 見つけたこと

コードの不具合は見つからなかった。インストーラ・設定に関わるものが 1、残る事実が 5。直していない。

1. **インストーラが proxy の `listen` を `PUBLIC_BIND_ADDRESS` に戻す** (インストーラの挙動)。dev の公開は手で付けた `0.0.0.0` で、ai-chat-dev・example-ai-router の `*-dev.toml` は `PUBLIC_BIND_ADDRESS = "192.0.2.10"` のまま。流し直し・`apply-config` のたびに戻る (今回は 4 回打ち直した)。直すなら、dev の toml の `PUBLIC_BIND_ADDRESS` を `0.0.0.0` にする (`*_PUBLIC_URL` は dev の toml が明示しているので変わらない。**この値がインストーラの検査を通るか・nft などほかの設定に使われていないかは、確かめていない**) か、`0.0.0.0` が欲しい理由を docs に書く。
2. **MCP の子の `/sys/class/net` に、コンテナの NIC 名 (`docker0`・`eth0`・`lo`) が見える**。子の net 名前空間は空 (`nsenter` で `lo` だけ) で、`/sys` のマウントが元の名前空間のものなので、一覧だけ見える。つながりはしない (上の表)。RS5 の「見えないもの」の表に入れるかは親の判断。
3. **dev の既定のモデルの行 `6600b5867acd` は、モデルを取り込んでいないので上流が 502** (前の S4 と同じ)。画像の説明はこの行に向かうため、本物の説明の文は確かめていない (要求の見出しだけ確かめた)。
4. **`logrotate` (ai-chat-dev)・`man-db` (example-dev) が failed**。`logrotate` は `status=226/NAMESPACE`・`Failed to set up mount namespacing: /dev: Function not implemented` (入れ子の LXD でユニットの `PrivateDevices` が通らない。昨日 00:38 から)。この反映の前からで、チャットとは関係ない。
5. **AI-Router の journal は info で何も書かない**。要求ごとの監査が無いので、今回のような確かめは線の上 (`tcpdump`) でしかできない。
6. **`ai-router-setup.sh` に `ASYNC_SETUP_TMUX=false` を渡したが、ログには tmux の描画が出た** (`ai-router0:rust*`)。ログに制御文字が入るだけで動作は正しい。

## dev の状態

- `example-dev`: release `5145001d`・`dirty: false`・`rag-backend`・`rag-index-worker`・`rag-frontend-dev` が active。`/var/lib/rag-system/dev/clean-src` は HEAD の材料に入れ替えた。`/s4-check` のほかの確かめの名残 (S4・S4b のもの) と、今回作った会話が約 10 個ある (消してよい)。設定 DB の `ai_router_token`・`ai_router_worker_token` は新しいトークン。
- `ai-chat-dev`: ai-chat `207e344`・`chat.db` のトークン (`admin`・`dev-check`・`example-dev`) は残り、`dev-check`・`example-dev` は新しい AI-Router のトークンに結び付け直した。`ai-chat-dev.toml` は前と同じ。
- `example-ai-router`: AI-Router `5f81f81` (0.4.0)。モデルの行・Ollama の `qwen3:1.7b`・SearXNG は前のまま。トークン `admin`・`rag-system`・`rag-index`・`ai-chat-dev` は作り直した。古い DB は `/root/old-router-db/` と `/srv/ai-data/router/router.db.bak-2026-11-15` (`-shm`・`-wal` 付き) に残してある (0600。消してよい)。管理トークンは `~/ai-router-2026-11-09-clean/example-ai-router-admin-token.secrets.env` (0600・git の外)。`example-ai-router.toml` の `AI_ROUTER_APP_TOKENS` に `ai-chat-dev:app` を足した (git の外)。
- ホスト側の `~/ai-chat-dev-2026-11-14-clean`・`~/ai-router-2026-11-09-clean` は HEAD (`1e1e25e`・`c2af52f`) のコミットに替えてある。使い捨ての作業場所 (`~/dev-redeploy-work`) は消した。

## かかった時間

06:21 から 07:00 まで、約 40 分。インストーラは ai-chat 1 分 36 秒・AI-Router 4 分 19 秒、RAG-System のビルドは 3 分 1 秒。ビルドは共有のロック (`/tmp/claude-heavy.lock`) を 1 つずつ使い、ホストの available は 7〜15 GB で、OOM は無かった。
