# ui-kit の解体のあとに残った、呼び手の無いコードを消す (2026-11-15)

利用者の指示「死んだコードは消す」。ui-kit の解体 U7 (画像拡大の部品を消した) の子が報告した 3 つを、`rg` で今の呼び手を確かめてから消した。
チャットが chat-ui (別のパッケージ) に移ったので、チャットだけが渡していた引数に呼び手が残っていなかった。

## 消したもの

| もの | 呼び手の確認 | 消した範囲 |
| --- | --- | --- |
| `ConfirmDialog` の `container` | 本番の呼び手 8 か所はどれも渡していない (`DeleteConfirmModal`・`ShareDeleteConfirmModal`・`PublishDeleteConfirmModal`・`DetachedMounts`・`PersonDetailView` ほか) | prop と、`<body>` 以外に描く分岐。描き先は `document.body` の 1 つ |
| `OverlayScrollbar` の `container` | 本番の呼び手 7 か所 (`Settings`・`LogViewer`・`Dashboard`・`FileDetailsSidebar`・`PhotoExplorer`・`FileList`・`PersonDetailView`) はどれも渡していない | prop と、`#root` 以外に描く分岐。描き先は `#root` の 1 つ |
| `hooks/usePortalTarget.ts` | 使い手は上の 2 つだけだった | ファイルごと |
| `components/common/__tests__/portalContainer.test.tsx` | 2 つの部品の `container` だけを見る試験 (描き先・null・外れたとき・モーダルの層の `inert`/焦点/Escape) | ファイルごと。モーダルの層の性質は `useModalLayer` のもので `hooks/__tests__/useModalLayer.test.tsx` が見ている |
| `GrowiMarkdownPreview` の `allowImageSrc` | 本番の呼び手は無い (ファイルのプレビュー 2 つ `PaperMarkdownPreview`・`IpynbPreview` は `resolveAssetUrl` だけを渡す。渡していたチャットは chat-ui に移った)。試験 3 ファイルだけが渡していた | prop・`ImageSrcPolicyContext`・`MarkdownLink`・`InsideLinkContext`・`RefusedMarkdownImage`・`MarkdownImage`・`a`/`img` の差し替え・PlantUML の `imageRefused` の枝。Mermaid の SVG は今までどおり `isLocalImageSrc` の 1 つだけを掛ける (`allowImageSrc ?? isLocalImageSrc` の `??` の左) |
| 翻訳 `preview.markdown.externalImage`・`plantUmlExternal` (ja・en) | 消した枝の文言だけ | 2 言語の行 |
| コメント | `markdownSanitizeSchema.ts`・`imagePolicy.ts`・`GrowiMarkdownPreview.tsx` の「AI chat」「allowImageSrc」の説明 | 今の事実 (ファイルのプレビューと Mermaid だけ) に直した |

## 試験が見ていた性質は守られているか

`allowImageSrc` の試験が見ていたのは「画像の読み込みの許可」だった。消す前に、別の経路で守られているかを確かめた。

- **チャットの返信の画像・PlantUML (外のサーバーなら図をリンクにする)・`<picture>`/`srcset`**: chat-ui の ChatMarkdown が自分の方針と試験で持つ (`ai-chat/apps/chat-ui/src/ui/markdown/__tests__/imagePolicy.test.tsx` の 10 件、`sanitizeSchema.test.ts`、`chatMarkdown.test.tsx`)。RAG-System の `GrowiMarkdownPreview` はもうチャットを描かない。
- **ファイルのプレビューの画像**: `createAssetResolver` が外部の URL を落とす (security-review-fixes-2026-10-07.md SC-67)。試験は `markdownSanitizeSchema.test.tsx` に残した (方針なしの行と `resolveAssetUrl` の行)。
- **Mermaid の SVG**: `isLocalImageSrc` と `withoutDisallowedSvgResources` が掛かる。`mermaidRenderIsolation.test.tsx` の「ファイルのプレビュー」の行 (方針の引数なし) と `svgResourcePolicy.test.ts`、`imagePolicy.test.tsx` の `isLocalImageSrc` の 2 件が残る。

試験の変更:

- `imagePolicy.test.tsx`: `allowImageSrc` の describe を消し、PlantUML の 3 件 (サーバーが ready で描く・名指さないと何も送らない・loading の間は描かない) を方針なしで残した。外のサーバーをリンクにする 1 件は、チャットのものなので消した。
- `markdownSanitizeSchema.test.tsx`: チャットの行と「方針つきのファイルのプレビュー」の行 (`describe.each` の 2 行) を消し、方針なしの 1 行だけにした。`<picture>` の中の `<img>` が方針を通る 1 件は、`<source>` が落ちて `<img>` が残る 1 件に変えた。
- `mermaidRenderIsolation.test.tsx`: チャットの行を消した (`@sskrc/chat-ui/chatImagePolicy` と `ragChatTransport` の import も消えた)。

## 残したもの

- 残したものは無い。3 つとも本番の呼び手が無かった。

## 続き: `normalizeMathDelimiters` と、`GrowiMarkdownPreview`・`common/` の呼び手の無い prop (同日)

取り込みのあと、利用者の「死んだコードは消す」に従って続けた。

| もの | 呼び手の確認 | 消した範囲 |
| --- | --- | --- |
| `GrowiMarkdownPreview` の `normalizeMathDelimiters` | 本番の呼び手は無い (ファイルのプレビュー 2 つは渡さない。チャットは chat-ui に移った) | prop と分岐 (`processedContent`)・`components/Markdown/mathDelimiters.ts` (他の使い手は無い)・`__tests__/mathDelimiters.test.ts` |
| `GrowiMarkdownPreview` の `className` | 本番の呼び手は無い (`variant`・`resolveAssetUrl` だけ) | prop |
| `ConfirmDialog` の `confirmLabel`・`cancelLabel`・`width` | どの呼び手も渡していない (既定の「削除」「キャンセル」・400px だけ) | 3 つの prop。幅は `ConfirmDialog.module.css` の `.card` に移した (インラインの style をやめた) |
| `ErrorBoundary` の `compact`・`fallback`・`onError` | 呼び手 4 か所はどれも渡していない | 3 つの prop と、`compact` の分岐 (アイコン 28 と `.statusPaneCompact`)。`FallbackProps` の `compact` |
| `ScriptedPreviewFrame` の `src` | 渡す呼び手が無い (チャットのシミュレーションの枠は chat-ui のものになった) | prop。`/preview-frame.html` に固定 |
| `StatusPane` の `className` | 135 か所の呼び手のどれも渡していない | prop |

`mathDelimiters.test.ts` が見ていた性質 (変換の出力が元の正規表現と同じ・長い入力でも二乗にならない) は、RAG-System の数式の経路には関係しない。ファイルのプレビューは `\(…\)` を変換せず、remark-math の `$…$` をそのまま読むからである。変換は chat-ui の `ui/markdown/mathDelimiters.ts` に同じものがあり、`__tests__/mathDelimiters.test.ts` が持つ。KaTeX の寸法の上限 (`KATEX_LIMITS`) は `GrowiMarkdownPreview` に残っている。

残したもの: `GrowiMarkdownPreview` の `variant` は、本番の呼び手がどれも `"light"` を渡すので既定 (アプリのテーマ) の枝は本番では通らないが、prop 自体は使われていて試験は `"dark"` も渡すので消していない。

## 検証

`tsc -b` は誤り 0。`eslint .` は誤り 0 (警告 103 は基準線の `any`)。`vitest run --configLoader runner` (frontend-web 全体) は 297 ファイル中 291 通る・2 落ち (2,647 件中 2,609 通る)。落ちた 2 件はどちらも FM 音源 (KSS) の別の作業 (ea0f8e8a・8b4b24d9) のもので、この変更の前から: `unusedExports.test.ts` は `kssView.ts` の `kssChannelsUsingTone`・`kssChipsOf`・`kssSongTones` の 3 つ、`fmSongRows.test.ts` は `.bgm` の sniff の期待のずれ。この変更が消したものを指す落ちは無い。`check-code-doc-refs.py` OK。`check-doc-links.py` の落ち 1 件は既知の `native-stack-distribution.md`。実画面は見ていない (描き先が `<body>`・`#root` の 1 つになっただけで、全部の呼び手は prop を渡していなかった)。

続きの検証: `tsc -b` 誤り 0・`eslint .` 誤り 0 (警告 103)・vitest 全体は 299 ファイル中 292 通る・2 落ち (2,672 件中 2,627 通る)。落ちた 2 件は上と同じ FM 音源 (KSS) のもの (`unusedExports` の `kssView.ts` の 3 つ・`fmSongRows` の `.bgm`) で、この変更が消したものを指す落ちは無い。`check-code-doc-refs.py` OK。`check-doc-links.py` は既知の 1 件だけ。
