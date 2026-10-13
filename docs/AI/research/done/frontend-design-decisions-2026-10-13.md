# フロントエンド設計の決着済みの判断と、退行を止める機構

**行わないと決めた判断** (再監査で蒸し返さないため) と、消してはいけない検査の一覧。未実装のものは無い。新しい指摘を入れるときは、まず機構の表のどれかで機械的に捕まえられないかを見る。

2026-10-13 に、常設の残課題表 remaining.md を廃止してこの文書に移した (本文は移しただけで、書き換えていない)。remaining.md の項目番号は、それまでのコードのコメントと過去の文書が指していた番号で、[docs/AI/README.md](../../README.md) の「remaining.md の廃止」に対応を書いた。

---

**未実装のもの**と、**意図的に見送った判断とその理由** (再監査で蒸し返さないため)。

**到達点 (2026-09-19 実測)**: `pnpm lint` **0 error / 258 warning** (全て `no-explicit-any`、
baseline 55 ファイル内) ・ `pnpm test` **34 ファイル / 456 ケース全パス** (コンテナ内で実測) ・ 外部 CDN 実行時依存 0
(`src/` に `cdn.*` / `unpkg` / `esm.sh` の参照 0 件。EmulatorJS だけは 2026-09-13 まで実行時に
`cdn.emulatorjs.org` を読んでいた。`public/emulator.html` を vendoring 済みの
`public/emulatorjs/` に向け、ライブラリ自身が持つ CDN 経路 2 つも `fetch` /
`XMLHttpRequest.open` の差し替えで同ファイルから遮断した) ・
`/api/` リテラル / `axios` 直 import / 生 `fetch` 0 (ESLint で禁止) ・
未定義トークン参照 / 未定義 `className` / 潰れたホバー 0 (テストで固定) ・
`style={{` **3,132** 対 `className=` **1,626** ・ 3,000 行超のコンポーネントは 0 ([フロントエンドの構造の残り](../open/frontend-structure-leftovers-2026-10-13.md) の 28。2026-09-29 に `AIChat.tsx` が 3,923 行で戻り、2026-10-05 に 2,811 行にした) ・
寸法はトークン 2 層 (段 + 役割) で、生の px は 0 (`dimensionScale.test.ts` が固定) ・
**画面幅で変わる塗りは class + `@media` の 1 機構** (`isMobile ? A : B` の `style` は 0、
`useIsMobile` の購読 8 は全部挙動) ・ `index.css` の `!important` は **0** (`important.test.ts` が固定) ・
**レイアウトが変わる条件は幅 2 (COMPACT 768 / WIDE 1024) + 高さ 1 (SHORT 480)**。
高さは「クロムを詰める」だけに使い、必ず `(max-width: 768px), (max-height: 480px)` の
1 条件として書く (2026-09-23 に追加。それまで幅 2 本だけで、横持ちの電話 844×390 には
どの幅規則も届かず、クロムが画面の 44〜51% を占めていた)。

**退行を止めている機構 (消さないこと)** — 新しい指摘を入れるときは、まずこの表のどれかで
機械的に捕まえられないかを見る (全ファイル 2026-09-14 に存在を確認):

