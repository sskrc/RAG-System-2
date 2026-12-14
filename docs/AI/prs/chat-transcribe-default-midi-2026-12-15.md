# 採譜の既定を ABC から MIDI へ (2026-12-15)

利用者の指示 (2026-12-15): 「採譜のデフォルトを abc ではなく midi に」。

## 変えたこと (`apps/backend-rs/src/ai_chat/turns/media.rs`)

- チャットの道具 `transcribe_music` で、モデルが `format` を省いたときの形を `default_transcription_format` で決める:
  エンジンが MIDI を書けると言う (`capabilities.score_formats` に `midi`、AI-Router v0.15.0) なら **MIDI**、言わなければ前のとおり ABC。
  - MIDI のとき、AI-Router に `score_format: "midi"` を送る (前は何も送らず ABC だった)。出るのは `score-1.mid` だけで、
    会話のファイルとしては文書 (`audio/midi`) になり、画面ではファイルのカード → MIDI のプレーヤーで開く
    (`chat-midi-not-a-recording-2026-12-14.md`)。
  - ABC が要るときは、モデルが `format: "abc"` (または `all`) を渡す。
- 道具の説明も合わせた: `format` の説明は「省くと midi」、道具の説明は「既定は MIDI score-1.mid。format で ABC 楽譜・JSON も」。
  MIDI を書かないエンジンでは前のまま (「省くと abc」・ABC だけ)。
- 採譜の形を選ぶのはこの道具だけ (エクスプローラーなどに採譜の画面は無い)。

## 確かめたこと

- `cargo test --lib transcri`: 15 件が通る。`a_transcription_is_written_in_the_forms_its_engine_says` に、省いたとき
  (`{}`・`null`) に YuE2 の形で `score_format: "midi"` が付くこと、MIDI を言わないエンジン (JSON だけ・何も言わない) では
  付かないこと、説明の「省くと midi」「既定は MIDI」を足した。
- dev に入れたこと・実機の確認は下に書く。

## dev に入れたこと

- 2026-12-15 00:42〜00:48 に `./async-setup.sh --dev rag-dev.toml` (コミット `27cd31bb` を含む作業ツリー) が 6 分 17 秒で
  exit 0。`rag-backend`・`rag-frontend-dev` は active。
- チャットで実際に採譜させ、`score-1.mid` だけが返ることを見るのは user-actions の U69 (AI-Router を通した `score_format: midi`
  そのものは、向こうの `music-gen-transcribe-formats-2026-12-14.md` で dev の YuE2-V100 で通してある)。
