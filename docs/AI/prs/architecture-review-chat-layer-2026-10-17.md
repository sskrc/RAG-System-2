# チャットが api を参照しないようにした (段 H7d、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 H7 (AR-5)。前の段: `architecture-review-search-layer-2026-10-17.md`。

`ai_chat` は HTTP のハンドラ (ターン・タイピング・停止・状態・承認した操作の実行・ターンへの追従) を持ち、`AuthUid` と `AppError` を使い、`ApiState` を丸ごと受け取っていた。セッションの束縛 (ターンをセッションの終わりで止める) は `api::auth` から借りていた。

## 変えたこと

- セッション: Cookie が指すセッション (行・世代・寿命)、始め方と終わらせ方、長い接続をセッションに結ぶ束縛 (`SessionBinding`・`session_ended`・`no_auth_ended`・`announce_sessions_ended`) を `api::auth` から `services::sessions` へ。ログイン・ログアウトの道、Cookie、利用者のセッションを全部終わらせる `end_sessions_of` (WebDAV・SMB・チャットにも及ぶ) は api に残した。
- チャットのハンドラを `api/ai_chat.rs` へ。チャット側は HTTP を知らない入口だけを持つ。
  - `start_turn` (失敗は `TurnRefusal`)、`note_typing`、`stop_turn`、`status_payload`、`run_operation` (失敗は `OperationRefusal`)、`follow_turn` (失敗は `FollowRefusal`)、`TurnBinding::of` (要求のミドルウェアが付けたセッションか、認証なしの束縛)。
  - api は 404 (`session_not_found`)・409 (`turn_in_progress`、確認待ちでない操作)・503・400 に変える。要求の型 (`ChatActivityRequest`・`StopTurnRequest`) も api へ。
- 添付の受け取り (`receive_upload`) の失敗は `UploadRefusal` (プールが無い・メディアでない・大きすぎる・ディスクが下限・内部) にし、api が 503・415・413・507・500 に変える。
- チャットは `ApiState` ではなく `AppContext` を受ける (158 か所)。チャットが使う残りの部品も AppContext に入れた。
  - タスクキュー (`TaskQueue`、ストアとトレイトだけに依存) を `workers` から `services::task_queue` へ。
  - 変換と高解像度化のジョブのマネージャを `services::conversion_jobs`・`services::upscale_jobs` へ (元の `workers::ffmpeg_worker`・`workers::image_upscale_worker`)。
  - AI ノードの資格情報 (`ai_internal_token`)。
  - 起動時のベンチマークの結果と世代は、チャット自身の `StartupBenchmarks` になった。`ApiState` が持ち、状態のハンドラと設定の保存がチャットに渡す。
- 試験の状態で AppContext の欄を変えるのは `test_support::app_mut`。
- 層の検査の `NOT_YET` にはチャットのファイルが残っていない (残りは `api/mod.rs` の bootstrap だけ)。

## 確かめたこと

- 全体の試験 (Rust 1516 件)・clippy・バイナリの check・層の検査が通った。チャットの試験はハンドラではなく入口を呼ぶ形にした (他人の会話へのターンは `SessionNotFound` で何も取らない、承認した委任はセッションの終わりで `Failed`、タイピングの間隔)。
- dev:
  - `/ai/status` が 200 で `benchmarks` を含んだ。
  - タイピングは 200、すぐ次は 429。走っていないターンの停止は 404。
  - 追従は、ターンの無い自分の会話で 204、無い会話で 404。
  - 無い会話へのターンは 404 (`session_not_found`)。確認待ちでない操作の実行は 409。無い添付の状態は 404。
  - 自分の会話へのターンは SSE で session・metadata・draft_token・context・done まで流れた。
