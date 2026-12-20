# チャットの「場所」を「フォルダ」と言う (2026-12-20)

利用者の指示 (2026-12-20): チャットの画面の「場所」は何のことか分からない。「フォルダ」という表記とアイコンにする。

対象は、確認なしで書き込める先を選ぶところ: 入力欄の下のチップ・その設定のダイアログ・一覧の編集・定期実行の
権限・質問のカードのフォルダを選ぶボタン。

## 変えたこと

- **語はアプリが言う**: チャットの部品は、アプリのファイルの置き場所の語 (フォルダ・エクスプローラー) を辞書に持たない
  決まり (`appWords.test.ts`・`locales.test.ts`、G3)。そのため `chat/locales/*.json` は「場所」のまま残し、アプリの語を
  `ChatHost.words` (`ChatHostWords`) で渡す道を広げた。足した語は `pickPlace`・`places*` (12)・`schedules*` (4)。
  RAG-System は `locales/{ja,en}/translation.json` の `chatHost.*` に「フォルダ」「folder」の文を置き、`RAG_CHAT_WORDS`
  がそれを渡す。
- **`hostWord` の差し込み** (`chat/hostWords.ts`): `{{name}}` だけでなく、渡した値の `{{…}}` を全部埋める
  (`{{count}}`・`{{places}}`)。値の無い `{{…}}` はそのまま。呼び出しは `{ name }` を渡す形に直した。
- **`useHostWords`** (`chat/hostWords.ts`): `say('placesChip', 'chat.places.chip')` で、アプリの語があればそれを、無ければ
  チャットの語を言う。`ChatHostContext` の無い所 (試験) ではチャットの語。チップ (`ChatComposer.tsx`)・ダイアログ
  (`ChatPlacesDialog.tsx`)・編集 (`ChatPlacesEditor.tsx`)・質問のカード (`QuestionCard.tsx`)・定期実行
  (`ChatScheduleDialog.tsx`) がこれで言う。
- **アイコン**: チップを `MapPin` から `Folder` に、選ぶボタンとピッカーを `MapPinPlus` から `FolderPlus` に。
  lucide のアイコン名の許可 (`appWords.test.ts` の `ALLOWED`) に `FolderPlus` を足した。
- **番人**: `locales.test.ts` の「部品が求める鍵」は `say('…', 'chat.…')` の後ろの鍵も読む。
  `ragChatHost.test.tsx` は `chatHost.*` の鍵の一覧と、`{{count}}`・`{{places}}` が残っていることを見る。
  `hostWords.test.ts` を足した。

変えていないもの: モデルへの説明 (`apps/backend-rs` のプロンプトや道具の説明の「場所」は、写真の撮影場所・画像の
範囲・作業場所の意味で、この語ではない)。

## 試験

- `vitest run src` (全体): 失敗は `src/__tests__/style/` の 3 件だけで、`FileExplorer.module.css` (8b1f608c で入った。
  この変更では触っていない) を指す。チャットと `RagSystemChat` の 137 ファイル・999 件は通った。
- `tsc -p tsconfig.app.json`: 2 件の誤りは `useChatComposer.ts` と `photoLiveSync.test.tsx` で、この変更では触っていない。
- 変えたファイルの eslint は通った。
