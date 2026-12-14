# 楽譜のビュワーの「再生」(DAW) が、コード記号を鳴らさない (2026-12-14)

利用者の報告: 「楽譜のビュワーの DAW 機能がコードを再生していない」。

この文書は事実だけを書く。直し方は plan `score-daw-chord-symbols-2026-12-14.md` に書く。

## 道筋

1. ABC の楽譜 (`.abc`) をファイルの画面で開くと `AbcScoreViewer` (`Viewers/Specialized/AbcScoreViewer.tsx`) が出る。タブは「楽譜」「再生」「文字」の 3 つ (`yue2-music-features-2026-10-29.md`)。
2. サーバーが ABC を MusicXML に描く (`rag-core` の `music_score/musicxml.rs`)。コード記号 (`"Am7"` など) は、P1 (`Vocal`) の小節の中の `<harmony>` になる (`harmony_xml`: `<root>`・`<kind text="m7">minor-seventh</kind>`・`<bass>`・`7sus4` のときの `<degree>` の add 7)。サーバーが受ける 15 の質 (`notation.rs` の `QUALITIES`) は、どれも MusicXML の `kind` の名前に写る。
3. 「再生」タブは `ScorePlayback` → `MidiDAWPlayer` に、その MusicXML を `.musicxml` の名前で渡す。`MidiDAWPlayer` は `MusicXmlPlaybackService.toMidiArrayBuffer` で MIDI にしてから鳴らす。
4. `MusicXmlPlaybackService.parsePart` は小節の中の `attributes`・`direction`・`backup`・`forward`・`note` だけを読み、**`<harmony>` は読み飛ばす**。だから MIDI に和音の音は 1 つも入らず、鳴るのは旋律の `<note>` だけ。

## 見えること

- YuE2 の楽譜は、和音を音符で書かない (声は `Vocal`・`Ins` の 2 つで、どちらも単旋律。和音はコード記号だけ。`chat-transcribe-music-lead-sheet-only-2026-12-14.md`)。だから「再生」で鳴るのは旋律 1〜2 本だけで、伴奏が無い。
- `Vocal` に音符が無く、コード記号と休符だけの楽譜 (採譜の `"C"z8|…` のような、歌の無い録音のもの) では、`Vocal` のトラックは丸ごと無音になる。
- 楽譜のタブ (`ScoreView`) はコード記号を描く。チャットの楽譜の画面 (`chat/ScoreViewer.tsx`、abcjs) は描くだけで再生は無い。

## 同じ変換を通るもの

- `MusicXmlPlaybackService` は、アップロードした MusicXML (`MusicXmlViewer`) の再生にも使う。そちらの `<harmony>` も今は鳴らない。
- 採譜の `score-1.mid` (YuE2-V100 の MIDI) は、コードを文字のメタイベント (`chord C:maj`) としてだけ持ち、音符には無い。MIDI のプレーヤーでも鳴らない (この変換とは別の話)。
