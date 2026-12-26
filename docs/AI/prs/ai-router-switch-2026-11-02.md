# RAG-System を AI-Router の Release に向けた (D2 段 5b、2026-11-07)

方針と、切り替えの前の確かめ: [ai-router-switch-2026-11-02.md](../plan/done/ai-router-switch-2026-11-02.md)。AI-Router の Release `v0.2.0` は `sskrc/ai-router` の非公開リポジトリが持つ。
**利用者の方針 (2026-11-07)**: RAG-System は AI らしい動作を一切しない。AI-Router は別のコンテナで、RAG-System のコンテナ・ビルドは `sskrc/ai-router` の非公開リポジトリに**直接触れない** (デプロイキーも、コンテナの中のトークンも要らない)。Release の資産だけを、今ある `scripts/assets-dist.py` の流れで取る。後方互換・移行のコードは書かない。
元の方針の「Cargo の git 依存」と「デプロイキー」は、この方針で置き換わった。

この文書は書き足していく。✅ は検証が通ったものだけ。

## 取り込みの形

[ai-router-assets.manifest.json](../../../ai-router-assets.manifest.json) が、`v0.2.0` の資産の名前と sha256 の表 (version 2 の manifest。`web-assets.manifest.json` と同じ形)。

| 資産 | 置き場 (git に載せない。`/vendor/` は `.gitignore`) | 使う側 |
| --- | --- | --- |
| `ai-router-crates-v0.2.0.tar.gz` (束) | `vendor/ai-router-crates/` (展開すると `ai-router/apps/backend-rs/{contract,host-contract,router/client}` と `ai-router/deploy/ai-services.json`) | Cargo の path 依存 |
| `rag-system-{ui-kit,chat-ui,ai-types}-0.2.0.tgz` (そのままの 1 ファイル) | `vendor/ai-router-packages/` | web アプリの `file:` と、直下の `pnpm.overrides` |

- `scripts/assets-dist.py` に、**リリースの資産 1 つをそのまま置く `files` の行** (`asset`・`repo`/`release_tag`) を足した (これまでの `files` は URL から取るモデルだけだった)。取る側は束と同じ (`gh` か `GITHUB_TOKEN`/`GH_TOKEN`)・sha256 を確かめる・`pin` で版を上げる・`pack`/`upload` は触らない。試験 4 件 (`scripts/tests/test_assets_dist.py`)。
- `package.json` の `file:` と `pnpm.overrides` は、表から `scripts/ai-router-packages.py` が書く (`check` は表とずれたら落ちる。試験 `test_ai_router_packages.py`)。
- 画面のパッケージは `ui-kit`・`chat-ui`・`ai-types` の 3 つ (SDK `rag-system-ai-router-sdk` は他のアプリのためで、RAG-System は使わないので取らない)。

## 画面 (5b-2)

`apps/{chat-ui,ui-kit,ai-types,e2e-kit}` を消した (`e2e-kit` は AI-Router の台本の道具で、RAG-System の `e2e/lib.mjs` の写しとの突き合わせは両方の試験が持つ)。`pnpm install --frozen-lockfile` が通り、`tsc -p tsconfig.app.json`・`vite build` (入れ子の Mermaid の枠も) が通る。

