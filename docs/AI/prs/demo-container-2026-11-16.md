# demo コンテナ `rag-system-demo` を立てた (2026-11-16)

`demo.rag-system.reach-world.net` で公開する、認証なしの demo コンテナ。コードは変えていない。設定ファイル `rag-demo.toml` (git の外・`/*.toml` で無視される) を書いて `./async-setup.sh rag-demo.toml` (本番の形。dev ではない) を流した。11 分。鍵・トークンはこの文書に書かない。

## dev との違い

| | dev (`rag-system-dev`) | demo (`rag-system-demo`) |
| --- | --- | --- |
| 入れ方 | `--dev` (ホストの木をマウント・Vite) | 本番の形 (追跡ファイルの tar を送りビルド・Caddy が配信) |
| 実ファイル (`RAG_DATA_DIR`) | `/data/rag-system` | `/home/riichi/rag-system-demo-data` (`/data` は root 所有で sudo が要るため) |
| 待ち受け | `100.89.33.65` の 28080・29000・445 | `192.168.5.3` の **28090** (アプリ)・**29090** (Authentik) |
| 公開 URL | `http://100.89.33.65:28080` | `https://demo.rag-system.reach-world.net` |
| SMB | 有効 | **無効** (無認証で公開するので 445 は出さない) |
| AI-Router・ai-chat・トークン | — | dev と同じ (`AI_ROUTER_URL`・`AI_CHAT_URL`・各トークン) |
| 認証 | なし | なし (`FS_AUTH_ENABLED=false`・`ALLOW_NO_AUTH_REMOTE=true`) |

秘密 (Authentik・Qdrant など) は demo 用に新しく生成した (`rag-demo.secrets.env`)。

## 確かめたこと

- 単位 `rag-backend`・`rag-index-worker`・`caddy` は active。Docker の 6 つ (Authentik 4・outpost・qdrant・collabora) が up。
- `http://192.168.5.3:28090/` が 200。`/api/fs/system/version` は `b5a0e8e1`・`dirty: false`。
- `/api/fs/system/services`: office・qdrant・ai-router (0.5.0)・ai-chat が `up`。`/ai/status` は `online`・`voice_input: true`。
- `Host: demo.rag-system.reach-world.net` を付けても 200。

## 済んでいないこと (ホストの外)

`demo.rag-system.reach-world.net` はルーターの nginx に向いている。そこに、このホストの `192.168.5.3:28090` へ中継する設定と、このホスト名の証明書がまだ無い (https は証明書の名前が合わず失敗する)。ルーター側の設定は運用者が行う。

## 追記: AI が使えなかった件 (2026-11-16)

「使えるモデルがありません」で止まった。**demo 固有ではなく dev も同じ**だった。

- **原因**: AI-Router 0.5.0 の `/v1/capabilities` が新しい service kind (`mesh-gen`・`video-gen`) を返すようになり、11/15 06:26 に建てた `ai-chat-dev` と 06:34 に建てた `rag-system-dev` のバックエンド (古い ai-router クレート) がそれを読めなかった (ai-chat は router を `unknown` のまま・RAG-System は `unknown variant video-gen` で `down`)。AI-Router の答えは 200 で来ていた。
- **直したもの**: `ai-chat-dev` を ai-chat HEAD `729dcda` と AI-Router v0.5.0 のクレートで作り直した (`~/ai-chat-dev-2026-11-14-clean` を HEAD の `git archive` に・`git ls-tree` と一致 918 ファイル・`./ai-chat-setup.sh --dev` 1 分 27 秒)。インストーラが戻した proxy デバイス `ai_chat` の `listen` を `0.0.0.0:28210` に戻した。コードは変えていない。ai-chat のトークン `rag-system-dev` の AI-Router のトークンへの結び付けも、ai-router-dev のトークンから `set-router-token` で結び直した (値は出していない)。
- **demo の設定**: 既定のチャットの行 (`Gemma4-E4B`) は Ollama にモデル (`gemma4:e4b`) が無く 502 になるので、`rag-demo.toml` に `AI_ASSIGNMENTS` で `Qwen3.8Flash-Next` (行 `d9226245-…`) を足し `apply-config` した。
- **確かめた**: ai-chat の `router` が `up`・行 2 つが up・ツール 18。demo の `POST /ai/chat` が最後まで答える (「日本の首都は?」→ 東京)。
- **残り**: `rag-system-dev` のバックエンドは古いまま (dev の `/system/services` で `ai-router`・`ai-chat` が `down`・チャットは「使えるモデルがありません」)。dev の release を HEAD で作り直す (`dev-redeploy-2026-11-15.md` と同じ手順) まで直らない。キャプションの 502 は、同じ `Gemma4-E4B` の行にモデルが無いため (AI-Router 側の運用)。

## 追記: ディスクの空け方

空きが 30GB (97%) まで減っていたため、Rust のビルドの残り `RAG-System-2/apps/backend-rs/target` (81GB・一部は dev コンテナの root 所有でコンテナの中から消した) と `ai-router/apps/backend-rs/target` (36GB)、マウントされていない `~/ai-router-rn11-clean` (3.6GB。設定の写しは `~/ai-router-dev-config-keep/` に残した) を消した。空きは 150GB (84%)。`~/ai-router-2026-11-09-clean` は ai-router-dev の dev-source のマウント元で設定と管理トークンが入っているので消していない。
