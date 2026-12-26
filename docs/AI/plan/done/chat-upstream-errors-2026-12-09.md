# チャットの `upstream_error` と接続の失敗を元から直し、一時的な失敗は 10 回までやり直す (2026-12-09)

調査は research `chat-upstream-errors-2026-12-09.md`。AI-Router の側の方針は、向こうのリポジトリの
`stream-whole-timeout-2026-12-09.md` (plan)。利用者の指示 (12-09): 「原因を究明するとともに 10 回程度はリトライするように」。

## 方針

1. **元を直す (AI-Router)**。流れる推論の呼び出しを、全体の 600 秒でなく**黙っている時間**で区切る。
   長い HTML を書く段が 10 分で切られなくなる。
2. **失敗の種類を言い分ける (AI-Router)**。今は行の失敗が全部 `upstream_error` で、取る側は繰り返してよいか分からない。
   - `upstream_refused`: モデルのサーバーが要求を 4xx で断った (408・429 を除く)。同じ要求は同じに断られる。
   - `upstream_silent`: 黙っている時間を超えた。繰り返すと、また長く待つ。
   - `upstream_error`: 残り (つながらない・5xx・流れが途中で切れた)。繰り返せば通りうる。
3. **繰り返すのは 1 か所 (ハーネスの段)**。AI-Router の中では繰り返さない。二重の繰り返し (10×10) を作らないためと、
   利用者に「やり直している」と見せられるのが段だから。
   - 繰り返す: AI-Router に届かない・答えの流れが切れた・`502/503/504` (コード無し、または `upstream_error`)・
     混んでいる (`model_busy`・`rows_busy`・`model_down`・`queue_full`・`too_many_running`)・
     流れの途中の `upstream_error`。
   - 繰り返さない: `upstream_refused`・`upstream_silent`・AI-Router が 900 秒黙った・読めない答え・ほかの 4xx。
   - 回数は**最大 10 回** (最初と合わせて 11 回)。間は 2・4・8・16 秒、そのあとは 30 秒ずつ。待つ間にターンを止めたら、すぐ終わる。
   - 途中まで流した本文は `assistant_text` で取り消してから、同じ段をやり直す (重複しない)。
     画面には「AI の応答が途切れました。やり直しています (n/10)」と出す (`status` の `step_retry`)。
4. **画面は、流れが切れてもターンを見失わない**。サーバーのターンは走り続けているので、
   「接続に失敗しました」に置き換える前に、走っているターンに付き直す (`followTurn`)。これも最大 10 回。
   - ターンを始める要求そのものが、proxy の `502/503/504` で失敗したとき (backend に届いていない) は、同じ要求を送り直す。
   - 届いたか分からない失敗 (回線) では送り直さない (二重に送らないため)。走っているターンがあれば付き直し、
     無ければ接続の失敗を出す (送った言葉は消さない)。

## 段

| # | 段 | 状態 |
| --- | --- | --- |
| A1 | AI-Router: 流れる呼び出し (OpenAI 互換・Anthropic・Ollama) を黙っている時間で区切る。試験: 600 秒を超えて流れ続ける答えは切れず、黙ったら切れる | ✅ 12-09。AI-Router `5d2de1b`。試験 `a_stream_is_given_up_by_its_silence_not_by_its_length` |
| A2 | AI-Router: 行の失敗を `upstream_refused`・`upstream_silent`・`upstream_error` に分ける (答えの頭の 502 と、流れの中のエラーの両方)。試験・API の文書 | ✅ 12-09。AI-Router `5d2de1b`。試験 `a_refused_request_is_upstream_refused_whole_and_streamed`・API の文書 |
| A3 | AI-Router: Release `v0.11.1`、example-ai-router に入れる | ✅ 12-09。Release `v0.11.1` (`c664eaf`、資産を 2 回作り `SHA256SUMS` が一致)。example-ai-router の `/healthz` は `0.11.1` |
| R1 | ここ: `ai-router-assets.manifest.json` を `v0.11.1` に (`assets-dist.py pin`)。ビルドが通る | ✅ 12-09。`assets-dist.py pin`・`ensure`。lock と package も合わせた。ビルドが通る |
| R2 | ハーネス: 段のやり直し (最大 10 回、上の種類だけ、待ちは止められる、流した本文の取り消し、`step_retry` の状態)。試験: 一時的な失敗が 2 回続いたあと通る・`upstream_refused` は繰り返さない・11 回目で諦める・止めたら待たない | ✅ 12-09。`ai-harness` 307 (止めたら待たないも)・backend の workspace 2430・clippy |
| R3 | 画面: 流れが切れたら走っているターンに付き直す (最大 10 回)。始める要求が proxy の 502/503/504 なら送り直す。`step_retry` の言葉。試験 | ✅ 12-09。`turnReconnect.test.tsx` 10 (502 でも走るターンには付く・聞き直した段の考えを消す)・`src` 全体・tsc・ESLint |
| R4 | dev に入れる。e2e と、dev で長い生成 (10 分を超える) が切れないことを見る | dev に入れて e2e を通した (12-09、`./async-setup.sh --dev rag-dev.toml` 6 分 31 秒・終了コード 0、chat の e2e 25 本)。10 分を超える生成を見るのは user-actions の U45 へ移した |


利用者の操作で残るもの (10 分を超える生成・待っている間の言葉を目で・P40 と V100 の proxy のログ・`gemma4-e4b` に 400 を送る呼び手) は、user-actions の U45〜U48 へ移した。変えた内容は prs `chat-upstream-errors-2026-12-09.md`。
