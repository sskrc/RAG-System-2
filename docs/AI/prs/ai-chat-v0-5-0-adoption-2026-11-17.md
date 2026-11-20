# ai-chat v0.5.0 を取り込み、ai-chat-dev・dev・demo を更新した (2026-11-17)

前の段は [ai-chat-v0-3-1-adoption-2026-11-17.md](ai-chat-v0-3-1-adoption-2026-11-17.md)。ai-chat に `v0.5.0` (画像・音楽・動画生成ジョブの進捗度表示 `tool_progress` イベント対応ほか `v0.4.0`・`v0.4.1` の変更を含む) がリリースされたため、RAG-System-2 側の依存を更新し、`ai-chat-dev`・`rag-system-dev`・`rag-system-demo` を新しい版に更新した。

## manifest の値 (`ai-chat-assets.manifest.json`)

| 資産 | sha256 |
| --- | --- |
| `ai-chat-crates-v0.5.0.tar.gz` | `407e821738d13666c43575075463a09747278f0faec2c6f80dc4e649bf808e30` |
| `sskrc-chat-ui-0.5.0.tgz` | `2735eba9fae9551d9e54f5c801e19006ac2ffd637bde37779df16455bfdb6c81` |
| `sskrc-chat-types-0.5.0.tgz` | `64945341df90c35724d0f05ed9f0b3ed34530b848f051a6fbabffa3600783c2b` |
| `sskrc-chat-sdk-0.5.0.tgz` | `75e02fab8f7e811bfcc35462489350a439530b9e105d0f347e681f25616da3c2` |

`assets-dist.py pin` で 4 資産を `v0.5.0` に固定し、`assets-dist.py ensure ai-chat-assets.manifest.json` で `vendor/` を展開・配置した。`package.json` の `pnpm.overrides` 3 件と `apps/frontend-web/package.json` の 2 件を `0.5.0` に更新し、`pnpm install --lockfile-only` (コンテナ内の `pnpm 10.30.1` を使用) と `cargo check --lib --tests --workspace` で `pnpm-lock.yaml`・`apps/backend-rs/Cargo.lock` (`ai-host-contract` `0.5.0`) を更新した。

- `apps/backend-rs/src/ai_chat/chat_screen.rs`: `Ledger::plain` の透過リストに `"tool_progress"` が無くドロップされていたため追加し、単体テスト (`the_chat_servers_names_are_the_screens`) に検証を追加した。

## 検証

- `python3 -P scripts/vendor-packages.py check`: `OK`
- `cargo check --lib --tests --workspace` (`apps/backend-rs`): 通過
- `cargo test --lib ai_chat::chat_screen::tests` (`apps/backend-rs`): 5 件通過
- `pnpm exec tsc --noEmit -p tsconfig.app.json` (`rag-system-dev` 内 `apps/frontend-web`): 通過
- `python3 -P scripts/check-code-doc-refs.py`: `OK`

## 載せたもの

| 載せた先 | 版 | 入れ方 | 確かめた |
| --- | --- | --- | --- |
| `ai-chat-dev` | ai-chat `v0.5.0` | `~/ai-chat-dev-2026-11-14-clean` を `git archive v0.5.0` で更新し、ホストから `./ai-chat-setup.sh --dev` を実行。proxy デバイス `ai_chat` の `listen` を `0.0.0.0:28210` に復元 | `http://10.172.186.1:28210/healthz` で `{"status":"ok","version":"0.5.0"}` |
| `rag-system-dev` | RAG-System (`ai-chat` `v0.5.0` 取り込み済み) | `rag-frontend-dev` 再起動 (`pnpm install` 自動実行)、`rag-system-dev` 内で `cargo build --release --locked --workspace --bins` を実行して `rag-backend`・`rag-index-worker` を再起動 | `/api/fs/system/services` で `ai-router` `0.5.0`・`ai-chat` `0.5.0`・`office`・`qdrant` が `up` |
| `rag-system-demo` | RAG-System (`ai-chat` `v0.5.0` 取り込み済み) | `./async-setup.sh rag-demo.toml` (4 分 18 秒) | `/api/fs/system/services` で `ai-router` `0.5.0`・`ai-chat` `0.5.0`・`office`・`qdrant` が `up` |
