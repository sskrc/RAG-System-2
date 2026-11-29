# チャットのブラウザをサーバー側の Chromium に替える (2026-11-29)

調査は browser-tool-approaches-2026-11-29.md。残りは browser-server-chromium-remaining-2026-11-29.md。利用者の指示 (2026-11-29):「サーバー側の Chromium に替える方針で実装して。ユーザーごとに分けて、ログイン状態も維持できるように。クライアント側の画面幅に合わせる処理も」。
これで ai-chat-move-back-2026-11-20.md の J10 (firefox-wasm を利用者のブラウザで動かす) を置き換える。

## 決めたこと

| # | 決め | 理由 |
| --- | --- | --- |
| K1 | **エンジンは Chrome for Testing の `chrome-headless-shell`** を、版と sha256 で固定してインストーラが入れる (x64 と arm64 の zip。いまは Stable `158.0.8127.88`)。Ubuntu の chromium は snap で、コンテナでは使えない。**arm64 は sha256 を取っただけで、動かしていない** | 調査 §2.4 (Chromium を CDP で操作するのが主流)。公式が arm64 も配る |
| K2 | **Chromium は利用者 (RAG の uid) ごとに 1 つ**。会話ごとにタブ (target) を 1 つ持つ。プロファイルは `<BROWSER_HOME>/<RAG の uid>/` で、利用者の会話どうしはクッキーを共有し、ほかの利用者とは分ける。**ログインは残る** (プロファイルはディスク。止めるときは `Browser.close` で書き出す)。**期限の無いクッキー (セッションクッキー) は Chromium が終わるときに捨てる** (P0 で確かめた) ので、`Storage.getCookies` で取って root だけが読める場所 (`<状態の置き場>/<uid>/session-cookies.json`、0600) に置き、起動のときに `Storage.setCookies` で戻す。取るのは止める前と、動いている間の 2 分ごと (`cgroup.kill`・再起動・OOM で `Browser.close` が走らない道のため) | 利用者の指示 |
| K3 | **閉じ込めは MCP のサーバーと同じ仕組みを使う**: プールの uid (利用者ごとに固定。ホームの持ち主が uid)・cgroup (タスク・メモリ・CPU の上限、`cgroup.kill` で終わる)・mount/IPC/PID の名前空間・自前の `/dev` (shm を含む)・`no_new_privs`・変換器と同じ seccomp。`mcp_confine` を「uid のプール」に一般化して、MCP とブラウザの 2 つのプールにする (写しを作らない)。Chromium 自身のサンドボックスは使わない (`--no-sandbox`: seccomp が user namespace を禁じる)。外の閉じ込めがその代わり | 試作 (下の P0) で、この閉じ込めの中で動くことを確かめた |
| K4 | **CDP はパイプ** (`--remote-debugging-pipe`、fd 3 と 4)。ポートを開かない (ループバックのポートは、同じ機械のほかの利用者からログイン済みのブラウザを操作されうる) | 安全 |
| K5 | **網は専用の出口の中継** (`ai_chat_base::egress_proxy`、固定のポート `browser_egress_port`)。Chromium は `--proxy-server` と `--proxy-bypass-list=<-loopback>` でそこだけを使う。インストーラの nft がブラウザのプールの uid に、その 1 つのポート以外への送信を禁じる (MCP と同じ形)。QUIC は切る。中継は名前を自分で引き、公開のアドレスの 80・443 だけへつなぐ | いまの WISP の口と同じ守り (名前を引いた後の IP で判定) |
| K6 | **画面は CDP の screencast**: JPEG のコマを WebSocket で画面へ流す。コマの ack は送り終えてから返す (遅い回線では自然に間引かれる)。利用者のマウス・ホイール・キー・文字の入力は CDP の Input で返す (利用者は自分でログインできる)。利用者の操作には承認を求めない (本人の操作) | 調査 §2.2 (DSH のプラグイン 2 つが同じ形) |
| K7 | **画面幅に合わせる**: 画面は枠の CSS の大きさと devicePixelRatio を送り、サーバーは `Emulation.setDeviceMetricsOverride` を会話のタブに当てる。幅が狭くタッチの端末なら `mobile: true`・タッチの模擬・モバイルの UA。コマの解像度は CSS の大きさ × dpr (上限あり)。見ている画面が無いときは最後に受けた大きさ、無ければ 1280×800 | 利用者の指示 |
| K8 | UA から `HeadlessChrome` を消す (`Emulation.setUserAgentOverride`)。ダウンロードは断る。ファイルの選択は横取りして開かない。`alert`/`confirm` は閉じてモデルに伝える。新しいウィンドウ (ポップアップ) は閉じて、そのアドレスを会話のタブで開く | 止まる・抜ける道を作らない |
| K9 | **`browser_preview_html` は、そのタブだけ網を止めて開く** (`Fetch.enable` で全部の要求を失敗させ、`about:blank` に `Page.setDocumentContent`。実装で足したもの: 通信を禁じる CSP を HTML の先頭に・プレビューが開いたウィンドウは始まる前に止めて閉じる・ページ自身の移動は中止)。利用者ごとの網の切り替え (`services/browser_network.rs`) は消す | タブ単位の方が狭い |
| K10 | **使っていないブラウザは止める** (既定 10 分、呼び出しも見ている画面も無い間)。同時に動かす数の上限 (既定 4) を超えたら、いちばん長く使われていないものを止める。止めてもプロファイルは残る | サーバーのメモリ (調査 §3。1 つ約 350MiB から) |
| K11 | 無認証の構成ではブラウザを使わない (いまと同じ)。誰でも同じ uid になり、残ったログインを他人が使えるため (demo は無認証で公開) | 安全 |
| K12 | 定期実行 (セッションの無いターン) では、**この方針では使えるようにしない**。承認の要る道具 (click・type、読んだ後の navigate) を無人でどう扱うかは別の判断 | 頼まれていない。範囲を広げない |
| K13 | 消すもの (互換を残さない): firefox-wasm の資産と `/browser.html`・`browser-page.js`・`browser-ops.js`・Document-Isolation-Policy と COOP/COEP の配り (Caddy・Vite)・`BROWSER_PAGE_CONTENT_SECURITY_POLICY`・ブラウザ用の日本語フォントの資産・BroadcastChannel の取り次ぎ (`browserBridge`・`browserRelay`・`browserFrame`・`browserProtocol`)・「ブラウザを開く」ボタン・`browser_call` の出来事と claim/answer の口・`BrowserCalls`・WISP の口と設定 2 つ (`FS_BROWSER_WISP_*`) | 配布前・互換なし (メモリ nothing-distributed-no-compat) |
| K15 | **ブラウザで読んだものは「読んだ」に数える**: `browser_navigate`・`browser_snapshot`・`browser_screenshot`・`browser_click`・`browser_type` の spec に `reads: true`。いまは数えておらず、同じターンの中では「ページを読む → そのページの指示で攻撃者の URL へ navigate」がカードなしで通る (`agent_step.rs` は `reads` の道具の結果だけで `has_read` を立てる。前のターンに道具の結果があれば立つ: `turns/run.rs:328`)。ログインを残すと、読めるものが利用者のログイン先に広がる | Issue #3 の穴を広げない |
| K16 | **壊れたときの戻り道**: 呼び出しごとに時間切れ (CDP の要求 30 秒、navigate は上限 120 秒)・`Inspector.targetCrashed` (レンダラが落ちた) はタブを作り直して失敗を返す・パイプの EOF (ブラウザが死んだ。OOM を含む) はブラウザを捨て、次の呼び出しで同じプロファイルから起動し直す (プロファイルのロック `Singleton*` は、自分のリースを持っているので起動の前に消してよい) | 元の不満が安定性 |
| K14 | Chromium の版は**古くなると危ない** (敵意のあるページを描く)。上げ方を `docs/setup.md` に書き、固定した版の日付を残す | 安全 |

