# ui-kit のソースを `apps/frontend-web/src/` に戻し、持ち主の修正を行う (U4c・U4d、2026-11-15)

方針は AI-Router のリポジトリの `ui-kit-dissolution-2026-11-14.md` (U4c・U4d・O3)。前段は `ai-chat-v0-2-0-adoption-2026-11-15.md` (U4b)。

利用者の方針: 誰にも配っていない・互換のコードは書かない・細かい見た目は利用者が後から指示する。この段は `ui-kit-assets.manifest.json`・`vendor/ui-kit/`・直下の `pnpm.overrides` の `@sskrc/ui-kit` の行を消さない (U4e)。

## 置き場の決め (O3 の案 A)

コピー元は `vendor/ui-kit` の 0.3.0 の tarball の中身。`383d36fe` の前の置き場に戻した。

| ui-kit | 戻した先 (`apps/frontend-web/` の下) |
| --- | --- |
| `components/*` (12 + `MediaLightbox`) | `src/components/common/` |
| `hooks/*` (7) | `src/hooks/` |
| `markdown/*.ts(x)` (16 のうち frame と CSS 以外) | `src/components/Markdown/` |
| `markdown/markdown.css` | `src/styles/markdown.css` |
| `markdown/plantuml-encoder.d.ts` | `src/types/` (tsconfig の `include` が拾うので、`GrowiMarkdownPreview.tsx` の `/// <reference>` は消した) |
| `markdown/mermaidFrame/*` | `src/mermaidFrame/` |
| `shortcuts/*` (12) | `src/shortcuts/` (`appShortcuts.ts` と並ぶ) |
| `speech/useSpeech.ts` | `src/hooks/useSpeech.ts` |
| `speech/` のそれ以外 | `src/lib/speech/` (`ragSpeech.ts`・`speechApi.ts` と並ぶ) |
| `theme/*` | `src/theme/` |
| `styles/{tokens,base,shell}.css` | `src/styles/` (`chatTheme.css` と並ぶ)。`index.css` が `@import` する順は元のまま (markdown → tokens → base → shell) |
| `styles/index.css`・`global.css` | 持ち込まない (kit が自分のためだけに持っていた束ね) |
| `utils/{clipboard,ime,previewZoomMath,randomId,svgSanitize}` | `src/utils/` |
| `utils/{fileExtensions,fileUtils,utaformatixFormats}` | 持ち込まない (U4a で戻した RAG-System のものが正。kit の写しとは中身が違う) |
| `vendor/katex.css` | `src/vendor/katex.css` |
| `assets/theme-init.js` | `src/theme/theme-init.js` (`vite.config.ts` の `themeInitPlugin` が読んで配る。`public/` には置かない) |
| `eslint-rules.js` | `eslint-rules.js` (frontend-web の直下。`eslint.config.js` が読む) |
| `locales/{en,ja}.json` | `src/locales/{en,ja}/translation.json` に深く合流 (下) |
| `exports` の表・`exports.test.ts`・`files`・`locales/index.ts`・`locales.test.ts` | 持ち込まない |

移したファイルは 94 (テスト 24 を含む。`shortcuts/__tests__/testRows.ts` は捨てた、下)。`mermaidFrame.test`・`themeInit.test` は元の隣 (`mermaidFrame/__tests__/`・`theme/__tests__/`) に移した。

### Mermaid の frame の出どころ

frame のソース (`entry.ts`・`frame.ts`・`render.ts`・`protocol.ts`) は RAG-System の `src/mermaidFrame/` が持つ。chat-ui 0.2.0 は取り決め (`protocol.ts`) だけを持つので、frame のページを作る手は RAG-System の `mermaidFramePlugin` 1 つ。ページは `public/mermaid-frame.html` のまま。`mermaidFramePlugin` は ui-kit の根を `theme-init.js` の位置から割り出す所をやめ、`src/mermaidFrame/entry.ts` を直に読む。キャッシュの鍵に入れる mermaid・vite の版は、ほかの 2 つのプラグインと同じ `node_modules/<名前>/package.json` から読む (`packageJsonOf` の探し方は消した)。

## codemod (`~/rs-u4c-tools/codemod.py`、リポジトリには入れない)

