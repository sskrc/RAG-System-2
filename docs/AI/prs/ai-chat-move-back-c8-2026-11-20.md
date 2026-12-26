# AI-Router v0.6.0 の取り込み 段 C8 (2026-11-20)

方針: [ai-chat-move-back-2026-11-20.md](../plan/done/ai-chat-move-back-2026-11-20.md) の判断 J14 と段 C8。AI-Router 側: `router-holds-no-files-2026-11-20.md` の「取り決め」と、`jobs-in-one-request`・`no-file-store`・`wait-stages`・`audio-streaming-client` の各 prs。ai-chat の issue #1 (束が 1 つのモデルになった) もここで直した。issue は閉じない。

## 取り込み

- `ai-router-assets.manifest.json` を v0.6.0 に (crate の tarball と型のパッケージ。sha256 は Release の SHA256SUMS のとおり)。`assets-dist.py pin` は「版つきの資産の名前」を付け替えられない (資産名に版が入っている) ので、manifest は手で書き、`assets-dist.py verify` が OK を返す。`ensure` で `vendor/` に置いた。
- `package.json` の overrides・`apps/frontend-web/package.json`・`pnpm-lock.yaml`・`apps/backend-rs/Cargo.lock` を追従。
- 契約の変更で出た追従: `TranscriptionChunk` の `avg_logprob`・`no_speech_prob` (索引の文字起こしは AI-Router の値をそのまま持つ)、`ImageEngines` が `Copy` でなくなった、`TokenInfo` の `files_bytes` が `jobs`・`memo` に、`MusicCapabilities.audio_input` (`api.generated.ts` を作り直した)。

## ジョブの呼び手を 1 つに (services/router_jobs.rs)

ai-chat から来たエンジンの `lend`・`run_job`・`fetch` (`ai_chat/turns/services.rs`) と、ファイルの画面の利用者のジョブの `Remote` (`services/user_jobs/router_job.rs`) は、同じ仕事を別々に書いていた。どちらも `services::router_jobs::run` の上に載せた。

```rust
run(client, &JobRequest, Option<InputFile{path, filename, content_type}>, &mut impl JobSink, limit: Duration, cancel: Option<&CancellationToken>)
    -> Result<Finished{outputs: Vec<Written>, warnings}, JobFault>
trait JobSink { fn progress(&mut self, &Progress); fn open(&mut self, &OutputHead) -> Result<Option<Place{file, path, cap, shape}>, JobFault>; }
```

- 入力は要求の中へ、ディスクから流す。成果物は part ごとに `open` が作ったファイルへ書く (メモリに全部を置かない)。`None` を返した成果物は読まずに捨てる。
- **成果物は終わりの前に届く** ので、`Done` までは仮のもの。失敗・取り消し・時間切れでは、書いたファイルを `run` が全部消す。個数・型の検査 (3D・動画) は `Ok` のあとで呼び手がやる。
- 大きさは書きながら数える (`Place.cap`)。`X-AI-Output-Meta` の `bytes` があれば、先に上限と比べ、終わりで書いた量と照らす。`shape` があれば先頭の 16 バイトで型を確かめる。
- 取り消しは future を落とす (`cancel` の札・または呼び手が落とす) と要求が切れ、AI-Router がジョブを止める。1 時間 (チャット)・3 時間 (ファイルの画面) の上限は `limit`。
- 失敗は `JobFault` (取り消し・時間切れ・AI-Router の言葉・ジョブの失敗の code・大きすぎ・型が違う・大きさが違う・ディスク・呼び手の断り)。言葉にするのは呼び手 (チャットは `RouterFailure::of_job`、ファイルの画面は `fault_text`)。
- チャット側の受け皿は `ChatOutputs` (`turns/media.rs`): フィルタを通った成果物を保持者の `scratch` に書き、ジョブが済んでから `keep` する。3D と動画は個数 1 と型を確かめてから。
- 消したもの: `Lent`・`JobLease`・`JOB_POLL`・`run_job_with_progress`・`fetch`・`Remote` の held/clear/upload/fetch・`remove_left_jobs` と `startup.rs` の呼び出し・取り消しの競合の試験 (預かる仕組みごと無い)。
- code の読み替え: `restarted`→`router_restarted`、`files_not_allowed`→`jobs_not_allowed`、`files_full`・`file_too_large`・`file_not_found`・`job_not_found` は無い。`keeps_files()` は `runs_jobs()` (`token.jobs`)。`Needs::Router` の `files` は `jobs`。文字起こしの道具はジョブではない (`jobs: false`)。
- `media_transcript` は、ファイルを預けられなくなったので、バイト列で送る。ffmpeg を動かせる所では 16 kHz モノの FLAC に切ってから (動画をそのまま送らない)、動かせない所ではファイルそのまま。どちらも 128 MiB まで (メモリに持つ)。
- 試験の偽の AI-Router (`user_jobs/fake_router.rs`) は `multipart/mixed` で返す形に書き直した (枠は ai-router の `job_api/stream.rs` と同じ)。`jobs_cut()` が「呼び手が切れた」を数える。

