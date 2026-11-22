# デザインの頁 (Claude Design のような作業場) を作る (2026-11-23)

事実は [design-workspace-2026-11-23.md](../../research/open/design-workspace-2026-11-23.md) (research)。残りは [design-workspace-remaining-2026-11-23.md](../open/design-workspace-remaining-2026-11-23.md)。
参考は Claude Design (Anthropic Labs) と open-design (nexu-io/open-design、Apache-2.0)。open-design の文は写さない。考え方 (DESIGN.md の節・方向性・つまみ・講評の軸) を借りて、文は自分で書く。

## 決めたこと

1. **専用の頁 `/design` を作る。** 左にチャット (細い列)、右にキャンバス (残りの幅)。Claude Design と同じ形。チャットの頁の横の欄 (`BrowserPanel` の幅 `clamp(320px, 38%, 540px)`) では、作品を見る幅が足りない。
2. **デザインは会話の 1 種類。** `ai_chat_sessions` に `kind` (`chat`・`design`) を足す。会話のエンジン・保存・共有・添付はそのまま使う。チャットの頁の一覧にはデザインの会話を出さず、デザインの頁には出す。
3. **作品の道具は `create_simulation`・`update_simulation` のまま。** 新しい道具を並べない。カード・枠・CSP・保存・試験がそのまま効く。足すのは、版の元 (`source`) を出来事に持たせることだけ。
4. **モデルのスクリプトは自動では動かさない。** 「動かす」を押すまで動かさない決まり (WebRTC の穴、research 2.2) は変えない。
   キャンバスは、**スクリプトを抜いた写し**をすぐに描く。
   - 写しは `DOMParser` で読む (読むだけでは何も読み込まない)。`script`・`iframe`・`object`・`embed`・`base`・`meta http-equiv`・`link`・`on*` 属性・`javascript:` を消し、`a` の `href` を外す。
   - 先頭に `default-src 'none'` の CSP (インラインのスタイル、`data:`・`blob:` の画像・字体だけ) と `x-dns-prefetch-control: off` を置く (`withLeadingMeta`)。
   - 枠は `sandbox="allow-same-origin"` だけ (`allow-scripts` なし)。中では何も動かない。親 (アプリ) は同じ origin なので、枠の DOM を読める・書ける。
   - コメント (要素を指す)・直接の編集・つまみ (CSS 変数) は、**親のスクリプトが枠の DOM を操作して**作る。モデルのコードは 1 行も動かない。
   - 動きのある作品 (スクリプトの操作・スライドの送り) は、今の「動かす」(2 重の枠) で見る。
5. **デザインシステム**は利用者ごとの表に置き、会話ごとに 1 つ選ぶ。選んだものの本文をターンの `design_system` に入れる (エンジンの入口は既にある、research 2.4)。同梱の出発点は、実在のブランドを使わない、自分で書いた 4 つ。
6. **デザインの会話の決まり** (役・作る物ごとの基準・方向性・HTML の約束) は、RAG-System の `app_rules` に、デザインの会話のときだけ足す。

## 段

先書きで ✅ を付けない。試験か実機で確かめたら付ける。

