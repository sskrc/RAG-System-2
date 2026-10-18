# Qdrant のクライアントを 1 つにした (段 L11、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 L11 (AR-57)。前の段: `architecture-review-benchmarks-2026-10-18.md`。

Qdrant に要求を送るクライアントは 2 本あった。

- インデックスワーカーは `common::qdrant` を使わず、コレクションの作成・upsert・削除・payload の更新を自分で書いていた。PA-37 の upsert の分割 (`UPSERT_BATCH`) は、ワーカーの側にしか入っていなかった。
- `QDRANT_URL`・`QDRANT_API_KEY`・`RAG_COLLECTION_NAME` を、それぞれの既定値で読む所が 5 つあった。
  - ワーカーは末尾の `/` を落とさない。
  - AI の要約は、既定のコレクションを自分で持っていた。
  - 死活の確認 2 つは、キーを付けずに `/healthz` を読んでいた。

## 変えたこと

- `common::qdrant` を書き直した。
  - `QdrantConfig::from_env` が 4 つの変数を読む唯一の所。
  - `Qdrant` が唯一のクライアント。サポートのクライアント (redirect を追わない、SE-43) を持ち、どの要求にもキーを付ける。
  - 操作: 検索 (`query_points`・`query_point_groups`)・コレクションの作成と payload の索引 (`ensure_collection`、RAG の索引は `RAG_PAYLOAD_INDEXES`)・ベクトルの次元 (`collection_vector_size`)・upsert (`UPSERT_BATCH` ずつ)・フィルタでの削除と payload の更新・scroll (1 ページと全部)・件数・死活 (`health_request`)。
  - RAG のファイル単位: `replace_file_points` (upsert してから残りを消す、PA-37)・`file_points`・`set_file_payload`・`delete_file_points`・`has_vectors_for`。
  - 答えの読みは上限つき (`read_json_capped`・`read_error_body`)。security-leftovers の 44 の「Qdrant の応答は `json()`・`text()` のまま」は、これで無くなった。
- `AppContext::qdrant` に持たせた。
  - RAG と写真の検索、写真の検索のインデックス、RAG の見回り、AI の要約 (scroll)、計測 (写真のコレクションの次元)、死活の確認 2 つ (`/system/services` と `/ai/status`) が使う。
  - 死活の確認は `Probe::Qdrant` で、キーを付けて `/healthz` を読む。
- インデックスワーカーは、起動時に `Qdrant::from_env` を 1 つ作る。
  - `QdrantClient` と設定の 4 つの欄を消した。`AI_VECTOR_SIZE` (作るコレクションの次元) は残した。
  - `rag_index_worker/qdrant.rs` は、埋め込みの部分だけを `embedding.rs` に残した。
- 環境変数を 1 つのファイルで読む番人 (`each_variable_is_read_in_one_file`) の `NOT_YET` は、空になったので仕組みごと消した。
- 試験の `AppContext` の Qdrant は、何も聞いていない番地を指す。試験が dev のベクトルを読むことは無い。

### 削除で消えなかったベクトル

dev で確かめていて、Web でファイルを消してもベクトルが消えないことに気づいた。調査は [deleted-file-state-kept-2026-10-18.md](../research/done/deleted-file-state-kept-2026-10-18.md)。

- `TreeStore::uuid_in_use` (inode の行があるか) を `uuid_is_named` (inode に名前があるか) に替えた。RAG のイベントのワーカー・サムネイル・写真のプレビューの 3 つが使う。
  - `FileDeleted` に uuid が付くのは最後の名前が消えたときで、名前の無い inode の行は削除のスレッドか最後のハンドルが閉じるまで残る。
  - 行があるかを聞くと、ほぼ必ず「ある」になった。ベクトル・サムネイル・プレビューは、行が先に消えた回だけ消えていた。
- RAG の見回り (`rag_reconcile_worker`) に、逆向きの掃除を足した。
  - 最初の巡回と、その後 6 時間ごとに、Qdrant の点の uuid を全部読む (`Qdrant::rag_file_uuids`)。名前の無いファイルには `rag_delete` を積む (1 回に 1,000 件まで)。
  - イベントの後、`rag_delete` を積む前にプロセスが止まった分も、これで拾う。

## 確かめたこと

- 全体の試験 (Rust 1568 件)・clippy が通った。
  - common::qdrant の試験:
    - redirect を追わない。
    - upsert を分けてから残りを消す。どの要求にもキーが付く。
    - scroll はページをたどる。
    - グループの最初の 1 件を取る。
  - 足した試験:
    - ハンドルが inode を持っている間でも、最後の名前の削除で `rag_delete` が積まれる。名前のあるファイルには積まれない。
    - 掃除は名前の無いファイルの分だけを積む。
- dev に入れて確かめた。

  | 経路 | 結果 |
  | --- | --- |
  | 起動 | ワーカーがコレクションと payload の索引を確かめて始まった |
  | 死活 | `/system/services` と `/ai/status` の Qdrant が operational |
  | アップロード | テキストのインデックスが upsert された (2 点)。AI の要約が scroll で 2 点を返した |
  | チャット | `search_rag` が、上げたファイルを関連度 1.11 で返した |
  | 写真の検索 | 画像のベクトル (グループ検索) が 25 件、キャプションの検索も候補を返した |
  | 名前の変更 | payload の更新と、名前の単位の埋め込み直しが済んだ。要約の名前も新しくなった |
  | 削除 | `rag_delete` が積まれて点が 0 になった。画像のサムネイルとプレビューも消えた |
  | 掃除 | 最初の巡回で、名前の無いファイルの 17 件を消した。残りは 0 件 |
