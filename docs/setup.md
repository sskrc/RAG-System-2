# セットアップ

[async-setup.sh](../async-setup.sh) は、Ubuntu ホスト上の LXD コンテナにスタック全体を組み立てるセットアップスクリプトです。中身は `setup/` のファイルに分けてあります。

| 置き場所 | 中身 |
| --- | --- |
| `setup/lib/` | ホストとコンテナの両方が使う部品 (ログと計時・アプリのユニットの一覧・並列のジョブ) |
| `setup/host/` | ホストの手順 (設定の表・設定の読み込み・秘密・LXD・送るもの・dev・完了の表示) |
| `setup/container/` | コンテナのインストーラ。`setup/bundle-container.sh` が `setup/lib/` と合わせて 1 つのファイルにし、ホストが木より先に送る。dev も同じインストーラで、違うのは木の出どころとビルドする利用者だけ (下の 6) |
| `setup/constants.json` | セットアップとバックエンドが両方持つ値 (変換器の利用者とソケット、補助のサービスのポート、Caddy の口)。シェルはここから変数を作り、コンテナのインストーラには値を書き込む。バックエンドは `common::setup_constants` で読む |

**RAG-System のコンテナは AI を動かしません。** GPU の判別・Ollama・埋め込みサーバー・Whisper・AI ワーカーの Python の環境・SearXNG・AI-Router は、ここに入りません (yt-dlp と、`run_code` の仲立ち・gVisor・像は AI のモデルではなく、チャットの道具が使うので、ここが入れます。yt-dlp は `install_yt_dlp`、`run_code` は `AI_CHAT_CODE_SANDBOX` が true (既定) のときです。`deploy/yt-dlp` の uv のロックから `scripts/hashed-locks.py` が書いたハッシュ付きの一覧で、版は `scripts/hashed-locks.py lock`・`check` で動かします)。AI の機能は、別のコンテナ (別の機械でもよい) の AI-Router が出し、この設定は、そこへつなぐ先 (`AI_ROUTER_URL` と 2 つのトークン) を受けるだけです (下の「AI-Router につなぐ」)。チャットのターンは RAG-System のバックエンドの中で動くので、つなぐ先はありません (下の「チャットとコードの実行」)。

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

`apply-config` は、入れたコンテナに設定だけを当て直します。コンテナのインストーラを `--phase config` で動かし、設定から作るファイル (各サービスの env ファイル・Caddyfile・systemd のユニット・compose・SSSD と Samba の設定・ループバックの守りの表など) を書き直して、中身が変わったファイルを読むものだけを再起動 (Caddy とループバックの守りは再読み込み、compose は `up -d`) します。中身が同じファイルは置き換えません。途中で止まった回 (書き出しや再起動の失敗) が書いたファイルは「処理中」として残り (`/var/lib/rag-system/apply-config.pending`)、次の `apply-config` がその読み手も再起動します。木 (ソース) も束 (web-assets) も送りません。何を入れるか (`INSTALL_*`・dev かどうか) が前の設定と違うときは、入れ直しが要るので止まります。`render` は同じファイルを、LXD を使わずにホストのディレクトリへ書き出します。利用者の uid・Docker のネットワーク・まだ無い秘密は仮の値になります (試験も、この出力を読んで生成物の性質を確かめます)。

リポジトリ直下の設定ファイル (`*.toml`・`*.env` と、その `.bak` などの写し) は、名前を問わず鍵やトークンを持つものとして扱います。`.gitignore` で無視し、`git-update.sh` は追加を断り、コンテナへ送るペイロードにも入れません。追跡するのは `*.example` だけです (security-review-2026-10-07.md SC-78)。

## 対応する環境

どの部品がどの機械で動くかの表です。値を固定している場所は、右の列のとおり部品ごとにあります (版とハッシュは下の「固定した版とハッシュの更新」)。

| 部品 | x86_64 | aarch64 | 決めているところ |
| --- | --- | --- | --- |
| コンテナ | Ubuntu (`LXD_IMAGE` は `ubuntu:X.Y`)。apt のリポジトリが Ubuntu 向けで、systemd 257 以上が要る (`rag-convert@` の `PrivatePIDs=`)。確かめたのは 26.04 | 同じ | `setup/host/40-lxd.sh`・`setup/container/95-units.sh` |
| rustup | 入る | 入る | `RUSTUP_INIT_SHA256` |
| チャットのブラウザ (Chrome for Testing の `chrome-headless-shell`) | 入る | 入る (sha256 は固定したが、実機では未確認) | `setup/container/10-packages.sh` の `RAG_BROWSER_VERSION` と `RAG_BROWSER_SHA256` |
| AI-Router の crate と画面のパッケージ | Release の資産 (sha256 を `ai-router-assets.manifest.json` に固定) | 同じ | `scripts/assets-dist.py` |

## セットアップの流れ

### ホスト側

