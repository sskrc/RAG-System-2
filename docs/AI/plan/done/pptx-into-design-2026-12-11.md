# PPTX をデザインに読み込む: 直し方 (2026-12-11)

元の調査: pptx-into-design-2026-12-11.md (research)。Issue #39。

## 決めたこと

- PPTX を**新しいデザイン**として読み込む。入口は 2 つで、同じ変換を使う。
  - モデルの道具 `design_import`
  - 添付の「デザインで開く」ボタン
- 読み込んだ後の直しは、今の design_update / design_run_script で行う。書き出しは今のまま (`pptx_of`) で、PowerPoint の図形の書き手は作らない
  (2026-11-23 の決め)。
- 変換のやり方は、試作したもの (research §2.1) にする。
  - 1 枚ごとの背景: **抜く文字だけを空にした PPTX** を LibreOffice で描いた画像。会話のファイルにして `chat:<id>` で名指す。
  - 文字のある図形: 1 つずつ、絶対位置の直せるブロック (`data-design-id`) にする。場所・字・段落・箇条は XML (継承を含む) から決める。
  - 理由:
    - 文字でない物は動かなかった (research §2.3)。106 枚のうち 96 枚は、抜いた枠の外が 1 画素も変わらなかった。
      残る 10 枚で変わったのは、枠からはみ出した抜いた文字だけだった。
    - 文字の位置は、横の中央値 0.0〜0.6 px、縦 3〜7 px で合った (§2.4)。
      ただし、自動で縮める本文の多い山は、90 % 点が横 18〜61 px・縦 19〜78 px で、10 px 以内に入る語は 51〜84 % だった。
      これは `normAutofit` と行の送りの差から来る。
      測ったのはホストの Chrome で、利用者の端末のブラウザでは測っていない。
    - 段落と箇条の形が残るので、1 文を直すと流れ直る。
- 採らなかったやり方:
  - **PDF の文字から枠を作る** (`pdftohtml -xml`): 位置は正確だが、行ごとにばらばらの枠になる (Kaldi で 561 個、XML からなら 81 個)。
    段落を直せないので採らない。
  - **図形・写真も HTML/SVG にする**: 塗り・効果・SmartArt・グラフの再現は大きな仕事で、崩れやすい。初めの段では画像に残す。
    写真を別の画像として抜くこと (候補の (3)) も、切り抜き・マスク・EMF の扱いが要るので、今回はしない。
- **抜く文字だけを空にする**。表・グラフ・SmartArt・回転した文字・縦書き・`mc:AlternateContent` の中は抜かず、画像に残す。
  1 つの文字が入る場所は、画像か枠のどちらか 1 つだけにする (書き出しと同じ約束)。
- 箇条書きの印は CSS (`::before`、自動の番号は `counter`) で描き、本文の文字にしない。
  - モデルが段落を足しても、同じ class なら印が付く。
  - 書き出すと、印は今の約束どおり画像に残る。
  - 試作では `<span>` にしたので、ここは変える。
- 自動で縮める本文 (`normAutofit`) は、PowerPoint が書いた `fontScale`・`lnSpcReduction` をそのまま使う。
  ページのスクリプトで縮め直すことはしない。理由は 2 つ。デザイン領域の写し (コメント・直接の編集・書き出し) はスクリプトを抜くこと。
  そして、元の山を作った PowerPoint の値の方が正しいこと。LibreOffice の背景とずれることは残る (§2.4)。
- 非表示のスライドは、デザインに入れない。番号をずらさないため、描くときは `ExportHiddenSlides` を付けて全部の頁を描く (§2.7)。
- `data-design-id` は `s<スライドの番号>-<図形の cNvPr id>` にする。重なったら `-2`・`-3` を足す。紙は `s<番号>` にする。
- 画像の上限 24 枚は、デザインの画像の上限として **60 枚に上げる** (書き出しの `MAX_SHEETS` と同じ)。上げる場所は 2 つで、
  画面の `designImages.ts` とハーネスの `design_view.rs`。
  - 入れる合計 12 MiB は変えない。
  - 背景の合計は、読み込みの側で予算内に収める (下の段 1)。
  - 見えるスライドが 60 枚を超える山は、`slides` で範囲を選ばせる。
