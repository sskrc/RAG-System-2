# チャットの登録簿とキャッシュを ChatState に、RAG のインデックスのワーカーのキャッシュを AiServices に移した (段 H9c、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 H9c (AR-7)。前の段: `architecture-review-static-state-2026-10-17.md`。

段 H9b で、API・services・ワーカーの書き換わる static を持ち主へ移し、試験 `mutable_statics` を名簿にした。名簿の `NOT_YET` に残っていたのは、チャットの 16 個と RAG のインデックスのワーカーの 2 個だった。チャットは services より上の層なので、その状態を `AppContext` に入れられず、static に置かれていた。

## 変えたこと

### チャットの文脈 (`ai_chat::ChatContext`) と状態 (`ChatState`)

- `ChatContext` は共有のハンドル (`AppContext`、Deref する) と `Arc<ChatState>` を持つ。チャットの関数は `&AppContext` の代わりにこれを受ける。入口 (`start_turn`・`run_operation`・`follow_turn`・`note_typing`・`receive_upload`・`upload_status`・`status_payload`・`spawn_startup_benchmarks`・`run_staged_upload_sweeper`) も同じ。
- `ApiState` は `chat: Arc<ChatState>` を持ち、`chat_context()` で `ChatContext` を作る。起動時のベンチマーク (`startup_benchmarks`) は `ApiState` から `ChatState` へ移った。
- `ChatState` が持つもの:
  - 実行中のターン (`ActiveTurns`: 会話ごとの 1 本と、止める旗。会話の無いターンの番号も)。止めるのは `ChatState::stop_turn`・`stop_turns_of` (ログアウトの `end_sessions_of` も)。
  - ターンの中継 (`LiveTurns`: 戻ってきた読み手に流す出来事)。
  - 実行したカードの結果 (`OperationRuns`、SC-56)。
  - GPU の優先 (`GpuPriority`: グループごとのチャットの回と、利用者ごとのタイピングの最後、SR-68)。
  - 読んだファイルの記録 (`ReadRecords`: 編集と削除の前の確かめ)。
  - トレースのファイル (`TraceLog`)。
  - アップロードの文字起こしの状況 (`UploadJobs`。文字起こしの進みの知らせ `Progress::Upload` が手を持つ)。
  - Ollama のモデル (`OllamaModels`: `/api/show` の答えと、取り込み中のモデル)。
  - llama-server の `/props` の答え (`ServerProps`: 画像を受けるか、窓の長さ)。
  - MCP の主 (`McpHost`)。
  - メディアの文字起こし (`Transcriptions`: ファイルごとに 1 本 (`KeyedLocks`) と、長いファイルの区間のキャッシュ)。

### RAG のインデックスのワーカー (`AiServices`)

- 別のプロセスなので、`run` が `AiServices` (HTTP クライアント・Ollama の `/api/show` の答え・エンドポイントの到達) を 1 つ作り、`Arc` で段とバッチに渡す。`AiServices` は HTTP クライアントに Deref するので、尋ねるだけの段はクライアントとして受ける。キャッシュを使う関数 (`ensure_ollama_model_available`・`select_caption_model`・`analyze_image` など、スケジューラの `has_startable_endpoint`・`claim_share`) が `AiServices` を受ける。

### 試験 (`lib.rs` の `mutable_statics`)

- `NOT_YET` を消した。名簿は `PROCESS_WIDE` だけ。
- MCP の stdio のサーバーの本数 (`STDIO_RUNS`) は `PROCESS_WIDE` に載せた。サーバーは全部、機械の 1 つの MCP 用の利用者で動き、最後の 1 本が終わったときにその利用者の残りのプロセスを片づける (SD-64)。数えているのは機械の利用者のことなので、処理に 1 つ。

## 確かめたこと

- 全体の試験 (Rust 1520 件)・clippy が通った。
  - チャットの試験は `test_support::test_chat()` (自分の `ChatState` を持つ) を使う。ログアウトがターンを止める試験は、同じ `ChatState` を持つ API の状態で `end_sessions_of` を呼ぶ。
  - 実行中のターン・中継・カードの結果・GPU の優先・読んだ記録・取り込み・トレースの試験は、それぞれ自分の表を作る。
- dev に入れて確かめた。
  - チャットの状態 (`/api/fs/ai/status`) にベンチマークと MCP が出る。
  - 会話を作ってターンを送ると最後まで流れる。同じ会話への 2 本目は 409。走っているターンを `/stream` で追うと、最初からの出来事が流れて `done` で終わる。終わった後の停止は 404。
  - 長い答えのターンを途中で止めると 204 で、会話の最後の発言は stopped になる。
  - インデックスのワーカーが、写真のキャプションのバッチ (スケジューラの到達の確かめと Ollama のモデルの調べを通る) から登録まで進んだ。置いたファイルは消した。
