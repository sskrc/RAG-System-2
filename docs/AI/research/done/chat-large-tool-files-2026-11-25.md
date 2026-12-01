# チャットのツールが作った大きいファイルが会話に出ない (2026-11-25)

直し: `chat-large-tool-files-2026-11-25.md` (plan・prs)。dev の実画面の確認は、利用者の操作として `user-actions-2026-11-24.md` (U21) にある。

## 起きたこと

dev で `yt_dlp_download` に YouTube の動画を頼むと、ツールは成功したが、チャット欄に動画が出なかった。
利用者は「保存されていないか、表示されていない」と見て、3 回やり直した。

- `ai_chat_messages.tool_trace` の `yt_dlp_download` の `tool_result` は成功だった。
  - `generated` は `download.webm` (`video/webm`, 291,352,163 bytes, `file_cbec…`)。
  - 中身には「これらのファイルは、もう利用者の画面 (チャット欄) に出ています」とある。
- モデルは「ダウンロードしました。チャットのファイルとして保存されています」と答えた。
- エンジンの置き場 (`ai_chat_engine_files`) には 3 回分の `download.webm` があった。どれも同じ 291 MB で、`origin = output`、24 時間で消える。
- 会話の添付 (`ai_chat_attachments`) には、その答えのメッセージの行が 1 つも無かった。
- journal には 3 回とも `AI chat: a file the chat server made could not be taken in error=file_too_large` が出ていた。
- 前日の 50 MB の `download.webm` は添付に入っていた。

## どこで落ちたか

ツールが作ったファイルは、ターンの終わりに `chat_turn_files::bring_in` が会話の添付に写す。

- 写すときは、エンジンの `file_content` でファイルを丸ごとメモリに読んでいた。
- 上限は `MAX_BROUGHT_BYTES = 256 MiB` だった。291 MB はこれを超えたので `file_too_large` になった。
- 一方で、ツールが作ってよい大きさは別の数で決まる: `room_for_one` = 利用者の枠・置き場の枠・`ai_chat_engine_file_max_mb` (既定 512 MiB) の小さい方。
  - そのため 256〜512 MiB のファイルは、作れるのに会話には入らなかった。
- 取り込めなかったファイルは warn を出して飛ばすだけだった。
  - ツールの答えは既に「画面に出ています」とモデルに言っている。
  - 画面には何も出ず、利用者からは失敗が見えなかった。
- `tool_result_of` は、エンジンの id (`file_*`) の `generated` を、取り込みの前に消す。取り込みが無ければ、ツールの行にもファイルは出ない。

## 関係する数

| 数 | 既定 | 意味 |
| --- | --- | --- |
| `ai_chat_engine_file_max_mb` | 512 | エンジンの置き場の 1 ファイルの上限 (MiB) |
| `ai_chat_engine_files_total_mb` | 10240 | エンジンの置き場の全体 (MiB) |
| `ai_chat_files_max_bytes_per_user` | 20 GiB | 1 人の会話のファイルの合計 |
| `MAX_BROUGHT_BYTES` | 256 MiB | 取り込みでメモリに読む上限 (コードの定数) |
