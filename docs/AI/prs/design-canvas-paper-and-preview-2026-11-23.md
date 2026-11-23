# デザイン領域: 紙の境界・HTML レイアウト検証のエラー・版の送り・送信ボタンのはみ出し (2026-11-23)

調査は `design-canvas-paper-and-preview-2026-11-23.md` (research)、方針は同じ名前の plan。

## 変えたこと

### P2 `browser_preview_html` が「見つかりません」になる

- `browser_host.rs::simulation_html` は、fs の会話のファイルに無いとき、`made_this_turn` でエンジンの置き場 (`ChatLine::file_content`、その会話の持ち主の分だけ) から読む。
  - 置き場にも無ければ、前と同じ「見つかりません」を返す。
  - 大きすぎれば「HTML が大きすぎます」。
  - UTF-8 でないか `<` を含まなければ、HTML ではないと答える。
- 上限 1.5 MB は `PREVIEW_HTML_MAX_BYTES` の 1 つにまとめた。
- `OurHost.line` を `pub(super)` にした。

### P1 紙の境界

- デザインの決まり (`design/mod.rs` の `MAKING`) に 1 行足した。
  - 大きさの決まった物は、1 枚ずつを `data-design-page` の要素にし、`width`・`height`・背景を書く。
  - 中身は紙の中に収める。
  - `html`・`body` の背景は紙の外の机なので、紙の色は紙の要素に付ける。
  - `@page { size; margin: 0 }` を書く。
- `designPaper.ts`: `@page { size }` を読む (A3〜A6・B4・B5・JIS B・letter・legal・ledger、長さ 1〜2 個、`landscape`)。
- `DesignCanvas.tsx`
  - **紙の印がある作品 (`pages`)**
    - 読み込んだとき、`data-design-page` の要素を数え、いちばん広い紙の幅を測る。枠の幅は、その幅に左右の余白 32px を足した幅。
    - 枠の中に `@media screen` だけの CSS を入れる。`html`・`body` を机の色にし、紙は中央に縦に並べ、影を付ける。背景の無い紙は白にする (`:where`)。
    - 机の色は領域の背景 (`.stage`) の計算した色で、テーマが変わると書き直す。
  - **`@page` だけの作品 (`sheet`)**: 枠をその紙の幅にし、机の上に影付きで置く。上と左右に余白を取る。
  - 枠は、領域より狭ければ中央に置く。
  - 机の色は `--chat-x-bg-elevated` に字の色を 9% 混ぜた不透明の色にした。`--chat-x-surface-color` は暗いテーマで `rgba(255,255,255,0.03)` で、枠の白が透けて机が白くなった。
- `DesignWorkspace.tsx`: 紙の作品では、表示の幅 (デスクトップ・タブレット・スマホ) の組を出さない (`onPaper`)。

### P3 版の送り

- 版の選択の箱 (`SelectMenu`) をやめた。代わりに `‹ 版 2 / 3 ›` の送りにした。ボタンは道具の行と同じアイコンのボタンで、数字は小さい字。
- 古い版を見ているときは、数字を注意の色にし、`title` で最新の版の番号を言う。
- 版が 1 つのときは出さない。
- 鍵 `design.version`・`design.versionLatest` を消し、次の鍵を足した: `versionOf`・`versionOlder`・`versionNewer`・`versionLatestHint`・`versionOldHint`。

### P4 送信ボタンのはみ出し

- 入力欄の枠 (`.composerShell`) を container (`inline-size`) にし、枠の幅で段を付けた。
  - 480px 以下: 権限のチップの文字を隠す (アイコンだけ。名前は `aria-label` で残す)。
  - 380px 以下: ゲージを隠す。
  - 320px 以下: ボタンの間を詰める。
- 行は折り返さない。最初は最後の備えに `flex-wrap: wrap` を入れたが、実際に描くとモデルのチップが縮む前に行が折れ、送信ボタンが 2 行目の左に落ちたので外した。

## 確かめ方

- fs: `chat_turn_tests::a_page_made_in_this_turn_is_previewed_from_the_chat_servers_store`。同じターンで作ったページ (エンジンの置き場だけにある) が `preview_html` の `html` になること、どちらにも無い id が「見つかりません」になること。`design::tests` (決まりが要求の上限に収まる) も通った。
- 画面の単体: `designPaper.test.ts` 4 件。`vitest run src/components/Design src/chat src/lib` は 1,017 件が通った。`tsc`・eslint も通った。全体の `vitest run` は、紙の表示 (P1) と送信ボタン (P4) を手直しする前に流した: 3,900 件のうち落ちたのは前からの `iframeSandbox.test.ts` (`chat/BrowserPanel.tsx:148`) 1 件だけ。
- 本物の Chrome (e2e の `screens.mjs`、明・暗)
  - `ch-design-paper`: A4 の 2 枚、2 つの版。
    - 紙が机の上に影付きで載ること (枠の中の `design-canvas-paper`、`data-paper="pages"`)。
    - 表示の幅の組が出ないこと。
    - 版の送りが「版 2 / 2」であること。
    - デザイン領域の横の狭いチャットで、入力欄の行の最後のボタンが枠の中にあること。
  - `ch-design-sheet`: 印のない `@page { size: A4 }` の作品が 794px の幅で机に載ること。
  - 撮った絵も目で見た。暗いテーマで机が白くなっていたのを、この確かめで見つけて直した。
- dev の実機 (本物のモデル) では確かめていない。

## 残したこと

- `@page` だけの作品では、紙の高さの区切り (2 枚目がどこから始まるか) は出ない。幅だけが紙の幅になる。印を付けた作品で、はじめて 1 枚ずつ見える。
- 紙の枠の中のスクロールバーは、作品の配色 (明) のまま。
