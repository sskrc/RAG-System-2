# 会話を消したらファイルも消す (2026-11-21)

方針: `chat-files-die-with-conversation-2026-11-21.md` (plan/done)。分けて引く側は `chat-file-isolation-2026-11-20.md`。

## 変えたこと

- **D1** `Files::delete_conversation(owner, conversation_id)` (`ai_chat/turns/files.rs`)。1 つの IMMEDIATE 取引で、その持ち主のその会話の行を `remove_row` で全部消し、参照数が 0 になった中身だけをコミット後に `let_go` で消す。同じ持ち主の別の会話が同じ中身を持っていれば中身は残る。空と `unscoped-…` は 0 を返して何もしない。エンジンには `Engine::delete_conversation_files(uid, conversation)` (持ち主はその利用者の `owner_of`)。画面からの削除 `delete_session` は、行を消したあと `remove_conversation_files` (添付の中身 + エンジンのファイル) を呼ぶ。
- **D2** `AiChatStore::delete_empty_sessions` と `prune_sessions` が、消した会話の id を返す (`Vec<String>`、選んでから同じ取引で消す)。`prune_sessions` のタスクは、各 id に `remove_conversation_files` を呼ぶ。これで、これまで「何か消えたときだけ」走っていた添付の掃除に頼らない。
- **D3** 取りこぼしの掃除。(1) エンジンのファイル: `Files::sweep_orphans(grace_ms)`。`ai_chat_sessions` に無い会話名の行 (空と `unscoped-…` を除く) を、作られて 10 分以上経ったものだけ消す。エンジンの定期の掃除 (60 秒ごと、最初の 1 回は起動直後) に付けた。(2) 添付の中身: 既にあった `sweep_orphan_attachment_dirs` を、起動時と 1 時間ごとに回す仕事 `chat-orphan-attachments` (`app/workers.rs`) にした。
- 会話名を渡す呼び出しは `Engine::line` の呼び手 2 つ (`chat_turn::run`、`fetch_server_file`) だけで、どちらも会話の id か空 (`unscoped-…`)。会話の id でない会話名の呼び手は無いので、掃除の制限は上の 2 つで足りる。
- 「フォルダに保存」したファイルは利用者のドライブのもので、どこも触れていない。

## 試験

- `api::ai_chat::isolation_tests::deleting_a_conversation_removes_its_files_and_only_its_own`: 会話を消すと添付の中身とエンジンの行・中身が消える。同じ持ち主の別の会話と共有する中身は、その会話が残る間は残り、最後の会話が消えると消える。別の会話の添付・ファイル、別の利用者の同じ内容のファイルは残る。
- `…::the_automatic_deletions_remove_the_files_too`: 空の会話の期限切れと数の上限の削除が id を返し、同じ後始末で消える。使っている会話のものは残る。
- `…::the_sweep_removes_what_a_gone_conversation_left_and_nothing_else`: 無い会話のエンジンのファイルと添付のフォルダが消える。猶予の間は残る。`unscoped-…` と、ある会話のものは残る。
- `stores::ai_chat_store::tests::empty_sessions_are_swept_but_used_ones_stay`: 消した id が返る。

## 残り

なし。
