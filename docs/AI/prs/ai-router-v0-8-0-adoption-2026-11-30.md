# AI-Router v0.8.0 を取り込んだ (2026-11-30)

Issue #18 の前提。段は `github-issues-12-18-2026-11-30.md` (plan) の B1。向こうの記録は `release-v0-8-0-2026-11-30.md`。

## 変えたこと

- `ai-router-assets.manifest.json` を `assets-dist.py pin` で v0.8.0 にした (crate の束と `@sskrc/ai-router-types` の
  tgz)。sha256 は Release の `SHA256SUMS` と一致した。
- `package.json` の override・`apps/frontend-web/package.json`・`pnpm-lock.yaml` (tgz の名前と integrity)・
  `Cargo.lock` (`ai-contract`・`ai-router-client`・`llm-wire` の版)・`CLAUDE.md` と `docs/assets-distribution.md` の版。
- `services/ai_router.rs` の試験の手伝い: `SpeechEngines` に増えた `params` (読み上げの欄の範囲、向こうの #2) を空で入れた。
  使うのは別の話 (ここでは `speak` の欄を増やしていない)。

## 確かめたこと

- `cargo check --workspace --all-targets`: 止まったのは上の 1 か所だけ。`Family` を全部挙げる `match` はここに無い。
- 生成した型の試験 3 つ (`RAG_WRITE_GENERATED=1`): `api.generated.ts`・`chatTools.generated.ts`・
  `userJobs` のどれも変わらない。
- dev の `rag-frontend-dev` の起動前の `pnpm install --frozen-lockfile` が通り、`node_modules` の型は 0.8.0 になった。
  `tsc -p tsconfig.app.json --noEmit` 0 件、`typePackages.test.ts` ほか 51 件が通る。
