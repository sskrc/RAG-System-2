# スマートフォン幅で一覧性が落ちている (2026-09-23)

調査だけ。直し方は [plan/open/mobile-density-2026-09-23.md](../../plan/open/mobile-density-2026-09-23.md)。

## 測り方

dev (`http://100.89.33.65:28080`、無認証) を headless Chrome + CDP で開き、
`Emulation.setDeviceMetricsOverride` (`deviceScaleFactor: 2` / `mobile: true`) と
`Emulation.setTouchEmulationEnabled` で寸法を固定して、`getBoundingClientRect` と
`getComputedStyle` を全要素分取った (ハーネスは scratchpad)。寸法は 3 つ:

| 寸法 | 何のつもりか |
| --- | --- |
| 390×844 | iPhone 14 / 15 相当。今いちばん多い縦持ち |
| 360×800 | Android の中央値。いちばん狭い縦持ち |
| 844×390 | **同じ端末の横持ち** |

## 結論 (1 行)

クロムが横ではなく**縦**に効いていて、中身が始まる y が縦持ちで画面の 16〜24%、
**横持ちで 44〜51%** に達する。原因は 3 つに割れる:

1. **画面名タイトルの二重表示** —— サイドバーのナビ項目が既に言っている文字列を、各タブが
   もう一度ヘッダに 24〜50px 使って出している。しかも 390px では切れる。
2. **卓上の部品がそのまま降りてきている** —— ファイル一覧の列見出し (43px)、写真のタブ帯 (36px)。
   どちらも狭い幅では中身が減る / はみ出すのに、高さは払い続けている。
3. **レイアウトが変わる条件が幅 2 本しかなく、高さを一度も見ていない** ——
   [`breakpoints.ts`](../../../../apps/frontend-web/src/theme/breakpoints.ts) の
   `COMPACT: 768` / `WIDE: 1024` だけ。横持ちは**幅 844px** なので写真とチャットは
   COMPACT にすら入らず、縦 390px の窓にデスクトップ相当の縦クロムが入る。

## 1. 共通の土台 — `.app-main` の余白

