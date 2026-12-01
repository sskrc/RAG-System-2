# チャットから画像の背景を消す道具 `image_remove_background` を足した (AI-Router v0.10.0 を取り込んだ) (2026-12-01)

利用者の依頼 (12-01): 「画像の背景削除ツールが AI ルータに入ったので AI がそれを呼び出せるようにする」。
方針は `chat-background-removal-2026-12-01.md` (plan) の C1〜C3。AI-Router の側は `birefnet-background-removal-2026-12-01.md`・
`release-v0-10-0-2026-12-01.md` (向こうのリポジトリ)。

## 変えたこと

- **AI-Router v0.10.0 の取り込み** (C1): `ai-router-assets.manifest.json` を `assets-dist.py pin` で v0.10.0 に (crate の束 `0371afd5…`・
  型の tgz `03b7e7ee…`。向こうで 2 回作って同じバイトだったもの)。`package.json` の override・`apps/frontend-web/package.json`・
  `pnpm-lock.yaml` (tgz の名前と integrity と `version`。`version` を 0.9.0 のまま残して demo の `pnpm install --frozen-lockfile` が
  `ERR_PNPM_UNEXPECTED_PKG_CONTENT_IN_STORE` で落ち、後のコミットで直した)・`Cargo.lock`・`CLAUDE.md` と `docs/assets-distribution.md` の版。
  `Family`・`ServiceKind` を `_` 無しで挙げる `match` はこのリポジトリに無く、そのままコンパイルが通った。
- **道具 `image_remove_background`** (`turns/cutout.rs`、新): 会話の画像 1 枚を `POST /v1/images/background-removal` に送り、
  答えの PNG を会話のファイル (`<元の名前>-nobg.png`・`-mask.png`、`Kind::Image`) にする。ジョブではなく 1 回の要求
  (`RouterSide::remove_background`。トークンの場所を取ってから呼び、答えは置き場の残りまで)。
  欄は `target`・`output` (`rgba` 既定・`mask`)・`background_removal_model`。どちらも AI-Router が `GET /v1/engines` の
  `background-removal` で言ったものに頼む前に照らし、外れはモデルが直せる誤り。入力は 64 MiB まで。失敗はコードごとの文 (`told`)。
- **出す条件**: AI-Router が `background-removal` を使えると言うとき (`CUTTER` のスイッチ、`router_offers`)。行 `Needs::Router`
  (`jobs: false`)、提供元 `builtin:media`、確認のカードなし。
- **AI-Router が言ったことの通り道**: `Reachability::background_removal` (ハーネス、既定 `None`、`Arc` も転送)・
  `ChatReach::background_removal`・`Liveness::background_removal`・`ChatMedia::background_removal`。`mesh_engines` と同じ形。
- 画面: `chatTools.generated.ts` (手で直す表) に行、`ja.json`・`en.json` に名前と説明。文書: `docs/AI_Chat.md`。
- **能力の答えの `services`** (`chat/contract` の `RouterService`): `background-removal` を足した (`ALL` は 10)。無いと、道具は出るのに
  チャットの能力の画面に背景の除去の状態が出なかった (demo に入れて `/api/fs/ai/chat/capabilities` を見て気づいた)。
  `capabilities.generated.ts` は `AI_CHAT_WRITE_GENERATED=1 cargo test -p ai-host-contract --features ts` で書き直し、`ja.json`・`en.json` に
  サービスの名前を足した。
- 透過の画像の調査 (`transparent-image-generation-2026-12-01.md`) に、この道具で道ができたことを書いて done へ移した。

## 確かめたこと

- `cargo clippy --workspace --all-targets -- -D warnings`: 0 件。
- `cargo test -p fs --lib`: 1 回目は 1,685 件が通り、表の数を見る `the_table_says_what_each_tool_is` (19 → 20) だけが落ちた。直したあと
  `ai_chat::turns` の 63 件と、足した 3 件 (`cutout.rs`: 欄を言ったものに照らす・定義が言ったモデルと出力を並べる・コードごとの文) が通る。
  `cargo test -p ai-harness --lib`: 299 件。
