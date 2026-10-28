# しばらく触らない・別のタブを見ていると画面が再読み込みされる (2026-10-29)

利用者の報告: しばらく操作しない、または別のタブを見ていると、画面が再読み込みされる。この文書は事実だけを書く。

## 結論

dev (`rag-system-dev`、`http://100.89.33.65:28080`) の再読み込みは、アプリのコードではなく **Vite の開発サーバーのクライアント**が起こしている。きっかけは 2 つ。

1. 作業ツリーの `src/locales/{ja,en}/translation.json` が書き換わると、Vite が開いている全部のタブに「全体を読み直せ」(`full-reload`) を送る。
2. 開発サーバーとの WebSocket が切れると、Vite のクライアントはサーバーが戻るのを待ち、**タブが見える状態になってから**読み直す。

利用者が操作していない間にも 1 は起きる。書き換えているのは、同じ作業ツリーで動く Claude のセッションだからだ。

## 1. dev の画面は Vite の開発サーバーが配っている

- `rag-frontend-dev.service` が `pnpm dev --configLoader runner --host 127.0.0.1 --port 5173` を動かす。作業ディレクトリは `/opt/rag-system/apps/frontend-web`。
- `/opt/rag-system` はホストの作業ツリー `/home/riichi/Desktop/RAG-System-2` をそのまま差し込んだもの (LXD のデバイス `dev-source`)。ファイルの変化は `CHOKIDAR_USEPOLLING=true` で拾う。
- Caddy (`/etc/caddy/Caddyfile` の 248 行) が `:28080` の残りを全部 `127.0.0.1:5173` に渡す。ページの中の Vite のクライアントは、この経路で WebSocket を張り続ける。

## 2. 翻訳ファイルの書き換えで全体が読み直される

Vite のログ (`journalctl -u rag-frontend-dev`、10-22〜10-29 の 7 日):

| ファイル | `page reload` の行 |
| --- | --- |
| `src/locales/ja/translation.json` | 51 |
| `src/locales/en/translation.json` | 49 |
| `public/simulation-frame.html` | 5 |
| `public/simulation-host.html` | 2 |
| `public/libs/webvensim/embed.html` | 1 |
| `*.module.css` (4 つ、各 1 回) | 4 |

- 時刻でまとめると 61 回。同じ 7 日の `hmr update` (部分の差し替え、読み直さない) は 348 行。
- `public/*.html` の `full-reload` は、そのパスを開いているページだけが読み直す (クライアントがパスを比べる)。アプリの画面 (`/`) は読み直さない。効いているのは翻訳ファイルの約 50 回と CSS Modules の 4 回。
- 翻訳ファイルは `src/i18n.ts` の 4〜5 行で `import` している。`src/i18n.ts` は `import.meta.hot` を持たず、取り込む側も React Refresh の境界ではない。変更は根まで上がり、Vite は部分の差し替えをあきらめて全体を読み直す。
- 画面の文言を変える修正は、必ず両方の `translation.json` を書く。複数の Claude のセッションが同じ作業ツリーで UI を直しているので、利用者が待っている間に何度も起きる。10-28 の 20:36〜20:51 には 15 分で 5 回あった。
- 読み直しは隠れているタブでも走る (クライアントは 20 ms の `setTimeout` で `location.reload()` を呼ぶ)。別のタブから戻ると、開いていたプレビューやスクロールの位置が消えている。

## 3. WebSocket が切れると、見えたときに読み直す

- Vite のクライアント (`node_modules/vite/dist/client/client.mjs`、7.3.1) は、WebSocket の `close` で `[vite] server connection lost. Polling for restart...` を出し、`waitForSuccessfulPing` でサーバーに届くまで待ってから `location.reload()` する (865〜870 行)。
- `waitForSuccessfulPing` は `document.visibilityState` を見て、タブが隠れている間は試さない (915 行〜)。別のタブから戻った瞬間に読み直しが起きるのはこのため。
- ログで分かる切断: 開発サーバーの起動が 7 日で 8 回 (10-28 は 06:02・15:29・15:39・22:29。22:29 は Caddy の再起動 22:28〜22:29 と同時で、コンテナごとの再起動)。
- ログに残らない切断: 端末のスリープやネットワークの切り替えで、ブラウザから `100.89.33.65` への TCP が切れたとき。Vite の WebSocket には心拍が無く、サーバー側も切断を記録しない。この経路で起きた回数は確かめていない。

