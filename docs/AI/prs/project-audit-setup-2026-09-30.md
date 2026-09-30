# 監査 段 18: 構築スクリプトと公開面 (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 18。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## 共通部品

| 何を作ったか | どこ |
| --- | --- |
| 設定表の検査に (e) を足した: Rust のバイナリ (fs・rag_index_worker・whisper_service・llama-native-launcher) が読む名前は backend.env に、ai-worker が読む名前は ai-worker.env に書かれるか。書かれる名前は、表の書き込み先 (b / a) と、`write_backend_env` / `write_ai_env` が直に書く行 (RAG_DATA_DIR・FS_OIDC_* など) から取る。セットアップ中にだけ走るスクリプトは許可リストの `@setup-time`、わざと書かない読み手は `@env-exempt` で外す | `scripts/check-settings-registry.sh`、`scripts/settings-registry-allow.txt` |
| 同じく (f) を足した: 利用者向けの文書 (README・docs/*.md・rag-deploy.toml.example) に出てくる、表の名前と同じ接頭辞 (FS_・AI_・PHOTO_ …) の語が、表にも許可リストにも無ければ落とす。直す予定の既知のもの (PA-298・PA-299 の 9 件) は `@doc-stale <文書> <名前>` に書き、文書から消えたら行を消すよう促す | 同上 |
| env を読むヘルパの別名 (`use env_opt_out as env_flag_enabled`) もヘルパとして数える。これが無いと、別名で読む名前 (AI_YTDLP_ALLOW_PRIVATE_URLS など 7 件) が「読まれている」に入らなかった | `scripts/check-settings-registry.sh` |

CI の registry ジョブは前から `scripts/check-settings-registry.sh` を回しているので、(e)・(f) もそのまま CI で落ちる。

## PA-295 (low)・PA-248 (medium)・PA-302 (low): 設定表の書き込み先と既定値が読み手と合っていない

- PA-295: AI_VECTOR_SIZE・AI_YTDLP_ALLOW_PRIVATE_URLS・PHOTO_VIDEO_MAX_FRAMES・AI_INDEX_MAX_UNITS_PER_FILE は Rust が読むのに書き込み先が `ca` (ai-worker.env)、LLAMA_CPP_LIBRARY_PATH は `c` だけで、どれも backend.env に載らず、設定しても効かなかった。
- PA-248: 索引ワーカー (backend.env で起動) は INTERNAL_BACKEND_API_URL を読むのに、書き込み先は `ca` で、既定も固定の 3000 だった。FS_API_PORT を変えると、索引ワーカーは自分のバックエンドに届かなくなった。ai-worker の既定も 3000 の固定。
- PA-302: FS_OIDC_ADMIN_ROLES の既定は固定の RAG-Admin で、セットアップが作る管理者グループ (OIDC_ADMIN_GROUP) を変えると、管理者が 1 人もいなくなった。

| 何を変えたか | どこ |
| --- | --- |
| 4 件の書き込み先を `ca` → `cb`、LLAMA_CPP_LIBRARY_PATH を `c` → `cb` (ai-worker はどれも読まない) | `async-setup.sh` の settings_table |
| INTERNAL_BACKEND_API_URL を `cba` にし、既定を `http://127.0.0.1:${FS_API_PORT}/api/v1/internal` にした。FS_API_PORT は ai-worker の既定にも使うので `cba` | 同上 |
| 索引ワーカーの既定は `default_internal_api_url()` (FS_API_PORT から作る)。ai-worker の既定も FS_API_PORT から作る (空で書かれたときは AI ノードの印なので空のまま) | `workers/rag_index_worker/config.rs`、`apps/ai-worker/ai_worker_common.py` |
| FS_OIDC_ADMIN_ROLES の既定を `$OIDC_ADMIN_GROUP` にし、説明に「別名にするなら両方を書く」を足した | `async-setup.sh` の settings_table |
| (e) で見つかった同じ型の 1 件: バックエンドはログアウト後の戻り先に APP_PUBLIC_URL を読むが、書き込み先は `c` だった。戻り先は FS_OIDC_REDIRECT_URL (APP_PUBLIC_URL から作る) にも落ちるので結果は同じだったが、`cb` にした | 同上 |
| `docs/settings-reference.toml` を `./async-setup.sh settings --toml` で作り直した | `docs/settings-reference.toml` |

backend.env と ai-worker.env はセットアップが書くので、dev に効くのは次の dev のセットアップから。

### 確認

- `scripts/check-settings-registry.sh`: (a)〜(c)・(e)・(f) とも OK。直す前の表では (e) が上の 7 件 (PA-295 の 5 件・INTERNAL_BACKEND_API_URL・APP_PUBLIC_URL) を出し、(f) が AI_Chat.md の 8 件と ai-features.md の 1 件を出した。
- async-setup.sh を関数だけ読み込んで `apply_setting_defaults` を回し、FS_API_PORT=3100・OIDC_ADMIN_GROUP=Ops-Admin で INTERNAL_BACKEND_API_URL が `:3100`、FS_OIDC_ADMIN_ROLES が Ops-Admin になること、`settings_for_dest b` / `a` に新しい名前が入ることを見た。`bash -n` (ホスト側とコンテナ側のヒアドキュメント)。
- `cargo test --lib` 703 件 (足したもの 1 件: 既定の URL が FS_API_PORT に従う)。clippy 0 件。ai-worker の式は、未設定・FS_API_PORT=3100・空で書かれた場合の 3 通りを python3 で評価した。
