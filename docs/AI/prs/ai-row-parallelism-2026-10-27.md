# 対話の中の whisper と CLIP を、複数の行に振り分けた (2026-10-27)

調査 [ai-row-parallelism-2026-10-27.md](../research/done/ai-row-parallelism-2026-10-27.md)、方針 [ai-row-parallelism-2026-10-27.md](../plan/done/ai-row-parallelism-2026-10-27.md) の W1〜W3。

## 変えたこと

3 か所とも、行を表の最初の 1 つに固定していた。今は、ほかの仕事 (読み上げ・利用者のジョブ・字幕の翻訳) と同じく、呼ぶたびに `services::row_choice` で選ぶ。選ぶ順は、落ちていない行 → 仕事の少ないグループ → 表の順。選んだ行の `RowUse` を呼び出しの終わりまで持つので、同時に来た次の呼び出しは、別のグループの行に行く。

- **W1 チャットのマイク** (`ai_chat::voice`)
  - 録音ごとに行を選ぶ。行を選ぶのは ffmpeg で音を取り出したあと、グループのリースを取る直前。
  - マイクを出すかは「届く行が 1 つでもあるか」(`Liveness::serves`)。
- **W2 `media_transcript`** (`ai_chat::media::run_whisper`)
  - 呼ぶたびに行を選ぶ。
  - 前は、最初の行が落ちているとほかの行があっても失敗していた。
- **W3 写真検索の検索語のベクトル** (`services::clip`)
  - `encode_texts` と `encode_query` は `AppContext` を受け取り、呼ぶたびに clip の行を選ぶ。`clip_service_url` は消した。
  - 写真検索 (`encode_query`) は、答えのモデルが設定のモデル (`photo_embedding::model_id`) でなければ使わず、覚えもしない。検索のコレクションは設定のモデルのベクトルだけを持つ (`photo_search_index_worker`) ため。行が 1 つに固定されていた間は、起きない組み合わせだった。
  - チャットの動画の場面の照合 (`media.rs`) は、前から保存されたモデルと比べている。

`docs/ai-features.md` の行の選び方の段落に、この 3 つを足した。

## 直さなかったこと

調査のあとの会話で「`media_transcript` のグループを持つ名前が全員共通 (`"ai-chat-tool"`) で、別の会話の文字起こしが同じ whisper に同時に流れうる」と言った。これは誤りだった。`InteractiveLease::for_tool` は中で `unique_holder` を通すので、名前はもともと呼び出しごとに一意。

## 確かめたこと

- 単体テスト。どれも 2 つの行のうち 1 つを、落ちた・空いている・別の仕事が使っている、の 3 通りにして、行き先を数える。
  - `voice::a_recording_goes_to_a_whisper_that_answers_and_is_not_busy`
  - `media::a_transcription_goes_to_a_whisper_that_answers_and_is_not_busy`
  - `clip::a_query_goes_to_a_clip_row_that_answers_and_is_not_busy`。別のモデルの答えを使わず、覚えないことも確かめる。
- `cargo test -p fs --lib` は、変換用のサンドボックスを使う 2 件 (`child`・`documents`) を除いて通る。この 2 件は、このホストの環境で前から落ちる。
- dev の実機では確かめていない。[ai-feature-availability-2026-10-27.md](../plan/open/ai-feature-availability-2026-10-27.md) の段 Z と一緒に確かめる。DB の作り直しが先に要る。
