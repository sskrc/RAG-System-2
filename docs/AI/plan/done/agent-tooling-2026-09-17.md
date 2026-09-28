# AI エージェント向け設定をリポジトリに置く (2026-09-17)

調査: [agent-tooling-2026-09-17.md](../../research/done/agent-tooling-2026-09-17.md)。

**行わない (2026-09-28 に利用者が判断して閉じた)。どの段も実装していない。** 提案の記録として残す。
閉じた時点の事実: `CLAUDE.md` は docs/AI の節だけ、`.claude/` は `settings.local.json` と `worktrees/` だけ、
`docs/problem/` の旧パスの参照 5 か所と空の `.agents/`・`.codex/` は残ったまま。
`common/env.rs` 以外での `std::env::var` の直接使用は 56 → 62 か所、個人メモリの索引は 9,449 B → 14,729 B に増えていた。

## 方針

このリポジトリは既に「規約を文章で伝えるのではなく、機械で落とす」流儀でできている
(eslint のラチェット、vitest の不変条件、`check-settings-registry.sh`)。
エージェント向けの設定もそれに合わせ、**置き場所を性質で決める**。

| 性質 | 置き場所 | 理由 |
| --- | --- | --- |
| 毎回必要で、短く書ける | `CLAUDE.md` | 毎セッション全文が読まれる。長くすると全部の作業が重くなる |
| 手順が長い。必要なときだけ読めばいい | `.claude/skills/` | 名前と説明だけ常時、本文は呼ばれたときに読まれる |
| 決定的に判定できる | hook か CI | 人にもモデルにも依存しない |
| 判断が要る。後から覆る | `docs/AI/` | 既存の流儀のまま |

増やすほど毎セッションの読み込みと権限面が増えるので、**入れないものも決める** (末尾)。

---

## 段 1. CLAUDE.md に「実行場所」と「不変条件」を足す

最優先。今リポジトリに一切書かれていないのに、外すと必ず失敗する 2 つ
(調査 1, 3)。40〜60 行に抑え、詳細は段 3 の skill 側に置く。

- [ ] 実行場所の表を足す

  | やること | どこで |
  | --- | --- |
  | 型検査 (`tsc -p tsconfig.app.json --noEmit`) / eslint / grep | ホストで可 |
  | `pnpm` 全般 (install / build / test) | `lxc exec rag-system-dev -- bash -lc 'cd /opt/rag-system/apps/frontend-web && ...'` |
  | `cargo` (build / test) | 同上。`bash -lc` でないと PATH に cargo が入らない |
  | dev への反映 | `CARGO_TARGET_DIR=/var/lib/rag-system/dev/backend-target cargo build --release --bins` → `rag-backend.service` **と** `rag-index-worker.service` を restart |

  ホスト pnpm 9.4.0 / cargo 1.93.0 に対しコンテナは 10.30.1 / 1.98.1、`node_modules` は root 所有、
  という**理由**も 1 行入れる (理由がないと「ホストでも動くのでは」と再発する)。

- [ ] 不変条件の表を足す。各行に**検査**の欄を持たせ、自動検査があるものはコマンド名、
      ないものは「手作業」と明記する

  | 規約 | 検査 |
  | --- | --- |
  | env の読みは `common/env.rs` 経由のみ | 手作業 (段 4 で grep 化を検討) |
  | 認可は `check_visible` を呼ぶ | 手作業 |
  | ファイルの副作用は FsEvent 駆動 worker | 手作業 |
  | 設定の追加は `settings_table` に 1 行 | `scripts/check-settings-registry.sh` |
  | 色・寸法・影は生値禁止 | `pnpm test` (`src/theme/__tests__`) |
  | ビューアは生 URL 禁止 (`useFileUrls`) | 手作業 |

  「手作業」と書くこと自体が目的。検査があるように見えて無い規約が、いま一番よく破れている。

- [ ] 既存の `docs/AI/` 節はそのまま。位置は実行場所 → 不変条件 → docs/AI の順

## 段 2. `.claude/settings.json` をリポジトリに入れる

今は個人の `settings.local.json` に Bash 許可 3 件があるだけで、追跡外 (調査 6)。

- [ ] 許可リストを共有側に移す。読み取り専用か、失敗しても壊れないものだけ:
      `tsc --noEmit` / `eslint` / `scripts/check-settings-registry.sh` /
      `lxc exec rag-system-dev -- bash -lc '... pnpm test'` / `./async-setup.sh settings*`
- [ ] hook を 2 本置く

  | イベント | 条件 | すること |
  | --- | --- | --- |
  | `PreToolUse` (Bash) | ホストで `pnpm` / `cargo` をリポジトリ内に対して実行しようとした | 終了コード 2 で止め、`lxc exec` 形のコマンドを stderr に出す |
  | `PostToolUse` (Edit\|Write) | `file_path` が `async-setup.sh` | `scripts/check-settings-registry.sh` を回し、落ちたら結果を返す |

  どちらも判定は決定的。`PostToolUse` の matcher はツール名にしか効かないので、
  パスの絞り込みは stdin の JSON (`.tool_input.file_path`) を見て script 側で行う。

