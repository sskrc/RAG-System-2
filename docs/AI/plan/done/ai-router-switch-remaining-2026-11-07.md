# AI-Router の Release への切り替え: 残り (2026-11-07)

> **2026-11-24 に done へ** (`open-docs-cleanup-2026-11-24.md`、利用者の指示「今の状態が正しい・必要なものだけ・利用者の操作が要るものだけ残す」): 5b-5・画面の規約の番人・パッケージの `exports` は行わない (今の形が正しい・別のリポジトリの仕事)。5b-4 (CI の秘密) と C3・C5 の実機は `user-actions-2026-11-24.md` の U11・U6 へ。


元: [ai-router-switch-2026-11-02.md](../done/ai-router-switch-2026-11-02.md) (済んだ分)。記録: [ai-router-switch-2026-11-02.md](../../prs/ai-router-switch-2026-11-02.md)。✅ は検証が通ってから付ける。

| 番号 | 内容 | 先に要る | 状態 |
| --- | --- | --- | --- |
| 5b-4 | CI (`.github/workflows/ci.yml`) を動かして確かめる。`backend`・`frontend` の job は、`AI_ROUTER_ASSETS_TOKEN` で `ai-router-assets.manifest.json` を取ってから cargo・pnpm を流す。`registry`・`audit` から Python の step を消した | 利用者が Actions の秘密 `AI_ROUTER_ASSETS_TOKEN` (`sskrc/ai-router` の Contents: Read-only) を置く・Actions の課金 | 未 (書いただけ) |
| 5b-5 | `speech_text.rs`・`wav.rs` の写しを消す。AI-Router の読み上げの答えに音の長さを持たせ、RAG-System の `wav.rs` の `parse` を消す | AI-Router 側が長さを返す形にする | 未 (`v0.2.0` の `ai-router-client` の答えに長さは無い) |
| 画面の規約の番人 | `style/*`・`clickables`・`controlNames`・`modalDialogs`・`jsxTextComments`・`cssModuleClasses`・`unusedExports` は、今は frontend-web の試験がインストール先のパッケージのソースを歩く。AI-Router の側が自分のパッケージの規約を自分で持つなら、`e7b09490` の試験を写し、ここは App だけにする | AI-Router 側の判断 | 未 (任意) |
| パッケージの `exports` | 3 つのパッケージが `./package.json` を `exports` に挙げれば、`vite.config.ts` の `kitRoot` と `sourceRoots.ts` の `packageRoot()` の「`theme-init.js` の 2 つ上」の手間が要らない | AI-Router 側 | 未 (任意) |
| C3・C5 の実機 | 分離・画像と音楽の生成・録音や画像の添付・Web 検索・MCP のカード・設定画面を実ブラウザで | 人の操作 | [ai-router-remaining-2026-11-02.md](ai-router-remaining-2026-11-02.md) の「C3 の実機」のまま |
