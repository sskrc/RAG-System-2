# 第三者のソフトウェア (リポジトリ直下)

リポジトリに入れず、Release から取って配るものの表示です。FM 音源の WASM は `apps/fm-audio/THIRD_PARTY_NOTICES.txt` にあります。

## firefox-wasm (gecko.js) 0.0.1

- 何か: Firefox の描画エンジン (Gecko) を WebAssembly にした、埋め込み用の ESM ライブラリ。チャットのブラウザ (`apps/frontend-web/public/browser.html`) が利用者のブラウザの中で動かす。
- 入手先: https://github.com/HeyPuter/firefox-wasm の Release `v0.0.1`、資産 `gecko.js-v0.0.1.tar.gz` (sha256 `bac28056a00ef6e5fb4345117e73d3629e75aca00dac71389fabbce39c018a73`)。
- ライセンス: Mozilla Public License 2.0 (GitHub のリポジトリのライセンス表示による)。Gecko は Mozilla の Firefox のソースから作られている。
- 手を入れていない: Release の資産をそのまま `apps/frontend-web/public/libs/gecko/` に展開する (`scripts/assets-dist.py`、`web-assets.manifest.json`。git には入れない)。RAG-System はこのライブラリのソースを変えていない。