- [ ] 個人の `settings.local.json` は、この 1 台だけの事情 (絶対パス等) に縮める

## 段 3. skill を 3 本置く

`.claude/skills/<name>/SKILL.md`。本文は呼ばれるまで読まれないので、長さは書ける。

- [ ] `dev-verify` — 検証と反映
      型 / lint / test / build / 反映の実行場所と順序、restart が要る 2 サービス、dev の URL と
      DEV_MODE (Caddy → Vite) の事情、`tsc -b` がホストで EACCES になる理由。
      いまの出典: 個人メモリ `frontend-dev-workflow` + `backend-deploy-and-photo-pagination`
- [ ] `add-setting` — 設定を 1 つ足す
      `settings_table` 1 行 → TOML キー → `!secret` のサイドカー →
      `./async-setup.sh settings --toml > docs/settings-reference.toml` 再生成 →
      `check-settings-registry.sh`。**バックエンドの実行時設定なら**加えて config チェーン
      (`common/config.rs` → `stores/config_store.rs` → `common/app_config.rs` →
      `api/config.rs` の apply / Patch / update → WebUI)。
      いまの出典: 個人メモリ 2 本に分裂していて、索引の 1 行だけ読むと矛盾して見える (調査 2)
- [ ] `work-log` — `docs/AI/` の雛形
      research / plan / prs の雛形 3 種と、`remaining.md` を触るときの実務
      (番号を振り直さない、117 箇所の参照、✅ の先書き禁止)。
      規約は CLAUDE.md にあるが雛形が無く、毎回構成から書き起こしている

## 段 4. 旧パス参照を直し、grep ガードを CI に足す

- [ ] `docs/problem/` を書いた 5 箇所をファイル名のみに直す
      (`eslint.config.js` 3 / `install_worker_requirements.py` 1 / `ci.yml` 1)
- [ ] CI の registry ジョブに 1 行足す: `docs/problem/` および `docs/AI/.*\.md` の
      パス付き参照が増えたら落とす
- [ ] 同じジョブで `common/env.rs` 以外の `std::env::var` の**件数**をラチェットするか検討。
      現在 56 箇所。起動時・テスト用の正当なものを含むため、まず仕分けが要る。
      仕分けが終わるまでは入れない

## 段 5. 実機確認ハーネスを `scripts/` に置く (要判断)

`remaining.md` 35 の未確認項目は、毎回その場で CDP 環境を組み直しているために溜まっている
(調査 5)。esbuild で iife バンドル → Range 対応の静的サーバー → headless Chrome + CDP、を
スクリプト 1 本にすればチェックリストを消化できる。

- [ ] 入れるか決める (200 行規模。段 1〜4 とは費用が違う)
- [ ] 入れるなら `scripts/` に置き、skill から呼ぶ形にする

## 段 6. 個人メモリを整理する

- [ ] 段 1〜3 でリポジトリに移した内容を、個人メモリから消すか 1 行に縮める
- [ ] 残すのは本当に個人・この 1 台の事情だけ
      (承認済みの運用方針、192.168.5.4 の Pascal GPU 事情、など)
- [ ] 索引 `MEMORY.md` (9,449 B) が毎セッション読まれることを踏まえ、重複行を落とす

---

## 入れないもの

| 機構 | 判断 | 理由 |
| --- | --- | --- |
| MCP サーバー | 入れない | `gh` / `sqlite3` / `curl` / `lxc` で届く範囲しか用がない。DB は LXD コンテナ内でホストの MCP からは遠い。ブラウザ操作系も、詰まっているのは SSO であって操作手段ではない (調査 5) |
| カスタム subagent | 入れない | 独自の判断基準は既に eslint / vitest / CI に落ちている。探索は組み込みの Explore で足りる。定義を足すと名前と説明が常時読まれる |
| 自動 commit / push の hook | 入れない | 作業の途中で push される。コミットは今どおり `git-update.sh` (未追跡・秘密・巨大ファイルを弾く) を明示的に呼ぶ |
| `.claude/commands/` | 当面入れない | `git-update.sh` が既に同じ役。skill と役割が重なる |
| `.agents/` `.codex/` | 消す | 空で gitignore 済み。使っていない (段 4 のついでに) |

## 進捗

| 段 | 内容 | 状態 |
| --- | --- | --- |
| 1 | CLAUDE.md に実行場所と不変条件 | — 行わない |
| 2 | `.claude/settings.json` + hook 2 本 | — 行わない |
| 3 | skill 3 本 (`dev-verify` / `add-setting` / `work-log`) | — 行わない |
| 4 | 旧パス 5 箇所 + CI の grep ガード | — 行わない |
| 5 | 実機確認ハーネス | — 行わない |
| 6 | 個人メモリの整理 | — 行わない |

段 1 → 2 → 3 の順。段 4 は独立していていつでもよい。段 6 は段 3 が入ってから。
