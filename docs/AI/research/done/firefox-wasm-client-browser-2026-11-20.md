# チャットのブラウザ機能と firefox-wasm (クライアント側ブラウザ) の調査 (2026-11-20)

事実だけを書く。直し方・方針は書かない (`plan/` の仕事)。確かめていないことは「未確認」と書く。
調べた日: 2026-11-20。ai-chat は `~/Desktop/ai-chat` の HEAD 9598738 (v0.5.2)、firefox-wasm は GitHub の HeyPuter/firefox-wasm。

## 1. いまのブラウザ機能 (ai-chat)

### 1.1 動かしている場所

- **サーバー側の Chrome を CDP (Chrome DevTools Protocol) で操作する**。Playwright・別サービス・WebRTC は使わない。
  `ai-chat.toml` の `[turns] browser_cdp_url` (例 `http://127.0.0.1:9222`) に、運用者が headless Chrome などの CDP 口を立てて渡す。
  未設定ならツールは出ない (`apps/backend-rs/harness/src/browser.rs:5`、`docs/chat-harness.md:264-273`)。
- CDP クライアントは外部クレートなしの自前の RFC-6455 WebSocket (`browser.rs` の `CdpWs`、`:232` 付近)。`/json/version` 相当を引いて WS の URL を決める (`resolve_cdp_ws_url :389`)。
- 会話 (セッション) ごとに 1 タブ。`BrowserPool` が `target_id` を持ち、操作のたびに新しい WS をつないで `Target.attachToTarget` で `sessionId` を取り直す (`connect_tab :432`、`attach_target :413`。`sessionId` は発行元の WS 接続に紐づくため。docs/AI/prs/browser-cdp-reattach-2026-11-17.md)。
- AI-Router には**関係しない**。ブラウザは ai-chat の harness 内だけ。ai-router リポジトリに `browser_*` は無い (grep で `cdp` の部分一致が prs に散るだけ、ブラウザ機能の記述ではない)。RAG-System 側にもこの機能の部品は無い (チャットの画面は `@sskrc/chat-ui` 0.5.2 の取り込み。`apps/frontend-web/package.json:28`)。

### 1.2 道具 (`builtin:web` 配下、`defer: true`)

定義は `browser.rs:61-150`、名前の定数は `:27-33`。

| 道具 | 引数 | 動作 |
| --- | --- | --- |
| `browser_navigate` | `url` (必須、http/https のみ) | `Page.navigate` → 300ms 待ち → `document.title`・`location.href`・`body.innerText` の先頭 4000 字を返す (`run_browser_navigate :579`) |
| `browser_snapshot` | なし | `SNAPSHOT_SCRIPT` を `Runtime.evaluate`。`a, button, input, select, textarea, [role=button|link]` を最大 120 件、`data-ai-ref="eN"` を付けて `[eN] <tag role> 文字 -> href` の一覧と本文 8000 字を返す (`:642`) |
| `browser_click` | `ref_id` か `selector` | 確認待ち (`pending_operation`) を通る。承認後 `execute_browser_operation :712` |
| `browser_type` | `text` (必須)、`ref_id`/`selector`、`submit` | 同上 |
| `browser_scroll` | `direction` (up/down/top/bottom)、`amount` (既定 600) | `run_browser_scroll :757` |
| `browser_screenshot` | `full_page` | 会話ファイルに保存し、`ImageCopies` で JPEG にしてモデルへ渡す (`:809`) |
| `browser_preview_html` | `source_id`、`viewport` (desktop/tablet/mobile) | `create_simulation`/`update_simulation` の HTML を `about:blank` + `Network.setBlockedURLs` で外部遮断して描画し、スクリーンショットと JS エラーを返す (`:836`) |

- SSRF の遮断: `validate_browser_url :194` が http/https 以外とループバック・プライベート・リンクローカル IP を拒否。`[turns] http_allow_hosts` (設定 `ai_chat_http_allow_hosts`) で明示許可 (`:153-231`)。
- 操作 (click/type) だけが確認待ち。navigate・snapshot・scroll・screenshot は承認なし。

### 1.3 画面への流し方

