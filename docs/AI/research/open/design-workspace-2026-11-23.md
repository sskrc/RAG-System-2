# デザインの機能: open-design と Claude Design、いまのチャットにあるもの (2026-11-23)

利用者の依頼: 「https://github.com/nexu-io/open-design を参考に、Claude Design のようなデザインの機能を作る」。
この文書は事実だけを書く。どう作るかは [design-workspace-2026-11-23.md](../../plan/done/design-workspace-2026-11-23.md) (plan)。残り (dev の実機) は [design-workspace-remaining-2026-11-23.md](../../plan/open/design-workspace-remaining-2026-11-23.md)。

## 1. 参考にするもの

### 1.1 Claude Design (Anthropic Labs、2026-04-17 公開)

公開の紹介 (anthropic.com/news/claude-design-anthropic-labs、claude.com/design) と各社の記事から分かる形。

- 左にチャット、右にキャンバス。最初の版をキャンバスに出し、そこから詰める。
- デザインシステム: 会社のコード・ファイルから色・字・部品の決まりを作り、以後の作品に自動で当てる。
- 詰め方は 3 つ。**要素へのコメント** (キャンバスの要素を指して直しを頼む)、**直接の編集** (文字をその場で書き換える)、**つまみ** (Claude が作るスライダー。余白・色・密度など)。
- 書き出し: URL・フォルダ・PDF・PPTX・単体の HTML・Canva。Claude Code への引き渡し。
- 作るもの: 試作 (Web・アプリの画面)、スライド、1 枚もの、ポスターなど。

### 1.2 open-design (nexu-io/open-design、Apache-2.0、TypeScript)

「Claude Design の開かれた代わり」を名乗る、手元で動くデザインの作業場。リポジトリは 14,000 ファイル余りで、大半は配布・プラグイン・テンプレートの資産。
中心の考えは次のとおり (README.md・CONTEXT.md・docs/modes.md・docs/prompt-composition.md・apps/daemon/src/prompts/)。

- **プロジェクトと成果物**: プロジェクトは会話と成果物を持つ。成果物は 1 つの入口の HTML (`index.html`) と、その種類を書いた添え書き (manifest)。プレビューはサンドボックスの iframe で HTML を描く。
- **エージェントは持たない**: Claude Code・Codex などの CLI か、BYOK の API の口をデザインの頭として使う。ファイルの道具のある実行では HTML をファイルに書き、無い実行では `<artifact>` の塊を 1 つ返す。
- **DESIGN.md (デザインシステム)**: 色の役割・字・部品・レイアウト・奥行き・すること/しないこと・レスポンシブ・エージェントへの指示、の節を持つ Markdown。毎回の生成がこれを「ブランドの決まり」として読む。同梱は 151 (多くは実在のブランド名のもの。出どころは VoltAgent/awesome-design-md (MIT) ほか)。新しい形は `tokens.css` (CSS 変数) と部品の見本も持つ。
- **方向性 (directions)**: ブランドが無いとき、はっきり違う 5 つほどの見た目の流派 (編集誌風・現代ミニマル・技術系・あたたかい手作り風など) から選ばせる。1 つは「表示の書体・本文の書体・6 色 (OKLch)・レイアウトの構え・参考」を持ち、選ぶとその値を HTML の `:root` に入れる (`prompts/directions.ts`。huashu-design (MIT) の考えを元にしたと書いてある)。
- **作る物の種類**: Prototype (Web・モバイル・デスクトップの画面)・Deck (スライド)・Live artifact (データを持つダッシュボード)・Media (画像・動画・音)。種類ごとの SKILL.md (手順・種の HTML・節の雛形・自己点検の表) を、選んだものだけプロンプトに入れる。
- **確認の質問 (`<question-form>`)**: 大事な情報が足りないときだけ、少しの問いを出す。直しの依頼・「すぐ作って」には出さない。
- **コメントの印 (`data-od-id`)**: 節ごとに id を付けさせ、画面のコメントがその要素を指せるようにする。
- **つまみ (tweaks)**: 見た目の決めを CSS 変数 (`--accent`・`--scale`・`--density` ほか) に寄せ、その変数を動かす操作の欄を付ける。色は自由な色選びでなく 5〜8 の候補から。
- **講評 (critique)**: 哲学・視覚の階層・細部・機能・新しさの 5 軸で 0〜10 を付け、残す/直す/すぐ効く直し、の 3 つを出す。
- **スライドの取り決め**: `<html data-od-deck-protocol="1">`・`id="deck-stage"`・頁の移動の `postMessage`・印刷用の `@media print`。PDF はこの印刷で作る。
- **プロンプトの柱** (`prompts/core-slim.ts`): 役 (上級のプロダクトデザイナー、利用者は上司)・作る物の種類ごとの基準・指示の優先順 (今の依頼 > 選んだ手順とデザインシステム > 利用者の指示 > 柱)・プロンプトの注入への守り・確認の段→作る段→詰める段。

