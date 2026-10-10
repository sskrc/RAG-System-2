# TSX プレビューのランタイム

`TextEditor` の `.tsx`・`.jsx` のプレビューは、ファイルを sucrase でコンパイルし、sandbox の iframe の中で React で描画する。
iframe の `sandbox` には `allow-same-origin` を付けないので、中の文書は opaque origin になり、アプリのバンドルに入っている React を使えない。
そこで中の文書に importmap を置き、`react`・`react-dom/client`・`lucide-react` をその URL から import する。
読み込み先を CDN にすると、外部に出られないネットワークのサーバーではプレビューが空のまま止まるので、3 つはアプリと同じサーバーから `/libs/tsx-preview/*.js` として配る。
プレビューするファイルが import できるのもこの 3 つだけで、ほかのモジュールを import するとエラーを表示する。

iframe に文書を渡すのに `srcDoc` は使わない。srcdoc の文書はアプリの CSP を引き継ぎ、その CSP がインラインのスクリプトを許さないためである。
iframe は `/preview-frame.html` を読み込んで、準備ができたことを親に知らせる。親は組み立てた文書を postMessage で送り、iframe はそれを `document.write` で書き込む (`src/components/FileExplorer/Viewers/Common/ScriptedPreviewFrame.tsx`、`public/preview-frame.js`)。
本番では、`async-setup.sh` が書く Caddyfile が `/preview-frame.html` にアプリとは別の CSP (`sandbox allow-scripts allow-popups`) を付ける。
`public/preview-frame.js` はモジュールではなく普通のスクリプトにしてある。先にモジュールが読み込まれていると、書き込んだ文書の importmap をブラウザが受け付けないため。

iframe から見ると `/libs/tsx-preview/*` は別オリジンで、モジュールのスクリプトは CORS で取りにいく。そのため、このパスには `Access-Control-Allow-Origin: *` を付けて返す (開発時は `vite.config.ts`、本番は `async-setup.sh` が書く Caddyfile)。
8 秒たっても 3 つを読み込めないときは、プレビューに「プレビュー用のランタイム (React) を読み込めませんでした」と出す。

ここの `react.ts`・`react-dom-client.ts`・`lucide-react.ts` が importmap の 3 つの実体で、`vite.config.ts` の `tsxPreviewRuntimePlugin` が `node_modules` の実物を束ねる。
開発サーバーでは要求が来たときに束ねて返し、本番のビルドでは `/libs/tsx-preview/` の下にファイルとして出力する。
3 エントリは 1 回のビルドで共有チャンクに分割されるので、`react-dom` が見る React は `react.js` が公開するものと同一インスタンスになる (別々に束ねると React が 2 つになり、hooks が壊れる)。
束ねた結果は、react・react-dom・lucide-react・vite の版とこの 3 ファイルの中身をキーにして `node_modules/.cache/tsx-preview-runtime/` (環境変数 XDG_CACHE_HOME があれば `$XDG_CACHE_HOME/tsx-preview-runtime/`) に残し、どれも変わらなければビルドのたびに束ね直さない。

バージョンは `node_modules` に入っている実物に自動で追従する。
ただし `react.ts` は React の名前付きエクスポートを手で並べている。React は CommonJS なので、`export * from 'react'` と書いても何も書き出されないためである。
React を上げて公開の名前が増えたり減ったりすると `__tests__/reactEntry.test.ts` が失敗するので、そのときは `react.ts` の一覧を React に合わせる。
