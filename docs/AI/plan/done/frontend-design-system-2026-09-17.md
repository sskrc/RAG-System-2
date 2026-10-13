# フロントエンドのデザイン実装を進める計画 (2026-09-17)

[frontend-style-management-2026-09-17.md](../../research/done/frontend-style-management-2026-09-17.md)
の監査を受けた**方針**。事実は調査側にあり、ここは**判断**を書く。

段は 2 群ある。

- **A 群 (段 1〜5)** … 番人の穴を塞ぐ。監査で出た 7 件のうち機械で固定できる 5 件。
  **先にやる** —— B 群の共通化はクラスを増減させるので、
  「ルールが孤児になった」「`@media` が潰れた」を**その場で落ちる形**にしてから動かしたい。
- **B 群 (段 6〜9)** … コンポーネントの共通化。ユーザーの依頼の本体。
- **段 10** … 置き場所。他と独立。いつやってもよい。

## 進捗

**先書き禁止**。1 件直して検証が通るごとに ✅ を付ける。

| 段 | 内容 | 規模 | 状態 |
| --- | --- | --- | --- |
| 1 | ルール → `className` の逆向き検査を足し、孤児を消す | 検査 1 本 + 9 クラス / 11 ルールブロック | ✅ |
| 2 | `@media` がインラインと**並び順**に負けていないことの検査 + 死んでいる 3 件 | 検査 2 本 + 3 宣言 | ✅ |
| 3 | 要素幅ブレークポイントを単一出所にし、検査を幅の比較そのものに広げる | 表 1 + 8 箇所 + 検査 2 本 | ✅ |
| 4 | 角丸 long-hand 4 プロパティを寸法スケールの対象にする | 検査 4 行 + 10 宣言 | ✅ |
| 5 | 生の色リテラル検査を `src/` 全体に広げる | 走査範囲 + 許可リスト 8 + **実バグ 1 件** | ✅ |
| 6 | ボタン語彙から第 3 世代を消し、ドロワーボタンを語彙にする | クラス −3 +1 / 呼び出し 8 | ✅ |
| 7 | 確認ダイアログを 1 コンポーネントにする | 3 ファイル 288 行 → 1 + 3 (111 行) | ✅ |
| 8 | フォームの field を語彙にする | ブロックラベル 30 / 11 綴り → 1 + hint 15 / 3 綴り | ✅ |
| 9 | 「クラスも付けて中身も書いた」を落とし、検査で固定する | 104 要素 / 146 宣言 + 検査 1 本 | ✅ |
| 10 | `.growi-markdown` 1,022 行を `markdown.css` に切り出す | 純粋な移動 | ✅ |

---

## 動かさない前提

[frontend-design-decisions-2026-10-13.md](../../research/done/frontend-design-decisions-2026-10-13.md) の「フロントエンド設計」節で決着している判断は
**そのまま**。各段がどれにも触れないことを先に示す。

| 決定 | この計画での扱い |
| --- | --- |
| `style={{}}` 3,242 箇所の全面 CSS 化はしない | **触れない**。段 6〜9 が動かすのは合計 **約 200 要素**で、選定基準は下の「何を共通化と呼ぶか」 |
| `ui-primary-action` / `ui-secondary-action` の `padding` 上書き約 50 箇所は一括吸収しない | **触れない**。段 6 が体を与えるのは**色しか持っていないクラス**だけで、サイズ系には手を出さない |
| 1 プロパティの繰り返しはクラス化しない | **触れない**。段 8 で足す `.ui-field-label` は 4 宣言・部品名 |
| z-index の局所値はトークン化しない | **触れない** |
| Prettier / `max-len` は入れない | **触れない** |
| 自作ユーティリティ 23 クラスの存廃は上に従う | **触れない**。使用 0 の 3 つ (`.max-w-4xl` / `.mx-auto` / `.p-4`) だけ段 1 で消す |

### 何を共通化と呼ぶか (段 6〜9 の選定基準)

既存の基準 —— **「形 = コンポーネントの同一性」に当てはまる塊だけ** —— をそのまま使う。
監査で数えた「繰り返し」のうち、**実際に当てはまったのは 4 つだけ**だった。

宣言 4 つ以上・計算値なしのインライン署名を全 `.tsx` から集めると、5 回以上現れるものが 17 種ある。
そのうち上位はほとんど `display:flex; align-items:center; gap:…` —— **名前が部品ではなく本体がユーティリティ**で、
これは決着済みの判断が「クラス化しない」と言っているもの。除外する。

残ったのが段 6〜9 の 4 つで、いずれも

1. **部品として名前が付く** (確認ダイアログ / フォームの field / ボタン / 面)
2. **綴りが割れている** (= drift であって意図ではない、と示せる)
3. **検証範囲が閉じている** (1〜2 画面を両テーマで見れば済む)

を満たす。3 が要るのは、この環境では実インスタンスを開けず
headless Chrome + CDP でしか見られないため (`remaining.md` (廃止) 35)。

---

## A 群 — 番人の穴

### 段 1. ルール → `className` の逆向き検査

**事実**: `styleConventions.test.ts` は `className` → ルールを固定しているが逆は無く、
使い手のいないアプリ所有クラスが 7 個 (8 ルールブロック) 残っている。
`.loading-spinner` は「未定義クラスを参照するビューアのために足したルール」が、
そのビューアの移行で今度はルール側の孤児になったもの —— **片方向の検査が両方向に必要な理由の実例**。

**やること**: 検査を 1 本足し、孤児 8 ブロックを消す。

