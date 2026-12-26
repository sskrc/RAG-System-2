# チャットの曲作りの秒数を、エンジンの能力から言う (2026-11-22)

方針 [music-duration-cap-2026-11-22.md](../plan/done/music-duration-cap-2026-11-22.md) の 4・5。調査は同じ名前の research。
AI-Router の側の記録は向こうの `music-duration-cap-2026-11-22.md` と `release-v0-7-1-2026-11-22.md`、エンジンの側は `sskrc/YuE2-V100` の `dcfac3e4`。

## 変えたもの

- AI-Router `v0.7.1` を取り込んだ: `ai-router-assets.manifest.json` (`assets-dist.py pin`)・`package.json`・`apps/frontend-web/package.json`・`pnpm-lock.yaml`・`Cargo.lock`・
  生成した型 `MusicLength` (`"capped"` が増えた)・`CLAUDE.md` と `docs/assets-distribution.md` の版。
- `ai_harness::Reachability::music_engine(family)`: AI-Router が `GET /v1/engines` で言った系統の能力 (長さの決まり方・最長の秒)。既定は `None`。
- `ChatReach::music`: 登録簿の音楽のエンジン (`turns::liveness::Liveness::music_engines`)。ターンの始めと、道具の一覧 (`capabilities.rs`) で読む。
- `generate_music`・`generate_music_turbo` の定義 (`turns/media.rs` の `music_def`):
  - `length: duration`: `duration` を必須に、範囲 5〜`min(limit_seconds, max_seconds)`。
  - `length: capped`: `duration` を任意に、同じ範囲。「上限。歌詞が短ければ早く終わる。長くしたいなら歌詞の節を増やす。省くとエンジンの最長 (`max_seconds`。行の上限では切られない)」と書く。
  - `length: lyrics` (YuE2-Turbo): `duration` を出さず、説明に「長さは歌詞と楽譜で決まる」。
  - 能力がまだ分からない: `duration` を出さない。
- 呼ぶ前の確かめ (`check_duration`): 受けないエンジンに付いた・必須なのに無い・範囲の外・整数でない `duration` を、直せる誤り (`retryable`) で返す。
  前は AI-Router の `400 duration_not_accepted` (`retryable: false`) で終わっていた。能力が分からなければ AI-Router に任せる。

## 確かめたこと

- `cargo test -p fs --lib`: 新しい試験 2 つ (`a_song_tool_describes_duration_as_its_engine_takes_it`・`a_duration_the_engine_does_not_take_is_retried_before_the_router`) と、
  `ai_chat::`・`services::ai_router`・`api::response_types` (生成した型の番人) が通る。

## 残り

- dev での通しは [music-duration-cap-remaining-2026-11-22.md](../plan/done/music-duration-cap-remaining-2026-11-22.md) (YuE2-V100 の機械・example-ai-router に入れ、チャットで秒を頼んで出来た曲の長さを測る)。
  順番は RAG-System (これ) → AI-Router → YuE2-V100。古い `ai-router-client` は `"capped"` を読めない。
