# チャットの画面を `apps/chat-ui` のパッケージにした (段 F6c、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/done/ai-router-2026-11-01.md) の F6c。前の段は F6b の [ui-kit-package-2026-11-01.md](ui-kit-package-2026-11-01.md)、F6g の [ai-types-package-2026-11-01.md](ai-types-package-2026-11-01.md)、F6h の [ai-types-turn-events-2026-11-01.md](ai-types-turn-events-2026-11-01.md)。出発点の測定は [chat-ui-package-scope-2026-11-01.md](../research/done/chat-ui-package-scope-2026-11-01.md)。

**見た目と振る舞いは変えていない。** 動いたのはファイルの置き場と、それを読む道。例外は、キーボードの表を「アプリが行を足す」形に開いたこと (行の中身と優先度は同じ)。

## 何を変えたか

| 何 | どこ |
| --- | --- |
| `components/AIChat/` を `mv` で `apps/chat-ui/src/` に動かした (平らに置く。写しは無い)。パッケージ名 `@rag-system/chat-ui`。依存は `@rag-system/ui-kit`・`@rag-system/ai-types` (workspace) と `framer-motion`・`lucide-react`。`react`・`react-dom`・`react-i18next`・`i18next` は peer。版は ui-kit と同じ。lockfile は importer の行だけ足した (`pnpm install --frozen-lockfile` が通る) | `apps/chat-ui/`・`pnpm-lock.yaml` |
| 公開の面は `package.json` の `exports` の表だけ (14 行)。frontend-web の `RagSystemChat/`・`i18n.ts`・`UserJobsProvider` は `@rag-system/chat-ui/<名前>` から読む。試験が使う `testing/WithChatHost`・`testing/fakeChatHost` も表の行 | `apps/chat-ui/package.json` |
| チャットしか読まなかった hooks 4 つ (`useTimedNotice`・`useFrameBatchedState`・`useMediaAvailability`・`mediaDevices`) と `isActiveState` (`types/jobState.ts`) をパッケージの中へ。それぞれの試験も一緒 | `apps/chat-ui/src/` |
| **ファイルの記録 `Inode` をチャットの契約から外した。** チャットは `transport.fileRecord` が返す記録を、ホストのファイルビューアへ渡すだけで、名前しか読まない。型を `ChatFileRecord` (`name` だけ) にし、`presentedFileToInode` (サムネイル用の `Inode` の組み立て) は `RagSystemChat/presentedFileInode.ts`、ビューアの包み (`ChatFileRecord` を `Inode` に戻す) は `RagSystemChat/RagFilePreview.tsx` に置いた | `chatTransport.ts`・`chatHost.ts`・`chatMessages.ts`・`useChatFilePreview.ts`・`RagSystemChat/` |
| 訳。`chat.*` と `media.blocked.*` (チャットが引く) はチャットの束 (`locales/{ja,en}.json` と `resources`)。チャットが引く `common.save`・`preview.mute`・`preview.unmute`・`preview.audio.seekPosition`・`preview.abcScore.{loading,loadFailed}`・`jobs.cancelled` はアプリのほかの画面も引くので ui-kit の束へ (文は 1 か所)。`pathPicker.submit` はチャットしか引かないので `chat.question.pickSubmit` に。アプリは `i18n.ts` で、ui-kit の束と同じに `addResourceBundle` で足す。frontend-web の `translation.json` からは動かした分を消した | `apps/chat-ui/src/locales/`・`apps/ui-kit/src/locales/`・`apps/frontend-web/src/i18n.ts` |
| ライブラリのビルド。`pnpm build` = `vite build` (ライブラリの形、`exports` の 1 行 1 入口、依存は外に出す)。**アプリは ui-kit と同じく `exports` 越しにソースを読む**ので、出力 `dist/` をアプリは使わない。足した理由は、パッケージ**だけ**を自分の `node_modules` で組み、宣言していない依存や、アプリのソースを読む import を、アプリのビルドが偶然見つける形でなく、ここで落とすため。CSS Modules・`AIChat.skin.css`・`chatTheme.skin.css`・`--chat-*` の変数は、`dist/chat-ui.css` に出る。RAG-System の本番の束には、frontend-web の `vite build` が同じファイルを束ねて入る (確かめは下) | `vite.config.ts` |
| 設定。`tsconfig.json`・`eslint.config.js`・`vitest.config.ts` は ui-kit に合わせた。ESLint は `any` を error、`axios`・`fetch`・キーボード・履歴・クリップボードの規則、`/api/` のパスの直書きの禁止 (試験とフェイクは除く) | `apps/chat-ui/` |

