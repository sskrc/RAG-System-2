# チャットの閉包から `lib/api`・`services/`・`config/` を切る (段 F6a、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/done/ai-router-2026-11-01.md) の F6a。出発点の測定は [chat-ui-package-scope-2026-11-01.md](../research/open/chat-ui-package-scope-2026-11-01.md) の §1。
前の段は [chat-host-2026-11-01.md](chat-host-2026-11-01.md) (F1)・[chat-transport-2026-11-01.md](chat-transport-2026-11-01.md) (F3)・[generic-approval-card-2026-11-01.md](generic-approval-card-2026-11-01.md) (F4)。

**見た目と振る舞いは変えていない。** 変わったのは、チャットが (推移的に) 読むファイルの顔ぶれだけ。

## 何が問題だったか

F3 で `components/AIChat/` が `lib/api` を直接読むことは無くなった。しかしパッケージにするときは、`AIChat/` の import をたどった先のファイル (閉包) が全部付いてくる。閉包には、まだアプリ固有のものが入っていた。`components/AIChat/` の外に 79 ファイル。そのうちアプリのものは次の 5 つの道だった。

| 道 | 入っていたもの |
| --- | --- |
| `useVoiceConversation` → `hooks/useSpeech` → `lib/speech/speechApi`・`audioPlayer` → `lib/api` (`axios`) | RAG-System の音声の道と、通信の client |
| `useJobRows` → `services/UserJobService` | `isActiveState` (1 行の判定) のために、ジョブの通信の関数ごと。`lib/api` と `axios` が閉包に入る |
| `ToolTraceView`・`ChatMessage`・`CardBlocks` → `Markdown/GrowiMarkdownPreview` → `config/` (`useExternalService('plantuml')`) | 管理者の設定「外へ出てよい所」の文脈と表 |
| `utils/fileUtils`・`presentedThumbnails` → `services/utaformatixFormats` | 拡張子の表 (通信は無いが、置き場が `services/`) |
| `hooks/useStagePanZoom`・`common/ZoomableImage`・`MediaLightbox` → `components/FileExplorer/utils/previewZoomMath` | 拡大縮小の計算 (純関数。置き場がエクスプローラ) |

## 変えたもの

### 型・純関数を動かしたもの

| 何 | 前 | 後 |
| --- | --- | --- |
| `isActiveState` (ジョブが進行中か) | `services/UserJobService.ts` | `types/jobState.ts` (`userJobs.generated` の `JobState` の隣)。`UserJobsProvider` と `useJobRows` はここから読む。service は再エクスポートしない |
| `previewZoomMath` (と試験) | `components/FileExplorer/utils/` | `utils/` |
| `utaformatixFormats` (と試験) | `services/` | `utils/` (もともと `utils/fileExtensions` しか読まず、通信は無かった) |
| `SpeechError`・`SpeechFailure` | `lib/speech/speechApi.ts` | `lib/speech/speechError.ts` (通信の無い型だけのファイル)。吹き替えの `dubSession` と試験は新しい所から読む |

### 差し込み口を足したもの

**音声。** `AudioPlayer` は「音を作る関数」を引数で受ける (`new AudioPlayer({ synthesize, open })`)。今までは既定で `synthesizeSpeech` (RAG-System の道) を持っていた。ブラウザで鳴らす `browserOpen` は `audioPlayer.ts` に残す。`SpeechSource` (エンジンを聞く関数と player の組) は `lib/speech/speechSource.ts` に移した。`useSpeech(source)` は `source` を必ず受ける。RAG-System の音声 (`speechPlayer`・`ragSpeech`) は `lib/speech/ragSpeech.ts` に出し、チャットの外の使い手 (`SpeakButton`・`DubControl`) は `useRagSpeech()` (= `useSpeech(ragSpeech)`) を使う。チャットは前と同じく `transport.speech` を渡す (`ragChatTransport` が `ragSpeech` を読む)。

**PlantUML。** Markdown の PlantUML は「どのサーバーへ送ってよいか」を、アプリの設定の文脈ではなく、Markdown 自身の文脈 `PlantUmlServerContext` (`components/Markdown/plantUmlServer.ts`) から聞く。値は 3 つ。

