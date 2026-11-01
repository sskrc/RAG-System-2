# カスタム要素 `<ai-chat>` と、組み込みの口 (段 F6d、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/done/ai-router-2026-11-01.md) の F6d。前の段は F6c の [chat-ui-package-2026-11-01.md](chat-ui-package-2026-11-01.md)。

**状態: 済み (実機を除く)。実機 (人が画面を操作すること・`:hover`) は未。**

## 1. 小さな直し (F6c が範囲外で見つけたもの)

| 何 | どこ |
| --- | --- |
| `PersonDetailView` の `justify-content` の重複 3 か所。`.nameActionButton` が `justify-content: center` を持っていたが、同じ要素の `.ui-secondary-action`・`.ui-primary-action` が同じことを言っている (`styleConventions` が見つけていた)。モジュールの側から消した。見た目は同じ | `Photos/PersonDetailView.module.css` |
| `AiRouterPart.tsx` の `glass-button` (どの CSS にも無い class) は、C5a が作業ツリーで `ui-secondary-action` に直していた (未コミット)。ここでは触らず、C5a のコミットに任せた。C5a がコミットするまで、HEAD では `glass-button` のまま (`styleConventions` のこの 1 件は、作業ツリーでだけ通る) | `Config/AiBackends/AiRouterPart.tsx` (C5a) |
| `backendSource.ts` (Rust のファイルを読む試験の道具) が frontend-web・chat-ui・管理画面の 3 か所にあったのを、**ui-kit の試験用の出口 `@rag-system/ui-kit/testing/backendSource`** の 1 つにした。本番の束には入らない (どの部品からも import されない。`exports` の表の行だけが入り口)。`itemBody` (Rust の `enum` の中身を取る) は管理画面しか使わないので、管理画面の `src/api/itemBody.ts` に残した (ui-kit に置くと `unusedExports` が落ちる) | `apps/ui-kit/src/testing/backendSource.ts` |
| `backendSource` の**根を 1 つの設定にまとめた**: 既定は ui-kit の隣の `apps/backend-rs/`、ほかの場所なら環境変数 `RAG_BACKEND_SOURCE_DIR` 1 つ。D2 でリポジトリを分けたあと、Rust の読み先をどうするか (環境変数で渡す・Rust の側が型の一覧を JSON にして置く・試験を Rust の側に移す) は**決めていない。D2 に回す** | 同上 |

## 2. カスタム要素 `<ai-chat>`

`apps/chat-ui/src/aiChatElement.tsx`。`import '@rag-system/chat-ui/register'` (`register.ts`) で登録し、`<ai-chat>` を置く。名前を選ぶときは `defineAiChatElement(name)` (`@rag-system/chat-ui/element`)。React は内部で使い (`react`・`react-dom` は peer のまま)、ページは React を知らなくてよい。使い方の全部は `apps/chat-ui/README.md`。

