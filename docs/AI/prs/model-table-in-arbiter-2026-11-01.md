# 順番待ちにモデルの表を足す (段 A2a、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/done/ai-router-2026-11-01.md) の A2a (設計は §3)。調査は [ai-router-current-state-2026-11-01.md](../research/done/ai-router-current-state-2026-11-01.md) の §2。
呼び手を表に載せ替えるのは次の段 A2b。この段では呼び手を一切変えていない。

## 何が起きていたか

GPU を使うツールは、始める前に同じグループのほかのモデルを自分で下ろしていた (`common::gpu_group::unload_group_endpoints`)。
そのため、利用者 B の文字起こしが、利用者 A のターンが使っている LLM を下ろした。順番待ちは「誰がグループを持つか」しか知らず、「何が載っていて、誰が使っているか」を知らなかった。

## 変えたもの

| 何 | どこ |
| --- | --- |
| グループごとのモデルの表。`ModelKey { group, service, model }`、行は使用の数・常駐か・大きさ (`Option<u64>`、まだ使わない)・最後に使った時刻 | `core/src/arbiter/models.rs` (新規) |
| `GpuGroups::use_model(&ModelKey, LeaseClass, wait) -> Option<ModelUse>`。`ModelUse` は落とすと使用を 1 減らす (panic でも戻る) | 同上 |
| 規則 1〜5 (載っていればすぐ使う・使用のあるモデルは下ろさない・別のモデルはクラスの順で待つ・常駐でないモデルは 1 つずつ・常駐は下ろさず数えない) | 同上 `ModelGroup::step` |
| 下ろす操作の trait `Evictor`。持ち主が 1 回だけ渡す (`Arbiter::set_evictor`、`read_local_group_from` と同じ OnceLock) | `models.rs`・`arbiter/mod.rs` |
| バックエンドの `EndpointEvictor` と `evict_model`。Ollama は `LlmServer::release_model` でそのモデルだけ `keep_alive: 0` にして `/api/ps` から消えるまで待つ。AI サービスは今までの unload API | `src/common/gpu_group.rs`・`core/src/llm.rs`・`core/src/ollama.rs` (`unload_and_wait`・`same_model`) |
| `build.rs` で `EndpointEvictor` を渡す (エンドポイント表は eviction のたびに読み直す) | `src/app/build.rs` |
| 別のプロセスのための取り決め: `GpuClient` に `acquire_model`・`renew_model`・`release_model`、道は `arbiter/model/{acquire,renew,release}` | `core/src/arbiter/protocol.rs`・`src/api/arbiter.rs`・`src/api/mod.rs`・`src/workers/rag_index_worker/` |
| ダッシュボードのスナップショットに、載っているモデルと使っている数 (`models`) と待っている数 (`model_waiting`)。`arbiter.generated.ts` を作り直した | `gpu.rs`・`arbiter/mod.rs`・`apps/frontend-web/src/types/arbiter.generated.ts` |

## 判断

- **「道を譲る」の印は、持ち主が立てる旗にしなかった。** 今のバッチの `set_yielded` は、保持者が「止まった」と申告する旗。モデルの使用では、`ModelUse::yield_requested()` が表から毎回求める: 常駐でないモデルで、別のモデルを待つ、より急ぎのクラスの要求があるとき true。待つ側が諦めれば自然に false に戻る。別のプロセスは `renew_model` の答え (`yield_requested`) で知る。バッチは項目の切れ目で `ModelUse` を落とし、もう一度 `use_model` で並び直す (待つ側の後ろになる)。
- **待つ側の後ろに新しい使用が並ぶ規則は、順位で決める。** 順位は (クラス, 到着順)。ほかのモデルを待つ要求が自分より前にいれば待つ。待つ側より急ぎのクラスの新しい使用は追い越せる。
- **使用の id は、表を作るたびに変わる印を含む。** バックエンドが再起動すると到着順の番号が 0 に戻り、再起動前の id が新しい使用に当たりうるため。更新・返却は持ち主 (`holder`) も照らす。別のプロセスの使用が期限切れになった後の更新は `renewed: false` で返し、呼び手は取り直す (グループの保持と違って、勝手に取り直さない)。
- **eviction の途中で要求が落ちても、グループは閉じない。** 途中で落ちたら、モデルは表に残し、次に場所を要る要求がもう一度下ろす。終わったらモデルは表から消える。
- サービスのモデルの欄 (`model`) は、1 つしか持たないサービス (whisper など) では空にする。
- 大きさは持つだけで使わない。使うのは R3 (VRAM の予算) から。
- 同じモデルを待つ 2 つの要求は互いを止めない。ある使用が、別のモデルを使おうと待つと、先に自分の使用を返さない限り待ち続ける (`use_model` の文書に書いた)。

## 試験

- `cargo test -p rag-core --lib arbiter` は 36 件が通った。新規 15 件 (`arbiter::models::tests`): 載っているモデルはすぐ使い載せ直さない・使用のあるモデルは下ろさない・別のモデルは空いてから場所を取り前のは下ろす・クラスの順で待つ・待つ側の後ろに新しい使用が並ぶ (より急ぎのは追い越す)・バッチは道を譲る (同じクラスと常駐は譲らない・待つ側が諦めたら戻る)・panic でも使用が戻る・常駐は下ろさず数えない・別のプロセスの使用は期限で切れ更新で続き持ち主だけが返せる・更新が譲れと伝える・eviction の途中で落ちても閉じない・諦めた要求は列に残らない・evictor が無くても表は保つ・グループは互いを待たない・`GpuClient` 経由の取得・更新・返却。時刻は `start_paused`。
- `cargo test -p fs --lib gpu_group`: `EndpointEvictor` が、キーのモデルだけ (同じサーバーのほかのモデルは残す)・サービスの行・別のグループの行を試験用のサーバーで確かめた。`api::arbiter`: 内部 API の取得・更新・返却。
- `cargo clippy -p fs -p rag-core --all-targets -- -D warnings`: `services/subtitle_translate.rs:873` の `await_holding_lock` 1 件だけ (触っていない古い指摘)。
- `cargo test -p rag-core --lib` は 457 件が通り、`converter_sandbox::a_directory_holding_the_converters_own_program_is_not_covered` が落ちる (このホストに mount namespace が無いため)。`cargo test -p fs --lib` は 1598 件が通り、前から落ちる 3 件 (`a_job_reserves_the_disk_until_its_work_is_over`・`a_child_cannot_read_the_workers_environment`・`pdftotext_and_soffice…`) だけが落ちる。

## 残したこと

- 呼び手は変えていない (A2b)。`unload_group_endpoints` はまだ使われている。
- ダッシュボードに表は出していない (型が合うだけ)。
- 実機の確認は無い (表は誰も使っていないため、挙動は変わらない)。dev への反映は、呼び手が載る A2b でまとめて行う。
- `arbiter.generated.ts` は、root の持ち主のファイルだったので、消して作り直した (中身は生成物のまま)。
