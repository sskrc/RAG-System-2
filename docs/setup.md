# セットアップ

[async-setup.sh](../async-setup.sh) は、Ubuntu ホスト上の LXD コンテナにスタック全体を組み立てるセットアップスクリプトです。中身は `setup/` のファイルに分けてあります。

| 置き場所 | 中身 |
| --- | --- |
| `setup/lib/` | ホストとコンテナの両方が使う部品 (ログと計時・AI サービスの一覧・並列のジョブ) |
| `setup/host/` | ホストの手順 (設定の表・設定の読み込み・秘密・LXD・送るもの・dev・完了の表示) |
| `setup/container/` | コンテナのインストーラ。`setup/bundle-container.sh` が `setup/lib/` と合わせて 1 つのファイルにし、ホストが木より先に送る。dev も同じインストーラで、違うのは木の出どころとビルドする利用者だけ (下の 6) |
| `setup/constants.json` | セットアップとバックエンドが両方持つ値 (変換器の利用者とソケット、MCP の利用者、補助のサービスのポート、Caddy の口)。シェルはここから変数を作り、コンテナのインストーラには値を書き込む。バックエンドは `common::setup_constants` で読む |
2 回目以降の実行では、既存のコンテナと、初回に生成した秘密をそのまま使います (コンテナを作り直すのは `RECREATE_CONTAINER` を付けたときだけ)。
多くのフェーズは並列の非同期ジョブとして実行され、進捗は tmux のログダッシュボードで見られます。

## 使い方

```bash
# 開発モード — 設定ファイルは rag-dev.toml
./async-setup.sh --dev

# 本番モード — 設定ファイルは rag-deploy.toml
./async-setup.sh

# 設定ファイルを明示指定 (TOML)
./async-setup.sh --dev my-config.toml

# 全設定の一覧と説明を表示
./async-setup.sh settings

# 設定を書き換えたあと、設定だけを当て直す (入れ直さない。変わったファイルを読むものだけ再起動)
./async-setup.sh apply-config            # dev は ./async-setup.sh apply-config --dev

# コンテナに書く設定ファイルを、LXD を使わずにディレクトリへ書き出す (中身の確認に)
./async-setup.sh render /tmp/rag-render  # dev は ./async-setup.sh render /tmp/rag-render --dev

# コメント付き TOML リファレンスを出力 (docs/settings-reference.toml と同内容)
./async-setup.sh settings --toml
```

`apply-config` は、入れたコンテナに設定だけを当て直します。コンテナのインストーラを `--phase config` で動かし、設定から作るファイル (各サービスの env ファイル・Caddyfile・systemd のユニット・compose・SSSD と Samba の設定・ループバックの守りの表など) を書き直して、中身が変わったファイルを読むものだけを再起動 (Caddy は再読み込み、compose は `up -d`) します。中身が同じファイルは置き換えません。途中で止まった回 (書き出しや再起動の失敗) が書いたファイルは「処理中」として残り (`/var/lib/rag-system/apply-config.pending`)、次の `apply-config` がその読み手も再起動します。木 (ソース) も native-stack も送りません。何を入れるか (`INSTALL_*`・`RAG_NODE_ROLE`・dev かどうか・`AI_ROUTER_PUBLIC`) が前の設定と違うときは、入れ直しが要るので止まります。`render` は同じファイルを、LXD を使わずにホストのディレクトリへ書き出します。利用者の uid・Docker のネットワーク・まだ無い秘密は仮の値になります (試験も、この出力を読んで生成物の性質を確かめます)。

リポジトリ直下の設定ファイル (`*.toml`・`*.env` と、その `.bak` などの写し) は、名前を問わず鍵やトークンを持つものとして扱います。`.gitignore` で無視し、`git-update.sh` は追加を断り、コンテナへ送るペイロードにも入れません。追跡するのは `*.example` だけです (security-review-2026-10-07.md SC-78)。

## 対応する環境

どの部品がどの機械で動くかの表です。値を固定している場所は、右の列のとおり部品ごとにあります (版とハッシュは下の「固定した版とハッシュの更新」)。

| 部品 | x86_64 | aarch64 | 決めているところ |
| --- | --- | --- | --- |
| コンテナ | Ubuntu (`LXD_IMAGE` は `ubuntu:X.Y`)。apt のリポジトリが Ubuntu 向けで、systemd 257 以上が要る (`rag-convert@` の `PrivatePIDs=`)。確かめたのは 26.04 | 同じ | `setup/host/40-lxd.sh`・`setup/container/95-units.sh` |
| AI ワーカー・yt-dlp の Python | プロジェクトの `requires-python` (3.14) を、版を固定した uv が入れる。ディストリビューションの python3 には依らない | 同じ | `apps/ai-worker/pyproject.toml`・`deploy/yt-dlp/pyproject.toml`・`setup/container/10-packages.sh` (`UV_SHA256`) |
| AI ワーカーの torch・onnxruntime | `cuda`・`cu126`・`cpu` | `cuda`・`cpu` (`cu126` は x86_64 だけ) | `apps/ai-worker/pyproject.toml` の extra |
| llama.cpp・whisper.cpp | CPU・CUDA・ROCm・OpenVINO・Vulkan | CPU・Vulkan | `native-stack.manifest.json` |
| Ollama | amd64 (AMD の GPU があれば ROCm の runner も) | arm64 | `PINNED_OLLAMA_SHA256` |
| 高解像度化 (Real-ESRGAN) | 入る | 入らない (リリースに版が無い)。高解像度化は出ない | `REALESRGAN_MACHINES` |
| rustup | 入る | 入る | `RUSTUP_INIT_SHA256` |
| run_code の像 | `python:3.13-slim` (像の索引のダイジェスト) | 同じ | `deploy/code-sandbox/` |

## セットアップの流れ

### ホスト側

1. 設定ファイルの検証と、シークレットの自動生成・永続化 (Authentik 認証情報、内部 API トークン、WOPI シークレット、Qdrant API キーなど)
2. LXD コンテナの起動または再利用 (`RECREATE_CONTAINER` で再作成)
3. GPU パススルー — `lxc query /1.0/resources` で GPU を検出し、NVIDIA / AMD / Intel の CDI デバイスを自動設定 (`ENABLE_GPU=auto`)
4. データディレクトリのマウントと、アプリ・Authentik ポートの LXD proxy デバイス設定
5. コンテナへの転送とコンテナ内セットアップの実行。木 (ソース) は git が追跡するファイルだけを送り、native-stack (ノードに要る束だけ) と web-assets の束は、コンテナのキャッシュに無いものだけを送ります ([native-stack-distribution.md](native-stack-distribution.md))
6. (開発モード) ホストのソースをマウントし、インストーラの dev の段が本番と同じビルド (バックエンド・AI ワーカーの venv・pnpm) を、ビルド用の利用者 `rag-dev-build` で `/var/lib/rag-system/dev/` に作ってから、サービスを起動。付けた木はコンテナの uid 1000 が書けるので、木の中のものを root では動かさない

### コンテナ内

1. bootstrap — 基本パッケージ、yt-dlp (専用 venv。Python は uv が入れ、版とハッシュを固定)、タイムゾーン、Docker、データディレクトリ、秘密の写し、サポートサービスの compose ファイル (CUDA は llama.cpp / whisper.cpp のプレビルドに同梱のランタイムを使うので、apt では入れない)
2. workers — 並列のジョブ (サポートサービス起動、Authentik 設定、SSSD 設定、バックエンドのビルド、フロントエンドビルド、AI サービスの venv、Real-ESRGAN、Ollama。モデルは使うときに取得) の後に、env ファイル生成、Caddyfile、Samba、systemd ユニット登録

### ホストのデータディレクトリ (RAG_DATA_DIR)

`RAG_DATA_DIR` を書くと、ホストのそのディレクトリをコンテナの `RAG_CONTAINER_DATA_DIR` にマウントします。中には全利用者のファイル・metadata.db・Qdrant のデータが入るので、ホストのほかの利用者から読めないようにします。

