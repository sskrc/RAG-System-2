# HTML のプレビューは、開いたときからスクリプトを動かす (2026-11-30)

利用者の指示 (11-30): 「HTML のプレビューについて、デフォルトでスクリプトも実行してかまわない」。

## 変えたこと

- `HtmlPreviewPane.tsx`: スクリプトのある文書 (`<script>`・`on…=`・`javascript:`) は、開いたときから
  `ScriptedPreviewFrame` (`/preview-frame.html`、`sandbox="allow-scripts allow-popups"`) で動かす。前は止めて表示し、
  「スクリプトを実行」を押したファイルだけを動かしていた。知らせの帯・ボタン・ファイルごとの許可の記憶を消した。
- 消した訳語: `preview.htmlScriptsStopped`・`preview.htmlRunScripts` (ja・en)。CSS の `.vw-html-preview__notice`。
- 文書: `docs/frontend-preview.md`・`docs/architecture.md`。`ScriptedPreviewFrame.tsx`・`htmlPreviewSrcDoc.ts` のコメント。

## 変えていないもの (守りとして残る)

- サンドボックスに `allow-same-origin` は無い。スクリプトはアプリのクッキー・localStorage を触れず、ログインした身元で
  同じ源へ要求できない。
- 文書の CSP は通信と外の読み込みを止めたまま。参照しているファイルは外で取って `data:` で埋め込む。

## 受け入れたこと

- スクリプトは、埋め込んだファイル (読む人自身のファイル) の中身を、フレームのページ移動やポップアップで外へ送れる。
  CSP ではこれを止められない (PA-315)。そのため前はクリックを待っていた。11-30 の指示でこれを受け入れた。

## 確かめたこと

- `tsc -p tsconfig.app.json --noEmit` 0 件、eslint 0 件。vitest (`src/locales`・`Viewers`・`src/utils`) 202 ファイル・2,171 件。
- 実画面では見ていない。