1. 設定ファイルの検証と、シークレットの自動生成・永続化 (Authentik 認証情報、内部 API トークン、WOPI シークレット、Qdrant API キーなど)
2. LXD コンテナの起動または再利用 (`RECREATE_CONTAINER` で再作成)
3. GPU パススルー — `lxc query /1.0/resources` で GPU を検出し、NVIDIA / AMD / Intel の CDI デバイスを自動設定 (`ENABLE_GPU=auto`)。動画の変換 (ffmpeg の NVENC・VAAPI) のためで、AI のためではありません。動いているコンテナを止めるのは、GPU か `security.*` の構成が変わるときだけです。止めるときは、中のサービスが終わるのを 120 秒まで待ち、終わらなければ強制します
4. データディレクトリのマウントと、アプリ・Authentik ポートの LXD proxy デバイス設定。初めてのセットアップでは、コンテナの Caddy が送信元を読めるようになるまで公開のアドレスを開けず、最後に開けます
5. コンテナへの転送とコンテナ内セットアップの実行。木 (ソース) は git が追跡するファイルだけを送り、直下の `*.manifest.json` の束とファイル (`web-assets.manifest.json` のフロントエンドのランタイム、`ai-router-assets.manifest.json` の crate と画面のパッケージ。取るのはホストだけで、コンテナはトークンを持たない) は、コンテナのキャッシュに無いものだけを送ります ([assets-distribution.md](assets-distribution.md))
6. (開発モード) ホストのソースをマウントし、インストーラの dev の段が本番と同じビルド (バックエンド・pnpm) を、ビルド用の利用者 `rag-dev-build` で `/var/lib/rag-system/dev/` に作ってから、サービスを起動。付けた木はコンテナの uid 1000 が書けるので、木の中のものを root では動かさない

### コンテナ内

1. bootstrap — 基本パッケージ、タイムゾーン、Docker、gVisor、チャットのブラウザ (Chromium)、データディレクトリ、秘密の写し、サポートサービスの compose ファイル
2. workers — 並列のジョブ (サポートサービス起動、Authentik 設定、SSSD 設定、バックエンドのビルド、フロントエンドビルド) の後に、env ファイル生成、Caddyfile、Samba、systemd ユニット登録

### ホストのデータディレクトリ (RAG_DATA_DIR)

`RAG_DATA_DIR` を書くと、ホストのそのディレクトリをコンテナの `RAG_CONTAINER_DATA_DIR` にマウントします。中には全利用者のファイル・metadata.db・Qdrant のデータが入るので、ホストのほかの利用者から読めないようにします。

