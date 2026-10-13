# フロントエンドのスタイル管理の監査 (2026-09-17)

「スタイルが正しく管理されているか」を実測で確かめた記録。**事実のみ**で、直し方は書かない
(方針が要るものは `plan/open/` 側)。既に決着している判断は
[frontend-design-decisions-2026-10-13.md](frontend-design-decisions-2026-10-13.md) の「フロントエンド設計」節と
[frontend-style-plan-2026-09-15.md](../../plan/done/frontend-style-plan-2026-09-15.md) にあり、
この文書は**それらを蒸し返さず**、その外側に残っている事実だけを並べる。

> **2026-09-17 決着。** ここに挙げた 7 件は全部塞いだ。何をどう変えたかは
> [prs/frontend-design-system-2026-09-17.md](../../prs/frontend-design-system-2026-09-17.md)、
> 方針と**採らなかった案の理由**は
> [plan/done/frontend-design-system-2026-09-17.md](../../plan/done/frontend-design-system-2026-09-17.md)。
> **この文書の数字は監査時点 (修正前) のもの**で、そのまま残してある ——
> 直した後の値を上書きすると「何が問題だったか」が読めなくなるため。
> 修正後の実測は prs 側の「ファイルと数字」節にある。
>
> 塞ぐ過程で**実バグが 3 件**出た。いちばん大きいのは
> light テーマで共有ページのタブ文字が消えていたこと (コントラスト 1.2:1)。
> 監査の時点では「今は全部正当」と書いた節 (下の 6) の**すぐ外側**にあり、
> 検出器に色名を足すまで見えなかった。

## 結論

管理されている。**設計の大半が機械検査になっていて、それが CI で回っている**。
今回見つかったものは全部**同じ形**をしている —— 検査が**片方向にしか書かれておらず、
逆向きに drift が溜まっている**。壊れているというより、番人の視界の外。

## 1. 現状 (2026-09-17 実測)

| 項目 | 値 | 測り方 |
| --- | --- | --- |
| スタイルシート | `index.css` 4,051 行 / `viewers.css` 907 行 / `widgets.css` 84 行 (計 5,042) | `wc -l` |
| ルール数 | 492 / 101 / 11 (計 604) | ブレース対応をとって数えた |
| CSS-in-JS | 0 | `CSSProperties` を持つ `.ts` は型定義 `types/css.d.ts` のみ |
| インライン `style={{…}}` | **3,242** | TS パーサで JSX 属性を走査 |
| `className=` | **1,465** (うち 756 は `style` も併記) | 同上 |
| 定義済みクラス | 488 (うち アプリ所有 351、`.growi-markdown` 配下の他人由来 137) | セレクタから抽出 |
| `!important` | 118 (うち **63 が `.growi-markdown` 配下**、55 がアプリ側) | 宣言単位 |
| id セレクタ | 1 (`#root`) | — |
| `@keyframes` | 4 宣言・4 参照 (孤児 0) | — |
| 宣言本体が完全一致するクラス対 | **0** | 宣言 3 つ以上のクラスで総当たり |
| 重複セレクタブロック | 0 (`from`/`to`/`@container` は誤検出) | — |
| テスト | **33 ファイル / 429 ケース 全パス** | コンテナ内 `pnpm exec vitest run` |

**検査は CI で強制されている**。`.github/workflows/ci.yml` の `frontend` ジョブが
push (main) と PR のたびに `pnpm lint` / `pnpm test` / `tsc -b` を走らせる。
スタイルの番人 11 本 (`src/theme/__tests__/`、計 2,054 行) はここに含まれる。

**`remaining.md` の見出し数値が古い**。「フロントエンド設計」節の
`style={{` **3,540** 対 `className=` **840** は 2026-09-14 実測のまま、
同じ節の他の記述だけ 2026-09-16 に更新されている。実際は 3,242 対 1,465 で、
**両方向とも良い方に動いている** (ビューア移行 `8e164ba` / `6d24706` の分)。
`styleConventions.test.ts` の下限コメントにある「466 of 3,539 (2026-09-15)」も
現在は 756 / 3,242。

## 2. 検査が片方向 —— `className` → ルールは見るが、ルール → `className` を見ていない

`styleConventions.test.ts` は「`className` が必ずどこかのルールに解決する」を固定している。
**逆は誰も見ていない**ので、使い手のいないルールが残る。アプリ所有クラスで 7 件 (ルールは 8 ブロック):

