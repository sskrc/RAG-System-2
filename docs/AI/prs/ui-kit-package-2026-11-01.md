# 共通の部品のパッケージ `apps/ui-kit/` (段 F6b、2026-11-01) — 途中

方針は [ai-router-2026-11-01.md](../plan/open/ai-router-2026-11-01.md) の F6b。出発点の測定は [chat-ui-package-scope-2026-11-01.md](../research/open/chat-ui-package-scope-2026-11-01.md)、切ったあとの閉包は [chat-closure-cut-2026-11-01.md](chat-closure-cut-2026-11-01.md) (F6a)、workspace は [pnpm-workspace-2026-11-01.md](pnpm-workspace-2026-11-01.md) (F6w)、管理画面は [ai-router-admin-2026-11-01.md](ai-router-admin-2026-11-01.md) (F7)。

**状態は「途中」。** ui-kit は出来て、frontend-web と管理画面が読んでいる。残るのは管理画面が frontend-web のソースを読む形の一部だけで、その理由と決めてほしいことは「残り」に書いた。

**見た目と振る舞いは変えていない。** 画面の前後の比較 (下) で確かめた。変わったのはファイルの置き場と、それを読む道。

## どこまでを ui-kit に入れたか

チャットの閉包 (F6a の測定で `components/AIChat/` の外の 72 ファイル) を 1 つずつ「チャット以外にも読み手がいるか」で分けた。**チャットの持ち物でなく、アプリ全体の共通の部品**のものが ui-kit。判断の基準は出来上がりの質で、動かす量は理由にしていない。

| 場所 (`apps/ui-kit/src/`) | 入れたもの | 理由 |
| --- | --- | --- |
| `components/` | `ConfirmDialog`・`DrawerMenuButton`・`MediaLightbox`・`OverlayScrollbar`・`PlaybackToggleButton`・`ScriptedPreviewFrame`・`SelectMenu`・`ServiceUnavailableNotice`・`StatusPane`・`ZoomableImage`・`readerScroll` | チャット・エクスプローラ・設定・管理画面のどれもが読む。`MediaLightbox`・`ZoomableImage` は Markdown の図と画像が使うので、チャットだけの物ではない |
| `hooks/` | `useEventCallback`・`useModalLayer`・`useIsMobile`・`useIsCompact`・`useStagePanZoom`・`useOwnedAudioContext` | 外の読み手が 38・22・7・1・3・2 |
| `speech/` | `audioPlayer`・`speechError`・`speechSource`・`speechText`・`useSpeech` と、新しい `speechEngine` | チャットの読み上げ・吹き替えと、読み上げボタン・吹き替えの操作 (`useRagSpeech` を通す) が同じ player を使う。通信は持たない (F6a) |
| `shortcuts/` | **全体** (12 ファイル) | `SelectMenu`・`useModalLayer` が `ShortcutModalScope` を読み、そこから `dispatch`・`registry`・`KeyChip` まで付いてくる。最小の部分だけ切ると、キーボードの持ち主が 2 つに割れる (ディスパッチャは 1 つの決まりに反する) |
| `theme/` | `ThemeContext`・`ThemeProvider`・`breakpoints`・`theme`・`index` | 全体。テーマの名前と保存の鍵は `public/theme-init.js` が合わせる (番人 `themeBootstrap`) |
| `utils/` | `clipboard`・`fileExtensions`・`fileUtils`・`ime`・`previewZoomMath`・`randomId`・`svgSanitize`・`utaformatixFormats` | 外の読み手 9・11・39・6・3・6・3・4。`fileUtils` は拡張子の表 2 つを読むので、表も一緒 |
| `markdown/` | `components/Markdown/` 全体 (9 ファイル + 試験)・`markdown.css`・`mermaidFrame/` 全体 (`protocol`・`frame`・`render`・`entry`)・`plantuml-encoder.d.ts` | Markdown の図 (Mermaid) は、枠の中の script と取り決め (`protocol.ts`) の両方がそろって動く。持ち主を割らず、Markdown と一緒に動かした。**枠の page (`public/mermaid-frame.html`) と、script を束ねる Vite の plugin (`vite.config.ts` の `mermaidFramePlugin`) は、配る側のアプリのもの** (plugin は kit の `markdown/mermaidFrame/entry.ts` を束ねる) |
| `vendor/` | `katex.css` | Markdown とエクスプローラの LaTeX ビューアが読む |
| `styles/` | `tokens.css`・`base.css`・`shell.css`・`index.css`・`global.css` | 下の「見た目」 |
| `locales/` | `ja.json`・`en.json`・`index.ts` (`resources`) | 下の「訳」 |

