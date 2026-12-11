# PPTX をデザインに読み込む (2026-12-11)

Issue #39。方針は `pptx-into-design-2026-12-11.md` (plan)、調査は同じ名前の research。
会話のスライドを**新しいデザイン**として読み込み、AI はデザインの道具 (design_update など) で直す。
書き出しは今のまま (`pptx_of`) で、PowerPoint の図形の書き手は作らない (2026-11-23 の決め)。

## 変えたこと

### 変換 (fs、`apps/backend-rs/src/ai_chat/design/import/`)

試作 (`pptx2design.py`) を Rust に移した。

- `deck.rs`: 山を `zip_open::open` で開き、部品を上限 (1 つ 32 MiB・合計 64 MiB) まで読み、`xml_depth` を通してから `roxmltree` で読む。
  rels は相対と根からの両方を解き、外部のものは捨てる。スライドの並びは `sldIdLst`。
- `text.rs`: 文字のある `p:sp` をブロックにする。
  - グループの座標を変換する。
  - placeholder を継ぐ (レイアウトは idx → 種類、マスターは種類)。
  - 段落の性質を 5 段に重ねる。
  - 色は `clrMap`・`lumMod`/`lumOff`/`tint`/`shade`/`alpha`、`fontRef`。
  - `normAutofit` は PowerPoint が書いた値をそのまま使う。
  - 抜かずに絵に残すもの (表・グラフ・SmartArt・写真・回転・縦書き・`mc:AlternateContent`・番号や日付の欄) は数える。
- `blank.rs`: 抜いた `a:t` の中身だけを、部品のバイトの範囲で空にする。ほかの部品は `raw_copy_file` でそのまま写す。
- `html.rs`: ページを書く。
  - 紙は `s<n>`、ブロックは `s<n>-<cNvPr id>` (重なれば `-2`)。
  - 位置だけを `style` に書き、ほかは山全体の class (`.b`・`.p`・`.r`) と `:root` の字体の変数にする。日本語の字体を必ず後ろに付ける。
  - 箇条の印は段落の class の `::before` (自動の番号は CSS の counter、`startAt` は最初の段落の `counter-reset`)。Wingdings の印は Unicode に直す。
  - 文字はエスケープする。字体の名前から CSS を抜け出す文字を除く。
- `render.rs`: soffice (`ExportHiddenSlides`) → pdftoppm。1 枚ごとに PNG と JPEG (q80) の小さい方を、2 倍から描く。
  合わせて 8 MiB を超えたら 1.5 倍・1 倍に下げ、それでも超えたら `slides` で分けるよう断る。
- `mod.rs`: `import_deck` (spawn_blocking)。`ppt`・`pps`・`odp` は先に soffice で `pptx` にする。
  見えるスライドが 60 枚を超えたら、`slides` で範囲を選ぶよう断る。
- `common/document_pages.rs`: soffice の変換 (`convert`) と pdftoppm (`draw`、大きさは `Size`、形式は `Format`) を共有にした。
  頁の絵の今の呼び手の動きは変えていない。

### ハーネス (`chat/harness`)

- `loop_context.rs`: ポート `DesignImports` (既定は `NoDesignImports`)、`ImportedDeck`・`SlidePicture`・`OutlineRow`、
  目印を id に替える `with_slide_pictures`。`ChatContext::imports` を足し、fs は `turns/run.rs` で `FsImports` を入れる。
- `design_page.rs`: 道具 `design_import` (`source`・`title`・`slides`)。次の順に動く。
  1. 拡張子を確かめる。
  2. ポートで変換する。
  3. 絵の id の分を見込んで 200 KB を超えたら断る。
  4. 絵を答えのメッセージに置く。
  5. 目印を id に替える。
  6. `save_page` で置く。

  結果の `simulation.pictures` に絵の id を書く。結果の文は次の 4 つを言う。
  - 枚数
  - 一覧 (4 KB まで)
  - 絵に残したもの
  - 入れなかった非表示のスライド
