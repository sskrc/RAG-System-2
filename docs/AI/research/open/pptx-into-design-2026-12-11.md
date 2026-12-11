# PPTX をデザインに読み込む: 今の仕組みと試作の結果 (2026-12-11)

Issue #39「デザインツール: pptx系はデザインツールに読み込んでそこでAIが編集したほうがよさそうではある。」の調査。
事実と試作の数だけを書く。直し方は pptx-into-design-2026-12-11.md (plan) に書く。

- 形は取りまとめ役が決めた。PPTX を**新しいデザインとして読み込み** (import)、AI は design_update / design_run_script で直す。
  書き出しは今のまま (`export.rs` の `pptx_of`: 紙ごとの画像と、直せる文字の枠。PowerPoint の図形にはしない。2026-11-23 の決め)。
  PowerPoint の図形を書く書き手は作らない。
- こちらの版は HEAD `f49a442a`。行番号はこの版のもの。`simulation.rs`・`tool_spec.rs`・`schema.rs`・`dispatch.rs` は
  別の作業が同時に直しているので、行はずれうる。
  - その 1 つの chat-simulation-tool-removed-2026-12-11.md は、`simulation.rs` を `design_page.rs` に改めた。
    `save_simulation_page` は `save_page`、`SIMULATION_MAX_BYTES` は `PAGE_MAX_BYTES` になり、`PageKind` は消えた。
    下の §1 は HEAD の名前で書く。
- 「コードから読んだ」は動かしていないこと。試作はホスト (Ubuntu 26.04.1) で動かした。

## 1. いまの仕組み (コードから読んだ)

### 1.1 デザインは 1 つの HTML

- デザインは HTML 1 つで、上限は 200 KB (`SIMULATION_MAX_BYTES`、`chat/harness/src/simulation.rs:31`)。
  `save_simulation_page` (同 182 行) が、ターンの答えのメッセージの添付 (`chat_files.append`、`text/html`) として置く。
  結果の `payload` は `ToolPayload::Simulation {id, title, size, source?}`。
- 画面は、トレースの `simulation` を持つ行をすべてデザインの版として集める (`chat/simulationPages.ts`)。
  道具の名前が `create_simulation`・`update_simulation` でなければデザインとして扱う。版は `source` でつながり、
  `source` の無い版は新しいデザインになる (`components/Design/designVersions.ts`)。
- 紙は `data-design-page` を付けた要素で、幅と高さはその要素の `style` に書く。走る側 (DesignRun.tsx) は
  `sheetWidthOf` でその `style.width` を読む (`designPaper.ts`)。
- 画像は `chat:<id>` だけで名指す (`design/mod.rs` の MAKING (a))。画面は、名指された画像を `data:` URL にして入れてから描く。
  - 画面: `designImages.ts`。`MAX_PICTURES = 24`。1 枚 8 MiB まで (`useDesignPictures.ts`)。
  - モデルに見せる絵: ハーネスの `design_view.rs`。同じく `MAX_PICTURES = 24`、1 枚 8 MiB、入れる合計は 12 MiB まで (`MAX_PUT_IN_BYTES`)。
  - 25 枚目からの画像は入らず、何も描かれない。
- design_create / design_update の結果には、デザイン領域が描く絵 (`DesignViews::draw`、最大 3 枚。`design/view.rs` の `MAX_PICTURES = 3`) と、
  コンソールのエラーが付く。
- 版の直しは `update_page_impl` (`simulation.rs`) が行う。`edits` の `search` を、最初に一致した 1 か所だけ置き換える。
- 道具の案内の追記は `design/mod.rs` の `tool_guides()` にある。キーは `design_create` と `design_update` の 2 つで、
  試験 `the_design_lines_go_under_the_design_tools_and_fit_a_request` がこの 2 つを固定している。

### 1.2 利用者が画面で作る版 (canvas)

