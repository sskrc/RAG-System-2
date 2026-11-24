# MCP のサーバーごとの uid とネットワークの封じ込め (段 RS5、2026-11-14)

> **写し** (2026-11-24、Issue #1): `sskrc/ai-chat` の `docs/AI/prs/chat-product-split-rs5-2026-11-14.md` (main 1e2797ba)。このリポジトリのコードがこの名前で指すので、元のリポジトリを廃止しても読めるように取り込んだ。中の名前・パス・「このリポジトリ」は、書いた日の `ai-chat` のもの。相対リンクは元のリポジトリの中を指すので、リンクを外して行き先を文字で添えた。


★ の段 (安全に関わる)。最初の版を読むだけの子がレビューし (使い捨てのコンテナの実機と変異 16 個)、その指摘 (下の「レビューの指摘と直し」) を直して `72ae2fc` でコミットした。2 回目のレビュー (Opus) の指摘 (「2 回目のレビューの指摘と対応」) は、続きのコミットで直した。方針の RS5 の行の ✅ は付けていない (親が付ける)。

方針は AI-Router の [chat-product-split-2026-11-07.md](https://github.com/sskrc/ai-router/blob/main/docs/AI/plan/open/chat-product-split-2026-11-07.md) の RS5 の行と、その元の要求 [ai-router-security-fixes-remaining-2026-11-02.md](https://github.com/sskrc/ai-router/blob/main/docs/AI/plan/open/ai-router-security-fixes-remaining-2026-11-02.md) の RS-5 (MCP) の項 (調査の側は [ai-router-security-review-2026-11-01.md](https://github.com/sskrc/ai-router/blob/main/docs/AI/research/done/ai-router-security-review-2026-11-01.md) の RS-5・RS-18)。前の段は chat-product-split-i1-2026-11-12.md (`chat-product-split-i1-2026-11-12.md`) (インストーラ。「RS-5 は別の段」・「I2 で見ること」の Chromium 型)・chat-product-split-b1-2026-11-08.md (`chat-product-split-b1-2026-11-08.md`) (変換の子の束と封じ込め・名前)・chat-product-split-c3-2026-11-08.md (`chat-product-split-c3-2026-11-08.md`) (root のときだけ封じ込められる)。利用者向けは docs/setup.md (`../../setup.md`) の「MCP のサーバー」。

## 前の状態

I1 の記録 (実機で確かめたもの) と、この段で読んだコードによる。**この段で前の版を実機に入れ直しては測っていない** (測ったのは新しい版)。

- stdio の MCP のサーバーは、全部 1 つの利用者 `ai-chat-mcp` (`setpriv --reuid`) で動き、家 `/var/lib/ai-chat-mcp` (0700) も共有だった。1 つ乗っ取られると、ほかのサーバーの家 (パッケージの取得物・キャッシュ・鍵を置いたファイル) と `/proc/<pid>/environ` (PID の名前空間は RS-5 の前半で分けてあった) のうち、家が読めた。
- ネットワークは分けていなかった。束の uid ではないので、ループバックの番の `oifname != "lo" drop` に掛からず、LAN と `169.254.169.254` に出られた。
- seccomp・rlimit・cgroup の上限は、変換の子には付いていて、MCP の子には無かった。
- 寿命: 子の掃除 (`kill -9 -1`) は、1 つの利用者を共有していたので「最後のサーバーが済んだとき」だけだった。チャットサーバーが落ちたあとの残りを、起動のときに掃くものは無かった。
- HTTP と SSE の MCP のサーバー (`url` のもの) は子ではなく、チャットサーバー自身 (root) が MCP のライブラリ `rust_mcp_transport` のクライアントで呼ぶ。そのクライアントは `reqwest::Client::new()` (環境の proxy を読み、リダイレクトを追う) で、呼び手から渡せない (V1 へ送った項目)。

## 設計

### stdio のサーバー (子)

| 欄 | 中身 |
| --- | --- |
| uid | サーバーごとに 1 つ。束 `MCP_UID_BASE = 3,110,000` から 1,024 個 (3,110,000〜3,111,023。組の gid は uid と同じ番号で、ほかの組には入らない)。利用者 `ai-chat-mcp` は**廃止** (インストーラは作らない。互換の道は書かない) |
| 束の分け方 | 変換の子 (3,100,000〜3,104,095)・AI-Router と RAG-System の変換の子 (3,000,000〜3,004,095) と重ならない。RAG-System の `20-config.sh` が縛るのは UID_START ≤ 2,000,000 と GID_START ≥ UID_START + 100 万だけで、**GID_START に上限は無い**: LDAP の gid の範囲が 3,000,000 より下であることは検査では保証されない。同じ機械の運用で gid の範囲がこの束にかからないようにすることは、docs/setup.md に書いた (変換の子の束と同じ。レビューの 7 (b)) |
| uid の決め方 | **家 `/var/lib/ai-chat-mcp/<名前>` の持ち主が、そのサーバーの uid。** 家があれば持ち主、無ければ「どの家も持たず、ほかのプロセスも持たない」一番小さい束の uid を取り、家を作る (root の 0700 で作り、uid の持ち主にする: 作る途中で別の uid が入れない)。起こすたびに同じ uid なので、サーバーが家に残したものはそのサーバーのまま。家が束の外の持ち主・リンク・2 つの家が 1 つの uid、のときは断る。名前は `[A-Za-z0-9._-]` の 64 文字まで (先頭は `.` でない)。設定の検査 (`Config::parse`) で止める |
| 家の置き場 | `/var/lib/ai-chat-mcp` を root の 0711 にした (インストーラ `ensure_mcp_home`)。自分の家には名前で入れるが、ほかの家の一覧は見えず、入れもしない (別の uid の 0700)。サーバーを設定から消しても家は残る (運用者が消す) |
| 取り合い | uid ごとの `flock` (`/run/ai-chat/mcp-uids/<uid>`、変換の子の `converter-uids` と同じ形)。別のプロセス (試験・手で動かした 2 つ目) が同じ uid を取って、終わるときに相手の子を殺すのを防ぐ |
| 寿命 | **サーバーの寿命 = 接続の寿命。** `StdioRun::begin` が `McpLease::take(名前)` で貸し出しを取り、`McpConnection` が持つ。同じ名前の貸し出しは同じ uid で数え、**最後の貸し出しが落ちたとき**、その uid の全部を殺して cgroup を消し、取り合いを放す。接続が閉じる (使われないまま `mcp_idle_seconds`・つながりが切れた・定義が変わった・設定から外れた・チャットサーバーの終了)・起動に失敗した (`connect` の途中でも `run` が落ちる) のどれでも通る。ターンごとには殺さない |
| 殺し方 | ① サーバーの cgroup の `cgroup.kill` (核が cgroup の全タスクを一度に。fork 爆弾の途中のものも)、② その uid の `kill -9 -1` (cgroup が無い機械向け。変換の子と同じ `converter::kill_everything_of`、`base` で `Command` を持つのは `converter.rs` だけという番人を保つため `kill_everything_of_ids` を足した) |
| 孤児 | チャットサーバーの起動のとき (`prepare_converters` の中、変換の作業場所の掃除の隣)、家のある uid ごとに 2 の殺し方をする。ほかのプロセスが取り合いを持つ uid には触らない (`sweep_orphans`) |
| cgroup | ユニットが `Delegate=yes` のとき、`converters`・`main` の隣に `mcp` (タスク 2,048・メモリ **3G**・CPU 2 コア分。全部のサーバーの合計。3G はユニットの `MemoryMax` の既定 4G の中にチャットサーバー自身の分を残すため。ユニットの上限を上げる道もあるが、運用者の設定を変えずに済むほうを採った) を作り、サーバーごとに `mcp/<uid>` (タスク 1,024・メモリ 2G・CPU 1 コア分) を作る。サーバーは起動の前に自分で入る (シェルが root のうちに `echo 0 > cgroup.procs`。失敗すれば `set -e` でサーバーは起きない)。委ねられていない機械 (試験・手で動かす) では作らず、rlimit だけ |
| 名前空間 | マウント・IPC・PID (前からある) と、**ネットワーク**。`network = false` (既定) のサーバーは `unshare --net` の空のネットワーク名前空間 (ループバックも上がっていない。ユニットに `CAP_NET_ADMIN` が無いので上げられず、変換の子と同じ) |
| 自分の `/dev` | 前からある (`mcp-dev.*` を `/run/ai-chat` の下に組む)。足したもの: seccomp の写し `.seccomp` (下) |
| seccomp | 変換の子と同じ拒否表 (`converter_sandbox::seccomp::filter()` をそのまま。`mount`・`setns`・`io_uring`・`bpf`・`perf_event_open`・新しい user 名前空間ほか)。`setpriv --seccomp-filter` に渡す。**`setpriv` はフィルタを、uid を落とす前に (root のまま) 読む** (util-linux 2.41.3 を strace で見た: `openat(フィルタ)` → `PR_SET_SECCOMP` → `setresuid`。最初の版は「uid を落としてから読む」と誤って書いた)。元は起動のとき root が書く (`mcp_confine::seccomp_file`、root の 0600)。**起動の台本が `/run` を覆う**ので (下)、元のある `/run/ai-chat` が `setpriv` の時には見えない: 台本が覆う前に、サーバーの `/dev` の tmpfs に root の 0400 の写し `.seccomp` を置き、`--seccomp-filter=/dev/.seccomp` と書く (world-readable にする手間は要らなくなった)。サーバーの `/dev` に `.seccomp` が見えるが、サーバーの uid は読めない |
| `no_new_privs`・rlimit | `setpriv --no-new-privs`。rlimit は `prlimit` (root のまま `setpriv` の前に): プロセス 1,024・core 0・ファイル 128 GiB (変換の子と同じ数。シェルの dash に `ulimit -u` が無いため) |
| 環境 | 前からある (`env -u` でチャットサーバーの変数を名前で外す。値は引数に出さない)。**直したもの:** ユニットに `HTTP_PROXY`・`HTTPS_PROXY` を書いた (下) ので、これらの名前も `env -u` の対象になる。`network = true` のサーバーに渡す proxy の変数は、定義の変数と同じ道 (下の行) で渡し、定義が同じ名前を持っても proxy のものが勝つ (実機で見つけた最初の版の不具合: 大文字の 2 つが外されて、小文字だけ届いた) |
| 環境と起動の root の段 (レビューの 1) | 最初の版は、定義の `env` が最初の `/usr/bin/env` にそのまま渡り、`--chdir=<家>` も root の段が行い、台本が `mount`・`mkdir`・`mktemp`・`cat`・`chmod`・`ln`・`rmdir` を `PATH` で引いたので、定義に `PATH = <家>/bin:…` を書いたサーバーが、1 回目の起動で家に `mount` などの台本を置き、2 回目の起動で root としてそれを走らせた (`LD_PRELOAD`・`LD_LIBRARY_PATH` も同じ道で効く)。**直し:** root の段は `PATH=/usr/sbin:/usr/bin:/sbin:/bin` と作業ディレクトリ `/` で動く。定義の変数は `AI_CHAT_MCP_ENV_<名前>` の名前で運ばれる (`launch_environment`。root の段のプロセスは `PATH` も `LD_*` も定義のものを見ない)。`setpriv` で uid を落とした**あとの最後の段** (`STDIO_RESTORE`、`/bin/sh -c`) が、家に `cd` し、名前を検めた (`valid_env_name`) 定義の変数を元の名前に戻し、`PATH` は定義が書かなければ既定 (変換の子と同じ `/usr/local/sbin:…`)、`HOME` を家にして、`exec` する。定義のローダーなどの変数 (`LD_*`・`GCONV_PATH`・`LOCPATH`・`NLSPATH`・`HOSTALIASES`・`RES_OPTIONS`・`TMPDIR`) と変数名でない名前は `Config::parse` が断る (多層の防御)。チャットサーバー自身の変数の `env -u` は、root では定義が同じ名前を持っても外す (定義のものは最後の段が戻す。proxy の変数の不具合 (M9) と同じ型の誤りを避ける) |
| `/run` を覆う (レビューの 2) | 起動の台本が、`/dev` を重ねたあと、`/run` に空の読み取り専用の tmpfs を重ねる。`/run` の 0666 の Unix socket (名前解決の varlink `io.systemd.Resolve`・D-Bus・journal の `socket`/`stdout`/`dev-log`・snapd・polkit・ssh-unix-local・`systemd/notify` ほか) は、`network = false` のサーバーからも届き、名前解決で外へ聞けた (journal に偽の行も書ける)。stdio のサーバーは `/run` を要さない。**同じ穴は変換の子にもあった (B1 から)**: `MountPlan::enter` が、places を重ねる前に `/run` を tmpfs で覆い、`/run` の下の places (`/run/lock`・`/run/screen`) をその中に作り直して作業場所を重ね、最後に `/run` を読み取り専用に付け直す (AI-Router と指紋を共有する試験 `what_a_converter_leaves_in_ipc_goes_with_it` が `/run/lock` に書くので、これを残した)。変換の子 (ffmpeg・yt-dlp・画像の子) が `/run` を開く道は、コードに無い (`/run` を名指すのは、チャットサーバー自身が持つ uid の取り合いと、この覆いだけ。yt-dlp は `--proxy` で名前を中継に引かせる)。**yt-dlp と ffmpeg を実機で流しては確かめていない** (この機械は `AI_CHAT_YT_DLP = false`)。root の試験は、変換の子が `/run` に何も見ず書けないこと (`a_converter_does_not_see_run`) と、`/run/lock` が作業場所のままであることを見る |
| `/tmp`・`/var/tmp` (レビューの 3) | 起動の台本が、サーバーごとに 128 MiB の tmpfs (`nosuid,nodev`) を `/tmp` と `/var/tmp` に重ねる (`/dev/shm` はもともとサーバーごとの 128 MiB)。ユニットの `PrivateTmp` の `/tmp` は、全サーバーとチャットサーバーで共有だった。ページはそのサーバーの cgroup のメモリに数える。家は `/tmp`・`/var/tmp`・`/run` の下に置けない (`setup_constants` の試験が見る: サーバーは重ねたあとで家に入る) |
| 標準エラー (レビューの 4・2 回目の N1) | **捨てる。起動の最初のプロセスで**: 起動の最初のプロセスは `sh -c 'exec 2>/dev/null; exec "$@"'` (`STDIO_FIRST`、root でも root でなくても) で、それが `env` 以降を起こす。パイプの書く側がどこにも残らないので、ライブラリの読み手は EOF を見て抜ける。`rust-mcp-sdk` 0.10.0 の `client_runtime.rs` は標準エラーを `BufReader::lines()` で読み、(a) 1 行の長さに上限が無い: 改行を書かずに書き続けるサーバーで、チャットサーバーの RSS が 10 秒で 3.4 GB になり OOM で再起動した。(b) **読むループの `tokio::select!` の片方の枝が `transport.is_shut_down()` で、すぐ false で終わるので、パイプが開いたまま黙っている間、ループは毎回その枝を取って回り続ける** (`client_runtime.rs` 265〜299 行・`rust-mcp-transport` 0.9.1 `stdio.rs` 258〜261 行): stdio の接続 1 つにつきチャットサーバー自身が CPU を約 1 コア使う (RS5 の前からある。最初の版の `exec "$@" 2>/dev/null` は、パイプの書く端が root の段の `unshare` (サーバーの親) に残るので、読み手は EOF もデータも見ず、直らなかった)。行を 8 KiB で切る濾しを通す案もあったが、(b) は濾しでは直らず、F5 の方針 (サーバーの出すもの (秘密・URL・環境の値を含みうる) はログに出さない) に合うのは捨てることなので、捨てる。**root の台本の自分の失敗 (`mount` が通らないなど) も標準エラーに出ない**: 起動の失敗の診断は、どこにも出ない (出しても、既定の `AI_CHAT_LOG` が `rust_mcp_sdk`・`rust_mcp_transport` を切っているので、運用者には見えなかった: 失敗は MCP のやり取りの失敗 (管理画面の `error`) で分かる) |

### `network = true` と egress

- **チャットサーバーの MCP 用の egress proxy は 1 つで、口が固定** (`127.0.0.1:18411`、`MCP_EGRESS_PORT`。`EgressProxy::start_on` を足した。ポートが取られていれば起動を断る)。方針は変換の子の yt-dlp と同じ `public_web` (公開アドレスの 80 と 443 だけ・名前は proxy が引く・検めたアドレスに繋ぐ)。一番初めにそれを要るサーバー (`network = true` の stdio か、HTTP/SSE のサーバー) がつながるときに、プロセスの寿命で起こす。
- `network = true` の子は、ホストのネットワークに居て、環境変数 (`HTTP_PROXY`・`HTTPS_PROXY`・`ALL_PROXY` と小文字、Node の `NODE_USE_ENV_PROXY=1`) で proxy を指す。**環境の変数は礼儀で、外へ出るのを止めるのは nft**: uid の束は、`127.0.0.1` の proxy の口への TCP だけ送れる。

  ```
  meta skuid 3110000-3111023 ip daddr 127.0.0.1 tcp dport 18411 accept
  meta skuid 3110000-3111023 drop
  ```

  変換の子 (`oifname != "lo" drop`) より強い規則にした: ループバックのほかの口 (チャットサーバーの 8710・Caddy の 18410・`127.0.0.53` の名前解決 stub ほか) と UDP・IPv6 も、同じ束には閉じる。proxy の変数を読まないプログラムは、外へ出られず (迂回できず) つながらないだけ。**変換の子の yt-dlp の中継は 1 回ごとの口で、規則は `lo` の外へ出さないだけ** (口の数を規則に書けない) なので、yt-dlp と同じ道ではなく、口を固定した 1 つの中継にした。
- **中継の上限 (レビューの 5)。** 最初の版は、同時の接続・確立したトンネルの時限が無く、`127.0.0.1:18411` に接続を張り続けると fd が 27 秒で 18,071・CPU 約 180% になった。今は `EgressLimits` (既定): 同時に 256 本・1 つの接続元から 64 本 (接続元は、ループバックでは全部 `127.0.0.1` なので、`/proc/net/tcp` の自分の端の uid で数える。見つからなければアドレス)・上限を超えた接続は `503` で断る・頭 (最初の行) の時限は 30 秒から 10 秒・確立したトンネルは、どちら向きにも 120 秒何も動かなければ切る (`copy_bidirectional` は時限が無かった。両向きの動きを 1 つの時計で見る: 片方向だけの長いダウンロードは切らない)・1 本の寿命は 1 時間。AI-Router の写しとずれる (`start_on`・`EgressLimits`・`relay`。写しの指紋の表の試験と宣言は変えていない。`start` は `start_on(_, 0)`)。
- 規則の読み込みの検めをインストーラに足した (`start_loopback_guard`: 表に MCP の `drop` と `accept` が無ければ止める)。

### HTTP と SSE のサーバー (外のサーバーへのつなぎ) の判断

子ではないので、uid・名前空間・nft では囲めない。チャットサーバー (root) が `rust_mcp_transport` のクライアントで呼ぶ。そのクライアントは、`Client::new()` を 5 か所で作り、環境の proxy を読み、リダイレクトを追い、呼び手から渡せない (版 0.9.1 で確かめた: `client_sse.rs`・`client_streamable_http.rs`・`utils/http_utils.rs`・`utils/sse_stream.rs`)。選択肢:

| 案 | 中身 | 判断 |
| --- | --- | --- |
| **A. ユニットの環境で同じ中継に向ける + 向いていなければつながない** | ユニットに `HTTP_PROXY`・`HTTPS_PROXY` を同じ口で書く。ライブラリのクライアントはそれを読む (reqwest 0.12.28 は、クライアントを作るたびに環境の proxy を読む。最初の版の「最初のクライアントを作るときに 1 度だけ」は誤り)。チャットサーバーは、環境が中継を指していないとき (`HTTPS_PROXY` が違う・無い、`NO_PROXY` がある、**`REQUEST_METHOD` がある**: hyper-util 0.1.20 の `Builder::from_env` は、これがあると CGI のプログラムだと見て proxy の変数を全部捨てる。実機でユニットに足すと、最初の版の検めは通ったまま HTTP/SSE の MCP が proxy を通らずに直に出た) HTTP と SSE のサーバーにつながず (`library_proxy_problem`、起動のときのログと接続の失敗の文で言う)、チャットサーバー自身のクライアントは `no_proxy()` のまま。リダイレクトは中継が 1 つずつ検める (`127.0.0.1`・`169.254.169.254` への 302 は 403) | **採った** |
| B. ライブラリを置き換える (版固定の写しにクライアントを渡す穴を空ける) | `[patch.crates-io]` で `rust-mcp-transport` の写しを `vendor` に置き、`Client::new()` を渡されたクライアント (`EgressClient`) にする。変える所は 5 行ほど | 採らなかった。**終わりの形としてはこちらのほうが明示的** (環境に頼らない・リダイレクトの試験が単体で書ける)。ただし第三者のクレート (約 2 千行) の写しと、その差分を持ち続けることになり、`/vendor/` は git の外・資産の配り (`assets-dist.py`) の形が決まっていない。親の判断を仰ぐ項目 |
| C. HTTP と SSE のサーバーを持たない | stdio の橋 (`mcp-remote` など) を `network = true` で使ってもらう | 採らなかった: 公開の機能を落とす決めで、橋も npm の取得物を子で動かすことになる |
| D. チャットサーバーに中継の口を足して、ライブラリにはそこを指させる | 各サーバーの URL をループバックの口に写す HTTP の中継 | 採らなかった: SSE の `endpoint` イベントが絶対 URL を運びうるので、ストリームを書き換える中継が要る。A の中継 (CONNECT・絶対形式) のほうが小さい |
| E. uid・nft で落とす | チャットサーバーは root で、AI-Router・外部 API にも出るので、uid では分けられない | 不可 |

A の限り: 環境変数が 1 つ書き換わるだけで外れる (ユニットを書いた運用者の側のものなので、攻撃者の側ではない) ことと、LAN の中の HTTP の MCP のサーバー (中継は公開アドレスだけ) が使えなくなること。後者は docs/setup.md に書いた。`network` は stdio のサーバーのものなので、`url` のあるサーバーに `network = true` と書くと設定が読めない。

### インストーラ・設定・画面

- `setup/constants.json`: `AI_CHAT_MCP_USER` を消し、`AI_CHAT_MCP_UID_CLAIMS`・`AI_CHAT_MCP_UID_FIRST`/`LAST`・`AI_CHAT_MCP_EGRESS_PORT` を足した。プログラムの定数との一致を `scripts/tests/test_setup.py` が見る。
- `50-users.sh`: `ensure_mcp_user` → `ensure_mcp_home` (利用者を作らず、`/var/lib/ai-chat-mcp` を root の 0711 に)。
- `85-loopback-guard.sh`: 上の 2 行と、読み込みの検め。`92-ai-chat.sh`: ユニットの `Environment=HTTP_PROXY`・`HTTPS_PROXY`。インストーラは環境変数を読まず、秘密を引数に出さない決めのまま (足したのは定数と規則だけで、秘密は何も無い)。
- 設定: `[harness.mcp_servers.<名前>]` に `network` (真偽、既定 `false`)。名前の検査・`network` が真偽であること・`url` のサーバーに `network = true` を書けないこと (`Config::parse`)。
- 管理画面: `GET /v1/admin/mcp` の各サーバーに `network` (型 `AdminMcpServer`、`admin.generated.ts` を作り直した)。`apps/chat-admin` の MCP の画面に stdio のサーバーの「公開の Web に出られる / ネットワークなし」の札 (読むだけ。`mcp_servers` を増やすのは確認が要る危険な欄のまま)。
- 文書: `docs/setup.md` (「MCP のサーバー」「動かせるもの・動かせないもの」ほか)・README・`ai-chat-deploy.toml.example`・`config.rs` の冒頭の例。

## レビューの指摘と直し

最初の版 (上の設計のうち、「レビューの N」と書いたところより前の形) を、読むだけの子が使い捨てのコンテナの実機と 16 個の変異で調べた。報告の事実は、直す前に自分でも再現した (1: 悪意のある `PATH` の台本・2: socket の `connect` と DNS・3: `/tmp` の共有・4: stderr の 3.4 GB・5: 3,000 接続・6: `REQUEST_METHOD`・9: 200 本の CPU)。

| 指摘 | 直し |
| --- | --- |
| 1 起動の root の段が、定義の環境と家の cwd のまま動く | 直した (設計の「環境と起動の root の段」)。試験 `a_definitions_path_and_loader_variables_do_not_reach_the_root_stages` (悪意のある `PATH` に、台本が使う全部のコマンドの偽物を置き、2 回起こす。root の段は 1 つも走らせず、サーバーは定義の `PATH` で自分の uid・家で動く。`LD_PRELOAD` の定義が root の段で読まれた形跡 (`cannot be preloaded`) も無い)・`Config::parse` の試験・変異 R1〜R3・R23。実機: 同じ台本 (`PATH = <家>/bin:…`、サーバーが自分の家に `mount` ほか 19 個の偽物を置く) で、1 回目も 2 回目も `/run/ai-chat/pwned-*` は 0 |
| 2 `network = false` でも何にもつながらないは成り立たない (`/run` の socket・DNS) | 直した (設計の「`/run` を覆う」)。変換の子にも同じ覆い。文書の「何にもつながりません」を「ネットワークを通してはどこにもつながりません」にし、残る道 (`network = true` の abstract socket) を書いた。「ほかは 0660 以下で守られる」は削り、`/run` を覆うと書き直した。試験・変異 R4・R10・R21。実機: varlink・dbus・journal の 3 つ・snapd・polkit・ssh-unix-local・`systemd/notify`・`systemd/private`・`udev/control` ほか 13 の socket が全部 `no such file`・`/run` の一覧は空・`resolvectl statistics` の Total Transactions は 78 のまま 78 (全部のサーバーを起こし、`gethostbyname`・`127.0.0.53` への UDP・varlink を試したあと) |
| 3 `/tmp`・`/var/tmp` が全サーバーとチャットサーバーで共有 | 直した (設計の「`/tmp`・`/var/tmp`」)。試験 `a_server_has_no_run_and_tmp_of_its_own_and_a_failed_step_starts_nothing`・変異 R5。実機: 各サーバーの `/tmp` は自分のファイル 1 つだけ・`tmpfs 131072K` |
| 4 stderr の 1 行に上限が無く、チャットサーバーが OOM で落ちる | 直した: **捨てる** (理由は設計の「標準エラー」)。試験 `a_servers_stderr_is_thrown_away` (root でも、そうでなくても)・変異 R6・R6b。実機: 改行なしで 64 KiB を書き続ける台本のサーバー (`flood`) を起こして 15 秒、チャットサーバーの RSS は 14 MB → 18 MB・再起動 0 |
| 5 egress proxy に同時接続の上限もトンネルの時限も無い | 直した (設計の「中継の上限」)。試験 `connections_past_the_limits_are_turned_away`・`a_tunnel_that_is_idle_or_too_old_is_ended`・変異 R7〜R8b。実機: 3,000 本を root から開き続けると、チャットサーバーの fd は 16 → 82 (上限の 64 + 少し) で止まり、2,776 本は `503` で断られ、`/healthz` 5 回は 0.076 秒、頭の時限の 10 秒のあと fd は 16 に戻った |
| 6 `library_proxy_problem` が `REQUEST_METHOD` を見ない・ライブラリのクライアントが本当に環境の proxy を通ることの試験が無い | 直した: `REQUEST_METHOD` を検めに足し、`reqwest` の読み方の記録の誤りを直し、試験 `the_librarys_http_clients_go_through_the_environments_proxy` (偽の proxy を立て、ライブラリの `streamable_http` と `sse` のクライアントを `http`・`https` で 1 回ずつ動かして、`POST http://…`・`GET http://…`・`CONNECT …:443` が proxy に届くことを見る。何かが proxy を外れて出れば落ちる)・変異 R9。実機: ユニットに `REQUEST_METHOD=GET` を足すと、起動のログと管理 API の `error` が「REQUEST_METHOD is set」で断る |
| 7 (a) 文書・コメントの誤り: setpriv の順序 | 直した (設計の seccomp の行・`mcp_confine.rs`・`mcp.rs` のコメント)。strace の事実どおり、root のまま読む。ただし `/run` を覆うので、元をそのまま渡すことはできず、`/dev` に root の 0400 の写しを置く形にした |
| 7 (b) RAG-System の gid の範囲 | 直した (設計の束の行・コメント): 検査で保証されない |
| 7 (c) abstract socket を閉じる方法 | 直した (「残ること」): Landlock の `LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET` で塞げる (レビュー役が実機 (カーネル 7.0・ABI 8) で確かめた: プール uid から root の abstract のリスナーへの接続が、無しなら `CONNECTED`、有りなら `EPERM`・18411 への TCP はそのまま)。`setpriv` 2.41 は fs しか扱えないので、閉じる処理は小さな補助が要る。**V1 へ** |
| 7 (d)(e)(f) コメント・README | 直した: `mcp_confine.rs` の規則の書き方 (`drop` + 1 つの `accept`)・README の「proxy の変数を読みません」(`mcp_confine` が見ることを書いた)・`env.rs` の冒頭・README の `GET /v1/admin/mcp` の欄に `network` |
| 8 試験の質 (X1・X2・X3・X4・X5・X7・X10・X11・X21・P3・揺れ・家が溜まる・本番の uid) | 直した (下の「試験」)。変異 R15 (X1)・R13 (X2)・R12/R12b/R11 (X3)・R14 (X4)・R16 (X5)・R17 (X7)・R18 (X10)・R19 (X11)・N6 (X21)・N7 (P3)・R20 (本番の束) |
| 9 `mcp` の CPU の上限が無い・`mcp` の 3G | 直した (設計の cgroup の行): `cpu.max` をサーバーごとに 1 コア分・`mcp` 全体で 2 コア分 (`cpu` の controller は、`subtree_control` に足す。無い機械では足さず、tasks とメモリの上限だけ)・`mcp` のメモリを 3G に (ユニットの上限を上げず、チャットサーバー自身の分を残す側を採った)。実機: `mcp/*/cpu.max = 100000 100000`・`mcp/cpu.max = 200000 100000`・`mcp/memory.max = 3221225472`。8 本回し続ける台本 (`spin`) は、サーバーの cgroup の CPU 92% (1 コア分以内) で、`/healthz` は 0.2〜4.6 ms (最初の版は最大 140 ms) |
| 10 `Drop for McpLease` が std の Mutex を持ったまま最大 10 秒止まる | **直さない** (V1 へ・「次の段へ」)。理由: `Drop` は接続を閉じる非同期の道 (`close`) と `McpConnection` の `Drop` から来て、殺しは `cgroup.kill` が数ミリ秒、`kill -9 -1` の子が最大 10 秒 (`run_blocking` の時限)。tokio のワーカーを塞ぐのは確かで、`spawn_blocking` に出す形に直すなら、`Drop` から呼ぶ同期の道と終了時の道 (ランタイムが畳まれる途中) の両方を試験で押さえる必要がある。この段の範囲を越える |
| 11 `extract_servers` が別名と入れ子を受ける | **消した**: `{"mcpServers": {…}}` だけを受ける (チャットサーバーが `[harness.mcp_servers]` から作る形はこれだけ。`servers` と、素の連想配列は、`Config::parse` の検査 (名前・`network`・変数) を通らずに入る道だった)。サーバーの定義の中の別名 (`endpoint`・`allowTools` ほか) は MCP のクライアントの設定の形で、`Config::parse` が `endpoint` も検めるので残した |
| 12 proxy が `[::ffff:0:7f00:1]` を公開のアドレスと見る | **直さない** (A1・AI-Router へ): AI-Router の写しも同じで、`is_public_address` は指紋の表の試験が固定している。SIIT の無い機械では無害。両方の写しで一緒に直す (`::ffff:0:0/96` の扱い) |

## 2 回目のレビューの指摘と対応

2 回目のレビュー (Opus・読むだけ・使い捨てのコンテナの実機つき) は、1 回目の指摘 1・2・3・5・6・9・11 がコードと実機の両方で塞がっていたと確かめた。新しく出たものは次のとおり。報告の事実は、直す前に自分でも再現した (N1: 試験が root で落ちる・実機で 5 つで 2,286 ticks/10 秒。N2: 14,000 行の `/proc/net/tcp` で 1 回の読みが 20 ms)。

| 指摘 | 直し |
| --- | --- |
| **N1 (重い) stdio の接続 1 つにつき、チャットサーバー自身が CPU を約 1 コア回し続ける** | **直した** (設計の「標準エラー」の行)。原因は `rust-mcp-sdk` 0.10.0 の標準エラーの読み手のループ (`select!` の片方の枝 `is_shut_down()` がすぐ false で終わる)。RS5 の前からあり、最初の版の `2>/dev/null` (最後の段) でも消えなかった (パイプの書く端が、サーバーの親の `unshare` に残る)。**起動の最初のプロセス** を `sh -c 'exec 2>/dev/null; exec "$@"'` にして、書く側を残さない (別の案: 最後の段で FD を閉じる・パイプを `unshare` に持たせない — 取れない: パイプの書く端は、起動の最初のプロセスだけが作る。B 案 (ライブラリの写し) なら根本から直るが V1)。試験 `an_idle_connection_takes_no_cpu_of_the_chat_server` (current-thread の runtime で、ライブラリのタスクは試験のスレッドで走る: そのスレッドの CPU 時間が 3 秒で 30 ticks (0.1 コア) 以下)。**root でだけ落ちる**: root でないときは `exec` が連なるので書く端が残らない。試験は root でないと変異を見られない (`unshare` を挟まないので): root の試験 (コンテナ) で、直す前に **257 ticks/3 秒** で落ちるのを確かめた。実機 (idle だけの台本のサーバー 5 つ): **直す前 2,286 ticks/10 秒 (約 2.3 コア)・直した後 1 tick/10 秒**。サーバー 10 個 (idle 5・net 1・iso-off・iso-on・evil・flood) を起こしても 0 ticks/8 秒・RSS 17.8 MB。変異 Q1〜Q3 |
| **N2 中継の uid ごとの数えが、accept のたびに `/proc/net/tcp` を丸ごと同期で読む** | **直した**: 4 つ組を指定して 1 本だけ引く **`NETLINK_SOCK_DIAG`** (`inet_diag` の 1 ソケット照会。`idiag_uid` を読む) にした (`client_key`・`socket_uid`)。`spawn_blocking` に出す案は、読む量が変わらず (1 回 20 ms、毎 accept)、数と時間の上限を別に持たねばならないので採らず、**量が変わらない道** を選んだ。実機 (コンテナ、`TIME_WAIT` で `/proc/net/tcp` を約 14,000 行にして): 中継の 1 回の読み **20.2 ms** (直す前のコードの読み方そのもの。レビューの測定 (50,010 行で 119 ms・別の uid の 599 本/秒 → 4 本/秒・`/healthz` 51 ms))。直した後は、別の uid が中継に 1 行送る繰り返しが **無負荷 9,351・9,343 本/秒、表が大きい間 9,740・9,367・5,908 本/秒**、`/healthz` は 0.1 ms のまま。単体の試験 `a_clients_uid_is_looked_up_by_its_connection_and_costs_the_same_with_a_big_table` (15,000 の TIME_WAIT を作り、1 回の照会が 5 ms 未満: 直す前の読み方は 20 ms 以上で落ちる)・root の `clients_of_different_uids_are_counted_apart`。変異 Q4〜Q6 |
| N5 最後の段の変数名のぶつかり (`AI_CHAT_MCP_ENV_X` と `X`・`home`・`__n`・`__v`) | **直した**: `Config::parse` と起動 (`stdio_launch`) が、`AI_CHAT_MCP_` で始まる名前と `home`・`__n`・`__v` を断る (`reserved_env_name`)。試験 `a_launch_refuses_names_and_uids_it_should_not_use`・`an_mcp_servers_variables_are_plain_and_not_the_loaders`。変異 Q13・Q14・N11 |
| N6 (a) HIDE のループのグロブ | 直した: 台本の先頭を `set -euf` に。試験 `a_hidden_place_is_a_name_and_not_a_pattern`。変異 Q17 |
| N6 (b) 起動のログの「killed uids=N」が家のある uid の数 | 直した: 実際に何かが走っていた uid だけを殺して数える (`has_processes`: 走っていなければ `setpriv` も起こさない)。文言も直した。試験 (X1 の試験に「何も走っていない uid は数えない」)・変異 Q18 |
| N6 (c) `library_proxy_problem_here` の呼び出しが `cfg(not(test))` の枝にだけあり、消しても分からない | 直した: `connect` は `connect_with` に、確認の関数を渡す形にした (試験が自分の確認を渡せる)。試験 `an_http_server_is_not_connected_where_the_environment_has_a_problem`・番人 `connect_asks_the_real_check_of_the_environment` (production の行が本物を呼ぶこと)。変異 Q19・Q20 |
| 試験の穴 (MU1・MU15・MU2・MU3・MU5・MU6・MU11・MU7・MU8・MU9) | **全部塞いだ**: MU1・MU15 = `clients_of_different_uids_are_counted_apart` (root: uid を 2 つ使う。変異 Q4・Q5)・MU2 = `a_client_that_sends_no_head_is_turned_away` (頭の時間を `EgressLimits` に入れた。変異 Q7)・MU3 = `a_tunnel_that_only_carries_a_download_is_not_ended_as_idle` (Q8)・MU5 = `a_proxy_variable_in_either_spelling_that_is_not_ours_is_a_problem` (`HTTPS_PROXY` と `https_proxy` のどちらが違っても問題。Q9)・MU6 = `a_directory_of_a_uid_outside_the_pool_is_no_home` (Q10)と、`stdio_launch` が束の外の uid の貸し出しを断ること (`McpLease::forged`。Q11)・MU11 = 家の置き場の group の書き込みを断る試験 (Q12)・MU7 = 変数名を起動で検める試験 (Q13)・MU8 = `/run` が 0555・読み取り専用であること (Q15)・MU9 = 値に `$`・バッククォート・`$(…)`・改行・引用符を入れ、`eval` されず、そのまま届き、`X` と `AI_CHAT_MCP_ENV_X` が混ざらない試験 (Q16) |

## 変えたパス

- `apps/backend-rs/base/src/mcp_confine.rs` (新): 貸し出し・家・取り合い・殺し方・孤児・cgroup・seccomp の写し・proxy の環境 (試験 11)。`lib.rs`・`setup_constants.rs` (`MCP_USER` を消し、`MCP_UID_CLAIMS`・`MCP_EGRESS_PORT`)・`converter.rs` (`mcp` の cgroup と `mcp_cgroup()`・`kill_everything_of_ids`)・`egress_proxy.rs` (`start_on`)・`env.rs` (`proxy_variable`)・`guards.rs` (`proxy_variable` を名指せるファイル)。
- `apps/backend-rs/harness/src/mcp.rs`: `McpServerSpec.network`・`stdio_launch` (貸し出しを受け取る・uid・`--net`・`prlimit`・seccomp・cgroup)・`STDIO_PRIVATE_DEV`・`StdioRun`・`mcp_egress`・`egress_problem`・`connect`。`testing.rs` (`Probe` の `networked`・`proxy`・`uid`・実際の pid を探す `pids`)・`guards.rs` (`STDIO_RUNS`・`STDIO_SWEEPS` の 2 つの static を消し、`EGRESS` を足した)。
- `apps/backend-rs/server/src/`: `config.rs` (検査・例)・`server.rs` (`sweep_orphans`・HTTP/SSE の環境の検め)・`admin.rs` (`network`)・`guards.rs` (`sweep_orphans` が起動の前に呼ばれること)。
- `apps/chat-admin/src/screens/mcp/McpScreen.tsx`・`locales/{en,ja}.json`・`apps/chat-types/src/admin.generated.ts`。
- `setup/`・`scripts/tests/test_setup.py`・`docs/setup.md`・`README.md`・`ai-chat-deploy.toml.example`。

## 試験

- 単体 (root が要らないもの): 名前の検査・uid の探し方・seccomp の写しが変換の子の表と同じ・proxy の環境と「ライブラリの環境」の検め (`mcp_confine`)・`network` の既定と署名・`network = true` のサーバーが proxy の変数を受け、`network = false` が受けない (チャットサーバー自身の `HTTPS_PROXY` があっても。実機で見つけた不具合の再現)・設定の検査 (`config`)・束が変換の子・AI-Router のものと重ならない・インストーラの規則と定数 (`test_setup.py`)。
- root が要るもの (そうでなければ `skipped(理由)` で戻る): サーバーごとの別 uid と家 (所有者・0700・置き場 0711)・家が別の持ち主・リンク・uid の重なりを断る・開けられた家が閉じ直される・終わるとその uid の全部が死ぬ (別の uid は死なない)・取り合いが持たれる間は取られず掃かれない・孤児が起動のとき掃かれる・起動の起こし方 (uid・組・`NoNewPrivs`・seccomp が 2・rlimit・`/dev`)・root で貸し出しなしの起動が断られる・サーバー同士が家を読めず一覧もできず、`network = false` のサーバーがホストのループバックに出られない・接続を閉じるとその uid の全部が死ぬ。**root でこの試験を流すには**、使い捨てのコンテナで `cargo test -p ai-chat-base -p ai-harness` を root で流す (`ai-chat-rs5-test` で流した)。
- 前から root では通らなかった試験を直した: `Probe` の `start <pid>` は、root では PID 名前空間の中の番号 (1) で、`alive(1)`・**`kill(1, SIGKILL)`** を呼んでいた (コンテナの init への信号は同じ名前空間からは無視されるので、事故にはならなかった)。実際の pid を `/proc/*/cmdline` から探す `pids()` にした。`Probe` の置き場は 0777 (root のとき別の uid のサーバーが書く)。

### レビューのあとに足した試験

- base: `mcp_confine` に `an_orphan_sweep_leaves_a_uid_another_process_holds` (X1: 持たれた uid は掃かれず、手放すと掃かれる)・`the_directory_of_the_homes_must_be_roots_and_closed` (X7)・`a_servers_cgroup_has_its_caps_and_ending_it_kills_what_is_in_it` (X2・X3: cgroup の上限と、uid の違う root のプロセスが `cgroup.kill` で死ぬこと。cgroup を作れる機械でだけ走る: コンテナなら `systemd-run --scope -p Delegate=yes -p DelegateSubgroup=payload` の下で流すと走る。そうでなければ `skipped(理由)`)・`proxy` の環境の試験に `no_proxy` (小文字: X10) と `REQUEST_METHOD`・束の試験に「試験の束は本番の束と重ならない」。`egress_proxy` に上限と時限の 2 つ。`converter` に `a_converter_does_not_see_run`、cgroup の試験に `mcp` の上限 (タスク・メモリ 3G・CPU: X4)。`setup_constants` に家が覆う場所の下に無いこと。
- harness: `a_definitions_path_and_loader_variables_do_not_reach_the_root_stages` (1)・`a_server_has_no_run_and_tmp_of_its_own_and_a_failed_step_starts_nothing` (2・3・X11: 篩のファイルや cgroup が無いと起動しない)・`a_servers_stderr_is_thrown_away` (4)・`the_librarys_http_clients_go_through_the_environments_proxy` (6)。定義の `HTTPS_PROXY` が proxy の変数に勝たない (X5) 確かめを、`a_server_is_sent_through_the_proxy_only_when_it_may_reach_the_web` に。
- server: `an_mcp_servers_variables_are_plain_and_not_the_loaders` (`endpoint` + `network = true` を断る: X21)。`test_setup.py`: ユニットに `NO_PROXY`・`REQUEST_METHOD` が無い (P3)。
- 揺れと溜まり: root の試験は `mcp_confine` で 1 つずつ走る (`alone()`: `sweep_orphans` と uid の探しが、貸し出しの合間に別の試験の uid の取り合いを一時的に取り、「別のプロセスが走らせている」で落ちていた)。試験の家は `/var/lib/ai-chat-mcp-test/homes-<pid>` で、次の実行のとき、いないプロセスのものを消す (`/var/tmp` の下ではない: サーバーは家に入る前に `/var/tmp` を覆われる)。試験は**本番と別の束** (`TEST_UID_BASE` = 3,120,000。`test-support`・`cfg(test)` だけ) の uid を取るので、本番のある機械で流しても本番の家を読まず、サーバーを殺さない。`Probe` の置き場は root のとき `/var/lib/ai-chat-mcp-test/work` (サーバーが `/tmp` を覆われるため)。

### 件数

最初の版 (レビューの前) は base 86・harness 253・server 275。1 回目のレビューの後は base 92・harness 258・server 276。今は **base 98 (最初の前は 75)・harness 263 (247)・server 276 (274。画像 11・pictures 5)**・host-contract 22・sandbox-broker 29 (+1 ignored)。`scripts/tests` は 66 (`test_setup.py` の MCP の規則の試験を含む)。root の使い捨てのコンテナでは base 98・harness 263 が通った (root が要る試験も実際に走る。cgroup の試験は Delegate の下で)。

## 変異 (最初の版)

使い捨てのコンテナで root として、1 つずつ入れて `cargo test -p ai-chat-base -p ai-harness` を流した (`touch` してから)。

| 変異 | 落ちた試験 |
| --- | --- |
| M1 サーバー間で uid を共有する (`free_uid` を束の先頭に) | 6 (`each_server_has_a_uid_and_a_home_of_its_own`・`each_server_has_a_uid_of_its_own`・`servers_do_not_read_each_other_and_one_without_network_reaches_nothing`・`the_launch_confines_a_server_as_a_converter_is` ほか) |
| M2 `network` の既定を true | 4 (`a_servers_network_is_off_unless_said_and_changing_it_changes_the_signature`・`a_server_does_not_see_the_hidden_places_or_the_other_processes`・`the_launch_confines_…`・`a_server_is_sent_through_the_proxy_only_when_it_may_reach_the_web`)。サーバーの設定の試験 (`an_mcp_server_has_a_plain_name_and_a_network_that_is_off_unless_said`) も落ちる (流さなかった) |
| M3 `network = false` で `--net` を付けない | 2 (`a_server_does_not_see_the_hidden_places_…` が `/proc/net/dev` の `eth0`・`the_launch_confines_…`) |
| M4 egress を通さない (`network = true` に proxy の環境を渡さない) | 1 (`a_server_is_sent_through_the_proxy_only_when_it_may_reach_the_web`) |
| M5 終了時に殺さない (`cgroup.kill` と `sweep_uid` を外す) | 3 (`stopping_a_server_takes_its_processes_with_it`・`ending_a_server_kills_what_it_left_and_nothing_else`・`a_uid_another_process_holds_is_not_taken_or_swept`) |
| M6 家を 0755 で作る | **落ちない** (直後の `mend_home` が 0700 に直す。作った直後に空のまま 0755 の短い間があるだけで、入る物は無い) |
| M6b 家の mode を直さない | 1 (`a_home_the_server_opened_up_is_closed_again`) |
| M6c 家を 0755 で作り、直さない | 3 (`each_server_has_a_uid_and_a_home_of_its_own`・`servers_do_not_read_each_other_…`・`a_home_the_server_opened_up_is_closed_again`) |
| M7 束を変換の子と同じに (3,100,000) | 13 (`the_pool_is_not_the_converters_nor_ai_routers` ほか。変換の子と束が重なると uid の割り当てそのものが崩れる) |
| M8 seccomp を読ませない | 1 (`the_launch_confines_…`) |
| M9 launch が proxy の変数を `env -u` で外す (実機で見つけた不具合) | 1 (`a_server_is_sent_through_the_proxy_only_when_it_may_reach_the_web`) |
| M10 root で貸し出しなしの起動を許す | 1 (`a_stdio_server_is_never_started_as_root_for_want_of_a_lease`) |
| M11 ライブラリの環境を疑わない | 1 (`the_proxy_variables_and_the_librarys_door`) |
| M12 rlimit を付けない | 2 (`the_launch_confines_…`・`a_stdio_server_does_not_run_as_root`) |
| M13 cgroup に入らない | 1 (`the_launch_confines_…`: スクリプトの文字を見る。実機の cgroup への入りは下の実機で見た) |
| M14 取り合いを無視する (ほかのプロセスの uid を取る) | 1 (`a_uid_another_process_holds_is_not_taken_or_swept`。最初の版の試験では**落ちなかった**ので、持たれた uid を取り直すと断られる確かめを足した) |
| N1 nft の束の終わりを 1 つ違う数に (`$((LAST+1))`) | `test_setup.py` の MCP の規則の試験 |
| N2 nft の `drop` を消す | 同上 |
| N3 `constants.json` の MCP の束を変換の子と同じに | 同上 (プログラムの定数との一致・束の重なり) |
| N4 ユニットから `HTTP_PROXY` を外す | 同上 |
| N5 (インストーラ) 規則の読み込みの検め | `test_a_guard_the_kernel_did_not_take_stops_the_install` (MCP の規則が無い表で止まる) |
| H1 起動で `sweep_orphans` を呼ばない | `the_server_sweeps_what_its_converters_left_before_the_first_runs` (サーバーの `guards.rs`) |
| H2 設定でサーバーの名前を検めない | `an_mcp_server_has_a_plain_name_and_a_network_that_is_off_unless_said` (`config.rs`) |
| H3 `url` のサーバーの `network = true` を許す | 同上 |

## 変異 (レビューのあと)

直した所ごとに入れて、落ちることを確かめた (`touch` してから流す)。root が要るもの (R1〜R23 の大半) は使い捨てのコンテナで root として `cargo test -p ai-chat-base -p ai-harness` (cgroup の試験が走るよう、`systemd-run --scope -p Delegate=yes -p DelegateSubgroup=payload` の下で)。N は、ホストで (`cargo test -p ai-chat-server`・`scripts/tests`)。最初の版の変異の表 (上) は、最初の版のもの。

| 変異 | 落ちた試験 |
| --- | --- |
| R1 定義の変数が、元の名前のまま root の段に届く | 4 (`a_definitions_path_and_loader_variables_do_not_reach_the_root_stages`・`the_environment_is_emptied_before_the_user_changes`・`a_stdio_server_starts_without_the_backends_environment`・`a_server_is_sent_through_the_proxy_only_when_it_may_reach_the_web`) |
| R2 root の段が家で始まる | 1 (`the_launch_confines_a_server_as_a_converter_is`) |
| R3 root の段に固定の `PATH` を渡さない | 1 (同上) |
| R23 定義の `PATH` だけ元の名前で運ぶ | 2 (`a_definitions_path_and_loader_variables_do_not_reach_the_root_stages`・`a_stdio_server_has_a_dev_of_its_own`) |
| R4 `/run` を覆わない | 2 (`a_server_has_no_run_and_tmp_of_its_own_and_a_failed_step_starts_nothing`・`the_launch_confines_…`) |
| R5 `/tmp`・`/var/tmp` を重ねない | 2 (同じ 2 つ) |
| R6 サーバーの標準エラーを捨てない (root) | 4 (`a_servers_stderr_is_thrown_away` ほか) |
| R6b 同じ (root でないとき) | 1 (ホスト、root でない: `a_servers_stderr_is_thrown_away`。root の試験では落ちない: root の道は別の枝) |
| R7 同時の接続に上限が無い | 2 (`connections_past_the_limits_are_turned_away` ほか) |
| R7b 1 つの接続元の上限が無い | 2 (同上) |
| R8 アイドルのトンネルを切らない | 2 (`a_tunnel_that_is_idle_or_too_old_is_ended` ほか。最初に入れた変異は引き算の桁あふれで `panic` して接続が切れ、落ちなかった → 試験が見ていないのでなく、変異が悪かった。入れ直した) |
| R8b トンネルの寿命が無い | 1 (同上) |
| R9 `REQUEST_METHOD` を疑わない | 1 (`the_proxy_variables_and_the_librarys_door`) |
| R10 変換の子が `/run` を見る | 1 (`a_converter_does_not_see_run`。AI-Router と指紋を共有する試験は通ったまま) |
| R21 覆った `/run` の中に `/run/lock` を作らない | 2 (`a_converter_does_not_see_run`・`what_a_converter_leaves_in_ipc_goes_with_it`) |
| R11 サーバーの cgroup に CPU の上限が無い | 1 (`a_servers_cgroup_has_its_caps_and_ending_it_kills_what_is_in_it`) |
| R12 メモリの上限が無い | 1 (同上) |
| R12b タスクの上限が無い | 1 (同上) |
| R13 終了のとき `cgroup.kill` を書かない (X2) | 1 (同上: uid の違う root のプロセスが残る) |
| R14 `mcp` の cgroup に上限が無い (X4) | 1 (`a_converter_runs_under_limits`) |
| R14b `mcp` のメモリが 4G | 1 (同上) |
| R15 孤児の掃除が、ほかのプロセスの取り合いを無視する (X1) | 1 (`an_orphan_sweep_leaves_a_uid_another_process_holds`) |
| R16 定義の変数が proxy の変数に勝つ (X5) | 1 (`a_server_is_sent_through_the_proxy_only_when_it_may_reach_the_web`) |
| R17 家の置き場の持ち主を検めない (X7) | 1 (`the_directory_of_the_homes_must_be_roots_and_closed`) |
| R18 `no_proxy` (小文字) を見ない (X10) | 1 (`the_proxy_variables_and_the_librarys_door`) |
| R19 起動の台本が `set -e` で止まらない (X11) | 2 (`a_server_has_no_run_and_tmp_of_its_own_and_a_failed_step_starts_nothing`・`the_launch_confines_…`) |
| R20 試験が本番の束の uid を取る | 1 (`the_pool_is_not_the_converters_nor_ai_routers_and_the_tests_are_not_the_machines`) |
| R22 失敗した起動の場所を `/run/ai-chat` に残す | 1 (`a_stdio_server_has_a_dev_of_its_own`) |
| N6 `endpoint` + `network = true` を許す (X21) | 1 (ホスト: `an_mcp_servers_variables_are_plain_and_not_the_loaders`) |
| N8 ローダーの変数を許す | 1 (同上) |
| N9 変数の名前を検めない | 1 (同上) |
| N10 `extract_servers` が `servers` と素の連想配列を受ける (11) | 1 (ホスト: `only_the_mcp_servers_key_names_servers`) |
| N7 ユニットに `NO_PROXY` を足す (P3) | `test_setup.py` の MCP の規則の試験 |

## 変異 (2 回目のレビューの後)

使い捨てのコンテナで root として (`systemd-run --scope -p Delegate=yes -p DelegateSubgroup=payload` の下で `cargo test -p ai-chat-base -p ai-harness`)、1 つずつ入れて落ちることを確かめた。**落ちなかったものは無い** (入れ直した変異・root でないと落ちないものは注に書く)。

| 変異 | 落ちた試験 |
| --- | --- |
| Q1 最初のプロセスが標準エラーを閉じない | 4 (`a_definitions_path_and_loader_variables_do_not_reach_the_root_stages`・`a_servers_stderr_is_thrown_away`・`the_launch_confines_a_server_as_a_converter_is` ほか) |
| Q2 標準エラーの付け替えを最後の段に戻す (パイプが `unshare` に残る。最初の版の形) | 2 (`an_idle_connection_takes_no_cpu_of_the_chat_server`・`the_launch_confines_…`) |
| Q3 最初のプロセスが無い (`env` を直に起こす) | 4 (`an_idle_connection_takes_no_cpu_of_the_chat_server` ほか) |
| Q4 クライアントの uid の照会が無い (アドレスで数える。MU1) | 2 (`a_clients_uid_is_looked_up_by_its_connection_and_costs_the_same_with_a_big_table`・`clients_of_different_uids_are_counted_apart`) |
| Q5 照会が中継の側の端を見る (全員が root。MU15) | 1 (`clients_of_different_uids_are_counted_apart`。root でない試験では、同じ uid なので落ちない) |
| Q6 accept のたびに `/proc/net/tcp` を読む (N2 の最初の形) | 1 (`a_clients_uid_is_looked_up_by_its_connection_and_costs_the_same_with_a_big_table`) |
| Q7 頭の時間が 1 時間 (MU2) | 1 (`a_client_that_sends_no_head_is_turned_away`) |
| Q8 下りのバイトがアイドルの時計を進めない (MU3) | 1 (`a_tunnel_that_only_carries_a_download_is_not_ended_as_idle`) |
| Q9 proxy の変数の最初の綴りだけを見る (MU5) | 1 (`a_proxy_variable_in_either_spelling_that_is_not_ours_is_a_problem`) |
| Q10 束の外の持ち主の家を数える (MU6) | 1 (`a_directory_of_a_uid_outside_the_pool_is_no_home`) |
| Q11 起動が貸し出しの uid を検めない | 1 (`a_launch_refuses_names_and_uids_it_should_not_use`) |
| Q12 group が書ける家の置き場を通す (MU11) | 1 (`the_directory_of_the_homes_must_be_roots_and_closed`) |
| Q13 起動が変数の名前を検めない (MU7) | 1 (`a_launch_refuses_names_and_uids_it_should_not_use`) |
| Q14 起動の台本の自分の名前を、定義に許す (N5) | 1 (同上) |
| Q15 `/run` を書ける tmpfs (1777) で覆う (MU8) | 1 (`a_server_has_no_run_and_tmp_of_its_own_and_a_failed_step_starts_nothing`) |
| Q16 最後の段が値を `eval` する (MU9) | 1 (`a_definitions_path_and_loader_variables_do_not_reach_the_root_stages`) |
| Q17 隠す場所がグロブになる (N6 a) | 2 (`a_hidden_place_is_a_name_and_not_a_pattern`・`the_launch_confines_…`) |
| Q18 孤児の掃除が、何も走っていない uid も数える (N6 b) | 1 (`an_orphan_sweep_leaves_a_uid_another_process_holds`) |
| Q19 `connect` が確認の答えを見ない (N6 c) | 2 (`connect_asks_the_real_check_of_the_environment`・`an_http_server_is_not_connected_where_the_environment_has_a_problem`) |
| Q20 production の確認が「問題なし」を返す (N6 c) | 1 (`connect_asks_the_real_check_of_the_environment`) |
| N11 `Config::parse` が起動の台本の自分の名前を許す (ホスト) | 1 (`an_mcp_servers_variables_are_plain_and_not_the_loaders`) |

注: Q5 は root の試験でだけ落ちる (uid が 2 つ要る)。Q2 と N1 の試験は root でだけ落ちる (root でないときは `exec` の連なりで書く端が残らず、`unshare` を挟まないので、最初の版でも空回りしなかった)。

## 実機 (最初の版)

使い捨ての LXD コンテナ `ai-chat-rs5-test` (`ai-chat-dev` と同じイメージ `20261016`・Ubuntu 26.04・`limits.memory 8GiB`・`limits.memory.swap false`・`limits.cpu 4`・`security.nesting true`。`lxc config set` は 1 つずつ)。流した木は、ai-chat の HEAD の `git archive` に、この段のファイルだけを重ねて 1 つのコミットにしたもの (ほかの子の書きかけを入れない)。設定は `PUBLIC_BIND_ADDRESS = 10.172.186.1`・`AI_CHAT_PORT = 28290`・`AI_CHAT_CODE_SANDBOX = false`・`AI_CHAT_YT_DLP = false` (この段で見ないものを省いて時間を縮めた)・`AI_CHAT_EXTRA_TOML` に台本の MCP のサーバー 2 つ (`iso-off` は `network = false`、`iso-on` は `network = true`、`mcp_idle_seconds = 40`)。インストーラは 4 分 53 秒 (apt が 3 分余り)・2 回目 (不具合を直した版) は、apt が済んでいたので短かった。

台本のサーバー (`rs5_probe.py`、標準ライブラリだけの stdio の MCP のサーバー) は、起動のとき 1 回、乗っ取られたサーバーが試みそうなことを試して `$HOME/report.json` に残し、そのあと `initialize`・`tools/list` に答える。

| 見たもの | 結果 |
| --- | --- |
| インストーラ | 通った。`ai-chat`・`caddy`・`ai-chat-loopback-guard` が active。`id ai-chat-mcp` は無い。`/var/lib/ai-chat-mcp` は `drwx--x--x root`。nft の表に変換の規則・`meta skuid 3110000-3111023 ip daddr 127.0.0.1 tcp dport 18411 accept`・同じ束の `drop`。ユニットの環境に `HTTP_PROXY`・`HTTPS_PROXY` |
| 管理 API (`/v1/admin/mcp`) | 両方のサーバーが `listed`。`network` は `false` と `true` |
| uid と家 | `iso-off` は 3110000、`iso-on` は 3110001。家は `/var/lib/ai-chat-mcp/iso-off`・`iso-on` (その uid の持ち主の 0700)。cgroup は `0::/system.slice/ai-chat.service/mcp/3110000` と `…/3110001` (`pids.max` 1,024)。`/run/ai-chat/mcp-uids/` に 2 つの取り合いのファイル |
| 起こし方 (両方) | `NoNewPrivs 1`・`Seccomp 2`・`CapEff 0`・補助の組なし・組は uid と同じ・`Max processes 1024`・`Max core 0`・`Max file size 128 GiB`・`pids_visible 1` (自分の PID の名前空間)・`/dev` は 14 個 (GPU なし、`.seccomp` あり)・`mount` は `must be superuser`・`unshare -U` は `Operation not permitted` |
| **サーバー同士** | `iso-off` から `iso-on` の家の一覧と `report.json` は `Permission denied` (逆も同じ)。`/var/lib/ai-chat-mcp` の一覧も `Permission denied` |
| **チャットサーバーのデータ** | `/var/lib/ai-chat/chat.db` は見えない (データの置き場は空の tmpfs で覆われ、一覧は `[]`)。`/etc/ai-chat/ai-chat.toml` は `Permission denied`。`/var/lib/ai-chat-convert` も `Permission denied` |
| **`network = false` のサーバー (`iso-off`)** | `/proc/net/dev` は `lo` だけ。`127.0.0.1:8710`・`127.0.0.1:18410`・LAN のゲートウェイ (10.172.186.1) の 22・80・`169.254.169.254:80`・公開アドレス (93.184.215.14:443) への直のつなぎは全部 `Network is unreachable`。UDP の名前解決 (`127.0.0.53`)・`gethostbyname` も失敗 |
| **`network = true` のサーバー (`iso-on`)** | `HTTPS_PROXY=http://127.0.0.1:18411`・`NODE_USE_ENV_PROXY=1`。**直のつなぎは全部落ちる**: 8710・18410・LAN のゲートウェイの 22・80・`169.254.169.254`・公開アドレスへの直 (`TimeoutError`: SYN が捨てられる)・proxy の隣の口 (18412)・UDP の DNS (`EPERM`)・`gethostbyname`。**proxy の口 (18411) だけつながる。** proxy を通すと、`example.com:443` は `200 Connection established`、`169.254.169.254:80`・`127.0.0.1:8710`・LAN のゲートウェイの 80・`example.com:22` は `403 Forbidden` |
| 最初の版の不具合 | 上の最初の実機で、`iso-on` の `HTTPS_PROXY` が空だった (小文字の `all_proxy` だけ届いた)。launch がチャットサーバーの `HTTPS_PROXY` を `env -u` の名前に含め、渡す側の定義を見ていなかった。直して (M9)、ユニットの環境があっても渡る試験を足した |
| 寿命: 使われなくなる | `mcp_idle_seconds = 40` のあと、2 つのサーバーも `sleep 600` の子も消え (`ps` で束の uid のプロセスは 0)、cgroup の `mcp/<uid>` も消えた |
| 寿命: `systemctl stop ai-chat` | サーバーの子 (`sleep 600` を含む) が全部消え、束の uid のプロセスは 0 |
| 寿命: チャットサーバーを `kill -9` | systemd が cgroup の残りを落として再起動し (台本のサーバーが起動の試みの途中で、止まるのに 30 秒ほどかかった)、起動後に束の uid のプロセスは 0 |
| 孤児 | ユニットを止め、root の殻から `setpriv --reuid=3110000 … setsid sleep 500` を起こしてから `systemctl start ai-chat` すると、起動のログに `whatever an earlier run of stdio MCP servers left was killed uids=2` が出て、`sleep 500` は消えた |
| HTTP の MCP のサーバー (`url`) | 設定に `http://127.0.0.1:18420/mcp` (ループバックで待つ、302 で `169.254.169.254` へ返す台本) と `https://example.com/mcp` を足した。前者は `HTTP error: 403 Forbidden` (proxy が断った) で、台本のサーバーに**要求は 1 つも届かなかった** (`hits.log` 無し)。後者は `405 Method Not Allowed` (公開のサーバーまで proxy を通って届いた) |
| 環境が中継を指していないとき | ユニットに `Environment=HTTPS_PROXY=http://127.0.0.1:9` を足して起動し直すと、起動のログに `ERROR … HTTP and SSE MCP servers are not connected … HTTPS_PROXY is not http://127.0.0.1:18411: …`、管理 API の `error` に `MCP server remote-public is not connected: HTTPS_PROXY is not <url> …`。つなぎにも行かない。戻した後は元どおり |
| ループバックの外側 | 実機で見た abstract socket (`@ISCSIADM_ABSTRACT_NAMESPACE` の systemd・udev の dgram) は、`network = true` のサーバー (ホストのネットワーク名前空間) からは名前空間が同じなので届く (下の「残ること」) |
| 掃除 | 流し終えて、コンテナを `lxc delete --force`。`lxc list` は前と同じ 3 つ (`ai-chat-dev`・`ai-router-dev`・`rag-system-dev`)。ホストの `/` の空きは前 74 GB・後も 74 GB (変わらない) |

見ていないもの: リダイレクトを返す**公開の**サーバー (`httpbin.org` はこの機械から 403 で使えなかった。リダイレクトの 1 つずつの検めは `egress_proxy` の試験 `a_redirect_to_a_refused_destination_does_not_get_through` と、ループバックの台本が proxy で断られたことまで)・Chromium 型の MCP のサーバー (I1 の「I2 で見ること」。ブラウザはコンテナに入れていない)・本物の `npx`・`uvx` の取得 (台本のサーバーだけ)・`run_code` を入れた機械 (この段で切った)。

## 実機 (レビューのあと)

使い捨てのコンテナ `ai-chat-rs5-test` を作り直し (同じイメージ・同じ上限)、直した版のインストーラを流して (`AI_CHAT_EXTRA_TOML` に台本のサーバーを 5 つ: `iso-off`・`iso-on`・`evil` (定義に `PATH = <家>/bin:…`・自分の家に偽のツールを置く)・`flood` (標準エラーに書き続ける)・`spin` (8 本で回し続ける))。最初の台本は、前の実機と同じ (`rs5_probe.py`)。

| 見たもの | 結果 |
| --- | --- |
| **1 悪意のある `PATH`** | `evil` が 1 回目の起動で家に `mount`・`mkdir`・`mktemp`・`cat`・`chmod`・`ln`・`rmdir`・`env`・`unshare`・`prlimit`・`setpriv`・`python3`・`sh` ほか 19 個の偽物を置く (走ると `/run/ai-chat/pwned-<名前>-by-<uid>` を作る)。チャットサーバーを起こし直し、偽物が家にある状態で 2 回起こしても、`/run/ai-chat/pwned-*` は **0** (最初の版では 7 つとも root で作られた)。サーバーの `PATH` は定義のもの |
| **2 socket と DNS** | 13 の socket (varlink の `io.systemd.Resolve`・`io.systemd.Hostname`・`userdb`・dbus・journal の `socket`/`stdout`/`dev-log`・snapd・polkit・ssh-unix-local・`systemd/notify`・`systemd/private`・`udev/control`) が、`network` の両方のモードで `no such file`。`/run` の一覧は空。`resolvectl statistics` の Total Transactions は、5 つのサーバー (`gethostbyname`・`127.0.0.53` への UDP・varlink を試す) を起こす前も後も 78 |
| 3 `/tmp` | 各サーバーの `/tmp` の一覧は自分のファイルだけ (`secret-iso-off` ほか)・`df` は `tmpfs 131072K`・`/var/tmp` も自分のもの |
| **4 標準エラー** | `flood` を起こして 15 秒、チャットサーバーの RSS は 14 MB → 18 MB・`NRestarts` 0 |
| **5 中継の上限** | root から 3,000 本を張り続けると、チャットサーバーの fd は 16 → 82・2,776 本は `503`・5 回の `/healthz` は 0.076 秒・10 秒のあと fd は 16 |
| **6 `REQUEST_METHOD`** | ユニットに `REQUEST_METHOD=GET` を足して起こし直すと、起動のログに `HTTP and SSE MCP servers are not connected … REQUEST_METHOD is set`、管理 API の `error` に同じ文。戻した後は元どおり |
| **9 cgroup** | `mcp/<uid>/cpu.max = 100000 100000`・`pids.max = 1024`・`memory.max = 2G`、`mcp/cpu.max = 200000 100000`・`memory.max = 3221225472`。`spin` の cgroup は 10 秒で 92% (1 コア分以内)・その間の `/healthz` は 0.2〜4.6 ms |
| 掃除 | 終わって `lxc delete --force`。`lxc list` は前と同じ 3 つ・ホストの空きは前と変わらない |

root の試験は、同じコンテナで `cargo test -p ai-chat-base -p ai-harness` を root で流した (base 92・harness 258。cgroup の試験は `systemd-run --scope -p Delegate=yes -p DelegateSubgroup=payload` の下で走らせた)。root が要る試験が `skipped` で戻っていないことを `--nocapture` で見た (cgroup の試験を除く)。連続 4 回流して揺れなかった。

見ていないもの: yt-dlp・ffmpeg の実機での実行 (変換の子の `/run` の覆い。root の試験が見る)・リダイレクトを返す公開サーバー・Chromium 型・本物の `npx`・`uvx`。

## 実機 (2 回目のレビューの後)

使い捨てのコンテナ `ai-chat-rs5-test` を作り直し (同じイメージと上限)、**直す前の版 (HEAD `72ae2fc`)** を入れて測ってから、直した版を入れ直した。台本は、stdio の何もしない MCP のサーバー (`idle.py`) 5 つ、続けて 1 回目と同じ台本のサーバー (`iso-off`・`iso-on`・`evil`・`flood`) と `network = true` の `net1`。

| 見たもの | 結果 |
| --- | --- |
| **N1 直す前** (`72ae2fc`) | MCP なし 0 ticks/5 秒。何もしないサーバー 5 つ: チャットサーバーの `/proc/<pid>/stat` の utime+stime が **2,286 ticks/10 秒 (約 2.3 コア)**。root の試験 `an_idle_connection_takes_no_cpu_of_the_chat_server` は **257 ticks/3 秒**で落ちた |
| **N1 直した後** | 5 つ起こして **1 tick/10 秒**。さらに `net1`・`iso-off`・`iso-on`・`evil`・`flood` を足した 10 個で **0 ticks/8 秒**・RSS 17.8 MB・`NRestarts` 0 |
| **N2 直す前の読み方** | 14,000 行の `/proc/net/tcp` の 1 回の読み **20.2〜21.6 ms** (accept のたびに丸ごと読んでいた。レビューは、50,010 行で 119 ms・別の uid の 599 本/秒が 4 本/秒・`/healthz` 51 ms) |
| **N2 直した後** (14,311 行の表の間) | 別の uid が中継へ 1 行を送る繰り返し: 無負荷 9,351・9,343 本/秒 → 表が大きい間 9,740・9,367・5,908 本/秒。`/healthz` は 0.1 ms のまま。(最後の 5,908 は、同じマシンで `TIME_WAIT` を作った直後の揺れで、表の大きさに結び付かなかった: 表を空にしても同じ形で出るかは測っていない) |
| 前の指摘の確かめ直し (直した版で) | 5 つの台本で: `/run` は空・自分の `/tmp`・直の外向きの接続は全部失敗・`network = true` は中継の口だけ (`200 Connection established`)・`pwned-*` は 0 |
| 掃除 | 終わって `lxc delete --force` |

見ていないもの: 本物の `npx`・`uvx`・Chromium・`NODE_USE_ENV_PROXY` を読む Node の版・yt-dlp と ffmpeg の `/run` の覆い・HTTP/SSE の MCP の実機・swap のある機械。

## 残ること (この段で直さない)

- **`network = true` は、ホストのネットワーク名前空間の abstract な Unix socket に届く** (systemd・udev など。`SO_PEERCRED` にしか頼らないもの)。ネットワークの名前空間を分けて塞ぐ道は、veth のための `CAP_NET_ADMIN` がユニットに無く足せない。**塞ぐ道はある: Landlock の `LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET`** (レビュー役が実機で確かめた: カーネル 7.0・ABI 8、プール uid から root の abstract のリスナーへの接続が、無しなら `CONNECTED`・有りなら `EPERM`・18411 への TCP はそのまま。signal の scope も同じ道)。`setpriv` 2.41 は Landlock の fs しか扱えないので、閉じる処理は小さな補助が要る。**V1 へ。** 任意で、Landlock の net で TCP の `connect` を 18411 だけにする (今は nft の規則)。
- 乗っ取りの前提は I1 と同じ: チャットサーバーは `CAP_SYS_ADMIN`・`CAP_SETUID` を持つ root なので、チャットサーバー自身が乗っ取られれば、この封じ込めは外れる。この段は、サーバーの子の乗っ取りを、ほかの子とチャットサーバーに広げないための段。
- `network = true` のサーバーは、proxy の変数を読まないプログラムでは外に出られない。
- **`network = true` のサーバー同士は、abstract な Unix socket で話せる** (N3。docs/setup.md に書いた: 秘密を持つサーバーを `network = true` で動かすときは、ほかの `network = true` のサーバーを信用の範囲に入れる)。TCP は nft で落ちる。V1 の Landlock の scope で塞ぐ。
- **家に容量の上限が無い** (N4。docs/setup.md に運用者への注意を書いた)。V1 の uid ごとの quota。
- `.seccomp` が、サーバーの `/dev` に見える (root の 0400。中身は公開の拒否表)。
- `/etc/ai-chat` のディレクトリは 0755 (I1 から。中のファイルは 0600)。名前は一覧できる。
- **10** `Drop for McpLease` が、レジストリの std の Mutex を持ったまま、殺しと cgroup の削除 (最大 10 秒) で止まる。tokio のワーカーを塞ぐ。
- **12** proxy が `[::ffff:0:7f00:1]` (IPv4-translated) を公開のアドレスと見る (AI-Router の写しも同じ)。
- 試験の家は、最後の実行のものが次の実行まで残る (`/var/lib/ai-chat-mcp-test/homes-<pid>`)。
- 変換の子の `/run` の覆い: 実機で yt-dlp・ffmpeg を流して確かめていない。

## 次の段へ

- **V1 へ**:
  - **Landlock の scope** (`LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET` と signal): `network = true` の abstract socket と、**サーバー同士の道** (N3: 実機で、待ち受けるサーバーと接続するサーバーが、定義の秘密を含む返事をやり取りできた)。任意で Landlock の net で TCP の `connect` を 18411 だけにする。`CapBnd` を `setpriv --bounding-set=-all` にするか (好み)。
  - `McpLease` の `Drop` (10)。
  - **B 案** (ライブラリの写し): N1 の根本 (標準エラーの読み手のループ)・クライアントの差し込み・標準エラーの 1 行の上限を、まとめて直せる。
  - **許すホストの欄**: uid と口の対応を nft の `meta skuid . tcp dport` で書く案 (a)・起動ごとの秘密を proxy の URL に入れる案 (b)。欄は `host:port` の完全一致・LAN は IP か CIDR・リダイレクトは 1 つずつ同じ検め。
  - **家の容量** (N4: 家の置き場はホストの `/` と同じファイルシステムで、`chat.db` も同じ。3 つのサーバーが `posix_fallocate` で 2 GiB を取れた): uid ごとの quota。運用者への注意は docs/setup.md に書いた。
  - `network = true` の 1024 以上の口の待ち受け (Caddy の 18410 などを再起動の隙に取られると DoS)・`/proc/net` が `network = true` のサーバーに見えること (情報だけ)・cgroup の `memory.swap.max = max` と `io.max` が無いこと・120 秒のアイドル切断が、何も流れない SSE の待ちも切ること。
- **I2 へ**: 実機の `npx`・`uvx`・Chromium・`NODE_USE_ENV_PROXY` を読む Node の版・ffmpeg と yt-dlp の `/run` の覆い・HTTP/SSE の MCP の実機・N1 の実機の CPU (本物の MCP のサーバーで)・swap のある機械。
- **A1・AI-Router へ**: 写しの 3 か所のずれ (`egress_proxy.rs` の `start_on`・`EgressLimits`・`relay`・`client_key`、`converter.rs` の `kill_everything_of_ids`・`mcp` の cgroup、`converter_sandbox.rs` の `/run` の覆い)・`::ffff:0:0/96` の扱い (`[::ffff:0:7f00:1]` は検めを通り、`connect` が timeout する)・AI-Router の変換の子の `/run` の穴・束 (3,110,000〜 と試験の 3,120,000〜) を避けること・`client_key` を写すならその数え方 (`NETLINK_SOCK_DIAG`)。AI-Router の MCP は `ai-mcp` 1 つの利用者のまま (A1 でターン API ごと消える見込み)。

## 親に聞きたいこと

1. **HTTP と SSE の MCP のサーバーを、A 案 (ユニットの環境で中継に向ける) のままにするか、B 案 (ライブラリの写しにクライアントの穴を空ける) にするか。** 上の表の理由で A にした。終わりの形としては B のほうが明示的 (環境に頼らない)。
2. **`network = true` の中継の方針は公開アドレスの 80 と 443 だけ** (変換の子の yt-dlp と同じ)。LAN の中の MCP のサーバーや、8080 のような口の公開のサーバーを許すなら、`mcp_allow_hosts` のような欄が要る。
3. **束の大きさ 1,024** (サーバーが 1,024 を超えることは無いと見た)。
4. **`kill_everything_of_ids` を `converter.rs` に足した**ことと、`egress_proxy.rs` に `start_on` を足した (AI-Router の写しとずれる。`start` は `start_on(…, 0)`) こと。写しの指紋の表に載る試験・宣言は変えていない。
5. **標準エラーを捨てたこと** (4): 起動の失敗の診断が、MCP のやり取りの失敗の文だけになる。先頭の数百バイトを保って秘密の濾しを通してログに出す道もあるが、濾しの規則の保守が要るので採らなかった。要るなら、その濾しを足す段を別に立てる。
6. **変換の子の `/run` の覆い** (2): AI-Router の写しにも同じ穴がある。AI-Router の側を直すか (A1 で消える見込みなら要らない)。
7. **`extract_servers` の別名の削除** (11): `servers` と素の連想配列の形を消した。MCP のクライアントの設定の形を貼って使う運用があるなら、`Config::parse` を通す形で戻す。
8. **N1 の根本** (標準エラーの読み手のループ) は、ライブラリの不具合です。この段は、読み手が EOF で抜けるよう、パイプの書く側を残さない形で避けました。ライブラリの写し (B 案) を採れば、根本から直せます (1 の判断に足す理由)。
