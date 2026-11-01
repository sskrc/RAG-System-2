# GPU の呼び手を `use_model` に載せ替えた (段 A2b、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/done/ai-router-2026-11-01.md) の A2b (設計は §3)。調査は [ai-router-current-state-2026-11-01.md](../research/done/ai-router-current-state-2026-11-01.md) の §2。
表と `use_model` を足した前の段は [model-table-in-arbiter-2026-11-01.md](model-table-in-arbiter-2026-11-01.md) (A2a)。

## 何が起きていたか

GPU を使うツールは、始める前に同じグループのほかのモデルを自分で下ろしていた (`common::gpu_group::unload_group_endpoints`)。
利用者 A のターンが LLM を呼んでいる最中に、利用者 B の文字起こしが A のモデルを下ろした。逆に、チャットの LLM の呼び出しや画像の説明は誰にも知られず、ほかの仕事が使っているモデルを下ろすことを止められなかった。
A2a で表を作ったが、誰も使っていなかった。

## 変えたもの

| 何 | どこ |
| --- | --- |
| `unload_group_endpoints` を消した。下ろすのは `EndpointEvictor` だけ。`LlmServer::release` と `Ollama::unload_all` (グループ全部を下ろす道) も消した | `src/common/gpu_group.rs`・`core/src/llm.rs`・`core/src/ollama.rs` |
| 表の鍵と使用を取る入口を 1 か所にした。`endpoint_key` (サービスの行はモデル名なし・LLM の行はそのモデル)・`llm_key`・`use_key`/`use_endpoint`/`use_llm` (`ModelHeld`)・待つ上限 (`TOOL_MODEL_WAIT` 5 分・`CHAT_MODEL_WAIT` 10 分・`JOB_MODEL_WAIT` 30 分)。クラウド API の行 (`takes_gpu` が偽) は表に載せない | `src/common/gpu_group.rs` |
| チャットの文字起こし・音声入力・読み上げ: ターンの確保 (`for_tool`) の後に、行のモデルの使用 (Interactive) を取る。終わりの `unload_service` は無くした | `ai_chat/media.rs`・`ai_chat/voice.rs`・`services/speech/mod.rs` |
| 生成・分離・音楽・吹き替え・高解像度化: `use_job_model` (キャンセルで待ちを止める。ターンの横なら Interactive、ほかは UserJob。吹き替えは Interactive)。高解像度化の鍵は手元のグループの `upscaler`。保持 (`hold_job_group`) の後に取る。YuE2-Turbo は使用を取らない (グループが専用) | `user_jobs/remote_ai.rs`・`music.rs`・`dubbing.rs`・`upscale.rs` |
| バッチ: `GroupTurn` が段のモデルの使用 (Batch) を持つ。`take_model` (取れるまで待つ・待つ間はリースの更新が続く)・`give_model`・更新 (`LeaseKeeper` が一緒に更新)。項目の切れ目の `yield_to_chat` は、チャットの要求が立っているとき、または更新の答えが「譲れ」のときに、使用を返し、要求が終わるまで待ち、並び直して取り直す。前後に空ける処理は無くした | `workers/stage_batch.rs`・`workers/rag_index_worker/captions.rs` (キャプションの前後の `release()` を削除) |
| チャットの LLM の呼び出し (`chat_once`)・画像の説明 (`analyze_image`)・字幕の翻訳 (`Translator::ask`): 行のモデルの使用 (Interactive) を呼び出しの間だけ持つ。サブエージェント・題名は `chat_once` を通るので同じ | `ai_chat/provider.rs`・`services/subtitle_translate.rs` |
| 使われなくなった引数を消した: `GroupTurn` の `http`/`endpoints`・`StageRunner::new` の `http`・`LeaseKeeper::start` の `gpu`/`group` (`turn` 1 つに)・`RemoteAiWork`/`MusicWork`/`Separation`/`Dubbing` の `endpoints` | 左のほか `generation.rs`・`separation.rs`・`user_jobs/mod.rs`・各 worker |
| `docs/ai-features.md`・`docs/AI_Chat.md`・`docs/architecture.md` の GPU を空ける説明 | `docs/` |

## 判断

