# 図・UML・DB・データ、開発・フォレンジック、ゲームのプレビューと、省いた変種の一部 (R3 の束 Q12〜Q14・V1a・V2b、2026-12-07)

plan `preview-format-candidates-r3-2026-12-05.md` の Q12〜Q14 と、V (束の中で省いた変種) のうち V1a・V2b。行の見立ては research `preview-format-candidates-r3-triage-2026-12-05.md`。
12-05 に書き終え、利用者の指示で一時停止したあと (plan の「中断時の状態」)、12-07 に 1 回の取り込みで合わせた。V2b のうち Olympus の `.oif` は顕微鏡の束 (D2c・V3a) と同じファイルを触るので、次の取り込みに回した。

## Q12 図・UML・DB・データ (`data-model`)

- tldraw の `.tldr` (現行の形と v1 の `document.pages`)・UML の `.xmi` `.uml` `.mdj` (Graphviz のクラス図とモデルの木)・LMDB (`.lmdb`、`data.mdb`)・R の `.rdata` `.rds` `.rda`
  (gzip・bzip2・xz・無圧縮、XDR/native/ASCII)・MATLAB の `.mat` (Level 4・5)・Power BI の `.pbix` `.pbit` (頁と視覚エフェクトの配置・データモデルの表)・Qlik の `.qvd`。
- bzip2 と xz (LZMA2、チャンクをまたぐ状態つき) の復号器は `dataModel/` に自前で書いた。bzip2 は V1a の NRRD も使う。
- 重なり: `.mdb` は Access と共有なので、LMDB の印を見る sniff (`DATA_MODEL_SHARED_EXTENSIONS`) にし、拡張子で取るのは `data.mdb` の名前だけ。MAT v7.3 (HDF5) は次の取り込みの HDF5 のビューアが取る。
- 行わなかった: Power BI の `DataModel` (XPress9)・XMI の中の図の配置 (Graphviz で並べ直す)・LMDB の重複ソートの値。

## Q13 開発・フォレンジック (`devForensic`・`perfetto`)

- 新しいビューア 2 つ:
  - `devForensic`: ミニダンプ (`.dmp` `.mdmp`)・ELF の core・MSVC の PDB (MSF 7.00 の頭)・リンカの map・`.class` `.dex` `.odex` `.vdex`・JFR の要約・systemd の journal・
    Apple System Log・Prefetch (MAM 圧縮も)・レジストリ (hive・`NTUSER.DAT`・`UsrClass.dat`・`.reg`)・NTFS の `$MFT` と USN・EnCase の `.E01` の頭。
  - `perfetto`: Perfetto のトレースのタイムライン (トラック・スライス・カウンタ)。
- 既存のプロファイルのビューアに `.folded`・`.speedscope.json`・`perf.data` と JFR のフレームグラフ (V2b)。アーカイブの一覧の上に APK・AAB・IPA のアイコン・名前・版・権限。
- JFR: kind は `profile` にだけ置く。実行の標本が無い JFR (`jfrNoStacks`) と大きすぎる JFR は、空のフレームグラフでなく、プロファイルのビューアの中でフォレンジックの要約に切り替える。
- `perf.data` は拡張子でなくファイル名なので `FILE_NAME_KINDS` に置き、プロファイルの行に `fileNames` を付けた。
- 重なり (sniff で共有): `.dmp` (FM 音源の DefleMask のパッチと)・`.pdb` (分子・PalmDoc と)。
- 見本: journal は systemd の上流の試験用のもの (`test/test-journals/no-rtc/user-1000.journal.zst` を展開)。12-05 に使ったこの機械のログの写しは消し、見本にも smoke にも使っていない。
- 確かめていないもの: odex/vdex・MSVC と LLD の map・Perfetto と perf.data は自作の見本だけ。

## Q14 ゲーム (`game-data`)

- Unreal の uasset/umap (サムネイル・エクスポートとインポート)・uproject/uplugin・Unity の unitypackage (preview.png)・UnityFS と serialized の頭・RPG ツクール
  (MV の rpgmvp の復号、VX/XP の Ruby Marshal の木、2000/2003 のデータベースとマップ)・ノベルゲームのアーカイブ (xp3・rpa・nsa・sar の一覧) とスクリプト (ks・tjs・rpy)・
  ゲーム機の ROM の頭 (DS と 3DS のアイコン、NSP/XCI の一覧ほか。EmulatorJS のコアがあるものは今までどおりエミュレータ)・メモリーカードとセーブ・XTrackCAD の配線図。
- 重なり (sniff で共有): `.3ds` (3D)・`.sav` (SPSS の表)・`.xtc` (GROMACS の軌跡)。
- 行わなかった: Unreal の `.pak`・MV の音声の復号 (鍵を求められない)・UnityFS の中のオブジェクト・PS2 のカードの 3D アイコン。多くの形式は自作の見本だけ (下)。

## V1a・V2b (束の中で省いた変種)

- V1a: NRRD の bzip2・WFDB の形式 8/310/311・miniSEED 3・ORC・gcda・Windows の旧 EVT・Terraform の tfplan・WaveDrom の reg・BSD mdoc の man・C3D のアナログ・XPS の埋め込みのフォント。
- V2b: DLIS (検層図)・PKCS#12 の旧 PBE (3DES・RC2・RC4、パスワード欄)・JFR のフレームグラフ・R の xz と ASCII・tldraw v1・Godot のバイナリの `.scn`。

## 共有のファイル

kind (`dataModel`・`devForensic`・`perfetto`・`gameData` と既存の kind への足し)・`fileUtils`・Registry の行 (並び: `perfetto`・`devForensic` は `doc-format` の前、
`data-model` は `binaryJson` の前、`game-data` は `3d` の前)・アイコン・翻訳 (ja/en)・`viewerColors` の許可・`registry.test.ts` の重なりの表・`docs/frontend-preview.md`・
`e2e/viewer-smoke.samples.json` (79 行)。既存の試験の期待は `.dmp` の持ち主 (`fileExtensions.test.ts`・`fileIconRules.test.ts`) だけ変えた。

## 確かめたこと

- tsc 0・eslint 0 (束のファイルと共有のファイル)・番人と `src` 全体の vitest (落ちたのは既知の cssModules の 3 件と、まだ取り込んでいない束のファイルの番人だけ)。
- コミットの前に、ステージした木だけを書き出して tsc と番人を流した (作業ツリーには次の束の書きかけがあるため)。
- 画面: 本番ビルドで `e2e/viewer-smoke.mjs` の 100 行 (この回のビューア) を流し、98 行が通った。残る 2 行のうち `BP_Crowd.uasset` は誤検知
  (ファイルに入っているサムネイルが元から暗いチェッカー模様で、表は正しい)。もう 1 行の C3D は、欠測のマーカー (NaN の位置) で three.js が境界球の警告を出していた
  (この回より前から)。`MotionCapturePreview.tsx` で点と線の境界球をクリップ全体の範囲に固定して直し、流し直して通った。
- 目で見たもの: tldraw (現行と v1)・UML・DLIS の検層図・Godot の scn・JFR のフレームグラフ・スタックの無い JFR が要約に切り替わること・Perfetto・レジストリ・XTrackCAD・XPS・`.p12` のパスワード欄・C3D のアナログの切り替え。
