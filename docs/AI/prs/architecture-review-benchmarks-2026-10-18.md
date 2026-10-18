# 起動時の計測を benchmarks の層に移し、本番と同じ経路で測るようにした (段 L10、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 L10 (AR-62)。前の段: `architecture-review-agent-step-2026-10-18.md`。

起動時の計測 (`ai_chat/startup_benchmarks.rs`、約 2,300 行) は、チャットと関係が無いのにチャットのモジュールにあり、本番と違う経路を測っていた。

- 文字起こしは whisper-cli を `-l auto` で、beam の指定なしに直接動かしていた。本番は whisper サービスで、beam 5 と崩壊の検知がある。
- whisper の実行ファイルとモデルの探し方は、索引ワーカーの写しだった。
- Ollama のモデルは、チャットの pull の表で pull していた。

ダッシュボードの速さの数字は、本番の経路を表していなかった。LLM・OCR・顔・画像の埋め込みは、段 L1 (AI サービスのクライアント) と段 L3 (`LlmClient::measure`) で本番のクライアントに移っていた。

## 変えたこと

- モジュールを `benchmarks` に移した。
  - 層は services と search の上、workers の下。層の検査 `layering` の並びに足した。
  - チャットに依存しない。入口は `benchmarks::spawn_startup_benchmarks(AppContext, StartupBenchmarks)`。
  - 結果の入れ物 (`StartupBenchmarks`) は、チャットの状態が持つ (状態の画面が読む)。
- 文字起こしは、エンドポイント表の whisper サービスで測る。
  - 音声は、インデックスと同じく `extract_audio_for_transcription` で 16 kHz モノラルの FLAC に切り出す。
  - サービスのモデルを読み込んでから (`AiService::load`)、`transcribe_via_whisper_service` で 1 回送る。時計は文字起こしだけを測り、終わったらモデルを降ろす。
  - 表に whisper の行が無いか、文字起こしが切られていれば、測らない (AR-40)。
  - 使った実行ファイルとデバイスは、サービスの答えから出す。
  - whisper-cli を直接動かす処理、ファイルを探す写し (`WhisperCppParams` の読み)、WAV の作り方を消した。
  - 前回の結果を使い回すかの指紋に、whisper の URL を足した。
- Ollama の pull の表 (`Pulls`、進捗と 1 モデル 1 本の順番) を `common::ollama` に移した。サーバーの答えの 1 分のキャッシュと合わせた `ModelCatalog<Pulls>` は、`AppContext::llm_models` の 1 つ。
  - チャット、計測、索引ワーカーの pull (`/api/v1/worker/llm/ready`) が同じ表を使う。どこから始めた pull も 1 本で、進捗はチャットに見える。
  - チャットの状態から `models` を消した。`ai_chat/model_pull.rs` も消した。
- 試験の名簿 (`common/http.rs` の、答えを上限まで読むかの走査) と、変換器を通さずにコマンドを動かす所の名簿 (`common/converter.rs`) を今のファイルに合わせた。計測はもうコマンドを直接動かさない。
- docs/ai-features.md と docs/architecture.md に、計測が本番の経路で測ることを書いた。
  - 状態の画面の説明から、L3 で消えた `ollama`・`openai` の欄を外し、L5 の `web_search` を足した。

## 確かめたこと

- 全体の試験 (Rust 1566 件)・clippy・層の検査が通った。
  - 計測の試験 (LLM の計測が無いモデルを pull してから測る、AI ワーカーの準備を待つ、答えを上限まで読む) は、新しい場所でそのまま通る。
- dev に入れて確かめた。指紋が変わったので、計測が走り直した。

  | 項目 | 結果 |
  | --- | --- |
  | ローカルの Ollama の行 | 5.8 秒 |
  | 埋め込み | 11 ms、cuda |
  | OCR | 322 ms、cuda |
  | 顔 | 141 ms、cuda |
  | 画像の埋め込み | 14 ms |
  | 高解像度化 | 2.5 秒 |
  | whisper | 1.3 秒、cuda、whisper.cpp/cuda13.2/whisper-cli |

  - whisper は、whisper サービスを通して測った。
  - 別ノードの行は、つながらない誤りになった (その機械は落ちている)。
