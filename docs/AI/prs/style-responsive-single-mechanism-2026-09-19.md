# 画面幅への応答を CSS 1 本に寄せた (2026-09-19)

[style-responsive-single-mechanism-2026-09-19.md](../plan/done/style-responsive-single-mechanism-2026-09-19.md) の実装。
方針と**採らなかった案の理由**は計画側にある。ここは**何を変えたか**。
調査 (事実) は [style-system-audit-2026-09-18.md](../research/done/style-system-audit-2026-09-18.md)。

コミット: `9af78a7` (段 1) / `93d755b` (段 2) / `e446e26` (3a) / `0d89953` (3b) / `a64ae5e` (3c) /
`1358535` (3d) / `1fc7a0c` (3e) / `431f0d1` (段 4) / 段 5 (文書) は本コミット。

## 何が非効率だったか (1 行で)

レイアウトの 81% は静的インラインなのに、画面幅への応答だけは CSS でやろうとしていて、
同じ「狭い幅で詰める」を **3 機構** (役割トークン 25 / `@media` + `!important` 46 / JS 三項 168) が別々にやっていた。

## 数字

| | 前 (09-19 朝) | 後 |
| --- | --- | --- |
| 画面幅の三項 `isMobile ? A : B` (`isCompact` 含む) | **200 宣言** (変数経由 12 本を含む) | **0** |
| `useIsMobile()` の購読 | 12 | **8** (全部、描くものを変える挙動) |
| `isMobile` を持つファイル | 23 | 12 |
| `index.css` の `!important` | **53** | **0** |
| `@media` ブロック (`index.css`) | 5 (幅ごと) | 11 (部品の節ごとに休息 + 上書き) |
| `style={{…}}` オブジェクト | 3,167 | 3,132 (うち動的 588 → **442**) |
| `className=` | 1,500 | 1,626 |
| `index.css` | 3,204 行 | 4,682 行 (新設クラス約 170、節コメント 6) |
| 140 桁超の行 (`.tsx`) | 1,390 | 1,345 |
| 機械検査 | 11 ファイル / 129 ケース | **12 ファイル / 130 ケース** (`important.test.ts` 新設、`tokens` +1) |

## 段ごとに何を変えたか

### 段 1 — 番人

- `styleConventions.test.ts` の `GUARDED_CLASSES` に段 1〜10 の 8 クラスを登録 (2 → 10)。指摘 0。
- `tokens.test.ts` に「`:root` の非色トークンも必ず参照される」を追加。段 (`--space-N` 等) は
  理由付きで除外。変異テストで確認。

### 段 2 — `!important` 53 → 0

| 種類 | 数 | 処理 |
| --- | --- | --- |
| インライン静的宣言と戦っていた | 20 | 休息ルールへ (`.sidebar-drawer` / `.sidebar-info` / `.file-list-header` / `.explorer-*` / `.full-preview-*` 新設、`.app-main` / `.file-list-cell-size` / `.main-content-area` に追記) |
| JS 三項を殺していた (`.explorer-header margin-bottom`) | 1 | 三項を消し、CSS の値 (休息 24px / ≤1024 16px) を正に |
| 要素が狭い幅では描画されない (`.explorer-toolbar-right` 系) | 6 | ルールとクラス名を削除 |
| 対応するインラインが無い | 19 | `!important` を外すだけ。`.full-preview-nav` の基底は `@media` の**手前**へ移動 |
| `:hover` / `:focus` / `:active` が状態インラインと戦っていた | 7 | 状態をクラスに (`.is-selected` / `.is-playing`)、人物チップは休息 13 宣言をクラスへ |

要素セレクタの `header { padding: 0 !important; margin-bottom: … !important }` (≤1024) は
`<header>` 7 箇所に届いていた事故で、削除。**見た目が変わったのはこれだけ**:
`LogViewer` / `AIChat` のヘッダが狭い幅で `padding 0 → 0 8px`、`margin-bottom 20px → 0`、
`Dashboard` のヘッダが `margin-bottom 20px → 0` (いずれもデスクトップと同じ値になった)。

`important.test.ts` 新設: アプリの 3 スタイルシートで理由コメント (`/* important: … */`) の無い
`!important` を落とす。`markdown.css` (他人の Bootstrap クラスの打ち消し 64) は上限付きで除外。

### 段 3 — 三項 200 → 0

TS パーサ製のコドモッド (scratchpad) で `isMobile ? 狭 : 広` のリテラル三項をクラスに移し、
広い側を休息ルール、狭い側を `@media (max-width: 768px)` (FileExplorer 系は 1024) に置いた。
機械が読めない形 (スプレッド / オブジェクト丸ごと三項 / 変数 / テンプレートリテラル /
複合条件) は 17 箇所で、手で書いた。

| 段 | 領域 | 要素 | 消えた購読 / prop |
| --- | --- | --- | --- |
| 3a | エクスプローラ | 3 | `Breadcrumbs` の `isMobile` prop |
| 3b | 写真 | 44 | prop 5 本 (`PersonMergeModal` / `DuplicateDeleteModal` / `PhotoFilterBar` / `MapAreaPicker` / `PlacesView`) |
| 3c | 設定・設定フォーム | 45 + 変数 5 本 | `useIsMobile` 2 (`ShortcutsDialog` / `UnifiedConfigForm`)、`ExternalServicesSection` の `padding` / `isMobile` prop |
| 3d | ダッシュボード | 12 | `useIsMobile` 2 (`Dashboard` / `BenchmarkCard`) |
| 3e | チャット / 共有 / 拡大ダイアログ | 40 + 変数 5 本 | — (残る `isMobile` は全部アイコン `size` と出し分け) |