- 除外は 3 つだけ: `.growi-markdown` 配下 (他人の Markdown が持ち込むクラス) /
  `hljs-*` `katex-*` (ライブラリが付ける) / TS が `'.foo'` をセレクタ文字列として持つもの。
  既存の `EXTERNAL` と同じく**理由の文を必須**にする。
- **消すのは今回だけ**。以後は検査が落ちるので溜まらない。

**検証**: 検査自体 + `pnpm test`。消したクラスが本当に未使用なことは検査が言う。

**✅ 2026-09-17**。孤児は 7 ではなく **9** だった (11 ルールブロック)。
計画時の数え方より 2 つ多いのは、検査を**文字列リテラルからしか使用を読まない**ようにしたため:

- `.vw-media-track` … 参照はコメント 2 つだけ。しかもどちらも
  「**ここでは使っていない**」と書いている側 (`--on-media-track` を直に使う理由の説明)。
  生テキスト走査だと「使われている」と読めてしまう
- `.vw-plate--top` … `--top-left` / `--top-right` は使われているが `--top` だけ使い手無し

除外は計画どおり 3 つとも**導出**にできた (許可リスト 0 件)。実装中に 2 つ引っかかった:

1. `:where()` / `:not()` の中身は**主体ではなく参照**。ホバーのフォールバックが
   `button:not(:where(.btn, …))` で 40 クラスを除外していて、`.btn` はそこにしか出てこない。
   **カンマで分割する前に**関数擬似クラスを剥がすこと —— 後にすると
   `:where(.a, .b)` が断片に割れて `.a` が主体に見える
2. コンポーネント内 `<style>{CSS}</style>` は**対象外**にした。`isCss` ヒューリスティックが
   `React.FC<T> = ({ a }) =>` をルールと読み `.FC` を死んだクラスとして報告する。
   同じファイルに唯一の呼び出し元が居るので、共有スタイルシートのような取り残されは起きない

### 段 2. `@media` がインラインに負けていないことの検査

**事実**: `!important` が宣言単位の手作業で、**同じルールブロック内で付いている宣言と付いていない宣言が混在**し、
付いていない 3 つが死んでいる (`.full-preview-shell` の `flex-basis` /
`.full-preview-header` の `gap` / `.full-preview-file-info` の `min-width`)。
逆に 19 宣言は `!important` だけで生きている。`styleConventions.test.ts` は
`:hover` / `:focus` / `:active` しか見ていない。

**やること**: 既存の「インラインがクラスの `:hover` を潰していない」検査を、
**`@media` (と `@container`) 内の非状態ルール**にも広げる。判定は同じ ——
セレクタ主体のクラス × 無条件に設定されたインラインキー。
`!important` が付いている宣言は対象外 (勝つので)。

死んでいる 3 件は検査が指したものをその場で処理する。`min-width` はインラインと同値なので
インライン側を落とすだけ。

**この段が本命**。19 箇所が `!important` に頼っている構造自体は変えない ——
インラインを剥がすのは段 6〜9 の範囲だけで、残りは「付け忘れたら落ちる」状態にできれば十分。

**検証**: 検査 + モバイル幅 (768 / 1024) の CDP スクリーンショットを
`FullPreviewOverlay` / `ExplorerToolbar` / `FileList` について前後で比較。

**✅ 2026-09-17**。検査は 1 本ではなく **2 本**になった。ブラウザで実測して
**2 つ目の負け方**が出たため —— 直したはずの `gap` が 760px でまだ 16px だった。

原因は**並び順**。`@media` ブロックは index.css の 1793〜1957 行にあり、
コンポーネントの base ルールの多くは**その後ろ** (2100〜4000 行) にある。
どちらもクラス 1 つぶんの詳細度なので、**後に書いた base が `@media` に勝つ**。
`.full-preview-header { gap }` の休息値を素直に「他の `.full-preview-*` の隣」に
置いたら、それだけで狭い幅の上書きが死んだ。

- **これが `@media` 内 `!important` 49 個の本当の理由**。インラインだけが相手ではない。
- 既存の stylesheet で同じ負け方をしているものは**測って 0 件**だった
  (同一セレクタ同士の比較。`!important` が全部守っている)。**増やさないための検査**として入れた。
- 休息値 2 つは `@media` ブロックの**手前**に置いた。理由をその場にコメントで書いてある。

**ブラウザでの実測値** (`--headless=new --dump-dom` + `getComputedStyle`、
合成ページに実際のマークアップを置いて):

| 幅 | `gap` | `padding` | `min-width` | `flex-basis` | `border-radius` |
| --- | --- | --- | --- | --- | --- |
| 760px | **12px** (修正前 16px) | 12px 16px | 0px | 0% | 0px |
| 1200px | 16px | 24px 32px | 0px | 0% | 12px |

実体として変わったのは**狭い幅のヘッダ gap が 16px → 12px** の 1 つだけ。
残り 2 件は元から効いていなかった宣言 (`flex-basis`) と同値の重複 (`min-width`) で、
計測値が前後で一致することを確認した。

順序検査は**変異テスト**で効くことを確かめた —— base を `@media` の後ろに戻すと落ちる。

### 段 3. 要素幅ブレークポイントを単一出所に

**事実**: `theme/breakpoints.ts` が作られた理由 (768 / 900 / 1024 の drift) と
**同じことが要素幅の軸で再発**している。720 が 3 箇所 (うち 2 つはローカル
`const BREAKPOINT = 720` で、export 名と衝突)、`@container` の 700 / 560、
`useIsMobile` の既定値 `768` が数値リテラル。

**やること**:

- `VideoPlayer.tsx:756` / `AudioAnalysisPlayer.tsx:139` のローカル定数を
  `useElementWidth.ts` の `NARROW_BREAKPOINT` に寄せる (値は同じなので見た目は変わらない)。
