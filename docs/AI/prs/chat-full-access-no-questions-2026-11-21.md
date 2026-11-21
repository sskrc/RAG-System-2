# フルアクセスでは質問 (ask_user) も出さない (2026-11-21)

## 原因

利用者の訴え「フルアクセスにしても許可を求められる」。承認カードの経路は全部 `settle_pending_result`
(または `auto_reason`) を通り、フルアクセスなら実行される。コードと dev の記録の両方で確かめた
(フルアクセスの session に残る非 ask_user のカードは 0 件、yt-dlp・write_file などは `auto_approved: full_access`)。

実際に出ていたのは `ask_user` の質問カードだった。dev の uid 1000 のフルアクセスの session で、モデルが
「どの動画をダウンロードし、MP3 に変換しますか?」「歌詞をどうしましょう?」「声パートはどうしますか?」を何度も尋ねていた。
`ask_user` はどの政策も代わりに答えない設計 (chat-ask-user-2026-10-29.md) で、フルアクセスの system prompt も「待たずに
次へ進め」としか言っていなかったので、モデルが質問の道具を使い続けた。

## 修正

- `ApprovalPolicy::offers_questions()` (approval.rs)。フルアクセスなら偽。`run_turn_over` (turn_loop.rs) が
  ターンの道具の一覧から `ask_user` を外す。1 か所で、tool_search の候補にも、そのガイドの行にも出ない。
  子エージェントは元から質問の道具を持たない (subagent_tools)。通常の状態は今まで通り。
- フルアクセスの system prompt (prompt.rs `approval_instruction`) に、質問せず最も妥当な案を自分で選び、
  選んだ前提を最終回答に 1 行で書くことを足した。
- カードを政策が実行した結果に、カードの「ユーザーの確認待ちです…」の文が残りモデルに矛盾して読めた。
  `without_waiting_note` で待つ旨の文を落とし、`[executed without confirmation: …]` だけにした。
  ブラウザの道具の説明は元から「確認待ちモードでは承認が必要です」でモード正しい。
  画面のメニューの文言 (chat/locales の browser_click) はモデルに渡らないので触っていない。

## 試験

- ai-harness: `full_access_offers_no_question_tool_and_says_to_decide` (フル: ask_user 無し・prompt に質問しない旨、ask: 有り)、
  `a_result_that_ran_does_not_say_it_waits`。`ask_user` の既存の試験は、質問が通常の状態で止まる試験に直した。
- fs: `full_access_is_sent_as_the_approval_mode` (`permission_mode: full` → `Approval::of`、設定オフと `skips` 偽は ask)。
