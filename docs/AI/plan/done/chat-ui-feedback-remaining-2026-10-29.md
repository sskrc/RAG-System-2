# チャットの使い勝手の指摘の残り: 会話のファイル (2026-10-29)

[chat-ui-feedback-2026-10-29.md](../done/chat-ui-feedback-2026-10-29.md) (plan) から、ユーザーの判断待ちの U6 を分けた。事実は [chat-ui-feedback-remaining-2026-10-29.md](../../research/done/chat-ui-feedback-remaining-2026-10-29.md) (research) の 1。

## 進捗

| 段 | 内容 | 状態 |
| --- | --- | --- |
| U6a | モデルが、会話のファイル (利用者の添付と AI が作ったもの) を id 付きで知る。利用者の添付にも id を付けて伝える (`prompt.rs` の `request_message_content`)・最近のものの一覧を渡す・新しい道具 `list_chat_files` (名前・種類・id・大きさ・誰が作ったか)。Web 検索のサムネイルは入れない | ✅ `cargo test -p fs --lib ai_chat` (`chat_files`・`persistence`・`prompt` の試験) |
| U6b | `chat:<id>` を読む口を 1 か所 (`ai_chat/chat_files.rs`) に作り、`read_file`・`inspect_file`・`image_upscale`・`ffmpeg_convert`・`separate_audio`・`media_transcript`・`video_frames`・`run_code` の入力が全部それを使う。入力が会話のファイルで保存先を言われなければ、出力も会話のファイルにする。持ち主と会話を確かめ、読むだけ | ✅ `chat_file_jobs`・`separation`・`run_code` の試験 (別の利用者・別の会話・会話なしを断る。出力が会話のファイルになる)。全件 `cargo test -p fs --lib` は既知の 2 件以外が通る |
| U6c | 画面: 会話の各ファイルに「フォルダに保存」(`PathPickerModal` でフォルダを選ぶ)。`save_chat_files` が利用者の添付も受ける | ✅ vitest (`messageAttachments`)・tsc・eslint・e2e `file-saves-into-a-folder` (保存の POST・結果の文・403 の文)。バックエンドは `chat_files` の試験 |
| U6d | 文書: `docs/ai-features.md` と prs | ✅ [chat-files-2026-10-30.md](../../prs/chat-files-2026-10-30.md) |

## 決まった形 (2026-10-30、ユーザーが (A) を選んだ)

- 会話の添付は、利用者のものも AI のものも同じ「会話のファイル」。モデルには最近のものの一覧 (名前・種類・id) を渡し、`list_chat_files` で全部を引ける。Web 検索のサムネイル (`search-thumbnail-<n>.webp`) は会話のファイルに入れない。
- 読む側の道具 (`read_file`・`inspect_file`・`image_upscale`・`ffmpeg_convert`・`separate_audio`・`media_transcript`・`video_frames`・`run_code` の入力) が、パスの代わりに `chat:<id>` を受ける。サーバーが持ち主を確かめて添付の実体を読む (読むだけ)。`chat:<id>` を読む口は 1 か所にする。
- 入力が会話のファイルで、保存先を言われなければ、出力も会話のファイルにする。
- 本 FS へは、画面の各ファイルの「フォルダに保存」(フォルダを選ぶ) と、モデルの `save_chat_files` (利用者の添付にも使えるようにする) で、利用者が選んだときだけ写す。

## 選んだときの材料 (2026-10-29)

### U6. 会話のファイルを 1 つにまとめる

調査の 1 のとおり、利用者の添付と AI が作ったものは、置き場所は同じ添付の表なのに、モデルへの見え方が違い (利用者の添付には id が無い)、どちらも媒体の道具の入力にならない。案は 3 つ。

- **(A) 会話のファイルを 1 つの一覧にし、道具が `chat:<id>` を受ける。**
  - 会話の添付は、利用者のものも AI のものも同じ「会話のファイル」。モデルには最近のものの一覧 (名前・種類・id) を渡し、`list_chat_files` で全部を引ける。
  - 読む側の道具 (`read_file`・`inspect_file`・`image_upscale`・`ffmpeg_convert`・`separate_audio`・`media_transcript`・`video_frames`・`run_code` の入力) が、パスの代わりに `chat:<id>` を受ける。サーバーが持ち主を確かめて添付の実体を読む (読むだけ)。入力が会話のファイルで、保存先を言われなければ、出力も会話のファイルにする。
  - 本 FS へは、画面の各ファイルの「フォルダに保存」(フォルダを選ぶ) と、モデルの `save_chat_files` (利用者の添付にも使えるようにする) で、利用者が選んだときだけ写す。
- **(B) 最初から本 FS に置く。** 会話ごとのフォルダ (例: `/AI チャット/<会話名>/`) に、上げたものも作ったものも本物のファイルとして置く。道具は今のままパスで使え、エクスプローラ・プレビュー・共有もそのまま使える。代わりに、RAG のインデックス・写真の解析・サムネイルの作成がそのフォルダにも走り (除外を足す必要)、会話を消したときにフォルダを消すかを決める必要があり、貼っただけのスクリーンショットも SMB・WebDAV・バックアップに出る。
- **(C) (A) に、利用者ごとの設定「チャットのファイルを自動でフォルダに保存」を足す** (既定は切)。

**推奨: (A)。** チャットのファイルは使い捨てが多く、本 FS は利用者が整えるライブラリなので、自動で混ぜるとインデックスと一覧を汚す。(A) なら、会話の中ではどの道具にも渡せ、残したいものだけを 1 回の操作で本 FS に移せる。(B) の利点 (道具がそのまま使える) は、`chat:<id>` を読む口を 1 か所に作れば (A) でも得られる。自動で残したい人がいれば (C) を後から足せる。
