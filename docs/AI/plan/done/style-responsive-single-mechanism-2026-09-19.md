# 画面幅への応答を CSS 1 本に寄せ、インラインの番人を埋める計画 (2026-09-19)

[style-system-audit-2026-09-18.md](../../research/done/style-system-audit-2026-09-18.md)
(穴 1〜4 と 09-19 追補 A〜F) を受けた**方針**。事実は調査側、ここは**判断**。

## 依頼と、この計画で外す前提

依頼は「スタイルの実装 / 管理が効率的か調べ、効率的でなければ直す。
**変更が大きいことを理由に採らなかった判断があっても構わない**」(2026-09-19)。

`remaining.md` の「フロントエンド設計」節で決着している判断のうち、理由が**変更の大きさ**
(全画面の再検証が要る / `git blame` が潰れる / 目視でしか検証できない) だったものは
この依頼で外せる。**外すのは 1 つ**:

> `style={{}}` の全面 CSS 化は採らない —— 残りはレイアウト値で、CSS へ移す利得が小さいわりに全画面の再検証が要る

これを「**画面幅で値が変わる宣言と、`@media` が上書きしようとしている宣言は CSS に置く**」に
差し替える。それ以外の静的インライン (約 2,400) は移さない。理由は大きさではなく下の「採らないもの」。

## 結論 (何が非効率か)

管理 (退行を止める機構) は整っている。効率が落ちているのは**実装の 1 点**で、
そこから派生症状が 3 つ出ている:

**レイアウトの 81% は静的インラインだが、画面幅への応答だけは CSS でやろうとしていて、
両者が噛み合っていない**。結果、同じ「狭い幅で詰める」を 3 機構
(役割トークン 25 / `@media` + `!important` 46 / JS 三項 168) が別々にやっている。

1. `index.css` の `!important` 54 は全部インラインに勝つためのもの。付け忘れは黙って死ぬ
   (2026-09-17 に 3 件見つけて検査を足したが、**機構そのものは残した**)
2. `useIsMobile` の購読 12 + props 伝播 13 ファイルの大半が**塗りのためだけ**の再レンダー
3. 役割トークン層は「三項を畳む」ために作ったが 25 箇所で止まり、三項は 168 残った

直し方は「応答は CSS、JS は挙動だけ」に寄せること。インラインが 3,167 あっても、
**幅で変わらない宣言はインラインで困らない** (トークン経由なので一箇所で変えられる)。
困るのは幅で変わる宣言だけで、それは 168 + 46 で数えられる。

## 進捗

**先書き禁止**。1 件直して検証が通るごとに ✅ を付ける。

| 段 | 内容 | 規模 | 状態 |
| --- | --- | --- | --- |
| 1 | 番人 2 本: `GUARDED_CLASSES` に 8 クラス / `:root` の非色トークンにも読み手検査 (`!important` の検査は段 2 の最後に入れる) | 検査 1 + 登録 8 | ✅ 2026-09-19 |
| 2 | `@media` 内の `!important` 46 を消す: 戦っているインライン 20 宣言を休息ルールへ、死んだ JS 三項 1 を消す、`header` 要素セレクタをクラスに、残りは外して実測。最後に `!important` は理由必須の検査を入れる | `index.css` 5 ブロック + 約 8 ファイル + 検査 1 | ✅ 2026-09-19 |
| 3a | `isMobile` の塗りを class + `@media` に —— エクスプローラ (`ExplorerToolbar` / `Breadcrumbs` / `FileDetailsSidebar` / `FileList` / `FileGrid` / `FileExplorer`) | 約 15 宣言 | ✅ 2026-09-19 |
| 3b | 同 —— 写真 (`PhotoExplorer` / `PeopleWorkspace` / `AlbumsView` / `PlacesView` / `PhotoFilterBar` / `PersonMergeModal` / `DuplicateDeleteModal` / `MapAreaPicker`) | 約 60 宣言 | ✅ 2026-09-19 |
| 3c | 同 —— 設定 (`Settings` / `UnifiedConfigForm` / `ExternalServicesSection` / `ShortcutsDialog`) | 約 55 宣言 | ✅ 2026-09-19 |
| 3d | 同 —— ダッシュボード (`Dashboard` / `BenchmarkCard` / `StorageTreemap`) | 約 17 宣言 | ✅ 2026-09-19 |
| 3e | 同 —— `AIChat` / `SharedView` / `ImageUpscaleModal` (`isCompact = useIsMobile()`) | 約 55 宣言 | ✅ 2026-09-19 |
| 4 | 語彙の drift 2 件: `ExplorerToolbar` のメニュー行 8 → `.file-context-menu-item` / 名前が段と食い違うユーティリティ 6 → 消す | 8 + 20 箇所 | ✅ 2026-09-19 |
| 5 | `remaining.md` (到達点・機構表・決着済み判断) と `docs/AI/README.md` を更新、監査文書を `done/` へ | 文書 | ✅ 2026-09-19 |

