# デザインの頁 (Claude Design のような作業場) (2026-11-23)

方針は [design-workspace-2026-11-23.md](../plan/open/design-workspace-2026-11-23.md)、調査は [design-workspace-2026-11-23.md](../research/open/design-workspace-2026-11-23.md)。段ごとに足していく。

## D1 版の系統

- `update_simulation` が出す版の出来事 (`simulation`) に、元の版の id `source` を入れた (`chat/harness/src/simulation.rs` の `save_simulation_page`)。id は会話の置き場が引いた行の id で、取り込みの後もエンジンの id (`file_…`) のまま (`server_ports.rs` の `shown`)。だから元の版の出来事の `id` と同じ綴りになる。
- 画面は `SimulationRef.source` として読む (`chatStreamEvents.ts` の `simulationOf`)。
- 確かめ: cargo `ai-harness simulation` 5 本 (新しい版は `source` を持ち、新しいページは持たない)・vitest `chatStreamEvents` 21 本。

## D2 会話の種類・D3 デザインシステム

- **会話の種類**: `ai_chat_sessions.kind` (`chat`・`design`、CHECK) と `design_system` (`builtin:<slug>` か表の id。外部キーにしない: 同梱のものは行を持たない)。索引は `(owner_uid, kind, pinned, updated_at, id)`。契約に `SessionKind` を足し、`ChatSession` は `kind`・`design_system` を持つ (`chatApi.generated.ts` を作り直した)。
  - `GET /ai/chat/sessions?kind=`・`POST /ai/chat/sessions {kind}` (既定 `chat`)。検索の当たりは `kind` を持つ (どの頁で開くか)。
  - **スキーマが変わったので、既存の `metadata.db` は開けない** (db.rs が違いを言って断る)。dev では消して作り直す。
- **ターン** (`ai_chat/chat_turn.rs`): 種類は会話の行から読む (要求からは読まない)。デザインの会話なら `app_rules` に `ai_chat/design/mod.rs` の `rules()` を足し、選んだデザインシステムの本文を `TurnBody.design_system` に入れる (エンジンが `<design_system>` で囲む。16,000 字まで)。他人のもの・消えたものは入れない (`design_system_body`)。
- **デザインの決まり** (`rules()`): 役・道具 (`create_simulation`/`update_simulation`、`tool_search` で読む)・聞くのは 3 問まで・作る物ごとの基準・方向性 5 つ・HTML の約束 (外を読まない・日本語の字体・`:root` の変数・`data-design-id`)・スクリプトなしで完成させる (キャンバスはスクリプトを動かさない)・スライドの形。文は open-design から写さず自分で書いた。
- **デザインシステム**: 表 `ai_chat_design_systems` (名前 80 字・本文 16,000 字・1 人 50 まで)。同梱 4 つ (`ai_chat/design/systems/*.md`: ニュートラル・和文エディトリアル・ナイトテック・あたたかい手ざわり、実在のブランドは使わない)。API は `GET`/`POST /ai/chat/design-systems`・`PUT`/`DELETE …/:id`・`PUT /ai/chat/sessions/:id/design-system` (同梱のもの・自分のものだけを選べる。ほかは 404)。消すと、それを選んでいた会話は「無し」に戻る。
- 確かめ: cargo の `ai_chat_store design ai_chat_preferences chat_turn` 44 本と `a_design_conversation_is_asked_with_its_rules_and_its_design_system`。

## D4 頁 `/design` とキャンバス・D4s 枠の安全・D5 要素へのコメント

- **頁**: `router/tabs.ts` に `design` (AI が使えるときだけ)。`components/Design/DesignPage.tsx` は `RagSystemChat` を `kind="design"` と作業の場 `DesignWorkspace` で置く。住所は `/design/<id>` (`chatAddress.ts` を頁ごとにした)。
- **チャットの部品の差し込み口** (`chat/chatWorkspace.ts`): `AIChatCore` の `workspace` に部品を渡すと、会話は左の細い列 (`clamp(320px, 30%, 440px)`)、一覧は引き出し、残りの幅が作業の場になる (スマホでは上下)。部品は会話・メッセージ・送る口・知らせる口・会話の変化を受ける。`kind` の会話だけを一覧し・作り・住所で開く (違う種類は「見つかりません」)。検索の当たりも頁の種類だけ。見出しの名前と「新しい…」の文は頁が渡す。
- **版の集め方** (`designVersions.ts`): トレースの `simulation` を古い順に読み、`source` が知っている版ならその作品に、知らなければ新しい作品にする。最後に変わった作品が先。
- **スクリプトを抜いた写し** (`designSanitize.ts`): DOMPurify で script・枠・plugin・`base`/`meta`/`link` を消し、住所は `#`・`blob:`・`data:` の画像/音/動画/字体だけを残す (SVG の `<use href="#…">` は残す)。スタイルの外の `url()` と `@import` も消す。先頭に offline の CSP と DNS 先読みの停止。枠は `sandbox="allow-same-origin"` だけ。
- **キャンバス** (`DesignCanvas.tsx`): デスクトップ 1280・タブレット 834・スマホ 390 の幅で組み、空きに合わせて縮める (拡げない)。枠の文書にアプリのスクリプトが印 (`data-design-hover`・`data-design-marked`) を付ける。印の色はアプリのトークンの値を読んで書く。リンクとフォームの送信は止める。
- **作業の場** (`DesignWorkspace.tsx`): 作品・版の選択、幅、キャンバス/コメント/コード、「スクリプトを動かす」(今の 2 重の枠 `SandboxFrame`)、端末への保存、フォルダへの保存 (`PlacePicker` と既存の保存の口)、デザインシステムの選択と管理 (`DesignSystemPicker.tsx`: 同梱を写して変える・新しく書く・ファイルを読み込む・消す)。何も無い会話には、作る物の 5 つの出発点。
- **会話の列**: 作業の場があるとき、ページの行は「キャンバスで見る」の行 (`SimulationOnCanvas.tsx`) になり、押すとその版がキャンバスに出る。会話の中では動かさない。
- **コメント (D5)**: コメントの状態で枠の中の要素をクリックすると、`data-design-id`・セレクタ・文字の抜粋 (`designTarget.ts`) と一緒に下書きになる。まとめて送ると、版の id とそれぞれの要素・コメントを 1 通のメッセージにする (`designComments.ts`)。デザインの決まりが「指した要素だけを直す」と言う。
- **ページのファイル名**: `create_simulation`/`update_simulation` の添付の名前を、固定の `simulation.html` から題 (`<題>.html`、使えない字は `-`、64 字まで) にした。フォルダに保存したとき何か分かるように。
- **確かめ (D4s)**: e2e `e2e/checks/design.mjs` 3 本を headless Chrome で。外 (x.example) を指す meta refresh・preconnect・stylesheet・`@import`・背景の `url()`・画像・リンク・スクリプトを持つ版を描かせ、要求 0、枠は `about:srcdoc` のまま、スクリプトは動かない (`data-ran` が付かない)。親が `addEventListener` で付けた聞き手は、スクリプトの無い枠の中でも呼ばれた。vitest 162 ファイル 1154 本、tsc、ESLint。
