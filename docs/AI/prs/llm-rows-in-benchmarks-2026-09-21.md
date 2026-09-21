# LLM 行ごとのベンチマーク、OpenAI 互換は死活監視のみ (2026-09-21)

方針: `plan/done/llm-rows-in-benchmarks-2026-09-21.md`

## 先に分かったこと: 死活監視はもう行ごとに動いていた

`api/service_health.rs` は `resolve_ai_endpoints` をそのまま列挙して `(service, url)` ごとに
1 プローブし、その URL に載っているモデル名を `models` で返す。`openai` 行は内部トークンを
付けない専用クライアントで `/models` を叩く。フロント (`Dashboard.tsx`) もレジストリ駆動で、
未知のサービス名はそのまま表示する。**行を足せば監視対象になるので、ここは変更不要だった。**

実測 (dev、行を 2 本足した状態):

```
ollama   operational  group=gpu1 url=http://127.0.0.1:11434    models=['gemma4:e4b', 'llava:7b']
openai   operational  group=gpu1 url=http://127.0.0.1:11434/v1 models=['gemma4:e4b']
```

同じ URL の行は 1 プローブにまとまり、モデル名が並ぶ。`openai` 行は別エントリで出る。

## 変えたこと: ベンチマークを行ごとに

`ai_chat/startup_benchmarks.rs` は `chat_default` の 1 行しか測っていなかった
(`resolve_ollama_config`)。行を何本足しても項目は 1 つのままだった。

- `resolve_llm_configs` が **Ollama 行を全部**返す (チャット既定の行が先頭、あとは表順)。
  項目キーは `llm:<行 id>`。行 id は安定値なので、永続スナップショット
  (`startup_benchmarks_snapshot`) と再起動後も対応が取れる。
- `StartupBenchmarkItem` に `label` を追加。バックエンドが `<model> @ <group>`
  (行に label があればそれ) を渡し、フロントは `label` があればそれを表示する。
  **i18n ファイルは触っていない** — 別セッションが編集中で、コミットに巻き込めないため。
- **`openai` 行はベンチマークしない** (利用者の指示: OpenAI 互換は死活監視のみ)。
  課金される相手を毎起動で叩かない、という意味でもこれでよい。`run_openai_benchmark` は削除。
  ローカル llama-server の実測が欲しくなったら履歴から戻せる。
- Ollama 行しか無い場合でも 0 本のときは、`llm` キーの無効項目を 1 つ出して理由を書く
  (`no chat model row is configured` / `OpenAI-compatible rows are monitored but not benchmarked`)。
  空欄の理由がダッシュボードで分かる。
- **各行の計測後に `keep_alive: 0` でアンロード**。行が N 本あると N 個のモデルが常駐して
  しまい、しかもそれは起動直後 — 索引ワーカーが GPU を欲しがる時間帯なので。
- フロント: `BenchmarkCard` と `Dashboard` の両方で `label` 優先表示、
  `benchmarkPerformance.ts` は `llm:` で始まるキーを tokens/sec の段 (100/50/30) に対応付け。

## 実測 (dev)

行を 2 本 (`gemma4:e4b`, `llava:7b`) + `openai` 行 1 本にしたときのベンチマーク:

```
llm:6600b5867acd    gemma4:e4b @ gpu1   operational  63.70 tokens/sec
llm:test-llava-row  llava:7b @ gpu1     operational  61.61 tokens/sec
rag_embedding / yomitoku / face_detection / image_upscale / whisper ...
```

- **openai 行の項目は出ない** (死活監視には出る)。
- 計測後の `/api/ps` は空 = アンロードされている。
- 行を元に戻すと項目も 1 本に戻る (署名が変わって再計測)。

## 触っていないもの

- 死活監視のコード (既に行駆動)。
- ベンチマークの実行タイミング (`RAG_STARTUP_BENCHMARKS`、7 日の永続 TTL、設定保存で再計測)。
  行を足すと署名が変わるので、保存した時点で新しい行だけでなく**全項目**が測り直される。
