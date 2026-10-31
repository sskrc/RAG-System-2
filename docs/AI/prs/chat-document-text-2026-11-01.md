# チャットの PDF・Office の添付から文字を取り出す (段 A5、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/open/ai-router-2026-11-01.md) の A5。調査は [ai-router-current-state-2026-11-01.md](../research/open/ai-router-current-state-2026-11-01.md) の §4。

## 何が起きていたか

- チャットに PDF・Word・Excel などを添付しても、モデルが読むのは、バイト列を `String::from_utf8_lossy` で読んだ文字化けだった (6,000 字まで)。本文は読めていない。
- 本文を取り出す処理は RAG のインデックスにだけあった (`workers/rag_index_worker/documents.rs`)。チャットは使っていなかった。
- `read_file` に `chat:<id>` を渡して会話の文書を読むときも、同じバイト列の読み方だった。

## 変えたもの

| 何 | どこ |
| --- | --- |
| 取り出しを、インデックスのワーカーから共有のモジュールへ移した。PDF は `pdftotext`、`doc`・`ppt`・`xls` などは `soffice`、docx・pptx・xlsx・OpenDocument は zip の XML、RTF は制御語を落とす。pdftotext と soffice は今までどおり変換器 (別の uid・別の作業場所) で走る。関数と型は `extract_document_text`・`DocumentTextResult`。呼ぶ側の置き場所は `DocumentTextConfig` (作業ディレクトリの種類とタイムアウト) で渡す | `src/common/document_text.rs` (新規。`workers/rag_index_worker/documents.rs` は消した) |
| 取り出しの非同期の入口 `extract_document_text_async` (ブロッキングの取り出しを別のスレッドで走らせる) | 同上 |
| タイムアウトの env (`AI_DOCUMENT_PDFTOTEXT_TIMEOUT_SECONDS`・`AI_DOCUMENT_SOFFICE_TIMEOUT_SECONDS`) の読みを `DocumentTextConfig::from_env` に移した (1 つの env は 1 か所が読む)。ワーカーの `RuntimeConfig` はこの設定を 1 つ持つ | `src/common/document_text.rs`・`workers/rag_index_worker/config.rs` |
| 文字コードを当てて読む `decode_text_bytes` (RTF が使う) を、ワーカーの `units.rs` から `common/text.rs` へ移した。ワーカーの文字の読み込みも同じ関数を呼ぶ | `src/common/text.rs`・`workers/rag_index_worker/units.rs` |
| チャットの文書の添付 (data URL) は `document_words` で本文を取り出して、そのターンの文に入れる。字数の上限は前と同じ 6,000 字。取り出せなければ、「`<名前>` から文字を取り出せませんでした。…」の 1 行をモデルに渡す (バイト列は渡さない) | `src/ai_chat/attachments.rs` |
| `read_file` などが読む会話のファイル (`chat:<id>`) の文書も `document_words`。取り出せなければ、繰り返さない種類のエラー (`Failure::Final`) | `src/ai_chat/chat_files.rs` |
| 文書の判定を、文字の判定より前に置いた。MIME が `text/rtf` の RTF は、前は文字の添付として読まれていた | `src/ai_chat/attachments.rs` |
| 変換器の番人 `every_child_is_contained` が数えるファイルに `document_text.rs` を足した (pdftotext・soffice の起動がワーカーの外へ移ったため) | `workers/rag_index_worker/child.rs` |
| 利用者向けの `docs/AI_Chat.md` を直した (`read_file` と添付の節) | `docs/AI_Chat.md` |

## 判断

- **取り出しは `src/common/` の 1 つにする。** ワーカーは変換器のブローカーの先で、チャットは root のバックエンドの中で走る。どちらも同じ `Converter` (別の uid・ネットワーク無し・作業場所は呼び出しごと) を通るので、経路は同じ。違うのは入力を書く作業ディレクトリだけで、ワーカーは `index`、チャットは `chat` (起動のときに空にする種類) を渡す。
- **書き込みに失敗したら、読み直しの印 (`retry`) を立てる。** 前は書き込みの失敗を捨てていて、できなかったファイルは「文字の無い文書」として名前だけで索引に入った。空きが無いなどの失敗は文書のせいではないので、SD-16 (取り出しが走らなかったら読み直す) と同じ扱いにした。ワーカーの挙動が変わるのはここだけ。
- **取り出せなかったときの文は、理由を 2 つに分けた。** 変換器が動いていないとき (`retry`) と、それ以外 (壊れている・画像だけの PDF)。警告 (stderr など) はログにだけ出し、モデルには渡さない。
- **ストレージの文書の `read_file` は変えない。** 範囲はチャットの添付と `chat:<id>` まで。

