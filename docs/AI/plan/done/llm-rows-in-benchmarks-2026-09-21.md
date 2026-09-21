# LLM 行をダッシュボードのベンチマークと死活監視に載せる (2026-09-21)

関連: `prs/llm-model-rows-2026-09-20.md` (行モデル)、
`prs/index-group-aware-scheduling-2026-09-21.md` (行ごとに別の機械で走る)

## 今どうなっているか (調査)

- **死活監視は既に行ごと**に見ている。`api/service_health.rs` は `resolve_ai_endpoints` を
  そのまま列挙し、`(service, url)` で 1 プローブにまとめ、その url に載っているモデル名を
  `models` で返す。`openai` 行は `/models` を専用クライアント (内部トークンを付けない) で叩く。
  フロント (`Dashboard.tsx`) もレジストリ駆動で、未知のサービス名はそのまま表示する。
  → **行を足せば自動で監視対象になる**。実機の `/system/services` でも確認済み。
- **ベンチマークは 1 本だけ**。`ai_chat/startup_benchmarks.rs` の `resolve_ollama_config` が
  `chat_default` の行だけを取り、項目キーは `ollama` / `openai` 固定。
  **行を何本足しても、ベンチマークされるのは既定のチャット行 1 本**。

## やること

1. LLM ベンチマークを**行ごと**にする (Ollama 行 1 本につき 1 項目)。
2. `openai` 行はベンチマークしない (利用者の指示: OpenAI 互換は死活監視のみ)。
   行が openai しか無いときは、理由を書いた無効項目を 1 つ出して「なぜ空か」を分かるようにする。
3. 項目キーは `llm:<行 id>`。行 id は UI が採番した安定値なので、再起動しても
   永続スナップショット (`startup_benchmarks_snapshot`) と対応が取れる。
4. 表示名はバックエンドが `label` として渡す (`<model> @ <group>`)。
   **i18n ファイルは触らない** — 別セッションが編集中で、コミットに巻き込めないため。
5. 行ごとに測ると重いモデルが人数分常駐するので、各行の計測後に `keep_alive: 0` で落とす。

## 段

| 段 | 内容 | 状態 |
| --- | --- | --- |
| 1 | `StartupBenchmarkItem` に `label` を足す (省略可) | ✅ |
| 2 | `resolve_ollama_config` → `resolve_llm_configs`: Ollama 行を全部、`chat_default` を先頭に | ✅ |
| 3 | `seed_snapshot` / 実行ループを行ごとに。openai 行は対象外、候補 0 なら理由付きの無効項目 1 つ | ✅ |
| 4 | 計測後に `keep_alive: 0` でアンロード | ✅ /api/ps が空になることを確認 |
| 5 | フロント: `label` 優先表示 (BenchmarkCard と Dashboard の 2 か所)、`llm:` キーを tokens/sec の性能段に対応付け | ✅ |
| 6 | `cargo test --lib` / `cargo check` / フロント型検査 | ✅ cargo test 2 passed / tsc exit=0 |
| 7 | 実機: dev に 2 本目の Ollama 行 (llava:7b) を足して**両方**がベンチマークに出ること、`openai` 行が**死活監視だけ**に出ることを確認し、設定を元に戻す | ✅ 63.70 / 61.61 tokens/sec、openai 行は services のみ |

## 検証の観点 (段 7)

- ベンチマークカードに `gemma4:e4b @ gpu1` と `llava:7b @ gpu1` が並ぶ。
- `/system/services` に llama-server の openai 行が出て、ベンチマークには出ない。
- 行を消したら項目も消える (署名が変わって再計測)。