## issue #1 (束が 1 つのモデル) で直した所

- `X-AI-Prefer-Row` と `X-AI-Row` の仕組みを、ハーネスから外した: `Extensions.prefer_row`・`RouterAsk.prefer`・`RouterAnswer`・`RowClient` の `Route{answered, held}`・`ModelRow.bundle`・`RouterLink.named_rows`・`TurnModels::answered/may_move`・`CardRow.fixed`・`UNHELD_READ`・`AgentLoop::rows_may_move/approval_for_reads`・`ApprovalPolicy::without_always`。思考の署名は、ターンの呼ぶ名前 (`model`) に結ぶ。
- `capabilities.bundles` を `rows` に一本化: `ai_chat/turns/upstream.rs` の `router_entries`、`ai_chat/router_vision.rs`、`services/assignments.rs`。束は `rows[]` の 1 行で、`external` は「中の使える行のどれかが公開 API」。画面のための型 (`ModelKind::Bundle`・`rows`・`up`) は残したが、作る所は無い (設定画面 C4 が使う側を外せる)。
- 試験の偽サーバーと、`bundles` を入れていた 7 か所の fixture を `rows` に直した。

### SE-33 の置き換え (親が判断してほしい点)

SE-33 の保証は「カードの結果は、クリックで名指した行だけが受け取る」だった。束の中の行を呼び手が名指せなくなったので、「答えた行にターンを固定する」仕組みは作れない。置き換えとして、**ターンが名指すモデル (束も 1 つ) をカードの行とした** (`served()` は行の key、AI-Router が会話を同じ行に留める)。束の中に公開 API の行があるときは、AI-Router が `external` を付ける (束の `RowInfo.external`)。保守的にして、`external` の行すべてで読み取りを断る案は、単独の公開 API の行 (Anthropic の行ほか) の読み取りが全部止まるので採らなかった。違う案が要るなら、`TurnModels::served` と `AgentLoop::read_card` で止める。

## 追加の修正

- `DELETE …/camera-words` が会話を見ていなかった (C5 の続き): URL を `/api/fs/ai/chat/sessions/:session_id/attachments/:id/camera-words` にし、`remove_camera_words` は会話 id で絞る。画面 (`ragChatTransport`・`useChatThread`・`chatTransport`) と `routes.ts` も追従。試験は持ち主と会話の両方 (別の利用者・同じ利用者の別の会話の両方が「見つからない」)。
- 番人 `video_and_mesh_generation_are_not_used_here` は `src/ai_chat/turns/` を対象から外した (チャットの道具が戻ってきたので、曲・動画・3D の名前はそこにある)。

## 検証

- `cargo check --workspace --tests`・`cargo test -p ai-harness --lib` (263 件)・`cargo test -p fs --lib` (1495 件通過)。
- 落ちた 4 件はこの段の前から (C2 の残り): `chat_files_of_the_server::every_file_of_the_chat_has_a_place` (`turns` が FILES に無い)・`duplicate_functions` (`own.rs` の `check_save`/`save`)・`metadata_extractor` の `mdx`・`api.generated.ts` の `audio_input` (これは上の作り直しで解消)。
- frontend: `tsc --noEmit` は `abcjs` が無い 2 件 (環境) だけ。vitest の chat・routes の失敗 9 件は同じ `abcjs` の解決失敗から。**`pnpm install` は TTY が無く中断した (共有の node_modules は触っていない) ので、これらは型のパッケージ 0.5.0 の上で走った**。0.5.0 と 0.6.0 の tarball を比べると、変わったのは `aiSettings.generated.ts`・`arbiter.generated.ts` (どちらもこのリポジトリは import しない) だけで、使っている `userJobs.generated.ts` は同じ。0.6.0 の `ai-router-types` を入れた tsc は、親が `pnpm install` したあとに 1 回見る。

## 見ていないこと

- `ChatMedia` の道具 (音楽・動画・3D・分離) を偽の AI-Router につないだ通しの試験は書いていない (`router_jobs` の試験が走り・取り消し・仮の成果物・大きさ・型を持つ)。dev での通しは親が載せてから。
- 実機の example-ai-router (v0.6.0) には載せていない。
