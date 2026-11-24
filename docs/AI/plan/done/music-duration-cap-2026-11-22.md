# 曲の長さを秒で指定できるようにする (2026-11-22)

調査: [music-duration-cap-2026-11-22.md](../../research/done/music-duration-cap-2026-11-22.md)。
AI-Router の側の記録は向こうの `docs/AI/` の `music-duration-cap-2026-11-22.md`。

段 1〜5 は済み。段 6 (dev での通し) は [music-duration-cap-remaining-2026-11-22.md](../done/music-duration-cap-remaining-2026-11-22.md) に分けた。

## 決めたこと

利用者の選択 (2026-11-22): **エンジンの上限秒**。作った後に切る形 (最後まで作ってから捨てる・楽譜と音がずれる) は取らない。

- 約束に長さの決まり方を 1 つ足す: `length: "capped"` = 歌詞と楽譜で長さが決まり、要求の `duration` (秒) を受けたら**そこで止める**。
  `duration` は任意 (無ければエンジンの最長)。範囲は 5〜`min(max_seconds, 行の上限)`。歌詞が短ければ、指定より早く終わる。
  - `lyrics` は残す (YuE2-Turbo。API に長さの欄が無い)。`duration` は今どおり必須。
  - 新しい値を足すのは、`lyrics` の意味 (秒を受けない) を変えると Turbo が嘘になるから。
- YuE2-V100 は `capped` と答え、`duration` を ComfyUI の `max_duration` に渡す。上限に当たって止まったら `truncated`。
- チャットの道具の定義は、AI-Router が `GET /v1/engines` で言う系統の能力から作る:
  - `duration` のエンジン: `duration` を必須に、範囲 5〜`limit_seconds`。
  - `capped` のエンジン: `duration` を任意に、範囲 5〜`limit_seconds`。「上限で、歌詞が短ければ早く終わる。長くしたいなら歌詞の節を増やす」と書く。
  - `lyrics` のエンジン (Turbo): `duration` を出さない。説明に「長さは歌詞で決まる」。
  - 能力がまだ分からないとき: `duration` を出さない (分からないものは出さない)。
- 呼び出しの前に、能力と合わない `duration` (受けないエンジンに付いた・必須なのに無い・範囲の外) を、直せる誤り (`retryable`) で返す。
  AI-Router の 400 (`retryable: false`) で終わらせない。
- `cover_music` は録音に沿うので秒は出さない (今どおり)。

## 段

| # | 内容 | 場所 | 状態 |
| --- | --- | --- | --- |
| 1 | `length: "capped"`・`duration` を `max_duration` へ・実効の上限で `truncated`・試験 | `sskrc/YuE2-V100` `webui/ai_api.py` | ✅ `dcfac3e4` |
| 2 | `MusicLength::Capped`・`music_ask`・計測 (benchmark) の秒・模擬と試験・文書 (約束・`music-gen.md`・API の表) | `sskrc/ai-router` | ✅ `95c896d` |
| 3 | Release `v0.7.1` | `sskrc/ai-router` | ✅ `5b18778` |
| 4 | `assets-dist.py pin` で `v0.7.1`・生成した型 (`MusicLength`) | RAG-System | ✅ |
| 5 | `Reachability::music_engine`・`ChatReach` に系統の能力・道具の定義を能力から・呼ぶ前の確かめ・試験 | RAG-System `chat/harness`・`ai_chat/turns` | ✅ (`music-duration-cap-2026-11-22.md` の prs) |
| 6 | dev で通す | dev | → [music-duration-cap-remaining-2026-11-22.md](../done/music-duration-cap-remaining-2026-11-22.md) |
