# AI チャットの曲の生成で ACE-Step を指定できるようにする (2026-12-12)

sskrc/RAG-System-2#40。AI-Router の側は、v0.13.0 で ACE-Step を専用の種類 `ace-step` (family は `music-gen`) にした
(AI-Router の `ace-step-service-2026-12-12.md`・`release-v0-13-0-2026-12-12.md`)。

## 決めたこと

- **ACE-Step は別の道具 `generate_music_ace_step` にする** (`generate_music_turbo` と同じ作り)。
  - 能力が違う: 秒で作り、楽譜なし、歌なしも作れる。道具の引数がエンジンごとに違うので、1 つの道具に `engine` を足すより、LLM が選びやすい。
  - `engine_answers("ace-step")` のときだけ出す。ジョブは `JobRequest::service = "ace-step"` で送る。
- 道具の引数は、AI-Router が言う `ace-step` の能力 (`MusicEngines` の `service` が `ace-step` の項目) から作る。
  - `tags`・`lyrics` (省くと歌なし)・`duration` (必須、`min_seconds`〜上限)。
  - `output` (楽譜) は出さない。
- エンジンの能力は、family でなく**種類の名前**で引く。ハーネスの `Reachability::music_engine(&str)`。YuE2 と ACE-Step は同じ family なので、family では区別できない。
- `duration` の下限は、決め打ちの 5 でなく、エンジンの `min_seconds` で見る。
- 既存の `generate_music` (`music-gen`・YuE2) と `generate_music_turbo` は今のまま。ジョブは種類の名前で送る。

## 進み具合

| # | 内容 | 状態 |
| --- | --- | --- |
| T1 | AI-Router v0.13.0 を取り込む (manifest・`package.json`・`pnpm-lock.yaml`・`Cargo.lock`・CLAUDE.md の版) | ✅ |
| T2 | `Reachability::music_engine` を種類の名前で引く。`job_filtered` は種類の名前を `JobRequest::service` で送る | ✅ |
| T3 | 道具 `generate_music_ace_step` (定義・表・実行)。`min_seconds`。楽譜を作らないエンジンには `output` を出さない | ✅ |
| T4 | 画面: `chatTools.generated.ts`・言葉 (ja・en)・`capabilityGuide.ts` | ✅ |
| T5 | 試験 (Rust・画面) | ✅ |
| T6 | dev・demo に入れる | ✅ |

実装の記録は `ace-step-music-tool-2026-12-12.md` (prs)。
