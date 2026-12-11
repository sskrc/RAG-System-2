# HTML のプレビューとデザインで、https の外のスクリプトを既定で読む (2026-12-11)

Issue #36。方針は `html-external-scripts-2026-12-11.md` (plan)、調査は同じ名前の research。
利用者の求め (12-11): 「htmlプレビュー時に外のスクリプトも読み込むようにしてほしい。外部スクリプトの読み込みをデフォルトで許可。
AIChatのデザインツールも同様に」。

## 決めを替えたこと

- ファイルの HTML のプレビュー: `html-preview-scripts-by-default-2026-11-30.md` では「文書の CSP は通信と外の読み込みを止めたまま」だった。
  利用者の指示で、`https:` のスクリプト・スタイル・フォント・画像を読むようにした。
- デザイン: `design-scripts-run-2026-12-09.md` の枠は「何も読み込まない」だった。同じく `https:` の 4 種を読む。

## 受け入れた危うさ

- 読み込みのアドレスは枠の中のスクリプトが選べるので、枠が持つものを黙って外へ送る道になる。ファイルのプレビューでは、文書が相対パスで
  名指した読む人のファイル (`data:` で埋め込んだもの)。デザインでは、モデルが書いた中身 (会話が読んだものを含みうる)。
- ファイルの作者は、外のファイルを置いたサーバーで、誰がいつどこから開いたかを知れる (SC-67 で止めていた道。`offlineSrcDoc.ts` を使う
  ほかのビューアは今のまま何も読まない)。
- モデルが見る絵 (`design_create`・`design_update`・`design_run_script`) と `browser_preview_html` も、サーバーから外へ要求を出す。
  デザインの絵と `design_run_script` は確認なしで、定期実行のターンでも出る。
- `https:` は、アプリが https で出ているとき、アプリ自身の origin にも当たる (前は `default-src 'none'` で止まっていた)。枠や文書が
  `<img src="/api/…">` などでアプリへ要求できるが、枠の origin は opaque で、セッションのクッキーは `SameSite=Lax` なので、ログインの身元は
  付かない (`api/auth.rs`)。無認証の配置 (demo) では、その GET にもアプリが答える。答えを読むには CORS が要るので、ページが読めるのは
  表示 (画像) までで、中身の読み出しは無い。
