# EDA・計測・画像と DTP・音のプロジェクト・文書とフォントのプレビュー (R3 の束 Q8〜Q11、2026-12-05)

plan `preview-format-candidates-r3-2026-12-05.md` の Q8〜Q11。行の見立ては research `preview-format-candidates-r3-triage-2026-12-05.md`。4 つの束を 1 回の取り込みで合わせた。

## Q8 EDA・計測・PLC・ロボット

- 新しいビューア (`industrial`): Altium の schdoc/pcbdoc/prjpcb/intlib・PLC の l5x/l5k/plcopen (ラダー図)・Simulink の slx/mdl・Modelica・XTCE/CCSDS・ロボットの jbi/src/mod/ls・ROS 1 の bag。
  図・表・情報・元の文のタブ。Altium は共通の OLE の読み手。
- 既存の SignalPlot にオシロの Tektronix ISF・LeCroy の trc・Keysight の bin と MDF 3/4 (mf4・mdf・dat)。31 MB の MF4 (CAN) で 89 万コマを 0.16 秒。
- 重なり: `.trc` は OpenSim → SignalPlot → 車載の順に sniff。`.mo` (gettext)・`.mdl` (Vensim)・`.bin` (ROM)・`.mod` (トラッカー)・`.dat` は頭で分ける。
- 行わなかった: fst・ghw・lxt・lxt2 (本物の見本で圧縮を確かめられなかった)・Tektronix/Rigol の wfm (見本なし)。基板のパッドと円弧・IntLib の中の部品の絵・ROS 2・MDF の文字列と配列は描かない。

## Q9 画像・DTP・映像

- 新しいビューア 4 つ: `media2-image` (MediBang の mdp・JBIG1・FAX の G3/G4・MNG/JNG・IVF)・`brush-tip` (abr・gbr・gih)・`layout-doc` (IDML・Scribus の sla)・
  `project-tree` (After Effects の aep/aepx・DaVinci の drp・XFL・Director の dir/dcr)。既存のメタファイルのビューアに CGM、タイムラインに AviUtl の exo。
- JBIG1 は `jbigtopnm` と 20 以上のファイルで画素が一致。
- 重なり: `.gbr` (ガーバー)・`.dcr` (Kodak RAW)・`.sla` は頭で分ける。`.mng` は動画の kind にもあるが、このビューアが先に取る。`.fla` は Q7 のまま。
- 行わなかった: AviUtl の `.aup`・ARRIRAW の `.ari` (仕様も見本も無い)・JBIG2・CGM の模様と文字符号化。aep・dir・dcr・drp は自作の見本だけ。

## Q10 音楽・音声のプロジェクト

- 新しいビューア 3 つ: `audio-project` (Studio One の song・Pro Tools の ptx/ptf・プリセット fxp/fxb/vstpreset/aupreset/vital/h2p・ACID/BWF/ADM/AMB の WAV・AAF・OMF・PSF のタグ・mub。
  WAV はその場で鳴らせる)・`recomposer` (rcp/r36/g36 をブラウザで MIDI にして既存の MIDI の再生へ)・`pmd-song` (PMD を既存の FM 音源へ)。タイムラインに FL Studio の flp。
- 重なり: ふつうの `.wav` と DSD の `.dsf` は今の音声のプレーヤーのまま (絵も同じ)。`.ptx` は Pro Tools の印だけ (点群は Q4)。`.pmd` は MMD の前で PMD の頭だけ。
- 行わなかった・一部: Studio One の時刻・Pro Tools の領域の配置・AAF のクリップの位置・OMF の中身・RCP の機器ごとの SysEx・PSF と mub の再生。G36 は見本なし。

## Q11 文書・フォント

- 新しいビューア 2 つ: `doc-format` (一太郎・DVI/XDV・OneNote の one と onepkg・WinHelp・PalmDoc/eReader の pdb・prc・PML・LRF・LIT の頭)・
  `glyph-font` (Type1 の pfb/pfa・AFM・BDF・PCF・Windows の FNT・FontForge の sfd・Glyphs。字形を自前で描く)。既存のフォントのビューアに EOT。
- 重なり: `.pdb` は PalmDoc/eReader だけ (分子・MSVC は今の道)。`.bdf` は `STARTFONT` だけ (EDF・Nastran と排他、絵は信号のまま)。
- 確かめていないもの: 一太郎・OneNote・WinHelp・PalmDoc・PML・LRF・FNT・EOT は自作の見本だけ。一太郎の書式・WinHelp の語句の表・LIT の本文 (DRM)・MTX の EOT・MOBI の pdb は出さない。

## 取り込みで直したもの

PML のエスケープの取り残し・`media2/project.ts` の引数名 `t` が訳の鍵の番人を惑わせた・IDML/Scribus の頁の SVG が線につぶれた・工業のビューアの名前の一覧が半行に切れた・
ja の訳の鍵の抜け・`signalPlot/drawSeries.ts` (既存) が一定の値のチャンネルを何も描かなかった (1 画素の線を引く。MF4 の CAN のチャンネル)。

## 確かめたこと

- 本番ビルドで `e2e/viewer-smoke.mjs` の 87 行。84 行が通り、3 行の印は見本の性質 (単色の合成の MNG・9 バイトの XFL の印・52 バイトの PML) で画面は正しい。23 枚の PNG を目で見た。
- tsc 0・eslint 0。並走の束の変更 (DLIS の分岐) を除いた中身を取り出した木で tsc と番人を流した (落ちたのは既知の cssModules と、木に `setup/` などが無いことによるもの)。
