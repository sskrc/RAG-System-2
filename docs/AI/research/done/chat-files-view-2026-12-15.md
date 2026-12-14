# AI の会話のファイルだけを見る画面 (2026-12-15)

利用者の依頼 (2026-12-15): 「AI の会話ファイルだけを見れるような機能が欲しい。アップロードしたものと、生成物が別々でみれる、
時系列で見れる。などを切り替えられるとよい。ビュワーやデザインはエクスプローラー部と共通の感じで」。

方針は [chat-files-view-2026-12-15.md](../../plan/done/chat-files-view-2026-12-15.md)、修正は [chat-files-view-2026-12-15.md](../../prs/chat-files-view-2026-12-15.md)。

## 会話のファイルは何か

- 行は `ai_chat_attachments` (メッセージ `message_id` ごと、`position`・`kind`・`name`・`mime`・`size`・`created_at`・`server_file`)。
  会話 (`ai_chat_sessions.owner_uid`) → メッセージ (`ai_chat_messages`、`role`・`stashed_in`) → 添付、とたどれば、利用者の
  会話すべてのファイルを 1 つの問い合わせで出せる。今は会話 1 つずつ (`ChatStore::list_session_files`、道具
  `list_chat_files` が使う) しか無く、会話をまたぐ一覧も、それを出す API も無い。
- 誰が出したかはメッセージの `role`: 利用者 (`user`) のメッセージの行は利用者が添付したもの、ほかは道具・モデルが作ったもの
  (`list_session_files` の `made_by` と同じ分け方)。
- ファイルでない行が 2 つある (`ai_host_contract::chat_files::is_file`): 名前が `search-thumbnail-` で始まる行 (検索の
  サムネイル) と、MIME が `application/x-camera-frame` の行 (カメラを共有した印。バイトが無い)。
- `stashed_in` のあるメッセージ (やり直しで退けた枝) の行は、今の会話の行ではない (`list_session_files` も除く)。
- バイト: 送られた添付 (小さな文字・画像を含む) は `ChatFiles::write_bytes` で会話のディレクトリに書かれる
  (`persistence.rs` の `record_attachments`)。アップロード (録音・大きな文書) は `file_staged_upload` で同じ所へ。道具の
  ファイルも同じ。読むのは `GET /api/fs/ai/chat/sessions/:session_id/attachments/:attachment_id` (`serve_attachment`)
  で、会話と持ち主の両方で見つける (chat-file-isolation-2026-11-20.md)。会話の無い道は無い。画像は `?preview=1` で軽い絵。
- 会話のファイルでないもの: アップロードしたが送らなかったもの (`uploads` の段に置かれたまま)、道具が見せた・保存した
  エクスプローラーのファイル (`presented_files`。エクスプローラーにあるので、エクスプローラーで見る)。

## 画面

- エクスプローラーの一覧 (`FileList`)・格子 (`FileGrid`) は `Inode` の列を描く。共有のページ (`SharedView.tsx`) が、
  エクスプローラーの行でないもの (共有の項目) を `Inode` の形にして (番号は並びの順、`thumbnail_url`・`content_url` は
  共有の道) 同じ部品で描いている。
- `Thumbnail` は `thumbnail_url` が無いと、`file_uuid` からエクスプローラーのサムネイルの道を引く。会話のファイルの id で
  引くと見つからない。一覧・格子は `file_uuid` が空の行にサムネイルを出さない (アイコンだけ)。
- 会話のファイルを開くのは `RagAttachmentPreview` (`FullPreviewOverlay` に `detachedFile`: バイトだけ、書き戻さない)。
- チャットの部品 (`src/chat`) はアプリのコード (エクスプローラーの部品) を読めない。アプリの部品は `ChatHost` で渡す
  (`AttachmentPreview`・`BackLayer` など)。チャットのページは `RagSystemChat` (アプリ) が `AIChat` を包む。
- 同期: 利用者ごとの流れ (`lib/userNews.ts` の `watchUserNews`) がチャットの変化 (`messages`・`turn_ended`・`deleted` など)
  を言う (chat-live-sync-2026-12-15.md)。
