# AI チャットがほかのクライアントに伝わらない (2026-12-15)

利用者の報告 (2026-12-15): チャットの追加・生成などが、エクスプローラーのようにはほかのクライアントへ伝わらない。

## エクスプローラーが伝わる仕組み

- サーバーの母線 `event_tx` (`FsEvent`、`common/event.rs`)。`FileOps` が木の変更を流す。
- `GET /api/fs/fs/events` (`api/system.rs` の `stream_events`) が、見る人に見えるものだけ (`fs_event_for_viewer`) を
  **SSE** で流す。WebSocket ではない。1 利用者の本数は `take_user_stream` が数える。
- 画面は `useFsWatcher` (`useReconnectingEventSource`) で受け、開いているフォルダーに関わるものを 300 ms まとめて読み直す。
  切れてつなぎ直したら読み直す (`onResync`)。

## チャットにあるもの・ないもの

- 会話の一覧 (`useChatSessions`) は、開いたときに 1 回 `listSessions` を読むだけ。読み直すのは、その面が自分で
  作る・名前を変える・消すときと、自分のターンの後だけ。**ほかの面・ほかの機械の作成・名前の変更・ピン・削除・
  予定の実行・自動の題名は、読み直すまで出ない。**
- 開いている会話 (`useChatThread`) は、開いたときに `fetchSession` し、答えが動いていれば
  `GET /ai/chat/sessions/:id/stream` (`live_turns.rs`) で加わる。**開いたあとでほかの面が送った質問・その生成は、
  開き直すまで出ない** (加わる仕組みはあるが、始まったことを知る道がない)。
- サーバーに、チャットの変更を利用者に知らせる母線は無い。`event_tx` はファイルの木のもの。
- 書き込みの道 (会話の店 `stores/ai_chat_store/`):
  - 会話: `create_session` (API・予定)、`update_session` (API・予定)、`set_auto_title`・`replace_auto_title` (ターン)、
    `set_session_unread` (予定の実行・開いたとき)、`delete_session` (API・予定)、`delete_empty_sessions`・
    `prune_sessions` (掃除)。
  - 行: `append_message` (ターン・通話 `dialogue.rs`)、`append_version` (編集)、`truncate_from` (API)、
    `switch_version` (`versions.rs`)、`remove_camera_words` (API)、`append_canvas_line`・`set_canvas_trace`
    (`design/canvas.rs`)、`finish_message` (ターンの終わり)。
  - ターン: どれも `chat_turn::run` を通る (画面から・予定から)。答えの行は `Opening::open` → `begin_turn` で開く。
    `relay_turn` は `run` の前に登録されるので、行が開いた後に知らせれば、受けた画面の `followTurn` は必ず加われる。

## 前段

- dev・本番とも、Caddy は平文の HTTP で受け、TLS はその前の何か (利用者のもの) が持つ (`setup/container/80-caddy.sh`)。
  HTTP/2 かどうかはこのリポジトリでは決まらない。HTTP/1.1 なら、ブラウザーは 1 つの源に 6 本しかつながない。
  いまでもタブごとに jobs・fs (チャットを開くと 2 本)・photos の流れがある。