- `vite.config.ts`: 入れ子の Mermaid の枠の `kitRoot` を、インストール先から引く。**パッケージの `exports` は `package.json` を挙げていない**ので、`createRequire().resolve('@rag-system/ui-kit/package.json')` は落ちる (`ERR_PACKAGE_PATH_NOT_EXPORTED`)。挙げてある `assets/theme-init.js` の 2 つ上を根にした。Mermaid の版は、キットの隣から引く (`packageJsonOf`)。 **AI-Router の側への頼み**: 3 つのパッケージが `./package.json` を `exports` に挙げれば、ここは `resolve('…/package.json')` 1 行になる。
- `vitest.config.ts`: `esbuild: { jsx: 'automatic' }`。tarball の `.tsx` を `React is not defined` で落とす 3 ファイル (11 件。`ragCardKinds`・`UnifiedConfigForm`・`UsageAssignments`) の直し方。**理由**: パッケージ側の `testing/` の部品を frontend-web に写す案は、パッケージのソースが 2 か所に増えて、片方だけが変わる。設定で 1 回言えば、node_modules の `.tsx` を読むどの試験も同じ変換になる (アプリの組み立ては `@vitejs/plugin-react` が同じことをしている)。
- **試験の仕分け (vitest 223 ファイル中、tarball に切り替えただけで落ちたのは 22 ファイル。28 から減ったのは、`e2e-kit` と管理画面の試験が先に消えていたため)**:

  | 落ちた理由 | ファイル | 直し方 |
  | --- | --- | --- |
  | パッケージの場所を `../ui-kit` などの相対パスで引いていた | `style/*` 13 ファイル・`markdown/*`・`cssModuleClasses`・`clickables`・`controlNames`・`modalDialogs`・`jsxTextComments`・`chatMount`・`unusedExports`・`viewerPalette` | `__tests__/sourceRoots.ts` の `packageRoot()` が、インストール先 (`node_modules/@rag-system/<名>`) を、パッケージが挙げている `exports` の 1 つから引く。`kitDir`・`chatDir`・`sourceRoots` はそこから作る |
  | 同上 (1 ファイル 1 か所) | `important`・`hoverFeedback`・`markdownClasses`・`simulationFrame`・`aiTypesPackage`・`e2e/checks/simulation.mjs` | `kitDir`・`chatDir`・`packageRoot()` を使う |

  **持ち主へ移して消した検査は 0 件**。元の指示は「パッケージの規約の検査は AI-Router へ移るので消す (向こうにあることを確かめる)」だった。確かめると、向こう (`sskrc/ai-router` の `main`、`4fb4652`) にあるのは各パッケージの機能の試験だけで、**CSS・JSX・翻訳の規約の番人 (`style/*`・`clickables`・`controlNames`・`modalDialogs`・`jsxTextComments`・`cssModuleClasses`・`unusedExports`) は無い**。画面は 3 つのパッケージ+アプリで 1 つのページなので、番人は元からその全体を歩いていた。向こうに無いのに消すと、検査がどこにも無くなる。そのため、インストール先のソースを今までどおり歩く形にした (件数は 1,812 のうち落ちるのは 0 件。パッケージの版を上げたとき、番人が先に知らせる)。**AI-Router の側が自分のパッケージの規約を自分で持ちたければ**、固定のコミット `e7b09490` の `apps/frontend-web/src/__tests__/` から該当のものを写せばよい。

## Rust (5b-1)

`ai-contract`・`ai-host-contract`・`ai-router-client` を、Release の crate の tarball (`vendor/ai-router-crates/ai-router/apps/backend-rs/{contract,host-contract,router/client}`) への **path 依存**にした (`apps/backend-rs/Cargo.toml` と `core/Cargo.toml`)。workspace は `[".", "core"]`。`contract/`・`host-contract/`・`router/client/` と `deploy/ai-services.json` (`contract` が読んでいた表。Release の中に同じものがある) を消した。`scripts/build-info.sh` の読む表から `deploy/ai-services.json` を外した。

- 確かめ (`flock` と `systemd-run --scope -p MemoryMax=9G` で包んで流した): `cargo check --workspace --all-targets`・`cargo test --workspace` (`fs` 1,411 件・`rag-core` 280 件。落ちるのは 0 件)・`cargo clippy --workspace --all-targets --no-deps -- -D warnings` (0 件)。
- 試験の直し: `core/src/setup_script.rs` の 1 要素の `for` を直した (clippy)。`the_tree_is_one_pnpm_workspace…` は、前の段 (インストーラ) で `apps` が 1 つになったことに合わせてある。
- 生成物の書き先: `ai-contract` の 2 つの `ts_tests` (`apps/ai-types/src` へ書く) と `host-contract` の `hostTools` は、crate ごと Release の側のもの (AI-Router の `main` が持つ)。RAG-System の試験が書く生成物は `apps/frontend-web/src/types/` の 5 つだけ。
- `5b-5` (`speech_text.rs`・`wav.rs` の写し): Release `v0.2.0` の `ai-router-client` の答えに、音の長さは無い (`grep` で確かめた)。AI-Router 側が長さを返す形にしていないので、**触らなかった**。

## CI (5b-4)

`.github/workflows/ci.yml`: `ai-router-sdk`・`ai-worker` の 2 つの job と、`frontend` の `ui-kit`・`chat-ui`・`ai-types` の steps を消した。`backend`・`frontend` は、cargo・pnpm の前に `scripts/assets-dist.py ensure ai-router-assets.manifest.json` を流す (`GH_TOKEN` は Actions の秘密 `AI_ROUTER_ASSETS_TOKEN`)。`registry` の Python のロックと `audit` の pip-audit は、RAG-System に Python のパッケージが無くなったので消した。**Actions は課金の都合で動かない。書いただけで、動かして確かめてはいない**。秘密 `AI_ROUTER_ASSETS_TOKEN` は利用者が置く (`sskrc/ai-router` の Contents: Read-only。リポジトリの秘密の設定はこの作業では触らない)。

## `example-dev` の作り直しと、`example-ai-router` とのつなぎ (2026-11-07)

