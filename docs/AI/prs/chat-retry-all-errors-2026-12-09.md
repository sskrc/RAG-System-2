# チャットはすべてのエラーで 10 回やり直す (2026-12-09)

方針は plan `chat-retry-all-errors-2026-12-09.md`、調査は research `chat-retry-not-triggered-2026-12-09.md`。
前の変更は prs `chat-upstream-errors-2026-12-09.md` (通る見込みのある失敗だけをやり直していた)。

## なぜ

利用者が試した 3 回 (dev の会話 `92d1e057`) は、V100 の SyncStrata が中の Python の例外
(`'NoneType' object has no attribute 'stdin'`) を HTTP 400 で返し、AI-Router が `upstream_refused` と分けたので、
1 回もやり直さなかった。利用者の指示: 「すべてのエラーで 10 回やり直して」。

## 変えたもの

- **ハーネス** (`step_retry.rs`・`router_call.rs`・`llm_calls.rs`・`agent_step.rs`):
  - `StepFailure` から「やり直さない」を消した。値は、言葉 (`said`) と、失敗そのものが求める最低の待ち (`at_least`) だけ。
  - どの失敗も同じ段を最大 10 回聞き直す。AI-Router のどのコードも、届かない・切れた・無応答 (`ROUTER_IDLE`)・読めない答えも、外部 API の接続の失敗も。
  - 混んでいるコード (`model_busy`・`rows_busy`・`model_down`・`queue_full`・`unavailable`・`rate_limited` は 5 秒、`too_many_running` は 1 秒) は、
    その間より短くは待たない。ほかは 2・4・8・16・30 秒の表のまま。
  - 試験では待ちを 1/1000 にする条件に `feature = "test-support"` を足した。backend (fs) の試験はこの機能でハーネスを組むので、
    失敗する模擬のモデルの試験が 3.5 分待たない。本番のビルドには `test-support` は入らない (dev-dependencies だけ)。
- **画面** (`turnReconnect.ts`・`useChatThread.ts`):
  - ターンを始める要求が状態 (HTTP のステータス) つきで失敗したら、どの状態でも最大 10 回送り直す (`isStartSentAgain`)。
    送り直す前に、会話でターンが走っているかを確かめ、走っていれば付く (二重に送らない)。
  - 送り直さないのは、`turn_in_progress` (前の答えがまだ走っている。言葉を入力欄へ返す)・止めた要求・答えの無い始まり
    (届いたか分からない。走っているターンに付くだけ) だけ。
- 文書: `docs/chat-harness.md` の「モデルの呼び出しの失敗と聞き直し」を書き直した。代償 (本当に誤った要求も 10 回やり直してから終わる) も書いた。

## 確かめたこと

- `ai-harness` の試験 306 が通った:
  - `upstream_refused` で 1 回失敗したあと通る (要求 2 回・`step_retry` 1)。
  - 続く `upstream_error` は 11 回で終わる。
  - 混んでいるコードは待ちを保つ。どの失敗も待ちの表で待つ。
  - 待っている間に止めたら 1 回で止まる。
- 画面: `turnReconnect.test.tsx` の 11 件が通った。
  - 500 (`internal`) でも送り直して答えが出る。
  - `turn_in_progress` は送り直さない。
  - 判定の表。
- 画面: `src/chat` の 920 件と、`tsc`・ESLint も通った。
- dev: 走っているターンが 0 なのを別の呼び出しで見てから、コンテナの中で release をビルドし (5 分 38 秒)、`rag-backend` だけを
  16:24:59 に再起動した (コンテナは止めていない)。journal に err は無い。画面は Vite がリポジトリをそのまま配るので、もう新しい。
- 落ちた試験: backend の workspace で `a_full_wal_is_checkpointed_off_the_writer` (WAL の 5 秒の時間の検査) が負荷で 1 回落ちた。単独では通る。

## 残り

- SyncStrata の不具合そのもの (中の例外を 400 で返す) は user-actions の U49。毎回同じに落ちるなら、10 回やり直しても通らない。
