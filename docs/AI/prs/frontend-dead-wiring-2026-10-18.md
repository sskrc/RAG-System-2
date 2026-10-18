# 描かれない行と相手のいない配線を消した (段 E1、2026-10-18)

方針: [frontend-structure-followups-2026-10-15.md](../plan/open/frontend-structure-followups-2026-10-15.md) の段 E1 (AR-115 の一部)。

設計の監査の AR-115 のうち、`compact` の分岐 (段 E2) を除く 4 つを消した。

## 変えたこと

- **登録表の `'video-native'` の行**
  - ブラウザで再生できる動画の行で、`VideoPlayer` に 15 個の props を渡していた。
  - オーバーレイは、そうした動画を写真と情報のページ (インラインのメディア) で先に出す。行は一度も描かれなかった。
  - オーバーレイは「専用のビューアがあるか」を、この行の id を名指しで除いて決めていた。行が無くなったので、「登録表が何か返したか」だけで決める (`hasDedicatedViewer`)。
  - 拡張子の重なりのスナップショットから `ogg`・`webm` の 2 つが消えた (`audio-analysis` だけが持つ)。
- **`setForceEmulatorActive` の prop**
  - エクスプローラがオーバーレイに渡していたが、オーバーレイは読まなかった。ROM として開くかの state (`forceEmulatorActive`) は、開くときに決まる (`preview.open(file, { emulator })`)。
- **MIDI の再生の位置の往復** (`MidiHandoff`・`midiHandoffFor`)
  - 詳細のサイドバーにあった再生器から全画面へ、位置を渡す仕組みだった。サイドバーの再生器 (SidebarPreview) は 10-14 に消えていて、渡す側がもういない。
  - 確かめたこと: プレビューの中身はファイルごとに key が付き、AI の欄は隣にある。開いている同じファイルのビューアは作り直されない。往復が効くのは、別のファイルへ進んで戻ったときだけだった。そのときは、離れた位置から勝手に再生が始まった。
  - 次の 5 つを消した。
    - エクスプローラとプレビューの state (`useFullPreview`)
    - オーバーレイの props と中身への受け渡し (`PreviewViewerContext`)
    - 登録表の MIDI と MusicXML の行の `initialTick`・`initialPlaying`・`onStateChange`
    - `MidiDAWPlayer` の外から再生と位置を合わせる effect、状態を外へ知らせる 5 か所
    - `MusicXmlViewer` の `initialTick`
- **ダッシュボードの隠れたベンチマーク** (`showLegacyBenchmarks = false`)
  - 2026-07 から描かれていなかった約 250 行 (1,710 行 → 1,341 行) を消した。
  - それだけが使う関数 (`getBenchmarkState`・`describeBenchmarkStatus`・`describeBenchmarkLabel`・`formatBenchmarkDuration`) と `benchmarkPerformance` の import、スタイルシートの 30 個のクラスも消した。
  - ベンチマークは `BenchmarkCard` が描く (前と同じ)。
- 監査の挙げたサイドバーの音声と動画の ref (`sidebarAudioRef`・`sidebarVideoRef`) と、オーバーレイの受け口は、もう無かった。

## 確かめたこと

- tsc・eslint・vitest (1,816 件) が通った。
  - CSS Modules の番人 (定義と使用の一致) が、消したベンチマークのクラスを見つけたので、スタイルシートからも消した。
  - 登録表の試験から、MIDI の受け渡しの 3 件を消した (受け渡しが無くなった)。
- 画面の台本 (e2e): プレビューの台本 4 件が通った。
- 画面の比較: 前の段の版と比べた。MIDI の 4 場面・MusicXML の DAW・楽譜・エミュレータ・動画の 2 場面・ダッシュボード・画像・音声の 12 場面で、差は 0 だった。
