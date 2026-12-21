# 書いている途中の行数を、AI-Router を通るチャットでも出す (2026-12-21)

調査は `chat-tool-drafts-router-2026-12-21.md` (research)。AI-Router の側の方針は `tool-draft-events-2026-12-21.md` (plan)。

## 決めたこと

- AI-Router は引数の断片そのものを流さない (呼び出しの id と引数は段の終わりに決まる)。数だけを、待ちの知らせと同じく
  独自の名前の出来事 `ai_router_tool_draft` で知らせる (AI-Router v0.16.0)。
- ハーネスは `router_call.rs` の `Waits` (AI-Router の出来事を読む所) で、この出来事を `ToolDraft` にして、いつもの下書きとして流す。
  画面は変えない。
- AI-Router が下書きを知らせた流れでは、呼び出しが丸ごと届いたときに `llm-wire` が作る下書きを捨てる。番号の付け方が違う
  (AI-Router は行が付けた呼び出しの番号、`llm-wire` はブロックの番号) ので、画面に同じ呼び出しが 2 本並んでしまう。
  知らせの無い AI-Router (古い版) では、今までどおり `llm-wire` の下書きを流す。

## 進み

| 段 | 中身 | 状態 |
| --- | --- | --- |
| 1 | AI-Router: `ai_router_tool_draft` (`tool-draft-events-2026-12-21.md`)・Release v0.16.0 | ✅ (2026-12-21) |
| 2 | ここ: `ai-router-assets.manifest.json` を v0.16.0 に・`Waits` が知らせを下書きにする・試験 | ✅ (2026-12-21) |
| 3 | dev の AI-Router と dev の backend を入れ替え、実画面で行数が増えるか見る | user-actions の U88 へ移した |
