# web_search が「AI-Router answered unavailable」で失敗する (2026-12-01)

利用者の指摘: 「WebSearch ツールでスペース区切りで検索するとエラーになる」。
原因の大部分は AI-Router の側で、調査は AI-Router のリポジトリの `web-search-engines-blocked-2026-12-01.md` (research) にある。
ここにはチャット (RAG-System) の側で分かったことを書く。直し方は [web-search-unavailable-2026-12-01.md](../../plan/done/web-search-unavailable-2026-12-01.md) (方針)。

## 1. 結論

**スペースは原因ではない。** AI-Router の SearXNG の検索エンジン (duckduckgo・google cse・brave) が、向こうのサイトに
429・CAPTCHA で止められ、結果が 0 件になると AI-Router が `unavailable` を返す。
1 語の検索は Wikipedia の infobox が付いて成功扱いになりやすいので、スペースを含む検索だけが落ちるように見える。

チャットの側で問い合わせ語を壊してはいない。`router_search_payload` (`chat/harness/src/searxng.rs`) は制御文字を空白にして
空白を 1 つにまとめるだけで、試験 (`灯台\n の歴史` → `灯台 の歴史`) もある。スペースを含む検索は同じ日に何度も成功している。

## 2. dev で見た失敗

`example-dev` の `ai_chat_messages.tool_trace` で、11-30 の web_search の失敗は 7 件、どれも
`web search failed: AI-Router answered unavailable`。`example-ai-router` の同じ時刻のログ 7 行
(`SearXNG found nothing for a search and some of its engines did not answer`) と 1 対 1 で合う。

## 3. チャットの側で分かったこと

- **1 回の web_search で AI-Router に 2 回頼む。** `run_web_search` は `general` の検索のあと、画像が 12 件に満たなければ
  `images` の検索をもう 1 回する。AI-Router はそれぞれ最大 3 頁を SearXNG に読みに行く。
- **待てという知らせが落ちる。** AI-Router は `unavailable` に `Retry-After: 5` を付けるが、
  `RouterSide::search` (`src/ai_chat/turns/services.rs`) はコード (`RouterFailure::of(..).code`) だけを返し、
  道具の結果は `retryable: true` だけを言う。モデルは 0.3〜1 秒あとに同じ検索を繰り返していた
  (`双葉湊音 紡乃世詞音` を 3 回)。繰り返しは止められたエンジンをさらに止めさせる。
- **モデルに理由が伝わらない。** 結果は `AI-Router answered unavailable` だけで、「検索エンジンが一時的に使えない」とも
  「言い換えても変わらない」とも言わない。モデルは語を変えて試し続けた。
