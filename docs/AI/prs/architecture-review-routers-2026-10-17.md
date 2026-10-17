# ルーターを呼び手の種類で分け、バックエンドが /api/fs をそのまま受けるようにした (段 H2、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 H2 (AR-25 の残り・AR-26・AR-27)。

これまで、全部の認証の要るルートが `/api/v1/internal` に並び、1 つの `auth_middleware` の後ろにあった。

- ブラウザの `/api/fs` は、Caddy と Vite が `/api/v1/internal` に書き換えて渡していた。
- ワーカー専用のルート (タスクの claim・ack、メディアのゲート、ログの POST、インデックスの結果の書き戻し) にも、ログインした利用者なら誰でも `/api/fs/...` から届いた。そこで 22 のハンドラが、冒頭で `ensure_internal_request` を書いて内部トークンを確かめていた。インデックスの結果の書き戻しのうち 3 本は、トークンでなくファイルへの Write で判定していた。
- `/api/auth/*` と `/api/wopi/*` は、ミドルウェアの内側に登録してから、パスの前方一致で素通しにしていた。

## 変えたこと

- `api::build_router` は、呼び手ごとの部分のルーターを合わせる:
  - `user_router`: `/api/fs/...`。ミドルウェアは `user_middleware` で、セッションか、無認証なら Caddy を通った運用者。内部トークンは受けない
  - `worker_router`: `/api/v1/worker/...`。ミドルウェアは `worker_middleware` で、信頼できる位置からの内部トークンなら `Principal::Worker`。AI ノードのトークンは `/api/v1/worker/ai/worker-config` だけで `Principal::AiNode`
  - `dav_router`: `/dav`。ミドルウェアは `dav_middleware` で、Basic のログインか、無認証なら運用者
  - ログインの流れと WOPI: どのミドルウェアにも載せない。それぞれが自分の資格情報 (OIDC の state、WOPI のアクセストークン) を確かめる
  - 公開の共有・公開ページ・ブランディング: 今までどおり
  `auth_middleware` は、`authentication_required` (設定を読み、閉じる側に倒し、`is_admin_uid` に知らせる) と、上の 3 つと、`operator_without_authentication` に分けた。
- ワーカーの道:
  - ワーカー専用のルート 26 本を `worker_router` だけに置いた: タスク 13 本・メディアのゲート 3 本・ログの POST・要約の push・動画のキャプションのフレーム・worker-config・文字起こし・フレームのキャプション・画像のキャプション (結果と fresh)。
  - インデックスがブラウザと同じものを読む 5 本は、両方に載せた: ファイルの中身・サムネイル・`metadata/uuid`・メディアのメタデータ・設定 (GET)。
  - `ensure_internal_request`・`ensure_internal_or_ai_request` は消した。
  - `/api/fs/logs` は GET (管理者の操作ログ) だけになった。
- ワーカーの既定の宛先:
  - RAG のインデックスのワーカーとメディアのゲート: `INTERNAL_BACKEND_API_URL` の既定が `http://127.0.0.1:<FS_API_PORT>/api/v1/worker`
  - ai-worker: 同じ既定
- Caddy と Vite:
  - `/api/fs` の `uri replace` と Vite の `rewrite` を消した。
  - Caddy が 404 にするのは `/api/v1/worker*` (と `/api/ai*`)。
  - 設定の表 (`INTERNAL_BACKEND_API_URL`・`FS_INTERNAL_API_TOKEN`・`FS_AI_INTERNAL_API_TOKEN`・`FS_INTERNAL_TOKEN_ALLOW_PROXIED`) の説明を直し、`docs/settings-reference.toml` を作り直した。
- フロントの `paths.ts` とモバイルの `api_client.dart` の注記から、書き換えの話を消した。docs/architecture.md・setup.md・ai-features.md・sharing.md のパスも直した。

## 確かめたこと

- 試験:
  - ワーカーの道は、内部トークンで uid 0。ヘッダの `X-User-ID` は効かない
  - AI ノードのトークンは worker-config だけで、身元は無い (AuthUid は 401)
  - トークンが違えば 403
  - どちらのトークンも利用者の道 (`/api/fs/user/info`) では 401
  - ミドルウェアの本文の番人 (クロスサイトの断り・無認証の分岐の順・WebDAV のログインの Samba への写し) を新しい関数に合わせた
  - フロントの契約の試験 (`apiRoutes.contract.test.ts`) は、フロントの `/api/fs` がバックエンドの同じパスに着く形にした。ワーカーのルート (`/api/fs/tasks/claim`) はブラウザの道に無いことも見る。このコミットを最初に打ったときは、この試験を直し忘れていて落ちていた (次のコミットで直した)
  全体の試験 (Rust 1513 件、フロント 1821 件)・clippy・tsc・`check-settings-registry.sh`・`check-proxy-routes.sh` が通った。
- dev: Caddyfile を新しい形に書き換えて再読み込みし、ai-worker.env の `INTERNAL_BACKEND_API_URL` を直した。
  - ブラウザの `/api/fs/user/info` は書き換え無しで 200
  - Caddy を通した `/api/v1/worker/config` は 404。古い `/api/v1/internal` も 404
  - バックエンドのポートで、内部トークン付きの `/api/v1/worker/config` は 200。トークン無しは 403
  - 内部トークンだけで `/api/fs` を問うと 403 (無認証の運用者は Caddy を通った要求だけ)
  - ブラウザから `/api/fs/tasks/claim` は 404 (前は書き換えで届いた)
  - AI ノードのトークンで worker-config は 200
  - アップロードしたファイルを、インデックスのワーカーが新しい宛先で処理した
  - WebDAV の PROPFIND は 207
  - AI サービス (clip・face・yomitoku) を再起動して、エラー無しで設定を読んだ
  - Vite の dev サーバーを直接叩くと 403 になるのは、前と同じ (Caddy を通らない要求は無認証の運用者にならない、SE-14)
