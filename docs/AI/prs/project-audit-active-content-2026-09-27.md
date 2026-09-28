# 監査の段 1: ユーザーの HTML / SVG / XML を返す応答を 1 か所で守る (2026-09-27)

方針: [project-audit-fixes-2026-09-26.md](../plan/done/project-audit-fixes-2026-09-26.md) の段 1。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) の PA-1・PA-2・PA-3・PA-4・PA-29 (直したので本文から消した)。

ユーザーのファイルのバイト列を、名前から決めた Content-Type でそのまま返す応答は、アプリと同じオリジンで開かれる。
HTML や SVG なら中のスクリプトが閲覧者のセッションで動く。`CSP: sandbox` で守っていたのは通常の本文の経路だけで、
アーカイブ内エントリ・公開ディレクトリの index・WebDAV の GET は通っていなかった。判定も `+xml` の型を見落としていた。

## 入ったもの

| 何 | どこ |
| --- | --- |
| `is_active_content_type` を「text/html・text/xml・application/xml、またはサブタイプが +xml で終わるもの」にした (WHATWG の XML MIME type)。rss・atom・rdf・x3d・collada も sandbox になる | `api/files.rs` |
| 共通部品 `guard_user_content(builder, content_type)` と、方針を渡す `guard_user_content_with`。nosniff を必ず付け、能動的な型には CSP sandbox を付ける。旧 `inline_content_guard_headers` は消した | `api/files.rs` |
| 通常の本文 (Range あり・なし) とアーカイブ内エントリの抽出 (公開共有の /archive/extract も同じ関数) を共通部品に通した | `api/files.rs` |
| 公開ページは `published_file_builder` 1 つにした。単一ファイル・ディレクトリの index (`/pages/<slug>/`)・生成するディレクトリ一覧の 3 つの 200 が全部 `PUBLISHED_PAGE_CSP` (scripts は許すが allow-same-origin は無し) になる | `api/pages.rs` |
| WebDAV の `common_file_builder` が Content-Type と guard を持つようにした。GET / HEAD / Range の 4 経路が必ず通る | `api/webdav.rs` |
| /dav はセッション Cookie を受けない。Basic が無いか合わなければ 401 + WWW-Authenticate。Basic の成功時は X-User-Is-Admin を false で上書きする | `api/mod.rs` の `auth_middleware` |
| `json_for_script_tag`: `<` `>` `&` と U+2028 / U+2029 を `\uXXXX` にした JSON。Google Drive OAuth のポップアップの `<script>` に使い、error は 300 文字で切る | `common/util.rs`、`bootstrap/google_oauth.rs` |

## 判断

- **/dav の Cookie 認証をやめた** (方針の「決めること」の推奨どおり)。ブラウザは /dav/... へのトップレベルの遷移にも Cookie を付けるので、
  Cookie を受ける限り、共有された HTML を閲覧者のセッションで開かせる経路が残る。ヘッダで sandbox にした上で、経路そのものも閉じた。
  フロントは設定画面に /dav の URL を表示するだけで、Cookie で /dav を呼ぶ箇所は無い (grep で確認)。WebDAV クライアントは Basic を使うので影響は無い。
- ディレクトリ一覧はサーバーが作る HTML で、名前はエスケープ済みなのでスクリプトは入らない。それでも同じ部品を通し、「公開ページの 200 は全部同じ方針」にした。
- 本文 API が .js をインラインで返すと、アップロードした JS を `<script src>` で読ませて `'self'` の CSP を抜けられる (PA-193 の抜け道)。
  これは HTML プレビューの埋め込みの挙動に関わるので、段 4 で PA-193 と一緒に扱う。

## 確認

- 単体テスト 6 本: 判定の表 (能動的な型 12 種・そうでない型 7 種)、guard のヘッダ、公開ページの 3 種の応答、WebDAV の 200 / 206 / SVG / テキスト、
  `json_for_script_tag` の往復、Cookie 付きの /dav が 401 になり同じ Cookie で API は通ること (tower の `oneshot` でミドルウェアごと動かす。dev-dependency に tower を足した)。
  `cargo test --lib` は 477 件通過。
- rag-system-dev に release ビルドを入れて rag-backend を再起動した。`/api/google-drive/oauth/callback?error_description=</script>...` を送り、
  payload の中が `</script>` になって返ることを確かめた。
- 公開ページ・WebDAV・アーカイブの応答は dev の実ファイルでは確かめていない (共有の dev の一覧を読まない・書かないため)。応答を組み立てる関数の単体テストで見ている。
