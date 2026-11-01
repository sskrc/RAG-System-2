# 共通の部品のパッケージ `apps/ui-kit/` (段 F6b、2026-11-01) — 途中

方針は [ai-router-2026-11-01.md](../plan/open/ai-router-2026-11-01.md) の F6b。出発点の測定は [chat-ui-package-scope-2026-11-01.md](../research/open/chat-ui-package-scope-2026-11-01.md)、切ったあとの閉包は [chat-closure-cut-2026-11-01.md](chat-closure-cut-2026-11-01.md) (F6a)、workspace は [pnpm-workspace-2026-11-01.md](pnpm-workspace-2026-11-01.md) (F6w)。

この文書は段ごとに積む。**今の状態は「段 1 まで」**。残りは下の「残り」。

## 段 1: 部品を動かし、パッケージにした

### どこまでを ui-kit に入れたか

チャットの閉包 (F6a の測定で `components/AIChat/` の外の 72 ファイル) を 1 つずつ「チャット以外にも読み手がいるか」で分けた。**チャットの持ち物でなく、アプリ全体の共通の部品**のものが ui-kit。判断の基準は出来上がりの質で、動かす量は理由にしていない。

| 場所 | 入れたもの | 理由 |
| --- | --- | --- |
| `components/` | `ConfirmDialog`・`DrawerMenuButton`・`MediaLightbox`・`OverlayScrollbar`・`PlaybackToggleButton`・`ScriptedPreviewFrame`・`SelectMenu`・`ServiceUnavailableNotice`・`StatusPane`・`ZoomableImage`・`readerScroll` | チャット・エクスプローラ・設定・管理画面のどれもが読む。`MediaLightbox`・`ZoomableImage` は Markdown の図と画像が使うので、チャットだけの物ではない |
| `hooks/` | `useEventCallback`・`useModalLayer`・`useIsMobile`・`useIsCompact`・`useStagePanZoom`・`useOwnedAudioContext` | 外の読み手が 38・22・7・1・3・2 |
| `speech/` | `audioPlayer`・`speechError`・`speechSource`・`speechText`・`useSpeech` と、`speechEngine` (新) | チャットの読み上げ・吹き替えと、読み上げボタン・吹き替えの操作 (`useRagSpeech` を通す) が同じ player を使う。通信は持たない (F6a) |
| `shortcuts/` | **全体** (12 ファイル) | `SelectMenu`・`useModalLayer` が `ShortcutModalScope` を読み、そこから `dispatch`・`registry`・`KeyChip` まで付いてくる。最小の部分だけを切ると、キーボードの持ち主が 2 つに割れる (ディスパッチャが 1 つの決まりに反する)。アプリの行 (`registry.ts` の表) も一緒に動く |
| `theme/` | `ThemeContext`・`ThemeProvider`・`breakpoints`・`theme`・`index` | 全体 (5 ファイル)。テーマの名前と保存の鍵は `public/theme-init.js` が合わせる (番人 `themeBootstrap`) |
| `utils/` | `clipboard`・`fileExtensions`・`fileUtils`・`ime`・`previewZoomMath`・`randomId`・`svgSanitize`・`utaformatixFormats` | 外の読み手 33・9・6・6・3・6・3・4。`fileUtils` は拡張子の表を 2 つ読むので、表も一緒 |
| `markdown/` | `components/Markdown/` 全体 (9 ファイル + 試験)・`markdown.css`・`vendor/katex.css`・`mermaidFrame/` 全体 (`protocol`・`frame`・`render`・`entry`) | Markdown の図 (Mermaid) は、枠の中の script と取り決め (`protocol.ts`) の両方がそろって動く。持ち主を割らず、Markdown と一緒に動かした。**枠の page (`public/mermaid-frame.html`) と script を束ねる Vite の plugin は、配る側のアプリのもの** |

**入れなかったもの** (理由つき):

- `types/*.generated.ts`: Rust の試験が `apps/frontend-web/src/types/` の固定のパスに書く (`core/src/arbiter/mod.rs`・`core/src/settings.rs`・`src/api/response_types.rs`・`src/services/user_jobs/mod.rs`・`src/ai_chat/loop_tests/{tool_spec,host_tools}.rs` の 6 か所)。この段はバックエンドに触らない決めなので動かせない。ui-kit は生成された型を 1 つも読まない形にした (下の `speechEngine`)。
- `config/externalServices`: ビューアの 6 つが読む管理者の設定そのもので、共通の部品ではない。Markdown は F6a で表を知らない形になっている (`PlantUmlServerContext`)。
- `useMediaAvailability`・`mediaDevices`・`useFrameBatchedState`・`useTimedNotice`: チャットしか読まない。F6c で `AIChat/` と一緒に動く。
- `components/common/` のうち閉包に無いもの (`ErrorBoundary`・`NestedModalShell`・`PathPickerModal`・`SpeakButton`・`ExternalServiceUnavailable`): 管理画面にもチャットにも要らない。要る人が出たとき動かす (使い手のいない部品を先に集めない)。

### 生成された型を読まないための決めごと (`speech/speechEngine.ts`)