- 道具はハーネスに置き、変換はアプリがポートで貸す (`DesignViews` と同じ形)。
  - 版を置く `save_page` を共有できる。200 KB の検査・デザイン領域の絵・`ToolPayload::Simulation` がそのまま使える。
  - アプリの道具 (`FsHost`) には `Simulation` の payload を返す道が無い (research §1.5)。
- 対象の形式:
  - `pptx`・`ppsx`・`potx`・`pptm`・`potm` は、そのまま読む。マクロは動かさない。soffice は変換用の利用者で、ネットワーク無しで走る。
  - `ppt`・`pps`・`odp` は、先に soffice で `pptx` にしてから読む (0.5〜2 秒、§2.2)。

## 段

### 段 1. 変換 (アプリ、`apps/backend-rs/src/ai_chat/design/import/`)

新しいモジュールにする。`design/mod.rs` に `pub(crate) mod import;` を足す。

- `deck.rs`: 山を開く。
  - `common::zip_open::open` で開き、部品ごとに上限 (32 MiB、合計 64 MiB。`document_text` と同じ数) まで展開する。
    `xml_depth::nesting_within` を通してから `roxmltree` で読む。
  - rels は相対と絶対の両方を解く。`TargetMode="External"` は捨てる。
  - スライドの並びは `presentation.xml` の `sldIdLst` から取る (ファイル名の順にしない)。`sldSz` と `show="0"` を読む。
  - スライド → レイアウト → マスター → テーマ。`clrMap` と配色と字体 (`+mj-lt` など) を読む。
- `text.rs`: 文字のある `p:sp` をブロックにする (research §2.1 の 2)。
  - グループの座標変換。回転したグループの中は抜かない。
  - placeholder の場所と `bodyPr` は、idx → type の順で継承する。
  - 段落の性質の重ね方は 5 段 (txStyles / defaultTextStyle → マスター → レイアウト → 図形 → pPr/rPr)。
  - 色の変換 (`lumMod`・`lumOff`・`tint`・`shade`・`alpha`) と、`p:style` の `fontRef` の色。
  - 箇条 (`buChar`・`buAutoNum`・`buNone`・`buClr`・`buFont`) と、ぶら下げ (`marL`・`indent`)。
  - 抜かないもの (表・グラフ・回転・縦書き・AlternateContent) は数えて、結果の文に使う。
- `blank.rs`: 抜いたブロックの `a:t` の中身を空にする。
  - `roxmltree` の `Node::range()` で、部品のバイトの範囲を差し替える。XML を組み直さないので、接頭辞と `mc:Ignorable` は崩れない。
  - zip は、変えない部品をそのまま写す (`raw_copy_file`)。
