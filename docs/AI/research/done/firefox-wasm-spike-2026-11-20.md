# firefox-wasm の試作 (段 B0) の結果 (2026-11-20)

事実だけを書く。方針は書かない (`plan/` の仕事)。元の調査は firefox-wasm-client-browser-2026-11-20.md、
判断は ai-chat-move-back-2026-11-20.md の J10・J11。リポジトリのコードは変えていない。
作業は scratchpad の外に残さない (使い捨て)。台本のコードは下に全部載せた。

**結論: 5 項目すべて通った。** 手元の headless Chrome 139 で、フラグなし。

## 環境

- Chrome: `Google Chrome 139.0.7258.138` (`--headless=new --remote-debugging-port=… --user-data-dir=…` だけ。**JSPI のフラグは不要**。
  `typeof WebAssembly.Suspending === 'function'` だった。`crossOriginIsolated === true`、`isSecureContext === true`)。
- Node 22.22.1。サーバーは自作の静的サーバー (Node の `http`、127.0.0.1 のみ) と、`@mercuryworkshop/wisp-js@0.5.3`
  (`--save-exact`、2026-11-06 公開) の `server` を**同じポートの `upgrade` に相乗り** (`/wisp/` だけ)。
- ダウンロードした物は台本と別のディレクトリに展開し、展開物の中のコードは実行していない (ブラウザが読むだけ)。

## 1. Release v0.0.1 の資産・sha256・大きさ

`gh release download v0.0.1 -R HeyPuter/firefox-wasm` で取得。`SHA256SUMS` は無い (下は取得後に自分で測った値)。

| 資産 | 大きさ (tar.gz) | sha256 |
| --- | --- | --- |
| `chrome-demo-v0.0.1.tar.gz` | 54,972,763 B | `c6fd1c2101722f12cc5a933ec405af8a20c6d0ae849c66a5f1703b6d26db8e8b` |
| `gecko.js-v0.0.1.tar.gz` | 36,693,926 B | `bac28056a00ef6e5fb4345117e73d3629e75aca00dac71389fabbce39c018a73` |

展開後 (`du -sb`): chrome-demo 56,521,717 B、gecko.js 38,316,483 B。中身 (`gecko.js` の方):

| ファイル | 大きさ | 備考 |
| --- | --- | --- |
| `dist/gecko.js` | 4,078,913 B | ESM バンドル。glue・pthread ワーカー・`gecko.data` をインライン。sha256 `e5aeebff…5ef7` |
| `dist/gecko.wasm.zst` | 34,096,446 B | zstd。展開すると **150,200,916 B** (約 143 MiB、CI のコメントの「約 245 MB」とは違う)。sha256 `ebd6c751…a086` |
| `dist/index.d.ts` | 5,493 B | API の型 |
| `dist/gecko.js.map`, `package.json`, `README.md`, `RELEASE.txt` | | |

- chrome-demo の `dist/` にも同じ `gecko.wasm.zst` (sha256 同一) と、Firefox のフロントエンド `chrome-assets.tar.zst` (18,270,230 B、
  `chrome-assets.json` は `{"uncompressedSize":95436800}` = 約 91 MiB)、デモの JS (4.1 MB) が入る。
- **`gecko.js` の資産だけで足りる** (下の 2〜5 はこれだけで動いた)。`chrome-assets` は Firefox の画面 (タブ・URL 欄) を出すときだけ要る。
- 取り込むなら `gecko.js-v0.0.1.tar.gz` (35 MiB) 1 つ。ページが取りに行く転送量は `gecko.js` 4 MB + `gecko.wasm.zst` 34 MB。

## 2. COOP/COEP の最上位ページで gecko.js が起動する: 通った

- 起動したページ `/iso/index.html` に `Cross-Origin-Opener-Policy: same-origin` と `Cross-Origin-Embedder-Policy: require-corp`
  を付けた (応答ヘッダで確認)。`/lib/*` (gecko.js・wasm) には `Cross-Origin-Resource-Policy: same-origin` を付けたが、同一オリジンなので無くても通るはず (未確認)。
- 状態: `{coi:true, secure:true, jspi:"function", ready:true, initMs:2057}`。`g.init()` は **約 2.1 秒** で終わった (ローカルのディスクから)。
- ログの末尾 `xul_init: *** XPCOM INITIALIZED *** (runtime kept alive)`、`embed-xul: READY cmd=…`。
- 使った API: `new Gecko({ canvas, width:1024, height:768, wasm:{ url:'/lib/gecko.wasm.zst', compressed:true }, wispUrl:'ws://127.0.0.1:18765/wisp/', print, printErr })`。
  **`env`・`fs`・`profile` は渡していない** (既定のまま、最小の GRE。プロファイルは OPFS の既定)。
