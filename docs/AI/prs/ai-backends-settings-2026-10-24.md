# AI バックエンドの設定画面 (段 W0・W2、2026-10-24)

方針は [chat-features-2026-10-22.md](../plan/open/chat-features-2026-10-22.md) の W。案と決定は [ai-backends-settings-ui-2026-10-23.md](../plan/open/ai-backends-settings-ui-2026-10-23.md)。バックエンドの側 (系統の表・`ai_assignments`・`GET /api/fs/config/ai-backends`) は段 W1。

## 何を変えたか

- AI のサービスの表を「RAG インデックス設定」から出し、独立した節「AI バックエンド」(`components/Config/AiBackends/`) にした。
  - **どこで何が動いているか:** グループの一覧と、行のカード。カードは閉じたまま名前・ホスト・グループ・つながるか・載っているかが読める。開くと「接続」「モデルの振る舞い」「ベンチマーク」に分かれる。
  - **何に使うか:** 用途 7 つごとに、受け持てる行だけを選ぶ。チャットの既定とキャプションは `ai_assignments` に書く。
- 行に出す項目は、バックエンドの系統の表 (`AI_SERVICE_TRAITS`) だけで決める。画面にサービスの名前の分岐は無い。`isHostedLlmService` は消した。
- 自動の答え (画像入力・コンテキスト長・思考) は、状態の API の `auto` を横に出す。サーバーの答えが勝つ行では、画像入力の手の欄を出さず答えだけを出す。
- 思考の欄 (扱い・深さ・送り方) と「同時に送る数」(L1) を行に足した。思考を使わない行には深さを出さない。
- 状態の API (`GET /api/fs/config/ai-backends`) の行に `benchmark` (ダッシュボードのベンチマークの項目) を足した。LLM の行は `llm:<id>`、Whisper・Yomitoku・Face は種類ごとの項目に結ぶ。行の見出しに、測った値、測らない理由 (管理者が切った・応答が速さを返さない)、失敗、順番待ちを出す。
- ベンチマークの切り替えを全部の行に出した。既定の値は状態の API の `benchmark_default`。公開の API の行で ON にしたときは課金の注意を出す。
- サービスを変えたとき、グループを `cloud` に変えたこと・消えた項目・外れた用途を行の上に出し、「元に戻す」を付けた。
- グループは自由入力をやめ、今あるグループから選ぶか、新しい名前を足す。
- 環境変数が固定している一覧 (`pinned`) は、帯で知らせて入力を読み取りにする。
- 初回のセットアップも同じ節を使う (状態の API は無いので、状態のチップは出さない)。
- 使われなくなった古い表の文言と CSS、`ToggleRow` の `indent` と `Settings.tsx` のインラインの style (写真のルールのチェックの色・字下げの深さ) を消し、CSS Modules とカスタムプロパティにした。
- 入力欄の思考の切り替えは [chat-thinking-switch-composer-2026-10-24.md](chat-thinking-switch-composer-2026-10-24.md)。

## 続き (2026-10-24、生成の行・クレジット・警告)

- 行の「上限と出どころ」に、`AI_SERVICE_TRAITS` の `fields` にある項目だけを出す (`LimitFields`): 画像生成の `max_images`・`max_image_side`・`license_note`、音楽生成の `max_duration`・`license_note`。空の欄には、バックエンドの既定の値 (4・1024・120) を薄く出す。
- ベンチマークの項目が無い行 (画像生成・音楽生成・CLIP) の見出しは、切り替えが OFF なら「測らない」、ON なら「測っていません」と出す。
- 読み上げの行に「クレジット」を出す (`SpeechCredits`)。エンジンの `GET /ai/speech/engine` の `about` と `credits` をそのまま読むので、エンジンを替えると表示も替わる。
- 画像生成・音楽生成の行の URL が公開のアドレス (`reach: hosted_api`) のとき、「内部トークンが送られます」と警告する。セキュリティの見直しの判断 3 は決定待ちなので、警告だけを足した。
- 分離 (`separation`) の行の欄 (許すモデルなど) は、U1 のバックエンドが main に入っていないので足していない。`LimitFields` と同じく表の `fields` から出す形なので、項目と表の行が入れば足すだけで済む。

## 試験

- `endpointRows.test.ts` (サービスを変えたときの書き換えと外れる用途・グループ・用途に出せる行・割り当て)、`BackendRowCard.test.tsx` (SR-25 の読み取りの確認・鍵・anthropic に温度が無い・サーバーの答え・課金の注意・全行のベンチマーク・思考しない行に深さが無い)、`UsageAssignments.test.tsx`。
- tsc・ESLint・vitest (`src/theme`・`src/locales`・`src/components/Config`・`src/components/Settings`・`src/lib/api` の契約) が通った。
- e2e の模擬を W1 の形に合わせ、場面 `settings-ai-backends` を足した。`settings`・`setup` を両テーマで撮れた。

## 確かめていないこと・残したこと

- 実機 (dev の画面)。`/api` を模擬した画面だけを見た。
- `BenchmarkCard.tsx` のインラインは X1 の残り。CLIP と、画像生成・音楽生成の行にはベンチマークの項目が無いので、見出しに値は出ない。
- 画像生成・音楽生成の行の上限と版・ライセンスの欄 (N1・R1)、分離の許すモデル (U1) は、バックエンドの項目が入ってから足す。
- 古い表の訳語のうち `settings.ai.*` の使われなくなったものは消した。