**入れなかったもの** (理由つき):

- `types/*.generated.ts`: Rust の試験が `apps/frontend-web/src/types/` の固定のパスに書く (`core/src/arbiter/mod.rs`・`core/src/settings.rs`・`src/api/response_types.rs`・`src/services/user_jobs/mod.rs`・`src/ai_chat/loop_tests/{tool_spec,host_tools}.rs` の 6 か所)。この段はバックエンドに触らない決めなので動かせない。ui-kit は生成された型を 1 つも読まない形にした (`speech/speechEngine.ts`)。
- `config/externalServices`: ビューアの 6 つが読む管理者の設定そのもので、共通の部品ではない。Markdown は F6a で表を知らない形になっている (`PlantUmlServerContext`)。
- `useMediaAvailability`・`mediaDevices`・`useFrameBatchedState`・`useTimedNotice`: チャットしか読まない。F6c で `AIChat/` と一緒に動く。
- `components/common/` のうち閉包に無いもの (`ErrorBoundary`・`NestedModalShell`・`PathPickerModal`・`SpeakButton`・`ExternalServiceUnavailable`): 管理画面にもチャットにも要らない。要る人が出たとき動かす (使い手のいない部品を先に集めない)。
- `public/theme-init.js`: 2 つのアプリが 1 字違わない写しを持ち、管理画面の試験が一致を見張っている (F7)。1 つにするには、各アプリの `public/` へ配る道 (plugin) が要るので、この段ではしていない。

## 見た目 (`styles/`)

- **`tokens.css`**: `index.css` の「Design tokens」(尺度 `--space-*`・`--text-*`・`--radius-*`・`--weight-*`・`--z-*`・`--shadow-*`・動き・両テーマの色・`--app-viewport-*`) を、1 字も変えずに切り出した (616 行)。アプリは同じ名前を、自分の CSS で上書きできる (kit の後に読むため)。
- **`base.css`**: 部品と Markdown と (これからの) チャットが書かれている共有の語彙。`*` の初期化・`body` の字体と色・フォーカスの輪・`.ui-*`・`.modal-*`・`.glass`・`.glass-input`・`.status-pane*`・`.switch`/`.slider`・`.media-lightbox*`・`.markdown-content*`・`.vw-stage--gesture`/`.vw-stage-content`・`.animate-*`・汎用の小さな class (`.flex` ほか)。`index.css` から postcss で、**セレクタの class が全部この語彙の族のもの**の規則だけを (コメントごと、元の順で) 取り出した (約 2,000 行)。アプリの class が混ざる規則 (`.app-main .ui-drawer-button` など) と、ホバーの代わりの規則 (`button:not(:where(…)):hover`。アプリの class の名簿を持つ) はアプリに残した。
- **`shell.css`**: 固定の全画面の殻 (`html`・`body` の高さと溢れ・`#root`)。2 つのアプリが同じ殻を使う。
- **`markdown.css`**: `markdown/` へ (中身は同じ)。
- **`index.css`**: kit の入口。`markdown.css`・`tokens.css`・`base.css` の順 (元の順と同じ)。frontend-web の `index.css` が `widgets.css`・`viewers.css` のあとにこれと `shell.css` を読むので、**重なりの順は、取り出した規則が「アプリの残りの規則より前に来る」ことだけが違う**。この入れ替えで勝ち負けが変わる組 (詳細度が同じで、同じ要素に当たり、同じ性質を書く、取り出した規則が元は後ろ) を、元の `index.css` を postcss で読んで調べた。候補は 8 組で、実際に同じ要素に付くものは無かった (`.ui-selectable-row--card.is-selected` と `.file-grid-card.is-selected` は別の要素)。画面の比較でも確かめた (下)。
- **`global.css`**: アプリが自分の CSS を持たないときの入口 (`@layer global` に `index.css` と `shell.css` を読む)。管理画面が使う。
- 管理画面が読んでいた frontend-web の `index.css` 全体 (5,000 行) は、もう読まない。kit の部品が頼っていた、`index.css`・`viewers.css` の規則 (`.media-lightbox*`・`.markdown-content*`・`.switch`/`.slider`・`.vw-stage-content`/`--gesture`) は、使い手が kit の部品なので kit に動かした。

