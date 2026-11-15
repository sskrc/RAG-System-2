# ai-chat v0.2.0 を取り込み、チャットとの接続を RAG-System の持ち物にする (S2c・U4b、2026-11-15)

方針は AI-Router のリポジトリの `ui-kit-dissolution-2026-11-14.md` (U4b) と ai-chat の `chat-ui-standalone-2026-11-14.md` (§7)。取る側が替えること 13 項目は ai-chat の記録 `ai-chat-release-v0-2-0-2026-11-15.md` の「取る側が替えること」。

利用者の方針: 誰にも配っていない・互換のコードは書かない・細かい見た目は利用者が後から指示する。この段は `ui-kit` のソースを `src/` に戻さない (U4c)・`vendor/ui-kit` を消さない (U4e)。

## S2c: 資産を v0.2.0 にする

`ai-chat-assets.manifest.json` を `release_tag: v0.2.0` にし、行の `name`・`path`・`asset` を 0.2.0 の名前に替えて、`assets-dist.py pin` で GitHub Release の実物の大きさと sha256 を入れた (ai-chat の記録の表と 4 つとも一致)。

| 資産 | 大きさ | sha256 |
| --- | --- | --- |
| `ai-chat-crates-v0.2.0.tar.gz` | 87,972 | `8ed461d9c11204c18bc0800eb364568224a6ad8c0a8086803fac504cfa42e5af` |
| `sskrc-chat-ui-0.2.0.tgz` | 2,267,132 | `60da9b6ad2542874602c549194cd0fbecf9f62e80a661546ab3a196e7bab65c2` |
| `sskrc-chat-types-0.2.0.tgz` | 13,967 | `66fa6f9171db7d4b6cfb533286f100de4693c0fb761d78647497f97fc6afa190` |
| `sskrc-chat-sdk-0.2.0.tgz` | 96,215 | `79370badfddd045c89f6f9b2fca680feab88cf880a6224c98815c636daba6d84` |

- `vendor-packages.py write` が、直下の `package.json` の `pnpm.overrides` (3 つ) と `apps/frontend-web/package.json` の `@sskrc/chat-ui`・`@sskrc/chat-types` を 0.2.0 に書いた。`check` は OK。
- `corepack pnpm install` で `pnpm-lock.yaml` が動いた。chat-ui の `dependencies` に増えた 14 のパッケージ (`dompurify`・`highlight.js`・`katex`・`plantuml-encoder`・`react-markdown`・`rehype-katex`・`rehype-raw`・`rehype-sanitize`・`remark-cjk-friendly`・`remark-cjk-friendly-gfm-strikethrough`・`remark-directive`・`remark-emoji`・`remark-gfm`・`remark-math`) が `@sskrc/chat-ui` の行に入り、`@sskrc/chat-ui` が `@sskrc/ui-kit` を名指さなくなった。
- Rust: `ai-host-contract` が 0.2.0 になっただけ (`Cargo.lock` の 1 行)。`ai-contract` は 0.4.0 の 1 つ・`ai-router-client` は 0.4.0 で、`cargo metadata --locked` で重なりは無い。コードは 1 行も直していない。

### `ai-chat-client` は取り込まない

`ai-chat-crates-v0.2.0.tar.gz` には `ai-chat-client` (AC1: Rust からチャットサーバーを呼ぶクライアント) が入っていて、`vendor/ai-chat-crates/` に展開もされるが、`apps/backend-rs/Cargo.toml` の依存にはしない。

- RAG-System は S3 (`ai-chat-turns-s3-2026-11-13.md`) で、同じ役目を自分の `services/chat_server/` (1,800 行) に持っている。その記録は、これが `ai-chat-client` の元になった B 案で、`reqwest::Client` と `ai-host-contract` だけに依る形だと書いている。
- `ai-chat-client` を使うとは、その 1,800 行を捨てて呼び手を張り替えること。ターンの流れ・つなぎ直し・短いトークン・ファイルの試験を全部 RAG-System 側でやり直す、この段より大きい仕事で、この段の入力 (取る側が替えること 13 項目) には無い (13 番は「今は使わない」)。依存だけ足して使わないと、番人 (使われない依存) の対象を増やすだけになる。
- 張り替えは別の段にする (親への質問)。

## U4b: チャットとの接続を RAG-System の持ち物にする

ai-chat の記録「取る側が替えること」の 13 項目の扱い。コンパイルでは壊れない (`tsc -b` は取り込んだだけで通る) ので、黙って変わる実行時と見た目を直した。