- **使用は、ターンの確保 (claim/hold) の後に取る。** 確保は「バッチが道を譲る」ための今の仕組みで、そのまま残した。表が足したのは「何が載っていて、誰が使っているか」。
- **バッチの譲り方は 2 つ。** チャットの要求が立っているとき (従来どおり)、立っていなくても更新の答えが「譲れ」のとき (字幕の翻訳など、要求を立てない呼び出しが待っている場合)。譲るとき、グループの `yielded` の印は今までどおり立てる。使用を返せば、次に来た呼び出しが表から下ろす。
- **後ろに並び直す。** 取り直す使用は、待っている呼び出しの後ろになる (A2a の規則)。
- **使用は期限つき。** バッチの使用は更新が切れて消える (バックエンドの再起動も同じ)。項目の切れ目の更新で「切れていた」と分かったら、取り直す。
- **ジョブの終わりに自分のモデルを下ろさない。** 以前は、分離・生成・音楽・吹き替え・文字起こしが終わるたびに `unload_service` した。今はモデルが載ったままで、別のモデルが要るときに表が下ろす (同じモデルが続けば載せ換えない)。AI サービスは自分のアイドル時の解放を持つ。
- **音声入力のコスト。** 音声入力は以前、チャットのモデルを下ろさずに whisper と一緒に載せていた (`voice-input-whisper-group-2026-10-24.md` の実測で、下ろすと次の答えに 7〜30 秒)。大きさが分からない今は、常駐でないモデルはグループに 1 つずつなので (A2a の規則 4)、アイドルのチャットのモデルは下ろされる。使っている whisper を、別の利用者の呼び出しに下ろされない利点と引き換え。大きさを測る R3 で、予算に入れば両方載る。`voice.rs` の冒頭にも書いた。
- **OCR の段の終わりの `unload` (`unload_ai_worker_models`)・ベンチマークの `unload` は残した。** バッチが自分の段のモデルを終わりに下ろす処理で、グループの他のモデルを空けるものではない。表には「載っている」と残るが、下ろし済みのモデルをもう一度下ろしても何も起きない。
- **クラウド API の行は表に載せない。** 同じグループ (`cloud`) の別のモデルが 1 つずつに直列化されるのを避ける。ローカルの llama-server (OpenAI 互換の行) は載せる (下ろせないので `evict` は何もしない)。

## 試験

- 新規 (`cargo test -p fs --lib`):
  - `gpu_group::a_transcription_waits_for_a_call_and_the_next_call_waits_behind_it`: 計画の「利用者 A の LLM の呼び出し中に、B の文字起こし」。偽のサービス (Ollama と whisper) と実物の `EndpointEvictor` で、B は A の呼び出しが終わるまで待ち、A のモデルを下ろしてから走る。A の次の呼び出しは B の後ろで待ち、B の使用の間は B のモデルを下ろさない。
  - `gpu_group::a_row_is_its_model_and_a_hosted_api_has_none_to_keep`: 鍵の作り方・クラウド API は使用を取らない。
  - `stage_batch::a_batch_gives_its_model_to_a_call_that_waits_and_takes_it_back`・`a_batch_gives_its_model_back_for_the_length_of_a_claim`・`a_batch_whose_use_lapsed_asks_again`・`a_batch_on_a_hosted_api_takes_no_model`。
  - `provider::a_call_uses_its_rows_model_until_it_ends`: 呼び出しの間だけ使用が 1、中断しても戻る。
- 直した試験: `music::a_song_and_its_score_come_back_from_a_music_engine` (終わりに `unload` が呼ばれないことを確かめる形に)。
- `cargo test -p rag-core --lib`: 457 件が通り、`converter_sandbox::a_directory_holding_the_converters_own_program_is_not_covered` が落ちる (このホストに mount namespace が無いため、前から)。
- `cargo test -p fs --lib`: 前から落ちる `a_job_reserves_the_disk_until_its_work_is_over`・`a_child_cannot_read_the_workers_environment`・`pdftotext_and_soffice…` だけが落ちる。同時に流したときだけ `api::shares::public_upload_revalidation_tests` の 2 件が一度落ちたが、単独では通る (この段と関係しない)。
- `cargo clippy -p fs -p rag-core --all-targets -- -D warnings`: `services/subtitle_translate.rs` の `await_holding_lock` 1 件だけ (触っていない古い指摘)。

## 残したこと・範囲外で気づいたこと

- 行の枠 (`llm_slots`) と表の使用は別の仕組みのまま。枠を利用者ごとに公平にするのは A3。
- ターンの途中で LLM の使用を待つ間の「待っています」の表示 (`queue_wait` のような段階) は足していない。待ちは最大 10 分で、ターンの停止で止まる。
- 大きさが分かるまで、グループには常駐でないモデルが 1 つずつ。チャットのモデルと whisper を同時に載せることは R3 まで無い。

## コミットと dev

- コードと文書は、別列 F1 の commit `0a33a259` (「差し込み口 ChatHost…」) に入っている。共有の index に足したファイルが、F1 の commit に混ざって push された。履歴は書き換えていない。A2b の内容は、この文書と `0a33a259` の `apps/backend-rs`・`docs/` の分。
- dev (rag-system-dev) の release を `0a33a259` の clean-src から作り直し (`fs`・`rag_index_worker`)、`rag-backend` と `rag-index-worker` を入れ直した。`/api/fs/system/version` が `0a33a259`・`dirty: false`。スキーマは変えていない。起動直後の 1 回だけ、ワーカーが旧バックエンドに繋がらない警告が出た (再起動の間)。

## 次に確かめること

- 実機 (GPU 1 枚の dev。dev の DB に試験の会話を書かないため、この段では行っていない): 2 つのタブで、片方のチャットの返事の途中に、もう片方で添付の文字起こしを始める。ジャーナルで「A の呼び出しが終わる → A のモデルを下ろす → 文字起こし」の順になること。`GET /api/fs/system/...` のアービターの表で、使用の数が呼び出しの間だけ 1 になること。
- インデックスのキャプションのバッチが走っているときに、チャットを送る: バッチが項目の切れ目で使用を返し、チャットの答えの後に取り直すこと。