---

## 段の中身

### 段 1. 番人 3 本

- **`GUARDED_CLASSES` += 8** (`ui-drawer-button` / `confirm-dialog-badge` / `ui-field-label` /
  `ui-field-hint` / `section-toggle-content` / `ui-primary-action` / `ui-secondary-action` /
  `modal-backdrop`)。監査で 12 ケース全パス・指摘 0 を確認済みなので登録だけ。
- **`:root` のトークンにも読み手検査**。`tokens.test.ts` の「宣言した色は必ず参照される」を
  `:root` ブロック (段・役割・viewport・`--z-*`) にも広げる。段トークンは
  「使われていない段も段」なので**例外リストに理由付きで**載せる (`dimensionScale.test.ts` が
  段の存在を別に固定している)。役割 8 つは読み手が要る。
- **`!important` は理由必須** (→ 段 2 の最後)。アプリの 3 スタイルシート (`index` / `viewers` / `widgets`) の
  `!important` は直前行に `/* important: 理由 */` が要る。`markdown.css` は他人の Bootstrap
  クラスを打ち消す 64 個で、ファイル単位で除外 (理由はテスト内)。
  先に入れると消える 46 個に理由を書くことになるので、段 2 で `!important` を消した後に入れる。

**✅ 2026-09-19**。登録 8 で指摘 0 (監査の予測どおり)。`:root` の読み手検査は
段 (`--space-N` 等) を理由付きで除外し、変異テスト (`--dead-probe` を足すと落ちる) で確認。

### 段 2. `@media` 内の `!important` 46

3 種類に分けて処理する (数は調査 C):

| 種類 | 処理 |
| --- | --- |
| インライン静的宣言と戦っている 20 | インライン宣言を**クラスの休息ルール**に移し、`@media` 側の `!important` を外す。休息ルールは `@media` ブロックの**手前**に置く (段 2 の順序検査がこれを固定している) |
| JS 三項を殺している 1 (`.explorer-header margin-bottom`) | **CSS の値を正とする** (今の描画がそれ)。三項を消す |
| 対応するインラインが無い 25 | `!important` を外し、実測で値が変わらないことを確認。`.glass` の `border-radius` と戦うものは休息ルールで同じ詳細度・後方に置く |

`header { … !important }` (要素セレクタ、`<header>` 7 箇所に届く) は**エクスプローラのヘッダに
届いていない**ので、消して各 `<header>` の描画が変わらないことを確認する。
`LogViewer` / `AIChat` のヘッダは狭い幅で `padding` を潰されているので、**そこは変わる**
(0 → 本来の値)。変わってよいかは実画面で見て決める。

**描画を変えない**が原則。例外は上の「JS を殺している 1」(CSS が勝っている現状を残す)。

**✅ 2026-09-19**。`index.css` の `!important` は **53 → 0** (`@media` 外の 7 も含めて全部消えた)。
消し方は 3 種類ではなく 4 種類だった:

| 種類 | 数 | 処理 |
| --- | --- | --- |
| インライン静的宣言と戦っていた | 20 | 休息ルールへ (`.sidebar-drawer` / `.file-list-header` / `.explorer-*` / `.full-preview-*` を新設、`.app-main` / `.file-list-cell-size` に追記) |
| JS 三項を殺していた (`.explorer-header margin-bottom`) | 1 | 三項を消し、CSS の値を休息 24px / ≤1024 で 16px に |
| **要素が狭い幅では描画されない** (`.explorer-toolbar-right` と子孫 3 つ) | 6 | ルールごと削除。クラス名も呼び出し側から外した (定義が無いと `styleConventions` が落ちる) |
| 対応するインラインが無い | 19 | `!important` を外すだけ。`.full-preview-overlay>div` は `.full-preview-shell` に、`.full-preview-nav` の基底ルールは `@media` の**手前**に移動 (後ろにあったから `!important` が要った) |

`@media` 外の 7 は「状態を表すインラインに勝つため」で、状態をクラスにした:
`.photo-picker-option.is-selected` / `.photo-calendar-day.is-selected` / `.sidebar-media-play-btn.is-playing`。
`.media-info-person-chip` は休息の 13 宣言を全部クラスへ。`.glass-input:focus` は
インラインの `borderColor` が 3 箇所あったが、2 つは条件付き `undefined` (React が落とす) で
1 つは同値の重複 (`PersonMergeModal`) だったので外すだけで済んだ。

`header { … !important }` (要素セレクタ) は削除した。実画面の前後比較で変わったのは
**`LogViewer` と `AIChat` のヘッダ** (≤1024 で `padding 0 → 0 8px`、`margin-bottom 20px → 0`) と
**`Dashboard` のヘッダ** (`margin-bottom 20px → 0`) の 3 箇所。いずれもデスクトップと同じ値に
なった = 事故で狭い幅だけ違っていたのが直った形。エクスプローラ / 写真 / 設定は
3 幅 × 2 テーマで **差分 0**。プレビューを開いた状態では `.full-preview-nav-placeholder`
(空の 56px スペーサ) の `height: 100% → auto` だけで、見えるものは無い。

`important.test.ts` を足した (理由なしの `!important` を落とす。変異テストで確認)。

### 段 3. `isMobile` の塗り 168 宣言

手順は 1 要素ずつ同じ:

1. 要素にクラスを付ける (無ければ)。名前は所属の接頭辞 (`explorer-` / `photo-` / `people-` /
   `albums-` / `places-` / `settings-` / `config-` / `dash-` / `chat-` / `shared-`) + 役割
2. 三項の**広い側**を休息ルールに、**狭い側**を `@media (max-width: 768px)` (FileExplorer 系は 1024) に
3. インラインからその宣言を消す (残すと `styleConventions` の「クラスが言っていることを繰り返さない」
   と「`@media` をインラインが潰していない」が落ちる —— **落ちるのが正しい**)
4. `isMobile` の残る使途が挙動 (別コンポーネントを出す / `draggable` / アイコン `size` /
   ギャラリー列数の計算) だけなら残す。**塗りしか無ければ `useIsMobile` と props を外す**

置き場所は `index.css` の当該コンポーネントの節。**休息ルールと `@media` を隣に書く**
(既存の「幅ごとに 1 ブロック」ではなく「部品ごとに休息 + 上書き」)。
既存 2 ブロックは段 2 でそのまま残す —— 動かすと diff が読めない。

`style={isMobile ? {…} : {…}}` (オブジェクト丸ごと三項、`FileDetailsSidebar` の aside など) は
2 つのルールになる。`framer-motion` の `initial` / `animate` が `isMobile` で違う場所は
挙動なので JS に残る。

`undefined` 側 (`isMobile ? '100%' : undefined`) は「宣言なし」なので、片側だけルールを書く。