## 訳 (`locales/`)

kit の部品が引くキーは、`t('…')` と `registry.ts` の `titleKey`/`labelKey` で数えると、`shortcuts.*` 全体・`common.{close,openMenu,delete,cancel}`・`preview.markdown.*` と `preview.{zoomIn,zoomOut,fitToScreen,openInNewTab,play,pause,loadingPreview}`・`externalServices.{unavailableTitle,disabledBody,unconfiguredBody,services.plantuml}`。frontend-web の `translation.json` から、キーの道を変えずに kit の `ja.json`・`en.json` へ動かした (文は 1 か所)。`chat.copyCode` は Markdown のコードのコピーのボタンだけが引いていたので、`preview.markdown.copyCode` にして kit に置いた。

`resources` (`{ en, ja }`、`translation` の名前空間の中身) を export する。kit は i18next を始めない。アプリが `i18n.addResourceBundle(言語, 'translation', resources[言語], true, false)` で足す (`overwrite: false` なので、アプリが同じキーを持てば、アプリの文が勝つ)。frontend-web の `i18n.ts` と管理画面の `i18n.ts` がそうしている。

試験: kit の `locales.test.ts` が、kit の部品が引くキーが kit の束だけで両言語に揃うことと、両言語のキーが同じことを見る。frontend-web の `translationKeys.test.ts` は、kit の `src/` も歩き、アプリの訳に kit の束を足したものと突き合わせる。

## 生成された型を読まないための決めごと (`speech/speechEngine.ts`)

`useSpeech`・`SpeechSource` は、エンジンが自分を説明する答え (`SpeechEngine`・`Voice`・`EngineAbout`・`Credit`) の型を、生成された `api.generated.ts` から読んでいた。ui-kit が同じ形の型を自分で持つ (取り決めの側)。RAG-System の `fetchSpeechEngine` が返す生成された型は、`ragSpeech.ts` が `SpeechSource` に渡すときに、構造が合うかを型検査が見る。

## 依存の向きと公開の面

- `@rag-system/ui-kit` は `package.json` の `exports` に書いたモジュールだけを公開する (`@rag-system/ui-kit/components/SelectMenu` のような形)。表に無いファイルは import できない (内側の `growiRemarkPlugins` や `dispatch` を外が読まない)。試験 `exports.test.ts` が、表の行がどれも実在し試験でないこと、`src/` のどの `.ts`/`.tsx` も表の行から (import で) 届くことを見る。
- ui-kit は `lib/api`・`services/`・ルーター・アプリの文脈・`FileExplorer`・生成された型を 1 つも読まない。`fetch`・`axios` は ESLint (`no-restricted-imports`/`no-restricted-globals`) が止める。frontend-web の `chatClosure` は、チャットが読む kit のファイルも `exports` の表を通して歩く (kit の中に `fetch` を足すと、チャットからの道つきで落ちる)。
- npm の依存は frontend-web と同じ版。lockfile の importer `apps/ui-kit` は、frontend-web の importer から版をそのまま写した (pnpm に解き直させると react が 19.3.1 に上がり、画面に React が 2 つ入るため)。`pnpm install --lockfile-only` は差 0。frontend-web の `package.json` からは、動かしたあと読まれなくなった 12 件 (`highlight.js`・`plantuml-encoder`・`react-markdown`・`rehype-*`・`remark-*`) を外した (版は変わらない)。
- ESLint の規則のうち、ui-kit の持ち物に関わる 3 つ (キーボードのリスナー・`navigator.clipboard`・履歴の selector) は `apps/ui-kit/eslint-rules.js` に置き、frontend-web の設定がそこから読む (文を 1 か所に)。
- ui-kit の設定: `tsconfig.json`・`eslint.config.js` (管理画面と同じく `any` は error で始める)・`vitest.config.ts`。CI の `frontend` の job に、ui-kit の `lint`・`typecheck`・`test` を足した。

