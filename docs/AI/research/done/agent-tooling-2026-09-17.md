# AI エージェント向け設定の現状 (2026-09-17)

調査だけ。何を入れるかの判断は [agent-tooling-2026-09-17.md](../../plan/done/agent-tooling-2026-09-17.md)。

**計画は行わないことにして閉じた (2026-09-28 に利用者が判断)。** ここに書いた棚卸しは 2026-09-17 の状態。

## 調べたこと

Claude Code が読む仕組み (CLAUDE.md / `.claude/` の skills・commands・agents・hooks・settings /
MCP / 個人メモリ) について、このリポジトリが今それぞれに何を置いていて、その結果**どの知識が
どこに存在しているか**を実測した。

## 棚卸し

| 仕組み | 読まれ方 | 現状 | リポジトリに入っているか |
| --- | --- | --- | --- |
| `CLAUDE.md` | 毎セッション全文 | 2,998 B。`docs/AI/` の運用規約のみ | ✅ |
| `docs/AI/` | 参照したときだけ | research 1 / plan 3 / prs 0 | ✅ |
| `.claude/settings.json` (共有) | 毎セッション | 無い | ✗ |
| `.claude/settings.local.json` | 毎セッション | Bash 許可 3 件 (tsc / eslint / grep) | ✗ `~/.config/git/ignore` で追跡外 |
| `.claude/skills/` | 名前と説明だけ常時、本文は呼ばれたとき | 無い | ✗ |
| `.claude/commands/` | 呼ばれたときだけ | 無い | ✗ |
| `.claude/agents/` | 名前と説明だけ常時 | 無い (組み込みの Explore / Plan のみ) | ✗ |
| hooks | 該当イベントごと | 無い | ✗ |
| MCP (`.mcp.json`) | 接続時 | 無い。claude.ai コネクタ群は未認可 | ✗ |
| 個人メモリ | 索引を毎セッション、本文は関連したとき | 45 ファイル / 268 KB、索引 `MEMORY.md` が 9,449 B | ✗ ホスト固有 |
| `.agents/` `.codex/` | — | 空ディレクトリ。gitignore 済み | ✗ |

## 実測した事実

### 1. 手順と不変条件が、リポジトリではなく個人メモリにしかない

ホストとコンテナでツールチェーンが違う:

| | ホスト | `rag-system-dev` |
| --- | --- | --- |
| pnpm | 9.4.0 | 10.30.1 (`package.json` の `packageManager` と一致) |
| cargo | 1.93.0 | 1.98.1 |
| `apps/frontend-web/node_modules` | root 所有 (コンテナ内で install したもの) | — |

ホストで `pnpm` を叩けば所有権かバージョンで必ず失敗する。この事実は README にも CLAUDE.md にも
`async-setup.sh` のコメントにも書かれていない。書いてあるのは個人メモリ `frontend-dev-workflow` だけ。

同じくリポジトリ側に無く個人メモリにしかないもの:

- dev への反映 — `CARGO_TARGET_DIR=/var/lib/rag-system/dev/backend-target cargo build --release --bins`
  → `rag-backend.service` **と** `rag-index-worker.service` の両方を restart (別バイナリ)
- env の読みは `common/env.rs` 経由のみ (実行時の `std::env::var` 禁止)
- 認可は `check_visible` を手で呼ぶ規約
- ファイルの副作用は原則 FsEvent 駆動 worker
- ビューアは生 URL 禁止 (`useFileUrls`)

### 2. 毎セッション読まれるのは索引の 1 行で、層の違いが落ちる

`MEMORY.md` の 1 行要約が 2 本ある:

- `config-registry-and-toml` … 「設定は settings_table に一元化・**追加は表に 1 行**」
- `task-queue-and-stage-batching` … 「**設定追加は 9 ファイルチェーン**」

本文まで開けば別の層の話だと分かる — 前者は `async-setup.sh` の env 生成 (旧来の手配線は撤去済み)、
後者は Rust 実行時の config チェーン (`common/config.rs` → `stores/config_store.rs` →
`common/app_config.rs` → `api/config.rs` の `PatchConfig` → WebUI)。4 ファイルとも現存する。
しかし毎セッション読まれるのは 1 行の方で、どちらの層かは索引からは決まらない。

### 3. 規約の自動検査は「ある規約」と「ない規約」に割れている

