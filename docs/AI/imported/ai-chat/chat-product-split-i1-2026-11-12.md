# ai-chat のインストーラ (段 I1、2026-11-12)

> **写し** (2026-11-24、Issue #1): `sskrc/ai-chat` の `docs/AI/prs/chat-product-split-i1-2026-11-12.md` (main 1e2797ba)。このリポジトリのコードがこの名前で指すので、元のリポジトリを廃止しても読めるように取り込んだ。中の名前・パス・「このリポジトリ」は、書いた日の `ai-chat` のもの。相対リンクは元のリポジトリの中を指すので、リンクを外して行き先を文字で添えた。


★ の段。読むだけの子のレビュー (HEAD と I1 の 47 ファイルの木で再現したもの) の指摘を直してからコミットした (下の「レビューで直したこと」)。直さずに次の段へ送るものは「次の段へ」。直しは 2 人の子が続けて行った (初めの子が利用の上限で止まり、次の子が残りの確かめ・変異・実機・記録を済ませた)。

方針は AI-Router (`sskrc/ai-router`) の [chat-product-split-2026-11-07.md](https://github.com/sskrc/ai-router/blob/main/docs/AI/plan/open/chat-product-split-2026-11-07.md) の §5 (インストールと配布の表) と I1 の行 (C3・C4・C5・C6・B1・K2・P3・G5 の注記)。先に済んだ段は chat-product-split-k2-2026-11-08.md (`chat-product-split-k2-2026-11-08.md`) (仲立ち・runsc・`--oci-seccomp`・ユニットの雛形)・chat-product-split-b1-2026-11-08.md (`chat-product-split-b1-2026-11-08.md`) (変換の子と MCP の子の名前と uid の束・I1 までの隙間)・chat-product-split-c3-2026-11-08.md (`chat-product-split-c3-2026-11-08.md`) (変換の子は root のときだけ封じ込められる)・chat-product-split-c4-2026-11-08.md (`chat-product-split-c4-2026-11-08.md`) (画像の写しの子)・chat-product-split-c5-2026-11-08.md (`chat-product-split-c5-2026-11-08.md`) (`chat.db` の `secrets`)・chat-product-split-p3-2026-11-09.md (`chat-product-split-p3-2026-11-09.md`) (管理画面・F5・F6)・chat-product-split-g5-2026-11-08.md (`chat-product-split-g5-2026-11-08.md`) (名前)。先例は AI-Router のインストーラ (`setup/`・`ai-router-setup.sh`・`docs/setup.md`) と、その記録 `ai-router-rag-remnants-rn11-2026-11-07.md`・`ai-router-web-search-w3-2026-11-08.md`・`example-ai-router-rebuild-2026-11-09.md` (AI-Router のリポジトリ)。利用者向けは docs/setup.md (`../../setup.md`)。

## 何をしたか

- **インストーラ** (`ai-chat-setup.sh` と `setup/`)。形は AI-Router のインストーラのまま: 入口は薄く、中身は `setup/lib` (ホストとコンテナが読む)・`setup/host` (ホストの段: 設定・秘密・LXD・送るもの・dev・トークン・完了の表示・`render`/`apply-config`)・`setup/container` (コンテナのインストーラ。`setup/bundle-container.sh` が 1 つに束ねる)、共有の値は `setup/constants.json`。サブコマンドは `settings`・`render`・`apply-config`・`tokens`、dev は `--dev` (ホストの木を `/opt/ai-chat` にマウントし、ビルド用の利用者 `ai-chat-dev-build` で同じビルドを流す)。設定は TOML のファイル 1 つ (`ai-chat-deploy.toml`、ひな形 `ai-chat-deploy.toml.example`) と、その隣の秘密のファイル (`<設定名>.secrets.env`) だけで、環境変数を読まない (AI-Router の `DEV_*` の環境変数で dev の設定を作る道も持たない: 本番の設定から作る)。補助の Python は `scripts/setup/` (`load_toml_config.py` は `[env]` と秘密を断る形に書いた。`set_toml_keys.py`・`frontend_pnpm_version.py` は AI-Router の写し)。
- **入れるもの**: チャットサーバー (`cargo build -p ai-chat-server --release --locked` の `ai_chat` と、新しい画像の子 `ai_chat_image`)・仲立ち (`-p ai-chat-sandbox-broker`)・Docker と gVisor と像 `ai-chat-code-sandbox:1`・yt-dlp の venv・ffmpeg・Node と npm・uv と uvx・Caddy・nftables。AI-Router と SearXNG は入れない (URL とトークンを受けるだけ)。
- **サーバーの変更** (小さく、試験つき):
  - 画像の写しの子 `ai_chat_image` (`server/src/bin/ai_chat_image.rs`): AI-Router の `ai_router_image` の `copy` のコマンドだけを写した。`turns/pictures.rs` の `ChildPictures` が、それを変換の子として (束の uid・空のネットワーク・データの見えない名前空間・cgroup) 動かし、写しを作業場所から読む。チャットサーバーの実行ファイルの隣にあれば `Turns::new` の `pictures` に `Some` で渡す。`image` の crate (AI-Router と同じ版と機能) を `ai-chat-server` の依存に足した。
  - 起動のときに `converter::sweep_workspaces()` を呼ぶ (`server.rs` の `prepare_converters`。C3・B1 の注記の「呼ぶ所が無い」)。
  - 変換の子を封じ込められないサーバー (root でない・変換の利用者が無い) は、画像の子を使わない (`turns::shown_pictures`)。
- **雛形**: `deploy/sandbox-broker/sandbox-broker.toml` の `clients` を `["root"]` にした (チャットサーバーを root で動かすため。下)。仲立ちのユニットの `CapabilityBoundingSet` に `CAP_AUDIT_WRITE` を足し、仲立ちは起動のときに自分を dumpable でなくする (下の「レビューで直したこと」の 3)。socket のユニットはコメントだけ。
- **ハーネス** (小さく): stdio の MCP のサーバーの `/dev` を組む場所を `/run/ai-chat-mcp-dev.*` から `/run/ai-chat/mcp-dev.*` に移した (`harness/src/mcp.rs`。「レビューで直したこと」の 4)。
- **文書**: docs/setup.md (`../../setup.md`) (新)・README (木・画像の子・変換の子の規則・`view_image`・試すコマンド)。
- **検査**: `scripts/check-shell.sh` を AI-Router の形にした (入口とそれが読むファイル、束ねたコンテナのインストーラ)。

## 設計

### チャットサーバーは root で動かす

C3・B1 の決めごと: 変換の子 (ffmpeg・yt-dlp・画像の子) を専用の uid・空のネットワーク・データの見えないマウントの名前空間・seccomp・cgroup に封じ込めるのは、`ai_chat_base::converter` が root のときだけできる。stdio の MCP のサーバーを `ai-chat-mcp` に落とす (`setpriv`) のも root から。root でないチャットサーバーは:

- 変換の子を自分の利用者のまま動かすので、ffmpeg と yt-dlp の道具を出さない (`Turns::confines_children`)。画像の写しも作らない (今回足した `shown_pictures`)。
- MCP のサーバーを自分の利用者のまま、`chat.db` (結び付けた AI-Router のトークンが平文) を読める所で動かす。

信用しない入力を扱うのは、ほとんどが子 (メディア・yt-dlp が取るもの・画像・MCP のサーバー) で、チャットサーバー自身は Rust で HTTP と JSON を読む。子を封じ込められる形を選び、root にした (AI-Router の `ai-router.service` と同じ)。変換の仲立ち (`convert_broker`、root でない呼び手のための `ai-convert@`) を写して root でないサーバーにする道は採らなかった: B1 で写さなかった部品で、yt-dlp (ネットワークが要る) と MCP のサーバー (`setpriv`) は仲立ちの形に入らず、`converter` の写し (AI-Router と指紋で揃える) を大きく変えることになる。

root のユニットの封じ込め (`setup/container/92-ai-chat.sh`):

| 指定 | 中身 |
| --- | --- |
| `CapabilityBoundingSet` | `CAP_CHOWN CAP_DAC_OVERRIDE CAP_FOWNER CAP_KILL CAP_SETGID CAP_SETUID CAP_SYS_ADMIN` (AI-Router と同じ。子の uid・名前空間とマウント・作業場所の持ち主・子を止める) |
| ファイル | `ProtectSystem=strict` (書けるのはデータ・変換の作業場所・MCP の家・`/run/ai-chat`。`/run` 全体は書かせない: 下の「レビューで直したこと」の 4)・`ProtectHome`・`PrivateTmp`・`PrivateDevices` (GPU が無いので AI-Router より 1 つ多い。変換の子と MCP の子の自分の `/dev` は、残る node から作れる: 実機で確かめた)・`UMask=0077` |
| 見せないもの | `InaccessiblePaths=-/run/docker.sock -/run/docker -/run/containerd -/var/lib/docker -/var/lib/containerd -/run/ai-chat-sandbox`。root は docker のグループと関係なく socket に届くため (AI-Router の W3 と同じ)。仲立ちの実行の置き場 (`/run/ai-chat-sandbox`) は、仲立ちが初めて起きる前からあるよう tmpfiles で作る (`-` は無いパスを飛ばすので)。ユニットは `docker.service`・`docker.socket`・`containerd.service` の後に起きる (それらが作る置き場が起動のときにある)。ほかのプロセスの `/proc/<pid>/root` を通る道は、下の「レビューで直したこと」の 3 |
| システムコール | `@system-service @mount @sandbox`・`EPERM`・`native`・`RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK`・`LockPersonality`・`RestrictRealtime`・`RestrictSUIDSGID`・`ProtectKernel*`・`ProtectClock`・`ProtectHostname`・`NoNewPrivileges` |
| 数 | `MemoryMax` (設定 `AI_CHAT_MEMORY_MAX`、既定 4G)・`TasksMax=8192`・`LimitNOFILE=65536`・`LimitCORE=0` |
| cgroup | `Delegate=yes` (`converter::prepare_cgroup` が変換の子の cgroup を作る: 実機で `converters/memory.max` 8G・`pids.max` 2048) |
| 待ち受け | `127.0.0.1:AI_CHAT_LISTEN_PORT` (既定 8710)。外へは Caddy。口で待ち受けられるのはこのユニットの cgroup だけ (`ExecStartPre=+nft -f owner-server.nft`) |
| ログ | `Environment=AI_CHAT_LOG=info,rust_mcp_transport=off,rust_mcp_sdk=off` (下の「ログ」) |

入れない指定とその理由: `RestrictNamespaces` (変換の子の名前空間。MCP のサーバーがブラウザなら自分で作る)・`ProtectControlGroups` (委ねた cgroup に書く)・`MemoryDenyWriteExecute` (MCP のサーバーが Node なら JIT)・`PrivateNetwork` (AI-Router と外部 API)・`ProtectProc` (確かめていない。V1 で見る)。`systemd-analyze security ai-chat` は **4.1 OK** (残りの ✗ は root・上の権限・名前空間・ネットワーク・`Delegate`・`ProtectProc`/`ProcSubset`・`DeviceAllow` の char-rtc)。

**前提: これは不具合の届く範囲を狭めるもので、乗っ取りへの壁ではない。** `CAP_SYS_ADMIN` を持つ root は、自分の名前空間のマウント (`ProtectSystem`・`InaccessiblePaths` の覆い) を外せる。乗っ取られたチャットサーバーはコンテナの root と同じで、その外の壁は LXD のコンテナ (AI-Router の root のユニットと同じ前提。docs/setup.md に書いた)。

**メモリの上限。** 方針の注記「アップロードの途中は 1 つ 1 MiB 程度と spool のファイル」: アップロードは本文を読む間に 1 MiB ほどをメモリに持ち (C4 の `Gauged`)、中身は spool (ディスク、`[files] spool_mb` 既定 2 GiB) に書く。spool のページキャッシュはユニットに数えられるが、書き戻せば返る。上限の多くは、ターン (`max_running` 16、1 つの画像は `direct_image_max_bytes` 20 MiB まで 8 枚)・変換の子 (1 つの画像の子は確保 1 GiB・番地 2 GiB まで、同時 2。「レビューで直したこと」の 5)・MCP のサーバー。変換の子の cgroup の上限 (8G、定数) はユニットの 4G より大きいので、変換の子がユニットの上限に当たると、核はユニットの cgroup の中で最も大きいプロセス (その子) を落とす。`Delegate=yes` の `OOMPolicy=` の既定は `continue` で、チャットサーバーは止まらない。cgroup の上限を設定の欄にするか (B1 の注記) は、今回は定数のままにした (下の「親に聞きたいこと」)。

### 利用者と置き場

B1・G5 の名前のとおり。

| 利用者・置き場 | 実機の値 |
| --- | --- |
| `ai-chat-convert` (システムの利用者、ログイン無し) | 束の uid 3,100,000〜3,104,095 は作業場所ごとに |
| `/var/lib/ai-chat-convert` | root:root 0711 |
| `ai-chat-mcp`・`/var/lib/ai-chat-mcp` | ai-chat-mcp 0700 |
| グループ `ai-chat-sandbox-clients` | 誰も入れない (チャットサーバーは root で、socket の持ち主として届く)。socket のユニットより先に作る |
| `/var/lib/ai-chat` (データ)・`chat.db` | root 0700・0600 |
| `/etc/ai-chat/ai-chat.toml`・`sandbox-broker.toml`・`tokens/<名前>` | root 0600 (`tokens/` は 0700) |
| `/var/lib/ai-chat-state/yt-dlp/bin/yt-dlp`・`rust-target/release/ai_chat_image` | root 0755 (束の uid が実行する。実機で束の uid の yt-dlp が `--version` を答えた) |
| `/run/ai-chat/converter-uids` | チャットサーバーが初めの変換の子のときに作る (0700) |

`setup/constants.json` の値と、プログラムの定数 (`ai_chat_base::setup_constants`・`converter::CONVERTER_UID_BASE`/`COUNT`・`config::DEFAULT_DATA_DIR`・仲立ちの `wire::DEFAULT_SOCKET`/`IMAGE`・雛形の `runs_dir`) を `scripts/tests/test_setup.py` が突き合わせる。

**同じ機械の RAG-System の LDAP** (B1 の注記): 変換の子の gid は uid と同じ番号なので、RAG-System の `AUTHENTIK_LDAP_GID_START` が 3,000,000 以上なら LDAP のグループの gid と重なりうる。docs/setup.md に書いた (LDAP の gid の範囲の全体、つまり始まりと配る数の両方が、束の 3,100,000〜3,104,095 を避ける)。

### run_code の仲立ち

K2 の I1 への申し送りのとおり (`setup/container/60-sandbox.sh`):

- Docker (`docker-ce`・`docker-ce-cli`・`containerd.io`・`docker-buildx-plugin`) の apt のファイルは Docker の文書と AI-Router の W3 と同じ (`docker.asc`・`docker.sources`)。gVisor は apt のリポジトリから `runsc` (鍵の指紋 `6F1DF85E3A71C24918E727D56FC6D554E32BD943`)。どちらも版は固定しない (AI-Router と上げ下げし合わない)。
- `runsc install -- --oci-seccomp` のあと `systemctl reload docker` (restart はしない)。`docker info` の runtime `runsc` の `runtimeArgs` に `--oci-seccomp` が無ければ止まる。もう登録されていれば何もしない。
- 像は `deploy/code-sandbox` から。中のファイルの sha256 を像のラベル (`ai-chat.code-sandbox.source`) に持ち、変わったときだけ作る。dev でも、マウントの前のペイロード (root の木) から作る (dev の木は uid 1000 が書けるので、その Dockerfile を root の docker に渡さない)。
- 仲立ちの実行ファイルは `/usr/local/bin/ai_chat_sandbox_broker` に `install` で置き (ビルドの利用者が書ける所のものを root で動かさない)、雛形の 2 つのユニットをそのまま置いて両方を enable する。`/etc/ai-chat/sandbox-broker.toml` は root の 0600 で、`clients = ["root"]`・`concurrent` は `AI_CHAT_SANDBOX_CONCURRENT`・`[max]` は仲立ちの既定を書き出す。
- 仲立ちに socket で `status` を聞き、「走らせられる」まで待つ (30 秒で止まる)。
- チャットサーバーの `[harness.sandbox]` は仲立ちの `[max]` と `concurrent` 以下でなければならない。`AI_CHAT_EXTRA_TOML` がそれを超えると、セットアップが止まる (`chat_merged_toml`)。チャットサーバーは docker のグループに入れない (ユニットに `Group=`・`SupplementaryGroups=` が無いことを試験が見る)。
- 仲立ちの雛形と組み立て (`Accept=no`・名前空間を作らない) は K2 のまま。`systemd-analyze security ai-chat-sandbox-broker` は 5.2 (K2 の 5.1 とほぼ同じ)。

### ループバックの番

`setup/container/85-loopback-guard.sh` (表 `ai_chat_loopback_guard`、AI-Router の `ai_loopback_guard` とは別の名前):

```
meta skuid 3100000-3104095 oifname != "lo" drop
tcp dport 8710 fib daddr type local meta skuid != { 0, <caddy> } reject with tcp reset
tcp dport 18410 meta skuid != 0 reject with tcp reset
```

と、口の持ち主の表 `ai_chat_own_server` (`ai-chat.service` の cgroup の待ち受けだけ)。B1 のレビューの C の「I1 までの隙間」(チャットの yt-dlp の子が、外への中継を使わずに LAN や `169.254.169.254` に直に出られる) は、この 1 行目で閉じた: 実機で、束の uid から `192.0.2.10:53`・`169.254.169.254:80`・`1.1.1.1:443` は落とされ (時間切れ)、`127.0.0.1` の Caddy の口にはつながる (中継はループバック)。root からは `1.1.1.1:443` につながる。表が読めない核ではセットアップが止まる。束の数は `converter.rs` の定数から試験が作って比べる。

### 設定

`/etc/ai-chat/ai-chat.toml` は設定から書き出し、`AI_CHAT_EXTRA_TOML` を表ごとに重ねる (AI-Router の `ai_router_merged_toml` の形。`[[connections]]` はセットアップのものの後ろに足す)。`[server] listen`・`data_dir`・`admin_ui_dir`・`[harness.sandbox] broker` は書き換えられない (`admin_ui_dir` は「レビューで直したこと」の 6)。重ねた表は書き出したあとに読み直して比べる (同 9)。

```toml
connections = [{ name = "router", kind = "ai_router" }]   # AI_ROUTER_URL があるとき

[server]
listen = "127.0.0.1:8710"
data_dir = "/var/lib/ai-chat"
admin_ui_dir = "/var/lib/ai-chat-state/chat-admin/current"   # dev は …/dev/chat-admin/current

[router]
url = "<AI_ROUTER_URL>"            # poll_seconds・stale_seconds は既定のまま (C6 の注記)

[turns]
code_sandbox = true                # AI_CHAT_CODE_SANDBOX
yt_dlp = true                      # AI_CHAT_YT_DLP
yt_dlp_program = "/var/lib/ai-chat-state/yt-dlp/bin/yt-dlp"
media_runs = 2                     # AI_CHAT_MEDIA_RUNS、既定はコンテナの CPU の半分 (1〜8)
media_runs_per_token = 1

[harness.sandbox]
broker = "/run/ai-chat-sandbox-broker.sock"
concurrent = 2                     # AI_CHAT_SANDBOX_CONCURRENT (仲立ちの concurrent と同じ)
```

`cors_origins` はトークンの方針の欄で、設定ファイルには無い (管理画面で変える)。

### 秘密とトークン

- 秘密は 1 つ: アプリのトークンに結び付ける AI-Router のトークン (`AI_ROUTER_TOKEN`)。TOML には書けず (表の書き込み先 `s`)、設定の隣の `<設定名>.secrets.env` に書く。そのファイルが流す利用者のものでないか、mode が 0600 より広いと止まる。中身は読むだけで実行しない (`NAME=値` のほかの行は断る。`$(…)` を書いても走らないことを試験が見る)。
- トークンは、結び付ける命令の標準入力にだけ渡す (`ai_chat token create … --router-token -`・`token set-router-token <名前> -`)。命令の引数・コンテナに送る設定の env・コンテナのファイルには置かない (試験が、偽の `lxc` に渡ったものを全部見る)。
- 最初の管理トークン (`{"admin": true}`) は、生きているものが無ければ作り、完了の表示に 1 回だけ出す (AI-Router の形)。アプリのトークン (`AI_CHAT_APP_TOKENS`) は、作ってコンテナの `/etc/ai-chat/tokens/<名前>` (root の 0600) に置き、`./ai-chat-setup.sh tokens <名前>` で取り出す。方針は組み込みの提供元の全部と接続 `router` とファイル 1 GiB で、**作るときに 1 回だけ渡す** (AI-Router は流すたびに方針を当て直すが、チャットは管理画面で方針を変えるので、流し直しで戻さない)。AI-Router のトークンには流すたびに結び付け直す (秘密のファイルを替えたとき)。
- C5 の注記: 短いトークンの鍵はサーバーが `chat.db` に作るので、インストーラは何も足さない。`chat.db` を作り直すと消えるもの (トークン・結び付けた AI-Router のトークン・短いトークンの鍵) と、`chat.db` を写すときに秘密として扱うことは docs/setup.md の「chat.db を作り直すとき」に書いた。

### 管理画面・逆プロキシ

- 管理画面はインストーラが pnpm でビルドし (`--filter chat-admin...`、ui-kit の tarball はホストが送る)、`[server] admin_ui_dir` に置く (P3)。`AI_CHAT_ADMIN_PUBLIC = false` (既定) では、公開のポートの `/ui`・`/v1/admin` は Caddy が 404 にする (AI-Router と同じ)。
- P3 の F6: Caddy は `Host` をそのまま渡し、`header_up X-Forwarded-Proto` に `AI_CHAT_PUBLIC_URL` の scheme を書く (TLS をホストの前で終えると、Caddy 自身は平文で受けるので、既定の `http` では管理画面の書き込みが自分のオリジンと見られない)。nginx の書き方は docs/setup.md。Caddy の LXD 用の口は PROXY の見出しを読み、`X-Forwarded-For` に相手のアドレスを書く (チャットサーバーは、断ったトークンを相手ごとに数える)。

### ログ (P3 の F5)

ユニットの `AI_CHAT_LOG` の既定を `info,rust_mcp_transport=off,rust_mcp_sdk=off` にした。実機で、URL の道と問い合わせに印を入れた HTTP の MCP のサーバー (つながらない) と、stderr に印を書いて終わる stdio の MCP のサーバーを置き、トークンの `capabilities` で接続させた:

- `AI_CHAT_LOG=info` だけにすると、journal に `I1URLMARKER/path?key=I1QUERYMARKER` と `I1STDERRMARKER` が出た (ライブラリの `ERROR`)。
- 既定では 0 件。MCP のサーバーの失敗は、管理の API (`/v1/admin/mcp`、URL を外した文 `error sending request for url (<url>)`) で見えた。

### 画像の写しの子 (C4 の注記)

- `ai_chat_image copy --fd N --max-edge E --out copy.jpg`。標準出力にも標準エラーにも何も書かず、終わりの状態で答える (0 作った・2 画像でない・3 大きすぎる・1 ほか)。AI-Router の子は JSON の行と標準エラーのコードで答えるが、サーバーは大きさを読まないので要らない。読める形式は AI-Router の子と同じ (PNG・JPEG・WebP・TIFF・GIF・BMP)。辺 32,768・確保 1 GiB (AI-Router の子は高解像度化のために 2 GiB。チャットは、モデルに見せる 1536 までの写しだけ)・ファイル 256 MiB まで。向きを直し、長い辺を `MAX_EDGE` (1536、サムネイルは 320) に縮め、品質 85 の JPEG にする。透明は黒になる。
- `ChildPictures` (`turns/pictures.rs`) は、画像のバイトを記憶の中のファイル (`memfd_create`。名前を持つファイルを作らない) にして記述子で渡し、作業場所の `copy.jpg` をリンクをたどらずに読む (`Workspace::read`)。番地は 2 GiB まで、時間は 2 分、同時に 2 つまで (機械で 2 つ。トークンごとの席は無い: 「次の段へ」)。モデルと道具とログに渡す文は決まった 3 つだけ (画像の名前・中身・子の言ったことを含めない。`run.rs` は誤りの文を debug に出すので)。
- 子が `ai_chat` の隣に無い機械と、変換の子を封じ込められない機械では `NoPictures` のまま (`view_image` も出ない)。
- 番人 `only_the_picture_child_decodes_a_picture`: サーバーの製品のコードで `image` の crate を名指すのは `src/bin/ai_chat_image.rs` だけ (Rust の字句で、パス・`use`・`extern crate`。見本 4 と許す形 3)。

## レビューで直したこと

読むだけの子が、HEAD に I1 のファイルを重ねた木で試験の数を再現し、変異 28 個を入れた (落ちたのは 4 個)。root の決め・画像の子と `image` の crate・nft の規則・管理の道の 404・秘密の扱い・extra の表の乗っ取り防止は、そのままでよいと確かめられた。AI-Router のインストーラより弱くなっていたのは 1〜3 で、下の番号はレビューの番号。

1. **インストーラが環境変数を読んでいた。** `apply_setting_defaults` は空の名前にだけ既定を入れるので、流した殻の環境に `AI_CHAT_LISTEN_PORT`・`AI_ROUTER_URL`・`AI_CHAT_EXTRA_TOML`・`AI_CHAT_LOG` があると、ファイルが何も言わない欄にそれが入った。`AI_ROUTER_TOKEN` は、秘密のファイルが無いと、持ち主と mode の検査を通らずに結び付けの命令へ渡った。直し: `load_config_file` (`setup/host/20-config.sh`) が、ファイルを読む前に、設定の表の全部の名前 (h・c・s・x。`--dev` が決める `DEV_MODE` のほか) を `unset` する (`forget_environment_settings`)。試験: 環境に 9 つの値を入れた `render` の書き出しが、入れないときと 1 バイトも違わない・ファイルに住所が無ければ環境の住所も採らない (`test_the_environment_is_not_read`)、偽の `lxc` の `apply-config` で、環境の `AI_ROUTER_TOKEN` が引数にも標準入力にも現れず、結び付けの命令が 1 つも出ない (`test_an_ai_router_token_of_the_environment_is_never_bound`)。
2. **24〜63 文字のアプリのトークンの名前で、2 回目の流しが止まった。** `ai_chat token list` は決まった幅の列で書く (`cli.rs`: id 14・名前 24・状態 10)。24 文字以上の名前は状態とつながり、空白で分けて読む awk は「生きていない」と読んで作り直そうとし、サーバーが同じ名前を断った。直し: 名前は 23 文字まで (`validate_app_tokens`)。一覧は空白でなく列の位置で読む (`chat_token_live`。名前の列が「名前と詰め物」に等しく、状態の列が `live`)。サーバーに `--json` は足していない。手で作ったトークンの名前は空白を含められ、列より長くもなれるが、どちらも 23 文字までの名前の列とは等しくならない。試験: 23 文字の名前で 2 回目に作らず結び付け直す・24 文字の名前を断る・空白を含む名前 (`app-one live` が取り消し済み) と列より長い名前があっても、セットアップの名前を生きていると読まない (`test_a_token_is_found_by_its_column_whatever_the_other_names`)。
3. **仲立ちの `/proc/<pid>/root` から docker の socket に届いた。** チャットサーバーは root で、仲立ちの権限 (`CAP_SYS_ADMIN CAP_DAC_OVERRIDE`) はチャットサーバーの権限の部分集合だったので、核の ptrace の検査 (同じ uid・権限が相手のものを含む) を通り、ユニットが隠している `/run/docker.sock` に、仲立ちの root を通して届いた。直しは 2 つ:
   - 仲立ちは `main` の最初に自分を dumpable でなくする (`broker::forbid_inspection`、`prctl(PR_SET_DUMPABLE, 0)`。`ai-chat-base` の `process::forbid_inspection` と同じ prctl だが、仲立ちはチャットのクレートにも AI-Router のクレートにも頼らないので、自前で `libc` を呼ぶ)。dumpable でないプロセスの `/proc/<pid>/` は `CAP_SYS_PTRACE` を持つものにしか開かない。
   - dumpable の旗は exec で戻るので、仲立ちが起こす docker の client (実行の間ずっと生きている) は守られない。仲立ちのユニットの `CapabilityBoundingSet` に、チャットサーバーのユニットが持たない権限を 1 つ足した (`CAP_AUDIT_WRITE`。仲立ちは使わない: `RestrictAddressFamilies=AF_UNIX` で、監査を書く netlink の socket を作れない)。権限が相手のものを含まないプロセスは、相手が dumpable でも入れない。試験が、仲立ちの権限がチャットサーバーの権限に収まらないことと、チャットサーバーが `CAP_SYS_PTRACE` を持たないことを見る。
   - 実機 (下の「使い捨てのコンテナ」の 3 回目): 直す前の権限だけを持つ dumpable なプロセスの root からは docker の socket に届き、仲立ち・仲立ちと同じ権限の dumpable なプロセス・実行の間の docker の client の root からは、`/run/docker.sock`・`/run/ai-chat-sandbox`・`/var/lib/docker`・`/run/containerd` のどれにも届かない。
   - **これも不具合の届く範囲を狭めるもので、乗っ取りへの壁ではない** (上の「前提」と同じ)。`CAP_SYS_ADMIN` を持つ root は自分の名前空間の覆いを外せるし、`CAP_SETUID` も持つ。root でないほかのユニットのプロセスの `/proc/<pid>/` についても同じことが言える (「次の段へ」の V1)。
4. **`ReadWritePaths=…/run`。** `/run` に書けると、`/run/systemd/system/*.d/*.conf` に drop-in を置けて、`daemon-reload` のときに封じ込めの外で root の命令が走る (AI-Router のユニットと同じ弱さ)。`/run` に要るのは `/run/ai-chat` (変換の子の uid の取り合い) と、stdio の MCP のサーバーの `/dev` を組む一時の置き場だけだった。直し: 後者を `/run/ai-chat-mcp-dev.XXXXXX` から `/run/ai-chat/mcp-dev.XXXXXX` に移し (`harness/src/mcp.rs`。殻が `mkdir -p -m 0700 /run/ai-chat` してから作る)、`ReadWritePaths` を `/run/ai-chat` に狭め、その置き場を tmpfiles で起動のときに作る (root の 0700)。**`ReadOnlyPaths=/run` も要った**: systemd 259 の LXD のコンテナでは、`ProtectKernelTunables=yes` があると `ProtectSystem=strict` だけでは `/run` が書けるままだった (実機で見つけた。下)。試験: `ReadWritePaths` の中身が 4 つちょうど・`ReadOnlyPaths=/run`・tmpfiles の行・ハーネスが `/run` に作るものが全部 `/run/ai-chat/` の下。
5. **画像の子が 2 つ動くと、ユニットの `MemoryMax=4G` を超えた** (23,000×23,000 の PNG で RSS 2.63 GB・番地 4 GiB)。直し: 子の `ALLOC_MAX` を 1 GiB に (モデルに見せるのは長い辺 1,536 まで。AI-Router の子の 2 GiB は高解像度化のため)、サーバーが子に掛ける番地の上限 (`pictures::ADDRESS_SPACE`) を 2 GiB に。復号した画像が取る量は、頭の値から、画素を読む前に見る (`decoder.total_bytes()`。`DynamicImage::from_decoder` は `Limits` に聞かずに確保するので)。試験: 20,000×20,000 の PNG の頭だけで「大きすぎる」・子が実際に `ulimit -v` 2 GiB の下で動く・復号器の `Limits`。**同時 2 の席の公平は V1 へ送った**: 席は機械に 2 つで、1 つのトークンの画像がほかのトークンを待たせうる。`media_runs_per_token` のようにトークンごとに 1 つにするには、ハーネスの `ImageCopies` (`copy_bytes`・`copy_thumbnail`) にトークンを渡す引数が要り、ハーネスの契約の変更になる。待たせる長さは 1 枚 2 分 (`LIMIT`) が上限。
6. **`AI_CHAT_EXTRA_TOML` で `[server] admin_ui_dir` を書き換えられた。** `admin_ui.rs` はその下を、トークン無しで、root で配るので、`/etc/ai-chat` や `chat.db` の置き場を指されると中身が出た。直し: 書き換えられない表 (`FIXED`) に足した。
7. **試験の穴。** 落ちなかった変異を試験で塞いだ (下の「変異」の 2 つ目の表)。
8. **番人 `picture_decoder_findings` の抜け道。** `pub use ::image as x`・`use {image as x}`・`use ::{image}`・`r#image`・`::image::…` を見落としていた。Rust の字句の読みを、道の根から (`::image`)・`use` の中の組 (`{`・`,` の後)・生の名前に広げ、見本を 6 つ足した (許す形 3 つはそのまま)。
9. **書き出した設定が TOML でないことがあった。** DEL (U+007F) をそのまま書いて tomllib が読めない・`memory_mb = true` (bool は int の仲間)・`concurrent = "1"`・`concurrent = 1.9` が `[max]` の検めを通った。直し: 文字列は制御文字を全部 (DEL を含む) 逃がして書き、書いた文を読み直して、重ねた表と同じでなければ止める (`nan` は自分と等しくないので、ここで止まる)。数は `type(x) is int` で見る。`cpus` は文字列の数だけ。試験 7 種。
10. **文書。** 仲立ちの socket のコメント (グループは空)・管理画面に入る道 (8710 は root と Caddy だけなので、ログインした利用者の転送は reset される。LXD の proxy デバイスで)・LDAP (gid の範囲の全体が束を避ける)・方針は作るときに 1 回だけなので、後から `AI_ROUTER_URL` を足しても、もうあるトークンに接続 `router` は付かない (管理画面で足す)・完了の表示を `| tee` すると管理トークンがそのファイルに残る・`docker.socket` を止めて起こし直すと、チャットのユニットを起こし直すまで新しい socket が見える・ユニットは `docker.service`・`docker.socket`・`containerd.service` の後に起きる (`-/run/docker` は無いパスを飛ばすので、起動の順で隠れるかが決まっていた。足して、起き直しの後に隠れていることを実機で見た)。
11. 管理トークンを失う道 (作ったあとに `ensure_app_tokens` が止まると、表示されないまま失う。AI-Router と同じ) は、V1 へ (「次の段へ」)。

## 試験

| 場所 | 足したもの |
| --- | --- |
| `scripts/tests/test_setup.py` (新) | 30 (初めの 21 と、レビューの後の 9。初めの試験にも見るものを足した): 断る設定 (住所が無い・知らない鍵と `[env]`・秘密を TOML に・秘密のファイルの mode 5 種と中身 4 種と実行しないこと・URL とポートと名前 16 種・`AI_CHAT_EXTRA_TOML` が決まったものを動かす 9 種)・書き出し (ユニットの封じ込めと docker のグループ・束の規則を Rust の定数から・仲立ちのユニットが雛形のままで `clients` が root・`run_code` を入れないとき・チャットサーバーの設定と重ね方と dev・Caddy の scheme と管理の道・コンテナに送る設定に秘密が無い)・`apply-config` と `tokens` (偽の `lxc`: 入れるものが変わると何も送らずに止まる・AI-Router のトークンは標準入力だけ・2 回目は作らずに結び付け直す・アプリのトークンは `umask 077`)・コンテナの段 (偽の docker・runsc・systemctl で、`runsc install -- --oci-seccomp` と reload・docker が言わなければ止まる)・共有の値・固定 (鍵の指紋と `UV_SHA256`・`RUSTUP_INIT_SHA256` が docs/setup.md の表に) |
| `server/src/setup_files.rs` (新、試験だけ) | 3: 書き出した `ai-chat.toml` を `Config::parse` が受け、言ったとおりの値 (外部 API と MCP を重ねた形と、AI-Router も `run_code` も無い形)・`[harness.sandbox]` が書き出した仲立ちの `[max]` と `concurrent` の中・サーバーが受けないものをセットアップが止める |
| `sandbox-broker/src/tests.rs` | 2: 書き出した `sandbox-broker.toml` を仲立ちの `Config::parse` が受け、`clients` は root、`[max]` は既定、ユニットは雛形のまま・仲立ちが `main` の最初に自分を dumpable でなくする (試験の子で `PR_GET_DUMPABLE` が 0)。ユニットの試験は、権限に `CAP_AUDIT_WRITE` があることを見る |
| `server/src/bin/ai_chat_image.rs` | 11 (初めの 7 と、確保の上限・復号器の `Limits`・EXIF の向き・ファイルの大きさ): 命令の行・作業場所の名前・標準の記述子を読まない・6 形式を JPEG に縮める (SVG は読まない)・辺が大きすぎると何も書かない・上書きもリンクの先へも書かない・終わりの状態 |
| `server/tests/pictures.rs` (新、統合の試験。cargo が子を先に作る) | 5: 本物の子を変換の子として動かし、写しが JPEG で `MAX_EDGE`・`THUMBNAIL_EDGE` に縮む・画像でないもの・大きすぎるもの・子を起こせないときも決まった文だけ。子の代わりの殻のスクリプトで: 番地の上限の下で動く・同時に動くのは席の数まで・子が残したリンクをたどらない |
| `server/src/guards.rs` | 4: `only_the_picture_child_decodes_a_picture` とその見本 (見つける形 10・許す形 3)・`the_server_sweeps_what_its_converters_left_before_the_first_runs`・`only_yt_dlp_keeps_the_network` (ネットワークを残す変換の子を名指すのは `turns/ytdlp.rs` だけ) |
| `server/src/turns/mod.rs` | 1: `the_picture_child_is_used_only_where_converters_run_confined` |

## 確かめたこと

重いコマンドはどれも `flock /tmp/claude-heavy.lock systemd-run --user --scope -q -p MemoryMax=9G -p MemorySwapMax=0` と `CARGO_BUILD_JOBS=4 CARGO_INCREMENTAL=0` で包んだ。ホスト (`apps/backend-rs`):

- `cargo test --workspace --locked --all-features --no-fail-fast`: base 75・sandbox-broker 29 (+1 ignored)・server 268 と `ai_chat_image` 11 と統合の試験 `pictures` 5・harness 236・host-contract 21、失敗 0 (レビューの前は 28・267・7・2。server の 259 からの 9 のうち 8 がこの段、1 は別の子のコミット 0109c33)。
- `cargo clippy --workspace --all-targets --all-features --no-deps --locked -- -D warnings`: 警告 0。
- feature なしの `cargo check -p <各クレート> --locked` (5 つ) と `cargo check -p ai-chat-sandbox-broker --no-default-features`: 通過。
- `cargo build -p ai-chat-server --release --locked`: `ai_chat` (26.8 MB) と `ai_chat_image` (2.0 MB)。clippy は、定数だけの `assert!` を 1 つ `const { … }` に直して 0 (レビューの後の試験に入っていた)。`ai_chat` に docker の旗 (`--runtime`・`no-new-privileges`) と `image::` の文字は 0 (K2 の確かめと同じ)。
- `Cargo.lock`: `image` と、それだけが引く 22 (`png`・`zune-jpeg`・`image-webp`・`gif`・`tiff`・`moxcms` ほか) が増え、版は AI-Router の lock と全部同じ。ほかに動いた版は無い。
- `python3 -m unittest discover -s scripts/tests`: 62 (前の 32 と `test_setup.py` の 30)。`scripts/check-shell.sh` (shellcheck 0.11.0): 通過。`python3 -P scripts/check-doc-links.py`・`check-code-doc-refs.py`: 0 (初めの回には、別の子の書きかけの文書名が作業ツリーに残っていた。その子がコミットして、今は無い)。`scripts/hashed-locks.py --uv <uv 0.13.1> check`: 通過 (`deploy/` の uv のプロジェクトは変えていない)。

**同じ target の落とし穴。** 1 回目の `cargo test` で、`ai-chat-base` の番人 9 つが `No such file or directory` で落ちた。別の子が scratchpad の自分の写し (`g13-clean`) からこの `target/` に組んだ試験の実行ファイルを、cargo が新しいと見て使い、その中の `CARGO_MANIFEST_DIR` (写しの場所。もう無い) を読んでいた。この段で変えていないクレート (`base`・`harness`・`host-contract`) の試験の実行ファイルは、そのままでは別の木のソースを読む。`cargo clean -p` で組み直してから流し直した (上の数はその後のもの)。

## 使い捨てのコンテナ (`ai-chat-installer-test`)

ホストの `example-ai-router`・`example-dev`・docker・ネットワーク・systemd・nftables には触れていない。

- 作り方: `lxc launch ubuntu:26.04 ai-chat-installer-test -c security.nesting=true -c security.syscalls.intercept.{mknod,setxattr}=true` のあと、`limits.memory 8GiB`・`limits.memory.swap false`・`limits.cpu 4` を 1 つずつ。インストーラはこのコンテナを使う (`LXD_CONTAINER_NAME`)。
- 流した木: ai-chat の HEAD を `git archive` で scratchpad に展開し、I1 のファイルだけを重ねて 1 つのコミットにしたもの (ほかの子の書きかけを入れない)。設定は `PUBLIC_BIND_ADDRESS = 127.0.0.1`・`AI_CHAT_PORT = 28310`・`AI_ROUTER_URL = http://127.0.0.1:18799` (コンテナの中に立てた台本の AI-Router)・`AI_CHAT_APP_TOKENS = check-app`・MCP のサーバー 2 つ (上の「ログ」)。秘密のファイルに台本の AI-Router の鍵。
- 1 回目 (本番の形): **全部の段が初めの 1 回で通った** (6 分 33 秒。apt 2 分 32 秒・Rust 2 分 55 秒・像 36 秒)。

結果 (コンテナの中と、ホストから LXD の proxy と Caddy を通して):

| 見たもの | 結果 |
| --- | --- |
| ユニット | `ai-chat`・`caddy`・`ai-chat-loopback-guard`・仲立ちの socket と service・`docker`・`containerd` が active で enabled。`systemctl --failed` は `console-getty` だけ (コンテナに console が無い。AI-Router の `quiet_container_units` を足した) |
| `systemd-analyze security` | `ai-chat` 4.1 OK・`ai-chat-sandbox-broker` 5.2 MEDIUM |
| チャットサーバーのプロセス | uid 0・`CapBnd`/`CapEff` は `0x2000eb` (上の 7 つ)・`NoNewPrivs 1`・`Seccomp 2`。cgroup は `system.slice/ai-chat.service/main` と `converters` (`memory.max` 8G・`pids.max` 2048)、ユニットの `memory.max` 4G |
| チャットサーバーの名前空間から | `/run/docker.sock` は `s---------`、`/run/containerd`・`/var/lib/docker`・`/run/ai-chat-sandbox` は空で入れない。`/dev` は `PrivateDevices` のもの。`/usr` に書けない |
| docker のグループ | `docker:x:982:` (誰もいない) |
| gVisor | `runsc release-20261109.0`。`/etc/docker/daemon.json` は `runsc install` が書いた `runtimeArgs: ["--oci-seccomp"]` だけ。`docker info` の `runsc` も同じ。像 `ai-chat-code-sandbox:1` |
| 仲立ちの Status | `{"answer":"status","ready":true,"problem":null}` |
| nft | 上の 3 行と、持ち主の表 (cgroup の段 4 つ) |
| `chat.db` | `blobs`・`cards`・`files`・`files_held`・`secrets`・`session_tokens`・`tokens` |
| 管理画面 | コンテナの `127.0.0.1:8710/ui/` は 200、公開のポートの `/ui/` と `/v1/admin/tokens` は 404、`/healthz` は 200 |
| `/v1/capabilities` (アプリのトークン) | `tools.names` に `run_code`・`yt_dlp_info`・`yt_dlp_search`・`yt_dlp_download`・`yt_dlp_download_search`・`ffmpeg_convert`・`video_frames`・`view_image` (root で、変換の利用者と画像の子があるので出る) |
| `run_code` のターン | 台本のモデルが `run_code` を呼ぶ (遅らせた道具なので 2 回目に動く) と、入れ物の中は `Linux version 4.19.0-gvisor`・`Seccomp 2`・uid 65534・`1.1.1.1:53` は `ENETUNREACH` (101)。終わった後に入れ物・作業場所は残らない |
| 画像のターン | 2400×1200 の PNG を `/v1/files` に置いてターンに渡すと、台本の AI-Router に届いたユーザーのメッセージに `image/jpeg` の画像 1 つ (base64 で 43,848 文字、1536×768 の写し) |
| 結び付け | 台本の AI-Router に届いた要求は、どれもアプリのトークンに結び付けた鍵 (`key=bound`) |
| 束の uid のネットワーク | 上の「ループバックの番」。`ai-chat-mcp` から `127.0.0.1:8710` は reset |
| journal | `ai-chat` に `ERROR`・`WARN` は 0。MCP の印は既定で 0 (上の「ログ」) |
| `apply-config` | 変えずに流すと「nothing to restart」。`AI_CHAT_MEDIA_RUNS` を変えると `ai-chat.toml` だけが変わり `ai-chat` だけが起き直した。`AI_CHAT_CODE_SANDBOX` を変えると、何も送らずに止まった |
| コンテナの起き直し (`lxc restart`) | 全部のユニットが戻り、表も読まれ、`/run/ai-chat-sandbox` は起動の前から tmpfiles が作るので、チャットサーバーから見えない (`d---------`)。30 秒で `run_code is offered` |

2 回目 (`--dev`、同じコンテナに `i1-dev.toml`。`DEV_SOURCE_DIR` は上の木): 全部の段が通った (3 分 0 秒)。インストールの段は済んだものを飛ばし (6 秒)、木を `/opt/ai-chat` にマウントしてから、`ai-chat-dev-build` が `/var/lib/ai-chat-state/dev/` に Rust (2 分 36 秒) と管理画面をビルドした。ユニットはそこの `ai_chat` を動かし (`admin_ui_dir` も `dev/`)、成果物の持ち主は `ai-chat-dev-build` の 0755。管理トークンは前のものが生きているので出さず、アプリのトークンもそのまま。同じ `run_code` のターン (gVisor・`Seccomp 2`・uid 65534・`ENETUNREACH`) と画像のターン (`image/jpeg` 1 つ) が通り、journal に `WARN`・`ERROR` は 0、残った入れ物と作業場所も 0。

3 回目 (レビューの直しの後。コンテナを消して作り直し、HEAD `b34f350` に I1 のファイルを重ねた木で、同じ設定に 23 文字のアプリのトークンの名前を足して流した): **全部の段が初めの 1 回で通った** (8 分 40 秒。apt 5 分 6 秒・Rust 2 分 20 秒・像 43 秒)。上の表の行は、どれも同じ結果だった (`systemd-analyze security` は `ai-chat` 4.1・仲立ち 5.3 (権限を 1 つ足した分)、`systemctl --failed` は空、`run_code` のターンは gVisor・`Seccomp 2`・uid 65534・`ENETUNREACH`、画像のターンは `image/jpeg` 1 つ、journal の `WARN`・`ERROR` は 0)。直した所について見たもの:

| 見たもの | 結果 |
| --- | --- |
| 仲立ちの `/proc/<pid>/root` (チャットサーバーのマウントの名前空間と権限の集合から) | 直す前の権限 (`CAP_SYS_ADMIN CAP_DAC_OVERRIDE`) だけの dumpable なプロセス: `/run/docker.sock`・`/run/ai-chat-sandbox`・`/var/lib/docker`・`/run/containerd` の 4 つとも届く (再現)。今の権限の dumpable なプロセス・仲立ち (`CapBnd 0x20200002`)・`run_code` の実行の間の docker の client (`CapPrm 0x20200002`): 4 つとも `EACCES` |
| `/run` | チャットサーバーの名前空間から `/run/i1-x`・`/run/systemd/system/x.d` は `Read-only file system`、`/run/ai-chat` は書ける (root の 0700、中に `converter-uids`)。**ユニットから `ReadOnlyPaths=/run` だけを外して起こし直すと、`/run` に書け、`/run/systemd/system` に置き場を作れた** (systemd 259.5、`ProtectSystem=strict` と `ProtectKernelTunables=yes` はそのまま)。戻して、書けない |
| stdio の MCP のサーバー | `mcp_servers` を持つトークンの `/v1/capabilities` のあと、管理の API が `echo` を `listed` (道具 `mcp__echo__i1_uid_994_dev_13`: uid は `ai-chat-mcp`、自分の `/dev` は 13 個) と答えた。`/run/ai-chat/mcp-dev.*` は残らず、`/run` の直下にも無い。印は journal に 0 |
| 隠すもの | `/run/docker.sock` (`s---------`)・`/run/docker`・`/run/containerd`・`/var/lib/docker`・`/var/lib/containerd`・`/run/ai-chat-sandbox` (どれも `d---------`)。`lxc restart` の後も同じで、ユニットは全部戻り、`run_code is offered` |
| 画像の子 (番地 2 GiB の下で、単体で) | 18,000×18,000 の PNG (RGB で 972 MB): 写しを作り、RSS の最大は 1,360 MiB (2 つで 2.7 GB、ユニットの 4G の中)。23,000×23,000 と、頭だけが 20,000×20,000 の PNG: 終わりの状態 3 (大きすぎる)、RSS 8〜9 MiB |
| 環境変数 | `AI_ROUTER_TOKEN`・`AI_CHAT_LISTEN_PORT`・`AI_CHAT_LOG`・`AI_CHAT_EXTRA_TOML` (`admin_ui_dir` を動かす) を環境に入れた `apply-config`: 「The configuration is as it was; nothing to restart」。コンテナの設定・ユニット・設定の env に、どの値も無い |
| 23 文字の名前 | 2 回目の流し (`apply-config`) が止まらず、`ai_chat token list` の id と状態は前と同じ (作り直していない)。台本の AI-Router には、その後も結び付けた鍵で届く |
| `admin_ui_dir` | 設定ファイルの `AI_CHAT_EXTRA_TOML` に `[server] admin_ui_dir = "/etc/ai-chat"` を書いた `apply-config` は「server.admin_ui_dir を書き換えられません」で止まり、コンテナの `ai-chat.toml` は元のまま、`/ui/ai-chat.toml` は 404 |
| チャットサーバーを起こし直す (実行の途中で) | 仲立ちが、つながりの切れた実行の入れ物と置き場を消した (残り 0) |

- `lxc restart` の後は、`systemctl --failed` に `console-getty` が戻る (`quiet_container_units` の `disable` は、generator が起動のたびに入れる `enabled-runtime` には効かない。AI-Router の同じ関数と同じ挙動で、害は無い。`mask` は `lxc console` を止めるので入れていない)。
- 台本の AI-Router は、道具の結果に「もう一度呼んで」があると `run_code` を呼び直す。ハーネスは、結果に前の失敗の一覧 (`workflow_state.failed_calls`) を添えるので、台本は止まるまで呼び直し続けた (台本の読みが粗いためで、製品の挙動ではない)。2 回目の呼び出しの結果を見た。

片付け (どの回も): `lxc delete --force ai-chat-installer-test`。後の `lxc list` は `example-ai-router`・`example-dev` だけ (前と同じ)、LXD の置き場の使用 (3 回目の前 793.82 GiB、後 793.35 GiB) とホストの空き (96〜97 GB) は前と同じ、ホストの 28310 番は待ち受けていない。ログに出た管理トークンは、scratchpad のログから消した。

## 変異

戻すたびに `touch` してから流した。初めの回の、インストーラの 18 個は `scripts/tests/test_setup.py` で、全部落ちた。

| 変異 | 落ちた試験 |
| --- | --- |
| 秘密のファイルを、ほかの人が読めても通す | `test_the_secrets_file_is_its_owners_alone` |
| ユニットから `ProtectSystem=strict` を外す | `test_the_chat_servers_unit_is_confined` |
| ユニットから `CapabilityBoundingSet` を外す | 同上 |
| `runsc install` に `--oci-seccomp` を渡さない | `test_gvisor_is_registered_with_the_seccomp_profile_by_a_reload` |
| docker を reload でなく restart する | 同上 |
| チャットサーバーを docker のグループに入れる (`SupplementaryGroups=docker`) | `test_the_chat_servers_unit_is_confined` |
| docker の socket を見せる (`InaccessiblePaths` から外す) | 同上 |
| 束を AI-Router のもの (3,000,000) にする | `test_the_converters_uids_are_kept_to_the_loopback`・`test_the_users_and_places_are_the_programs` |
| nft の束を違う数 (〜3,100,100) にする | `test_the_converters_uids_are_kept_to_the_loopback` |
| `ai-chat.toml` を 0644 で置く | `test_the_chat_servers_file` |
| `sandbox-broker.toml` を 0644 で置く | `test_the_sandbox_broker_is_the_templates_and_root_its_one_client` |
| `[harness.sandbox]` が仲立ちの `[max]` を超えても通す | `test_the_extra_text_may_not_move_what_the_setup_decides` |
| `AI_CHAT_EXTRA_TOML` に待ち受けを動かさせる | 同上 |
| AI-Router のトークンを、コンテナに送る設定に入れる (書き込み先 `c`) | `test_the_settings_the_container_gets_carry_no_secret` ほか 5 |
| MCP のライブラリのログを切らない | `test_the_chat_servers_unit_is_confined` |
| アプリのトークンのファイルを `umask 022` で置く | `test_apply_config_writes_again_and_binds_the_apps_tokens_through_stdin` |
| 仲立ちの `clients` を別の利用者にする | `test_the_sandbox_broker_is_the_templates_and_root_its_one_client` |
| `apply-config` が入れるものの変化で止まらない | `test_what_is_installed_is_not_changed_by_apply_config` |

初めの回の、サーバーの変更の 7 個 (`cargo test -p ai-chat-server`):

| 変異 | 落ちた試験 |
| --- | --- |
| 変換の子を封じ込められなくても画像の子を使う | `the_picture_child_is_used_only_where_converters_run_confined` |
| 起動のときの `sweep_workspaces()` を外す | `the_server_sweeps_what_its_converters_left_before_the_first_runs` |
| `turns/pictures.rs` が `image` を読む (`use image as _decoder`) | `only_the_picture_child_decodes_a_picture` |
| 子が、あるファイルの上に書く (`create(true).truncate(true)`) | `a_copy_is_never_written_over_another_or_through_a_link` |
| 子が標準の記述子を画像として読む | `the_standard_descriptors_are_not_read_as_the_picture` |
| 送られたバイトのままをモデルに見せる | `a_picture_comes_back_as_the_childs_copy`・`what_is_no_picture_is_refused_without_a_word_of_it` |
| 子を起こせなかった誤りの文をそのまま返す | 初めは落ちなかった (試験が「パスを含まない」だけを見ていて、誤りの文にパスが無かった)。試験を「決まった文と同じ」に締めて、`what_is_no_picture_is_refused_without_a_word_of_it` が落ちる |

初めの回の実機の変異: ユニットの `AI_CHAT_LOG` を `info` だけにすると、MCP の URL と問い合わせと stderr が journal に出た (上の「ログ」)。

### レビューの後

レビュー役の変異 28 個のうち、落ちたのは 4 個だけだった。落ちなかったもの (M・R の番号はレビューのもの) と、直した所ごとの変異 (N・B) を、試験を足したあとに入れ直した。インストーラの 30 個は、木の写しに 1 つずつ入れて `test_setup.py` を流し、Rust の 14 個は作業ツリーに入れて `cargo test` を流した (戻して `touch`)。初めは 2 個 (N3・R4) が落ちず、試験を足して、**44 個とも落ちた。**

| 変異 | 落ちた試験 |
| --- | --- |
| M1 Caddy の `proxy_protocol` の `allow` を `0.0.0.0/0` に | `test_caddy_says_the_scheme_and_keeps_the_admins_paths_to_itself` |
| M2 秘密のファイルの持ち主の検査を外す | `test_the_secrets_file_is_its_runners_and_no_link` |
| M3 秘密のファイルにリンクを許す | 同上 |
| M4 `RestrictAddressFamilies` を外す・M16 `TasksMax` を外す・M20 `ProtectHostname` を外す | `test_the_chat_servers_unit_is_confined` (行がちょうど 1 つあることを見る) |
| M5 8710 に、もう 1 つの uid を許す | `test_the_converters_uids_are_kept_to_the_loopback` (規則の文が root と Caddy だけ) |
| M6 アプリのトークンの方針に `"admin": true` | `test_apply_config_writes_again_and_binds_the_apps_tokens_through_stdin` (方針の全体を比べる) |
| M7 管理トークンを `log` に出す | `test_the_admins_first_token_is_shown_once_and_kept_nowhere` (出力に 1 回だけ) |
| M8 表の確かめを外す | `test_a_guard_the_kernel_did_not_take_stops_the_install` |
| M9 ビルドの利用者から `--no-new-privs` を外す | `test_the_build_user_gains_nothing_and_keeps_no_environment` |
| M10 MCP の家を 0755・M15 変換の利用者に `/bin/bash` | `test_the_childrens_users_have_no_login_and_their_places_their_modes` |
| M11 `-/run/docker`・`-/var/lib/containerd` を外す | `test_the_chat_servers_unit_is_confined` (隠すものの全部を比べる) |
| M14 `set-router-token` に AI-Router のトークンを引数で渡す | `test_apply_config_writes_again_and_binds_the_apps_tokens_through_stdin` (2 回目の流しの呼び出しも、引数を全部見る) |
| M17 設定の env を 0644 で送る | 同上 (`lxc file push` の `--mode`) |
| N1 環境を忘れない・N10 秘密の名前だけ忘れない | `test_the_environment_is_not_read`・`test_an_ai_router_token_of_the_environment_is_never_bound` |
| N2 名前を 63 文字まで | `test_urls_ports_and_names_are_held_to_their_forms` |
| N3 一覧を空白で分けて読む | 初めは落ちなかった (23 文字までなら、空白で分けても読める)。空白を含む名前と列より長い名前を並べた試験を足して、`test_a_token_is_found_by_its_column_whatever_the_other_names` が落ちる |
| N4 `admin_ui_dir` を書き換えられる | `test_the_extra_text_may_not_move_what_the_setup_decides` |
| N5 読み直しを外す・N5b DEL を逃がさない | 同上 (`nan`)・`test_control_characters_are_written_escaped_and_read_back_the_same` |
| N6 bool を数と読む・N6b `concurrent` をどの数でも | `test_the_extra_text_may_not_move_what_the_setup_decides` |
| N7 `ReadWritePaths` に `/run`・N7b `ReadOnlyPaths=/run` を外す・N9 docker のユニットの後に起きない・N11 ハーネスが MCP の `/dev` を `/run` の直下に組む | `test_the_chat_servers_unit_is_confined` |
| N8 仲立ちの権限を、チャットサーバーの権限の中に | `test_the_sandbox_broker_is_the_templates_and_root_its_one_client` と、仲立ちの `the_units_say_what_the_broker_goes_by` (B3) |
| R1 同時 2 の席を外す | `no_more_children_run_at_once_than_the_places` |
| R2 `limit_address_space` を外す | `the_child_runs_under_its_address_space` |
| R3 子を `with_network` で起こす | `only_yt_dlp_keeps_the_network` |
| R4 `max_alloc` を外す | 初めは落ちなかった (復号した画像の量は `total_bytes()` の検めが先に止める。`max_alloc` が掛かるのは復号器の自分の一時の確保で、それだけを膨らませる画像は作れなかった)。`Limits` を作る所を関数に出し、値を見る試験 `the_decoders_are_held_to_the_sides_and_the_allocation` を足して落ちる。`total_bytes()` の検めを外す変異は `a_picture_past_what_the_decoder_may_allocate_is_too_large` が落ちる |
| R5 `turns/pictures.rs` に `pub use ::image as decoder;`・番人が道の根を見ない | `only_the_picture_child_decodes_a_picture`・`the_picture_guard_finds_what_it_looks_for` |
| R6 向きを直さない | `a_picture_turned_by_its_exif_is_copied_upright` |
| R7 写しを `std::fs::read` で読む (リンクをたどる) | `a_link_the_child_leaves_is_not_followed` |
| R8 子のファイルの大きさの上限を外す | `a_file_past_its_size_is_too_large_and_not_read` (上限の 3 か所を一緒に外したとき。頭の検めだけを外すと、読んだあとの検めが同じ答えを返すので落ちない: 違いは読む量だけ) |
| B1 仲立ちが dumpable のまま・B2 ログを始めた後で dumpable でなくする | `the_broker_is_not_dumpable_from_its_start` |

実機の変異: ユニットから `ReadOnlyPaths=/run` を外すと `/run` に書けた (上の 3 回目の表)。直す前の権限だけの dumpable なプロセスの root からは docker の socket に届いた (同)。


## 親が決めたこと・親に聞きたいこと

レビューのあとに親が決めたもの:

1. **チャットサーバーを root で動かす** (上の「設計」): そのまま。
2. **画像の写しの子を ai-chat に足す** (`ai_chat_image`、`image` の crate と、その依存 23 を `Cargo.lock` に。版は AI-Router の lock と同じ): そのまま。
3. **RS-5 (MCP のサーバーごとの uid とネットワーク)** は別の段 (「次の段へ」)。

まだ聞きたいもの:

4. **変換の子の cgroup の上限** (B1 の注記) は定数 (2048・8G) のままにした。ユニットの `MemoryMax` (既定 4G) が実際の上限になる。設定の欄にするなら base の `converter::prepare_cgroup` の変更。
5. **アプリのトークンの方針を、流し直しで当て直さない** (AI-Router と違う)。管理画面で変えた方針を、インストーラが戻さないため。後から `AI_ROUTER_URL` を足したときに接続 `router` が付かないことは、docs/setup.md に書いた。
6. **仲立ちのユニットに `CAP_AUDIT_WRITE` を足したこと** (「レビューで直したこと」の 3)。dumpable でなくするだけでは、仲立ちが起こす docker の client (exec で旗が戻る) の root から同じ道が残るので、権限の集合で塞いだ。K2 の雛形を変えるので、ここに挙げる。仲立ちが docker の client を起こすたびに子の側で dumpable を落とす形 (`pre_exec` は exec の前なので効かない) は取れなかった。
7. **画像の席の公平を V1 に送ったこと** (同 5)。トークンごとに 1 つにするなら、ハーネスの `ImageCopies` にトークンを渡す引数を足す。

## 次の段へ

- **RS-5 (MCP)、別の段**: MCP のサーバーごとの uid と `network = false`。今は、stdio の MCP のサーバーはどれも `ai-chat-mcp` の 1 つの uid で動き、束の uid でないので、ループバックの番の「外へ出さない」規則に掛からない: MCP の子は LAN と `169.254.169.254` に出られる。インストーラの側は、利用者 `ai-chat-mcp` と、その利用者がチャットサーバーの口と Caddy の PROXY の口に入れないことまで。ハーネスの `mcp.rs` (変換の子の uid の貸し出しを MCP の子に広げる) の変更になる。
- **I2 で見ること**:
  - 本物の AI-Router (`example-ai-router`) とつないだターン (`web_search` が AI-Router の検索を通る・`yt_dlp_info` を承認して実際のサイトから)・管理画面を本物のプロキシのうしろで (F6)。この段は、コンテナの中に立てた台本の AI-Router につないだ。`yt_dlp_info` は、道具が出ること・束の uid で yt-dlp が動くこと・束の uid が外へ出られないことまで見て、実際のサイトへの呼び出しはしていない。
  - Chromium 型の MCP のサーバーを `PrivateDevices` の下で動かす (自分の `/dev` は 13 個の node から組めた。ブラウザが要るものは見ていない)。
  - 既に `/etc/docker/daemon.json` がある機械での `runsc install` (この段は、何も無い機械だけ)。
  - 画像の爆弾を 2 つ同時に送ったときのユニットの OOM (単体では、番地 2 GiB の下で RSS 1,360 MiB まで。2 つ同時は計算だけ)。
  - 管理画面に入る道 (docs/setup.md の LXD の proxy デバイス) を実際に通す。
  - `docker.socket` を止めて起こし直した後に、チャットサーバーから新しい socket が見えること (文書に書いたとおりか) と、`systemctl restart ai-chat` で隠れること。起き直しの後に `/run/docker` が隠れていることは、この段で見た。
- **V1 で見ること**:
  - **root の乗っ取り = コンテナの root** (上の「前提」)。ユニットの覆い (`InaccessiblePaths`・`ReadOnlyPaths`) は、`CAP_SYS_ADMIN` を持つプロセスが自分の名前空間で外せる。「レビューで直したこと」の 3 も同じ前提の中の狭めで、仲立ちとその子のほかにも、チャットサーバーの権限の集合に収まる権限しか持たないプロセス (root でないユニットのプロセスを含む。チャットサーバーは `CAP_SETUID` を持つ) の `/proc/<pid>/root` は、核の検査を通りうる (`fs/proc` の `proc_pid_get_link` → `ptrace_may_access`。検査の決まりから読んだ。実機では試していない)。壁にするなら、チャットサーバーから `CAP_SYS_ADMIN`・`CAP_SETUID` を外せる形 (変換の子と MCP の子を起こす仲立ち) が要る。
  - `ProtectProc=invisible`・`ProcSubset=pid`: 変換の子は自分の PID の名前空間を持たず、`/proc` もそのままなので、ほかのプロセスの cmdline が見える (コードから読んだ。実機では試していない)。
  - 画像の席のトークンごとの公平 (上の 7)。
  - Caddy が `http://:PORT` で、コンテナの全部のアドレスで待ち受ける (AI-Router と同じ。届くのは LXD の proxy デバイスと lxdbr0 の側)。
  - 管理トークンを失う道: 最初の管理トークンを作ったあとに `ensure_app_tokens` が止まると、表示されないまま失う (AI-Router と同じ。コンテナの中で作り直せる: docs/setup.md の「トークン」)。
  - 変換の子の cgroup の上限 (上の 4)。

## 残したこと

- **データの置き場をホストに置く設定** (AI-Router の `AI_DATA_DIR`) は無い。`chat.db` は LXD の置き場にあり、`RECREATE_CONTAINER = true` で消える (docs/setup.md に書いた)。
- 管理画面のビルドで vite が `<script src="/ui/theme-init.js"> … can't be bundled without type="module"` と警告する (`apps/chat-admin/index.html`。AI-Router の管理画面と同じ。ビルドは通り、配られる)。範囲の外。
- `lxc restart` の後に `console-getty` が failed に戻る (上の 3 回目。AI-Router と同じ)。範囲の外。
- 方針の I1 の行の ✅ は、親が AI-Router の側で付ける (この段の子は AI-Router のリポジトリに触れていない)。