## 試験

- `cargo test -p fs --lib document_text attachments chat_files rag_index_worker`: 新規 6 件。
  - `a_document_is_read_by_its_extension` (docx・odt・rtf から文字が出る・知らない拡張子は読まない)
  - `a_broken_document_gives_no_text_and_a_reason` (zip でない docx と部品の無い docx は文字なし・理由つき・読み直さない)
  - `the_async_door_gives_the_same_text`
  - `a_documents_words_come_out_and_a_broken_one_is_told` (上限で切る・壊れたものは「文字を取り出せませんでした」でバイト列は出ない)
  - `a_document_attachment_reaches_the_model_as_words` (docx と `text/rtf` の rtf は本文、壊れた docx と pdf は取り出せなかった旨で、バイト列は出ない)
  - `a_document_is_read_as_its_words` (`chat:<id>` の docx は本文、壊れたら `Failure::Final`)
  - 既存の取り出しの試験 (部品の大きさの上限・入れ子の深さ・RTF・OOXML の部品の選び方など) は、そのまま `common::document_text` へ移して通る。
- `pdftotext_and_soffice_give_the_text_through_the_converter` は、このホストで前から落ちる (soffice が空を返す)。移した後も同じところ (soffice の RTF) で落ち、その前の pdftotext の PDF は通る。同じ理由で、soffice を通る試験はこのホストでは流せない。ブローカー越しの `pdftotext_and_soffice_give_the_text_through_the_broker` は通る。
- `cargo test -p fs --lib` 全件: 1625 件通る、4 件落ちる。上の 1 件・前から落ちる `a_child_cannot_read_the_workers_environment` (`/proc/<pid>/environ`)・`a_job_reserves_the_disk_until_its_work_is_over` (`OutputQuota`。このホストのディスクの量に頼る試験で、今回の変更と関係しない)・`a_stop_ends_the_reply_where_the_stream_is` (全件では落ち、1 件だけ流すと通る。時間に頼る試験)。
- `cargo clippy -p fs --all-targets -- -D warnings`: 前からの 1 件 (`subtitle_translate.rs` の `await_holding_lock`) だけ。

## dev での確かめ

- dev (`rag-system-dev`) の release を `git archive HEAD` → `clean-src` で作り直した (コミット `7ae91509`。作業ツリーには他の列の書きかけがあったため)。`rag-backend`・`rag-index-worker` を入れ直し、バイナリに入ったコミットが `7ae91509` なのを確かめた。
- 無認証の dev に、1 ページの PDF (`report.pdf`) と壊れた PDF (`broken.pdf`、中身は `%PDF-1.4` で始まる文字列) を添付して、「`report.pdf` の内容を教えて。壊れたファイルがあれば教えて」と聞いた (ホストの Ollama の gemma4:e4b)。モデルは `report.pdf` の本文 (PDF に書いた文) を答え、`broken.pdf` は「文字を取り出せませんでした」と答えた。バイト列の文字化けは出ていない。
- 本文の末尾が欠けて見えたが、試験用に作った PDF の文が紙の幅 (400) からはみ出していて、`pdftotext` が紙の外を落としたため。コンテナの `pdftotext` を直接動かしても同じ。

## 残したこと

- ストレージのファイルの `read_file`・`open_original_file` は、PDF・Office を今もバイト列の UTF-8 読みにする (`ai_chat/fs_helpers.rs` の `read_text_file_blocking`)。同じ取り出しを使えば直るが、A5 の範囲 (添付と `chat:<id>`) の外なので変えていない。
- 文書の添付は 6,000 字で切る。続きは `read_file` に `chat:<id>` を渡して読めるが、切ったことは文に書いていない。
