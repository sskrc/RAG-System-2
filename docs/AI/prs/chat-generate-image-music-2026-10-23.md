# チャットの `generate_image` と `generate_music` (2026-10-23、段 N2・R2)

方針: [chat-features-2026-10-22.md](../plan/done/chat-features-2026-10-22.md) の N と R。行の項目は [generator-row-limits-2026-10-23.md](generator-row-limits-2026-10-23.md)。
エンジンの側は作らない (10-23 の回答)。約束 (`docs/ai-service-protocols.md`) で話すサーバーの URL を行に入れれば動く。

## 入ったもの

| 何を変えたか | どこ |
| --- | --- |
| **ツール** `generate_image` (prompt・negative_prompt・width・height・count・seed・title・parent_path)、`generate_music` (tags・lyrics・duration・seed・title・parent_path)。どちらも `Outbound` の確認待ち、最初から `defer` (名前と 1 行だけを出し、`tool_search` で定義を読む)。定義の文に、行の上限 (長辺・枚数・秒) を入れる | `ai_chat/tool_spec.rs`・`schema.rs` |
| **出す条件** `Switch::ImageGeneration`・`MusicGeneration`: 使い道 (`Purpose`) に割り当てた行、無ければ最初にその使い道に仕える行があるときだけ。行が無ければ、定義も出さず、呼んでも断り、**承認待ちのカードも行が消えたあとは動かない** (他の確認待ちと同じ関所) | `tool_spec.rs` |
| **呼び出し → カード** 寸法・枚数・長さを行の上限に切って (縦横比は保ち 16 の倍数)、カードの引数と文に切ったあとの値を出す。保存先は `parent_path`、無ければ開いているフォルダ。書けないフォルダ・見えないフォルダはカードの前に断る | `ai_chat/generation.rs` (新) |
| **承認 → ジョブ** `services::user_jobs::generation::start_generation`。API も同じ入口を呼べる。行・フォルダ・上限・ファイル名を決め、`RemoteAiWork` (S1) の利用者のジョブにする。チャットのジョブの表示 (`chat_job`) が進み具合と取り消しを出す | `services/user_jobs/generation.rs` (新) |
| **複数ファイル** 画像 `count` 枚は、1 枚ずつ `FileOps::create_unique` で保存先に入る (`<題>-1.png`、`<題>-2.png`)。1 枚は `<題>.png`。同じ題が既にあれば `<題> (2)` から空いている最初の名前にする (別の生成と混ざらない) | `generation.rs` |
| **応答の検査** (`output_check.rs`)。画像: PNG の寸法を先に読み、行の長辺を超えるものを、デコードする前に断る。そのあと全部デコードできること (メモリ 512 MiB まで)。音楽: ffprobe で音の流れがあり絵が無いこと、長さが行の上限 + 2 秒以内、ffmpeg が最後まで読めること (エラーが 1 行でも出れば断る)。どれも失敗したら、そのファイルは残さずジョブが失敗する | `services/user_jobs/output_check.rs` (新) |
| **音楽の拡張子** 約束は WAV・FLAC・MP3・Ogg のどれでも良いので、エンジンが返した種類で名前の拡張子を決める (`JobRun::name_output`)。ジョブの出力名と、取り込み (`finish`) とダウンロードは、表の今の名前を読む | `user_jobs/mod.rs`・`remote_ai.rs`・`heavy.rs` (`audio_extension`) |
| 生成のツールのジョブの種類 `ToolJob::Generation` (画面の `chatTools.generated.ts`)。カードの 3 つの試験の表を、生成のツールが加わった形に直した (本文の引数が編集のツール以外にも、確認待ちを作るツールの prompt にある) | `tool_spec.rs` |
| 記録: 生成する文 (prompt・tags・lyrics) は `body` の引数なので、ループの番人の署名から外れる。監査の行に出すのは出力の名前だけで、prompt は出さない (`describe` が出さない) | `tool_spec.rs`・`remote_ai.rs` |

## 判断

- **確認待ちにする。** 入力した文は設定した生成サーバー (別の機械) に送られ、GPU を数分占める。カードの注意にそう書く。
- **行が無ければツールを出さない。** 割り当てが無いときは、その使い道に仕える最初の行 (W1 の `rows_for` の規則)。
- **サーバーの値は信じない。** 寸法・長さの上限は行のもので、バックエンドが送る前に切り、返ってきたものにも同じ上限をかける。
- **進み具合は `tool_progress` でなく、チャットのジョブの表示で出す。** `ffmpeg_convert` と同じ道。ツールのカードはジョブの `job_id` で追う。

## 検証

- `cargo test -p fs --lib` の追加分が通った: `ai_chat::generation` の 3 件 (行が無いときのツールの断り・出す条件と定義の上限・上限に切ったカード・承認でフォルダに 2 枚の PNG・エンジンに送った本体・同じ題の `(2)`・見えないフォルダの断り・行が消えたあとのカードの断り、音楽の長さの切り詰めと `.wav` の名前、引数の読み方)、`user_jobs::output_check` 2 件 (大きすぎる・途中で切れた・PNG に見せかけた画像、長すぎる・途中で切れた・WAV に見せかけた・絵のある音)、`remote_ai` の追加 2 件 (行の長辺を超える画像でジョブが失敗し何も残らない、種類で名前が決まる)、`generation` の純粋な関数の 3 件 (切り方・長さ・名前の作り方)。模擬のエンジンは S1 のもの (`ai_service_client::mock`) で、約束で話す。
- `cargo clippy --workspace --all-targets -- -D warnings` は警告 0 件。`cargo test --workspace --lib` は、環境の理由の 2 件 (`child::a_child_cannot_read_the_workers_environment`、`documents::pdftotext_and_soffice_give_the_text_through_the_converter`) と rag-core の `converter_sandbox` の 1 件を除いて通った。
- `tsc --noEmit` と、`AIChat`・`Config`・`types` の vitest (127 件) が通った。

## 実機で確かめていないこと

- 本物のエンジン (FLUX.2・YuE2 を約束で話す層に載せたもの) では試していない。層はこのリポジトリに無い。層ができたら、行の URL に入れて、チャットで 1 枚・1 曲を作り、同じ GPU のグループのインデックスが止まって終わると再開すること、取り消しがエンジンの仕事を止めることを見る ([device-verification-pending-2026-10-13.md](../research/done/device-verification-pending-2026-10-13.md))。
- 設定画面の欄 (上限・ライセンスの欄) は W2 の後。