`example-dev` を `lxc delete --force` して、HEAD (`c44a0dd2`、`/system/version` の `dirty: false`) から `./async-setup.sh --dev` で作り直した (15 分 26 秒。`example-ai-router` はそのまま)。入ったのは `rag-backend`・`rag-frontend-dev`・`rag-index-worker`・`rag-loopback-guard`・`rag-convert.socket` と、Authentik・Collabora・Qdrant。失敗したユニットは 0。AI のユニット (Ollama・埋め込み・Whisper・AI ワーカー・AI-Router) は入らない。ホストの資産の取得 (`ai-router-assets.manifest.json`) は `gh` の認証で動き、`vendor/` に置かれた。

**経路の決め (記録)**: 同じホストの 2 つの LXD コンテナは、**AI-Router の側の `PUBLIC_BIND_ADDRESS` を `lxdbr0` のゲートウェイ `192.0.2.10` にする** (LXD の proxy がそこで待ち、AI-Router の Caddy へ PROXY プロトコルで届ける)。RAG-System の側は `AI_ROUTER_URL = "http://192.0.2.10:28190"` と `AI_ROUTER_ALLOW_PLAINTEXT = true` (ブリッジの中だけの平文) を書くだけ。LXD のネットワーク・proxy・nftables は、どちらのインストーラも新しくは持たない。AI-Router の Caddy は PROXY ヘッダを要るので、コンテナの IP (`192.0.2.18`) への直接の接続は使えない。`127.0.0.1` は RAG-System のコンテナ自身を指して届かない。トークンは `./ai-router-setup.sh tokens --env --dev` で取り、`rag-dev.toml` (git 管理外・0600) に書いて `apply-config --dev` で当てた。値は記録・ログ・コミットに残していない。**管理者のトークンは使わなかった** (使い捨てのトークンも作っていない)。

**実物の確認 (AI-Router は `example-ai-router`、実の `gemma4:e4b`・埋め込み・OCR・CLIP・読み上げ)**:

| 確かめたこと | 結果 |
| --- | --- |
| `GET /ai/status` | チャットのモデル・メディアのツール (`media_transcript`・`view_image`・`image_upscale`・`separate_audio` ほか) が出る。`/system/version` は HEAD |
| チャット 1 往復 (`POST /ai/chat`) と `search_files` | 「PotatoChips」を含む名前のファイルを返した (AI-Router のターンが、RAG-System のファイルのツールを呼ぶ) |
| インデックス (文書) | 新しい `rotation-memo.txt` が `chunk`→`embed`→`upsert`→`complete`。AI-Router の埋め込みを使う |
| 検索 | `search_rag` が固有の語 (`Zebraquartz-7731`) でその文書を返した (関連度 1.110) |
| インデックス (画像・写真) | `logo.png` が `caption`・`ocr`・`analyze`→`complete`。写真の検索 (`POST /photos/search`) が返す |
| ジョブ 1 つ | 高解像度化 (`caidas/swin2SR-lightweight-x2-64`) が `completed`。読み上げ (`POST /ai/speech`、`jf_alpha`) が `audio/wav` 82,844 バイト |
| **AI-Router を止めたとき** (`lxc stop example-ai-router`) | チャットは「AI-Router に届きません」と答える・`voice_input`/`speech_output` が `false`・ジョブの能力 (`upscale`・`separation`・`dubbing`・`subtitle_translation`) が空・ファイルの一覧と写真検索は 200 のまま。索引は `embed` が ERROR で待ち、AI-Router を戻すと、同じ文書 (`down-memo.txt`) が再試行で `complete` まで進んだ |

確かめていない: 音源の分離・画像と音楽の生成のジョブ (AI-Router 側の実機の項目)・録音や画像を添付するチャット・Web 検索のカード・MCP (人の操作か外のものが要る。`ai-router-remaining-2026-11-02.md` の「C3 の実機」のまま)。

## 画面の確認 (切り替えのあと)

`tsc -p tsconfig.app.json`・`vitest` (223 ファイル・1,814 件、落ちるのは 0)・ESLint (エラー 0。警告 103 は前から)・`e2e/build.sh WORKTREE` (Mermaid の枠の入れ子の組み立てを含む。`NODE_OPTIONS=--max-old-space-size=7000` が要る) と `e2e/checks.mjs` の全台本 (91 件が PASS、落ちるのは 0)。

## 残り

[ai-router-switch-remaining-2026-11-07.md](../plan/done/ai-router-switch-remaining-2026-11-07.md): CI を動かして確かめる (Actions の秘密と課金)・`wav.rs` の写し (AI-Router 側が音の長さを返してから)・画面の規約の番人の持ち主・パッケージの `exports` の `./package.json`。