## 番人 (`src/` を走査するもの)

- `apps/frontend-web/src/__tests__/sourceRoots.ts` の根を 3 つ (ui-kit・chat-ui・アプリ) にした。`cssModules`・`cssModuleClasses`・`cssLayers`・`focusVisible`・`hoverFeedback`・`viewerColors`・`controlNames`・`clickables`・`modalDialogs`・`styleConventions`・`dimensionScale`・`motionAndElevation`・`tokens`・`breakpoints`・`important`・`jsxTextComments`・`unusedExports`・`translationKeys`・`markdownSanitizeSchema` は chat-ui も歩く。例外の表の名前は `components/AIChat/X` から `chat-ui/X` に。`translationKeys` は ui-kit とチャットの束を足した目録と突き合わせる。
- **意図的な違反で落ちることを確かめた**: chat-ui の `src/` に、数値のインラインのスタイル・生の色・`<style>`・キーの無いクリック・名前の無いアイコンのボタン・層を持たない `aria-modal`・段階外の寸法と時間・`outline: none`・モジュールの `:hover`・定義の無い `styles.x`・使わないクラス・どこからも使わない export・無い訳のキー・`fetch`・アプリのソースの相対 import を書いた部品を置くと、`cssModules` の 3・`cssModuleClasses`・`cssLayers`・`controlNames`・`clickables`・`modalDialogs`・`focusVisible` の 2・`motionAndElevation`・`viewerColors`・`dimensionScale` の 2・`unusedExports`・`translationKeys`・パッケージの `packageBoundary` の 3 と `locales`、ESLint の `fetch` が落ちた。戻した (`styleConventions` は前から落ちる 3 件に隠れて見えなかった)。
- `chatHostBoundary`・`chatClosure` (frontend-web の 2 試験と `chatSourceGraph.ts`) は、**パッケージの `packageBoundary.test.ts`** に置き換えた。1) `package.json`: リポジトリのパッケージは ui-kit と ai-types だけ、要求を作るパッケージ (`axios`) とアプリ (`web_ui`) は無い。2) 全ファイル (試験を含む) の import は、`src/` の中の相対パスか、宣言した依存か (リポジトリのパッケージは `exports` の表にある入口だけ)。`src/` の外へ出る相対 import (= アプリのソースを読む)・宣言の無いパッケージ・Node の組み込みを出荷するファイルで読むことを落とす。3) 要求 (`fetch`・`XMLHttpRequest`・`EventSource`・`WebSocket`・`sendBeacon`) を作らない。4) 閉包 (ui-kit・ai-types の `exports` をたどる。型だけの import・`import()` を含む) が `chat-ui`・`ui-kit`・`ai-types` の `src/` の外のファイルに届かず、要求も `axios` も無い。「見える」ことの再現 (アプリの `lib/api` への 2 段先・型だけの import・再 export・`import()`・名前が似ただけの場所) 付き。
- アプリ側には `chatMount.test.ts`: チャットは `RagSystemChat/` だけが `AIChat` を読む (素の `AIChat` はホストが無い)。パッケージの `src/` を相対パスで読むファイルが無い。
- `apps/chat-ui/src/exports.test.ts` (ui-kit のものと同じ。`import()` も数える): 表の行が実在して試験でないこと、`src/` のどのファイルも表の行から届くこと。`locales.test.ts`: チャットが引くキーが、チャットの束と ui-kit の束だけで両言語に揃うこと、ui-kit の束と重ならないこと。
- `AIChat/` の試験 33 件は chat-ui の vitest で走る (全体で 39 ファイル 284 件)。Rust のファイルを読む 2 件 (`cardPreview`・`simulationFrame`) のうち、`simulationFrame` は中身が「アプリの配るページ (`public/simulation-*`) と `deploy/` の方針」なので、アプリ側 (frontend-web の `simulationFrame.test.ts`) に置いた。パッケージには、ツールの上限との一致 (`simulationHtml.test.ts`) だけ残る。`backendSource.ts` は frontend-web・chat-ui・管理画面の 3 か所にある (試験の道具で、それぞれが 1 つの置き場から読む)。

