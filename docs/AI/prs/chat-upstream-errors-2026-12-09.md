# チャットの `upstream_error` と接続の失敗: 元を直し、一時的な失敗は 10 回までやり直す (2026-12-09)

利用者の報告 (12-09): 「エラー: AI サービスへの接続に失敗しました。や UpstreamError が多発している。
原因を究明するとともに 10 回程度はリトライするように」。調査は research `chat-upstream-errors-2026-12-09.md`、
方針は plan `chat-upstream-errors-2026-12-09.md`。AI-Router の側は、向こうのリポジトリの
`stream-whole-timeout-2026-12-09.md` (research・plan・prs)。

## 原因

1. **`upstream_error` (12-09 の 3 件)**: AI-Router の `llm-wire` が、流れる推論の呼び出しにも
   「呼び出し全体で 600 秒」の上限を付けていた。トークンが流れ続けていても 10 分で切れる。
   P40 の遅い行で、デザインの HTML やファイルの中身を 1 つの道具の呼び出しに書くと 10 分を超える。
2. **「AI サービスへの接続に失敗しました」(12-09 13:40〜13:46)**: Claude が dev を更新して backend を入れ直した間の
   `connection refused` と、同じ時間のホストのメモリの詰まり。加えて画面が、答えの流れが切れると
   サーバーで走り続けるターンを見捨てて、吹き出しを失敗の言葉に置き換えていた。
3. 繰り返す仕組みがどこにも無かった (ハーネスの段も、AI-Router も)。

## 変えたもの

### AI-Router (`v0.11.1`、向こうのリポジトリ `5d2de1b`・`c664eaf`・`a4b323a`)

- 流れる呼び出し (OpenAI 互換・Anthropic・Ollama) は、全体の時間でなく**黙っている時間** (600 秒、1 バイトごとに数え直す) で区切る。
- 行の失敗を 3 つに分ける。答えの頭の 502 と、流れの中のエラーの両方。
  - `upstream_refused`: 行の先が要求を 4xx で断った (408・429 を除く)。
  - `upstream_silent`: 黙っている時間が過ぎた。
  - `upstream_error`: 残り。
- Release `v0.11.1` を作り、example-ai-router に入れた (入れる前に dev・demo・lan の走っているターンが 0 なのを見た)。

### ここ

- **AI-Router の版**: `ai-router-assets.manifest.json` を `v0.11.1` にした。`Cargo.lock`・`pnpm-lock.yaml`・
  `package.json` (根と画面)・`CLAUDE.md`・`docs/assets-distribution.md` も合わせた。
  サーバー (example-ai-router) は取る側より先に入れ替えた。新しいコードは古い取る側には読めない文字列として届くだけで、
  形は変わらないので、取る側が古いままでも壊れない。
- **ハーネスの段のやり直し** (`chat/harness/src/step_retry.rs` を新しく、`agent_step.rs`・`router_call.rs`・`llm_calls.rs`・`catalog.rs`):
  - 時が経てば通りうる失敗で段が終わったら、同じ段を最大 10 回 (`STEP_RETRIES`) 聞き直す。間は 2・4・8・16 秒、そのあとは 30 秒ずつ。
    混んでいるコードには AI-Router が `Retry-After` で言う間 (5 秒など) を最低にする (流れの中のエラーでは `Retry-After` が届かないので、コードごとの表で持つ)。
  - 聞き直すもの:
    - AI-Router に届かない、または流れが途中で切れた。
    - コードの無い 502〜504。
    - `upstream_error`・`model_busy`・`rows_busy`・`model_down`・`queue_full`・`unavailable`・`too_many_running`・`rate_limited`・`internal`。
    - 外部 API の接続では、`ChatFailure::Broken` (つながらない・5xx・408・429・切断)。
  - 聞き直さないもの: `upstream_refused`・`upstream_silent`・ハーネスの 900 秒の無応答・読めない答え・ほかの断り。
  - 途中まで流した本文は、聞き直す前に空の `assistant_text` で取り下げる。画面には `status` の `step_retry` (`completed`/`total`、段の番号 `step`) を送る。
    画面はその段が流した考えと道具の下書きを消すので、通った回の考えが 2 重に出ない (記録に残る考えは、もとから通った回のものだけ)。
  - 待っている間にターンを止めたら、待ちを切ってそこで止まる。
  - 繰り返すのはここ 1 か所だけ。AI-Router の中では繰り返さない (10×10 にしない)。
- **画面** (`src/chat/turnReconnect.ts` を新しく、`useChatThread.ts`・`chatStreamEvents.ts`・言葉):
  - 答えの流れが切れたら、または `done` の前に終わったら、サーバーで走っているターンに付き直す (`followTurn`)。最大 10 回、間は 1・2・4・8 秒、そのあとは 10 秒ずつ。
    ターンがもう終わっていたら、記録から会話を読み直す。
  - ターンを始める要求に、前の proxy がコードの無い 502〜504 を返したら、同じ要求を最大 10 回送り直す。502・504 はサーバーが受け取ったあとにも出うるので、
    送り直す前に会話でターンが走っているかを聞き、走っていればそれに付く (二重に送らない)。
  - 始める要求に答えが何も無かったら (回線の失敗。届いたか分からない)、送り直さない。サーバーがターンを走らせていれば付き直し、
    走っていなければ (`idle`) 接続の失敗を出す (届いていない言葉を消さないため)。
  - 待っている間の言葉:
    - 「AI の応答が途切れました。やり直しています (n/10)」(`step_retry`)。
    - 「接続が切れました。つなぎ直しています (n/10)」(`reconnecting`)。
  - 10 回とも通らないときの言葉を、起きたことに合わせて直した: 「エラー: チャットのサーバーに届かないか、接続が切れて戻りませんでした。
    答えはサーバーで続いていることがあります。会話を開き直すと表示されます。」