**✅ 3a (2026-09-19)**。エクスプローラ側の塗りの三項は **5 宣言 / 3 要素**しか無かった
(`ExplorerToolbar` の見出しブロック 3 / `Breadcrumbs` の `maxWidth` 1 / `FileDetailsSidebar` の本文 `padding` 1)。
残りの `isMobile` は全部挙動 (別ブランチを描く / `draggable` / framer の `initial`)。
`flex: isMobile ? '1 1 0%' : 1` は**両辺が同じ値** (`flex: 1` = `1 1 0%`) だったので消すだけ。
`Breadcrumbs` は塗りしか無かったので `isMobile` prop を外した。
実画面 (エクスプローラ 3 幅 × 2 テーマ + プレビュー開) で**差分 0**。
`styleConventions` の「`@media` をインラインが潰していない」が 1 回落ちた —— 見出しブロックに
残した `flex: 1` を `flex-direction` の潰しと判定する (接頭辞一致)。クラスへ全部移して解消。

**✅ 3b (2026-09-19)**。写真側は **44 要素 / 約 70 宣言** を 8 ファイルから移した
(`.photo-*` 10 / `.albums-*` 5 / `.places-*` 3 / `.people-*` 22 / `.map-picker-*` 3 / `.dup-modal-*` 4 / `.merge-card-grid`)。
手作業は TS パーサ製の**コドモッド** (scratchpad、`isMobile ? A : B` のリテラル三項を
クラスに移して CSS と検証用マニフェストを吐く) に任せ、機械が読めない 5 箇所
(スプレッド / オブジェクト丸ごと三項 / 変数 / テンプレートリテラル) だけ手で書いた。

- **`isMobile` prop を 5 コンポーネントから外した** (`PersonMergeModal` / `DuplicateDeleteModal` /
  `PhotoFilterBar` / `MapAreaPicker` / `PlacesView`): 塗りしか無かった。
  `AlbumsView` (`<textarea rows>`) と `PeopleWorkspace` (アイコン `size` / 文言) は挙動が残るので保持。
  `FaceOrganizer` の `isMobile` は呼び出し元が無い export で、削除。
- **検証は合成ページで全件** (旧インライン vs 新クラス、狭い / 広い 2 幅、66 プロパティ):
  `checked 98 element×widths, DIFFERENT: 0`。写真タブの実画面 3 幅 × 2 テーマも差分 0
  (480px でタブ帯の `grid-template-columns` が計算値として現れるだけ —— `display: flex` なので描画には効かない)。
- 落とし穴 2 つ: ①狭い側が `undefined` の宣言 (`maxHeight: isMobile ? undefined : '68vh'`) は
  休息値が狭い幅にも漏れるので `max-height: none` を明示する。②shorthand (`padding`) を
  クラスに移し longhand (`paddingBottom: 0`) をインラインに残すと `styleConventions` が
  潰しと判定する —— クラス側を `padding: … 0` と明示して解消。

**✅ 3c (2026-09-19)**。設定側は **45 要素 + 変数 5 本** (`cardPadding` / `stackGap` / `formPadding` /
`compactGrid()` / `backendTypeGrid`)。変数は「同じ判断を関数に包んで 7 箇所から呼ぶ」形で、
コドモッドには見えない —— `.settings-card` / `.config-card` (padding 24 → 16) /
`.settings-stack` (gap 32 → 24) / `.config-grid-{260,240,220,2col,3col}` / `.config-backend-types` にした。
`formPadding` は **props で `ExternalServicesSection` まで渡っていた** (`padding={formPadding}`)。
prop を外してクラスにした。**`useIsMobile` の購読が 2 つ消えた** (`ShortcutsDialog` / `UnifiedConfigForm`、
どちらも塗りしか残っていなかった)。`Settings` は `!isMobile && <戻るボタン>` の挙動が残るので保持。
`Settings` の `cardPadding` は `16px` / `24px` の生 px で、`dimensionScale` の視界外 (変数) だった。
合成ページ全件: `checked 110 element×widths, DIFFERENT: 0`。実画面の設定タブ 3 幅 × 2 テーマ: 差分 0。

