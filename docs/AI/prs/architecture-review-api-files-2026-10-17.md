# api のファイルの責務を分け、層の逆向きを無くした (段 H7e、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 H7 (AR-5・AR-33)。前の段: `architecture-review-chat-layer-2026-10-17.md`。

`api/mod.rs` (本体約 3,600 行) には、ルーター・認証のミドルウェア・WebDAV の LDAP ログイン (キャッシュ・試行の制限)・ブランディングが同居していた。`api/files.rs` には、ハンドラの間にアーカイブの形式の解析・ROM の判定・ZIP の集め方と書き方があった。Collabora の `cool.html` の中継は `api/system.rs` にあり、`wopi.rs` と離れていた。api は bootstrap の Google の OAuth のルーターを載せていた (逆向きの参照の最後の 1 つ)。

## 変えたこと

- `api/mod.rs` は状態 (`ApiState`)・ルーター (利用者・ワーカー・WebDAV・公開)・サーバーの起動だけになった (約 1,000 行)。
  - `api/middleware.rs`: 要求が誰か (`user_middleware`・`worker_middleware`・`dav_middleware`、認証なしの運用者) と、全部の答えに付く既定 (私的なキャッシュの規則、WebDAV の OPTIONS)。
  - `api/webdav_login.rs`: WebDAV の Basic の認証を、ディレクトリ (Authentik の LDAP) に問う。良いログインの短いキャッシュ、名前とパスワードごとに問い合わせを 1 つにまとめること、クライアントと名前ごとの失敗の上限、Samba への写し。
  - ブランディングの公開の道とファビコンの更新は `api/branding.rs` へ、ログイン中の利用者の情報は `api/auth.rs` へ。
- `api/collabora.rs`: `cool.html` の中継 (WebSocket の origin と WOPI の出どころの書き換え、CSP を保ってアプリだけが枠に入れる) とオフィスの死活を `api/system.rs` から移した。
- アーカイブの一覧と 1 つの項目の取り出し (ZIP・tar・gzip の tar・LZH・7z・RAR、件数・名前・読む量の上限、限度を超える項目の拒否と切断) を `common::archive` へ。ROM の判定を `common::rom` へ。どちらもファイルを読むだけで、層は common。
- ZIP のダウンロード: 選んだものから入れるファイルを集める部分 (読む人の可視性で木を歩く、件数とバイト数の上限、アーカイブの中の名前) と、クライアントが読むのに合わせて書く部分 (`write_zip`) を `services::zip` へ。上限を超えたときは `ZipRefusal` を返し、api が 413 にする。応答の組み立て (`stream_zip_response`) は `api/download.rs` に置いた。
- Google の OAuth のルーターを `bootstrap` から `api::google_oauth` へ移した。最初の設定のサーバー (`bootstrap::setup`) は api の上の層から使う。
- 層の検査に逆向きの参照が 1 つも無くなったので、`NOT_YET` の表は消した。`lib.rs` の `pub mod` が全部どこかの層にあることも試験で見る。

## 確かめたこと

- 全体の試験 (Rust 1517 件)・clippy・バイナリの check が通った。ソースを読む番人 (クロスサイトの変更を断る場所の数、WebDAV のログインの Samba への写し、コンソールへの出力の許可) は移った先のファイルを読むように直した。
- dev: 利用者の情報、ファビコン、オフィスの死活 (管理者)、`cool.html` が 200。WebDAV は認証なしの PROPFIND が 403、OPTIONS が 204。アーカイブの一覧が 200、フォルダの ZIP が `application/zip` で 200。答えの既定の `Cache-Control: private, no-cache` が付いた。
- dev の Caddyfile に `/api/google-drive` の中継が抜けていた (手で直した設定のずれ。セットアップの表にはある)。足したら OAuth の開始がハンドラに届いた (`client_id` が無いので 422)。dev の設定は `/etc/caddy/Caddyfile.bak-h7e` に控えた。
