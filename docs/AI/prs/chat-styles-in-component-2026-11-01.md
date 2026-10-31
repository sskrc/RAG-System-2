# チャットの見た目を部品の中へ (段 F2、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/open/ai-router-2026-11-01.md) の F2。F1 ([chat-host-2026-11-01.md](chat-host-2026-11-01.md)) の続き。

## 何が問題だったか

チャットの見た目の半分が、アプリ全体の `src/index.css` にあった。`.chat-` の規則が 166 個 (クラス 90 種)、`@media` の中と `.chat-embedded` の下を含めて散らばっていた。残り半分は `components/AIChat/` の CSS Modules 23 個。チャットをパッケージにするとき (F6)、全体の CSS を一緒に持っていくことになる。

また、チャットが読む色の変数は、全体の変数をそのまま名指ししていて、どれを読むのかを知る場所が無かった。

## 変えたもの

| 何 | どこ |
| --- | --- |
| `index.css` の `.chat-` の規則を全部消した。静的な見た目は、描く部品の隣の CSS Modules へ | `AIChat/*.module.css` |
| `:hover` を持つ 10 種のコントロール (新しい会話・会話の行と行の操作・コピーと編集・アイコンボタン・権限チップ・モデルのチップ・送信と停止・動画のコマ・サブエージェントの行) は、モジュールに置けない (`cssModules.test.ts` が `:hover` を禁じ、`hoverFeedback.test.ts` の除外の一覧は全体のクラス名で書く) ので、1 つの `AIChat.skin.css` に、見た目ごと残した。`hoverFeedback.test.ts` はこのファイルも読む | `AIChat/AIChat.skin.css` |
| チャットが読む色の変数を 1 か所に並べた。`--chat-<名前>` が部品の外から渡す変数で、既定は全体の変数 (`--text-primary` など) を指す。`:root` と `[data-theme]` に置くので、`<body>` に出るダイアログも読め、テーマを固定した部分では解決し直される。説明は同じファイルの先頭 | `AIChat/chatTheme.skin.css` |
| チャットの CSS は、色を `--chat-*` で読む (38 種)。余白・文字の大きさ・角丸・時間・重なりの層・影は、アプリの尺度としてそのまま (説明に一覧) | `AIChat/*.css` |
| 2 つの部品が同じ見た目を使っていたものを、共有の部品にした。入力の枠 (`ComposerFrame`: 枠・殻・ボタンの列・空き・注意の行。文字の入力と通話の画面が使う)、コードと差分の枠 (`CodeBlock`・`DiffBlock`。ツールの経過と、シミュレーションのソースが使う) | `AIChat/ComposerFrame.tsx`・`CodeBlock.tsx` |
| 親の `.chat-embedded` の下にぶら下がっていた規則は、`embedded` の prop から来る状態のクラスにした (`ChatHeader` に `embedded` を足した。`ChatSessionList` は元から `alwaysDrawer` を受けていた) | `ChatHeader`・`ChatSessionList`・`AIChat` |
| 画面の台本の選び方: `.chat-message` は `[data-row-key]`、ほかのモジュールに移ったものは `[class*=…]` (クラス名の名前の部分は残る)。`.chat-subagent.is-running` は `data-status` の属性に | `e2e/`・`ChatThreadView.tsx`・`ToolTraceView.tsx` |
| 画面の台本に、エディタの Ctrl+L のチャット (閉じた時と、会話の一覧を開いた時) を足した。前は `.chat-embedded` を見る場面が無かった | `e2e/scenarios/chat.mjs` (`ch-embedded`・`ch-embedded-drawer`) |

## 判断

- **モジュールの規則は全体の層に勝つ。** そのまま移すと、前は全体の規則が勝っていた所が逆になる。比べて差が出たのは 2 か所。`.markdown-content ul` と `.markdown-content pre` が、`.chat-todo-list` と `.chat-code-source`・`.chat-diff` の余白を決めていた (チャットは必ず答えの中に出る)。前の実際の値 (下の余白 12px・リストの左 20px・コードの内側 12px) をモジュールに書いた。
- **`.ui-text-ellipsis` と同じ宣言を持つクラスは、そのクラスを足して宣言を消した** (`styleConventions.test.ts` が見る)。
- **色だけを `--chat-*` にした。** 余白などの尺度まで包むと、`dimensionScale.test.ts`・`motionAndElevation.test.ts` が `var(--space-N)` の名前で尺度を見ているので、番人と食い違う。尺度の `--chat-*` 化は F6 でパッケージの形が決まるときに考える。
- **同じ見た目の `:hover` ごと、スキンに全部入れた。** 見た目をモジュールに、`:hover` だけを全体に分けると、モジュールが勝って `:hover` が効かない。
- `focusVisible.test.ts` の「`outline: none` に理由」の失敗 (`ChatThreadView.module.css`、F1 の報告にあった件) は、理由の行を足し、入力欄 (`ChatComposer`、外側の殻が焦点の輪を描く) とあわせて例外の一覧に足した。

## 試験

- `tsc -p tsconfig.app.json --noEmit`: 0 件。ESLint (`AIChat`・`RagSystemChat`・`theme`): 0 件。
- vitest (`src/theme`・`AIChat`・`RagSystemChat`・`src/__tests__`): 408 件のうち 1 件が落ちる。`styleConventions.test.ts` の `Photos/PersonDetailView.tsx:243,254,262` (前から。範囲外)。
- 画面の前後比較: 前は着手時の HEAD (0a33a259) とその時の台本、後は作業ツリーとこの段の台本。チャットの場面 17 件に、上の 2 件を足した 19 件を、暗い・明るいで撮って (39 組) `compare.mjs` で比べた。差は `ui-oscroll-thumb` (オーバーレイのスクロールバーの位置・透明度) の 6 組 7 要素だけで、F1 でも同じ揺れが出た。ほかは要素の数も含めて差 0。スマホの幅は `*-mobile` の 6 場面を含む。
- 振る舞いの台本 `checks.mjs … chat` は `give-back` 以外が通る (`model-menu-escape-in-preview`・`hover-copy`・`voice-call`・`file-saves-into-a-folder` など)。`give-back` は着手時の HEAD のビルドでも同じ形 (行が 2 でなく 4) で落ちる。この段の変更ではないので触っていない。`checks/preview.mjs` の `text-saves-from-chat`・`chat-preview-back` は通る。

## 範囲外で気づいたこと

- `give-back` (上)。
- `styleConventions.test.ts` の `Photos/PersonDetailView.tsx:243,254,262` (インラインの `justify-content`)。F1 の報告と同じ。
- ホバーの見た目は台本の比較に出ない (計算されたスタイルを撮るだけ)。スキンの規則は元の規則をそのまま写したので、`:hover` は実機で一度見るとよい。

## 次に

- F3 (`ChatTransport`)。F6 でパッケージにするとき、`chatTheme.skin.css` と `AIChat.skin.css` をパッケージの入口から読み込む形にする。尺度 (`--space-*` など) の `--chat-*` 化もそこで決める。