- 文書: `docs/chat-harness.md` の「実行フロー」に、聞き直しとつなぎ直しを書いた。`chat/contract` の `Status` の説明に `step_retry` を足した。

## 確かめたこと

- AI-Router:
  - workspace の試験が全部通った (`llm-wire` 118・`router` 551 ほか)。clippy もきれい。
  - 新しい試験:
    - 600 秒を超えて流れ続ける答えは切れず、黙ったら切れる (`a_stream_is_given_up_by_its_silence_not_by_its_length`)。
    - 断られた要求は、頭でも流れでも `upstream_refused` になる。
  - Release の資産を 2 回作り、`SHA256SUMS` が同じだった。example-ai-router の `/healthz` は `0.11.1`。
- ここ:
  - `ai-harness` の試験 307 が通った。新しく足した試験:
    - `step_retry` の単体 3 件・`router_call` の失敗の分け方。
    - `a_step_that_may_pass_is_asked_again_up_to_ten_times`: 2 回切れて 3 回目に通る (取り下げ 2 回)・`upstream_refused` は 1 回だけ・
      続く失敗は 11 回で終わる (`step_retry` 1〜10)・`model_busy` も聞き直す・待っている間に止めたら 1 回で止まる。
  - backend の workspace の試験 2430 が全部通った (`--no-fail-fast`)。clippy (`-D warnings`) もきれい。1 回目は `a_full_wal_is_checkpointed_off_the_writer` (WAL の 5 秒の時間の検査) が負荷で落ちたが、単独でも全体の 2 回目でも通った。
  - 画面:
    - `turnReconnect.test.tsx` の 10 件が通った。待ちの表・送り直すものの判定、流れが切れたら付き直す、502 は送り直す、
      502 でもターンが走っていれば送り直さずに付く、答えの無い始まりは送り直さずに付き直す、走るターンが無ければ失敗を出して送った言葉は残る、
      サーバー自身の断りは送り直さない、聞き直した段の考えと本文は通った回の 1 つだけ。
    - `src` の全体 3951 件のうち、落ちたのは前からの番人 3 件 (下) と負荷の breakpoints だけ。`tsc` (`tsconfig.app.json`) と ESLint もきれい。
    - ハーネスの試験は、聞き直しで考え (`think`) も流し、ターンの考えが通った回の 1 つだけ・`step_retry` に `step` が付くことも見る。
      `ai-harness` 307・`ai-host-contract` 24・fs の `ai_chat` 388 が通り、workspace の clippy もきれい。
  - 画面の試験の全体では、前からある 4 件が落ちる (FileExplorer.module.css・PhotoFilterBar.module.css・RemoveBackgroundAction.tsx の番人と、
    負荷で時間切れになる breakpoints。最後の 1 件は単独では通る)。今回の変更とは関わらない。

- dev: 入れる前に走っているターンが 0 なのを見て、`./async-setup.sh --dev rag-dev.toml` (14:44〜14:50、6 分 31 秒、終了コード 0)。
  `rag-backend`・`rag-index-worker`・`caddy` は active、新しいバイナリに `step_retry`、Vite が配る画面に `isLostOnTheWay` と新しい言葉。
- e2e `checks/chat.mjs` の 25 本を、API を模擬にして dev の画面に対して通した。`voice-call` だけは、dev の平文 HTTP では
  安全な文脈でなくマイクが使えないので開けない。localhost に転送して同じ dev の画面に向けると通った。

- 2 回目の直し (聞き直した段の考えを画面から消す `step`・502 でも走るターンに付く) のあと、15:18 に dev をもう一度入れようとして、
  **利用者のターン (会話 `31c2e525`、15:16:53 に始まった) を中断させた**。走っているターンが 1 あるのを、インストーラを始めたのと同じコマンドで
  読んでいた。インストーラは最初の数秒でコンテナを `lxc stop --force` する (`setup/host/40-lxd.sh`) ので、気づいて止めたときには切れていた。
  インストーラを止めたのでコンテナも止まったままになり、`lxc start` で戻した (rag-backend・index-worker・caddy は active)。
  利用者が dev を使っているので、入れ直しはしていない。dev の backend は 14:50 のビルド (`step` を送らない)。画面は Vite がリポジトリを
  そのまま配るので新しい。`step` が無いと、聞き直した段の考えが画面で 2 重に出うるだけで、ほかは同じに動く。次に dev を入れるときに入る。

## 残り

- 利用者の目で見るもの (10 分を超える生成が通るか・待っている間の言葉) は `user-actions-2026-11-24.md` の U45・U46 へ移した。
- 10 分を超える本物の流れは、dev ではまだ通していない (試験は模擬のサーバー)。AI-Router と、ここのハーネスの HTTP の client には、
  流れを全体の時間で切るものはもう無い (client はつなぐ時間と keep-alive だけ)。P40 の前の proxy の上限は見られていない (U47)。
- 調べきれなかったもの:
  - P40・V100 の前の proxy の失敗 (`proxy error`・`mtmd`・`decode`) は、その機械に入れないので見ていない (U47)。
  - 6.5 時間おきに `gemma4-e4b` へ届く 400 の呼び手は、RAG-System のチャットではない。誰かは分かっていない (U48)。
