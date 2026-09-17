# ライトテーマの仕上げ (2026-09-17)

無認証モードで dev の実画面が headless Chrome から見えるようになったので、light を実測して直した。
調査 [research/done/light-theme-appearance-2026-09-17.md](../research/done/light-theme-appearance-2026-09-17.md) /
方針 [plan/done/light-theme-refinement-2026-09-17.md](../plan/done/light-theme-refinement-2026-09-17.md)。

## 何を変えたか

**light の面の持ち上げ方を「白を足す」から「不透明な面 + 影」に替えた。** dark の地は `#05060a`
なので白を重ねれば何段でも効くが、light の地は `#f6f7fb` で、2 段目から飽和していた。

| | 変更前 | 変更後 |
| --- | --- | --- |
| `--bg-color` (light) | `#f6f7fb` | `#eef1f7` |
| `--bg-inset` (light) | `#eceef4` | `#e4e8f2` |
| `--surface-color` (light) | `rgba(255,255,255,0.72)` | `#ffffff` |
| `--shadow-card` | (無し) | dark `none` / light 2 層の弱い影。`.glass` が読む |
| `--nav-active` | (無し) | dark `rgba(255,255,255,0.03)` / light `rgba(79,70,229,0.12)` |
| `--danger` (light) | `#dc2626` | `#b91c1c` |
| `--warning` (light) | `#b45309` | `#9a4a06` |
| `--success` (light) | `#047857` | `#046b4e` |
| `--bar-sunken` (dark) | `rgba(0,0,0,0.28)` | `rgba(255,255,255,0.04)` |
| `--perf-1`〜`--perf-4` | (ベンチマーク側の literal 4 色) | 両テーマのトークン |

クラスとコンポーネント:

- **`.ui-nav-item` / `.ui-nav-item.is-active` を語彙に追加**。`Sidebar.tsx` が 20 宣言の
  インラインを 2 回書いていたものを置き換え。現在タブの塗りが `--surface-color` on
  `--surface-color` で、light では**塗りで現在地が分からなかった**
- **ログ行**: 静止塗り (`--surface-color`) と、同値で死んでいた `whileHover` を落とし、
  `.ui-hover-soft` に寄せた。`gridTemplateColumns` はヘッダと行で同じ文字列だったので
  `LOG_COLUMNS` 定数に。action 列 100px → 136px + チップを `.ui-text-ellipsis` に
  (`UPSERT_DONE` / `PATH_RESOLVE` が隣のパス列に重なっていた)
- **サービス・トポロジー**: `important` なノードがステータスの soft を地に敷いていたのをやめ、
  枠と glow だけで印す。中のチップが同じ soft なので**2 枚重なって** light で 4.10:1 だった。
  隣のベンチマークカードは元からこの作り (面 + 色つき枠)
- **StorageTreemap**: パネル・パンくず・見出し・凡例を**クロームに戻し**、
  canvas (`--media-ground`) とセルだけ固定に残した。クッション陰影は白ハイライトと黒陰を
  塗りに焼き込んでいるので明るい地では立体が反転する。ツールチップはピクセルの上に浮くので
  `--on-media-*` 語彙へ
- **`viewerPalette.ts`** の `PAPER.mat` / `PAPER.inset` を `--bg-color` / `--bg-inset` に追従
  (`viewerPalette.test.ts` が検出した。sandbox iframe には CSS が届かないので JS 側に写しがある)

検査:

- `contrast.test.ts` に **7 組追加** —— `--{danger,warning,success,info}` on 自分の `-soft`
  (チップの形。light の danger / warning / success が AA 未満だった)、`--accent-on-soft` on
  `--accent-soft`、`--text-{muted,primary}` on `--bg-inset` (`--bg-inset` を次に深くする人向け)
- `viewerColors.test.ts` の許可リストから `benchmarkPerformance.ts` を削除

## 実測

`localStorage['rag-theme']` を振って 6 タブ (explorer / photos / chat / dashboard / logs /
settings) を 1600×1000 と 420×860 で撮影し、DOM を走査した。