## 番人と試験

- `src/` を走査する番人は、ui-kit の `src/` も歩く (`apps/frontend-web/src/__tests__/sourceRoots.ts` が根を 2 つ持つ。kit の根が先、ui-kit のファイルは `ui-kit/…` の名前で例外の表に載る。`pageCss()` は kit の `tokens.css`・`base.css` とアプリの `index.css` をページが重ねる順につなぐ)。`cssModules`・`cssModuleClasses` (kit 全体を足した)・`cssLayers`・`focusVisible`・`hoverFeedback`・`viewerColors`・`controlNames`・`clickables`・`modalDialogs`・`styleConventions`・`dimensionScale`・`motionAndElevation`・`tokens`・`breakpoints`・`contrast`・`important` (kit の 5 つの sheet も)・`jsxTextComments`・`unusedExports` (kit の全ファイルと kit 自身の試験を読み手に数える)・`translationKeys`・`viewerPalette`・`chatClosure`。
- CSS の決まりを見る番人は `src/theme/__tests__/` から `src/__tests__/style/` へ移した (`theme/` が ui-kit に動いたため。試験の中身は同じ)。
- ui-kit に動いた試験: `useModalLayer`・`useStagePanZoom`・`useOwnedAudioContext`・`pickVoice`・`speech`・`shortcuts` の 2 つ・`theme`・`utils` の 6 つ・Markdown の 7 つ・`mermaidFrame`。アプリの側を読む 4 件 (`markdownClasses`・`markdownSanitizeSchema`・`mermaidRenderIsolation` と、枠の page を見る `mermaidFramePage`) は `src/__tests__/markdown/` に置いた (ui-kit の試験がアプリを読まないため)。
- **意図的な違反で落ちることを確かめた**: kit に、インラインの数値のスタイル・`<style>`・キーの無いクリック・名前の無いアイコンのボタン・層を持たない `aria-modal`・生の色・段階外の寸法と時間・`outline: none`・モジュールの `:hover`・定義の無い `styles.x`・使わないクラス・どこからも使わない export を書いた仮の部品を置くと、`cssModules` の 3・`cssModuleClasses`・`cssLayers`・`controlNames`・`clickables`・`modalDialogs`・`jsxTextComments`・`dimensionScale` の 2・`focusVisible` の 2・`motionAndElevation`・`styleConventions`・`viewerColors`・`unusedExports` が落ちる (17 件)。`!important` を理由なしに `base.css` に足すと `important` が、`utils/randomId.ts` に `fetch` を足すと `chatClosure` (チャットからの道つき) と ESLint (kit) が落ちる。どれも戻した。

## 付随して直したもの

- dev のユニットの `ReadWritePaths=` (`setup/container/95-units.sh`) に `apps/ui-kit/node_modules` を足した。番人 `the_tree_is_one_pnpm_workspace_that_the_dev_unit_can_install` は `apps/*` を読むので、コードは変えずに新しいパッケージに追随する (足さないと落ちる)。`prepare_dev_frontend` (`60-builds.sh`) も `apps/*/package.json` を数えて `node_modules` を渡すので、変更は要らなかった (`rag-core` の `setup_script.rs` は触っていない)。
- **本番の `pnpm build` の `tsc -b` の型エラー** (F6w の担当の報告): 本当だった。`vite.config.ts` が `vite.proxy.ts` の `buildProxy` の戻り値を `server.proxy` に渡すところで、`configure` の引数の型 (手書きの `ProxyServer`) が Vite 7.3 の `ProxyServer` と合わなかった。型を Vite のもの (`ProxyOptions`・`HttpProxy.ProxyServer`) に替えた (`router` は Vite の型に無いので足した。実行時の挙動は同じ)。コンテナで `pnpm build` (= `tsc -b && vite build`、`build_frontend` が叩く手順) が通る。
- 文書: `docs/architecture.md` (Mermaid の枠の場所)・`docs/frontend-preview.md`・`docs/ai-router.md`・`apps/frontend-web/README.md` の置き場。`public/theme-init.js` (2 つの写し) のコメントの道。

