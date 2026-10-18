# テキストエディタの横のプレビューを表の行にし、開いたときに読み込むようにした (段 W5、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 W5 (AR-85)。前の段: `architecture-review-viewer-sniff-2026-10-18.md`。

`TextEditor` は、2 つ目の登録表になっていた。

- 真偽値を 29 個作り、プレビューがあるかは 29 項の OR、プレビューは 22 分岐の三項の連鎖で決めていた。
- サブのビューア 10 個 (Unity の構造・CAD・ベクトルのプロット・Netron など) を静的に import していた。`React.lazy` は 0 件で、CAD とベクトルのプロットは three.js を import するので、どの `.txt` を開いても three.js を読み込んでいた。
- HTML の埋め込み・スクリプトの許可、TSX の文書、CSV の表、構造のツリー (JSON・XML などの解析) の処理も、全部 `TextEditor` の中にあった (973 行)。
- CAD の「プレビュー」は、STEP を読まずに仮の箱を描く部品だった (届くのは `foo.stp.gz` を gzip の包みがテキストで出したときだけ)。HTML の行の `mhtml` は、登録表が先に取るので届かなかった。

## 変えたこと

- **表** (`Viewers/Code/editorPreviews.tsx` の `EDITOR_PREVIEWS`)
  - 行は id・`test` (名前・中身・エディタの言語・ファイルがあるか)・遅延読み込みの部品・文書が自分で動くか (`runs`: HTML と TSX。タブが「プレートモード」になる) を持つ。先に当たったものを使う (`pickEditorPreview`)。
  - 並びは、名前で決まるもの → 名前で決まらない JSON・XML・YAML・Unity を中身で → 最後に、言語の決まらないテキストの中身の CSV。前の連鎖と同じ順にした。
  - 字幕は種別 `subtitle` で引く (拡張子の写しを持たない)。
- **部品を分けた** (どれも遅延読み込み)
  - `HtmlPreviewPane`: 参照するファイルの埋め込みと、スクリプトの許可。画面に出ている間だけ動く。埋め込んだファイルと許可は、編集のタブとの行き来では消えず、別のファイルを開くと消える。
  - `PaperMarkdownPreview`: Markdown と、単独の mermaid・PlantUML の図。
  - `TsxPreviewFrame`・`CsvPreviewTable`・`StructurePreview` (JSON・JSON5・TOML・INI・TOON・一覧・YAML・XML の解析とツリー)。
  - CSS Modules のクラスも、それぞれの部品に移した。`TextEditor.module.css` は空になったので消した。
- **消したもの**
  - CAD の仮の部品 (`CadPreview`) とその行。STEP のテキストはエディタだけで出る (STEP そのものは登録表の STEP のビューアが開く)。
  - HTML の行の `mhtml`。
- `TextEditor` は、エディタと表示のモードと表を引くことだけになった (425 行)。

## 確かめたこと

- tsc・eslint・vitest (200 ファイル・1,830 件) が通った。
- 足した試験 (`editorPreviews.test.ts`): 名前で決まる行、名前が中身に勝つ (`.csv` の中身が JSON でも表)、名前で決まらないときの中身 (JSON・XML・Unity・CSV)、モデルのテキストはファイルがあるときだけ、ふつうのテキストはエディタだけ。
- Markdown の相対の画像の試験は、プレビューの読み込みを待つようにした。Markdown を描く部品の一覧の試験は、`TextEditor` でなく `PaperMarkdownPreview` を見る。
- 画面の比較 (e2e): Markdown・コード・CSV・JSON のツリー・差分・字幕 (3)・JSON Lines・Graphviz・LaTeX・mermaid・HTML・言語の選択・共同編集・gzip の中のテキスト・MHTML・StepMania・osu!・トレース・ベクトルのプロット・Unity (2)・シェーダー・MusicXML の 25 場面で、前の版と差は 0 だった。
