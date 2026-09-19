# スタイル実装・管理の効率 監査 (2026-09-18)

「スタイルの実装/管理は効率的にできているか」の調査。**事実のみ**。直し方は書かない
(必要なら `plan/open/` に別ファイル)。

対象は `apps/frontend-web`。測定は 2026-09-18、`54500b6` 時点。
テストはコンテナ内で実行 (`pnpm exec vitest run`)。

## 到達点 (実測)

| | 値 |
| --- | --- |
| CSS 総行数 | 5,219 (`index.css` 3,204 / `markdown.css` 1,037 / `viewers.css` 894 / `widgets.css` 84) |
| CSS の入口 | **1 本**。`main.tsx` が `index.css` だけを読み、残り 3 つは `@import` |
| トークン宣言 | 290 (`index.css`)。色は全て両テーマで宣言 |
| `.tsx` からの `var()` 参照 | 7,170 / 異なるトークン 127 |
| 段トークン参照 (`--space-N` / `--text-N` / `--radius-N`) | 4,198 |
| `style={{` | 3,168 |
| `className=` | 1,505 |
| CSS で定義されたクラス | 445 (使用 1 回 130 / 2〜4 回 210 / 5〜19 回 65 / 20 回以上 40) |
| レイアウトが変わる `@media` | **5 ブロックのみ** (768px ×3 / 1024px ×2)。他は `(hover: hover)` ×2 |
| 機械検査 | `src/theme/__tests__/` **11 ファイル 2,603 行**。全体で 33 ファイル / **452 ケース 全パス** |
| 生の px (字/角丸/行間/太さ/余白) | 0 (`dimensionScale.test.ts` が固定) |
| 未定義 `className` / 使い手のいない CSS ルール | どちらも 0 (`styleConventions.test.ts` が両方向を固定) |
| `!important` | 118 (`index.css` 54 / `markdown.css` 64) |

CSS 側の重複はほぼ無い。宣言 3 つ以上の**完全に同一な宣言ブロック**を 4 ファイル横断で
数えると、重複は **1 組だけ** (`.ui-primary-action:disabled` と `.ui-playback-toggle:disabled` が
`box-shadow: none; cursor: not-allowed; opacity: 0.6`)。コピペで増えた層は無い。

各節に「なぜこうなっているか」と**採らなかった案**がコメントで入っている
(`index.css` の節見出し 7 箇所、`viewers.css` 冒頭の色 3 分類、各テストの冒頭)。
過去 90 日で CSS 4 ファイルは 42 コミット、`src/theme/` は 25 コミット動いている。

## 見つかった穴

### 1. 段 1〜10 で作った語彙が、再インライン化の番人に登録されていない

`styleConventions.test.ts:172` の `GUARDED_CLASSES` は **445 クラスのうち 2 つ**
(`status-pane` / `ui-text-ellipsis`)。

この検査は opt-in で、その理由もテスト内に書かれている ——
「宣言が一致する」と「同じ部品である」は別の問いで、機械には区別できないため
(`.modal-backdrop--center` は名前が部品・中身がユーティリティなので、値まで一致させても
170 件の誤検出が出た)。そして**同じコメントが手順を決めている**:

> So: when a cluster is consolidated into a class, add the class here.

段 1〜10 (`prs/frontend-design-system-2026-09-17.md`) はまさに「クラスへの集約」を
7 塊に対して行ったが、**1 つも登録されていない**。登録資格 (宣言 3 つ以上) は全て満たしている:

| クラス | 宣言数 | 登録 |
| --- | --- | --- |
| `.ui-drawer-button` | 7 | ✗ |
| `.confirm-dialog-badge` | 8 | ✗ |
| `.ui-field-label` | 4 | ✗ |
| `.ui-field-hint` | 4 | ✗ |
| `.section-toggle-content` | 4 | ✗ |
| `.ui-primary-action` | 14 | ✗ |
| `.ui-secondary-action` | 13 | ✗ |
| `.modal-backdrop` | 7 | ✗ |
| `.status-pane` | 7 | ✓ |
| `.ui-text-ellipsis` | 3 | ✓ |

