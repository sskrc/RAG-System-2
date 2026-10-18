# 中身を見て決める仕組みを、登録表の sniff と先頭の 1 回の読み取りにした (段 W4、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 W4 (AR-80・AR-86・AR-87 の残り)。前の段: `architecture-review-viewer-extensions-2026-10-18.md`。

ビューアの選び方は、互いを知らない判定の合成で決まっていた。

- **中身で決める仕組みが 5 系統あった**
  1. 登録表の `acceptsText`。オーバーレイが本文を読んでから聞く (MusicXML の `.xml`、`.meta`)
  2. 振り分けの部品 `GbDispatchPreview` (`.gb`) と `EdaSchematicPreview` (`.sch`・`.lib` など)。どちらもファイル全体を取得していた
  3. オーバーレイの `.ts` の判定。先頭を自分で読んでいた
  4. ビューアの中での自己判定
  5. 「自分の形式でなければテキストへ」の実装が 2 つ。EdaSchematic は先頭 20,000 文字を読み取り専用の `<pre>` で出し、もう 1 つはオーバーレイの TextEditor に戻していた (8 MiB の上限、Shift_JIS の判定、編集できる)。SPICE の `.lib` は読み取り専用、`pom.xml` は編集できる、という違いになっていた
- **本文を読むか**は、表示先 (`planPreviewBody`) とは別の関数 (`needsPreviewText`) が決めていた。
- **メディアのページ**は、オーバーレイが「ビューアを持つ画像」の名指しの一覧 (`isSpecializedImageFile`) で決めていた。
- **gzip の中身**は、画像・テキスト・バイナリの 3 択でしか見なかった。`.vcd.gz`・`.pcap.gz` は、ビューアがあっても開けなかった。
- **先に取得した中身の prop** は、`initialData`・`initialText`・`initialBytes` の 3 つの名前があった。

## 変えたこと

- **行の `sniff`** (`Registry.tsx`)
  - 他の形式と拡張子を共有する行は、`sniff: { extensions?, test(head, filename) }` を宣言する。`head` はファイルの先頭 64 KiB (`PREVIEW_SNIFF_BYTES`)。`extensions` を書けば、その拡張子だけで聞く (MusicXML は `.xml` だけ、Netron は `.meta` だけ、配列は `.gb` だけ)。
  - `chooseViewer(filename, richMetadata, head)` が候補を順に聞く。見ないで取る行ならそれ、見る行なら先頭で `test` する。先頭がまだなら `needs-head` を返す。どれも取らなければ、組み込みの表示 (テキスト・16 進・アーカイブ・エミュレータ) になる。
  - 振り分けの部品 2 つを消し、行にした。
    - `.gb`: 配列の行の sniff。Game Boy の ROM なら断り、エミュレータ (オーバーレイの ROM の表示) に行く。
    - `.sch`・`.sym`・`.lib`・`.net`・`.brd`・`.lbr`: `eda-ecad` (KiCad・EAGLE、旧 EAGLE のバイナリ) と `eda-xschem` の 2 行。どちらも取らないファイル (SPICE の `.lib` など) は、共通のテキストの表示になる (編集できる、文字コードの判定あり)。
  - `acceptsText` を消し、MusicXML と Netron (`netron-meta` の行を統合) の sniff にした。
  - EDA の判定の関数は、軽いモジュール (`ic/ecadSniff.ts`) に集めた (`looksLikeXschem` をパーサから移した)。
- **先頭は 1 回だけ読む** (`Preview/usePreviewHead.ts`)
  - sniff・`.ts` の判定・本文の読み取りが、同じ先頭を使う。本文は先頭の続きから読む (`continuePreviewText`)。
- **本文の計画は 1 つ** (`planPreviewBody`)
  - メディアのページ: 「自分のビューアを持たない写真か動画」。`.ts` は、先頭の packet が transport stream のときだけ動画になる。名指しの一覧 (`isSpecializedImageFile`) を消した (ビューアを持つ画像の拡張子は、その一覧とちょうど同じだった)。
  - 先頭が要るとき (`needs-head`) を、計画が言う。オーバーレイは、まず読まずに計画し、要ると言われたら先頭を読んで、もう一度計画する。`needsPreviewText` を消した。
  - 読み取りに失敗したら、エラーの表示にする (前は「Failed to load content.」をエディタの本文に入れていた)。
  - 本文の読み方は、行の宣言から決まる。`sniff` があれば先頭を読み、なければビューアが自分で読む。エディタの横に出すプレビュー (本文を受け取る行) は段 W5。
- **gzip は包み** (`GzipPreview`)
  - 中の名前で同じ表を引き (`chooseViewer`、中身全体を先頭として渡す)、バイト列から描ける行 (`fromBytes`) なら、そのビューアに中身を渡す。`trace.vcd.gz` は VCD のビューアで開く。
  - 当たらなければ、前と同じく画像・テキスト・ダウンロードにする。
- **先に取得した中身は `bytes` の 1 つ**
  - `ViewerBytesProps { bytes?: Uint8Array }`。受けられる行は `fromBytes: true` と書き、コンポーネントが `bytes` を受けないと型で通らない。
  - 対応したビューア: 配列・KiCad・EAGLE・xschem・VCD・PCAP・FITS・地図・MIDI・MusicXML。MusicXML の中の MIDI の再生器も、楽譜を `bytes` で受ける。
  - `initialData`・`initialText`・`initialBytes` は消えた。

## 残したもの

- zip の特別扱い (コミック・埋め込みのプレビュー・Gerber・ROM) は、この段の外で、AR-86 に残る。
- 呼び手の状態 `forceEmulatorActive` (詳細の欄の「エミュレータで開く」) は AR-81 の話として残る。

## 確かめたこと

- tsc・eslint・vitest (200 ファイル・1,825 件) が通った。
- 足した試験:
  - `chooseViewer`: 見る行だけが先頭を待つ (`pom.xml`・`.sch`・`.meta`・`.gb` は待ち、`.musicxml`・`.csv`・`.onnx`・`.kicad_pcb` は待たない)。
  - 先頭による選択: ROM の `.gb` は断り GenBank は取る、楽譜の `.xml` と `pom.xml`、Unity の `.meta` と TensorFlow の `.meta` (バイナリと文字)、KiCad・旧 KiCad・EAGLE (XML とバイナリ)・xschem・SPICE の `.lib`。
  - `planPreviewBody`: メディアのページ (写真・動画、ビューアを持つ PSD と SWF は除く)、`.ts` の判定、先頭が要るときと失敗したとき、読まずに決まるもの (アーカイブ・ROM・`.exe`・再生できない音声)。
  - 本文が先頭の続きから読み、先頭を読み直さない。
  - gzip の包み: `trace.vcd.gz` の中身が VCD のビューアに `bytes` で届く。
  - `fromBytes` を `bytes` を受けないコンポーネントに書くと、型で通らない (試しの変更で確かめてから戻した)。
- 画面の比較 (e2e): ビューアの 158 場面のうち 157 場面 (draw.io は外のサービスに断られて両方とも開けない) で、前の版と差は 0 だった。プレビューの台本 4 件が通った。
