# 取り込む AI-Router の Release を v0.6.0 から v0.7.0 に替えた (2026-11-21)

AI-Router の `v0.7.0` は `/v1/dialogue` (Haru-4B の対話) を足した版。同じ日に入れた対話の通話 (`voice-call-dialogue-2026-11-21.md`) がこの版のクライアントを使う。タグ・Release はしていない。dev・demo には載せていない。

## 固定した値 (`ai-router-assets.manifest.json`)

`assets-dist.py pin` で `gh` から取り、親の渡した sha256 と一致した。

| 資産 | size | sha256 |
| --- | --- | --- |
| `ai-router-crates-v0.7.0.tar.gz` | 183,284 | `3529053a35bfd141a7e31ae0fc165a7b883f0c5c5e09b2150ea15e030648bb44` |
| `sskrc-ai-router-types-0.7.0.tgz` | 6,586 | `0a4eef46bafe1d503e89321de6bc5e7e33e06e137e8dc8be3ea729876c948cd2` |

## 版を合わせた場所

- `package.json` の overrides・`apps/frontend-web/package.json` (`vendor-packages.py write`)。
- `pnpm-lock.yaml`: `corepack pnpm install --lockfile-only --offline` (node_modules は root 所有なので触らない。7 行だけ変わった)。
- `apps/backend-rs/Cargo.lock`: `cargo update --offline -w`。`ai-contract`・`ai-router-client`・`llm-wire` が 0.7.0 に。`ai-router-client` が `tokio-tungstenite` を依存に足した (対話の WebSocket)。対話の patch の Cargo.lock は symlink 先の ai-router で解いたものなので取らなかった。
- `CLAUDE.md`・`docs/assets-distribution.md` の版。
- `vendor/`: `assets-dist.py ensure` は、root 所有の古い `vendor/ai-router-crates.old` に阻まれて `.old` へ退けられなかった。`.old` を `ai-router-crates.stale-root-2026-11-21` に改名して通した (`vendor/` は git の外)。

## 番人 3 つと Caddy の試験を直した

どれも HEAD でも落ちていたもので、この段の変更が原因ではない。

| 試験 | 原因 | 直し |
| --- | --- | --- |
| `setup_script::tests::caddy_proxies_the_rows_of_the_one_route_table`・`collabora_is_proxied_to_the_allow_list_only` | bbec303a が Collabora の handle を `/browser*` から `/browser/*` (hosting・cool も) にした (`/browser.html` を取らせないため) のに、試験が古い形を探していた | 表の行が `collabora` なら `<path>/*`、そのほかは `<path>*` を探す。もう 1 つは `/<family>/*` を探す。さらに `handle /browser* ` が無いことを明示的に検める (意図: `/browser.html` が Collabora の 403 に取られない) |
| `e2eLibCopy.test.ts` | aa0d2d18 が `e2e/lib.mjs` の `dblclick` を替えたのに指紋を替えていない | 指紋を `1ae2348b0e7d5db2` に。**AI-Router 側の `apps/e2e-kit/chrome.mjs` の `dblclick` にも同じ変更を入れ、`e2eKitCopy.test.ts` の指紋も同じ値にする必要がある (このリポジトリからは触っていない)** |
| `unusedExports.test.ts` | e0674309 の `SOURCE_OFFER_PATH` (FmMusic の `aboutNotices.ts`) がファイルの中でしか使われない | export を外した |
| `cssModules.test.ts` | `McpServersPart.module.css` の `.detail summary` が自分の class で終わらない | `summary` に `.detailSummary` を付けた |

## 検証

| 検査 | 結果 |
| --- | --- |
| `cargo test -p fs --lib ai_chat::dialogue` | 5 件通る (`status_payload` に合う試験は無い) |
| `cargo test -p rag-core --lib setup_script` | 29 件通る |
| vitest: dialogue 2 件・e2eLibCopy・unusedExports・style 全体 | 通る |
| vitest: `src/chat`・`src/lib/api`・`src/components/Config` | 120 ファイル 952 件通る |
| `tsc -p tsconfig.app.json --noEmit` | 通る。ただし node_modules の `@sskrc/ai-router-types` は **0.6.0 のまま** (root 所有で入れ替えられない)。0.7.0 の型での tsc は、親が `pnpm install` したあとにもう 1 回見る |
| `assets-dist.py verify` | OK |