- `POST /api/fs/ai/chat/sessions/:id/designs` → `save_canvas_version` (`design/canvas.rs`)。モデルを通さずに、
  会話に「canvas_edit」の行を 1 つ足して HTML を置く。
  - ターンが走っている間は断る (`TurnRunning`)。
  - 元の版 (`source`) が会話の `text/html` であることを求める。だから、元の無い新しいデザインはこの道では作れない。
- 次のターンには `canvas_note` が「利用者が新しい版を作りました (chat:<id>)」と伝える。

### 1.3 書き出し (export.rs)

- 画面が、スクリプトを抜いて画像を入れた写しを送る。サーバーのブラウザがそれを描く。本文の上限は `EXPORT_HTML_MAX_BYTES` = 24 MiB、
  紙は `MAX_SHEETS` = 60 枚まで。
- PPTX (`pptx_of`) は、スライドの大きさを最初の紙の縦横比で決め、幅を 12,192,000 EMU (13.33 in) にそろえる。
  紙の文字はページの中で抜き、`lift_words` で文字の枠にする。残りは紙の画像になる。
  - 文字の枠にならず画像に残るもの: 回転した文字・SVG の中の文字・`::before`/`::after` の文字 (箇条書きの印を含む)。

### 1.4 チャットの中の PPTX

- 文字: `common/document_text.rs` の `zip_xml_text` が `ppt/slides/slideN.xml` の文字だけを抜く。
  名前の順に並べるので、`slide10` は `slide2` より前に来る (85〜133 行)。
  - 1 部品 32 MiB・合計 64 MiB で展開を止める (SR-30)。`xml_depth::nesting_within` で深さを確かめてから `roxmltree` で読む (SR-19)。
- 頁の絵: `common/document_pages.rs`。`soffice --convert-to pdf` (`to_pdf`、284 行) → `pdftoppm` (`draw`、312 行)。
  どちらも `Converter::in_workspace` で走る (変換用の利用者、ネットワーク無し、作業場所ごとに新しいプロファイル)。上限は変換 180 秒、描画 120 秒。
  `view_file` と `open_original_file` がこれを使う。
- 箱の中の道具: `soffice`・`poppler-utils` はアプリのコンテナに入る (`setup/container/10-packages.sh:161`)。
  コンテナは `ubuntu:26.04` (`setup/host/10-settings.sh` の `LXD_IMAGE`) で、ホストと同じ版。ホストの LibreOffice は 26.2.6.3。
- クレート: `zip` 9.4.1 と `roxmltree` 0.21.1 と `image` 0.25.10 は、すでに fs の依存にある (`Cargo.lock`)。`quick-xml` は無い。
  `roxmltree` は節の場所 (`Node::range()`) を返すので、XML を書き直さずに、バイトの範囲で一部だけを差し替えられる。

### 1.5 道具を誰が持つか

- design_create・design_update・design_run_script はハーネス (`chat/harness`) の道具。ハーネスに `soffice` は無い。
- アプリの力はポート経由でハーネスに貸している。例: `ChatContext::designs: Arc<dyn DesignViews>` (`loop_context.rs`)。
  実装はアプリ側の `design/view.rs` にある。
- アプリ自身の道具 (`FsHost`、`fs_host.rs`) は `HostToolOutcome::Done` で答える。`data` の `presented_files` だけが
  `ToolPayload::Presented` になり、残りのフィールドは `ToolPayload::Fields` になる (`host_tools.rs:267` `done`)。
  `ToolPayload::Simulation` に当たる道は無い。
- 答えのメッセージの添付は、トレースに描かれる id (`generated`・`figures`・`simulation`) を除いてすべて吹き出しの下に並ぶ
  (`chatMessages.ts` の `attachmentsToShow` → `traceDrawnFileIds`)。

### 1.6 読み込みのボタンを置ける場所

- 添付は `MessageAttachments.tsx` (チップと開くボタン) から `ChatHost.AttachmentPreview` (= `RagAttachmentPreview.tsx`) で開く。
  Office の会話ファイルは Collabora で読み取り専用で開く (`officeUrlOf`)。
