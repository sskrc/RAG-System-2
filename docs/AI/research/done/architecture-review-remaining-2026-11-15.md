# 設計の監査の残り: AR-107 の使われない pub (2026-11-15)

> **2026-11-24 に done へ** (`open-docs-cleanup-2026-11-24.md`、利用者の指示「今の状態が正しい・必要なものだけ・利用者の操作が要るものだけ残す」): AR-107 は行わない (`architecture-review-leftovers-remaining-2026-11-15.md`)。


[architecture-review-remaining-2026-10-26.md](../done/architecture-review-remaining-2026-10-26.md) の残り。AR-107 以外は全部入ったので、元の調査を `done/` に置き、残りをここに分けた。事実だけを書く (直し方は [architecture-review-leftovers-remaining-2026-11-15.md](../../plan/done/architecture-review-leftovers-remaining-2026-11-15.md))。

## AR-107 CI が見ていないもの: 使われない pub だけが残る

- 元の指摘の 8 つのうち、ai-worker の試験・モバイルの試験・ロックの整合・Python の依存の監査・shellcheck・ルートの対応・vite build は CI に入った (prs `architecture-review-ci-2026-10-18.md`・`architecture-review-uv-lock-2026-10-19.md`・`architecture-review-mobile-2026-10-19.md`・`architecture-review-ci-assets-2026-10-30.md`)。
- 残り: `scripts/dead-pub-scan.sh` は CI に足してあるが `continue-on-error: true` で、**fs クレートの使われない pub が 17 件**ある (2026-10-30 の数。一覧と、スクリプトが workspace の分割から組めなくなっていた経緯は [dead-pub-items-2026-10-30.md](dead-pub-items-2026-10-30.md))。0 件になるまで警告として出るだけ。
- rag-core (`core/`) の `pub` はこのスクリプトが見ない (絞ると fs が組めない)。
