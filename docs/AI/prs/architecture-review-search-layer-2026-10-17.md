# 写真の検索と RAG の検索を search/ の層にした (段 H7c、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 H7 (AR-5)。前の段: `architecture-review-app-context-2026-10-17.md`。

写真の検索の本体 (3 つの検索器と順位の融合、絞り込みの SQL、可視性) は `api/photos/search_unified.rs` にハンドラと一緒にあり、チャットのツールもそこを呼んでいた。写真の検索のテキストの検索器は、チャットの `ai_chat::rag_search` の RAG 検索を呼んでいた。チャットは写真の検索を使うので、api → ai_chat → api の写真、という輪になっていた。

## 変えたこと

- 層に `search` を足した (services の上、workers の下)。層の検査の並びは common・stores・storage・fsops・services・search・workers・ai_chat・vfs・api・bootstrap。
- `search::photos`: 写真の検索の本体を `api/photos/search_unified.rs` から移した。検索器ごとの足切り・RRF・`SearchScope`・`run_page`・`ranked_assets`・`filtered_newest_first`・SQL のページング・clip とテキストと語の検索器・文字起こしの時刻、それに要求の型 (`SearchPhotosRequest`・`GpsBoundsRequest`) と、名前から人を引く `resolve_people_from_query`。
  - 失敗は `SearchError` (検索しない問い・読めない索引・内部) で返し、api は `From<SearchError> for AppError` で 400・503・500 に変える。チャットは文に変える。
  - `AppContext` を受ける。api の `search_unified.rs` には、所有者と共有の検索のハンドラ、共有の範囲を作る `shared_page`、字幕の時刻のハンドラだけが残った。
- `search::rag`: チャットの `rag_search.rs` から、RAG 検索の本体 (問いの変種・密と語の得点・現在の名前の投影・ファイルへのまとめ・写真の検索器の入口 `rag_search_photo_scored_uuids`) を移した。チャットの `search_rag` ツール (問いの数の上限・モデルへの文面) は ai_chat に残った。
- `services::photo_visibility`: 写真・人・顔のクラスタ・人のグループが誰に見え、誰が変えられるかの述語 (と、カタログの問いの SQL の門) を `api/photos/visibility.rs` から移した。404・403 を返す `require_*` は api に残った。
- 小さな文字列の形 (`normalize_whitespace`・`trim_text`・`normalize_virtual_path`) を ai_chat から `common::text` へ。検索とチャットが使う。
- `AppContext` を `Clone` にした (欄は全部ハンドル)。RAG の得点付けを blocking のスレッドへ移すとき写す。
- 層の検査の `NOT_YET` から、チャットの `rag_search.rs` と `tools.rs` が外れた。

## 確かめたこと

- 全体の試験 (Rust 1516 件)・clippy・バイナリの check・層の検査が通った。AI のクライアントの番人は、clip に AI のクライアントを渡すファイルを `search/photos.rs` に直した。
- dev: 写真の検索 (言葉「海」、`?debug=1`) が 3 件を返し、検索器は clip・text (RAG)・lexical がそろって答え、落ちたものは無かった。長すぎる問いは 400。写真モードの共有の検索も 3 つの検索器で答えた。
