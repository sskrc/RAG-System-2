# Web 検索のサムネイルを出して残す (2026-11-25)

調査と方針: `chat-search-thumbnails-2026-11-25.md` (research・plan)。

## きっかけ

チャットの Web 検索の画像が、一瞬出てから消えた。
サムネイルはエンジンの置き場に UUID の id で入るが、添付の配信は `file_*` の id しかエンジンに取りに行かず、404 になっていた。
画面は枠を先に描いてから、読み込みの失敗で外していた。

## 変えたこと

- **配信** (`chat_line.rs` の `fetch_server_file`): `file_` で始まらない id もエンジンの置き場に取りに行く。エンジンは持ち主と会話の両方で引くので、別の会話・別の利用者のものは見つからない。
- **保存**:
  - `TurnFiles::settle` は、検索のサムネイルもターンの `files` に載せる。カメラのフレームの印は今までどおり載せない。
  - `bring_in` は、サムネイルを同じ id のまま会話の添付に写す。答えの `thumbnail_id` で引け、エンジンの写しが消えた後も残る。
  - サムネイルは、ファイルのカードにも「取り込めなかった」の行にも出さない。
- **画面** (`ToolTraceView`):
  - 検索の画像の枠は、画像の `load` の後に描く。グリッドも、1 枚読み込めるまでは描かない。失敗した画像の枠は一度も出ない。
  - 隠した画像も読み込ませるため、遅延読み込み (`loading="lazy"`) をやめた。サムネイルは 320px の WebP で、1 回の検索で十数枚まで。

## 試験

- `a_search_thumbnail_of_the_engine_is_read_through_its_conversation`: 読めると `image/webp` で返る。同じ利用者の別の会話と、別の利用者には 404。
- `a_searchs_thumbnails_are_kept_under_their_own_ids`: 同じ id で添付になる。カードにも、取り込めなかった行にも出ない。
- `the_bytes_and_the_row_come_in_either_order`: `settle` がサムネイルも返す。
- 画面: `searchThumbnails.test.tsx`。読み込むまで枠もグリッドも隠れる。失敗した枠は消える。`lazy` でない。

## 残り

- この直しより前の会話のサムネイルは、エンジンの写しが消えると戻らない。枠は出ず、検索の行だけが残る。
- dev の実画面の確認はまだ (試験の利用者でログインできないため)。
