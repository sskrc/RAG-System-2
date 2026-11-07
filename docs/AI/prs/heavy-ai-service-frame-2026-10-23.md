# 重い AI サービスの共通の枠 (段 S0・S1) (2026-10-23)

方針: chat-features-2026-10-22.md の S (段 S0・S1)。

読み上げ (`tts`)・音源の分離 (`separation`)・画像生成 (`image-gen`)・音楽生成 (`music-gen`) の 4 つを、
1 つの枠で扱えるようにした。エンジンそのもの (Kokoro・python-audio-separator) は、まだ入れていない (段 F1・U1)。

## 決めたこと (S0)

- **読み上げは 1 回の要求で返し、分離と生成はジョブにする。** ジョブは、作る・様子を聞く・結果を 1 つずつ取る・消すの 4 つの要求。
  - 理由は出来上がりの質。進み具合を出せる。取り消しでエンジンの GPU の仕事が止まる (接続を切るだけでは止まらないことがある)。
    AI ノードのゲートウェイの時間切れに左右されない。出力ごとに上限を決めて、ディスクへ直接書ける。
  - 方針では「生成の 2 つの系統で同じ形」だったが、分離も同じ形にした。長い録音の分離も、進み具合と取り消しが要るのは同じだから。
- 4 つの系統に共通の `GET /api/ai/about` (エンジン・版・ライセンス・クレジット) を足した。設定画面のクレジット (F) はここから出す。
- 約束は [docs/ai-service-protocols.md](https://github.com/sskrc/ai-router/blob/main/docs/ai-service-protocols.md) に書いた。エンジンを替える人は、この文書だけを読めば足りる。

## 入ったもの (S1)

| 何を変えたか | どこ |
| --- | --- |
| 行に `runtime` (このリポジトリが動かすプログラム: `ollama`・`ai-worker`・`whisper`) を足した。系統 (`family`) は約束を表し、`tts`・`separation`・`image-gen`・`music-gen` を足した。サービス `image-gen`・`music-gen` (runtime なし) を足した | `deploy/ai-services.json`、`core/src/ai_services.rs` (`Family`・`Runtime`・`family_of`) |
| 一覧の試験を「`runtime` のある行は `unit`・`install`・`port` を持ち、無い行はどれも持たない」に置き換えた | `core/src/ai_services.rs` |
| セットアップは `runtime` で選ぶ (ユニット・ゲートウェイの振り分け・ai-worker のモードのユニット)。`ai_services` の出力に 7 列目の `runtime` | `setup/lib/ai-services.sh`、`setup/container/95-units.sh`、`setup/host/20-config.sh`、`core/src/setup_script.rs` の試験 |
| ai-worker は `runtime` が `ai-worker` の行をモードにする | `apps/ai-worker/main.py` |
| 約束の入口: `about`・`voices`・`speech`・`separation_models`・`separate`・`generate_image`・`generate_music`・`job`・`await_job`・`fetch_job_output`・`delete_job`。要求は送る前に範囲を確かめ、応答は上限まで読み、ジョブと出力の形 (id・名前・数・大きさ・`Content-Type` と先頭のバイト列) を確かめる | `core/src/ai_service_client/heavy.rs` (新。`ai_service_client.rs` は `ai_service_client/mod.rs` へ移した) |
| 約束で話す模擬のエンジン (試験だけ)。4 つの系統の経路を全部持ち、偽りの大きさ・違う種類のバイト列・失敗・形の外の id を起こせる | `core/src/ai_service_client/mock.rs` (新、`test-support`) |
| 系統で行を選ぶ `endpoints_for_family` | `core/src/config.rs` |
| `InteractiveLease::for_turn`・`for_tool` は、呼び手が保持者の名前を渡す (`ai-chat`・`ai-chat-subagent`・`ai-chat-tool`、のちに `subtitle-translate-<uid>`)。名前には固有の接尾辞を付け、同じ名前の 2 つの保持が互いを終わらせない | `core/src/arbiter/gpu.rs`、`src/ai_chat/{runtime,subagent,media}.rs` |
| 利用者のジョブは複数のファイルを作れる。`UserJob.outputs: [{name, uuid}]` (`output_name`・`output_uuid` は消した)。`source_name` は読むファイルの無いジョブ (生成) で `null`。取り込みは 1 つずつ `create_unique`。ダウンロードは `?output=<n>` | `src/services/user_jobs/mod.rs`、`src/api/jobs.rs`、`types/userJobs.generated.ts` |
| `JobKind` に `separation`・`image-generation`・`music-generation` (kebab-case に)、監査の `Source` にも同じ 3 つ | `src/services/user_jobs/mod.rs`、`src/fsops/actor.rs` |
| エンジンのジョブを利用者のジョブとして走らせる枠 `RemoteAiWork`: 行のグループを `UserJob` の順で保持 → 同じグループの他のサービスを下ろす → 開始 → 進み具合を写す (取り消しでエンジンのジョブを消す) → 出力を上限と種類を確かめて 1 つずつ取る → エンジンのジョブを消す → モデルを下ろす。行の系統と頼む仕事が合わなければ作らない | `src/services/user_jobs/remote_ai.rs` (新) |
| GPU のグループを利用者のジョブとして保持するのを `JobRun::hold_group` の 1 つにした (高解像度化もこれを使う) | `src/services/user_jobs/{mod,upscale}.rs` |
| 画面: ジョブの一覧の名前を出力の名前から、複数の出力を全部ダウンロード、3 つの種類のアイコン。チャットのジョブの種類の読み取り。設定画面のサービスの選択肢に「画像生成」「音楽生成」(ja/en) | `apps/frontend-web/src/…`、e2e の模擬 (`scenarios/chat.mjs`) |
| 文書 | `docs/ai-service-protocols.md` (新)、`docs/ai-features.md`、`docs/settings-reference.toml`、`setup/host/10-settings.sh` の説明 |

各系統の要求を組み立てるところ (分離の WAV を ffmpeg で作る・画像の寸法を行の上限で切る・音楽の長さ) と、
出力の深い検査 (画像のデコードと寸法、音声の ffmpeg の確かめ) は、それを使う段 (U2・N2・R2) で入れる。

## 試験

- `cargo test -p rag-core --lib`: 新しい試験 (読み上げの WAV と、送る前に断る要求・トークン・ジョブの出力の上限と種類・大きさを偽るエンジン・
  形の外の id・取り消しでエンジンのジョブが消える・失敗の伝わり方・種類の見分け・保持者の名前・セットアップが runtime で選ぶ) を含め、
  289 件が通った。落ちたのは `converter_sandbox` の 1 本で、マウント名前空間が作れない環境のため (この変更と無関係)。
- `cargo test --workspace --lib` (fs): 1340 件が通った。落ちたのは既知の 2 本 (`child::a_child_cannot_read_the_workers_environment`、
  `documents::pdftotext_and_soffice_give_the_text_through_the_converter`) で、環境の理由。
  新しい試験: 生成は読むファイルが無く、画像ごとに 1 ファイル・エンジンのジョブは消える / 出力をフォルダへ 1 つずつ空いている名前で取り込む
  (`a.png` があれば `a_1.png`、元のファイルは上書きしない) / 取り消しでエンジンのジョブが消え、作業の場所も残らない /
  作らなかった出力・種類の違う出力・エンジンの失敗はジョブを失敗にし、何も残さない / 行の系統と仕事が合わないと作らない・
  まだ行の無い系統 (tts・separation) では選ぶ行が空。
- `cargo clippy --workspace --all-targets -- -D warnings`: この変更の分は 0 件。ホストの clippy (1.93) は、触っていない
  `core/src/openai_compat.rs:788` (nonminimal_bool)・`core/src/scratch.rs:138` (unnecessary_cast)・`src/vfs/link.rs:31`
  (collapsible_else_if) を指摘する。この 3 つを許して流すと 0 件。
- `tsc --noEmit`、`vitest` (ジョブの 3 ファイル・locales・Config)、`eslint` (触ったファイル、警告は前からの `any` だけ)、
  `scripts/check-shell.sh` (shellcheck 0.10.0: 警告は前からの `async_prepare_logs` の SC2120 だけ)、
  `scripts/check-settings-registry.sh` が通る。

## 実機で確かめていないこと

- dev のセットアップを流し直していない。`ai_services` の 7 列目で、ユニット (`rag-yomitoku`・`rag-face`・`rag-clip`・`rag-whisper`) と
  AI ゲートウェイの振り分けが前と同じに作られることは、setup_script の試験だけで見ている。次のセットアップで `systemctl list-units 'rag-*'` を確かめる。
- 本物のエンジンは無い (画像生成・音楽生成はこのリポジトリで作らない、読み上げと分離は F1・U1)。どの系統も模擬のエンジンでだけ確かめた。
- ジョブの一覧で複数の出力を全部ダウンロードする動きは vitest だけ。実画面は、分離 (U2) か生成 (N2) が入ったときに確かめる。