- ページの CSP は付けていない (本番の CSP との突き合わせは未検証)。
- 起動後のメモリ: Chrome 全体の RSS 約 2.0 GiB (うちこのタブの renderer 約 1.1 GiB)。

## 3. WISP 経由で公開サイトが開く: 通った

- `await g.load('https://example.com/')` → 約 1 秒で返り、`location.href` は `https://example.com/`、`document.title` は `Example Domain`。
  WISP サーバーのログに `opening new TCP stream to example.com:443`。TLS は wasm の中で終端されている (サーバーは TCP を中継するだけ)。
- スクリーンショットにはページの本文が描かれた (キャンバス 1024x768)。ただし**アラビア語・中国語の行は豆腐 (□) になった**
  (最小の GRE にそれらのフォントが無い。`fs` provider で足せるかは未確認)。ラテン・キリル文字は描かれる。
- ログに `Missing chrome or resource URL: resource://services-settings/remote-settings.sys.mjs` と
  `xul_render: load FAILED status=0x804b0003` が出るが、直後に `load stop status=0x00000000` で読み込みは完了する (無害に見えるが、原因は未調査)。
- wisp-js 0.5.3 の既定は `allow_loopback_ips:false`・`allow_private_ips:false`。`g.load('http://127.0.0.1:18765/plain/')` を試すと、サーバーは
  `refusing to create a stream to 127.0.0.1:18765` と返し、ページは空 (本文なし)。つまり **SSRF の遮断は既定で効く** (ホスト名の許可・拒否の設定 `hostname_whitelist` などは試していない)。
- クライアント (Release に同梱の wisp-js) とサーバー (0.5.3) の版は違うが、**WISP v1 で接続して問題なく動いた**
  (サーバーのログ `setting up new wisp v1 connection`)。

## 4. evalChrome で本文取得・クリック・入力・スクリーンショット: 通った

**最大の発見: `GECKO_CHROME` を立てない (`env` 無しの) 埋め込みでは、`evalChrome(js)` は特権のクロームでなく、読み込んだ頁そのもの
(コンテンツのウィンドウ) の中で JS を評価する。** `typeof Services`・`Components`・`ChromeUtils`・`gBrowser` は全部 `undefined`、
`location.href` は読み込んだ URL、`document` はそのページの文書だった。したがって専用 API が無くても、ふつうの DOM の JS で足りる。
(`GECKO_CHROME=1` と `chrome-assets` で Firefox の画面ごと立ち上げた場合の `evalChrome` の中身は**この試作では未確認**。)

使ったコード (すべて `g.evalChrome(文字列)`。戻りは文字列。オブジェクトは `JSON.stringify` して返す):

```js
// 本文・タイトル・リンク (example.com で通った)
await g.evalChrome("document.body.innerText")       // "This domain is for use in documentation examples..." (多言語の本文 6 段落)
await g.evalChrome("document.title")                // "Example Domain"
await g.evalChrome("document.querySelector('a').href") // "https://iana.org/help/example-domains"

// リンクのクリック: 要素の click() が効いた。1 秒以内に遷移した
await g.evalChrome("document.querySelector('a').click(); 'clicked'");
// → location.href が https://www.iana.org/help/example-domains になり、title "Example Domains"、本文は iana のページ

// 入力欄への文字の入力 (data: URL のページ <input id=q> に対して)
// A: 値を入れて input イベントを発火 → 入力欄の値 'hello'、input リスナーが 1 回走った、document.activeElement も一致
await g.evalChrome("(()=>{const e=document.getElementById('q');e.click();e.focus();e.value='hello';e.dispatchEvent(new Event('input',{bubbles:true}));return JSON.stringify({v:e.value,n:window.n})})()");
// B: execCommand('insertText') → ok:true、値 'world'、input リスナーが走った (実入力に近い経路)
await g.evalChrome("(()=>{const e=document.getElementById('q');e.value='';e.focus();const ok=document.execCommand('insertText',false,'world');return JSON.stringify({ok,v:e.value,n:window.n})})()");
```

- 実キーの転送 (キャンバスへ本物の keydown を送る `forwardInput`) は**試していない**。マウスの座標クリックも未試験 (`click()` で足りた)。
- スクリーンショット: ホスト側 (自分のページ) で `canvas.toBlob()` が取れた。

