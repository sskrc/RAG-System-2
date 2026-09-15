# フロントエンドのスタイルを合理化する計画 (2026-09-15)

**この文書は施策の計画であって、課題一覧ではない。** 未解決課題は
[remaining.md](remaining.md) にあり、この文書はそのうち
[10](remaining.md#--⏸-10-140-桁超の行が-1439-行-インラインスタイル由来) /
[33](remaining.md#--⏸-33-ビューア-89-ファイルのダーク固定-段階移行の途中) と
「[フロントエンド設計](remaining.md#フロントエンド設計)」節の**決着済みの判断を動かさずに**、
その内側で何ができるかを段に分けたものである。段が終わったら末尾の表に ✅ を付ける (先書き禁止)。

段の番号はこの文書内で閉じている。remaining.md の番号 (`10` / `33` / `W-n`) とは別の名前空間なので、
この文書を消すときは本文ごと消してよい。

---

## 動かさない前提 (remaining.md で決着済み。ここでは参照だけ)

再監査でこれらを蒸し返さないために、結論だけ再掲する。理由は remaining.md 側にある。

| 決定 | 要旨 |
| --- | --- |
| `style={{}}` の全面 CSS 化はしない | 機能的に必要な部分 (ホバー / フォーカス / モーダル外枠) は済み。残りはレイアウト値で、利得に対し全画面の再検証が重い |
| 寸法トークン (`--radius-*` / `--font-size-*`) は足さない | `--space-*` が 6 宣言 7 使用 (`--space-xl` / `--space-2xl` は 0) の前例がある |
| 1 プロパティの繰り返しはクラス化しない | ユーティリティクラス層の新設になり、共有クラス語彙の趣旨と別物 |
| `ui-primary-action` / `ui-secondary-action` の `padding` 上書き約 50 箇所は一括吸収しない | 値 23〜25 種は drift ではなく最初から場当たり。sm/md/lg を当てるとボタン約 50 個の目視検証が要る |
| z-index の局所値はトークン化しない | 同じ stacking context 内の前後関係であってグローバルな層ではない |
| Prettier / `max-len` は入れない | フロント全体が再フォーマットされ `git blame` が潰れる |
| 固定色のまま残す箇所がある | `StorageTreemap` / `SidebarPreview` / `PhotoMap` / `MapAreaPicker` / `ocrRegions` ほか。ユーザーコンテンツの上に乗るのでテーマに追従させてはいけない |

**この計画の判断基準も同じ**: 共有クラス語彙の趣旨 =
**形がコンポーネントの同一性を表している塊だけ**を処理する。

---

## 2026-09-15 実測

数値は `apps/frontend-web/src/**/*.tsx` 171 ファイルを TypeScript のパーサで走査して数えた
(正規表現は JSX を誤読するため。`styleConventions.test.ts` の冒頭コメントと同じ理由)。
再現手段は段 2 で恒久テストになる。

| | |
| --- | --- |
| インライン `style` オブジェクト | **3,594** (`grep 'style={{'` の 3,595 との差 1 は文字列中の一致) |
| うち `className` を併記 | **362** (10%) |
| うち `className` なし | **3,232** (90%) — Viewers/ 1,431・それ以外 1,801 |
| `<button>` | **412** (remaining.md 33 の数と一致) |
| うちホバー / フォーカスの手当てが無い | **228** — Viewers/ 100・**それ以外 128** |
| `index.css` の `:focus-visible` ルール | 28 (全て語彙クラス。**要素セレクタのルールは 0**) |
| インライン `outline: 'none' \| '0'` | 16 (12 ファイル) |
| `.viewer-status` を使っている要素 | **28** |
| `.viewer-status` の形をインラインで再現している塊 | **68** (Viewers/ 51・プレビュー系 10・アプリ側の空状態 7)。背景値 **13 種** |
| `.ui-text-ellipsis` と宣言が字面まで一致するインライン | **97** (クラス自体の使用は 4) |
| インライン色リテラルが既存トークンの値と完全一致 | **53** (Viewers/ 50・それ以外 3) |

### 前の記述からの訂正が 1 件

remaining.md 33 には「ホバー反応が無い `<button>` (全 412 個のうち**大半がダーク固定ビューア内**)」と
書いてあったが、実測では **228 個中 128 個 (56%) が Viewers/ の外**だった (remaining.md 側は修正済み)。
検出は「`className` がどれかの `:hover` / `:focus` ルールに現れるクラスを含む」か
「`onMouseEnter` 系を持つ」かで判定しており、祖先経由のホバーも当たりとして数える**甘い側**の
数え方なので、228 は下限である。

**これが効くのは段取りの話**である。この塊はビューアのダーク固定解除 (33) を待つ必要がない。

---

## 段 1. `:focus-visible` を要素セレクタ 1 本で底上げする

**変更するファイル: `index.css` のみ。呼び出し側は 0 箇所。**

`button:hover` や `button:focus-visible` に相当するグローバルなルールが存在しない
(`index.css` / `widgets.css` の要素セレクタは `*` と `*:hover>*>.sidebar-media-play-btn` の 2 本だけ)。
`:focus-visible` は 28 本あるがすべて `.ui-icon-button` などの語彙クラスに付いており、
**語彙クラスを持たない 228 個のボタンはキーボードフォーカスが一切見えない**。
これは見た目の粗さではなく WCAG 2.4.7 (Focus Visible) の話で、この計画で一番安く直る。

- やること: `button` / `[role='button']` / `a` に対する `:focus-visible` のアウトラインを 1 ルール足す。
  色は既存トークンから選ぶ (**新しいトークンは足さない** — `--focus-ring` は
  「行 / カードの内側リング」用の `rgba(255,255,255,0.16)` で、独立したアウトラインには薄い。
  `--accent-primary` か `--border-strong` のどちらが両テーマで見えるかを contrast で決める)。
- 既に `:focus-visible` を持つ語彙クラスは詳細度で勝つので上書きされない。確認すること。
- **打ち消される箇所が 16 ある** — インラインの `outline: 'none'` はクラスより強い。
  段 2-1 でそこに理由を書かせる規約にし、理由の無いものは外す。
  レンジスライダー 3 箇所 ([`MMDPreview.tsx:550`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/MMDPreview.tsx#L550) /
  [`VerticalResetSlider.tsx:46`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Audio/VerticalResetSlider.tsx#L46) /
  [`MidiDAWPlayer.tsx:1855`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Audio/MidiDAWPlayer.tsx#L1855))
  は `::-webkit-slider-thumb` まで書かないと直らないので、33 と一緒に回す。

- 検証: CDP で Tab を送ってアウトラインが出ること (**`CSS.forcePseudoState` は使わない** —
  `getComputedStyle` に反映されず、死んでいる状態も生きて見える。実際にキーを送る)。
  両テーマ・ダッシュボード / サイドバー / 写真 / AIChat の 4 画面。
- リスク: 低。resting 状態の描画は変わらない。

**ホバーは同時にやらない。** `button:hover` を全体に当てると、背景が状態を表しているボタン
(`.ui-secondary-action` の `--action-bg` の継ぎ目。[[component-class-vocabulary]]) を巻き込む。
ホバーは段 3 以降でクラスに寄った箇所から自然に付く。

---

## 段 2. 不変条件を「`className` を持たない要素」に届かせる

**これが構造的な穴の本体である。**

[`styleConventions.test.ts`](../../apps/frontend-web/src/theme/__tests__/styleConventions.test.ts) は
JSX 要素を集めるところで `if (classes.length)` を通しており、
`className` を持つ要素しか `elements` に入らない。したがって
「インラインがクラスの `:hover` を潰していないか」の検査は、
インライン `style` 3,594 個のうち **`className` を併記した 362 個 (10%) にしか当たらない**。

これ自体は間違いではない — **クラスが無ければ潰すクラス規則も無い**ので、
その検査に限れば「可能な失敗の 100%」を見ている。問題は、
**残り 3,232 個に対して成立する不変条件が 1 つも無い**ことである。
テストの網が薄いのではなく、網の掛かっていない面がある。

`className` を要求せずに成立する検査を 3 つ足す。既存 3 テストの方針
(退行は覚えるのではなく機械で捕まえる) の延長で、新しい設計判断は含まない。

### 2-1. `outline: 'none'` には理由を書かせる

`iframeSandbox.test.ts` の `no-sandbox:` と同じ書式にする
(直前行に `// no-outline: <理由>`)。理由なしは失敗。現在 16 箇所あるので、
**足す前に 16 箇所を分類して、残すものに理由を書く**。段 1 を守る唯一の機械的手段。

### 2-2. 既存クラスと宣言が完全一致するインライン塊を禁止する

**プロパティ名ではなく値まで比較する。** 名前だけで照合すると使い物にならない
— 実測では `.modal-backdrop--center` (`display` / `align-items` / `justify-content`) が
**642 件**の「候補」を出した。ただの中央寄せ flex 箱すべてである。
値まで一致させると 233 件まで落ちるが、それでもモーダル背景ではない。

> **だから allowlist が要る。** `.modal-backdrop--center` / `.ui-stack-fill` (`height`+`display`+`flex-direction`) /
> `.ui-toolbar-group` (`display`+`align-items`+`gap`) / `.file-grid-media` (`position`+`width`+`height`) は
> **名前が部品・中身がユーティリティ**で、「同じ宣言 = 同じ部品」が成り立たない。
> 検査対象から外し、外す理由をその場に書く。**改名はしない** (git blame を潰す割に得が無い)。

allowlist を引いた後に残る実害は 2 つで、これが段 3 / 段 4 の対象そのものになる。

| クラス | 宣言一致のインライン | 性質 |
| --- | --- | --- |
| `.viewer-status` の形 | 68 | 部品の同一性あり → 段 3 |
| `.ui-text-ellipsis` | 97 | 字面まで同一の 3 宣言 → 段 4 |

### 2-3. パーサ健全性の番人を実数にする

現在は `expect(elements.length).toBeGreaterThan(500)`。
`className` 付き要素を数えているので、インライン化が進んで 501 になっても通る。
`style` オブジェクトの総数 (3,594) と `className` 併記数 (362) の両方を、
現在値を下限として記録する。**数字が動いたら気付ける**ことが目的で、比率の目標ではない。

- 検証: `pnpm test` (vitest はコンテナ内でのみ実行できる)。

---

## 段 3. `.viewer-status` の集約を完了させる (68 箇所・背景 13 種 → 1)

**この計画の本体。** 新しい語彙を作らない、一番大きい「形 = 部品」の塊である。

`.viewer-status` (+ `--stacked` / `--padded` / `--overlay`) は
[`index.css:485-511`](../../apps/frontend-web/src/index.css#L485-L511) に既にあり、**28 要素が使っている**。
一方で、同じ形 (`height:100%` + `display:flex` + 上下左右中央) をインラインで書いた塊が **68 個**残っている。
集約は 28/96 = **29% で止まっている**。

68 個の背景値は 13 種に散っている:

```
(指定なし) 37   #1e1e1e 7   #1e1e2e 4   #0d0e12 4   #333 3   #fff 2
transparent 2   #111 2   #0b0b10 2   グラデーション 2   #1a1a24 1   #000 1
```

文字色も `var(--text-muted)` が多数派ながら `#888` / `#666` / `#ccc` / `#c00` / `#fca5a5` /
`#fecaca` / `#ff4b2b` / `var(--danger)` が混ざる。**同じ部品が 13 種類の地の色で描かれている**。

### なぜこれが 33 (ダーク固定の解除) を助けるか

33 は「ビューアを 1 つトークン化 → `data-theme="dark"` の外に出せるか確認」の繰り返しである。
状態パネルが 1 クラスを通るようになっていれば、**そのビューアの状態パネルの色は
ルール 1 本の変更になる**。今のままだと 1 ビューアにつき 2〜3 箇所を個別に見ることになる。
先にこれをやるほど 33 が軽くなる。

### 手順

1. **エラー用のモディファイアを 1 つ足す** (`.viewer-status--error`、`color: var(--danger)`)。
   色リテラル 8 種を 1 つに畳む。これが今回足す唯一の語彙。
2. **プレビュー系で Viewers/ の外にある 10 箇所を先にやる** — 33 と独立に今できる。2 ファイルで済む。
   [`FullPreviewOverlay.tsx`](../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx) 9 箇所
   (`:1481` `:1544` `:1687` `:1751` `:1790` `:1810` `:1849` `:1914` `:2016`) と
   [`AIChat.tsx:2251`](../../apps/frontend-web/src/components/AIChat/AIChat.tsx#L2251)。
   文字色は 1 箇所を除き既に `var(--text-muted)`、背景も `:1751` の `#1e1e1e` 以外は未指定。
   **見た目が変わるのは背景が付く分と `#1e1e1e` → `#1e1e2e` だけ**なので CDP で前後比較できる。
3. **Viewers/ の 51 箇所は 33 の 1 ビューアずつの移行に相乗りさせる**。切り離すと同じファイルを二度触る。

### 形は同じだが `.viewer-status` に入れてはいけない 7 箇所

`height:100%` + 中央寄せという**形だけ**を見ると 68 箇所だが、
残る 7 箇所はプレビューの状態パネルではなく**アプリ側の空状態 / 読み込み中**である。

[`Photos/PlacesView.tsx:519`](../../apps/frontend-web/src/components/Photos/PlacesView.tsx#L519) `:725` `:732` /
[`Photos/AlbumsView.tsx:90`](../../apps/frontend-web/src/components/Photos/AlbumsView.tsx#L90) /
[`Photos/PhotoExplorer.tsx:1406`](../../apps/frontend-web/src/components/Photos/PhotoExplorer.tsx#L1406) /
[`common/ErrorBoundary.tsx:51`](../../apps/frontend-web/src/components/common/ErrorBoundary.tsx#L51) /
[`pages/SharedView.tsx:1292`](../../apps/frontend-web/src/pages/SharedView.tsx#L1292)

`.viewer-status` は `background: #1e1e2e` を持つビューア用の名前なので、ここに当てると
**名前も地の色も合わない** — 段 2-2 で allowlist を作る理由と同じ罠である。

そして**この 7 箇所のために新しいクラスを作るのも今は採らない**。
7 箇所とも背景は未指定で文字色は既にトークン (`var(--text-muted)` / `var(--text-secondary)`)、
つまり **drift が既にほぼ無い**。既存の `.file-grid-empty` は `grid-column: 1 / -1` を持つ
グリッド専用で流用できないため、新語彙を 1 つ増やす話になるが、
畳める重複が事実上 0 なら「形 = 部品の同一性」の基準を満たしても割に合わない。
**候補として記録だけしておく** (3 つ目の空状態が現れたら再考する)。

### 機械変換してはいけない例外

- [`AsciidocPreview.tsx:60`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/AsciidocPreview.tsx#L60) /
  [`:69`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/AsciidocPreview.tsx#L69) は
  `background: '#fff'` / `color: '#c00'`。**このビューアだけ地が白**で、
  `.viewer-status` の `#1e1e2e` を当てると本文と状態パネルの地が食い違う。
  ビューア本体の地の色をどうするかの判断とセットで、33 の中で扱う。
- [`GeoMapPreview.tsx:1171`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/GeoMapPreview.tsx#L1171) ほか
  2 箇所のグラデーションは地図タイルの上に乗る自己完結スキン
  (remaining.md の「固定色のまま残すもの」に近い性質)。形だけ寄せて背景はインラインで残すか、
  `--overlay` 側のモディファイアにするかを、そのビューアの移行時に決める。

- 検証: ビューアごとに CDP で loading / error / unsupported の 3 状態を出して前後比較。
  段 2-2 の一致件数が 68 → 0 に向かって減ることを数字で追う。

---

## 段 4. `.ui-text-ellipsis` の 97 箇所を機械置換する

`overflow: hidden` / `text-overflow: ellipsis` / `white-space: nowrap` の 3 宣言を
インラインで再現している要素が **97 個**。クラスは存在するのに **4 箇所でしか使われていない**。

これは「ユーティリティ層の新設」ではない — **既にある語彙を使うだけ**なので、
決着済みの判断 (「1 プロパティの繰り返しはクラス化しない」) には触れない。

- 対象は **3 宣言が字面まで一致するものだけ**。他のプロパティが同居していても、
  その 3 つを削って `className` に足すだけなので計算値は変わらない。
- 変わり得るのは 1 点だけ: その要素に**別のルールが同じ 3 プロパティを当てている**場合、
  インラインなら勝っていたものがクラス同士の詳細度勝負になる。
  段 2-2 の検査を先に入れて、**置換後に一致件数が 0 になること**を確認の主軸にする。
- `className` を既に持つ要素から先にやる (追記だけで済み、段 2-3 の数字も動かない)。

- 検証: `pnpm test` + 差分が「3 行削って `className` に 1 語足す」以外を含まないことの目視。
  代表 5 画面を CDP で前後比較 (省略記号が出る幅で見る)。

---

## 採らない案 (検討して落としたもの。蒸し返さない)

- **インライン色リテラルの一括トークン化**。既存トークンの値と**完全一致**するインライン色は
  実測 **53 箇所**しかなく、**50 は Viewers/ (= 33 の対象)**、残り 3 のうち 2 は
  `StorageTreemap` で remaining.md の「固定色のまま残す」リストに載っている。
  実質 1 箇所 ([`UtaformatixModal.tsx:473`](../../apps/frontend-web/src/components/FileExplorer/Modals/UtaformatixModal.tsx#L473)
  の `accentColor: '#6366f1'`) のために施策を立てる価値がない。
  **ビューア内の色リテラル約 1,450 箇所はトークンと値が一致しない**ので、
  これは機械置換ではなく 33 の設計作業である。
- **3 プロパティの flex 箱のクラス化**。最頻の形は
  `display,flexDirection,gap` **72 箇所 / 33 ファイル**、`alignItems,display,gap` **57 箇所 / 28 ファイル**。
  数は多いが、これは部品の同一性ではなく並べ方であり、クラス化はユーティリティ層の新設になる。決着済みの判断どおり採らない。
- **語彙クラスの改名** (`.modal-backdrop--center` など、名前が部品・中身がユーティリティのもの)。
  機械照合の邪魔にはなるが、段 2-2 の allowlist で足りる。改名は `git blame` を潰す。
- **`className` 併記率 (362/3,594 = 10%) を目標値にすること**。比率は結果であって目的ではない。
  上げようとすると全面 CSS 化に戻る。段 2-3 は下限を記録するだけで、目標にはしない。

---

## 実施順と依存

```
段 1 (focus-visible 1 ルール)  ──┐
段 2-1 (outline の理由)         ──┴─> 段 1 が消されない状態になる
段 2-2 / 2-3 (検査の追加)       ────> 段 3 / 段 4 の進捗が数字で追える
段 3 プレビュー系 10 箇所        ────> 33 と独立に今できる (2 ファイル)
段 3 Viewers/ 内 51 箇所         ────> 33 の 1 ビューアずつの移行に相乗り
段 4 (ui-text-ellipsis 97)       ────> 段 2-2 の後ならいつでも
```

段 1 → 段 2 → 段 3 (プレビュー系) の順が、**触るファイル数に対する効果が一番大きい**。
段 1 は 1 ファイル、段 2 は 1 ファイル、段 3 のプレビュー系は 2 ファイルで済む。

---

## 進捗

実装と検証が通った時点で ✅ を付ける。**先書き禁止。**

| 段 | 内容 | 規模 | 状態 |
| --- | --- | --- | --- |
| 1 | `:focus-visible` を要素セレクタで底上げ | `index.css` 1 ルール / 対象 228 ボタン | |
| 2-1 | インライン `outline: 'none'` に理由を要求 | 検査 1 本 + 既存 16 箇所の分類 | |
| 2-2 | 既存クラスと宣言完全一致のインラインを禁止 (allowlist 付き) | 検査 1 本 | |
| 2-3 | パーサ健全性の番人を実数に | 検査 1 本 | |
| 3a | `.viewer-status--error` の追加 | `index.css` 1 ルール | |
| 3b | プレビュー系 10 箇所を `.viewer-status` へ | 2 ファイル | |
| 3c | Viewers/ 内の 51 箇所 (33 に相乗り) | 33 の進行に従う | |
| 4 | `.ui-text-ellipsis` 97 箇所の置換 | 宣言完全一致のみ | |

未検証項目は remaining.md
[35](remaining.md#--⏸-35-実機で見ていないフロントの修正) と同じ扱いにする —
**この環境からは実インスタンスにログインできない**ので、CDP の合成ページまでで止まる分は
そこに追記する。