取り込むときの注意 (事実):
- 同梱のデザインシステムの多くは実在のブランドの名と色を使う。
- 方向性・つまみ・講評は huashu-design (MIT) を元にしたと書いてある。
- コードと文は Apache-2.0。文をそのまま写すなら NOTICE と出どころの記載が要る。考え方 (節の立て方・軸の名) を借りて文を自分で書くなら要らない。

## 2. RAG-System のチャットにあるもの

調べた日の main (`c2fd292c`)。

### 2.1 HTML の成果物の道具はもうある (`create_simulation`・`update_simulation`)

- `apps/backend-rs/chat/harness/src/simulation.rs`。モデルが 1 つの HTML (JS と CSS を中に書く、200 KB まで) を書き、会話のメッセージの添付 (`simulation.html`、`text/html`) として置く。トレースには `{id, title, size}` だけ (`ToolPayload::Simulation`、`chat/contract/src/result.rs:131`)。
- `update_simulation` は `source_id` (`chat:<id>`) と `search`/`replace` の組で差分を当て、**新しい添付**として出し直す。元の版は残る。ただし**出した版の出来事は、どの版から作ったか (`source_id`) を持たない**。版の系統は画面から分からない。
- どちらも `defer: true` (定義は `tool_search` で後から読む)、提供元は `builtin:generate`。案内の文 (`tool_spec.rs:353-362`) は、スライド・画面の試作・`<design_system>` に触れている。
- 200 KB の上限は 3 か所に書いてある: `simulation.rs:24`・`useSimulationHtml.ts:7`・`simulation-frame.html:56`。

### 2.2 画面 (SimulationCard) と動かす枠

- カード (`apps/frontend-web/src/chat/SimulationCard.tsx`): 題・大きさ・「動かす」「コードを見る」「ID をコピー」・HTML の保存 (ブラウザで作る blob)。広げると全画面で、デスクトップ/タブレット/スマホの幅、プレビュー/分割/コードの表示。
- **「動かす」を押すまで、ページを読みも動かしもしない** (意図した決まりで、試験 `simulation-runs-on-request`・`SimulationCard.test.tsx` が持つ)。理由は WebRTC: Chrome 139 は CSP の `webrtc 'block'` を持たず、スクリプトの動く枠は TURN へデータグラムを出せる (`deploy/content-security-policies.env:17-38`、ai-router-security-review-2026-11-01.md U-1・RS-28)。
- 枠は 2 重: `simulation-host.html` (自分のスクリプトだけ、`frame-src 'self'`) の中の `simulation-frame.html` (sandbox `allow-scripts`、`default-src 'none'`、インラインだけ)。方針はヘッダー (Caddy `80-caddy.sh`) と `<meta>` (vite の開発サーバー) の 2 つで、`simulationFrame.test.ts`・`caddyFrontendPolicy.test.ts` が突き合わせる。
- 会話の添付の配信 (`GET /api/fs/ai/chat/sessions/:sid/attachments/:id`) は HTML をダウンロード (`application/octet-stream`) として返す。開いても動かない。
- カードは会話の添付の一覧から外してある (`chatMessages.ts:75`)。そのため「フォルダに保存」(`POST …/attachments/:id/save`、`is_file` は受ける) のボタンがカードに無い。

