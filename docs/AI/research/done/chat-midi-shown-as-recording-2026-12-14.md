# チャットの MIDI の添付が、wav と同じ音声のプレーヤーで出る (2026-12-14)

利用者の報告: 「AIChat で midi のビュワーがなぜか wav とかと同じように表示されている」。

この文書は事実だけを書く。直し方は plan `chat-midi-not-a-recording-2026-12-14.md`。

## 道筋

- 採譜の `score-1.mid` (`music-chat-transcribe-formats-2026-12-14.md`) は、サーバーが種類 `document`・型 `audio/midi` で会話のファイルにする (`media.rs` の `kind_of` は MIDI を `Kind::Document` にし、行の `kind` は `document`)。
- 画面の `chatAttachments.ts` の `mediaKindOfAttachment` は、`document` で型が `audio/*` のものを「録音」(`audio`) とみなす (録音はサーバーが `document` と本当の型で返すため)。`audio/midi` も `audio/*` なので録音になる。
- `MessageAttachments.tsx` は録音を `MiniAudioPlayer` (`<audio>`) で出す。ブラウザの `<audio>` は MIDI を鳴らせないので、wav と同じ見た目のまま鳴らない。ファイルの画面の MIDI のプレーヤー (`MidiDAWPlayer`、`Registry` の `midi` の行、`.mid`・`.midi`) は、カードの「開く」からしか出ない。
- 送る側も同じ: 作文の欄に `.mid` を付けると、`mediaKindForFile` がブラウザの型 `audio/midi` を見て録音として先に上げる (`kind: audio`)。

## 同じ判定を使うもの

`mediaKindOfAttachment` は、編集で添付を戻すか (`restoreAttachmentForEditing`・`canRestoreForEditing`) と、先に上げた添付の要求の `kind` (`attachmentPayloads`) にも使う。