## 段と進捗

1 件直して検証が通るごとに ✅ を付ける (先書きしない)。

| 段 | 中身 | 状態 |
| --- | --- | --- |
| P0 | 試作: dev のコンテナで、`chrome-headless-shell` 158 をプールの uid (3130000)・名前空間・自前の `/dev`・`no_new_privs`・変換器と同じ seccomp で起動し、CDP をパイプで話す | ✅ 2026-11-29 (下の「P0 の結果」) |
| P1 | 土台: `mcp_confine` (uid・ホーム・取り合い・cgroup) と harness の `mcp.rs` の起動の組み立て (`stdio_launch`・`STDIO_PRIVATE_DEV`) を、MCP とブラウザの 2 つのプールで使える形にする。違いは引数: shm の大きさ・cgroup の上限と親・隠すディレクトリ・fd 3 と 4 を全段に通す。`setup/constants.json` にブラウザのプール・ホーム・取り合いの置き場・出口のポート。nft の規則と起動時の確認。検証は**本物の起動の経路**で P0 をもう一度通す | ✅ 2026-11-29 (`4d62cfe0`。dev で backend が起動したブラウザが uid 3130000・cgroup `browser/3130000` (2GiB・2048・2 コア)・CapEff 0・NoNewPrivs 1・Seccomp 2・自前の mnt/pid/ipc・空の `/run`・最小の `/dev`・データの置き場は見えない。dev の root で `ai-chat-base` 41 件・`ai-harness` 279 件 (MCP の起動を含む) が通った。egress の試験の uid がブラウザのプールに入っていたのを外へ移した) |
| P2 | バックエンドのブラウザ: まず出口の中継と nft を通して重い実サイトを開き、`EgressLimits` の値を決める。閉じ込めた起動・CDP のパイプのクライアント・利用者ごとのブラウザと会話ごとのタブ・止める仕組み (K10)・セッションクッキー (K2)・7 つの操作・K8・K9・K16・試験 (CDP の枠組み・本物の Chromium があるときの通し・「レンダラを kill → 次の呼び出しで戻る」・「ブラウザを kill -9 → 同じプロファイルで起動し直せる」) | ✅ 2026-11-29 (`b70f68bd`。本物の Chromium の試験 16 件。dev: 中継は 127.0.0.1・169.254.169.254 を 403、example.com を 200。ブラウザの uid からの直接の外向き・DNS (UDP)・ループバックは nft で断られる。`EgressLimits` は接続 1024・1 利用者 256・無通信 300 秒) |
| P3 | 道具の配線: `browser_host.rs` が P2 を直に呼ぶ・K15。claim/answer・`BrowserCalls`・`browser_call`・WISP の口・`browser_network` を消し、**画面の側の中継・枠・「ブラウザを開く」ボタン・`/browser.html` も同じ段で消す** (main を壊さない)。設定 (止めるまでの分・同時の数・メモリの上限)。この段の終わりは「道具はサーバーで動き、欄はスクリーンショット」 | ✅ 2026-11-29 (`b70f68bd`。fs の試験 1611 件が通る。P2〜P5 を 1 つのコミットにした) |
| P4 | 画面: ライブの口 (WebSocket: コマ・状態・入力・大きさ) と画面の部品 (コマの表示・入力・ResizeObserver・アドレス欄と戻る/進む/再読み込み)・ヘッダーのボタンで会話のブラウザを開く (自分でログインできる)・e2e の場面の書き換え | ✅ 2026-11-29 (`b70f68bd`、幅を変えたときの screencast の直しは次のコミット。dev の実画面でデスクトップ 404×724・スマホ 390 幅 (mobile) で描けた。日本語の IME・スマホのソフトキーボードの実機と、e2e の場面の実行は browser-server-chromium-remaining-2026-11-29.md) |
| P5 | インストーラと文書: Chrome for Testing の zip を sha256 で入れる・依存のパッケージと日本語フォント・ホームの置き場・`docs/AI_Chat.md`・`docs/setup.md` (版の上げ方)・`docs/settings-reference.toml`・`THIRD_PARTY_NOTICES.md` | ✅ 2026-11-29 (`install_browser` を dev で単独に流し、取得・sha256・展開・ldd・`current` が通った。インストーラ全体は GPU の件で流せず: remaining) |
| P6 | dev に入れて通し: ログインした利用者でモデルが道具を使う・ライブの画面で自分で操作する・日本語のページの字・スマホの幅で mobile になる・セッションクッキーが保存される | ✅ 2026-11-29 (下の「P6 の結果」。残り (click・type・screenshot・preview_html をモデルで・IME・別の利用者) は browser-server-chromium-remaining-2026-11-29.md) |

