# チャットをパッケージにするときの、`components/AIChat/` の外への依存 (段 F6 の着手前の調査、2026-11-01)

> 2026-11-15: この調査から出た修正 (方針 [ai-router-2026-11-01.md](../../plan/done/ai-router-2026-11-01.md) の F6a〜F6h) は全部入ったので、`done/` に移した。

方針は [ai-router-2026-11-01.md](../../plan/done/ai-router-2026-11-01.md) の F6 (設計は §7 の「チャットの部品」)。
F1〜F5・F7 の prs で、`AIChat/` はエクスプローラ・ルーター・文脈・`lib/api` を直接読まなくなった。この文書は、その次に `apps/chat-ui/` へ `mv` するときに何が付いてくるかの測定。**直し方は書かない** (判断は方針の文書に書く)。

## 測った範囲

2026-11-01 の HEAD (d74618c6) の `apps/frontend-web/src/components/AIChat/` (96 ファイル、うち試験 33) から、相対 import をたどった閉包。試験は含まない。

## 1. `AIChat/` が読む、外のファイルの閉包

直接読むのは 35 モジュール、推移的に 79 ファイル (約 390KB) になる。内訳 (ディレクトリごとのファイル数):

| 場所 | 数 | 例 |
| --- | --- | --- |
| `components/common/` | 13 | `SelectMenu`・`OverlayScrollbar`・`ConfirmDialog`・`StatusPane`・`ZoomableImage`・`MediaLightbox`・`DrawerMenuButton`・`ScriptedPreviewFrame`・`PlaybackToggleButton` |
| `components/Markdown/` | 8 | `GrowiMarkdownPreview` と remark・sanitize・mermaid フレームの束 (チャットの 3 か所が使う。ほかに 2 か所の外の読み手) |
| `shortcuts/` | 12 | `SelectMenu` が `shortcuts/` を読み、そこから一式が付いてくる (`ShortcutModalScope`・`dispatch`・`registry`・`KeyChip` など) |
| `hooks/` | 11 | `useEventCallback` (外の読み手 38)・`useModalLayer` (21)・`useIsMobile`・`useSpeech`・`useStagePanZoom` など |
| `lib/api`・`lib/speech` | 6 + 3 | `useSpeech`→`speechApi`→`lib/api` と、`services/UserJobService` の `isActiveState` 経由で、`axios` を使う `lib/api` が閉包に入る (F3 の prs に書いた「`AIChat/` が `services/` を読む形は残っている」の実体) |
| `types/` | 7 | `api.generated`・`chatTools.generated`・`hostTools.generated`・`settings.generated`・`userJobs.generated`・`arbiter.generated` ほか |
| `utils/` | 6 | `fileUtils` (外の読み手 33)・`clipboard`・`ime`・`randomId`・`svgSanitize`・`fileExtensions` |
| `theme/`・`config/`・`services/`・`vendor/`・`mermaidFrame/`・`components/FileExplorer/utils/` | 5・3・2・1・1・1 | `theme/ThemeContext`・`breakpoints`、`config/externalServices`、`services/utaformatixFormats`、`vendor/katex.css`、`FileExplorer/utils/previewZoomMath` (`useStagePanZoom` から) |

外から多く読まれているもの (外の読み手の数): `lib/api/index.ts` 131・`components/common/StatusPane` 63・`types/index` 45・`hooks/useEventCallback` 38・`utils/fileUtils` 33・`hooks/useModalLayer` 21・`types/api.generated` 20・`shortcuts/index` 17・`components/common/SelectMenu` 12・`services/UserJobService` 12。つまり閉包の大半は、チャットの持ち物ではなく、アプリ全体の共通の部品。

閉包が使う npm パッケージ: `react`・`react-dom`・`react-i18next`・`i18next`・`lucide-react`・`framer-motion`・`axios` (`lib/api` 経由)・`dompurify`・`highlight.js`・`katex`・`plantuml-encoder`・`react-markdown`・`rehype-katex`・`rehype-raw`・`rehype-sanitize`・`remark-cjk-friendly`・`remark-cjk-friendly-gfm-strikethrough`・`remark-directive`・`remark-emoji`・`remark-gfm`・`remark-math`。