- `useIsMobile` の既定値を `BREAKPOINT.COMPACT` にする。
- `@container` の 700 / 560 を `useElementWidth.ts` 側と同じ表に載せるかは**中で決める** ——
  ビューポート幅とコンテナ幅は別の軸なので、`BREAKPOINT` に混ぜるのは誤り。
  `CONTAINER_BREAKPOINT` を別に持つか、`file-list` 固有として名前を付けて据え置くかの二択。
  **どちらにしても「どこに何があるか」を 1 箇所書く**。
- `breakpoints.test.ts` の走査を `@container` と `useIsMobile` の**既定引数**に広げる。

**検証**: 検査 + ビューア 3 本 (Video / AudioAnalysis / Ecad) を狭い幅で CDP 確認。

**✅ 2026-09-17**。計画の 5 箇所ではなく **8 箇所**あった。
`useIsMobile(N)` と `@media` しか見ていない検査では**原理的に見えない**形が 3 つ増えていた:

| 箇所 | 形 | 計画に載っていたか |
| --- | --- | --- |
| `VideoPlayer.tsx` / `AudioAnalysisPlayer.tsx` | `const BREAKPOINT = 720` | ✓ |
| `ScratchPreview.tsx:55` | `width < 720` (定数にすらなっていない) | **✗** |
| `useIsMobile.ts:10` | 既定引数 `= 768` | ✓ |
| `NestedModalShell.tsx:74` | `viewport.width < 768` | **✗** |
| `MediaInfoSheet.tsx:918` / `:940` | `viewport.width < 768` ×2 | **✗** |

**検査の形を変えた**。「`useIsMobile(N)` を探す」では追いつかないので、
**幅を生の数値と比べていること**そのものを見る —— 名前に `width` を含む式が
200 以上の数値リテラルと大小比較されていたら落とす。加えて
`breakpoint` を名に持つ束縛が数値リテラルで初期化されていたら落とす。

TS のパーサで読むので **`1024` (KiB の倍数) や `560` (ポップアップ幅・遅延 ms) は巻き込まない**
—— 実測で誤検出 0、真の検出 5。`width > 0` のガードは下限 200 で落ちる。

`@container` の 700 / 560 は **`BREAKPOINT` には混ぜなかった**。
同じ viewer が「スマホの全画面では広く、デスクトップのサイドパネルでは狭い」ので、
ビューポート幅とは別の軸。`theme/breakpoints.ts` に `CONTAINER` 表を別に置き、
`VIEWER_NARROW: 720` / `FILE_LIST_NARROW: 700` / `FILE_LIST_TIGHT: 560` とした。
`useElementWidth.ts` の `NARROW_BREAKPOINT` はその表を指すだけになり、
ビューア 4 本の import は変えていない。

`FILE_LIST_*` は TypeScript からは読まれない (index.css の `@container` 専用)。
それでも表に置いたのは「レイアウトが変わる幅は 1 箇所」がこのモジュールの趣旨だから ——
かつ **検査が stylesheet をこの表に突き合わせる**ので、使われない定数ではない。
変異テストで確認済み (`FILE_LIST_TIGHT` を 555 にすると落ちる)。

値は全部**置換前と同一** (720 → 720、768 → 768) なので描画は動かない。
tsc 0 error で参照解決も確認したため、CDP は**回していない**。

### 段 4. 角丸 long-hand を寸法スケールの対象に

**事実**: `dimensionScale.test.ts` の `SCALES` が `borderRadius` しか見ておらず、
角別 4 プロパティが素通り。`onScale()` は `var(--…)` か 0 以下しか通さないので、
`borderRadius` で書いてあれば **10 宣言**が落ちていた (7px / 18px×2 / 9px×4 / 8px / 12px×2)。

**やること**: `SCALES` に 4 つ足す (これだけで CSS 側も `CSS_SCALES` 経由で入る)。
落ちた 10 宣言を段に乗せるかトークンにする。7px と 18px は段外なので**どちらに寄せるか判断が要る**
—— 7px は `--radius-2` (4px) か `--radius-3` (8px)、18px は `--radius-4` (12px) か `--radius-5` (16px)。
`.growi-markdown` の表の角 9px は 8px でよい (表の他の角丸と揃う)。

**検証**: 検査 + 該当 5 画面の CDP 差分。2px 以下の変化なので、
[frontend-design-decisions-2026-10-13.md](../../research/done/frontend-design-decisions-2026-10-13.md) の「段は 2px 以上離す」規約の内側。

**✅ 2026-09-17**。`SCALES` に 4 行足すだけで `CSS_SCALES` 経由で CSS 側も入った。
落ちた 10 宣言の寄せ先:

| 元 | 先 | 決め手 |
| --- | --- | --- |
| `TranscriptPanel.tsx:341-342` 18px ×2 | `--radius-4` (16px) | **同じファイルの隣の variant が既に `--radius-4`**。揃えるだけ |
| `index.css` 表の角 9px ×4 | `--radius-2` (8px) | 最寄りの段 |
| `PeopleWorkspace.tsx:1887` 7px | `--radius-2` (8px) | 幅 12px のツリーの肘。最寄り |
| `Dashboard.tsx:1242` 8px | `--radius-2` | 段の上にあったが生の px |
| `SharedView.tsx:895-896` 12px ×2 | `--radius-3` | 同上 |

**計画の段の対応が間違っていた** —— `--radius-1` が 4px、`--radius-2` が 8px、
`--radius-3` が 12px、`--radius-4` が 16px、`--radius-5` が 24px (`--radius-0` が 0)。

