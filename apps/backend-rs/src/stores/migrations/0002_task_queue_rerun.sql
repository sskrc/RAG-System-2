-- 0002: task_queue の重複排除と claim の並び順
--
-- rerun: 実行中 (running / waiting) のタスクと同じ id で enqueue されたときに立つ。
--        実行中の内容は古い可能性があるので、complete() は行を消さずに 1 回だけ
--        pending に戻す (efficiency-fixes-2026-09-19.md 段 1)。
-- idx_task_queue_claim_order: claim の `ORDER BY created_at, id` を索引順で読めるように
--        する。従来の idx_task_queue_claim は available_at の範囲条件が先に来るため
--        毎回 TEMP B-TREE でソートしていた (同 段 4)。
-- 旧索引は残すと planner がそちらを選び続ける (EXPLAIN で実測) ので落とす。
ALTER TABLE task_queue ADD COLUMN rerun INTEGER NOT NULL DEFAULT 0;
DROP INDEX IF EXISTS idx_task_queue_claim;
CREATE INDEX idx_task_queue_claim_order ON task_queue(status, queue, created_at, id, available_at);
