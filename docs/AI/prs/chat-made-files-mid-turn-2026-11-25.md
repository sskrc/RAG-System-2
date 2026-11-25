# ツールが作ったファイルは、そのツールが終わった時点で会話に入れる (2026-11-25)

調査: `chat-made-files-mid-turn-2026-11-25.md` (research/done)。

## きっかけ

「ダウンロードしてルートに置いて」と頼むと、`yt_dlp_download` の直後の `save_chat_files` が「チャット欄にそのファイルはありません」で失敗した。
ツールが作ったファイルが会話に入るのは、ターンの終わりだけだったため。
利用者の指摘のとおり、ファイルはツールが終わった時点で入るべきだった。

## 変えたこと

- `chat_turn.rs` の `Reading::take_in_made`: エンジンの `tool_end` を画面に渡す前に、その呼び出しが作ったファイルを会話に取り込む。
  - 対象は、`generated` と、カードを通った呼び出しの `operation_result.generated` にある `file_*`。
  - 取り込みは `bring_in` (ファイルのままコピー) と同じ道。エンジンの id は `server_file` として添えるので、モデルが言う `chat:file_*` で引ける。
  - 呼び出しの行の `generated` は、会話の id に書き換える。ファイルは、作ったツールの行にすぐ出る。カードを通った呼び出しは、`operation_result` の分を行の `generated` にも載せる。
- ストリームの読み手は、取り込みが終わってから次の出来事 (同じターンの道具の呼び出し) を処理する。そのため、`save_chat_files`・`list_chat_files`・`read_file` から、すぐ見つかる。
- ターンの終わりの `files` は今までどおり取り込む。もう入っているものは飛ばすので、二重にならない。途中で入らなかったものは、ここでもう一度試し、だめなら「会話のファイル」の失敗の行で言う。

## 試験

- `a_made_file_is_the_conversations_as_its_call_ends`:
  - カードを通った `yt_dlp_download` の直後の `list_chat_files` が `download.webm` を答える。
  - 呼び出しの行の `generated` が会話の id になっている。
  - ターンの終わりの `files` で二重にならず、「files」のカードも出ない。
- `fs` の `ai_chat` の試験 329 件、clippy。

## 残り

- 会話を通さずにフォルダへ直接置く経路: `chat-tool-output-to-folder-2026-11-25.md` (plan/open、利用者の判断待ち)。
  - 今回の直しで、「ダウンロードしてフォルダに置いて」は `yt_dlp_download` → `save_chat_files` (カード) の 2 段で通る。
