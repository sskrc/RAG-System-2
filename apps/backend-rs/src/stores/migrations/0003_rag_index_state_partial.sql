-- 0003: rag_index_state が 'partial' を記録できるようにする (PA-95)
--
-- 索引の途中の段 (キャプション・OCR・文字起こし) が失敗したファイルを、今までは
-- 'ok' と記録していたので、そのファイルが書き換わるまで二度と索引し直されなかった。
-- 'partial' を足し、reconcile がしばらくしてからもう一度拾うようにする。
--
-- SQLite は CHECK を変えられないので表を作り直す。中身は索引の状態の記録
-- (派生の表) で、行はそのまま写す。0001 も同じ CHECK に書き換えてあるので、
-- 新しい DB では同じ形のまま作り直すだけになる。
CREATE TABLE rag_index_state_new (
    blob_id          TEXT    PRIMARY KEY,
    status           TEXT    NOT NULL CHECK (status IN ('ok', 'failed', 'partial')),
    indexed_at       INTEGER NOT NULL,
    indexed_size     INTEGER NOT NULL,
    indexed_mtime_ns INTEGER NOT NULL
);
INSERT INTO rag_index_state_new (blob_id, status, indexed_at, indexed_size, indexed_mtime_ns)
    SELECT blob_id, status, indexed_at, indexed_size, indexed_mtime_ns FROM rag_index_state;
DROP TABLE rag_index_state;
ALTER TABLE rag_index_state_new RENAME TO rag_index_state;