- `loading`: 設定が届く前。何も描かない (前と同じ)。
- `ready`: 送ってよい。`url` がサーバーの住所。
- `unavailable`: 送らない。`disabled` か `unconfigured` の理由つきで、前と同じ「使えません」の表示と図のソースを出す。

**既定は `unavailable`/`unconfigured`。** アプリが何も言わないとき、文書が書いたものをどこへも送らない。ほかのアプリに組み込まれたチャットが、黙って公開の PlantUML サーバーへ文章を送ることは無い。RAG-System は `ConfigProvider` が管理者の設定 (`resolveExternalService(…, 'plantuml')`) から値を作って `PlantUmlServerContext` に置く。そこは `ExternalServicesContext` の内側で、チャットを描く 2 か所 (タブとプレビューの横) も、共有リンクの画面も、その下にある。振る舞いは前と同じ。

「使えません」の表示は `components/common/ServiceUnavailableNotice.tsx` (サービスの名前と理由だけを受ける) に分け、`ExternalServiceUnavailable` (アプリの `ExternalServiceId` から名前を引く) はそれを包むだけにした。マークアップと CSS のクラスは同じ。

### 番人

`src/__tests__/chatClosure.test.ts` (と、構文を読む部分を共有にした `chatSourceGraph.ts`。`chatHostBoundary.test.ts` もそれを使う)。

- `components/AIChat/` の試験でないファイルから、`.ts`/`.tsx` の相対 import (型だけの import・`export … from`・`import()` を含む) をたどった閉包が、`lib/api`・`lib/speech/speechApi`・`lib/speech/ragSpeech`・`services`・`config`・`contexts`・`router`・`components/FileExplorer`・`components/RagSystemChat`・`components/UserContext`・`components/UserProvider` の下に届かないこと。
- 閉包のどのファイルも `fetch`・`XMLHttpRequest`・`EventSource`・`WebSocket`・`sendBeacon` を呼ばず、`axios` を import しないこと。
- 落ちたときは、チャットからそのファイルまでの道 (`lib/api/index.ts <- utils/clipboard.ts <- Markdown/… <- AIChat/ToolTraceView.tsx`) を出す。

取りこぼしの再現: (1) 仮のファイルの集まり (`ReadSource` を差し替えた小さなアプリ) で、2 段先の `lib/api` と `axios`・型だけの import・再エクスポート・`import()` 経由の `services`・`config/index`・共有の部品の中の `fetch` を見つけること、`services-like/` のような名前の前だけが似たものは見逃すことを確かめる (6 件)。(2) 実物でも、閉包の中の `utils/clipboard.ts` に `import … from '../lib/api'` を 1 行足すと、本番の試験が上の形の道つきで落ちることを確かめた (戻した)。

## 切ったあとの閉包

`components/AIChat/` の外の 72 ファイル (前は 79。`lib/api` 6・`lib/speech` の通信の 2・`services` 2・`config` 3・`components/FileExplorer` 1 が消え、`types/jobState.ts` と `lib/speech/{speechError,speechSource}.ts`・`components/common/ServiceUnavailableNotice` が入った。数は CSS を含む)。

| 場所 | 数 | 中身 |
| --- | --- | --- |
| `components/common/` | 13 | `ConfirmDialog`・`DrawerMenuButton`・`MediaLightbox`・`OverlayScrollbar`・`PlaybackToggleButton`・`ScriptedPreviewFrame`・`SelectMenu`・`ServiceUnavailableNotice`・`StatusPane`・`ZoomableImage`・`readerScroll` ほか (`ExternalServiceUnavailable` は閉包から外れた) |
| `components/Markdown/` | 9 | `GrowiMarkdownPreview` と remark・sanitize・mermaid フレームの束・`plantUmlServer` |
| `shortcuts/` | 12 | 前と同じ |
| `hooks/` | 11 | `useSpeech` は通信を読まない形になった。ほかは前と同じ |
| `types/` | 8 | `api.generated`・`arbiter`・`chatTools`・`hostTools`・`settings`・`userJobs` の生成物・`index`・`jobState` |
| `utils/` | 8 | `clipboard`・`fileExtensions`・`fileUtils`・`ime`・`previewZoomMath`・`randomId`・`svgSanitize`・`utaformatixFormats` |
| `theme/` | 5 | `ThemeContext`・`ThemeProvider`・`breakpoints`・`theme`・`index` |
| `lib/speech/` | 4 | `audioPlayer`・`speechError`・`speechSource`・`speechText` (どれも通信を読まない) |
| `mermaidFrame/`・`vendor/` | 1・1 | `protocol.ts`・`katex.css` |

