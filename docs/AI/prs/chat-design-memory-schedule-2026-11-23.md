# チャットへのデザインの統合・送信時刻・メモリー・定期実行 (2026-11-23)

方針は [chat-design-memory-schedule-2026-11-23.md](../plan/open/chat-design-memory-schedule-2026-11-23.md)、調査は [chat-design-memory-schedule-2026-11-23.md](../research/open/chat-design-memory-schedule-2026-11-23.md)。段ごとに足していく。

## 統合の前の、本物のモデルでの確かめ (デザインの頁の旧 R2)

統合の前に demo (`edd37af1`) の `/design` で、既定のモデル Qwen3.8Flash-Next に、中身を全部書いた LP の依頼 (カフェの秋の新メニュー、質問せずに作る) を送った。答えまで 12 分。

- `tool_search` → `generate_image` 4 回 → `create_simulation` → `update_simulation` (`source` は最初の版) → 答え。
- 決まりを全部守った: 日本語の字体 (明朝・ゴシックの並び)・`:root` の変数 13 個・`data-design-id` (header・hero・menu ほか)・つまみ 4 つ (変数は全部 `:root` にある)・外の URL 0・`@media print`・作った画像を `chat:<id>` で 4 枚使う・方向「手ざわり」を選んだと答えで言う・HTML は答えに貼らない。
- キャンバスに画像入りで描かれた (headless Chrome で見た)。
- 足りなかった所: `generate_image` の最初の 4 回は大きさの指定 (`invalid_size`・`size_over_limit`) で断られ、`1024x1024` で通った → 決まりに「大きさは道具の説明の値から、分からなければ 1024x1024」を足した。答えの表の見出しに中国語 (「区块」) が 1 語混ざった (モデルの癖。直していない)。

## I1 統合 (サーバー)

- `ai_chat_sessions.kind` と索引の `kind` を消した。契約の `SessionKind`、一覧・作成の `kind`、検索の当たりの `kind` も消した (`chatApi.generated.ts` は契約の試験で書き直した)。
- ハーネスの一般の口として、アプリの決まり `AppRules` に `tool_guides` (道具の名 → その案内の後ろに足す行) を設けた。`AppPrompt.tool_guides` に写り、`tool_guide_lines` が道具の案内の後ろに付ける。システムプロンプト (読み込まれた道具) と `tool_search` の答え (読み込む道具) の両方がこの関数を通る。上限は道具 32 個・各 32 行・1 行 2,000 字。`turn.generated.ts` (このリポジトリに書く試験が無い) は手で足した。
- デザインの決まりを `ai_chat/design/mod.rs` の `tool_guides()` にした: `create_simulation` の下に 10 行 (作るとき)、`update_simulation` の下に 3 行 (直すとき・コメント・キャンバスで作った版)。文は「デザインの頁の会話です」から「作品を作るときは」に直した。
- `design_system` はどの会話でもターンに入る。`canvas_note` (キャンバスで作った版の知らせ) もどの会話でも。キャンバスの版を残す口 (`save_canvas_version`) は会話の種類で断らない (別の会話のページは見つからない)。
- 試験: ハーネス 267 本 (案内の後ろにアプリの行が付く・ほかの道具には付かない、を足した)、fs の lib 1546 本 (ターンの試験を「どの会話でも案内の下に決まりがあり、rules には無い・デザインシステムが入る」に書き直した)。

## I2 統合 (画面)

- `/design` の頁 (`DesignPage.tsx`)・タブ・サイドバーの項目を消した。会話の一覧・作成・住所 (`/chat/<id>` だけ) から `kind` を消した。
- チャットの頁 (`RagSystemChat`) が、作業の場としてキャンバス (`DesignWorkspace`、`React.lazy` で最初に開いたときに読む) を渡す。横のチャット (Ctrl+L) には渡さない (狭いので、ページはカードのまま)。
- `AIChatCore`: キャンバスは閉じているのが既定。見出しの「キャンバス」(ページがあれば数) で開け閉めし、ページの行の「キャンバスで見る」で開き、見ているターンでページが増えたとき開く (広い画面だけ。会話を読み込んだだけでは開かない)。開いている間だけ、会話を細い列に、一覧を引き出しにする。会話を移ると閉じる。キャンバスには閉じるボタン。
- ページの数え方は `chat/simulationPages.ts` (`simulationPagesOf`) に出し、キャンバスの版の並び (`designVersions.ts`) もそれを使う。
- e2e `design.mjs` を `/chat/<id>` で: 開いたときキャンバスは閉じていてページは行・見出しのボタンが「キャンバス (2)」で開く・閉じるボタンで閉じる、を足した。4 本通る。vitest はチャット・デザイン・番人の 164 ファイル 1161 本が通る (番人 `appWords` に、チャットの部品の注釈にアプリの名を書いたのを見つけられ、直した)。

## T1 送信時刻

- 画面は要求に `time_zone` (ブラウザの `Intl.DateTimeFormat().resolvedOptions().timeZone`) を付ける。サーバーは `chrono-tz` (新しい依存、0.10) で名前を読み、時間帯のデータベースに無い名前・64 字を超える名前・無いときは UTC にする。プロンプトに書くのはデータベースの名前で、要求の文字ではない。
- 知らせ (`src/ai_chat/sent_at.rs`): 日本語「送信日時: 2026年11月23日 (月) 12:05 (Asia/Tokyo、UTC+09:00)」、英語「Sent: Monday, 2026-11-23 12:05 (Asia/Tokyo, UTC+09:00)」。夏時間は時間帯のもの。
- 置き場: ターンの入力に、利用者の言葉の見出しの外に置く「アプリの知らせ」`Input.notes` (8 行・1 行 2,000 字まで) を足した。エンジン (`turns/run.rs` の `with_notes`) がメッセージの頭に置く。ほかの知らせ (開いているフォルダ・会話のファイル・キャンバスの版) をメッセージの本文に混ぜる今の形のままだと、エンジンの付ける `ユーザー依頼:` の見出しが毎回二重になり、時刻が利用者の言葉の中に入るため。ほかの知らせは今の形のまま (動かしていない)。
- 試験: 知らせの書き方 (東京・ニューヨークの冬と夏・コルカタの 30 分・知らない名前は UTC・長い名前や記号を断る)、ターンの本文の `input.notes` に 1 行あって `input.text` には無いこと、`with_notes` の上限。

## ついでに直した不具合: 会話の画像のプレビューが 400

画面は会話の画像を `?preview=1` で読む (`routes.ts` の説明もそう書く) が、サーバーの `AttachmentQuery.preview` は `bool` で `true`/`false` しか受けず、どの会話でもプレビューが 400 だった (旧 R2 の確かめで見つけた。いつからかは調べていない)。`1`/`true` を立てる、`0`/`false`/空を立てない、と読む `query_flag` にした。共有の頁 (`chat_shares.rs`) も同じ型を使う。試験 `the_preview_flag_is_read_as_the_screen_writes_it`。
