# 画像・音楽の生成を、ファイルができるまで待つ (2026-10-25)

方針: 画像生成中にチャットの LLM が GPU を取り合わないようにする。設計の元は
[chat-generate-image-music-2026-10-23.md](chat-generate-image-music-2026-10-23.md)。

## 何が起きていたか

チャットの `generate_image`・`generate_music` は、ジョブを始めて**すぐ返して**いた。ターンは先へ進み、
次の LLM の呼び出しが同じ GPU のグループに来る。ターンの「バッチが退くのを待つ」は 60 秒までで、
生成のジョブは途中で退けないので、60 秒たつと Ollama がモデルを載せ直し、画像のモデルと VRAM を取り合った。

## 変えたもの

| 何 | どこ |
| --- | --- |
| 呼び出しが、ジョブが終わるまで待つ (0.5 秒ごとに見る)。成功なら保存したファイル名を返し、失敗・取り消しは呼び出しの誤りにする | `ai_chat/generation.rs` の `wait_for_job` |
| ターンを止めると、ジョブを取り消す (エンジンへ `DELETE`、GPU の仕事を止める) | 同上 (`until_turn_stopped`) |
| ターンの中で待つジョブは、グループの排他の保持を取らず、ターンの claim の隣で動く (`InteractiveLease::for_tool`)。排他の保持を求めると、ターン自身の claim に塞がれて、ターンが終わるまで始まらない | `user_jobs/remote_ai.rs` の `beside_turn`、`GenerationRequest.beside_turn` |
| `Started.names` を消した (読む所が無くなった) | `user_jobs/generation.rs` |

## 判断

- **待つのは、チャットのツールだけ。** API から始める生成は、今までどおり排他の保持を取って、すぐ返す。
- **別の利用者のターンは、まだ止まらない。** 待っているターンの claim と別の claim は並ぶので、同じグループで別の人がチャットを始めると、LLM が走る。止めるには、アービターに「退けない保持」を足し、チャットの待ちの 60 秒の上限をそれには適用しない変更が要る。決めてから (上限を付けるか) 行う。
- **画像生成の行の `group` は、Ollama の行と同じにする。** 名前が違えば別の機械とみなされ、何も止まらず、Ollama も下ろされない。

## 検証

- `cargo test -p fs --lib ai_chat::generation` 4 件・`user_jobs` 54 件が通った。新規 `stopping_the_turn_cancels_the_generation` (待っている間は呼び出しが終わらない・止めると誤りになる・グループが空く)。既存の試験に「呼び出しが返ったとき、ジョブはもう終わっている」を足した。
- `cargo clippy --workspace --all-targets -- -D warnings` は `services/subtitle_translate.rs` の `await_holding_lock` 1 件で止まる。**この変更の前からあるもので、触っていない。**

## 実機で確かめていないこと

- 実物のエンジンでの通し。生成の最中に、同じ GPU のグループでチャットの LLM が走らないこと (`nvidia-smi` で見る)。
