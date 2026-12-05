# プレビューの新しい依存を入れた (R3 の束 D1、2026-12-05)

plan `preview-format-candidates-r3-2026-12-05.md` の D1 (親の残りの表の R1 の第 1 段)。ビューアはまだ無い (次の D2)。

## 入れたもの (版は固定)

lottie-web 5.13.0・@rive-app/canvas 2.57.1・svgaplayerweb 2.3.2・@coderline/alphatab 1.9.0・@duckdb/duckdb-wasm 1.32.0 (npm の latest は dev 版なので安定版)・
apache-arrow 17.0.0 (duckdb-wasm に合わせた)・mdb-reader 3.2.2・jsroot 7.12.0・pmtiles 4.5.0・@mapbox/vector-tile 3.0.0・pbf 5.2.1・geotiff 3.0.5・web-ifc 0.0.81・
rhino3dm 8.35.0・vega 6.4.0・vega-lite 6.5.0・vega-interpreter 2.3.2・@myriaddreamin/typst.ts 0.7.0 (+ typst-ts-web-compiler・typst-ts-renderer)・hwp.js 0.0.3・
satellite.js 7.2.0・fzstd 0.1.1・laz-perf 0.0.7・sql.js 1.17.0 (+ @types/sql.js)・h5wasm 0.10.3・@terrastruct/d2 0.3.0。

- ライセンス: 全部の LICENSE を読んだ。依存の木 (200 包み) に GPL/LGPL/AGPL は無い。h5wasm は NIST/HDF5 の BSD 型の独自の文面で、許すものと判断した。
  LICENSE を同梱しない包み (Rive・rhino3dm・laz-perf・Typst の WASM) は、上流のライセンスを `public/libs/<名前>/` に置いた。
- jsroot は Node だけで使う重い依存 (jsdom・canvas・resvg ほか 8 つ) を必須に宣言していて、脆弱な `source-map-js` を本番の木に引き込んだ。
  ルートの `pnpm.overrides` で外した (既存の `opensheetmusicdisplay>gl` と同じ形)。
- `public/libs/` に置いた付きもの (それぞれ README に node_modules の中の元を書いた): rive・alphatab (alphaTab の入口・Bravura・SoundFont)・web-ifc・rhino3dm・laz-perf・sql.js。
- **DuckDB (34MB) と Typst (37MB、うちフォント 8.4MB) の付きものは git に入れない** (`.gitignore`)。Release の資産にするかは user-actions の U37。

## もとからあった脆弱性の指摘 (CI の `pnpm audit --prod --audit-level high`)

新しい勧告で、D1 の前から 5 件が落ちていた。親を上げられない (最新が同じ範囲を求める・上げると大きな版の跳び) ので、ルートの `pnpm.overrides` で直した。

- cross-spawn 7.0.6 (`@excalidraw/excalidraw>cross-env` と `webtorrent>...>default-gateway>execa`): `cross-env>cross-spawn` と `execa>cross-spawn` を `^7.1.2`。
- ws 8.22.0 (`bittorrent-tracker`・`@thaunknown/simple-websocket`): 既存の上書きを `^8.21.0` から `^8.23.0` へ。

どちらも同じ大きな版の中。`pnpm audit` は 0 件 (既存の除外 `ip` の 1 件だけ)。

## 本番の CSP の下で

本番の方針 (`script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:`) で、包みごとに一時の台本を Chrome で流した。外への要求はどれも出ない。

- 避け方が要るもの: lottie は `lottie_light` の入口 (全部入りは eval)・vega は `vega-interpreter` (CSV は自前で読む)・apache-arrow は `tableFromIPC` だけ・Rive は WASM の URL を `/libs/rive/` に。
- **rhino3dm と Typst は `new Function` を避けられない**。STEP の worker と同じ形 (専用の worker の応答にだけ `'unsafe-eval'`) で動くことを確かめた。D2 でその形にする。

## 確かめたこと

- tsc 0。`pnpm audit` 0。`src` の vitest は、取り込み前の並走の束のファイルによる落ちだけ (依存の番人 `typePackages`・`devPrebundle` は通る)。
- 包みに触れる既存の試験 (excalidraw・torrent・externalServices) が通る。