- 利用者が 2026-12-11 (Issue #36) にこれを既定として求めた。

## `connect-src` を開けなかった理由

`fetch`・XHR・WebSocket・EventSource・ビーコンは今までどおり止める。開けると、ページが読める答えと本文つきの要求が増える。サーバーの描画では
`design_run_script` のスクリプトが確認なしにウェブへ要求して答えを読める (`http_request` なら POST と、読んだ後の GET は確認になる)。
外へ送る道は読み込みのアドレスで既に開いているので、開けても守りは変わらないが、読める答えの道は別物として閉じておく。
代わりに、データを取りに行くライブラリ (地図のタイルを fetch で取るもの・`d3.json` など) は動かない。モデルには「データは HTML に書く」と言う。

## 変えたこと

### 方針

- `deploy/content-security-policies.env` の `SIMULATION_FRAME_CONTENT_SECURITY_POLICY`:
  `script-src 'unsafe-inline' 'unsafe-eval' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:`
  (`media-src data: blob:`、`default-src 'none'`、`form-action`・`base-uri`・`webrtc 'block'` は今のまま)。`'unsafe-eval'` も足した
  (ページは丸ごとモデルのもので、止めても守るものが無い。`new Function` を使うライブラリのため)。`simulation-frame.html` の `<meta>` も同じ。
- ファイルのプレビュー (`htmlPreviewSrcDoc.ts`): `script-src`・`style-src`・`img-src`・`font-src` に `https:`。`connect-src 'none'` は今のまま。
  方針の後に `<meta name="referrer" content="no-referrer">` を足した。srcDoc の文書の `Referer` はアプリの頁 (開いているフォルダとファイル) で、
  スクリプトのある文書では `/preview-frame.html` のホストで、どちらも読み込みのたびに CDN へ行くため (デザインの枠は Caddy の `isolated` が
  `Referrer-Policy: no-referrer` を送っている)。
- 写し (`designSanitize.ts`) と、サーバーでの写しの書き出し (`draw_static`) は何も読まないまま。

### サーバー (fs)

- `services/browser/tab.rs`:
  - `PREVIEW_POLICY` を `OFFLINE_POLICY` (写しの書き出し・ページを空にする `preview("")`) と `running_policy()` に分けた。`running_policy` は
    env の `SIMULATION_FRAME_CONTENT_SECURITY_POLICY` を `include_str!` で読み、`sandbox` と `webrtc` を除いた `<meta>`
    (このブラウザは `webrtc` を知らず、モデルの読むコンソールに警告が出るため。UDP は `launch::flags` で止めてある)。
  - `show_offline` に答え手 (`Option<Answerer>`) を足した。あるときは `running_policy` で出し、ページの要求をその答え手に渡し、
    読み込みが落ち着く (答えている要求が無く 0.5 秒何も求められない) まで 15 秒待つ。超えたら `timedOut`。
  - `preview_running` (新規)、`draw_running` は答え手を取り、読み終わったかを返す。
  - `Asked` に `kind` (CDP の `resourceType`)。`State` に `web`。答え手が断ったページの移動は、`web` のときは「中止」(プレビューを残す)。
    `serve` は `web` を下ろす。
  - **ここで触ったのは `PREVIEW_POLICY`・`show_offline`・`preview`・`draw_running` のほかに、`Asked`・`State`・`answer_paused` の数行と
    `serve` の 1 行と試験。** `Fetch.requestPaused` の答え手の無い腕 (オフラインのプレビュー) は変えていない。
- `services/browser/web.rs` (新規): 答え手。`https:` の `GET` でページの移動でないものだけを、`EgressClient::public_web` で取る
  (ブラウザのクッキーは付かず、`Set-Cookie` は渡さない。`Referer` も付かない。ページの `Accept` と `Origin` (opaque なので `null`) だけを渡す。
  公開のアドレスの 80・443 だけ。リダイレクトは 5 回まで、`https:` のままのものだけ 1 回ずつ確かめて辿る。16 MiB・20 秒)。
  プロキシは 1 ページに 1 つ、最初の読み込みで立てる。
- `ai_chat/design/view.rs`: `draw_running` に答え手を渡す。読み終わらなかったら `Shown::late` → `DesignShots::late`。冒頭の説明を直した。
- `ai_chat/browser_host.rs`: `browser_preview_html` は `preview_running`。案内と定義の言葉。
- `ai_chat/design/mod.rs` の決まり (`MAKING`): 約束 (a) を「https の外のスクリプト・スタイル・Web フォント・画像は読める。通信と http: は止まる。
  写しは外のものを読まないので、見た目の土台は HTML の中の CSS に書き、外のものは無くても崩れない部分に使う」に。デザイン領域の説明・
  確かめ方の行も合わせた。
- `ai_chat/view_page.rs` の試験の `Asked` に `kind` を足した (1 行)。

### ハーネス

- `design_create` の `html` の説明。`external_use_note` は、`http:` と `//` で始まる外のアドレスと、通信 (`fetch`・XHR・WebSocket・
  EventSource・`sendBeacon`) だけを言う (前は `https` の読み込みにも当たっていた)。
- `DesignShots::late` と、その言葉 (`design_view.rs`: 「絵は読み込みの途中の姿かもしれません」)。

### 画面

- `chat.simulation.note`・`firstRun` (ja・en): 枠は https の外のファイルを読み、その要求のアドレスでページの中身を外へ送れる、と。
  `chat.capabilities.tools.browser_preview_html` (ja・en)。
- `HtmlPreviewPane.tsx`・`DesignRun.tsx`・`SimulationCard.tsx` のコメント。

### 文書と e2e

- `docs/chat-harness.md`・`docs/AI_Chat.md`・`docs/architecture.md`・`docs/frontend-preview.md` (外とつなぐビューアの一覧に HTML を足した)。
- `e2e/checks/design.mjs` の `design-runs-as-it-opens`: 動く枠は `https://x.example/a.css` などを読むようになったので、「外」に届いて
  はいけないものを、ページの `fetch` と移動 (`/script`・`/refresh`・`/link`) に絞った。`checks/simulation.mjs` は「外」が平文の http なので
  判定はそのままで、冒頭の説明だけ直した。

## 確かめたこと

- 実物の Chromium (ホストの `chrome-headless-shell`、`RAG_TEST_CHROMIUM`) で、新しい試験
  `a_running_preview_takes_its_https_loads_from_the_server_and_nothing_else`: `preview_running` のページの `https://cdn.test/lib.js` を
  答え手が渡してスクリプトが動き (`timedOut` は false)、平文 http の画像・2 つの `fetch` (https と http) は答え手にもループバックにも届かず、
  `location.href` の移動は中止されてプレビューが残り、コンソールに方針の警告 (`webrtc` を知らない旨) が出ない。前からの
  `a_page_is_opened_read_clicked_typed_into_and_previewed_offline` (オフラインのプレビューは何も出さない) も通った。
- `cargo test -p fs --lib -- services::browser ai_chat::design ai_chat::browser_host ai_chat::view_page` (実物の Chromium つき): 52 件。
  `web.rs` の試験 (読むものの判定・クッキーを渡さない・断る要求はプロキシも立てない)、`tab.rs` の
  `a_running_page_is_under_the_frames_policy_and_a_drawn_one_loads_nothing` を含む。`a_design_is_drawn_as_the_design_area_shows_it`
  (`design/view.rs`) は画面のサイト (`RAG_TEST_APP_SITE`) が無いので飛ばした (dev の画面が要る)。
- `cargo check -p fs --tests`: 警告・誤り 0。`cargo test -p ai-harness`: 306 件。
- 画面: `tsc -p tsconfig.app.json --noEmit` 0 件。vitest (`src/chat`・`src/components/Design`・`simulationFrame`・`caddyFrontendPolicy`・
  `htmlPreviewSrcDoc`・`FileExplorer/Viewers/Code`) 142 ファイル・1,045 件、(`htmlPreviewSrcDoc`・`FileExplorer/Viewers`) 184 ファイル・2,029 件。
  触ったファイルの eslint 0 件。
- 本物の CDN とネットワークへは流していない (`EgressClient` を通る取り寄せは、判定と答え手の形だけを試験した)。e2e も流していない。

## 残り

- **dev へ入れるときは Caddy の段 (インストーラ) が要る**: 枠の方針は Caddy のヘッダーとページの `<meta>` の両方が効くので、画面と
  バックエンドを入れ替えただけでは枠は外を読まない。
- 本物の CDN での通り道は確かめていない: dev の画面のデザイン領域とファイルの HTML のプレビューで CDN のスクリプト (例: Chart.js) が動くこと、
  モデルの絵にそれが写ること、`browser_preview_html` で同じこと (user-actions へ)。サーバーの取り寄せ (`EgressClient` → CDN) は、
  実物の Chromium でも偽の答え手で試しただけ。
- 止める設定は足していない。管理者が外の読み込みを止めたいなら、設定 (「外部サービス」の並び) を足すかどうかは利用者に聞く。
