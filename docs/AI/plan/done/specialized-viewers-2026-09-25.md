# 専門分野のビューアを 8 つ足す (2026-09-25)

元の調査: `specialized-format-gaps-2026-09-25.md`

## 方針

- 1 形式群 = 1 ビューア。`Viewers/Specialized/Foo.tsx` + 自前パーサを `Specialized/foo/` に置く
  (Specialized/README.md の基準どおり)。パーサは純関数にして `foo/__tests__/` で vitest
- 取得は `useFileUrls` / `buildContentUrl` 経由 (生 URL 禁止)。バックエンドは触らない
- 見た目は `.vw-*` 語彙。描画データ (元素色・塩基色・カラーマップ・波形の色) だけ生の色を持ち、
  そのファイルを `viewerColors.test.ts` の許可リストに理由付きで載せる
- 拡張子は `utils/fileExtensions.ts` に行を足し、`fileUtils.ts` に `isXxxFile`、`Registry.tsx` に定義
- 衝突する拡張子 (`pdb` `bdf`) は内容を見て、違えばその旨を告げる。`xyz` `fit` `hdr` `img` は取らない
- `.nii.gz` は `isGzipFile` から除外する (`.tar.gz` と同じ扱い)
- 文言は `preview.<id>.*` を ja / en 両方に

## 進捗

| # | 形式 | ビューア | 状態 |
| --- | --- | --- | --- |
| 1 | VCD | `VcdPreview` — 信号ツリー + 波形 (時間軸のズーム・カーソル値) | ✅ |
| 2 | PDB / mmCIF / SDF / MOL / MOL2 / PQR / GRO | `MoleculePreview` — three.js 球棒 / 空間充填 / 線、鎖・残基の一覧 | ✅ |
| 3 | FASTA / FASTQ / GenBank | `SequencePreview` — レコード一覧・統計 (長さ / GC / N50)・塩基着色・品質グラフ・特徴 | ✅ |
| 4 | FITS | `FitsPreview` — 画像 (伸張 linear/log/sqrt/asinh、パーセンタイル切り) + HDU ヘッダ表 | ✅ |
| 5 | NIfTI | `NiftiPreview` — 3 断面 + スライダー + 窓調整 + ヘッダ | ✅ |
| 6 | Touchstone | `TouchstonePreview` — |S| dB / 位相グラフ + スミスチャート + 表 | ✅ |
| 7 | pcap / pcapng | `PcapPreview` — パケット一覧 (Ethernet/IP/TCP/UDP/ICMP/ARP/DNS)・詳細・HEX・プロトコル統計 | ✅ |
| 8 | EDF / EDF+ / BDF | `EdfPreview` — 多チャネル波形 (時間窓スクロール・振幅倍率) + 注釈 | ✅ |
| 9 | 配線・文書 | Registry / fileExtensions / 許可リスト / i18n / `docs/frontend-preview.md` | ✅ |
