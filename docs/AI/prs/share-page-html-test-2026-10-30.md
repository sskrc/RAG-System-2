# 共有のページの HTML をバックエンドの試験で確かめた (AR-28、2026-10-30)

方針 [architecture-review-leftovers-2026-10-30.md](../plan/done/architecture-review-leftovers-2026-10-30.md) の AR-28。調査は [architecture-review-remaining-2026-10-26.md](../research/done/architecture-review-remaining-2026-10-26.md) の同じ節。

## 決めたこと

- dev の `/share` は Vite が答えるまま。dev の Vite のページはインラインのスクリプトが要り、アプリの CSP の下では動かない (`vite.config.ts` の `SPA_CONTENT_SECURITY_POLICY` の注釈と、`deploy/content-security-policies.env`)。
- 共有のページの HTML を作るのはバックエンド (`api/shares.rs` の `serve_public_share_page`)。そのページ自体を確かめる試験は無かった。あったのは CSP の値の出どころ (`content_security_policy_tests`) だけで、OGP の meta・タイトル・言語・ヘッダが実際の応答に付くことは、本番の構成でしか確かめられなかった。そこで試験を足した。

## 足した試験

`api::shares::share_page_html_tests::the_share_page_carries_the_open_graph_tags_and_the_apps_policy`。本物のルーターに `/share/<token>` を要求する (ビルド済みの `index.html` は、一時の `FS_FRONTEND_SITE_DIR` に置く)。

- 200 と `text/html; charset=utf-8`、`Content-Security-Policy` ヘッダが `spa_content_security_policy()` と同じ。
- 要求の `Host` と `X-Forwarded-Proto` から作る正準の URL (`og:url` と `canonical`)。
- OGP の全部の meta (`og:type`・`site_name`・`title`・`description`・`image`・`image:alt`・`locale`)、Twitter の 4 つ、`description`。タイトル・`<html lang>` が共有のもので、元の `<title>app</title>` は残らない。`og:image` は共有のファイルのプレビュー。
- ファイル名の HTML (`"><script>…`) はエスケープされ、タグにならない。ビルドした中身 (`<div id="root">`) は残る。
- パスワードの共有は、cookie が無ければファイルの名前を meta に出さず、画像も instance のアイコンになる。ヘッダの CSP は同じ。

## 確かめ方

- `cargo test -p fs --lib share_page_html`: 通る。`cargo test -p fs --lib api::shares`: 96 件が通る。
- `cargo clippy -p fs --all-targets --no-deps -- -D warnings`: `shares.rs` に指摘なし。

## 残ったこと

`FS_FRONTEND_SITE_DIR` が無いときの 503 は試験していない。環境変数を戻す前に並行の試験が同じ道を通るため (`FS_FRONTEND_SITE_DIR` は、この 1 つの試験だけが設定する)。
