# チャットから TRELLIS.2 で高品質の 3D を作る (2026-11-30)

Issue #18。裏取りは `github-issues-12-18-triage-2026-11-30.md` (research)、段と決めは `github-issues-12-18-2026-11-30.md`
(plan) の B2〜B7。前提の取り込みは `ai-router-v0-8-0-adoption-2026-11-30.md`。AI-Router の側は `trellis2-mesh-2026-11-30.md`。

## 変えたこと

- **道具 `generate_3d_hq`** (`turns/make3d.rs`・`turns/media.rs`): AI-Router の `mesh` のジョブを `engine: trellis2` で頼む。
  欄は `format`・`pipeline`・`seed`・`texture_size`・`remove_background`。`format`・`pipeline`・`texture_size` の選択肢は
  `GET /v1/engines` の `mesh-gen.trellis2` が言うもの (`def_3d_hq`)。呼ばれたら同じ答えで確かめ、外れた値は頼む前に
  モデルが直せる誤りにする (`asked_trellis2`)。説明には時間 (約 1 分 / 4〜5 分 / 冷えていれば +約 3 分) と GPU を使うこと、
  glb ならテクスチャ付き・obj は頂点の色だけと書いた。
- **出す条件**: `mesh-gen` が使え (`MESHES_HQ` のスイッチ)、AI-Router が `mesh-gen.trellis2` を言い、`trellis2` の行が答える
  (`Needs::Router` の `engine`)。確認のカードは付けない (plan の「決め」)。
- **`generate_3d` は `engine: triposr`** を送り、`triposr` の行が答えるときだけ出す。`trellis2` の行が表に入っても、
  欄を省いた呼び出しが TRELLIS.2 に行かない。
- **失敗の文** (`told`) をエンジンごとにした。TRELLIS.2 の `out_of_memory` は「`pipeline` を `512` にするか、`seed` を変えて」、
  `invalid_params` は TRELLIS.2 の欄の名前を言う。
- **AI-Router が言ったことの通り道**: `Reachability::mesh_engines` (ハーネス、既定は `None`、`Arc` も転送する)・
  `ChatReach::mesh`・`Liveness::mesh_engines`。曲の `music_engine` と同じ形。
- **進み具合**: `make_3d` は前から `ChatOutputs` に進み具合を渡しており、TRELLIS.2 の段と割合 (`12% sparse_structure`) は
  そのまま出る。`job_progress_event` の試験に段の名前を足した。
- **番人** `video_and_mesh_generation_are_not_used_here` の正規表現に `Trellis2`・`trellis2` を足した。
- 画面: `chatTools.generated.ts` に行を、`ja.json`・`en.json` に道具の名前と説明を足した。

## 確かめたこと

- `cargo clippy --workspace --all-targets -- -D warnings`: 0 件。
- `cargo test -p fs --lib`: 1,642 件が通る。落ちた 1 件 (`api::serve::tests::one_file_is_served_whole_in_part_or_not_at_all`、
  この変更は触っていない) は単独で流すと通る (負荷の下の時間)。`cargo test -p ai-harness --lib`: 290 件。
- 足した試験: `make3d.rs` の 4 つ (TripoSR と TRELLIS.2 の欄の範囲・エンジンごとの失敗の文・ジョブの `engine` の綴り)、
  `media.rs` の `each_3d_tool_names_its_engine_and_trellis2_is_described_by_what_was_said`、`ports.rs` の
  `the_mesh_engines_said_are_read_through_the_turns_arc`。
- 画面: `tsc` 0 件、`src/chat` の vitest 117 ファイル・907 件。
- **本物のエンジンでは確かめていない**。AI-Router の側でも本物の TRELLIS.2 にはまだ当てていない (向こうの #22 の T7)。
  dev での通しは `user-actions-2026-11-24.md` の U17。

## 気づいたこと (直していない)

- `chatTools.generated.ts` の頭の書きは、ai-chat のリポジトリの試験 (`the_frontend_table_of_the_chat_tools_is_generated`、
  `-p ai-chat-server`) を生成元と言うが、その試験はこのリポジトリに無い。チャットを戻した (11-20) あとは手で直されていて、
  バックエンドの表とずれても止める番人が無い。
