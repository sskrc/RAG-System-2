# チャットの中の分離と高解像度化を、ターンの横で走らせる (段 A1、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/done/ai-router-2026-11-01.md) の A1。調査は [ai-router-current-state-2026-11-01.md](../research/done/ai-router-current-state-2026-11-01.md) の §2。
生成を同じ形で直した記録は [chat-generation-waits-2026-10-25.md](chat-generation-waits-2026-10-25.md)。

## 何が起きていたか

チャットの添付 (`chat:<id>`) に対する音源分離と高解像度化は、ターンの中で結果を待つ。ところがジョブは、グループの排他の保持 (`LeaseClass::UserJob`) を求めていた。
ターン自身がグループに claim を立てている間は、どのクラスにも排他の保持が渡らない (`core/src/arbiter/gpu.rs`)。
エンジンが LLM と同じグループにあると、ターンはジョブの終わりを待ち、ジョブはターンの claim が切れるのを待つ。

生成は 10-25 に `beside_turn` で直したが、分離と高解像度化は残っていた。

## 変えたもの

| 何 | どこ |
| --- | --- |
| グループを取る関数を、行でなくグループの名前を受ける `hold_job_group(group, run, beside_turn)` にした。`beside_turn` なら、ターンの claim の隣で `InteractiveLease::for_tool` を取る。そうでなければ今までの `UserJob` の保持。保持の名前は `JobRun::holder()` (`<種類>-<id>`) を使う | `user_jobs/remote_ai.rs` (旧 `hold_row_group`)、`music.rs` の呼び出し |
| `JobRun::holder()` を足した | `user_jobs/mod.rs` |
| 分離に `beside_turn` を足し、中の `RemoteAiWork` に渡す | `user_jobs/separation.rs` |
| 高解像度化に `beside_turn` を足し、モデルを走らせる試行 (`Attempts`) が、そのときは `hold_job_group` で手元のグループの claim を取る。起動時のベンチマークは今までどおり保持を取らない | `user_jobs/upscale.rs` |
| `start_job_on` に引数 `beside_turn` を足した。`start_job` (ファイルブラウザ・API) は `false` | `user_jobs/mod.rs` |
| チャットの欄に出すジョブ (`make_in_chat`: 分離・高解像度化・変換) は `true`。カードの「承認」で始めるジョブ (`execute_upscale`、`execute_separation_operation`) は `false` のまま | `ai_chat/chat_file_jobs.rs` |

## 判断

- **ターンが待つジョブだけを横で走らせる。** エクスプローラから始めたジョブと、承認したカードから始めたジョブは、ターンが待たないので、今までどおり `UserJob` の保持を取る。
- 保持の名前は、`generate-<id>` から `image-generation-<id>` のように、ジョブの種類のものになった。ダッシュボードに出る名前だけが変わる。
- 変換 (`ffmpeg_convert`) は `make_in_chat` を通るが、グループを取らないので、引数は効かない。

## 試験

- `cargo test -p fs --lib user_jobs` は 67 件が通った。1 件 `a_job_reserves_the_disk_until_its_work_is_over` が落ちる (下)。新規 3 件:
  - `remote_ai::a_job_the_turn_waits_for_takes_the_group_beside_the_turns_claim`: ターンの claim が生きている間、`beside_turn` なら待たずに取れ、そうでなければ待つ。
  - `separation::a_separation_the_turn_waits_for_is_made_beside_the_turns_claim`: `start_job_on` で、ターンの claim がある行のグループに対し、`beside_turn` の分離は終わり (モックのエンジン)、そうでないものは待つ (取り消すと取り消しになる)。
  - `upscale::the_attempts_of_an_upscale_a_turn_waits_for_run_beside_the_turns_claim`: 手元のグループに claim があるとき、`beside_turn` の試行は待たずにモデルへ進む (バイナリは無いので失敗で返る)。そうでなければ待つ。
- `cargo test -p fs --lib ai_chat` は 351 件が通った。
- `cargo clippy -p fs -p rag-core --all-targets -- -D warnings`: `services/subtitle_translate.rs:873` の `await_holding_lock` 1 件だけ。触っていない (生成の記録にもある古い指摘)。

## 範囲外で気づいたこと

- `user_jobs::tests::a_job_reserves_the_disk_until_its_work_is_over` が、このホストでは変更の前から落ちる。試験が空き容量の 1/4 (今は約 31GB) を 1 件の出力の見込みにし、利用者ごとのダウンロードの上限 (`user_job_downloads_max_bytes_per_user`) を超えて `OutputQuota` になる。ホストの空きが増えたため。直していない。
- 作業ツリーでは、別の列の `ai-router` クレート (`router/`) がまだ書きかけで、`cargo clippy --workspace` は読み込めない。`-p fs -p rag-core` で流した。

## dev

- rag-system-dev の release を HEAD (79d40855) の clean-src から作り直し、`rag-backend` と `rag-index-worker` が起動することを確認した。スキーマは変えていない。

## 次に確かめること

- 実機 (GPU 1 枚の dev): チャットで音声を添付し、`separate_audio` を呼ぶ。ターンが止まらずに分離が終わること、その間 `GET /api/fs/system/...` のアービターの表で、チャットの claim と分離の claim が並ぶこと。高解像度化も同じ。
- 別の利用者のターンの LLM を分離が下ろす件は、A2b の `use_model` で直す。この段では直していない。