- `html.rs`: ページを書く。
  - 位置と大きさは `style` に書く。それ以外は山全体で共有する class (`.b<n>` ブロック・`.p<n>` 段落・`.r<n>` 連) にする。
    字体の並びは `:root` の変数にし、日本語の字体を後ろに必ず付ける (MAKING (b))。
  - 1 段落 1 行。紙は `<section data-design-page data-design-id="s<n>" style="width:…px;height:…px">` にし、
    背景は `<img class="bg" src="chat:{{bg:<n>}}" alt="">` にする (目印は段 2 で id に替える)。
  - `@page { size }` と `@media print` (紙 1 枚 1 頁、`print-color-adjust: exact`) も書く。
  - 文字は HTML のエスケープを通す。CSS に入れる値は数と 6 桁の 16 進と字体の名前だけにし、字体の名前から `'";{}<>\` を除く。
    リンク (`hlinkClick`) は文字だけにし、URL を出さない。
- `render.rs`: 背景を描く。
  - `Converter::in_workspace("soffice")` で `--convert-to 'pdf:impress_pdf_Export:{"ExportHiddenSlides":…true}'` を走らせ、
    `pdftoppm` で見えるスライドの頁だけを描く。
  - `document_pages.rs` の `to_pdf`・`draw` は、filter と形式 (JPEG/PNG) を引数に取る形にして共有する (今の呼び手の動きは変えない)。
  - 形式は、1 枚ごとに PNG と JPEG (q80) の小さい方にする (§2.5: 単色の山は PNG が 1/4)。
  - 倍率は 2 倍から始める。背景の合計が予算 (生のバイトで 8 MiB。base64 で 12 MiB の内) を超えたら、1.5 倍、1 倍に下げる。
- 入口の関数:
  - `import_deck(path, extension, slides) -> Result<ImportedDeck, String>`。中は spawn_blocking で走らせる。
  - `ImportedDeck` が持つもの: html・背景の画像の並び・一覧の行 (スライド・id・抜粋)・画像に残したものの数・入れなかった非表示のスライド。

### 段 2. ハーネスの道具 `design_import`

- `loop_context.rs` にポート `DesignImports` を作る。中身は `async fn import(&self, path: &Path, extension: &str, slides: Option<(usize, usize)>) -> Result<ImportedDeck, String>`。
  - 既定は `NoDesignImports` (「この環境では読み込めません」)。
  - `ChatContext` に `imports` を足す。アプリの実装は段 1 を呼び、`turns/run.rs` で入れる。
- `design_page.rs` に `DESIGN_IMPORT_TOOL`・定義・`import_design_impl` を足す。
  - このファイルは、同じ日の別の作業 (chat-simulation-tool-removed-2026-12-11.md) が `simulation.rs` から改めたもの。
    `save_simulation_page` は `save_page`、`SIMULATION_MAX_BYTES` は `PAGE_MAX_BYTES` になった。
  - 引数は `source` (`chat:<id>`、必須)・`title` (無ければファイル名)・`slides` (`"1-20"`、任意)。
  - 動き:
    1. `chat_files.find_in` → `path_of` で元を引き、拡張子を確かめる。
    2. ポートで変換する。
    3. HTML が 200 KB を超えたら、`slides` で分けるよう言って断る。
    4. 背景を答えのメッセージの添付 (`image`) にし、目印を id に替える。
    5. `save_page(source: None)` で置く。
  - payload の `simulation` に `pictures: [id…]` を足す。
  - 結果の文:
    - 何枚を読み込んだか。
    - 一覧: 1 ブロック 1 行で、4 KB まで。超えたら「残りは read_file chat:<id> で」と書く。
    - 画像に残したもの (表 n・グラフ n・写真 n・回転した文字 n) と、それらは動かせないこと。
    - 入れなかった非表示のスライド。
- `tool_spec.rs`・`schema.rs`・`dispatch.rs` に、ほかのデザインの道具と同じ形で 1 行ずつ足す。いま別の作業がこの 3 つを直しているので、その後に当てる。
- 画面: `chatMessages.ts` の `traceDrawnFileIds` が `simulation.pictures` も数えるようにする。背景を吹き出しの下に並べないため。

### 段 3. 画像の上限

- `designImages.ts` の `MAX_PICTURES` と、`design_view.rs` の `MAX_PICTURES` を 60 にする。2 つは同じ数でなければならない。
  - 番人を 1 つ置く: Rust の試験で TS の定数を読んで比べる (`chatTools.generated.ts` と同じく、片方を正にする)。
- 12 MiB の合計と 1 枚 8 MiB は変えない。

### 段 4. ボタン「デザインで開く」

- API は `POST /api/fs/ai/chat/sessions/:id/designs/import`、本文は `{ source }`。`api/ai_chat_design.rs` に足し、`api/mod.rs` に経路を足す。
  - 時間がかかるので、画面のほうは `timeout: 0` にする (書き出しと同じ)。
- `design/canvas.rs`:
  - `save_canvas_version` から「canvas の行を足して、ページ (と画像) を置く」部分を分け、`source` の無い新しいデザインも置けるようにする。
  - `CanvasMade::Import` (行の名前は「PPTX から読み込み」) を足す。
  - ターンが走っている間は断る (今と同じ `TurnRunning`)。
  - 画像は同じ行のメッセージに添付し、`simulation.pictures` に書く。
  - `canvas_note` は、読み込んだときは「利用者が PPTX (chat:<元>) からデザイン chat:<id> を作りました。直すときはこの版を元にしてください」と言う。
- 画面:
  - `MessageAttachments.tsx` の、PPTX の仲間 (段の「対象の形式」) のチップに「デザインで開く」を出す。
    自分の会話のときだけ出し、`SharedChat` では出さない。
  - `AIChatCore.tsx` から `onImportDesign` を渡す。済んだらデザイン領域でその新しいデザインを開く。
  - 文言は `chat/locales/ja.json`・`en.json` に足す。
  - アイコンだけのボタンには `aria-label` と `title` を付ける (`controlNames.test.ts`)。

### 段 5. モデルへの案内 (`design/mod.rs`)

- POINTER に 1 文を足す: 「利用者の PPTX (chat:<id>) を直す・作り直すときは、先に design_import でデザインに読み込み、design_update で直します」。
- `tool_guides()` に `design_import` のキーを足し、IMPORTING の行を書く。
  - 読み込んだデザインの形: 紙は `s<n>`、文字は `.t` のブロック (`s<n>-<id>`)、背景は `img.bg`。
  - 背景の中のもの (図形・写真・表・グラフ) は動かせず、消せない。変えるには、上に HTML の要素を重ねるか、そのスライドを作り直す。
    `img.bg` は消さない。
  - 直すときは `search` に `data-design-id` を含める (同じ文が 2 回あっても場所が 1 つに決まる)。
  - HTML を見るには `read_file chat:<id>` の行の範囲を使う。1 段落 1 行になっている。
- MENDING に 1 行を足す: 読み込んだデザインでは、文字の大きさと行の送りを `.t` の class で変えると、そのスライドの同じ種類のブロックがみな変わる。
  1 つだけ変えるときは、そのブロックの `style` に書く。
- 試験 `the_design_lines_go_under_the_design_tools_and_fit_a_request` のキーを 3 つにする。`chat_turn_tests.rs` の POINTER の確かめも直す。
- `capabilityGuide.ts` に `design_import: 'design'` を足す。`chatTools.generated.ts` に道具を足す (chat-simulation-tool-removed-2026-12-11.md によれば、これを書く試験は無く、手で直した)。
  道具の名前の文言 (locales) も足す。

### 段 6. 試験

- 段 1 の実装の後に、試作と同じ測り方で確かめる: 枠の外の差 (覆いは 255) と、語の位置。読み込んだ版を PPTX に書き出して開き、
  文字の枠と背景の画像になっていることも確かめる (research §3 の未確認)。

- 段 1 の単体の試験。山は試験の中で `zip::ZipWriter` で作り、実物の山は持ち込まない。
  - 並びは `sldIdLst` から取る (slide10 と slide2)。rels の絶対パスを解く。
  - placeholder の場所をレイアウトから継ぐ。グループの座標を変換する。`schemeClr` に `lumMod` を当てる。`fontScale` を当てる。
  - 箇条のぶら下げと `::before`。`cNvPr id` の重なり。非表示のスライドを入れない。
  - 表・回転した文字は抜かず、空にもしない (画像に残る)。
  - 空にするのは抜いた `a:t` だけで、ほかのバイトは変わらない。
  - `<script>` を含む文字はエスケープする。字体の名前で CSS を抜け出せない。
  - 部品の上限と深さの上限で止まる。
- soffice と pdftoppm がある機械でだけ走る試験 (`a_designs_html_becomes_a_docx` と同じ書き方): 小さな山を読み込み、紙の数と画像の数、
  抜いた文字が背景に残っていないこと (pdftotext で背景の PDF に語が無い) を確かめる。
- ハーネスの試験 (`testing::test_chat`):
  - `design_import` が背景を添付し、目印を id に替え、`simulation.pictures` を返す。
  - 200 KB を超えると断る。ポートの無い環境では断る。
- canvas の試験: 読み込みの行は `source` が無い。ターンの間は断る。`canvas_note` が読み込みを言う。
- 画面: `traceDrawnFileIds` の試験と、`MAX_PICTURES` の番人。

### 段 7. dev での確かめ (利用者の目)

- 利用者の操作だけになる行は、取りまとめ役が user-actions へ写す (このファイルからは写さない)。
- dev で Kaldi.pptx (28 枚) を「デザインで開く」で読み込み、次のことを確かめる。
  - 全部の紙に背景が出る。
  - 文字を直接直せる。
  - PPTX と PDF に書き出せる。
- チャットで「この PPTX の 3 枚目の題を変えて」と頼み、design_import → design_update と進むことを確かめる。

## 進捗

| # | 項目 | 状態 |
| --- | --- | --- |
| 1 | 変換 (`design/import/`: deck・text・blank・html・render)・`document_pages` の共有 | ✅ 2026-12-11。試作の山 10 個で、ブロックの数が試作と同じ (Kaldi 81・KaldiScripts 126・KaldiModels 66・KaldiMatrix 26・codex 50 ほか)。番号・日付の欄 (`a:fld`) を持つ図形は、LibreOffice が欄の文字を作り直しうる (確かめていない) ので、抜かずに絵に残す (試作から変えた。1 つの文字は絵か枠の 1 つだけ) |
| 2 | ポート `DesignImports`・道具 `design_import`・`simulation.pictures`・`traceDrawnFileIds` | ✅ 2026-12-11。ポートの引数に `title` を足した (ページの `<title>` に使う)。`source` は `reads_args` (読んだ後のウェブ検索がカードになる) |
| 3 | 画像の上限を 60 に (2 か所と番人) | ✅ 2026-12-11。番人は `design_view.rs` の `the_design_area_puts_in_as_many_pictures` (`designImages.ts` の `export const MAX_PICTURES` を読む) |
| 4 | API と canvas の読み込みの行・「デザインで開く」のボタン | ✅ 2026-12-11。画面は `ChatHost.importDesign` (アプリが渡す) と `ImportDesignContext` (`AIChatCore` が自分の会話でだけ置く) で、共有のページには出ない |
| 5 | 案内 (POINTER・IMPORTING・MENDING)・試験のキー・`capabilityGuide.ts`・生成した TS・locales | ✅ 2026-12-11 |
| 6 | 試験 (段 6) | ✅ 2026-12-11。試作の測り方を Rust の出力に当てた: 枠の外の差は試作と同じ 10 枚 (KaldiMatrix 2・KaldiScripts 3・codex 1・ja-codex 4、どれも枠からはみ出した抜いた文字)、語の位置も試作と同じ数 (Kaldi 横 0.4/35.7・縦 5.4/29.1 px、10 px 以内 67.9 % ほか)。読み込んだ版を PPTX に書き出して確かめるのは、サーバーのブラウザが要るので、段 7 と一緒に user-actions へ移す (coordinator) |
| 7 | dev での確かめ | user-actions へ移す (coordinator) |

## 残す課題 (今回はしない)

- 写真を別の `<img>` として抜くこと (切り抜き・マスク・EMF/WMF の変換が要る)。
- 表を HTML の `<table>` にすること (枠線・結合・塗りの再現が要る)。
- 自動で縮める本文を、LibreOffice の背景に合わせて縮め直すこと。
