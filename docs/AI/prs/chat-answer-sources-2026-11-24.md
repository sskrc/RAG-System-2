# チャットの答えに出典を出す (段 1〜3) (2026-11-24)

方針: `chat-answer-sources-2026-11-24.md` (plan)。調べたこと: 同名の research。

11-01 (`43ba40b1`) から、ファイルの道具の出典は答えに届いていなかった。道具がアプリ (`FsHost`) の
`HostToolSpec` で出されるようになり、Harness が出典の扱いを引く行 (`ToolSpec`) が無くなったため。
dev の DB では、assistant の 302 行すべてで `sources` が NULL だった。これを直し、答えの下に出典を描く。

## 変えたこと

### 道具が出典の扱いを言う (段 1)

- `Sources` (`Kept`・`AnswerOnly`・`Dropped`) を契約 (`chat/contract/src/contract.rs`) に移した。
  Harness の `tool_spec.rs` はそれを再輸出する。同じ意味の型は 1 つ。
- `HostToolSpec.sources` を足した。既定は `Dropped` で、JSON には出さない。生成した型
  `hostTools.generated.ts` に `Sources` と `sources?` が増えた。
- `ToolIndex` は、行の無いアプリの道具の扱いを `with_host_sources` で覚え、`sources(name)` で答える。
  `should_merge_sources`・`should_send_sources` はこれを見る。
- `FsHost`: `search_rag`・`open_original_file` を `Kept` にした。`photo_search` は 10-18 の `AnswerOnly` に
  戻さず `Dropped` のまま。写真は検索のカードが描くので、答えの出典の一覧には文章の根拠だけを並べる。

### 出典の行を小さくする (段 2)

- `rag_search::as_app_file` は、本文の 3 列 (`source_text`・`display_text`・`search_text`) と null の欄を外す。
  `summary` は 240 字に切る (モデルが読む投影と同じ長さなので、モデルに見えるものは変わらない)。
- 画面のために汎用の欄を足した: `label` (どの部分か)・`excerpt` (抜粋、切ったら「…」)・`place` (フォルダ)。
  `uuid`・`source_key`・`id` は残す (共有の訪問者が開けるファイルの判定と、ヒットの見分けに要る)。

### 画面 (段 3)

- `Message.sources` を `SourceHit[]` (ヒット 1 つが 1 行、`key` で重複を除く) にした。4 つの道
  (道具のイベント・`metadata`・保存した会話・カードの結果) を `sourceHitsOf`・`mergeSourceHits` に揃えた。
  前は `mergeAppFiles` がファイルの id で重複を除いていたので、同じファイルの 2 つ目のヒットが消えていた。
- `AnswerSources` (新規): 答えの下、提示のファイルの後に「出典 (N)」を出す。閉じた形はファイル名の並び、
  開くとファイルごとに役と抜粋。名前を押すとアプリのビューア、横のボタンで一覧の中の場所。
  流れている間は出さない。チャットの言葉の番人 (`appWords.test.ts`) に合わせ、アプリの言葉は使わない。

### カードの道 (後のコミット)

- 読み取りを確かめる行では、読み取りがカードになり、承認すると続くターンで実行される。ここは上の判定を通らない。
  `approved_outcome` がカードの結果に出典を無条件に入れ、実行の記録 (`OperationRun::Executed`) には出典の欄が無かった。
  そのため、残す道具の出典は答えに残らず、残さない道具の出典はカード経由で画面に出ていた。
- `card_sources` (Harness の `host_tools.rs`): カードを実行した所 (`card_run`・組み込みの読み取りのカード) で、
  `Dropped` の道具の結果から出典を外す。アプリの道具の扱いは `host.tools()` の行、組み込みは `ToolIndex::sources`。
- `OperationRun::Executed.sources`・`OperationFollowup.sources` を足した。続くターンの `ctx.sources` はそれから始める。
- `build_file_source` の行に `place` (フォルダ) を足した (`open_original_file` の出典も同じ形で描く)。

### 画面の見た目 (後のコミット)

- トグルにブラウザの既定のボタンの枠と灰の地が残り、暗いテーマで字が沈んでいた。`quietAction` は色だけを
  決めるので、`AnswerSources.module.css` の `.toggle` で外した。
- e2e に `ch-sources` (閉じた形)・`ch-sources-open` (開いた形) を足し、明・暗で撮って確かめた。

### 位置 (段 6・7、後のコミット)

