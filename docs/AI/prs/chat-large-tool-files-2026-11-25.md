# ツールが作った大きいファイルを会話に入れる (2026-11-25)

調査と方針: `chat-large-tool-files-2026-11-25.md` (research・plan)。

## きっかけ

dev で `yt_dlp_download` が作った 291 MB の動画が、チャット欄に出なかった。
ターンの終わりの取り込み (`bring_in`) が、ファイルを 256 MiB までしかメモリに読まず、`file_too_large` で黙って飛ばしていた。
一方でツールの答えは、モデルに「もう画面に出ています」と言っていた。

## 変えたこと

- **取り込みはファイルのままコピーする。**
  - エンジンに `Line::file_path` を足した。会話のファイルが置き場のどこにあり、何バイトあるかを返す (持ち主と会話で絞る)。
  - 会話の置き場には `PoolChatFiles::copy_in` を足した。`fs::copy` でコピーし、メモリには読まない。
    - ディスクの空きの床 (SE-58) は、書く前に大きさで確かめる。`write_bytes` と同じ `place` を通る。
    - 大きさが合わないコピーは消す。
  - `MAX_BROUGHT_BYTES` (256 MiB) は消した。上限は、エンジンが作るときの `room_for_one` だけになった。
  - エンジンのファイルは写すだけで、動かしもリンクもしない。
- **取り込めなかったファイルは画面に出す。**
  - `bring_in` は、取り込めなかったものを理由とともに返す。
  - チャット欄には `tool_error` の行 (`files`・「会話のファイル」) として出し、答えの記録にも残す。
  - 画面は `files` の行を「N 件の呼び出し」に畳まない (`isPlainLine`)。
- **1 ファイルの上限を 5 GiB にした** (利用者の指示)。`ai_chat_engine_file_max_mb` の既定を 512 から 5120 にした。
  - 書き換えた場所: 設定 (`settings.rs`)、`FilesConfig::in_dir`、`docs/settings-reference.toml`、`setup/host/10-settings.sh`、`settings.generated.ts`。

## 試験

- 既存の `files_go_to_the_engine_and_what_its_tools_made_comes_back` が、コピーの経路で通る。
- `a_made_file_that_does_not_come_is_said_on_the_screen`: 来なかったファイルが `tool_error` で画面と記録に出る。
- `the_engine_tells_where_a_file_of_the_conversation_lies`: 本物のエンジンで、場所と大きさが合う。同じ利用者の別の会話や、別の利用者には見つからない。
- `an_attachment_keeps_the_disks_floor`: 床の試験も通る。
- 画面: `never folds the line of the files the turn took in, or could not`。

## dev

- release の `fs` を作り直して再起動した。
- `backend.env` と設定 DB (`system_config.db` の `settings`) の `ai_chat_engine_file_max_mb` を 5120 にした。設定 DB に 512 が保存されていて、env より優先されていた。
- **実画面の確認はまだ。** ログインに使う試験の利用者のパスワードが手元から消えていたため。
  - 291 MB の動画のダウンロードを一度流し直せば確かめられる。
  - 前の 3 回のダウンロードは、遡っては会話に入らない (取り込みはターンの終わりにだけ走る)。エンジンの置き場の写しは 24 時間で消える。

## 残り

- 会話を通さずにフォルダへ直接置く経路: `chat-tool-output-to-folder-2026-11-25.md` (plan/open、利用者の判断待ち)。
