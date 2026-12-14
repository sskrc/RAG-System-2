# チャットのミニ音楽プレーヤーから全画面へ、続きのまま切り替える (2026-12-15)

利用者の指示 (2026-12-15): 「AIChat のミニ音楽プレーヤーから全画面に切り替えをシームレスに」。

## 前

チャットの音のカード (`MiniAudioPlayer`) の「開く」(⤢) を押すと、エクスプローラーのプレビュー (`AudioAnalysisPlayer`) が
開くが、音は頭から・止まった状態で始まり、カードの音は鳴り続けていた (2 つが重なる)。閉じても、カードは前の場所のまま。

## 変えたこと

- **ミニプレーヤー** (`chat/MiniAudioPlayer.tsx`): ⤢ を自分のボタンにした (`expand`)。押すと、いまの場所 (秒) と鳴っていたかを
  渡し、自分は止まる。全画面が閉じると、全画面の場所を受け取って (`resume`) そこへ移り、鳴っていたなら続きを鳴らす。
- **チャットの約束** (`chatHost.ts`): `ChatAttachmentPreviewProps.playback` (`ChatPlayback`: `seconds`・`playing`・`onLeave`)。
  受け取らないアプリの画面では、前のとおり頭から始まる。
- **チャットの重ね** (`useChatFilePreview.ts`): `openAttachment(attachment, items, playback)` で受けて画面へ渡す。全画面の中で
  ほかのファイルへ移ったら、渡した音の場所は返すが、鳴らし続けはしない (見ている裏で鳴らない)。開けなかったときはその場で返す。
  `MessageAttachments`・`ChatMessage`・`ToolTraceView` の `onOpenAttachment` が 3 つ目の引数を通す。
- **RAG の画面** (`RagAttachmentPreview.tsx`): `playback` をプレビューの `openAt` (`seconds` と `handoff`) にする。
- **エクスプローラーの音のプレーヤー** (`AudioAnalysisPlayer.tsx`、`Registry` の `audio-analysis`、`previewTypes.ts` の
  `PreviewOpenAt.handoff`): `seconds` から読み (前からある `#t=`)、`handoff.playing` なら鳴らし始める (⤢ のクリックが
  ブラウザーの自動再生の決まりの「操作」になる。断られたら止まったまま、その場所で待つ)。閉じるとき、その場所と鳴っていたかを
  `onLeave` へ返す。開発時の effect の 2 度流しで早く返さないよう、返すのは片付けの後に回し、すぐ続く組み立てが取り消す。

## 確かめたこと

- `tsc --noEmit`・eslint が通る。
- 試験: `chatPieces.test.tsx` に 2 件 (大きいプレーヤーが無ければボタンも無い・押すと止まって場所と鳴っていたかを渡し、
  返された場所へ移って鳴っていたときだけ鳴らす)、`filePreviewPlayback.test.tsx` に 2 件 (画面へ渡り、閉じたときの場所が返る・
  ほかのファイルへ移った後は鳴らさずに返る)。dev のコンテナで `vitest run src/chat src/components/RagSystemChat
  src/components/FileExplorer/Viewers/Audio` の 204 ファイル・1918 件と、足した 2 ファイルが通る。
- `AudioAnalysisPlayer` の側 (実際の再生の引き継ぎ) は jsdom に音が無いので試験していない。耳で確かめるのは user-actions の U68。
  画面だけの変更なので dev の vite がそのまま出す。