- 上のディレクトリ (親から `/` まで。シンボリックリンクの先も) に、root と実行者以外が書けると、セットアップが止まります。書ける人は、データディレクトリを別の名前に移し、自分のディレクトリと差し替えられるためです。`sudo chmod go-w <ディレクトリ>` などで絞ってから再実行します
- ディレクトリ自体は、コンテナの root の持ち物で 0700 にします。中を通れる (一覧はできない) のは、ACL で名指しした ollama (モデルを置く) だけです。ホストの `getfacl` では、コンテナの中と同じ番号の uid として `user:<uid>:--x` と出ます。rag-ai と rag-index のサービスはここを通りません ([サービスの利用者と env ファイル](#サービスの利用者と-env-ファイル))
- 実行者もホストから直接は中を読めません。中を見るときは `lxc exec <コンテナ名> -- ...` を使います
- `shift=true` のマウントが使えない構成では、コンテナの root (ホストでは uid 1000000 など) がディレクトリを自分の物にできません。セットアップが止まり、`sudo chown` の行を出します
- POSIX ACL の無いファイルシステム (`acltype=off` の ZFS など) では、0711 にして警告を出します。このときホストの利用者は、名前を知っているパス (`files/`・`metadata/` など) を開けます

### HTTPS で公開する

既定の `APP_PUBLIC_URL` は平文の http です。このとき、ログインのセッションの Cookie には Secure が付きません (`FS_COOKIE_SECURE` の既定は URL のスキームに従う)。危険は 2 つあります。

- Cookie が暗号化されずに流れ、経路の途中で読めます
- Cookie はポートで分けられないので、ブラウザーは同じホストの別のポートにも送ります。そのホストにログインできる人が空いたポートで待ち受ければ、利用者のセッションを受け取り、そのまま使えます

セットアップは、http のときに完了の表示でこの危険を出します。
コンテナの中の Caddy は平文の HTTP だけを話すので、TLS は前に置いたプロキシで終端します。

1. TLS を終端するプロキシをホストの前に置きます。中継先は、アプリが `PUBLIC_BIND_ADDRESS:APP_SERVICE_PORT`、Authentik が `PUBLIC_BIND_ADDRESS:AUTHENTIK_SERVICE_PORT` です。Tailscale なら、たとえば次のようにします

   ```bash
   tailscale serve --bg --https=443 http://<PUBLIC_BIND_ADDRESS>:28080
   tailscale serve --bg --https=8443 http://<PUBLIC_BIND_ADDRESS>:29000
   ```

2. `APP_PUBLIC_URL` と `AUTHENTIK_PUBLIC_URL` を、そのプロキシの `https://` の URL にします
3. セットアップを流し直します。Cookie に Secure が付き、Caddy は HSTS のヘッダを送ります

## Docker サポートサービス

Compose プロジェクト `ragstack` (コンテナ内 `/etc/rag-system/support-services/docker-compose.yml`、セットアップ時に生成。秘密を持つので root だけが読める) として起動します。すべてループバックにのみバインドされます。ポート (ホストの側) と Authentik のアプリケーションの slug は [setup/constants.json](../setup/constants.json) の 1 か所にあり、compose・Caddy・ループバックの守り・設定の既定値 (`QDRANT_URL`・`FS_COLLABORA_UPSTREAM_URL`)・Authentik の設定・バックエンドがそこから読みます。

| サービス | ポート | 役割 |
| --- | --- | --- |
| qdrant | 127.0.0.1:6333 | RAG のベクトルデータベース |
| searxng-core (+valkey) | — | AI チャットの Web 検索 (MCP ツール `web_search`) |
| collabora | 127.0.0.1:9980 | Office 文書のブラウザ編集 (WOPI) |
| authentik-server / worker / postgresql | 9000 / 9443 | 認証 (OIDC + LDAP) |

## systemd サービス

| ユニット | 内容 |
| --- | --- |
| rag-llama-embedding.service | llama.cpp 埋め込みサーバー (BGE-M3、既定ポート 6900)。`llama-native-launcher` が GPU に合うプレビルドの `llama-server` を選んで起動する。`/v1/models` で readiness 判定 |
| rag-backend.service | Rust バックエンド (`fs` バイナリ)。FUSE のマウント/アンマウントも担当 |
| rag-index-worker.service | RAG インデックスワーカー |
| rag-yomitoku.service / rag-face.service / rag-clip.service / rag-kokoro.service / rag-separator.service | Python の AI サービス (venv + FastAPI。同じ ai-worker を `AI_WORKER_MODE` で切り替える。ポートは [deploy/ai-services.json](../deploy/ai-services.json))。`INSTALL_AI_YOMITOKU` / `INSTALL_AI_FACE` / `INSTALL_AI_CLIP` / `INSTALL_AI_KOKORO` / `INSTALL_AI_SEPARATOR` (既定は `INSTALL_AI_WORKER` の値、true) で個別に有効化。rag-kokoro は読み上げ (Kokoro TTS) で、重み・声・UniDic を `apps/ai-worker/models.json` の sha256 を確かめて `fetch_models.py` が取る (約 1.1GB、`AI_MODEL_DIR`)。サービスは取りに行かない。rag-separator は音源の分離 (UVR-MDX-NET) で、重みは上流から取る (リリースの束には入れない) |
| rag-ai-router.service | AI-Router (`ai_router`。[ai-router.md](ai-router.md))。`INSTALL_AI_ROUTER` (既定 true、AI ノードでは常に true)。root で動き (変換用の子と MCP サーバーを、バックエンドと同じに root から各自の利用者にして起こす)、コンテナの 127.0.0.1:`AI_ROUTER_LISTEN_PORT` (既定 8700) で待つ。設定は `/etc/rag-system/ai-router.toml`、環境は `/etc/rag-system/ai-router.env`、データは `AI_ROUTER_DATA_DIR` (既定 `/var/lib/ai-router`、root の 0700)。**変換用の子と MCP サーバーには、このデータと、同じ機械の RAG-System のデータ・FUSE のマウントの親・保管場所の親 (`ai-router.toml` の `hide_paths`。セットアップが `AI のサービスから隠す場所` と同じ一覧から書く) を見せない** (見える範囲は RAG-System の変換用の子と同じ。あとから管理者が別の場所に足した保管場所は、次の `apply-config` で隠れる)。変換用の uid は、loopback の外へ何も送れない (`rag_loopback_guard` の `meta skuid 3000000-3004095 oifname != lo drop`): yt-dlp は中継 (`--proxy`) を通る道しか持たない。MCP サーバーは、サーバーごとに PID の空間と `/proc` を分ける (別のサーバーのプロセスと環境は見えない。uid とネットワークは共有で、サーバーごとの uid の分離は行っていない)。ユニットは `NoNewPrivileges`・`ProtectSystem=strict`・`ProtectHome`・`PrivateTmp`・`ProtectKernel*`・`CapabilityBoundingSet` (子の起動に要る 7 つ)・`SystemCallFilter` などで封じ込める (`PrivateDevices` は GPU のため、`ProtectControlGroups` は子の cgroup のために付けない)。`rag-whisper.service` より後に起動する |
| rag-whisper.service | 文字起こしのサービス (`whisper_service` バイナリ。whisper-server を子プロセスとして管理)。`INSTALL_AI_WHISPER` で有効化 |
| rag-frontend-dev.service | Vite 開発サーバー (開発モードのみ。本番は Caddy が `dist/` を静的配信) |
| caddy | リバースプロキシ。内部 API への外部アクセスを遮断。`AI_ROUTER_PUBLIC` 時は AI-Router を 1 ポート (`AI_ROUTER_PORT`) で外に開く (鍵は持たず、中継するだけ)。管理 API は TCP (localhost:2019) ではなく、caddy の利用者だけが入れる `/run/caddy/admin.sock` で待ち受ける (drop-in の `RuntimeDirectory`)。`systemctl reload caddy` はこのソケットを使う。Caddyfile は root:caddy の 0640 |
| ollama.service | (`INSTALL_OLLAMA`、既定 true) チャット・ビジョンモデル。版と sha256 を固定したリリースの tarball を `/usr/local` に展開し、ユニット (Ollama のインストーラと同じ内容) と、待ち受けアドレスなどの drop-in を書く |
| sssd / smbd | sssd は Authentik の LDAP を NSS に見せる。smbd は `FS_SMB_ENABLED=true` のときだけ有効 |

AI ノード (`RAG_NODE_ROLE = "ai"`) では rag-backend・rag-index-worker・sssd・smbd・Docker は使わず、rag-ai-router・rag-llama-embedding (AI-Router が埋め込みとして出す)・AI サービスのユニット・ollama と、AI-Router を開く caddy だけを置きます。

### サービスの利用者と env ファイル

利用者が置いたファイルを解析するサービスは、root ではなく専用の利用者で動きます。
各ユニットは `/etc/rag-system/` の自分の env ファイルだけを読みます (どれも root の 0600)。

| ユニット | 利用者 | env ファイル | 持つ鍵 |
| --- | --- | --- | --- |
| rag-backend | root | backend.env | すべて (`FS_COOKIE_KEY`・`FS_WOPI_TOKEN_SECRET`・`FS_SHARE_COOKIE_SECRET`・OIDC のクライアントの秘密など) |
| rag-index-worker | rag-index | index-worker.env | `FS_INTERNAL_API_TOKEN` (全権)・`QDRANT_API_KEY`・`OPENAI_API_KEY`・`ANTHROPIC_API_KEY`・`LLAMA_CPP_EMBEDDING_SERVER_API_KEY`。エンドポイント表の行の鍵は、バックエンドの設定から読む (env には無い) |
| rag-whisper | rag-ai | whisper.env | なし |
| rag-yomitoku / rag-face / rag-clip / rag-kokoro / rag-separator | rag-ai | ai-worker.env | なし |
| rag-llama-embedding | rag-ai | embedding.env | 自分の API キー (`LLAMA_CPP_EMBEDDING_SERVER_API_KEY` を `LLAMA_API_KEY` として) |

- env ファイルに書く設定は、`settings_table` の書き込み先の文字 (b / a / i / w / l) で決まります。そのプロセスが読む設定にだけ付けます。`scripts/check-settings-registry.sh` が、各プロセスの読む名前と突き合わせます
- 索引ワーカーだけ利用者を分けるのは、全権のトークンを持つからです。同じ利用者のプロセスどうしは、互いの環境変数を `/proc/<pid>/environ` から読めます
- 索引ワーカーが細工できるファイルに対して起動する子 (pdftotext・soffice・ffmpeg・whisper.cpp) は、空の環境に PATH・HOME・ロケールと GPU のランタイムの変数だけを入れて起動します。子は索引ワーカーと同じ rag-index で動くので、索引ワーカーは起動の最初に自分を dump 不可にし、子から `/proc/<pid>/environ` を読めなくします
- rag-ai と rag-index のユニットは、systemd の名前空間の中で動きます。`ProtectSystem=strict` で、書けるのは HOME (`/var/lib/rag-ai`・`/var/lib/rag-index`) と、ユニットに書いた場所だけです。データディレクトリは空の読み取り専用の tmpfs に見え、作業場所 (`tmp/index`・`tmp/whisper`) と whisper.cpp のログ (`logs/native`、索引ワーカーは `logs/native-index`) だけが結び付けられます。ストレージ・metadata.db・設定 DB・Qdrant のデータは見えません
- 同じユニット (rag-index・rag-ai の 3 つのサービス・rag-whisper・rag-llama-embedding) と変換の仲介の実行 (`rag-convert@`) は、`SystemCallFilter=@system-service`・`SystemCallErrorNumber=EPERM` (断った呼び出しは、プロセスを殺さずにエラーにする) と、`SystemCallArchitectures=native` で動きます。マウント・ptrace・bpf・perf・カーネルモジュール・再起動の呼び出しはありません。AI のユニットには `RestrictNamespaces=yes` も付き、新しい名前空間を作れません (security-review-2026-10-10.md SD-61。rag-system-dev の GPU で CLIP・顔・OCR・whisper.cpp・埋め込みのサーバー、変換の仲介の ffmpeg・pdftotext・soffice が動くことを確かめました)
- 変換の仲介のソケット (`/run/rag-convert.sock`) は、グループ `rag-convert-clients` (rag-index と rag-ai だけ) の 0660 です。1 人が使える接続は 24 本までで、要求は 5 秒で読み終えなければ切られます。`rag-convert@` の実行どうしは `PrivatePIDs=yes` (systemd 257 以上) で互いのプロセスが見えず、実行はそれを自分で確かめます。セットアップは、systemd の版が 257 より前なら止まります (security-review-2026-10-10.md SD-16・SD-62)
- FUSE のマウントの親 (既定は `/mnt`) も、これらのユニット (Ollama と `rag-convert@` も含む) には空に見えます。`FS_BACKENDS` と `FS_SYSTEM_CONFIG_DB` がデータディレクトリの外に置いたストレージは、それを入れたディレクトリごと空の tmpfs で隠します (`/mnt`・`/media`・`/srv`・`/data`・`/storage`・`/home` の下で、ユニットが使うものを含まない・その中にもない、実在するディレクトリに限ります。あとで同じディレクトリに足したストレージも隠れます)。ほかの置き場とデータベースのファイルは名前で隠します。隠す行は各ユニットの drop-in (`/etc/systemd/system/<ユニット>.service.d/storage-hide.conf`) に書きます。管理画面でストレージを足して保存したとき (とバックエンドの起動のとき) は、バックエンドがセットアップの入れた `/usr/local/lib/rag-system/apply-storage-hide` を動かして drop-in を書き直し、変わったユニットを起動し直します (systemd は drop-in をユニットの起動のときに読みます。実行中の AI のサービスや Ollama は、ここで一度止まります)。`rag-convert@` は実行のたびに起動するので、起動し直しは要りません (security-review-2026-10-10.md SD-54)
- コンテナの中のデータディレクトリは、`files/`・`metadata/`・`system/`・`qdrant/`・`search/`・`identity/`・`tmp/`・`logs/` を root の 0700 にします。前のセットアップが 0755 で作ったものも直します
- rag-backend は `UMask=0077` で動き、作るファイルは root だけが読める 0600 (ディレクトリは 0700) になります。データディレクトリの外 (`/tmp` の写真のプレビューの予備の置き場など) も同じです。ほかの利用者が読むものだけは、バックエンドが明示的に開きます: run_code のコードと入力 (サンドボックスの uid 65534 が読む。実行ごとの tmpfs の中で 0644) と、FUSE のマウントポイントとその途中に作るディレクトリ (Samba とホストの利用者が通る。0755)
- rag-backend がアップロードされたファイルに対して起動する変換器 (ffmpeg・ffprobe・ImageMagick・exiftool・heif-thumbnailer・JxrDecApp・rsvg-convert・realesrgan-ncnn-vulkan・yt-dlp) は、root ではなく利用者 rag-convert (ログインできず、ホームも無い) で動きます。環境は空にし、`PATH`・ロケール・GPU のランタイムの変数だけを入れます。ファイルはバックエンドが開いた記述子で渡すので、変換器はデータディレクトリを開けません。パスしか受け取らない道具 (heif-thumbnailer・JxrDecApp・realesrgan) には、変換器ごとの作業場所 (`/var/lib/rag-convert/<id>`、rag-convert の 0700。`HOME` と `TMPDIR` もここ) に写しを置き、作ったものはそこから読み戻します (リンクは辿らない)。作業場所は終わると消えます。変換器はそれぞれ自分のマウント名前空間で動き、FUSE のマウントの親 (`FS_MOUNT_POINT` の親。隠せない置き場なら、マウントポイントそのもの)・データディレクトリ・管理画面で足した fs バックエンドの置き場と、設定の DB は、空の読み取り専用 tmpfs で覆われて見えません。`/tmp`・`/var/tmp`・`/dev/shm` は、その変換器の作業場所に差し替わります (ホストの `/tmp` には何も残らず、作業場所が消えるとき一緒に消えます)。ユーザー名前空間を作る呼び出し (`unshare` と、`CLONE_NEWUSER` 付きの `clone`) と、`setns`・io_uring・bpf・perf_event_open・userfaultfd・鍵リングの呼び出し・マウント系の呼び出しは、seccomp で断ります (`EPERM`。`clone3` は `ENOSYS` を返し、libc が `clone` に戻ります)。変換器は、ファイルを読んで、ファイルを書くだけだからです。GPU は、デバイスが 0666 でない構成のために、rag-convert を video と render のグループに入れます。セットアップの前のバックエンド (rag-convert がまだ無い) は、変換器を root で動かさずに断ります。サムネイル・プレビュー・変換・メタデータの読み取りは、利用者ができるまで失敗します

## 認証の自動設定

- Authentik — API 経由で OIDC アプリケーション、LDAP プロバイダ/アウトポスト、管理者・ユーザーグループを自動作成します (`setup/container/30-support-services.sh` の `configure_authentik`)
- SSSD — Authentik の LDAP アウトポストを参照する NSS 専用ドメインを設定し、Authentik ユーザーを POSIX ユーザー (uid/gid 10000〜) にマッピングします。アプリの利用者の範囲は、uid の開始値 (`AUTHENTIK_LDAP_UID_START`) から 100 万までです。その中でも、systemd の動的な利用者の範囲 (61184〜65519) の uid は、利用者として扱いません。Authentik の uid は開始値に利用者の番号を足すので、利用者の番号が 5 万 1184〜5 万 5519 の人 (既定の開始値のとき) は、ログインできません。5 万人を超えるまでは当たりません。変換器の uid (3000000〜) は範囲の上にあり、ACL の `*` の対象になりません (security-review-2026-10-10.md SD-15)。`/etc/sssd/sssd.conf` はセットアップのたびに `setup/container/50-identity.sh` の `configure_sssd` が書き直します
- LDAP への接続 — SSSD と、WebDAV の Basic 認証を検証する backend は、どちらも `SSSD_LDAP_URI` (既定 `ldap://127.0.0.1:389`、同じコンテナのアウトポスト) へ接続します。ループバックの外を指すときは `ldaps://` にします。平文の `ldap://` ではパスワードが平文で流れるので、セットアップが止めます。`ldaps://` の証明書はどちらも検証します (SSSD は `ldap_tls_reqcert = demand`、backend は OS の信頼ストア)。自己署名の証明書なら、その CA をコンテナの信頼ストア (`update-ca-certificates`) に入れます

## 設定ファイル (rag-dev.toml / rag-deploy.toml)

設定は TOML で書きます。書くのは変えたい値だけで、書かなかった項目は既定値で動きます。ただし `PUBLIC_BIND_ADDRESS` (LXD の proxy がホストで待ち受けるアドレス) には既定値が無く、書かないとセットアップが止まります。公開の URL (`APP_PUBLIC_URL`・`AUTHENTIK_PUBLIC_URL`) の既定は、このアドレスとポートから作ります。テンプレートは [rag-deploy.toml.example](../rag-deploy.toml.example)。dev の設定 (`rag-dev.toml`) が無ければ、`rag-deploy.toml` を写して作ります。待ち受けのアドレスも `rag-deploy.toml` のものを使い、そこにも無ければ止まります。

- キー名がそのまま設定名です。セクション (`[deploy]` 等) は整理用で、どのセクションに書いても同じです
- 知らないキーはエラーになり、近い名前を候補として出します (打ち間違いの検出)
- `[env]` セクションだけは特別で、設定表に無い環境変数を自由に伝搬できます (例: `RAG_NATIVE_BACKEND = "vulkan"`)。どのサービスの env ファイルにも書くので、鍵は入れないでください
- 秘密 (パスワード・トークン・鍵) は初回の実行で自動生成し、`<設定ファイル名>.secrets.env` に分けて保存します
- 秘密の写しはコンテナのデータディレクトリ (`system/setup-secrets.env`、0600) にも置き、ホストのファイルが無くなったときは次のセットアップがそこから読み戻します。ただし Authentik のデータベースはこの値で作られているので、**ホストの `.secrets.env` も保管してください**

全設定の定義は [setup/host/10-settings.sh](../setup/host/10-settings.sh) の `settings_table` に一元化されており (名前・書き込み先・デフォルト・説明)、`./async-setup.sh settings` で一覧できます。コミット済みのリファレンスは [docs/settings-reference.toml](settings-reference.toml)。

約 290 のキーがあり、大きく次のカテゴリに分かれます。

| カテゴリ | 主なキー |
| --- | --- |
| LXD / ホスト | `LXD_CONTAINER_NAME` `LXD_IMAGE` `PUBLIC_BIND_ADDRESS` `RAG_DATA_DIR` `APP_PUBLIC_URL` `ENABLE_GPU` 各サービスポート |
| Docker イメージ | `AUTHENTIK_*` `QDRANT_IMAGE` `COLLABORA_IMAGE` `SEARXNG_VERSION` など |
| シークレット (自動生成) | Authentik 初期認証情報、OIDC クライアント、LDAP bind、`FS_INTERNAL_API_TOKEN` `FS_WOPI_TOKEN_SECRET` `QDRANT_API_KEY`、埋め込みサーバーの鍵 `LLAMA_CPP_EMBEDDING_SERVER_API_KEY` など。AI-Router のトークンは AI-Router が作り (ハッシュしか持たない)、ここには無い |
| バックエンド (`FS_*`) | API ポート、マウントポイント、認証の有効/無効、機能フラグ (OCR・サムネイル・写真・共有・公開・変換・高解像度化) |
| 写真 / AI | `PHOTO_FACE_DETECTION_ENABLED` `PHOTO_AI_DEVICE_POLICY` `AI_OCR_DEVICE` `AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS` (動画フレーム取得間隔、既定60秒) `AI_INDEX_*` など (外部 MCP は AI-Router の `[harness]`) |
| ネイティブスタック | `WHISPER_CPP_*` `LLAMA_CPP_*` `AI_EMBEDDING_NATIVE_*` (モデル、GPU レイヤー数、サーバーポートなど) |
| Ollama (任意) | `OLLAMA_VERSION` `OLLAMA_HOST` など。接続先と使うモデルは AI-Router の表の行 (管理画面か `ai_router endpoints import`) に書く |

## AI-Router (AI の機能の窓口と AI 専用ノード)

AI の機能 (LLM と AI サービスの振り分け・GPU の割り振り・互換 API・ターン API・チャットのハーネス・埋め込み・管理画面) は、RAG-System とは別のサーバー **AI-Router** が持ちます ([ai-router.md](ai-router.md))。セットアップは AI-Router を 2 つの形で入れます。

- **RAG-System と同じ機械** (既定。`INSTALL_AI_ROUTER = true`): AI-Router はコンテナの 127.0.0.1 だけで待ち、外には開きません。RAG-System の側の設定は `AI_ROUTER_URL` (書かなければ `http://127.0.0.1:8700`) と `AI_ROUTER_TOKEN` です。**RAG-System は、このトークンで使えるものを AI-Router に尋ね (`GET /v1/capabilities`)、AI の機能をその答えのとおりに出します** (使える機能は設定画面の AI の節に出ます)。AI-Router に届かない間は、ファイルの機能はそのままで AI の機能だけが止まります。URL かトークンが無ければ AI の機能は出ません。AI サービスを呼ぶ所は、段 C2〜C4 まで今までどおり直に呼びます。セットアップが `rag-system` のトークンを作り、コンテナの `/etc/rag-system/ai-router-tokens/rag-system` (root の 0600) に置き、`AI_ROUTER_TOKEN` を書かなければ、その中身を `backend.env` に書いてバックエンドを起こし直します (最初の入れ方では、トークンはユニットが動いてから作るので、作ったあとに設定を当て直します)
- **AI-Router のノード** (`RAG_NODE_ROLE = "ai"`): GPU を持つ別の機械に、AI-Router と選んだ AI サービス (Ollama / OCR / 顔認識 / CLIP / Whisper / 読み上げ / 音源の分離) と埋め込みサーバーだけを置き、AI-Router の 1 ポート (`AI_ROUTER_PORT`、既定 28090) だけを外に開きます。1 つのノードを、複数の RAG-System やほかのアプリから使えます。同じ [async-setup.sh](../async-setup.sh) を使い、LXD コンテナの作成・GPU パススルー・torch/ONNX の GPU 判定・native-stack の CUDA/Vulkan フォールバックは通常のノードと同じです。バックエンド・フロントエンド・Authentik・Docker・SMB は入りません
  RAG-System から別の機械の AI-Router を使うとき、`AI_ROUTER_URL` に**平文の `http://` を書くと、設定の検査が断ります** (トークンと、利用者が AI に送る内容が暗号化されずに流れるため。同じ機械の `127.0.0.1` は除く)。`https://` を書くか、TLS の無い閉じた LAN を信頼するときだけ `AI_ROUTER_ALLOW_PLAINTEXT = true` で許します。

以前の「AI ゲートウェイ」(Caddy が `/ollama/*` などを鍵つきで中継していたもの。設定の名前は「ゲートウェイ」と「API キー」を含む 3 つ) は、AI-Router に置き換えました。**後方互換はありません**: 古い設定の名前は「未知の設定」で止まります。呼び出し元ごとの鍵は、AI-Router のアクセストークン (トークンごとに使えるモデル・サービス・ツールを方針で決める) になりました。

AI-Router を開くとき、Caddy は 1 つの site で AI-Router (コンテナの 127.0.0.1:`AI_ROUTER_LISTEN_PORT`) へ中継するだけで、鍵は持ちません。トークンの検査は AI-Router がすべての道で行います (`GET /healthz` と、画面のファイル `/ui/` を除く)。ストリームを溜めず (`flush_interval -1`、圧縮しない)、モデルを載せる間や長いジョブの応答を 30 分まで待ちます。AI サービス (ai-worker のモード・Whisper・Ollama・埋め込みサーバー) は、これまでどおりループバックだけで待ち、鍵を見ません。呼び手は AI-Router の API だけを使い、AI サービスの口へは Caddy も来ません。
AI サービスは、要求の本文で受け取った画像・音声・文だけを読みます。呼び出し元のファイルを直接読むことはありません。
ノードの中では、ループバックで鍵なしに待つ口へ繋げる利用者を nftables で絞ります。変換器や AI のサービスのパーサが乗っ取られても、ほかのサービスを足がかりにされないようにするためです (security-review-2026-10-07.md SC-24、security-review-2026-10-10.md SD-17・SD-47・SD-89・SD-90・SD-91)。`rag-loopback-guard.service` が `/etc/rag-system/loopback-guard/` の表を読み込みます。

| 口 | 繋げる利用者 |
| --- | --- |
| Ollama (API のポートと、モデルごとの runner のポートの全部) | root (AI-Router・バックエンド)・ollama。API のポートを待ち受けられるのは ollama.service だけ (`owner-ollama.nft`。runner のポートは起動ごとに変わるので、この表の外) |
| ai-worker のモードと Whisper サービスのポート (`deploy/ai-services.json` の 8601〜8606) | root (AI-Router)。サービス自身の rag-ai・rag-index は繋げない。Caddy も繋げない |
| 埋め込みサーバー (6900) | 待ち受けられるのは持ち主のユニットだけ (`owner-embedding.nft`)。繋げる利用者は絞らず、サーバー自身が鍵 (`LLAMA_API_KEY`) を求める |
| whisper-server (起動ごとのポート。Whisper サービス自身のポートは除く) | root・rag-ai |
| AI-Router の口 (`AI_ROUTER_LISTEN_PORT`、既定 8700) | root・caddy・rag-index。待ち受けられるのは rag-ai-router.service だけ (`owner-router.nft`)。AI サービス・変換用の子・MCP サーバー・Ollama・yt-dlp は繋げない |
| Authentik の 9000・9443 (ブリッジ上のアドレスも) | root (docker-proxy)・caddy |
| Caddy の LXD proxy 用の口 (18401〜18403) | root |
| Caddy のアプリの口 (`APP_SERVICE_PORT` と 18401)。無認証になれる構成だけ | ループバックと Docker のブリッジ。LXD のブリッジ側 (eth0) からは繋げない |
| バックエンドの口 (`FS_API_PORT`、既定 3000)。無認証になれる構成だけ | root・caddy・rag-index。AI サービス (rag-ai)・Ollama・MCP サーバー・dev のビルドと Vite は繋げない |
| Caddy のアプリの口 (`APP_SERVICE_PORT`)。無認証になれる構成だけ | root (LXD の proxy・バックエンドの Office への呼び出し)。Docker のブリッジからの Collabora の戻りは、この規則の外 |

Ollama と whisper-server のポートは起動のたびに変わるので、サービスの cgroup で見ます (`socket cgroupv2`、Linux 5.13 以降)。cgroup は再起動のたびに作り直されるので、ollama.service と rag-whisper.service は起動の前に自分の表を読み直します (`ExecStartPre`)。表を読み込めなかったときは、サービスを黙って開けたままにせず、セットアップを止めます。利用者の uid はセットアップのときに書くので、利用者を足したらセットアップを流し直してください。

Caddy の公開のポート (`APP_SERVICE_PORT`・`AUTHENTIK_SERVICE_PORT`・`AI_ROUTER_PORT`) は、PROXY ヘッダを読みません。LXD の proxy は送信元を PROXY ヘッダで渡しますが、その先は 18401〜18403 の専用の口で、ここだけが 127.0.0.1 からのヘッダを読みます。この 3 つの番号を公開のポートに使うと、セットアップが止まります。

コンテナの Caddy は、コンテナの全アドレスで待ちます。無認証の構成 (`FS_AUTH_ENABLED = false`) では、届いた要求がすべて管理者の要求になります。LXD のブリッジ (`lxdbr0`) にはホストのインターフェースがあるので、ホストのどの利用者も、同じブリッジの別のコンテナも、コンテナの eth0 のアドレスへ直に繋げます。`PUBLIC_BIND_ADDRESS` をループバックにしても、これは塞がりません (security-review-2026-10-10.md SD-40)。そこで、無認証になれる構成 (`PUBLIC_BIND_ADDRESS` がループバックか、`ALLOW_NO_AUTH_REMOTE = true`) では、アプリの口 (`APP_SERVICE_PORT` と 18401) への接続を、ループバックと Docker のブリッジ (`docker0`・`br-*`) からのものに限ります。LXD の proxy はコンテナの中のループバックから繋ぐので、通常の経路は変わりません。Collabora が文書を読み書きしに戻ってくる経路 (Docker のブリッジのゲートウェイ) も通ります。Caddy を 127.0.0.1 だけで待たせると、この経路が切れて Office が動かなくなるので、そうはしていません。ループバック以外のアドレスで、`ALLOW_NO_AUTH_REMOTE` も無い構成は、無認証にならないので、この規則は入りません (サインインが守ります)。

無認証の構成では、バックエンドも、Caddy を通った要求だけを管理者として通します。Caddy は、バックエンドへ中継する要求に `X-Rag-Proxy` (`FS_PROXY_SECRET`) を付けます。バックエンドはこの鍵が合った要求にだけ、無認証の管理者を与えます。鍵のない要求と、`FS_PROXY_SECRET` を持たない配置は 403 です。バックエンドの口 (3000) は、同じコンテナのどの利用者にも繋げるので、鍵がなければ、Ollama の runner・MCP サーバー・AI サービスのどれかで動いたコードが、資格情報なしで管理者になれました (security-review-2026-10-12.md SE-14)。上の表の 2 行は、その前に、繋げる利用者を落とします。したがって、無認証の dev では、バックエンドの口 (3000) へ root 以外が直に curl すると、接続を断られます。root が curl しても、鍵がなければ 403 です。dev の Vite の口から API を使う経路 (Vite はバックエンドへ鍵なしで中継する) も、同じく通りません。API は Caddy の口 (`APP_SERVICE_PORT`) を通してください。

設定画面の認証のスイッチも、同じ条件で動きます。有効な認証を無効に切り替えられるのは、無認証になれる構成だけです。そうでなければ 403 で断ります (`FS_NO_AUTH_ALLOWED`、セットアップが書きます)。`FS_AUTH_ENABLED` は、書かなくても、既定値ではなくセットアップの値として毎回優先されます。画面で切った値は、再起動やセットアップのやり直しで、セットアップの値に戻ります (security-review-2026-10-10.md SD-49)。

### AI-Router のノード

```toml
# rag-deploy.toml (AI-Router のノード)
RAG_NODE_ROLE = "ai"
PUBLIC_BIND_ADDRESS = "100.64.0.20"     # 呼び手から届くアドレス (Tailscale/LAN)
AI_ROUTER_PORT = "28090"
AI_ROUTER_PUBLIC_URL = "https://ai.example.com"   # 前のプロキシの URL (下の「AI-Router を開く」)
INSTALL_OLLAMA = true                    # 置きたいものだけ true
INSTALL_AI_YOMITOKU = true
INSTALL_AI_FACE = false
INSTALL_AI_CLIP = false
INSTALL_AI_WHISPER = true                # whisper_service は rag-core (apps/backend-rs/core) だけで組む (バックエンドのクレートは組まない)
```

- AI-Router と `ai_router_image` (画像を読む変換用の子。`ai_router` の隣) は `cargo build -p ai-router` で、埋め込みサーバーの起動役 `llama-native-launcher`・Whisper・変換の仲介 `rag_convert_run` は `-p rag-core` の単体のビルドで組みます。バックエンドのクレートは組みません
- 最初のエンドポイントの表は、入れたサービス (`INSTALL_*`) と埋め込みサーバーの行から、セットアップが 1 回だけ作ります (`ai_router endpoints import --if-empty`。行はバックエンドの既定の表と同じ: ループバックの URL・グループ `gpu1`・LLM は `deploy/ai-services.json` のモデル。埋め込みの行は `model: bge-m3` と、サーバーの鍵つき)。そのあとの表と束は、管理画面か CLI で変えます。セットアップは表を書き戻しません
- 管理画面は `apps/ai-router-admin` を、コンテナの中で pnpm の workspace のまま `pnpm install --frozen-lockfile --filter 'ai-router-admin...' --filter 'web_ui...'` して `vite build` し、`/var/lib/rag-system/ai-router-admin/current` に置いて、AI-Router が `/ui/` で配ります (`admin_ui_dir`)。RAG-System だけのノード (`INSTALL_AI_ROUTER = false`) は frontend-web の分だけを入れます (`--filter`)。管理画面は、いまは frontend-web のソースの一部 (エンドポイントの表の行の編集) を借りて組むので (段 C5 で管理画面へ移します)、AI-Router のノードは frontend-web の分も入れます。1 つの機械に両方を入れるときは、1 回の install にします
- **メインノードの秘密は AI ノードに写さないでください** (`FS_INTERNAL_API_TOKEN` など。書いてあってもセットアップは使わずに空にし、警告を出します)。`FS_INTERNAL_API_TOKEN` はバックエンドに管理者 (uid 0) として通るので、AI ノード 1 台が侵害されると、全ユーザーのファイルを管理者として読み書きできるようになります。AI-Router のトークンで通るバックエンドのルートはありません
- AI-Router は利用者のファイルの中身を受けます。外部の API (OpenAI など) の行へ送ってよいかは、トークンの `external_providers` が決めます ([ai-router.md](ai-router.md))
- 設定ファイルの `AI_ROUTER_EXTRA_TOML` に書いた TOML は、`ai-router.toml` の末尾にそのまま入ります (GPU の量 `[groups.gpu1] vram_mb`・外部 MCP `[harness.mcp_servers.*]`・`[turns]` の `code_sandbox`・`http_request` など)。セットアップが書く表 (`[upscale]`・SearXNG の `[harness]`・`AI_ROUTER_YT_DLP` の `[turns]`) とは、表ごと・キーごとに合わせます (同じキーは `AI_ROUTER_EXTRA_TOML` が勝ちます)。TOML でなければセットアップが止まります
- AI ノードにはバックエンドが無いので、ai-worker はメインノードの設定 (OCR デバイスや顔検出サイズなど) を読みに行きません。必要なら AI ノード側の `[env]` で `AI_OCR_DEVICE` / `PHOTO_FACE_DET_SIZE` / `PHOTO_IMAGE_EMBEDDING_MODEL` / `PHOTO_IMAGE_EMBEDDING_TRUST_REMOTE_CODE` 等を与えます
- **画像埋め込みモデルはメインノードと同じものにしてください**。モデルが変わるとベクトルの次元と空間が変わり、それまでに作ったベクトルと比べられなくなるので、類似グループも写真の意味検索も正しい結果を返さなくなります
- テキストから画像を探すクエリの埋め込み (`POST /api/ai/encode-text`) も同じ `clip` サービスが返します

### 最初のトークン

セットアップの最後に、**管理トークン** (`air_…`、方針は `{"admin": true}` だけ) を 1 つ作り、完了の表示に 1 回だけ出します。AI-Router はハッシュしか持たず、セットアップもどこにも書きません (ログにも残りません)。管理画面 (`/ui/`) に貼って、アプリ用のトークンを作ります。なくしたら、コンテナの中で作り直します。

```bash
echo '{"admin": true}' | lxc exec -T <コンテナ名> -- ai_router token create --name admin2 --policy -
```

`ai_router` は、セットアップがコンテナの `/usr/local/bin` に置くリンクで、設定は `/etc/rag-system/ai-router.toml` を読みます。ほかのコマンド (`token list`・`token revoke`・`endpoints import`・`bundles set`) は [ai-router.md](ai-router.md) の「管理の CLI」にあります。管理トークンがすでにある (2 回目以降のセットアップ) ときは、作らず、表示もしません。同じ機械に RAG-System があるときは、`rag-system` のトークンも同じ手順で作り (なければ)、`/etc/rag-system/ai-router-tokens/rag-system` に置きます。同じ機械では、インデックスのワーカー (`rag-index`) 用のトークンも別に作ります (`/etc/rag-system/ai-router-tokens/rag-index`、root の 0600。`AI_ROUTER_WORKER_TOKEN` として `backend.env` に入り、バックエンドが設定としてワーカーに渡します)。このトークンは、インデックスが呼ぶモデル (`llm`・`embedding`・`whisper`・`ocr`・`faces`・`clip`) だけを使え、AI-Router のツール・ファイルの預かり・確認の省略は持ちません。ワーカーが乗っ取られても、チャットのトークンの広さ (Web 検索・エージェント・コード実行・20 GiB の領域) には届きません。`AI_ROUTER_WORKER_TOKEN` を書かなければ作ったものを使い、トークンが無ければ `AI_ROUTER_TOKEN` を使います。トークンがすでにあるときは、秘密はそのままで、方針だけを、このセットアップの書いたものに毎回当て直します (`token set-policy`)。この方針には `skip_confirmation: true` があります。RAG-System のチャットが送る `approval_mode: full` と「常に許可」の鍵を、AI-Router が受けるためです (RAG-System の設定 `ai_chat_full_access_enabled` で、利用者に許すかを決めます)。AI-Router の `router.db` の形が違う (古い版のもの) と、トークンもセットアップのほかの手順も止まるので、`<AI_ROUTER_DATA_DIR>/router.db*` を消して作り直します (移行はしません)。

### AI-Router を開く (HTTPS)

AI-Router を機械の外から使うには、`AI_ROUTER_PUBLIC = true` (AI-Router のノードでは常に) にします。LXD の proxy が `PUBLIC_BIND_ADDRESS:AI_ROUTER_PORT` で受け、コンテナの Caddy へ渡します (アプリと同じく、PROXY ヘッダで送信元のアドレスを渡す専用の口 18403 を通ります)。
アプリと同じく、Caddy は平文の HTTP だけを話すので、**TLS は前に置いたプロキシで終端します** (Tailscale の `tailscale serve`、証明書を持った Caddy や nginx など。中継先は `PUBLIC_BIND_ADDRESS:AI_ROUTER_PORT`)。Caddy の自動の TLS は使いません: 証明書の取得には、公開の名前の 80/443 がコンテナに届く必要があり、LXD の proxy はそこへ繋いでいないためです。

1. プロキシを前に置く。ストリーム (ターンの出来事・チャットの応答) を溜めない設定にします
2. `AI_ROUTER_PUBLIC_URL` をそのプロキシの `https://` の URL にして、`./async-setup.sh apply-config` で当て直す (Caddy が HSTS を付け、`capabilities` の `public_url` がその URL になる)
3. 呼び手は、その URL に `Authorization: Bearer air_…` で繋ぐ

`http://` のままだと、トークンも AI に送る内容 (利用者のファイルを含みます) も暗号化されずに流れます。完了の表示が警告します。信頼できる経路 (Tailscale・閉じた LAN) に限ってください。インターネットに開く前には、AI-Router 全体のセキュリティの見直し (方針 D3) があります。
開いた口では、既定で管理画面 (`/ui/`) と管理の API (`/admin/`) が 404 になり、コンテナの中の 127.0.0.1 からだけ使えます (`AI_ROUTER_ADMIN_PUBLIC = false` が既定。閉じた形が既定で、外に出すのは明示です)。別の機械から管理するときは `AI_ROUTER_ADMIN_PUBLIC = true` を書いて `./async-setup.sh apply-config` で当て直します。どちらも管理トークンが要ります。専用の AI ノード (`RAG_NODE_ROLE = "ai"`) でも既定は同じです。

### 別のノードの RAG-System から使う

RAG-System が AI-Router を使う設定 (`ai_router_url`・`ai_router_token`、段 C1) が入るまで、別のノードの RAG-System は、AI サービスのエンドポイントを直には使えません (以前のゲートウェイは無くなりました)。AI サービスの口は、鍵なしのループバックだけです。AI-Router のノードの確認は、次のとおりです。

```bash
curl -fsS https://ai.example.com/healthz
curl -fsS -H "Authorization: Bearer <トークン>" https://ai.example.com/v1/capabilities
```

AI-Router が落ちている間の RAG-System の動きは、方針 §10 にあります (ファイル共有は続き、AI の機能だけが止まる)。

## チャット / キャプションのモデルを増やす・Ollama 以外 (OpenAI 互換 API) にする

LLM の行 (エンドポイントの表) と束は **AI-Router のもの**で、RAG-System には表がありません。LLM は表に 1 行 = 1 モデルで登録します。Ollama の行も OpenAI 互換の行も何本でも並べられます。ChatGPT・Gemini・llama-server は `service = openai` の行、Claude は `service = anthropic` の行 (Messages API) です。

1. AI-Router の管理画面 (`/ui/`。[ai-router.md](ai-router.md)) のエンドポイントの画面で行を足す (`ai_router endpoints import <file>` でまとめて入れてもよい。形は同じ JSON の配列)。行の列: `service` / `url` / `group` / `model` / 表示名 / temperature / コンテキスト長 / (openai・anthropic のみ) API キー。

   | 先 | url | group | model の例 | 備考 |
   | --- | --- | --- | --- | --- |
   | Ollama | `http://127.0.0.1:11434` | `gpu1` | `gemma4:e4b` | モデルごとに 1 行 |
   | llama-server (ローカル GPU) | `http://127.0.0.1:8080/v1` | `gpu1` | `GET /v1/models` の id か `--alias` | Ollama と同じ GPU なら同じグループ |
   | OpenAI | `https://api.openai.com/v1` | `cloud` | `gpt-5-mini` | GPU を使わないので専用グループ |
   | Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `cloud` | `gemini-2.5-flash` | |
   | Anthropic (サービス `anthropic`) | `https://api.anthropic.com` | `cloud` | `claude-sonnet-4-6` | `/v1` は付けても付けなくてもよい。鍵は行の API キーか `ANTHROPIC_API_KEY` |

   OpenAI 互換の url は OpenAI SDK の `base_url` と同じ規約でバージョン区分まで含めます。
2. RAG-System の設定の「何に使うか」(`ai_assignments`。TOML なら `AI_ASSIGNMENTS`) で、チャットの既定・キャプション・字幕の翻訳に使うモデルを選ぶ。値は **AI-Router の `GET /v1/models` の `id`** (行の `id` か束の名前) です。選択肢は設定の画面が AI-Router の答えから出します。キャプションは**全画像・全動画フレームがバッチで送られる**ので、クラウドの行に割り当てると画像の枚数だけ課金されます。

```toml
AI_ASSIGNMENTS = '{"chat":"chat","caption":["chat","vl"]}'
```

AI-Router の表が空でも RAG-System は動きます (AI の機能が出ないだけです)。セットアップは、入れたサービスの行の最初の表を 1 回だけ AI-Router に入れます。

llama-server の起動例 (ツール呼び出し・思考・画像を全部使う):

```bash
llama-server -m <model>.gguf --port 8080 -c 32768 -ngl 99 --jinja --reasoning-format deepseek \
  [--mmproj <mmproj>.gguf] [--api-key <鍵>] [--alias <モデル名>]
# HF から直接: llama-server -hf ggml-org/Qwen3-VL-2B-Instruct-GGUF:Q8_0 --port 8080 --jinja --reasoning-format deepseek -ngl 99
```

- `--jinja` を付けないと、ツール呼び出しが使えません (ツールの定義はモデルの Jinja テンプレートで組み立てるため)。`--reasoning-format deepseek` で思考が `reasoning_content` として届き、チャット画面の思考欄に出ます
- 画像 (チャットの添付、`inspect_file`、インデックスのキャプション) には `--mmproj` が要ります。無いモデルは自動で避け、ビジョン対応の別の行を使います
- Ternary Bonsai 2 (PrismML) は本家 llama.cpp では動かず、PrismML のフォーク / プリビルドの `llama-server` を使います。起動後は同じ手順です
- 別ノードの llama-server は、AI-Router のノードの表に OpenAI 互換の行として直接 URL で登録します (`ai_router endpoints import` か管理画面)

動作確認: ダッシュボードのサービス一覧 (`/system/services`) に、行が URL ごとにまとまって並び、モデル名が URL の後ろに出ます。状態は 15 秒ごとの巡回の結果で、保存の直後にも 1 巡します。エラーが `HTTP 401` なら API キーの誤り、`HTTP 404` なら url の末尾の `/v1` の書き忘れです。

管理画面で保存した行は再起動しても残ります。ただし起動のたびに TOML / env の値を管理画面の値の上に重ねるので、両方に書いた項目は TOML の値になります。

## GPU 対応

- LXD — NVIDIA / AMD / Intel GPU を検出して CDI デバイスとしてパススルー (`ENABLE_GPU`)
- GPU を調べるのは 1 回 — コンテナが GPU 付きで起動した直後に、[gpu_probe.py](../scripts/setup/gpu_probe.py) がコンテナの中の GPU (NVIDIA は名前と compute capability、AMD は gfx、Intel は GPU と NPU) を `/etc/rag-system/gpu.json` に書きます。起動できずに外した GPU は載りません。下の選び方は、どれもこのファイルを読みます。GPU を足したり外したりしたら、セットアップを流し直してください
- ネイティブスタック — 送る束 (NVIDIA は CUDA、AMD は ROCm、Intel は OpenVINO、GPU があれば Vulkan も) と、llama.cpp / whisper.cpp の候補 (CUDA → ROCm (whisper は gfx に合う版) か OpenVINO → Vulkan → CPU)。どの候補も使う前に試しに動かし、CUDA 13 の版は compute capability 7.5 未満の GPU では使いません
- ai-worker — [install_worker_requirements.py](../apps/ai-worker/install_worker_requirements.py) が、NVIDIA の GPU の compute capability から torch の wheel (7.5 未満は cu126) と onnxruntime (NVIDIA があれば CUDA 版、無ければ CPU 版) を選びます。AMD と Intel の GPU では CPU で動きます (ROCm 版と OpenVINO 版の onnxruntime には Python 3.14 の wheel が無い)
- Ollama — AMD の GPU があれば ROCm の runner も入れます
- ffmpeg — 変換のハードウェア加速は、NVIDIA なら CUDA、AMD と Intel ならその GPU の描画ノードで VAAPI を、実際に動かして確かめてから使います
- Real-ESRGAN — プレビルドの `realesrgan-ncnn-vulkan` を使用 (Vulkan)

## 固定した版とハッシュの更新

セットアップが root で取得して実行するものは、版と sha256 を固定しています (Docker のイメージはダイジェスト、apt のリポジトリは鍵の指紋)。
上流の配布元が書き換えられても、固定した値と合わなければ、セットアップはそこで止まります。
版を上げるときは、値を取り直してコミットし、セットアップを流し直します。
値は公式の配布元から取り、できれば 2 か所 (GitHub のリリースの digest と `sha256sum.txt` など) で突き合わせます。

| 対象 | 固定している場所 | 値の取り方 |
| --- | --- | --- |
| Ollama | `setup/container/60-builds.sh` の `PINNED_OLLAMA_VERSION` と `PINNED_OLLAMA_SHA256` (amd64・arm64・amd64-rocm の 3 つ) | リリースの `sha256sum.txt` (`https://github.com/ollama/ollama/releases/download/v<版>/sha256sum.txt`) の `ollama-linux-<名前>.tar.zst` の行 |
| yt-dlp と依存 | `deploy/yt-dlp/pyproject.toml` (版) と `uv.lock`、そこから書き出す `requirements.txt` (ハッシュ) | 下の手順 |
| Docker のイメージ | settings_table の `QDRANT_IMAGE` `COLLABORA_IMAGE` `AUTHENTIK_IMAGE` `AUTHENTIK_POSTGRES_IMAGE` `SEARXNG_VERSION` の既定値、`setup/container/30-support-services.sh` の `VALKEY_IMAGE`、`deploy/code-sandbox/Dockerfile` の `FROM` | `docker buildx imagetools inspect <イメージ>:<タグ>` の `Digest:` (アーキテクチャごとの像を束ねた索引のダイジェスト)。`<イメージ>:<タグ>@sha256:<ダイジェスト>` の形で書く |
| LDAP のアウトポストの像 | settings_table の `AUTHENTIK_OUTPOST_IMAGE` (タグ) と `AUTHENTIK_OUTPOST_IMAGE_DIGEST` (ダイジェスト) の既定値 | 下の手順 |
| rustup | `setup/container/10-packages.sh` の `RUSTUP_INIT_VERSION` と `RUSTUP_INIT_SHA256` (x86_64・aarch64) | `https://static.rust-lang.org/rustup/archive/<版>/<target>/rustup-init.sha256` |
| apt のリポジトリの鍵 | `setup/container/10-packages.sh` の `CADDY_REPO_KEY_FINGERPRINT` `DOCKER_REPO_KEY_FINGERPRINT` `APT_FAST_REPO_KEY_FINGERPRINT` | 配布元の文書に載る指紋と、取った鍵の `gpg --show-keys <鍵のファイル>` の指紋が同じこと。鍵のファイルには、その鍵 1 つだけが入っていなければならない |
| Real-ESRGAN | `setup/container/60-builds.sh` の `REALESRGAN_ZIP_SHA256` | リリースの zip の sha256 |
| AI ワーカーの venv (torch・onnxruntime と全部の依存)、venv の pip・setuptools・wheel、CI の試験の分 | `apps/ai-worker/pyproject.toml` (版) と `uv.lock`、そこから書き出す `locks/<選び方>.txt`・`requirements-bootstrap.txt`・`requirements-test.txt` (ハッシュ) | 下の手順 |
| run_code の像の pip | `deploy/code-sandbox/pyproject.toml` (版) と `uv.lock`、そこから書き出す `requirements.txt` (ハッシュ) | 下の手順 |
| pnpm | リポジトリ直下の `package.json` の `packageManager` (`pnpm@<版>+sha512.<16 進>`。リポジトリは pnpm の workspace で、版はここだけに書く) | `npm pack pnpm@<版>` で取った tarball の `sha512sum`。`npm view pnpm@<版> dist.integrity` (base64) と同じ値であることを確かめる |

- Ollama の版は `OLLAMA_VERSION` でも選べますが、`PINNED_OLLAMA_VERSION` と違う版を書くとセットアップが止まります (ハッシュを固定していない版は入れない)
- 設定ファイルにダイジェストの無いイメージ (例: `AUTHENTIK_IMAGE = "ghcr.io/goauthentik/server:2026.5.6"`) を書くと、タグの指す中身をそのまま pull し、セットアップが警告を出します
- `AUTHENTIK_OUTPOST_IMAGE` にはダイジェストを付けません。LDAP のアウトポストは Authentik の worker が自分で pull し、この値が動いているイメージのタグに無いと、アウトポストのコンテナを作り直すためです (ダイジェストを付けた値はタグと一致しないので、作り直し続けるおそれがある) (worker のイメージはダイジェストで固定している)
- 代わりに、アウトポストが作られた後に、セットアップが動いている像のダイジェストを `AUTHENTIK_OUTPOST_IMAGE_DIGEST` と照合します。違えば警告を出します (止めはしません)。タグが別の像に動かされたか、取得の経路が別の像を返したときに気づくためです。worker が像を pull してコンテナを作るまでに時間がかかるので、合うまで最長 3 分待ちます。`AUTHENTIK_OUTPOST_IMAGE_DIGEST` を空にすると照合せず、その旨を警告します
- データの形式が変わるもの (PostgreSQL のメジャー版、Qdrant、Authentik) は、上流の移行の手順を読んでから上げます

LDAP のアウトポストの像を上げるときは、新しいタグの索引のダイジェストを 2 か所から取り、同じであることを確かめて、両方の既定値を書き換えます。

```bash
tag=2026.5.2   # 上げ先のタグ
docker buildx imagetools inspect ghcr.io/goauthentik/ldap:$tag | sed -n 's/^Digest: *//p'
# もう 1 か所: ghcr の API が返す Docker-Content-Digest
token=$(curl -fsS "https://ghcr.io/token?scope=repository:goauthentik/ldap:pull" | python3 -c 'import sys,json;print(json.load(sys.stdin)["token"])')
curl -fsSI -H "Authorization: Bearer $token" \
  -H "Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json" \
  "https://ghcr.io/v2/goauthentik/ldap/manifests/$tag" | grep -i '^docker-content-digest'
```

- `AUTHENTIK_OUTPOST_IMAGE` を `ghcr.io/goauthentik/ldap:<タグ>` に、`AUTHENTIK_OUTPOST_IMAGE_DIGEST` を取った `sha256:...` にします。Authentik のサーバの像 (`AUTHENTIK_IMAGE`) の版と同じにそろえます
- タグだけ上げてダイジェストを残すと、セットアップの警告 (固定したダイジェストと違う) が出ます。警告が出たら、像を調べてから、ダイジェストを書き換えます

Python の一覧 (AI ワーカーの venv、pip・setuptools・wheel、run_code の像、yt-dlp) は、uv のプロジェクト 3 つ (`apps/ai-worker`・`deploy/code-sandbox`・`deploy/yt-dlp`) の `uv.lock` から、[scripts/hashed-locks.py](../scripts/hashed-locks.py) が書き出します。人が書くのは `pyproject.toml` だけで、`uv.lock` と一覧 (`.txt`) は手で書きません。一覧には、版とハッシュに加えて、取得先のインデックスと「wheel だけ (`--only-binary :all:`。プロジェクトが許す sdist だけ除く)」が書いてあり、セットアップは一覧 1 つを `pip install --require-hashes --no-deps` で入れます (security-review-2026-10-07.md SC-72)。

AI ワーカーの一覧は、インストーラが GPU に合わせて選ぶ 3 つです: `cuda` (NVIDIA の compute capability 7.5 以上。PyPI の torch)・`cu126` (7.5 未満。x86_64 だけ)・`cpu` (NVIDIA が無い。CPU 版の torch)。`pyproject.toml` の extra が 1 つの選び方で、どの一覧も同じ `uv.lock` から出るので、共通の依存の版は揃います。`AI_WORKER_LOCK` で選び方を固定できます。

```bash
python3 -m venv /tmp/uv && /tmp/uv/bin/pip install uv
# pyproject.toml を書き換えてから (版を上げる、依存を足す)
scripts/hashed-locks.py --uv /tmp/uv/bin/uv lock
# 1 つだけ最新に: lock --upgrade-package yt-dlp、全部を最新に: lock --upgrade
```

- `uv lock` は、すでにある版を保ちます。`pyproject.toml` で動かした版 (とその依存) だけが動きます
- CI の `registry` のジョブが `scripts/hashed-locks.py check` を流し、`uv.lock` が `pyproject.toml` に合わないか、一覧が `uv.lock` の書き出しと違えば落ちます
- wheel の無いパッケージが一覧に入ると、書き出しが止まります。インストールのときにビルドしてよい (純粋な Python で、ハッシュ付きの sdist から venv の setuptools で組める) と決めたものだけを、`pyproject.toml` の `[tool.hashed-locks] sdists` に足します
- 既知の脆弱性は `scripts/audit-deps.sh python` (pip-audit) で調べます。CI の `audit` のジョブも同じものを流し、見つかれば落ちます。上げるときは `lock --upgrade-package <名前>` で作り直します
- yt-dlp は、サイトの仕様が変わると古い版では動かなくなります。そのときは `deploy/yt-dlp/pyproject.toml` の版を上げて、`lock` を流します
- 一覧が変わると、次のセットアップが venv を作り直します
