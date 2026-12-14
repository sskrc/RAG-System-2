# チャットの MIDI を録音でなくファイルとして出す (2026-12-14)

調査は `chat-midi-shown-as-recording-2026-12-14.md`。

## 方針

- `chatAttachments.ts` に `isMidiAttachment` (型が `audio/midi`・`audio/x-midi`・`audio/mid`、または名前が `.mid`・`.midi`) を足し、`mediaKindOfAttachment`・`mediaKindForFile` は MIDI を録音にしない。
- すると MIDI は普通のファイルのカードになり、開くとアプリのファイルの画面 (MIDI のプレーヤー) が出る。作文の欄の `.mid` は、文字でないので文書として先に上がる (サーバーは中身で種類を決め、`MThd` は文書)。
- サーバーは変えない (もう `document` と言っている)。

## 進捗

| # | 内容 | 状態 |
| --- | --- | --- |
| M1 | `isMidiAttachment` と、`mediaKindOfAttachment`・`mediaKindForFile` | ✅ |
| M2 | 試験 (vitest)・`tsc`・eslint | ✅ |
| M3 | commit・push、dev の vite が新しい中身を返すことを見る | ✅ |