- **動画でもストリームでもなく、操作のたびの静止画 (PNG) のスナップショット**。navigate・scroll・screenshot・preview_html・click・type の実行後に `Page.captureScreenshot` でビューポートを撮り (`capture_viewport_screen :551`、`save_browser_png :517`)、`chat_files` に保存して `browser_screen = { url, title, screenshot_id }` を結果に載せる (`build_browser_screen_value :503`)。
- 型: `ToolPayload::Browser(BrowserPayload { browser_screen })` (`apps/backend-rs/host-contract/src/result.rs`)、TS へは `apps/chat-types/src/turn.generated.ts` に生成。
- 画面の部品 (`apps/chat-ui/src/`、コミット 282028a、記録 docs/AI/prs/browser-live-screen-ui-2026-11-17.md):
  - `browserScreens.ts`: メッセージ列の `toolTrace` (子も再帰) から `browser_screen` を時系列に集める (`collectBrowserScreens`)。`operation_result.browser_screen` からも拾う。
  - `BrowserPanel.tsx` (+css): 会話欄の横 (デスクトップ) か上部 (モバイル・埋め込み幅、`compact`) のパネル。最新の画面を `transport.attachmentUrl(screenshot_id)` の `<img>` (`ZoomableImage`) で出し、前後のステップ移動・外部リンク (`safeLink`)・拡大・閉じるを持つ。ブラウザ操作が起きると自動で開く。
  - `BrowserScreenCard.tsx` (+css): 各ツール呼び出しのトレースの中の URL・タイトル・拡大できる画像のカード。`ToolTraceView.tsx`・`traceTimeline.ts` から呼ぶ。
  - `ChatHeader.tsx` のトグルボタン、`AIChatCore.tsx` の状態、`chatStreamEvents.ts`・`chatTypes.ts` の型、`locales/{ja,en}.json`、試験 `__tests__/browserPanel.test.tsx`。
- つまり画面は**サーバーが撮った画像の再生**で、利用者の操作は通らない (パネルから操作はできない)。

## 2. firefox-wasm (HeyPuter/firefox-wasm)

### 2.1 成熟度

- 説明 "Firefox in WebAssembly"。作成 2026-06-16、最後の push 2026-07-23 (調べた日の約 4 か月前)。★590、issue 9 件、アーカイブされていない。
- Release は v0.0.0・v0.0.1 (2026-07-15) と、master の push ごとに作り替わる `latest` (prerelease)。v0.0.1 以降の版は無い。npm への公開は未確認 (`gecko.js` は `private` でない workspace パッケージ、`version 0.0.1`)。
- README は 22 行で、ビルド手順と JIT の注意だけ。最後のコミットは "switch to wisp-js" (2026-07-22)。
- 作者の CI の注意書き (`.github/workflows/build-release.yml`) が「このワークフローは出発点」「RELEASE の経路は検証していない (検証は DEBUG ビルド)」と書く。

### 2.2 ライセンス

- リポジトリは **MPL-2.0** (`LICENSE`、GitHub の licenseInfo も mpl-2.0)。エンジン本体は HeyPuter/firefox のフォーク (`Makefile` の `FIREFOX_URL`、コミット 2e1e835a…を固定)。そのフォークの個別ライセンス・同梱物 (音声・フォントなど) の表記は未確認。

### 2.3 配布物・大きさ・ビルド

- Release の資産は 2 つだけ: `chrome-demo-v0.0.1.tar.gz` (54,972,763 B ≒ 52 MiB)、`gecko.js-v0.0.1.tar.gz` (36,693,926 B ≒ 35 MiB)。どちらも tar.gz (中身の展開後の大きさは未確認)。`SHA256SUMS` は無い。
- gecko.js の README: 配るのは巨大な 2 つの 2 進 `gecko.wasm` と `gecko.data` (v0.0.1 の API では `wasm: { url, compressed }` を必須で渡し、zstd 圧縮の `gecko.wasm.zst` も使える。glue と pthread ワーカーはバンドルに Blob URL でインライン)。chrome-demo はさらに Firefox のフロントエンドの GRE アセット `chrome-assets.tar.zst` を**ページを開くたびに取得・展開してメモリに置く** (`demo/chrome/vite.config.ts` のコメント)。
- CI のコメント: フルビルドは objdir 約 26 GB・`libxul.so` 約 3.4 GB・`gecko.wasm` 約 245 MB (無圧縮)・4 vCPU/16 GB で 2〜4 時間、LTO は 64 GiB 超のホストが必要。Linux 専用 (mac 不可)。emsdk 6.0.1・Rust 1.95・pnpm 9.12。したがってこちらでビルドせず Release の資産を取り込む前提になる (取り込みは `assets-dist.py` の仕組みで足りるかは未確認)。
- 実際に Release の資産をダウンロードして展開・実行した検証は**していない**。大きさは API の値。