## 2. 見た目

- `AIChat/` の CSS が読む、`--chat-*` でない全体の変数: `--space-*`・`--text-*` (文字の大きさ)・`--radius-*`・`--weight-*`・`--z-overlay`・`--z-drawer`・`--z-drawer-backdrop`・`--shadow-sm/lg/card`・`--surface-*`・`--panel-strong`・`--warning*`・`--success*`・`--text-primary/secondary/muted/on-accent` など。色は F2 で `--chat-*` にしたが、尺度・影・重なりの層は全体の名前のまま (F2 の prs の判断どおり)。`--chat-*` の既定が指す先も全体の変数。
- 全体の CSS (`@layer global`) は `global.css` が入口で、`AIChat.skin.css`・`chatTheme.skin.css` もそこから読まれる。
- `AIChat/` の 4 つの部品 (`SimulationCard`・`ChatInstructionsDialog`・`CameraCaptureDialog`・`ChatScoreDialog`) が `createPortal`/`document.body` に描く。カスタム要素を shadow DOM に入れると、このダイアログとモジュールの CSS が届かない (light DOM なら届く)。

## 3. 訳

`chat.*` が約 10KB (ja)。`AIChat/` が引く訳のキー 205 個のうち、`chat.*` が 196、残りは `common`・`preview`・`jobs`・`pathPicker` の 9 個。試験 2 件が `locales/{ja,en}/translation.json` を直接読む。

## 4. 番人と試験

- `src/` を走査する番人が十数本ある (`theme/__tests__` と `src/__tests__` の `cssModules`・`cssModuleClasses`・`cssLayers`・`focusVisible`・`hoverFeedback`・`viewerColors`・`dimensionScale`・`motionAndElevation`・`styleConventions`・`controlNames`・`clickables`・`modalDialogs`・`chatHostBoundary` など)。`AIChat/` を `src/` の外へ `mv` すると、パスを足さない限り、チャットの CSS と部品を黙って見なくなる。`hoverFeedback`・`viewerColors`・`focusVisible`・`cssModuleClasses`・`chatHostBoundary` は `components/AIChat` のパスを直に書いている。
- `AIChat/` の試験 33 件は `vitest.config.ts` (`src/**` だけを拾う、node 環境) の下で走っている。移すと、パッケージ側に vitest の設定が要る。
- `components/AIChat` を直に指すのは `RagSystemChat/` の 10 ファイル (試験 2 を含む) と、`Markdown/__tests__` の 2 件。

## 5. pnpm と配布の現状

- pnpm の workspace は無い (リポジトリ直下に `pnpm-workspace.yaml` も `package.json` も無い)。`apps/frontend-web` と `apps/ai-router-admin` が、それぞれ自分の `package.json` と `pnpm-lock.yaml` を持つ。F7 は、frontend-web の lockfile の場所を動かさないために workspace にしなかった ([ai-router-admin-2026-11-01.md](../../prs/ai-router-admin-2026-11-01.md))。
- `apps/frontend-web/node_modules` の持ち主は uid 990 (`rag-frontend-dev`)。依存の変更はコンテナ (`rag-system-dev`、`/opt/rag-system`) の中。ホストの `pnpm` は 9.4.0 で、`packageManager` の 10.30.1 と違う。
- workspace を作ると lockfile はリポジトリ直下に移る。`async-setup.sh` の `setup/`・CI・`scripts/hashed-locks.py`・`pnpm.auditConfig`・`e2e/build.sh` (`git archive` で `apps/frontend-web deploy` だけを取り出して `node_modules` を symlink する) が `apps/frontend-web` の lockfile を前提にしている。
- 管理画面 (F7) は `@rag-web` の別名で `apps/frontend-web/src` を読む。チャットのパッケージが同じ形で frontend-web の共通の部品を読み、frontend-web がチャットのパッケージを読むと、ファイルの上では 2 つのアプリが互いを読む (循環) 形になる。
