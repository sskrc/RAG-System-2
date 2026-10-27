# スクリプトを動かすプレビューに、枠の中だけの保存先を渡した (2026-10-27)

## 起きていたこと

HTML のプレビューで「スクリプトを実行」すると、ゲームの HTML が最初の 1 フレームで止まった。コンソールには 2 つのエラーが出ていた。

```
Uncaught SecurityError: Failed to read the 'localStorage' property from 'Window':
  The document is sandboxed and lacks the 'allow-same-origin' flag.
    at preview-frame.js:25
Uncaught ReferenceError: slowT is not defined
    at loop
```

プレビューの枠 (`/preview-frame.html`) は `allow-same-origin` の無いサンドボックスで、オリジンを持たない (spa-csp-2026-10-05.md)。この枠では `localStorage`・`sessionStorage`・`document.cookie` を読んだだけで `SecurityError` が投げられる。文書の 1 本目のスクリプトは、冒頭でハイスコアを `localStorage` から読む。そこで例外が出て、その後ろの宣言 (`slowT` など) が作られないまま終わる。2 本目のスクリプトのメインループは `slowT` を読んで `ReferenceError` で落ちる。1 つ目のエラーの場所が `preview-frame.js:25` になるのは、文書を `document.write` で書き込むと、その中のスクリプトがその行の中で実行されるからである。

チャットのシミュレーションの枠 (`simulation-frame.html`) も同じサンドボックスなので、モデルが書いたページが `localStorage` を使えば同じように止まる。

## 変えたこと

- `public/preview-frame.js`: 文書を書き込む前に、`localStorage` と `sessionStorage` を読んでみる。例外が出たら、メモリの中だけの Storage を window の自前のプロパティとして置く。`getItem`・`setItem`・`removeItem`・`clear`・`key`・`length` に加え、`localStorage.foo` や `localStorage.foo = 'x'`・`Object.keys(localStorage)` も Proxy で扱う。`document.cookie` も、読めなければ空文字を返し、書き込みは捨てる。
- `public/simulation-frame.html`: 同じものを、ページの唯一のスクリプトの中に置いた。このページの CSP は外のスクリプトを読めない (`default-src 'none'`) ので、`preview-frame.js` を共有せずに写しを持つ。互いにコメントで指す。

保存先は枠が生きている間だけ残り、どこにも届かない。オリジンは不透明のまま (`self.origin` は `"null"`) で、サンドボックスと CSP は変えていない。`allow-same-origin` を足す直し方は取らなかった。読み手のファイルがアプリのオリジンでスクリプトを動かせてしまうからである。

`document.open()` は今の仕様では window も document も作り直さないので、書き込みの前に置いたプロパティは文書の中から見える。

## 試験

- headless Chrome で、サーバーと同じ `Content-Security-Policy: sandbox allow-scripts allow-popups` を付けた `/preview-frame.html` に、報告と同じ形の文書 (1 本目で `localStorage` を読み書きしてから `let slowT` を宣言し、2 本目で `slowT` と保存した値を読む) を渡した。
  - 前の版: 2 本目まで届かない。
  - この版: `typeof slowT` は `number`、`getItem('best')` は書いた値、`localStorage.extra` の代入と読み出し・`Object.keys`・`in`・`key(0)`・`sessionStorage`・`document.cookie` (空文字) がすべて期待どおり、`self.origin` は `"null"`。
- `simulation-frame.html` も、シミュレーションの枠の CSP (`sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; …`) で同じ文書を渡し、同じ結果になった。
- vitest: `simulationFrame.test.ts` と `caddyFrontendPolicy.test.ts` が通る (14 件)。

## 次のセットアップで確かめること

- dev の実画面で、報告のあった HTML を「スクリプトを実行」で開き、ゲームが動くこと。
