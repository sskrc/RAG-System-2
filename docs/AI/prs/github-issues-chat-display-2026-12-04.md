# チャットの表示の直し: Issue #21・#23・#24-2〜5 (2026-12-04)

方針は `github-issues-19-30-2026-12-04.md` (plan)、事実は同じ名前の research にある。

## #21 吹き出しで `<script>` から後ろが消える

- `apps/frontend-web/src/chat/ui/markdown/rehypeRawAsText.ts` (新規)。生の HTML の片を、`rehype-raw` が解く前に文字にする rehype のプラグイン。
  - 既定では、中身を文字として読む要素 (`script`・`style`・`textarea` ほか) を開く片だけを文字にする。閉じていない `<script>` が後ろを全部飲み込み、それを sanitizer が中身ごと消していた。
  - `all: true` では、生の HTML の片を全部文字にする。
- `ChatMarkdown.tsx`: プラグインを `rehype-raw` の前に入れた。`rawHtml` (既定 true) を足した。false のときは HTML を解かず、全部文字で描く。
- `ChatMessage.tsx`: 利用者の吹き出しは `rawHtml={false}`。打った `<script>` や `<b>` は、打ったとおりの文字で出る。Markdown (太字・リスト・数式) はそのまま効く。
- 答えでも、閉じていない `<script>`・`<style>`・`<textarea>` の後ろが消えなくなった。そのタグは文字として見え、何も動かない。
- 試験: `chatMarkdown.test.tsx` に Issue の文をそのまま描く試験を足した。フォームの試験は、`<textarea>` の行が文字で出るようになったので、属性ではなくタグの中を見るように直した。

## #23 出典に無関係なファイルが混ざる

- `apps/backend-rs/src/search/rag/units.rs`: `select_unit_contexts` に相対の足切り `RELATIVE_RELEVANCE_FLOOR` (0.6) を足した。
  - 最上位の当たりの relevance の 6 割に届かない当たりは、文脈にも出典にも入れない。
  - ファイル名で当たった問い (ファイル名の加点 0.18 が付く) では、語が 1〜2 つ重なっただけの別のファイルが落ちる。
  - 名前で何にも当たらない問いでは、当たりの点が近いので、全部残る。
- 複数の問いを `all`/`any` で組む検索 (`boolean.rs`) は、問いごとの一致で選ぶので変えていない。
- 試験: `relevance_floor_tests` を 1 つ足した。

## #24-2 Thinking の「ツールを探す query: list_files 0 ms」

- 思考をそのまま出すのは設計のまま (`chat-answer-unboxed-thinking-ticker-2026-10-29.md`)。直したのは道具の行の見た目だけ。
- `apps/frontend-web/src/chat/traceTimeline.ts`
  - `callEntries` は、成功した `tool_search` (ハーネスが道具を名前から読み込む段) の行を描かない。失敗したもの・走っているものは描く。
  - `SHOWN_DURATION_MIN_MS` (50 ms) を足した。
- `ToolTraceView.tsx`: 50 ms 未満の時間は出さない (行・畳んだ行・サブエージェントの見出し)。サーバーの中の仕事の「0 ms」は不具合に見えていた。
- 試験: `traceTimeline.test.ts` に `tool_search` の試験を 1 つ足した。

## #24-3 Word.docx の頁数が画面で食い違う

- 頁数は、このサーバーの LibreOffice で PDF にして数える (`common/document_pages.rs`)。Collabora とはフォントも版も違うので、1 頁ずれることはある。直すのは伝え方。
- `apps/backend-rs/src/common/document_pages.rs`: `page_count_note` を足した。Office・OpenDocument なら「全頁数は PDF に変換したときの数で、表示する道具によって 1〜2 頁ずれることがある。頁数を答えるときはその旨を添える」とモデルに伝える文を返す。PDF なら空。
- `view_file.rs` (`document`) と `fs_helpers.rs` (`open_original_file` の頁の画像) が、全頁数のすぐ後にその文を付ける。
- 「[ページ 0]」は Collabora の状態バーの表示で、こちらのものではない。

## #24-4 音声の波形が黒い

- `apps/backend-rs/src/ai_chat/view_file.rs`: 描き手 `Drawer::Sound` を足した。音声の拡張子 (`media_types` の種類が audio) は、ビューアの画面を撮らず、ffmpeg で 1 枚の絵を作る。
  - 上は波形 (白地に青、`showwavespic`)。下はスペクトログラム (`showspectrumpic`)。どちらも録音の全体で、幅 1024。
  - 変換器 (`common::ffmpeg::ffmpeg()`) で、変換の枠 `ConvertMedia` の中で動かす。上限は 120 秒。
  - モデルには長さ (ffprobe) と、絵の読み方を伝える。中身の言葉は `media_transcript` で読むよう添える。
  - これまでは、エクスプローラーの再生器 `audio-analysis` を写していた。再生中しか描かないので、ほぼ黒かった。
- `host_schema.rs`: `view_file` の説明に「音声は全体の波形とスペクトログラム」を足した。
- フィルタはホストの ffmpeg で 3 秒の正弦波から 1024×768 の JPEG ができることを確かめた。試験: `drawer_for` の試験に mp3・wav・flac を足した。
- 確かめ: 同じ時刻にほかの作業の途中の変更で `fs` が組み上がらなかった。出た誤りはどれも、この変更のファイルではない。借用の検査の段まで進んでいるので、型は通っている。

## #24-5 Collabora のようこそ画面・ツールバーの重なり

- 行わなかった。利用者の判断を待つ。
- dev の Collabora (`ragstack-collabora-1`) の `coolwsd.xml` を読んだ (12-04)。この CODE の版には `welcome` の設定が無い。
- ようこそ画面と意見を求める窓を消せるのは `home_mode.enable=true` だけ。説明によると、そうすると同時の接続が 20、同時に開く文書が 10 までになる。
- 上限が付くかどうかは製品の判断なので、こちらでは当てていない。
- ツールバーのスタイル名の重なりは、Collabora の画面の描き方による。こちらは UI の設定を何も渡していない。
