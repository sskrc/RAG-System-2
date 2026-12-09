# チャットの `upstream_error` と「AI サービスへの接続に失敗しました」(2026-12-09)

利用者の報告 (12-09): 「エラー: AI サービスへの接続に失敗しました。や UpstreamError が多発している」。
2 つは別の症状で、原因も別だった。直し方は plan `chat-upstream-errors-2026-12-09.md`。
AI-Router の側の調査は、向こうのリポジトリの `stream-whole-timeout-2026-12-09.md` (research)。

## 1. `(エラー: AI-Router failed the step: upstream_error)`

### 数

dev の `ai_chat_messages` で `status = 'error'` の答えは 47。46 が AI-Router の `upstream_error` だった
(残り 1 は考えのループ)。

| 文言 | 数 | 意味 |
| --- | --- | --- |
| `AI-Router failed the step: upstream_error` | 25 | 流れの途中で AI-Router がエラーの出来事を送った |
| `AI-Router refused the step: HTTP 502 upstream_error` | 21 | 答えの頭で 502 |

AI-Router は、行 (モデルのサーバー) への呼び出しの失敗を**全部同じ** `upstream_error` で言う
(`completion.rs` の `upstream_failed` と流れの `Piece::Failed`)。中身は AI-Router のログにだけ残る。

### 12-09 の 3 件は、10 分で切られていた

| 会話 | 行 | 始まり → 終わり | かかった時間 | AI-Router のログ |
| --- | --- | --- | --- | --- |
| `76330765` | `qwen4-35b-a3b` | 10:21:06 → 10:31:10 | 604 秒 | 10:31:10 `error decoding response body` |
| `da3c11df` | `qwen4-35b-a3b-fast-P40` | 11:55:44 → 12:06:02 | 618 秒 | 12:06:02 `error decoding response body` |
| `48b7c71f` | `Qwen3.8FlashNext-IQ3` | 12:20:22 → 13:02:55 | 2553 秒 (16 段) | 13:02:48 `anthropic chat failed …: error decoding response body` |

- 最初の 2 件は段が 2 つだけだった。1 段目の `tool_search` (`design_create` を読み込む) のあと、
  2 段目でデザインの HTML を丸ごと道具の引数に書いている最中に切れた。
- 3 件目の最後の段は、ファイルの中身を丸ごと `write_file` に書く段だった。

AI-Router の `llm-wire` は、流れる (stream) 推論の呼び出しにも `INFERENCE_REQUEST_TIMEOUT` (600 秒) を
**呼び出し全体の上限**として付けている。reqwest の `.timeout` は本文を読み終えるまでを数えるので、
トークンが流れ続けていても 600 秒で切れ、本文の読み取りが `error decoding response body` で止まる。
P40 の遅い行で、大きな HTML を 1 つの道具の呼び出しに書くと 10 分を超える。

- 場所 (AI-Router): `llm-wire/src/llm.rs`。
  - OpenAI 互換の流れ: `stream_openai_reply` の `.timeout(INFERENCE_REQUEST_TIMEOUT)`。
  - Anthropic: `MessageCall { timeout: Some(INFERENCE_REQUEST_TIMEOUT) }`。
  - Ollama: `chat_stream(&body, INFERENCE_REQUEST_TIMEOUT)`。
- 定数の説明は「流れない呼び出しの上限」なのに、流れる呼び出しにも付いている。
- 取る側 (ここ) のハーネスは、流れる段を**黙っている時間** (`ROUTER_IDLE` 900 秒、1 バイトごとに数え直す)
  で区切っている。全体の時間では切らない。食い違いは AI-Router の中だけにある。

12-08 15:33〜18:49 の `gemma-4-e4b-p40` の失敗は、ほぼ 10 分おき (15:33:54・15:43:56・15:55:35・
16:05:37 …) に並んでいる。同じ 600 秒で切れた長い生成が続いたものと読める。
この時間の答えは dev・demo・lan のどの会話にも無いので、RAG-System のチャットではない別の呼び手のもの。

### 11-14〜12-03 の分