| 機構 | 守っている不変条件 |
|---|---|
| `theme/__tests__/tokens.test.ts` | 全 `var(--x)` に書き手がいる / 両テーマが同じ集合を宣言 / 宣言した色は必ず参照される / **`:root` の非色トークン (役割・viewport・`--z-*`) も必ず参照される** (段は除外) / 二重宣言なし / `--z-*` に同値なし・宣言順が昇順 |
| `theme/__tests__/important.test.ts` | アプリの 3 スタイルシート (`index` / `viewers` / `widgets`) の `!important` は直前行に `/* important: 理由 */` が要る (今 0 件)。`markdown.css` は他人の Bootstrap クラスの打ち消し 64 個で、上限付きで除外 |
| `theme/__tests__/contrast.test.ts` | 文字と背景のトークン組み合わせのコントラスト (両テーマ、半透明は下地に合成して計算) |
| `theme/__tests__/styleConventions.test.ts` | インラインがクラスの `:hover` を潰していない / `className` に定義がある / **使い手のいない CSS ルールが無い** (逆向き) / **`@media` の宣言をインラインが潰していない** / **休息値が、それを絞り込む `@media` より後ろに無い** / **クラスが既に言っている値をインラインに書いていない** / **登録したクラス (`GUARDED_CLASSES` 10) の宣言を値ごとインラインで書き直していない** (opt-in。名前が部品・中身がユーティリティのクラスは判定不能なので登録制。宣言 3 つ未満は登録できない) / パーサ健全性 (JSX を TS のパーサで読む。正規表現版は「該当 0 件」と偽報告した。`style` 総数と `className` 併記数も下限で記録) |
| `theme/__tests__/dimensionScale.test.ts` | `font-size` / `border-radius` / `line-height` / `font-weight` / `gap` / `padding` / `margin` が**生の px ではなくトークン**で書かれている (`.tsx` と `.css` の両方、三項の分岐の中も) / index.css の宣言が階調 (字 10 12 14 16 20 24 32 / 角丸 0 4 8 12 16 24 / 余白 0 2 4 6 8 12 16 20 24 32 40 48 64 / 太さ 400 500 600 700 / 行間 1 1.2 1.5 1.7) とちょうど一致する / 役割トークン 8 つが両ブレークポイントで**段を指している** (生の値を指していない) / 段は 2px 以上離れている。例外は直前行に `off-scale: 理由` (今 4 箇所) |
| `theme/__tests__/breakpoints.test.ts` | レイアウトが変わる幅は 2 つ (`COMPACT` 768 / `WIDE` 1024) だけ、**高さは 1 つ (`SHORT` 480) だけで、必ず `COMPACT_CHROME` = `(max-width: 768px), (max-height: 480px)` の形で書かれている** (高さ単独の `@media` はクロム以外を巻き込むので不許可)。`@media` は custom property を読めないので数字は `breakpoints.ts` と index.css の 2 箇所に存在する — その一致を固定する / 役割トークンが COMPACT で切り替わる / アプリが所有しないフレーム (epub 本文など) は `off-scale: 理由` |
| `theme/__tests__/hoverFeedback.test.ts` | ホバーのフォールバックが在る / 触覚画面では効かない (`@media (hover: hover)`) / **既にホバーを持つクラスの除外リストがスタイルシートから再生成した集合と一致する** (漏れると二重掛け、余ると無反応) / 除外が `:where()` (詳細度 0) で書かれていて既存ルールを outrank しない / disabled は対象外 |
| `theme/__tests__/motionAndElevation.test.ts` | `transition` の秒数と曲線がトークン (`--duration-fast/base/slow` / `--ease-standard`)。`animation` の秒数と `linear` は対象外 (速さと等速は意思) / 中立色・単層・外向きの `box-shadow` が `--shadow-ambient/sm/md/lg`。色付きグロー・リング・inset・方向つきは対象外 / 影トークンが両テーマに宣言されている (手書きの影は `rgba(0,0,0,…)` でライトテーマに追従しない) |
| `theme/__tests__/focusVisible.test.ts` | `index.css` に要素セレクタの `:focus-visible` ルールが在る (消しても他に何も落ちないので) / インライン `outline: 'none'` は直前行に `// no-outline: 理由` が要る (理由付き 10 ファイルを明示列挙) |
| `locales/__tests__/translationKeys.test.ts` | 静的キーの en/ja 存在と両 catalog の一致 (現在 1,878 キー、差分 0) |
| `Viewers/__tests__/registry.test.ts` | 拡張子索引が旧来の線形走査と全既知拡張子で一致 (宣言漏れの検出) |
| `config/__tests__/externalServices.test.ts` | `FS_EXTERNAL_SERVICES` の正規化: `services` 無し (旧設定 / バックエンド既定) は全 on、明示 `false` だけ off、master off が常に勝つ。外部送信の宛先はこの 1 モジュールに集約 (設定画面の「外部送信が発生する機能」と `MediaInfoSheet` の OSM 埋め込みも同じスイッチ) |
| `Viewers/__tests__/iframeSandbox.test.ts` | 全 `<iframe>` に `sandbox` があるか、直前行に `no-sandbox:` の理由がある / 理由付き 5 ファイルを明示列挙 (PDF 3: Chrome は sandbox 属性のある frame で内蔵ビューアを起動しない — Chrome 139 で実測 / Collabora / scratch-gui) / 両方付きは不許可 |
| `utils/__tests__/fileExtensions.test.ts` | 拡張子表の重複・大文字混じり・ビューア間の競合一覧 (インラインスナップショット) |
| `preview-runtime/__tests__/reactEntry.test.ts` | 自己ホスト React エントリの re-export 列挙漏れ |
| `eslint.config.js` | `/api/` リテラル禁止 / `axios` 直 import 禁止 / 生 `fetch` 禁止 (`src/lib/api/**` のみ除外) / `react-hooks` 3 ルールと Unused eslint-disable は `error` / `react-refresh/only-export-components` は `error` (context は `<Name>Context.ts` + `<Name>Provider.tsx` に分ける) / `no-explicit-any` は `eslint.any-baseline.json` (55 ファイル) の**外**で `error` — 締めるときは baseline から消す、足すのは禁止 |