新しい語彙は所属の接頭辞で読める: `.explorer-*` / `.photo-*` / `.albums-*` / `.places-*` /
`.people-*` / `.map-picker-*` / `.dup-modal-*` / `.settings-*` / `.config-*` / `.shortcuts-*` /
`.dash-*` / `.bench-*` / `.treemap-*` / `.chat-*` / `.shared-*` / `.upscale-*`。
`index.css` では**部品の節ごとに「休息ルール群 + その節の `@media` ブロック」**を並べてある
(既存の「幅ごとに 1 ブロック」2 つは段 2 でそのまま残した)。

**変数が段の外の値を隠していた**: `AIChat` の `chatMessageBubblePadding = isMobile ? '10px 10px' : …` と
`chatMessageGap = isMobile ? '10px' : …`、`Settings` の `cardPadding = isMobile ? '16px' : '24px'`。
`dimensionScale.test.ts` は `style` オブジェクトの中しか見ないので、変数に入れた生 px は素通りしていた。
10px は段の規約 (箱は下に丸める) で 8px にした —— **モバイルのチャット吹き出しの padding と行の gap が 2px 縮む**。
段 3 で描画が変わるのはこれだけ。

### 段 4 — 語彙の drift 2 件

- **エクスプローラのドロップダウン行 8** (`menu-item-hover` + インライン 10 宣言) →
  **`.file-context-menu-item`** (コンテキストメニューの行と同じ部品)。
  `.ui-menu-row` (サイドバーの操作メニュー、`--text-2` / secondary) ではなくこちらにしたのは、
  文字 (`--text-primary` / `--text-3`) が一致するため。見た目の変化: 左右 padding 16 → 12px、
  min-height 38px、角丸 8px、太さ 400 → 500、ホバーの地が `--surface-hover` → `--surface-active`。
  `.menu-item-hover` は削除 (ホバー除外リストからも)。
- **名前が段と食い違うユーティリティ 6** (`.gap-2` = `--space-4` …) を削除。使用 20 箇所のうち
  `p-6 text-muted` の**読み込み中の代替表示 10 箇所**は同じ部品なので `.ui-loading-note` に、
  残り 10 はインライン (同じトークン)。

## 検証のやり方

3 層。**全部、変更前に基準を取ってから**変えている。

1. **実画面** (`http://100.89.33.65:28080`、無認証 dev): 6 タブ × 幅 480 / 800 / 1200 × dark / light +
   プレビューを開いた状態 6 枚 = 42 枚。class か style を持つ全要素の `getComputedStyle` 66 プロパティを
   構造キー (`tag:nth` の経路) で保存し、段ごとに撮り直して比較。ハーネスは Node 22 の
   `WebSocket` で CDP を直接叩く (scratchpad `cdp.cjs` / `snapshot.cjs` / `diffsum.py`)。
2. **合成ページ** (モーダル・ドロップダウン・共有ページなど実画面から届かない要素):
   コドモッドが吐くマニフェストから「旧: クラス + インライン (片側の枝)」と「新: クラス + 残りのインライン」を
   同じスタイルシートの上に並べ、狭い / 広い 2 幅で 66 プロパティを比較。
   3b 98 / 3c 110 / 3d 24 / 3e 86 element×widths、**全部 DIFFERENT: 0**。
3. `pnpm test` (コンテナ) / `tsc` / `eslint` (ホスト)。

実画面で差分が出たのは、段 2 の `header` 3 箇所 (意図した修正) と、
写真タブ 480px でタブ帯の `grid-template-columns` が計算値に現れる (flex なので描画に効かない) の 2 種だけ。

### 踏んだ罠

- **`git checkout <file>` で変異テストを戻すと、そのファイルの未コミット変更が全部消える**。
  index.css を一度やり直した。以後、パッチはスクリプトに残してから当てている。
- `pkill -f snapshot.cjs` は**自分のシェルも殺す** (コマンド行に同じ文字列がある)。`pkill -f "[s]napshot.cjs"` で回避。
- 狭い側が `undefined` の三項 (`maxHeight: isMobile ? undefined : '68vh'`) は、休息値が狭い幅に漏れる。
  `max-height: none` を明示する。
- shorthand をクラスに移して longhand をインラインに残す (`padding` / `paddingBottom: 0`) と、
  `styleConventions` が「潰し」と判定する (接頭辞一致)。クラス側を `padding: … 0` と明示する。
  `border` shorthand と `border-radius` も同じ判定を受ける。
- コドモッドで className を足した後に手パッチを当てると、マッチ文字列がずれる。手パッチは**コドモッド後の文字列**で書く。
- 合成ページの「旧」を人手で書くと間違える (段 9 と同じ)。マニフェストから生成し、
  shorthand と longhand の**元の順序**が要る場面 (`padding` と `paddingBottom`) は順序が結果を変える。

## やらなかったこと

計画の「採らないもの」のとおり: 静的インライン 2,690 の全面 CSS 化 / ユーティリティ層 /
`ui-*-action` の padding 吸収 / Prettier / ビューアの `compact` (置き場所の prop) /
`index.css` の領域分割。理由は計画側。