## 4. アプリのコードは再読み込みしない (dev)

- `src/` で `location.reload()` を呼ぶのは、セットアップの画面 (`SetupWizard.tsx`、セットアップ中だけ)、`ErrorBoundary` のボタン、`MMDPreview` の再試行のボタンだけ。どれも利用者が押したときか、セットアップ中に限る。
- 見えたときに読み直すのは `FileExplorer.tsx` の `reloadOnResume` (207 行) で、フォルダの一覧だけを静かに取り直す。ページは読み直さない。
- サインインの画面へ移す筋 (`UserProvider.tsx` の 53 行、API の 401 で `/api/auth/login?return_to=…` へ) は、dev では起きない。dev は `FS_AUTH_ENABLED="false"` (`/etc/rag-system/backend.env`) で、401 を返さない。

## 5. 認証を有効にした環境で同じ見え方になる筋 (コードから。dev では観測していない)

- 管理者のセッションは、発行から `FS_ADMIN_SESSION_MAX_AGE_SECONDS` (既定 1 時間、`services/sessions.rs` の 47 行) で切れる。操作の有無ではなく発行時刻から数える。
- 切れた後の最初の API 呼び出しが 401 になり、`UserProvider` がサインインの画面へ移す。IdP のセッションが生きていれば IdP はそのまま戻すので、利用者には再読み込みに見える。
- SSE (`useReconnectingEventSource`) のつなぎ直しは、401 を受けても `EventSource` から状態を見られず、移動を起こさない。移すのは `apiClient` の呼び出しだけで、隠れているタブでは、戻ったときの `reloadOnResume` の一覧の取り直しが最初の 401 になりやすい。dev の 2・3 と同じく「戻ったら読み直された」に見える。
- 本番の束 (`vite build`) には Vite のクライアントが入らないので、2・3 は起きない。

## 6. Android でファイルを選ぶ短い間にも起きる (利用者の追加の報告)

アップロードでファイルマネージャーのアプリに移り、戻るだけの短い間でも読み直される。この場面で考えられる筋は 2 つで、dev のログからはどちらか見分けられない (Caddy は要求のログを書いていない。`/var/log/caddy/` は空)。

- **A. Vite の WebSocket が切れる (dev だけ)。** Android では、アプリを切り替えると数秒で WebSocket が切れる端末がある ([Mozilla の報告](https://bugzilla.mozilla.org/show_bug.cgi?id=1386317))。切れれば 3 の筋で、戻って見えた瞬間に Vite が読み直す。本番の束に Vite のクライアントは無いので、本番では起きない。
- **B. Android がブラウザのページを殺す (本番でも起きる)。** ファイルマネージャーが前に出ている間に、OS がメモリを空けるため、裏に回ったブラウザのページのプロセスを終わらせる。戻るとブラウザがタブを読み込み直し、選んだファイルは渡らない ([Ubuntu Touch の報告](https://bugs.launchpad.net/webbrowser-app/+bug/1447375/+index)・[Chrome Mobile の報告](https://kiwix.lema.org/stackoverflow.com_en_all_2023-11/questions/19902541/chrome-mobile-browser-memory-error-when-upload-file))。起きやすさは端末の空きメモリとページの重さで決まる。dev のページは、まとめていない多数のモジュール・React の開発版・HMR を抱えていて本番の束より重いので、dev のほうが起きやすい。ただし本番で起きないとは言えない。

## 7. ブラウザの側 (ここからは確かめられない)

Chrome のメモリセーバーは、長く見ていないタブを捨て、戻ったときに読み直す。捨てられたタブでは `document.wasDiscarded` が `true` になる。dev では、Vite のログだけで 7 日に 61 回の読み直しがあるので、2・3 が主だと見ている。
