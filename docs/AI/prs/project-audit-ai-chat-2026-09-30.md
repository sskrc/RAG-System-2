# 監査 段 14: AI チャット (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 14。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## PA-194 (high・L) 段 1: サーバーのターンを止める

停止ボタンと生成中の編集は、ブラウザの fetch を止めるだけでサーバーに何も伝えず、サーバーのターンは最後まで走った。その間に同じ会話へ送ると 409 になり、画面は「AI サービスへの接続に失敗しました」と出して送った文を捨てた。規模が L なので方針は [chat-turn-stop-2026-09-30.md](../plan/open/chat-turn-stop-2026-09-30.md) に切り出した。この段はサーバー側。

| 何を変えたか | どこ |
| --- | --- |
| ターンの表を「会話 ID → (持ち主の uid, 止める印)」にした。`POST /api/v1/internal/ai/chat/stop {session_id}` (画面からは `/api/fs/ai/chat/stop`) は持ち主のときだけ止めて 204、違えば (走っていない・ほかの人) 404 | `ai_chat/persistence.rs` (`stop_turn`)、`ai_chat/runtime.rs` (`stop`)、`api/mod.rs`、`api/ai_chat.rs` |
| 止める印はターンの本体に task-local で持たせ (`run_turn_stoppable`・`turn_stopped`・`until_turn_stopped`)、呼び出しを書き換えずに次の所で止まる: Ollama と OpenAI 互換のストリームの読み取り (チャンクを待つ間も。閉じると Ollama は生成をやめる)、ツールの実行 (future を落とす。子プロセスは kill_on_drop、一時ファイルは drop で消える。トレースには `stopped by the user`)、ステップの間 | `ai_chat/persistence.rs`、`ai_chat/ollama.rs`、`ai_chat/openai.rs`、`ai_chat/runtime.rs` |
| 止めたときは、画面に出ていた下書きを本文として保存し、状態は Stopped。ツールを呼んだステップの下書きは今までどおり取り消される | `ai_chat/runtime.rs` |
| 走っている間の送信の 409 は `{"error": "turn_in_progress"}` の JSON にした (画面が接続の失敗と見分けられるように) | `ai_chat/runtime.rs` |

### 確認

- `cargo test --lib` 719 件 (足したもの 3 件: 止められるのはターンを始めた人だけで、終わった後の stop は 404 / 100 ms ごとに流れる偽の OpenAI 互換のサーバーで、3 つ目のトークンで止めると、返答はそこまでで 2 秒より早く返る / 同じ偽のサーバーで会話のターンを走らせて止めると、保存された答えの行は流れたところまで (`t0t1t2…` で `t9` を含まない) で状態は Stopped、会話はすぐ次のターンを取れる)。clippy 0 件。
- 共有の dev でチャットを走らせると会話の行を書くので、実機では見ていない。画面の側 (段 2) はこの後。

## 共通部品 (段 14 のサーバー側)

| 何を作ったか | どこ |
| --- | --- |
| チャットのファイルの道具が行を切る規則を 1 つにした: 行は `\n` で終わり、`\r\n` は 1 つの終わり、単独の `\r` は行の中の文字 (`str::lines` と同じ)。`lines` (終わり無し)・`lines_with_endings` (終わりつき)・`line_spans` (バイトの位置)。read_file の番号・grep・edit_file_lines・編集の一致 (`edit_match`)・承認カードの差分が使う | `ai_chat/lines.rs` |

## PA-117・PA-118・PA-119 (low): 編集の曖昧一致で空行が増え、edit_file_lines の行番号が read_file とずれ、末尾の改行と先頭の字下げが消える

- PA-117: 曖昧一致 (字下げ違い・空白違いなど) は、窓の最後の行の改行の手前までを当たりにする。SEARCH も REPLACE も改行で終わると、REPLACE の改行とファイルに残る改行で 2 つになり、空行が 1 行増えた。
- PA-118: edit_file_lines は単独の `\r` でも行を切っていたので、そういう行のあるファイルでは、read_file / grep の見せた行番号と違う行を書き換えた。
- PA-119: write_file の本文は前後を trim していた (1 行目の字下げ・先頭の空行・末尾の改行が消える)。最終行を置き換えると、ファイルの末尾の改行が消えた。承認カードの差分は末尾の改行の違いを出さなかった。

| 何を変えたか | どこ |
| --- | --- |
| 曖昧一致の当たりでは、SEARCH が改行で終わっていれば REPLACE の末尾の改行を 1 つ外す (ファイルの改行が残る)。字下げの付け直しもその後の REPLACE に対して行う | `ai_chat/edit_match.rs` |
| read_file の番号・edit_file_lines・grep・一致の行・差分を `lines.rs` の規則にした | `ai_chat/fs_helpers.rs`、`ai_chat/grep_tool.rs`、`ai_chat/edit_match.rs`、`ai_chat/text_diff.rs` |
| write_file の本文 (提案のときと実行のとき) は trim せずにそのまま使う (`file_content_arg`) | `ai_chat/fs_helpers.rs`、`ai_chat/tools.rs`、`ai_chat/operations.rs` |
| 行の置き換えは、置き換えた範囲の最後の行が改行で終わっていれば、ファイルの最後の行でも改行を残す | `ai_chat/fs_helpers.rs` (`replace_line_range`) |
| 差分は、改行で終わらないテキストの最後の行を別の行として扱い、git と同じく `\ No newline at end of file` を添える | `ai_chat/text_diff.rs` |

### 確認

- `cargo test --lib` 729 件 (足したもの 5 件: 3 つの道具が単独の `\r` を同じに扱う / 字下げ違いで見つかった SEARCH と REPLACE がどちらも改行で終わっても空行が増えない / 単独の `\r` のあるファイルで read_file の 3 行目と edit_file_lines の 3 行目が同じ / 最終行の置き換えで末尾の改行が残り、無かったファイルには足さない、write_file の本文は字下げも改行もそのまま / 末尾の改行だけの違いが差分に出て、+1 −1 と数える)。どれも前のコードでは落ちる。clippy 0 件。