### 2.3 静的な HTML の表示 (スクリプトなし)

- ファイルの HTML の表示 (`HtmlPreviewPane.tsx`) は、既定でスクリプトを止める (`sandbox="allow-popups"` と srcdoc)。CSP は `withPreviewCsp` (`utils/htmlPreviewSrcDoc.ts`) を文書の先頭に置く。先頭に置く理由 (コメントの読み違いで meta が body に落ちた SC-66・SR-77) もそこに書いてある。
- srcdoc の枠は親の CSP (`SPA_CONTENT_SECURITY_POLICY`、`script-src 'self'`) も受け継ぐ。
- 調べた範囲では、`sandbox` に `allow-same-origin` だけを付けた (スクリプトなしの) 枠を親が操作する使い方は、このリポジトリにまだ無い。

### 2.4 デザインシステムの入口は配線の途中で止まっている

- ターンの要求に `design_system` (`chat/contract/src/turn_api.rs:179`) があり、エンジンは `<design_system>` の節 (`text.rs:28-30,56`、16,000 字まで) としてシステムプロンプトに入れる (`turns/run.rs:334` → `turn_loop.rs` → `prompt.rs` の `system_prompt_with_design`)。
- **RAG-System の側 (`ai_chat/chat_turn.rs` の `TurnShape`・`turn_body`) は、この欄を一度も入れない。** 置き場も画面も無い。

### 2.5 会話は 1 種類

- `ai_chat_sessions` (`stores/schema/metadata.sql:870`) に種類の列は無い。会話ごとの指示も無い (利用者ごとの指示 `ai_chat_user_preferences` だけ)。
- アプリのルール (`app_prompt`) は `chat_turn.rs` の `app_rules` が、出すツールの案内の文から作る。会話ごとに変える仕組みは無い。

### 2.6 横の欄の前例 (ブラウザ)

- `BrowserPanel.tsx` は会話の横の `<aside>` で、幅は `clamp(320px, 38%, 540px)`。`AIChatCore.tsx` がデスクトップでは会話の横に、スマホと埋め込みでは会話の上に置く。画面は会話のメッセージから集める (`browserScreens.ts` の `collectBrowserScreens`)。
- 頁 (タブ) は `router/tabs.ts` の表 `TABS` の 1 行で増える。

### 2.7 見た目の自己点検の道具

- `browser_preview_html` (`ai_chat/browser_host.rs`) は、シミュレーションの HTML を利用者のブラウザの firefox-wasm で開き、スクリーンショットをモデルに返す。**外との通信は遮断されない** (`docs/chat-harness.md` の「ブラウザ操作」)。

## 3. 差 (無いもの)

| Claude Design / open-design にあるもの | RAG-System |
| --- | --- |
| チャットの横の大きなキャンバス | カードの中か、全画面の窓だけ |
| 最新の版がすぐ見える | 「動かす」を押すまで何も描かない |
| 版の並び (どれから作ったか) | 出来事に元の id が無い |
| デザインシステムの置き場・選択 | エンジンの入口だけ。置き場・画面・配線なし |
| デザイン用のプロンプト (役・種類ごとの基準・方向性) | 案内の 1 行だけ |
| 要素へのコメント・直接の編集・つまみ | 無い |
| 書き出し (フォルダ・PDF) | ブラウザの blob の HTML だけ。フォルダへの保存はカードに無い |
| 会話の種類 (デザインのプロジェクト) | 会話は 1 種類 |
