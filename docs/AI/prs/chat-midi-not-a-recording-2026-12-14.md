# チャットの MIDI を録音でなくファイルとして出す (2026-12-14)

利用者の報告: 「AIChat で midi のビュワーがなぜか wav とかと同じように表示されている」。調査は `chat-midi-shown-as-recording-2026-12-14.md`、方針は plan `chat-midi-not-a-recording-2026-12-14.md`。

## 原因

サーバーは採譜の `score-1.mid` を種類 `document`・型 `audio/midi` で返す。画面の `mediaKindOfAttachment` は「`document` で型が `audio/*`」を録音とみなすので、MIDI も録音になり、`MiniAudioPlayer` (`<audio>`、MIDI は鳴らせない) で wav と同じに出ていた。作文の欄で付けた `.mid` も、`mediaKindForFile` が型 `audio/midi` を見て録音として上げていた。

## 変えたこと (`apps/frontend-web/src/chat/chatAttachments.ts`)

- `isMidiAttachment(mime, name)`: 型が `audio/midi`・`audio/x-midi`・`audio/mid`、または名前が `.mid`・`.midi`。
- `mediaKindOfAttachment` は MIDI を録音にしない。MIDI は普通のファイルのカードになり、「開く」でアプリのファイルの画面 (`Registry` の `midi` の行、`MidiDAWPlayer`) が出る。編集で添付を戻すとき (`canRestoreForEditing`) も、ほかのファイルと同じ扱いになる。
- `mediaKindForFile` も MIDI を録音にしない。作文の欄の `.mid` は文字でないので、文書として先に上がる (サーバーは中身で種類を決める)。
- サーバーは変えていない。

## 試験

- 新しい `chat/__tests__/midiAttachment.test.ts` (型・名前での見分け、サーバーから戻った MIDI は録音でなく wav・動画はそのまま、作文の欄の `.mid` は文書として先に上がる) と、`messageAttachments.test.tsx` の 1 件 (MIDI は `<audio>` にならず、開くとアプリの画面へ。wav は `<audio>` のまま)。直す前のコードでは、この 4 件が落ちることを見た。
- dev のコンテナで `rag-frontend-dev` として: `src/chat` の vitest 119 ファイル 929 件、`tsc -b --noEmit`、eslint (変えた 3 つのファイル) が通った。

## dev に入れた (2026-12-14)

- 画面だけの変更。dev の vite の開発サーバーが作業ツリーを読むので、`async-setup.sh` は流していない。vite が返す `src/chat/chatAttachments.ts` に `isMidiAttachment` があることを見た。
- 画面での見た目は見ていない (user-actions の U63 へ)。demo・lan は入れ替えていない。
