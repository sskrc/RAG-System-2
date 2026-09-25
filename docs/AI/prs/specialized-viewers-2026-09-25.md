# 専門分野のビューアを 8 つ足した (2026-09-25)

方針: `specialized-viewers-2026-09-25.md` / 調査: `specialized-format-gaps-2026-09-25.md`

## 変えたもの

| 形式 | ビューア | 補助モジュール | テスト |
| --- | --- | --- | --- |
| VCD | `VcdPreview` | `vcd/` (パーサ・書式・描画・色) | 25 |
| PDB / mmCIF / 小分子 CIF / SDF / MOL / MOL2 / PQR / GRO | `MoleculePreview` | `molecule/` (形式別パーサ・結合推定・組成式・three.js シーン・色) | 28 |
| FASTA / FASTQ / GenBank | `SequencePreview` | `sequence/` (パーサ・INSDC 位置・相補鎖 / 翻訳 / 検索・統計・行分割・色) | 41 |
| FITS | `FitsPreview` | `fits/` (HDU・画像復号・zscale と伸張・TAN WCS・表・色) | 32 |
| NIfTI-1 / -2 | `NiftiPreview` | `nifti/` (ヘッダ・gzip ストリーム展開・向き・断面・色) | 38 |
| Touchstone v1 / v2 | `TouchstonePreview` | `touchstone/` (パーサ・複素行列・派生量・グラフ / スミスチャート・色) | 25 |
| pcap / pcapng | `PcapPreview` | `pcap/` (索引・層ごとの解析・アプリ層・フィルタ・統計・色) | 53 |
| EDF / EDF+ / BDF | `EdfPreview` | `edf/` (パーサ・時間窓復号・IIR フィルタ・描画・色) | 25 |

共有部分:

- `utils/fileExtensions.ts` に 8 行 (`vcd` `molecule` `bioSequence` `fits` `nifti` `touchstone` `pcap` `edf`)、
  `utils/fileUtils.ts` に述語 8 つ。`.nii.gz` は `isNiftiFile` が拾い、`isGzipFile` は `.tar.gz` と同様に手放す
- `Registry.tsx` に 8 定義。`nifti` は `gz` も宣言し、`registry.test.ts` の重複スナップショットに `gz: nifti > gzip` を足した
- `viewerColors.test.ts` の許可リストに各 `palette.ts` (描画データの色だけを 1 ファイルに集めた)
- 文言は `preview.<id>.*` を ja / en に (合計約 560 キー)
- `docs/frontend-preview.md` に「科学・工学の専門形式」節、`Specialized/README.md` にディレクトリ 8 行

## 拡張子の判断

- 取らなかったもの: `xyz` (点群)、`fit` (Garmin FIT)、`hdr` / `img` (HDR 画像 / 仮想ディスク)、
  `s5p` (Synthesizer V — 当初は Touchstone に入れていて `registry.test.ts` の重複検査で気づいた)、`ts` (TypeScript)
- 内容で振り分けるもの: `.pdb` が Microsoft のデバッグシンボルなら、`.bdf` がフォントなら、
  `.cap` が pcap でなければ、それぞれその旨を出す。他のビューアも形式の署名を見て「この形式ではない」を告げる

## 検証

- vitest 全体 55 ファイル / 857 件が通る。`tsc -p tsconfig.app.json` 0 件、新規ファイルの eslint 0 件
- `vite build` が通り、8 ビューアはそれぞれ別の lazy チャンク (合計 360 KB)
- 各ビューアはヘッドレス Chrome で dark / light / 390px 幅を撮って確認した。実データ (いずれもスクラッチのみ、コミットしていない):
  wavedrom の `jtag.vcd` と Verilator の 14 MB ダンプ、RCSB 1CRN / 1AON / 2K6D と PubChem の SDF と COD の NaCl、
  NCBI の pUC19 / phiX174 / 大腸菌 K-12 (11.7 MB)、astropy の HorseHead と NASA の WFPC2 キューブ、
  niivue の MNI152 / T1 / 4D pcasl、scikit-rf の Touchstone 19 ファイル、Wireshark のテストキャプチャ、PhysioNet Sleep-EDF
- 実機 (rag-system-dev) の画面ではまだ開いていない

## 既知の制限

- どれもファイル全体を 1 回取得する (Range 読みはしない)。大きいものは件数・サイズの上限で切り、切ったことを表示する
- 分子: mmCIF の `_struct_conn` は読まず結合は距離推定、PDB の altloc は最初の 1 つ、小分子 CIF で格子境界をまたぐ分子は補完しない
- FITS: fpack 圧縮画像と random groups はヘッダのみ。WCS は TAN のみで SIP は無視
- NIfTI: 斜め撮像は再標本化せず近い標準向きで表示 (座標は正確)。`.hdr` / `.img` の対は非対応
- Touchstone: H / G パラメータは S に変換しない
- pcap: TCP ストリームの再組み立てはしない
- EDF: フィルタは前向きのみで、わずかに位相がずれる
- 配列: 解析はメインスレッド (100 MB で約 0.7 秒)