閉包の npm パッケージから `axios` が消えた (残りは `react`・`react-dom`・`react-i18next`・`i18next`・`lucide-react`・`framer-motion`・`dompurify`・`highlight.js`・`katex`・`plantuml-encoder`・`react-markdown` と remark/rehype の束)。

## 判断

- **PlantUML の口は Markdown の文脈にした。** `ChatHost` に足すと、チャット以外の Markdown の使い手 (ipynb・論文) が口を持てない。`ImageSrcPolicyContext` が前から同じ形 (チャットが「どの画像を読んでよいか」を渡す) なので、それに合わせた。
- **設定の表 (`config/externalServices`) は動かしていない。** ビューアの 6 つが読む管理者の設定そのもので、チャットの持ち物ではない。チャットの閉包から出すために、Markdown が表を知らない形にした。
- **`isActiveState` は型の隣へ。** 生成された `JobState` の述語で、通信を持つ `UserJobService` に置く理由が無い。

## 確かめたこと

- `tsc -p tsconfig.app.json --noEmit`: 0 件。ESLint (触ったファイル): error 0 (`UtaformatixModal` の `any` の warning は前から)。
- vitest 全件 (277 ファイル 2,293 件): 1 件だけ落ちる。前から落ちる `styleConventions` の `PersonDetailView` の 3 か所 (範囲外)。途中の 1 回目は `unusedExports` が `speechPlayer` を export したまま落ちたので直した。新規: `chatClosure` 6 件、`imagePolicy` の PlantUML 4 件 (サーバーを渡したとき・渡さないとき・読み込み中)。`speech`・`DubControl`・`dubSession`・`previewZoomMath`・`utaformatixFormats` の試験は import だけ直して通る。
- e2e の画面の前後比較と台本: 下の「画面」。

## 画面

前は着手時の HEAD (7f36fa92)、後は作業ツリーを `e2e/build.sh` で作り、チャットの場面 23 件 (`ch-*`、スマホの幅を含む) と、Markdown・ノートブック・UtaFormatix の場面 `markdown`・`vwb-ipynb`・`ex-utaformatix` を、暗い・明るいで撮って (52 組) `compare.mjs` で比べた。

- 要素の数は 52 組とも同じ。46 組は差 0。差が出たのは `ch-embedded`・`ch-embedded-drawer`・`ch-question-mobile` の 6 組の `ui-oscroll-thumb` (オーバーレイのスクロールバーの位置) だけで、F1・F2・F3 でも同じ場面に同じ揺れが出た (スクロールの余韻の時刻による。同じ前の版を 2 回撮っても出る)。
- 振る舞いの台本 `checks.mjs … chat` は 23 件全部通る (`open-in-explorer`・`presented-thumbnail-arrives`・`simulation-runs-on-request`・`approvals`・`voice-call`・`voice-unavailable`・`file-saves-into-a-folder` など。`give-back` も通った)。
- PlantUML の描き方は画面の場面には無く、試験 (`imagePolicy` の 4 件) で見ている。

## 残したこと

- 閉包に残る `types/settings.generated.ts`・`arbiter.generated.ts` (`api.generated` が読む) と `lib/speech/` の置き場、`components/common/`・`shortcuts/`・`hooks/`・`theme/`・`utils/`・`Markdown/` の ui-kit への振り分けは F6b。
- `mermaidFrame/protocol.ts` はアプリの外の iframe との取り決めで、通信は読まない。F6b で Markdown と一緒に動かす。
- 実機 (dev) では未確認 (画面だけの変更で、サーバーは触っていない)。
- 音声 (`useSpeech`・`AudioPlayer`) は、チャットの読み上げ・吹き替え・読み上げボタンの経路を、試験 (`speech`・`DubControl`・`dubSession`・`pickVoice`) と台本 `voice-call` で見たが、実際に音を鳴らす確認は未。
