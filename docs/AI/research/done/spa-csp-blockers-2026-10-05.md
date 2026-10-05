# SPA に `script-src` の CSP を付けると何が壊れるか (2026-10-05)

全体監査の計画 ([project-audit-fixes-remaining-2026-09-28.md](../../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 4 の任意の項目) で、SPA の応答に
`script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'` を付けられるかを、コードを読んで調べた。
ビルドも実機の確認もしていない (読み取りだけ。`dist/` は 2026-09-19 のビルドで、`src/` はそれより新しいので、`src/` と `node_modules` の grep で補った)。

直し方は [spa-csp-2026-10-05.md](../../plan/done/spa-csp-2026-10-05.md)。2026-10-05 に全部直した (prs は research-open-backlog-remaining-2026-10-05.md の段 H)。

## 結論

本体のバンドルは、この CSP のままで動く: `src/` に eval・`new Function`・文字列のタイマー・インラインのイベントハンドラ・`javascript:` URL は無く、WASM は `'wasm-unsafe-eval'` で足り、ワーカーはすべて `'self'` か `blob:` から来る。
ただし、そのまま付けると次のものが壊れる。**`srcdoc` の iframe は、sandbox を付けていても親の CSP を受け継ぐ**ので、インラインのスクリプトに頼る 4 つのプレビューは `'unsafe-inline'` 無しでは動かない (そして `'unsafe-inline'` を足すと CSP の意味が無くなる)。

## 応答のどこに付くか

- 本番は Caddy の `handle { root * ${FRONTEND_STATE_DIR}/current; try_files {path} /index.html; file_server }` (async-setup.sh、`write_caddyfile` の中) が SPA の文書を返す。同じ root に `public/` の全部が入る (`vite.config.ts` は `copyPublicDir: false` で、セットアップがハードリンクで並べる)。ここに付けると `/v86.html`・`/emulator.html`・`/libs/scratch/editor.html`・`/netron/index.html` と、ワーカーのスクリプトにも付く (同じオリジンのワーカーは自分のスクリプトの応答の CSP に従う)。
- `/share*` はバックエンドへ送られ、バックエンドが `dist/index.html` を読んで返す (`api/shares.rs`)。SPA の文書の 2 つ目の出口で、ここにも付けないと公開の共有のページには CSP が無い。
- dev は Caddy が Vite の dev サーバーへ送る。`vite.config.ts` に `server.headers` は無い。
- サイト全体の `header { … defer }` には付けられない: `/pages` の `sandbox` の CSP (`pages.rs`) と Collabora の `cool.html` の CSP (`system.rs`) を上書きしてしまう。
- バックエンドは、ほかに静的なファイルを返さない (`ServeDir` は無い)。

## 壊れるもの

| # | どこ | 何が壊れるか | 動かし続けるのに要るもの |
| --- | --- | --- | --- |
| 1 | `apps/frontend-web/index.html` の 28〜65 行 (テーマの初期化。`/share` も同じ文書) | インラインのスクリプトが止まる。`ThemeProvider.tsx` が後から当て直すので、ライトテーマの人に最初の 1 コマだけ暗い画面が出る | ハッシュ (`'sha256-CpoW2oY6LTitTOAtc5pylwHmVmRISV662PtY4iQXmbI='`) か、`<script src>` の別ファイルへ移す (`src/theme/__tests__/themeBootstrap.test.ts` が index.html を読むので直す) |
| 2 | `TextEditor.tsx` の HTML プレビューの「スクリプトを実行」(PA-315) + `utils/htmlPreviewSrcDoc.ts` | `srcdoc` が親の CSP を受け継ぎ、インライン・`data:`・eval のスクリプトが止まる。受け継いだ `object-src 'none'` で `<object>` / `<embed>` も止まる | `'unsafe-inline' 'unsafe-eval' data: blob:` しかない (使えない)。プレビューを、自分の CSP を持つ URL (`/pages` のような) から読む形に直す |
| 3 | `TextEditor.tsx` の TSX プレビュー | インラインの `importmap`・`<script>`・モジュールのスクリプトがすべて止まり、何も出ない | 2 と同じ |
| 4 | `X3dPreview.tsx` (`srcdoc` の中のインラインの `<script>`) | `x3dom.js` は読めるが、`x3d:load` のメッセージを受ける側が入らず、シーンが出ない | スクリプトを同じオリジンのファイルにして `src` で読む |
| 5 | `EpubPreview.tsx` (リンクの橋渡しのスクリプト) | 章は描けるが、本の中のリンクとハッシュへのスクロールが効かない | 4 と同じ |
| 6 | `MidiDAWPlayer.tsx` (`<script src="https://surikov.github.io/webaudiofontdata/sound/<preset>.js">`。既定の URL は `config/externalServices.ts` と `backend-rs/src/common/config.rs`) | 音色の読み込みが止まり、黙ってシンセの音に落ちる | `script-src https://surikov.github.io`。管理者が URL を変えられるので、ヘッダを設定から作るか、音色を自前で置く |
| 7 | Excalidraw のフォントのサブセット化 (emscripten の `new Function`) | 書き出しで「Skipped glyph subsetting」となり、フォントを丸ごと埋める (書き出しが大きくなるだけ) | `'unsafe-eval'` (付けない方がよい) |
| 8 | pica / image-blob-reduce (Excalidraw が使う) の `new Worker("data:…")` の試し | メインスレッドで動く方へ落ちる | `worker-src data:` (要らない) |
| 9 | `AiPdfPreview.tsx`・`EmbeddedImagePreview.tsx` の `blob:` の PDF の iframe | 受け継いだ `object-src 'none'` で Chrome の PDF ビューアが開かないかもしれない (**確かめていない**) | `object-src blob:` かもしれない |
| 10 | `public/v86.html` (アプリ全体がインラインのスクリプト) + `public/lib/v86/libv86.js` | v86 の VM のプレビュー (埋め込みと別のタブ)。音の AudioWorklet を `blob:` から読む | このページだけ別の方針 (ハッシュか別ファイル + `script-src blob:`) か、付けない |
| 11 | `public/emulator.html` + `public/emulatorjs/data/src/emulator.js` | EmulatorJS が全部止まる (コアを `<script src=blob:…>` で読む) | 10 と同じ。コアが eval を使うかは読めなかった |
| 12 | `public/libs/scratch/editor.html` (インラインのスクリプト 2 つ) + `gui/scratch-gui-standalone.js` | Scratch のエディタ。バンドルが `new Function` を使う (acorn のキーワード表は読み込み時、ajv のスキーマはプロジェクトを開くとき) | `'unsafe-eval'` + ハッシュ。このパスには付けない方がよい |

dev では、`@vitejs/plugin-react` 5.2.0 がインラインのモジュールのスクリプト (preamble) を差し込む。止めるとどのコンポーネントも「can't detect preamble」で投げ、画面が白くなる。Vite の `html.cspNonce` を使うか、dev では付けない。

## 問題にならないもの (確かめた)

- 依存の中の eval の類はどれも使われない予備の道: lodash の `Function("return this")` (`self` が無いときだけ)、webpack のグローバルの探し方、setImmediate の polyfill、function-bind の予備、chevrotain の到達しないコード、Ruffle の `new Function` (Flash の ExternalInterface のときだけ。止まる方が安全)。cornerstone のコーデック (`new Function` を使う) はアプリのコードから読まれていない。
- Monaco は手元から読む (`lib/monacoLoader.ts` が `loader.config({monaco})`。ワーカーは `?worker` のチャンク)。
- 同じオリジンから読むスクリプト (`/world.js`・`/libs/djvu`・`/libs/ruffle`・`/libs/ammo`・`/WebAudioFontPlayer.js`・`/libs/chiptune3/chiptune3.js` とその AudioWorklet) は `'self'` で足りる。
- ワーカーは `'self'` (Monaco・dwv・Excalidraw のサブセット化) か `blob:` (Tone.js・webtorrent・mpegts・djvu・ruffle・v86・EmulatorJS の展開)。サービスワーカーと他のオリジンのワーカーは無い。
- 外のオリジンのスクリプトは 6 だけ (EmulatorJS の CDN への予備は `EJS_CDN_FALLBACK=false` で切ってある)。
- スクリプトを動かさない `srcdoc` (AsciiDoc・ipynb・MHTML・メール・msg) は影響を受けない。foliate の `blob:` の iframe はスクリプトを取り除いてある (`utils/bookSanitize.ts`)。Mermaid は `securityLevel: 'strict'` で iframe を作らない。Netron は自分の `<meta>` の CSP を既に持つ。

## 読めなかったこと

- EmulatorJS のコア (圧縮された `.data`) が eval を使うか。
- `blob:` の iframe の Chrome の PDF ビューアが、受け継いだ `object-src 'none'` に従うか (9)。
- Vite の dev が preamble を一字一句同じに返すか (ハッシュで許すなら要る)。
- Scratch の acorn の `new Function` が起動時に走るか (起動時に見える)。
- Firefox と Safari で、不透明なオリジンの `srcdoc` の中の `'self'` がどう解決されるか (4・5 をファイルに移す直し方に関わる)。
- 管理者が実行時に設定する音色の URL。