- `tool_spec.rs`・`schema.rs`・`dispatch.rs` に 1 行ずつ足した。`reads_args: ["source"]` なので、読んだ後のウェブ検索はカードになる。
- `design_view.rs`: 入れる画像の上限を 24 → 60 枚に。

### 画面と API

- `POST /api/fs/ai/chat/sessions/:id/designs/import` (`api/ai_chat_design.rs`)。`design/canvas.rs` は、行を足してページと絵を置く部分を
  `file_canvas_line` に分けた。`import_canvas_design` は `CanvasMade::Import` (「PPTX から読み込み」、画面からは送れない) の行を、
  `source` の無い新しいデザインとして置く。`canvas_note` は読み込みを言う。
- 添付のカード (`MessageAttachments.tsx`) に「デザインで開く」。出す条件は、アプリが `ChatHost.importDesign` を渡し、
  `AIChatCore` が自分の会話で `ImportDesignContext` を置いたとき。共有のページには出ない。済んだら会話を読み直し、デザイン領域でその新しいデザインを開く。
- `chatMessages.ts` の `traceDrawnFileIds` が `simulation.pictures` を数える。スライドの絵を吹き出しの下に並べないため。
- `designImages.ts` の `MAX_PICTURES` を 60 に (export)。`design_view.rs` の試験 `the_design_area_puts_in_as_many_pictures` が 2 つを揃える。
- `capabilityGuide.ts`・`chatTools.generated.ts` (手で 1 行)・locales (`chat.capabilities.tools.design_import`・`chat.tools.design_import`・
  `chat.attachments.openAsDesign` ほか)。

### 案内 (`design/mod.rs`)

- `POINTER` に「利用者のスライドを直す・作り直すときは、先に design_import で読み込み、design_update で直す」。
- `design_import` の案内 `IMPORTING` を 3 行足した。
  - 形: `s<n>`・`.t`・`img.bg`、1 段落 1 行。
  - 絵の中のものは動かせない。`img.bg` を消さない。
  - `search` に `data-design-id` を含める。
- `MENDING` に 1 行: 共有の class を変えると同じ種類のブロックがみな変わる。

## 確かめたこと

- `cargo test -p ai-harness`: 全部通った。
- `cargo test -p fs --lib -- ai_chat::design common::document_pages a_conversation_is_asked_with_the_design_lines`: 33 件通った。
  soffice と pdftoppm がある機械だけで走る試験も、ホストで通った。この試験は、山を読み込むと見えるスライドごとに 1920×1440 の絵ができることと、
  背景の PDF に抜いた語が無く、回転した文字は残ることを確かめる。
- 試作の山 (Kaldi ほか 10 個) を Rust で読み込み、試作の測り方 (`compare.py`・`outside.py`・`bbox.py`) を当てた。
  - ブロックの数は試作と同じだった。
  - 枠の外の差が出たスライドも試作と同じ 10 枚で、どれも枠からはみ出した抜いた文字だった。
  - 語の位置の数も、試作 (research §2.4) と同じだった。
- 画面: `tsc`、`vitest` (src/chat・components/Design・controlNames・apiRoutes)、eslint が通った。

## 残り

- 利用者の目 (取りまとめ役が user-actions へ写す)。
  - dev で Kaldi.pptx を「デザインで開く」で読み込み、全部の紙に背景が出ること、文字を直せること、PPTX と PDF に書き出せることを確かめる。
  - 読み込んだ版を PPTX に書き出したときに、文字の枠と背景の画像になること。research §3 が未確認としていたもので、サーバーのブラウザが要るのでここでは確かめていない。
  - チャットで「この PPTX の 3 枚目の題を変えて」と頼み、design_import → design_update と進むこと。
- 番号・日付の欄を絵に残したのは、LibreOffice が欄の文字を作り直しうるためで、作り直すかどうかは確かめていない。
- 今回しないもの (plan の「残す課題」): 写真を別の `<img>` に抜くこと、表を `<table>` にすること、自動で縮める本文を背景に合わせて縮め直すこと。