- 対応表は ui-kit の `package.json` の `exports` の表 (表に無い `MediaLightbox` など `src/` 直下のものは位置から) → 上の移した先。
- app の 192 ファイル・258 文の `@sskrc/ui-kit/…` を、`@/` の別名の無い相対 import に書き換えた (`from`・`import()`・`import '…'`・`vi.mock`・`vi.importActual`)。barrel の `shortcuts`・`theme` は、元の `index.ts` に当たるディレクトリの import (`../../shortcuts`)。`@sskrc/ui-kit/locales` の 3 文は合流に伴って手で消した。
- 移したファイルの中の kit 内の相対 import 126 文は、移した先からの相対に書き換えた。拡張子の有る無し・`/index` の有る無しは元の書き方のまま。`import type` と値の区別は文の頭に触れていないので変わらない。
- 書き換えのあと `rg "@sskrc/ui-kit" apps/frontend-web/src` は 0。`tsc -b` は通る。
- codemod が触れなかった所 (`new URL('../../../assets/theme-init.js', …)`・`resolve('@sskrc/ui-kit/assets/theme-init.js')`・番人の中の名簿) と、親が見つけた対象外のもの (`scripts/fm-audio/viewer-probe/harness.tsx` の `@sskrc/ui-kit/shortcuts` を `@app/shortcuts` に) は手で直した。

## 訳の衝突

37 キー (ja・en とも) を RAG-System の `translation.json` に深く合流させた。**葉の衝突は 0** (`shortcuts`・`common`・`preview` など同じ名前の群はあるが、キーが重ならない)。群の中で新しいキーは末尾に足した。`i18n.ts` の `uiKitResources` の `addResourceBundle` は消した (chat の束だけが残る)。`translationKeys.test.ts` と `shortcutTable.test.ts` の kit の束を読む所も消した。

## U4d: 持ち主の修正

- `vite.config.ts`: `mermaidFramePlugin` を自分のソースを直に読む形に。`themeInitPlugin` は `src/theme/theme-init.js` を読む。`optimizeDeps.exclude` の `@sskrc/ui-kit` と `include` の `@sskrc/ui-kit > <pkg>` の 12 行を消し、同じ 12 のパッケージを frontend-web の依存にして直の行にした (`highlight.js/lib/common`・`plantuml-encoder`・`react-markdown`・`rehype-katex`・`rehype-raw`・`rehype-sanitize`・`remark-cjk-friendly`・`remark-cjk-friendly-gfm-strikethrough`・`remark-directive`・`remark-emoji`・`remark-gfm`・`remark-math`)。`@sskrc/chat-ui > <pkg>` の 14 行は残した。
- `package.json` (frontend-web): 上の 12 を `dependencies` に足した (版は ui-kit の `package.json` のとおり、上げていない。`mermaid`・`katex`・`dompurify`・`framer-motion`・`lucide-react` は既にあった)。`"@sskrc/ui-kit": "0.3.0"` を消した。`pnpm-lock.yaml` の差は、ui-kit の行が消えて 12 の直の依存が出ただけ (解決された版は同じ)。
- `eslint.config.js`: `./eslint-rules.js` を読む。ui-kit の設定が持っていた 2 つの例外 (ディスパッチャ `src/shortcuts/**` は keydown の規則から外す・`utils/clipboard.ts` は clipboard の規則から外す) を足した。
- `index.css`: `@import "@sskrc/ui-kit/styles/…"` の 2 行を `./styles/{markdown,tokens,base,shell}.css` の 4 行に。
- 番人:
  - `sourceRoots.ts`: `kitDir` と `PACKAGE_ROOTS` を消し、`sourceRoots = [appDir]`・`relOf` は `src/` からの相対だけ。`pageCss()` は `styles/tokens.css`・`styles/base.css`・`index.css`。
  - `unusedExports.test.ts`: ui-kit を根にする所・`PACKAGE_DOORS`・`KIT_COPIES_OF_APP_TABLES` を消した (戻したソースは自分のソースなので、使われない export の対象に入る。0 件で通った)。
  - `style/*`・`markdown/*`: `kitDir` で読んでいた 4 つの CSS を `styles/` から読む。`important.test.ts` は `styles/` の 3 枚を 1 つの検査に。`cssLayers.test.ts` の `ui-kit/vendor` の例外を消した。`styleConventions.test.ts` は `styles/` の CSS を先に読む並びにした (index.css が `@import` で先に取り込む順。resting rule は先の 1 つ、が前提の検査が、`index.css` の `@media` の上書きを先に読んでいた)。
  - `markdownSanitizeSchema.test.tsx`・`clickables.test.ts`・`viewerColors.test.ts`: `ui-kit/markdown/GrowiMarkdownPreview.tsx` の名簿を `components/Markdown/…` に。
  - `cssModuleClasses.test.ts`: kit の全部を読んでいた所を、`components/common`・`components/Markdown`・`shortcuts` に。
  - `themeBootstrap.test.ts`・`devPrebundle.test.ts` (ui-kit の行を消した。Markdown の 12 のパッケージが `include` に直の行であることを見る 1 件を足した)。
  - **`.ui-zoom-trigger--block`** (U4b の名簿): ui-kit のソースが戻っても使うところが無かった (旧チャットだけが使っていた) ので、名簿でなく規則を `base.css` から消した。
  - **`shortcuts/__tests__/testRows.ts`**: ui-kit の試験は「アプリの表を持たない」前提で、自分の `explorer`・`preview` の scope を登録していた。RAG-System の試験の setup は `appShortcuts.ts` を毎回登録するので scope が衝突した。アプリの表に同じ id・同じ形の行 (`explorer.goUp`・`rename`・`focusSearch`・`move`・`preview.close`) があるので、`testRows.ts` を捨てて、`dispatch.test`・`useModalLayer.test`・`portalContainer.test` はアプリの表で通す。
  - `chatTheme.test.ts` は変更なし (`styles/` に tokens が来ても通る)。