- 共有のページ (`SharedChat.tsx`) も同じ `RagAttachmentPreview` を使う。

## 2. 試作 (spike)

試作のスクリプトは `/tmp/claude-1000/s/508390648424/scratchpad/pptx-spike/scripts/` に置いた (一時の場所で、消えることがある)。

- `pptx2design.py`: PPTX からデザインの HTML と、文字を消した PPTX を作る。Python の標準ライブラリ (zipfile・ElementTree) だけを使う。
- `compare.py`: 元の PPTX と文字を消した PPTX を soffice → PDF → pdftoppm で描く。デザインの HTML は Chrome で描く。
- `bbox.py`: 元の PDF と、HTML を Chrome で印刷した PDF の語の位置を `pdftotext -bbox` で突き合わせる。

### 2.1 変換のやり方

スライドごとに次のことをした。

1. 並びは `presentation.xml` の `sldIdLst` と rels から取る。rels の `Target` は相対 (`slides/slide1.xml`) と絶対 (`/ppt/slides/slide1.xml`) の両方があった。
   絶対のものは codex の山 (`codex-c8f0.pptx`) で、相対だけを読むと `KeyError` で止まった。
2. 文字のある `p:sp` ごとに、次のものを決めた。
   - 場所: 自分の `a:xfrm`。無ければ、レイアウトの同じ placeholder の `a:xfrm`。それも無ければマスターのもの。
     placeholder は idx で探し、無ければ type で探す。グループ (`p:grpSp`) は `chOff`/`chExt` で座標を変換した。
   - 段落の性質: 次の順に重ねた。
     1. 土台: placeholder ならマスターの `txStyles` (title / body / other)。それ以外は `presentation.xml` の `defaultTextStyle`。
     2. マスターの placeholder の `lstStyle`
     3. レイアウトの placeholder の `lstStyle`
     4. 図形の `lstStyle`
     5. `a:pPr` と `a:rPr`
   - 本文の枠: `bodyPr` の余白・`anchor`・`wrap` と `normAutofit` の `fontScale`・`lnSpcReduction`。
   - 色: `srgbClr`・`schemeClr` (`clrMap` を通す)・`sysClr`。`lumMod`・`lumOff`・`tint`・`shade`・`alpha` を当てた。
   - 字体: テーマの `+mj-lt` などを解いた。
3. 抜いた図形の `a:t` を空にした PPTX を soffice で PDF にし、pdftoppm で 2 倍の JPEG にして、スライドの背景の画像にした。
4. 抜いた図形は、`<div class="t" data-design-id="s<スライド>-<図形 id>" style="left;top;width;height">` にした。
   中は段落ごとに 1 行の `<p>` で、`<span>` は性質が段落と違う連だけに付けた。
5. 抜かずに画像に残したもの: 表・グラフ・SmartArt (`p:graphicFrame`)、写真 (`p:pic`)、線、回転した文字、縦書き、
   `mc:AlternateContent` の中身、文字の無い図形。

HTML は小さくするため、位置と大きさだけを `style` に書き、それ以外は山全体で共有する class にまとめた。
字体の並びは `:root` の変数 (`--f1` …) にし、日本語の字体を必ず後ろに付けた。紙は `<section data-design-page style="width;height">` で、
中に `<img class="bg" src="chat:…">` を置いた。

### 2.2 試した山

