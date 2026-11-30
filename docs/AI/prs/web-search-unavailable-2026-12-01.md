# web_search: 検索の停止を「すぐ繰り返さない」失敗として伝え、何も見つからなければ画像を探さない (2026-12-01)

利用者の指示 (12-01): 「両方修正して最新版にしておいて」。web_search がスペース区切りの語で落ちるように見えた件
([web-search-unavailable-2026-12-01.md](../research/done/web-search-unavailable-2026-12-01.md) (research)、
[web-search-unavailable-2026-12-01.md](../plan/done/web-search-unavailable-2026-12-01.md) (plan))。
元の原因 (AI-Router の SearXNG のエンジンが止められていた) は AI-Router の側で直した (`web-search-more-engines-2026-12-01.md` (prs)。bing・yahoo を足した)。

## 変えたもの

- `chat/harness/src/searxng.rs`
  - `router_search_failure`: AI-Router の `unavailable` と `rate_limited` は `ToolError::final_error` にし、本文に
    「言い換えてもすぐは同じ。手元の情報で答え、ウェブ検索が今使えないと利用者に伝える」を足す。ほかのコードは今までどおり retryable。
    前は `retryable: true` だけで、モデルは 1 秒以内に語を変えて検索し直し、止められたエンジンをさらに止めさせていた。
  - `run_web_search`・`router_search_payload` は `ToolError` を返す (失敗の種類を運ぶため)。
  - 1 回目の検索の結果が空なら、画像の検索 (2 回目) をしない。
- `chat/harness/src/approval.rs`: 承認した検索のカードは、今までどおり失敗の本文を返す。
- 試験 `an_outage_of_the_search_is_final_and_nothing_found_asks_no_more` を足し、`a_search_goes_through_ai_router_when_it_says_so` の拒否の例を retryable のコードに替えた。

## 試験

- `cargo test -p ai-harness --lib`: 295 件通った。`cargo clippy -p ai-harness --all-targets` は警告なし。`cargo check --workspace --all-targets` も通った。

## dev と demo に入れたこと

- dev (`rag-system-dev`): 00:14 にインストーラの dev の段 (`/root/rag-container-install.sh --phase dev`、2 分 9 秒、終了コード 0)。
  走っているターンが 0 なのを見てから。`rag-backend`・`rag-index-worker`・`caddy`・`rag-frontend-dev` が active、起動後のログに error・panic なし。
- demo (`rag-system-demo`): 00:17 に `./async-setup.sh rag-demo.toml` (3 分 55 秒、終了コード 0。今回はメモリ不足なし)。
  `/api/fs/system/version` が `2087be16` (dirty なし)、`/api/fs/ai/chat/capabilities` で AI-Router と `search` が `up`、トップは 200。
- 本物のモデルでのチャットの web_search は、どちらでも試していない。SearXNG への直の問い合わせで、前に落ちた語が結果を返すことは見た (AI-Router の `web-search-more-engines-2026-12-01.md`)。
