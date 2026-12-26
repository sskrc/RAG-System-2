# チャットの採譜 `transcribe_music` で JSON・MIDI も受け取る (2026-12-14)

方針は plan `music-chat-transcribe-formats-2026-12-14.md`。調査は `chat-transcribe-music-lead-sheet-only-2026-12-14.md`。
AI-Router の側は v0.15.0 (向こうの `music-gen-transcribe-formats-2026-12-14.md`・`release-v0-15-0-2026-12-14.md`、sskrc/ai-router#27)。

## 変えたこと

- **AI-Router v0.15.0 を取り込んだ**: `ai-router-assets.manifest.json` を `assets-dist.py pin` で v0.15.0 に (sha256 は向こうの記録の表と一致: crate の束 `1d8bb79b…`・types の tgz `4510f9c3…`)。`package.json` の override と `apps/frontend-web/package.json`、`pnpm-lock.yaml` (tgz の名前・integrity `sha512-9dOBAWuX…`、前の版と同じ `openssl dgst -sha512 -binary | base64` で計算)、`apps/backend-rs/Cargo.lock` (`ai-router-client`・`ai-contract`・`llm-wire`)、CLAUDE.md の版。
  - `MusicCapabilities` に `score_formats` が増えた。`api.generated.ts` を書き直し、生成の一覧 (`response_types.rs`) に `ScoreFormat` を足した。
- **`transcribe_music` の `format`** (`media.rs`):
  - `transcription_formats`: `abc` と、`music-gen` のエンジンが `score_formats` で言った形 (約束の順: `abc`・`json`・`midi`・`all`)。何も言わないエンジンには `format` を出さない。
  - `format` の説明は、出す形ごとに何ができるか (`score-1.json` は音符・拍・調・コード・構成、`score-1.mid` は MIDI) と「省くと abc」。
  - `transcription_params`: `abc` 以外は `params.score_format` にする。`abc` は送らない (今までの道)。言っていない形は、AI-Router に頼む前にモデルへ直させる。
- **説明に限界を書いた**: 「譜になるのは歌の旋律と、歌の無いところの主な楽器の旋律 (2 声)、コード記号・調・構成・拍までで、ベース・伴奏の和音・ドラムなどのパートは譜になりません (パートごとの採譜はできません)」。調査にあった「フル採譜です」「特定パートの採譜が必要なら」という答えを、説明で止める。結果の文は変えていない。
- **出力**: `is_score_output` が `.abc` だけを楽譜としていたので、`.json`・`.mid` (`application/json`・`audio/midi` ほか) も楽譜にした。`OutputFilter::ScoreOnly` はそれらを残し、`AudioOnly` は落とす。
- **MIDI は音でない**: `kind_of` は `audio/*` を `Kind::Audio` にしていた。MIDI がそのままだと、採譜・カバー・文字起こしの入力 (`Kind::Audio`・`Kind::Video`) に選ばれる。MIDI の型 (`is_midi`) は `Kind::Document` にした。道具の出力を残す道 (`TurnFiles::keep` → `store.adopt`) は渡した種類をそのまま書き、`told_kind` (`ports.rs`。ほかの道具が `document` と言った音声・動画を音・動画に戻す) は通らない。`told_kind` が効く `append`・`adopt` は、ハーネスの道具が自分の id で書くファイルだけ。入力の種類は `input_of` が保存された種類で見る。
- 画面: 採譜の道具はジョブを道具の中で待ち、作ったファイルは会話の添付になる (アプリのジョブの行ではない) ので、ジョブの行の出力を `.abc`・画像・音だけにする `jobOutputAttachments` は通らない。`.json`・`.mid` は普通のファイルの添付で、開くとファイルの画面になる。
- 試験用の偽の AI-Router (`services/user_jobs/fake_router.rs`) は変えていない。楽譜の形を通す試験が無い (チャットの道具は、頼む中身と出力の見分けを単体で試す)。

## 試験

- 新しい試験:
  - `a_transcription_is_written_in_the_forms_its_engine_says`: 形の並び・`score_format` の付け方・`abc` は送らない・言っていない形は直させる・言わないエンジンには出さない・説明にリードシートの限界。
  - `the_notes_of_a_transcription_are_its_score_and_midi_is_no_sound`: `.abc`・`.json`・`.mid` は楽譜で音でない・`audio/midi` は `Document`。
- `cargo test --workspace` (`RAG_WRITE_GENERATED=1`): `fs` 1,747 通過 (2 ignored) ほか全部通った。落ちたのは `rag-core` の `logging::tests::source_tree_logs_through_tracing_not_the_console` の 1 つだけで、前の記録 (`music-chat-quality-2026-12-14.md`) と同じく、この変更の前から落ちている。
- `cargo clippy --workspace --all-targets`: 出たのは既存の `design_page.rs` の 1 件だけ。

## dev に入れた (2026-12-14)

| | 前 | 後 | 流した回 |
| --- | --- | --- | --- |
| dev (`example-dev`) | `facbb90b` (11:31 に起動) | `52ee7d56` | `./async-setup.sh --dev rag-dev.toml` 1 回 (12:53:23〜12:59:44、6 分 21 秒、終了コード 0) |

- `systemd-run --user` の一時ユニットで流した。DB の形の変更は無いので、DB は触っていない。demo・lan には触っていない (利用者の指示は dev だけ)。
- 確かめたこと: `rag-backend`・`rag-index-worker`・`caddy` が active。`rag-backend` は 12:59:44 に起動し、journal に warning 以上は無い。`:28080/` は 200。
- 画面の型: dev のコンテナで `rag-frontend-dev` として `tsc -b --noEmit` を流し、通った (`node_modules` の `@sskrc/ai-router-types` は 0.15.0)。
- `example-ai-router` は先に v0.15.0 に入れ替わっている (向こうの `release-v0-15-0-2026-12-14.md`)。dev の AI-Router のトークンで `/v1/engines` を読むと、`music-gen` (YuE2-V100) の `score_formats` は `["all","abc","json","midi"]`、`ace-step` は `[]`。道具の定義はこの能力から作るので、dev の `transcribe_music` には `format` (`abc`・`json`・`midi`・`all`) が出るはず (定義を返す API は無いので、動いている定義そのものは見ていない。作り方は単体の試験で見た)。
- 同じトークンで、`example-dev` から `example-ai-router` に `cover` + `only_score` + `score_format` を `all`・`json`・`midi` で 1 回ずつ頼み、本物の YuE2-V100 から `score-1.abc`・`score-1.json` (`notes` 12 個)・`score-1.mid` (`MThd`、292 B) が返った (12 秒の正弦波の旋律 C-E-G-E)。

## 残り

- チャットのモデルが実際に `format` を選んで呼び、`.mid` が画面で鳴るところは見ていない (会話を流すのは利用者。user-actions の U61 へ移した)。
- demo・lan は入れ替えていない。そちらの `transcribe_music` は ABC だけで、説明にリードシートの限界はまだ無い。
- YuE2-V100 の採譜はリードシート (旋律 2 声・コード・調・構成・拍) のままで、ベース・ドラムのパートを起こす道は無い。説明でそう言うようにしただけで、パートごとの採譜はエンジンの側の話。
