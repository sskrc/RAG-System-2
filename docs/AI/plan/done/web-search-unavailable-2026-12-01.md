# web_search の unavailable: チャットの側の直し方の候補 (2026-12-01)

調査は [web-search-unavailable-2026-12-01.md](../../research/done/web-search-unavailable-2026-12-01.md)。
元の原因 (SearXNG のエンジンが止められる) の直し方は AI-Router のリポジトリの `web-search-engines-blocked-2026-12-01.md` (plan) にあり、
そちらが本筋。ここの段は、止められたときにチャットが事態を悪くしないためのもの。

12-01 に利用者の指示 (「両方修正して最新版にしておいて」) で W1・W2 を入れた。W3 は行わない。入れたものは [web-search-unavailable-2026-12-01.md](../../prs/web-search-unavailable-2026-12-01.md) (prs)。

| 段 | 何をするか | 代償 |
| --- | --- | --- |
| W1 | `unavailable` (と `rate_limited`) の道具の結果に「検索エンジンが一時的に使えない。言い換えても同じ」と書き、`Retry-After` を伝える (`retryable` は残す) | AI-Router の答えの `retry_after_seconds` を `RouterSide::search` から通す |
| W2 | 画像の 2 回目の検索をやめる、または `general` が失敗・空のときはしない | 画像の候補が減る |
| W3 | AI-Router が E4 (止められたことを別のコードで言う) を入れたら、その言い方に合わせる | AI-Router の版を上げてから |

## 進捗

| 段 | 状態 |
| --- | --- |
| W1 | ✅ `unavailable`・`rate_limited` は `Failure::Final` にし、「言い換えてもすぐは同じ。手元の情報で答え、ウェブ検索が今使えないと利用者に伝える」と書く。`Retry-After` の秒は伝えない (モデルには待つ手段が無く、言っても繰り返しは減らない) |
| W2 | ✅ 1 回目の検索が何も見つけなかったときは、画像の検索をしない |
| W3 | 行わない。AI-Router は E4 (止められたことを別のコードで言う) を行わないと決めた (AI-Router の `web-search-engines-blocked-2026-12-01.md` の plan) |