- 上のディレクトリ (親から `/` まで。シンボリックリンクの先も) に、root と実行者以外が書けると、セットアップが止まります。書ける人は、データディレクトリを別の名前に移し、自分のディレクトリと差し替えられるためです。`sudo chmod go-w <ディレクトリ>` などで絞ってから再実行します
- ディレクトリ自体は、コンテナの root の持ち物で 0700 にします。ほかの利用者は通れません (ACL も空にします)。rag-index のサービスはここを通りません ([サービスの利用者と env ファイル](#サービスの利用者と-env-ファイル))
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
3. `FRONT_PROXY_ADDRESSES` に、そのプロキシの、このホストから見た送信元のアドレスを書きます (例: `FRONT_PROXY_ADDRESSES = "192.0.2.10"`。複数ならカンマ区切り。範囲は書けません)。書かないと、すべての利用者がプロキシのアドレス 1 つに見え、ログインの失敗の回数などの、送信元ごとの制限を全員で分け合います
4. セットアップを流し直します。Cookie に Secure が付き、Caddy は HSTS のヘッダを送ります

`FRONT_PROXY_ADDRESSES` の注意:

- Caddy は、書いたアドレスから来た要求の `X-Forwarded-For` だけを読みます。右から見て、書いたアドレスでない最初のものを利用者のアドレスとし、バックエンドと Authentik にはそれ 1 つだけを渡します。書いていないところから来た `X-Forwarded-For` は捨てます
- 書くのは、`X-Forwarded-For` を付けるプロキシだけにします。付けないプロキシを書くと、利用者が自分で付けた値がそのまま通ります
- プロキシが同じホストにあるときの送信元は、ふつう `PUBLIC_BIND_ADDRESS` と同じアドレスです (ループバックで待たせているなら `127.0.0.1`)。このとき、そのホストにログインできる人は、プロキシを通さずに直に繋いで、送信元のアドレスを偽れます
- 初回のセットアップの API (`/api/setup`) は、プロキシを通った要求 (`X-Forwarded-For` のあるもの) を断ります。サーバーの上か SSH のトンネルで、アプリの口を直に開いてください

## Docker サポートサービス

Compose プロジェクト `ragstack` (コンテナ内 `/etc/rag-system/support-services/docker-compose.yml`、セットアップ時に生成。秘密を持つので root だけが読める) として起動します。すべてループバックにのみバインドされます。ポート (ホストの側) と Authentik のアプリケーションの slug は [setup/constants.json](../setup/constants.json) の 1 か所にあり、compose・Caddy・ループバックの守り・設定の既定値 (`QDRANT_URL`・`FS_COLLABORA_UPSTREAM_URL`)・Authentik の設定・バックエンドがそこから読みます。

| サービス | ポート | 役割 |
| --- | --- | --- |
| qdrant | 127.0.0.1:6333 | RAG のベクトルデータベース |
| collabora | 127.0.0.1:9980 | Office 文書のブラウザ編集 (WOPI) |
| authentik-server / worker / postgresql | 9000 / 9443 | 認証 (OIDC + LDAP) |

## systemd サービス

| ユニット | 内容 |
| --- | --- |
| rag-backend.service | Rust バックエンド (`fs` バイナリ)。FUSE のマウント/アンマウントも担当 |
| rag-index-worker.service | RAG インデックスワーカー |
| rag-convert.socket / rag-convert@.service | 変換の仲介 (索引ワーカーの ffmpeg・pdftotext・soffice を、systemd の動的な利用者で動かす) |
| rag-frontend-dev.service | Vite 開発サーバー (開発モードのみ。本番は Caddy が `dist/` を静的配信) |
| caddy | リバースプロキシ。内部 API への外部アクセスを遮断。管理 API は TCP (localhost:2019) ではなく、caddy の利用者だけが入れる `/run/caddy/admin.sock` で待ち受ける (drop-in の `RuntimeDirectory`)。`systemctl reload caddy` はこのソケットを使う。Caddyfile は root:caddy の 0640 |
| sssd / smbd | sssd は Authentik の LDAP を NSS に見せる。smbd は `FS_SMB_ENABLED=true` のときだけ有効 |

AI のユニット (AI-Router・AI サービス・Ollama・埋め込みサーバー・Whisper) はありません。それらは AI-Router のコンテナのものです。

### サービスの利用者と env ファイル

利用者が置いたファイルを解析するサービスは、root ではなく専用の利用者で動きます。
各ユニットは `/etc/rag-system/` の自分の env ファイルだけを読みます (どれも root の 0600)。

| ユニット | 利用者 | env ファイル | 持つ鍵 |
| --- | --- | --- | --- |
| rag-backend | root | backend.env | すべて (`FS_COOKIE_KEY`・`FS_WOPI_TOKEN_SECRET`・`FS_SHARE_COOKIE_SECRET`・OIDC のクライアントの秘密など) |
| rag-index-worker | rag-index | index-worker.env | `FS_INTERNAL_API_TOKEN` (全権)・`QDRANT_API_KEY`。AI-Router のトークン (`AI_ROUTER_WORKER_TOKEN`) は、バックエンドの設定から読む (env には無い) |

- env ファイルに書く設定は、`settings_table` の書き込み先の文字 (b / i) で決まります。そのプロセスが読む設定にだけ付けます。`scripts/check-settings-registry.sh` が、各プロセスの読む名前と突き合わせます
- 索引ワーカーだけ利用者を分けるのは、全権のトークンを持つからです。同じ利用者のプロセスどうしは、互いの環境変数を `/proc/<pid>/environ` から読めます
- 索引ワーカーが細工できるファイルに対して起動する子 (pdftotext・soffice・ffmpeg) は、空の環境に PATH・HOME・ロケールと GPU のランタイムの変数だけを入れて起動します。子は索引ワーカーと同じ rag-index で動くので、索引ワーカーは起動の最初に自分を dump 不可にし、子から `/proc/<pid>/environ` を読めなくします
- rag-index のユニットは、systemd の名前空間の中で動きます。`ProtectSystem=strict` で、書けるのは HOME (`/var/lib/rag-index`) と、ユニットに書いた場所だけです。データディレクトリは空の読み取り専用の tmpfs に見え、作業場所 (`tmp/index`) とログ (`logs/native-index`) だけが結び付けられます。ストレージ・metadata.db・設定 DB・Qdrant のデータは見えません
- 索引ワーカーのユニットと変換の仲介の実行 (`rag-convert@`) は、`SystemCallFilter=@system-service`・`SystemCallErrorNumber=EPERM` (断った呼び出しは、プロセスを殺さずにエラーにする) と、`SystemCallArchitectures=native` で動きます。マウント・ptrace・bpf・perf・カーネルモジュール・再起動の呼び出しはありません。索引ワーカーには `RestrictNamespaces=yes` も付き、新しい名前空間を作れません (security-review-2026-10-10.md SD-61)
- 変換の仲介のソケット (`/run/rag-convert.sock`) は、グループ `rag-convert-clients` (rag-index だけ) の 0660 です。1 人が使える接続は 24 本までで、要求は 5 秒で読み終えなければ切られます。`rag-convert@` の実行どうしは `PrivatePIDs=yes` (systemd 257 以上) で互いのプロセスが見えず、実行はそれを自分で確かめます。セットアップは、systemd の版が 257 より前なら止まります (security-review-2026-10-10.md SD-16・SD-62)
- FUSE のマウントの親 (既定は `/mnt`) も、索引ワーカーと `rag-convert@` には空に見えます。`FS_BACKENDS` と `FS_SYSTEM_CONFIG_DB` がデータディレクトリの外に置いたストレージは、それを入れたディレクトリごと空の tmpfs で隠します (`/mnt`・`/media`・`/srv`・`/data`・`/storage`・`/home` の下で、ユニットが使うものを含まない・その中にもない、実在するディレクトリに限ります。あとで同じディレクトリに足したストレージも隠れます)。ほかの置き場とデータベースのファイルは名前で隠します。隠す行は各ユニットの drop-in (`/etc/systemd/system/<ユニット>.service.d/storage-hide.conf`) に書きます。管理画面でストレージを足して保存したとき (とバックエンドの起動のとき) は、バックエンドがセットアップの入れた `/usr/local/lib/rag-system/apply-storage-hide` を動かして drop-in を書き直し、変わったユニットを起動し直します (systemd は drop-in をユニットの起動のときに読みます。実行中の索引ワーカーは、ここで一度止まります)。`rag-convert@` は実行のたびに起動するので、起動し直しは要りません (security-review-2026-10-10.md SD-54)
- コンテナの中のデータディレクトリは、`files/`・`metadata/`・`system/`・`qdrant/`・`identity/`・`tmp/`・`logs/` を root の 0700 にします。前のセットアップが 0755 で作ったものも直します
- rag-backend は `UMask=0077` で動き、作るファイルは root だけが読める 0600 (ディレクトリは 0700) になります。データディレクトリの外 (`/tmp` の写真のプレビューの予備の置き場など) も同じです。ほかの利用者が読むものだけは、バックエンドが明示的に開きます: FUSE のマウントポイントとその途中に作るディレクトリ (Samba とホストの利用者が通る。0755)
- rag-backend がアップロードされたファイルに対して起動する変換器 (ffmpeg・ffprobe・ImageMagick・exiftool・heif-thumbnailer・JxrDecApp・rsvg-convert) は、root ではなく利用者 rag-convert (ログインできず、ホームも無い) で動きます。環境は空にし、`PATH`・ロケール・GPU のランタイムの変数だけを入れます。ファイルはバックエンドが開いた記述子で渡すので、変換器はデータディレクトリを開けません。パスしか受け取らない道具 (heif-thumbnailer・JxrDecApp) には、変換器ごとの作業場所 (`/var/lib/rag-convert/<id>`、rag-convert の 0700。`HOME` と `TMPDIR` もここ) に写しを置き、作ったものはそこから読み戻します (リンクは辿らない)。作業場所は終わると消えます。変換器はそれぞれ自分のマウント名前空間で動き、FUSE のマウントの親 (`FS_MOUNT_POINT` の親。隠せない置き場なら、マウントポイントそのもの)・データディレクトリ・管理画面で足した fs バックエンドの置き場と、設定の DB は、空の読み取り専用 tmpfs で覆われて見えません。`/tmp`・`/var/tmp`・`/dev/shm` は、その変換器の作業場所に差し替わります (ホストの `/tmp` には何も残らず、作業場所が消えるとき一緒に消えます)。ユーザー名前空間を作る呼び出し (`unshare` と、`CLONE_NEWUSER` 付きの `clone`) と、`setns`・io_uring・bpf・perf_event_open・userfaultfd・鍵リングの呼び出し・マウント系の呼び出しは、seccomp で断ります (`EPERM`。`clone3` は `ENOSYS` を返し、libc が `clone` に戻ります)。変換器は、ファイルを読んで、ファイルを書くだけだからです。GPU は、デバイスが 0666 でない構成のために、rag-convert を video と render のグループに入れます。セットアップの前のバックエンド (rag-convert がまだ無い) は、変換器を root で動かさずに断ります。サムネイル・プレビュー・変換・メタデータの読み取りは、利用者ができるまで失敗します

## 認証の自動設定

- Authentik — API 経由で OIDC アプリケーション、LDAP プロバイダ/アウトポスト、管理者・ユーザーグループを自動作成します (`setup/container/30-support-services.sh` の `configure_authentik`)
- SSSD — Authentik の LDAP アウトポストを参照する NSS 専用ドメインを設定し、Authentik ユーザーを POSIX ユーザー (uid/gid 10000〜) にマッピングします。アプリの利用者の範囲は、uid の開始値 (`AUTHENTIK_LDAP_UID_START`) から 100 万までです。その中でも、systemd の動的な利用者の範囲 (61184〜65519) の uid は、利用者として扱いません。Authentik の uid は開始値に利用者の番号を足すので、利用者の番号が 5 万 1184〜5 万 5519 の人 (既定の開始値のとき) は、ログインできません。5 万人を超えるまでは当たりません。変換器の uid (3000000〜) は範囲の上にあり、ACL の `*` の対象になりません (security-review-2026-10-10.md SD-15)。`/etc/sssd/sssd.conf` はセットアップのたびに `setup/container/50-identity.sh` の `configure_sssd` が書き直します
- LDAP への接続 — SSSD と、WebDAV の Basic 認証を検証する backend は、どちらも `SSSD_LDAP_URI` (既定 `ldap://127.0.0.1:389`、同じコンテナのアウトポスト) へ接続します。ループバックの外を指すときは `ldaps://` にします。平文の `ldap://` ではパスワードが平文で流れるので、セットアップが止めます。`ldaps://` の証明書はどちらも検証します (SSSD は `ldap_tls_reqcert = demand`、backend は OS の信頼ストア)。自己署名の証明書なら、その CA をコンテナの信頼ストア (`update-ca-certificates`) に入れます

## 設定ファイル (rag-dev.toml / rag-deploy.toml)

設定は TOML で書きます。書くのは変えたい値だけで、書かなかった項目は既定値で動きます。ただし `PUBLIC_BIND_ADDRESS` (LXD の proxy がホストで待ち受けるアドレス) には既定値が無く、書かないとセットアップが止まります。公開の URL (`APP_PUBLIC_URL`・`AUTHENTIK_PUBLIC_URL`) の既定は、このアドレスとポートから作ります。テンプレートは [rag-deploy.toml.example](../rag-deploy.toml.example)。dev の設定 (`rag-dev.toml`) が無ければ、`rag-deploy.toml` を写して作ります。待ち受けのアドレスも `rag-deploy.toml` のものを使い、そこにも無ければ止まります。

- キー名がそのまま設定名です。セクション (`[deploy]` 等) は整理用で、どのセクションに書いても同じです
- 知らないキーはエラーになり、近い名前を候補として出します (打ち間違いの検出)
- `[env]` セクションだけは特別で、設定表に無い環境変数を自由に伝搬できます (例: `SOME_ENV_VARIABLE = "value"`)。どのサービスの env ファイルにも書くので、鍵は入れないでください
- 秘密 (パスワード・トークン・鍵) は初回の実行で自動生成し、`<設定ファイル名>.secrets.env` に分けて保存します
- 秘密の写しはコンテナのデータディレクトリ (`system/setup-secrets.env`、0600) にも置き、ホストのファイルが無くなったときは次のセットアップがそこから読み戻します。ただし Authentik のデータベースはこの値で作られているので、**ホストの `.secrets.env` も保管してください**
- 秘密を自分で決めるときは TOML に書きます。使われるのは、TOML・環境変数・`.secrets.env`・コンテナの写し・自動生成の順で、初めに見つかったものです。前と違う値を書くと、セットアップはその値に替え、`.secrets.env` の行も書き直します。ただし `AUTHENTIK_PG_PASS` は、データベースがもうあれば止まり、替え方を出します (PostgreSQL はこの値を、データベースを作るときにしか読みません)。`AUTHENTIK_BOOTSTRAP_PASSWORD` も Authentik が最初の起動でしか読まないので、警告を出します。`OIDC_CLIENT_SECRET` と `AUTHENTIK_LDAP_BIND_PASSWORD` は `apply-config` では替えられません

全設定の定義は [setup/host/10-settings.sh](../setup/host/10-settings.sh) の `settings_table` に一元化されており (名前・書き込み先・デフォルト・説明)、`./async-setup.sh settings` で一覧できます。コミット済みのリファレンスは [docs/settings-reference.toml](settings-reference.toml)。

約 180 のキーがあり、大きく次のカテゴリに分かれます。

| カテゴリ | 主なキー |
| --- | --- |
| LXD / ホスト | `LXD_CONTAINER_NAME` `LXD_IMAGE` `PUBLIC_BIND_ADDRESS` `RAG_DATA_DIR` `APP_PUBLIC_URL` `ENABLE_GPU` (動画変換のための GPU パススルー) 各サービスポート |
| Docker イメージ | `AUTHENTIK_*` `QDRANT_IMAGE` `COLLABORA_IMAGE` など |
| シークレット (自動生成) | Authentik 初期認証情報、OIDC クライアント、LDAP bind、`FS_INTERNAL_API_TOKEN` `FS_WOPI_TOKEN_SECRET` `QDRANT_API_KEY`など。AI-Router のトークンは AI-Router が作り (ハッシュしか持たない)、ここには自動生成の秘密として無い (`AI_ROUTER_TOKEN` に書いて渡す) |
| バックエンド (`FS_*`) | API ポート、マウントポイント、認証の有効/無効、機能フラグ (OCR・サムネイル・写真・共有・公開・変換・高解像度化) |
| 写真 / インデックス | `PHOTO_FACE_DETECTION_ENABLED` `AI_OCR_DEVICE` `AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS` (動画フレーム取得間隔、既定60秒) `AI_INDEX_*` など (AI の処理そのものは AI-Router が行う。これは RAG-System がインデックスに何を頼むかの設定) |
| AI-Router | `AI_ROUTER_URL` `AI_ROUTER_TOKEN` `AI_ROUTER_WORKER_TOKEN` `AI_ROUTER_ALLOW_PLAINTEXT` `AI_ASSIGNMENTS` `AI_TOOL_POLICY` |
| チャット | `AI_CHAT_*` (ツールのスイッチ・MCP・外部 API の接続・上限。`AI_CHAT_CODE_SANDBOX` はインストーラも読む) |

## AI-Router につなぐ

RAG-System は AI を動かしません。LLM・埋め込み・OCR・顔認識・CLIP・文字起こし・読み上げ・音源の分離・高解像度化・画像と音楽の生成・チャットのループとそのツールは、別のサーバー **AI-Router** が持ちます (リポジトリ [sskrc/ai-router](https://github.com/sskrc/ai-router)、非公開)。AI-Router は**別のコンテナ**に入れます (同じホストでも別の機械でもよい)。インストーラも GPU の判別もモデルの取得も AI-Router の側にあり、このリポジトリのセットアップには、1 台に両方を入れる道はありません。

この設定が受けるのは、つなぐ先だけです。

| 設定 | 意味 |
| --- | --- |
| `AI_ROUTER_URL` | AI-Router の URL。空なら AI の機能なし (ファイル・写真・変換・字句の検索は動く) |
| `AI_ROUTER_TOKEN` | RAG-System が AI-Router に出すトークン (`air_...`)。AI-Router のインストーラが `rag-system` の名前で作ったもの |
| `AI_ROUTER_WORKER_TOKEN` | 索引のワーカー (rag-index) が出すトークン。`rag-index` の名前で作った、インデックスが呼ぶモデルだけを使える別のトークン。空なら、索引の AI の段は待つ (`AI_ROUTER_TOKEN` は使いません) |
| `AI_ROUTER_ALLOW_PLAINTEXT` | URL がほかの機械の平文の `http://` のときだけ true |

- **RAG-System は、このトークンで使えるものを AI-Router に尋ね (`GET /v1/capabilities`)、AI の機能 (チャット・検索の AI の段・ジョブ・設定の画面の AI の表示) を、答えのとおりに出します。** URL が空、または届かないときは、AI の機能だけが出ず・止まり、ほかは動きます
- ほかの機械の AI-Router に**平文の `http://` を書くと、設定の検査が断ります** (トークンと、利用者が AI に送る内容が暗号化されずに流れるため。同じ機械の `127.0.0.1` は除く)。`https://` を書くか、TLS の無い閉じた LAN を信頼するときだけ `AI_ROUTER_ALLOW_PLAINTEXT = true` で許します
- どのモデルを何に使うか (チャット・キャプション・字幕の翻訳・入力の候補) は `AI_ASSIGNMENTS`、チャットが出すツールの方針は `AI_TOOL_POLICY` です。モデルの表 (エンドポイント) と束は AI-Router のもので、AI-Router の管理画面で作ります
- 設定を書き換えたら `./async-setup.sh apply-config` で当て直します (バックエンドが再起動します)

AI-Router のコンテナの作り方・トークンの作り方 (`./ai-router-setup.sh tokens --env`)・GPU の扱いは AI-Router のリポジトリの文書 (`docs/connect-rag-system.md`) にあります。

**同じホストの別の LXD コンテナ同士** (dev の確認で使った経路、2026-11-07): AI-Router の側が、公開のアドレス (`PUBLIC_BIND_ADDRESS`) を LXD のブリッジのゲートウェイ (`lxdbr0` のアドレス。下の例では `192.0.2.1`。`lxc network get lxdbr0 ipv4.address` で見る) にして、LXD の proxy をそこで待たせます。RAG-System の設定は、その URL と平文の許可だけです。経路の設定は AI-Router の側の `PUBLIC_BIND_ADDRESS` 1 つで、RAG-System のインストーラは LXD のネットワークも proxy も nftables も触りません。

```toml
# AI-Router の設定: [deploy]
PUBLIC_BIND_ADDRESS = "192.0.2.1"
# RAG-System の設定 (rag-dev.toml): [ai]。トークンは AI-Router のインストーラが出したもの (値は記録・ログ・git に残さない)
AI_ROUTER_URL = "http://192.0.2.1:28190"
AI_ROUTER_ALLOW_PLAINTEXT = true   # ブリッジの中だけの平文
AI_ROUTER_TOKEN = "..."
AI_ROUTER_WORKER_TOKEN = "..."
```

`127.0.0.1` を書くと、RAG-System のコンテナ自身を指して届きません。ほかの機械の AI-Router は、TLS を終端するプロキシの `https://` の URL を書きます。

## チャットとコードの実行

チャットのターンのループ・組み込みのツール・MCP・外部 API の接続は、RAG-System のバックエンドの中で動きます。つなぐ先の設定は AI-Router の分だけです。チャットの設定は `AI_CHAT_*` で、管理者の設定画面の「チャット」の節で変えます (一覧は [settings-reference.toml](settings-reference.toml)。変えたらバックエンドを再起動します)。

- **`run_code`** は、`AI_CHAT_CODE_SANDBOX` が true (既定) のとき、インストーラが gVisor (`runsc`)・像 `rag-sandbox-code:1`・仲立ち `rag-sandbox-broker` (設定 `/etc/rag-system/sandbox-broker.toml` と 2 つのユニット) を入れます。false にすると入れません (記録は [ai-chat-move-back-c7-2026-11-20.md](AI/prs/ai-chat-move-back-c7-2026-11-20.md))。
- **yt-dlp** は `install_yt_dlp` が入れ、`AI_CHAT_YT_DLP = true` で出ます。
- **ブラウザ**の道具は、サーバーで利用者ごとに閉じ込めて動かす Chromium (Chrome for Testing の `chrome-headless-shell`) を使います。`install_browser` が固定した版を sha256 で確かめて `/opt/rag-system-browser/` に入れ、依存のライブラリと日本語のフォント (`fonts-noto-cjk`) も入れます。ブラウザの uid は nft で出口の中継 (`127.0.0.1:18412`) にしか送れません。止めるまでの分・同時の数・メモリは `FS_BROWSER_IDLE_MINUTES`・`FS_BROWSER_MAX_RUNNING`・`FS_BROWSER_MEMORY_MB` です。


## ループバックの守り

コンテナの中では、ループバックで鍵なしに待つ口へ繋げる利用者を nftables で絞ります。変換器のパーサが乗っ取られても、ほかのサービスを足がかりにされないようにするためです (security-review-2026-10-07.md SC-24、security-review-2026-10-10.md SD-89・SD-90)。`rag-loopback-guard.service` が `/etc/rag-system/loopback-guard/static.nft` を読み込みます。

| 口 | 繋げる利用者 |
| --- | --- |
| 変換器の uid (3000000〜3004095) | ループバックの外へは何も送れない (`meta skuid 3000000-3004095 oifname != lo drop`) |
| Authentik の 9000・9443 (ブリッジ上のアドレスも) | root (docker-proxy)・caddy |
| Caddy の LXD proxy 用の口 (18401・18402) | root |
| Caddy のアプリの口 (`APP_SERVICE_PORT` と 18401)。無認証になれる構成だけ | ループバックと Docker のブリッジ。LXD のブリッジ側 (eth0) からは繋げない |
| バックエンドの口 (`FS_API_PORT`、既定 3000)。無認証になれる構成だけ | root・caddy・rag-index。変換器・dev のビルドと Vite は繋げない |
| Caddy のアプリの口 (`APP_SERVICE_PORT`)。無認証になれる構成だけ | root (LXD の proxy・バックエンドの Office への呼び出し)。Docker のブリッジからの Collabora の戻りは、この規則の外 |

表を読み込めなかったときは、サービスを黙って開けたままにせず、セットアップを止めます。利用者の uid はセットアップのときに書くので、利用者を足したら `apply-config` で書き直します。規則の入れ替えは 1 回の読み込みで済み、その間も規則は途切れません。バックエンドと Caddy は、このユニットが動いていないと起動しません (手で `systemctl restart rag-loopback-guard` とすると、2 つも起動し直されます。規則だけなら `reload` を使います)。

Caddy の公開のポート (`APP_SERVICE_PORT`・`AUTHENTIK_SERVICE_PORT`) は、PROXY ヘッダを読みません。LXD の proxy は送信元を PROXY ヘッダで渡しますが、その先は 18401・18402 の専用の口で、ここだけが 127.0.0.1 からのヘッダを読みます。この 2 つの番号を公開のポートに使うと、セットアップが止まります。

コンテナの Caddy は、コンテナの全アドレスで待ちます。無認証の構成 (`FS_AUTH_ENABLED = false`) では、届いた要求がすべて管理者の要求になります。LXD のブリッジ (`lxdbr0`) にはホストのインターフェースがあるので、ホストのどの利用者も、同じブリッジの別のコンテナも、コンテナの eth0 のアドレスへ直に繋げます。`PUBLIC_BIND_ADDRESS` をループバックにしても、これは塞がりません (security-review-2026-10-10.md SD-40)。そこで、無認証になれる構成 (`PUBLIC_BIND_ADDRESS` がループバックか、`ALLOW_NO_AUTH_REMOTE = true`) では、アプリの口 (`APP_SERVICE_PORT` と 18401) への接続を、ループバックと Docker のブリッジ (`docker0`・`br-*`) からのものに限ります。LXD の proxy はコンテナの中のループバックから繋ぐので、通常の経路は変わりません。Collabora が文書を読み書きしに戻ってくる経路 (Docker のブリッジのゲートウェイ) も通ります。Caddy を 127.0.0.1 だけで待たせると、この経路が切れて Office が動かなくなるので、そうはしていません。ループバック以外のアドレスで、`ALLOW_NO_AUTH_REMOTE` も無い構成は、無認証にならないので、この規則は入りません (サインインが守ります)。

無認証の構成では、バックエンドも、Caddy を通った要求だけを管理者として通します。Caddy は、バックエンドへ中継する要求に `X-Rag-Proxy` (`FS_PROXY_SECRET`) を付けます。バックエンドはこの鍵が合った要求にだけ、無認証の管理者を与えます。鍵のない要求と、`FS_PROXY_SECRET` を持たない配置は 403 です。バックエンドの口 (3000) は、同じコンテナのどの利用者にも繋げるので、鍵がなければ、変換器や dev のビルドで動いたコードが、資格情報なしで管理者になれました (security-review-2026-10-12.md SE-14)。上の表の 2 行は、その前に、繋げる利用者を落とします。したがって、無認証の dev では、バックエンドの口 (3000) へ root 以外が直に curl すると、接続を断られます。root が curl しても、鍵がなければ 403 です。dev の Vite の口から API を使う経路 (Vite はバックエンドへ鍵なしで中継する) も、同じく通りません。API は Caddy の口 (`APP_SERVICE_PORT`) を通してください。

設定画面の認証のスイッチも、同じ条件で動きます。有効な認証を無効に切り替えられるのは、無認証になれる構成だけです。そうでなければ 403 で断ります (`FS_NO_AUTH_ALLOWED`、セットアップが書きます)。`FS_AUTH_ENABLED` は、書かなくても、既定値ではなくセットアップの値として毎回優先されます。画面で切った値は、再起動やセットアップのやり直しで、セットアップの値に戻ります (security-review-2026-10-10.md SD-49)。

## GPU 対応

RAG-System の GPU は動画の変換のためだけです (AI の GPU は AI-Router のコンテナのものです)。

- LXD — NVIDIA / AMD / Intel GPU を検出して CDI デバイスとしてパススルー (`ENABLE_GPU`)。GPU を足したり外したりしたら、セットアップを流し直してください (構成が変わるので、コンテナが 1 度止まって起動し直します)
- ffmpeg — 変換のハードウェア加速は、NVIDIA なら CUDA (NVENC)、AMD と Intel ならその GPU の描画ノードで VAAPI を、バックエンドが実際に動かして確かめてから使います (`RAG_FFMPEG_HWACCEL`)。GPU の一覧を別に調べるファイルはありません

## 固定した版とハッシュの更新

セットアップが root で取得して実行するものは、版と sha256 を固定しています (Docker のイメージはダイジェスト、apt のリポジトリは鍵の指紋)。
上流の配布元が書き換えられても、固定した値と合わなければ、セットアップはそこで止まります。
版を上げるときは、値を取り直してコミットし、セットアップを流し直します。
値は公式の配布元から取り、できれば 2 か所 (GitHub のリリースの digest と `sha256sum.txt` など) で突き合わせます。

| 対象 | 固定している場所 | 値の取り方 |
| --- | --- | --- |
| Docker のイメージ | settings_table の `QDRANT_IMAGE` `COLLABORA_IMAGE` `AUTHENTIK_IMAGE` `AUTHENTIK_POSTGRES_IMAGE` の既定値 | `docker buildx imagetools inspect <イメージ>:<タグ>` の `Digest:` (アーキテクチャごとの像を束ねた索引のダイジェスト)。`<イメージ>:<タグ>@sha256:<ダイジェスト>` の形で書く |
| LDAP のアウトポストの像 | settings_table の `AUTHENTIK_OUTPOST_IMAGE` (タグ) と `AUTHENTIK_OUTPOST_IMAGE_DIGEST` (ダイジェスト) の既定値 | 下の手順 |
| rustup | `setup/container/10-packages.sh` の `RUSTUP_INIT_VERSION` と `RUSTUP_INIT_SHA256` (x86_64・aarch64) | `https://static.rust-lang.org/rustup/archive/<版>/<target>/rustup-init.sha256` |
| apt のリポジトリの鍵 | `setup/container/10-packages.sh` の `CADDY_REPO_KEY_FINGERPRINT` `DOCKER_REPO_KEY_FINGERPRINT` `GVISOR_REPO_KEY_FINGERPRINT` | 配布元の文書に載る指紋と、取った鍵の `gpg --show-keys <鍵のファイル>` の指紋が同じこと。鍵のファイルには、その鍵 1 つだけが入っていなければならない |
| チャットのブラウザ (Chromium) | `setup/container/10-packages.sh` の `RAG_BROWSER_VERSION` と `RAG_BROWSER_SHA256` (linux64・linux-arm64)。`THIRD_PARTY_NOTICES.md` の版と sha256 も合わせる | `https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions.json` の Stable の版。zip は `https://storage.googleapis.com/chrome-for-testing-public/<版>/<platform>/chrome-headless-shell-<platform>.zip` で、`sha256sum` を取る。もう 1 か所は Playwright の写し `https://cdn.playwright.dev/builds/cft/<版>/<platform>/chrome-headless-shell-<platform>.zip` (同じ大きさ・同じ sha256 であること)。**ページを描くプログラムなので、Stable が進んだら上げる** (古い版は知られた穴を持つ) |
| `run_code` の像の土台 | `deploy/code-sandbox/Dockerfile` の `FROM` のダイジェスト (中の Python のパッケージは `scripts/hashed-locks.py`) | Docker のイメージと同じ |
| pnpm | リポジトリ直下の `package.json` の `packageManager` (`pnpm@<版>+sha512.<16 進>`。リポジトリは pnpm の workspace で、版はここだけに書く) | `npm pack pnpm@<版>` で取った tarball の `sha512sum`。`npm view pnpm@<版> dist.integrity` (base64) と同じ値であることを確かめる |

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
