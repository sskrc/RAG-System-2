# チャットのブラウザで日本語が豆腐になる (2026-11-21)

利用者の報告 (2026-11-21):「日本語が文字化けする」。チャットのブラウザ (firefox-wasm、`browser-in-chat-2026-11-21.md`) で、日本語のページの文字が四角 (コードポイントの箱) になっていた。

## 原因

firefox-wasm の Release `v0.0.1` が焼き込んでいるフォントは Liberation Sans の 4 つだけ (`/gre-baked/fonts/`)。日本語のグリフを持つフォントが 1 つも無い。

## 変えたこと

- **Noto Sans JP (Regular・Bold、OFL 1.1)** を `web-assets.manifest.json` の `files` に入れた。上流 `notofonts/noto-cjk` のタグ `Sans2.004` の URL と sha256 で固定し、`apps/frontend-web/public/libs/browser-fonts/` に置く。git には入れない (`.gitignore`)。表示は `THIRD_PARTY_NOTICES.md`。
- `browser-page.js` が、エンジンの起動と並べてフォントを取り、`gecko.init()` の後、最初のページを読む前に、エンジンのファイルシステムの `/gre-baked/fonts/` へ書く (`gecko.mod.FS.writeFile`)。
  エンジンがフォントの一覧を作るのは、最初に文字を組むときだけ。だからこの時機なら間に合い、後から足しても効かない (手元で両方を確かめた)。
  フォントが取れなかったときは、日本語が箱のまま動く。
- ほかの方法も試したが、使えなかった。
  - `fs` の provider で GRE を差し替える方法: provider を渡すと GRE が丸ごと provider になり、焼き込みの GRE を JS から渡す口が無い。起動が `nsAsyncShutdown.sys.mjs` で落ちた。
  - `evalChrome` で特権の側から入れる方法: `evalChrome` は内容のページの文脈で動き、`Services`・`IOUtils` が無い。

## 確かめたこと

- 手元 (headless Chrome 139) の試し: 日本語・ひらがな・カタカナ・漢字・太字の見出し・`serif` の指定が、Noto Sans JP で出た。起動の後から書いた場合は箱のままだった。
- dev (ログインあり): チャットに「https://ja.wikipedia.org/wiki/日本語 を開いて題を教えて」と頼んだ。チャットの中の枠に、日本語の Wikipedia が日本語で出た。題は「日本語 - Wikipedia」。
- `scripts/tests/test_assets_dist.py`・ブラウザの試験 (vitest)。

## 残り

- 中国語・韓国語の固有の字 (JP の subset に無いもの) は箱のまま。要るなら Noto Sans SC/KR を同じ形で足す。
- 明朝 (`serif`) の指定もゴシックで出る。