| 何 | 決め方と理由 |
| --- | --- |
| **light DOM** | 決めたこと 3 のとおり。要素が自分に `createRoot` する |
| 属性 | `theme` (`dark`・`light`。要素に `data-theme` として付ける。ui-kit のトークンは `[data-theme]` を深さを問わず読む)・`locale` (`ja`・`en`)・`embedded`・`autofocus`・`selected-file-uuid`。`onMenuClick` (RAG-System のサイドバーを開く) は組み込む側に意味が無いので出さない |
| プロパティ | `transport` (必須。渡すまで何も描かない)・`host` (`Partial<ChatHost>`。残りは `standaloneChatHost`)・`colors` (`--chat-*` だけ。ほかの名前は警告して捨てる。CSSOM の `style.setProperty` で付ける: インラインの `style` 属性ではないので、`style-src` に `'unsafe-inline'` が無くても通る) |
| 描くとき | プロパティと属性の変更は microtask に寄せて 1 回で描く。`host` を渡したときだけ、既定とまとめた `ChatHost` を作り直す (同じ値の間は同じ object なので、チャットの hooks が変化を見ない) |
| 外れるとき | `disconnectedCallback` は microtask で `isConnected` を見て、外れたままなら `root.unmount()`。文書の中の移動 (`appendChild`) は、外れて付くのが 1 つの task の中なので、片づけない。React の unmount が、ダイアログ・キーボードの listener (`ShortcutProvider`)・`useModalLayer` の `inert` を片づける。要素自身の `MutationObserver` も外す |
| 複数 | 要素ごとに React の root・i18next の実体・`ShortcutProvider`・`ThemeContext` を持つ。キーボードの listener は要素ごとに 2 本 (捕まえ・流れ) で、取り合いにならない (各 provider は自分の scope だけを見る) |
| 要素が定義される前の代入 | `host`・`transport`・`colors` を、`connectedCallback` でもう一度、クラスの accessor を通して代入する (定義前に付いた own property が accessor を隠す、Custom Elements の定番の罠) |
| 既定の `ChatHost` (`standaloneChatHost.ts`) | 誰もサインインしていない・仕事が無い (`look` は `'gone'`)・部品は何も描かない・`simulationPage` 無し・`cardKinds` 空。**素の HTML のページは React の部品を書けない**ので、部品は既定が空でないと「`import` 1 つと HTML 1 行」にならない。`fakeChatHost` はこの上に作り直した (`look` だけ失敗にした) |
| `unsupportedTransport(overrides)`・`noSpeech` | `ChatTransport` は 20 を超える呼び出しがあり、会話の保存だけを持つアプリに全部を書かせるべきではない。全部が `ChatTransportError` で断る transport に、答えられる呼び出しだけを上書きする。断られた呼び出しは、その操作の失敗として画面に出る。`fakeChatTransport` もこの上に作り直した |
| CSS | `aiChatElement.css` が ui-kit の `index.css` (トークン・語彙・Markdown) を `global` 層に入れ、要素の `display: block; height: 100%` を層の中に置く。`shell.css` (`html`/`body` を固定の全画面にする) は入れない。ページの層なしの CSS が勝つ。`pnpm build` の `dist/chat-ui.css` にそのまま入るので、`dist/` を読むページは `<link>` 1 本で足りる。インラインの `<style>` は足さない |
| 番人 `cssLayers` | 「JS から page に届く CSS は `global.css`・vendor・skin だけ」の規則に、この 1 枚の例外 (`chat-ui/aiChatElement.tsx` が `./aiChatElement.css` を読む) を足し、ファイルの中身 (`@layer global;`・kit の `@import … layer(global)`・`@layer global { ai-chat {…} }` だけ) を別の試験で見る |

## 3. 訳

チャットの束 (`chat.*`・`media.blocked.*`) と ui-kit の束は F6c で済んでいる。F6d で足したのは、**要素が自分の訳を持つ** こと。

- `elementLocales.ts` が、ui-kit の束とチャットの束を `translation` の名前空間で 1 つにする (言語ごと。2 つの束は同じキーを持たない: `locales.test.ts` が見る)。
- 要素ごとに `i18next.createInstance()` を作り、`I18nextProvider` で渡す。**独立した実体にした理由**: (1) ページに i18next が無くても動く、(2) ページが自分の i18next を持っていても、その言語・訳に触らない、(3) 要素ごとに `locale` を持てる (1 つのグローバルの実体では、2 つの要素の言語が合わせて動く)。`react-i18next` の `useTranslation` は `I18nextProvider` の実体を読むので、部品は変えない。`initAsync: false` で同期に始め、`Suspense` が出ない。
- `locale` 属性が無ければページの `lang`、それも無ければ `en`。`locale` の変更は `changeLanguage` で、再描画は `react-i18next` が受ける。
- RAG-System が `addResourceBundle` で足す形 (`i18n.ts`) は変えていない。要素を使わない React のアプリはこれでよい。

## 4. シミュレーションのページ (F6c の決めてほしい点)

決めたとおり、**パッケージが配る**。

- `simulation-host.html`・`simulation-host.js`・`simulation-frame.html` を `apps/frontend-web/public/` から `apps/chat-ui/assets/` に `mv` した (写しは無い)。`exports` に 3 行 (`./assets/simulation-*`)。3 つは互いを**相対の名前**で呼ぶ (`simulation-host.js`・`simulation-frame.html`)。前は `/simulation-host.js` と `/simulation-frame.html` の絶対パスで、アプリのルートにしか置けなかった。ルートに置く RAG-System の挙動は変わらない。
- ページの場所は `ChatHost.simulationPage?: string` (ホストページの URL)。**既定は無い**。無ければ `SimulationCard` は「このアプリでは使えません」(`chat.simulation.unavailable`) と言い、動かす釦と枠を出さず、ソースの表示は残す。
- RAG-System は `useRagChatHost.ts` が `'/simulation-host.html'` を渡し、`vite.config.ts` の `chatSimulationPagesPlugin` が 3 つのファイルを `createRequire(import.meta.url).resolve('@rag-system/chat-ui/assets/…')` (= パッケージの `exports` 越し) で読み、ビルドでは束に `emitFile` し (`mermaidFramePlugin` と同じ形)、dev ではミドルウェアが返す。**`public/` に写さなかった理由**: `copyPublicDir: false` で、セットアップは `public/` を後から dist に hard link するので、`public/` に置くとビルドに入る道が 2 つになる。ビルドが束に入れる 1 本のほうが、パッケージの版とページが食い違わない。
- CSP の方針 (`deploy/content-security-policies.env`) は、アプリの持ち物として**値を変えていない** (ページの場所を指す注釈だけ直した)。パッケージの README に「組み込む側が 2 ページを配り、この方針を満たす」ことを書いた: ホスト・枠それぞれの方針の変数・付けるヘッダー (`X-DNS-Prefetch-Control`・`Referrer-Policy`)・**枠には `X-Frame-Options` を付けない** (不透明な origin のホストが開くため)・アプリ本体の `frame-src` を絞るならホストページを許す。
- 追随: `60-builds.sh` の本番の組み立ての印に `apps/chat-ui/assets` を足した。e2e の `checks/simulation.mjs` は読む先をパッケージにした。`simulationFrame.test.ts` は、3 つのファイルを `apps/chat-ui/assets` から読み、「パッケージが 3 つを配る・束に入る・チャットに場所を渡す・アプリの `public/` に写しが無い」を足した。`caddyFrontendPolicy.test.ts` は変更なし (Caddy が配る道は同じ)。

