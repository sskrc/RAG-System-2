# AI チャットの複数会話 — 残り (任意の後段) (2026-09-28)

元の計画: [ai-chat-multi-session-2026-09-23.md](../done/ai-chat-multi-session-2026-09-23.md) (段 1〜4 は 2026-09-23 に実施)。
ここには、任意としていた段 5 の 5 項目だけを移した。2026-09-28 の時点で、どれもコードに入っていない。
調査: [ai-chat-session-storage-remaining-2026-09-28.md](../../research/open/ai-chat-session-storage-remaining-2026-09-28.md)。

## 他の計画と重なるところ

- **再アタッチ** は、監査の PA-194 ([project-audit-fixes-remaining-2026-09-28.md](project-audit-fixes-remaining-2026-09-28.md) の段 14) と同じ場所を触る。
  `active_turns` (`ai_chat/persistence.rs`) と、ストリームを spawn する箇所 (`ai_chat/runtime.rs`)。PA-194 はこの表を「会話 ID → CancellationToken」に作り替える。
  先にどちらを入れるかを決めてから着手する。
- **承認待ちの DB 化** は、PA-195 と同じ pending store (`ai_chat/safety.rs`) を触る。ただし PA-195 の方針はフロントだけで閉じている。

## 項目

- [ ] **タイトルの LLM 命名**。最初のターンが終わったあと、`title_overridden=0` のときだけ
      小さい 1 回の呼び出しで 12 字以内に付け替える。決定論の名前 (先頭 40 字) は必ず残す。設定 1 つ、既定 off。
- [ ] **会話をまたいだ全文検索**。`ai_chat_messages` に FTS5 の表を足す。
      前例の `photo_search_fts` は外部コンテンツ表ではなく、`common::text_tokens` で CJK を 2 文字ずつに分けて入れたふつうの FTS5 の表
      (unicode61 は日本語を分けられず、trigram は 2 文字の検索語に当たらないため)。同じ形にする。
- [ ] **走っているターンへの再アタッチ**。セッションごとにイベントを短い時間だけ溜め、
      `GET /ai/chat/sessions/:id/stream` で途中から乗る。今は送り先が mpsc の 1 本だけでバッファが無い。
      行は段 3 で残るようになったので「答えが消える」は直っている。これは体験の上積み。
- [ ] **履歴をトークン予算で選ぶ**。今は `AI_CHAT_HISTORY_MESSAGES` (既定 8) 件を件数で取るだけ。
      `context_length` から固定費を引いて、入るだけ詰める。固定費 5,951 トークンは 2026-09-22 の値で、
      その後 run_code・メディア・create_directory のツールが増えたので、**着手の前に測り直す**。
- [ ] **承認待ちの operation を DB へ**。プロセス内のメモリをやめると、再起動をまたいで承認カードが押せるようになる。
      安全層の前提 (read 強制・バックアップ) は変えない。今の記録は operation・uid・created_at だけで session_id を持たないので、列に足す。

## 進捗

| 項目 | 状態 |
| --- | --- |
| タイトルの LLM 命名 | ⬜ |
| 会話をまたいだ全文検索 | ⬜ |
| 走っているターンへの再アタッチ | ⬜ (PA-194 との順番を決めてから) |
| 履歴をトークン予算で選ぶ | ⬜ (固定費を測り直してから) |
| 承認待ちの operation を DB へ | ⬜ |
