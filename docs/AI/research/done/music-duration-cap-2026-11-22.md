# チャットの曲作りで秒数が効かない (2026-11-22)

利用者の報告: 「AIChat の音楽生成機能で LLM が秒数を指定できない」。方針は [music-duration-cap-2026-11-22.md](../../plan/done/music-duration-cap-2026-11-22.md)。

## 起きていること

- dev の `ai_chat_messages.tool_trace` (セッション `62f58643…`、2026-11-21): `generate_music` (tags: EDM) が 11 ms で
  `AI-Router でできませんでした (duration_not_accepted)`・`retryable: false` で終わった。LLM は `duration` を渡していた。
  直後の同じ依頼 (`0967d946…`) は `duration` を付けずに通り、長さはエンジン任せ (FLAC 25 MB)。
- AI-Router の作業記録 `music-gen-oom-2026-11-19.md` にも同じ `duration_not_accepted` の警告がある (11-19 10:36)。

## なぜ断られるか

- 道具の定義 (`apps/backend-rs/src/ai_chat/turns/media.rs` の `music_properties`) は `duration` (秒、任意。「エンジンが決めるなら省く」) を出し、
  `run` は `tags`・`lyrics`・`duration` をそのまま AI-Router の `music` ジョブへ送る。
  道具の定義は `&Offer` を受けるが読んでいない。どのエンジンが秒を取るかを LLM は知らない。
- AI-Router (`router/src/job_api.rs` の `music_ask`) は、エンジンの能力 `length` で `duration` を分ける:
  `duration` のエンジンは必須 (`duration_required`、5〜`min(max_seconds, 行の上限)`)、`lyrics` のエンジンは受けない (`duration_not_accepted`)。
- dev の `music-gen` の行は `sskrc/YuE2-V100` (ComfyUI 上の YuE2、`:18500`) で、`GET /api/ai/music` は
  `{"length": "lyrics", "max_seconds": 300, …, "instrumental": true, "audio_input": true}` と答える。`yue2-turbo` も AI-Router の中で `lyrics` に固定。
  だから dev では秒数はどの道具でも通らない。
- 逆向きの穴もある: `length: duration` のエンジンなら `duration` は必須なのに、道具の定義は「省いてよい」と言う。

## エンジンは秒を扱える

- YuE2-V100 の `webui/ai_api.py` (`main`): ComfyUI の `YuE2GenerateMusic` に `max_duration` (生成の上限の秒) を渡す。
  今は呼び手の値ではなく、いつも設定の `YUE2_MAX_DURATION` (既定 300) を渡す。`duration` が `null` 以外なら `400` で断る
  (AI-Router の約束 `length: lyrics` に合わせて 11-15 に足した。AI-Router の `yue2-v100-contract-gap-2026-11-15.md`)。
  それより前の WebUI の API は「秒 (上限 300)」を受けていた。
- ノードは歌詞と楽譜に沿って作り、`max_duration` に達するとそこで止める。作った秒数を返す (`seconds_preview`)。
  `max_duration` で止めれば、その先は作らないので GPU の時間も使わない。歌詞が短ければ、上限より早く終わる。
- YuE2-Turbo (`NoizAI/YuE2-Turbo` 7c88813b) の API には長さの欄が無い (`docs/backends/yue2-turbo.md`: `max_duration` の欄は無い)。

## 能力は RAG-System まで届いている

- AI-Router の `GET /v1/engines` は系統ごとに `music.engines[]` = `{family, capabilities, limit_seconds}` を答え、
  fs の登録簿 (`services::ai_router::RouterState::music(family)`) が持っている。チャットのターンも同じ登録簿を読む (`turns/liveness.rs`)。
- ただし道具の定義に届く口 (`ai_harness::Reachability`) は `router_service(kind) -> Option<bool>` だけで、能力は渡っていない。
