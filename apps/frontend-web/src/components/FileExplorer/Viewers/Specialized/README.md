# `Viewers/Specialized/` の並べかた

形式ごとに 1 ファイル 1 ビューアが原則。48 個が直置きなのは分類漏れではなく、
**そのほとんどが単体のコンポーネントで完結しているから**。

## サブディレクトリを切る基準

> **そのビューアが自分専用の非コンポーネントモジュール (パーサ / 描画 /
> シミュレータなど) を持つときだけ、同名のディレクトリを切ってそこに入れる。**

`.tsx` のビューア本体は `Specialized/` 直下に置いたまま、補助モジュールだけを
掘る。つまりディレクトリは「このビューアには読み解くべきロジックが別にある」
という印であって、ジャンル分けではない。

現状これに当てはまるのは次のもので、どれも基準どおり:

| ディレクトリ | 中身 | 使うビューア |
|---|---|---|
| `ic/` | KiCad / EAGLE / GDSII / xschem のパーサと描画・中身の判定 (17 モジュール) | `EcadPreview` `IcLayoutPreview` `XschemPreview` と登録表の `sniff` |
| `vensim/` | WebVensim のエディタ (public/libs/webvensim) との取り決め・Vensim の `.mdl` かどうかの判定 | `VensimPreview` |
| `vcd/` | VCD の解析・値の書式・波形描画 | `VcdPreview` |
| `molecule/` | 分子構造 7 形式のパーサ・結合推定・three.js シーン | `MoleculePreview` |
| `sequence/` | FASTA / FASTQ / GenBank のパーサ・配列演算・統計 | `SequencePreview` |
| `fits/` | FITS の HDU・画像復号・伸張・WCS・表 | `FitsPreview` |
| `nifti/` | NIfTI のヘッダ・gzip 展開・向き・断面描画 | `NiftiPreview` |
| `touchstone/` | Touchstone のパーサ・複素行列・派生量・グラフ | `TouchstonePreview` |
| `pcap/` | pcap / pcapng の索引・プロトコル解析・フィルタ・統計 | `PcapPreview` |
| `edf/` | EDF 系のパーサ・時間窓の復号・フィルタ・描画 | `EdfPreview` |
| `v86/` | ディスクイメージの形式判別 (raw か、VHD / VMDK / VDI / qcow か) | `V86Preview` |
| `abcScore/` | `.abc` が ABC の楽譜かどうかの判定・サーバーに楽譜を描かせるフック | `AbcScoreViewer` と登録表の `sniff` |

複数のビューアが同じディレクトリを共有するのは構わない (`ic/` が 3 つと登録表から
使われているように)。逆に、補助モジュールが 1 つもないビューアに
ディレクトリを作らない。

## やらないこと

- **48 ファイルをジャンルで機械的に再分類しない。** 「3D 系」「文書系」のような
  くくりは人によって割り方が変わるうえ、`Registry.tsx` が拡張子から引くので
  ディレクトリ構造は実行時に何の意味も持たない。動かす利益がない。
- 補助モジュールを持たないビューアのために空のディレクトリを作らない。

## ビューアを足すとき

1. `Specialized/Foo.tsx` を書く
2. パーサなどを分けたくなったら `Specialized/foo/` を切ってそこに置く
   (テストは `foo/__tests__/`)
3. `Viewers/Registry.tsx` に定義を 1 つ足す (`React.lazy` でのコード分割込み)

対応形式の一覧はコードではなく [`docs/frontend-preview.md`](../../../../../../../docs/frontend-preview.md) が持つ。
URL の組み立てとテストの置き場所の規約は `Viewers/Common/` 側を参照。