| 段 | 内容 | 状態 |
| --- | --- | --- |
| **D1** | 版の系統: `SimulationPayload` に `source` (`update_simulation` の元の id、`create_simulation` は無し) を足す。TS の型を作り直す (`turn.generated.ts`、手で直す `chatTools.generated.ts` は名前が変わらないので触らない)。試験 | |
| **D2** | 会話の種類: `ai_chat_sessions.kind` (`chat`・`design`、CHECK)。作る API が `kind` を受け、一覧が `kind` で絞る。ターンは会話の行から種類を読み (要求からは読まない)、デザインの会話では `app_rules` にデザインの決まりを足す。決まりの文は `ai_chat/design/` に置く。試験 | ✅ 2026-11-23。cargo `chat_turn_tests::a_design_conversation_is_asked_with_its_rules_and_its_design_system` ほか。画面の側 (一覧と新規に `kind`) は D4 で入れる |
| **D3** | デザインシステム: 表 `ai_chat_design_systems` (持ち主・名前 80 字・本文 16,000 字)、会話の列 `design_system` (`builtin:<slug>` か表の id)。同梱 4 つ (`include_str!`)。API (一覧・作る・変える・消す・会話に選ぶ)。ターンが本文を `design_system` に入れる。試験 | ✅ 2026-11-23。cargo の `design` 6 本 (表・API・同梱)。選ぶ画面は D4 |
| **D4** | 頁 `/design` とキャンバス: `TABS` に 1 行。チャットの部品をデザインの形で置く (一覧はデザインの会話だけ、新規はデザインの会話)。キャンバスは会話のトレースから作品と版を集め、スクリプトを抜いた写しを描く。版の切り替え・幅 (デスクトップ/タブレット/スマホ)・拡大・「動かす」(今の枠)・HTML の保存・フォルダに保存。デザインシステムを選ぶ欄。vitest | ✅ 2026-11-23。vitest 162 ファイル 1154 本・e2e `design-canvas-draws-without-scripts`・`design-versions-switch`。会話の列のページの行は「キャンバスで見る」だけにした (動かすのはキャンバス) |
| **D4s** | キャンバスの枠の安全の確かめ: 実機の Chrome で、写しから外へ何も出ないこと (画像・CSS の `url()`・`@import`・`link rel=preconnect/dns-prefetch`・`meta refresh`・リンクのクリック・フォーム)。消す処理の単体の試験 | ✅ 2026-11-23。Chrome (headless) の e2e で、写しから x.example への要求 0・meta refresh とリンクで枠が `about:srcdoc` のまま・モデルのスクリプトは動かない。単体は `designSanitize.test.ts`。親の `addEventListener` はスクリプトの無い枠の中でも届くことを確かめた |
| **D5** | 要素へのコメント: キャンバスの「コメント」で要素を指す (親が枠に輪郭を描く)。コメントは要素の道 (セレクタ)・文字の抜粋と一緒に並び、「送る」でまとめて 1 通のメッセージにする。モデルは `update_simulation` で直す | ✅ 2026-11-23。e2e `design-comments-are-sent` (枠の中のクリック → 下書き → 送ると版と `data-design-id`・セレクタ・抜粋が 1 通に入る)・`designTarget.test.ts`・`designComments.test.ts` |
| **D6** | 直接の編集と、利用者が作る版: 文字をその場で書き換える (親が `contentEditable` を付け外し)。書き換えた写しを新しい版として会話に置く口を作る (モデルを通さない)。モデルは次のターンでその版を知る。置き場と知らせ方は段の始めに決めて、ここに書き足す | ✅ 2026-11-23。決めた置き場: 会話の中の、モデルが書いていない assistant の行 (文は空・トレースに `canvas_edit` の 1 行・`transcript` は `[]` でプロンプトに入らない) の添付。次のターンに「利用者がキャンバスで新しい版を作った」の知らせを足す (`canvas_note`)。cargo `design::canvas` 2 本・e2e `design-edit-and-tweak-keep-a-version` |
| **D7** | つまみ: 作品が `:root` の CSS 変数と、つまみの宣言 (`<meta name="design-tweaks">` の JSON: 変数・種類 (範囲・候補)・名前) を持つ決まりにする。キャンバスがつまみの欄を描き、動かすと枠の `:root` に値を書く (すぐ変わる)。「この値で残す」で D6 の口から版を作る | ✅ 2026-11-23。宣言は `<script type="application/json" id="design-tweaks">` (候補か範囲)。残すと `<style data-design-tweaks>:root{…}</style>` を head の終わりに 1 つ置く。vitest `designEdits.test.ts`・e2e 同上 |
| **D8** | 書き出し: PDF (印刷。スライドは 1 枚 1 頁の `@media print` を決まりにする)。印刷を親から呼べるかを確かめ、だめなら別の道を書く | ✅ 2026-11-23。キャンバスの枠に `allow-modals` を足し (スクリプトが無いので枠の側からは開けない)、親が `contentWindow.print()` を呼ぶ。決まりに `@media print` (1 枚 1 頁・`print-color-adjust`) を足した。e2e で呼ばれることを確かめた (印刷の画面そのものは headless では見ない)。PPTX は行わない (下の「行わないこと」) |
| **D9** | 会話の画像を作品に使う: 作品の `src="chat:<id>"` を、キャンバスが会話の添付から `data:` にして描く (生成した画像・利用者の写真)。「動かす」の枠にも同じ写しを渡す | ✅ 2026-11-23。`src=`・`url()` の `chat:<id>` を会話から読み、先頭のバイトで画像と分かったもの (png・jpeg・gif・webp・avif、8 MB まで、24 枚まで) だけ `data:` にする。SVG は入れない。保存するページは `chat:<id>` のまま。vitest `designImages.test.ts`・e2e |
| **D10** | 自己点検: デザインの決まりに、出したあと `browser_preview_html` で見て直す手順を書く (外との通信は遮断されない道具なので、使える条件を文書に書く)。講評 (5 軸) を頼まれたときの形 | ✅ 2026-11-23。決まりに 2 行 (`browser_preview_html` は外を読まないページだけ開く・講評の 5 つの軸)。道具の通信の遮断はこの段では足さない (LC-11 の安全の再点検で見る) |
| **Z** | 文書 (`docs/AI_Chat.md`・`docs/chat-harness.md`・`docs/ai-features.md`)・e2e の台本・dev の実機・`prs/` の記録 | ✅ 2026-11-23 (分けた)。文書・e2e (`e2e/checks/design.mjs` 4 本)・`prs/` は済み。**dev の実機 (本物のモデルのターン) は [design-workspace-remaining-2026-11-23.md](design-workspace-remaining-2026-11-23.md) に分けた** |