## 5. 組み込みの最小の例

`apps/chat-ui/examples/plain-html/`: `index.html` (`<ai-chat>` の 1 行と、インラインの script・style が無いページ。`style-src 'self'` の `<meta>` の方針つき)・`main.js` (`import '../../dist/register.js'` と `chat.transport = scriptedTransport()`)・`scriptedTransport.js` (台本で答える `ChatTransport`。`unsupportedTransport` に、会話・ターン・状態の数個だけを足す)・`vite.config.js` (最小の設定)。ビルドしたパッケージ (`dist/`) を読む。D1 (サーバー用の SDK と例) の土台。

**試験にもした** (`examples/check.mjs`、`pnpm check:example`、CI の frontend の job に足した)。パッケージをビルドし、例を `vite build` で組み、headless Chrome (e2e の `lib.mjs` の道具を借りる) で開いて、8 つを確かめる:

1. 要素が登録され、light DOM にチャットを描き、箱を埋める
2. メッセージを送ると、応答が**育つ** (3 つ以上の途中の状態を見る)
3. アプリ自身のツールの承認のカードが出て、本文が見え、承認すると続きの応答が来る
4. インラインの script・`<style>` が無い。コンソールのエラーが 0 件。ページの外への要求が 0 件。**方針が効いていること自体も確かめる** (インラインの `style` 属性が拒まれる。これが無いと、上の確かめは何も言っていない)
5. `locale`・`theme` の属性が効き (ja の入力欄・light の `--bg-color`)、訳は要素のもの
6. `colors` が効き、`--chat-*` 以外の名前は捨てる
7. 要素を 2 つ置くと互いに独立 (言語・サーバー)。片方が外れるとその分の `keydown` の listener が window から消える (ブラウザの `DOMDebugger.getEventListeners` で数える)
8. 外れた要素は何も残さず (子・`<body>` の直下・listener)、付け直すと描く

jsdom の試験 `aiChatElement.test.tsx` (15 件) は、要素そのものの約束を見る: 登録 (同じ名前を何度でも・別の名前・他が持つ名前は名指しで落ちる)・transport が無い間は何も描かない・1 task で 1 回・transport の差し替え・`locale` (ページの `lang` へのフォールバック)・`theme` (付ける・外す・ページが付けた `data-theme` は触らない)・`colors`・`host`・外れたときに listener が全部返る・移動では壊れない・複数の独立・ページの i18next に触らない・定義前の代入。

## 6. 範囲外で見つけたこと

- `e2e/checks/simulation.mjs` の `the app, its storage and its session are out of reach` は、**この段の前から落ちる** (F6b の記録と同じ: 枠が与える記憶だけのストレージの `localStorage.length` が `'blocked'` でなく `0` を返す。試験の期待が古い)。触っていない。
- e2e `checks/chat.mjs` の `thinking-window-shows-finished-row` は、ほかのブラウザや試験が走っている負荷の下で 1 回落ちた (`third.aligned`)。単独で流すと前の版・後の版とも通る。
- `docs/AI/prs/chat-ui-package-2026-11-01.md` の「残り」にあった `SimulationCard` の件は、この段で済んだ。`backendSource` の件の「決める」は D2 のまま。

## 7. C5 の削除で出た、チャット側の直し (コーディネーターの依頼)

C5 が RAG-System から AI の使用を消したので、チャットの側に残った分を消した。

