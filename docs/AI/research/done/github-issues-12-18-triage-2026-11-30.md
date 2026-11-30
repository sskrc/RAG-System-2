# GitHub Issue #12〜#18 の裏取り (2026-11-30)

> 11-30: ここから出た修正は全部入った (`github-issues-12-18-2026-11-30.md`、plan)。#13 の分割も S1〜S8 が済んだ。

11-30 の時点で開いていた Issue は #12・#13・#14・#15・#18 の 5 件。直す前に、主張がいまのコード
(`472ba579`) で成り立つかを確かめた。ここには事実と判定だけを書く。直し方と順番は
`github-issues-12-18-2026-11-30.md` (plan)。

判定の語は `github-issues-2-13-triage-2026-11-24.md` と同じ (**正しい**・**一部**・**誤り**)。
手間の大きさは「直さない」の理由にしない。

## まとめ

| Issue | 主張 | 判定 | 直すか |
| --- | --- | --- | --- |
| #12 | 使われないもの (11-24 に対応済み、残りは手元の残骸) | 正しい。リポジトリの側は済み | 残骸の削除は利用者の操作 U15 のまま。Issue は閉じる |
| #13 | 大きいファイル・関数の分割 | 正しい (11-24 に裏取り済み)。段は 1 つも済んでいない | `backend-large-file-split-2026-11-24.md` (plan) で進める |
| #14 | `probe_status` が URL を含む理由を作る | 正しい。呼び手は 0 | 消す |
| #15 | `svgSanitize.ts` が 2 本 | 正しい。違いはコメントだけ | 1 本にする |
| #18 | チャットから TRELLIS.2 を呼ぶ | 正しい。前提の AI-Router v0.8.0 は出た | 行う |

## #12

- 11-24 の対応 (`edce16e5`) のあと、残りは git の管理外の残骸 (`apps/ai-worker/`・`apps/e2e-kit/`・
  `apps/ai-types/`・`native-stack/`・`.web-assets-dist/`・`.pytest_cache/`・`scripts/setup/__pycache__/`・
  `deploy/support-services/searxng/core-config/`) だけ。11-30 にも全部ある。
- これらは `user-actions-2026-11-24.md` の U15 が追っている。追跡していない手元の物は消さない決まりなので、
  ここでは消さない。Issue に残る作業はリポジトリの側に無い。

## #13

- 進捗の表 (S1〜S8) は全部空。`chat/harness/src/mcp.rs` は 4,446 行から 4,343 行に変わった (別の作業)。
  `src/api/shares.rs` は 7,102 行のまま。

## #14

- `apps/backend-rs/core/src/http.rs` の `probe_status`・`StatusProbe`・`ProbeOutcome` を使う所は、
  ワークスペースのどこにも無い (`grep`)。`ProbeOutcome::Down(error.to_string())` は `reqwest::Error` の
  `Display` で URL を含む。同じファイルの `AI_STATUS_MAX_BYTES` は `read_status_json` と
  `arbiter/media.rs` が使うので残る。

## #15

- `src/utils/svgSanitize.ts` と `src/chat/ui/svgSanitize.ts` の差はコメントだけ (diff で確かめた)。試験も
  2 本あり、差は例の URL とコメントだけ。
- 読む所: utils 版は `components/Markdown/imagePolicy.ts`・`GerberViewer.tsx`・`GraphvizPreview.tsx`、
  chat 版は `chat/ui/markdown/imagePolicy.ts` (`cssFetchesOutside` だけ)。
- `src/chat/` から `src/utils/` を読む前例がある (`chat/ui/clipboard.ts`)。境界を禁じる番人は無い。

## #18

- AI-Router の Release `v0.8.0` が出た (Issue のコメント)。`SHA256SUMS` と `assets-dist.py pin` の
  sha256 は一致した。
- v0.8.0 の crate で `cargo check --workspace --all-targets` を流すと、止まるのは試験の手伝い 1 か所だけ
  (`services/ai_router.rs` の `SpeechEngines` に `params` が増えた)。`Family` を `_` 無しで全部挙げる
  `match` はここに無い。
- 今の `generate_3d` (`turns/make3d.rs`) は `JobRequest` の `engine` を書かない。`trellis2` の行が表に
  入ると、欄を省いた呼び出しの行が決まらない。`Needs::Router` の `engine` も `None` なので、
  `mesh-gen` が TRELLIS.2 の行だけで答えていても `generate_3d` が出る。
- 進み具合: `make_3d` は `ChatOutputs` に `progress_target` を渡しており、`ChatOutputs::progress` が
  `job_progress_event` で `"{割合}% {段}"` を送る。TRELLIS.2 の段と割合は、手を入れなくても出る。
- 番人 `video_and_mesh_generation_are_not_used_here` の正規表現は `Triposr` を含み、`Trellis2` を含まない。
- AI-Router の側で本物の TRELLIS.2 のエンジンにはまだ当てていない (sskrc/ai-router#22 の T7)。ここでは
  端から端までの確かめはできない。