**✅ 3d (2026-09-19)**。ダッシュボードは **12 要素 / 17 宣言** (`.dash-card-grid` / `.bench-*` 4 / `.treemap-*` 6)。
`useIsMobile` の購読が **`Dashboard` と `BenchmarkCard` から消えた** (`StorageTreemap` は凡例の区切り点を
`!isMobile &&` で出し分けるので保持)。合成 24 element×widths DIFFERENT 0。実画面の
ダッシュボード 3 幅 × 2 テーマ: 段 2 で消えた `header` の 20px 以外に差分なし
(480px dark にだけ出る幅 6 件は CPU / メモリの数字が変わったもの —— class も style も無い要素で、light 側には出ない)。

**✅ 3e (2026-09-19)**。`AIChat` 9 要素 + 変数 5 本 / `SharedView` 11 要素 / `ImageUpscaleModal` 20 要素
(`.chat-*` / `.shared-*` / `.upscale-*`)。`AIChat` の変数 5 本のうち 2 本は**生の px で段の外**
(`chatMessageBubblePadding = isMobile ? '10px 10px' : …` / `chatMessageGap = isMobile ? '10px' : …`)。
変数は `dimensionScale` の視界外なので生き残っていた。段の規約どおり箱は下に丸めて 8px (`--space-4`) にした
—— **モバイルのチャット吹き出しの padding と行の gap が 2px 縮む**。この段で描画が変わるのはここだけ。
`useIsMobile` は 3 つとも残る (アイコン `size` / `!isMobile &&` の出し分け)。
合成 86 element×widths DIFFERENT 0 (丸めた 2 箇所は新しい値で比較)。実画面のチャットタブ: 段 2 の `header` 以外に差分なし。
`styleConventions` が 2 回落ちた —— インラインの `border` shorthand をクラスの `border-radius` の潰しと判定する
(接頭辞一致)。どちらも静的だったので `border` もクラスへ。

**段 3 全体**: 画面幅の三項は **200 → 0** (`isMobile` 168 + `isCompact` 32、変数経由の 12 本を含む)。
`useIsMobile()` の購読は **12 → 8** (塗り専用だった `ShortcutsDialog` / `UnifiedConfigForm` /
`Dashboard` / `BenchmarkCard` の 4 つが消えた。残る 8 は `FileExplorer` / `PhotoExplorer` ×2 / `Settings` /
`StorageTreemap` / `AIChat` / `SharedView` / `ImageUpscaleModal` で、全部「何を描くか」を変える挙動)。
`isMobile` prop は `Breadcrumbs` / 写真 5 / `ExternalServicesSection` の 7 本が消え、
`isMobile` を持つファイルは 23 → 12。新しいクラスは約 170、`index.css` は 3,204 → 4,682 行。

### 段 4. 語彙の drift 2 件

- **メニュー行 8**: `ExplorerToolbar` のドロップダウン行を `.ui-menu-row` にする。
  3 宣言が違うので**見た目は変わる** (字 14→12px / 文字色 primary→secondary /
  右 padding 24→20px / 角丸 4px が付く)。逆向き (Sidebar の 6 を大きくする) も可能で、
  **実画面で両方を見て決める**。決め手は「他のメニュー (`FileContextMenu` / `.vw-media-menu-row`)
  がどちらに近いか」。
- **ユーティリティ 6**: `.gap-2` / `.gap-4` / `.gap-6` / `.p-6` / `.mb-2` / `.mb-6` を消し、
  22 箇所を同値のインラインにする (描画は定義上変わらない)。残る 17 ユーティリティは
  名前が値を正しく言っている (`.flex` / `.items-center` …) ので触らない。

**✅ 4 (2026-09-19)**。メニュー行は **`.ui-menu-row` ではなく `.file-context-menu-item`** にした。
並べてみるとアプリのメニュー行は 3 綴りあり (`.ui-menu-row` = サイドバー操作メニュー、
`.file-context-menu-item` = 右クリックメニュー、エクスプローラの手書き 8)、文字が
`--text-primary` / `--text-3` で一致するのはコンテキストメニューの方だった。変化は
左右 padding 16 → 12px / min-height 38px / 角丸 8px / 太さ 400 → 500 / ホバー地 `--surface-hover` → `--surface-active`
(合成ページで実測)。`.menu-item-hover` は削除 (ホバー除外リストからも外した)。
ユーティリティ 6 個の使用は 20 (段 2 で 2 つ消えていた)。うち **`p-6 text-muted` の読み込み中表示 10 箇所は
同じ部品**なので `.ui-loading-note` に集約し、残り 10 をインラインにした。
実画面 (エクスプローラ / ダッシュボード 3 幅 × 2 テーマ) 差分なし。