## キーボードの表 (`shortcuts/registry.ts`)

F6b の担当の指摘どおり、表の行 (explorer・preview・player) はアプリの行だった。

- ui-kit の表は、スコープ `app` (0)・`modal` (40)、グループ `global`、行 `app.shortcutHelp` (`?`)・`modal.close` (Escape) だけにした。`registerShortcuts({ scopes, groups, definitions, notes })` で足す。足す口は検査する: 重複 (スコープ・グループ・id)・`app` と `modal` の間に無い優先度・ほかのスコープと同じ優先度・登録の無いスコープやグループの行は誤り。**足すのは丸ごとか全く足さないか** (途中で落ちても半端に残らない)。登録の無いスコープを `useShortcutScope` に渡すと、描くときに誤りになる (綴りの間違いが「キーが効かない」にならない)。ショートカット一覧の末尾の文 (テキストエディタの注) も `notes` で足す。
- frontend-web の `shortcuts/appShortcuts.ts` が explorer (10)・preview (20)・player (30)、その 5 グループ、行を足す。**行の中身は 1 字も変えていない** (kit の表から切り出した)。順番は kit の行、アプリの行の順で、一覧に出る順と、スコープ内で探す順は前と同じ。`main.tsx` が最初に読み、vitest は `setupFiles` で読む。
- 行の訳 (`shortcuts.keys.*`・`shortcuts.groups.*`・`shortcuts.editorNote`) はアプリの `translation.json` へ。kit に残るのは `title`・`subtitle`・`groups.global`・`keys.shortcutHelp`・`keys.modalClose`。
- 試験: kit の `dispatch.test.ts` は、解決の規則だけを、小さな試験用の表 (`__tests__/testRows.ts`) の上で見る。アプリの行に依る 2 つ (エディタ内の Ctrl+L と Ctrl+S) と「同じ打鍵を 2 つのスコープが主張しない」は、frontend-web の `shortcutTable.test.ts` が本物の表で見る (player が preview より先・ダイアログが全部の上・各グループに行がある・全行の訳が両言語にある)。`registry.test.ts` が足す口の検査を見る。

## 管理画面

`src/api/contract.test.ts` の `has the kinds of service the screen offers` が落ちていたのは、`ServiceKind` が C1 で `router/src/policy.rs` から `core/src/ai_services.rs` へ動いたため。読む先を直し、Rust のファイルを読む道具 `backendSource` (ファイルが無い・空なら動いた先を名指して落ちる) と `itemBody` (見出しが無ければ名指して落ちる) を `src/api/backendSource.ts` に置いた (F6h の `backendSource.ts` の流儀)。管理画面の `@rag-web` の別名は、行の編集の部品・`types/config`・訳 (`settings`・`setup`) の分だけ C5 まで残る (方針どおり)。

## 配る・組む・走らせる道

- dev のユニットの `ReadWritePaths=` (`setup/container/95-units.sh`) に `apps/chat-ui/node_modules` を足した。番人 `the_tree_is_one_pnpm_workspace_that_the_dev_unit_can_install` (`core/src/setup_script.rs`) は `apps/*` を読むので**コードは変えずに**追随する (足さなければ落ちる)。`prepare_dev_frontend` (`60-builds.sh`) も `apps/*/package.json` を数えるので変更は要らない。
- 本番の組み立てを飛ばす印 (`web_hash`) に chat-ui の `src`・`package.json`・`tsconfig*.json` を足した。`--filter 'web_ui...'` は依存の chat-ui も入れる。
- CI の `frontend` の job に chat-ui の `lint`・`typecheck`・`test`・`build` を足した。
- `e2e/build.sh` は `apps/*/package.json` を持つ全部をパッケージとして取り出すので、変更は要らない (前の版も後の版もこれで組めた)。

