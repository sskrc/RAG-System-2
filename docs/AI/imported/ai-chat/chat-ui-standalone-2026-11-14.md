# chat-ui を ui-kit から自立させる: 設計 (U1a、2026-11-14)

> **写し** (2026-11-24、Issue #1): `sskrc/ai-chat` の `docs/AI/plan/done/chat-ui-standalone-2026-11-14.md` (main 1e2797ba)。このリポジトリのコードがこの名前で指すので、元のリポジトリを廃止しても読めるように取り込んだ。中の名前・パス・「このリポジトリ」は、書いた日の `ai-chat` のもの。相対リンクは元のリポジトリの中を指すので、リンクを外して行き先を文字で添えた。


> 2026-11-15: 進捗表の全段 (U1a〜U1h) が ✅ になったので、`done/` に移した (記録は `prs/chat-ui-standalone-*`)。U1g は軽い確認で、iOS・実機・dev は見ていない。

AI-Router の方針 [ui-kit-dissolution-2026-11-14.md](https://github.com/sskrc/ai-router/blob/main/docs/AI/plan/open/ui-kit-dissolution-2026-11-14.md) の段 **U1** (chat-ui を自立させる) の最初の段 **U1a (設計)** の記録。事実の調査は [ui-kit-usage-2026-11-14.md](https://github.com/sskrc/ai-router/blob/main/docs/AI/research/open/ui-kit-usage-2026-11-14.md) (ai-router のリポジトリ)。この文書は**判断**を書く。コードは書いていない。U1b 以降の実装で、実測の結果 (11 章) によって直す所は、この文書を直してから進める。

関連する、このリポジトリの記録: chat-ui の色の取り決め (`../../../chat-ui-theming.md`)・G6 の記録 (`../../prs/chat-product-split-g6-2026-11-09.md`) (3 つの配色で測った)・ui-kit の container を取り込んだ記録 (`../../prs/chat-product-split-ui-kit-container-2026-11-12.md`) (今の層と橋ができた経緯)。

## 1. 目的と、利用者の決め (2026-11-14)

- 共通化したいのは AI-Chat の UI とハーネスだけ。AI-Chat・AI-Router は RAG-System とは完全に別で、UI を揃えない・統合しない。**ui-kit は解体する**。
- chat-ui は、ui-kit から使っている部品を**コピーして自分のソースにし**、色は `--chat-*` だけにし、ui-kit への依存と `.chat-scope` の橋を消す。RAG-System は、chat-ui の `<AIChat>`・`ChatHost`・`ChatTransport` を使うだけの、外のアプリの 1 つ。chat-ui は RAG-System の `ShortcutProvider`・`ThemeProvider` に頼らず、渡された `theme` と、自分の要素の中で完結する。
- 配布前なので、古いものの互換は考えない (別名・旧名の受け口・移行のコードを書かない)。判断は完成品の質で行う (実装コストを理由にしない)。
- **利用者の答え (U1a の Q1〜Q5、2026-11-14)**: **Q1** GROWI 由来の機能 (`:::` の directive・`[[wiki]]` リンク・Bootstrap の class 名) は**落とさず残す** (設計の「落とすもの」から外した)。**Q2** PlantUML は**残す** (`ChatHost.plantUmlServer?`)。**Q3** Mermaid の色は `--chat-*` から作る。**Q4** ホストが `[data-ai-chat-layer]` の中のキーを見送る (RAG-System の側の仕事 U4b。chat-ui は何も要求しない)。**Q5** `inert` は `<body>` 直下の全部 (M3 で害が出たら `#root` と層に戻す)。Q1 で変わったのは Markdown の規模・コピーするファイル・依存で、1・3・4.5・5.1・6・8・9・12 章を直した (U1b、同日)。
- 確認済みの設計の決め: **O1-1** キーボードとダイアログの層は、window の listener とモジュールの状態を持たず、要素の `onKeyDown` で Escape を受ける (ショートカットの登録簿は持たない)。**O1-3** 部品は CSS Modules、Markdown は `chat-md-` の接頭辞、色は `--chat-*` だけ。ai-chat の新しい Release は **`v0.2.0`** (U1h)。

## 2. 実物で確かめた事実 (調査の数字の再計算)

chat-ui (`~/Desktop/ai-chat/apps/chat-ui`、HEAD `1a67852`) と ui-kit (`~/Desktop/ui-kit`、`6cc5875`、版 0.3.0) の実物から、importを辿る道具 (使い捨て。リポジトリには入れない) で再計算した。

| 項目 | 調査の数字 | 再計算 | 差の理由 |
| --- | --- | --- | --- |
| chat-ui の ui-kit 直接 import | 38 ファイル・58 文 | **38 ファイル** (TS/TSX 36・`aiChatElement.css`・`eslint.config.js`)・引用符つきの指定 57 | 数え方の差 (±1)。事実は同じ |
| 推移の閉包 (CSS を除く) | 59 ファイル・6,369 行 | **59 ファイル・6,369 行** (TS 41 / 4,123・TSX 13 / 2,078・訳 2 / 122・CSS Modules 2 / 44 ほか 1 / 2) | 一致 (`shortcuts/index.ts`・`theme/index.ts` の barrel は必要な分に置き換えて数える) |
| 閉包に CSS を足す | (`styles/index.css` の 3 つ) | **63 ファイル・10,053 行**。CSS は 7 ファイル・3,730 行 (`tokens.css` 597・`base.css` 2,019・`markdown.css` 1,059 ほか) | 調査は CSS を分けて書いていた |
| 外の import の宛先 | 17 (ui-kit の `dependencies`) | **19** (react・react-dom・react-i18next・framer-motion・lucide-react・dompurify・highlight.js・katex・plantuml-encoder・react-markdown・rehype-katex・rehype-raw・rehype-sanitize・remark-cjk-friendly・remark-cjk-friendly-gfm-strikethrough・remark-directive・remark-emoji・remark-gfm・remark-math) | 17 は ui-kit の `dependencies` で、`mermaid` を含み react 系を含まない。閉包が読むのは mermaid 以外の 16 と react 系 3 |
| chat-ui の CSS が読む ui-kit の名前 | 86 (色と寸法) | 色: `--chat-*` を直に読むのは 48 種 (`CHAT_COLORS` の全部)。ui-kit の名前を読むのは**寸法・字・時間・重なりだけ** (`--space-1..10`・`--text-1..4`・`--text-title`・`--radius-1..4`・`--radius-pill`・`--weight-*`・`--leading-none|normal`・`--duration-*`・`--ease-standard`・`--z-overlay|drawer|drawer-backdrop`・`--font-mono`・`--shadow-sm|lg|card`・`--app-viewport-height`)。色の ui-kit の名前を読む行は 3,908 行の CSS の中に無く、橋 (`chatTheme.skin.css`) だけ | 調査の 86 は橋の行を含む |
| chat-ui のソースが名指す `base.css` のクラス | 77 (概算 1,360 行) | **実際に使うのは約 27 クラス**。調査の 77 には `flex`・`round`・`switch`・`slider`・`is-active` など、JS の語・無関係な状態名として当たったものが入っていた。`base.css` のうち、chat-ui と閉包の部品 (確認・ライトボックス・選択・状態の枠・再生ボタンほか) が要る規則は **86 規則・555 行** (畳む前。4.4 で畳むと減る) | 数え直した (下の 3 章) |
| 訳 | 36 キー | **36 キー** (ja・en 同じ)。部品を畳み・`shortcuts.*` を捨てると **約 30 キー** | 4.7 |
| ui-kit の試験 | 26 ファイル・約 2,744 行 | 一致 (`exports`・`themeInit`・`mermaidFrame` を除く) | 9 章で移す・書き直す・捨てるを決める |

事実として確かめたこと (調査に無かったもの):

1. **ホスト側の規則が chat-ui を指している。** RAG-System の `src/index.css` の `button:not(:where(…)):hover { box-shadow: inset 0 0 0 999px var(--surface-hover) }` は、ページの全部のボタンにかかる規則で、外す一覧に chat-ui の 10 個のグローバルなクラス (`.chat-send-button`・`.chat-model-chip` ほか) と ui-kit のクラス (`.ui-icon-button`・`.ui-primary-action` ほか) を名指す。chat-ui が部品を CSS Modules (ハッシュ名) にすると、この一覧は chat-ui のボタンに効かなくなり、チャットのボタンにだけ二重のホバーの色が付く。U4b の仕事 (10 章)。
2. **RAG-System の Escape は capture フェーズ。** ui-kit のキーボードの登録簿のうち、RAG-System の `preview.close` (Escape) と Ctrl+L (チャットの開閉) は `phase: 'capture'`・`whenFocused: 'always'`・`stopPropagation: true` で、window の capture で先に処理される。O1-1 の案 B (登録簿を持たない) では chat-ui は window の capture に割り込めない。チャットのダイアログの Escape でファイルプレビューが閉じないためには、**ホストが、チャットの層の中で起きたキーを見送る**取り決めが要る (4.2)。これは案 B を選んだことの帰結で、最大の残りのリスク。
3. **コピー元のコメントと語が appWords に当たる。** `appWords.test.ts` は chat-ui の `src` 全部に RAG-System の名前・`folder`・`explorer` などを許さない。ui-kit のソースの注には RAG-System・viewer・explorer の語が多い。コピーするときに、注を chat-ui の言葉で書き直す (U1b の注意)。
4. **`--app-viewport-height` はホストが書く値** (RAG-System の `useViewportMetrics`)。chat-ui は会話の一覧のドロワーの高さにだけ読む (`top:0; bottom:0` もあり、高さは重複)。自前の既定を持たない (4.9)。

## 3. 最小の閉包: 絞る前と後

「絞る」の基準は 3 つ。(a) chat-ui の実際の import から届くか。(b) 届いても chat-ui の動作に要らない機能か (RAG-System のビューア・GROWI 由来のもの)。(c) 畳むと小さくなるか (使い手が 1 つの部品を、その使い手のファイルに入れる)。**行数の「後」は見込み (±20%)。U1b〜U1c の記録で実測に置き換える。** Q1 (GROWI 由来の機能を残す) で、Markdown の TS が約 130 行 (`growiRemarkPlugins` の directive と wiki リンク)・CSS が約 300 行 (Bootstrap の名前の規則) 増えた。

### 3.1 規模

| 区分 | 前: ファイル / 行 | 後 (見込み): ファイル / 行 |
| --- | ---: | ---: |
| TS / TSX | 54 / 6,201 | 37 / 約 3,620 |
| CSS (Modules・Markdown・共通) | 7 / 3,730 | 8 / 約 1,900 |
| 訳 (JSON) | 2 / 122 | 新しいファイルは無し。chat-ui の訳へ約 80 行 |
| **合計** | **63 / 10,053** | **約 45 / 約 5,600 (約 55%)** |
| キーボード (`shortcuts/`) | 7 ファイル・約 800 行 | **0** (捨てる) |
| テーマの保存・初期化 (`theme/`・`theme-init.js`) | 約 320 + 52 行 | 約 25 行 (`chatTheme.ts`) |
| ファイル種別の表 | 738 行 (98 種類) | 約 45 行 (画像・動画だけ) |
| 外の import の宛先 | 19 | 18 (`mermaid` を除く。react 系 3 は peer)。Q1 で `remark-directive` は残る |
| chat-ui の `package.json` の `dependencies` | `@sskrc/ui-kit` 含め 5 | `@sskrc/ui-kit` を消し、14 (`remark-directive` を含む) を足して 18 (6 章) |

### 3.2 ui-kit の 63 ファイルの扱い

「コピー」= 内容をそのまま (注と import を直して) `src/ui/` へ。「縮めてコピー」= 使わない引数・分岐を落とす。「書き直し」= chat-ui の設計 (4 章) に合わせて作り直す。

| ui-kit のファイル (行) | 扱い | 行き先 (`src/ui/` の下) と見込み | 理由 |
| --- | --- | --- | --- |
| `components/ConfirmDialog.tsx` (164) | 書き直し | `ConfirmDialog.tsx` 約 120 | `container` の 3 値を消し、層は `ChatPortal`・Escape は `modalLayer` |
| `components/ConfirmDialog.module.css` (41) | コピー (変数名の置換) | 同名 約 45 | |
| `components/DrawerMenuButton.tsx` (31) | 捨てる (ChatHeader に畳む) | - | 使い手は `ChatHeader` だけ。ボタン 1 つ |
| `components/MediaLightbox.tsx` (122) | 縮めてコピー | `MediaLightbox.tsx` 約 105 | `container`・`usePortalTarget` を消す |
| `components/OverlayScrollbar.tsx` (223) | 書き直し | `ScrollArea.tsx` 約 170 | 4.4 (つまみを層でなく、スクローラーを包む箱の中に置く) |
| `components/PlaybackToggleButton.tsx` (45)・`.module.css` (3) | 捨てる (MiniAudioPlayer に畳む) | - | 使い手は 1 つ |
| `components/ScriptedPreviewFrame.tsx` (76) | 縮めてコピー | `SandboxFrame.tsx` 約 55 | `src` を必須に・RAG-System の `/preview-frame.html` の既定と `data-theme` を落とす |
| `components/SelectMenu.tsx` (243) | 縮めてコピー | `SelectMenu.tsx` 約 120 | 使い手は声の選びだけ (単一選択・`compact`)。`multiple`・`meta`・鍵・`ShortcutModalScope` を落とす |
| `components/ServiceUnavailableNotice.tsx` (46) | 縮めてコピー | `markdown/DiagramNotice.tsx` 約 40 | PlantUML が使えない旨 (Markdown だけが使う) |
| `components/StatusPane.tsx` (98) | 捨てる (ChatScoreDialog に畳む) | - | 使い手は 1 つ。3 つの状態の枠 |
| `components/ZoomableImage.tsx` (70) | 縮めてコピー | `ZoomableImage.tsx` 約 60 | `lightboxContainer` を消す |
| `components/readerScroll.ts` (7) | `ScrollArea.tsx` に畳み、`useStickToBottom` が読む | (0) | |
| `hooks/useEventCallback.ts` (26) | コピー | 同名 26 | 14 ファイルが読む |
| `hooks/useIsCompact.ts` (39)・`useIsMobile.ts` (32)・`theme/breakpoints.ts` (97) | 書き直し (1 つに) | `viewport.ts` 約 35 | 768px と高さ 480px の 2 つの問いだけ。ファイルの一覧向けの `CONTAINER` は捨てる |
| `hooks/useModalLayer.ts` (184) | 書き直し | `modalLayer.ts` 約 120 | O1-1 の案 B。4.2 |
| `hooks/usePortalTarget.ts` (49) | 捨てる | - | 層は常に chat-ui が持つので、`container` の 3 値の意味が要らない |
| `hooks/useOwnedAudioContext.ts` (71) | コピー | 同名 71 | |
| `hooks/useStagePanZoom.ts` (351) | コピー | 同名 351 | ライトボックスのピンチ・ドラッグ・ホイール。中身は (まず) そのまま |
| `locales/index.ts` (16)・`ja.json` (61)・`en.json` (61) | `chat.ui.*` の木に移す | chat-ui の `locales/{ja,en}.json` へ約 80 行 | 4.7。`shortcuts.*` 5 キーを捨てる |
| `markdown/GrowiMarkdownPreview.tsx` (811) | 書き直し (分割) | `markdown/ChatMarkdown.tsx` ほか 5 ファイル 約 700 | 4.5。`variant`・`resolveAssetUrl`・`lightboxContainer` を落とす |
| `markdown/growiRemarkPlugins.ts` (219) | コピー (名前を直す) | `markdown/remarkPlugins.ts` 約 219 | 注意書き (`> [!NOTE]`)・`:::note` の directive・`[[wiki]]` リンクの 3 つ (Q1 で残す)。`remarkGrowi*` → `remarkChat*`・`growi-md-alert` → `chat-md-alert` |
| `markdown/remarkPipeline.ts` (31) | コピー (名前を直す) | 同名 約 31 | `remark-directive` と 3 つの plugin を残す (Q1)。`GROWI_REMARK_PLUGINS` → `CHAT_REMARK_PLUGINS` |
| `markdown/imagePolicy.ts` (75) | 縮めてコピー | 同名 約 55 | `isLocalImageSrc` は使わない (chat-ui は `isChatImageSrc`) |
| `markdown/markdownClasses.ts` (43)・`markdownSanitizeSchema.ts` (71) | 縮めてコピー (1 つに) | `markdown/sanitizeSchema.ts` 約 115 | 許す class は今のまま (Bootstrap の名前の表 + plugin が付けるもの。SC-71 の取り決め: markdown の CSS が飾るものだけ)。`growi-md-alert` → `chat-md-alert`。ファイルを 1 つにして注を直す |
| `markdown/mathDelimiters.ts` (76) | コピー | 同名 76 | |
| `markdown/mermaidFrame/protocol.ts` (60) | コピー (定数を変えない) | 同名 60 | ホストの iframe のページとの取り決め (4.5) |
| `markdown/mermaidFrameClient.ts` (160) | コピー | 同名 160 | |
| `markdown/mermaidSvg.ts` (57) | コピー | 同名 57 | |
| `markdown/plantUmlServer.ts` (18) | `chatHost.ts` の型に (Q2) | (0) | |
| `markdown/plantuml-encoder.d.ts` (4) | コピー | 同名 4 | |
| `markdown/mermaidFrame/{entry,frame,render}.ts` (111) | 入れない | - | O1-6 の案 A。iframe のページはホストが持つ |
| `markdown/markdown.css` (1,059) | 書き直し (規則は残す) | `markdown/chatMarkdown.css` 約 1,000 | 5 章。Bootstrap の名前の規則 (約 330 行) は残す (Q1)。`.growi-markdown` を `.chat-md`・`growi-md-alert` を `chat-md-alert` に。ui-kit の色の変数を `--chat-x-*` に (U1c5)。ビューア向けの規則を落とす |
| `shortcuts/` (`ShortcutModalScope`・`ShortcutProvider`・`context`・`dispatch`・`editableTarget`・`keys`・`registry`・`ShortcutHelp`・`KeyChip`、約 1,000 行) | 捨てる | - | O1-1 の案 B |
| `speech/audioPlayer.ts` (143) | コピー | 同名 143 | 実体 (`noSpeech` と、プレーヤーを持たないホストのため) |
| `speech/speechEngine.ts` (36)・`speechSource.ts` (12)・`speechError.ts` (9) | 書き直し (1 つに) | `speech/speechTypes.ts` 約 57 | `SpeechSource.player` を**構造の型** (`SpeechPlayer`) にする (4.6) |
| `speech/speechText.ts` (81)・`useSpeech.ts` (72) | コピー | 同名 | |
| `styles/tokens.css` (597) | 値だけ使う | `chatScope.module.css` (5 章) | 使う 70 の名前の値を、明暗の既定 (`--chat-*` の fallback) と寸法 (`--chat-x-*`) に |
| `styles/base.css` (2,019) | 使う規則だけ | `chatControls.module.css` 約 330 ほか部品ごとの Modules | 5 章。使う約 86 規則・555 行から、畳んだ分を引く |
| `styles/index.css` (9) | 捨てる | - | |
| `theme/ThemeContext.ts` (28)・`theme.ts` (195) | 書き直し | `chatTheme.ts` 約 25 | `ChatTheme = 'dark' \| 'light'`・`isChatTheme`・文脈。保存・システムのテーマ・`applyTheme` を捨てる |
| `theme/ThemeProvider.tsx` (51)・`theme/index.ts` (21) | 捨てる (閉包の外) | - | |
| `utils/clipboard.ts` (53) | 縮めてコピー | 同名 約 30 | `copyTextToClipboard` だけ (画像のコピーを落とす) |
| `utils/randomId.ts` (44)・`ime.ts` (25) | コピー | 同名 | |
| `utils/fileExtensions.ts` (370)・`fileUtils.ts` (303)・`utaformatixFormats.ts` (65) | 書き直し | `fileKind.ts` 約 45 | 4.8。画像・動画の拡張子と `formatSize` だけ |
| `utils/previewZoomMath.ts` (188)・`svgSanitize.ts` (166) | コピー | 同名 | |
| `vendor/katex.css` (2) | コピー | 同名 2 | 数式の CSS を `layer` に入れる 1 行 |
| `assets/theme-init.js` (52)・`eslint-rules.js` (38) | `theme-init.js` は入れない・`eslint-rules.js` の 3 規則は chat-ui の `eslint.config.js` に直に書く | - | 4.2・4.3 |

## 4. 部品ごとの設計

### 4.1 置き場

`apps/chat-ui/src/ui/` を 1 つ作る (内部のディレクトリは 1 つ。方針の U1b の決め)。中は平らに置き、`ui/markdown/`・`ui/speech/` の 2 つだけ下位を持つ。`exports` の表には**足さない** (内部。chat-ui の公開の口を ui-kit 由来の部品で広げない)。chat-ui の既存の部品 (`ChatMessage.tsx` ほか 35 の TSX) は今のまま `src/` の直下。

### 4.2 層・Escape・焦点・inert (O1-1 の案 B)

**層は chat-ui が持つ。** `AIChat` が自分の層を 1 つ持つ。今は `<ai-chat>` の要素が持ち、React で `AIChat` を置くアプリでは層が無く (`ChatPortal` が `<body>` に、橋の `div` を毎回作っている)、2 つの組み込みで形が違う。これを 1 つにする。

- `AIChat` の根 `<div>` (属性 `data-chat-ui`・`data-chat-theme`、CSS Modules の `scope` クラス) と、`<body>` の下の層 `<div data-ai-chat-layer data-chat-theme class=scope>` (`display: contents`) を `AIChat` が持つ。層は `useState` で 1 度作り、`useLayoutEffect` で `body` に足し、外れたら消す (React の StrictMode の二重の effect でも 1 つ)。**層自身がスコープ**なので、今の「橋は `[data-theme]` と同じ要素に置けない」制約と、層の中の橋 `div` は無くなる。**U1c1 で実装した**。ただし ui-kit の CSS を読む間 (U1c5 まで) は、層が `[data-theme]` も持ち (ui-kit の影・寸法はテーマの `[data-theme]` の下で決まる)、橋 `.chat-scope` を二重の詳しさ (`.chat-scope.chat-scope`) にして、同じ要素の ui-kit のトークンの規則 (`[data-theme='dark']`) に勝たせる (実測: 勝たせないと、層の確認のダイアログの地とつまみの色が ui-kit の既定に戻った)。
- `ChatPortal` は層に `createPortal` するだけ (`AIChat` の外で使われる `CardBlocks`・`ToolTraceView` のために、層が無いときは `ChatPortal` が自分の層を作り、描いている間だけ持つ)。**層が `<body>` に付いてから子を出す** (層は layout effect で付くので、子の `ref` (= ダイアログを開く `useModalLayer`) が先に走り、`inert` と焦点を逃した。`useSyncExternalStore` で付いたことを待つ)。自分の層のテーマは、`ChatPortal` の `theme`・なければページの `<html data-theme>`・なければ dark。`useChatContainer`・`SCOPE_CLASS`・`container`/`lightboxContainer` の 9 か所の渡しは消える ― **ただし ui-kit の部品 (`ConfirmDialog`・`MediaLightbox`・`ZoomableImage`・`OverlayScrollbar`・Markdown) を chat-ui 自身のものに替える U1c2〜U1c4 までは、`useChatContainer()` が `AIChat` の層を返す形で残す** (部品が 1 つ替わるたびにその渡しが消え、最後の U1c5 で `useChatContainer` を消す)。部品が自分で重ねる先を選ぶ余地を無くす (ライトボックスもつまみも `ChatPortal` か、箱の中)。
- 層は**根の `getComputedStyle` から `--chat-*` の 48 を写す** (写す時: 描くとき・`theme` が変わったとき・層の子が足されたとき・`colors` が変わったとき)。`colors` の変更は、要素が `AIChat` の内部の prop `repaintKey` を進めて知らせる。React のアプリは根の祖先のどこに `--chat-*` を書いても、ダイアログに届く (今は `:root` に書く約束だった)。ただし**書いた値が変わっても見張らない** (`theme` が変わる・ダイアログが開くと読み直す)。
- `<ai-chat>` の要素は層を持たず、`data-theme` をページの CSS のための目印として付ける (ページの `ai-chat[data-theme='light'] { --chat-… }` は今のまま使える) だけを残す。要素が `<body>` から外れると React の根が外れ、層も一緒に消える。**U1c1 の間は、`<ai-chat>` が ui-kit の `ShortcutProvider` と `ThemeContext` を残す** (ui-kit の `ConfirmDialog`・`SelectMenu`・ライトボックスが Escape をそこに持つ間と、ui-kit の Markdown が図の色をそこから読む間。前者は U1c3、後者は U1c4 で外す)。

**ダイアログ (`modalLayer.ts`)**: 呼び名は `useModalLayer(onEscape?)` で、`{ layerRef, onKeyDown }` を返し (名前は `layerRef`: `ref` という名前のプロパティは、React Compiler の lint が「レンダー中に ref を読む」と見る)、`role="dialog"`・`aria-modal` を持つ要素に広げる (ConfirmDialog は framer-motion の `motion.div` に広げる。`null` で呼ばれる ref も受ける)。`covers: 'parent'` と `keyboard` の引数は捨てる (chat-ui は全部 `'all'`)。**U1c1 で実装した**。

- **inert は要素ごと・状態は DOM に持つ。** ダイアログから `<body>` までの兄弟に `inert` を付ける。数えは要素の `data-chat-inert` (数) に持ち、最後のダイアログが閉じるときに外す (モジュールの `Map` を持たない)。最初から `inert` だった要素は触らない (数が無いので判別できる)。**`<body>` 直下は `#root` に限らず、`script`・`style`・`link`・`template` 以外の全部**を対象にする。**例外は、何も開いていないチャットの層 (`[data-ai-chat-layer]` で、中に `[data-chat-modal]` が無いもの)**: 開いたダイアログの次のダイアログ (ドロワーから開く確認) が描かれる所だからで、**実測 M3 で、これを除かないと、ページの中のドロワー (`#root` の中) から開いた確認が、先にドロワーが inert にした層に描かれ、押せなかった**。ダイアログを開いている別のチャットの層は、後ろ (inert) になる。今は `#root` と開いている層だけで、ページの本体を `#root` に入れないと効かなかった (README の注)。
- **焦点**: 開くとき、中に焦点が無ければダイアログ自身 (`tabindex=-1`) に置く。**始める欄を持つダイアログは、欄の `autoFocus` でなく `useModalLayer(onEscape, { initialFocus })` で名指す** (`autoFocus` は、ダイアログの ref が付く前に commit されて焦点を取るので、「元の要素」がその欄になり、閉じると焦点が `<body>` に落ちた。U1c1 のレビューで見つかった。欄が先に焦点を取っていたときは、戻す先を持たず、何も戻さない)。閉じるとき、元の要素に戻す (その間に利用者が外へ置いたなら戻さない)。ダイアログの中身が焦点を持つ要素ごと消えて焦点が `<body>` に落ちたら、一番上のダイアログに戻す (`MutationObserver`。今のまま)。**背景 (閉じない背景) を押して焦点が `<body>` に落ちたときも戻す**: ダイアログの `focusout` (`relatedTarget` が null) で、`document.hasFocus()` のときだけ (ウィンドウを離れたときは動かさない)。ui-kit は window のキーの listener で聞いていたので要らなかったが、案 B ではキーは焦点のある所に届くので、焦点が `<body>` に落ちると Escape が届かない (実測 M2)。「一番上」は DOM の `data-chat-modal` (開いた順の数) の最大で決める。
- **Escape とキー**: `onKeyDown` で、IME の変換中でなければ Escape を受けて `preventDefault()`・`onEscape()`。**全部のキーに `stopPropagation()`** を付ける (React の合成イベントの `stopPropagation` は、根と portal の入れ物で止めるので、`document`・`window` の bubble の listener にダイアログのキーが届かない。入力欄の文字入力は止めない)。**実測 M1 で確かめた**: 層に portal したダイアログも、ページの木の中のドロワーも、bubble の listener には届かない。Chrome は変換中の Escape を `isComposing: true`・`keyCode: 229` で渡す (`ime.ts` が見分ける)。**`keyup` は止めない** (ページが `keyup` で動くなら、Escape で閉じたあと焦点が戻ったホストの要素の上で聞こえる。ui-kit の登録簿も止めていなかった)。**押しっぱなしの Escape の繰り返し (`event.repeat`) は閉じない** (入れ子の下のダイアログまで続けて閉じた。ui-kit のディスパッチャは繰り返しを見送っていた。レビューで見つかった)。内側のメニュー (`SelectMenu`・`ChatModelMenu`) は自分の `onKeyDown` で Escape を受けて閉じ、`stopPropagation` する (React の木の外側から内側へ、内側のほうが先に受ける)。
- **ページのスクロール (M4)**: **設計の前提が違った**。層の背景を `overflow: auto` の全面にして `overscroll-behavior: contain` を付けても、ホイールはページに届いてスクロールした (中にスクロールするものが無い箱は、チェーンを止めない)。そこで設計の「違ったとき」の案を採った: 開いている間、`<html>` に `overflow: hidden` を付ける (ページのスクロール棒が幅を取るときは `scrollbar-gutter: stable` も足す)。数えは `<html>` の `data-chat-scroll-lock`・ページ自身のインラインの値は `data-chat-scroll-was` に覚えて戻す (CSSOM で付けるので `style-src` に触れない)。**`overflow-x`・`overflow-y` は別々に値と `important` ごと覚える** (短縮形の `overflow` を読むと、片方だけのページの値 `overflow-y: scroll` が空になり、戻すときに消えた)。**開いている間にページが書き換えた値は、閉じるときに古い値で上書きしない**。README の約束に書いた。iOS・タッチは実機で未確認 (U1g の dev・U4b)。
- **ホストの window の capture の listener にだけは、chat-ui が届かない。** README に新しい約束を書く: 「チャットの層 (`[data-ai-chat-layer]`) の中で起きたキーを、ホストの window の capture の listener は見送る」。RAG-System の `preview.close` と Ctrl+L がそれに当たるので、U4b が RAG-System のディスパッチャに「イベントの target が `[data-ai-chat-layer]` の中なら見送る」を足す (ブラウザのズームのキーの処理は、その前に残す)。**U1c1 で、約束の範囲を `[data-ai-chat-layer]` の中に加えて `[data-chat-keys]` の中にした**: ページの木の中で開くダイアログ (会話の一覧のドロワー) と、ダイアログでないモデルの選びのメニューも、キーを握る (ui-kit の `modal` のスコープが握っていた) が、層の外にあるため。印 `data-chat-keys` は `useModalLayer` が開いている間ダイアログに、`ChatModelMenu` が開いている間パネルに付ける。ホストの判定は `event.target.closest('[data-ai-chat-layer], [data-chat-keys]')`。`examples/modal-layer` に、window の capture で Escape を握り、この約束を守るページの listener を置き、`check:example` の `modalLayerCheck.mjs` が、チャットのダイアログの Escape でそれが動かず、ダイアログの外の Escape では動くことを確かめる。
- 会話の一覧のドロワー (幅が狭いとき、層でなく木の中で開くモーダル) も、同じ `useModalLayer` で扱う (U1c2)。

**捨てるもの**: `useShortcutScope`・`useShortcuts`・`ShortcutModalScope`・`ShortcutProvider`・`ShortcutHelp`。ESLint の `keyboardListenerRule` (window・document に key の listener を付けない) と `clipboardRule` は chat-ui の `eslint.config.js` に直に書き、`@sskrc/ui-kit/eslint-rules` の import を消す。

### 4.3 テーマ (O1-2 の案 A)

- `AIChat` が `theme?: 'dark' | 'light'` の prop を受ける (既定 `'dark'`)。根と層の `data-chat-theme` と、Markdown の Mermaid の色づけの文脈 (`chatTheme.ts` の `ChatThemeContext`) に使う。`<ai-chat>` は今の `#theme()` (属性 → 近くの `data-theme` → 既定) の結果を同じ prop で渡す。
- `theme-init.js` は chat-ui の束に**入れない**。最初の描画の前にテーマを決める古典的なスクリプトは、テーマを保存して持つアプリのもの。chat-ui はテーマを保存せず、渡された値に従う。
- ホストの `<html data-theme>` を chat-ui の内側は**読まない** (読むのは `data-chat-theme` だけ)。ホストのテーマに従うかは、ホストが `theme` に何を渡すかで決まる。

### 4.4 部品ごとの決め

| 部品 | 決め | 理由 |
| --- | --- | --- |
| `ConfirmDialog` | 書き直し。会話の削除の確認 1 か所。framer-motion は残す (ChatModelMenu も使う) | `container` の 3 値・`usePortalTarget` を消す。`useModalLayer` と `ChatPortal` に載せる |
| `MediaLightbox`・`ZoomableImage` | 縮めてコピー。`useStagePanZoom`・`previewZoomMath` は中身をそのまま移す | ピンチ・ドラッグ・ホイールの計算は 539 行の実績がある。chat 向けに削る所は、U1c3 で使われない分岐があれば削る |
| `OverlayScrollbar` → `ScrollArea` | **書き直し**。スクローラーを `position: relative` の箱で包み、つまみを箱の中の `position: absolute` にする (層に重ねる `position: fixed` をやめる) | 今は、スクローラーが `overflow: hidden` の中にあってつまみが切れる、という理由で `#root` か層に出し、座標を `getBoundingClientRect` で毎回測っていた。使い手は 2 つ (会話のスレッドと「できること」) で、箱を足せる。層・`--z-scrollbar`・`container`・fixed の座標が要らなくなり、ダイアログの `inert` の下にもつまみが残らない。スクロール棒を隠す規則 (`.ui-oscroll`) とフェードの動作 (スクロール中・ホバー中・ドラッグ) は移す。**U1c3 の最初の試作で、スレッドの flex の配置が崩れないことを測る** (崩れるなら、コピー (層に fixed) に戻す) |
| `SelectMenu` | 縮めてコピー (単一選択・`compact`・上に開く・矢印キー・Home/End・外のクリック・Escape は `onKeyDown`) | 使い手は声の選び 1 か所 |
| `ScriptedPreviewFrame` → `SandboxFrame` | 縮めてコピー (`src` 必須) | 使い手は `SimulationCard` の 2 か所 (インラインとダイアログ) |
| `StatusPane`・`DrawerMenuButton`・`PlaybackToggleButton` | 使い手の部品に畳む (`StatusPane` は U1c2 で `ChatScoreDialog` に畳んだ。U1c3 は後の 2 つ) | 使い手が 1 つ。共有のクラス (`.status-pane*`・`.ui-drawer-button`・`.ui-playback-toggle`) を作らない |
| `ChatModelMenu` | `ShortcutModalScope` をやめ、今の `handleKeyDown` に Escape (「思考の深さの面なら閉じる、モデルの一覧なら深さの面へ戻る」) を足す。**焦点がメニューの外の別の要素へ行ったら閉じる** (`onBlur`。U1c1 のレビューで、Tab で出たあと Escape が効かなくなるのが見つかった。`relatedTarget` が無い (ウィンドウを離れた・要素でないものを押した) ときは閉じない: 外の押下は既存の `mousedown`、ウィンドウに戻れば元のまま。`data-chat-keys` を anchor に付け続ける案は、外へ出た焦点のキーまでメニューのものにしてしまうので採らない) | メニューが開いている間、焦点はメニューの中 (`focusView`)。外へ出たら閉じる |

### 4.5 Markdown (`GrowiMarkdownPreview` → `ChatMarkdown`)

方針の挙げた必要な機能 (GFM・コード・KaTeX・Mermaid・画像の方針・サニタイズ) を、**今の動作を保つ**ものと**落とす**ものに分ける。

| 機能 | 扱い | 理由 |
| --- | --- | --- |
| GFM・CJK の強調・取り消し線・数式の区切りの正規化 (`mathDelimiters`)・KaTeX・絵文字 (`remark-emoji`) | 保つ | 答えに現れる。`chat-md` 内のコピー (`copyCode`)・表・タスクリスト・脚注も保つ |
| 生の HTML (`rehype-raw`) + サニタイズ | 保つ。許す class は今の表のまま (Q1: Bootstrap の名前 + `chat-md-alert` + plugin が付けるもの) | 答えの `<br>`・`<details>` に要る。許す class は markdown の CSS が飾るものだけ (SC-71) |
| コードの色づけ (highlight.js の動的 import)・`csv`/`tsv` の表・コードの行の注 (`lang:filename`) | 保つ | 今の動作 |
| 注意書き (`> [!NOTE]` ほか) | 保つ (`alerts.ts`) | LLM が書く |
| **`:::` の directive・`[[wiki]]` リンク・Bootstrap の class 名 (`btn`・`card`・`alert-*`・`text-*`・`gap-*`・`m*-*` など約 100)** | **保つ** (Q1 の答え: 落とさない) | 利用者の決め。`remark-directive` の依存・`markdown.css` の Bootstrap の規則 (約 330 行) とも残る。許す class の表も今のまま。Bootstrap の名前はグローバルな名前なので、規則は `.chat-md` の下にだけ置き (今と同じ)、ホストの Bootstrap の CSS と重なって害が出るなら (M5)、出力のときに `chat-md-` 付きへ書き換える (U1c4 が測って決める) |
| Mermaid | **今の動作 (O1-6 の案 A)**。`mermaidFrameClient` が、ホストの `/mermaid-frame.html` の sandbox の iframe に、SVG の文字だけを返させる。ページが無いホストは、エラーの文 (`mermaidError`) が出る | RAG-System は自分の iframe を配り続ける。取り決めの定数 (`protocol.ts` の `mermaid-frame:*`・`MERMAID_FRAME_PATH`) は**変えない** (ホストが持つ写しと同じ取り決め)。README に取り決めを書き、試験 (`mermaidFrameClient`・`mermaidFrameAnswer`) が定数を固定する |
| Mermaid の色 | **`--chat-*` から作る** (Q3)。`MERMAID_THEME_VARIABLES` の 32 個の直書きの色 (インディゴの固定の配色) をやめ、根の `--chat-*` (`--chat-surface-color`・`--chat-text-primary`・`--chat-accent-soft`・`--chat-accent-primary`・`--chat-border-strong` ほか) の値を取り、`color-mix()` の結果も 1 ピクセルの canvas で `#rrggbb` に直して `themeVariables` に渡す | mermaid は iframe の中で JS が色を読み、`var()` も `color-mix()` も解釈しない。直書きの色は、「色は `--chat-*` だけ」と、3 つの配色の AA の取り決めに反する (G6 は図を測っていない: `examples` のページに iframe が無い)。canvas への変換は U1c4 で実測する (11 章) |
| PlantUML | **保つ**。`ChatHost` に `plantUmlServer?: PlantUmlServer` (任意。`{status:'loading'} \| {status:'ready', url} \| {status:'unavailable', reason}`) を足す (Q2)。無ければ「設定が無い」で、ソースとリンクを出す。依存 `plantuml-encoder` | RAG-System の今の動作 (管理者が PlantUML のサーバーを許すと答えの図が描かれる) は、ui-kit の 1 つの `PlantUmlServerContext` の実体を RAG-System の `ConfigProvider` と共有していたから成り立っていた。コピーすると別の実体になるので、`ChatHost` の口にする |
| 画像の方針 | `allowImageSrc` を**必須の prop** に (`isChatImageSrc` を渡す。`isLocalImageSrc` は捨てる)。`withoutDisallowedSvgResources`・`svgSanitize` は残す | chat-ui は必ず渡している。既定の「同じオリジンなら許す」は SC-53 で危ないと分かったもの |
| 拡大 (`zoomableMedia`) | 保つ (boolean) | 答えとスレッドの図・画像。`CardBlocks` は付けない |

分割: `ChatMarkdown.tsx` (本体)・`remarkPlugins.ts` (3 つの remark plugin。コピー)・`codeBlock.tsx`・`diagrams.tsx` (Mermaid・PlantUML)・`delimitedTable.tsx`・`katexBlock.tsx`。ファイルを分ける理由は、本体が 811 行で、コピー元で唯一の巨大なファイルだから。分割は U1c4 の記録で行ごとの対応を残す。

### 4.6 読み上げ

`ChatTransport.speech: SpeechSource` は公開の型で、RAG-System が `ragSpeech.ts` で ui-kit の `AudioPlayer` を渡している。`AudioPlayer` は private のフィールドを持つ class なので、コピーを chat-ui の型にすると、**RAG-System の `AudioPlayer` が構造的に合わない** (private を持つ class は名前で比べられる)。そこで `SpeechSource.player` を**interface** (`SpeechPlayer`: `subscribe`・`getState`・`read`・`stop`) にする。chat-ui の `AudioPlayer` は、`noSpeech` と、プレーヤーを持たないホストのための実体として残し、`SpeechPlayer` を実装する。`SpeechFailure` は文字列の和なので、そのまま構造で合う。

### 4.7 訳 (O1-7 の案 A)

ui-kit の訳 36 キーのうち chat-ui が引くものを、chat-ui の訳の `chat.ui.*` の木に移す。`media.blocked.*` (今ある別の木) と `common.*`・`preview.*`・`jobs.*`・`externalServices.*` (ホストが自分の訳に持つ名前) は使わない。部品を畳み、`shortcuts.*` (5) と `preview.loadingPreview` を捨てるので、約 30 キー。

| ui-kit のキー | 新しいキー |
| --- | --- |
| `common.cancel`・`close`・`delete`・`openMenu`・`save` | `chat.ui.common.cancel`・`close`・`delete`・`openMenu`・`save` |
| `jobs.cancelled` (ToolTraceView が引く) | `chat.toolTrace.jobCancelled` |
| `preview.abcScore.loading`・`loadFailed` | `chat.score.loading`・`chat.score.loadFailed` (`chat.score.tooLarge` と並ぶ) |
| `preview.audio.seekPosition`・`mute`・`unmute`・`play`・`pause` | `chat.ui.media.seekPosition`・`mute`・`unmute`・`play`・`pause` |
| `preview.zoomIn`・`zoomOut`・`fitToScreen`・`openInNewTab`・`markdown.enlarge` | `chat.ui.media.zoomIn`・`zoomOut`・`fitToScreen`・`openInNewTab`・`enlarge` |
| `preview.markdown.*` (9 キー) | `chat.ui.markdown.*` |
| `externalServices.*` (4 キー) | `chat.ui.externalService.*` |

各部品をコピーする段 (U1b・U1c) が、自分の使うキーを `chat.ui.*` に足し、U1d が仕上げる (旧キーを chat-ui のソースが引かないことを試験にする・`elementLocales.ts` の `merged(kit, chat)` をやめる)。`ChatHost.words`・`media.blocked.*` は触らない。

### 4.8 ファイル種別 (O1-5 の案 B)

`fileKind.ts`: `isImageFile`・`isVideoFile` (拡張子の集合。ui-kit の表の `image` 47 個・`video` 60 個。chat-ui が見るのは `appFileKind` の「行が種類を持たないときの名前からの判定」だけ) と `formatSize`。`AppFile.kind`・`mime` で足りるかを確かめたが、ツールの出力は `mime` を持たないことがあり (`ChatMessage` のダウンロード表示は `formatSize` だけ)、名前からの判定は残す。表の種類名 (`vensimModel` など) は持ち込まない。`appWords` の `place`・`folder` に当たる語を使わない。

### 4.9 テーマと寸法の変数の置き場 (O1-4 の案 A)

`--chat-x-<役目>` を内部の名前にする (`x` は「契約の外」の印)。例: `--chat-x-space-4`・`--chat-x-text-2`・`--chat-x-radius-2`・`--chat-x-weight-semibold`・`--chat-x-leading-normal`・`--chat-x-duration-fast`・`--chat-x-ease`・`--chat-x-font-mono`・`--chat-x-shadow-sm|md|lg|card`・`--chat-x-z-dialog` ほか。**アプリが書く `--chat-*` (契約の 48) と、内部の `--chat-x-*` は名前で見分ける。** 番人が、「`--chat-*` で `CHAT_COLORS` に無いものは `--chat-x-` で始まる」「`--chat-x-*` は chat-ui 自身の CSS でだけ書く」を見る。`--app-viewport-height` は読まない (ホストの変数。ドロワーは `top:0; bottom:0` で足りる)。局所の変数 (`ThinkingEffortSlider` の `--thumb`) は、その部品の中で書いて読む今のまま。

CSS Modules の `@value` (コンパイル時の定数) も候補にした。`markdown.css` (global の名前) と TSX の inline (`var(...)`) では使えず、2 つの仕組みになるので採らない。

## 5. CSS

### 5.1 構成

| ファイル | 中身 | 見込み |
| --- | --- | ---: |
| `chatScope.module.css` | **スコープ**: (a) 寸法 (`--chat-x-*`) (b) 範囲内のリセット (`:where(.scope) *` の `margin`・`padding`・`box-sizing`、焦点の輪・`::placeholder`・スクロール棒。**ui-kit が決めていたものを、そのまま**: ボタン・入力の `font: inherit` は足していない。見た目が変わるので、足すなら別の判断) (c) 色の既定 (5.2) と、そこから作る内部の別名・派生。**U1c1 では (b)・(c) を作り、(a) は U1c5 が `--space-*` などを置き換えるときに足す** (読む所が無いうちは足さない)。(b) は ui-kit の層 `global` の中に置く (U1c5 まで。層の外に置くと、層の中の ui-kit の部品の規則に、詳しさに関係なく勝って、表の余白が消えた: 実測)。(c) の別名 `--chat-x-*` は、U1c5 までどこからも読まれない (`chatScope.test.ts` が、値が ui-kit の同じ役目の値と同じことと、橋が置いていた派生と同じことを見る) | 約 250 |
| `chatControls.module.css` | 共有の語彙: `.glass`・`.glass-input`・`.modal-backdrop`・`.modal-sheet`・`.modal-content`・`.ui-icon-button` (+`bordered`・`danger`)・`.ui-primary-action`・`.ui-secondary-action`・`.ui-danger-solid`・`.ui-quiet-action`・`.ui-plain-button`・`.ui-field-label`・`.ui-field-hint`・`.ui-text-ellipsis`・`.animate-fade`・`.animate-spin`・`.ui-zoom-trigger`・`.file-context-menu-item`・`.gradient-text`。TSX は `composes` か、`import controls from './chatControls.module.css'` の名前で付ける | 約 330 |
| 部品ごとの Modules | `ConfirmDialog`・`MediaLightbox` (`.media-lightbox*`・`.vw-stage-*` から)・`ScrollArea`・`SelectMenu` (`.ui-select*` から) | 約 265 |
| `markdown/chatMarkdown.css` | 接頭辞 `chat-md-` の global。ルートは `.chat-md`。要素の規則 (`.chat-md h1`) と、`chat-md-code-block`・`chat-md-alert`・`chat-md-mermaid` など。Bootstrap の名前の規則 (Q1) は `.chat-md .btn` のように、必ず `.chat-md` の下 | 約 1,000 |
| `vendor/katex.css` | KaTeX の CSS を `@layer chat-vendor` に (ホストの層の外の規則が勝つ) | 2 |
| `AIChat.skin.css` | 今の 10 個のグローバルな `chat-*` のクラスは CSS Modules に移す (U1c2)。skin は消す | (消える) |
| `chatTheme.skin.css` | **消える** (橋と既定は `chatScope.module.css` へ) | (消える) |
| `aiChatElement.css` | `ai-chat { display: block; height: 100%; min-height: 0 }` の 1 規則だけ (`@layer global`)。`@import` を消す | 約 10 |

CSS Modules の hash 名はホストと衝突しない。global の名前は `chat-md-*` (Markdown) と `ai-chat` (要素) と KaTeX の標準の名前 (層の中) だけ。chat-ui が出す CSS に、`html`・`body`・`:root` を選ぶ規則・ホストのクラスと衝突する短い global のクラスが無いことを番人が見る (U1e)。

### 5.2 `--chat-*` の 48 と、既定 (O1-3 の付記)

**契約の 48 は変えない。** 橋が置き直していた ui-kit の色 88 のうち 40 は、48 から作れる (`color-mix`・同じ役目の別名)。実際に使う分を数えた (`base.css` の要る規則が読む ui-kit の色の名前 約 28・`markdown.css` が読む名前で橋が置いていた分) が、どれも 48 から作れた。**新しい `--chat-*` は足さない。** RAG-System は書く値が増えない。

既定の置き方は、O1-3 の候補 (a) を採る。

- スコープ (`.scope`) の中だけで、`--chat-x-text-primary: var(--chat-text-primary, #<暗の既定>)` のように、**契約の名前を fallback つきで読んだ内部の別名**を 48 作る。chat-ui の CSS が読む色は、この別名 (と、そこから作る派生) **だけ**。契約の名前を直に読むのは、別名を作る 1 つの規則と、層への写し (`CHAT_COLORS`) だけ。
- 暗が既定。`.scope[data-chat-theme='light']` で、明の既定を同じ別名に置き直す (2 組目)。**暗・明の 2 つの既定の値は、今の ui-kit の `tokens.css` の同じ役目の値をそのまま写す** (RAG-System が `--chat-*` を 1 つも書かなくても、今と同じ見た目)。
- **利点: アプリは祖先にも書ける。** 既定が fallback になったので、`--chat-*` を要素の上の祖先 (`.panel { --chat-… }`・`:root`) に書いても、スコープの既定に上書きされない。今の取り決め「祖先には書かない」(要素の `[data-theme]` が既定をもう一度置いて上書きしてしまう) がなくなる。`docs/chat-ui-theming.md` のその節を消す。
- 派生 (橋が `color-mix` で置いていたもの): `--chat-x-accent-on-soft`・`--chat-x-row-stripe`・`--chat-x-danger-solid-hover` ほか 約 20。スコープの中で別名から作る。`color-mix()` は今の橋も使っていて、動く環境は同じ。
- 影 (`--chat-x-shadow-*`) は明暗で値が違う、寸法の仲間。契約には入れない (今の取り決めと同じ)。

### 5.3 ホストとの衝突

- ホストの global な規則が chat-ui の中に届くこと (light DOM の代償) は、今の README にある。変わるのは、**chat-ui が `*` の `margin`・`padding` をページの全部に当てる**ことをやめること (今は `<ai-chat>` を置いたページの全部の `margin`・`padding` が 0 になる)。範囲内のリセットは `:where()` で詳しさ 0 にし、chat-ui の部品の規則が必ず勝つ。ホストの要素の型への規則 (`button { … }`) が詳しさ 0 を越えて届く所は、部品が自分で値を書く。
- RAG-System の `button:hover` の規則 (2 章の 1) は、`[data-chat-ui]` と `[data-ai-chat-layer]` の内側を除く (U4b)。
- chat-ui の CSS は層 (`@layer`) に入れない。層に入れると、ホストの層なしの規則 (詳しさに関係なく) が勝つ。部品は層なし、`vendor/katex.css` だけ `@layer chat-vendor`。

## 6. 束・パッケージ

- `package.json`: `dependencies` から `@sskrc/ui-kit` を消し、`dompurify`・`highlight.js`・`katex`・`plantuml-encoder`・`react-markdown`・`rehype-katex`・`rehype-raw`・`rehype-sanitize`・`remark-cjk-friendly`・`remark-cjk-friendly-gfm-strikethrough`・`remark-directive`・`remark-emoji`・`remark-gfm`・`remark-math` の 14 を足す (版は ui-kit の `package.json` と同じ。`mermaid` は足さない)。**この 14 は、Markdown の TS をコピーする U1b で足す** (コピーした `remarkPipeline.ts` などが型検査を通るのに要る。U1f は、ui-kit の依存を消す側を受け持つ)。`peerDependencies` は今のまま。`framer-motion`・`lucide-react` は既にある。
- `exports`: 行は増減しない (新しい口は作らない)。`./locales` の中身が増える。束 `./bundle`・`./bundle.css` はビルドの出力が変わるだけ。`files` は今のまま (`src`・`assets`・`dist/ai-chat.bundle.*`・`README.md`)。
- `vite.config.ts`・`vite.bundle.config.ts`: `esbuild: { jsx: 'automatic' }` とその注 (ui-kit のソースが tarball の下で `React` を import しないため) は、消せるか U1f で確かめる (自分のソースは `React` を import するか、自動のランタイムで通る。`MessageFailed.tsx` は今も import しない)。消すなら、chat-ui のソースの JSX が両方のランタイムで動くことを、例のビルド (`examples/plain-html/vite.config.js` の同じ行も) と束で確かめる。`tsconfig.json` の `paths` (ui-kit のソースを同じ React の型で読むための 7 行) は消す。
- 束 (`dist/ai-chat.bundle.js`・`.css`): ui-kit の `@import` が無くなるので、CSS は約 1.44 MB の KaTeX の字体 (`data:` の URL) と chat-ui 自身の CSS (今は 約 110 KB の `chat-ui.css`) だけ。**1 ファイルの束と CSS・単独のビルド (`pnpm build`)・tarball の検査 (`scripts/pack-packages.sh` の `exports` の検査) は、ui-kit が無くても成り立つ** (`examples/plain-html` と `example-minimal-chat` で確かめる: U1g)。Mermaid の iframe のページと束 (`mermaid` を丸ごと入れた IIFE) は束に入れない (O1-6 の案 A)。
- 資産の表: `ui-kit-assets.manifest.json`・`vendor/ui-kit/`・`pnpm.overrides` の ui-kit の行は、**この段では消さない**。`chat-admin` がまだ読むため (消すのは U2z。方針の決め)。消せないことで chat-ui の `vendor-packages.py check` が落ちないことを U1f が確かめる (chat-ui の `package.json` が ui-kit の版を書かなくなる)。CI の `UI_KIT_ASSETS_TOKEN` の step も U2z まで残る。`scripts/pack-packages.sh` の注 (「chat-ui は ui-kit を版で名指すので、取る側は ui-kit の tarball も `pnpm.overrides` する」) は U1f で直す (chat-ui の tarball は ui-kit に依存しない)。

## 7. 組み込み先に変わること (v0.2.0 の API。U4b の入力)

RAG-System が使う口 (`AIChat`・`ChatHost`・`ChatTransport`・`chatHost`・`chatSessionsApi`・`chatImagePolicy`・`chatTypes`・`jobState`・`CardBlocks`・`ToolTraceView`・`locales`・`testing/*`) の、`v0.1.0` からの変更:

| 変更 | 影響 |
| --- | --- |
| `AIChat` に `theme?: 'dark' \| 'light'` (既定 `'dark'`) | RAG-System は `ThemeProvider` の値を 1 行で渡す (渡さないと、明るいテーマでもチャットは暗の既定になる) |
| `ChatHost` に `plantUmlServer?` (Q2) | RAG-System は `ConfigProvider` の値を `useRagChatHost` に足す。足さないと PlantUML の図は出ない |
| `ChatTransport.speech.player` の型が interface (`SpeechPlayer`) | `ragSpeech.ts` が渡す `AudioPlayer` は構造で合う見込み。U4b が型検査で確かめる |
| `ShortcutProvider`・`ThemeProvider` に頼らない | RAG-System の登録簿・層とは無関係になる (チャットのダイアログは `modal` の範囲を登録しない)。**ホストの window の capture の listener は、`event.target.closest('[data-ai-chat-layer], [data-chat-keys]')` のキーを見送る** (4.2。U1c1 で `[data-chat-keys]` を足した): RAG-System の `preview.close`・Ctrl+L が対象 |
| `--chat-*` の 48 の名前は変わらない・既定が chat-ui 自身の値 (今の ui-kit と同じ) になる・祖先に書いてよくなる | RAG-System は、自分の `tokens.css` から 48 を写す CSS を書くか (チャットが自分のテーマの変更に付いてくる)、書かないか (今と同じ見た目) を選ぶ。**書く場合の名前は `CHAT_COLORS` と同じ** |
| ダイアログの層 (`data-ai-chat-layer`) は、React でも `AIChat` ごとに 1 つ (今は `<ai-chat>` だけ) | RAG-System の `inert` の重なり (ファイルビューアの上にチャットのダイアログ) は、層の外の全部が対象 |
| 層に `data-chat-theme` (`data-theme` でなく) | RAG-System が層の `data-theme` を選ぶ規則を書いていたら効かなくなる (調べた限り、RAG-System にそのような規則は無い) |
| `@sskrc/chat-ui/locales` の `resources` が `chat.ui.*` を持つ | RAG-System の `i18n.ts` の `addResourceBundle` の 2 行はそのまま。ホストの `common.*` を chat-ui のために用意する必要が無くなる |
| chat-ui の `dependencies` に Markdown の 14 が増える | `ai-chat-assets.manifest.json` を新しい版にしたあと `pnpm install` でロックに出る。`vite.config.ts` の `optimizeDeps.include` に `@sskrc/chat-ui > <package>` の行 (FX3 と同じ事情: パッケージのソースが読む CommonJS を dev で prebundle する) |
| `exports` の行 | 増減なし |

`<ai-chat>` の側の変更: `colors`・`theme`・`locale`・`host`・`transport`・`embedded`・`autofocus`・`selected-file-id` の約束は変わらない。層は要素でなく `AIChat` が持つ。

## 8. 段と進捗

状態は全部空欄。**1 つ直して検証が通るごとに ✅ を付ける** (先書きしない)。記録は段ごとに `docs/AI/prs/chat-ui-standalone-<段>-<日付>.md`。ID は AI-Router の方針の U1a〜U1h に合わせ、大きい段を枝番で分けた。

| ID | 内容 | 依存 | ★ | 🔑 | 状態 |
| --- | --- | --- | --- | --- | --- |
| U1a | 設計 (この文書)。レビューの指摘を直して確定 | - | ★ | | ✅ 2026-11-14 (`a23097c`。利用者の Q1〜Q5 の答えは `b70b462` で反映) |
| U1b | 基準を撮る (今の束の画面と寸法) + CSS を持たないロジックのコピー (`src/ui/`) と、その試験 16 ファイルの移し。chat-ui の import (19 ファイル) を内部のパスに | U1a | ★ | | ✅ (記録 (`../../prs/chat-ui-standalone-u1b-2026-11-14.md`)) |
| U1c1 | スコープ (`chatScope.module.css`) と層 (`AIChat` が持つ・`ChatPortal`)・`modalLayer.ts`・`theme` の prop・`<ai-chat>` から `ShortcutProvider`・`ThemeContext`・層を外す。**最初に実測 (11 章の M1〜M6) を行い、記録に残して、必要ならこの文書を直す**。13 章の小さな直し 2 つ (`ts` を動画から外す・`style-src` の約束を README に) も入れる | U1b | ★ | | ✅ 2026-11-14 (`504bb78`。記録 chat-ui-standalone-u1c1-2026-11-14.md (`../../prs/chat-ui-standalone-u1c1-2026-11-14.md`)) |
| U1c2 | 共有の語彙 (`chatControls.module.css`)・ダイアログ 4 つと `ConfirmDialog`・会話の一覧のドロワー・AIChat.skin.css の 10 個のグローバルなクラスを Modules に。TSX の約 27 の global クラスの使い所を置き換え | U1c1 | ★ | | ✅ 2026-11-14 (`3d0d1f6`。記録 chat-ui-standalone-u1c2-2026-11-14.md (`../../prs/chat-ui-standalone-u1c2-2026-11-14.md`)) |
| U1c3 | 重ねる・操作する部品: `MediaLightbox`・`ZoomableImage`・`ScrollArea` (M8 の測り)・`SelectMenu`・`SandboxFrame`・畳む 2 つ (`DrawerMenuButton`・`PlaybackToggleButton`。`StatusPane` は U1c2 で畳んだ) | U1c2 | ★ | | ✅ 2026-11-14 (`6f57e87`。記録 chat-ui-standalone-u1c3-2026-11-14.md (`../../prs/chat-ui-standalone-u1c3-2026-11-14.md`)) |
| U1c4 | Markdown: `ChatMarkdown` ほかへの分割・`chatMarkdown.css` (`chat-md-`)・許す class・Mermaid の色の取り出し (M7)・PlantUML の `ChatHost` の口。**Bootstrap の色は 13 章の (a) で `--chat-x-*` に写し、`!important` を外す** | U1c3 | ★ | | ✅ 2026-11-14 (`c6b348d`。記録 chat-ui-standalone-u1c4-2026-11-14.md (`../../prs/chat-ui-standalone-u1c4-2026-11-14.md`)) |
| U1c5 | 寸法の変数の置き換え (`--space-*` ほか → `--chat-x-*`、約 3,900 行の CSS と TSX の inline を機械的に)・橋 `.chat-scope`・`chatTheme.skin.css`・`aiChatElement.css` の `@import`・`ChatLayerContext` の `SCOPE_CLASS`・`useChatContainer` の撤去。`rg '@sskrc/ui-kit' apps/chat-ui/src` が (試験と設定を除き) 0 | U1c4 | ★ | | ✅ 2026-11-15 (`3d5cc93`。記録 chat-ui-standalone-u1c5-2026-11-14.md (`../../prs/chat-ui-standalone-u1c5-2026-11-14.md`)) |
| U1d | 訳の仕上げ: `chat.ui.*` へ 36 キーの移行完了・`elementLocales.ts` の `merged` をやめる・`locales.test.ts`。旧キーを chat-ui が引かない試験 | U1b (各段が自分の分を足す) | | | ✅ 2026-11-15 (`cbc0aee`。記録 chat-ui-standalone-u1def-2026-11-15.md (`../../prs/chat-ui-standalone-u1def-2026-11-15.md`)) |
| U1e | 番人の直し (9 章): `chatThemeContract`・`chatContainerGuard` と `chatContainer.test` の置き換え・`packageBoundary`・`sourceGraph`・`chatWorkspaceBoundary`・`appWords`・`examples/themeProbe.mjs`・`check.mjs`。壊して落ちることを確かめる | U1c5・U1d | ★ | | ✅ 2026-11-15 (`b79379f`。記録は U1d と同じ) |
| U1f | ui-kit への依存を消す (`package.json`・`tsconfig.json` の `paths`・Vite の設定・`eslint.config.js`・`pack-packages.sh` の注・ロック)。`README.md` (chat-ui)・`docs/chat-ui-theming.md` を新しい形に | U1e | | | ✅ 2026-11-15 (`214efaf`。記録は U1d と同じ) |
| U1g | 実画面 (dev): 束が単独で動く・3 つの配色・敵対的なホストの CSS・ホストの capture の Escape・React の組み込み (`WithChatHost`)・`example-minimal-chat`・基準との比較。**既定の暗の読めない文字 4 つ (13 章) の値を直す** | U1f | ★ | | ✅ 2026-11-15 (`92867c7`。束の check 31 件・modalLayerCheck 34 件・3 つの配色の字の最低 5.28:1。**iOS・実機・dev は見ていない**) |
| U1h | ai-chat の新しい Release `v0.2.0` (全部の版を `0.2.0` に揃える・資産の作り直し・tarball を開いて ui-kit が無いことを確かめる) | U1g | ★ | 🔑 | ✅ 2026-11-15 (v0.2.0。`34da97c`・タグ・資産 7 つ。記録 ai-chat-release-v0-2-0-2026-11-15.md (`../../prs/ai-chat-release-v0-2-0-2026-11-15.md`)) |

### 各段の骨子

**U1b 基準とロジックのコピー (★)**
- 先に、**今の束 (`pnpm build:bundle` の出力と `examples/plain-html`) の画面の基準**を撮る: 画面 (会話・承認のカード・Markdown の数式・コード・表・ダイアログ 3 つ・つまみ) のスクリーンショットと、代表の要素の計算済みの寸法 (`apps/e2e-kit` の CDP)。これが、自立したあとの「見た目が変わらない」の比べ先になる (記録に置き場を書く)。
- `src/ui/` に、3.2 で「コピー」「縮めてコピー」とした CSS を持たないもの (`useEventCallback`・`viewport`・`randomId`・`ime`・`clipboard`・`fileKind`・`speech/*`・`svgSanitize`・`previewZoomMath`・`useStagePanZoom`・`useOwnedAudioContext`・`chatTheme`・`markdown/{mathDelimiters,mermaidFrame/protocol,mermaidFrameClient,mermaidSvg,imagePolicy,remarkPipeline,remarkPlugins,sanitizeSchema}`) を、注を chat-ui の言葉に直して置く。`appWords` が止める語 (RAG-System・explorer・viewer・folder) を落とす。ui-kit の試験のうち 16 ファイル (9 章) を、対応する場所に移す。
- chat-ui の import (`@sskrc/ui-kit/hooks/useEventCallback` ほか 19 ファイル分) を `./ui/…` に書き換える。**ui-kit の CSS・部品・`ShortcutProvider` はまだ使う**: 検証は `typecheck`・`lint`・`vitest` (chat-ui 全部)。画面は変わらない。
- 範囲外: 層・キーボード・CSS・Markdown の部品・訳の書き換え (それぞれの段)。

**U1c1 スコープ・層・モーダルの層 (★)**
- 最初に**実測 (11 章の M1〜M6)** の試作を `src/ui/modalLayer.ts` と `chatScope.module.css` の最小の形で作り、`examples` のページで測る。結果を記録に書き、4.2・5 章が違っていたら、**この文書を直してから**進む。
- `chatScope.module.css` (5.1)・`AIChat` が持つ層・`ChatPortal` (層に `createPortal`)・`theme` の prop・`ChatThemeContext`・`data-chat-ui`・`modalLayer.ts` (4.2)。`<ai-chat>` は `ShortcutProvider`・`ThemeContext`・層を持たなくなり、`#theme()` の結果を prop で渡し、`colors` の変更で `repaintKey` を進める。`ChatModelMenu` の `ShortcutModalScope` を `onKeyDown` の Escape に。
- この段では、ダイアログの見た目 (`.modal-*` のクラス) はまだ ui-kit の CSS (`aiChatElement.css` の `@import`) が持つ。
- 検証: `typecheck`・`lint`・`vitest`。新しい試験: 層 (1 度だけ作る・外れたら消える・色の写し)・モーダル (4.2 の全部の約束)。

**U1c2 共有の語彙とダイアログ (★)**
- `chatControls.module.css`。TSX の `className="ui-icon-button"` ほか約 27 のクラスを置き換える。`ConfirmDialog`・`CameraCaptureDialog`・`ChatInstructionsDialog`・`ChatScoreDialog` (`StatusPane` を畳む)・`SimulationCard`・会話のドロワーを新しい層とモーダルの上に。`AIChat.skin.css` の 10 個の global な `chat-*` のクラスを Modules に (`is-stop` などの状態は `data-*` か Modules の別のクラスに)。
- 検証: `vitest`・`typecheck`・`lint`。画面の比較 (U1b の基準)。

**U1c3 重ねる・操作する部品 (★)**
- `ScrollArea` の試作を最初に (M8: スレッドの flex の配置・タッチ・ドラッグ・`READER_SCROLL_EVENT`・ダイアログの `inert` の下)。崩れるなら、`OverlayScrollbar` のコピー (層に fixed。層は `ChatPortal`) に戻し、4.4 を直す。
- `MediaLightbox`・`ZoomableImage`・`SelectMenu`・`SandboxFrame`・畳む 2 つ (`DrawerMenuButton` は `ChatHeader` へ・`PlaybackToggleButton` は `MiniAudioPlayer` へ)。

**U1c4 Markdown (★)**
- 4.5 のとおり `ChatMarkdown` を分割して作る。`chatMarkdown.css` (`chat-md-`)・許す class の表・PlantUML の `ChatHost` の口・Mermaid の色の取り出し (M7: `color-mix()` の結果を canvas で `#rrggbb` に)。Mermaid の iframe のページは入れず、`examples/plain-html` の既存の動き (ページが無いとエラーの文) を保つ。
- 検証: ui-kit から移した Markdown の試験 (`cjkEmphasis`・`mathDelimiters`・`mermaidFrameClient`・`mermaidSvg`・`svgResourcePolicy` は U1b が移した) に、**`ChatMarkdown` がないと動かない 3 つ (`mermaidFrameAnswer`・`mermaidResources`・`imagePolicy`) を U1c4 が移す** (U1b の記録の 4 章)。**Bootstrap の色の直書き 25 種類 (Q1 で名前が残った) の扱いを、U1c4 の前に決める** (記録の 6 章・9 章)。答えの Markdown の画面の比較 (数式・コード・表・注意書き・`:::note` の directive・`[[wiki]]` リンク・Bootstrap の名前の class・タスクリスト・脚注・csv の表・図の拡大。U1b が撮った基準と比べる)。

**U1c5 寸法の変数と橋の撤去 (★)**
- 機械的な置き換え (codemod): `var(--space-4)` → `var(--chat-x-space-4)` など、4.9 の対応表のとおり。TSX の inline の `var(--…)` (`ThinkingEffortSlider` ほか)・`AIChat.skin.css` の残りも。橋 (`chatTheme.skin.css` の `.chat-scope` と ui-kit の変数への既定)・`aiChatElement.css` の `@import`・`SCOPE_CLASS`・`useChatContainer` を消す。
- 検証: `rg '@sskrc/ui-kit' apps/chat-ui/src` が試験と設定以外で 0。`typecheck`・`lint`・`vitest` (番人の一部は U1e まで落ちたままでよい: その旨を記録に書き、`main` に push するのは U1e まで済んだ状態にする)。

**U1d 訳** 4.7 の表のとおり。各段が足した分と、U1d で足りない分を数え直す。検証: `vitest` (`locales.test.ts` が、chat-ui のソースの全部の `t()` のキーが ja・en の両方にあることと、ui-kit の旧キー (`common.*`・`preview.*`・`jobs.*`・`externalServices.*`) を引かないことを見る)。

**U1e 番人の直し (★)** 9 章。

**U1f 依存を消す** 6 章。検証: `corepack pnpm install` でロックを更新したあと `--frozen-lockfile`・`typecheck`・`lint`・`vitest`・`build`・`build:bundle`・`python3 -P scripts/vendor-packages.py check`・`python3 -m unittest discover -s scripts/tests`・`scripts/pack-packages.sh` (tarball の `exports` の検査と、tarball を開いて `@sskrc/ui-kit` が無いことを見る)。chat-ui の `node_modules` に `@sskrc/ui-kit` が入らない。

**U1g 実画面 (★・dev)** 方針 U1g の 5 つ (束が単独で動く・3 つの配色・ホストへの漏れ・React の組み込み・dev) に、次を足す。
- **敵対的なホストの CSS**: `examples` に、RAG-System の `index.css` に似た規則 (全部のボタンへのホバーの色・`*` のリセット・要素の型の規則・Bootstrap の reboot に似た規則) を持つページを足し、chat-ui の計算済みのスタイルが、その有無で (U1b の基準と比べて) 変わらないこと、ホストの要素の計算済みのスタイルが、チャットの有無で変わらないことを測る。
- **ホストの capture の Escape**: 4.2 の約束を、window の capture で Escape を握るホストの listener と、チャットのダイアログで確かめる。
- **基準との比較**: `--chat-*` を 1 つも書かない既定が、U1b の基準と同じ見た目 (暗・明)。3 つの配色 (`paper`・`night`・`contrast`) の AA (G6 の 411 字・最低 5.28:1 を下回らない。Mermaid の図の色の測りを足す)。
- `examples/themeProbe.mjs` の「ui-kit の色が残らない」を、「chat-ui 自身の既定の色が、アプリが全部の `--chat-*` を書いたとき 1 つも残らない」に (既定の色が、今までの ui-kit の色の役目をする: 2 つのパレットが重ならないことも測る)。
- dev の `ai-chat-dev` に束を載せるのは、親が許可したときだけ。CDP の道具は `apps/e2e-kit`。

**U1h Release `v0.2.0` (★・🔑)** 方針 U1h のとおり (全部の版を揃える・`ai-chat-release-v0.1.0-2026-11-13.md` の手順・資産の sha256・取る側が替えること)。記録の「取る側が替えること」に、7 章の表をそのまま入れる (U4b の入力)。tarball を開いて、`package.json` の `dependencies` に `@sskrc/ui-kit` が無いこと・束に ui-kit の文字列が無いことを確かめる。

## 9. 試験の移し方・番人の直し

### 9.1 ui-kit の試験 (29 ファイル・3,099 行)

| 試験 | 扱い | 理由 |
| --- | --- | --- |
| `hooks/useOwnedAudioContext` (76)・`useStagePanZoom` (79) | 移す | 部品を移したので |
| `markdown/{cjkEmphasis, mathDelimiters, mermaidFrameAnswer, mermaidFrameClient, mermaidResources, mermaidSvg, svgResourcePolicy}` (計 366) | 移す | `ChatMarkdown` の入出力は同じ |
| `markdown/imagePolicy` (102) | 移す (`isLocalImageSrc` の事例を落とす) | |
| `speech/{pickVoice, speech}` (187) | 移す (player は interface に合わせる) | |
| `utils/{ime, previewZoomMath, randomId, svgSanitize}` (378) | 移す | |
| `hooks/useModalLayer` (331) | **書き直し** | 約束が変わる (Escape は `onKeyDown`・inert の数は DOM・window の listener を持たない)。読み直して、残る約束 (焦点の出し入れ・inert の入れ子・閉じる順) を新しい試験に |
| `components/portalContainer` (240) | **捨てる** | `container` が無くなる。層の試験 (U1c1) と、`chatContainer.test.tsx` の置き換え (下) に |
| `locales/locales` (56) | chat-ui の `locales.test.ts` に合わせる | |
| `shortcuts/*` 4 ファイル (404)・`theme/{theme, themeInit}` (312)・`utils/{fileExtensions, utaformatixFormats}` (178)・`markdown/mermaidFrame/mermaidFrame` (214)・`exports.test` (76) | 捨てる | 部品を持たない / 表の写しを持たない / iframe の中の部品は入れない。`mermaidFrame.test` のうち、`protocol.ts` の `parseRenderRequest`・`parseFrameReply` の事例は `mermaidFrameClient` の試験に移す |

新しく書く試験: 層 (U1c1)・`modalLayer` (約 250 行)・`ScrollArea`・`SelectMenu`・`fileKind`・`ChatMarkdown` の許す class・Mermaid の色の取り出し。**移す約 1,290 行 + 新しい約 600 行**で、chat-ui の試験は 6,815 行から約 7,300 行になる見込み。

### 9.2 chat-ui の番人

| 番人 | 直し |
| --- | --- |
| `chatThemeContract.test.ts` | ui-kit の `tokens.css` を読むのをやめる。(1) 表 (`docs/chat-ui-theming.md`)・`CHAT_COLORS`・`chatScope.module.css` の既定・chat-ui の CSS が読む `--chat-*` の 4 つが同じ集合 (2) `--chat-*` で `CHAT_COLORS` に無いものは `--chat-x-` で始まる・`--chat-x-*` は chat-ui の CSS だけが書く (3) CSS が読む色は別名 (`--chat-x-*`) だけで、契約の名前を直に読むのは別名の 1 つの規則と `CHAT_COLORS` を使う写しだけ (4) 色の直書きが無い (Mermaid の色は、取り出す関数が色を作り、直書きの表を持たない) (5) ホストの変数名 (`--text-primary` ほか ui-kit の名前) を読まない (6) 暗の既定と明の既定が、同じ 48 を埋める |
| `chatContainerGuard.test.ts`・`chatContainer.test.tsx` | 置き換え。`chatLayerGuard`: 重ねるものは `ChatPortal` 経由だけ (`createPortal` の直使い・`document.body` への `append` の禁止)・層の定義は 1 か所。`chatLayer.test`: 層が 1 つ作られる・外れたら消える・色を写す・React でも `<ai-chat>` でも同じ |
| `packageBoundary.test.ts`・`sourceGraph.ts` | `@sskrc/ui-kit` を「入れたパッケージ」として辿る所を消す (`sourceGraphCopy.test.ts` が RAG-System の `sourceImports.ts` と揃える `specifiersOfText` は変えない)。`src/ui/` はこのパッケージの中のファイルとして辿る |
| `chatWorkspaceBoundary.test.ts` | chat-ui は `@sskrc/chat-types` 以外の自分たちのパッケージに依存しない、へ。`REPOSITORY_PACKAGES` と `vendor/ui-kit` の行は、`chat-admin` が U2 まで読むので**残す**が、「chat-ui の `package.json` が名指さない」を足す |
| `appWords.test.ts` | そのまま通ること (`src/ui/` の注にも RAG-System の語を書かない) |
| `locales/__tests__/locales.test.ts` | `kit` の `resources` を使わない形 (4.7) |
| `examples/themeProbe.mjs`・`check.mjs` | 「ui-kit の色が残らない」を「chat-ui 自身の既定の色が残らない」に。「ui-kit が重ねる 3 つ」を「chat-ui の重ねる 3 つ」に (`ScrollArea` はつまみが層でなく箱の中なので、「つまみが層に出る」を「つまみがスクローラーの箱の中で、コントラストを通る」に変える)。ホストの capture の Escape・敵対的な CSS の測りを足す |
| 新しい番人 | (a) chat-ui の CSS に `html`・`body`・`:root` を選ぶ規則・global の短いクラス名が無い (`chat-md-*`・`ai-chat`・KaTeX の層のものを除く。Q1 の Bootstrap の名前は、規則の選択子が必ず `.chat-md` で始まるものだけ許す) (b) chat-ui のソースの `onKeyDown` 以外の key の listener が無い (ESLint の規則が同じことを言う) (c) `data-ai-chat-layer` を作る所が 1 つ |

番人は「わざと壊して落ちる」ことを U1e で確かめる (例: 部品に ui-kit の変数を 1 つ書く・global のクラス名を 1 つ足す・`document.addEventListener('keydown', …)` を 1 つ足す・層を 2 か所で作る)。

## 10. 難所への対処 (調査 6 章 の 5 つ)

| 難所 | 対処 |
| --- | --- |
| 1. React での組み込みは ui-kit の 1 つのモジュールの実体を前提にしている | `ShortcutProvider`・`ThemeContext` に頼らなくなる (4.2・4.3)。モジュールの状態 (`inertCounts`・`layerRoots`・`layerDialogs`) は DOM (`data-chat-inert`・`data-chat-modal`) に持つ。**残る約束は 1 つ**: ホストの window の capture の listener が、層の中と `[data-chat-keys]` の中のキーを見送る (U4b が RAG-System に足す。`examples/modal-layer` の例にも置いた)。これを守らないホストでは、チャットのダイアログの Escape が、ホストの capture の規則を先に動かす |
| 2. RAG-System は `--chat-*` を書かない | 既定を chat-ui 自身の値 (暗・明) にし、その値は今の ui-kit のものと同じにするので、RAG-System は `theme` を渡すだけで今と同じ見た目になる (7 章)。自分のテーマの変更に付いてくるには `--chat-*` の 48 を写す CSS を書く (U4b が決める。祖先に書いてよくなった) |
| 3. グローバルな CSS の衝突 | 部品は Modules・Markdown は `chat-md-`・KaTeX は `@layer chat-vendor`・範囲内のリセットは `:where()`・ページの `*` のリセットはやめる (5 章)。逆向き (ホストの規則がチャットに届く) の代表が RAG-System の `button:hover` の規則 (2 章の 1): U4b が `[data-chat-ui]`・`[data-ai-chat-layer]` の内側を外す。U1g の敵対的なホストの測りで両方向を見る |
| 4. RAG-System の `ai-chat-assets.manifest.json` が旧 chat-ui の tarball を固定している | `v0.1.0` の tarball は、v0.2.0 を切っても変わらず (出した版は上書きしない)。RAG-System は U4b で新しい版に更新するまで、今の tarball と ui-kit 0.3.0 で動く。U1h の記録が「取る側が替えること」を持つ (7 章) |
| 5. AI-Router の管理画面と凍結した `chat/` が ui-kit 0.2.0 を読む | ai-chat の chat-ui の変更とは無関係 (`chat/` は自分の写しの chat-ui を持ち、AI-Router の管理画面は ui-kit を直に読む。どちらも ai-chat の chat-ui を読まない。確かめた)。U3 (AI-Router の管理画面) と A1 (`chat/` を消す) の仕事 |

## 11. 実測が要る点 (U1c1・U1c3・U1c4 の最初の試作で測る)

設計は読んだ実物から決めたが、ブラウザの挙動は動かして確かめる。測る道具は `apps/e2e-kit` (CDP) と `examples/plain-html`。結果は各段の記録に書き、設計が違ったらこの文書を直す。

| ID | 測ること | 設計が頼る前提 | 違ったとき |
| --- | --- | --- | --- |
| M1 | Escape: 焦点がダイアログ自身・入力欄・「テキストをクリックした後」のとき・入れ子 (確認の上のメニュー・スコアの上のライトボックス)・IME の変換中・ホストの bubble の listener (止まる)・capture の listener (見送る約束) | React の `stopPropagation` が portal の入れ物で bubble を止める | 止まらないなら、層の入れ物 (`layer`) に native の `keydown` の listener を付ける (key の listener の禁止の対象 (window・document) の外。ESLint の規則の説明に書く) |
| M2 | 焦点: 開く・閉じる・`autoFocus` の入力欄・framer-motion の `ref` の `null` の呼び・焦点を持つ要素ごと中身が消えたとき | 今の `useModalLayer` と同じ | |
| M3 | `inert` の入れ子: 2 つの `AIChat` (RAG-System のタブとプレビューの面板)・ホストの portal・最初から `inert` の要素・閉じる順・StrictMode の二重の effect。`<body>` 直下の全部を対象にすることの害 (拡張機能が足した要素・ホストの通知の領域) | `data-chat-inert` の数えが、モジュールの `Map` と同じに働く | `#root` と層に戻す (今の動作)。README の注はそのまま |
| M4 | スクロールのロック: ホストのページが縦に動くとき (plain-html)・iOS・ダイアログの背後のホイール。今の `useModalLayer` は何もしていない (RAG-System の `#root` が `position: fixed` で、文書が動かないため) | 層の背景を `overflow: auto` の全面にして `overscroll-behavior: contain` で足りる | `<html>` に、開いている間だけ (数えて) `overflow: hidden` と `scrollbar-gutter: stable` を付ける (ホストの見た目に一時的に触る。約束として README に書く) |
| M5 | 敵対的なホストの CSS: RAG-System の `index.css` と Bootstrap の reboot に似たシートの下で、chat-ui の計算済みのスタイル (U1b の基準) が変わらないこと。逆に、ホストの要素が変わらないこと | 部品の規則が詳しさ 0 の範囲内のリセットを越え、ホストの要素の型への規則は個々の部品が自分で上書きする | 越えられない所は、部品の module に値を書く (「リセットに頼らない」所を一覧にして記録する) |
| M6 | 範囲内のリセットが足りるか: `button`・`input`・`textarea`・`select`・`a`・`h1`〜`h6`・`ul`・`table`・`::placeholder`・焦点の輪・スクロール棒を隠す規則 | `base.css` の `*` と `body` と焦点の輪とスクロール棒の規則の置き換えが、要る分で足りる | 足りない規則を足す。足す先は `chatScope.module.css` に限る |
| M7 | Mermaid の色: `color-mix()` の計算済みの値を canvas の 1 ピクセルで `#rrggbb` にできるか (Chrome が `color(srgb …)` で返す)・3 つの配色で図の字が AA | canvas の読みが、sRGB の範囲の色なら誤差 1 以内で一致する | 値の出し方を変え (混ぜずに、契約の色だけを使う)・または Mermaid の色を `--chat-*` から作らず、固定の 2 つの配色に戻す (Q3 を親に戻す) |
| M8 | `ScrollArea`: スレッド (flex の子で `overflow: auto`) の配置が崩れないこと・タッチの慣性・つまみのドラッグ・`READER_SCROLL_EVENT`・ダイアログの `inert` の下のつまみ | 箱の中の `position: absolute` のつまみで足りる | `OverlayScrollbar` のコピー (層に fixed) に戻す。層は `ChatPortal` で足りる |
| M9 | 重なり: 層の `z-index` の帯 (背景 9999・ダイアログ 10000・ドロワー 900/950) が、RAG-System のファイルビューア (1000) と `over-viewer` (12000) に対して今と同じ順になること | 今の値を移すだけで同じ順 | 帯をホストが決められる口 (`--chat-overlay-z` のような契約の外の任意の変数) を足すかを親に聞く |

### 実測の結果 (U1c1、2026-11-14。記録 (`../../prs/chat-ui-standalone-u1c1-2026-11-14.md`))

| ID | 結果 | 設計の直し |
| --- | --- | --- |
| M1 | 前提どおり。React の `stopPropagation` は、層に portal したダイアログでも、ページの木の中のドロワーでも、`document`・`window` の bubble の listener を止める。`keyup` は止まらない | 4.2 に書いた |
| M2 | 前提どおり。ただし**背景を押して焦点が `<body>` に落ちると Escape が届かない** | 4.2: `focusout` で一番上のダイアログに戻す (`document.hasFocus()` のときだけ) |
| M3 | 数えは DOM の属性で足りる。ただし「`<body>` 直下は層以外の全部」では、ドロワーから開く確認が押せなかった | 4.2: 何も開いていないチャットの層は除く |
| M4 | **前提が違った**。`overflow: auto` + `overscroll-behavior: contain` の背景では、ページがスクロールする | 4.2: 「違ったとき」の案 (`<html>` に `overflow: hidden`・数え・戻す) を採った |
| M5 | 敵対的なホストでは、チャットが継ぐ字 (`font-size`・`line-height`・`font-family`) と、`button { border-radius: 0 }` が、広く届く | 記録に一覧。U1c5 で、根に字の値を書き、丸みを部品が書く |
| M6 | 範囲内のリセットで足りる (ui-kit のページ全体のリセットを外しても、2,898 要素が同じ)。例のページ自身がそのリセットに頼っていた | 5.1: リセットは U1c5 まで ui-kit の層の中。U1c5 で `page.css` に自分の必要を書く |
| M9 | 現在の層・ダイアログの `z-index`・`position` は、U1b の前と同じ (`before-standalone-zindex.json`・`default-dark` と `phone-default-dark`) | - |

## 12. 選択肢が残る判断と、親に聞くこと

**利用者の答え (2026-11-14、U1b で書き足した)**: **Q1 は「落とさない」** (推した「落とす」の逆)。**Q2 は「保つ」・Q3 は「`--chat-*` から作る」・Q4 は案 (i)・Q5 は「全部」** (推したとおり)。下の各 Q は、問いのときの記録として残す。Q1 の影響は 1・3・4.5・5.1・6・8・9 章に反映した。

利点・欠点・推奨を書き、**親が利用者に確かめる価値のあるもの**を最初に並べる。

**Q4 (最優先) ホストの window の capture の listener への約束** (O1-1 の案 B の帰結。4.2・10 章の難所 1)
- 事実: RAG-System の `preview.close` (Escape)・Ctrl+L は capture・`whenFocused: 'always'`。案 B (登録簿なし) の chat-ui は、window の capture に割り込めない。
- 案 (i) **ホストが、層 (`[data-ai-chat-layer]`) の中のキーを見送る** (RAG-System のディスパッチャに 1 条件: U4b)。chat-ui の bubble 側は自分で止める (4.2)。利点: 利用者の決め (案 B) と矛盾せず、ホストの登録簿を chat-ui が知らない。欠点: ホストが約束を守る必要がある (README と `check:example` の例で示す)。**推す**。
- 案 (ii) ホストが層とキーボードを渡す口を `ChatHost` に足す (O1-1 の案 C)。欠点: 公開の口が増え、ホストごとの実装が要る。ホストを問わない、という目的に反する。
- 案 (iii) 案 A (chat-ui が自分の登録簿を持つ) に戻す。利用者の決めに反する。登録簿が 2 本になり、チャットのダイアログの Escape でホストのプレビューが閉じる不具合 (`architecture-review-shortcuts-2026-10-18.md`) が戻る。
- 親に聞くこと: (i) でよいか (利用者に「案 B はホストの側に 1 条件の約束を足す」と伝えてよいか)。

**Q1 Markdown の落とす機能 (答え: 落とさない。残す)**: `:::` の directive・`[[wiki]]` リンク・Bootstrap の class 名 (約 100)。利点: 依存 1 つ (`remark-directive`) と `markdown.css` の約 330 行が要らず、許す class の表が短い。欠点: 今の答えに `:::note` があると文字のままになる (調べた限り、チャットの答えで使う形ではない)。**推す: 落とす**。親に聞くこと: 落としてよいか。

**Q2 PlantUML の扱い**: `ChatHost.plantUmlServer?` を足して**保つ** (RAG-System の今の動作)。欠点: 公開の型が 1 つ増え、RAG-System は `useRagChatHost` に 1 行足す。落とす案 (`plantuml` のコードブロックをコードとして出す) は、RAG-System の今の動作を失う。**推す: 保つ**。親に聞くこと: 保つか。

**Q3 Mermaid の図の色**: `--chat-*` から作る (4.5)。利点: 「色は `--chat-*` だけ」と AA の取り決めに合い、アプリの配色に図が付いてくる。欠点: canvas で色を `#rrggbb` に直す処理が要る (M7)。**推す: 作る**。M7 が通らなければ、固定の 2 つの配色 (今のインディゴ) に戻す (「データの色」として番人の例外に 1 つ足す)。親に聞くこと: 作ってよいか。

**Q5 `inert` を `<body>` 直下の全部に**: 利点: ページの本体を `#root` に入れる約束が要らなくなる。欠点: ホストの通知の領域・拡張機能が足した要素も、ダイアログが開いている間は触れない。**推す: 全部**。M3 で害が出たら `#root` と層に戻す。

**決めたこと (確認は要らないが、知らせる)**: (a) 層は `AIChat` が持つ (React でも `<ai-chat>` でも同じ形。4.2)。(b) `OverlayScrollbar` は箱の中のつまみに書き直す (M8 が崩れれば元の形)。(c) 寸法の変数は `--chat-x-*` (CSS Modules の `@value` は採らない)。(d) `theme-init.js`・テーマの保存は持たない (4.3)。(e) `SpeechSource.player` を interface に (4.6)。(f) ファイル種別は画像と動画だけ (4.8)。(g) 契約の `--chat-*` は 48 のまま、新しい色の名前は足さない (5.2)。(h) `chat-admin` は chat-ui の内部の部品を import しない (方針 O2-1 の案 A のとおり。`src/ui/` を `exports` に出さない理由の 1 つ)。

**未確認・リスク** (調査の 6 章の難所の 5 つのほかに):
- KaTeX の CSS (`.katex` の標準の名前) は、`@layer chat-vendor` に入れても global で、同じページにホストの KaTeX の CSS があると規則が重なる (同じ版なら値が同じ)。字体の `@font-face` の名前 (`KaTeX_*`) も global。測りの範囲 (M5) に入れ、害があれば、`.chat-md` の下に入れ子にする変換を足す。
- モバイルの実機 (iOS のキーボードで `100dvh` や `visualViewport` が変わる): ドロワーの高さは `top: 0; bottom: 0` にし、`--app-viewport-height` を読まなくなる。RAG-System の dev のスマホで U4b が確かめる (U1g では headless の狭い幅まで)。
- `ChatHost.plantUmlServer` と `SpeechPlayer` は、`@sskrc/chat-ui` の公開の型 (`exports` の `chatHost`・`chatTransport`) が変わるので、`apps/chat-sdk-ts`・`example-minimal-chat` の型検査が通ることを U1f が確かめる。
- コピー元の `base.css`・`markdown.css` の規則は、ui-kit の画面 (RAG-System のビューア) 向けの変更を含む (`.file-context-menu-item*`・`.vw-stage--gesture`)。使う規則だけを取り、名前をチャットの言葉にする (`vw-` と `file-context-` の語を残さない)。

## 13. U1b の後の決めと事実 (2026-11-14、親の決め)

U1b の記録 (chat-ui-standalone-u1b-2026-11-14.md (`../../prs/chat-ui-standalone-u1b-2026-11-14.md`)) の「親に聞くこと」への答えと、U1b でできた事実。

### 13.1 決めたこと

| 件 | 決め | 実装する段 |
| --- | --- | --- |
| **Bootstrap の色の直書き** (`markdown.css` の 25 種類・56 か所・64 の `!important`) | **(a)**: 意味のある色 (注意書き・バッジ・リンクなど) は `--chat-*` の別名 `--chat-x-*` に写す (`--chat-accent-*`・`--chat-warning`・`--chat-danger`・`--chat-success` ほか)。アプリの配色に付いてくる。**文字と背景の対比は AA (4.5:1) 以上を保つ** (U1b の基準では `badge bg-primary` の白字がちょうど 4.50:1)。意味の無い色 (Bootstrap の青など) は `--chat-x-*` の中立の既定にする。`!important` は、`chat-md-` の接頭辞と CSS Modules で衝突しなくなるので**できるだけ外す** (外せないものは理由を書く) | U1c4 (U1c1 は決めを書くだけ) |
| **`.ts` が動画になる** (`isVideoFile('stream.ts')` が true) | chat-ui の自前の表 `src/ui/fileKind.ts` から `ts` を動画の拡張子から外す (TypeScript のファイルを動画扱いにしない)。1 行と試験 1 行 | U1c1 (U1b のコミットの後の直し) |
| **`style-src` の約束** | 数式 (KaTeX) と図 (Mermaid) の出力のインライン `style` 属性は `style-src 'self'` の CSP で断られる。**README と `docs/chat-ui-theming.md` に、ホストが数式と図を使うなら `style-src` に `'unsafe-inline'` を許す約束を書く**。chat-ui が出力を CSSOM に直す案は採らない | U1c1 |
| **既定の暗の読めない文字 4 つ** (3.97〜4.39:1: 「Reject」の枠・カードの要約・引数の見出し・コードの言語名) | 既定の値 (暗・明) を U1g で直して AA に届かせる。U1c5 までは ui-kit と同じ値のまま写す | U1g |

### 13.2 U1b でできた事実 (1〜12 章の「見込み」の置き換え)

- **コピーしたもの**: `src/ui/` に 24 ファイル・2,128 行 (試験を除く)。試験は 21 ファイル・1,369 行 (移した 13 ファイル 1,094 行と新しい 8 ファイル 275 行)。chat-ui の試験は 75 ファイル・518 件 (U1b の前は 54 ファイル・410 件)。`check:example` は 16 件。
- **`NOT_YET_WIRED`** (`src/exports.test.ts`): まだ何からも読まれないコピーが 12 ファイル。つなぐ段が一覧にあり、つないだ段がその行を消す。`ui/chatTheme.ts` は U1c1・`ui/previewZoomMath.ts` と `ui/useStagePanZoom.ts` は U1c3・Markdown の 9 つ (`svgSanitize`・`imagePolicy`・`mathDelimiters`・`protocol`・`mermaidFrameClient`・`mermaidSvg`・`remarkPipeline`・`remarkPlugins`・`sanitizeSchema`) は U1c4。
- **基準の置き場** (`apps/chat-ui/examples/baseline/`): `capture.mjs` (撮る)・`snapshot.mjs` (ページの中で箱と計算済みのスタイルを読む)・`compare.mjs` (比べる)・`before-standalone.json` (**基準そのもの。U1b の前の chat-ui の束で撮った。上書きしない**)。7 変種・83 画面・18,285 要素。画像は `examples/out/baseline-before-standalone/` (git 無視。U1g の前に消さない)。基準に無い項目 (`zIndex`・`position` など) を足すときは、基準を撮り直さず、**U1b の前の `HEAD` (`6f1d7cc^`) を `git archive` で別の場所に出して、別のファイル (`before-standalone-zindex.json` など) に撮る**。
- **見つけたこと** (U1b の記録 6 章): 例のページの CSP は数式と図のある答えを断る (13.1 の `style-src`)・Bootstrap の色 (13.1)・`ts` (13.1)・既定の暗の読めない 4 つ (13.1)。

### 13.3 U1c1 のレビューで他の段に回したこと (2026-11-14)

**U1g (実画面)**
- `modalLayerCheck.mjs` のページ (`examples/modal-layer`) は、部品を直に置いている。**`AIChat` の実物で同じ確かめ** (層の `inert`・Escape・焦点・スクロール) を足す。
- iOS・タッチの端末で、ページのスクロールのロック (`<html>` の `overflow: hidden`) と、ダイアログの背景のタッチを確かめる (headless では確かめられない)。
- 明るいホストで `theme="light"` を渡したときの層・ダイアログの見た目 (U1c5 で `theme` が色を選ぶようになってから)。
- `scrollbar-gutter: stable` が、ページのスクロール棒が幅を取る環境 (classic scrollbar) で、後ろがずれないこと。jsdom は配置を持たず、headless Chrome の既定は幅を取らない棒 (overlay) なので、この段の確かめでは見られていない (試験は `clientWidth` を差し替えて、付ける・付けないの分岐だけを見る)。
- `<ai-chat>` でなく RAG-System の window の capture の Escape を握る listener を、例のページ (`plain-html`) にも置く。

**U4b (RAG-System)**
- window の capture の入口 (キーのディスパッチャ) に、約束の条件を足す: `event.target.closest('[data-ai-chat-layer], [data-chat-keys]')` なら見送る。**`window` だけでなく `document` の capture の listener も同じ** (README に書いた)。ブラウザのズームのキーの処理は、その前に残す。
- `theme` を `ThemeProvider` の値で `AIChat` に渡す。
- **theme を切り替えた直後にダイアログを開いて確かめる**: 層は `theme` が変わったとき・ダイアログが開いたときに色を読み直すが、ホストが `--chat-*` を書き換えただけでは見張らない (README)。
- ホストが、開いている間にチャットが `inert` にした要素へ自分で `inert` を付けると、チャットが閉じるときに外す (README の限界)。RAG-System の `inert` の使い方を調べて、重なる所が無いことを確かめる。

### 13.4 U1c2 のレビューで他の段に回したこと (2026-11-14)

**U1g (実画面)**
- `hover.mjs` が撮っていない状態の撮影: 録音中のマイク (押しっぱなしで指の下が常態。`.mic.recording`)・全部許可のチップ (`.modeChipFull`)・`:focus-visible`・`:active`・disabled の上の hover。
- **ホストの CSS に似た敵対的なページ (RAG-System の `index.css` 相当) との組み合わせの比べ。** 基準の撮影はホストの CSS を持たないページで撮るので、ホスト依存の退行 (U1c2 の `ai-tool-progress-track` の高さをホストの規則が与えていたこと) はこれでしか見つからない。
- `compare.mjs` の既定の項目に `backdropFilter`・`animationName`・`cursor`・`overflow` を足すか、全プロパティ版を置く (U1c2 のレビュー役は 398 プロパティの比べを自作し、`transform` 系のほか、差が `inert` だけだったことを確かめた)。
- iOS・タッチ・classic のスクロール棒 (U1c1 から)。
- 比べる相手: `position`・`zIndex` は `before-standalone.json` に無いので、`before-standalone-zindex.json` と、`--gap-div` を付けた撮影で比べる (`compare.mjs` の頭の注にも書いた)。

**U1d (訳)**: ui-kit のキー `preview.mute`・`preview.unmute`・`preview.audio.seekPosition`・`jobs.cancelled` がまだ ui-kit の訳に頼っている。

**U4b (RAG-System)**
- `src/index.css:39-41` の `button:hover` の例外の一覧 (`.chat-composer-icon`・`.chat-frame`・`.chat-message-action`・`.chat-mode-chip`・`.chat-model-chip`・`.chat-send-button`・`.chat-session-*`・`.chat-subagent-toggle` ほか) を、`[data-chat-ui]` と `[data-ai-chat-layer]` の内側を除く条件に替える。
- e2e が class で選んでいる箇所 (`e2e/measure-chat-weight.mjs:84-85`・`e2e/scenarios/chat.mjs` の 611・634-636・688・701・802-803・838・854・866・883-885) を aria か新しい名前に替える。
- ホストの `useModalLayer` が、チャットのスクリム (`data-chat-backdrop`) を例外と見なさなくなる点の確認。
- RAG-System の `index.css` の `.ai-tool-progress-track`・`.ai-tool-progress-bar.is-indeterminate`・`@keyframes ai-tool-progress-slide` は、チャットの `chatControls.module.css` に自前の `progressTrack`・`progressIndeterminate` ができたので、チャットのためには要らなくなる (RAG-System の他の画面が使うなら残す)。

**chat-admin (U2)**: `Dialog.tsx`・`TokensScreen.tsx`・`ScreenHead.tsx`・`App.tsx`・`PolicyFields.tsx` が ui-kit のグローバルなクラス `ui-icon-button` を今も使っている。