## 確かめたこと

- ui-kit・frontend-web・管理画面の `tsc` 0 件。ESLint は ui-kit・管理画面が 0 件、frontend-web は error 0 (warning 103 は前からの数)。
- vitest: ui-kit 24 ファイル 202 件。frontend-web 全件は、前から落ちる 3 か所 (`styleConventions` の `PersonDetailView` 3 件・B5 の移動中の `AIChat` の試験 2 つ `cardPreview`・`simulationFrame` が `mcp.rs`・`simulation.rs` を読めない) のほかに通る (画面の比較の裏で流したときに、時間の試験 `breakpoints`・`voxParser` などが 1 回落ち、単独で流して通った)。管理画面 27 件。
- コンテナ (`rag-system-dev`): `pnpm install --frozen-lockfile` (Vite の利用者として) が通る。`pnpm build` が通る (`dist/` に `libs/mermaid-frame/mermaid-frame.js`・Markdown と katex の CSS が入る)。管理画面の `pnpm build` も通る。
- `cargo test -p rag-core --lib setup_script` 32 件 (新しい `apps/ui-kit` を含む)。
- dev の frontend: ユニットに `apps/ui-kit/node_modules` を足して `rag-frontend-dev` を起こし直した。Vite が起動し、`/`・`/src/main.tsx`・`@fs` の kit の CSS が 200 (`apply-config --dev` は流さず、描き出されるユニットと同じ行を手で書いた。ユニットの本文は番人が見る)。本物の Chrome (headless) で dev の画面 (`http://100.89.33.65:28080/`) を開くと、ファイル一覧まで描かれ、コンソールのエラーは 0 で、kit のトークン (`--accent-primary`) と `body` の字体・色が効いている (CSS を動かした後の状態)。画面を人が操作する確認は未。

## 画面の前後の比較 (e2e)

前は F6b の前の HEAD (fea23f1a。`e2e/build.sh` で取り出すとき、frontend-web の `node_modules` に、kit へ動いた 12 件の依存の links を足した)、後は作業ツリー。どちらも `e2e/build.sh` で組んで 127.0.0.1 で配り、本物の Chrome (headless) で場面を撮って、全要素の計算されたスタイルを `compare.mjs` で比べた。

- **暗い: 278 場面 (全 285 のうち、前後とも組めない `excalidraw` と Vensim の 5 場面 (どちらもビルドに資産が無い) を除く)。** 要素の数はどれも同じ。差が出たのは、27 要素で、どれも次の 2 種類:
  - `ui-oscroll-thumb` (オーバーレイのスクロールバー) の位置・透明度 (約 14 場面)。F1〜F6a でも同じ揺れが出ていて、同じ前の版を 2 回撮っても出る (`ch-guide`・`ex-acl-editor`・`ex-conversion`・`ex-mobile-details` で確かめた)。
  - 動きの途中の撮影の差: `ex-conversion` の `modal-sheet` の出現、`ex-ai-index` の開閉の矢印の回転、`ex-preview-face-menu` の面のメニューの位置の 0.02px と人物チップの `transform`、`ex-rename-conflict` の入力の枠と送信ボタンの透明度 (フォーカスと無効の移り変わり)、`ex-share-modal-dir` の期限の選択肢の選択状態と高さ 2px (選択の移り変わり)、`ex-acl-editor` のトグルと入力の枠。同じ前の版を 2 回撮ると、`ex-conversion` と `ex-preview-face-menu` は別の値になった。`ex-acl-editor` のトグルと入力の枠は、最初の前後の比較には出ず、撮り直した前後の比較 (10 場面) にだけ出た (トグルがオンかオフかの違いで、非同期に読む設定の届く時刻による。同じ版の 2 回の間で割れることは確かめていない)。`ex-share-modal-dir`・`ex-rename-conflict` は撮り直しでは差が消えた。
