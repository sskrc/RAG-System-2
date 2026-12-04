# チャットの添付の数・読み取りの確認・会話ごとの場所 (2026-12-04)

Issue #27・#24 (1)・#28 の直し。判断は `github-issues-19-30-2026-12-04.md` (plan)、事実は同じ名前の research にある。

## #27 添付の数の上限を外した

利用者が最初に当たっていたのは、画面の「画像は 4 枚まで」だった。ほかに、数の上限 32 が 3 か所にあった。
モデルは会話のファイルを要るときに道具で読む。直に見せる画像は今のターンの 8 枚まで (`MAX_SHOWN_PICTURES`) なので、
添付を増やしても、モデルの入力は膨らまない。そこで、数の上限は全部外した。

- 画面 (`chatAttachments.ts`): `MAX_IMAGE_ATTACHMENTS` と、断りの `extraImageIgnored` を消した。
  リクエストに入れる大きさ (合計 24 MiB) を超える画像は、今までどおり先に送る。
- サーバー:
  - `attachments.rs` の `MAX_ATTACHMENTS_PER_REQUEST` を消した (断りの `TooMany` も)。
  - `uploads.rs` の送信を待つ件数 `MAX_STAGED_UPLOADS` を消した。`staged_held` は件数を数えなくなった。
  - 契約の `turn_api.rs` の `MAX_FILES` を消した。本文の上限 (`MAX_TURN_BODY_BYTES`) が抑える。
- 残したもの:
  - 1 件の大きさ。
  - リクエストに入れる合計 (32 MiB)。
  - 同時に送れる 3 件。
  - 利用者ごとのチャットのファイルの枠 (`AI_CHAT_FILES_MAX_BYTES_PER_USER`)。これが「チャットの上限」になる。
- 試験: 上限を確かめていた試験を、上限が無いことを確かめる形に直した (`attachments.rs`・`chatAttachments.test.ts`)。
  `request.rs` と `uploads.rs` の試験から、数の上限の行を消した。
