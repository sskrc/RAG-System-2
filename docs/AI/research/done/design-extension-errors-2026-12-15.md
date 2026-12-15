# デザインを動かす枠が、ブラウザーの拡張機能のエラーを拾っていた (2026-12-15)

利用者の指摘 (2026-12-15): 「AIChat のデザインツールのエラーで、Phantom や MetaMask を入れているせいで、それのエラーまで読んでしまう」。

直したもの: `design-code-view-editor-2026-12-15.md` (prs)。

## 起きていたこと

- dev の会話に、デザイン領域の「AI に直してもらう」から、次のエラーが送られていた (2026-12-10 の 2 つの会話。
  `ai_chat_messages` に残っている)。

  ```
  1. [拒まれた Promise] i: Failed to connect to MetaMask
      at Object.connect (chrome-extension://nkbihfbeogaeaoehlefnkodbefgpgknn/scripts/inpage.js:9:5361)
  2. [拒まれた Promise] i: Failed to connect to MetaMask
      at Object.connect (chrome-extension://nkbihfbeogaeaoehlefnkodbefgpgknn/scripts/inpage.js:9:5361)
  3. [例外] RangeError: Maximum call stack size exceeded
      at minimax (<anonymous>:47:17)
  ```

  1 と 2 は MetaMask のもの。3 だけがページ (オセロ) のもの。
- モデルは 1 と 2 を直そうとして、デザインの `<script>` の先頭に「MetaMask・ethereum・chrome-extension を含む拒絶を
  `preventDefault()` する」フィルタを書き足し、新しい版にしていた。作品に関係のないコードが入り、1 ターンが無駄になった。

## なぜ拾うか

- 財布の拡張機能 (MetaMask・Phantom ほか) は、ページの世界 (main world) にスクリプトを差し込む。差し込む先は
  すべてのフレームで、デザインを動かす `simulation-frame.html` (サンドボックス・opaque origin) も入る。
  (推定・見たのはスタックだけ) 接続先の拡張の部分と話せないので、MetaMask の `inpage.js` は「Failed to connect」の
  Promise を拒んだまま放っておく。
- 枠のスクリプト (`simulation-frame.html` の `reportErrors`) は、`error`・`unhandledrejection`・`console.error`
  の 3 つを全部「ページのエラー」として親へ送っていた。どこから出たかを見ていなかった。
- (推定・確かめていない) 枠の CSP は拡張機能のスクリプトを止めない (拡張機能の差し込みはページの CSP の外)。
  止める手段はページの側に無い。実際、`script-src` に `chrome-extension:` の無い枠の中で `inpage.js` が動いていた。
- Phantom のエラーの実物は dev に残っていない。見分け方は MetaMask の 1 例で確かめた。

## 出どころの見分け方

- 拡張機能のスクリプトの場所は `chrome-extension://` (Chrome・Edge)・`moz-extension://` (Firefox)・
  `safari-web-extension://` か `webkit-masked-url://` (Safari)。
- ページ自身のスクリプトは `document.write` で書かれるので、V8 のスタックでは `<anonymous>:行:桁`。
  CDN のライブラリは `https://…`。
- 出どころは「スタックのうち場所を言う最初のフレーム」で決まる。拡張機能がページの関数を包むことがあるので、
  「どこかに拡張機能の場所がある」で決めると、ページの本物のエラーまで捨てる。
- `console.error` には引数しかなく、出どころは呼んだ側のスタック (`new Error().stack` の 2 つ目のフレーム。1 つ目は枠の包み) で分かる。
- スタックも場所も無いもの (ただの値で拒んだ Promise・`Script error.`) は出どころが分からない。ページのものとして残す。
