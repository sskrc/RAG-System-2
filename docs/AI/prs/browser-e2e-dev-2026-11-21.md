# dev をログイン有効にして、チャットのブラウザの道具を通しで動かす (2026-11-21)

土台は browser-b1a-2026-11-20.md と browser-b1b-2026-11-20.md。B1b の「実ブラウザの通しは行っていない」を埋めた。

## dev に変えたこと

- `rag-dev.toml` (git の外): `FS_AUTH_ENABLED = true`、`ALLOW_NO_AUTH_REMOTE = false`。元は `rag-dev.toml.bak-noauth-2026-11-21` に残した。
- `./async-setup.sh --dev rag-dev.toml` を流した (5 分 46 秒、エラー無し)。これで dev は Authentik のログインが要る。
- Authentik にテストユーザー `e2e-admin` を、worker の `ak shell` で作り、管理者グループ `RAG-Admin` に入れた。パスワードはスクラッチの 0600 のファイルだけに置いた (リポジトリには無い)。
- 無認証のときの利用者 (uid 1000) のデータは、新しいユーザー (uid 10007) からは別の所有者のものになる。ルート直下の一覧 (3d-game ほか) は、管理者として見えた。データの移行はしていない。

## 直した不具合 (2 つ。どちらも `/browser.html` が届かなかった)

`/browser.html` は Collabora の道 `/browser/<ハッシュ>/…` と前方一致で重なり、Collabora の許可表の最後の `respond 403` に落ちていた。B1a の通しは Caddy を通さず別の配り方だったので、見えていなかった。

1. `setup/container/80-caddy.sh` の `caddy_proxy_handle`: Collabora の 3 本 (`/browser`・`/hosting`・`/cool`) の handle を `<path>*` から `<path>/*` にした。
2. `apps/frontend-web/vite.proxy.ts`: dev の Vite の `server.proxy` でも同じ前方一致 (`/browser`) があり、Collabora 行は `<path>/` の鍵にした。`proxyRoutes.contract.test.ts` を同じ鍵で突き合わせるよう直し、`/browser` の鍵が無いことも見る (5 件通る)。

dev への反映: `async-setup.sh apply-config --dev rag-dev.toml` (Caddyfile)、`vite.proxy.ts` を dev のコンテナへ置いて `rag-frontend-dev` を再起動。

## 通しの手順

headless Chrome 139 (ホスト) を `--unsafely-treat-insecure-origin-as-secure=http://100.89.33.65:28080,http://100.89.33.65:29000` と使い捨ての `--user-data-dir` で起動し、CDP (Node の WebSocket) で操作した (台本はスクラッチ。リポジトリには置かない)。

1. `http://100.89.33.65:28080/` → Authentik のログイン (`e2e-admin`) → アプリに戻る。サイドバーに設定・ダッシュボードが出る (管理者)。
2. AI チャット (モデル Gemma4-E4B) で「browser_navigate で https://example.com/ を開いて」と送る。道具は呼ばれ、ブラウザのページが無いので `not_open` で失敗し、「ブラウザを開く」が出た。
3. その会話の `/browser.html?c=<会話 id>` を別タブで開く。`crossOriginIsolated` が true、「準備ができました」。(headless では `window.open` が使えないので、タブを直に開いた。実ブラウザでは「ブラウザを開く」を押す。)
4. 同じ会話でもう一度頼む。

## 結果

- 呼び出しは画面のタブが取り、WISP 経由で `https://example.com/` が読み込まれた (`ブラウザで開く … 1.6 秒`、結果 `Example Domain`)。ブラウザのパネルにスクリーンショット (ページの絵) が出た。
- 結果の文はチャットに戻り、ターンは終わった。続けて `browser_snapshot` を頼むと 31 ms で返り、モデルはページ本文を読んで答えた。
- モデルの癖 (道具の不具合ではない): Gemma4-E4B は `browser_navigate` を何十回も繰り返して「最大ステップ数に到達しました」で止まった。会話に失敗の履歴があると `web_search` を選んで AI-Router の unavailable に当たることもあった。見出しの答えも本文の 1 文を答えた (h1 そのものではない)。道具の通しとしては十分だが、モデルの確かさを見る試験ではない。
- スクリーンショットの文字が四角になるのは、headless Chrome の中の wasm が CJK フォントを持たないため (欧文は出る)。

## 実ブラウザから使うには

ブラウザのページは安全なコンテキスト (SharedArrayBuffer) を要る。dev は平文 HTTP なので、次のどちらか。

- TLS を終端するプロキシの前置き + `APP_PUBLIC_URL`・`AUTHENTIK_PUBLIC_URL` を https にしてセットアップを流し直す (docs/setup.md の「HTTPS で公開する」。例: `tailscale serve`)。
- Chrome を `--unsafely-treat-insecure-origin-as-secure=http://100.89.33.65:28080,http://100.89.33.65:29000 --user-data-dir=<使い捨て>` で起動する (検証用)。

ログイン: Authentik `http://100.89.33.65:29000` の `e2e-admin` (パスワードはスクラッチの 0600 のファイル。必要なら `ak shell` で別のユーザーを作る)。

## 残り

- 無認証へ戻すときは `rag-dev.toml.bak-noauth-2026-11-21` を写して `async-setup.sh --dev` を流す。
- 実 Chrome (headed) での「ブラウザを開く」ボタンの popup は未確認 (headless は popup を出さない)。
- ページが開いたあと、会話ごとに約 1.1GiB (B1a のとおり)。
