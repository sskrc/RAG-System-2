# ツールが作ったファイルが、同じターンの中で見つからない (2026-11-25)

直し: `chat-made-files-mid-turn-2026-11-25.md` (prs)。

## 起きたこと

dev の会話 `be8da186-…` で、利用者は「YouTube の動画をルートのフォルダにダウンロードして」と頼んだ。

1. `yt_dlp_download` は成功した (`download.webm`、27 MB、`chat:file_e0d1…`)。
2. モデルは同じターンで `save_chat_files` (`ids: [file_e0d1…]`, `parent_path: /`) を呼んだ。「チャット欄にそのファイルはありません」で失敗した。`chat:` を付けて呼び直しても同じだった。
3. `list_chat_files` は「この会話には、まだファイルがありません」と答えた。
4. モデルは `search_files` や `run_code` でダウンロードし直そうとした。利用者が止めた。
5. 止めた後、ターンの終わりの取り込み (`bring_in`) で `download.webm` は会話の添付に入った。

## どこで食い違ったか

- エンジンのツール (`yt_dlp_download`・`generate_*`・`ffmpeg_convert` ほか) が作ったファイルは、まずエンジンの置き場にだけ置かれる。
- 会話の添付に写すのは、ターンの終わりの `turn_end` の後だけだった (`chat_turn_files::bring_in`)。
- fs の側のファイルの道具 (`save_chat_files`・`list_chat_files`・`read_file` の `chat:<id>`) は会話の添付を見る。そのため、同じターンの中では作られたファイルが見つからない。
- ツールの答えは、モデルに「これらのファイルは、もう利用者の画面 (チャット欄) に出ています」と言っていた。これも、ターンが終わるまでは事実でなかった。
- 画面も、ツールの行の `generated` から `file_*` の id を外していた (`tool_result_of`)。取り込みまでは配信されないためで、ファイルはターンの終わりの「files」のカードにまとめて出ていた。