**決着済みの判断 (蒸し返さない)**:

- **`style={{}}` 3,540 箇所の全面 CSS 化と寸法トークン (`--radius-*` / `--font-size-*`) は採らない**。
  「インラインでは表現できない」機能的な理由がある部分 (ホバー・フォーカス・モーダル外枠) は
  片付いており、残りはレイアウト値で、CSS へ移す利得が小さいわりに全画面の再検証が要る。
  **トークンだけ先に足すのも採らない** — `--space-*` は 6 個宣言して 7 回しか使われず
  (全部ユーティリティクラス内、`--space-xl` / `--space-2xl` は 0 回。2026-09-14 実測)
  使われないトークンが増えるだけ。
  **2026-09-16 追記 — この判断はユーザーの指示で外した**。寸法の階調を入れ (段 5)、
  その階調をトークンにした (段 6)。2 層構造で、`--space-1..12` / `--text-1..7` /
  `--radius-0..5` が **段**、`--pad-section` / `--text-title` など 8 つが **役割**。
  役割だけが `@media (max-width: 768px)` で別の段を指す。
  当時の懸念 (使われないトークンが増える) は外れた — 参照は 5,700 箇所を超える。
  代わりに**行が長くなる**という別の代償が出た ([フロントエンドの構造の残り](../open/frontend-structure-leftovers-2026-10-13.md) の 10)。
  ([frontend-style-plan-2026-09-15.md](../../plan/done/frontend-style-plan-2026-09-15.md) 段 5・6)。
  `NestedModalShell` 化で減ったのは 55 箇所、`.viewer-status` 集約で 9 箇所と「自然に減る分」は小さい。
  共有クラス語彙の趣旨 (形 = コンポーネントの同一性) に当てはまる塊だけを処理する ([フロントエンドの構造の残り](../open/frontend-structure-leftovers-2026-10-13.md) の 10)。
  **2026-09-19 追記 — 範囲を 1 つ外した (ユーザーの指示: 変更の大きさを理由にした判断は外してよい)**。
  **画面幅で値が変わる宣言と、`@media` が上書きしようとしている宣言は CSS に置く**。
  応答は class + `@media (max-width: 768px)` (FileExplorer 系は 1024) の **1 機構**で、
  `isMobile ? A : B` を `style` に書かない (200 → 0)。`useIsMobile` は「何を描くか」を変える挙動だけ (購読 12 → 8)。
  `index.css` の `!important` 53 は全部インラインに勝つためのものだったので、休息値をクラスに置いて 0 にした。
  役割トークン 8 個は semantic alias として残すが、新しい応答をトークンで足さない。
  **2026-09-23 追記 — 「幅 2 本だけ」を 1 本ゆるめた (ユーザーの指示)**。
  高さ `SHORT: 480` を足した。理由は大きさではなく**届かないから**: 横持ちの電話は
  幅 844px なので COMPACT にも WIDE にも入らず、縦 390px の窓にデスクトップ相当の
  クロムが入る。幅の規則をいくら詰めても 1px も動かない。高さは
  `(max-width: 768px), (max-height: 480px)` の 1 条件としてだけ書き、
  「狭いから 1 列に畳む」類の規則には**使わない** (短い画面はたいてい横に広い)。
  JS 側は `useIsCompact()` が同じ条件を購読する
  ([mobile-density-2026-09-23.md](../../plan/done/mobile-density-2026-09-23.md))。
  それ以外の静的インライン (2,690) は**引き続き移さない** —— 理由は大きさではなく、異なり署名 1,501 に
  名前を付けると CSS の方が管理しにくくなり、トークン経由の静的インラインは「一箇所で変えられる」を既に満たすため
  ([style-responsive-single-mechanism-2026-09-19.md](../../plan/done/style-responsive-single-mechanism-2026-09-19.md))。
  **2026-10-13 追記 — この判断も外した (ユーザーの指示: 実装コストを考えず完成品の質で比べる)**。
  「名前を付けると管理しにくい」は、名前が全体の CSS 2 ファイルに並ぶ前提で成り立つ。部品の隣の CSS Modules なら、
  名前はファイルの中で閉じる。静的なインラインはすべて CSS Modules へ移し、全体の CSS は `@layer global` に入れて、
  モジュールがインラインと同じ順位で勝つようにする
  ([inline-style-to-css-modules-2026-10-13.md](../../plan/open/inline-style-to-css-modules-2026-10-13.md))。
