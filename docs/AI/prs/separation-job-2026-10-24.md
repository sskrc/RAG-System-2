# 音源の分離のジョブと画面 (段 U2、2026-10-24)

方針は [chat-features-2026-10-22.md](../plan/done/chat-features-2026-10-22.md) の U。エンジン側 (`separator` の ai-worker のモード・`/api/ai/separate`・`models`) は段 U1 で、ここでは作っていない。約束 (`docs/ai-service-protocols.md`) と `ai_service_client` の入口 (`heavy.rs`) と、約束で話す模擬のエンジン (`mock.rs`) だけで確かめた。

## 何を変えたか

- **ジョブ** (`services/user_jobs/separation.rs`、`Work::Separation`):
  1. ffmpeg (メディアの順番待ちの `ConvertMedia`) が、元のファイルの最初の音声トラックを PCM の WAV (16 bit・44.1 kHz・ステレオ) にする。動画も同じ。Python のエンジンには、この WAV だけを渡す。元のファイルの容れ物は渡さない。
  2. `RemoteAiWork` (`remote_ai.rs`) がエンジンのジョブを走らせ、stem をジョブの作業場所に取る (`with_destinations` を足した: 取り先を、ジョブの出力でなく呼び手が決める)。
  3. ffmpeg が stem ごとに、選んだ形式 (flac・wav・mp3) でジョブの出力に書く。ジョブの枠が 1 つずつ `FileOps::create_unique` で元のファイルと同じフォルダに入れる。名前は `<元の名> (ボーカル).flac` など。既にある名前は上書きせず `_1` が付く。
- **開始** (`separation::plan`、`start_job` の `WorkRequest::Separation`):
  - 音声か動画の拡張子だけ受ける。使う行は用途の割り当て (`Purpose::Separation`)。行が無ければ「切り替えが切れている」(`StartError::Disabled`)。
  - 長さは ffprobe で測り、`settings!` の `separation_max_minutes` (既定 30、env `SEPARATION_MAX_MINUTES`) を超えたらジョブを作る前に断る。WAV にしたあとも、長さの言い分を超えていれば止める。
  - モデル: エンジンの `GET /api/ai/models` と、行の項目 `allowed_models` (管理者が許した一覧) の共通部分だけ。一覧が無い行は、エンジンが最初に挙げるモデルだけ。許していないモデルは 400。
  - 出力の名前はモデルの stem の数だけで、開始のときに決まる。stem の呼び名は `stem_label` (ボーカル・伴奏・ドラム・ベース・その他・ピアノ・ギター。知らない呼び名はそのまま)。
- **API:** `POST /api/fs/jobs` の `{"kind":"separation","source_uuid","model_id?","format":"flac|wav|mp3","save_to_storage"}`。`GET /api/fs/jobs/capabilities` に `separation` (読む拡張子・形式・長さの上限、行が無いと null)。`GET /api/fs/jobs/separation/models` は、使ってよいモデルをエンジンに聞いて返す (能力の一覧には入れない: 能力は同期で、あちこちが読む)。
- **チャット** (`ai_chat/separation.rs`): `separate_audio(source, model?, format?)`。defer・確認待ち・行が無いと出ない。カードに、モデルと作られるファイル名を出す (呼んだ時点で拒む: 音声でも動画でもない・フォルダ・書けない・許していないモデル)。承認で `start_job` (`ffmpeg_convert` と同じ入口) を呼び、元のファイルはカードが固定した uuid で引く。
- **画面** (`Modals/SeparationModal.tsx`・`useSeparationModels.ts`・CSS Modules): 変換のダイアログと同じ枠・語彙 (`modal-sheet`・`ui-selectable-row`・`ui-primary-action`・`useModalLayer`)。モデルの一覧 (作る stem つき)・形式の選択・長さの上限。詳細パネルの「その他」のメニューに「音を分ける」(`canSeparate`)。日本語・英語。
- **行の項目:** `allowed_models` (`RowField::AllowedModels`、`separation` の行だけ)。設定画面に出す欄は W2 の担当 (まだ無い)。
- `deploy/ai-services.json` に `separator` の行を足した (runtime なし・family=separation)。U1 が同じ行を runtime・unit・install・port 付きで足すので、そちらを採る。
- e2e の模擬 (`explorer.mjs`): 能力に `separation` (指定した場面だけ)、場面 `ex-separation`。

## 試験

- `services::user_jobs::separation::tests` (6 本): 名前・拡張子・長い名前、ffmpeg が作った WAV (44.1 kHz ステレオ) だけがエンジンに届く、stem が元のフォルダに指定の形式 (fLaC・mp3・wav) で入る・既存の名前を上書きしない・エンジンのジョブが消える、許したモデルだけ (一覧あり/なし・エンジンに無い行)、長さの上限・他人のファイル・音でないファイル・行が無い、のいずれも job を作る前に断る。
- `ai_chat::separation::tests`: 行が無いとツールが出ない・カード・拒む 5 通り・他人のファイル・承認でファイルができる・行を外すとカードが効かない。
- `api::jobs::tests`: 能力と許したモデルの一覧・要求の読み・形式の 400。
- フロント: `SeparationModal.test.tsx` (一覧・開始の本体・既定・理由の表示・サーバーの断り)、vitest 全体・tsc・eslint。実画面は e2e の場面で見た。
- `cargo clippy --workspace --all-targets -- -D warnings` は 0 件。

## 直したもの (前の段の取りこぼし)

- 字幕の翻訳 (I1) の `api/subtitle_translate.rs` が `StatusCode::INTERNAL_SERVER_ERROR` を直に返していて、`api::error::tests::api_errors_are_app_errors` が落ちていた。`AppError::internal` にした。

## 確かめていないこと

- 実物の分離のエンジン (U1): 長い録音・メモリ・VRAM・時間。分離の進み具合の出方は模擬のもの。
- 動画のファイルの実物 (mp4 の複数の音声トラックのとき、最初のトラックを使う)。
- 画面の「分ける」からの実際の開始 (模擬の API では開始までは見ていない。ダイアログと本体はテストで見た)。
- 既存の試験で、このホストで落ちるもの: `converter_sandbox`・`child::a_child_cannot_read_the_workers_environment`・`pdftotext_and_soffice…` (環境)、`cssModules.test.ts` の `VoiceProjectPreview.module.css` 2 件 (F3 の担当)。
