# AI-Router v0.9.0 を取り込んだ (2026-11-30)

利用者の指示 (11-30): 「新しい AI-Router にして、dev と demo を最新に」。前の取り込みは `ai-router-v0-8-0-adoption-2026-11-30.md`。
向こうの記録は `release-v0-9-0-2026-11-30.md` (読み上げのアクセント句・声の画像、sskrc/ai-router#23)。

## 変えたこと

- `ai-router-assets.manifest.json` を `assets-dist.py pin` で v0.9.0 にした。sha256 は向こうの記録の表と一致した
  (crate の束 `a38efade…`・型の tgz `5af2aa27…`)。
- `package.json` の override・`apps/frontend-web/package.json`・`pnpm-lock.yaml` (tgz の名前と integrity)・`Cargo.lock`・
  `CLAUDE.md` と `docs/assets-distribution.md` の版。
- `services/ai_router.rs` の試験の手伝い `test_engines`: `Voice { id, name, lang }` を `Voice::plain(id, name, lang)` に
  (向こうの記録の「取り込む側の注意」のとおり。`Voice` に `speaker`・`style`・`speaker_uuid` が増えた)。
- `api.generated.ts` の `Voice` に 3 つの欄が増えた (`RAG_WRITE_GENERATED=1` で書き直した)。アクセント句の編集を画面で使うのは
  別の話で、ここではしていない。
- `user-actions-2026-11-24.md` の U17 の「example-ai-router を v0.8.0 に」は古くなったので直した (example-ai-router は 11-30 20:44 に
  別のセッションが HEAD に入れ替え済み)。

## 確かめたこと

- `cargo clippy --workspace --all-targets -- -D warnings` 0 件。`cargo test -p fs --lib` 1,643 件 (1 ignored)。
- dev の `rag-frontend-dev` の `pnpm install --frozen-lockfile` が通り、`node_modules` の型は 0.9.0。`tsc` 0 件、vitest 全体
  454 ファイル・3,934 件。
