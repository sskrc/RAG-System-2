# AI エージェント向け設定をリポジトリに置く (2026-09-17)

調査: [research/open/agent-tooling-2026-09-17.md](../../research/open/agent-tooling-2026-09-17.md)。
**未着手**。段 5 は着手前に判断が要る。

## 方針

「規約を文章で伝える」より「機械で落とす」は、このリポジトリで既に確立している
(eslint ラチェット / vitest 不変条件 / `check-settings-registry.sh`)。
エージェント向け設定もそれに合わせて、置き場所を性質で決める。

| 性質 | 置き場所 | 理由 |
| --- | --- | --- |
| 毎回必要で短い | `CLAUDE.md` | 毎セッション全文が読まれる。だから短いものしか置けない |
| 手順が長い | `.claude/skills/` | 名前と説明だけ常時、本文は呼ばれたときだけ読まれる |
| 決定的に判定できる | hook / CI | 読まれるかどうかに依存しない |
| 判断が要る・覆る | `docs/AI/` | 既存の運用そのまま |

**入れるものより入れないものを先に決める**。機構は増やすほど毎セッションの読み込みと
権限の面が増え、外したときに気づけなくなる。

## 段

### 段 1. `CLAUDE.md` に「実行場所」と「不変条件」を足す

最優先。今リポジトリに一切書かれていないのに、外すと必ず失敗する 2 つ (調査 1, 3)。

- **実行場所の表** — ホストで良いもの (tsc `--noEmit` / eslint / grep) / `rag-system-dev` で
  実行するもの (pnpm 全般 / vitest / cargo) / dev への反映 (`CARGO_TARGET_DIR` ビルド →
  `rag-backend.service` と `rag-index-worker.service` の restart)
- **不変条件の表** — 規約 | 根拠 | 検査。検査がある行はコマンド名を、無い行は「手作業」と明記する。
  「検査が無い」ことを表に見せるのが目的 (env / `check_visible` / FsEvent 駆動 / 生 URL 禁止)

40〜60 行に抑える。手順の詳細は段 3 の skill 側に置く。

### 段 2. `.claude/settings.json` をリポジトリに入れる

- **許可リスト** — 読み取り専用で頻出のものを共有側へ (`tsc -p tsconfig.app.json --noEmit` /
  `eslint . -f unix` / `scripts/check-settings-registry.sh` / `lxc exec rag-system-dev -- ... pnpm test`)。
  今は個人の `settings.local.json` に 3 件だけで、1 台に閉じている
- **hook 2 本**

  | イベント | 動作 |
  | --- | --- |
  | `PreToolUse(Bash)` | `apps/frontend-web` でホストの `pnpm` / `cargo` を実行しようとしたら止め、`lxc exec` 形のコマンドを返す |
  | `PostToolUse(Edit\|Write on async-setup.sh)` | `scripts/check-settings-registry.sh` を回す (CI を待たずに落ちる) |

hook は「決定的に判定できる」ものだけ。曖昧な判定を hook にすると誤検知で作業が止まる。

### 段 3. skill を 3 本置く

| skill | 中身 | 今どこにあるか |
| --- | --- | --- |
| `dev-verify` | 型 / lint / test / build / 反映の実行場所と順序、restart が要る 2 サービス、dev の URL とポート | 個人メモリのみ |
| `add-setting` | `settings_table` 1 行 + TOML + secrets sidecar + `docs/settings-reference.toml` 再生成 + (実行時設定なら) Rust config チェーン 4 ファイル | 個人メモリ 2 本に分裂し、索引では層が読み分けられない |
| `work-log` | `docs/AI/` の雛形 3 種 (research / plan / prs) + `remaining.md` の番号規約の実務 (117 参照・番号を振り直さない) | CLAUDE.md に規約はあるが雛形が無い |

skill 本文は呼ばれるまで読まれないので、長さは問題にならない。

### 段 4. 旧パス参照 5 箇所を直し、grep ガードを CI に足す

`docs/problem/` を書いた 5 箇所 (調査 4) をファイル名のみに直し、CI registry ジョブに
「`docs/problem/` および `docs/AI/...` のパス直書きを禁止」する grep を足す。
CLAUDE.md が定めた規約なので、CLAUDE.md 側からもこのガードを指す。

### 段 5. 実機確認ハーネスを `scripts/` に置く (**着手前に判断**)

esbuild で単体 iife バンドル → headless Chrome を CDP で叩く手順 (調査 5) を script 化し、
`remaining.md` 35 と「実機確認が残っている修正」を消化できるようにする。
200 行規模の新規コードになるので、段 1〜4 を入れてから別途判断する。
SSO の壁は解けないため、**全画面の実機確認の代わりにはならない**ことを前提にする。

### 段 6. 個人メモリを棚卸しする

段 1〜3 でリポジトリに移した内容は、個人メモリから消すか 1 行に縮める。
索引 9.4 KB が毎セッション読まれ、かつ層が読み分けられない状態 (調査 2) を解消するのが目的。
残すのは本当に個人・機材のもの (承認済みの運用、Pascal 機 192.168.5.4 の事情など)。

## 入れないもの

| 機構 | 理由 |
| --- | --- |
| MCP サーバー | 届かない先が無い。`gh` / `sqlite3` / `curl` / `lxc` で足りる。DB は LXD コンテナ内でホストの MCP からは遠く、ブラウザ系を足しても詰まりは SSO (調査 5) |
| カスタム subagent | 独自の判断基準はすでに eslint / vitest / `check-settings-registry.sh` に落ちている。落ちていないものは段 4 のように検査にする方が安い。探索は組み込みの Explore で足りる |
| commit / push の自動 hook | 作業の途中で push される。`git-update.sh` (未追跡と秘密を拒否する) を都度呼ぶ今の形を変えない |
| `.agents/` `.codex/` の中身 | 空のまま gitignore 済み。使う予定が無いなら消す方が誤解が無い |

## 進捗

| 段 | 内容 | 状態 |
| --- | --- | --- |
| 1 | CLAUDE.md に実行場所と不変条件 | ☐ |
| 2 | `.claude/settings.json` + hook 2 本 | ☐ |
| 3 | skill 3 本 | ☐ |
| 4 | 旧パス 5 箇所 + CI の grep ガード | ☐ |
| 5 | 実機確認ハーネス (要判断) | ☐ |
| 6 | 個人メモリの棚卸し | ☐ |