[`index.css:1922`](../../../../apps/frontend-web/src/index.css#L1922) / `:2294` (≤1024 の上書き)。

```css
.app-main { padding: var(--space-8); }            /* 24px */
@media (max-width: 1024px) { .app-main { padding: var(--space-6); } }  /* 16px 四辺 */
```

3 寸法すべてで実測 `padding: 16px`。横 32px (390px の **8.2%**) と縦 32px が、
どのタブでも中身の外側で消える。写真は `.photo-gallery-body` が ≤768 で左右 padding 0 に
なっている ([`index.css:3214`](../../../../apps/frontend-web/src/index.css#L3214)) のに、
**外側の 16px が残るので端まで届いていない** —— 内側だけ 0 にした分が効いていない。

## 2. エクスプローラー

| 寸法 | 最初のファイル行の y | 画面に対する割合 | 見える行 |
| --- | --- | --- | --- |
| 390×844 | 200 | 23.7% | **13** / 37 |
| 360×800 | 200 | 25.0% | **12** / 37 |
| 844×390 | 200 | **51.3%** | **3** / 37 |

200px の内訳 (実測、3 寸法とも同じ):

| 積み上げ | px | 出どころ |
| --- | --- | --- |
| `.app-main` 上 padding | 16 | [`index.css:2294`](../../../../apps/frontend-web/src/index.css#L2294) |
| `.explorer-header` | 50 | パンくず 24 + タイトル 24。[`ExplorerToolbar.tsx:124`](../../../../apps/frontend-web/src/components/FileExplorer/Components/ExplorerToolbar.tsx#L124) |
| ヘッダと中身のあいだ | **32** | 親の `gap: 16` と `.explorer-header { margin-bottom: var(--space-6) }` ([`index.css:2371`](../../../../apps/frontend-web/src/index.css#L2371)) が**二重に効いている** |
| 検索行 | 59 | `padding: var(--space-5) 0` + input 34 + 下境界 1。[`FileExplorer.tsx:2455`](../../../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx#L2455) |
| 列見出し `.file-list-header` | 43 | [`FileList.tsx:424`](../../../../apps/frontend-web/src/components/FileExplorer/Components/FileList.tsx#L424) |
| = 最初の行 | **200** | 行の高さは 49px |

わかったこと:

- **タイトルはナビと同じ文字列**。`.explorer-title` は `t('explorer.title')` =「ファイルエクスプローラー」で、
  サイドバーのナビ項目と一致する。390px では `ui-text-ellipsis` が効いて
  「ファイルエクスプロ…」と切れており、**切れた状態でも 24px 占める**。
- **パンくずはルート直下では 1 語**。24px の帯に「ルート」だけが入る。
- **列見出し 43px が言っているのは NAME と SIZE の 2 語だけ**。
  `@container file-list` が ≤700px で Kind を、≤560px で Modified を落とす
  ([`index.css:1787`](../../../../apps/frontend-web/src/index.css#L1787))。
  390px での実際のコンテナ幅は 358px なので残るのは 2 列で、どちらも下の行を見れば分かる。
- ヘッダと中身のあいだの 32px は、CSS の `margin-bottom` と親の `gap` が両方効いた結果。
  片方は 2026-09-19 に「JS の三項を殺していた CSS を正とする」で残したもので
  ([style-responsive-single-mechanism の段 2](../../plan/done/style-responsive-single-mechanism-2026-09-19.md))、
  親の `gap` と重なっていることは当時見ていない。

## 3. 写真

| 寸法 | ギャラリー開始 y | 割合 | ヘッダ高 |
| --- | --- | --- | --- |
| 390×844 | 138 | 16.4% | 122 |
| 360×800 | 155 | 19.4% | 139 (要約が 2 行に折り返す) |
| 844×390 | 172 | **44.1%** | 156 (タブが 2 行になり 56px) |

122px の内訳 ([`PhotoExplorer.tsx:1351`](../../../../apps/frontend-web/src/components/Photos/PhotoExplorer.tsx#L1351)):
`.photo-nav-header` の上 padding 12 + タイトル行 50 + 12 + タブ帯 36 + 12。

わかったこと:

- **タブ帯が切れていて、切れていることが分からない**。390px で実測
  `scrollWidth 543` / `clientWidth 334` —— **209px (タブ 2.5 個分) が画面外**。
  `.photo-tabs` は ≤768 で `overflow-x: auto` になるが、同じルールが
  `scrollbar-width: none` / `::-webkit-scrollbar { display: none }` でスクロールバーを消している
  ([`index.css:3378`](../../../../apps/frontend-web/src/index.css#L3378))。端のフェードも影も無い。
  スクリーンショットでは「場所 / 検索 / 類似」が存在しないように見える。
- **タイトル「写真」もナビと同じ文字列** (`t('sidebar.menu.photos')` を両方が読んでいる)。
  下の要約「メディア 532 件 · 人物 136 人 · 類似グループ 33 件」と合わせて 50px。
  360px では要約が 2 行になり、ヘッダが 122 → 139px に**増える**。
- **サムネは 4 列 88.75px**。`.app-main` の左右 16px を返せば 97.5px になる (+9.9%)。
- **日付バンド `.photo-gallery-bar` は 38px 固定**。2 件しかない日でも 38 + 89 = 127px 使い、
  その行の 3/4 が空く。実測で先頭 2 つの日付が 2 件 / 1 件だったため、
  画面に入る 706px のうち 254px (36%) が「ほぼ空の日」で埋まっていた。
- **横持ちは COMPACT に入らない**。`PhotoExplorer` は `useIsMobile()` = 既定 768
  ([`PhotoExplorer.tsx:139`](../../../../apps/frontend-web/src/components/Photos/PhotoExplorer.tsx#L139))、
  CSS 側も `@media (max-width: 768px)`。844px 幅ではどちらも偽なので、
  タブ帯はインラインの `grid-template-columns: repeat(6, minmax(100px, 1fr))` のまま 6 列に並び、
  「タイムライン」が 2 行に折り返して 56px になる。

## 4. AI チャット

| 寸法 | スレッド高 | 割合 | 入力欄高 |
| --- | --- | --- | --- |
| 390×844 | 637 | 75.5% | 121 |
| 844×390 | **155** | **39.7%** | **149** |

### 4.1 ヘッダのタイトルがボタンの上に描かれている (バグ)

390×844 の実測:

```
div.          @[128,22] 44x24        ← 中央の flex 子。44px まで縮んでいる
  h2.         @[128,22] 44x24        ← overflow の指定が無い
    span.     @[156,22] 115x24 "AI アシスタント"   ← 156+115 = 271 まで描かれる
    span.ui-text-ellipsis @[287,26] 0x17 "ollama/gemma4:e4b"  ← 幅 0
div.          @[188,17] 178x35       ← 右のボタン群はここから
```

`<header>` は `justifyContent: 'space-between'` の flex で、中央の `<div>` は
`flex: 1; minWidth: 0`、`<h2>` も `minWidth: 0` を持つ
([`AIChat.tsx:3028`](../../../../apps/frontend-web/src/components/AIChat/AIChat.tsx#L3028))。
しかし **`overflow` がどこにも無く**、タイトルの `<span>` は `whiteSpace: 'nowrap'`。
結果、h2 の**ボックスは 44px まで縮むのに文字は 271px まで伸び**、x=188 から始まる
ボタン群と **83px 重なる**。スクリーンショットでは「AI アシスタント」が
「許可を求める」ボタンの上に重なって読めない。

同じ行に置いたモデル名の `ui-text-ellipsis` は**幅 0 に潰れて一切見えない**。
`text-overflow: ellipsis` は自分より前の nowrap 要素を縮めないので、末尾の要素が全部を負担する。

### 4.2 縦の予算

| 積み上げ | 390×844 | 844×390 |
| --- | --- | --- |
| `.app-main` 上下 padding | 32 | 32 |
| ヘッダ + gap | 52 | 52 |
| `.chat-thread` | 637 | **155** |
| `.chat-composer` | 121 | **149** |

入力欄 121px の内訳: `padding: var(--space-5)` 12×2 + shell 96 (textarea 40 + ツールバー行 36 + shell の padding)。
横持ちでは**入力欄とスレッドがほぼ同じ高さ**になり、返答が 2〜3 行しか見えない。

### 4.3 ドロワーを開くボタンが 2 つ並ぶ

アプリのナビ (`ui-drawer-button`、36px) と会話一覧 (`chat-sessions-toggle`、36px) が
ヘッダの左に連続して置かれる ([`AIChat.tsx:3029`](../../../../apps/frontend-web/src/components/AIChat/AIChat.tsx#L3029))。
見た目が同じ部品なので、どちらがどちらか押すまで分からない。
この 2 つで横 88px (390px の 22%) をタイトルより先に取る。

## 5. 横持ちが最悪ケースである理由

`useIsMobile` は `window.innerWidth` しか見ない
([`useIsMobile.ts`](../../../../apps/frontend-web/src/hooks/useIsMobile.ts))。
CSS 側も `@media` は `max-width` だけで、`breakpoints.test.ts` が
「レイアウトが変わる幅は 2 つだけ」を固定している。高さは設計に登場しない。

844×390 で実際に何が起きるか:

| タブ | 判定 | 結果 |
| --- | --- | --- |
| エクスプローラー | `useIsMobile(WIDE)` = 844 ≤ 1024 → **真** | モバイル分岐には入るが、クロム 200px は変わらない → 3 行 |
| 写真 | `useIsMobile()` = 844 ≤ 768 → **偽** | デスクトップ分岐。タブ 6 列が折り返して 56px → ヘッダ 156px |
| チャット | 同上 → **偽** | デスクトップ分岐 |

つまり**縦持ち向けに幅の条件を詰めても、横持ちには 1px も届かない**。
これは余白の調整では閉じないギャップで、条件そのものを足す必要がある。

## 6. 副産物 (今回の範囲外だが記録)

- チャットの返答本文に `**「一般的には東京が首都とされていますが…」**` が**そのまま**出る。
  `**` の直後が `「` のとき強調として解釈されていない (390×844 のスクリーンショットで確認)。
  markdown レンダラ側の話で、幅とは無関係。

## 7. この調査で作った計測

ハーネスは scratchpad にある。plan の段 6 で `scripts/` に残す想定。上の表の数字が、
直した後に撮り直して比べる基準になる。
