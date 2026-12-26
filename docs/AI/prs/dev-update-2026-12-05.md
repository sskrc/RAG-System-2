# example-ai-router と dev を最新にした (2026-12-05)

利用者の指示 (12-05): 「AI-Router とかも処理の状態に関わらず最新にしていいから」。走っているターンやジョブの終わりは待たない。
対象は `example-ai-router` と `example-dev` の 2 つだけ。`example-demo`・`example-lan` には触っていない。

## 入れたもの

| | 前 | 後 | いつ |
| --- | --- | --- | --- |
| AI-Router (`example-ai-router`) | v0.10.0 (`ai_router` は 12-02 09:46 のビルド) | v0.11.0 (`6d5d948`) | 00:09 ビルド、00:20:44 に 再起動 |
| dev (`example-dev`) | `05e835d4` (12-02 00:23 のビルド) | `4f39bc23` | 00:13:46〜00:20:21 にインストーラ全体 (`./async-setup.sh --dev rag-dev.toml`、6 分 35 秒、終了コード 0) |
| AI-Router の取り込み | v0.11.0 (`ai-router-assets.manifest.json`、変えていない) | 同じ | |

## example-ai-router

- `example-ai-router.toml` が作業ツリーに無いので、インストーラ (`./ai-router-setup.sh --dev`・`apply-config`) は使っていない。
  前回まで (`readable-row-ids-2026-11-24.md`・`model-switch-unload-refused-2026-12-02.md`、どちらも AI-Router の記録) と同じに、
  コンテナの中で `setup/container/60-builds.sh` の dev の手順を写した使い捨ての台本で、ビルド用の利用者 `ai-dev-build` としてビルドした。
  - Rust: `build_rust` と同じ選び方 (`-p ai-router-core` の `embedding_service`・`whisper_service`・`ai_convert_run` と `-p ai-router` の
    `ai_router`・`ai_router_image`)。`--release --locked`、`systemd-run --scope -p MemoryMax=6G` の中で `CARGO_BUILD_JOBS=2`。
    `ai-router-core` も 12-01 から変わっていたので、AI サービスの 3 つも作り直した (前のビルドは 12-01 20:55)。
  - 管理画面: `build_admin_ui` の dev の枝と `publish_ai_router_admin` のとおり (`web-src` に写して `pnpm build`、`current` を差し替え)。
    前の画面は 12-01 20:54 のもので、v0.10.0・v0.11.0 の版上げと `userJobs.generated.ts` が入っていなかった。
- v0.10.0 (`e4c7b22`) から HEAD までで Rust と文書のほかに変わったのは、README・2 つの `package.json`・`userJobs.generated.ts` だけ
  (ai-worker・`setup/`・`scripts/` は変わっていない)。ビルドした 2 つで全部入る。
- 先に `router.db` を SQLite の backup でコンテナの `/root/router.db.before-v0.11.0-2026-12-05` に写した (`integrity_check` は ok)。
- v0.11.0 (`2206eab`・`a0bb786`) は DB の形 (マイグレーション・表) を変えていない。エンジンの能力 `image_input` は、エンジンが
  `GET /api/ai/image` で言うもので、表には持たない。dev の画像のエンジンは `image_input` を言わないので、`/v1/images/edits` は
  `image_input_not_supported` を返すはず (向こうの記録 `img2img-2026-12-04.md` の「しなかったこと」)。
- CLAUDE.md の順 (取る側を先に新しい版へ) に合わせ、`ai-router` の再起動は dev のインストールが通った後にした。
- 00:20:44 に `ai-router` を、続けて作り直した `ai-embedding`・`ai-whisper` を再起動した (走っている処理は待たない、という指示のとおり)。
  `ai-convert` は socket で起こすので、次の呼び出しから新しいものになる。コンテナ自体は止めていない (GPU を CDI で付けており、止めると戻らない見込み)。

## dev の DB

