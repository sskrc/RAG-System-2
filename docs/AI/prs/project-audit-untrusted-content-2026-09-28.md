# 監査の段 4 (一部): 信頼できない内容をアプリのオリジンで動かさない (2026-09-28)

方針: [project-audit-fixes-2026-09-26.md](../plan/done/project-audit-fixes-2026-09-26.md) の段 4。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) の PA-153・PA-39・PA-193・PA-234・PA-222・PA-175・PA-185・PA-231 (直したので本文から消した)。

実装は 2026-09-27 (f9c7501・f98625d・0b5d2cd)。そのときは段 4 が終わるまで記録を書かなかった。
2026-09-28 に plan を「済んだ分」と「残り」に分けたので、済んだ 8 件の記録をここに書いた。
残りの PA-38・PA-193 の残り・SPA の CSP は [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 4 にある。

## 入ったもの

| 項目 | 何を変えたか | どこ |
| --- | --- | --- |
| PA-153 (critical) | EbookPreview は `makeBook()` で本を作り、`sanitizeBookSections` で各 `section.load()` を包んでから `view.open(book)` する。包んだ load は foliate の blob: の文書を DOMParser で解析し、DOMPurify を IN_PLACE でかけて新しい blob: を返す。除くもの: script・on*・javascript:・iframe / object / embed / base / meta。link は stylesheet だけ残し、blob: の URL は残す | `utils/bookSanitize.ts`、`Viewers/Specialized/EbookPreview.tsx` |
| PA-39 | `sanitizeSvgElement` (要素をその場で掃除する。根も対象) を足し、GraphvizPreview は appendChild の前に通す。`sanitizeSvgMarkup` と同じ走査を使う | `utils/svgSanitize.ts`、`Viewers/Code/GraphvizPreview.tsx` |
| PA-193 | ベンダリングした Netron の view.js で、モデル由来の文字列が入る innerHTML を `view.escape` か textContent にした (パン屑・graph / function / object の名前・type・description・`_bold` / `_code` / `_info`・ノード名・量子化・エラー文)。markdown レンダラの raw HTML のトークンと、http(s) / mailto / 相対以外のリンク・画像も無害にした | `public/netron/view.js`、`scripts/patches/netron-hardening.patch` |
| PA-234 | 同じパッチで browser.js の age / consent / telemetry をすぐ return するようにした。index.html の CSP に `connect-src 'self' blob: data:`・`object-src 'none'`・`base-uri 'self'` を足した | `public/netron/browser.js`、`public/netron/index.html` |
| PA-222 | 共同編集の相手の色は、hsl(...) か hex の形だけを通す `safeRemoteColor` にした。それ以外は `colorFromId` で相手の id から作る。`<style>` への CSS の注入を止めた | `Viewers/Code/CollaborativeMonacoEditor.tsx` |
| PA-175 | `buildMailSrcDoc`: srcDoc の先頭に CSP の meta を差す (default-src none。img / media は data: blob: だけ。style は unsafe-inline と data:。font は data:)。EmailPreview と MsgPreview の両方で使う。外部の画像・トラッキングピクセル・リモートの CSS やフォントを既定で止める。`allowRemote` で img / media に https: を足せる (今は使っていない) | `utils/mailSrcDoc.ts`、`Viewers/Specialized/EmailPreview.tsx`、`MsgPreview.tsx` |
| PA-185 | EmailPreview の添付の URL を useMemo でメールごとに 1 回だけ作り、メールが変わるときとアンマウントで revoke する。MsgPreview は effect の中で作っているので元から問題が無かった | `Viewers/Specialized/EmailPreview.tsx` |
| PA-231 | `createAssetResolver` は、`normalizeAssetReference` が弾いた参照のうち data: / blob: / 解決済みの URL だけを通す。外部 (http(s)・`//`・file:) は `data:,` にして遮断する。X3dPreview の srcdoc に CSP を足した (script / style は自オリジン、img / media / connect は blob: と data: だけ)。外部テクスチャの取得も止まる | `Viewers/Common/siblings.ts`、`Viewers/Specialized/X3dPreview.tsx` |

## 判断

- **PA-153 では DOMPurify の `WHOLE_DOCUMENT` を使わない。** XHTML を `<body>` の中に入れ直してしまうため。DOMParser で解析した文書に IN_PLACE でかける。
- **PA-193 の Netron は、パッチをファイルで持つ。** 再ベンダリングで上書きされても `git apply scripts/patches/netron-hardening.patch` で当て直せる。
- **PA-193 のうち「本文 API がユーザーの .js / .mjs をスクリプトとして読める型で返す」点は後に回した。** HTML プレビューの埋め込み (`fetchInlineAsset` は応答の型をそのまま data: URL に使う) との兼ね合いを、PA-38・PA-189 と一緒に確かめるため。
- 依存に `dompurify` と、テスト用に `jsdom` を足した。

## 確認

- 足したテスト (vitest、jsdom): `bookSanitize.test.ts` 3 本、`svgSanitize.test.ts` 3 本、`mailSrcDoc.test.ts` 3 本。`siblings.test.ts` は外部参照の遮断に合わせて直した。
  この記録を書いた 2026-09-28 には走らせ直していない (実装時の plan の結果欄にも、通過した件数は書かれていない)。
- 実際のブラウザでの確認はしていない (電子書籍・Graphviz・Netron・メール・X3D のどれも)。
