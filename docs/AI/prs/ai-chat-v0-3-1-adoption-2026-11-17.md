# ai-chat v0.3.1 を出して取り込み、ai-chat-dev・dev・demo に載せた (2026-11-17)

前の段は [ai-chat-v0-3-0-adoption-2026-11-15.md](ai-chat-v0-3-0-adoption-2026-11-15.md)。ai-chat の `main` に `v0.3.0` の後の修正 (サーバー自身の道具が作ったファイルをモデルに伝える G1〜G6・G9) があったので、利用者の指示 (「新しい Release を出してそれを使う形で」) で ai-chat の `v0.3.1` を出し、取り込んだ。ai-chat 側の記録は `ai-chat-release-v0-3-1-2026-11-16.md` (ai-chat)。契約・ワイヤは変わらない (破壊的変更 0)。

## Release (ai-chat)

`https://github.com/sskrc/ai-chat/releases/tag/v0.3.1` (タグは `8603374`、資産 7 つ、draft でも prerelease でもない)。出す前に、タグのコミットだけを展開した場所で `cargo test --workspace` 836 件通る (失敗 0・ignored 1)、`pack-packages.sh` を 2 回流して 7 つとも同じバイト。

## manifest の値 (`ai-chat-assets.manifest.json`)

| 資産 | sha256 |
| --- | --- |
| `ai-chat-crates-v0.3.1.tar.gz` | `dc60702b6bf7a8462354bd62b53846b923f1f8f3101d77410e4f983c96b990b1` |
| `sskrc-chat-ui-0.3.1.tgz` | `5094697c4439cae390533a1c1895d197aaafa2eece78c8c2b2481b439e164a78` |
| `sskrc-chat-types-0.3.1.tgz` | `5f0a10832d3d74d1bf277d9379e213257d6b90da798c781cdd9f972aa1a2f7b4` |
| `sskrc-chat-sdk-0.3.1.tgz` | `d5b1544b51a6d20d62fd1f5690274fc1c0f42661918186446de4d8aacca5e81a` |

`assets-dist.py pin` を 4 行に流した (手で書いていない)。`package.json` の `pnpm.overrides` 3 つと `apps/frontend-web/package.json` の 2 つを 0.3.1 に、`pnpm-lock.yaml`・`Cargo.lock` (`ai-host-contract`) は install・`cargo check` が書いた。`vendor/` は `assets-dist.py ensure` で 0.3.1 になった。

つまずき: `vendor/ai-chat-crates.old` が root 所有の古い残骸 (コンテナが 11-15 に作った) で、`ensure` の入れ替えが止まった。消せない (sudo 無し) ので `vendor/ai-chat-crates.stale-root-2026-11-15` に名前を替えて退けた (ignore 済み)。

## 検証

`vendor-packages.py check` OK・`pnpm install --lockfile-only` 通る・`cargo check --lib --tests --workspace` 通る (壊れる呼び出し 0)。

## 載せたもの

| 載せた先 | 版 | 入れ方 | 確かめた |
| --- | --- | --- | --- |
| `ai-chat-dev` (demo と dev が共有) | ai-chat `v0.3.1` (`8603374`) | `~/ai-chat-dev-2026-11-14-clean` を `git archive v0.3.1` に入れ替え (`git ls-tree` が一致・922 ファイル)、**ホストから** `./ai-chat-setup.sh --dev` (1 分 26 秒)。proxy デバイス `ai_chat` の `listen` を `0.0.0.0:28210` に戻した | `capabilities` の `server.version` 0.3.1・`router` が `up`・トークン `rag-system-dev` の結び付けは保たれた |
| `rag-system-dev` | RAG-System `d6fded17` (`dirty: false`) | HEAD の `git archive` と `vendor/` を clean-src に入れ替え、`rag-dev-build` で `cargo build --release --locked --workspace --bins` (1 分 39 秒)。`rag-backend`・`rag-index-worker`・`rag-frontend-dev` を再起動 (Vite の ExecStartPre が lock のハッシュ変化で `pnpm install` し直す) | `/system/services` で `ai-router` 0.5.0・`ai-chat` 0.3.1 が `up` |
| `rag-system-demo` | RAG-System `d6fded17` (`dirty: false`) | `./async-setup.sh rag-demo.toml` (4 分 19 秒。設定は変えていない) | `/system/version` が `d6fded17`・`/system/services` が 4 つ `up` (`ai-chat` 0.3.1)・`POST /api/fs/ai/chat` が最後まで答える (東京) |

つまずき (`ai-chat-dev`): 最初に `./ai-chat-setup.sh --dev` を**コンテナの中**で流してしまい、`lxc launch` が「root disk が無い」で止まった (何も作られていない・コンテナは無傷)。インストーラはホストで流す。その前に toml・secrets の持ち主を root にしていたので、コンテナの中から 1000 に戻した。

見られなかったこと: 新しい修正 (サーバー自身の道具が作ったファイルの扱い) を実画面で踏む確認 (`generate_*`・`speak` は実エンジンが要る)。`vite build`・eslint・vitest・e2e は流していない。
