# チャットのブラウザを、新しいタブでなくチャットの中で開く (2026-11-21)

利用者の指示 (2026-11-21):「ブラウザを新しいタブでひらかないで、Chatのなかで開いて」。

## 前の形

チャットのブラウザ (firefox-wasm、`browser-b1a-2026-11-20.md`) のページ `/browser.html` は、SharedArrayBuffer を使うために
COOP/COEP で分離していた。COOP/COEP で分離できるのは**最上位のページ**だけで、枠 (iframe) を分離するには親のページにも COEP が要る。
アプリ全体に COEP を付けると Collabora・Scratch・WebVensim の枠が読めなくなる。だから別のタブ (ポップアップ) で開き、
ポップアップは利用者のクリックが要るので、道具はまず `not_open` で失敗し、利用者が「ブラウザを開く」を押してから頼み直していた。

## 変えたこと

- **`Document-Isolation-Policy: isolate-and-require-corp`** を `/browser.html` だけに付けた (Caddy の `cross-origin-isolated` の印 `setup/container/80-caddy.sh`、dev の Vite `vite.browser-page.ts`)。
  この見出しは枠ごとに分離し、親にも子の枠にも条件を付けない。分離していないアプリの中の枠でも `crossOriginIsolated` になる (Chrome 137 以降のデスクトップ版)。
  COOP/COEP は残した (タブで開くときの分離)。
  手元の headless Chrome 139 で、親が分離していないこと、枠が `crossOriginIsolated=true` で SharedArrayBuffer を持つこと、
  親と枠の BroadcastChannel が両方向に届くことを確かめてから入れた。
- **枠はチャットの「ブラウザ画面」の欄に出る** (`BrowserPanel` の `liveUrl`)。開いている間は、スクリーンショットの代わりに実物のページを出す。
  デスクトップは右の欄、スマホと埋め込みは会話の上 (高さ min(60vh, 520px))。
- **道具が自分で開く**。枠にはクリックが要らないので、`browser_*` の呼び出しがページを見つけられないと、中継 (`browserRelay.ts`) が
  `frame.open` で枠を出し、起動を待ってから (これまでと同じ 90 秒まで) 実行する。「ブラウザを開く」を押して頼み直す手間は無くなった。
- 枠の持ち主は `browser/browserFrame.ts` の `useBrowserFrame` 1 つ。会話を離れる、または欄の × で閉じると、ページ (エンジン) も終わる。
  通話の間は、欄を画面の外に置いたまま動かし続ける。枠を外すとページが終わり、描かれない枠はフレームを止めるので、こうしている。
- **枠で分離できないブラウザ** (Document-Isolation-Policy を知らない、例えば Android の Chrome) では、ページが `not_cross_origin_isolated` で
  失敗を告げる。中継は枠を外し、`not_open` で答える。カードの「ブラウザを開く」は、その後はタブを開く (前の形)。
  枠とタブを同時には持たない。両方が同じチャンネルに答えると、クリックが 2 回走るため。
  なお Firefox と Safari は、WebAssembly の JSPI が無いので、前からタブでも動かない。

## 確かめたこと

- `vitest`: `browserRelay` (自分で開いて待つ・分離できない枠を外す・開けないとき)、`useBrowserFrame`、`BrowserOpenButton` (枠のある画面では枠)、
  `caddyFrontendPolicy` (`/browser.html` だけに見出し)。`src/__tests__` の番人 34 本、tsc、eslint。
- dev (ログインあり・Chrome の安全扱いの旗つきの headless Chrome) で、新しい会話に「browser_navigate ツールで https://example.com/ を開いて」と
  1 回送った。右の欄に枠が自動で開き、枠は別プロセスの iframe で `crossOriginIsolated=true`、ページは「準備ができました。」。
  道具は 4.5 秒で答え、example.com が欄とカードに出た。ボタンは押していない。

## 残り

- 実機のスマホ (Android の Chrome) で、タブに切り替わる道筋は試していない (単体の試験だけ)。
- firefox-wasm の中では日本語の文字が豆腐になる (エンジンに CJK のフォントが無い)。今回の変更とは別の話。
