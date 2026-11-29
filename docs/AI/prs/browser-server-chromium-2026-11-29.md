# チャットのブラウザをサーバー側の Chromium に替えた (2026-11-29)

方針は browser-server-chromium-2026-11-29.md、調査は browser-tool-approaches-2026-11-29.md、残りは browser-server-chromium-remaining-2026-11-29.md。
firefox-wasm (利用者のブラウザの中、v0.0.1) をやめ、サーバーで利用者ごとに Chrome for Testing の `chrome-headless-shell` を動かす。

## 変えたもの

| 何 | どこ |
| --- | --- |
| MCP の閉じ込めを uid のプールに一般化し、ブラウザのプール (3130000〜、ホーム `/var/lib/rag-system-browser/<利用者の uid>`) を足した。`/dev` を組む段 `PRIVATE_DEV` を ai-chat-base に移し、shm の大きさと渡す fd の数を引数に。変数は `CONFINE_*` | `chat/base/src/confine.rs` (旧 `mcp_confine.rs`)・`chat/harness/src/mcp.rs` |
| cgroup `browser` (全ブラウザで 8192 タスク・CPU 4 コア。メモリは 1 つずつ) | `core/src/converter.rs` |
| ブラウザ本体: 閉じ込めた起動 (`env -i`→`unshare`→`PRIVATE_DEV`→`prlimit`→`setpriv` (seccomp)→`env -C <ホーム>`→Chromium)・CDP のパイプ (fd 3/4、NUL 区切り)・利用者ごとのブラウザと会話ごとのタブ・止める仕組み・セッションクッキーの保存・ポップアップ・ダイアログ・ダウンロードの拒否・プレビューの網止め・壊れたときの作り直し | `src/services/browser/` (`mod.rs`・`launch.rs`・`cdp.rs`・`tab.rs`・`scripts.rs`・`cookies.rs`・`tests.rs`) |
| 出口の中継 `127.0.0.1:18412` (`EgressPolicy::public_web`、接続 1024・1 利用者 256・無通信 300 秒・寿命 1 時間) | `services/browser/mod.rs` |
| 道具の配線: 画面のタブに頼む代わりにサーバーのタブを直に呼ぶ。ブラウザで読んだものを `reads` に (K15)。claim/answer の口・`BrowserCalls`・出来事 `browser_call`・WISP の口・`browser_network` を消した | `src/ai_chat/browser_host.rs`・`chat_turn.rs`・`context.rs`・`api/ai_chat.rs`・`chat/contract/src/wire.rs` |
| ライブの口 `GET /api/fs/ai/chat/sessions/:session_id/browser/live` (WebSocket: コマ = CSS の幅と高さ 4 バイト + JPEG、状態、失敗はコード) | `src/api/ai_chat_browser.rs`・`api/mod.rs` |
| `/ai/status` に `browser` (設定・ログインあり・Chromium がある) | `chat/contract/src/chat_api.rs`・`ai_chat/status_payload.rs` |
| 設定: `FS_BROWSER_IDLE_MINUTES` (10)・`FS_BROWSER_MAX_RUNNING` (4)・`FS_BROWSER_MEMORY_MB` (2048)。`FS_BROWSER_WISP_*` を消した | `core/src/settings.rs`・`setup/host/10-settings.sh`・`docs/settings-reference.toml` |
| 見回り: 起動時に前の回の残りを殺し、30 秒ごとに止める | `app/workers.rs` (`chat-browsers`) |
| 画面: `BrowserLive` (canvas・ResizeObserver で幅・密度・mobile を送る・マウス・ホイール・タッチ (タップ = クリック、なぞる = ホイール)・キー (隠しの textarea、IME の確定は文字で)・アドレス欄と戻る/進む/再読み込み・失敗のコード)。ブラウザ欄はライブの画面を出し、ヘッダーの「ブラウザ」で開く (道具がまだ使われていない会話でも、ログインのために) | `src/chat/BrowserLive.tsx`・`browserLiveInput.ts`・`BrowserPanel.tsx`・`AIChatCore.tsx`・`useChatAgentSettings.ts`・`ragChatTransport.ts`・`chatTransport.ts`・`locales/*.json` |
| 消したもの (画面): `/browser.html`・`browser-page.js`・`browser-ops.js`・`src/chat/browser/` (中継・枠・取り決め)・「ブラウザを開く」・`vite.browser-page.ts`・Caddy の `cross-origin-isolated` と `BROWSER_PAGE_CONTENT_SECURITY_POLICY`・gecko と日本語フォントの資産 | `apps/frontend-web/`・`setup/container/80-caddy.sh`・`deploy/content-security-policies.env`・`web-assets.manifest.json`・`.gitignore` |
| インストーラ: `install_browser` (版 158.0.8127.88、linux64/linux-arm64 の sha256 を固定、ldd で足りないライブラリを確かめる、古い版を消す)・依存と `fonts-noto-cjk`・ホームと状態の置き場・nft の規則と起動時の確認 | `setup/container/10-packages.sh`・`85-users-and-storage.sh`・`90-loopback-guard.sh`・`99-main.sh`・`setup/constants.json` |
| 文書 | `docs/chat-harness.md`・`docs/AI_Chat.md`・`docs/setup.md` (版の上げ方)・`THIRD_PARTY_NOTICES.md`・`docs/assets-distribution.md`・`CLAUDE.md` |

## 検証