### 段 5. 文書

- `remaining.md` の到達点の数字 (穴 3)、「退行を止めている機構」表に段 1 の 3 検査、
  「決着済みの判断」の全面 CSS 化の項を「幅で変わる宣言と `@media` の相手は CSS」に書き換え
- `docs/AI/README.md` の索引
- 監査文書を `research/done/` へ (穴 1〜4 と追補 A〜F が全部処理されたとき)

**✅ 5 (2026-09-19)**。`remaining.md` は到達点の数字 (穴 3)、機構表 (`important.test.ts` の行、
`tokens` / `styleConventions` の行の検査追加分)、決着済みの判断 (全面 CSS 化の項に 09-19 の追記、
ユーティリティの項) を更新。監査文書は `research/done/`、この計画は `plan/done/`、
実装記録は [prs/style-responsive-single-mechanism-2026-09-19.md](../../prs/style-responsive-single-mechanism-2026-09-19.md)。
穴 1〜4 と追補 A〜F のうち処理しなかったものは無い (追補 A の「静的インライン 81%」は「採らないもの」で判断済み)。

---

## 検証のやり方

1. **着手前**に dev インスタンス (`http://100.89.33.65:28080`、無認証) の 6 タブを
   幅 480 / 800 / 1200 × dark / light で開き、class か style を持つ全要素の
   `getComputedStyle` 66 プロパティを構造キー (`tag:nth` の経路) で保存 (CDP、Node 22 の
   `WebSocket` 直叩き。ハーネスは scratchpad)。段ごとに撮り直して**差分 0** を確認する。
   差分が出てよいのは段 2 の `header` 2 箇所と段 4 のメニュー行だけで、それは値を見て記録する。
2. 実画面から届かない要素 (モーダル・ドロップダウン・共有ページ) は、
   変換前後のマークアップを**同じスタイルシート**の合成ページに並べ、2 幅 × 2 テーマで
   `getComputedStyle` を比較する (段 9 の方式。手書きのプローブは信用しない ——
   コドモッドの出力から生成する)。
3. `pnpm test` (コンテナ) / `tsc` / `eslint` (ホスト)。

## 採らないもの (理由は変更の大きさではない)

| 案 | 採らない理由 |
| --- | --- |
| **静的インライン 2,579 の全面 CSS 化** | 異なり署名 1,501 に名前を付けることになり、CSS 側が今のインラインより管理しにくくなる。静的インライン + トークンは「一箇所で変えられる」を既に満たしている。CSS に居るべきなのは幅と状態で変わる宣言で、それがこの計画の範囲 |
| **ユーティリティ層の採用** (再出現 1,078 を `flex-1` などに) | 語彙は部品の同一性、という設計判断の話。大きさの話ではない。逆に段 4 で 6 個消す |
| **`ui-*-action` の padding 50 箇所の吸収** | primary 12 種 / secondary 10 種に過半数が無い。段 6 の取り下げと同じ形で、収束先を決められない |
| **Prettier / `max-len`** | スタイル管理と無関係。長い行は段 3 で三項が消える分だけ減る |
| **ビューアの `compact` 100 宣言** | `compact` は幅ではなく置き場所 (`SidebarPreview` が渡す) = variant。`narrow` は `usePanelOpen` の挙動に要る |
| **`compact` を `@container` に** | 同上。幅で決まっていないものをコンテナクエリにはできない |
| **`index.css` の領域分割** (explorer.css / photos.css …) | 段 3 で約 500 行増えるが、分割は別の作業。同時にやると diff が読めない |
