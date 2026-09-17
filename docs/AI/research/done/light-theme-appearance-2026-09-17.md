# ライトテーマの見え方の実測 (2026-09-17)

無認証モード (`FS_AUTH_ENABLED = false`) で dev インスタンスが上がったため、**初めて実機の
画面を両テーマで撮って測れた**。これまで本番は authentik SSO の後ろでヘッドレスから入れず、
light の検証は「トークンの値」と「合成ページ」までしかできなかった
([remaining.md](../open/remaining.md) 35)。

調査だけ。直し方は [plan/done/light-theme-refinement-2026-09-17.md](../../plan/done/light-theme-refinement-2026-09-17.md)。

## 測り方

`http://100.89.33.65:28080` に headless Chrome + CDP で接続し、`localStorage['rag-theme']` を
light / dark に振って 6 タブ (explorer / photos / chat / dashboard / logs / settings) を
1600×1000 と 420×860 で撮影。あわせて DOM を走査して

- **実効背景色** — 祖先をたどって不透明になるまで alpha 合成した値
- **文字コントラスト** — 全テキストノードの前景 / 実効背景の比
- **ホバー差分** — `Input.dispatchMouseEvent` で実際にポインタを載せ、前後の computed を比較

を出した。

> ヘッドレスは既定で `hover: none` を報告するので、`--blink-settings=primaryHoverType=2,
> availableHoverTypes=2` を付けないと `@media (hover: hover)` のブロックが**丸ごと無い**ことに
> なり、「全部のホバーが死んでいる」という偽陽性が出る (index.css の当該コメントのとおり)。

## 全体像

**light は「dark の各トークンに 2 つ目の値を入れる」やり方で作られていて、値は揃っているが
トークン同士の"関係"が dark のまま残っている。** dark の持ち上げは「白を足す」で、地が
`#05060a` なので何段でも効く。light も同じ「白を足す」で書かれているが、地が既に `#f6f7fb`
なので **2 段目から飽和する**。これが以下 F1・F2 の共通の原因で、見た目としては
「全部が 246〜255 の間にいて、目のかかりどころが無い」になっている。

## F1. 面が地から浮いていない / 面の上の面が同じ色になる

`.glass` (アプリの汎用カード、この画面で 7 面・全体で 163 箇所) は

```
background: var(--surface-color);   /* light: rgba(255,255,255,0.72) */
border: 1px solid var(--border-color);
border-radius: var(--radius-4);
/* box-shadow は無い */
```

実測 (explorer, light):

| | 実測値 | ページとの比 |
| --- | --- | --- |
| ページ `--bg-color` | `#f6f7fb` (246,247,251) | — |
| サイドバーのカード | (253,253,254) | **1.03** |
| 一覧のヘッダ帯 `--bar-sunken` | (237,238,243) | 1.04 |

`getComputedStyle(.glass).boxShadow` は **`none`**。つまり light のカードは
「地より 1% 明るい面 + 12% の黒のヘアライン」だけで成立していて、影が 1 つも無い。

**面の上に面を置くと同じ色になる。** 祖先を合成した実効背景の差 (0〜765 の和) を測ると:

| 画面 | 要素 | Δ |
| --- | --- | --- |
| 全タブ | サイドバーの**現在タブ** (`--surface-color` on `.glass` サイドバー) | **4.2** |
| logs | `.ui-list-row` (`--surface-color` on `.glass` パネル) | **4.2** |
| dashboard | ストレージプールの内側カード (`.glass` on `.glass`) | **4.2** |
| dashboard | その中の計測値ボックス | **1.2** |
| settings | マウント設定のネストカード | **4.2** |

Δ4.2 は 765 分の 4.2、**0.55%** の差。同じ入れ子を dark で測ると白 3% が重なって普通に段になる
(dark 側で同じ検査に引っかかるのは後述 F7 の 1 件だけ)。
サイドバーの現在タブは、`--surface-color` の面の上に `--surface-color` を塗っているので、
light では**アイコンの色・文字の太さ・右端の 4px の点だけ**が現在地を示している。

## F2. 半透明の面が暗い背景の上に来ると灰色になる

プレビューのカードも `.glass` で、その下は `--viewer-backdrop: rgba(0,0,0,0.85)` のライトボックス。
0.72 の白が 15% の黒地の上に乗るので、**light のプレビューカードは (178,178,179) の中間グレー**に
なる。DOM の実測:

```
full-preview-header   bg=rgba(15, 23, 42, 0.04)
glass full-preview-card   bg=rgba(255, 255, 255, 0.72)  backdrop-filter: blur(16px)
full-preview-overlay  bg=rgba(0, 0, 0, 0.85)
```

dark ではライトボックスも面も暗いので問題が出ない。light だけ、白いはずのカードが灰色の板になる。

## F3. ステータス色が自分の soft タイントの上で AA に届かない (light のみ)

トークン単体での比 (面 = 白として計算):

