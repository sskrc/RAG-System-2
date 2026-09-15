# フロントエンドのスタイルを合理化する計画と結果 (2026-09-15)

**段 1〜4 は実装済み。** この文書は残すもの ——
実測値・**採らないと決めた案とその理由**・計画時の記述で**実測と食い違っていたもの** —— を
置いておくためにある。未解決課題は [remaining.md](remaining.md) 側にあり、この文書はそのうち
[10](remaining.md#--⏸-10-140-桁超の行が-1439-行-インラインスタイル由来) /
[33](remaining.md#--⏸-33-ビューア-89-ファイルのダーク固定-段階移行の途中) と
「[フロントエンド設計](remaining.md#フロントエンド設計)」節の**決着済みの判断を動かさずに**、
その内側でできることを段に分けたものだった。

段の番号はこの文書内で閉じている。remaining.md の番号 (`10` / `33` / `W-n`) とは別の名前空間なので、
この文書を消すときは本文ごと消してよい。

## 進捗

| 段 | 内容 | 規模 | 状態 |
| --- | --- | --- | --- |
| 1 | `:focus-visible` を要素セレクタで底上げ | `index.css` 1 ルール | ✅ |
| 2-1 | インライン `outline: 'none'` に理由を要求 | 検査 1 本 + 16 箇所の分類 | ✅ |
| 2-2 | 守るクラスをインラインで書き直すのを禁止 | 検査 1 本 | ✅ |
| 2-3 | パーサ健全性の番人を実数に | 検査 1 本 | ✅ |
| 3a | 状態パネルの語彙と部品を作る | `.status-pane` + `StatusPane.tsx` | ✅ |
| 3b | プレビュー系のインライン状態パネルを寄せる | 63 / 68 箇所 | ✅ |
| 3c | ビューア内の残り (33 に相乗り) | — | ✅ (3b に含めた) |
| 4 | `.ui-text-ellipsis` 97 箇所の置換 | 宣言完全一致のみ | ✅ |

コミット: `e9fd1b3` (段 1・3) / `a297faa` (段 4) / `e05dcb1` (段 2)。

---

## 動かさなかった前提 (remaining.md で決着済み)

理由は remaining.md 側にある。結論だけ再掲する。**この 4 段はどれにも触れていない。**

| 決定 | 要旨 |
| --- | --- |
| `style={{}}` の全面 CSS 化はしない | 機能的に必要な部分は済み。残りはレイアウト値で、利得に対し全画面の再検証が重い |
| 寸法トークン (`--radius-*` / `--font-size-*`) は足さない | `--space-*` が 6 宣言 7 使用 (`--space-xl` / `--space-2xl` は 0) の前例がある |
| 1 プロパティの繰り返しはクラス化しない | ユーティリティクラス層の新設になり、共有クラス語彙の趣旨と別物 |
| `ui-primary-action` / `ui-secondary-action` の `padding` 上書き約 50 箇所は一括吸収しない | 値 23〜25 種は drift ではなく最初から場当たり |
| z-index の局所値はトークン化しない | 同じ stacking context 内の前後関係であってグローバルな層ではない |
| Prettier / `max-len` は入れない | フロント全体が再フォーマットされ `git blame` が潰れる |

段 4 は**既にあるクラスを使うだけ**なので「1 プロパティの繰り返しはクラス化しない」には当たらない
(新しいユーティリティ層を作っていない)。段 3 で足した語彙は
`.status-pane` 系と `--viewer-canvas` トークン 1 つだけで、どちらも
「形がコンポーネントの同一性を表している塊」という既存の基準に当てはまる。

---

## 実測 (2026-09-15、着手前 → 着手後)

`apps/frontend-web/src/**/*.tsx` 172 ファイルを TypeScript のパーサで走査した数
(正規表現は JSX を誤読するため。`styleConventions.test.ts` の冒頭コメントと同じ理由)。

| | 前 | 後 |
| --- | --- | --- |
| インライン `style` オブジェクト | 3,594 | **3,539** |
| うち `className` を併記 | 362 (10%) | **466 (13%)** |
| `.viewer-status` / `.status-pane` を使う要素 | 28 | **52** + `<StatusPane>` **42** |
| 同じ形をインラインで再現した塊 | 68 (背景 13 種) | **5** (いずれも部品ではない入れ物) |
| `.ui-text-ellipsis` の使用 | 4 | **101** |
| インライン `outline: 'none'` | 16 (理由なし) | **12** (全て理由付き) |
| 140 桁超の行 | 1,399 | **1,372** |
| テスト | 25 ファイル / 382 件 | **26 ファイル / 388 件** |

`<button>` は 412 個のままで、**フォーカスは 412 個すべてが要素セレクタのリングを持つようになった**。
`ui-*` 系のクラスを持たない 228 個に**ホバー応答が無い**のは変わっていない (下記)。

---

## 計画時の記述で、実測と食い違っていたもの

### 「フォーカスが一切見えない」は誤りだった

計画の初稿は「語彙クラスを持たない 228 個のボタンはキーボードフォーカスが一切見えない」と
書いていた。**これは実測で否定された。** headless Chrome に実際に Tab キーを送って
`getComputedStyle` を読むと、素の `<button>` は Chrome 既定の
`outline: auto 1px` を持つ (`CSS.forcePseudoState` では確認できない。
[[video-player-gestures-and-cdp-harness]] の注意と同じ)。

正確には次の 2 つだった。段 1 の価値は落ちないが、理由が違う。

- 既定のリングは **offset 0 でボーダーに密着**し、暗い面では要素自身の縁と重なる。
  何より `ui-*` の 28 ルールが表現する「背景が変わる」フォーカスと**見た目が食い違う**
- **本当にゼロだったのは、インラインで `outline: 'none'` を書いていた 16 箇所**。
  インラインは全てのルールに勝つので、そこだけリングが消えていた

### 「アプリ側の空状態 7 箇所には新クラスを作らない」は覆した

計画では「7 箇所のために新語彙は割に合わない、候補として記録だけ」としていた。
実際には `.viewer-status` を **`.status-pane` に改名した**ことで前提が変わった ——
新語彙を足すのではなく、**名前が呼び出し元の半分しか指していなかったのを直す**話になり、
7 箇所はそのまま `.status-pane` (背景なし) に乗った。
`.viewer-status` という名前のままなら ErrorBoundary に当てるのは確かに誤りだった。

---

## 何をしたか

### 段 1. `:focus-visible` を要素セレクタ 1 本で

`index.css` に `button` / `summary` / `a[href]` / `input` / `select` / `textarea` /
`[role=button|tab|option]` / `[tabindex]:not([tabindex='-1'])` に対する
`outline: 2px solid var(--accent-primary); outline-offset: 2px` を 1 本足した。呼び出し側は 0 箇所。

- 新しいトークンは足していない。`--focus-ring` は「行 / カードの内側リング」用の
  `rgba(255,255,255,0.16)` で、独立したアウトラインには薄い
- `.glass-input:focus` はクラス (詳細度 0,2,0) なので要素ルール (0,1,1) に勝ち、
  自前の `box-shadow` リングを保つ。**二重リングにならないことを実機で確認済み**
- 理由が立たなかった `outline: 'none'` 4 箇所を外した:
  OCR 領域ボタン ([`ZoomablePreviewImage.tsx`](../../apps/frontend-web/src/components/FileExplorer/ZoomablePreviewImage.tsx)) /
  エクスプローラの検索欄 ([`FileExplorer.tsx`](../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx)) /
  ストレージプールの入力 2 つ ([`UnifiedConfigForm.tsx`](../../apps/frontend-web/src/components/Config/UnifiedConfigForm.tsx))

**ホバーは同時にやらなかった**。`button:hover` を全体に当てると、背景が状態を表しているボタン
(`.ui-secondary-action` の `--action-bg` の継ぎ目。[[component-class-vocabulary]]) を巻き込む。

### 段 2. 検査を `className` の外へ

[`focusVisible.test.ts`](../../apps/frontend-web/src/theme/__tests__/focusVisible.test.ts) (新規) と
[`styleConventions.test.ts`](../../apps/frontend-web/src/theme/__tests__/styleConventions.test.ts) に 3 つ。

1. 要素セレクタの `:focus-visible` ルールが index.css に在ること。
   **消しても他に何も落ちない**種類の変更なので、ここで固定する
2. インラインの `outline: 'none'` は直前行に `// no-outline: 理由` を要求
   (`iframeSandbox.test.ts` の `no-sandbox:` と同じ書式)。理由付き 10 ファイルを明示列挙
3. 守るクラスの宣言を、値ごとインラインで書き直すのを禁止

**3 は opt-in にした。** 全クラスを機械照合すると使い物にならないことが実測で分かったため:

| 照合方法 | `.modal-backdrop--center` の「候補」 |
| --- | --- |
| プロパティ名だけ | **642 件** |
| 値まで一致 | **170 件** |

170 件はどれもただの中央寄せ flex 箱で、モーダル背景ではない。
`.modal-backdrop--center` / `.ui-stack-fill` / `.ui-toolbar-group` / `.file-grid-media` は
**名前が部品・中身がユーティリティ**で、「同じ宣言 = 同じ部品」が原理的に成り立たない。
**改名はしない** (`git blame` を潰す割に得が無い) ので、判定を諦めて登録制にした。

さらに実装中に分かったこと: **宣言が 1 つのモディファイアは登録できない**。
`.status-pane--error` は `color: var(--danger)` の 1 行なので、登録すると
「文字を赤くしている要素」全部を誤検出する (実際に 22 件出た)。
これは表明で固定した (`MIN_GUARDED_DECLARATIONS = 3`)。

検査が効くことは、意図的に 1 箇所を再インライン化して該当行を指して失敗することで確認した。

### 段 3. 状態パネルを 1 つの部品に

- `.viewer-status` → **`.status-pane`** に改名。背景を基底から外して `--filled` に切り出し、
  `--error` を足した
- **`--viewer-canvas` トークンを新設** (dark `#1e1e2e` = 従来と同値 / light `#f1f3f9`)。
  `--code-bg` を流用しなかったのは、コードテーマを触った瞬間に両者がずれるため。
  ビューアはまだ `data-theme="dark"` の中なので**今日の見た目は変わらず**、
  33 のダーク解除時にルール 1 本で追従する
- [`components/common/StatusPane.tsx`](../../apps/frontend-web/src/components/common/StatusPane.tsx) を新設。
  `tone="loading"` / `tone="error"` がアイコンと修飾子ごと畳む。42 箇所が使用

```tsx
<StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>
<StatusPane tone="error">{message}</StatusPane>
```

**部品ではない入れ物 5 箇所は対象外にした** (`height:100%` + 中央寄せという形は同じだが、
中身が状態メッセージではない)。codemod に理由付きで列挙してある:
`FullPreviewOverlay` の `ZoomablePreviewImage` の器 / `TrackerPlayer` 本体 /
`GerberViewer` の描画 svg / `GzipPreview` の img / `UrlPreview` の本文。

**見た目が変わった箇所** (「同じようなデザインであればよい」という判断のもとで受け入れた):

- `GeoMapPreview` の状態パネル 3 つ: 2 種のグラデーション → `--viewer-canvas` の平面
- `AsciidocPreview` の 2 つ: `#fff` → `--viewer-canvas`。本文の iframe は白のままなので
  **このビューアだけ状態パネルと本文の地が食い違う**。他の全ビューアとは揃った
- `DxfPreview` / `ComicViewer` のエラー: muted → `--danger` の赤
- 空状態 2 つ (`SubtitlePreview` / `JsonlPreview`) に `--padded` が付いた

### 段 4. `.ui-text-ellipsis` 97 箇所

3 宣言が字面まで一致するものだけを置換。他のプロパティは残し、**複数行で書かれていた
`style` は複数行のまま**にした (1 行に潰すと 10 の長い行を増やしてしまう)。

副次的に、`.full-preview-title` / `.full-preview-meta` がメディアクエリ内で同じ 3 宣言を
重複して持っていたのを落とした (要素側のクラスが全幅で効くので上位互換)。

---

## 採らない案 (検討して落とした。蒸し返さない)

- **インライン色リテラルの一括トークン化**。既存トークンの値と**完全一致**するインライン色は
  実測 **53 箇所**しかなく、**50 は Viewers/ (= 33 の対象)**、残り 3 のうち 2 は
  `StorageTreemap` で remaining.md の「固定色のまま残す」リストに載っている。
  実質 1 箇所のために施策を立てる価値がない。
  **ビューア内の色リテラル約 1,450 箇所はトークンと値が一致しない**ので、
  これは機械置換ではなく 33 の設計作業である。
- **3 プロパティの flex 箱のクラス化**。最頻の形は
  `display,flexDirection,gap` **72 箇所 / 33 ファイル**、`alignItems,display,gap` **57 箇所 / 28 ファイル**。
  数は多いが部品の同一性ではなく並べ方であり、クラス化はユーティリティ層の新設になる。
- **語彙クラスの改名** (`.modal-backdrop--center` など、名前が部品・中身がユーティリティのもの)。
  段 2-2 を opt-in にしたことで不要になった。
- **`className` 併記率 (466/3,539 = 13%) を目標値にすること**。比率は結果であって目的ではない。
  上げようとすると全面 CSS 化に戻る。段 2-3 は下限を記録するだけで、目標にはしない。

---

## 残っていること

- **ホバー応答が無い `<button>` 228 個** (Viewers/ 100・それ以外 128)。フォーカスは段 1 で
  全数が覆われたが、ホバーは覆っていない。`button:hover` を一律に当てると背景が状態を表す
  ボタンを壊すので、語彙クラス側で 1 種類ずつ寄せるしかない
- **ビューアのダーク固定解除** (remaining.md 33)。状態パネルが 1 クラスを通るようになったので、
  そこは `--viewer-canvas` の値を変えるだけで済む
- **実機確認** (remaining.md 35 と同じ扱い)。この環境からは authentik SSO の後ろにログイン
  できないため、確認は headless Chrome の合成ページまで:
  - [ ] 両テーマでの `.status-pane` 4 バリアント → **合成ページで確認済み** (値・描画とも)
  - [ ] 実キー Tab でのフォーカスリング (button / a / input / `.glass-input`) → **確認済み**
  - [ ] 実インスタンスでのビューア 20 種の loading / error 表示
  - [ ] `AsciidocPreview` の白い本文と暗い状態パネルの取り合わせを見て、許容するか決める
