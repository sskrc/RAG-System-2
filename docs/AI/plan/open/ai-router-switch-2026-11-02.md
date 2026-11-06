# RAG-System を AI-Router のリポジトリに向ける (D2 段 5b)

D2 の段 2〜4 は済んでいる。AI-Router は `sskrc/ai-router` (非公開) に分かれ、タグ `v0.1.0` と Release (画面のパッケージの tarball 4 つと `SHA256SUMS`) がある。記録は [ai-router-split-2026-11-02.md](../../prs/ai-router-split-2026-11-02.md) の「段 2〜4」と、向こうの `docs/AI/prs/repo-split-2026-11-02.md`。元の方針は [ai-router-remaining-2026-11-02.md](ai-router-remaining-2026-11-02.md) の「D2 の手順」の 5。

**この文書が扱うのは、手順 5 (このリポジトリが、自分の中にある AI-Router の写しを消して、新しいリポジトリを読む側になること) だけである。** 2026-11-02 の時点では**行っていない**。このリポジトリの `main` は、AI-Router を自分の中に持つ今の形のままで、全部の確かめが通る。行わなかった理由は 2 つ。

1. 切り替えると、Cargo が非公開のリポジトリを git で取り、pnpm が Release の tarball を取る。**インストーラ (`async-setup.sh`・dev のコンテナ) と CI は、そのための鍵を持たない**。鍵は利用者が決めて置くもので、この作業では設定しない (「利用者に頼むこと」)。鍵が無いままこの `main` に載せると、次の `async-setup.sh` の組み立てと dev の作り直しが止まる。
2. 画面の側に、切り替えと一緒に直す箇所が 28 ファイルある (下の「5b-2」)。直し方を 1 つずつ決める作業で、確かめに画面の比較 (e2e) を使う。

そのため、切り替えを**使い捨ての写しの上で通して確かめ**、何が要るかをここに残した。✅ は main に入って検証が通ったものだけ。今は 1 つもない。

## 使い捨ての写しでの確かめ (2026-11-02、`1ee600dc` の `main` を `git clone --no-local` したもの。このリポジトリには何も入れていない)

- Rust: `contract/`・`host-contract/`・`router/`・`harness/` を消し、workspace を `[".", "core"]` にして、`fs` と `rag-core` の `ai-contract`・`ai-host-contract`・`ai-router-client` を `git = "https://github.com/sskrc/ai-router.git", tag = "v0.1.0"` にした。`cargo metadata` は通り (ホストの `gh auth git-credential` で非公開のリポジトリが読めた)、`Cargo.lock` の差は git の 3 つのクレートの出入りだけ。`cargo test --workspace` は `fs` が 1,409 件通り 2 件落ち、`rag-core` が 506 件通り 3 件落ちた。落ちたのは次の 5 件で、どれも切り替えに伴う直し (下の 5b-1) の項目:
  - `common::build_version::the_sources_are_the_crates_and_what_they_include_from_outside`: `deploy/ai-services.json` を `include_str!` で読んでいたのは `contract/` で、消えたので `scripts/build-info.sh` の読む表から外す。
  - `arbiter::the_frontend_types_are_generated_from_the_snapshot`・`settings::the_frontend_types_are_generated_from_the_settings`: 生成物の書き先 (`apps/ai-types/…`・`apps/frontend-web/src/types/…`) が、`apps/ai-types` の移動で変わる。
  - `setup_script::the_tree_is_one_pnpm_workspace_that_the_dev_unit_can_install`: 試験が pnpm の workspace の中身を名指している。
  - `api::shares::public_upload_revalidation_tests::a_share_that_expired_during_the_body_takes_nothing` (507 と 410): ビルドと試験を同時に走らせた負荷で出た。単独では確かめていない。