### 2.4 ネットワークへの出方

- **WISP プロトコル** (MercuryWorkshop/wisp-protocol) の WebSocket が必須。Gecko の Necko の TCP ソケットを wasmfs のソケット層から `@mercuryworkshop/wisp-js` の `ClientConnection` (WebSocket 1 本、ストリーム多重) に流す (`gecko.js/lib/wisp-net.js`)。DNS は合成 IP (172.x) と名前の対応をクライアント側で持ち、WISP の CONNECT にホスト名を載せる。
- つまり**サーバー側に WISP サーバーが要る**。デモは Vite の開発/preview サーバーに `@mercuryworkshop/wisp-js/server` を載せ、`/wisp/` で ws を受ける (`demo/chrome/vite.config.ts`。`wisp.options.allow_loopback_ips = true` にしている)。オプション `wispUrl` で場所を指す。
- WISP サーバーは TCP を中継する汎用プロキシ (宛先は利用者側が決める) であり、SSRF 対策 (ループバック・プライベート IP の拒否など) は wisp-js のサーバーの設定に依る (既定値の細部は未確認)。TLS はクライアント側 (wasm の中) で終端するため、プロキシは暗号文しか見ない。
- WISP 以外の出口 (fetch での直接取得など) はこのエンジンには無い (未確認だが、`load()` のコメントが "http(s):// fetched over WISP")。

### 2.5 実行環境の要件

- **SharedArrayBuffer が必須** (pthread を使うため)。ページは **cross-origin isolated** (`Cross-Origin-Opener-Policy: same-origin` + `Cross-Origin-Embedder-Policy: require-corp`、gecko.js の README と chrome-demo の `vite.config.ts` が両方これを付ける)。
- SharedArrayBuffer と cross-origin isolation は**安全なコンテキスト (https か localhost)** でしか成立しない (ブラウザの仕様・一般の知識で、この調査では実測していない)。
- **WebAssembly JSPI (JS Promise Integration) が要る**。chrome-demo は `WebAssembly.Suspending` が無いと Launch を無効にして注意書きを出す (`demo/chrome/src/main.ts:219-226`。GPU の present 経路が JSPI で止まるため。Firefox は JSPI をフラグの後ろに置いている、とコメント)。Chrome 系で使える前提で、他のブラウザでの動作は未確認。
- CSP: 作者の側に必要な CSP の記述は無い。仕組みから必要なもの (実測していない、読んだコードからの推定): wasm のコンパイルに `'wasm-unsafe-eval'`、pthread ワーカーを Blob URL で作るので `worker-src blob:` と `script-src` に blob (本番の `SPA_CONTENT_SECURITY_POLICY` は `worker-src 'self' blob:`)、WISP のために `connect-src` へ wss の行き先。JS JIT (JS→wasm) は `GECKO_NOWASMJIT=1` で切れる。
- 描画は `<canvas>` へソフトウェア合成 (BGRA を 2D コンテキストで blit)。`GECKO_GPU` を立てると WebGL2 で、canvas の id が `screen` に強制される。プロファイルの保存は既定で OPFS (`gecko-profile`)。

### 2.6 埋め込み方と外から操作する API

- 埋め込みは **iframe ではなく ESM ライブラリ** `gecko.js` (`new Gecko({ canvas, wispUrl, wasm, assetBase, env, fs, profile, width, height, forwardInput })`)。ページ内の `<canvas>` に描く。公式のデモは `demo/embed` (最小) と `demo/chrome` (Firefox の画面ごと)。
- 公開メソッド (`gecko.js/js/index.ts`): `init()`・`load(url)`・`resize(w, h)`・`evalChrome(js)`・`destroy()`。入力は canvas のマウス・キー・ホイールを `forwardInput` でエンジンへ転送する。
- **`evalChrome(js)`**: Gecko の**クローム (特権) コンテキスト**で JS を評価し、結果を文字列で返す。ページの DOM を読む・クリックする・入力する・スクリーンショットを撮るための**専用 API は無い**。
  - スクリーンショット: 描画先が自分の `<canvas>` なので、ホスト側で `canvas.toBlob()` ができる (ソフトウェア合成の場合。GPU モードは別 canvas `#glout` を重ねる設計で、そのまま撮れるかは未確認)。
  - 本文・要素の取得とクリック・入力: クロームの JS から Gecko 内部の API (タブのブラウジングコンテキスト、JSWindowActor など) を呼べば作れる可能性があるが、**作者は提供しておらず、この調査では試していない** (未確認)。
  - 現在の URL・タイトルを返す API も無い (クローム JS 経由なら取れる見込み、未確認)。