`useSpeech`・`SpeechSource` は、エンジンが自分を説明する答え (`SpeechEngine`・`Voice`・`EngineAbout`・`Credit`) の型を、生成された `api.generated.ts` から読んでいた。ui-kit が自分で同じ形の型を持つ (取り決めの側)。RAG-System の `fetchSpeechEngine` が返す生成された型は、`ragSpeech.ts` で `SpeechSource` に渡すときに構造が合うかを型検査が見る。

### 依存の向きと公開の面

- `@rag-system/ui-kit` は `package.json` の `exports` に書いたモジュールだけを公開する (`@rag-system/ui-kit/components/SelectMenu` のような形)。表に無いファイルは import できない (内側の `growiRemarkPlugins` や `dispatch` を外が読まない)。
- ui-kit は `lib/api`・`services/`・ルーター・アプリの文脈・`FileExplorer` を 1 つも読まない。`fetch`・`axios` も ESLint (`no-restricted-imports`/`no-restricted-globals`) が止める。
- npm の依存は frontend-web と同じ版 (lockfile の importer `apps/ui-kit` は、frontend-web の importer から版をそのまま写した。pnpm に解き直させると react が 19.3.1 に上がり、画面に React が 2 つ入るため)。frontend-web の `package.json` からは、動かしたあと読まれなくなった 12 件 (`highlight.js`・`plantuml-encoder`・`react-markdown`・`rehype-*`・`remark-*`) を外した。版は変わらない。
- ESLint の規則のうち、ui-kit の持ち物に関わる 3 つ (キーボードのリスナー・`navigator.clipboard`・履歴の selector) は `apps/ui-kit/eslint-rules.js` に置き、frontend-web の設定がそこから読む (文を 1 か所に)。

### 番人と試験

- `src/` を走査する番人は ui-kit の `src/` も歩く (`apps/frontend-web/src/__tests__/sourceRoots.ts` が根を 2 つ持つ。ui-kit のファイルは `ui-kit/…` の名前で例外の表に載る)。`cssModules`・`cssModuleClasses` (チャットのフォルダだけを読むので変更なし)・`cssLayers`・`focusVisible`・`hoverFeedback`・`viewerColors`・`controlNames`・`clickables`・`modalDialogs`・`styleConventions`・`dimensionScale`・`motionAndElevation`・`tokens`・`breakpoints`・`important`・`jsxTextComments`・`unusedExports` (ui-kit のファイルと、ui-kit 自身の試験を読み手として数える)。
- 番人 (CSS の決まりを見るもの) は `src/theme/__tests__/` から `src/__tests__/style/` へ移した (`theme/` が ui-kit に動いたため。試験の中身は同じ)。
- ui-kit に動いた試験 (185 件ほか): `useModalLayer`・`useStagePanZoom`・`useOwnedAudioContext`・`pickVoice`・`speech`・`shortcuts` の 2 つ・`theme`・`utils` の 6 つ・Markdown の 8 つ・`mermaidFrame`。アプリの側を読む 4 件 (`markdownClasses`・`markdownSanitizeSchema`・`mermaidRenderIsolation` と、枠の page の `mermaidFrame` の一部) は `src/__tests__/markdown/` に残した (ui-kit の試験がアプリを読まないため)。

### 付随して直したもの

- dev のユニットの `ReadWritePaths=` (`setup/container/95-units.sh`) に `apps/ui-kit/node_modules` を足した。番人 `the_tree_is_one_pnpm_workspace_that_the_dev_unit_can_install` は `apps/*` を読むので、コードは変えずに新しいパッケージに追随する (足さないと落ちる)。`prepare_dev_frontend` も `apps/*/package.json` を数えるので、変更は要らなかった。
- **本番の `pnpm build` の `tsc -b` の型エラー** (F6w の担当の報告): 本当だった。`vite.config.ts` が `vite.proxy.ts` の `buildProxy` の戻り値を `server.proxy` に渡すところで、`configure` の引数の型 (手書きの `ProxyServer`) が Vite 7.3 の `ProxyServer` と合わなかった。型を Vite のもの (`ProxyOptions`・`HttpProxy.ProxyServer`) に替えた (`router` は Vite の型に無いので足した)。コンテナで `tsc -b` が 0 件、`pnpm build` (= `tsc -b && vite build`、`build_frontend` が叩く手順) が通る。

## 確かめたこと (段 1)

- ui-kit・frontend-web・管理画面の `tsc` 0 件。ESLint は ui-kit・管理画面が 0 件、frontend-web は error 0 (warning 103 は前からの数)。
- vitest: ui-kit 22 ファイル 197 件通る。frontend-web 全件 2,087 件のうち落ちるのは 3 か所だけで、どれも前から (`styleConventions` の `PersonDetailView` 3 か所・B5 の移動中の `AIChat` の試験 2 つ `cardPreview`・`simulationFrame` が `mcp.rs`・`simulation.rs` を読めない)。管理画面 27 件通る。
- コンテナ (`rag-system-dev`) で `pnpm install --frozen-lockfile` (Vite の利用者として) が通り、`pnpm build` が通る (`dist/` に `libs/mermaid-frame/mermaid-frame.js`・Markdown の CSS・katex の CSS が入る)。管理画面の `pnpm build` も通る。

## 残り

- 尺度の変数・基本の CSS・訳の束・管理画面の `@rag-web` の廃止・e2e の前後の差は、次の段。