- 画面: `apps/{chat-ui,ui-kit,ai-types,ai-router-admin,ai-router-sdk-ts,example-minimal-chat,e2e-kit}` を消し、Release の 3 つの tarball を `vendor/ai-router/` に置いて、`apps/frontend-web/package.json` を `file:../../vendor/ai-router/<tarball>`、直下の `package.json` の `pnpm.overrides` を同じ `file:` にした (chat-ui の tarball は ui-kit・ai-types を版 `0.1.0` で名指すので、これが要る)。`pnpm install` は通り、`tsc -b` は通った。`vitest` は 223 ファイルのうち **28 ファイルが落ちる** (24 件)、`vite build` は `vite.config.ts` の `kitRoot` (`../ui-kit/`) で落ちる。

## 項目

| 番号 | 内容 | 状態 |
| --- | --- | --- |
| 5b-1 | Rust: `ai-contract`・`ai-host-contract`・`ai-router-client` を git の依存 (タグ `v0.1.0`) にして、`contract/`・`host-contract/`・`router/`・`harness/` を消す。`scripts/build-info.sh` の読む表から `deploy/ai-services.json` を外す。生成物の書き先 (`arbiter`・`settings` の 2 件) と、pnpm の workspace を名指す試験 (`setup_script` の 1 件) を直す。インストーラの設定を検査する試験のうち `router/src/setup_files.rs` の 12 件は、`ai-router` を dev の依存 (git) にして `rag-core` の側で動かすか、インストーラと一緒に AI-Router へ移す | 未 |
| 5b-2 | 画面: tarball を Release から取る (`scripts/assets-dist.py` の束と同じ形で、sha256 を固定する。`web-assets.manifest.json` に倣った表)。`pnpm.overrides` と `file:` の指す先を表から作る。`apps/frontend-web/vite.config.ts` の `kitRoot` を `createRequire().resolve('@rag-system/ui-kit/package.json')` に。**落ちる 28 ファイルを 1 つずつ仕分ける**: パッケージの規約の検査 (ui-kit・chat-ui のソースの CSS・JSX・翻訳を見るもの) は持ち主 (AI-Router) へ移すか、すでに向こうにあれば消す。frontend-web 自身のソースだけの検査は残し、ui-kit のトークンを読むものは `createRequire` で位置を引く。決めた結果は台帳 (prs) に。vitest が tarball の `.tsx` を `React is not defined` で落とす 3 件 (`ragCardKinds` ほか) は、`chat-ui/src/testing/WithChatHost.tsx` がパッケージの中で JSX の自動のランタイムを引けないため。直し方 (パッケージの `exports` を `.tsx` のままにして frontend-web 側の設定で `esbuild.jsx = 'automatic'` を node_modules にも当てる、または testing の部品を frontend-web に写す) を選ぶ | 未 |
| 5b-3 | インストーラ: `ai_router`・`ai_router_image`・管理画面の `dist/`・`ai-worker` の venv は、今は `/opt/rag-system` の木から組む (`setup/container/60-builds.sh`・`92-ai-router.sh`・`95-units.sh`)。切り替えたら、AI-Router のリポジトリのタグから取る (`cargo install --git … --tag v0.1.0 --locked ai-router`、管理画面と `ai-worker` はタグの tarball)。1 台に両方を入れる道 (`INSTALL_AI_ROUTER`) と、AI-Router だけのノード (`RAG_NODE_ROLE=ai`) の両方で通す。**ここは、本物のインストーラを流さないと確かめられない** | 未 |
| 5b-4 | CI (`.github/workflows/ci.yml`): `ai-router-sdk`・`ai-worker` と、`frontend` の `ui-kit`・`chat-ui`・`ai-types` の job を消す (向こうの CI にある)。`backend`・`frontend`・`audit` の job が、非公開の git の依存を読めるようにする (下) | 未 |
| 5b-5 | `speech_text.rs`・`wav.rs` の写しを消す (AI-Router の返答に長さを持たせる)。向こうの `docs/AI/prs/repo-split-2026-11-02.md` の「持ち越し」 | 未 |
| 5b-6 | 切り替えたあとの両方の確かめ (Rust・画面・Python・e2e・`check:example`・dev の作り直しで、チャットの 1 往復・インデックス・検索・ジョブ 1 つ)。このリポジトリの `docs/AI/prs/` に台帳を書く | 未 |

