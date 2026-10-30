# Dashboard の「バックエンドが生きているか」の書き手を 1 つにした (S4、2026-10-30)

方針 [frontend-state-owners-2026-10-30.md](../plan/done/frontend-state-owners-2026-10-30.md) の S4。調査は [frontend-large-files-2026-10-18.md](../research/done/frontend-large-files-2026-10-18.md) の 4 節。
対象は `apps/frontend-web/src/components/Dashboard/Dashboard.tsx`。

## 変えたこと

- 1 つの state (`serviceStatus`) を、タスクの SSE と 15 秒ごとの `/system/stats` の 2 つが書いていた。源ごとに自分の state にした。
  - `statsReachable` は stats の読み込みだけが書く。`streamState` (`idle`・`up`・`down`) は SSE だけが書く。
  - 「オンライン」(`rustOnline`) は、どちらかが生きていれば真。誤りの文 (`rustError`) は、オンラインでなく、かつ SSE が切れているときだけ出す。数字と文は同じ値から出るので、食い違わない。
- 前は、最後に書いた方で決まっていた。stats が成功したあとに SSE が切れると「オフライン」と `SSE Disconnected` になり、次の stats の成功で戻り、文字も消えていた。stats だけが失敗すると、文字は前のままだった。

## 挙動が変わった所

- stats が答えているのに SSE だけが切れても、オンラインのまま (HTTP が答えているので、API は生きている)。`SSE Disconnected` は、stats も答えず SSE も切れているときだけ出る。
- stats だけが失敗しても、SSE が届いている間はオンラインのまま。

## 確かめ方

- `tsc`・`Dashboard.tsx` の eslint (新しい `eslint-disable` は無い。警告は前からの `any` 4 件)。
- 新しい台本 `dashboard-backend-online` (`e2e/checks/explorer.mjs`): stats は答え、SSE は 1.5 秒後に 503。前の版はオンラインから「オフライン」に変わって落ち、直した版は通る。
- 共有の画面のシナリオ `e2e/scenarios/dashboard.mjs` の `services` に `core` が無く、前から `/dashboard` の画面の場面が「ここで問題が発生しました」になる。直さず、台本の側で `core.version` を足した (範囲の外。報告のみ)。
