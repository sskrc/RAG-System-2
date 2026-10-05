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

## PA-198 (medium)・PA-200 (medium)・PA-250 (low): チャットの音声・動画の扱い

- PA-198: read_file / open_original_file は拡張子だけで音声・動画と決め、`go.mod`・`.dts`・TypeScript の `.ts` などのテキストの中身の代わりに「音声」の概要を返した。
- PA-200: 文字起こしの無い 1 時間を超えるファイルを media_transcript で読み進めると、続きのページのたびに最大 1 時間ぶんを Whisper で起こし直した (区間の結果を持たない)。
- PA-250: 長さが取れないファイル (ブラウザの MediaRecorder で録った WebM など) では上限が効かず、全体を Whisper に送った。

| 何を変えたか | どこ |
| --- | --- |
| 拡張子が音声・動画のときは、ffprobe で流れを確かめ、映像 (カバー画像でない) か音声の流れがあるものだけを音声・動画として扱う (`media_kind_from_probe`)。無ければ今までどおりテキストとして読む | `ai_chat/media.rs` |
| 上限より長いか長さの分からないファイルは、上限の倍数で区切った決まった区間を 1 つずつ起こし、その区間を 6 時間 (最大 32 区間) 覚えて、同じ区間の中のページで使い回す。鍵はファイルの中身 (保存されたファイルなら大きさと mtime) | `ai_chat/media.rs` (`section_cache`) |
| 長さの分からないファイルは、区間と同じく `-t` で上限まで取り出す。取り出した音声が上限より短ければファイル全体だったので、全体の文字起こしとして保存する | `ai_chat/media.rs` (`run_whisper` は取り出した長さも返す) |
| 区間が頼まれた範囲より手前で終わるときは、続きの start を道具の結果に添える | `ai_chat/media.rs` |
| 文字起こし用の音声の取り出し (ffmpeg) を共通のランナーに通した (30 分で止める、ゲートの枠は ffmpeg が終わるまで持つ)。`.output()` のままで、時間の上限も kill も無かった (段 11 の型の取り残し) | `common/transcription.rs` |

### 確認

- `cargo test --lib` 735 件 (足したもの 2 件: 本物の ffprobe で、TypeScript の `.ts` には概要を返さず、生成した WAV には「音声」の概要を返す / 偽の whisper サービスと上限 2 秒で、5 秒の WAV は [0,2) [2,4) [4,5) の区間で起こされ、同じ区間の 2 ページ目は whisper を呼ばず、パイプに書いて長さの無い 3 秒の WebM は最初の 2 秒だけ、上限 10 秒なら全体として保存されて次は保存済みから読む)。clippy 0 件。
- 共有の dev でチャットを走らせると会話の行を書くので、実機では見ていない。

## PA-284 (low): 送信の直後に停止・編集すると「接続に失敗しました」が出る

handleSend の catch は中断を `AbortError` の名前でしか見分けていなかった。応答のヘッダが返る前 (リクエストの本文を送っている間) に止めると、`apiFetch` が中断を `ApiError(kind='canceled')` に変えるので中断と認識されず、吹き出しが「エラー: AI サービスへの接続に失敗しました。」になった。生成中の編集では、1 つ前の返答の本文がこの文で置き換わった。

| 何を変えたか | どこ |
| --- | --- |
| catch の中断の判定を `isAbortLike(err)` (段 15 の PA-242 で作ったもの) にする | `components/AIChat/AIChat.tsx` |

### 確認

- eslint・tsc (AIChat.tsx) 0 件。
- 実画面 (headless Chrome、`/api/*` は CDP と `window.fetch` の差し替えで模擬し、共有の dev には書かない): 応答のヘッダを返さない `POST /ai/chat` を送り、停止を押すと「生成を停止しました。」が出て「接続に失敗」は出ない。直す前のコードで同じ手順を通すと「接続に失敗」が出ることも確かめた。

## PA-90 (medium)・PA-135・PA-136 (low): 起動時のベンチの待ち・接続先・失敗の保存

- PA-90: OCR のベンチも顔のベンチも、同じ「準備ができたか」を使い、OCR と顔の両方がそろわないと待ち続けた。顔を切った構成では OCR のベンチも、待ちの上限 (15 分) の後に失敗した。
- PA-135: OCR と顔のベンチの接続先は、設定画面のエンドポイントの表ではなく環境変数から決めていた。再利用の署名にも URL が入っていなかった。
- PA-136: 一時的に失敗したベンチの結果も「complete」として保存され、再起動をまたいで 7 日間使い回された。

| 何を変えたか | どこ |
| --- | --- |
| 待つのは部品ごと (`WorkerPart`: OCR は OCR、顔は顔、写真の埋め込みはワーカーが応えること) | `ai_chat/startup_benchmarks.rs` |
| OCR・顔・CLIP の接続先は、バックエンドのほかの所と同じく設定 (DB) の表から引く (`ai_worker_url`)。再利用の署名に 3 つの URL を入れた | 同上 |
| 有効な項目に失敗のある結果は表示するが保存しない (`has_failed_item`)。次の起動でやり直す | 同上 |

### 確認

- `cargo test --lib` 738 件 (足したもの 3 件: 顔が disabled でも OCR とワーカーは ready、顔は ready でない / 設定の表に入れた yomitoku と face の URL がそのまま接続先になる / 有効な項目の失敗があれば保存しない、無効な項目の失敗は数えない)。clippy 0 件。全体の実行では、負荷の高い間に時間制限のあるコードの実行のテストが 1 度落ち、単独では通った (2.4 秒)。
