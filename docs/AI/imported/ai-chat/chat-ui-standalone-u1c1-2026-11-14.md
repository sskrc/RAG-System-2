# chat-ui の自立 U1c1: スコープ・層・`modalLayer`・`theme` の prop (2026-11-14)

> **写し** (2026-11-24、Issue #1): `sskrc/ai-chat` の `docs/AI/prs/chat-ui-standalone-u1c1-2026-11-14.md` (main 1e2797ba)。このリポジトリのコードがこの名前で指すので、元のリポジトリを廃止しても読めるように取り込んだ。中の名前・パス・「このリポジトリ」は、書いた日の `ai-chat` のもの。相対リンクは元のリポジトリの中を指すので、リンクを外して行き先を文字で添えた。


方針 chat-ui-standalone-2026-11-14.md (`../plan/done/chat-ui-standalone-2026-11-14.md`) の段 **U1c1** (前の段は U1b (`chat-ui-standalone-u1b-2026-11-14.md`))。**最初に実測 M1〜M6 を行い、その結果で設計 (4.2・5.1) を直してから実装した**。層・キー・`inert`・焦点・ページのスクロールは、`modalLayer.ts` と `chatLayer.ts` に **文書の中の属性だけを状態として** 持つ形になった (モジュールの `Map` も、`window`・`document` の listener も無い)。

この段は ★ だった。設計の文書への「U1b の後の親の決め」の追記を先にコミットし (`bc12326`)、実装はレビュー役の指摘 (10 章) を直してからコミットした。

## 1. 先に言うこと: この段で「つながなかった」もの

方針の U1c1 の骨子は「`<ai-chat>` から `ShortcutProvider`・`ThemeContext`・層を外す」「`container` の 9 か所の渡しを消す」だが、**この 2 つは、ui-kit の部品を chat-ui 自身のものに替える U1c2〜U1c4 までできない**ので、残した。ui-kit の `ConfirmDialog`・`SelectMenu`・ライトボックス (`ZoomableImage` の中) は、Escape を ui-kit の `ShortcutProvider` の登録簿に持ち (登録簿が無いと Escape が効かない: `useShortcutScope` は登録簿が無いとスコープを足さない)、ui-kit の Markdown は図の色を ui-kit の `ThemeContext` から読む。外すと、`check.mjs` の「確認を Escape で閉じる」「画像の拡大を Escape で閉じる」が落ちる。

| 残したもの | どこ | 外す段 | 理由 |
| --- | --- | --- | --- |
| `<ai-chat>` の `ShortcutProvider` | `aiChatElement.tsx` | U1c3 (ui-kit の `ConfirmDialog`・`MediaLightbox`・`SelectMenu` が無くなる) | 上のとおり |
| `<ai-chat>` の ui-kit の `ThemeContext` | 同じ | U1c4 (`GrowiMarkdownPreview` が無くなる) | 図の色 |
| `useChatContainer()` と、ui-kit の部品への `container` の渡し 9 か所 | `chatLayer.ts` ほか | 部品が替わるたび 1 つずつ。U1c5 で `useChatContainer` を消す | 渡さないと、ui-kit の部品が `<body>` に描いて層の外に出る (G6 の記録の事故) |
| 層の `data-theme` (`data-chat-theme` と並べて) と、橋 `.chat-scope` を二重の詳しさに (`.chat-scope.chat-scope`) | `chatLayer.ts`・`chatTheme.skin.css` | U1c5 | ui-kit の影・寸法はテーマの `[data-theme]` の下で決まる。層が `[data-theme]` のとき、同じ要素の ui-kit のトークンの規則に橋が負けた (実測: 確認のダイアログの地とつまみの色が ui-kit の既定に戻った。二重にして直した) |
| 層の `chat-scope chat-layer` のクラス | `chatLayer.ts` | U1c5 | 橋と `display: contents` が `chatTheme.skin.css` にある |
| `chatScope.module.css` の範囲内のリセットを ui-kit の層 `global` の中に | 同じ | U1c5 | 層の外に置くと、層の中の ui-kit の規則に詳しさに関係なく勝って、表の余白が消えた (実測。下の 3.2) |
| `chatScope.module.css` に寸法 (`--chat-x-space-*` ほか) を足していない | 同じ | U1c5 | 読む所が無いうちは足さない。U1c5 が `--space-*` を置き換えるときに足す |
| 色の別名 `--chat-x-*` (48 と派生 40) は、**どこからも読まれていない** | 同じ | U1c5 | U1c5 が CSS を移す。値は `chatScope.test.ts` が、ui-kit の同じ役目の値・橋が置いていた派生と同じことを見る |
| 層・橋を使う ui-kit の部品の 5 つの `useModalLayer` (`CameraCaptureDialog` ほか) | 5 ファイル | U1c2 | 方針どおり (ダイアログを新しい層とモーダルの上に載せるのは U1c2) |

**`theme` の prop は、この段では色を選ばない**。`data-chat-theme` と `ChatThemeContext` と層の `data-theme` を決めるだけで、色はまだ ui-kit のトークン (React では組み込み先の `[data-theme]`、`<ai-chat>` では要素に付ける `data-theme`) から来る。色を `theme` が選ぶのは U1c5 で CSS を `--chat-x-*` に移したあと。README と `docs/chat-ui-theming.md` にそう書いた。

## 2. 実測 M1〜M6 (実装の前)

headless Chrome 139 (CDP)。**M1〜M4 は、`useModalLayer` の最初の形を作って、60 の確かめを持つ小さなページ (framer-motion・ポータル・ページ側の `window` の listener・ページの根・ホストのポータル・拡張機能の足した要素・最初から `inert` の要素) で測った**。初めの試行では 17 が落ち、**全部が試験のページの誤り** (自動で焦点を持つ要素の取り違え・`.click()` が焦点を動かさない・ドロワーの CSS の選択子が中の按に当たった) だった。直して 60/60。その 60 のうち意味のあるものを、`examples/modalLayerCheck.mjs` の確かめ (今は 14)にして残した (4 章)。

| ID | 測ったこと | 結果 | 設計との差 |
| --- | --- | --- | --- |
| **M1** Escape とキー | React の `stopPropagation` が、層に portal したダイアログでも、ページの木の中のドロワーでも、`document`・`window` の bubble の listener を止めるか。capture の listener は見送る約束のとおりか。焦点がダイアログ自身・欄・「文字をクリックした後」・入れ子・メニュー・IME の変換中 | **止まる** (どちらでも bubble には届かず、`window` の capture だけが聞く)。入れ子は一番上だけが閉じ、閉じたあと焦点は開いた釦に戻る。Chrome は変換中の Escape を `isComposing: true`・`keyCode: 229` で渡す (`ime.ts` が見分ける)。**`keyup` は止まらない** (ページが `keyup` で動くなら聞こえる。ui-kit も止めていなかった) | 設計どおり。**1 つ足した**: 背景を押して焦点が `<body>` に落ちると Escape が届かない (下) |
| **M2** 焦点 | 開く・閉じる・欄の `autoFocus`・framer-motion の `ref` の `null` の呼び・焦点を持つ要素ごと中身が消えたとき | 開くと焦点がダイアログへ (中の欄が先に取っていればそのまま)・閉じると元の釦へ・`motion.div` の ref は開くとき 1 回 (`null` の呼びは閉じるときだけ)・焦点を持つ釦ごと中身が消えるとダイアログへ戻る。**閉じない背景を押すと焦点が `<body>` に落ち**、そのまま Escape を押すとダイアログに届かず、ページの `keydown` に届く | **足した**: ダイアログの `focusout` (`relatedTarget` が null) で、`document.hasFocus()` のときだけ一番上のダイアログに戻す。ウィンドウを離れたときは動かさない (ブラウザの別のタブへ行くと `focusout` が来る)。ui-kit は window のキーの listener だったので要らなかった。外すと M2 の背景の確かめと `inert` の確かめが落ちる (変異で確認) |
| **M3** `inert` | 2 つの `AIChat`・ホストの portal・最初から `inert` の要素・閉じる順・StrictMode の二重の effect・拡張機能の足した要素・ドロワーから開く確認 | 数は `data-chat-inert`・順は `data-chat-modal` で、どの組み合わせも壊れず、最後に全部が戻る。最初から `inert` の要素は数が付かず、触られない。**ただし設計の文は足りなかった**: 「`<body>` 直下は層以外の全部」では、ページの木の中のドロワー (`#root` の中) から開く確認が、ドロワーが先に `inert` にした層に描かれ、**押せなかった** | **直した** (4.2): 例外は「何も開いていないチャットの層」(中に `[data-chat-modal]` が無い `[data-ai-chat-layer]`)。ダイアログを開いている別のチャットの層は後ろ (`inert`)。害 (拡張機能の要素・ホストの通知が触れない) は設計の予想どおり出るが、Q5 の取り決めのままにした |
| **M4** スクロールのロック | 層の背景を `overflow: auto` の全面にして `overscroll-behavior: contain` で足りるか (ホイール) | **足りない**。背景の上でもダイアログの上でもページが 300px スクロールした (中にスクロールするものの無い箱は、チェーンを止めない)。背景に `overflow` も `overscroll-behavior` も付けなくても同じ | **設計の「違ったとき」の案を採った**: 開いている間 `<html>` に `overflow: hidden` を付ける (ページのスクロール棒が幅を取るときは `scrollbar-gutter: stable` も)。数えは `<html>` の `data-chat-scroll-lock`・ページ自身のインラインの値は `data-chat-scroll-was` に覚えて戻す (CSSOM で付ける)。README の約束に書いた。**iOS・タッチは未確認** (U1g の dev・U4b) |
| **M5** 敵対的なホストの CSS | `default-dark` の 2,898 要素を、ホストが「Bootstrap の reboot と RAG-System の `index.css` の形」の規則 (層なし。`*{box-sizing}`・`body{font: 17px/1.7 Georgia}`・`h2..h6`・`p`・`ul`・`a{color}`・`button{border-radius:0; font: inherit; margin:0}`・`input{font: inherit}`・`table`・`code`・`:focus-visible`・`::placeholder`・`button:hover{box-shadow}`・スクロール棒) を持つページに置き、基準と比べた。2 つの組み立てで: **(a) 今の組み立て** (ui-kit の層 `global`・スコープのリセットも層の中)・**(b) 終わりの形の見積もり** (ui-kit の規則とスコープのリセットを層の外に出し、ui-kit のページ全体のリセットを外す) | (a) **同じは 36 だけ**: 2,754 が動き、1,394 の計算済みのスタイルが変わる。変わる性質の数: `lineHeight` 1,283・`fontSize` 1,024・`fontFamily` 816・`borderRadius` 278・`a` の `color` 90・見出しの `fontWeight` 39。(b) 同じは 261・2,372 が動き 1,211 が変わる (`lineHeight` 1,198・`fontSize` 999・`fontFamily` 744・`borderRadius` 182) | **設計の前提「ホストの要素の型への規則は、詳しさ 0 のリセットを越えるが、部品が自分で上書きする」のうち、部品が書いていない所が見えた**。(1) 最も多いのは、ホストの `body` から**継承する字** (`font-size`・`line-height`・`font-family`): チャットの根は `font-family` だけを決め、`font-size`・`line-height` は決めない (今も ui-kit は決めておらず、ページの値をもらっている)。ホストが `button { font: inherit }` と書くと、ボタンもそれを継ぐ。(2) `button { border-radius: 0 }` は、(a) では ui-kit の**層の中の**クラス (`.ui-icon-button` ほか) に、詳しさに関係なく勝つ。(b) でも 182 残る (部品が丸みを書かず、UA の丸みに頼る釦)。(3) `a` の色・見出しの太さ。**この段では直さない** (見た目を変える判断になる): **U1c5 で、根に字の値 (ブラウザの既定と同じ `font-size`・`line-height`・`font-weight`・`letter-spacing` ほか) を書いて、ホストの `body` から継がない**ことと、丸みを部品が書く所の一覧を、U1c2〜U1c5 の CSS の移し替えの中で決める。(b) の数は、ui-kit の規則を層の外に出した見積もりなので、チャット自身の CSS Modules が同じ詳しさで勝つ終わりの形より悪く出る (規則同士が同点になる) |
| **M6** 範囲内のリセットが足りるか | ui-kit の `base.css` から、ページ全体にかかる規則 (`*` の `margin`・`padding`・`box-sizing`・`body` の字体と地・焦点の輪の組・範囲入力の焦点・ダイアログの焦点・`::-webkit-scrollbar` の組) を**全部外し**、代わりに `chatScope.module.css` の範囲内のリセットだけ (ui-kit の層の中) を効かせて、`default-dark` を基準と比べた。例のページ自身が要るもの (`body` の `margin`・全部の `box-sizing`・字体と地) は、ページの CSS に書いた | **2,898 要素の箱と計算済みのスタイルが全部基準と同じ** (撮影の `layer` の根 13 は、層が箱を持たなくなったので無い)。文字の対比も同じ | 足りる。**例のページ自身が、ui-kit のページ全体のリセットに頼っていた** (`body` の `margin`・`box-sizing: border-box` で `height: 100vh` が収まる・`body` の地): 外すと `body` に 8px の余白が戻り、`<ai-chat>` がずれ、ページにスクロール棒が出た。これは「ページ全体に `*` を当てるのをやめる」の意図した結果で、U1c5 で例のページ (`page.css`) に、自分の必要を書く (`examples/plain-html`・`example-minimal-chat`) |

**M9 (層の `z-index` の帯)**: M9 の本体 (ホストのファイルビューアの 1000・`over-viewer` の 12000 との順) は、RAG-System の dev で U4b と U1g が確かめる (`examples` に無い)。この段では、**今の層・確認・ライトボックス・スコア・指示・カメラ・ドロワー・つまみの `position` と `zIndex` が、U1b の前と同じ**ことだけを確かめた: `STYLE_NAMES` に `position`・`zIndex` を足し、基準 `before-standalone.json` (16 の名前。上書きしない) とは別に、**`6f1d7cc^` のコードを `git archive` で別の場所に出して、同じ道具で 2 変種 (`default-dark`・`phone-default-dark`) を撮った `before-standalone-zindex.json`** (305 KiB) を置いた。そのコードで撮り直した `before-standalone.json` の 16 の名前の部分は、基準と**全部同じ**だった (道具の再現性)。この段のコードの撮り直しとの比較は、2,898 + 1,856 要素が `position`・`zIndex` を含めて同じ (差は 5 章の `layer` の根だけ)。`compare.mjs` は、二つの撮影が持つ名前だけで比べる。

## 3. 実装

### 3.1 `src/ui/modalLayer.ts` (新しい)

`openModalLayer(dialog)`・`dialogKeyDown(event, onEscape)`・`useModalLayer(onEscape?)` (`{ layerRef, onKeyDown }`)。状態は文書の中:

- 後ろの `inert` は、ダイアログから `<body>` までの兄弟 (背景 `[data-chat-backdrop]` を除く。`<body>` 直下は `script`・`style`・`link`・`template` と、何も開いていないチャットの層を除く全部)。数は要素の **`data-chat-inert`**・ダイアログは **`data-chat-modal`** (開いた順)・キーを握る間は **`data-chat-keys`**。最初から `inert` の要素は数が無いので触らない。
- 焦点は開くとき中へ (`initialFocus` で名指した欄、なければダイアログ自身。**欄の `autoFocus` は使わない**: 先に焦点を取って、戻す先が無くなる)・閉じるとき元へ (その間に利用者が外へ動いたなら戻さない。ホストの `inert` の中なら戻さない)・中身が消えて `<body>` に落ちたら一番上のダイアログへ (`MutationObserver` と、ダイアログの `focusout`)。閉じる関数は 1 回しか効かない。
- ページのスクロール: `<html>` に `overflow-x`・`overflow-y: hidden` (+ `scrollbar-gutter: stable`)。数は `data-chat-scroll-lock`。ページ自身の値は、軸ごとに値と `important` ごと覚えて戻し、開いている間にページが書き換えた値は残す。
- キーはダイアログの `onKeyDown`: **全部に `stopPropagation`**・Escape は `onEscape` (変換中は閉じない・`preventDefault` もしない。押しっぱなしの繰り返し `event.repeat` も閉じない)。
- **window・document の listener は持たない**。ダイアログの `focusout` と `MutationObserver` はダイアログ自身のもの。

`useModalLayer` は ui-kit の `(covers, { onEscape, keyboard })` から **`(onEscape?, { initialFocus? })` に**した (chat-ui は全部 `'all'`・登録簿を持たない)。返す名前は `layerRef` (`ref` という名前のプロパティは、React Compiler の lint が「レンダー中に ref を読む」と見る)。

### 3.2 層・スコープ・`theme` の prop

- **`AIChat` が層を持つ** (`chatLayer.ts` の `useChatLayer`): `<body>` に `<div data-ai-chat-layer data-chat-theme class="scope chat-scope chat-layer">`。`useState` で 1 度作り (StrictMode で 2 つにならない)・layout effect で足し・外れたら消す。根の `getComputedStyle` から `--chat-*` の 48 を写す (描くとき・`theme` が変わったとき・`repaintKey` が進んだとき・層に子が足されたとき)。**`<ai-chat>` は層を作らない**: 層・橋の `div`・`#carryOver`・`#layerWatch` を消し、`theme` と `repaintKey` を `AIChat` に渡す。React でも要素でも**同じ形の層**が 1 つ (`chatLayer.test.tsx` が比べる)。
- `ChatPortal` は層に `createPortal` するだけ。**層が `<body>` に付いてから子を出す** (`useSyncExternalStore`。層は layout effect で付くので、子の `ref` が先に走ると、ダイアログがページを `inert` にできず、焦点も入らなかった。レビューで見つかった)。`AIChat` の外で使われると (`CardBlocks`・`ToolTraceView`)、自分の層を作って描いている間だけ持つ。その層のテーマは `ChatPortal` の `theme`・なければページの `<html data-theme>`・なければ dark (前は dark に固定)。
- **`AIChat` の根**に `data-chat-ui`・`data-chat-theme`・`scope` のクラス。`ChatThemeContext` を提供 (読む側は U1c4 の Markdown)。`theme?: 'dark' | 'light'` (既定 `'dark'`)。**`repaintKey` は公開の props に無い**: 本体は `AIChatCore.tsx` (`repaintKey` を持つ。`<ai-chat>` だけが読む)・`AIChat.tsx` はそれを `AIChatProps` だけで包んだもの (`@sskrc/chat-ui/AIChat` の口)。
- **`chatScope.module.css`** (258 行、新しい): (c) 色。契約の 48 を **`--chat-x-<役目>: var(--chat-<役目>, <既定の値>)`** で読み (暗と、`[data-chat-theme='light']` の明)、橋が置いていた 40 の派生を別名から作る。**契約の名前を設定しない** (アプリは祖先にも書ける)。値は ui-kit の `tokens.css` の同じ役目の値そのまま。(b) 範囲内のリセット (`:where(.scope)` の `*`・焦点の輪・範囲入力・ダイアログの焦点・`::placeholder`・スクロール棒): ui-kit が決めていたものをそのまま (**ボタン・入力の `font: inherit` は足していない**: 見た目が変わるので、足すなら別の判断)。**(b) は ui-kit の層 `global` の中**: 層の外に置くと、層の中の ui-kit の規則 (表の `padding`・コードの余白) に詳しさに関係なく勝って余白が消えた (最初の撮り直しで 3,300 の差)。U1c5 で層を外す。
- 例のページの発見: **古い層は、`<body>` の flex の列で `gap` を 1 つ取っていた** (空の `div` が flex の子だった)。新しい層は `display: contents` で箱が無いので、`<ai-chat>` が 12px 高くなる (`<body>` が flex や grid の列のページだけ。README に書いた)。基準との比較には、撮影の道具の `--gap-div` が、同じ空の `div` を `<body>` の終わりに足す (5 章)。

### 3.3 そのほか

- `ChatModelMenu`: `ShortcutModalScope` をやめ、`handleKeyDown` に `dialogKeyDown` (Escape で「モデルの一覧なら深さの面へ戻る、なければ閉じる」・全部のキーを外へ出さない)。パネルに開いている間 `data-chat-keys`。**焦点がメニューの外の別の要素へ行ったら閉じる** (`onBlur`。`relatedTarget` が無いときは閉じない)。レビューで、Tab で出たあと Escape が効かなくなるのが見つかった。
- `src/ui/ConfirmDialog.tsx` + `.module.css` (**層を使う最小の部品**。まだどこからも読まれない: `exports.test.ts` の `NOT_YET_WIRED` に「U1c2」で載せた): `ChatPortal`・`useModalLayer`・`data-chat-backdrop`・framer-motion の `motion.div` に `layerRef`。`container`・`usePortalTarget`・ラベルの既定 (`common.*`) を持たない。`ConfirmDialog.test.tsx` が動作を確かめる。
- `ui/fileKind.ts`: **`ts` を動画の拡張子から外した** (親の決め)。`.mts` は動画のまま。試験を直した。
- `exports.test.ts`: `NOT_YET_WIRED` から `ui/chatTheme.ts` (`AIChat` が読む) を消し、`ui/ConfirmDialog.tsx` を足した。
- README・`docs/chat-ui-theming.md`: 層は `AIChat` が持つこと・`theme` の prop・「ダイアログとキーボード」の節 (`inert`・焦点・キー・ページのスクロール・印)・**ホストへの約束** (下)・**`style-src` の約束** (数式と図を答えに出すなら `'unsafe-inline'` を許す。親の決め)。
- `check.mjs`: 層を橋の `div` の下でなく層そのものとして見る (`[data-ai-chat-layer] .chat-scope X` → `[data-ai-chat-layer] X`)・「測りが ui-kit の色を見分ける」の確かめは、層ではない `data-ai-chat-layer` の `div` に語を置く (層自身が橋なので)・`colors` の変更が層に届くこと・層が 1 つで橋の `div` を持たないことを足した。
- `examples/baseline/snapshot.mjs`: `STYLE_NAMES` に `position`・`zIndex` を足した (M9)。`compare.mjs` は**二つの撮影が持つ名前だけで比べる** (古い基準 `before-standalone.json` は 16 の名前のままで、上書きしない)。

### ホストへの約束 (Q4 の広げ方)

**設計 (Q4) は「`[data-ai-chat-layer]` の中のキーを見送る」だった。足りなかった**: ページの木の中で開くダイアログ (会話の一覧のドロワー) と、ダイアログではないモデルの選びのメニューも、キーを握る (ui-kit では `modal` のスコープが握っていた) が、層の外にある。そこで **`event.target.closest('[data-ai-chat-layer], [data-chat-keys]')`** を約束にした (`data-chat-keys` は `useModalLayer` が開いている間ダイアログに、`ChatModelMenu` が開いている間パネルに付ける)。`[data-chat-ui]` 全体にしないのは、チャットを開くホストのキー (RAG-System の Ctrl+L) が、チャットの入力欄に焦点があっても効くため。**U4b が RAG-System のディスパッチャに足す条件はこの形** (設計の 4.2・10 章・7 章の表を直した)。`examples/modal-layer` の「ページの capture の listener」が、この約束を守る側の例になる (`modalLayerCheck.mjs` が、ダイアログの Escape でそれが動かず、ダイアログの外の Escape では動くことを確かめる)。

## 4. 試験と変異

chat-ui の試験は **79 ファイル・580 件** (U1b の後: 75・518。+4 ファイル・+62 件)。

| 試験 | 件数 | 見るもの |
| --- | ---: | --- |
| `ui/__tests__/modalLayer.test.tsx` (新) | 31 | `inert` の数え・`<body>` 直下の全部と、例外 (何も開いていない層)・背景・ドロワー・最初から `inert`・閉じる順・ページのスクロール・焦点 (欄が取った・消えた・背景・ウィンドウを離れたとき・一番上でないダイアログ)・Escape (最新の `onClose`・全部のキーが `window`・`document`・`body` の listener に届かない・変換中・入れ子・メニュー)・listener を持たない・**同じコードの 2 つのコピーが文書の属性だけで噛み合う** (`vi.resetModules()`)・StrictMode・アンマウントで全部戻る・`<html>` に書いた覚えが壊されても戻せる・10 章の直し (`initialFocus`・`event.repeat`・軸ごとの戻し・`focusout` の移動の途中・ホストの `inert` の中へは戻さない・閉じるのは 1 回) |
| `ui/__tests__/ConfirmDialog.test.tsx` (新) | 3 | 層に描く・名前と説明・Escape と背景で閉じる・実行中は閉じない・二重に確認しない・キーが外へ出ない |
| `__tests__/chatLayer.test.tsx` (新) | 10 | 層は 1 つで `<body>` に・StrictMode・取り外し・テーマと色の写し (描くとき・`theme`・`repaintKey`・子が足されたとき)・`ChatPortal`・**React の `AIChat` と `<ai-chat>` が同じ形の層**・既定は dark・2 つのチャットは別々の層 |
| `__tests__/chatScope.test.ts` (新) | 14 | 48 が両方のテーマで順に・契約の名前を設定しない・ui-kit の変数を読まない・値が ui-kit の `tokens.css` と同じ・派生が橋と同じ・`:where(.scope)` の下だけ・`html`/`body`/`:root` を選ばない・層 `global` の中 |
| `__tests__/chatModelMenu.test.tsx` | +4 | Escape で閉じ焦点が釦へ・キーがページに届かない・一覧から深さの面へ戻る・変換中は取らない |
| 直したもの | | `aiChatElement.test.tsx` (層・橋の見方。jsdom は子へカスタムプロパティを渡さないので、その代わりを置いた)・`chatContainer.test.tsx`・`chatContainerGuard.test.ts` (どの階層の `__tests__` も外す)・`chatThemeContract.test.ts` (`chatScope.module.css` を既定のシートとして外す。U1e が作り直す) |
| **ブラウザ** `examples/modalLayerCheck.mjs` (新。`check:example` が続けて走らせる) | 14 | 上の M1〜M4 を実ブラウザで。ページ側の `window` の capture の listener が約束を守る例・`DOMDebugger.getEventListeners` で、ダイアログが `window`・`document`・`body` に `keydown`・`keyup`・`focusout` を足さないこと |

**変異** (本物のツリーを触らず、写しの上で 1 つずつ壊した):

- **vitest 31**: `stopPropagation` を外す・`window` に `keydown` の listener を足す・`inert` を付けない・Escape で閉じない・`focusout` の戻しを外す・ページのスクロールを止めない・数を常に 1 に・最初から `inert` の要素を奪う・変換中を見ない・何も開いていない層も `inert` に・背景も `inert` に・一番上を最初のものに・`data-chat-keys` を付けない・層を `<body>` に置かない・層を毎回作る・層を外さない・テーマを層に付けない・色を写さない・`repaintKey` で読み直さない・要素が `colors` の変更を知らせない・要素が `theme` を渡さない・メニューが Escape を取らない・メニューの印を付けない・暗の既定の値を 1 つ変える・派生を変える・スコープが契約の色を設定する・リセットが `body` を選ぶ・リセットを層の外に出す・`ts` を動画に戻す・確認が実行中も Escape で閉じる・確認の背景の印を外す。**全部落ちた**。初めに生き残った 2 つ (一番上でないダイアログへ焦点を戻さない・`data-chat-keys`) は、試験が実際に見ていなかった (焦点が `<body>` に落ちていなかった・印を見ていなかった) ので、試験を直して落ちるようにした。
- **ブラウザ 10** (`modalLayerCheck.mjs`): `stopPropagation`・`focusout` の戻し・ページのスクロール・何も開いていない層・`inert` を付けない・Escape で閉じない・変換中・`data-chat-keys`・焦点を戻さない・`inert` を外さない。**10 全部落ちた** (落ちた確かめの数は 1〜12)。

## 5. 画面の比較 (基準 `before-standalone.json`)

`examples/baseline/capture.mjs` で、この段のコードを**同じ道具で撮り直し** (7 変種・83 画面・18,285 要素)、`compare.mjs` で `before-standalone.json` と比べた:

**18,202 要素の箱 (0.5 ピクセルの許容) と計算済みのスタイルが同じ。動いたもの 0・スタイルが変わったもの 0・増えたもの 0・無くなったもの 83**。無くなった 83 は全部、各画面の **`layer` の根の 1 行** (層が `display: contents` になって箱を持たなくなったので、箱として撮れない)。文字の対比・コンソール・事実 (Mermaid・KaTeX・画像・PlantUML の枠の言葉・ページの横幅) も全変種で同じ。

撮り直しに要った直しが 2 つあった (どちらも、この段のコードの欠陥か、撮影の前提の変化だった):

1. **橋の規則が、層の ui-kit のトークンの規則に負けた**: 層が `[data-theme]` と橋を同じ要素に持つと、ui-kit の `[data-theme='dark'] { --panel-bg … }` が橋の `.chat-scope { --panel-bg: var(--chat-panel-strong) }` に、同じ詳しさ・あとの順で勝ち、確認のダイアログの地 (`rgba(21,24,35,.96)` → `rgba(20,20,30,.85)`) とつまみの色が ui-kit の既定に戻った。橋を `.chat-scope.chat-scope` に (U1c5 まで)。
2. **範囲内のリセットが、ui-kit の層の外にあると勝ちすぎた**: 3,304 の差 (表・インラインのコードの `padding` が 0 に)。リセットを ui-kit の層 `global` の中へ。

さらに、**例のページの `<body>` は flex の列 (`gap: 12px`) で、古い層は空の `div` として gap を 1 つ取っていた**ため、新しい層 (箱なし) では `<ai-chat>` が 12px 高く、その下の全部が 12px ずれた。これはチャットの欠陥ではなく (層は箱を持たないのが正しい。README に、flex や grid の列の `<body>` ではそれだけ高くなると書いた)、比べ先の基準が古い層の gap を含むため。**基準と比べる撮影は `--gap-div` を付ける**: 撮影の道具が `<body>` の終わりに、基準と同じ位置の空の `div` (`baseline-gap`) を足す (`snapshot.mjs` の根ではないので、撮影の要素には入らない)。付けない撮影は、ずれだけが違いだった (ずれを除くと、上の 1 と 2 のほかの違いは無い)。

```
node examples/baseline/capture.mjs after-u1c1 --gap-div --json /tmp/after.json
node examples/baseline/compare.mjs examples/baseline/before-standalone.json /tmp/after.json
```

### `before-standalone-zindex.json` の撮り方 (再現の手順)

基準 `before-standalone.json` は 16 の名前 (`position`・`zIndex` が無い) で、上書きしない。重なりの順 (M9) の比べ先は、**U1b の前のコードを同じ道具で撮り直した別のファイル**:

1. `git archive 6f1d7cc^ apps/chat-ui | tar -x -C <別の場所>` で、U1b の前の `apps/chat-ui` を出す。`<別の場所>/apps/chat-ui/node_modules` は、本物の `node_modules` への symlink にする。`<別の場所>/apps/e2e-kit` は本物の写し。`examples/out/mermaid-frame` (Mermaid の frame の組み立て。キャッシュ) も写す。
2. **U1b の道具をその上に重ねる**: `examples/baseline/*.mjs` (`capture.mjs`・`snapshot.mjs`・`compare.mjs`) と `examples/themeProbe.mjs`、そして **`examples/plain-html/scriptedTransport.js` (Markdown の答えの台本 `show me a rich answer` を持つ、U1b のコミット `6f1d7cc` に入った版。`6f1d7cc^` のものには無い)**。`page.css` は `6f1d7cc` のものと同じ (変えない)。
3. `--gap-div` は**付けない** (その時代の層は、自分で空の `div` として gap を取る。付けると 12px 低くなる)。`node examples/baseline/capture.mjs <名前> --only default-dark --json <ファイル>` と `--only phone-default-dark` を、それぞれ撮り、2 つの `variants` を 1 つの JSON に束ねた (1 要素 1 行の形)。
4. 検算: そのコードで撮った 16 の名前の部分は、`compare.mjs` で `before-standalone.json` と**全部同じ** (2 変種・4,776 要素)。

## 6. 検証

機械は、他のセッションの cargo・chrome で負荷平均が 11〜35 だった。重いコマンドは `flock /tmp/claude-heavy.lock systemd-run --user --scope -p MemoryMax=6G -p MemorySwapMax=0` で包んだ (単独のファイルの vitest と tsc・eslint は、`MemoryMax` だけで包んで、ロックを待たずに走らせた)。

| 確かめたこと | 結果 |
| --- | --- |
| chat-ui の `typecheck`・`lint` | 通る (0 件) |
| chat-ui の `vitest` | **79 ファイル・580 件が通る** (前: 75・518) |
| chat-ui の `build`・`build:bundle` | 通る。束は `ai-chat.bundle.js` 3,330 KB (同じ)・`.css` 1,582 KB (前 1,571 KB: `chatScope.module.css` の分) |
| `pnpm check:example` | **`check.mjs` 17 件 (前 16。層の確かめを 1 つ足した) と、新しい `modalLayerCheck.mjs` 14 件、全部通る** |
| chat-admin の `typecheck`・`vitest` | 通る (8 ファイル・34 件) |
| chat-sdk-ts の `typecheck`・`vitest` | 通る (10 ファイル・105 件) |
| `scripts/pack-packages.sh` (空のディレクトリへ。`UV` に uv 0.13.1) | 直したあとにもう一度通した。`exports` の検査が通り、`@sskrc/chat-ui` の tarball は 2.1 MB で、`modalLayer.ts`・`ConfirmDialog.tsx`・`chatScope.module.css` が入る。**crates の包みも通った** (別の子 RS5 の作業ツリーの変更があっても) |
| `python3 -P scripts/vendor-packages.py check` | OK |
| `python3 -P scripts/hashed-locks.py --uv <uv 0.13.1> check` | 通る (PATH の `uv` は 0.11.19) |
| `python3 -m unittest discover -s scripts/tests` | 66 件が通る |
| `python3 -P scripts/check-doc-links.py`・`check-code-doc-refs.py` | 通る (22 ファイル・リンク切れ 0・コードが名指す文書は全部ある。RS5 の記録は、もう書かれていた) |
| 画面の比較 | **直したあとの全部のコードで撮り直した** (`--gap-div`): 7 変種・83 画面・18,285 要素が基準と同じ (差は `layer` の根の 83 行だけ。5 章)。`position`・`zIndex` も `default-dark`・`phone-default-dark` で同じ (比べた名前は 18) |
| 変異 | vitest 63 (31 + 32)・ブラウザ 17 (10 + 7)、全部落ちる (4 章・10 章) |

**この段で触らなかったもの**: `ai-router`・RAG-System・ui-kit・dev のコンテナ・タグ・Release・`pnpm-lock.yaml`・ルートの README・`ci.yml`・RS5 の作業 (`apps/backend-rs`・`setup/`・`deploy/`・`docs/` の RS5 の文書)。進捗表 (`chat-ui-standalone-2026-11-14.md` の 8 章) の U1c1 に ✅ は付けていない。

## 7. U1c2 以降に送ること

- **U1c2**: 5 つのダイアログ (`CameraCaptureDialog`・`ChatInstructionsDialog`・`ChatScoreDialog`・`SimulationCard`・会話のドロワー) を `useModalLayer` (chat-ui の) に。背景に **`data-chat-backdrop`** を付ける (付けないと、後ろのダイアログの背景が `inert` になり、押して閉じられない)。ドロワーは `[data-chat-keys]` を `useModalLayer` が付けるので、約束はそのまま効く。`ConfirmDialog` を `ChatSessionList` に (`ui/ConfirmDialog.tsx` は出来ている。ラベルの既定は持たないので、呼び手が `chat.ui.*` の訳を渡す)・`NOT_YET_WIRED` から外す。
- **U1c3**: ui-kit の `ConfirmDialog` が無くなり、`MediaLightbox`・`SelectMenu` を置き換えたら、`<ai-chat>` の `ShortcutProvider` を外す。`ScrollArea` の試作 (M8) では、つまみを箱の中にするので、**ダイアログの `inert` の下にもつまみが残らない**。M9 の比べ先は `before-standalone-zindex.json` (`default-dark`・`phone-default-dark`)。`ScrollArea` はつまみを箱の中に置くので、`.ui-oscroll-thumb` の行の `position`・`zIndex` だけは変わるはずで、ほかの行は変わらないことを確かめる。
- **U1c4**: ui-kit の Markdown が無くなったら `<ai-chat>` の `ThemeContext` を外し、図の色を `ChatThemeContext` から取る。
- **U1c5**: `useChatContainer`・層の `data-theme`・`chat-scope chat-layer` のクラス・橋の二重の詳しさ・`chatScope.module.css` の `@layer global` の包み (`chatScope.test.ts` の「層の中」の確かめも)・`--chat-x-*` の寸法を足す。**「`theme` が色を選ぶ」のはここから**。
- **U1e**: `chatThemeContract.test.ts`・`chatContainerGuard.test.ts`・`chatContainer.test.tsx`・`check.mjs` の window の `keydown` の listener を数える確かめ (「2 つ目の要素が listener を足す」は、`ShortcutProvider` の分で、U1c3 のあとは逆になる)。
- **U1g**: `modalLayerCheck.mjs` のページに、実際の `AIChat` を置いて同じ約束を確かめる (今は部品を直に置いている)。ホストの Escape (capture) を例のページ (`plain-html`) にも置く。iOS・タッチの端末でスクロールのロックを確かめる。敵対的なホストの測り (M5)・M6 の「ホストのページのリセットの代わり」(下の 9 章)。
- **U4b (RAG-System)**: 約束の条件は `event.target.closest('[data-ai-chat-layer], [data-chat-keys]')` (3.3)・`theme` を `ThemeProvider` の値で渡す・層の `data-theme` を選ぶ規則は無いが、層は `data-chat-theme` になる。

## 8. 親の決め

最初の報告の問い 7 つへの親の決め: 1 (段ごとに外す)・2 (ホストへの約束を `[data-chat-keys]` まで広げる)・3 (M5 の字の継承は U1c5)・5 (`keyup` は止めない)・6 (層が箱を持たない) は**了承**。4 (ページのスクロールのロック) は条件付き (軸ごとに値と `important` を覚えて戻す・ホストが書き換えた値は残す・実ブラウザの確かめ・iOS は未確認のまま記録) で、7 (`AIChat` の外の `ChatPortal`) は**取り下げて直す**: どちらも 10 章で直した。

## 9. 見られなかったこと (U1g の実ブラウザ・U4b の実機に回すもの。設計の 13.3 にも書いた)

- **iOS・タッチの端末**でのページのスクロールのロックと、背景のタッチ。headless では確かめられない。
- **`scrollbar-gutter: stable` が、classic のスクロール棒の環境で後ろをずらさないこと**。headless Chrome の既定は幅を取らない棒 (overlay) で、jsdom は配置を持たない。試験は `clientWidth` を差し替えて、付ける・付けないの分岐だけを見る。
- `focusout` の `document.hasFocus()` が、ウィンドウを離れるとき**先に偽になる**順序は、Chrome 139 でだけ確かめた (Firefox・Safari は未確認)。
- `inert` を持たないブラウザ (iOS 15.4 より前など)。ui-kit も同じ前提だった。
- ホストが、開いている間にチャットが `inert` にした要素へ自分で `inert` を付ける場合 (閉じるときにチャットが外す。README の限界)。RAG-System の使い方は U4b が調べる。
- `AIChat` の実物でのダイアログ全体の動き (`modalLayerCheck.mjs` のページは部品を直に置く)。U1g。
- 明るいホストでの `theme="light"` の層の見た目 (U1c5 で `theme` が色を選んでから)。

## 10. レビュー役の指摘への対応

レビュー役の再現 (実 Chrome か jsdom) に基づく 6 つの直しと 6 つの小さな点。**試験を足し、直した所ごとに 3 つ以上の変異で落ちることを確かめた**。

| # | 指摘 | 直し | 試験 | 変異 |
| --- | --- | --- | --- | --- |
| 1 | `autoFocus` の欄を持つダイアログは、閉じても焦点が開いた釦に戻らない (欄が ref より先に焦点を取り、「元の要素」がその欄になった) | `useModalLayer(onEscape, { initialFocus })`・`openModalLayer(dialog, initialFocus)`。欄が先に焦点を取っていたときは、戻す先を持たず何も戻さない。**欄に `autoFocus` を使わない**ことを README と設計 4.2 に書いた | `modalLayer.test.tsx` に 4 件 (名指した欄で始まり釦へ戻る・フックで StrictMode でも・先に取られたら何も戻さない・欄へは戻さない)。`modalLayerCheck.mjs` に、欄で始まるダイアログを閉じたあと焦点が開いた釦にあることを足した | 4 つ (名指しを無視・戻す先を持たない・フックが渡さない・欄へ戻す) |
| 2 | Escape の自動リピート (`event.repeat`) で、入れ子のダイアログが続けて全部閉じる | `dialogKeyDown` は繰り返しを無視する (`stopPropagation`・`preventDefault` までは行う)。モデルのメニューも同じ関数なので同時に直る | `modalLayer.test.tsx` に 1 件。ブラウザの確かめは、CDP の `autoRepeat` で押しっぱなしの繰り返しを送り、確認の下のダイアログが閉じないことを見る | 3 つ (繰り返しを見ない・止める前に return・`preventDefault` の前に return) |
| 3 | `AIChat` の外の `ChatPortal` は、`inert` も焦点も逃し、テーマは dark に固定 | `ChatPortal` は層が `<body>` に付いてから子を出す (`useSyncExternalStore`)。自分の層のテーマは `ChatPortal` の `theme`・なければ `<html data-theme>`・なければ dark。`AIChat` の中の層にも同じ待ちを入れた | `chatLayer.test.tsx` に 2 件 (層の中・自分の層で、最初の描画から開いているダイアログが、ページを `inert` にし、焦点を取り、閉じると開いた要素へ戻す。テーマは 3 通り) | 5 つ |
| 4 | `lockPageScroll` が、ホストの `<html style="overflow-y: scroll">` を壊す (短縮形を読んで片方だけの値が空になり、戻すときに消えた) | `overflow-x`・`overflow-y` を別々に値と `important` ごと覚えて戻す。開いている間にホストが書き換えた値は残す。壊されたメモは捨てて何も戻さない | `modalLayer.test.tsx` に 2 件 (軸ごと・`important`・書き換え・`<html style>` の文字列)・分岐 (`scrollbar-gutter`) の件。ブラウザの確かめを 1 件足した | 5 つ (書き換えを上書き・`important` を戻さない・軸を失う・書かなかった値が残る・gutter を常に) |
| 5 | `ChatModelMenu` は、Tab で外へ出たあと Escape が効かない | 焦点が anchor の外の別の要素へ行ったら閉じる (`onBlur`。`relatedTarget` が無いときは閉じない)。設計 4.4 に、この案を採った理由と、`data-chat-keys` を付け続ける案を採らない理由を書いた | `chatModelMenu.test.tsx` に 1 件 (中では閉じない・どこへも行かないなら閉じない・外へ行けば閉じ、印も消える) | 3 つ |
| 6 | `chatThemeContract` が `chatScope.module.css` を丸ごと外したので、リセット部分の色の直書きを誰も見ない (`outline` を `#ff0000` にしても全部通った) | `chatScope.test.ts` に、パレット (3 つのブロック) を除いた残りが色を直書きしないこと・`--chat-x-` 以外の変数 (ui-kit の色・`--space-*` などの寸法) を読まないことを足した | 2 件。さらに (N09) リセットの `margin`・`padding`・`box-sizing` の値 | 7 つ (輪・スクロール棒・`::placeholder` の直書き・ui-kit の変数・寸法の変数・`margin`・`box-sizing`) |
| 7 | `compare.mjs` が、共通でない名前を黙って無視する | 比べた名前の数と、無視した名前を 1 行出す。**第 2 の撮影に無くなった名前は差として数える** (第 1 の撮影に無い新しい名前だけが正当な見送り) | 手で確かめた (両方向) | - |
| 8 | `before-standalone-zindex.json` の再現の記録が足りない (U1b の `scriptedTransport.js` が要る・`baseline-gap` を外す必要) | `capture.mjs` の空の `div` を `--gap-div` の opt-in にした (基準を作るとき、つまり層に箱があった時代のコードには要らない)。5 章に再現の手順を書いた | - | - |
| 9 | README に、層が箱を持たず flex/grid の列のページで `<ai-chat>` が高くなる 1 文が無い。記録の「README の『層は箱を持たない』どおり」は嘘 | README の「ダイアログとキーボード」に足し、記録の文を直した | - | - |
| 10 | `[data-ai-chat-layer] { --chat-… }` をスタイルシートに書いても、層のインラインの写しに負ける | README に 1 行 (ダイアログの色を変えるにはチャットの箱に書く) | - | - |
| 11 | `repaintKey` (`@internal`) が公開の型に残る | 本体を `AIChatCore.tsx` に (`repaintKey` を持つ。`<ai-chat>` だけが読む)。`AIChat.tsx` は `AIChatProps` だけで包んだもの (`exports` の口) | 型検査・既存の試験 | - |
| 12 | `openModalLayer` の閉じる関数を 2 回呼ぶと、別のダイアログの数を減らす | 1 回しか効かない | `modalLayer.test.tsx` に 1 件 | 1 つ |
| Q4 | README のホストへの約束の文言 | capture の listener は `window` だけでなく `document` にもあること・`keyup` を止めないので Escape で閉じたあと焦点が戻ったホストの要素に届くこと・ホストが同じ要素に後から `inert` を付けると閉じるときに外す限界、を足した | `appWords.test.ts` は通る | - |
| N01 | `focusout` の `relatedTarget === null` の条件だけが試験で守られていない | **条件を外す簡単化を試みたら、実 Chrome の `modalLayerCheck.mjs` が落ちた**: ブラウザは `focusout` の間 `<body>` を active にし、microtask は新しい要素が焦点を取る前に走るので、ダイアログの中の別の釦を押したのに、焦点を取り返した。条件を戻し、理由をコードに書いた | `modalLayer.test.tsx` に、移動の途中 (`activeElement` が `<body>`・`relatedTarget` が要素) では取り返さず、どこへも行かないなら取り返す件 | 3 つ |
| N02 | 閉じるときの `!returnFocus.closest('[inert]')` が試験で守られていない | 試験を足した (ホストが `inert` にした中の要素へは戻さない) | 1 件 | 1 つ |
| N04 | `scrollbar-gutter` は jsdom で検証されない | `clientWidth` を差し替えて分岐 (付ける・付けない) を試験にした。**配置への効き方は見られなかった** (9 章) | 1 件 | 1 つ |
| N09 | `box-sizing` のリセット | `chatScope.test.ts` にリセットの 3 つの値の件 | 1 件 | 2 つ |

変異は、写しの上で 1 つずつ: vitest は前の 31 (全部落ちる) に、今回の 32 を足した (32 全部落ちる。初めに生き残った 1 つは、試験が欄へ戻すことを見分けていなかったので、試験を直した)。ブラウザは前の 10 に、今回の 7 (名指しを無視・戻す先を持たない・欄へ戻す・繰り返し・書き換えの上書き・軸を失う・`important` を戻さない) を足し、全部落ちる。