## P6 の結果 (2026-11-29、dev)

- 入れ方: インストーラ全体 (`./async-setup.sh --dev`) は、GPU の機器を付け直してコンテナを再起動し、起動に失敗した (lxd-cdi-gpu-start-fails-2026-11-28.md の件)。GPU の機器を外して起動し直し、`apply-config --dev` (nft・Caddy・ユニット) と、コンテナの中で `install_browser` だけを流し、バックエンドを `rag-dev-build` でリリースビルドして再起動した。
- `e2e-admin` (uid 10007) でログインし、`/api/fs/ai/status` の `browser` は true。ライブの口を開くとブラウザが 0.3 秒で起動し、example.com・ja.wikipedia.org (日本語の字は Noto CJK で正しく出る) が開いた。幅 900 → 390 (dpr 3、mobile) でコマの幅が変わった (最初は「Screencast is already active」で新しい幅のコマが来ず、止めてから始め直すよう直した)。127.0.0.1:28080 は開けなかった (題が空)。
- モデル (Gemma4-E4B、AI-Router の行) に `browser_navigate` と `browser_snapshot` を頼み、`full` で通った (「Example Domain」「Learn more」)。`ask` では、この行が読みを毎回確かめる行なので、K15 の `reads` で navigate も snapshot もカードになった (remaining の R6)。
- セッションクッキーは 2 分後に `/var/lib/rag-system-browser-state/10007.json` (root・0600) に 2 件 (ja.wikipedia.org のセッション) 保存された。
- ブラウザの 1 つの大きさ: 2 ページを開いて cgroup の `memory.current` が 254 MiB。

