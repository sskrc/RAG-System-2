# 埋め込みをバッチに分け、拡張子なしのバイナリをテキスト扱いしない (2026-09-24)

調査: [research/done/photo-search-embedding-starvation-2026-09-24.md](../research/done/photo-search-embedding-starvation-2026-09-24.md)

## 変えたもの

1. `workers/rag_index_worker/qdrant.rs` `EmbeddingRuntime::embed_texts`
   — 入力を `EMBEDDING_REQUEST_INPUTS` (= 16、`config.rs`) 件ずつ順に送る。llama-server の
   スロット 1 つを 1 ファイルが占有しなくなり、検索クエリはバッチの合間に割り込める。
   タイムアウトしたときに捨てられる仕事も 16 件分で済む。
2. `workers/rag_index_worker/ingestion.rs` `build_text_modality`
   — 拡張子なしで、先頭 1 KiB に NUL を含む (`common::util::is_text_content` が偽の) ファイルは
   チャンク化せず、`build_path_only_unit` のパス名ユニット 1 つにする。
3. `ai_chat/operations.rs` `execute_yt_dlp_operation`
   — ダウンロード 1 本で名前が指定され、その名前に拡張子がないときは、実ファイルの拡張子を付ける。

## 検証 (rag-system-dev)

- `rag-llama-embedding` / `rag-index-worker` / `rag-backend` を再起動したあと、問題の 2 件は
  `units=1 unit_types={"metadata":1}` → `complete`。
- インデックス作業を流したままでも、クエリ 1 本の埋め込みは 0.01〜1.6 秒で返る (修正前は 120 秒でタイムアウト)。
- チャット「船が写っている画像を探して」: `photo_search` の tool_start から結果まで 6 秒で 20 件、
  `present_files` まで進んで `done`。