| 規約 | 検査 | 状態 |
| --- | --- | --- |
| 設定名と `settings_table` のずれ | `scripts/check-settings-registry.sh` (CI registry) | ✅ 実行して (a)(b)(c) とも 0 件 |
| `docs/settings-reference.toml` の一致 | CI registry の diff | ✅ |
| react-hooks 3 種 / react-refresh | eslint `error` | ✅ |
| `any` の新規混入 | `eslint.any-baseline.json` のラチェット | ✅ |
| 色 / 寸法 / 影 / コントラスト / ショートカット | vitest (`src/theme/__tests__` 12 本ほか) | ✅ |
| 依存の脆弱性 | `cargo audit` (fatal) / `pnpm audit` (non-fatal) | ✅ |
| **実行場所 (ホスト / コンテナ)** | 無い | ✗ |
| **env は `common/env.rs` 経由** | 無い | ✗ `common/env.rs` 以外に `std::env::var` が 56 箇所 (起動時・テスト用の正当なものを含むので要仕分け) |
| **認可は `check_visible`** | 無い (手作業規約、使用 73 箇所) | ✗ |
| **文書参照はファイル名のみ** | 無い | ✗ 下記 4 |

つまり「規約をテストか CI に落とす」文化は既に強い。落ちていないのは**エージェントの作業手順**と
**人が守る約束**の 2 種類に偏っている。

### 4. CLAUDE.md 自身の規約が 5 箇所破れている

CLAUDE.md は「コード中のコメントから文書を指すときはファイル名だけを書く。パスは書かない」と定める。
`remaining.md` への 117 箇所はファイル名のみで正しい。一方、既に存在しない旧パス `docs/problem/` を
書いた参照が 5 箇所残っている:

| ファイル | 件数 |
| --- | --- |
| `apps/frontend-web/eslint.config.js` | 3 |
| `apps/ai-worker/install_worker_requirements.py` | 1 |
| `.github/workflows/ci.yml` | 1 |

grep 1 本で落とせる種類のずれ。

### 5. 実機確認を塞いでいるのはツールではなく認証

`remaining.md` 35 に記録のとおり、本番は authentik SSO の後ろにあり、ヘッドレスからログインできない。
そのため「コンポーネント単体を esbuild で iife バンドルして CDP で見る」方式を採っている。
ハーネスはリポジトリに無い (`grep -rl 'remote-debugging-port|puppeteer|playwright'` = 0 件) ので、
必要になるたびにその場で組み直している。

→ ブラウザ操作系の MCP を足しても、詰まっているのは SSO であって操作手段ではない。

### 6. `.claude/` はリポジトリに 1 ファイルも入っていない

あるのは `.claude/settings.local.json` だけで、これは `~/.config/git/ignore` の
`**/.claude/settings.local.json` で追跡外。Bash 許可 3 件がこの 1 台に閉じている。
`.agents/` `.codex/` は他エージェント向けに作られた空ディレクトリで、gitignore 済み・中身なし。
`.gitignore` に `.claude/worktrees/` があるので、並列 subagent の worktree は使われた形跡がある。

## 機構ごとに、効く前提が揃っているか

| 機構 | 効く前提 | このリポジトリ |
| --- | --- | --- |
| CLAUDE.md への追記 | 毎回必要 / 短く書ける | ✅ 実行場所と不変条件が該当 (1, 3) |
| skill | 手順が長い / 頻度が高い / 外すと損が大きい | ✅ 検証と反映、設定追加、実機確認 |
| slash command | 定型コマンド 1 本で済む | △ `git-update.sh` が既に同じ役 |
| subagent | 判断基準が独自で繰り返す | ✗ 独自基準の多くは既にテスト / CI。探索は組み込み Explore で足りる |
| hook | 決定的に判定できて頻発する | ✅ ホストでの pnpm/cargo、`async-setup.sh` 編集後のレジストリ検査 |
| MCP | 外部システムに Bash から届かない | ✗ `gh` / `sqlite3` / `curl` / `lxc` で届く。DB は LXD コンテナ内でホストの MCP からは遠い。ブラウザは SSO で詰まっている (5) |

## 規模 (判断の前提)

| 対象 | 実測 |
| --- | --- |
| Rust | 約 100,192 行 |
| TypeScript / TSX | 約 139,990 行 (node_modules 除く) |
| Python | 約 74,921 行 |
| `remaining.md` | 471 行、コードからの参照 117 箇所 |
| 個人メモリ | 45 ファイル / 268 KB / 本文 1,326 行 |
