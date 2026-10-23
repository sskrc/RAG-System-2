# 利用者ごとの AI チャットへの指示 (2026-10-23、段 D0・D1)

方針: [chat-features-2026-10-22.md](../plan/open/chat-features-2026-10-22.md) の D。

## 決めたこと (D0)

- **表:** `ai_chat_user_preferences(uid PK, custom_instructions, updated_at)`。行が無いのが「指示なし」。空で保存すると行を消す。上限 4,000 字 (`MAX_CUSTOM_INSTRUCTIONS_CHARS`、スキーマの CHECK も同じ)。超えたら切らずに断る (途中で切った指示は別のことを言いうるため)。
- **API:** `GET`/`PUT /api/fs/ai/chat/preferences`。uid は `AuthUid` からだけ取り、本人の行しか読み書きしない。応答 `ChatPreferences` は `{custom_instructions, enabled, max_chars, prompt_section}` (ts-rs で生成)。`prompt_section` は、保存した指示がモデルに渡る形をサーバーが組んだもの (画面の「AI に渡る形」)。超えた長さは 413、機能が切れているときの書き込みは 403。
- **サブエージェントには渡さない。** 子の報告を読むのは親のモデルで、利用者ではない。口調・形式の好みは、親が最後に書く答えにだけ効けばよく、子の報告に入れると報告が曲がるだけになる。
- **管理者のスイッチ:** `settings!` の `ai_chat_custom_instructions_enabled` (`FS_AI_CHAT_CUSTOM_INSTRUCTIONS_ENABLED`、既定 true)。切ると、誰の指示もターンに入らず、設定の欄も出ない。

## 何を変えたか (D1)

| 変えたこと | 場所 |
| --- | --- |
| 表 | `backend-rs/src/stores/schema/metadata.sql` |
| 読み書き (店の子のモジュール。1,200 行の `ai_chat_store.rs` には `mod` の 1 行だけ) | `backend-rs/src/stores/ai_chat_store/preferences.rs` (新規) |
| API と応答の型 | `backend-rs/src/api/ai_chat_preferences.rs` (新規)、`api/mod.rs`、`api/response_types.rs`、`types/api.generated.ts` |
| 差し込み: 【セキュリティ】の行の後・`{reply_instruction}` の前に「【利用者の指示】」の節。`direct_system_prompt` も同じ節。指示の中の開き・閉じのタグは取り除く | `backend-rs/src/ai_chat/prompt.rs` (`user_instructions_section`・`custom_instructions_for`)、`runtime.rs` |
| 設定の 1 行と、その配線 | `core/src/settings.rs`、`setup/host/10-settings.sh`、`docs/settings-reference.toml`、`types/settings.generated.ts` |
| 画面: 個人の設定の「AI チャットへの指示」のカード (保存・消す・字数・AI に渡る形)。管理者の設定の AI チャットの節に切り替え 1 つ | `components/Settings/ChatInstructionsCard.tsx` (新規、CSS Modules)、`Settings.tsx` に 1 行、`Config/UnifiedConfigForm.tsx`、locales (ja・en) |
| API の行 | `lib/api/routes.ts` |
| 説明 | `docs/AI_Chat.md` |

確認待ちにするかはサーバーの `ApprovalPolicy` (要求の `permission_mode` と管理者の設定) が決め、指示の文は読まない。そのため指示に「確認しないで書いて」と書いても、確認待ちは外れない。

## 試験

- `stores::ai_chat_store::preferences`: 本人の行だけを読む・空で消える・上限を超えると切らずに断る。
- `ai_chat::prompt`: 節が【セキュリティ】の後・返答の言語の前に入る、「確認しないで書いて」でも確認待ちの規則が残る、節を中から閉じられない、管理者のスイッチを切ると誰の指示も入らない。
- `api::ai_chat_preferences`: 本人の行の保存と読み出し、他の利用者の行は読まない、上限超えは 413、切ったときの書き込みは 403。
- vitest `ChatInstructionsCard.test.tsx`: 切れているときは出ない、保存して AI に渡る形を出す、上限を超えると保存できない。番人 (`cssModules`・`styleConventions`・`controlNames`・`clickables`・`translationKeys`・API の契約) も通った。
- `cargo test --workspace --lib`: fs 1,342 件が通り、5 件が落ちた。2 件は環境の既知の落ち (`child::a_child_cannot_read_the_workers_environment`・`pdftotext_and_soffice`)、3 件 (`serve::one_file_is_served_whole…`・`shares::public_upload_revalidation_tests` の 2 件) は並べたビルドの負荷の下の揺れで、単独で流すと通った。rag-core も通った。
- `cargo clippy --workspace --all-targets -- -D warnings`: dev コンテナの toolchain (1.99) で 0 件 (ホストの 1.93 の clippy は `core/` の既存の箇所に古い指摘を出す)。
- 同じ段で、T1 (a31e3500) が `LlmModel` に足した 3 つの項目が `subagent.rs` の試験の行に無く、`fs` の試験がビルドできなかったのを足して直した。

## 実機で確かめていないこと

- dev で指示を保存し、チャットの答えの口調が変わること (共有の dev に書かないため)。