- 画面: `tsc -p tsconfig.app.json --noEmit` 0 件、`src/chat` の vitest 117 ファイル・907 件。
- `RouterService` を足したあと: clippy 0 件、`cargo test -p fs --lib ai_chat` 382 件、`-p ai-host-contract --features ts` 29 件、
  `-p ai-harness --lib` 299 件、`tsc` 0 件、`src/chat` の vitest 907 件。
- 本物の AI-Router を通した確かめは、dev・demo・新しいコンテナに入れたあと (plan の C7)。

## 動いているものに入れたこと

- **AI-Router** (`ai-router-dev`): `ai_router` を `e4c7b22` (v0.10.0) で作り直して再起動 (`/healthz` は `0.10.0`)。`birefnet` の行は利用者が管理画面で足した。
- **dev** (`rag-system-dev`): 12-02 00:00 と 00:21 にインストーラ全体 (`./async-setup.sh --dev rag-dev.toml`、どちらも終了コード 0)。
  `rag-backend`・`rag-index-worker`・`caddy`・`rag-frontend-dev` が active。dev の AI-Router のトークンで `GET /v1/capabilities` の
  `background-removal` は `up` (行 1)、`GET /v1/engines` は `general`・`matting`・`lite` と `rgba`・`mask`・36,000,000 画素。
  コンテナの中から `POST /v1/images/background-removal` に 640×480 の PNG を送り、`rgba` は 200 の RGBA の PNG (1 回目 8.0 秒)、
  `mask` は 200 の灰色の PNG (1.2 秒)、どちらも 640×480 だった (ルーターを通した切り抜きは、向こうの記録では未確認だった)。
- **demo** (`rag-system-demo`): 3 回流して 3 回目 (`0096f1a9`) で通った。1 回目 (`51e06c75`) は通ったが、能力の `services` に
  `background-removal` が無いと分かって `05e835d4` を足した。2 回目は `pnpm-lock.yaml` の `version: 0.9.0` の取り残しで `pnpm install` が落ちた
  (前のサイトはそのまま)。入れる前の demo は、AI-Router の新しい種類を古いクライアントが読めず、チャットの AI-Router が `unknown` だった。
  入れた後: `/api/fs/system/version` は `0096f1a9` (dirty なし)、`/api/fs/ai/chat/capabilities` は AI-Router `up`・`background-removal` `up`・
  `tools.names` に `image_remove_background`。`https://demo.rag-system.reach-world.net/` は 200。DB の形は前の版から変わっていない。
- **新しいコンテナ** (`rag-system-lan`、設定は git の外の `rag-lan.toml` と `rag-lan.secrets.env`): `rag-dev.toml` の写しで、
  コンテナの名前・待ち受け `0.0.0.0:28100`・`29100`・公開の URL `http://192.168.1.62:28100`・`:29100`・実ファイル `~/rag-system-lan-data`・SMB だけを変えた
  (SMB の口は 445 に固定で、`0.0.0.0:445` は dev の `100.89.33.65:445` とぶつかるので切った)。本番の形 (`./async-setup.sh rag-lan.toml`)、
  12-02 00:48 に 15 分 55 秒で終了コード 0。`rag-backend`・`rag-index-worker`・`caddy` と Authentik・Collabora・Qdrant が動き、
  `192.168.5.3:28100` は 200、`:29100` は 302。AI-Router は同じトークンで `background-removal` `up`。
  dev の設定 DB (`system_config.db` の `settings`) の値を 18 行写した (`ai_assignments`・`ai_tool_policy`・`external_services` ほか。
  コンテナごとの `oidc_*`・`instance_name` と、コードがもう読まない古い鍵は写していない)。
- **新しいコンテナのログインはまだできない**: バックエンドは OIDC の発見を公開の URL (`http://192.168.1.62:29100`) で行うが、このホストと
  コンテナからそこへの接続はルーターに断られる (connection refused)。ルーターの転送 (と内側からの折り返し) は利用者の仕事: user-actions の U25。
- dev の journal に出ている `photo_index_worker` の `415 unsupported_media` (`生成画像.jpg`) と `photo_preview_worker` の `Stream map ''` は、
  この変更と関わりの無いファイルごとの失敗で、見ただけで直していない。
