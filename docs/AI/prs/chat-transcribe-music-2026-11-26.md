# チャットの道具で、録音から楽譜だけを起こす (2026-11-26)

Issue #16 (AI-Router: 音声から楽譜だけを起こす API の仕様) への対応。
AI-Router の側の記録は向こうの `cover-only-score-2026-11-17.md` (sskrc/ai-router#3)。取り込み済みの `v0.7.1` に入っているので、版は替えていない。

## 変えたもの

- 道具 `transcribe_music` を足した (`turns/media.rs`)。引数は `target` (音声か動画の `chat:<id>`) と任意の `plan` (`melody`・`full`)。
  AI-Router へは `POST /v1/jobs` の `kind: "cover"`・`engine: "music-gen"`・`params: {"only_score": true, "plan"?}` で頼み、
  返る `score-1.abc` だけを会話のファイルにする (`OutputFilter::ScoreOnly`)。`tags`・`lyrics` は送らない (AI-Router が `"transcribe"` を入れる)。
  - 系統は常に `music-gen`。`cover_music` は YuE2-Turbo が上がっていれば Turbo に行くが、Turbo は `only_score_not_supported` で断る。
  - 出す条件 (`Needs::Router` の `transcribes`): 音楽の役務・`music-gen` の行が上がっている・ジョブを頼める、に加えて、
    AI-Router が `GET /v1/engines` で `music-gen` のエンジンについて `audio_input: true` かつ `score` が `null` でないと言ったとき (`transcribes`)。言っていなければ出さない。
  - `plan` の候補はエンジンの `plans` から `off` を除いたもの。候補に無い値は AI-Router に頼む前に直せる誤り (`retryable`) で返す。
  - 説明に、先頭の 10 分だけを使うこと、歌詞の文字起こし (`media_transcript`) とは別であることを書いた。
- `cover_music` の `output` から `score` を外した (`audio`・`both`)。前は `score` を渡すとカバーの音を丸ごと作ってから音を捨てていた
  (GPU を数分使って採譜と同じものを得る)。`score` が来たら直せる誤りで返し、`output: both` を言う。
  `transcribe_music` の名前は、それが出る AI-Router のときだけ説明と誤りに書く (YuE2-Turbo だけの AI-Router には採譜の道が無い)。
- 画面: `chatTools.generated.ts` に行を足した・「できること」の音楽の組 (`capabilityGuide.ts`)・`ja.json`/`en.json` の説明と名前。
  `chatTools.generated.ts` を書く試験はもう無い (ヘッダが言う `ai-chat-server` の試験は、チャットを戻したときに消えた) ので、手で足した。
- ハーネスの番人 (`guards.rs` の `app_word_findings`) の語に `transcribe_music` を足した。

## 確かめたこと

- `cargo test -p fs --lib -- ai_chat::turns::media`: 新しい試験 2 つ
  (`a_transcription_is_offered_where_music_gen_said_it_takes_a_recording_and_makes_scores`・`a_transcription_asks_a_score_alone_with_a_plan_the_engine_takes`) と、道具の表の試験が通る。
- dev の AI-Router (`GET /v1/engines`) は `music-gen` に `audio_input: true`・`score: "abc-yue2"`・`plans: [full, melody, off]` と答えている。dev では道具が出る条件を満たす。
- dev の AI-Router に、道具が送るのと同じ spec (`{"kind":"cover","engine":"music-gen","params":{"only_score":true}}`、`model`・`plan` なし) を
  合成した 9〜16 秒の旋律の mp3 で直接送った: `200`、成果物は `score-1.abc` (`text/vnd.abc`) の 1 つだけ、最後に `{"type":"done"}`。

## 残り

- dev の fs は古いバイナリのまま。入れ直して、チャットのターンで道具が出て `.abc` が `chat:<id>` で残るところまでは見ていない。
