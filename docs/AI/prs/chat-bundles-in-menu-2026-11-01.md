# 束をモデルのメニューに出す (段 F5、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/open/ai-router-2026-11-01.md) の F5。B2 ([llm-bundles-2026-11-01.md](llm-bundles-2026-11-01.md)) が API に足した `kind: "bundle"` とメッセージの `row_id` を、画面に出した。F3 ([chat-transport-2026-11-01.md](chat-transport-2026-11-01.md)) の `ChatTransport` の上で、`AIChat/` は `lib/api` を読まないまま。

## 何を変えたか

| 何 | どこ |
| --- | --- |
| モデルのメニュー: 行の後ろに、区切り線と見出し「束」(en: Bundles) で束を分けて出す。束の項目は 2 行で、名前の下に「N 行 · 画像 · Thinking · 32K」。行の数は `members`、能力は B2 のサーバーが出した最小の値 (画像・思考・窓)。わからない (`null`) 能力は書かない。束を選ぶと、会話の `model_id` が束の id になる (行と同じ `onSelect`)。行の項目の描画は前のまま | `AIChat/ChatModelMenu.tsx`・`.module.css` |
| 行と束の見分けと、束の能力の読みと、窓の書き方 (`32768` → `32K`)、答えた行の名前の引き方を 1 か所に置いた | `AIChat/chatModels.ts` (新規) |
| 答えた行: メッセージの `rowId`。保存済みのメッセージは `row_id` から、いま流れているターンは最初の `session` イベントの `row_id` から (`numberTurnRows` が答えのメッセージに付ける) | `chatTypes.ts`・`chatSessionsApi.ts`・`chatStreamEvents.ts`・`useChatThread.ts` |
| 答えたメッセージの下に「答えた行: Qwen3 14B」を小さく出す。出すのは、会話のモデルが束のときだけ。行のときはチップが同じことを言っているので出さない。メニューに無い行 (落ちている・消えた) は id で出す | `ChatMessage.tsx`・`.module.css`・`AIChat.tsx` |
| 設定の「チャットの既定」の選択肢に、行の後ろへ束を足した。2 行目に「束 · 2 行 (行の名前・…)」。束が選ばれていれば、それを見せる。キャプションと字幕の翻訳は行だけのまま (バックエンドの `chat_default_bundle` と同じ読み。束の id のときのキャプションの既定は、チャットの既定の行と同じく最初の LLM の行) | `Config/aiAssignments.ts` (`chatBundles`・`effectiveChatChoice`)・`AiBackends/UsageAssignments.tsx`・`AiBackendsSection.tsx` |
| 訳 (ja・en): `chat.answeredBy`・`chat.bundle.{title,hint,rows,images}`・`settings.aiBackends.purposes.chat.bundle`。「チャットの既定」の説明に「束」を足した | `locales/*/translation.json` |
| 利用者向けの文書 | `docs/ai-features.md` の「LLM の束」 |

## 判断

- **答えた行は、束の会話にだけ出す。** 方針は「メッセージの情報 (今モデル名を出している所)」と書いたが、通常のメッセージには今モデル名を出す所が無い (出ているのはサブエージェントの行の `model_label` だけ)。行の会話の全部のメッセージに足すと、チップの繰り返しになる。束では、チップは束の名前で、どの行が答えたかはメッセージだけが知っているので、そこに出した。
- **束は行と同じメニューの中で、見出しで分けた。** 別のメニューや画面にすると、「モデルを選ぶ」が 2 か所になる。行の項目は変えていないので、束の無い環境の画面は前と同じ。
- **束の項目に `role="menuitemradio"` のまま、見出しは `role="group"` の `aria-label` で付けた。** 矢印キーの移動 (`[role^="menuitem"]`) は行と束をそのまま続けて通る。
- **`SelectMenu` (設定) には見出しの仕組みを足さなかった。** 共有の部品で、束の項目は「束 · N 行」の 2 行目で行と見分けが付く。
- **束の中身を編集する画面は無い** (B2 の残りのまま)。

## 確かめたこと

- `tsc -p tsconfig.app.json --noEmit`: 0 件。ESLint (`AIChat`・`Config`・`e2e/scenarios`): error 0 (`UnifiedConfigForm.tsx` の `any` の警告 4 件は前から)。
- vitest 全件: 2,252 件のうち 1 件が落ちる (`styleConventions.test.ts` の `PersonDetailView` の 3 か所、前から・範囲外)。新規: `chatModels.test.ts` 3 件 (行と束の分け・能力・答えた行の名前)・メニュー 2 件 (束を行と分けて出し、行数と能力を言い、選ぶと束の id・束が無ければ見出しも線も無い)・`numberTurnRows` (答えにだけ行を付ける)・`hydrateStoredMessage` (`row_id`)・`aiAssignments` (束の選択肢と既定の読み)・`UsageAssignments` (束が既定の表示)。
- e2e の画面の前後比較: 前は着手時の HEAD (82aafb32)、後は作業ツリー。チャットの場面 19 件と設定の 2 件 (`settings-ai-usage`・`settings-ai-backends-rows`) を暗い・明るいで撮って 42 組を比べた。要素の数は全部同じで、差は `ch-embedded`・`ch-embedded-drawer`・`ch-question-mobile` の 6 組の `ui-oscroll-thumb` (オーバーレイのスクロールバーの位置の揺れ。F1〜F3 でも同じ) だけ。ほかの 36 組は差 0。
- 新しい場面 (e2e の `scenarios/`): `ch-model-menu-bundles` (+ `-mobile`、会話は束で、2 つの答えがそれぞれの行を名指し、メニューは行 3 + 束 2 を開いた形)・`settings-ai-usage-bundle` (チャットの既定が束で、一覧を開いた形)。暗い・明るいで撮り、目で見て確かめた (メニューの区切りと見出し・2 行目・チェック・スマホの幅)。場面の模擬に `row_id` と束の項目を足した (`chatRoutes` の `status`、`conversation` の `row_id`、設定の模擬の `ai_model_bundles`)。
- 台本 `checks.mjs … chat`: 全部通る (`give-back`・`older-page-above` は全件の途中で 1 度落ち、単独で通る。負荷のときの揺れ)。

## 残したこと

- 束の中身 (`ai_model_bundles`) を編集する画面は無い。設定ファイルか `PATCH /api/fs/config` だけ (B2 と同じ)。
- 実機 (dev で束を作ってチャットで選ぶ) は、B2 の「次に確かめること」と同じ手順で、この段では行っていない。画面は作業ツリーからそのまま dev に出るが、dev のサーバー (`faae733c`) はすでに束の API を持っている。