| 山 | 枚 | 出どころ | 特徴 |
| --- | --- | --- | --- |
| Kaldi.pptx | 28 | 実物 (`~/Desktop/voice/kaldi/src/doc/`) | 4:3、placeholder 55、箇条 185、`normAutofit` 53 (`fontScale` 16)、表 4 |
| KaldiScripts.pptx | 36 | 実物 | `normAutofit` 91、箇条 283 |
| KaldiModels.pptx | 14 | 実物 | 写真 8、グループ 1、回転 5 (写真と線) |
| KaldiMatrix.pptx | 10 | 実物 | `normAutofit` 21 |
| codex-c8f0.pptx | 4 | 実物 (`.vscode-server` の拡張の中) | 16:9、placeholder 0、図形 77、`cNvPr id` が重なる (同じスライドに `id="1"` が 2 つ)、rels が絶対パス |
| ja-codex.pptx | 4 | codex の文字を日本語に替えた | 日本語 |
| hidden-Kaldi.pptx | 28 | Kaldi の 3 枚目に `show="0"` | 非表示のスライド |
| sample.pptx・sample.potx・testPPT.ppsx | 2〜3 | 見本集 (`~/preview-samples-all-2026-12-07/by-ext/`) | 小さい |
| ppt-converted・pps-converted | 1〜2 | 見本集の `.ppt`・`.pps` を soffice で PPTX にした | 変換 0.5〜2 秒 |

日本語の実物の山は手元に無かった。だから、日本語は差し替えて作った山でだけ確かめた。

### 2.3 文字を消しても、文字でない物は動かない

- 元の絵と文字を消した絵の差を、抜いた枠の**外**だけで測った。枠は 4 px 広げた (`outside.py`)。
  - 初めに書いた「全スライドで 0.0」は誤りだった。差の画像に、1 ではなく 255 を掛ける覆いを使うべきところを、
    1 を掛けていたので (`ImageChops.multiply` は `a*b/255`)、どの差も 0 になっていた。覆いを直して測り直したのが下の数。
- 全 106 枚のうち 96 枚は、枠の外で 64 以上違う画素が 0 だった。違いが出たのは 10 枚。
  - KaldiMatrix 2 枚 (外の 4.5 % と 1.2 %)、KaldiScripts 3 枚 (0.03〜0.3 %)、codex 1 枚 (0.09 %)、ja-codex 4 枚 (0.05〜0.27 %)。
  - 10 枚とも、差の画像と元の絵を並べて見た。違いは、**抜いた文字が図形の枠からはみ出していた部分**だった。
    例: コードの行が枠の下にあふれていた、「[Enterprise/MM]」の折り返し、差し替えた日本語が枠の右にあふれていた。
  - 文字でない物 (ロゴ・図形・線・背景) が動いたり消えたりしたスライドは無かった。KaldiMatrix 7 枚目では、ロゴに重なってはみ出した文字だけが消え、ロゴは残った。
- はみ出した文字は HTML の側でも枠の外に描かれる (`.t` は `overflow` を切らない)。だから、1 つの文字は画像か枠のどちらか 1 つにだけ入る。
- LibreOffice は、空の段落に箇条書きの印を描かない。空になった placeholder の「クリックして…」も PDF に出ない
  (文字を消した絵を目で見て確かめた)。
- `a:t` を空にする代わりに、連を透明 (`alpha 0`) にするやり方も Kaldi で試した。消した絵の差 (平均 13.04) は、空にしたときと同じだった。
  枠の外の差は、どちらも 0 画素だった (直した覆いで測った)。

### 2.4 文字の置き場所は合う

Chrome で印刷した HTML と、元の PDF の語を突き合わせた (`bbox.py`)。表の文字は HTML では画像の中なので、合わない語に入る。
縦は語の箱の中心で比べた。上端で比べると、Chrome の PDF が字体ごとに違う箱の高さを付けるので、ずれが大きく出る。
codex の山は、絵では重なっているのに、箱の高さの比が 1.9 になった。