変異テストで検査が効くことを確認 (9px に戻すと落ちる)。
`.growi-markdown` の表の角は実ブラウザで 4 隅とも 8px に解決することを確認した。
残り 3 ファイルは 2px 以下の変化で、tsc とテストのみ。

なお `SharedView.tsx:898` に `color: isActive ? 'white' : …` があった。
**段 5 の対象**で、生の色リテラルの検査は `#hex` / `rgb()` だけでなく
**色名**も見る必要がある。

### 段 5. 生の色リテラル検査を `src/` 全体に

**事実**: `viewerColors.test.ts` の走査は `components/FileExplorer/Viewers` だけ。
外の 156 リテラル (8 ファイル) は**今は全部正当**だが、
アプリクロームに新しく `color: '#fff'` を書いても全テストが緑で通る。

**やること**: 走査を `src/` 全体にし、外の 8 ファイルを**理由付きで**許可リストに入れる。
理由は 6 つ既に [frontend-design-decisions-2026-10-13.md](../../research/done/frontend-design-decisions-2026-10-13.md) の「固定色のまま残すもの」にあるので写す。
残り 2 つ (`Sidebar.tsx:149` の管理者バッジ金色、`benchmarkPerformance.ts` の赤→緑ランプ) は
この段で**理由を決める** —— 金色は「ロールの識別色」、ランプは「データ」。

既存の双方向検査 (許可リストのエントリが空になったら落ちる) がそのまま効く。

**検証**: 検査のみ。コードは動かさない。

**✅ 2026-09-17**。「コードは動かさない」は**外れた** —— 広げた初回で**実バグが 1 件**出た。

