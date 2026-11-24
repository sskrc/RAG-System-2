# ai-chat のリポジトリを AI-Router の `chat/` から分けた (D1)

> **写し** (2026-11-24、Issue #1): `sskrc/ai-chat` の `docs/AI/prs/ai-chat-repo-2026-11-09.md` (main 1e2797ba)。このリポジトリのコードがこの名前で指すので、元のリポジトリを廃止しても読めるように取り込んだ。中の名前・パス・「このリポジトリ」は、書いた日の `ai-chat` のもの。相対リンクは元のリポジトリの中を指すので、リンクを外して行き先を文字で添えた。


方針: AI-Router (`sskrc/ai-router`) の [chat-product-split-2026-11-07.md](https://github.com/sskrc/ai-router/blob/main/docs/AI/plan/open/chat-product-split-2026-11-07.md) の §6 と D1。AI-Router の側の記録は、そのリポジトリの [`docs/AI/prs/chat-product-split-d1-2026-11-09.md`](https://github.com/sskrc/ai-router/blob/main/docs/AI/prs/chat-product-split-d1-2026-11-09.md) (このリポジトリの URL・最初のコミット・秘密の検査・push の結果)。手順の先例は repo-split-2026-11-02.md (`repo-split-2026-11-02.md`) (AI-Router を RAG-System から分けた) と ai-router-rag-remnants-rn9-2026-11-07.md (`ai-router-rag-remnants-rn9-2026-11-07.md`) (ui-kit を分けた)。

利用者の許可 (2026-11-09、親のエージェントを通して): 非公開のリポジトリ `sskrc/ai-chat` を作ること・`main` を push すること。**このリポジトリのタグと Release (v0.1.0 を含む) は許可の外で、出していない** (方針の D1 の行の「v0.1.0 の Release」は残り)。

## 写し方

- `git clone --no-local --single-branch --branch main ~/Desktop/ai-router ~/Desktop/ai-chat` (AI-Router の `main` の `8b425eca9ceaa457f1b2fdeee7b391bc3a532b54`、Release `v0.3.0` の後) の写しに `git filter-repo` をかけた。AI-Router の履歴と作業ツリーは書き換えていない。写しに付いてきた AI-Router のタグ (`v0.1.0`・`v0.2.0`・`v0.3.0`・`native-stack-20261107`) は、写しの側で消した。
- 渡した道 (`--path`) と、根の付け替え:

  ```
  git filter-repo \
    --path chat/ \
    --path apps/backend-rs/harness/ --path apps/backend-rs/host-contract/ \
    --path apps/chat-ui/ --path apps/ai-router-sdk-ts/ --path apps/example-minimal-chat/ \
    --path deploy/code-sandbox/ --path deploy/yt-dlp/ \
    --path apps/backend-rs/contract/src/chat_api.rs --path apps/backend-rs/contract/src/conversations.rs \
    --path apps/ai-types/src/aiApi.generated.ts \
    --path-rename chat/:
  ```

  `chat/` の下の全部のファイルを `git log --follow` でたどり、`chat/` に**移った** (元の道が AI-Router の `HEAD` に無い) ものの前の道を足した。C0 で `chat/` に集めた 7 つの木 (ハーネス・host-contract・chat-ui・SDK (前の `apps/ai-router-sdk-ts`)・最小の例・`deploy/code-sandbox`・`deploy/yt-dlp`) と、P1 で移った 3 つのファイル (`contract` の `chat_api.rs`・`conversations.rs`、`ai-types` の `aiApi.generated.ts`)。`chat/` を根にすると、C0 の前の道 (`apps/backend-rs/harness/…` ほか) と後の道が同じになるので、履歴は同じ道で続く (C0 のコミットでは、同じ道の削除と追加が重なり、`filter-repo` が削除を落とす)。SDK だけは C0 で `apps/ai-router-sdk-ts` から `apps/chat-sdk-ts` へ名前が変わったまま残る (`git log --follow` でたどれる)。
- **写しで始まったもの** (元の道が AI-Router に今もある) の履歴は、写した段から始まる: `apps/chat-types` の `turn`・`hostTools`・`chatTools` (P1、AI-Router の `apps/ai-types` に凍った写しが A1 まで残る)・`apps/e2e-kit/chrome.mjs` (P4)・`apps/backend-rs/base` (B1、AI-Router の `core` の写し)・チャットサーバーの `turns` (C1、AI-Router の `router/src/turns` の写し)。元の履歴は AI-Router にある。
- 残った履歴は 89 コミット (AI-Router は 602)。いちばん古いのは `388ceb8` (2026-09-24、RAG-System の頃の `run_code`)。`filter-repo` の直後の木は、AI-Router の `8b425ec` の `chat/` の木と同じ (`2bb26f9a940653178a364dafb8dcdf09a1570530`)。

## 分けた後に、このリポジトリで直したこと

1 つのコミット (「リポジトリにする」)。チャットの挙動は変えていない。

- **AI-Router の crate を Release の資産から読む。** ハーネス・host-contract・チャットサーバーの `Cargo.toml` の path 依存 (`../../../../apps/backend-rs/{contract,router/client,llm-wire}`) を、`../../../vendor/ai-router-crates/ai-router/apps/backend-rs/…` にした。`vendor/ai-router-crates/` は `scripts/assets-dist.py` が、`ai-router-assets.manifest.json` (AI-Router の Release `v0.3.0` の `ai-router-crates-v0.3.0.tar.gz`、156,319 バイト、sha256 `cc8f8653…aaaac1`。行は自分の `repo`・`release_tag` を持つので `pin` で版を動かせる) の sha256 を確かめて展開する。tarball の 3 つの crate の `src` は、AI-Router の `8b425ec` のものと同じ。`Cargo.lock` は変わらない (3 つの版は `v0.3.0` で 0.3.0 にしてあった)。
- **キットも Release の資産から読む。** `ui-kit-assets.manifest.json` は AI-Router のものと同じ行 (`sskrc/ui-kit` の `v0.1.0` の `sskrc-ui-kit-0.2.0.tgz`)。`package.json` の `pnpm.overrides` は `file:../vendor/…` (AI-Router の木の `vendor/`) から `file:vendor/…` へ。`pnpm-lock.yaml` は、その道の 4 か所だけを書き替えた (版は 1 つも動いていない。`pnpm install --frozen-lockfile` が通る)。
- **道具** (`scripts/`): `assets-dist.py` (AI-Router と RAG-System の同じ道具の写し。冒頭の説明だけ違う)・`vendor-packages.py` (workspace を直下の 1 つに)・`hashed-locks.py` (uv のプロジェクトを `deploy/code-sandbox` と `deploy/yt-dlp` に。ハッシュ付きの一覧の見出しの道も `chat/` を外した)・`check-doc-links.py`・`check-code-doc-refs.py` (下の「AI-Router に残した文書」を数える)・`check-shell.sh` (インストーラはまだ無いので、全部の `.sh` を見るだけ)・`pack-crates.sh`・`check-pack-crates.sh`・`pack-packages.sh` (下の「Release の資産」)・試験 `scripts/tests/` (`test_assets_dist.py` は AI-Router のものから native-stack の manifest の試験を除き、このリポジトリの 2 つの manifest の形の試験を足した。AI-Router の crate の行の `dir` と、Cargo の path 依存が名指す場所が同じであることも見る。`test_vendor_packages.py`)。
- **番人**:
  - ハーネスの `guards.rs` の `the_chat_reads_only_the_crates_it_is_allowed_of_ai_router`: 前は「`chat/` の外へ出る道は AI-Router の木の 3 つだけ」を見ていた。今は「チャットの木 (リポジトリの中の `vendor/` 以外) の外へ出る道は、`vendor/ai-router-crates/ai-router/apps/backend-rs/` の 3 つだけ」を見る (`vendor/` の別の場所も、リポジトリの外も見つける)。
  - 同じファイルの `run_code` の名前の番人 (`the_sandboxs_names_are_neither_ai_routers_nor_rag_systems` ほか) は、AI-Router の木の凍った写し (`router/turns-frozen/harness/src/code_sandbox.rs`) を相対の道で読み、無ければ `skipped` で戻っていた。チャットが AI-Router の木の中に居ることはもう無いので、読む道を消した。凍った写しの名前 (`rag-system.run-code=1`・`rag-code-`) は RAG-System のものと同じで、写しは直さないので、RAG-System の名前の行 1 つで両方を見る (D1 の時点でその写しの `code_sandbox.rs` から読んだ)。
  - chat-ui の `chatWorkspaceBoundary.test.ts`: 前は「`chat/` の外の AI-Router の木の `vendor/ui-kit/…` だけ」を見ていた。今は「`pnpm.overrides` が `vendor/` で名指すのはキットの tarball だけ、リポジトリの外は無し」と「相対の import はリポジトリの外へ出ない」。
- **`chat/` を言う所**: コメント・文書・CLI の説明・生成した型の見出し (`*.generated.ts` と、それを書く試験の文字列) の `chat/apps/…`・`chat/deploy/…`・`chat/README.md` を、根からの道にした (機械的に 40 ファイル、番人と README と workspace の `Cargo.toml` は手で)。`deploy/code-sandbox/Dockerfile` の「上げる手順は docs/setup.md」は、AI-Router の `docs/setup.md` だと書いた (I1 まで)。生成した型は、試験の文字列と書かれたファイルを同じに直した (`AI_CHAT_WRITE_GENERATED` なしで試験が通る)。`apps/backend-rs/Cargo.toml` の冒頭の説明は、Release の資産から読む形に書き直した。
- **文書**: `README.md` (前の `chat/README.md`) の冒頭 (チャットの正はこのリポジトリ・AI-Router の `chat/` は凍らせた・方針は AI-Router に)・木・「ほかのリポジトリから読むもの」(前の「AI-Router の木から読んでよいもの」)・「Release の資産」・「組む・試す」・「CI」(置く秘密)。`CLAUDE.md` (AI-Router の規約に、このリポジトリのことを足した)・`docs/AI/README.md`・`.gitignore` (`vendor/`・`.assets-cache/`・`dist-packages/` ほか)・CI (`.github/workflows/ci.yml`)。
- ライセンスのファイルは置いていない (AI-Router と同じ。非公開。パッケージは `private: true`)。

## 文書: 写したものと、AI-Router に残したもの

- **写した** (AI-Router の `docs/AI/` と同じ場所。一覧は imported-from-origin.txt (`../imported-from-origin.txt`)、123 ファイル): このリポジトリのコード・道具・README が名指す記録の全部 (同じ名前の `prs/` と `plan/`・`research/` の両方)、チャットを分ける段の記録 `prs/chat-product-split-*` の全部 (27。履歴として)、`repo-split-2026-11-02.md`・`ai-router-split-2026-11-02.md`・`ai-router-release-v0.3.0-2026-11-09.md`・`ai-router-rag-remnants-rn9-2026-11-07.md`・`ai-router-copies-guard-2026-11-08.md`。内訳は `prs/` 75・`plan/done/` 30・`plan/open/` 1 (`yue2-music-backends-2026-10-29.md`。RAG-System の記録の写しの写し)・`research/done/` 17。`check-doc-links.py` は写しを読まない (写しのリンクは AI-Router の文書を指す)。
- **AI-Router に残した** (生きている文書。写すと古い写しが今のものに見える): `chat-product-split-2026-11-07.md` (方針)・`ai-router-web-search-2026-11-07.md` (方針)・`gvisor-in-lxd-2026-11-07.md` (open の調査)・AI-Router の `docs/ai-router.md`・`docs/setup.md`。コードはこれらを前のままファイル名 (と `docs/…` の道) で名指す。名指してよいものを kept-in-ai-router.txt (`../kept-in-ai-router.txt`) に並べ、`check-code-doc-refs.py` がそれを在るものとして数える (中の番号は読めない)。並べた行をどのコードも名指さなくなったら、検査が落ちる。文書からは GitHub の URL で指す (docs/AI/README.md (`../README.md`) の表)。

## Release の資産と、`ai-contract` を 1 つに組むこと

方針の「配布」の表のとおり、このリポジトリの Release が `ai-host-contract`・`@sskrc/chat-ui`・`@sskrc/chat-types`・`@sskrc/chat-sdk` を配る (`ai-chat-client` と Python の SDK は、まだ無い)。作り方は `scripts/pack-packages.sh` (画面のパッケージ 3 つ・crate の tarball・`SHA256SUMS`) で、AI-Router の `v0.3.0` の前の `pack-packages.sh`・`pack-crates.sh` (チャットの分を持っていた形) が元。

**決めたこと**: `ai-host-contract` は `ai-contract` に path で頼る。アプリ (RAG-System は S2 で) は、AI-Router の tarball の `ai-contract` と、このリポジトリの tarball の `ai-host-contract` の両方を読むので、2 つの path が別のディレクトリを指すと、cargo は止まる (`two packages named ai-contract`。手で別のディレクトリに向けて確かめた)。次の形をとった。

- このリポジトリの tarball (`ai-chat-crates-v<版>.tar.gz`) の中の `ai-host-contract` は、`ai-contract` を `../../../../../ai-router-crates/ai-router/apps/backend-rs/contract` で読む。つまり、**この tarball を展開したディレクトリの隣の `ai-router-crates/`** に展開した AI-Router の tarball。アプリが AI-Router の tarball を前から置いている場所 (RAG-System の `vendor/ai-router-crates/`) と同じ形なので、アプリはこの tarball をその隣 (`vendor/ai-chat-crates/` など) に展開し、`ai-contract` を前のまま、`ai-host-contract` を新しい場所から path で読めばよい。`[patch]` は要らない (path の依存は `[patch]` で差し替えられない)。tarball に `ai-contract` を入れることもしない (同じ crate の出どころが 2 つになる)。
- このリポジトリの中では、同じ crate は `../../../vendor/ai-router-crates/…` (同じ `ai-router-crates` の形)。`pack-crates.sh` が path をこの 1 か所だけ書き替え、tarball の根の `Cargo.toml` に、組んだ AI-Router の Release (manifest の `v0.3.0`) を書く。
- `scripts/check-pack-crates.sh`: tarball を作り、Release から取った AI-Router の tarball (`ai-router-crates-v0.3.0.tar.gz`) を `<vendor>/ai-router-crates/` に、この tarball を `<vendor>/ai-chat-crates/` に展開した木で、外の workspace の crate が `ai-contract` と `ai-host-contract` を path で読み、自分で作った `ai_contract::call::ContextUsage` を `ai_host_contract::wire::UsageReading::from` に渡す (2 つの `ai-contract` なら組めない) ことを組み、`cargo tree -d --depth 0` に `ai-contract`・`ai-host-contract` が出ず、`cargo metadata` の `ai-contract` が 1 つであることを見る。tarball の中の workspace も `cargo check --locked --workspace --all-targets --features ai-host-contract/ts` で組む。tarball が `ai-host-contract` のほかの crate を持たないこと・`workspace = true` が残らないことも見る。
- RAG-System の側で変えること (S2): 資産の表に、このリポジトリの Release の行 (crate の束は `dir` を `vendor/ai-chat-crates` に) を足し、`ai-host-contract` の path を `vendor/ai-chat-crates/ai-chat/apps/backend-rs/host-contract` にする。AI-Router の束の `dir` (`vendor/ai-router-crates`) は動かさない。この 2 つの Release が名指す AI-Router の版 (`ai-router-assets.manifest.json`) をそろえる。

手元で作った資産 (載せていない): `ai-chat-crates-v0.2.0.tar.gz` (48,659 バイト)・`sskrc-chat-ui-0.2.0.tgz` (2,075,133)・`sskrc-chat-types-0.2.0.tgz` (10,977)・`sskrc-chat-sdk-0.2.0.tgz` (84,975)。2 回続けて作って `SHA256SUMS` が同じ。chat-ui の tarball は `@sskrc/chat-types` と `@sskrc/ui-kit` を版 (`0.2.0`) で名指す。

## 確かめたこと

コミットしたあと、このリポジトリを別の場所 (`~/ai-chat-verify-2026-11-09`。ディスクの上で、`CARGO_TARGET_DIR` は AI-Router と別) に `git clone` した写しだけで流した。重いコマンドは `flock` と `systemd-run --scope -p MemoryMax=9G` で包んだ (始める前の available は 17.5 GB)。

- 資産: `assets-dist.py ensure` (2 つ。空のキャッシュに `gh` で Release から取り、sha256 が合う)・`vendor-packages.py check`。
- Rust (`apps/backend-rs`): `cargo test --workspace --locked --all-features --no-fail-fast` が全部通る: `ai-chat-base` 75・`ai-chat-sandbox-broker` 27 (ignore 1)・`ai-chat-server` 222・`ai-harness` 236・`ai-host-contract` 21 (計 581、失敗 0)。AI-Router の `chat/` で通っていた数と同じ。root でないので、封じ込めの試験は中身を流さずに `skipped: <理由>` で戻る (30 回: 仲立ちが作業場所を mount する 14・変換の子がこのプロセスのまま 11 ほか。実機は I2)。前にあった「AI-Router の凍った写しが無い」の `skipped` は、読む道を消したので出ない。`cargo clippy --workspace --all-targets --all-features --no-deps --locked -- -D warnings` 警告 0。クレートごとの feature なしの `cargo check -p <クレート> --locked` (5 つ) 警告 0。`cargo build -p ai-chat-server --release --locked` (`ai_chat` 26 MB)。
- 画面 (直下の pnpm の workspace): `corepack pnpm install --frozen-lockfile`。chat-ui の ESLint・`tsc`・vitest (51 ファイル 380 件)・`build`・`build:bundle`・`check:example` (headless Chrome、10 件)。chat-types の `tsc`。SDK の ESLint・`tsc`・vitest (10 ファイル 102 件)・`build`。最小の例の ESLint・`tsc`・`check:example` (上の release の `ai_chat` を `AI_CHAT_BIN` で渡し、台本の AI-Router につないで 18 件)。このホストの Node (22.22.1) は型を読み飛ばせないので、AI-Router の C0・P2・G12 の記録と同じく、scratchpad に `typescript` の `transpileModule` の `--import` loader を置いた (例のサーバー `node src/server.ts` のため。CI の Node では要らない)。
- 道具と文書: `python3 -I -m unittest discover -s scripts/tests` (13 件)・`check-doc-links.py` (3 ファイル、切れ 0)・`check-code-doc-refs.py` (OK)・`check-shell.sh` (shellcheck 0.11.0、4 本)・`hashed-locks.py --uv <uv 0.13.1> check` (ロックと一覧が合う)。
- Release の資産: `check-pack-crates.sh` (OK。上の「`ai-contract` を 1 つに組むこと」)・`pack-packages.sh` (exports の検査が通り、作業ツリーで 2 回作ったものと同じ `SHA256SUMS`: `ai-chat-crates-v0.2.0.tar.gz` `e57a1599…`・`sskrc-chat-ui-0.2.0.tgz` `3dafc9d4…`・`sskrc-chat-types-0.2.0.tgz` `96d93145…`・`sskrc-chat-sdk-0.2.0.tgz` `98674d92…`)。
- 写しの後に作業ツリーに変わったファイルが残らない (`git status` が空。最初のコミットに紛れた `__pycache__` は、push の前にコミットから外した)。

## 残したこと・決めてほしいこと

- **v0.1.0 の Release** (タグと資産) は許可の外で、出していない。出すときの手順は README の「Release の資産」。
- **版**: crate と画面のパッケージの版は 0.2.0 のまま (C0 の前の AI-Router の版。この名前 (`@sskrc/chat-*`・`ai-chat-crates`) で出したことは無い)。最初のタグを `v0.1.0` にすると、ui-kit と同じくタグと版が別の数になる。出す前に、版を 0.1.0 にそろえるか (または 0.3.0 に上げるか) を決める。
- **CI の秘密** `AI_ROUTER_ASSETS_TOKEN`・`UI_KIT_ASSETS_TOKEN` は利用者が置く (README の「CI」)。Actions は課金の都合で動かず、書いただけで動かしていない。
- AI-Router の `docs/ai-router.md` のチャットの節・`docs/AI_Chat.md` を移すのは V2。インストーラ (`setup/`) は I1 で、`check-shell.sh` にその分を足す。
- 方針の文書を AI-Router に残す形にしたので、このリポジトリで段を済ませた子は、記録をここに書き、方針の行の ✅ は AI-Router の側にコミットする (CLAUDE.md)。方針をこのリポジトリへ移すかは、V2 で決める。
