# 地図の写真マーカーを正方形に収める (2026-09-19)

調査: [photo-map-marker-overflow-2026-09-19.md](../research/done/photo-map-marker-overflow-2026-09-19.md)

Leaflet 本体の `.leaflet-container .leaflet-marker-pane img { width: auto }` (詳細度 0,2,1)
が `.photo-map-marker > img { width: 100% }` (0,1,1) に勝ち、サムネイルが高さだけ
固定された自然比率の箱になって正方形の枠からはみ出していた。

## 変えたもの

| ファイル | 内容 |
| --- | --- |
| `components/Photos/PhotoMap.tsx` | マーカー画像のセレクタを `.photo-map-container .leaflet-marker-pane .photo-map-marker > img` (0,3,1) に上げ、理由をコメントに残した。宣言の中身は変えていない |

## 判断の理由

**なぜ `!important` にしないのか。** `index.css` は `!important` 0 件を `important.test.ts`
で固定している。コンポーネント内の `<style>` は検査対象外だが、同じ向きで揃える。
詳細度で勝てる相手に `!important` を使う理由がない。

**なぜ `.photo-map-container .photo-map-marker > img` (0,2,1) で止めないのか。** Leaflet と
同点になり、勝敗が「どちらの `<style>` が DOM 上で後か」で決まる。今はコンポーネントの
`<style>` が body 側にあって後勝ちになるが、CSS の読み込み順を変えた瞬間に戻る。
1 段上げて順序に依存しないようにした。

**なぜ `background-image` に置き換えないのか。** `<img>` を捨てれば Leaflet の規則から
逃げられるが、`loading="lazy"` と読み込み失敗時に画像を消すハンドラを失う。
セレクタ 1 行で済むものに構造変更は釣り合わない。

## 検証

調査側と同じ合成ページ (実物の `leaflet.css` + コンポーネントのスタイル文字列 + Leaflet が
生成する DOM 構造、400×300 の SVG 画像) を headless Chrome で計測。

| | 枠 | `<img>` | はみ出し |
| --- | --- | --- | --- |
| 修正前 | 54 × 54 | 66.66 × 50 | あり |
| 修正後 | 54 × 54 | **50 × 50** | なし |

`eslint` 該当ファイル 0 件、`tsc --noEmit -p tsconfig.app.json` 通過。
