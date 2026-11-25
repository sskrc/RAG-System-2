# FM の音色ビューアがスマートフォンで崩れる (2026-11-25)

## 起きていたこと

`.syx` の音色ビューア (FmVoiceViewer) をスマートフォンの幅 (390px) で開くと、音色の一覧が下の詳細の上にはみ出して重なった。
詳細の欄も縦にスクロールできなかった。デスクトップでも、32 音色のバンクは 21 番目あたりで切れていて、残りの音色を選べなかった。

音色ファイルのビューア (FmVoiceFileViewer、`.opm`・`.tfi`・`.dmp`・`.y12`) は、狭い幅の段組みを持っていなかった。
スマートフォンでも、一覧 (12rem) と詳細が横に並び、詳細は約 200px に押し込まれていた。

## 原因

- 一覧と詳細は `vw-scroll` のクラスだけを付け、自分の `overflow` を持っていなかった。`viewers.css` の `.vw-scroll` はスクロールバーの見た目だけで、`overflow` は付けない (ほかのビューアは自分のモジュールで `overflow: auto` を書く)。
  そのため、中身は箱の外へそのまま描かれ (`overflow: visible`)、外側の `.vw-shell` (`overflow: hidden`) で切られていた。
- FmVoiceFileViewer.module.css は FmVoiceViewer のものを写したが、`@media (max-width: 768px)` の段組みを写していなかった。

## 変えたこと

- FmVoiceViewer.module.css・FmVoiceFileViewer.module.css: `.list` と `.detail` に `overflow-y: auto`。
- FmVoiceFileViewer.module.css: 768px 以下では縦に積む (一覧 9rem・下に境界線)。FmVoiceViewer と同じ形。

## 確かめたこと

- e2e のハーネス (`e2e/lib.mjs`、模擬の API) で、作業ツリーのビルドを 390px のタッチ端末として開いた。
  DX7 と TX81Z の 32 音色のバンク (`scripts/fm-audio/syx-test/voice-builder.mjs` で作ったもの) と、8 音色の `.opm` を使った。
  - 前: 一覧の `overflow` が `visible`。一覧の箱は 143px、中身は 927px で、詳細に重なる。`.opm` は横に並んでいた。
  - 後: どちらも `overflow: auto`。一覧は 143px の中でスクロールし、詳細は鍵盤と「このプレイヤーについて」までスクロールで届く。`.opm` は縦に積む。
  - デスクトップ (1440×900): 前は一覧が 596px で切れていた。後はスクロールで 32 番目まで届く。
- vitest: `src/__tests__/style` (breakpoints・important・cssModules ほか) と FmVoiceViewer・FmVoiceFileViewer の試験、16 ファイル 150 件が通った。
  エンジンの束 (`public/libs/fm-audio`) は、ビルドの `dist` に手で写して鳴る状態にした。
