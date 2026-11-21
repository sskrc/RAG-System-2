# dev でブラウザの道具が使われない: 遅延の道具を小さいモデルは探さない (2026-11-21)

土台は browser-e2e-dev-2026-11-21.md。

## 見えたこと (dev・ログイン有効・既定のモデル Gemma4-E4B)

- 「example.com を開いて、見出しを教えて」と送ると、モデルは思考で「`browser_navigate` が合う」と書きながら、実際には `web_search` を呼んだ (AI-Router の検索が使えるようになったため。以前は unavailable で失敗していた)。「browser_navigate ツールで開いてください」と名指しでも `web_search` を呼んだ。
- 原因: `browser_*` の 7 道具は `defer: true` (名前だけがプロンプトに載り、定義は `tool_search` で読み込むまで渡らない)。`web_search` は即座に渡る。`tool_search` を先に呼ぶ必要がある小さいモデルは、名前を知っていても呼べず、渡っている `web_search` に落ちる。道具の通し自体 (popup・WISP・claim) は browser-e2e-dev-2026-11-21.md のとおり動く。

## 直したこと

`browser_host.rs` の `host_spec`: 閲覧に使う 5 つ (navigate・snapshot・click・type・scroll) は遅延にしない。screenshot と preview_html は遅延のまま。`fs_host.rs` の試験を合わせた。`cargo test --lib ai_chat::` 255 件通る。

## 直したあとの通し (dev に e5803fda を入れた)

dev の release は clean-src (HEAD の `git archive` + ホストの `vendor/ai-router-crates` v0.7.0) で作り直し (5 分 3 秒)、rag-backend と rag-index-worker を再起動した。`/system/version` は `e5803fda`・`dirty: false`。headless Chrome (`--headless=new`) でログインし、既定の Gemma4-E4B に「example.com を開いて、見出しを教えて」と送ると `browser_navigate` が呼ばれ (`not_open`)、「ブラウザを開く」が出た。押すと `window.open` で `/browser.html?c=<会話 id>` が別ターゲットに開き、`crossOriginIsolated` true・「準備ができました」。もう一度頼むと navigate 976 ms (Example Domain)・snapshot 29 ms で答えた。

## 利用者のブラウザに要るもの

- dev は平文 HTTP: Chrome のフラグ `--unsafely-treat-insecure-origin-as-secure=http://100.89.33.65:28080,http://100.89.33.65:29000` と使い捨ての `--user-data-dir`。無いと安全なコンテキストでなく、チャットは `chat.browser.insecure` の注記を出し、ボタンは出ない。
- ポップアップの許可 (ボタンの押下で開くので通常は許可される)。
- チャットを使っているのと同じプロファイルでログイン済みであること (無認証・未ログインでは WISP が閉じていて道具は渡されない)。
- ポップアップは開いたままにする (閉じると `closed` / `not_open`)。
