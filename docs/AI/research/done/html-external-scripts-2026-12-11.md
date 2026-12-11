# HTML のプレビューとデザインで外のスクリプトが読めない所 (2026-12-11)

Issue #36 (利用者): 「htmlプレビュー時に外のスクリプトも読み込むようにしてほしい。外部スクリプトの読み込みをデフォルトで許可。
AIChatのデザインツールも同様に」。

直し方は同じ名前の plan。ここには調べた事実だけを書く。

## 1. ファイルの HTML のプレビュー

- `HtmlPreviewPane.tsx` は文書を `withPreviewCsp` (`utils/htmlPreviewSrcDoc.ts`) で包む。文書の先頭の `<meta>` の CSP が
  `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'unsafe-inline' data: blob:; img-src data: blob:; …; connect-src 'none'`
  で、`https:` のスクリプト・スタイル・フォント・画像は一つも読めない。
- スクリプトのある文書は `ScriptedPreviewFrame` (`/preview-frame.html`、`sandbox="allow-scripts allow-popups"`、`allow-same-origin` 無し) で
  動く。Caddy がそのページに付ける方針 (`PREVIEW_FRAME_CONTENT_SECURITY_POLICY`) はサンドボックスだけで、読み込みを決めるのは文書の `<meta>`。
- 相対パスで名指すファイルは、画面が読む人のセッションで取って `data:` で埋め込む (`inlineHtmlAssets.ts`)。絶対のアドレスはそのまま残す。
  つまり枠の中には、読む人のファイルの中身が入る。
- 試験 `htmlPreviewSrcDoc.test.ts` の「shuts the network…」が、どの読み込みにも `https:` が無いことを固めていた。

## 2. デザインを動かす枠

- デザイン領域は作品を `simulation-host.html` → `simulation-frame.html` の 2 重の枠で動かす。枠のページの方針は
  `deploy/content-security-policies.env` の `SIMULATION_FRAME_CONTENT_SECURITY_POLICY`
  (`sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; …`)
  で、Caddy (`setup/container/80-caddy.sh` の `FRONTEND_OWN_POLICY_FILES`) がヘッダーで送り、ページ自身も同じものを `<meta>` に持つ
  (vite の開発サーバー用)。ヘッダーと `<meta>` は両方効く (重なった所だけが許される) ので、片方だけ広げても読めない。
- 試験: `simulationFrame.test.ts` (方針に `https?:` が無いこと・`<meta>` とヘッダーが同じこと)、`caddyFrontendPolicy.test.ts` (Caddy が
  env の値を送ること)。e2e `checks/simulation.mjs` は http の「外」への読み込みがどれも断られることを確かめる。
- 枠には `'unsafe-eval'` が無い (ファイルのプレビューとサーバーの描画にはある)。`new Function` を使うライブラリ (テンプレートを組むもの) は動かない。
- スクリプトを抜いた写し (`designSanitize.ts`: DOMPurify と offline の方針、`allow-same-origin` の枠) は、コメント・直接の編集・つまみ・
  印刷・書き出しに使う。外のアドレスは名前ごと消す。

## 3. モデルが見るデザインの絵 (サーバーのブラウザ)

- `design_create`・`design_update`・`design_run_script` の絵は、fs の `ai_chat/design/view.rs` が利用者のサーバーのブラウザの
  会話のものでないページ (`design-view`) で描く。作品は `Tab::draw_running` → `show_offline` (`services/browser/tab.rs`) が
  `Fetch.enable` で全部の要求を止めて失敗させ、`PREVIEW_POLICY` (`connect-src 'none'`・`https:` 無し) の `<meta>` を付けて
  `Page.setDocumentContent` で出す。外のファイルは、方針と `Fetch` の両方で読めない。
- そのページは利用者のブラウザのプロファイル (ログインのクッキーがある) の既定の文脈にある (`Target.createTarget` に別の文脈を付けない)。
  ブラウザに要求をそのまま通すと (`Fetch.continueRequest`)、クッキーが付き、答えのクッキーも残る。
- ブラウザの通信は出口のプロキシ (`--proxy-server`、バイパスは無し) を通り、公開のアドレスの 80・443 だけに届く
  (`launch.rs`・`EgressPolicy::public_web`)。サーバーの側にも同じ守りの `EgressClient::public_web` (クッキー無し・リダイレクトは呼び手が辿る) がある
  (`http_request` が使う)。
- ページの要求をサーバーが答える仕組み (`Tab::serve` の `Answerer`・`answer_paused`) が既にある。答えている数と最後に答えた時刻
  (`answering`・`answered_at`・`quiet_for`) も持つ。
- 描いてから撮るまでの待ちは 0.8 秒 (`show_offline`) と 0.7 秒 (`SETTLE`) の決まった時間だけ。外のライブラリが遅れて着くと、描けていない
  姿を撮る。
- `browser_preview_html` (会話の HTML ファイル) も `Tab::preview` → `show_offline` で、同じく何も読めない。`draw_static`
  (写しの書き出し) と画面のページを空にする `preview("")` も同じ道。

## 4. モデルへの言葉

- `design_create` の `html` の説明 (`chat/harness/src/design_page.rs`): 「外のファイル・CDN・Web フォント・外の画像は使えない」。
- `external_use_note`: `src="http`・`href="http`・`url(http`・`@import`・`fetch(` などがあると「枠はそれらをすべて止めます」と添える。
  `src="http` は `https` にも当たる。
- デザインの決まり `MAKING` (`ai_chat/design/mod.rs`) の約束 (a): 「外のファイル・CDN・Web フォント・外の画像は読めません」。
- `browser_preview_html` の案内 (`browser_host.rs`): 「外のファイル・CDN・外の画像は読めません」。
- 画面の言葉: `chat.simulation.note`・`firstRun` (枠はアプリのデータに届かない、WebRTC だけが外へ出る)。

## 5. 外へ出る道 (前の決め)

- ファイルのプレビュー: スクリプトを既定で動かすときに、ページの移動とポップアップで埋め込んだファイルを外へ送れることを受け入れた
  (`html-preview-scripts-by-default-2026-11-30.md`、PA-315)。外の画像などを読まないのは、作者が開いた人を知れないため (SC-67、`offlineSrcDoc.ts`)。
- デザイン: 開いたときから動かすときに、Chrome が `webrtc 'block'` を持たないので WebRTC で外へ出しうることを受け入れた
  (`design-scripts-run-2026-12-09.md`)。
