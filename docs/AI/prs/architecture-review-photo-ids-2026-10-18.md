# 写真とファイルの 1:1 を API に合わせ、クラスタの文字列の鍵を識別子から外した (段 P2、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 P2 (AR-79)。前の段: `architecture-review-photo-faces-2026-10-18.md`。

写真の行 (`photo_assets`) はファイルの ino を主キーにしていて、写真とファイルは 1:1 である。それでも API には「1 つのファイルに写真が複数ある」形が残っていた。

- `list_assets_by_file_uuid` と `list_assets_by_ino` は Vec を返し、呼ぶ側は for で回していた。
- `delete_assets_by_ino` と `delete_asset` は同じ関数で、asset_id という名前の引数で ino を引いていた。

顔のクラスタの識別子も 2 系統あった。数値の id と、文字列の cluster_key (`face_xxxx`) である。

- `cluster_ids` と `cluster_keys` が、要求・問い合わせ・SQL・応答に並んでいた。
- 自由文から `face=` を拾う `extract_face_keys` があった。
- search_rag は、人物名が検索語にあると `person=<名前>` と `face=<鍵>` の行を検索語に足していた。PA-309 のとおり、この行を持つ unit は無い。足した行は、ベクトルを検索語から遠ざけるだけだった。
- フロントは `cluster_ids` しか送っていない。

## 変えたこと

- 写真を引く所は 1 枚を返す。
  - ino で引く `get_asset`、ファイルの uuid で引く `get_asset_by_file_uuid` は前からある。Vec の 2 つを消した。
  - 写真のプレビュー (`files/:uuid/preview`)、ファイルの写真の詳細 (`photos/assets/by-file/:uuid`)、写真のイベントの削除が、Option を受ける。
- 削除は `delete_asset(ino)` の 1 つにした。
- クラスタの文字列の鍵は、識別子として使うのをやめた。
  - 写真の検索の要求 (`SearchPhotosRequest`)、写真の一覧の問い合わせ (`PhotoAssetQuery`) と SQL、人物 (`PhotoPerson`)、検索の応答 (`PhotoSearchResponse`) から `cluster_keys` を消した。
  - 共有の人物の要約、チャットの人物の JSON、人物の見える範囲の絞り込みからも消した。
  - `extract_face_keys` を消した。
  - search_rag は、検索語に人物の行を足さない (`expand_photo_people_query` を消した)。結果の `raw` から `expanded_queries` と `photo_people_matches` を消した。写真の人物で絞るのは search_photos の SQL の仕事である。
  - 顔とクラスタの `cluster_key` の欄は残した。名前の無いクラスタの表示名として、画面が使う。
- `effective_cluster_id.or(cluster_id)` (共有の人物の要約) は、生成列が両方を見ているので外した。
- フロントの型から `cluster_keys` を消した (人物、検索の応答、クラスタを人物として描く変換)。
- docs/AI_Chat.md の search_rag の説明を直した。

調査にあった「向きの更新が 2 回走る」は、もう 1 回になっていた (回転は `update_orientation` を 1 回呼ぶだけ)。

## 確かめたこと

- 全体の試験 (Rust 1574 件、フロント 1815 件)・clippy・tsc が通った。写真のイベントの削除の試験は、Option で同じことを確かめる。
- dev に入れて確かめた。
  - ファイルの写真の詳細 (`photos/assets/by-file/:uuid`) と写真のプレビュー (`files/:uuid/preview`) は、どちらも 200 だった。
  - 写真の検索で、人物の名前 (名前の無い人物の表示名) を打った。人物のチップが返り、写真は 19 枚。応答に `cluster_keys` は無い。
  - チャットの search_rag は、打った語のまま検索して 3 件を返した。
