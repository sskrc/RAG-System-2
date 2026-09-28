# ホスト型 API でもチャットのコンテキストのリングを出す (2026-09-29)

方針: [chat-context-window-display-2026-09-29.md](../plan/done/chat-context-window-display-2026-09-29.md)。

## 入ったもの

| 何を変えたか | どこ |
| --- | --- |
| `AiEndpoint` と `LlmModel` に `context_length` を足した。0 と未設定は `None`。未設定の行は JSON にも書き戻さない | `common/config.rs` |
| `OpenAiConfig` が行の値を持ち、`openai_context_length` は `/props` が答えなければ行の値を返す | `ai_chat/provider.rs`、`ai_chat/openai.rs` |
| 設定画面の `openai` の行に「コンテキスト長」を足した。行を `openai` 以外に変えると消える | `UnifiedConfigForm.tsx`、`locales/{ja,en}` |
| `parseAiEndpoints` が `context_length` を落とさない (落とすと、関係の無い保存のたびに消える) | `types/config.ts` |

テストはバックエンド 1 本 (行の値の読み書き)、フロント 1 本 (往復で残る) を足した。

## 確認

- `cargo test --lib` 567 件通過。フロントは tsc のエラー 0・eslint のエラー 0、vitest の該当テスト通過。
- dev で、`/props` を持たない OpenAI 互換のサーバー (Ollama の `/v1`) を指す `openai` の行を一時的に足した。`context_length` は 32768 にした。
  - 保存して読み直すと 32768 が残った。
  - その行でチャットを 1 往復すると、`context` と `metadata` のイベントに `"context_length": 32768, "prompt_tokens": 2051` が載った。直す前は `context_length` が無く、リングは出なかった。
  - 行は消し、エンドポイント表を控えと同じ値 (sha256 一致) に戻した。
