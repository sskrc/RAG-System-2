# デザインの頁 (Claude Design のような作業場) (2026-11-23)

方針は [design-workspace-2026-11-23.md](../plan/done/design-workspace-2026-11-23.md)、調査は [design-workspace-2026-11-23.md](../research/done/design-workspace-2026-11-23.md)。段ごとに足していく。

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

## D6 直接の編集・D7 つまみ

- **直接の編集**: 作業の場の「文字を直接直す」で、枠の中の**文字だけの要素** (子の要素を持たない HTML の要素) をクリックすると、その要素だけが `contenteditable="plaintext-only"` になる。Enter か外のクリックで確定し、変わっていれば `{selector, before, after}` を残す。文字だけでない要素は「コメントで頼んで」と言う。キーの聞き手は ESLint の決まり (キーは shortcuts の表で) に合わせて付けず、Enter は `beforeinput` の改行で受ける。
- **つまみ**: モデルが `<script type="application/json" id="design-tweaks">` に変数・名前・候補 (2〜8) か範囲を宣言する (デザインの決まりに足した)。作業の場が読み (`tweakControlsOf`、変数の名・値の字を確かめる、12 個まで)、横の欄 (`DesignTweaks.tsx`) を出す。動かすと枠の `:root` に値を書くので、すぐ描き変わる。
- **版として残す**: 写しは残さない。モデルの書いたページを `DOMParser` で読み、同じセレクタの要素に元の文字があるのを確かめて変える (`withTextEdits`、合わないものは数を言う)。つまみは head の終わりの `<style data-design-tweaks>` 1 つ (次は置き換える)。ページのスクリプトはそのまま残る。
- **置き場** (`POST /api/fs/ai/chat/sessions/:id/designs {source, html, title?, made}`、`ai_chat/design/canvas.rs`): デザインの会話の、元の版がその会話の HTML であること、200 KB まで、ターンが書いている最中でないこと、を確かめる。会話の終わりに、モデルが書いていない assistant の行を足す (文は空、トレースは `canvas_edit` の 1 行で `simulation` に新しい版と `source`、`transcript` は `[]`)。プロンプトの履歴には入らない (`transcript_for_prompt` は空の行を飛ばす)。
- **モデルへの知らせ**: デザインの会話の次のターンで、いちばん新しい版がキャンバスで作ったものなら「利用者がキャンバスで新しい版を作りました: chat:<新> (元の版 chat:<元>)。次に直すときは、この版を元に」をメッセージの前に置く (`canvas_note`)。
- 画面は残したあと会話を読み直し、最新の版 (残した版) を出す。会話の列には「キャンバスで編集」の行が出る。
- 確かめ: cargo `design chat_turn` 21 本、vitest `designEdits.test.ts` ほか、e2e `design-edit-and-tweak-keep-a-version` (要素を打ち替え・Enter で 1 行のまま確定・つまみで色が変わる・送った HTML にスクリプトとつまみの規則が入る・会話を読み直す)。

## D8 PDF・D9 会話の画像・D10 自己点検

- **PDF (印刷)**: 作業の場の「PDF に書き出す (印刷)」が、キャンバスの枠の `contentWindow.print()` を呼ぶ。枠の `sandbox` は `allow-same-origin allow-modals` (枠の中のスクリプトは動かないので、枠の側から窓は開けない)。決まりに `@media print` を書くこと (スライドは 1 枚 1 頁、背景の色を刷る、操作の部品を隠す) を足した。
- **会話の画像** (`designImages.ts`・`useDesignPictures.ts`): ページの `src="chat:<id>"`・`url(chat:<id>)` を、会話の添付として読み (別の会話の id は見つからない)、先頭のバイトで png・jpeg・gif・webp・avif と分かったものだけ `data:` にしてキャンバスと「スクリプトを動かす」の枠に渡す。保存するページは `chat:<id>` のまま。決まりに「会話の画像は chat:<id> で使える・要れば generate_image で作る」を足した。
- **自己点検と講評**: 決まりに、`browser_preview_html` で開いて重なり・はみ出しを直してから答える (外を読むページは開かない) と、講評の 5 つの軸を足した。
- **行わない**: PPTX・Canva・URL での公開 (plan の「行わないこと」)。
- 確かめ: vitest 40 ファイル 216 本 (Design と番人)、cargo `design chat_turn` 21 本、e2e `design-canvas-draws-without-scripts` に画像と印刷を足した。

## 仕上げの直し (2026-11-23)