**今の時点では drift していない**。上の 8 つを `GUARDED_CLASSES` に足したコピーを
`src/theme/__tests__/` に置いて実測したところ **12 ケース全パス / 指摘 0 件**
(検査後に削除済み)。

この番人が守るのは既に起きた失敗の再発である。登録済みの 2 つは、
クラスを書いた**後に** `.status-pane` が 13 種類の背景値で 68 箇所、
`.ui-text-ellipsis` が 97 箇所に書き戻された実績を持つ
(`plan/done/frontend-style-plan-2026-09-15.md` 段 2-2)。段 1〜10 の 8 クラスは
同じ状態 —— クラスは在る、呼び出し側は今は使っている、番人はいない。

### 2. 役割トークンの層が、実質使われていない

寸法トークンは 2 層構造で、**役割層だけが `@media (max-width: 768px)` で別の段を指す**
(`index.css:129-135` と `:597-603`)。つまり役割層は、トークン系で唯一
ビューポートに追従する仕組みである。その実使用:

| 役割トークン | 使用回数 |
| --- | --- |
| `--pad-card` | 6 |
| `--pad-section` | 4 |
| `--text-page-title` | 4 |
| `--text-title` | 4 |
| `--gap-section` | 3 |
| `--pad-panel` | 2 |
| `--radius-card` | 1 |
| `--text-label` | 1 |
| **合計** | **25** |

段トークンは 4,198 箇所。**比は 1:168**。

`remaining.md` の「フロントエンド設計」節は、トークン化に反対していた当初の懸念
(使われないトークンが増えるだけ) が「外れた —— 参照は 5,700 箇所を超える」と記録している。
その 5,700 は**段層の数字**で、役割層は含んでいない。役割層は懸念されたとおりになっている。

`dimensionScale.test.ts:235` はこの 8 つが「両ブレークポイントで段を指している」ことを
検査するが、**呼び出し側があるかは見ていない**。`tokens.test.ts` の
「宣言した色は必ず参照される」に相当する検査が、寸法側には無い
(1 回参照されていれば通る)。

結果として、画面の応答性は役割トークンではなく**手書きの `@media` 5 ブロック**が
担っている。2 層構造の上の層は、25 箇所ぶんしか効いていない。

### 3. `remaining.md` の「到達点」の数字が 4 項目古い

この節は再監査で蒸し返さないための正本だが、段 1〜10 を反映していない。

| 記載 | 実測 (2026-09-18) |
| --- | --- |
| `style={{` **3,540** 対 `className=` **840** | **3,168** 対 **1,505** |
| `pnpm test` **30 ファイル / 412 ケース** (2026-09-16) | **33 ファイル / 452 ケース** |
| `pnpm lint` 0 error / **257** warning (2026-09-14) | 0 error / **258** warning (実測) |
| 「退行を止めている機構」表の `styleConventions` 行 | 段 1〜10 で足した 3 検査 (ルール→`className` の逆向き / `@media` ×インライン / `@media` ×並び順) が載っていない |

数字のずれ自体は小さいが、**「`style={{}}` 全面 CSS 化は採らない」という決着済みの判断が
3,540 という数字を根拠に書かれている**。実際には 372 箇所減り `className` は 665 増えている。
判断の結論が変わるとは限らないが、根拠の値が現状と合っていない。

### 4. `!important` 118 件だけ番人がいない

他の不変条件 (生の px・未定義トークン・未定義クラス・死んだルール・潰れたホバー・
`@media` の敗北・生の色リテラル・幅の生比較・`transition` と `box-shadow` のトークン化)
は全て機械検査で 0 または固定値に留められている。`!important` は
`index.css` 54 / `markdown.css` 64 あるが、数を留める検査が無い。

`markdown.css` の 64 は `react-markdown` が吐く木への上書きで、
成り立ちは説明されている (段 10 の純粋な移動)。`index.css` の 54 に説明は付いていない。

## 穴ではなかったもの (調べて除外)

