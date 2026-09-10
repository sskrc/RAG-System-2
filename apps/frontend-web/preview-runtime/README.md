# TSX プレビューのランタイム

`TextEditor` の `.tsx` プレビューは、コンパイル済みコードを opaque-origin の
sandbox iframe (`srcDoc`) で動かす。iframe は親のバンドルに触れないため、
`react` / `react-dom/client` / `lucide-react` を **iframe 自身で** import する
必要がある。以前はこれを esm.sh から取っていたので、閉じたネットワークでは
プレビューが無言で動かなかった。

ここの 3 ファイルはその importmap の実体で、`vite.config.ts` の
`tsxPreviewRuntimePlugin` が `node_modules` の実物を束ねて
`/libs/tsx-preview/*.js` として同一オリジンから配る。
3 エントリは 1 回のビルドで共有チャンクに分割されるので、
`react-dom` が見る React は `react.js` が公開するものと同一インスタンスになる
(別々に束ねると hooks が壊れる)。

バージョンは `package.json` の実物に自動追従するので、ここを触る必要はない。