| # | 項目 | 扱い |
| --- | --- | --- |
| 1 | `theme` を渡す | した。`RagSystemChat.tsx` が `@sskrc/ui-kit/theme` の `useTheme().theme` を `<AIChat theme>` に渡す (呼び手の `theme` より先に。チャットは 2 つの置き場とも必ずアプリのテーマで描く)。 |
| 2 | `--chat-*` の 48 | した。`src/styles/chatTheme.css` (`src/index.css` から `@import`)。48 の全部が、同じ役目のアプリのトークン (`--text-primary` など。名前は `--chat-` を外しただけで全部そろった) への `var()`。書き場所は `:root, [data-theme]` (テーマを固定した枝の下でも解き直すため)。ダイアログの層へはチャットが根の値を写すので書かない。`ui-kit` の `tokens.css` がまだ `vendor/ui-kit` にあるので、置き場は `src/styles/` (U4c で `tokens.css` が同じ所に来る)。番人 `chatTheme.test.ts`: 書いた名前 = チャットの `CHAT_COLORS` (48)・各行は同じ役目のトークン・そのトークンが暗と明で定義されている。 |
| 3 | `plantUmlServer` | した。`useRagChatHost` が `PlantUmlServerContext` (ConfigProvider が管理者の設定から出す、今の出どころそのまま) を `host.plantUmlServer` に渡す。型は同じ形 (`loading`・`ready`+`url`・`unavailable`)。 |
| 4 | ホストの Escape の約束 | した。window の capture で Escape・Ctrl+L を握るのは、`appShortcuts.ts` の `preview.close`・`preview.toggleAiChat` (どちらも `phase: 'capture'`) の 2 つで、持ち主は `FullPreviewOverlay.tsx` の handler。`RagSystemChat/chatKeys.ts` の `isChatKey(event)` (`event.target.closest('[data-ai-chat-layer], [data-chat-keys]')`) が真なら `false` を返して見送る (ディスパッチャは「見送り」で次へ進み、イベントに触らない)。プレビューは `useModalLayer(…, { keyboard: false })` で `modal` の範囲を持たないので、ほかに握る所は無い (ui-kit の `useModalLayer` の `onEscape` を使う RAG-System のダイアログは、チャットのダイアログの上には出ない)。`ShortcutProvider`・`ThemeProvider` にチャットは頼らない。 |
| 5 | 自動の JSX のランタイム | 確かめた。`vite.config.ts` は `@vitejs/plugin-react` が esbuild の `jsx: 'automatic'` を node_modules の `.tsx` にも当て (tsconfig は `react-jsx`)、実際に `createServer().transformRequest` で `React` を import しないチャットのファイル (`MessageFailed.tsx`) が `jsx-dev-runtime` で変換されることを見た。`vitest.config.ts` は元から `esbuild.jsx: 'automatic'`。`devPrebundle.test.ts` に 4 つの設定を見る 1 件を足した。 |
| 6 | `optimizeDeps` | した。`include` に `@sskrc/chat-ui > <package>` を 14 行 (`dompurify`・`highlight.js`・`katex`・`plantuml-encoder`・`react-markdown`・`rehype-katex`・`rehype-raw`・`rehype-sanitize`・`remark-cjk-friendly`・`remark-cjk-friendly-gfm-strikethrough`・`remark-directive`・`remark-emoji`・`remark-gfm`・`remark-math`)。`exclude` の `@sskrc/chat-ui` は今のまま。`@sskrc/ui-kit > …` の 12 行も残した (RAG-System はまだ ui-kit を使う)。`devPrebundle.test.ts` (chat-ui の依存でアプリに無いものが `include` にあること) は通る。dev サーバーの prebundle そのものは動かしていない (下)。 |
| 7 | Mermaid の frame | 変えない (U4c の仕事)。`mermaidFramePlugin` は `vendor/ui-kit` の frame を読むまま。取り決め (`mermaid-frame:*`) は ui-kit 0.3.0 と chat-ui 0.2.0 でコメントを除いて同じ (ai-chat の記録の確認)。`public/mermaid-frame.html` と `/libs/mermaid-frame/mermaid-frame.js` はビルドに出る。 |
| 8 | `HostPart` | 実画面でしか見られないので、見ていない (下)。コードは変えていない。 |
| 9 | `button:hover` の除外 | した。`src/index.css` の `:where()` の列から `.chat-*` の 9 つを消し、`[data-chat-ui] *, [data-ai-chat-layer] *` を足した。`.ai-tool-progress-track`・`-bar.is-indeterminate`・`@keyframes ai-tool-progress-slide` はチャットだけの規則で、アプリのどこも使わないので消した。`hoverFeedback.test.ts` は `AIChat.skin.css` を読むのをやめ、除外に 2 つの印があることを見る 1 件を足した。 |
| 10 | e2e の class セレクタ | した (走らせてはいない)。`e2e/checks/chat.mjs`・`checks/preview.mjs`・`scenarios/chat.mjs`・`measure-chat-weight.mjs` の `.chat-send-button` (`.is-stop`)・`.chat-session-row` (`.is-active`)・`.chat-model-chip`・`.chat-mode-chip`・`.chat-subagent-toggle`・`.chat-composer-icon`・`.animate-spin` を、CSS Modules の局所名 `[class*="_<名前>_"]` (ビルドの出力は `_sendButton_1b6t5_442` の形で、既存の `[class*=composerBar]` と同じ流儀) に替えた。モデルの選びは `button[class*="_chip_"][aria-haspopup="menu"]` (`_chip_` は 3 つの部品に有る)。模擬の `server.version` は 0.2.0。`useModalLayer` がチャットのスクリム (`data-chat-backdrop`) を例外としない点は、読んだ範囲では ui-kit の `useModalLayer` は `.modal-backdrop`・`[data-modal-backdrop]` だけを例外とし、body の子ではアプリの根と開いている層だけを `inert` にする (チャットの層は別の子で、生きたまま) ので、解体前と同じ。実画面では見ていない。 |
| 11 | `pnpm.overrides` | した (S2c のコミット)。 |
| 12 | `@sskrc/chat-ui/locales` | した。`i18n.ts` の `addResourceBundle` はそのまま。ホストが chat-ui のために用意するものは無い。 |
| 13 | `ai-chat-client` | 取り込まない (S2c の節)。 |