- **`.tsx` 内のテンプレート CSS 10 ファイル** —— `tokens` / `dimensionScale` /
  `motionAndElevation` / `styleConventions` の 4 検査はいずれも `src/` を再帰で歩き
  `.tsx` も読むので、カバーされている。`hoverFeedback` は `.css` 4 ファイルしか読まないが、
  テンプレート CSS 内の `:hover` は 3 件で、全て地図タイルの自己完結スキン
  (`remaining.md` が「固定色のまま残すもの」として明記)。
- **使用 1 回のクラス 130 個** —— 大半は `.app-shell` / `.explorer-header` のような
  本来 1 インスタンスの部品。過剰抽象の兆候ではない。
- **生の色リテラル 219 件 (`.tsx`)** —— `viewerColors.test.ts` の許可リストが
  「色が内容そのもの」のファイルを理由付きで列挙し、両方向 (リストを出たら
  リテラルを失う / リテラルが無くなったらリストを出る) を固定している。
- **`@media` の散乱** —— レイアウト用は 5 ブロックのみ。`EpubPreview` の 720px は
  アプリが所有しない本文フレームで `off-scale:` 済み。

## 結論

**管理 (退行を止める機構) は、この規模のフロントエンドとしては相当に整っている** ——
CSS 5,219 行に対して検査 2,603 行、重複ブロック 1 組、死んだルール 0、
レイアウト `@media` 5 ブロック。各節が判断の理由と却下案を持っている。

**効率が落ちているのは 2 点**で、どちらも「作った仕組みが呼び出し側に届いていない」型:

1. 語彙 (クラス) を作ったが、番人 (`GUARDED_CLASSES`) に登録していない —— 8 クラス。
   今は 0 件だが、同じ構図で過去に 165 箇所が書き戻されている。
2. 役割トークン層を作ったが、呼び出し側が 25 箇所 —— 応答性は手書き `@media` 5 本が担っている。

付随して、正本 (`remaining.md`) の数字が段 1〜10 を反映していない (穴 3) と、
`!important` だけ番人がいない (穴 4)。

---

## 2026-09-19 追補 (再監査、`58f0acb` 時点)

「効率的でなければ直す」依頼を受けて、上の 4 穴の**外側**を測った。事実のみ。
測定は TS パーサで JSX を走査 (`.tsx` 173 ファイル、`__tests__` 除く)。

### A. インライン `style` の 81% は全値リテラル

| | 値 |
| --- | --- |
| `style={{…}}` オブジェクト | 3,167 |
| うち**全プロパティがリテラル** (静的) | **2,579 (81%)** |
| うち計算値・三項を含む | 588 |
| `style={識別子}` | 76 |
| 静的宣言 / 動的宣言 | 12,109 / 928 |
| 静的オブジェクトの異なり署名 | 1,501 (同一署名の再出現 1,078) |

再出現の上位は全部ユーティリティ形 (`minWidth:0` ×40 / `flex:1` ×29 /
`color:--text-muted; fontSize:--text-2` ×28 / `flex-col; gap:--space-4` ×24 …)。
**部品の形で繰り返しているのは 1 つだけ**: `ExplorerToolbar.tsx` のドロップダウン行
**12 宣言 ×8** (`menu-item-hover` + インライン)。`.ui-menu-row` (13 宣言、Sidebar の
操作メニュー 6 箇所) と 9 宣言が一致し、3 宣言が別値
(padding 右 `--space-6` 対 `--space-5` / 文字 `--text-primary` 対 `--text-secondary` /
字 `--text-3` 対 `--text-2`)。同じ「メニューの行」が 2 綴り。

### B. 画面幅への応答が 3 機構で並立している

| 機構 | 規模 | 性質 |
| --- | --- | --- |
| 役割トークン (`--pad-section` ほか 8) | 呼び出し **25** | インラインから使える唯一の機構。段 6 で「130 の三項を畳む」ために作られた |
| CSS `@media` (768 / 1024) | 5 ブロック / **46 `!important`** | インラインに勝つために宣言単位で `!important` |
| JS 三項 `isMobile ? A : B` | **168 宣言** / `useIsMobile()` 購読 12 / props で `isMobile` を受ける 13 ファイル | resize ごとに購読側が再レンダー。CSS の検査 (`breakpoints` / `styleConventions`) の視界外 |

