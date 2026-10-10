-- 0007: 会話が「読んだ」かを、保存の形から推し量らずに印で持つ (SD-65)
--
-- web_search は、会話がファイル・検索・MCP の結果や添付を読んだあとは確認待ち
-- のカードになる (SC-51)。「読んだか」は、前のターンの保存の形 (sources・
-- tool_trace の道具名・hidden の行) から推し量っていた。そのため、添付の本文は
-- 利用者の行の model_content に入って次のターンへ戻るのに数えられず、512 KiB を
-- 超えて列ごと捨てられた tool_trace の読み取りも数えられなかった。
--
-- 会話に印を持たせ、ターンの終わり (と、添付のあるターンの初め) に立てる。
-- 立てた印は下ろさない (メッセージを編集して切り詰めても、読んだ事実は消えない)。
--
-- 今ある会話は、読んだかもしれない形跡 (hidden の行・sources・tool_trace・添付・
-- 添付を畳んだ利用者の行) が 1 つでもあれば立てる。tool_trace は web_search だけの
-- ものも含むので多めに立つが、立つ側に倒した (カードが増えるだけ)。dev の DB にも
-- 要るので 0001 ではなく番号付きのファイルにした (0003〜0006 と同じ理由)。
ALTER TABLE ai_chat_sessions ADD COLUMN has_read INTEGER NOT NULL DEFAULT 0;

UPDATE ai_chat_sessions
SET has_read = 1
WHERE EXISTS (
    SELECT 1 FROM ai_chat_messages m
    WHERE m.session_id = ai_chat_sessions.id
      AND (
          m.hidden = 1
          OR m.sources IS NOT NULL
          OR m.tool_trace IS NOT NULL
          OR (m.role = 'user' AND m.model_content IS NOT NULL AND m.model_content <> m.content)
      )
)
OR EXISTS (
    SELECT 1 FROM ai_chat_attachments a
    JOIN ai_chat_messages m ON m.id = a.message_id
    WHERE m.session_id = ai_chat_sessions.id
);
