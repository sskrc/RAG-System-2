# Web 検索の画像が一瞬出て消える (2026-11-25)

直し: `chat-search-thumbnails-2026-11-25.md` (plan/done・prs)。

## 起きたこと

チャットで `web_search` が走ると、結果の画像の枠と題が一瞬出て、すぐ消えた。利用者には「一瞬表示されて折りたたまれる」ように見えた。

## どこで落ちたか

- 検索のサムネイルは、ハーネスの `attach_thumbnails` (`searxng.rs`) が取りに行き、ターンの `chat_files` に置く。
  - id は自分で付ける UUID で、`file_*` ではない。結果の `images[].thumbnail_id` にその id が入る。
- チャットが fs に戻ってから (2026-11-20)、ターンの `chat_files` はエンジンの置き場 (`TurnFiles`) になった。
  - サムネイルはエンジンの置き場 (`ai_chat_engine_files`) にだけ入り、会話の添付 (`ai_chat_attachments`) には入らない。
  - `TurnFiles::settle` は、サムネイルをターンの `files` から外していた (`is_file` が false)。そのため、ターンの終わりの取り込み (`bring_in`) にも載らない。
- 画面は `thumbnail_id` を添付の URL で読む。
  - 添付の配信 (`serve_attachment`) は、添付に無い id をエンジンの置き場に取りに行く (`fetch_server_file`)。ただし `file_` で始まる id だけで、UUID は 404 になった。
  - 試験 `a_search_thumbnail_of_the_engine_is_read_through_its_conversation` で 404 を再現した。
- 画面 (`ToolTraceView` の `renderSearchImages`) は、枠と題を先に描き、画像の `error` で枠を外す。404 なので全部の枠が一瞬出てから消えた。
- dev の記録: `web_search` の答えには `thumbnail_id` が残っていたが、その会話の添付は 0 件で、サムネイルはエンジンの置き場にだけあった。
- エンジンの置き場のファイルは 24 時間で消える。取りに行けるようにしても、そのままでは翌日には消える。
