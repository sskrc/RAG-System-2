# チャットのブラウザ (サーバー側の Chromium) の残り (2026-11-29)

元の方針は browser-server-chromium-2026-11-29.md (済んだ段はそちら、done)。実装の記録は prs の browser-server-chromium-2026-11-29.md。
ここは、実機・利用者の判断・dev の別の件の解決が要るものだけ。

1 件済んで検証が通るごとに ✅ を付ける (先書きしない)。

| # | 中身 | 待つもの | 状態 |
| --- | --- | --- | --- |
| R1 | ライブの画面で、日本語の IME (変換の確定) とスマホのソフトキーボードで入力できるか。隠しの textarea の `input`/`compositionend` を `Input.insertText` にしているが、実機で確かめていない | 実機 (PC の IME・iPhone・Android) | ✅ 2026-12-28 利用者「画面系の確認は全て行った」 |
| R2 | e2e の場面 `ch-browser-live`・`ch-browser-live-mobile` (偽の WebSocket でコマを流す) を走らせ、比較の画を作り直す | 画面のビルド (dev のコンテナ) | ✅ 2026-12-28 PC とスマートフォンの幅・明暗の 4 枚を撮って見た |
| R3 | モデルに `browser_click`・`browser_type`・`browser_screenshot`・`browser_preview_html` を dev で頼む通し (本物の Chromium の試験では通っている)・別の利用者でログインして、互いのページとクッキーが見えないこと (uid が別なので構造上は分かれる) | 2 人目の試験用の利用者 | |
| R4 | インストーラ全体 (`./async-setup.sh --dev`) を通す。いまは GPU の機器を付け直してコンテナの起動に失敗するので、`install_browser` を単独で流した | lxd-cdi-gpu-start-fails-2026-11-28.md の解決 (利用者が決める) | |
| R5 | arm64 で `chrome-headless-shell-linux-arm64` を動かす (sha256 は固定した) | arm64 の機械 | |
| R6 | 読みを毎回確かめるモデル行 (AI-Router の行など) では、`reads: true` にしたブラウザの道具 (navigate・snapshot・screenshot・click・type) が毎回カードになる (行ごとの「常に許可」で 1 回にできる)。ログインを残すとページに利用者の私的な情報が出るので、ファイルを読む道具と同じ扱いにした。緩めるか (たとえば「読んだ」には数えるがカードにはしない別の印を足す) は判断。2026-11-29 に道具が増え (browser-tools-more-2026-11-29.md)、中身を返す道具はどれも `reads: true` なので、カードはさらに増える (dev の Qwen3.8 の行では、ask モードの snapshot も毎回カード) | 利用者の判断 | ✅ 2026-11-29 行わない (利用者の判断: 今のまま。ログインしたページの私的な中身を、別のノードのモデルへ確認なしで渡さない。煩わしければ行ごとの「常に許可」で減らす) |
| R7 | **Google のアカウントでログインできない** (利用者の報告、2026-11-29)。Google のログインは、メールアドレスを入れた段で `accounts.google.com/v3/signin/rejected`「ログインできませんでした このブラウザまたはアプリは安全でない可能性があります」になる。ホストで確かめた (パスワードは入れていない): いまの `chrome-headless-shell` (UA は書き換え済み。ページからは `navigator.webdriver` true・プラグイン 0・`window.chrome` なし) も、通常の Chrome の `--headless=new` (`--disable-blink-features=AutomationControlled` 付き) も同じく断られた。Google は自動操作のブラウザでのログインを意図して断っている (盗み取りの中継を防ぐため)。ブラウザを偽装して通すことはしない。代わりの道 (Google 以外のログイン・利用者のふだんのブラウザで動く拡張・Google の公式 API への接続) は利用者の判断 | 利用者の判断 | |
