# 未対応形式のプレビューを足した (2026-12-05)

方針は plan の `preview-format-candidates-2026-12-05.md` (done)、残りは `preview-format-candidates-remaining-2026-12-05.md`。
元の一覧 `preview-format-candidates.md` の実現性「高」の行を、依存を足さずに 21 束 (約 400 拡張子) 実装した。

## 進め方

- 1 束を 1 つのサブエージェント (Sonnet) が実装した。各エージェントは自分の新しいファイルだけを書き、共有のファイルへの変更
  (kind・`isXxxFile`・Registry の行・i18n・palette の許可・docs の行) は manifest に書いた。取り込みは別のエージェント (Sonnet) が
  1 つずつ合わせ、取りまとめ役が差分と試験を見てコミットした。
- 試験のファイルは足していない (利用者の指示)。確かめたのは型 (tsc)・lint・既存の番人 (registry・viewerColors・cssModules・
  styleConventions・unusedExports・clickables ほか)・パーサを見本で 1 回流すこと。見本の出どころ (本物・自作・なし) は done の plan の表にある。
- 画面はブラウザで開いていない。dev での目の確認は user-actions の U33。

## 変えたもの

- **Registry の行と kind**: 21 束で新しいビューア約 70、新しい kind 約 90。既存のビューアに読み手を足したもの: EDF (BrainVision・GDF・XDF・WFDB・ISHNE)・
  NIfTI (NRRD・MetaImage)・地図 (IGC・TCX・NMEA・AIS・WKT・CityJSON・SIMA・FlatGeobuf・衛星軌道・RINEX)・3D (MQO・X・MD2〜MS3D・OFF・Gmsh・VTK XML・GIFTI・AMF)・
  分子 (VASP・XSF・QE)・STEP (IGES・BREP・FCStd)。
- **拡張子の共有は中身で分ける (`sniff`)**: `bw ase pal cube spc las gml gdf xdf atr asc raw sdf tap info gbs dts trc hex smi sub mdl amf` ほか。
  sniff が「違う」と答えると今までの経路 (画像・動画・音声・テキスト・16 進) に落ちる (`planPreviewBody`)。共有の一覧は `registry.test.ts` のスナップショットに固定した。
- 取らなかった拡張子 (テキスト・ROM・他の形式が持つもの) は plan の「拡張子の衝突の扱い」。`pyc` は `binary` から開発の成果物の kind へ移した。
  `.p8.png` は画像の kind にも入れ、プレビューの本体だけを PICO-8 で開く (サムネイルは画像のまま)。
- 秘密に見えるもの (秘密鍵・VPN の鍵・tfstate の sensitive・KeePass/1Password の中身) は画面に出さない。PKCS#12 はブラウザ内で復号し、パスワードは保存しない
  (`crypto.subtle` が要るので平文 HTTP の dev では復号できない)。
- 文書のマークアップは HTML を作らず型付きの木から React の要素にし、リンクは http・https・mailto・`#` だけ。
- 取り込みで直した前からの試験: `fileIconRules` (新しい拡張子のアイコン 20 行)・`fileExtensions` (`gbs`・`spc` の共有)・`elementSize` (`useElementSize` に寄せた)。

## 追い: 別の形式でも使われる拡張子を中身で分けた

拡張子だけで取っていた行のうち、ほかの形式でもよく使われるものに sniff を足した (共通の判定は `headSniff.ts`)。
sniff が「違う」と答えると、今までの経路 (テキスト・16 進・画像) に落ちる。

- この日の行: `.mm` (FreeMind の `<map`)・`.ioc` (OpenIOC)・`.kdb` (KeePass 1 の署名)・`.exp`/`.xxx` (バイナリで COFF・ar でない)・
  `.dbc` (CAN の `VERSION`/`NS_`/`BU_`/`BO_`)・`.chr` (BGI のフォントでない)・`.tlog` (MAVLink の印)・`.pic`/`.pi`/`.ff`/`.rgb`/`.rgba` (各形式の署名)。
- 前からの行: `.mod` (バイナリだけ)・`.nc` (NetCDF/HDF5 でない)・`.cda` (RIFF CDDA でない)・`.vox` (`VOX `)・`.cap` (pcap の印)・
  `.pdb` (NUL を含まず MSVC でない)・`.mml` (`<` で始まらない)・`.ctb` (PIAFILEVERSION でない)・`.trk` (`TRACK` で 1000 バイト以上)。
- 残したもの (`.key` の Keynote と PEM・FPGA・刺繍・DAW の弱い署名) は remaining の R9。

## コミット

e0ba9fb8・bc86f321・a18d04a0・ebda675f・9c55e83f・b067e749・faa3accc・2dab077d と、この文書の入ったコミット。
