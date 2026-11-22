# デザインの頁 (Claude Design のような作業場) (2026-11-23)

方針は [design-workspace-2026-11-23.md](../plan/open/design-workspace-2026-11-23.md)、調査は [design-workspace-2026-11-23.md](../research/open/design-workspace-2026-11-23.md)。段ごとに足していく。

## D1 版の系統

- `update_simulation` が出す版の出来事 (`simulation`) に、元の版の id `source` を入れた (`chat/harness/src/simulation.rs` の `save_simulation_page`)。id は会話の置き場が引いた行の id で、取り込みの後もエンジンの id (`file_…`) のまま (`server_ports.rs` の `shown`)。だから元の版の出来事の `id` と同じ綴りになる。
- 画面は `SimulationRef.source` として読む (`chatStreamEvents.ts` の `simulationOf`)。
- 確かめ: cargo `ai-harness simulation` 5 本 (新しい版は `source` を持ち、新しいページは持たない)・vitest `chatStreamEvents` 21 本。

## D2 会話の種類・D3 デザインシステム

- **会話の種類**: `ai_chat_sessions.kind` (`chat`・`design`、CHECK) と `design_system` (`builtin:<slug>` か表の id。外部キーにしない: 同梱のものは行を持たない)。索引は `(owner_uid, kind, pinned, updated_at, id)`。契約に `SessionKind` を足し、`ChatSession` は `kind`・`design_system` を持つ (`chatApi.generated.ts` を作り直した)。
  - `GET /ai/chat/sessions?kind=`・`POST /ai/chat/sessions {kind}` (既定 `chat`)。検索の当たりは `kind` を持つ (どの頁で開くか)。
  - **スキーマが変わったので、既存の `metadata.db` は開けない** (db.rs が違いを言って断る)。dev では消して作り直す。
- **ターン** (`ai_chat/chat_turn.rs`): 種類は会話の行から読む (要求からは読まない)。デザインの会話なら `app_rules` に `ai_chat/design/mod.rs` の `rules()` を足し、選んだデザインシステムの本文を `TurnBody.design_system` に入れる (エンジンが `<design_system>` で囲む。16,000 字まで)。他人のもの・消えたものは入れない (`design_system_body`)。
- **デザインの決まり** (`rules()`): 役・道具 (`create_simulation`/`update_simulation`、`tool_search` で読む)・聞くのは 3 問まで・作る物ごとの基準・方向性 5 つ・HTML の約束 (外を読まない・日本語の字体・`:root` の変数・`data-design-id`)・スクリプトなしで完成させる (キャンバスはスクリプトを動かさない)・スライドの形。文は open-design から写さず自分で書いた。
- **デザインシステム**: 表 `ai_chat_design_systems` (名前 80 字・本文 16,000 字・1 人 50 まで)。同梱 4 つ (`ai_chat/design/systems/*.md`: ニュートラル・和文エディトリアル・ナイトテック・あたたかい手ざわり、実在のブランドは使わない)。API は `GET`/`POST /ai/chat/design-systems`・`PUT`/`DELETE …/:id`・`PUT /ai/chat/sessions/:id/design-system` (同梱のもの・自分のものだけを選べる。ほかは 404)。消すと、それを選んでいた会話は「無し」に戻る。
- 確かめ: cargo の `ai_chat_store design ai_chat_preferences chat_turn` 44 本と `a_design_conversation_is_asked_with_its_rules_and_its_design_system`。