利用者に「すべて任せる」と言われ (11-24)、残りの段を決めて実装した。段 5・8・9 は行わない
(`grep_files` は `read_file` と同じく出典に入れない、`media_transcript`・`video_frames` は会話の添付しか読まない)。

- 索引: `chunk_text_spans` がチャンクごとの行の範囲を返す。テキストのファイルのユニットに `line_start`・`line_end`、
  PDF に `page_start`・`page_end` (`pdftotext` の `-nopgbrk` を外し、区切りを数えてから取り除く。
  `DocumentTextResult.page_lines`)、文字起こしに `start_seconds`・`end_seconds` (区間を 1 行ずつ並べて切る。
  `transcript_lines`) を入れる。チャットが読む文書の本文は今までと同じ。
- 検索: `build_source` が位置の欄を写し、`as_app_file` が画面のための `at` (「12〜30 行目」「3 ページ」「1:23〜2:05」) を足す。
- チャットの画面: ヒットの `at` を出し、開いた一覧ではヒットの行を押すとその行のままアプリのビューアに渡す。
  ホバーはチャットの共有の語彙 (`chatHover.sourceHit`)。
- アプリ: `RagFilePreview` が行の位置の欄を `appFileOpenAt` で読み、`FullPreviewOverlay.openAt` に渡す。
  動画は今の `seekRequest`、音声は `#t=` (Media Fragments)、PDF は `#page=`、テキストは Monaco で行を中央に出して選ぶ
  (`revealLineWhenThere`。共同編集で本文が後から来るときは、その行が届いてから)。
- 既にある索引には位置が無い。付けるには再インデックスか、ファイルの更新が要る。互換のコードは書かない。
- e2e: `ch-sources-opens-there` で、PDF のヒットが `#page=3` で、議事録のヒットが 12 行目を選んで開くのを本物のアプリで確かめた。

## 試験

- Harness: `an_apps_tool_says_whether_its_sources_are_the_answers` (直す前は落ちることを確かめた)。
  `cargo test -p ai-harness` 274 件。
- 契約: `cargo test -p ai-host-contract --features ts` 28 件 (生成した型の一致を含む)。
- fs: `the_searches_and_the_opened_file_are_the_answers_sources`・`a_hit_keeps_what_is_drawn_and_not_its_whole_text`・
  `the_sources_the_engine_hands_back_are_the_answers`。`cargo test -p fs --lib -- ai_chat::` 282 件。
- 画面: `answerSources.test.tsx` (新規)・`chatStreamEvents.test.ts` (ヒットごとの重複の除き方に合わせた)。
  `src/chat/` 909 件、`src/components/RagSystemChat`・`src/__tests__` 244 件。tsc・eslint 0 件。
- カードの道: `an_apps_tool_says_whether_its_sources_are_the_answers` を、読み取りを確かめる行でも回す
  (直す前は、残す道具の出典が続くターンの答えに入らずに落ちた)。`cargo test --workspace --lib` はすべて通った
  (fs 1,566 件・Harness 274 件・core 328 件ほか)。
- 位置: `a_piece_knows_the_lines_it_was_cut_from`・`a_unit_says_where_in_its_file_it_is`・
  `a_transcript_unit_says_the_stretch_of_the_recording`・`the_pages_of_a_pdf_are_counted_and_their_breaks_taken_out`・
  `a_hit_says_where_in_its_file_it_is`。実物の `pdftotext` を通す既存の試験も通る。画面は `revealLine.test.ts`・
  `fileUrls.test.ts`・`presentedFileInode.test.ts`・`answerSources.test.tsx`。`cargo test --workspace --lib` は fs 1,571 件ほか全部通った。
  画面の試験で落ちる 2 件は今回の変更と関係しない: `iframeSandbox` (`chat/BrowserPanel.tsx:148`、3 日前のコミットのまま) と、
  負荷の下でだけ時間切れになる `scoreViewFailure` (単独では通る)。
- clippy: 契約と Harness は 0 件。`fs` には、今回触っていないファイル (`turns/files.rs`・`turns/request.rs`・
  `context.rs`・`browser_host.rs`・`services/speech/wav.rs` ほか) の指摘がもとからあり、変えた 3 ファイルには無い。

## 残り

dev での確かめ (出典が保存されるか・再インデックスのあと位置が出て開くか) は
`chat-answer-sources-remaining-2026-11-24.md` (plan/open) に残した。古い答えの `sources` は空のまま (戻す手段を書かない)。