- CDP・WebDriver・Marionette・Remote Agent に相当するものは README・API のどこにも出てこない (調べた範囲)。

## 3. RAG-System 側の制約 (事実)

### 3.1 本番の CSP (`deploy/content-security-policies.env`)

- アプリ本体: `SPA_CONTENT_SECURITY_POLICY="script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'"`。`default-src`・`connect-src`・`frame-src`・`img-src` は**制限していない** (script・worker・object・base だけ)。Caddy が出し、ビルドした `index.html` の meta にも入る (`setup/container/80-caddy.sh:325`)。
- したがって wasm のコンパイルと Blob の worker は今の本番 CSP で通る。外部への WebSocket (WISP) の `connect-src` もアプリ本体の CSP では妨げない。
- 別のポリシーを持つ頁 (`FRONTEND_OWN_POLICY_FILES`、`80-caddy.sh:242-257`): `/preview-frame.html` (`sandbox allow-scripts allow-popups`)、`/simulation-host.html`・`/simulation-frame.html` (チャットのシミュレーション、`default-src 'none'`・`webrtc 'block'`)、`/swf-frame.html`、STEP と WebVensim のワーカー、`/libs/webvensim/*`、`/netron/*`。`/v86.html`・`/lib/v86/*`・`/emulator.html`・`/emulatorjs/*`・`/libs/scratch/*` は CSP 無し (`-`、アプリの CSP を付けない)。
- 全体の応答に `X-Frame-Options SAMEORIGIN` (`/simulation-frame.html` だけ除外)、`X-Content-Type-Options nosniff`、HSTS は公開 URL が https のときだけ (`80-caddy.sh:332-372`)。

### 3.2 COOP/COEP・SharedArrayBuffer

- RAG-System の Caddy は **COOP/COEP を出していない**。`crossOriginIsolated` は偽 (`docs/fm-audio.md:130`、docs/AI/prs/fm-music-viewer-f0-2026-11-14.md:58。今回の `rg`/grep でも `Cross-Origin-*` を出す設定は `deploy/`・`setup/` に見つからなかった)。
- 現行の機能で SharedArrayBuffer を使うものは、確認できた範囲で無い。FM 音源のプレーヤーは使わない設計。WebVensim の記録に「Pyodide は割り込みに SharedArrayBuffer を使うので COOP/COEP も要る」とあるが、Pyodide は採用していない (docs/AI/research/done/webvensim-integration-2026-10-28.md:61)。

### 3.3 dev は平文 HTTP

- dev は平文 HTTP で `isSecureContext=false` (メモリの `insecure-context-web-apis`、`scripts/fm-audio/player-probe/harness.ts:162` が `isSecureContext`・`crossOriginIsolated` を測っている)。`crypto.randomUUID` 等が無いのと同じで、https でない origin (localhost 以外) では SharedArrayBuffer も cross-origin isolation も成立しない (仕様)。dev の rag-system-dev をそのままでは firefox-wasm の試験に使えない。https か localhost のトンネルが要る (どうするかは方針の仕事)。
- demo コンテナ (11-16) は https の `demo.rag-system.reach-world.net` (メモリより。今回確認していない)。

### 3.4 プレビューの iframe の仕組み

- `ScriptedPreviewFrame.tsx` が `/preview-frame.html` を iframe で出す。ページは `/preview-frame.js` だけを読む (`public/preview-frame.html`)。CSP は `sandbox allow-scripts allow-popups` (不透明な origin)、親から `postMessage` で中身を渡す。HTML の「スクリプトを実行」と .tsx のプレビューがこれ (`spa-csp-preview-frames` の記録)。
- チャットのシミュレーションは 2 重: アプリ → `simulation-host.html` (sandbox) → `simulation-frame.html` (sandbox、`default-src 'none'`)。どちらも @sskrc/chat-ui の `assets/` (`~/Desktop/ai-chat/apps/chat-ui/assets/`) にあり、RAG-System の Caddy が配って CSP を付ける。

