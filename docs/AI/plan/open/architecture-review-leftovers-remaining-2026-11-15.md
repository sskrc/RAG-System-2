# 設計の監査の残り: AR-107 の使われない pub (2026-11-15)

元 (済んだ分): [architecture-review-leftovers-2026-10-30.md](../done/architecture-review-leftovers-2026-10-30.md)。調査: [architecture-review-remaining-2026-11-15.md](../../research/open/architecture-review-remaining-2026-11-15.md) と、事実の一覧 [dead-pub-items-2026-10-30.md](../../research/open/dead-pub-items-2026-10-30.md) (17 件)。

14 項目のうち 13 は済み (AR-8・AR-110 は行わない)。残るのは AR-107 の「CI が使われない pub を見ていない」の、**指摘を 0 件にして CI の `continue-on-error: true` を外す**ことだけ。✅ は検証が通ってから付ける。

| 番号 | 内容 | 依存 | 状態 |
| --- | --- | --- | --- |
| AR-107-a | `scripts/dead-pub-scan.sh` の指摘 (fs クレート `apps/backend-rs/src` の 17 件。2026-10-30 の数。その後に AI を RAG-System から消したので、数と中身は**先に流し直して確かめる**) を、1 件ずつ「消す」「`#[cfg(test)]` に入れる」「使う」のどれにするか決めて直す。判断が要るのは、テストからだけ使われるもの (`task_queue_store` の `claim`・`claim_many`・`peek` ほか) と、将来の用意として置かれたもの (`storage/drive.rs` の `quota`・`statfs`・`AboutResponse`・`StorageQuota`) | | |
| AR-107-b | 0 件になったら `.github/workflows/ci.yml` の dead-pub の step の `continue-on-error: true` を外す。CI は Actions の課金で今は動かないので、**手で `scripts/dead-pub-scan.sh` が終了コード 0 を返すこと**を確かめる | AR-107-a | |

rag-core (`core/`) の `pub` は、絞ると fs が組めないので、このスクリプトは見ない (core の死蔵は別の問題として残る)。