| 山 | 語 | 合った語 | 横のずれ 中央値 / 90% (px) | 縦のずれ 中央値 / 90% (px) | 10 px 以内 |
| --- | --- | --- | --- | --- | --- |
| Kaldi | 1930 | 91.0 % | 0.4 / 35.7 | 5.4 / 29.1 | 67.9 % |
| KaldiScripts | 2320 | 99.4 % | 0.3 / 18.3 | 5.4 / 18.7 | 71.7 % |
| KaldiModels | 300 | 97.0 % | 0.1 / 28.8 | 5.5 / 78.0 | 83.5 % |
| KaldiMatrix | 620 | 98.4 % | 0.5 / 61.2 | 7.2 / 21.3 | 51.3 % |
| codex-c8f0 | 145 | 91.7 % | 0.6 / 3.9 | 3.8 / 6.0 | 97.0 % |
| ja-codex | 80 | 91.2 % | 0.0 / 0.4 | 3.4 / 4.9 | 100 % |
| sample・potx・pps | 15 | 100 % | 0.0 / 0.3 | 3.2 / 6.1 | 100 % |
| testPPT.ppsx | 45 | 100 % | 0.1 / 0.8 | 6.0 / 37.5 | 80.0 % |

- 箇条書きの印を、PowerPoint と同じぶら下げにした (印は `marL+indent`、文字は `marL`)。これで Kaldi の横のずれの中央値が 5.2 px から 0.4 px に減った。
- 縦のずれと 90 % の大きいずれは、自動で縮める本文 (`normAutofit`) と行の送りから来る。絵を並べて見ると、そう読める。
  - PowerPoint が書いた `fontScale` をそのまま使うと、LibreOffice が自分で縮めた字より少し大きくなり、折り返しが 1 行増えることがある
    (Kaldi 5 枚目)。
  - 行の送りは `1.2` の倍で書いたが、Carlito の行は少し高い。
- 置き換えた字体: Calibri は Carlito、Aptos は Noto Sans CJK JP、Courier New は Liberation Mono になった (`fc-match`)。
  Chrome と LibreOffice は同じ fontconfig を引くので、字体の違いは揃う。
  - この突き合わせは、ホストの Chrome で測った。サーバーのブラウザも、同じ機械の fontconfig を引く。
    利用者の端末のブラウザ (デザイン領域) は、Calibri や日本語の字体の並びを別の字体に解くので、そこでの位置は測っていない (未確認)。
- 目で比べた絵 (元 / 文字を消した背景 / HTML):
  - Kaldi 2 枚目: ほぼ同じ。印の形が少し違う。
  - Kaldi 5 枚目: 字が少し大きく、2 段目の箇条で 1 行増えた。
  - codex 1 枚目と ja-codex 2 枚目: 見分けがつかない。HTML の方は、LibreOffice が折り返した「[Enterprise/MM]」を 1 行に収めた。
- PDF の文字から枠を作るやり方 (`pdftohtml -xml`) と比べた。Kaldi で、行の断片が 561 個になった (5 枚目だけで 21 個)。
  XML から作ると枠は 81 個 (5 枚目は 2 個) だった。PDF の断片は位置が正確だが、段落と箇条の形を失い、行ごとにばらばらの枠になる。
  1 文を直すと、その後の行が流れ直らない。

### 2.5 大きさ

| 山 | 枚 | 枠 | HTML | 1 枚あたり | 背景 JPEG 2 倍 (q80) の平均 / 合計 | PNG 2 倍の平均 | JPEG 1 倍の平均 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Kaldi | 28 | 81 | 41.5 KB | 1.5 KB | 67 KB / 1.88 MB | 64 KB | 21 KB |
| KaldiScripts | 36 | 126 | 55.5 KB | 1.5 KB | 52 KB / 1.88 MB | 52 KB | 15 KB |
| KaldiModels | 14 | 66 | 17.4 KB | 1.2 KB | 76 KB / 1.07 MB | 90 KB | 26 KB |
| KaldiMatrix | 10 | 26 | 13.7 KB | 1.4 KB | 54 KB / 0.54 MB | 62 KB | 16 KB |
| codex-c8f0 | 4 | 50 | 10.0 KB | 2.5 KB | 72 KB / 0.29 MB | 17 KB | 22 KB |
| ja-codex | 4 | 50 | 10.5 KB | 2.6 KB | 72 KB / 0.29 MB | 17 KB | 22 KB |