- **`ui-primary-action` / `ui-secondary-action` の `padding` 上書き約 50 箇所の一括吸収は採らない**。
  値は 23〜25 種に散っていて 3 段階が drift したのではなく最初から場当たり。sm/md/lg を当てるのは
  約 50 個のボタンを目視でしか検証できない変更。背景が状態を表す呼び出し側には
  `.ui-secondary-action` の `--action-bg` の継ぎ目がある ([[component-class-vocabulary]])。
- **`index.css` の自作ユーティリティ 17 クラスの存廃は上の判断に従う**。
  先に消すと移行先が無いままインラインが増える。使用 0 の 6 クラスは削除済み。
  **名前が段と食い違う 6 つ** (`.gap-2` = `--space-4` など Tailwind の段の名前) は 2026-09-19 に削除し、
  読み込み中の代替表示 10 箇所は `.ui-loading-note` に、残りはインラインにした。
- **z-index の局所値 (0〜130、`ExplorerToolbar` のドロップダウン 1000、`Sidebar` ユーザーメニュー
  1100、ドラッグゴースト 1200、モバイル詳細シート 2000) はトークン化しない**。同じ stacking
  context 内の前後関係でグローバルな層ではない。`#root` が `position: fixed` なのでアプリ全体が
  1 つの stacking context で、`document.body` へのポータル (ビューア / モーダル / `FileContextMenu`)
  は番号に関係なく常に上。ドロワー帯は `--z-floating-toolbar` 800 / `--z-drawer-backdrop` 900 /
  `--z-drawer` 950 (`--z-viewer` 1000 の下)。`.animate-fade` に `forwards` を戻さないこと —
  `to` の `translateY(0)` が残ると containing block になり fixed 子が箱に閉じ込められる
  ([[z-index-bands-and-containing-blocks]])。ESLint で数値 `zIndex` を一律禁止すると正当な用法まで巻き込む。
- **固定色のまま残すもの** (ユーザーコンテンツの上に乗るため、テーマに追従させてはいけない):
  `Dashboard/StorageTreemap.tsx` (彩度の高い矩形の上のラベル) / `Sidebar/SidebarPreview.tsx`
  (メディアサムネの上の再生アイコン) / `Photos/PhotoMap.tsx`・`MapAreaPicker.tsx` (地図タイルを
  filter で暗くした自己完結スキン) / `FileExplorer/utils/ocrRegions.ts` (スキャン画像の上の OCR
  領域配色) / `.file-grid-media-badge` / `.file-list-swipe-delete`。`--text-on-accent` と `--*-solid`
  は**両テーマで白文字が乗る前提**の値 (既存ユーザー = ダーク固定で使ってきた全員の見た目を
  変えずに light を足すため)。
- **実ブラウザでホバーを測るときは `CSS.forcePseudoState` を使わない** — `getComputedStyle` に
  反映されず、死んでいるホバーも生きているように見える。`Input.dispatchMouseEvent` で実際に
  ポインタを動かす。プローブは 1 つずつ表示 (`.modal-backdrop` がマウスを奪う)、隠す →
  `scrollIntoView` → 測るの順、実行ごとにランダムポート + 使い捨てプロファイル、テーマ切替後は
  500ms 待つ ([[video-player-gestures-and-cdp-harness]])。
- **フロントのコード分割は適切** — `React.lazy` / `lazy()` の呼び出しは **146 箇所**
  (2026-09-14 実測)。最大の `capstone.min` 5.1MB も遅延ロードされている。