[SharedView.tsx:898](../../../../apps/frontend-web/src/pages/SharedView.tsx#L898) の
共有ページのタブが `color: isActive ? 'white' : …` を `--accent-soft` の上に書いていた。
`--accent-soft` は light で `rgba(79, 70, 229, 0.1)` = 10% の藍の tint なので、
**light テーマでは白文字が near-white の上に乗る**。`--text-primary` にした。

実ブラウザで両テーマ合成して測った値:

| テーマ | 文字 | 合成後のタブ地 | コントラスト |
| --- | --- | --- | --- |
| dark | `#f8fafc` | `rgb(25,27,48)` | 16.1:1 (修正前 `white` とほぼ同じ) |
| light (修正前) | `white` | `rgb(231,232,250)` | **1.2:1** |
| light (修正後) | `#0f172a` | `rgb(229,229,249)` | **14.4:1** |

**検出器を 1 つ広げた** —— `#hex` / `rgb()` / `hsl()` だけでなく
**引用符付きの CSS 色名**も見る。これが無いと上のバグは見つからない。
全 src で該当は 2 件だけで、片方は `noise: { type: 'white' }`
(ホワイトノイズ。既に許可リストのファイル) だった。色名は
「実際に人が書く 16 語」に限った —— CSS の色名を全部載せると散文と識別子に当たり始める。

許可リストは 25 → **33 エントリ**。増えた 8 つは監査で洗ってあったもので、
理由は 4 群に分かれた: ①ユーザーのピクセル / 自前の彩色の上 (Treemap・地図 2 枚・OCR)
②**同一性としての色** (`FileIcon` の言語色、管理者バッジの金) ③データ (ベンチマークのランプ)
④CSS が届かない JS パレット (mermaid)。

**実装中の罠**: `fileURLToPath(new URL('../..'))` は**末尾にセパレータが付く**。
`path.slice(srcDir.length + 1)` だと 1 文字多く削れて、許可リストの 33 件が
「存在しないファイルを指している」と 3 つのテストに同時に報告された。
既存の姉妹テストは全部 `slice(srcDir.length)` を使っている。

変異テストで確認 (`Settings.tsx` に `'#ff00ff'` を置くと落ちる)。
文脈の取り違え検査 (クローム ink / on-media ink) もアプリ全体に広がり、既存分は 0 件だった。

---

## B 群 — コンポーネントの共通化

### 段 6. ボタン語彙の 3 世代を 1 つにする

**事実**: `.ui-*` は 39 クラスあるが、ボタンだけで**互換のない 3 つの形**がある。

| 世代 | 例 | 何を持っているか | 呼び出し側が足すもの |
| --- | --- | --- | --- |
| 完全形 | `.ui-primary-action` (44) / `.ui-secondary-action` (63) / `.ui-outline-action` (3) / `.ui-pill-action` (15) / `.ui-icon-button` (37) | padding・角丸・字・色 全部 | (サイズの上書きのみ) |
| **色だけ** | `.ui-danger-solid` (3) / `.ui-warning-solid` (1) / `.ui-danger-soft` (1) / `.ui-neutral-action` (2) / `.ui-quiet-action` (3) / `.ui-brighten-hover` (3) | `background` / `color` / `cursor` / `transition` だけ | **padding・角丸・字・影を毎回インライン** |
| 合成形 | `.ui-btn` (2) + `.ui-btn-sm` (1) + `.ui-btn-icon` (1) | 基本形 + サイズ修飾子 | — |

「色だけ」世代の帰結が `.ui-danger-solid` の 3 呼び出し全部に付いている**同一の 6 プロパティ**:

```
className="ui-danger-solid"
style={{ flex: 1, padding: 'var(--space-4)', borderRadius: 'var(--radius-2)',
         fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)',
         boxShadow: '0 4px 12px var(--danger-border)' }}
```

([DeleteConfirmModal.tsx:76](../../../../apps/frontend-web/src/components/FileExplorer/Modals/DeleteConfirmModal.tsx#L76) /
[PublishDeleteConfirmModal.tsx:73](../../../../apps/frontend-web/src/components/FileExplorer/Modals/PublishDeleteConfirmModal.tsx#L73) /
[ShareDeleteConfirmModal.tsx:73](../../../../apps/frontend-web/src/components/FileExplorer/Modals/ShareDeleteConfirmModal.tsx#L73))

**やること**: 「色だけ」世代を**完全形の色違い**にする。
`.ui-primary-action` と同じ体 (padding・角丸・字・inline-flex) を持たせ、
背景と文字色だけ差し替える。`flex: 1` は呼び出し側に残す (レイアウトであって部品の一部ではない)。

- 対象は色だけ世代の **13 呼び出し**。`.ui-btn` 系 4 呼び出しもここで完全形に寄せて**クラスを 3 つ消す**。
- **`--action-bg` の継ぎ目は残す** ([[component-class-vocabulary]] の設計)。
  背景が状態を表す呼び出し側はインライン `background` ではなくカスタムプロパティを渡す。
- **padding 上書き約 50 箇所には触らない** (決着済み)。

**検証**: 17 呼び出しを CDP で両テーマ撮影。数が小さいので目視で足りる。

**✅ 2026-09-17**。**計画の半分は実測して取り下げた**。

### 取り下げ: 「色だけ」世代に体を与える

段 7 の後に残った呼び出し側 7 つの宣言を並べたところ、**共有できる体が存在しない**:

| クラス / 呼び出し | padding | radius | 字 | 太さ |
| --- | --- | --- | --- | --- |
| `.ui-danger-solid` (ConfirmDialog) | `--space-4` | 2 | `--text-3` | medium |
| `.ui-warning-solid` (Conflict) | `--space-5` | 2 | `--text-4` | semibold |
| `.ui-danger-soft` (CloseConfirm) | `--space-5` | 3 | `--text-3` | medium |
| `.ui-neutral-action` (Conflict) | `--space-5` | 2 | `--text-4` | semibold |
| `.ui-neutral-action` (CloseConfirm) | `--space-5` | 3 | `--text-3` | medium |
| `.ui-quiet-action` (Conflict) | `--space-5` | 2 | `--text-3` | medium |
| `.ui-quiet-action` (V86) | — | — | `--text-2` | — |

**過半数が無い**。どれを選んでも 5 箇所の見た目が変わり、目視でしか検証できない。
これは決着済みの「`padding` 上書き約 50 箇所を一括吸収しない」と**同じ形の問題**なので採らない。

これらのクラスは「塗りだけ」で正しい —— `.ui-action-segment` のコメントが
「サイズのみ。塗りは primary/secondary 側」と書いている**逆向きの片割れ**で、
語彙としては意図どおり。問題は**それを着せる形のクラスが無い**ことだが、
形を 1 つに決められない以上、今は呼び出し側が持つのが正しい。

### やったこと 1: 第 3 世代 (`.ui-btn` / `-sm` / `-icon`) を消す

呼び出し 3 箇所を完全形に移して**クラス 3 つ削除**。実ブラウザで前後比較:

| 呼び出し | 移した先 | 差分 (16〜13 プロパティ比較) |
| --- | --- | --- |
| `SharedView` のダウンロード | `.ui-primary-action` | **`[]` (完全一致)**。`--text-on-accent` と `--on-solid` が両テーマで `#ffffff` なのでインライン 3 宣言も落とせた |
| `LogViewer` の更新 | `.ui-secondary-action` + padding | 地の alpha 0.03→0.06、太さ 400→500。他の secondary と揃う方向 |
| `LogViewer` のメニュー | 下の `.ui-drawer-button` | 中央揃えと `cursor: pointer` が**付いた** (元は欠けていた) |

### やったこと 2: ドロワーボタンが語彙になった

`.ui-btn-icon` を追っていて見つけた **6 箇所のクラスタ** ——
エクスプローラ / 写真 / ダッシュボード / チャット / 設定 / ログの各ヘッダにある
「ドロワーを開くボタン」が全部 `mobile-only-flex glass` + 手書きの体で、
**5 対 1 で値が割れていた** (写真だけ `--radius-2`)。

`.ui-drawer-button` にした。**`display` は持たせない** ——
`.mobile-only-flex` が「いつ出すか」を決めており、`display: flex` を書くと
デスクトップでも出てしまう。実ブラウザでの前後比較:

| 元の綴り | 差分 |
| --- | --- |
| 5 サイト (`--radius-3`) | **`[]` (完全一致)** |
| 写真 (`--radius-2`) | `border-radius: 8px → 12px` のみ (= drift の解消) |
| ログ (`.ui-btn-icon`) | 中央揃え 2 つと `cursor: pointer` が付く (欠けていた) |

### 段 7. 確認ダイアログを 1 コンポーネントにする

**事実**: 危険操作の確認ダイアログが **4 ファイル 404 行**あり、そのうち 3 つは
**識別子と文言以外ほぼ同一**。

| ファイル | 行 | 差分 |
| --- | --- | --- |
| `DeleteConfirmModal.tsx` | 98 | — |
| `ShareDeleteConfirmModal.tsx` | 95 | ↑ と **diff 10 行** (`token`/`slug` と文言だけ) |
| `PublishDeleteConfirmModal.tsx` | 95 | 同上 |
| `CloseConfirmModal.tsx` | 116 | 同じ殻で**フッタが 3 ボタン** (保存 / 破棄 / キャンセル) |

4 つとも `createPortal` + `AnimatePresence` + `.modal-backdrop--center` +
`.modal-content--fixed` + 丸アイコンバッジ + h3 + p + フッタ、を手で書いている。
`NestedModalShell` は**別の形** (`--nested`、他のオーバーレイの上に開くもの) なので使えない。

**やること**: `components/common/ConfirmDialog.tsx` を足す。
`NestedModalShell` と同じ流儀 —— props で語彙を決め、**中身の自由は殻の外に出さない**。

- `tone: 'danger' | 'default'` でバッジ色とフッタの主ボタンを決める。
- フッタは `actions` で 2 ボタンと 3 ボタンの両方を表現する (`CloseConfirmModal` が 3)。
- `.modal-content--fixed` の x/y アニメは殻が持つ (framer が `transform` の唯一の書き手、という既存の線は動かさない)。
- **`NestedModalShell` と統合はしない**。`--fixed` と `--nested` は
  「単独で開く」「他のオーバーレイの上に開く」という別の状況で、
  片方は visualViewport 実測ラッパを要る ([[component-class-vocabulary]])。2 つの殻のままにする。

**検証**: 4 ダイアログを両テーマ・モバイル幅で CDP 撮影。
`ConflictModal` / `DuplicateDeleteModal` / `PersonMergeModal` は
`.modal-sheet` 形 (ヘッダ + スクロール本体 + フッタ) なので**この段では触らない**。

**✅ 2026-09-17**。**段 6 より先にやった** —— 両者が同じ行を触るため。
段 6 が体を与えようとしていた「色だけクラス」の呼び出し側は、その大半が
この 5 つのダイアログの中にあり、先に段 6 をやると同じ場所を二度書き換えることになる。

**4 つではなく 3 つにした**。`CloseConfirmModal` と `ConflictModal` を外した理由は
実装中に並べて測って決まった —— この形と**同時に 6〜7 軸で違う**:

| 軸 | delete 系 ×3 | `CloseConfirmModal` | `ConflictModal` |
| --- | --- | --- | --- |
| portal | あり | あり | **無し** |
| 背景 / カード | `--center` / `--fixed` | `--center` / 素の `.modal-content` | `--nested` / `--nested` |
| バッジ | 48px 円・`--danger-soft` | 56px `--radius-4`・`--accent-soft` | 48px `--radius-3`・絵文字 |
| 配置 | 中央寄せの縦 | 中央寄せの縦 | **横** (バッジがタイトルの左) |
| 幅 / gap | 400px / `--space-6` | 420px / `--space-7` | 400px / `--space-7` |
| フッタ | 2 ボタン横 | 1 + 2 | 3 ボタン縦 |

呼び出し側 1 つずつのために props を 7 個足すのは、**変化を消すのではなく移すだけ**。
`AlbumsView` の `window.confirm` も外した —— 同期ダイアログなので挙動の変更になる。

対象の 3 つは**差分 10 行** (`token`/`slug` と文言だけ) で、
**223 行削除 / 46 行追加**、共有部品 128 行。次の確認ダイアログは 20 行で書ける。

インライン 8 宣言のバッジだけクラス (`.confirm-dialog-badge`) にした。
それ以外は**文字単位でそのまま**移した (翻訳キーも `git show HEAD:` と突き合わせて確認)。
バッジが元のインラインと完全一致することは実ブラウザで両テーマ確認済み:

| テーマ | 結果 |
| --- | --- |
| dark | `IDENTICAL` (背景 `rgba(248,113,113,0.14)` / 文字 `rgb(248,113,113)` ほか 8 プロパティ) |
| light | `IDENTICAL` (背景 `rgba(220,38,38,0.1)` / 文字 `rgb(220,38,38)`) |

`tone` prop は**付けなかった** —— 3 つとも破壊的操作。2 つ目の tone は
必要になったときに足す (バッジと確定ボタンが一緒に従う)。

### 段 8. フォームの field を語彙にする

**事実**: `<label>` が 80 個、うち 65 個がインライン `style` を持ち、**綴りが 31 種**。
「入力の上に置くブロックラベル」という**同じ役割**のものだけで 26 個・7 通り:

| 綴り | 数 | ファイル |
| --- | --- | --- |
| `block; text-2; semibold; mb-3` | 7 | UnifiedConfigForm |
| `block; text-2; muted; mb-3` | 6 | UnifiedConfigForm |
| `block; text-2; semibold; muted; mb-3` | 4 | UnifiedConfigForm |
| `block; text-3; medium; mb-3` | 3 | UnifiedConfigForm |
| `block; text-2; muted; mb-2` | 2 | AclEditor |
| `block; text-2; text-secondary; mb-3` | 2 | ConversionModal |
| `block; text-2; text-secondary; mb-4` | 2 | UtaformatixModal |

字が 2 種・色が 3 種・太さ 3 種・下余白 3 種に割れている。**意図ではなく drift** と言える根拠は、
同じファイル内で `display:block, fontSize, marginBottom, color` と
`display:block, fontSize, color, marginBottom` が**キー順だけ違う同一値**で併存していること。

補助文 (field の下の説明) も同様: `marginTop: --space-3` が 9、`--space-2` が 5、
他は同値。**1 段ぶんの drift が 1 種類**。

**やること**: `.ui-field-label` と `.ui-field-hint` を足し、上の 26 + 14 を寄せる。

- **見た目を 1 つに決める判断が要る** —— 字は `--text-2`、色は `--text-muted`、
  太さは `--weight-semibold`、下余白は `--space-3` が多数派。少数派 (text-3 / medium /
  text-secondary / mb-2 / mb-4) を**多数派に倒す**か、意味の違い (必須 / 補足) として
  修飾子にするかは、実物を見て決める。**この判断を先に固定しない**。
- `<label>` 全部ではなく**「入力の上のブロックラベル」だけ**。
  チェックボックスの横に置く `display:flex` のラベル (7 種) は別の部品で、この段では触らない。
- 数が少ないので**コンポーネントではなくクラス**にする。`<Field>` まで作ると
  `UnifiedConfigForm` の 34 個の入力の構造 (input / select / CustomDropdown / 独自ウィジェット)
  を一つの props に畳む必要が出て、**利得に対して変更が大きい**。

**検証**: 設定画面 (`UnifiedConfigForm` / `Settings` / `ExternalServicesSection`) と
モーダル 3 つを両テーマで CDP 撮影。`UnifiedConfigForm` は 1,221 行の 1 画面なので範囲が閉じている。

**✅ 2026-09-17**。対象を「入力の上のブロックラベル」に絞って数え直すと
**30 個 / 11 綴り**だった (計画時の見積もり 26 / 7 より多い)。

**見た目を 1 つに決める判断**は、綴りではなく**中身**を並べて決まった ——
`ai('ollamaChatModel')` と `ai('devicePolicy')` は**同じ節の同じ深さの同じ種類のフィールド**なのに
片方が `--text-muted` を持ち片方が持たない。これは階層ではなく drift。
一方で「バックエンドカードの中の Client ID / Client Secret」は 6 個が一貫して
muted で、**カード自体が名前を持っている中の従属フィールド**という別の役割だった。

**残った層は 2 つだけ**:

| クラス | 役割 | 適用 |
| --- | --- | --- |
| `.ui-field-label` | フィールド自身の名前 | 20 |
| `.ui-field-label--sub` | 名前を持つカードの中の従属フィールド | 9 |
| (据え置き) | Utaformatix の「出力を選ぶ」は節見出し | 1 |

`.ui-field-hint` は 15 個 / 3 綴り (`--space-3` が 9、`--space-2` が 5、`line-height` 抜けが 1) → 1。

**実ブラウザの前後ギャラリー**を両テーマで描いて確認した (旧綴りと新クラスを左右に並べる):

| 群 | 結果 |
| --- | --- |
| A: AI 設定 7 / B: バックエンドカード 6 / hint 9 | **完全に同一** |
| A: AI 設定の drift 4 | ラベルが薄い青灰 → 白 (兄弟 7 個と揃う) |
| A: セットアップ 3+1 | **14px → 12px**。目に見える変化。ここだけは「小さくなった」と分かる |
| A: 変換 2 / Utaformatix 2 | secondary → primary + semibold (前に出る) |
| B: AclEditor 2 / hint 5 | 下 / 上の余白が 1 段ぶん広がる |

`text-3` が「ウィザードだけの意図」でない根拠: 設定画面の
「FUSE audit log level」も `text-3` で、しかも weight が別 (`semibold` vs `medium`) だった。

**`<Field>` コンポーネントにはしなかった** (計画どおり)。
入力の種類が input / select / CustomDropdown / 独自ウィジェットの 4 種あり、
props に畳むと `UnifiedConfigForm` の構造ごと書き換えになる。

### 段 9. 「クラスも付けて中身も書いた」を落とし、検査で固定する

**事実**: `styleConventions.test.ts` の登録クラス検査は `own.includes(name)` で
**クラスを持っている要素を除外**している。つまり守るのは「クラスを使わずに中身を書き写した」形だけ。
「クラスも付けつつ中身も書き写した」形が **108 要素 / 150 宣言**ある。

| クラス | 要素 | 例 |
| --- | --- | --- |
| `.glass` | 42 | `background: var(--surface-color)` + `border: 1px solid var(--border-color)` + `borderRadius: var(--radius-4)` をそのまま併記 |
| `.ui-secondary-action` | 19 | |
| `.ui-primary-action` | 17 | |
| `.glass-input` | 14 | |
| `.vw-bar-tabs` ほか | 16 | |

トークン経由なのでテーマ切り替えは効く。効かないのは**クラス側の値を変えたとき** ——
`.glass` の角丸を動かしても 42 要素には届かない。

**やること**: 完全一致の宣言だけインラインから落とす (**値が違う上書き 422 は触らない**)。
そのうえで検査を、**クラスを持っている要素にも**広げる ——
「そのクラスが既に言っている宣言を、同じ値でインラインに書かない」。

- 段 6〜8 の後にやる。先にやると、まだ体を持っていないクラス (段 6 の色だけ世代) を
  誤って「重複」と判定する。
- 完全一致に限るので**見た目は定義上変わらない**。これが 段 9 を最後に置ける理由。

**検証**: 検査 + `pnpm build` + 主要 6 画面の CDP 撮影を前後で**ピクセル比較**
(変わらないことが期待値なので、差分が出たら判定漏れ)。

**✅ 2026-09-17**。**146 宣言 / 104 要素**を落とした (41 ファイル、
うち 10 要素は `style` 属性ごと消えた)。

**検証はサンプリングではなく全件でやった**。コドモッドに「どの要素から
どの宣言を落としたか」を JSON で吐かせ、`クラス + 落とした宣言` と `クラスのみ` を
実ブラウザに並べて `getComputedStyle` を突き合わせた:

```
checked 102 elements x 2 themes
DIFFERENT: 0
```

(102 は `style` ごと消えた 2 件を除いた数。)

**実装中に踏んだこと**:

1. **最初のコドモッドは構文を壊した**。「プロパティの範囲を消す」方式だと、
   連続して落ちる 2 つの範囲が重なって閉じ括弧を巻き込む。
   **残るプロパティからオブジェクトリテラルを組み直す**方式に変えた。
2. **手で書いたプローブは信用できない**。最初 `.vw-bar-tabs` が
   「一致しない」と出たが、原因はプローブ側の「旧」マークアップを
   **自分で書き起こして間違えた**こと (クラスが持っていない
   `align-items` / `gap` を書いていた)。コドモッドの出力から生成するようにしたら 0 件になった。
3. コメントを含むオブジェクト 14 個は組み直すとコメントが消えるので**自動処理から外した**。
   残った重複は 2 件だけで手で落とした。うち 1 つは
   `.sidebar-media-play-btn { transition: … !important }` ——
   **`!important` はそのインラインに勝つためだけに在った**ので、
   インラインと一緒に外した。

**検査は登録制にしなかった**。守るクラスの一覧 (`GUARDED_CLASSES`) が要るのは
「この宣言の集まりはこの部品か」を判定できないからで、こちらは
「**この要素に付いているクラスが、既にこの値を出しているか**」しか聞いていない。
一致した時点で定義上 no-op なので、登録も除外も要らない。
対象は**無条件の単一クラスルールだけ** (`@media` 内はインラインが勝つ側で、段 2 の担当)。

変異テストで確認 (落とした宣言を 1 つ戻すと落ちる)。

---

## 段 10. `.growi-markdown` を `markdown.css` に切り出す

**事実**: `index.css` 4,051 行のうち **2268〜3289 の 1,022 行 (25%)** が
`.growi-markdown` —— 他人の Markdown 文書のためのスタイルシートで、アプリのクロームではない。
この塊が `!important` 118 のうち **63**、定義済みクラス 488 のうち **137** (Bootstrap 由来の
`btn-*` / `alert-*` / `d-flex` …) を持っている。**アプリのスタイルシートを測るたびに数字が歪む**。

**やること**: `viewers.css` と同じ流儀で `markdown.css` に出し、`index.css` から `@import`。
**純粋な移動**で 1 行も書き換えない。

- 検査 (`tokens` / `contrast` / `dimensionScale` / `styleConventions`) は
  `src/**/*.css` を walk しているので**そのまま通る**。
- 他の段と同時にやらない —— 1,022 行の移動が混ざると、他の段の diff が読めなくなる。
  また監査文書の行番号が全部ずれるので、**A 群の検証が終わってから**。

**検証**: `pnpm test` + ビルド後の CSS を diff (並び順以外が変わっていないこと) +
Markdown プレビューを両テーマで CDP 撮影。

**✅ 2026-09-17**。`index.css` 4,090 → **3,068 行**、`markdown.css` 1,029 行。宣言は 1 つも書き換えていない。

**順序は変わる** —— `@import` は先頭にしか置けないので、markdown のルールは
アプリのルールの**後ろから前**に移る。これが無害である理由を測って確かめた:

- 両ファイルに名前があるクラスは 7 つ (`btn` / `gap-2` / `mb-2` / `text-center` /
  `text-muted` / `text-primary` / `growi-md-code-copy`) で、**markdown 側は全部
  `.growi-markdown` の下**。詳細度 0,2,0 対 0,1,0 なので順序に関係なく勝つ
- markdown.css でスコープ外のルール 29 本は**全部 `.growi-md-*`** で、アプリ側に同名は無い
- 裸の要素セレクタは `.growi-markdown` の外に 1 つも無い

**実測**: 見出し / 本文 / リンク / コード / 引用 / リスト / 表 (`table-striped`) /
アラート / コードブロック (`hljs` 込み) / Bootstrap ユーティリティを並べたページを、
**分割前の CSS と分割後の CSS の両方**で描画し、
`.growi-markdown` の子孫 **43 要素 × 17 プロパティ**の `getComputedStyle` を比較:

```
elements measured: 43 / 43
DIFFERENT: 0
```

**副産物**: `hoverFeedback.test.ts` が落ちた。この検査は
「`:where()` の除外リスト」を **index.css が読み込む全スタイルシートから再生成**して
突き合わせるので、`@import` を足したら**そこにも足す**必要がある。
足さないと `btn` と `growi-md-code-copy` が「ホバーを持たないのに除外されている」に見える。
テストのコメントにその旨を書いた。

---

## 採らないもの (この計画で検討して外した)

- **`<Field>` / `<FormRow>` コンポーネント化** —— 段 8 の理由。入力の種類が 4 種あり、
  props に畳むと `UnifiedConfigForm` の構造そのものを書き換えることになる。クラスで足りる。
- **`NestedModalShell` と `ConfirmDialog` の統合** —— 段 7 の理由。
  `--nested` と `--fixed` は別の状況の殻。
- **`.modal-sheet` 形のダイアログ 3 つ (`ConflictModal` / `DuplicateDeleteModal` /
  `PersonMergeModal`) の共通化** —— 中身の構造が三者三様で、
  「殻が同じ」以上の共通項が無い。殻は既にクラス (`.modal-sheet`) になっている。
- **ユーティリティ署名 (`display:flex; align-items:center; gap:…` 8 回ほか) のクラス化** ——
  決着済みの判断そのもの。名前が部品ではない。
- **CSS Modules / Tailwind / CSS-in-JS の導入** —— 今の設計 (トークン + 共有クラス語彙 +
  機械検査) は既に一貫していて、置き換えの利得が無い。`git blame` を全面的に潰す代償も同じ。
- **`.ui-*` 39 クラスのうち使用 1〜2 回の 17 個の整理** —— 使用回数は部品性の指標ではない
  (専用ウィジェットは 1 回で正しい)。段 6 で消えるのは**役割が重複している** 3 つだけ。

## 実装したら

段が全部 ✅ になったら `plan/done/` に移す。各段の実装内容は `prs/` に 1 ファイル。
監査側 ([frontend-style-management-2026-09-17.md](../../research/done/frontend-style-management-2026-09-17.md))
は A 群 (段 1〜5) が入った時点で本文を残件だけに縮め、
B 群まで終わったら `research/done/` に移す。