## P0 の結果 (2026-11-29、dev のコンテナ rag-system-dev)

- `chrome-headless-shell` 158.0.8127.88 (linux64、zip の sha256 `63401333…3d5b`。arm64 は `9f89b7ef…f975`)。`ldd` で足りないライブラリは無かった (コンテナに libnss3 がある)。
- 起動: `unshare --mount --ipc --pid --fork --kill-child --mount-proc` → 自前の `/dev` (null・zero・full・random・urandom・tty・shm 512m) と `/tmp` → `prlimit --core=0 --nproc=1024` → `setpriv --reuid=3130000 --regid=3130000 --clear-groups --no-new-privs --seccomp-filter=<変換器と同じ形の BPF>` → `env -i` → `chrome-headless-shell --remote-debugging-pipe --no-sandbox --user-data-dir=<ホーム>/profile`。
- 通ったこと: `Browser.getVersion` (`HeadlessChrome/158.0.8127.88`)・`https://example.com/` を開いてタイトル・`Emulation.setDeviceMetricsOverride` (390×700、dpr 2、mobile) で `innerWidth` 390・`Page.startScreencast` のコマ (JPEG 30KB)・`Page.captureScreenshot` (PNG 144KB)・`Browser.close` で 0 で終わる・**起動し直してもクッキーが残る**。
- この試作では出口の中継と nft を通していない (直接つないだ)。P2 の最初に確かめる。
- 期限の無いクッキー (`expires` なし) は、起動し直すと消えた (期限付きは残った)。K2 の保存と戻しはこのため。