境界は 3 つとも同じ (`useIsMobile` は `<= 768`、`@media (max-width: 768px)` も含む。
`FileExplorer` だけ `BREAKPOINT.WIDE` = 1024 で、`@media (max-width: 1024px)` ブロックと対)。
**どの機構を使うかを決める規約は無い**。新しいコンポーネントは 3 つのどれかを選んでいる。

`compact` / `isCompact` の三項 100 宣言は別物: ビューアの `compact` は
`SidebarPreview.tsx` が `compact={true}` を渡す**置き場所**の prop で幅ではない。
`ImageUpscaleModal` の `isCompact` だけは `useIsMobile()` (上の 168 の仲間)。
`narrow` (5 ビューア、`useElementWidth`) は `usePanelOpen` の挙動にも使われる。

### C. `index.css` の `!important` 54 は**全部**インラインに勝つためのもの

`@media` 内 46 を、同じクラスを持つ要素のインライン宣言と突き合わせた:

| 種類 | 数 | 例 |
| --- | --- | --- |
| 同じ要素のインライン**静的**宣言と戦っている | **20** | `.full-preview-overlay { padding }` ← インライン `padding: 'var(--space-10) var(--space-8)'` |
| JS 三項と戦い、**JS を殺している** | **1** | `.explorer-header { margin-bottom: var(--space-6) !important }` (≤1024) 対 `marginBottom: isMobile ? '0' : …`。JS は 0、CSS は 16px と言い、CSS が勝つ。**三項は死んでいる** |
| 同じ要素に対応するインラインが無い | **25** | `.mobile-only-flex { display: flex !important }` — 勝つ相手は自分の基底 `display: none` (順序で勝てる) |

`@media` 外 8: `:hover` / `:active` の `background` 4 (`.media-info-person-chip` ×2 /
`.photo-picker-option` / `.photo-calendar-day`)、`.glass-input:focus { border-color }`、
`*:hover>*>.sidebar-media-play-btn { opacity }`、`@media 768` 内の
`.full-preview-scroll-section--* { padding: 0 }` 2 (上の 20 に含む)。

**要素セレクタの `header { padding: 0 !important; margin-bottom: var(--space-7) !important }`**
(≤1024) は `<header>` **7 箇所**に届く (`LogViewer` の `.ui-toolbar` は `padding: 0 var(--space-4)` を
持つが、狭い幅ではこれで 0 に潰される / `AIChat` のヘッダも同様)。
狙いはエクスプローラのヘッダ 1 つだが、そちらは同ブロックの `.explorer-header` が勝つので**本命には届いていない**。

### D. `:root` のトークンに読み手の検査が無い

`tokens.test.ts` の「宣言した色は必ず参照される」はテーマブロックが対象で、
`:root` の段・役割・viewport・`--z-*` は見ていない。`--radius-card` 1 / `--text-label` 1 は
呼び出し 1 つで黙って死ぬ位置にある。

### E. 名前が段と食い違うユーティリティ 6 個

`index.css` の自作ユーティリティ 23 クラスのうち 6 つは Tailwind の段の名前で、
値はこのコードベースの段トークンを指す: `.gap-2` = `--space-4` / `.gap-4` = `--space-6` /
`.gap-6` = `--space-8` / `.p-6` = `--space-8` / `.mb-2` = `--space-4` / `.mb-6` = `--space-8`。
使用は計 22 (`.p-6` が 13)。名前を読むと 1 段違う値を想像する。

### F. 数字 (前回監査からの動き)

| | 09-18 | 09-19 |
| --- | --- | --- |
| `className=` | 1,505 | 1,500 |
| 140 桁超の行 (`.tsx`) | — | 1,390 (うち `style=` を含む 972) |
| `useIsMobile()` 呼び出し | — | 12 |
