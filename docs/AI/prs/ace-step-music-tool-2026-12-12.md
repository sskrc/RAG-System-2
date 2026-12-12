# AI チャットの曲の生成で ACE-Step を指定できるようにした (2026-12-12)

sskrc/RAG-System-2#40。方針は plan `ace-step-music-tool-2026-12-12.md`。
AI-Router の側は v0.13.0 で ACE-Step を専用の種類 `ace-step` (family は `music-gen`) にした
(AI-Router の `ace-step-service-2026-12-12.md`・`release-v0-13-0-2026-12-12.md`)。

## 変えたこと

- **AI-Router v0.13.0 を取り込んだ**: `ai-router-assets.manifest.json` (crate の束・types の tgz)、`package.json` の override と
  `apps/frontend-web/package.json`、`pnpm-lock.yaml`、`apps/backend-rs/Cargo.lock` (`ai-router-client`・`ai-contract`・`llm-wire`)、CLAUDE.md の版。
  - `MusicEngine` に `service` (種類の名前) が、`MusicCapabilities` に `min_seconds` が増えた。`JobRequest::service` で種類を名指せる。
  - `api.generated.ts` を書き直した (`MusicCapabilities.min_seconds`)。
- **音楽のエンジンは種類の名前で引く**: ハーネスの `Reachability::music_engine(&str)` (`tool_spec.rs`)、`ChatReach` (`ports.rs`) は
  `MusicEngine::service` で探す。YuE2 (`music-gen`) と ACE-Step (`ace-step`) は同じ family なので、family では区別できない。
- **ジョブは種類の名前で送る**: `media.rs` の `job`・`job_filtered` の `engine` を `Option<&str>` にし、`JobRequest::service` に入れる。
  `generate_music` は `music-gen`、`generate_music_turbo` は `yue2-turbo`、カバー・採譜は今までの選び方のまま種類の名前で送る。
- **道具 `generate_music_ace_step`** (`media.rs`):
  - AI-Router が `ace-step` の行を持ち、それが応えるときだけ出す (`Needs::Router { engine: Some("ace-step") }`)。
  - 引数は `tags`・`lyrics` (省くと歌なし)・`duration` (必須、エンジンの `min_seconds`〜上限。ACE-Step は 10〜)。楽譜を作らないので `output` は出さない。
  - 実行は `tags`・`lyrics`・`duration` だけを送り (plan は送らない、送ると断られる)、音声だけを返す。
- **`duration` の下限**は、決め打ちの 5 でなく、エンジンの言う `min_seconds` で書き・確かめる (`music_properties`・`check_duration`)。
  楽譜を作らないエンジン (`scores()` が偽) の道具には `output` を出さない。
- **画面**: `chatTools.generated.ts` に 1 行 (生成する試験は今のリポジトリに無いので手で足した)、言葉 (ja「音楽生成 (ACE-Step)」・en)、
  `capabilityGuide.ts` で `music` の能力に入れた。

## 試験

- `cargo test --workspace` (`apps/backend-rs`): 新しい試験 `the_ace_step_tool_asks_for_seconds_and_offers_no_score`
  (`duration` が 10〜行の上限で必須・`output` 無し・別の種類のエンジンでは書かない・9 秒は断る・表の行が `ace-step` を要る)。
  道具の数 20 → 21。初回に落ちた 3 つのうち `api.generated.ts` は書き直し、道具の数は直し、
  `delete_name_tests::a_folder_of_the_callers_own_is_deleted_whole` は単独で流すと通った (並べたときだけ落ちる、この変更とは関係なし)。
- `cargo clippy --workspace --all-targets`: 出たのは既存の `design_page.rs` の 1 件だけ。
- 画面: `tsc -b` は通った。`vitest run` は 3965 通過・5 失敗。失敗は `style/` の 3 ファイル (`FileExplorer.module.css`・`PhotoFilterBar.module.css`・
  `RemoveBackgroundAction.tsx`、この変更で触っていない) と、写しに `web-assets.manifest.json` を置かなかった 1 つと、時間切れ 1 つ。
  作業ツリーの `node_modules` がコンテナのビルド用の利用者の持ち物で書けないので、写し (`git` の外のファイルを除いた) で流した。

## 残り

- 実機の ACE-Step で、チャットから曲を作れることを見る (AI-Router の `ace-step-music-gen-remaining-2026-12-12.md` の R1〜R6 と同じ機械)。user-actions の U58。
  ai-router-dev には `ace-step` の行 (V100 の機械の `:18510`) が既にあり、dev・demo のチャットにこの道具は出ている (下の「dev・demo に入れた」)。
  曲を実際に作って聴くのは利用者 (GPU を使い、耳で聴く)。

## dev・demo に入れた (2026-12-12)

| | 前 | 後 | 流した回 |
| --- | --- | --- | --- |
| dev (`rag-system-dev`) | 12-11 ごろのビルド | `5bfc598e` | `./async-setup.sh --dev rag-dev.toml` 1 回 (23:17〜23:23、6 分 21 秒、成功) |
| demo (`rag-system-demo`) | `0fe1a0f6` | `5bfc598e` | `./async-setup.sh rag-demo.toml` 1 回 (23:23〜23:30、6 分 15 秒、成功) |

- どちらも `systemd-run --user` の一時ユニットで流した。`0fe1a0f6` から DB の形の変更は無いので、DB は触っていない。
- 確かめたこと: どちらも `rag-backend`・`rag-index-worker`・`caddy` が active。dev の `fs` は 23:23 のビルドで、起動後の journal に error・panic は無い。
  demo の `/api/fs/system/version` は `5bfc598e` (dirty なし)、`https://demo.rag-system.reach-world.net/` は 200、
  `/api/fs/ai/chat/capabilities` の AI-Router は `up` で、道具に `generate_music`・`generate_music_ace_step`・`cover_music`・`transcribe_music` が出ている
  (ai-router-dev に `yue2-turbo` の行は無いので `generate_music_turbo` は出ない)。demo の journal の ERROR は見本の写真の解析の失敗 (ファイルごと、12-07 から出ているもの) だけ。
- 曲を作って聴くのはしていない (user-actions の U58)。
