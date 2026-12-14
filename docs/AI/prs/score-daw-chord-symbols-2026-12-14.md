# 楽譜の「再生」でコード記号を鳴らす (2026-12-14)

利用者の報告: 「楽譜のビュワーの DAW 機能がコードを再生していない」。調査は `score-daw-chord-symbols-silent-2026-12-14.md`、方針は plan `score-daw-chord-symbols-2026-12-14.md`。

## 原因

サーバーは ABC のコード記号を MusicXML の `<harmony>` に書くが、「再生」タブが使う MusicXML → MIDI の変換 (`services/MusicXmlPlaybackService.ts` の `parsePart`) は `<note>` などしか読まず、`<harmony>` を捨てていた。YuE2 の楽譜は和音を音符で書かないので、鳴るのは旋律だけだった。

## 変えたこと (`apps/frontend-web/src/services/MusicXmlPlaybackService.ts`)

- `parsePart` が `<harmony>` (と `<offset>`) を読み、パートの小節の頭と終わり (休符も含めて進んだ所) も返す。打楽器のパートのものは使わない。
- `harmonyKeys`: 根音 (`root-step`・`root-alter`) を C3〜B3 に置き、`<kind>` の音程 (`KIND_INTERVALS`、MusicXML の 25 の kind。知らないものは長三和音) を積み、`<degree>` の add・alter・subtract を当て、`<bass>` (無ければ根音) を C2〜B2 に足す。サーバーの `7sus4` (`suspended-fourth` に add 7) もこれで読める。`kind` が `none` (N.C.) はそこで止める。根音の無いものは使わない。
- `chordNotes`: どのパートのものも時刻でまとめ (同じ時刻は 1 つ)、次の記号か楽譜の終わりまで鳴らす。小節ごとに弾き直す (ピアノの音が消えないように)。
- 記号が 1 つでもあれば、トラック `Chords` (ピアノ program 0、どのパートも使っていない通道、音量 0.7・強さ 0.6) を足す。DAW では 1 本の列になり、ミュート・ソロできる。記号の無い楽譜の MIDI は前と同じ。
- 旋律が無くコード記号と休符だけの楽譜 (歌の無い録音の採譜) も、和音が鳴る (前は「鳴らせる音符が無い」で止まった)。
- アップロードした MusicXML (`MusicXmlViewer`) も同じ変換を通るので、そちらのコード記号も鳴るようになった。伴奏を音符で書いた編曲では和音が重なるので、`Chords` の列をミュートする。

## 試験

- `services/__tests__/MusicXmlPlaybackService.test.ts` に 5 つ: 記号と休符だけの楽譜が別のトラックで鳴り小節ごとに弾き直す・サーバーの形の `7sus4`・分数コード・♭の根音の `m7`・小節の中での和音の変わり目と N.C.・旋律は前と同じで 2 つのパートの同じ記号は 1 回・記号の無い楽譜は前と同じ。XML は `music_score/musicxml.rs` の `harmony_xml`・`pitch_xml`・小節の休符の書き方を写した。
- 画面の作業ツリーの `node_modules/.vite-temp` はコンテナの利用者のものなので、vitest・`tsc`・eslint は dev のコンテナで `rag-frontend-dev` として流した: この試験 9 つ、`Viewers/Audio`・`Viewers/Specialized/__tests__`・`services` の 98 ファイル 1,101 件が通り、`tsc -b --noEmit` と eslint (変えた 2 つのファイル) も通った。

## dev に入れた (2026-12-14)

- 画面だけの変更。dev の画面は `rag-frontend-dev` (vite の開発サーバー) が作業ツリー (`/opt/rag-system`) をそのまま読むので、`async-setup.sh` は流していない。vite が返す `src/services/MusicXmlPlaybackService.ts` に新しい中身 (`CHORDS_TRACK_NAME`) があること、`:28080/` が 200 であること、`rag-frontend-dev` の journal に warning 以上が無いことを見た。
- 音は聞いていない (耳での確かめは user-actions の U62 へ移した)。
- demo・lan は入れ替えていない。

## 残り

- 採譜の `score-1.mid` (YuE2-V100 の MIDI) は、コードを文字のメタイベントとしてだけ持ち、音符には無い。MIDI のプレーヤーではコードは鳴らない (この変換とは別。直すなら YuE2-V100 か、MIDI のプレーヤーの側)。
