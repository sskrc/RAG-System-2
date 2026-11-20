# ai-chat を戻す 段 C13: dev と demo に載せる (2026-11-21)

方針: [ai-chat-move-back-2026-11-20.md](../plan/open/ai-chat-move-back-2026-11-20.md) の段 C13。載せた版は main の `6cda72f3` (C11b)。秘密の値はこの文書にもログにも書いていない。

## 載せたもの

| 対象 | 入れ方 |
| --- | --- |
| rag-system-dev | `./async-setup.sh --dev rag-dev.toml` (7 分 47 秒)。作業ツリーの追跡ファイルは HEAD と同じ (差は他の作業の追跡外のものと docs の 2 つの削除だけ。流す直前に `git diff --quiet HEAD` で確かめた)。`/system/version` は `6cda72f3`・`dirty: false` |
| rag-system-demo | `./async-setup.sh rag-demo.toml` (本番の形)。`/system/version` は `6cda72f3`・`dirty: false` |

- **DB の作り直し 1 回ずつ**: スキーマの差は `ai_chat_engine_*` の 4 表 (と、種の行 1 つ) の足しだけ。バックエンドを止め、`sqlite3.backup` で退避 (`metadata.db.bak-c13-2026-11-21`、`system_config.db.bak-c13-2026-11-21`)、HEAD の `metadata.sql` で新しいファイルを作って行を写した (trigger を外して付け直す・初期の行を消す・WITHOUT ROWID・FTS は表ごと写す・`sqlite_sequence`)。dev は 55 表 9,222 行、demo は 427 行で、写した表は行数が全部一致。`foreign_key_check` 0・`integrity_check` ok・trigger 32 本を付け直した。新しいバイナリは `SchemaMismatch` なしで起動した。先に写しで試した。道具は使い捨て (リポジトリには置かない)。
- **設定**: `rag-dev.toml`・`rag-demo.toml` (git の外) の `AI_CHAT_URL`・`AI_CHAT_ALLOW_PLAINTEXT`・`AI_CHAT_TOKEN` は、設定の表から消えているので「未知の設定」で止まる。3 行とその注釈を消した。トークン (AI-Router 0.6.0 の新しいもの) は toml と `backend.env` が一致していることを、値でなくハッシュで確かめた。dev の toml には `AI_CHAT_YT_DLP = true` を足した (既定は false。確かめのため)。
- **リポジトリの直し**: `setup/container/60-builds.sh` の `pnpm build` に `NODE_OPTIONS=--max-old-space-size=6144` を付けた。Node の既定のヒープはコンテナのメモリの約 4 分の 1 で、8 GiB に絞ったコンテナ (ホストの OOM よけ) では約 2 GiB になり、画面のビルドが `heap out of memory` で落ちた。失敗してもインストーラは「完了」と言い、`frontend-build.sha256` を書き、`index.html` の無い画面を公開した (demo が一時、画面なしになった。流し直して戻した)。**失敗を完了にする点は直していない** (残り)。

## 確かめ (dev)

| | 結果 |
| --- | --- |
| a. `/system/version`・`/system/services`・AI-Router | `6cda72f3`・`dirty: false`。`services` は `office`・`qdrant`・`ai-router` の 3 行で **ai-chat の行は無い**。ai-router は `up` (0.6.0・llm・embedding・tts ほか全部 `up`)。`backend.env` に `AI_CHAT_URL`・`AI_CHAT_TOKEN` は無い |
| b. root の converter の試験 | `rag-dev-build` で `cargo test -p rag-core --lib --no-run` (別の target)、root で `converter` を走らせて 32 件通った。`a_converter_does_not_see_run`・`a_converter_with_the_network_sees_only_the_resolver_file_in_run` は skipped でなく通った (`open_tree`・`move_mount` は LXD の中でも通る) |
| c. 仲立ち | `docker info` の Runtimes に `runsc`・像 `rag-sandbox-code:1`・`rag-sandbox-broker.socket` が active・enabled。仲立ちの `status` は `ready: true`。ただし**コンテナを作る所で止まった** (下の調査)。dev は gVisor を 20261109.0 に固定して通した |
| d. チャットの通し | 1 ターンは答えた。待ちの状態は `status` の `stage` が `model_loading`→`inference` で来た。`run_code` は `print(6*7)` が `正常終了 (404 ms)`・`42` (固定後)。`yt_dlp_download` は `pending_operation` のカードが出て止まった (実際には落としていない)。`POST /api/fs/ai/speech` は 200・`audio/wav` (RIFF)・15 万バイト。モデルは「Qwen3.8Flash-Next」の行 (`router/c6b2d5d7-…`) |
| e. `HTTP_PROXY` の影響 | ユニットに `HTTP(S)_PROXY=http://127.0.0.1:18411`。載せたあとのログに、proxy が元の失敗は無い。`office`・`qdrant`・`ai-router` は `up`。AI-Router へは写真の索引が 415 まで届いている (壊れた `生成画像.jpg` 1 件の `unsupported_media` と、そのプレビューの `convert` の失敗。前の日から同じ) |
| f. ファイルの分離 | 会話 A の添付 (`red.png`) の URL は、A の id で 200、別の会話 B の id・無い会話の id で 404 (同じ 54 バイトの答え) |

## demo

トップ `/` 200・`/browser.html` 200・LAN の `192.168.5.3:28090` 200。`/system/services` は 3 行・ai-router `up`。チャットは 1 ターン答えた (`status` の `inference` が来て `done`。モデルを載せるのに 1 分かかった)。`run_code` は demo では動かない (下の調査)。

## 見つけたもの

- gVisor 20261116 が入れ子の LXD で `run_code` のコンテナを作れない: [gvisor-20261116-in-lxd-2026-11-21.md](../research/open/gvisor-20261116-in-lxd-2026-11-21.md)。dev に置いた回避 (20261109.0 の写し・`apt-mark hold runsc`) は手の作業で、インストーラには入れていない。
- 画面のビルドの失敗を完了にする点 (上)。

## 残り

- gVisor の件の直し方の判断 (固定・LXD では別の設定・本番の機械での確認)。
- 失敗した画面のビルドをインストーラが止めること。
- stdio の MCP の実機の確かめ (C11b の「dev で確かめること」の 4。この段の確かめに入れなかった)。