行は `bonsai-2.5-27b-qsa`・`qwen3.8-27b`・Gemma の行など。AI-Router のログは 7 日で流れていて、
12-02 より前の中身は読めない。12-02 以降のログにある、10 分の上限ではない失敗:

| AI-Router のログ (行の失敗) | 数 (7 日) | 性質 |
| --- | --- | --- |
| `proxy error: Could not establish connection` / `Failed to read connection` (P40 の前の proxy、HTTP 500) | 9 | 一時的 (つなぎ直せば通りうる) |
| `error sending request for url (…)` | 4 | 一時的 |
| `failed to process mtmd chunk` (bonsai) | 7 | 入力しだい (画像の処理) |
| `decode() failed: speculative batch` (bonsai) | 4 | サーバーの状態しだい |
| `HTTP 400 Bad Request: Failed to load image or audio file` (`gemma4-e4b`・`gemma-4-e4b`) | 20 | 要求の中身。繰り返しても同じ |

- 400 の 20 件は、4 件ずつ約 6.5 時間おき (01:03・07:32・14:02・20:32・03:02・09:32) に来ている。
  チャットの答えには対応する失敗が無く、定期の別の呼び手のもの。
- P40 の機械 (`100.123.138.72`) と V100 の機械 (`100.119.12.1`) には、このホストから入れなかった
  (前者は host key の確認で、後者は鍵での入室が断られる)。proxy の側のログは見ていない。

### 繰り返す仕組みは無い

ハーネスの段 (`agent_step.rs` の `step` → `llm_calls.rs` の `chat_timed` → `router_call::call`) は、
失敗を文字列にして `StepEnd::Failed` で返し、ターンはそこで終わる。繰り返すのは、考えのループで切った段を
考えなしでもう 1 度だけ (`unwound`)。AI-Router の側も、行の失敗を繰り返さない。

段が途中まで流した本文は、画面が段の番号で取り消せる (`assistant_text` の出来事、`takeBackDraft`)。
同じ段をやり直すときは、これで重複を消せる。

## 2. 「エラー: AI サービスへの接続に失敗しました」

画面の `chat.errors.failedToConnect` (`useChatThread.ts` の送信の `catch`)。出るのは、ターンを始める
`POST /api/fs/ai/chat` が失敗したときか、その答えの流れ (イベント) を読んでいる途中で切れたとき。
止めた・進行中・混んでいるは別の言葉になる。

- **12-09 13:40〜13:46 は、Claude の dev の更新が原因だった。**
  - デザインのスクリプトの作業で `./async-setup.sh --dev` を流し、backend (`127.0.0.1:3000`) を入れ直した。
  - その間、dev の Caddy は利用者のブラウザ (`100.121.186.76`・`100.116.129.117`) の要求に `dial tcp 127.0.0.1:3000: connect: connection refused` を返している。
  - 同じ時間に、ホストのメモリが詰まっていた (スワップが満杯。ai-router-dev の 15 分の負荷平均が 52.9)。
    13:05 に dev から AI-Router への `GET /v1/capabilities` が 32 秒つながらなかった (`dial tcp 127.0.0.1:8700: i/o timeout`)。
- 流れの途中で切れたときも、サーバーのターンは走り続ける (`ai_chat_running_turns`)。
  - 画面には、走っているターンに後から付く道 (`followTurn`、出来事を頭から送り直す) がある。開いたときにだけ使っている。
  - 送った画面は、切れたら答えの吹き出しを「接続に失敗しました」に**置き換える**。それまでに流れた本文も消える。
- dev の Caddy の記録では、12-09 の 06:00 から 13:00 に、チャットの流れの要求 (`POST /api/fs/ai/chat`・`GET …/sessions/<id>/stream`) が 43 回、ブラウザの側から閉じられている (`reading: context canceled`)。
  - 停止・会話の切り替え・再読み込みでも同じ記録になるので、どれが切断かはこの記録からは分からない。
  - 利用者は Tailscale (`100.x`) で入っていて、携帯の回線では切れうる。
