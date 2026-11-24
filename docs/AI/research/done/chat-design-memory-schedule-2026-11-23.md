# チャットへのデザインの統合・定期実行・メモリー・送信時刻: いまあるもの (2026-11-23)

> **2026-11-24 に done へ** (`open-docs-cleanup-2026-11-24.md`、利用者の指示「今の状態が正しい・必要なものだけ・利用者の操作が要るものだけ残す」): 方針の段は済み。本物のモデルでの残りは `user-actions-2026-11-24.md` の U5。


利用者の依頼 (2026-11-23): 「デザインは別枠にしないでほしい。Chat と完全に統合してほしい。また定期実行機能。ユーザーごとのメモリー機能。DeepSeek のハーネスのように、送信したときに現在の時刻などもプロンプトに入れる機能が欲しい」。
この文書は事実だけを書く。どう作るかは [chat-design-memory-schedule-2026-11-23.md](../../plan/done/chat-design-memory-schedule-2026-11-23.md) (plan)。

調べた日の main は `edd37af1` (dev・demo にも入っている)。

## 1. デザインは「会話の種類」で分けてある

- `ai_chat_sessions.kind` (`chat`/`design`) と `design_system` (`metadata.sql`)。一覧・検索・作成の API が `kind` を受け、`/design` の頁は `kind=design` の会話だけを、チャットの頁は `chat` だけを出す (`useChatSessions.ts`・`ChatSessionList.tsx`・`chatTransport.ts`)。
- ターン (`ai_chat/chat_turn.rs`) は会話の行の `kind` を読み、`design` のときだけ `design::rules()` (12 行・約 3,000 字) を `app_prompt.rules` に足し、`design_system` の本文を `<design_system>` として送る。`canvas_note` (キャンバスで作った版の知らせ) も `design` の会話だけ。
- キャンバスで作った版を残す `POST …/sessions/:id/designs` (`design/canvas.rs` の `save_canvas_version`) は、`design` の会話でなければ断る。
- 画面: `AIChatCore.tsx` は `workspace` (作業の場の部品) を受けると、会話を細い列にして右に作業の場を置き、会話の一覧を引き出しにする。`RagSystemChat` に `kind="design"`・`workspace={DesignWorkspace}` を渡したものが `DesignPage` (`/design`、`router/tabs.ts` の 1 行)。作業の場が無いチャットでは、作品はカード (`SimulationCard`、「動かす」を押すまで何も描かない) で出る。

## 2. 道具の案内の行の仕組み (ハーネス)

- 道具の表 (`chat/harness/src/tool_spec.rs`) の各行が `guide: &[&str]` を持つ。システムプロンプトには、読み込まれた道具の案内だけが入る (`prompt.rs` の `system_prompt_with_design`)。後から読む道具 (`defer`) の案内は `tool_search` の答えに定義と一緒に出る (`tool_set.rs:168`)。`create_simulation`・`update_simulation` は後から読む道具。
- アプリがハーネスに渡す決まり (`AppRules`、`chat/contract/src/contract.rs:267`) は `identity`・`rules`・`cautions`・`child_rules` だけで、**道具ごとの案内に行を足す口は無い**。案内の中の語を置き換える `substitutions` は `AppPrompt` (ハーネスの内側) にだけある。
- `rules` は 1 行 2,000 字・32 行まで (`AppRules::MAX_LINES`・`MAX_LINE_CHARS`)。

## 3. 送信時刻はプロンプトに無い

- システムプロンプト (`prompt.rs`) にも、アプリが足す知らせ (`chat_turn.rs` の `notes`: 開いているフォルダ・会話のファイル・キャンバスの版) にも、日付・時刻は無い。`ChatRequest` (`ai_chat/mod.rs:48`) に利用者の時間帯は無い (`language` はある)。
- `notes` はメッセージの本文の前に置かれ、チャットのエンジンが書く記録 (`transcript`) に入る。次のターンからは履歴の一部として同じ文のまま送られる。
- 時間帯のデータベースのクレート (`chrono-tz`・`jiff`) は依存に無い。`chrono` 0.4 はある。

## 4. 利用者ごとのメモリーは無い

- 利用者ごとに持つのは「AI への指示」(`ai_chat_user_preferences.custom_instructions`、4,000 字まで、設定 `ai_chat_custom_instructions_enabled`) だけ。モデルが書き足す仕組みは無い。指示は `instructions` としてハーネスに渡り、`<user_instructions>` の囲いでシステムプロンプトの決まりの下に入る (`user_instructions_section`、囲いを閉じる文字は消す)。
- アプリの道具 (`FsHost`、`ai_chat/fs_host.rs`・`tools.rs`) は、カード (承認) が要るもの・要らないものを道具ごとに決められる。

## 5. 定期実行は無い

- ターンは画面の `POST /api/fs/ai/chat` から始まり、`runtime::start_turn` → `with_sse_stream` → `chat_turn::run(state, uid, request, accept_language, tx, control)`。`run` は SSE の送り口 (`tx`) に出来事を書くだけで、読み手がいなくても最後まで走る (読み手が離れたときの扱いは `reader_left`)。
- 承認の要る道具はカードになり、ターンは `waiting_approval` で終わる。カードは会話に残り、あとで利用者が押せる。
- 利用者への通知の仕組みは無い。会話に未読の印も無い (`ai_chat_sessions.has_read` は「会話が外のデータを読んだか」の印で、`web_search` の前の確認に使う。SC-51)。Web Push も無い。
- サーバーの中の定期の仕事は、tokio の巡回 (例: `run_orphan_attachment_sweeper`、`api/ai_chat.rs:785`) で書いてある。
- 1 人・全体で同時に走るターンの数の上限がある (`TurnLimits`、`SessionTurnGuard::acquire_within`)。

## 6. 本物のモデルでの確かめ (デザインの頁、途中)

2026-11-23 11:33 に demo で、既定のモデル (Qwen3.8Flash-Next) に LP を頼んだ。結果は plan の Z に書く。