## 利用者に頼むこと

**どちらかを決めて、置いてください。** 鍵は、AI-Router (`sskrc/ai-router`、非公開) を**読むだけ**でよい。書き込みの鍵は要らない。

### A. 読み取り専用のデプロイキー (マシンごとに 1 本。推奨)

鍵の持ち主がマシンに限られ、リポジトリ 1 つの読み取りだけなので、漏れても被害が小さい。

```bash
# マシン (dev のコンテナの中の、組み立ての利用者。CI なら別に作る) で
ssh-keygen -t ed25519 -N '' -C 'rag-system-dev (read ai-router)' -f ~/.ssh/ai_router_deploy
# 公開鍵を、AI-Router の側に「読み取り専用」で登録する (Write access は付けない)
gh repo deploy-key add ~/.ssh/ai_router_deploy.pub --repo sskrc/ai-router --title 'rag-system-dev'
# ssh がその鍵を使うように
cat >> ~/.ssh/config <<'EOF'
Host github.com-ai-router
  HostName github.com
  IdentityFile ~/.ssh/ai_router_deploy
  IdentitiesOnly yes
EOF
```

切り替えのときに Cargo の依存を `ssh://git@github.com-ai-router/sskrc/ai-router.git` にする (ホスト名の別名で、鍵を選ばせる)。Cargo は `CARGO_NET_GIT_FETCH_WITH_CLI=true` で、git の CLI に取らせる。

### B. 読み取りの個人用アクセストークン

すでに `scripts/assets-dist.py` が `GITHUB_TOKEN`・`GH_TOKEN` を読んで、非公開のリリースの資産を取っている。同じ鍵に `sskrc/ai-router` の読み取り (Contents: Read-only) を足せば、tarball の取得も git の依存も 1 本で済む。

```bash
# GitHub の Settings > Developer settings > Fine-grained tokens で、
#   Repository access: sskrc/RAG-System-2 と sskrc/ai-router の 2 つ
#   Permissions: Contents: Read-only
# 作ったトークンを環境に置く (ファイルは 0600。コマンドの履歴に残さない)
install -m 0600 /dev/null ~/.config/ai-router-read-token && "${EDITOR:-vi}" ~/.config/ai-router-read-token
# git が github.com/sskrc/ai-router にだけ、そのトークンを使うように
git config --global url."https://x-access-token:$(cat ~/.config/ai-router-read-token)@github.com/sskrc/ai-router.git".insteadOf "https://github.com/sskrc/ai-router.git"
export CARGO_NET_GIT_FETCH_WITH_CLI=true
```

- **CI** (`sskrc/RAG-System-2` の Actions): `GITHUB_TOKEN` は自分のリポジトリしか読めないので、`WEB_ASSETS_TOKEN` と同じ仕方で、読み取りのトークンを置く: `gh secret set AI_ROUTER_READ_TOKEN --repo sskrc/RAG-System-2` (対話で貼る)。ワークフローは、`git config --global url."https://x-access-token:${AI_ROUTER_READ_TOKEN}@github.com/sskrc/ai-router.git".insteadOf …` と `CARGO_NET_GIT_FETCH_WITH_CLI=true` を、`cargo` と `pnpm install` の前に流す (切り替えのときに書く)。**Actions は課金の都合で今は動かない**。動くようになってから確かめる。
- **インストーラ**: ホストで流すとき、トークンを環境変数 `AI_ROUTER_READ_TOKEN` で渡す。インストーラは、それを組み立ての利用者の `git config` (上と同じ `insteadOf`) にだけ書き、ログと生成物には出さない (切り替えのときに書く)。

### そのほか

- `sskrc/ai-router` の Release (`v0.1.0`) は、この作業が作った。タグを打ち直す (`v0.1.1` ほか) ときの `gh release create` は、書き込みの権限のある手元から。
- この作業が `sskrc/ai-router` に入れたのは、`main` の 3 つのコミットのほか、タグ `v0.1.0` と、その Release だけ。設定 (Actions の秘密・課金・ブランチの保護) には触れていない。

## 決めてほしいこと

