# 楽譜 (.abc) の再生が無音だったのを直した (2026-11-27)

.abc を開くと楽譜は描かれ、DAW の再生ボタンも押せるのに、音が出なかった。

## 何が起きていたか

- .abc の再生は、サーバーが描いた MusicXML (`music_score/musicxml.rs`) を `MusicXmlPlaybackService` で MIDI にして `MidiDAWPlayer` に渡す。
- サーバーの `<midi-instrument>` には `<midi-channel>` と `<midi-program>` しか無く、`<volume>` が無い。
- 変換器の `parseNumber` は、値の無いときに既定 (100) を返すつもりだった。ところが `childText` は無いと `''` を返し、`Number('')` は 0 で有限なので、音量は 0 と読まれた。
- そのため、パートの音量は 0、全部の音のベロシティは 1/127、CC7 は 0 になった。再生は動くが、聞こえない。
- 同じ穴で、`<midi-program>` の無いパートは、名前から楽器を推す道 (`inferProgramFromName`) を通らずに 0 (ピアノ) になっていた。`Number(null)` が 0 だからである。
- MuseScore などが書き出した .musicxml は `<volume>` を持つので、こちらは鳴っていた。`<volume>` の無い .musicxml は .abc と同じく無音だった。

## 変えたところ

- `apps/frontend-web/src/services/MusicXmlPlaybackService.ts`: `parseNumber` は、値が `null`・`undefined`・空白だけのとき既定を返す。
- 試験 (`MusicXmlPlaybackService.test.ts`) を 2 つ足した。
  - サーバーと同じ形の `<midi-instrument>` (音量なし) で、ベロシティ 127・CC7 127・プログラム 53 (Voice Oohs) になる。
  - `<midi-program>` の無い「Violin」のパートがプログラム 40 になる。

## 確かめ方

- 直す前に、足した 2 つの試験が落ちること (ベロシティ 1・プログラム 0) を確かめた。
- `vitest run src/services/__tests__/MusicXmlPlaybackService.test.ts src/components/FileExplorer/Viewers`: 183 ファイル・2021 件が通る。
- `tsc -p tsconfig.app.json --noEmit` と eslint は通る。
- ブラウザで実際に音が出るかは、まだ耳で確かめていない。
