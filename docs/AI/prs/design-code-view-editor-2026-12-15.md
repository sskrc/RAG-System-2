# デザインの枠は拡張機能のエラーを送らない・コードの表示をエクスプローラーのエディターに (2026-12-15)

利用者の指示 (2026-12-15): 「AIChat のデザインツールのエラーにおいて、Phantom や MetaMask を入れているせいで、
それのエラーまで読んでしまい、良いとは言えない。またデザインツールのコード表示においてごみすぎる。
エクスプローラー部分のテキストエディタを持ってきて」。

調べたこと: `design-extension-errors-2026-12-15.md` (research)。

## 変えたこと

### 拡張機能のエラーを送らない (`chat/assets/simulation-frame.html`)

- 前: デザイン (と古い会話のシミュレーション) を動かす枠が、`error`・`unhandledrejection`・`console.error` を全部
  ページのエラーとして送っていた。MetaMask の `Failed to connect to MetaMask` が「スクリプトのエラー」に数えられ、
  「AI に直してもらう」でモデルに渡り、モデルはデザインに抑えのコードを書き足していた。
- 後: エラーが始まったフレーム (スタックで場所を言う最初のフレーム) が拡張機能の場所
  (`chrome-extension://`・`moz-extension://`・`safari-web-extension://`・`ms-browser-extension://`・`webkit-masked-url://`)
  なら送らない。
  - `error`: `event.filename`、無ければ `event.error.stack` の最初のフレーム。
  - `unhandledrejection`: `event.reason.stack` の最初のフレーム。
  - `console.error`: 呼んだ側 (`new Error().stack` の 2 つ目のフレーム。1 つ目は枠の包み)。
- ページの関数を拡張機能が包んでいても、始まりがページ (`<anonymous>`・`https:`) ならページのものとして送る。
  スタックが無いものも送る (出どころが分からない)。
- ブラウザーの開発者ツールのコンソールには、前と同じく全部出る (止めているのは親へ送ることだけ)。
- 判定の部分は `<where-errors-come-from>` の印で囲み、`simulationFrame.test.ts` がそこだけを取り出して、
  dev に残っていた MetaMask のスタック・Firefox と Safari の形・ページの `<anonymous>`・CDN・包まれた呼び出しで確かめる。

### コードの表示 (`components/Design/DesignWorkspace.tsx`)

- 前: 「コード」はチャットの `CodeBlock` (色付けだけの `<pre>`) に HTML を丸ごと流していた。
- 後: エクスプローラーのテキストエディター (`TextEditor`、Monaco) を読み取り専用で出す。色付け・行番号・折りたたみ・
  検索 (Ctrl+F)・ミニマップ・文字の大きさ (Ctrl+= / Ctrl+-) がエクスプローラーと同じになる。
  - 初めてコードを出したときに読み込む (`textEditorModule.ts` の `loadTextEditor`、エクスプローラーと同じ束)。
    チャットを開くだけでは Monaco を読まない。
  - 出すのは保存された版の HTML (`page.html`)。画像を `data:` で入れた写しではない。
  - ファイルではないので `fileUuid` を渡さない (共同編集にならない)。
- `TextEditor` に `offerPreview` (既定 `true`) を足した。デザイン領域は `false`: `.html` のプレビュー
  (`HtmlPreviewPane`) は、キャンバスと「実行」がすでにあるので出さない。
- `.code` の箱は Monaco が大きさを決められるよう、`overflow: auto` から縦の flex (`overflow: hidden`) にした。
- コードの直接の編集と、それを新しい版として残すことは入れていない (表示だけ)。

## 確かめたこと

- ホストで `tsc -p tsconfig.app.json --noEmit`: 今回のファイルに誤りなし (HEAD からある `useChatComposer.ts`・
  `photoLiveSync.test.tsx` の 2 件は別)。eslint (触った 3 ファイル) が通る。
- `vitest run src/__tests__ src/components/Design src/chat src/components/FileExplorer/Viewers/Code`: 178 ファイル中、
  今回に関わるものは全部通る。落ちたのは `cssModules.test.ts` の 2 件 (11 日前から変わっていない
  `FileExplorer.module.css`・`PhotoFilterBar.module.css` のもの) と、負荷の下の `breakpoints.test.ts` (単独では通る)。
- 画面は見ていない。拡張機能は利用者のブラウザーにしか無いので、見るのは user-actions の U76。
