# 設計の監査の残り (2026-10-19)

[architecture-review-2026-10-10.md](../done/architecture-review-2026-10-10.md) の監査のうち、方針 [architecture-review-2026-10-16.md](../../plan/done/architecture-review-2026-10-16.md) の段が全部済んだ後 (2026-10-19) に残った項目。ID (`AR-n`) は元の監査のまま。

**2026-10-26 に、この文書のうち方針 [open-research-priority-fixes-2026-10-26.md](../../plan/done/open-research-priority-fixes-2026-10-26.md) の段 12・13 で直した AR-39・AR-48・AR-55 を、元の名前のまま `done/` に残し、残りの項目を [architecture-review-remaining-2026-10-26.md](../open/architecture-review-remaining-2026-10-26.md) に分けた。**
直した内容は [prs/open-research-priority-fixes-2026-10-26.md](../../prs/open-research-priority-fixes-2026-10-26.md)。下の本文は、直す前に書いた事実と根拠である。

2026-10-26 に確かめたこと:
- AR-39: `QDRANT_URL`・`QDRANT_API_KEY`・`RAG_COLLECTION_NAME` を読むのは、すでに `common/qdrant.rs` の `QdrantConfig::from_env` だけだった (番人 `each_variable_is_read_in_one_file` の名簿の例外も無い)。直す所は残っていなかった。
- AR-55: `/ai/status` の埋め込みのモデルは、すでに `EmbeddingSettings::from_env` から取っていて、DB の `ai_embedding_model` と env `AI_EMBEDDING_MODEL` も無かった。残っていたのは、状態の画面だけが見る固定のパス `native_binaries::llama_model_path` (ローカルの GGUF があればそれを出す) で、これを消した。
- AR-48: キューの一覧 (`enrich_queue_status`) は、すでに `TaskKind::ALL` の全部の種類 (`rag_repath` も) を返していた。直したのは、ダッシュボードが持っていた手書きの `INTERNAL_QUEUES` で、内部のキューかどうかを、サーバーが `QueueCounts.internal` として種類から決めて返す形にした。

## 設定

### AR-39 Qdrant の接続先を、いくつものモジュールがそれぞれ読む

- 分類: 複数経路 / 重さ: 低 / 確度: 確認済み
- 根拠: Qdrant の接続先 (`QDRANT_URL`・`QDRANT_API_KEY`・`RAG_COLLECTION_NAME`) を 4 か所が読み、末尾の `/` の扱いと既定値の持ち方が違う (`common/qdrant.rs`、`rag_index_worker/config.rs`、`status_payload.rs`・`service_health.rs`)。
- 影響: 読み方を 1 か所で直しても、ほかの読み手は古いまま残る。
- 過去の決定: 2026-10-17 に、ほかの env は読むファイルが 1 つになった (`common::deployment` ほか。番人 `each_variable_is_read_in_one_file` の名簿で、Qdrant の 3 つだけが段 L11 を待つ。prs `architecture-review-settings-2026-10-17.md`)。

## ジョブ基盤とワーカー

### AR-48 ダッシュボードの内部のキューの一覧に、rag_repath が無い

- 分類: 一時しのぎ / 重さ: 低 / 確度: 確認済み
- 根拠: ダッシュボードの内部のキューの一覧 (`Dashboard.tsx` の `INTERNAL_QUEUES`) に `rag_repath` が無く、モデルの段として「GPU 待ち」と出うる。
- 影響: キューの種類を 1 つ足すと、ダッシュボードの一覧を手で直す必要がある。
- 過去の決定: 2026-10-17 に、タスクの種類 (`TaskKind`)・段 (`Stage`)・キューの名前・payload を型にし、子タスクの結果も型 (`StageReport`、段ごとの `StageOutput`・`PhotoStageOutput`) にした。キューが自分で決めた失敗も、どの段のなぜの失敗かを持つ (prs `architecture-review-stage-results-2026-10-17.md`)。ダッシュボードは死活の方針の後に直す。

## AI・LLM

### AR-55 埋め込みのモデルの状態の表示が、別の決め方と DB の設定を残している

- 分類: 破綻・複数経路 / 重さ: 中 / 確度: 確認済み
- 根拠:
  - インデックス・検索・ベンチマークは、2026-10-16 から `common/embedding_native.rs` の `EmbeddingSettings::from_env` の 1 つで、モデルと llama.cpp の数値を決める (env `AI_EMBEDDING_NATIVE_MODEL` → 既定値)。
  - `/ai/status` (`ai_chat/status_payload.rs`) だけは、ローカルの GGUF → env → DB の `ai_embedding_model` → 既定値の自前の決め方と、既定値の文字列の写しを持つ。DB の `ai_embedding_model` (既定 `"BAAI/bge-m3"`) と env `AI_EMBEDDING_MODEL` は、これのためだけに残っている。
  - 「ローカルのファイルか HF の参照か」を決める判断がセットアップ (async-setup.sh) と `embedding_native.rs` (`-m` と `-hf` の選び分け) にある。
- 影響: 状態の画面に出るモデルの名前が、実際に使うものと違いうる。モデルを替えるとき (embeddinggemma2-vs-bge-m3-2026-10-08.md) に、状態の表示とセットアップを別に直す必要がある。
- 過去の決定: status_payload.rs は ai-liveness-polling-2026-10-16.md が作り直している最中なので、その後に `EmbeddingSettings` へ寄せ、DB の設定を消す (方針の段 Z12b)。
