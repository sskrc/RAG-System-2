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