- **明るい: 26 場面** (`explorer`・`markdown`・`code`・`dashboard`・`settings`・`setup`・チャットの 7 つ・`misc` の 3 つ・`ex-*` の 4 つ・ビューアの 4 つ・`photos`・`ph-timeline`)。差は `ui-oscroll-thumb` の 2 場面だけ。
- 台本 `checks.mjs` を後の版の `dist/` で 4 組全部流した: 91 件のうち 90 件が通る (チャットの 23 件を含む。`give-back`・`approvals`・`voice-call`・`open-in-explorer`・`file-saves-into-a-folder` など)。落ちる 1 件は `simulation` の `the app, its storage and its session are out of reach` で、`local-storage` が `blocked` でなく `0` (F6w の記録のとおり前から)。
- 管理画面の台本 (`apps/ai-router-admin/e2e/checks.mjs`、本物の `ai_router` を使い捨てのデータ置き場で起こす) は 16 場面が全部通る。管理画面の CSS は、frontend-web の `index.css` 全体 (111 KB) でなく kit の `styles/` (66 KB) になったが、暗い・明るい・英語・スマホの画像を目で見て (トークンの表・行の編集・「トークンを作る」のダイアログ) 崩れは無かった。前後の計算されたスタイルの比較は、管理画面についてはしていない (frontend-web の場面の道具が管理画面を開けないため)。
- 撮った PNG と `dist/` は消した。


## 残り・決めてほしいこと

- **管理画面はまだ `@rag-web` の別名と `server.fs.allow: ['..']` を持つ** (外すのは下の 3 つが済んでから)。kit に置き換えたもの: `SelectMenu`・`useModalLayer`・`ShortcutProvider`・`ThemeProvider`・`randomUUID`・スタイルシート (`global.css` → kit の `styles/global.css`)・共通の訳。まだ frontend-web のソースを読むもの: (1) `components/Config/AiBackends/` の行の編集の部品 (28 ファイル)・`aiAssignments`・`types/config`、(2) 生成された型 `settings.generated`・`arbiter.generated` (`api.generated` も、(1) の `rowStatus`・`benchmarkText` の型として)、(3) (1) の訳 `settings.aiBackends`・`setup.fields.secretConfigured`。
  - **(2) は [ai-types-package-2026-11-01.md](ai-types-package-2026-11-01.md) (F6g) で済んだ** (生成された型は `apps/ai-types` から読み、管理画面の `@rag-web` から型の分は外れた。(1)・(3) は C5)。以下は F6g の前の記録。
  - **(2) が止めている**: 生成された型は Rust の試験が `apps/frontend-web/src/types/` に書く。部品を kit か別のパッケージへ動かしても、型を読むには frontend-web を読むしかない。決めてほしい: (a) 6 か所の書き先 (上) を新しい置き場に変える (バックエンドの B5 が済んでから、1 行ずつ。型の置き場は、`api.generated` の RAG-System の答えと、AI の型 (`settings`・`arbiter`・`chatTools`・`hostTools`・`userJobs`) を分けるかも含めて)、(b) 旧い道に symlink を残して Rust を触らずに動かす (つなぎ。Rust を直したら symlink を消す)。F6c も `AIChat/` が生成された型 5 つを読むので、同じ決めが要る。
  - (1) の部品は、段 C5 で RAG-System から消える。それまで RAG-System の設定の画面と管理画面が共有するので、動かす先は、管理画面の側 (RAG-System が管理画面を読む形になる) か、kit と別の小さなパッケージ。(2) が決まれば、機械的に動かせる。
- **`shortcuts/registry.ts` の表の行はアプリの行** (`explorerNav`・`preview`・`player` など)。ディスパッチャと一緒に kit に入ったが、他のアプリ (管理画面・チャット) が自分の行を足す口が無い。表を開いて、アプリが行を足す形にするのが本筋。この段はしていない。
- `public/theme-init.js` の 2 つの写しを 1 つにする道 (上)。
- 実機 (dev の画面を人が操作する) は未。
- 管理画面の計算されたスタイルの前後の比較は未 (上)。

## コミット

- 段 1: `refactor(ui-kit): チャットの閉包の共通の部品を apps/ui-kit に動かし、frontend-web と管理画面はそこから読む (段 F6b の 1)` (383d36fe)
- 段 2 以降 (見た目・訳・番人・管理画面・CI・文書): 本文書と同じコミット。