- `ai_chat_sessions` に列 `writable_places` が増えた (`0fbb97d7`、Issue #28)。バックエンドは `metadata.sql` と違う表の DB を開かない。
- `rag-backend`・`rag-index-worker` を止め、`metadata.db` を開いているプロセスが無いことを `/proc/*/fd` で確かめてから、SQLite の backup で
  `metadata.db.bak-align-2026-12-05` に控えた (`integrity_check` は ok)。
- 使い捨ての台本で、バックエンドの `schema_objects`/`normalize_ddl`/`schema_differences` と同じ比べ方をした。
  違いは `table ai_chat_sessions` の 1 つだけ。`system_config.db` (`config.sql`) は違い 0。
- 先に DB の写しで試してから、本物で組み直した (表を別名にする → 今の定義で作る → 共通の列を写す → 古い表を消す → 索引とトリガーを作り直す。
  `foreign_keys=OFF`・`legacy_alter_table=ON` で、子の表の `REFERENCES` は書き換わらず、`ON DELETE CASCADE` も走らない)。
  `ai_chat_sessions` の行を `rowid` で指すものは無い (主キーは TEXT)。
- 結果: `ai_chat_sessions` は 372 → 372 行 (`writable_places` は既定の `[]`)。全 77 表の行数を前後で比べ、変わった表は 0
  (メッセージ 1,202・添付 2,320・予定 1 ほか)。違いは 0、`foreign_key_check` は空、`integrity_check` は ok。
- 写しの試験の作業場所 (DB の全体の写し) は消した。

## dev のインストール

- 2 つのサービスを止めたまま、ホストのリポジトリの根から `./async-setup.sh --dev rag-dev.toml` を流した。`rag-dev.toml` (git の外) の
  `ENABLE_GPU = "none"` はそのまま (`lxd-cdi-gpu-fix-2026-11-30.md`)。
- 終了コード 0。バックエンドの `fs` は 00:20:17 のビルドで、`4f39bc23` (このときの HEAD。dev は作業ツリーをそのままビルドする) を含む。
- 途中の警告: Authentik の LDAP のアウトポストの像が、固定したダイジェストと違う (動いているのは `ghcr.io/goauthentik/ldap:2026.5.6`)。
  インストーラは止まらず、今回の変更と関わりが無いので、見ただけで何もしていない。ほかは平文 HTTP の注意など、いつもの警告だけ。

## 確かめたこと

- example-ai-router: `/healthz` は `{"status":"ok","version":"0.11.0"}`。`ai-router`・`ai-embedding`・`ai-whisper`・`ai-birefnet` が active、
  再起動のあと (00:20:40〜) の `ai-router`・`ai-embedding`・`ai-whisper` の journal に ERROR・WARN は無い。
- dev の設定 DB (`system_config.db` の `settings`、env に勝つ) の URL とトークンで、dev から AI-Router に `GET /v1/capabilities` を送って 200
  (`router.version` は `0.11.0`、llm 11 行ほか、`background-removal` も `up`)。`GET /v1/engines` の `image-gen` に `image_input` は出ない
  (dev の画像のエンジンが言わないため。上の「example-ai-router」)。
- dev: `rag-backend`・`rag-index-worker`・`caddy`・`rag-frontend-dev`・`rag-sandbox-broker` が active、`rag-backend` の再起動は 0 回。
  起動後の journal に `SchemaMismatch` や DB の誤りは無い (`rag-index-worker` は ERROR・WARN 0)。出ている ERROR は 12-02 からの `生成画像.jpg` の `415 unsupported_media` と
  プレビューの `convert` の失敗だけ (このファイルごとの失敗で、今回と関わりが無い)。
- dev はログインありなので、`/api/fs/system/version` と `/api/fs/ai/chat/capabilities` はログインなしでは `401`。画面からのログインと、
  本物のモデルでのチャットは試していない。版はバイナリに入ったコミットで確かめた。
- 触っていない 2 つ (読むだけ): demo は v0.10.0 のクライアントのまま、AI-Router の再起動の後 (00:21:05) の `/api/fs/ai/chat/capabilities` で
  AI-Router `up`・`background-removal` `up`。lan はログインありで `401`、見ていない。

## 残したもの

- 控え: example-ai-router の `/root/router.db.before-v0.11.0-2026-12-05`、dev の `/srv/rag-data/metadata/metadata.db.bak-align-2026-12-05`。
- 使い捨ての台本 (ビルド・比べて組み直す・行数) はコンテナから消した。