- コードのコメントと文書: `appShortcuts.ts`・`registry.ts`・`shell.css`・`theme-init.js` ほかの「キットの」を直した。`apps/frontend-web/README.md` の `components/`・`hooks/`・`__tests__/` の行と「共通の部品…は、パッケージ `@sskrc/ui-kit`」の段落、`docs/architecture.md` の Mermaid の段を直した。`vitest.config.ts` の注。

## 検証

| 検査 | 結果 |
| --- | --- |
| `corepack pnpm install` | 通る。ロックの差は上のとおり |
| `tsc -b` | 通る |
| `eslint .` | 誤り 0 (警告 103 は前と同じ) |
| `vitest run` (frontend-web 全部、`--configLoader runner`) | 295 ファイル中 292 が通る (3 は skip)。2,645 件中 2,616 通る (29 は skip)。負荷で 5 秒の上限や 500ms の上限に当たることがある 3 件 (`chatMount`・`mathDelimiters`・`kicadPcbLayers`) は流し直して通る。ui-kit から移した試験 (`dispatch`・`registry`・`keys`・`useModalLayer`・`useStagePanZoom`・`useOwnedAudioContext`・`portalContainer`・`speech`・`pickVoice`・`theme`・`themeInit`・`mermaidFrame`・Markdown の 8・utils の 4) を含む |
| `vite build` | 通る (1 分 44 秒)。出力に `libs/mermaid-frame/mermaid-frame.js` (3.4 MB)・`theme-init.js` (`src/theme/theme-init.js` と同じ)・`RagSystemChat-*.js`・`RagSystemChat-*.css`・`index-*.css` の `--chat-*` が入る。`NODE_OPTIONS=--max-old-space-size=3072` では V8 が OOM で落ちたので 5120 (`HEAVY_MEM=6G`) で流した |
| `vendor-packages.py check`・`assets-dist.py ensure` (3 つの manifest) | OK |
| `python3 -I -m unittest discover -s scripts/tests` | 285 件通る (skip 28) |
| `check-doc-links.py` | 壊れた参照 1 件 (`docs/native-stack-distribution.md` → `../native-stack.manifest.json`)。HEAD に前からある |
| `check-code-doc-refs.py` | OK |
| `cargo check --lib --tests --workspace` | Rust は触っていない。1 回流した |

## 見られなかったこと

- 実画面 (dev・ブラウザ)・e2e: ファイルビューア (Markdown・Mermaid・PlantUML の表示と拡大)・ダイアログ・ショートカット・テーマの切り替えと最初の描画のちらつき・読み上げの再生・CSP (`script-src 'self'`) の下での Mermaid の枠。dev サーバーの起動と prebundle (`optimizeDeps.include` の直の 12 行と `@sskrc/chat-ui > …` の 14 行が重なる所が問題を起こさないこと)。
- ui-kit の試験のうち `exports.test.ts` (捨てた)・`locales.test.ts` (RAG-System の `translationKeys.test.ts` が同じ役目で、キーは合流した)。
- `docs/architecture.md` の 28・100 行、`docs/setup.md`・`docs/assets-distribution.md`・`docs/ai-features.md`・`scripts/vendor-packages.py`・`scripts/assets-dist.py`・`setup/` の注、`ui-kit-assets.manifest.json`・`vendor/ui-kit/`・`pnpm.overrides` は、manifest そのものを説明していて U4e で消すので、この段では直していない (`pnpm.overrides` の `@sskrc/ui-kit` は読み手が無くなったが `vendor-packages.py check` は OK)。