## 確かめたこと

- chat-ui: `tsc` 0 件・ESLint 0 件・vitest 39 ファイル 284 件・`vite build` が通る (103 モジュール)。
- ui-kit: `tsc` 0 件・ESLint 0 件・vitest 25 ファイル 206 件 (`registry.test.ts` と `dispatch.test.ts` の組み替え)。
- frontend-web: `tsc -p tsconfig.app.json` 0 件・ESLint error 0 (warning 103 は前からの数)。vitest は 224 ファイル 1,837 件のうち `styleConventions` の 2 件だけが落ちる。どちらも**この段の前から**: `PersonDetailView.tsx` の 3 行 (`.ui-secondary-action`・`.ui-primary-action` と `justify-content` の重複) と、C2 のコミット (2bd8928c) の `AiRouterPart.tsx` の `className="glass-button"` (どの CSS にも無いクラス)。範囲外。負荷の下で `cssModules` が 1 回だけ落ちたが、単独で流し直すと通った。
- 管理画面: `tsc` 0 件・ESLint 0 件・vitest 27 件・`vite build` が通る。
- コンテナ (`rag-system-dev`): `pnpm install --frozen-lockfile` (Vite の利用者、ユニットの `ReadWritePaths=` の中) が通る。`tsc -b && vite build` (= `pnpm build`、Vite の利用者で `--outDir` を別に) が通り、出力に `--chat-*` の CSS とチャットのコード (`RagSystemChat-*.js`・`.css`) が入る。dev の Vite ユニットを `ReadWritePaths=` に chat-ui を足して起こし直し、起動した。

## 画面の前後の比較 (e2e)

前は F6c の直前のコミット (84e94967。次の 2 つのコミットは文書だけで、`apps/` の差は空)、後は作業ツリー。どちらも `e2e/build.sh` で組み、別のポート (28910・28911) で配り、本物の Chrome (headless) で場面を撮って、全要素の計算されたスタイルを `compare.mjs` で比べた。

- **暗い 30 場面**: チャットの全場面 23 (`ch-*`、スマホ幅・埋め込み・ドロワーを含む)・ショートカット一覧 2 (`misc-shortcut-help`・`vwb-shortcut-help`)・エクスプローラ 5 (`ex-list`・`ex-context-menu`・`ex-move`・`ex-close-confirm`・`ex-preview-info`)。要素の数はどれも同じで、**25 場面は差 0**、残る 5 場面 (`ch-embedded`・`ch-embedded-drawer`・`ch-question`・`ch-question-mobile`・`ex-move`) は `ui-oscroll-thumb` (オーバーレイのスクロールバーのつまみ) の位置だけ。F1〜F6b でも出ていて、同じ版を 2 回撮っても出る揺れ。
- **台本 `checks.mjs`** (後の版): `chat` 23 件が全部通る。ショートカットを触ったので `explorer` (29 件。キーボードの `shortcuts` を含む) と `preview` (10 件) も全部通る。
- 撮った PNG と `dist/` は消した。明るい面は撮っていない (この段は CSS を変えていない)。


## 残り・決めてほしいこと

- **F6d (カスタム要素)** が足りない所: `SimulationCard` は `/simulation-host.html`・`/simulation-frame.html` (アプリの `public/`) を絶対パスで名指しする。別のアプリがチャットを持つには、そのアプリがこの 2 ページと方針 (`deploy/content-security-policies.env`) を配る必要がある。パッケージは配らない。F6d で、ページの場所をホストから受ける形にするか、パッケージが配る形にするかを決めてほしい。
- `backendSource.ts` が 3 か所 (frontend-web・chat-ui・管理画面)。D2 でリポジトリを分けると、AI-Router 側 (chat-ui・管理画面) が読む Rust のパスは同じリポジトリの `backend-rs/` の外になるので、そのときに試験の読み先をどうするか決める。
- 実機 (dev の画面を人が操作する) は未。`:hover` の実機も未。
