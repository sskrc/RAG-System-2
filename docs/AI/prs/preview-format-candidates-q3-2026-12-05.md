# 生命・化学の形式のプレビュー (R3 の束 Q3、2026-12-05)

plan `preview-format-candidates-r3-2026-12-05.md` の Q3。行の見立ては research `preview-format-candidates-r3-triage-2026-12-05.md`。

## 足したもの

| ビューア | 拡張子 | 見せ方 |
| --- | --- | --- |
| `read-alignment` (新) | sam・bam・bai | 先頭 3000 本のリードの表・参照ごとの被覆・フラグと MAPQ の集計・ヘッダ。BAM は既存の BGZF の読み手。BAI は参照ごとのマップ数 |
| `mass-spec` (新) | mzml・mzxml・mgf | MS レベルで絞るスペクトルの一覧・押せる TIC・選んだスペクトル (棒か線) |
| `nmr-raw` (新) | fid・1r・2rr (拡張子なしの名前も) | FID の実部と虚部・FFT。サンプルの型は中身から推し、切り替えられる。ppm の軸は隣の `acqus`/`procs` が要るので出さず、画面にそう書く |
| `plasmid-map` (新) | dna (SnapGene の頭だけ)・xdna | 環状か線状の地図・フィーチャの矢印・プライマー・表・配列 |
| `molecule-sim` (既存の分子のビューア) | dcd・xtc・trr・nc (Amber だけ)・lammpstrj・fchk・wfn・wfx・molden・out (Gaussian/ORCA だけ) | 軌跡はコマの再生 (トポロジーが無いので原子は名前のない点)。量子化学は構造・エネルギー・Mulliken 電荷、molden の振動は変位した構造、最適化の道はコマ |

重なり: `.nc` は NetCDF-3 の頭に `Conventions=AMBER` があるときだけ (ほかは G-code と後の NetCDF の行へ)、`.out` は Gaussian/ORCA のログだけ、
`.dna` は SnapGene の頭だけ。`molecule-sim` の行は `gcode` の前。

## 行わなかったもの

- `.sbd`: 読み手も公開の仕様も見つからなかった。
- 2rr のタイルの並べ替え・ppm の軸 (隣のファイルが要る)・molden の振動のアニメーション・旧 mzML 0.99 のピーク。

## 確かめたこと

- 見本: 本物 (Biopython・htslib・pyteomics・mdtraj・iodata・cclib の試験のファイル)。NMR と molden の振動は自作。xtc の展開は 501 コマが DCD と一致。
- 本番ビルドで `e2e/viewer-smoke.mjs` の 23 行がすべて通った。PNG を目で見た。
- tsc 0・eslint 0・番人。取り込みで `registry.test.ts` の重なりの表に `nc: molecule-sim > gcode` を足し、`fileIconRules` に 5 つの kind の絵を足し、
  複数形の鍵 (`_one`/`_other`) を単数の鍵に直した (ほかに使う例が無く、番人が ja と en の食い違いを咎めた)。
- 見た目の残り: pFA-KanMX4 で重なったフィーチャのラベルが矢印に隠れる。
