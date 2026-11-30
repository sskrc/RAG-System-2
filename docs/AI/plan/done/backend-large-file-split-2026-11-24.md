# バックエンドの大きいファイルと関数を分ける (2026-11-24)

> 11-30: S1〜S8 が全部済んだ (各段の記録は `backend-split-*-2026-11-30.md`、prs)。Issue #13 を閉じた。

出どころ: Issue #13。数字の裏取りは `github-issues-2-13-triage-2026-11-24.md` (research) の #13 の節で、
行数と関数の長さは全部合っていた。分け方は前例 (09-12 の `api/photos/`・`stores/photo_store/`・
`rag_index_worker/`) と同じにする: ファイルをフォルダにし、型 (DTO) は `mod.rs` に残し、各片は
`use super::*`、`mod.rs` は片の名前を**私的な**グロブ import で引き上げる (`pub use` にしない)。

## 進め方の決め

- 1 段 = 1 ファイル (または 1 関数)。段ごとに `cargo test`・clippy を通してコミットする。
- 作業ツリーはほかのセッションと共有なので、着手の直前に `git status` と `git log -5 -- <file>` を見て、
  誰かが触っているファイルは後に回す (分けたあとで他人の差分が当たらなくなるため)。`git mv` は使わない。
- ファイル名を名指す試験・番人は同じコミットで直す:
  `chat/harness/src/guards.rs` (`mcp.rs` の許可)・`src/common/disk_floor.rs` (`src/api/shares.rs` を読む)・
  `src/lib.rs` (`editor_collab.rs`・`files.rs`)・`shares.rs` 自身 (自分のファイル名を読む試験)。
- 振る舞いは変えない。分けるだけの段に直しを混ぜない。

## 進捗

| # | 対象 | 分け方 | 状態 |
| --- | --- | --- | --- |
| S1 | `src/api/shares.rs` (7,102 行、うち試験 約 4,250) | 試験を `shares/tests/` に出す → 処理の群ごと (作る・一覧・消す / アルバムの共有 / 公開のページ / 公開の共有への書き込みと分割アップロード / 共通の走査) | ✅ `backend-split-shares-2026-11-30.md` |
| S2 | `src/ai_chat/fs_host.rs` の `run_tool` (567 行) | `FileTool` の `match` の腕を道具ごとの関数に | ✅ `backend-split-fs-host-run-tool-2026-11-30.md` |
| S3 | `chat/harness/src/mcp.rs` (4,446 行) | 起動と stdio・パスと設定の手伝い・結果の文字・つなぎの表 | ✅ `backend-split-mcp-2026-11-30.md` |
| S4 | `src/search/rag.rs` (2,371 行)、`search_units` (257)・`search_units_boolean` (352) | 普通の検索と論理式の検索・RRF の統合・投影のキャッシュ | ✅ `backend-split-search-rag-2026-11-30.md` |
| S5 | `src/api/editor_collab.rs` (3,518 行) | セッションの表・WS の処理・保存・権限 | ✅ `backend-split-editor-collab-2026-11-30.md` |
| S6 | `src/api/files.rs` (3,425 行) | CRUD・一覧・ダウンロード・メタデータ・大きさの計算 | ✅ `backend-split-files-2026-11-30.md` |
| S7 | `src/storage/tree.rs`・`src/stores/ai_chat_store.rs`・`src/api/webdav.rs` | 責務ごと (research の表) | ✅ `backend-split-storage-tree-2026-11-30.md`・`backend-split-webdav-2026-11-30.md`・`backend-split-ai-chat-store-2026-11-30.md` |
| S8 | 長い関数: `ingestion.rs` `finalize_units` (318)・`music_score/parse.rs` `parse_tune` (281)・`thumbnail_maker.rs` `generate_thumbnail_data` (279)・`rag_index_worker/mod.rs` `run` (263)・`similarity.rs` `refresh_similarity_for_asset` (221)・`turn_loop.rs` `run_turn_over` (219) | 段落ごとに名前のある関数へ | ✅ `backend-split-long-functions-2026-11-30.md` |
