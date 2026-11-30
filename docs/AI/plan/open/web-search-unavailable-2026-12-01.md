# web_search の unavailable: チャットの側の直し方の候補 (2026-12-01)

調査は [web-search-unavailable-2026-12-01.md](../../research/open/web-search-unavailable-2026-12-01.md)。
元の原因 (SearXNG のエンジンが止められる) の直し方は AI-Router のリポジトリの `web-search-engines-blocked-2026-12-01.md` (plan) にあり、
そちらが本筋。ここの段は、止められたときにチャットが事態を悪くしないためのもの。

**どれを採るかは利用者が決める。** 決まるまで着手しない。

| 段 | 何をするか | 代償 |
| --- | --- | --- |
| W1 | `unavailable` (と `rate_limited`) の道具の結果に「検索エンジンが一時的に使えない。言い換えても同じ」と書き、`Retry-After` を伝える (`retryable` は残す) | AI-Router の答えの `retry_after_seconds` を `RouterSide::search` から通す |
| W2 | 画像の 2 回目の検索をやめる、または `general` が失敗・空のときはしない | 画像の候補が減る |
| W3 | AI-Router が E4 (止められたことを別のコードで言う) を入れたら、その言い方に合わせる | AI-Router の版を上げてから |

## 進捗

| 段 | 状態 |
| --- | --- |
| W1〜W3 のどれを採るか利用者が決める | 未 |