| role | light: 色 on 自分の soft | dark: 同じ組 |
| --- | --- | --- |
| danger | **4.14** | 5.87 |
| warning | **4.38** | 8.94 |
| success | 4.76 | 7.97 |
| info | 5.74 | 6.25 |

さらに**実アプリでは soft が 2 枚重なる場所がある**。ダッシュボードのサービス・トポロジーは
カードの地が `--success-soft`、その中の「正常稼働中」チップも `--success-soft` で、
実測 **4.10**。AI チャットの「会話をクリア」は **3.88**。ダッシュボードの「エラー」**4.12**、
「最速」**4.36**。

`contrast.test.ts` の `PAIRS` にこの組が無い (solid 塗りの上の白文字は入っている)。

## F4. ベンチマークの性能ランプがテーマに追従しない

`src/components/Dashboard/benchmarkPerformance.ts`:

```ts
export const BENCHMARK_PERFORMANCE_COLORS = ['#f87171', '#f59e0b', '#84cc16', '#22c55e'] as const;
```

4 段階の性能ランプ。light の白い帯の上で lime-500 / green-500 が光る。
`literalColors` の検査 (段 5 で `src/` 全体に広げたもの) を通っているのは、
この 4 色が**許可リストに載っている**ため。

## F5. ログ表: action 列の溢れと、死んでいる行ホバー

`LogViewer.tsx` の grid は `120px 80px 110px 100px 1fr 100px`。action 列は **100px 固定**で、
`UPSERT_DONE` / `PATH_RESOLVE` のチップが**隣のパス列に重なる** (実機で
`UPSERT_DONEMJ-352W-C.pdf` と読める)。

同じ行に:

```tsx
style={{ ..., background: 'var(--surface-color)' }}
whileHover={{ background: 'var(--surface-color)' }}
```

静止色とホバー色が同値。`.ui-list-row` は CSS に `:hover` を持たず、グローバルの
`button:hover` フォールバックも `<div>` には効かないので、**ログ行のホバーは存在しない**。
`styleConventions.test.ts` の不変条件 1 は「クラスが `:hover` で変えるプロパティを
インラインで書いていない」なので、クラス側に `:hover` が**無い**この形は素通りする。

## F6. StorageTreemap がパネルごと dark 固定

light のダッシュボードの最下段に、幅いっぱいの黒い板 (`rgba(10,10,15,0.95)` +
中の canvas は `#000`) が出る。

セルが暗い地を要求するのは正しい — これはクッション陰影 (SequoiaView 方式) で、
`rgba(255,255,255,0.4)` のハイライトと `rgba(0,0,0,0.6)` の陰で立体を作っているため、
明るい地に置くと陰影が反転する。**固定すべきはセルと canvas だけ**で、
パネルの枠・見出し・パンくず・凡例まで一緒に固定されている。
既に語彙がある話で、`--media-ground` + `--on-media-*` (ユーザーのピクセルの上) と
クローム (テーマ追従) の分け方そのもの — `viewers.css` 冒頭の 3 分類。

この中の 12px ラベル `rgba(255,255,255,0.4)` は **3.83:1**、セル上のファイル名
`#fff` on `#94a3b8` は **2.56:1**。

## F7. dark 側の対応物 — 沈められない `--bar-sunken`

light の逆で、dark は**下に沈む方向が無い**。`--bar-sunken: rgba(0,0,0,0.28)` はページが
`#05060a` なので、explorer のファイル一覧ヘッダ帯は Δ**5.9** — 実質見えない。
light では同じ帯が (237,238,243) ではっきり出る。左右で非対称なのはこの 1 箇所だけ。

## 問題が無かったところ

測った上で**直すものが無い**と確認したもの:

- **文字コントラスト**: settings / explorer / photos は light で違反 0。dashboard の違反 15 件は
  上の F3 と F6 で全部。
- **ホバー**: explorer の 13 個の対話要素のうち反応しないのは 3 つで、いずれも
  「現在選択中のセグメント」「装飾のアイコン」= 反応しないのが正しいもの。
- **セグメント選択**: light は白のピル + `0 1px 2px rgba(15,23,42,0.08)` の影、地が
  `--bg-inset` (#eceef4)。ここだけは既に「影で持ち上げる」になっていて、正しく見える。
- **入力欄・トグル**: light で `rgba(15,23,42,0.06)` 塗り + 12% の枠、オフのトグルは
  `rgba(15,23,42,0.1)`。白いカードの上で成立している。
- **テーマ切替そのもの**: `data-theme` の刻印、初回描画前スクリプト、system の追従は実機で正しい。

## 関連

- 実装済みの構造側の整理は [plan/done/frontend-design-system-2026-09-17.md](../../plan/done/frontend-design-system-2026-09-17.md)
  (形 = コンポーネントの同一性)。今回は**色と段**の側で、そこと重ならない。
- [remaining.md](../open/remaining.md) 35 「実機 (モバイル幅) の確認が未了」は、無認証モードで
  撮れるようになったので解消した (light の実描画とモバイル幅の項)。
