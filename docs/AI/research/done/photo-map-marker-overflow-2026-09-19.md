# 地図の写真マーカーでサムネイルが正方形の枠からはみ出す (2026-09-19)

修正: [photo-map-marker-square-2026-09-19.md](../../prs/photo-map-marker-square-2026-09-19.md)

## 症状

写真タブの地図 (`PhotoMap.tsx`) のマーカーは 54px 角・2px 白枠の正方形で、中の
`<img>` は `object-fit: cover` で正方形に切り抜かれるはずだった。実際には横長の
サムネイルが元の縦横比のまま描かれ、右に (あるいは縦長なら下に) 枠を突き抜ける。

## 原因

Leaflet 1.9.4 の `leaflet.css` (52〜60 行) が、マーカー層の `<img>` 全部に次を当てている。

```css
.leaflet-container .leaflet-marker-pane img,
... {
  max-width: none !important;
  max-height: none !important;
  width: auto;
  padding: 0;
}
```

詳細度は (0,2,1)。`PhotoMap.tsx` 側のマーカー画像の規則は

```css
.photo-map-marker > img { width: 100%; height: 100%; object-fit: cover; ... }
```

で (0,1,1)。**`width` だけ Leaflet 側に負け、`height` は Leaflet が触らないので効く**。
結果として高さ 50px (54 − 枠 2×2) に固定された上で幅が自然比率になり、4:3 なら
66.7px の箱になる。`object-fit: cover` は箱の中で画像を切り抜く指定なので、箱自体が
枠より広い以上は何もできない。

`L.divIcon` の `iconSize` はラッパー `div.leaflet-marker-icon` に効くだけで、中身の
`<img>` の寸法には関与しない。

## 経緯

`git log -S` で追うと、この規則は最初にマーカーを書いた `5262e5f` からこの形。回帰では
なく、当初から Leaflet の規則に負けていた。

## 他の地図への波及

Leaflet のマーカー層に `<img>` を載せているのは `PhotoMap.tsx` だけ。
`MapAreaPicker.tsx` は画像マーカーを持たず、`GeoMapPreview.tsx` は Leaflet を使わない
独自描画でタイル `<img>` に inline の `width`/`height` を与えているため無関係。

## 計測

`leaflet.css` とコンポーネントのスタイル文字列をそのまま合成ページに載せ、Leaflet が
生成する DOM (`.leaflet-container > .leaflet-marker-pane > .leaflet-marker-icon >
.photo-map-marker > img`) を再現して headless Chrome で `getBoundingClientRect` を取った。
画像は 400×300 の SVG。

| | 枠 (`.photo-map-marker`) | `<img>` | はみ出し |
| --- | --- | --- | --- |
| 修正前 (HEAD) | 54 × 54 | **66.66 × 50** | あり |