- **写しが図の属性を消していた**: DOMPurify は、自分の短い一覧の外の属性の値を `ALLOWED_URI_REGEXP` で試す。住所の決まり (`#`・`blob:`・`data:` だけ) をそこに書いたため、SVG の `viewBox`・`d`・`width`・`fill`、`type`・`colspan` まで消えていた。既定の形の正規表現に戻し、住所の決まりは住所を持つ属性 (`src`・`href`・`srcset`・`poster` ほか) だけにフックで当てた。`designSanitize.test.ts` に図・表・フォームの場合を足した。
- **CSP の層だけで止まることを確かめた**: 写しのスタイルに、消す処理が読まない `image-set("https://x.example/…")` を残し、e2e で、要求は出ようとするが `blockedReason: csp` で止まり、ネットワーク (模擬の口) には何も届かないことを確かめた。
- **残せなかった版の行を戻す**: `save_canvas_version` で添付の行か中身の書き込みが失敗したら、足した空の行を消す (`remove_canvas_line`)。
- **端末への保存は画像を入れた写し**: `chat:<id>` は会話の外では読めないため。フォルダへの保存は元のページのまま (remaining に書いた)。
- `lib.rs` のチャットのファイルの一覧に `design` を足した (番人 `every_file_of_the_chat_has_a_place`)。
- `metadata.sql` の `ai_chat_design_systems` を、`ai_chat_user_preferences` の注釈とその表の間に挟んでいた。注釈の下に表を戻し、デザインシステムの表はその前に置いた (DDL は変わらない)。

## 確かめ (全体)

- cargo: `fs --lib` 1544 本 (全部)、`ai-harness` 266 本、`ai-host-contract` 28 本。
- vitest: 全体 3884 本のうち 3 本が落ちる。どれもこの変更のものでない: `iframeSandbox.test.ts` は `chat/BrowserPanel.tsx:148` (11-21 の変更)、`voxParser`・`kicadPcbLayers` は負荷の下の時間の試験 (単独なら通る)。
- e2e: `design.mjs` 4 本が通る。チャットの `chat.mjs` は 23 本中 11 本が落ちるが、変更の前の版 (`c2fd292c`) でも同じ 11 本が落ちる (名前で比べて同じ)。
- 本物のモデルのターンと dev の実機は、まだ (remaining)。

## dev・demo に入れた (2026-11-23、`edd37af1`)

利用者の OK (「dev と demo に入れて実機で確かめて」) を受けて入れた。

- **DB は消さずに、変わった表だけ組み直した。** 判断待ちでは「`metadata.db` を消して作り直す」と書いたが、変わったのは `ai_chat_sessions` (`kind`・`design_system`・索引)、`shares` (`chat_session_id`。11-22 の共有リンク `a5d8f540` の分で、まだ入っていなかった)、新しい表 `ai_chat_design_systems` の 3 つだけだった。使い捨ての道具 (リポジトリには置かない) で、`ensure_schema` と同じ比べ方 (注釈を除き空白をならした DDL) で差を出し、違う表は名前を替えて新しく作り、共通の列を写して古い表を消し、索引を作り直した (`foreign_keys=OFF`・`legacy_alter_table=ON`、1 つのトランザクション)。先に DB の写しで試し、本物はサービスを止めて `sqlite3.backup` で `metadata.db.bak-design-2026-11-23` に退避してから当てた。
  - dev: 会話 201 件・`shares` 0 件がそのまま。demo: 会話 3 件。どちらも差 0・`foreign_key_check` 0・`integrity_check` ok・新しいバイナリは `SchemaMismatch` なしで起動。
- **dev**: HEAD の `git archive` (`apps/backend-rs`・`deploy`・`setup/constants.json`・`scripts/build-info.sh`) を `clean-src` に入れ替え、`rag-dev-build` で `cargo build --release --locked --workspace --bins` (2 分 57 秒)。バイナリに `edd37af1` が入っていること、`rag-backend`・`rag-index-worker` が active なことを確かめた。dev はログインが要るので、画面は dev では開いていない (同じコードの demo で見た)。
- **demo**: `./async-setup.sh rag-demo.toml`。`/system/version` が `edd37af1`・`dirty: false`。
  - **つまずき**: 1 回目はホストのメモリが尽き、カーネルの OOM が利用者の `code-tunnel` を落とした (systemd がすぐ起こし直した)。`/tmp` (メモリ上) にほかの会話の作業物が約 12 GB あり、swap も埋まっていた。2・3 回目は demo に一時 8 GiB の枠を付けたが、バックエンドと画面のビルドが同時に走って画面の方 (Node) が枠の中で落ちた (ホストは無事)。画面だけをセットアップと同じ手順 (`NODE_OPTIONS=--max-old-space-size=6144 pnpm build`・束と印を書く) でコンテナの中で単独に作り、4 回目のセットアップは「画面は最新」で飛ばして通った。枠は元 (なし) に戻した。demo は 11:10 から 11:28 ごろまで止まっていた。
  - セットアップが 2 つのビルドを同時に流すため、メモリの枠のあるコンテナでは画面のビルドが落ちうる。これは直していない。