**面が地から浮くか** (light, explorer):

| | 変更前 | 変更後 |
| --- | --- | --- |
| ページ | (246,247,251) | (238,241,247) |
| カード | (253,253,254) = 比 **1.03** | (255,255,255) = 比 **1.12** + 影 |
| `.glass` の `box-shadow` | `none` | `0 1px 2px …, 0 1px 3px …` |
| プレビューのカード (黒いライトボックスの上) | **(178,178,179)** の灰色 | (246,246,247) |

**面の上の面** (祖先を合成した実効背景の差、0〜765):

| 要素 | 変更前 | 変更後 |
| --- | --- | --- |
| サイドバーの現在タブ | Δ4.2 | 塗りが accent に変わり別物 |
| ログ行 | Δ4.2 | 地は透明 + ホバーが生きた |
| ネストした `.glass` 4 箇所 | Δ1.2〜4.2 | 枠 + 影で段になった |

**文字コントラスト違反** (実 DOM の全テキストノード、AA 基準):

| タブ | light 前 → 後 | dark 前 → 後 |
| --- | --- | --- |
| dashboard | 15 → **4** | 61 → 62 |
| logs | 1 → **0** | 12 → 12 |
| chat | 1 → **0** | 5 → 5 |
| explorer / photos / settings | 0 → 0 | 9 / 7 / 65 (変化なし) |

light に残る 4 件は**トレイマップのセル上のラベル** (2.56:1)。地がファイルの占有率で決まる
8 色のどれかなので 1 つの前景色では成立しない —— `remaining.md` に移した。
dark の +1 はトレイマップのパンくずが `--text-muted` on `--bg-inset` (4.30) になったもので、
dark に元からある 50 件超の同種 (`--text-muted` が dark の面の上で 3.58〜3.84) と同じ性質。
これも `remaining.md` に記録した。

**ホバー**: explorer 13 要素中 3 件が無反応 → いずれも「選択中のセグメント」「装飾アイコン」で
反応しないのが正しいもの。logs は 22 要素中 21 件が反応 (変更前は 0 件)。

> ヘッドレス Chrome は既定で `hover: none` を報告する。
> `--blink-settings=primaryHoverType=2,availableHoverTypes=2` が無いと
> `@media (hover: hover)` のブロックが丸ごと見えず、「全部のホバーが死んでいる」になる。

**dark が変わっていないこと**: 6 タブのスクリーンショットを変更前と ImageMagick で突き合わせ、
explorer / settings / photos / chat は**バイト同一**。dashboard の差分は 259×20 px の
稼働時間表示 (ライブデータ)。logs は意図的な 1 箇所 (行の静止塗りを落とした)。

`pnpm test` 452 / 452 passed、`tsc --noEmit` clean、`eslint` は既存の `any` warning のみ。

## 直していないもの

- **トレイマップのセル上のラベル 2.56:1** —— 上記。`remaining.md` へ
- **dark の `--text-muted` (#64748b) が面の上で 3.58〜3.84** —— 既存。直すと dark の
  見え方が全面的に変わるので、light の依頼とは別件。`remaining.md` へ

> **後日**: この 2 件は同日の続きで処理した →
> [contrast-remainder-2026-09-17.md](contrast-remainder-2026-09-17.md)。
> そこでトレイマップの 2.56:1 は**実態より甘い数字だった**ことが分かっている
> (10 色中 8 色が 2.16〜3.75 で、原因はこの記録が使った監査スクリプトが
> `background-image` のグラデーションを見られないこと)。
- **AI 設定セクションの緑のカード** —— 「有効」を地で言う設計は意図的で、1 枚なら AA を満たす。
  重なっていたのはトポロジーだけ
- **`--border-color` を濃くする / 地をさらに暗くする** —— 影で足りる。地を深くしすぎると
  カードが「ページに開いた穴」に見える方向に戻る (2026-09-08 に一度踏んだ判断)
