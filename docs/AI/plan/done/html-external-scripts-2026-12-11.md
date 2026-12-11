# HTML のプレビューとデザインで、https の外のスクリプトを既定で読む (2026-12-11)

調査は同じ名前の research。Issue #36 の利用者の求め (外部スクリプトの読み込みを既定で許す。AI チャットのデザインの道具も同様に)。

## 決めたこと

1. **読むもの**: `https:` のアドレスのスクリプト・スタイルシート・フォント・画像 (CDN のライブラリが動くのに要る組)。
   `http:`・アドレスの形の無いもの・外の音と動画・フレーム・ワーカー・フォームは今までどおり止める。
2. **`connect-src` は開けない** (`fetch`・XHR・WebSocket・EventSource・ビーコン)。開けると、ページが読める答えと本文つきの要求が増え、
   サーバーの描画では `design_run_script` から、`http_request` なら確認になる要求 (POST、読んだ後の GET) が確認なしで届く。一方、読み込みの
   アドレスで外へ送る道は `script-src https:` と `img-src https:` で既に開くので、閉じても出口は塞がらない。データを取りに行くライブラリ
   (地図のタイルを fetch で取るもの・`d3.json`) は動かない。データはページに書く、とモデルに言う。
3. **同じ方針を 3 か所に**: デザインの枠 (env とページの `<meta>`)、ファイルのプレビュー (`htmlPreviewSrcDoc.ts`)、サーバーの描画。
   サーバーの描画は env の値を `include_str!` で読み (`running_policy`)、枠と同じ方針で描く (`sandbox` と、このブラウザが知らず
   コンソールに警告を出す `webrtc` は除く)。ファイルのプレビューは埋め込み用の `data:`・`blob:` を持つので別の行のまま、同じ指示に `https:` を足す。
4. **枠に `'unsafe-eval'` を足す**: ファイルのプレビューとサーバーの描画にはあり、枠に無かった。ページは丸ごとモデルのものなので、eval を
   止めても守るものが無く、`new Function` を使うライブラリが動かなくなるだけ。
5. **サーバーの描画は、ブラウザに取らせずサーバーが取る**: ページはログインのあるプロファイルにあるので、ブラウザに通すとクッキーが付く。
   ページの要求は `Fetch` で止めたまま、`https:` の `GET` (ページの移動でないもの) だけを `EgressClient::public_web` で取って
   `Fetch.fulfillRequest` で渡す (クッキー無し・公開のアドレスだけ・リダイレクトも `https:` だけ 1 回ずつ確かめる・16 MiB・20 秒)。
   ほかは断る。ページの移動は「中止」にしてプレビューを残す。`Tab::serve` の答え手の仕組みに乗せる。
6. **読み込みを待つ**: 決まった待ちだけでは遅いライブラリの前に撮るので、答えている要求が無く 0.5 秒何も求められないまで待つ (15 秒まで)。
   超えたらその時の姿を撮り、モデルにそう言う (`DesignShots::late`)。`browser_preview_html` は `timedOut` で言う。
7. **写しは今のまま**: スクリプトを抜いた写し (`designSanitize.ts`) と、サーバーでの写しの書き出し (`draw_static`) は何も読まない。
   外の CSS や字体は写しでは消えるので、見た目の土台は HTML の中の CSS に書く、とモデルに言う。
8. **`browser_preview_html`** も同じ (枠と同じ方針、サーバーが取る)。会話がファイルなどを読んだ後は、今までどおり開く前に確認が要る。
9. 言葉: `design_create` の説明・`external_use_note` (http: と `//` と通信だけを言う)・`MAKING`・`browser_preview_html`・画面の
   `chat.simulation.note`・`firstRun`。
10. 設定のスイッチは足さない (利用者は「既定で許可」と言った。止める設定が要るかは報告で聞く)。

## 受け入れる危うさ (利用者の求め、2026-12-11、Issue #36)

- 読み込みのアドレスは、枠の中のスクリプトが選べる。枠が持つもの (ファイルのプレビューでは埋め込んだ読む人のファイル、デザインでは
  モデルが書いた中身で、会話が読んだものを含みうる) を、そのアドレスに載せて黙って外へ送れる。
- 外のファイルを置くサーバーは、誰がいつ開いたかを知る (SC-67 で止めていた道。`offlineSrcDoc.ts` のほかのビューアは今のまま)。
- サーバーの描画 (`design_create` の絵・`design_run_script`) も、確認なしの外への道になる。定期実行のターンでも同じ。

## 段

| # | 段 | 状態 |
| --- | --- | --- |
| E1 | 枠の方針 (env・`simulation-frame.html` の `<meta>`) と試験 `simulationFrame.test.ts` | ✅ 12-11。vitest (`src/chat`・`src/components/Design`・枠と Caddy の方針・ファイルのプレビュー) 142 ファイル 1,045 件 |
| E2 | ファイルのプレビューの方針 (`htmlPreviewSrcDoc.ts`) と試験。読み込みに `Referer` を付けない `<meta name="referrer">` | ✅ 12-11。vitest (`htmlPreviewSrcDoc`・`FileExplorer/Viewers`) 184 ファイル 2,029 件 |
| E3 | サーバー: `running_policy`・`show_offline` の答え手・読み込みの待ち・`services/browser/web.rs`・`Asked::kind`・`draw_running`・`preview_running`。試験 (方針・読むものの判定・クッキーを渡さない・実物の Chromium でのプレビュー) | ✅ 12-11。実物の Chromium (`RAG_TEST_CHROMIUM`) で `cargo test -p fs --lib -- services::browser ai_chat::design ai_chat::browser_host ai_chat::view_page` 52 件 (新しい `a_running_preview_takes_its_https_loads_from_the_server_and_nothing_else` を含む)。`cargo check -p fs --tests` 0 件 |
| E4 | デザインの絵の「読み終わらなかった」(`DesignShots::late`)・`browser_preview_html` の答え手 | ✅ 12-11。`cargo test -p ai-harness` 306 件 |
| E5 | 言葉 (モデル・画面) と文書 (`chat-harness.md`・`AI_Chat.md`・`architecture.md`・`frontend-preview.md`)、e2e の言葉と `design-runs-as-it-opens` の判定 | ✅ 12-11 (e2e は流していない) |
| E6 | 実物の通り道 (CDN のスクリプトが dev の画面の枠・ファイルのプレビュー・サーバーの絵で読めること) を確かめる。dev は Caddy の段 (インストーラ) が要る | user-actions へ移す (coordinator) |
