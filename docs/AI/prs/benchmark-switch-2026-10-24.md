# ベンチマークを行ごとの切り替え 1 つにした (段 X1、2026-10-24)

方針: [chat-features-2026-10-22.md](../plan/done/chat-features-2026-10-22.md) の X と段 X1。
現状: [ai-media-services-and-settings-2026-10-23.md](../research/open/ai-media-services-and-settings-2026-10-23.md) の 4。
行の表と割り当ては [ai-backends-table-2026-10-23.md](ai-backends-table-2026-10-23.md)。

## 変えたこと

| 何を | どこ |
| --- | --- |
| 測るかは行の `benchmark` の 1 つで決める (`ai_backends::benchmarks`)。無ければ既定: 公開の API の行と生成の系統は OFF、それ以外は ON。URL で外す判定は既定の値にだけ残した | `core/src/ai_backends.rs`、`src/benchmarks/mod.rs` の `resolve_llm_configs` |
| 公開の API の行も項目になる。OFF の行は `status: disabled` と `reason: off`。ON にした公開の API の行は `billed: true` | `StartupBenchmarkItem` (`reason`・`billed`)、`api.generated.ts` |
| Whisper・OCR・顔・CLIP の行も切り替えを持ち、OFF なら測らず `reason: off` | `benchmarks/mod.rs` の `switched_off` |
| 速さの出し方を 3 系統で揃えた。Ollama は `eval_count / eval_duration`、llama-server は自分の `predicted_per_second`、それ以外 (公開の API) はストリームで受け、サーバーが数えた出力トークン数を、最初の断片から終わりまでの時間で割る。計算は `llm.rs` の `measure` と `stream_rate` の中だけ | `core/src/llm.rs` |
| 答えたが速さが返らなかった行は、エラーにせず `reason: no_speed` | `set_item_success` |
| `BenchmarkCard`: 状態の色を CSS Modules の調子のクラス (`tone*`・`tier0〜3`) に移し、インラインの `style` を 5 つとも消した。`off`・`billed`・`no_speed` の文言 (日本語・英語) | `components/Dashboard/BenchmarkCard.tsx`・`.module.css`、`locales/*/translation.json` |

## 判断

- **測れない理由は 3 つに絞った。** 管理者が切った (`off`)・速さが返らない (`no_speed`)・失敗 (`error`、つながらない・断られたなど)。「つながらない」を別の状態にせず、失敗の文に任せた。測る前に死活を引く道は作っていない。
- **ストリームの速さは、出力が 2 トークン未満・窓が 1 ms 未満なら出さない。** 「Hi」への短い返事でのぶれを、速さとして見せないため。
- 公開の API の行の既定が OFF なのは、課金されるうえ、時間が回線の遅れを含むため (前は URL で外していた)。ON にしたときは「測るたびに課金されます」を出す。
- `RAG_STARTUP_BENCHMARKS` (always・off・auto) は全体のスイッチとして残した。切り替えを変えると、結果の署名が変わり、測り直す。

## 試験

- `rag-core`: `every_family_gives_a_speed_when_measured` (Anthropic と OpenAI 互換の模擬のストリームで、2 つ目の断片を 100 ms 遅らせ、10 トークンの速さが 10〜110 の間に入ること。llama-server の `timings` はそのまま)、`a_stream_with_too_little_in_it_has_no_speed`。
- `fs`: `switch_tests` (行ごとの切り替えと既定・公開の API を ON にしたら課金・OFF の行も項目、速さ無しの `no_speed`)。
- `BenchmarkCard`: `e2e/screens.mjs` の dashboard を前後で撮り、`compare.mjs` の差が 0 (計算後のスタイルが同じ)。vitest の `theme`・`locales` 155 件、`tsc` が通る。
- **まだ無いもの:** 設定画面の行に出す切り替えの欄 (W2)。生成・読み上げ・分離の行の測り方 (`tts` は 1 文の実時間比、`separation` は 30 秒の音の実時間比、F1・U1・N1・R1)。
- 実機 (dev) では確かめていない。次に入れたとき、Anthropic か OpenAI 互換の行を `benchmark: true` にして保存し、ダッシュボードに速さと課金の注意が出ることを見る。
