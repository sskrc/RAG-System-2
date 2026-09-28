# チャットのコンテキスト残量 — 残っている穴 (2026-09-22)

元の調査 (「残量を出せるか」) から出た修正は
`plan/done/chat-context-gauge-2026-09-22.md` と
`prs/chat-context-gauge-2026-09-22.md` で入った。本文はここでは残作業だけに縮める。

## ホスト型 API には分母の出所がない

ゲージの分子 (`prompt_tokens`) はどのプロバイダでも返ってくるが、分母 (ウィンドウ幅) は
ローカルの 2 つからしか取れない。

| プロバイダ | 分母 | 状態 |
| --- | --- | --- |
| Ollama | リクエストで実際に送った `num_ctx` | 入った |
| llama-server | `/props` の `n_ctx` | 入った |
| ホスト型 API (OpenAI / Gemini 互換など) | **なし** | 未。ゲージが出ない |

`/props` はホスト型には無いので `openai_context_length()` が `None` を返し、
UI はリングを描かない (嘘の残量を出すよりは出さない、という判断)。

埋めるなら選択肢は 2 つ。

1. **エンドポイント表に列を 1 本足す** (`LlmModel` に `context_length`)。
   管理者が知っている値を入れる形。設定追加は `settings_table` 1 行から始まる
   チェーンなので、`config-registry-and-toml` の手順に従うこと。
2. **モデル名からの推定表**。`openai.rs` の `model_name_suggests_vision` と同じ形。
   ただし外れたときに「残り 80%」と嘘をつくので、視覚サポートの判定より害が大きい。

1 を推す。列が空のときは今と同じくゲージを出さないでおけば、退化しない。

**2026-09-29**: 1 で直した ([chat-context-window-display-2026-09-29.md](../../prs/chat-context-window-display-2026-09-29.md))。
