# 第三者のソフトウェア (リポジトリ直下)

リポジトリに入れず、Release から取って配るものの表示です。FM 音源の WASM は `apps/fm-audio/THIRD_PARTY_NOTICES.txt` にあります。

## Chrome for Testing の chrome-headless-shell 158.0.8127.88

- 何か: Chromium の、画面を持たない版。チャットのブラウザとして、サーバーで利用者ごとに 1 つ動かす (`apps/backend-rs/src/services/browser/`)。
- 入手先: https://storage.googleapis.com/chrome-for-testing-public/158.0.8127.88/ の `linux64/chrome-headless-shell-linux64.zip` (sha256 `63401333cc587645bfaeea7f0c90958b327d249251e23954a47f30112ca23d5b`)・`linux-arm64/chrome-headless-shell-linux-arm64.zip` (sha256 `9f89b7ef6574e4bbf6ddda9f17f1fab5626e93d6f7d852653232d0d3554df975`)。インストーラが sha256 を確かめて `/opt/rag-system-browser/` に展開する (`setup/container/10-packages.sh` の `install_browser`)。
- ライセンス: Chromium の BSD 3 条項ライセンスと、同梱の第三者のライセンス。zip の中の `LICENSE.headless_shell` に全文がある (展開先にそのまま残る)。
- 手を入れていない: zip をそのまま展開する。RAG-System はこのプログラムを変えていない。