1. **5b を今すぐ行うか、鍵を置いてから行うか。** 鍵が無いまま行うと、次の dev の作り直しが止まる。鍵 (A か B) を置いてから 5b-1〜6 を 1 続きで行うのを勧める。
2. **鍵の方式 (A か B)。** A はマシンごとの読み取り専用で漏れに強い。B は 1 本で tarball と git の両方を賄え、すでにあるトークンの流れに乗る。
3. **それまでの間、AI-Router の変更をどちらに入れるか。** 切り替えるまでは、デプロイされるのはこのリポジトリの写し (インストーラが組むのはこちら) なので、**変更はこのリポジトリが正**とし、向こうへは、切り替えの前に、分けたコミット (`1ee600dc`) からこのリポジトリに入った AI-Router の変更を、普通のコミットとして反映する (`git diff 1ee600dc..HEAD -- <移した道>` を向こうの木に当てる。向こうの履歴は書き換えない)。それが重いなら、5b を先に行う。

## AI-Router の Release v0.2.0 ができた (2026-11-07、`sskrc/ai-router` の `main` の `4d68b62`)

<https://github.com/sskrc/ai-router/releases/tag/v0.2.0> (非公開)。資産 (`gh release download v0.2.0 --repo sskrc/ai-router` で取り、`sha256sum -c SHA256SUMS` が全部通ることを確かめた):

| 資産 | sha256 |
| --- | --- |
| `ai-router-crates-v0.2.0.tar.gz` | `72d10c990bca011e137ee43a4e0e905da71d01199d9861c4b04a27c954bac8b0` |
| `rag-system-ui-kit-0.2.0.tgz` | `cfe09d820d8023dc3967498ec52706b91b456d326d33754d0dd4be3c897b6bbf` |
| `rag-system-chat-ui-0.2.0.tgz` | `3b94751f5ac21ddd5abb1c52d65f7998e580f78e7170f0b09b23f6efbbb91db3` |
| `rag-system-ai-types-0.2.0.tgz` | `86dbb1ecbb67481af1b98404053f5669d8a91343d08d8eef025eb39420e38153` |
| `rag-system-ai-router-sdk-0.2.0.tgz` | `4f44238535cfc8b235777602eb94ca11295a37d5987a232727b5faae771480c4` |
| `SHA256SUMS` | (上の 5 つの sha256 の一覧) |

- **crate の tarball の並び** (依頼の例と違い、`ai-contract` が `deploy/ai-services.json` を相対パスで `include_str!` するため、AI-Router のリポジトリと同じ並びにした): 展開すると `ai-router/apps/backend-rs/{contract,host-contract,router/client}/` と `ai-router/deploy/ai-services.json`。path 依存は `vendor/ai-router/apps/backend-rs/contract` (`ai-contract`)・`…/host-contract` (`ai-host-contract`)・`…/router/client` (`ai-router-client`)。
- 3 つの `Cargo.toml` は workspace の継承を書き出した独立の形 (版 `0.2.0`・`rust-version = "1.93"`)。`ai-router/apps/backend-rs/Cargo.toml` は、この 3 つだけの独自の `[workspace]` の根で、外側の workspace (このリポジトリの `Cargo.toml`) に取られない (外側の workspace の下に置いた消費側で `cargo check` が通ることを確かめた)。`Cargo.lock` はこのタグの版を絞ったもの。
- 画面の 4 つは版 `0.2.0` (v0.1.0 の `0.1.0` から上げた)。chat-ui は ui-kit・ai-types を `0.2.0` で名指すので、`pnpm.overrides` は 3 つとも `0.2.0` の tarball に向ける。作り方は v0.1.0 と同じ (`scripts/pack-packages.sh`)。中身は `v0.1.0` と同じコード (`1ee600dc` 以降、AI-Router の道は変わっていない)。
- 記録 (向こうの `docs/AI/prs/`) と、AI-Router のインストーラ (`ai-router-setup.sh`) は、このあと同じ `main` に入る。RAG-System のインストーラから AI-Router を外してよい (向こうが持つ)。
