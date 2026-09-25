# 専門分野のファイル形式で、プレビューが無いもの (2026-09-25)

依頼: 「より専門的な分野で使われているファイルのビュワーも実装してほしい」。

## 今あるもの

`Viewers/Registry.tsx` の 50 定義 + `TextEditor` 内の分岐 (Unity / osu / dwi / cube / bval など) で、
約 90 形式を開ける (一覧は `docs/frontend-preview.md`)。専門寄りで既にあるのは:

| 分野 | 形式 |
| --- | --- |
| 電子回路 | KiCad / EAGLE / xschem / Gerber / GDSII |
| 機械 | STEP / DXF / G-code / STL 他メッシュ |
| 医用 | DICOM (dwv)、拡散 MRI の `.bval` `.bvec` `.dwi` |
| システム | Vensim `.mdl` |
| 地理 | GPX / KML / GeoJSON / Shapefile / FIT |
| ML | Netron (約 60 パターン) |
| データ | Parquet / SQLite / JSONL / ipynb |

## 無いもの (工学系の学内で実際に出てくるもの)

どれも拡張子に当たる行が `utils/fileExtensions.ts` に無く、今は「プレビュー不可」か、
テキストとして生で開くか、HEX ダンプに落ちる。

| 分野 | 形式 | 拡張子 | 今の挙動 | 中身 |
| --- | --- | --- | --- | --- |
| デジタル回路 | Value Change Dump | `vcd` | 不可 | テキスト。`$scope`/`$var` の宣言 + `#時刻` と値変化の列。iverilog / Verilator / GHDL / ModelSim の標準出力 |
| 化学・構造生物 | PDB / mmCIF / SDF / MOL / MOL2 / PQR / GRO | `pdb` `ent` `cif` `mmcif` `sdf` `mol` `mol2` `pqr` `gro` | 不可 | テキストの原子座標。SDF/MOL/MOL2 は結合表付き、PDB/GRO は結合を距離で推定する |
| 生命情報 | FASTA / FASTQ / GenBank | `fasta` `fa` `fna` `faa` `ffn` `fas` `fastq` `fq` `gb` `gbk` | 不可 | テキスト。配列、品質値 (Phred+33)、アノテーション (`FEATURES`) |
| 天文 | FITS | `fits` `fts` | 不可 | 2880 バイト単位のヘッダカード + ビッグエンディアンの画素 (BITPIX 8/16/32/64/-32/-64、BSCALE/BZERO) |
| 脳画像 | NIfTI-1 / -2 | `nii` `nii.gz` | 不可 (`.nii.gz` は gzip として中身 1 個を見せるだけ) | 348 / 540 バイトのヘッダ + ボクセル。`sform`/`qform` で向き |
| RF・高周波 | Touchstone | `s1p` 〜 `s8p` (`s5p` を除く) と `snp` | 不可 | テキスト。`# GHz S MA R 50` のオプション行 + 周波数ごとの S パラメータ |
| ネットワーク | pcap / pcapng | `pcap` `pcapng` `cap` | 不可 | libpcap / pcapng ブロック。Wireshark / tcpdump の保存形式 |
| 生体信号 | EDF / EDF+ / BDF | `edf` `bdf` | 不可 | 256 バイトの ASCII ヘッダ + 信号ごとヘッダ + 16bit (BDF は 24bit) のデータレコード。EEG / PSG の標準 |

## 拡張子の衝突

`fileExtensions.ts` の既存行と照らした結果:

- `xyz` … `threeD` (点群) が持っている。分子の XYZ も同じ拡張子だが、点群側を変えない。分子ビューアは `xyz` を取らない
- `fit` … Garmin FIT (`geomap`) が持っている。FITS は `fits` `fts` だけ取る
- `hdr` / `img` … Analyze 7.5 (NIfTI の前身) だが、`hdr` は HDR 画像、`img` は仮想ディスクが持っている。取らない
- `nii.gz` … 複合拡張子。`isGzipFile` が `.tar.gz` と同じく除外する必要がある (`extensionOf` は `gz` を返す)
- `pdb` … Microsoft の PDB (デバッグシンボル、バイナリ) と同じ拡張子。内容で判別し、PDB 形式の行
  (`HEADER` `ATOM` `HETATM` …) が無ければバイナリ告知に落とす
- `s5p` … Synthesizer V のプロジェクト (`vocaloid`) が持っている。5 ポートの Touchstone は稀なので取らない
- `gb` … **Game Boy の ROM** と同じ (見落としていた。後から実機確認で判明)。ROM の拡張子は `fileExtensions.ts` の表ではなく
  `fileUtils.ts` の `ROM_SYSTEMS` にあるため、表を見る重複検査に掛からない。レジストリは優先度 1 位なので、
  `.gb` をそのまま配列ビューアに渡すとエミュレータに届かなくなる。中身 (NUL / カートリッジのロゴ) で振り分ける
- `bdf` … Glyph Bitmap Distribution Format (フォントのテキスト、`STARTFONT` で始まる) と同じ。先頭が
  `\xffBIOSEMI` でなければ EDF 系ではないと告げる
- `cif` … mmCIF (`_atom_site.Cartn_x`) と小分子 CIF (`_atom_site_fract_x` + 格子定数) の 2 種がある。どちらも読める
- `mol` / `sdf` / `mol2` / `gro` / `pqr` / `vcd` / `fasta` 系 / `fastq` / `gb` / `gbk` / `s?p` / `pcap*` / `edf` / `fits` / `fts` / `nii` … 既存行に無い

## 依存

すべて自前パーサで書ける規模 (各数百行)。追加が要るのは gzip 展開 (`.nii.gz` / `.fits.gz` は対象外) だけで、
`fflate` は既に依存にある。3D は既存と同じ three.js + OrbitControls。
