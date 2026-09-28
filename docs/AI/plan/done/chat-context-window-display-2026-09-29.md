# チャットのコンテキスト残量: ホスト型 API の分母をエンドポイント表の行に持たせる (2026-09-29)

調査: [chat-context-window-display-2026-09-22.md](../../research/done/chat-context-window-display-2026-09-22.md)。

## 方針

調査の案 1 (エンドポイント表に列を 1 本足す) にする。案 2 (モデル名からの推定表) は、外れたときに「残り 80%」と嘘をつくので採らない。

- `openai` の行に `context_length` (トークン数) を足す。空なら今と同じくリングを出さない。
- llama-server の `/props` が答えるなら、そちらを使う (実際の `n_ctx` が正しい)。行の値は、聞く先の無いときだけ使う。
- Ollama の行には出さない。Ollama はリクエストで送った `num_ctx` がそのまま分母になる。
- `settings_table` には足さない。行は `ai_endpoints` の JSON の中にあり、設定 1 本ではない。

## 進捗

| 項目 | 状態 |
| --- | --- |
| バックエンド: `AiEndpoint` / `LlmModel` / `OpenAiConfig` に `context_length`、`openai_context_length` が行の値に落ちる | ✅ 2026-09-29 |
| フロント: `openai` の行の「コンテキスト長」入力、`parseAiEndpoints` が往復で落とさない | ✅ 2026-09-29 |
| dev で、`/props` の無いサーバーで行の値がリングの分母になる | ✅ 2026-09-29 |
