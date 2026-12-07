# 天体の動画 SER と LEGO の模型 (2026-12-07)

plan `preview-format-candidates-remaining-2026-12-07.md` の M1・M2。

## M1 SER (`SerPreview`、`ser/`)

- 頭の `LUCAM-RECORDER` で取る (`.ser` は Java の直列化などと重なりうる)。178 バイトの頭を読み、要る枠だけを Range で約 8 MiB ずつ読む。
- 8/16 ビットのモノクロ・ベイヤー (RGGB・GRBG・GBRG・BGGR を双線形で)・RGB・BGR。CYYM などのベイヤーは灰色のまま出して断り書き。
- 枠のスライダーと再生 (速さは末尾の時刻の表から、無ければ 10 fps)・引き伸ばし (自動・手動の黒と白・なし、ガンマ)・対数のヒストグラム・頭の情報 (観測者・機材・望遠鏡・開始の UTC と現地・長さ)。
- 見本は Python で作った 3 本 (8 ビットのモノクロ・16 ビットのベイヤー・12 ビットの RGB、時刻の表つき)。SharpCap などが書いた本物の SER は未確認。
- ADV (`.adv`) はやめた: 文書と見本が無く、Tangra の C++ の実装しか見つからない。圧縮と差分の符号の形を本物のファイルで確かめられないので、拡張子も登録していない。行うかは user-actions の U42。

## M2 LEGO (`LegoPreview`・`LegoScene`、`lego/`)

- LDraw の `.ldr` `.mpd`: 部品の表 (部品番号 × 色 × 個数、検索)・部分模型の木 (選ぶと他のタブの範囲になる)・`0 STEP` と `ROTSTEP` の段・元のテキスト。
  段のタブは、各部品の置き場所に色付きの箱を three.js で置き、前の段を薄くして段のスライダーで送る。部品の形は LDraw の部品の図書館が要るので描かない (画面に断り書き。同梱するかは U42)。色は LDraw の標準の色表 (`lego/palette.ts`)。
- LDD の `.lxf` (zip) と `.lxfml`: 部品の一覧と絵、置き場所の箱。
- Studio の `.io`: zip の中の `modelv2.ldr` か `model.ldr` と絵。パスワードの付いた zip は理由を出して読まない (Studio の既定は保護付きなので、本物の多くはこの文になる)。
- 拡張子はどの kind とも重ならないが、`ldr` `mpd` は LDraw の行の種類、`io` `lxf` は zip の頭、`lxfml` は `<LXFML` の根で sniff する。
- 見本: LDraw は GitHub の本物 5 本 (sisl/ConstructionBots.jl・LasseD/buildinginstructions.js・anteloc/ldraw-nova・goeroeg/ld-learn)。LXFML は sttng/LDD の本物、`.lxf` と `.io` は自作の zip。

## 確かめたこと

- tsc 0・eslint 0・`src` 全体の vitest (落ちたのは既知の cssModules の 3 件だけ)。番人に一度咎められた手書きの上限と、共有の `vw-*` と重なるインラインの style を直した。
- 本番ビルドで smoke の 8 行 (SER 3・LEGO 5) が全部通った。段のタブの 3D と手動の引き伸ばしは使い捨ての台本で確かめた。SER の再生の動きは見ていない。段の一覧の余白の CSS だけは、その後に直して撮り直していない。