- 共有の class にする前は、KaldiScripts が 179 KB (1 枚 5 KB) だった。連ごとに `style` と字体の並びを書いたためで、200 KB に近かった。
- 200 KB の HTML には、文字の多い山でおよそ 80〜130 枚が入る。画像の上限は 24 枚で、こちらが先に当たる。
  Kaldi (28 枚) と KaldiScripts (36 枚) は、今の上限では 25 枚目からの背景が描かれない。
- 背景の合計は 36 枚で 1.88 MB、base64 にして 2.5 MB。モデルの絵に入れる上限 12 MiB、書き出しの 24 MiB より小さい。
  写真が全面の山では 1 枚が数百 KB になりうる (未確認。手元の山に無い)。
- 単色の面の多い山 (codex) は PNG が JPEG より小さく (17 KB 対 72 KB)、文字と線の多い山は同じくらいになった。
- モデルに返す一覧 (スライド・id・抜粋 60 字) は、KaldiScripts で 7.5 KB、Kaldi で 3.4 KB だった。

### 2.6 時間 (ホスト、同じ作業場所のプロファイルを 2 回目から使い回した)

| 山 | soffice → PDF (元 / 文字を消した方) | pdftoppm JPEG 2 倍 |
| --- | --- | --- |
| Kaldi (28) | 1.24 s / 0.95 s | 1.17 s |
| KaldiScripts (36) | 1.30 s / 0.91 s | 1.42 s |
| KaldiModels (14、写真 8) | 3.65 s / 3.36 s | 1.32 s |
| 小さい山 | 0.5〜1.0 s | 0.1〜0.4 s |

読み込みで描くのは文字を消した方だけ。`document_pages` は作業場所ごとに新しいプロファイルを作るので、初回の起動の分が上乗せされる (未計測)。

### 2.7 非表示のスライドと番号

- `soffice --convert-to pdf` は非表示のスライドを落とす。hidden-Kaldi は 27 頁になった。頁の番号とスライドの番号がずれる。
- `--convert-to 'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}'` では 28 頁になった。
- 図形の `cNvPr id` は、同じスライドの中でも重なりうる (codex)。試作では `s<スライド>-<id>` にし、重なったら `-2` を足した。

## 3. 読み込んだデザインを直す・書き出すときに分かっていること (コードから読んだ)

- 背景の画像に入ったもの (図形・写真・表・グラフ・回転した文字) は、HTML の要素ではない。AI はそれを動かせず、消せない。
  直すには、上に HTML の要素を重ねて隠すか、背景を取り替えるしかない。
- 読み込んだデザインを PPTX に書き出したときのことは、コードから読んだだけで、書き出してはいない (未確認)。
  - 読んだもの: `services/browser/scripts.rs` の `LIFT_WORDS` は `img` を飛ばす。`designSanitize.ts` は `<style>` と `style` 属性を残し、
    外の番地だけを消す。
  - そこから読めること: `.t` の中の文字は、また直せる文字の枠になる。背景はその紙の画像の一部になる。
    flex の縦並びの `div` の中の `<p>` を、1 つの枠に抜くか段落ごとに抜くかは確かめていない。
  - スライドの幅は 12,192,000 EMU になる。4:3 の山 (9,144,000 × 6,858,000) は 12,192,000 × 9,144,000 になり、字は同じ比で大きくなる。
  - 試作の箇条書きの印は `<span>` の文字なので、書き出すと枠の中の文字になる。`::before` で描けば、書き出したときに画像に残る。
- モデルは読み込んだ HTML を見ていない。design_update は最初の一致 1 か所を置き換えるので、同じ文が 2 回あると、意図しない方を直しうる。
  `data-design-id` を `search` に含めれば、場所が 1 つに決まる。
- `read_file` は `chat:<id>` を読める (`fs_host.rs` の `run_read_file` → `chat_files::resolve` → `read_text`)。
  HTML は 1 段落 1 行にしたので、行の範囲で読める。
- 読み込みで背景の画像を答えのメッセージに添付すると、今の `attachmentsToShow` では、デザインのカードとは別に、画像が吹き出しの下に全部並ぶ。
