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
- 行の先は V100 の機械の SyncStrata (`http://100.119.12.1:8088`、Anthropic の形)。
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