- `useChatJobs.ts` の `KINDS` と `ToolTraceView.tsx` の仕事の icon から、`JobKind` に無くなった `image-generation`・`music-generation` を外した (ファイルを作る仕事は RAG-System から消えた)。`chatTypes.ts` の注釈も同じ。
- 入力中の ping を消した: `ChatTransport.reportActivity` (と `unsupportedTransport`・RAG-System の `ragChatTransport`・例の `scriptedTransport.js`)、`useChatComposer` の `activityModelId` と 4 秒の間引き、`routes.ts` の `aiChatActivity`、e2e の模擬の `/ai/chat/activity`。バックエンドの空の 200 のルートは C5 の担当が消す。
- `aiChatElement.test.tsx` の `AiStatus` から `mcp: null` を外した (型から消えた)。
- ui-kit の `tokens.css` から、未使用になった `--perf-1`〜`--perf-4` (暗い・明るい 8 行と注釈) を消した。`tokens.test.ts` が通る。

## 8. 確かめたこと

- chat-ui: `tsc` 0 件・ESLint 0 件・vitest 40 ファイル 301 件 (新規 `aiChatElement.test.tsx` 15 件・`SimulationCard` に 2 件)・`vite build` (例の check が毎回組む)。
- ui-kit: `tsc`・ESLint 0 件・vitest 207 件。管理画面: `tsc`・ESLint 0 件・vitest 27 件・`vite build`。ai-types: `tsc` 0 件。
- frontend-web: `tsc -p tsconfig.app.json` 0 件 (C5 の後)・ESLint error 0 (warning 103 は前からの数)・コンテナの `tsc -b` 0 件・vitest は 220 ファイル 1,813 件が全部通る (`styleConventions` の 2 つも通る。負荷の下で `breakpoints`・`voxParser` が 5 秒の時間切れで落ちる回があり、単独では通る)。
- 組み立て: `e2e/build.sh` で 3 ページが束に入る (`simulation-host.html`・`.js`・`simulation-frame.html`。パッケージの内容と同じ)。dev の Vite ユニットは `vite.config.ts` の変更で自分で起こし直し、3 ページと `/`・`/src/main.tsx` が 200。
- **組み込みの例**: `pnpm check:example` 8 件が全部通る (C5 の直しのあとにも流した)。
- **画面の前後の比較**: 前は F6d の直前のコミット (b9e6014b。ページの 3 ファイルは前の `public/` から足した)、後は F6d の作業ツリー。チャットの全場面 23 を暗い面で、別のポート (28910・28911) の `e2e/serve.mjs` で配り、`compare.mjs` で比べた。**20 場面は差 0**、残る 3 (`ch-embedded`・`ch-embedded-drawer`・`ch-question-mobile`) は `ui-oscroll-thumb` のつまみの位置だけ (F6c でも出た揺れ)。
- **台本** (`checks.mjs`、F6d の組み立て fa6ec1eb): `chat` は `thinking-window-shows-finished-row` 以外が全部通り (これは並んだ負荷の下で `aligned` が外れる。単独では前後とも通る)、`explorer`・`preview` は全部通り、`simulation` は上の前からの 1 件だけが落ちる。`simulation-runs-on-request` (カードが `simulationPage` の枠を開き、動かし、止める) は前後とも通る。
- 注意: 共有のスクラッチ領域に同じ名前の `dist-after` を置くと、ほかの担当が消して台本が 404 で落ちる。自分の名前の下に組んで配ること。

## 9. 残り・決めてほしいこと

- **実機は未** (人が画面を操作すること、`:hover`、モバイル)。
- **バンドラの無いページ向けの、依存まで束ねた 1 ファイル**: `dist/` の JS は ui-kit・ai-types (ソースの TS を配る) と react を外の依存として import するので、素のページが `<script type="module">` 1 本で読む形にはまだなっていない。パッケージを配る形 (D1 の SDK が土台にする例・D2 のリポジトリ分け) が決まるときに、束ねた 1 ファイル (`dist/ai-chat.bundle.js`) を作るか決めてほしい。
- 組み込みの例の check は、アプリの e2e の道具 (`apps/frontend-web/e2e/lib.mjs`) を借りている。D2 で分けたあとは、道具の写しを持つか、道具だけの小さなパッケージにするか。
- `backendSource` の読み先 (D2。上の 1)。
- `RAG-System が使う` (進捗表の F6d の行): RAG-System はチャットを部品 `AIChat` として持ち続け (`addResourceBundle` の形も同じ)、要素そのものは使わない。使うのはパッケージが配る分 (シミュレーションのページ) と ChatHost の新しい口 (`simulationPage`) だけ。要素は他のアプリのため。
