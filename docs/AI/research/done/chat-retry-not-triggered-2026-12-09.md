# 「全然リトライしない」: V100 の SyncStrata が中の例外を 400 で返している (2026-12-09)

利用者の報告 (12-09、段のやり直しを入れたあと): 「試したけど全然リトライしないよ」。
やり直しの仕組みは prs `chat-upstream-errors-2026-12-09.md`。

## 起きたこと

dev の会話 `92d1e057` (行 `qwen3.8-flash-next-sync-xs`、ボクセルの五重塔のデザインを頼んだもの) で、3 回とも同じに失敗した。

| 始まり | 終わり | 答え |
| --- | --- | --- |
| 15:41:00 | 15:42:31 | `(エラー: AI-Router refused the step: HTTP 502 upstream_refused)` |
| 15:42:45 | 15:45:36 | 同じ |
| 15:51:07 | 15:55:25 | 同じ |

- 3 回とも `design_create` は通り、**その直後の段**で失敗している。`design_create` の結果には、デザインを動かして撮った絵が付く。
  その次の段は、この会話で初めて絵を含む要求になる。
- AI-Router のログ (3 回とも):
  `anthropic chat failed for qwen3.8-flash-next-sync-xs: HTTP 400 Bad Request: the request is malformed (AttributeError: 'NoneType' object has no attribute 'stdin')`。
- 行の先は V100 の機械の SyncStrata (`http://192.0.2.14:8088`、Anthropic の形)。
  AI-Router の検査 (`model_checks`) では、この行は絵を読めていた (11 月下旬の記録)。

## やり直さなかった理由

- 行の先が **400** を返したので、AI-Router は `upstream_refused` (要求そのものが断られた) と分けた。ハーネスは、これを同じ要求では通らない失敗としてやり直さない
  (`step_retry.rs`)。設計どおりの動き。
- ただし本文は「要求の形が悪い」ではなく、**SyncStrata の中の Python の例外** (`'NoneType' object has no attribute 'stdin'`。
  起きていない子のプロセスの stdin に書こうとしている形) で、本来は 5xx。SyncStrata が中の失敗を 400 で包んでいる。
- それでも 3 回とも同じ所で同じに落ちているので、この会話の要求はやり直しても通らない見込みが高い。
  10 回やり直していたら、毎回数分待ったうえで同じに終わっていた。

## 見ていないもの

- SyncStrata のログ (`~/.config/SyncStrata/run/server.out`、V100 の機械)。入るには利用者のパスワードが要る。
  絵の処理で落ちているのか、ほかの子のプロセス (エンジンの起動・切り替え) なのかは、ログを見るまで分からない。
- このホストから V100 の行に直接試しの要求を送ることは、権限の判定で止められたので行っていない。

## 追記: 10 回やり直すようにしたあと (16:25 から)

- 16:34 (会話 `bec4df5c`、段 4) と 16:43 (会話 `0239cfc2`、段 3) で、ハーネスは 10 回ずつやり直した (`the step failed; it is asked again` が retry=1〜10)。
- 11 回とも AI-Router のログは同じ: `row=qwen3.8-flash-next-sync-xs … HTTP 400 … AttributeError: 'NoneType' object has no attribute 'stdin'`。
  - 利用者の問い (12-09)「リトライするときにモデルの ID を送ってなくない?」への答え: 送っている。AI-Router は行を要求の `model` から選ぶので、
    ログに行の名前が出るのはモデルの ID が届いている証拠。
  - AI-Router は毎回、行の `model` から SyncStrata への要求を組み直す (やり直しの間に持ち越すものは無い)。
  - ハーネスの試験でも、どの回も同じ `model` と同じメッセージで聞くことを見ている (`a_step_that_may_pass_is_asked_again_up_to_ten_times`)。
- やり直しは、待ちのあと約 40 ms で同じ 400 になっている。SyncStrata が中身を読む前後で、すぐに落ちている。
  どちらも絵の付いた結果 (デザイン) の次の段なので、絵の処理の不具合という見立ては変わらない (U49)。
- 管理画面の「ログ」でモデルが「—」だったのは、AI-Router が失敗した呼び出しに行を記録していなかったため (要求はモデルを送っていた)。
  向こうのリポジトリの `failed-call-row-in-activity-2026-12-09.md` (prs) で直し、16:57 に example-ai-router に入れた。