### 番人の直し

チャットはもう `ui-kit` の部品も CSS も読まないので、「ページはアプリ・ui-kit・chat-ui の 3 つ」という前提の試験から chat-ui を外した (チャットの規約は ai-chat のリポジトリが持つ)。

- `sourceRoots.ts`: `sourceRoots`・`relOf` から chat-ui を外した (`chatDir` は、パッケージをアプリが使う形で読む試験のために残す)。これで `style/*` (CSS Modules・寸法・焦点・色・hover・層ほか) が chat-ui の 130 ほどのファイルを読まなくなった。
- `cssLayers.test.ts` の `<ai-chat>` の要素の sheet の 1 件・`aiChatElement.css` の例外、`focusVisible.test.ts` の chat-ui の 2 ファイル、`viewerColors.test.ts` の chat-ui の 2 行 (`MiniAudioPlayer.tsx`・`chatTheme.skin.css`) を消した。
- `unusedExports.test.ts`: chat-ui をプログラムの根から外し、`PACKAGE_DOORS` を空にした。
- `markdownSanitizeSchema.test.tsx`: Markdown を描くのは ui-kit だけ (チャットは自分の `ChatMarkdown`)。chat-ui の 2 ファイルが `<GrowiMarkdownPreview` を呼ぶ件を消した。
- `simulationFrame.test.ts`: カードの sandbox は `ui/SandboxFrame` と `ui/sandboxMessage.ts` の 1 か所 (`SANDBOX_ATTRIBUTE = 'allow-scripts'`) になったので、そこを読む。
- 閾値 3 つ: 共有 `@keyframes` >3 → >2、transition 数 >100 → >80 (どちらも「読めている」の健全性の検査。チャットの分が減った)。`styleConventions.test.ts` に、ui-kit の `.ui-zoom-trigger--block` (旧チャットだけが使っていた) を名簿で許した (ui-kit のソースが戻る U4c で消える)。

## 検証

| 検査 | 結果 |
| --- | --- |
| `cargo check --lib --tests --workspace` (S2c の後。`CARGO_TARGET_DIR=~/rs-u4b-target`) | 通る |
| `cargo metadata --locked` | `ai-contract` 0.4.0・`ai-host-contract` 0.2.0・`ai-router-client` 0.4.0 が 1 つずつ |
| `vendor-packages.py check`・`assets-dist.py ensure` (4 つの manifest) | OK |
| `tsc -b` | 通る |
| `eslint .` | 誤り 0 (警告 103 は前と同じ) |
| `vitest run` (frontend-web 全部) | 269 ファイル中 268 が通る (2 は skip)。直した試験を含めて失敗 0 (最後に足した 1 件と `simulationFrame` は個別に流して通る。`breakpoints.test.ts` の 1 件は負荷の下で 5 秒の上限に当たることがあり、流し直しで通る) |
| `vite build` | 通る (1 分 47 秒)。`index-*.css` に `--chat-*` の 48 と `[data-ai-chat-layer] *` の除外・`RagSystemChat-*.js` にチャットの本体・`RagSystemChat-*.css` (137 KB) にチャットの CSS・`data-ai-chat-layer` と `data-chat-ui` の印が入る |
| `python3 -I -m unittest discover -s scripts/tests` | 263 件通る (skip 26) |
| `check-doc-links.py` | 壊れた参照は 1 件 (`docs/native-stack-distribution.md` → `../native-stack.manifest.json`)。HEAD に前からある (`docs/native-stack-distribution.md` が指す `../native-stack.manifest.json` が無い。この段の変更ではない) |
| `check-code-doc-refs.py` | OK |

## 見られなかったこと

- 実画面 (dev・ブラウザ): チャットのタブとプレビューの Ctrl+L の面板の見た目 (明・暗)・ダイアログ (確認・画像の拡大・楽譜・カメラ) の Escape と焦点・ファイルビューアの上でチャットのダイアログが開くときの `inert`・`HostPart` の中 (`RagFilePreview`・`OperationCardBody` ほか) の見た目・PlantUML の図。親が行う。
- dev サーバーの prebundle (`optimizeDeps.include` の 14 行が、dev でチャットのタブを開けること。`ui-kit > x` と `chat-ui > x` が同じ実体を指す行の重なりが問題を起こさないこと)。
- e2e (`e2e/checks.mjs` 以下) は走らせていない。セレクタの書き換えは、ビルドの出力の命名と chat-ui のソースを読んで書いた。
- モバイル・iOS・Firefox・Safari。