- ホスト: `cargo test -p fs --lib` 1611 件 (本物の Chromium `RAG_TEST_CHROMIUM` で `services::browser` 16 件: 開く・読む・クリック (ナビゲーションを待つ)・Enter での送信・スクロール・覆われた要素の拒否・ダイアログ・PNG・プレビューの網止め (要求が届かない)・幅と mobile とタッチ・見ている最中の幅の変更・ポップアップを閉じて同じページで開く・止めて起こしてもセッションクッキーが残る・レンダラを落として作り直す・ブラウザを kill -9 して同じプロファイルで起動し直す・公開ウェブの方針ではループバックに届かない)。`ai-chat-base` 41 件・`ai-harness` の MCP と番人・`rag-core` の cgroup の試験。clippy は 0 件。
- 画面: `tsc -p tsconfig.app.json`・触ったファイルの eslint は 0 件。vitest 全体 3927 件のうち落ちるのは `unusedExports` の 1 件で、別のコミット (01a2aeff の `joinGeneration`、gerber の `OUTLINE_GAP_MM`) のもの。
- dev: 方針の「P6 の結果」。閉じ込め (uid・cgroup・権限・seccomp・名前空間・見える場所)、網 (直接の外向き・UDP・ループバックは nft が断る、中継は 127.0.0.1 と 169.254.169.254 を 403)、ライブの画面 (デスクトップとスマホの幅、日本語の字)、モデルの道具 (navigate・snapshot)、セッションクッキーの保存。

## 後から直したもの (同じ日)

- 見ている最中に幅を変えると新しい幅のコマが来なかった (「Screencast is already active」): 止めてから始め直す (c2c2bfe9)。
- プレビューが外へ出られた: `window.open` で開いたウィンドウのアドレスを会話のタブで開いていた (網止めを解いて)。プレビューが開いたウィンドウは、ブラウザ全体の auto-attach で始まる前に止め、要求を横取りしたまま閉じる。WebSocket は Fetch が見ないので、HTML の先頭に通信を禁じる CSP を置く。ページ自身の移動は「中止」にしてプレビューを残す。試験は、画像・fetch・WebSocket・新しいウィンドウ・移動・フォームのどれも試験のサーバーに届かないことを見る。
- 古い会話を開くだけでライブの画面 (と Chromium) が始まり、開いた欄が見ている画面に数えられ続けて見回りで止まらなかった: 自動でライブにするのはターンの間だけ。後から開いた会話はスクリーンショットの欄と「ライブで見る」。裏に回ったタブは接続を閉じ、15 分触られずページも変わらない欄は離れる。
- egress の試験の uid (3130001・3130002) がブラウザのプールに入り、dev の nft に止められていた: どのプールでもない 3160001・3160002 へ。dev の root で `ai-chat-base` と `ai-harness` の試験が全部通る。

- ライブの画面でキーボードの入力を受け付けなかった (利用者の報告): 画面 (canvas) を押すと、ブラウザの既定の mousedown がフォーカスを本体へ移し、キーを受ける隠しの textarea から外れていた。pointerdown の既定の動作を止めてから textarea にフォーカスを渡す。dev の実画面で、ライブの画面の検索欄 (lite.duckduckgo.com) をクリックし、「日本 rustx」を入れて Backspace・Enter で「日本 rust」の検索結果が出た。試験 `browserLive.test.tsx` (直す前の作りで落ちることを確かめた)。

- 日本語入力の体感が悪かった (利用者の報告): 変換中の文字がどこにも見えず (見えない入力欄の中で変換して、確定で初めてページへ送っていた)、候補の窓も欄の左上の隅に出ていた。変換中の文字を `Input.imeSetComposition` でリモートのページの入力欄にそのまま出し (確定は `Input.insertText` が置き換える、取り消しは空の変換で消す)、操作のたびにサーバーがページのカーソルの位置 (`{"t":"caret"}`、`scripts.rs` の `CARET`。入力欄は写しで測る) を返し、見えない入力欄をそこへ動かす (候補の窓が打っている文字の横に出る)。試験: 本物の Chromium で変換・確定・取り消しとカーソルの位置、画面の試験で変換の出来事とカーソルの位置。dev の実画面で、模擬の IME (CDP) の「にほんご」が検索欄に下線付きで出て、「日本語」に確定した (785295d2)。実機の IME での確かめは利用者。

- ツールの記録のスクリーンショットのカードを押しても画像が拡大されるだけだった (利用者の報告): カードの画像を、ブラウザ欄を開くボタンにした (`OpenBrowserContext`、`browserOpen.ts`)。サーバーにブラウザがあればライブの画面で開き、ライブのページが空 (止まって起動し直した新しいタブ) ならカードのアドレスを開く (`BrowserLive` の `startUrl`、1 回だけ)。ブラウザが無い構成では、その画面の段を欄に出す。欄の無い所 (共有のページなど) では今までどおり拡大。ヘッダーのボタンと「ライブで見る」も、空のページなら最後の画面のアドレスを開く。試験 `browserScreenCard.test.tsx`・`browserLive.test.tsx`。dev の実画面で、デスクトップとスマホの幅で、カードを押すとライブの画面が開き、バックエンドを再起動した後も example.com が開いた。

## 気をつけること

- Chromium 自身のサンドボックスは切っている (`--no-sandbox`)。レンダラが破られると、その利用者のブラウザの uid (その利用者のログインのすべて) が取られる。外へは中継の口しか行けず、ほかの利用者のブラウザ・データの置き場・バックエンドには届かない。
- 固定した Chromium は古くなると知られた穴を持つ。Stable が進んだら `RAG_BROWSER_VERSION` と sha256 を上げる (`docs/setup.md`)。
- 中継に鍵は無い (MCP の中継と同じ)。同じ機械のほかの利用者も使えるが、行けるのは公開ウェブだけ。
- 無認証の構成ではブラウザを出さない。定期実行にもブラウザの道具を渡さない。