### 3.5 COEP を付けたときの既存 iframe・サブリソース (推定。実測していない)

COEP `require-corp` の頁は、CORP ヘッダか CORS の無い別オリジンのサブリソースを読めず、また (一般の仕様) COEP の頁の中の iframe の文書も COEP を送らないと読み込みを拒否される。この前提で今のフレームを見ると:

| 部品 | 埋め込み方 | 見立て |
| --- | --- | --- |
| Collabora (Office) | `DocumentPreview.tsx:124` の iframe。Caddy の同じオリジンの経路 (`80-caddy.sh` の collabora 経路) 経由 | 同一オリジンだが、Collabora の応答が COEP を出さないので子の文書として拒否される見込み。Caddy で足す必要があるか、Collabora が自分の JS で SAB を使うか等は未確認 |
| Scratch | `/libs/scratch/*`、同一オリジン iframe (CSP 無し) | 同じく子の文書に COEP が要る (見込み)。中の外部取得 (アセット・拡張) は未確認 |
| WebVensim | `VensimPreview.tsx:284` が `/libs/webvensim/embed.html` を iframe。`default-src 'self'` で外部取得なし | 子の文書に COEP が要る (見込み) |
| diagrams.net | `DrawioPreview.tsx` が `editorUrl` (設定の外部サービス) を iframe | 別オリジンなので、その応答に CORP/COEP が無いと**確実に**読めない (見込み)。editorUrl が何かは未確認 |
| `/preview-frame.html` | sandbox の iframe | sandbox の不透明な origin の子も COEP を要する (見込み) |
| v86・EmulatorJS・Netron・PDF の組み込みビューア (`<iframe src={pdfUrl}>`) | iframe | 同上。PDF は Chrome の組み込みビューア |
| 外部ホストの画像・動画 (地図・OSM のタイル等) | `<img>` | `crossorigin` か CORP が要る (未調査) |

COEP の `credentialless` (Chrome 96+ ほか。Safari は未対応で、Firefox は 119 から) なら CORP のない別オリジンの no-cors サブリソースを資格情報なしで通す。ただし iframe の子文書への COEP 要求は残る (これらも仕様の一般知識で、この調査では実機で確かめていない)。**どのビューアが実際に壊れるかは未実測**。実測するなら、COOP/COEP を付けた dev で各ビューアを開く (dev は平文 HTTP なので https か localhost が要る)。

- 範囲を絞る手がある。COOP/COEP は文書ごとに付く応答ヘッダなので、firefox-wasm を動かす**専用の頁だけ**に付けて iframe で埋め込む形なら、親のアプリ全体は COEP なしのままにできる。ただしその iframe は親も cross-origin isolated でないと SharedArrayBuffer が使えない (`allow` 属性は SAB の許可を親から子へ渡さない。isolation は親子の両方が必要、というのが仕様) ので、実際に動くかどうかは**未確認**。別の top-level (別タブ・別ウィンドウ) にすれば独立に isolated にできる。どれにするかは方針の仕事。

## 4. 要点 (事実の整理)

- いまの機能: ai-chat サーバーが CDP でサーバー側の Chrome を動かし、操作のたびに PNG を撮って画面のカードに出す。AI-Router は無関係。7 つの道具 (`browser_navigate/snapshot/click/type/scroll/screenshot/preview_html`)。
- firefox-wasm は MPL-2.0・2026-06 開始・最後の push 2026-07-23・Release は v0.0.1 の 2 つの tar.gz (約 52 MiB と 35 MiB)・README 22 行の若いプロジェクト。必須: WISP サーバー、cross-origin isolation (COOP/COEP) + SharedArrayBuffer + 安全なコンテキスト、WebAssembly JSPI。
- 外から操作する API は `load`・`resize`・`evalChrome` と canvas の入力転送だけ。ページの読み取り・クリック・入力・スクリーンショットの専用 API は無い。
- RAG-System: 本番 CSP は wasm と Blob の worker を許す。COOP/COEP は未設定で、付けると既存の iframe 群 (Collabora・Scratch・WebVensim・diagrams.net・プレビュー枠・PDF ほか) に影響する見込みだが未実測。dev は平文 HTTP で SAB 不可。
