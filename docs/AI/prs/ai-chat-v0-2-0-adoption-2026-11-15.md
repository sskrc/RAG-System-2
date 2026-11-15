# ai-chat v0.2.0 を取り込み、チャットとの接続を RAG-System の持ち物にする (S2c・U4b、2026-11-15)

方針は AI-Router のリポジトリの `ui-kit-dissolution-2026-11-14.md` (U4b) と ai-chat の `chat-ui-standalone-2026-11-14.md` (§7)。取る側が替えること 13 項目は ai-chat の記録 `ai-chat-release-v0-2-0-2026-11-15.md` の「取る側が替えること」。

利用者の方針: 誰にも配っていない・互換のコードは書かない・細かい見た目は利用者が後から指示する。この段は `ui-kit` のソースを `src/` に戻さない (U4c)・`vendor/ui-kit` を消さない (U4e)。

## S2c: 資産を v0.2.0 にする

`ai-chat-assets.manifest.json` を `release_tag: v0.2.0` にし、行の `name`・`path`・`asset` を 0.2.0 の名前に替えて、`assets-dist.py pin` で GitHub Release の実物の大きさと sha256 を入れた (ai-chat の記録の表と 4 つとも一致)。

| 資産 | 大きさ | sha256 |
| --- | --- | --- |
| `ai-chat-crates-v0.2.0.tar.gz` | 87,972 | `8ed461d9c11204c18bc0800eb364568224a6ad8c0a8086803fac504cfa42e5af` |
| `sskrc-chat-ui-0.2.0.tgz` | 2,267,132 | `60da9b6ad2542874602c549194cd0fbecf9f62e80a661546ab3a196e7bab65c2` |
| `sskrc-chat-types-0.2.0.tgz` | 13,967 | `66fa6f9171db7d4b6cfb533286f100de4693c0fb761d78647497f97fc6afa190` |
| `sskrc-chat-sdk-0.2.0.tgz` | 96,215 | `79370badfddd045c89f6f9b2fca680feab88cf880a6224c98815c636daba6d84` |

- `vendor-packages.py write` が、直下の `package.json` の `pnpm.overrides` (3 つ) と `apps/frontend-web/package.json` の `@sskrc/chat-ui`・`@sskrc/chat-types` を 0.2.0 に書いた。`check` は OK。
- `corepack pnpm install` で `pnpm-lock.yaml` が動いた。chat-ui の `dependencies` に増えた 14 のパッケージ (`dompurify`・`highlight.js`・`katex`・`plantuml-encoder`・`react-markdown`・`rehype-katex`・`rehype-raw`・`rehype-sanitize`・`remark-cjk-friendly`・`remark-cjk-friendly-gfm-strikethrough`・`remark-directive`・`remark-emoji`・`remark-gfm`・`remark-math`) が `@sskrc/chat-ui` の行に入り、`@sskrc/chat-ui` が `@sskrc/ui-kit` を名指さなくなった。
- Rust: `ai-host-contract` が 0.2.0 になっただけ (`Cargo.lock` の 1 行)。`ai-contract` は 0.4.0 の 1 つ・`ai-router-client` は 0.4.0 で、`cargo metadata --locked` で重なりは無い。コードは 1 行も直していない。

### `ai-chat-client` は取り込まない

`ai-chat-crates-v0.2.0.tar.gz` には `ai-chat-client` (AC1: Rust からチャットサーバーを呼ぶクライアント) が入っていて、`vendor/ai-chat-crates/` に展開もされるが、`apps/backend-rs/Cargo.toml` の依存にはしない。

- RAG-System は S3 (`ai-chat-turns-s3-2026-11-13.md`) で、同じ役目を自分の `services/chat_server/` (1,800 行) に持っている。その記録は、これが `ai-chat-client` の元になった B 案で、`reqwest::Client` と `ai-host-contract` だけに依る形だと書いている。
- `ai-chat-client` を使うとは、その 1,800 行を捨てて呼び手を張り替えること。ターンの流れ・つなぎ直し・短いトークン・ファイルの試験を全部 RAG-System 側でやり直す、この段より大きい仕事で、この段の入力 (取る側が替えること 13 項目) には無い (13 番は「今は使わない」)。依存だけ足して使わないと、番人 (使われない依存) の対象を増やすだけになる。
- 張り替えは別の段にする (親への質問)。
