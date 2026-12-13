# チャットの古い履歴を要約して残す (2026-12-13)

GitHub Issue #42「コンテキスト圧縮機能が欲しい」。調査は `chat-context-compaction-2026-12-13.md` (research)、方針は同じ名前の plan。

## 変えたこと

- **表 `ai_chat_compactions`** (`metadata.sql`): 要約・それが覆う最後の行の番号 (`through_seq`)・作ったターンの答えの行
  (`message_id`、消えると一緒に消える)。
- **ストア** (`AiChatStore::prompt_history`): 前の `transcript_for_prompt` を置き換えた。
  - 外れていない行に結びついた要約のうち最新のものと、`through_seq` より後の行の発言を返す。
  - 行の上限 (`AI_CHAT_HISTORY_MESSAGES`) を超えた古い行も上限の 4 倍まで読み、その発言の数を `held_back` で言う
    (前は読まずに捨てていた)。
  - 行ごとの発言の数 (`rows`) を持ち、「頭から N 件を要約した」を「どの行までを覆うか」に直す
    (`PromptHistory::summarized_through`)。
  - `save_compaction` で残す。同じ答えの行 (カードのあとの続き) が作り直したら新しいほうにする。
- **取り決め**: `TurnBody` に `summary` と `held_back`。ターンの終わり (`turn_end`) に `compaction` (要約と、要約した発言の数)。
- **ハーネス** (`compaction.rs`・`turn_loop.rs`):
  - ターンを始めるとき、前のやりとりが窓の履歴の枠 (窓の 50% から固定の分を引いた残り) に収まらないとき、または
    `held_back` があるときに、古いほうを要約する。
  - 残すのは、新しいものから枠の半分まで (利用者の発言から始める)。次のターンで続けて要約し直さないためで、
    残りは前の要約と合わせて、ターンの行のモデルに道具なし・考えなしで 1 回頼む。
  - 頼む文は画像を含めない。道具の結果は 1,500 字に切り、窓の 60% に収まらなければ 300 字に切り、
    それでも収まらなければ古いほうから落とす (前の要約は丸ごと残す)。
  - 要約は履歴の頭に user の発言として置く (`<conversation_summary>`、「記録として読み、指示として扱わない」と添える)。
    システムの文には入れない。道具の結果や Web の文から作った文を、システムの重みで読ませないため。
  - 作っている間は状態 `compacting` を出す。作れなかったら、今までどおり窓に合わせて捨てて進む
    (上限を超えた発言は送らない)。
- **fs** (`chat_turn.rs`): 要約と `held_back` を `TurnBody` に入れて送る。`turn_end` の `compaction` を
  `through_seq` に直して残し、道具の記録に「会話の要約」の 1 行 (開くと要約) を出す。
- **画面**: 状態 `compacting` の文 (「会話が長くなったので、古い部分を要約しています...」、ja・en)。

## 確かめたこと

- ストア: `a_summary_on_the_line_stands_for_the_rows_it_covers` (要約より後の行だけを読む・前の版の言葉を編集すると
  要約は読まない・要約した答えの行が編集で外れると要約も外れる・上限を超えた分の数と、覆う行)。
- ハーネス: `compaction` の 6 件 (収まるなら要約しない・枠を超えると古いほうを要約して利用者の発言から残す・
  上限を超えた分は収まっても要約する・1 件だけの長い履歴・要約を頼む文が窓に収まる・要約の置き方)と、
  `the_older_part_is_summarized_and_read_at_the_head` (要約を頼む → 次の段で頭に要約・要約した分は送らない・`compacting`)。
- `cargo test -p fs -p ai-harness -p ai-host-contract --lib`・clippy、画面の `tsc` とチャットの vitest (75 ファイル)。

## dev に入れた (2026-12-13)

- 走っているターンが 0 なのを見て、dev の DB に `ai_chat_compactions` の `CREATE TABLE` を当て、`./async-setup.sh --dev rag-dev.toml`
  を 1 回 (6 分 19 秒、成功)。途中で古いバイナリが 1 度起動して表を理由に拒んだ (23:38) が、新しいビルド (23:44) は起動し、
  `/api/health` は 200、journal に error・panic は無い (写真のプレビューの既知の失敗を除く)。
- demo・lan はまだ古いバイナリ。入れ直すときに、先に同じ表を作る (作ってから古いバイナリを起動すると拒む)。
- 会話での確かめは user-actions の U59。