```js
const c = document.getElementById('screen');
const b = await new Promise(r => c.toBlob(r, 'image/png'));
const u = new Uint8Array(await b.arrayBuffer());   // 96,968 B の PNG (example.com、1024x768)。画像を開いて本文が描かれていることを目で確認した
```

- `data:text/html,…` の `load()` も通った (`location.href` が `data:text/html,…`)。
- `load()` は戻りが早く (約 1 秒)、ページの読み込み完了は待たない。待ちは台本側で `evalChrome("location.href")`・`document.readyState` を引いて作る (本試作では固定の sleep と 1 秒ごとの確認)。
- GPU モード (`GECKO_GPU`)・`GECKO_CHROME`・JIT は試していない。ソフトウェア合成 (既定) だけ。

## 5. 同じオリジンの別タブ (COOP/COEP 無し) と BroadcastChannel: 通った

- `/plain/index.html` は COOP/COEP を付けていない (応答ヘッダに `cross-origin-*` 無し、ページ内で `crossOriginIsolated === false`)。
  同じオリジン `http://127.0.0.1:18765` で、`/iso/` とは別のタブ (別の browsing context group)。
- 名前 `gecko-rpc` の `BroadcastChannel` で、要求 `{kind:'req', id, op, arg}` → 応答 `{kind:'res', id, ok, result|error}`。
  `/iso/` 側が `load`・`evalChrome`・`screenshot` を受けて `g` に流す。`/plain/` からの結果:

| 要求 | 応答 |
| --- | --- |
| `load https://example.com/` | `ok:true` |
| `evalChrome document.title` | `Example Domain` |
| `evalChrome document.body.innerText` | 本文の先頭が `This domain is for use in documentation examples without nee…` |
| `screenshot` | `ok:true`、PNG 96,968 B (base64 で 129,292 字をそのまま BroadcastChannel で運べた) |

- COOP: same-origin の頁と COOP の無い頁の間でも BroadcastChannel は同一オリジンなら通った (headless Chrome 139 で)。

## B1 (本実装) に使える事実

- Chrome 139 (headless 含む) は JSPI・SharedArrayBuffer に**フラグ不要**。要るのは localhost か https と、最上位頁の COOP/COEP の 2 つのヘッダだけ。
- 資産は `gecko.js-v0.0.1.tar.gz` 1 つで足りる。ページが配る物は `gecko.js` (4 MB) と `gecko.wasm.zst` (34 MB、展開 143 MiB)。
  `wasm: { url, compressed: true }` が必須。glue・ワーカーは Blob URL なので `worker-src blob:` が要る (CSP の検証はしていない)。
- 埋め込み (`env` 無し) の `evalChrome` は頁の中の JS として働く。本文・リンク一覧・`click()`・値の入力・`location.href` は全部ここから取れ、
  既存のブラウザ道具 (`browser_snapshot` の `a, button, input…` 一覧・`browser_click`・`browser_type`) と同じ作りが DOM の JS だけで組める。
- スクリーンショットはホストの `<canvas>.toBlob()`。キャンバスはページに置く必要があり、非表示 (`display:none`) のときの描画は未確認。
- WISP: `@mercuryworkshop/wisp-js@0.5.3` の `server.routeRequest(req, socket, head)` を HTTP の `upgrade` に繋ぐだけで動く (WISP v1)。
  既定でループバック・プライベート IP は拒否する。接続は `ws://host/wisp/` (末尾の `/` が要る: サーバーは `path.endsWith('/')` で受ける)。
- 初期化は約 2 秒、その後の最初の `load` は約 1 秒、Chrome 全体で RSS 約 2 GiB。ページ 1 つで約 1.1 GiB の renderer。
- 見えている弱点: CJK・アラビア語のフォントが無く豆腐になる。`load()` の完了通知が無い。ログに `remote-settings` の失敗が出る。
- 試していない: `GECKO_CHROME`、実キー・マウスの転送、GPU モード、本番の CSP、iframe 埋め込み、複数の `Gecko` の同時起動、長時間の安定性、Chrome 以外のブラウザ。

## 台本 (scratchpad、使い捨て)

`/tmp/claude-1000/-home-<利用者名>-Desktop-RAG-System-2/110ef525-f9ae-4f87-bcf0-8303836ae3cd/scratchpad/b0/tool/` に `server.mjs` (静的サーバー + WISP)・`cdp.mjs` (CDP の `Runtime.evaluate` を投げる)・
`site/iso/main.js` (`new Gecko(...)` と BroadcastChannel の受け口)・`site/plain/index.html` (BroadcastChannel の呼び手)。
サーバー (ポート 18765) と Chrome (CDP 9333) は終わりに自分の PID だけ kill して止めた。