| クラス | 場所 | 状況 |
| --- | --- | --- |
| `.glass-button` / `.glass-button:active` | `index.css:3447` | コード中に 0 ヒット |
| `.loading-spinner` | `index.css:832` | 0 ヒット。**これは「未定義クラスを参照していた 2 つのビューア」のために足したルール** (直上のコメントがそう書いている)。そのビューアが `.vw-*` に移った結果、今度はルールの側が孤児になった |
| `.search-container` | `index.css:1892` (`@media (max-width: 1024px)` 内) | 要素は `.explorer-search-container` に改名され、`index.css:1927` に自分のモバイル規則を持つ。**旧名の `max-width: none !important` はどこにも届いていない** |
| `.vw-plate-sep` | `viewers.css:626` | 0 ヒット |
| `.max-w-4xl` / `.mx-auto` / `.p-4` | `index.css:596`–`635` | 自作ユーティリティ層の 3 クラスが使用 0 |

自作ユーティリティ層は **23 クラス / 83 回使用** (`remaining.md` 記載時は 95 回)。
使用 0 が 3 つ再発している —— 前回 6 つ削除したのと同じ現象。

## 3. `@media` の宣言ごとに `!important` が付いたり付かなかったりして、付け忘れが黙って死ぬ

インライン `style` は `@media` 内のルールにも常に勝つ。`styleConventions.test.ts` が
見ているのは **`:hover` / `:focus` / `:active` だけ**なので、レスポンシブ規則の潰れは素通りする。

同じ TS パーサでクラス主体を突き合わせたところ、**3 箇所が死んでいる** ——
いずれも「同じルールブロック内の隣の宣言には `!important` が付いている」:

| 死んでいる宣言 | インライン | 隣で生きている宣言 |
| --- | --- | --- |
| `.full-preview-shell { flex-basis: 100% }` `index.css:1950` | `flex: 1` [FullPreviewOverlay.tsx:1375](../../../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx#L1375) | 同ブロックの `border-radius: 0 !important` |
| `.full-preview-header { gap: var(--space-5) }` `index.css:1965` | `gap: 'var(--space-6)'` [FullPreviewOverlay.tsx:1402](../../../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx#L1402) | 同ブロックの `padding: … !important` |
| `.full-preview-file-info { min-width: 0 }` `index.css:1970` | `minWidth: 0` [FullPreviewOverlay.tsx:1407](../../../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx#L1407) | (同値なので実害なし) |

見た目の影響は今のところ小さい。`flex-basis` はナビが `display: none !important` で
消えるため `flex: 1` でも結果的に埋まる。`gap` は `--space-6` (16px) のままで、
狙っていた `--space-5` (12px) にならない 1 段ぶんの差。
**問題は仕組みの方** —— `!important` が宣言単位の手作業で、付け忘れが無言で消える。

対になる事実として、**インラインを `!important` だけで押し切っている宣言が 19 ある**
(`ExplorerToolbar` 7 / `FullPreviewOverlay` 9 / `FileList` 2 / `Sidebar` 1)。
アプリ側 `!important` 55 のうち、この形が主因。

## 4. ブレークポイントの「第 3 の軸」が単一出所化されていない

`theme/breakpoints.ts` は「768 / 900 / 1024 が別々に決まって drift した」ことへの答えとして
作られていて、`breakpoints.test.ts` が `@media` と `useIsMobile(N)` の 2 つを固定している。
**同じ drift が要素幅の軸で再形成されている** —— そしてその軸は検査の正規表現の外にある。

| 値 | 場所 | 備考 |
| --- | --- | --- |
| 720 | `Viewers/Common/useElementWidth.ts:5` `NARROW_BREAKPOINT` | 理由コメントあり。ビューア 4 本が import |
| 720 | [VideoPlayer.tsx:756](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Video/VideoPlayer.tsx#L756) `const BREAKPOINT = 720` | ローカル写し。**識別子名が `theme/breakpoints.ts` の export と衝突している** |
| 720 | [AudioAnalysisPlayer.tsx:139](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Audio/AudioAnalysisPlayer.tsx#L139) `const BREAKPOINT = 720` | 同上 |
| 700 / 560 | `index.css:1534` / `:1546` `@container file-list` | 4 つ目の機構。`container-type` は `index.css:1447`。ビューポート幅ではないので `@media` の 2 値とは別軸だが、**その判断はどこにも書かれておらず検査もされていない** |
| 768 | [useIsMobile.ts:10](../../../../apps/frontend-web/src/hooks/useIsMobile.ts#L10) `breakpoint: number = 768` | **既定値が数値リテラル**で `BREAKPOINT.COMPACT` を参照していない。今は一致しているが、一致させ続ける仕組みが無い。テストの正規表現 `useIsMobile\(\s*(\d+)\s*\)` は既定引数を見ない |

明示的な呼び出し側 (`useIsMobile(BREAKPOINT.WIDE)` など 3 箇所) は正しく定数を通している。

## 5. 角丸の long-hand が寸法スケールを迂回する

`dimensionScale.test.ts` の `SCALES` は `borderRadius` / `border-radius` だけを見る。
**4 つの角別プロパティは検査対象外**。しかも `onScale()` は
「`var(--…)` か 0 以下でなければ落とす」—— 段の上に乗っていても**生の px は通さない**ので、
迂回している宣言は全部対象になる (角丸の段は `0 / 4 / 8 / 12 / 16 / 24`)。

| 値 | 場所 | 階調 |
| --- | --- | --- |
| 7px | [PeopleWorkspace.tsx:1887](../../../../apps/frontend-web/src/components/Photos/PeopleWorkspace.tsx#L1887) | **外** |
| 18px ×2 | [TranscriptPanel.tsx:341-342](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Common/TranscriptPanel.tsx#L341) | **外** |
| 9px ×4 | `index.css:2588` / `:2592` / `:2604` / `:2608` (`.growi-markdown` の表の角) | **外** |
| 8px | [Dashboard.tsx:1242](../../../../apps/frontend-web/src/components/Dashboard/Dashboard.tsx#L1242) | 段上だが生の px |
| 12px ×2 | [SharedView.tsx:895-896](../../../../apps/frontend-web/src/pages/SharedView.tsx#L895) | 同上 |

`borderRadius` / `border-radius` で書いてあれば **10 宣言**が落ちていた (`.tsx` 6 + `.css` 4)。
同ファイルの `borderTopRightRadius: 0` のような 0 は `onScale()` が通すので対象外。
論理プロパティ (`padding-block` / `margin-inline` 等) は現在 0 件なので同種の穴は開いていない。

**検査対象外の生 px は全体で 434 箇所 / 20 プロパティ** (`height` 121 / `width` 112 /
`maxWidth` 57 / `minHeight` 35 / `minWidth` 23 / 位置 52 ほか)。
こちらは「階調の段」ではなく**実測値**なので対象外にしてあるのが妥当
(`breakpoints.test.ts` のコメントが同じ区別をしている)。角丸だけが例外。

## 6. 生の色リテラルの検査がビューアの部分木にしかない

`viewerColors.test.ts` が走査するのは `components/FileExplorer/Viewers` **だけ**。
その外に生のリテラルが **156 箇所 / 8 ファイル**ある:

| 箇所 | ファイル | 性質 |
| --- | --- | --- |
| 47 | `Dashboard/StorageTreemap.tsx` | 固定色と決定済み (ユーザーコンテンツの上) |
| 42 | `FileExplorer/Components/FileIcon.tsx` | 言語色 (Rust `#dea584`、Python `#3572A5` …)。同一性の色 |
| 28 | `Markdown/GrowiMarkdownPreview.tsx` | mermaid の `themeVariables` を配色スキーム別に 2 組。CSS が届かない JS パレットの既定の書き方 |
| 18 | `FileExplorer/utils/ocrRegions.ts` | 固定色と決定済み |
| 10 + 9 | `Photos/PhotoMap.tsx` / `MapAreaPicker.tsx` | 固定色と決定済み |
| 1 | `Sidebar.tsx:149` | 管理者バッジの金色グラデーション |
| 1 | `Dashboard/benchmarkPerformance.ts` | 赤→緑のランプ (データ) |

**8 ファイル全部が今は正当**で、6 つは `remaining.md` の「固定色のまま残すもの」に名前がある。
事実は「中身が悪い」ではなく **「アプリクロームに新しく `color: '#fff'` を書いても、
全テストが緑のまま通る」**こと —— `viewerColors.test.ts` の冒頭コメントが
「作者が見ているテーマでは完璧に見える」と書いている、まさにその失敗。

## 7. クラスを付けた上で、同じ宣言をインラインで書き直しているものが 150 箇所

`styleConventions.test.ts` の登録クラス検査は `own.includes(name)` で
**クラスを持っている要素を除外する**。つまり守るのは「クラスを使わずに中身を書き写した」形だけで、
「クラスも付けつつ中身も書き写した」形は見ていない。**値まで完全一致**するものが 150:

| クラス | 完全一致 | 値が違う上書き |
| --- | --- | --- |
| `.glass` | 50 | 121 |
| `.ui-primary-action` | 33 | 37 |
| `.ui-secondary-action` | 24 | 53 |
| `.glass-input` | 22 | 33 |
| `.vw-bar-tabs` | 8 | — |
| その他 13 クラス | 13 | — |

例: `className="glass"` の要素に
`background: 'var(--surface-color)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-4)'`
がそのまま併記されている (`UnifiedConfigForm.tsx:494` ほか)。
トークン経由なのでテーマ切り替えは効く。効かないのは**クラス側の値を変えたとき** ——
`.glass` の角丸を動かしても 50 箇所には届かない。

値が違う上書き 422 は `remaining.md` で決着済みの範囲 (`ui-*` の `padding` 約 50 箇所など)。

## 8. 細かいもの

- [UtaformatixModal.tsx:44](../../../../apps/frontend-web/src/components/FileExplorer/Modals/UtaformatixModal.tsx#L44) が
  **モジュール読み込み時の副作用で `<style>` を `document.head` に注入**している
  (`.section-toggle-content` 3 ルール)。トークンは正しく使っている静的なルールで、
  ビューアのような per-instance の事情も無い。実行時にスタイルシートを作る他の 3 箇所
  (`CollaborativeMonacoEditor` の peer カーソル色、`EpubPreview` の本文 iframe) は
  値が動的で理由がある。
- コンポーネント内 `<style>{CONST}</style>` は 10 ファイル。`styleConventions` /
  `tokens` の両検査がテンプレートリテラルを CSS として読むので、視界には入っている。
- `public/` の CSS 3 本 (`netron` / `x3dom` / `emulatorjs`) は全部ベンダリングされた他人のもの。
- `index.html` に `<style>` も `style=` も無い。初回描画前スクリプトは
  `themeBootstrap.test.ts` が `theme.ts` と一致を固定している。
- `style={識別子}` (オブジェクトリテラルでない形) が 75 箇所。ローカルの
  `labelStyle` / `iconStyle()` / `msgStyle()` などの生成関数で、
  `styleConventions` のホバー潰し検査の視界外。ただし `dimensionScale` と
  `viewerColors` は `PropertyAssignment` を全走査するので寸法・色は見えている。

## 9. 良いと確認できたこと (再監査で蒸し返さないため)

- 番人 11 本が全部生きていて緑、かつ **CI で毎 push 強制**されている。
  検査を「覚えている」のではなく「落ちる」形にしてある。
- トークン層は健全 —— 未定義参照 0 / 両テーマの宣言集合一致 / 未使用宣言 0 /
  二重宣言 0 (`tokens.test.ts`)。コントラストも両テーマで固定 (`contrast.test.ts`)。
- CSS-in-JS 無し。`previewPanelStyles.ts` (21 export) の削除以降、
  スタイルオブジェクトを配る module は 1 つも無い。
- 宣言本体が完全一致するクラス対 0、孤児 `@keyframes` 0、id セレクタ 1。
  `.ui-*` と `.vw-*` の語彙が互いを再実装していない。
- `!important` 118 のうち **63 は `.growi-markdown` 配下** ——
  他人が書いた Markdown に埋まった Bootstrap クラスを打ち消すためのもので、用途として正しい。
- `@container` の採用 (`file-list` の列落とし) はビューポートではなくコンテナに反応する
  正しい道具立て。問題は値が管理外なことだけ。

## 参照

- 決着済みの判断と退行防止機構の一覧: [frontend-design-decisions-2026-10-13.md](frontend-design-decisions-2026-10-13.md) 「フロントエンド設計」節
- 段 1〜9 の経緯と採らなかった案: [frontend-style-plan-2026-09-15.md](../../plan/done/frontend-style-plan-2026-09-15.md)