## 段ごとの覚え

### D2・D3 のプロンプト

デザインの決まりは、次の節を自分の文で書く。

- 役: 上級のプロダクトデザイナー。目的が先、飾りは後。重なり・はみ出し・切れを出さない。
- 作る物ごとの基準: 画面の試作 (操作と見た目)・LP (ブランドと行動)・ダッシュボード (情報の構造・数の見せ方)・スライド (1 枚ずつ。縦に長いページにしない)・ポスターや 1 枚もの。
- 段: 足りない大事な情報があれば `ask_user` で少しだけ聞く (直しの依頼・「すぐ作って」には聞かない) → 作る → 詰める。
- 方向性: デザインシステムが無いとき、はっきり違う流派から選ぶ (自分で書いた 5 つ)。
- HTML の約束: 1 ファイル・外を読まない (字体は端末の字体の並び。日本語の字体を必ず含める)・`:root` の CSS 変数に色と寸法を寄せる・節に `data-design-id`・つまみの宣言 (D7)・印刷 (D8)・画像は `chat:<id>` (D9)。
- 直し方: 小さな直しは `update_simulation`、作り直しは `create_simulation`。出したあとの説明は短く、コードを貼らない。
- 道具は `tool_search` で読んでから呼ぶ (`defer: true`)。

### 同梱のデザインシステム (D3)

実在の会社・製品の名と色を使わない。自分で書く。

| slug | 名前 | 向き |
| --- | --- | --- |
| `neutral` | ニュートラル | 業務の道具・ダッシュボード |
| `editorial` | 和文エディトリアル | 読み物・報告・LP |
| `night` | ナイトテック | 開発者向け・技術の発表 |
| `warm` | あたたかい手ざわり | 教育・地域・小さな店 |

### 行わないこと

- **PPTX の書き出し**: 行わない (2026-11-23)。HTML の見た目を PPTX の図形に移すと崩れ、崩れたものを渡すより PDF (印刷) の方が質が高い。要るときは、チャットの `run_code` で python-pptx を使って作れる。
- **Canva への書き出し・URL での公開**: 行わない。公開は既存の「公開ページ」(`/pages`) の機能の話で、デザインの頁から直接は出さない。

### 残る危険

- キャンバスの写しは DNS の先読みを `meta` で止めるが、`<link rel=preconnect>` は消すので残らない。消し漏れの形は D4s の試験で持つ。
- 「動かす」の枠の WebRTC の穴は今のまま (Chrome が `webrtc 'block'` を持つまで)。
- `browser_preview_html` は通信を遮断しない (D10 で条件を書く)。
