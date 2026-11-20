# ai-chat を戻す 段 C1: ソースだけ戻す (2026-11-20)

方針: [ai-chat-move-back-2026-11-20.md](../plan/open/ai-chat-move-back-2026-11-20.md) の判断 J2・J3 と段 C1。挙動は変えていない。

## 変えたこと

- ai-chat の `9598738` (v0.5.2) から、追跡されたソースだけを `apps/backend-rs/chat/` に写した (`harness`・`contract` (元 `host-contract`)・`sandbox-broker`・`base`)。クレート名 (`ai-harness`・`ai-host-contract`・`ai-chat-sandbox-broker`・`ai-chat-base`) はそのまま。`ai-chat-base` は別のクレートのまま (J3)。
- `apps/backend-rs/Cargo.toml`: members に 4 つを足し、`ai-host-contract` を vendor から `chat/contract` に替えた。4 つが読む AI-Router の crate (`ai-contract`・`ai-router-client`・`llm-wire`) は `vendor/ai-router-crates` (v0.5.0) の path を、`chat/*` からの相対 (`../../../../vendor/…`) で指す。`Cargo.lock` に `rust-mcp-sdk` 0.10.0・`toml` 1.2.1 ほかが入った。
- `deploy/sandbox-broker`・`deploy/code-sandbox`・`deploy/yt-dlp` を ai-chat から写した。番人 (ブローカーのユニットの試験、`harness/guards.rs` の uv プロジェクト名の検査) が読むため。インストーラへの配線は C6・C7。

## 番人で直したもの (検査は外していない)

- `harness/src/guards.rs`: 「リポジトリの根」を `chat/harness` から 4 つ上に、メンバーの一覧を workspace の `chat/` 以下に絞って読む (必須は base・harness・contract・sandbox-broker)。
- `contract/src/guards.rs`・`testing.rs`: TypeScript の置き場を `apps/frontend-web/src/chat/types` に (C3 の置き場)。ラベルは `backend-rs/chat/contract/…`。
- `sandbox-broker/src/tests.rs`: `deploy/` への相対パスを直した。`the_file_the_installer_renders_is_one_the_broker_takes` は `ai-chat-setup.sh render` を呼ぶので、ここのインストーラがブローカーの設定を書くようになる C7 まで `#[ignore = 理由]` にした (C7 で外す)。
- fs 側の番人 (`layering`・`mutable_statics`・`rust_sources`) の対象は `src`・`core/src`・`contract/src` で、`chat/*` は入らない。4 クレートは自分の番人 (harness・contract・base・broker の guards) が見る。C2 で `src/ai_chat/` に入るコードは fs の番人の対象になる。

## 検証

- `cargo check --workspace --tests -j2`: 通った。
- `cargo test -p ai-harness -p ai-host-contract -p ai-chat-sandbox-broker -p ai-chat-base`: 267・23・28 (+無視 2)・98 件が通った。
- `cargo test -p fs --lib -- layering mutable_statics source_scan`: 通った。

## 残り

- `contract/src/ts_tests.rs` と `contract.rs` が生成物の先頭に書く「Made from apps/backend-rs/host-contract/…」の文は古いパスのまま。生成物と一緒でないと変えられないので、C3 の生成物が落ち着いたときに直す。
- `ai-chat-assets.manifest.json` と `vendor/ai-chat-crates` は、fs がもう使わなくなるので C7 で消す。
