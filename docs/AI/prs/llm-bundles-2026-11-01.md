# LLM の束 (段 B2、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/done/ai-router-2026-11-01.md) の B2 (設計は §6)。調査は [ai-router-current-state-2026-11-01.md](../research/done/ai-router-current-state-2026-11-01.md) の §3。
10-26 にチャットの既定を 1 行に戻した理由は [ai-chat-default-single-2026-10-26.md](ai-chat-default-single-2026-10-26.md)。

## 何を変えたか

同じモデルを複数の機械で動かしているとき、管理者はその行の組を「束」にして、名前 1 つで出せるようにした。チャットは束を行と同じように選べて、ターンの初めに、答える行が 1 つ決まる。

| 何 | どこ |
| --- | --- |
| `services::row_choice` と `services::llm_slots` を `rag-core` へ移した。死活は trait `RowLiveness` (「この行のサーバーは応答しているか」) で受ける。`Liveness` (fs) と `Arc<T>` が実装する。AI-Router も同じ道具を使える | `core/src/row_choice.rs`・`core/src/llm_slots.rs`・`src/services/liveness.rs` |
| `RowChoice::pick_index_unless`: 枠が埋まっている行を、グループの仕事の数より前に後ろへ回す。`LlmSlots::is_free` | 同上 |
| `ModelBundle { id, label, members }`・`normalize_model_bundles`・`check_model_bundles` (id が空・行の id や別の束と重なる・members が空・LLM の行でないものを、行の位置つきで返す) | `core/src/llm_bundles.rs` (新規) |
| 設定の行 `ai_model_bundles` (env `AI_MODEL_BUNDLES`)・`Settings::validate` の検査 (`Invalid::IdTaken`・`NotAnLlmRow`)・`Settings::chat_default_bundle`・`ai_assignments.chat` に束の id | `core/src/settings.rs`・`setup/host/10-settings.sh`・`docs/settings-reference.toml`・訳 (`invalid.id_taken`・`not_an_llm_row`) |
| 選び方 `choose_member`: 落ちていない行のうち、前のターンに答えた行の枠が空いていればそれ、空いていなければ枠の空いた行を `row_choice` の順で (グループの仕事が少ない順、`members` の順)。全部落ちていても 1 つ返す (呼び出しが理由を言う) | `core/src/llm_bundles.rs` |
| 能力は中の行の最小 `Capabilities::least`: 画像は全部が読めるときだけ・思考の切り替えは全部が持つときだけ・深さは共通のもの・窓は一番短いもの (1 つでも未設定なら未設定) | 同上 |
| チャット: `model_id` と `ai_assignments.chat` に束を置ける。ターンの初めに `pick_turn_row` が束なら `choose_member` を呼ぶ。前の行は `ai_chat_messages.row_id` の最後の値 | `src/ai_chat/provider.rs`・`runtime.rs` |
| 答えた行の記録: 新しい列 `ai_chat_messages.row_id`。ターンがアシスタントのメッセージを開くときに書く (途中で止まったターンにも残る)。API の各メッセージ (`MessageView.row_id`) と、ターンの初めの `session` イベントに載せた | `src/stores/schema/metadata.sql`・`ai_chat_store.rs`・`persistence.rs`・`api/ai_chat_view.rs` |
| 思考の署名を行に結び付けた: `bind_blocks` の印が、tools に加えて呼び出しの行の id を含む。別の行に移った会話は、前の思考を外して送る (text と tool_use は残す)。ほかの系統は元から `wire_blocks` を送らない | `core/src/anthropic_compat.rs`・`llm.rs` |
| `/ai/status` のモデルの一覧に、行の後ろへ `kind: "bundle"` の項目を足した (`members`・画像・思考・窓)。行は `kind: "row"`。`models.chat` の既定は、割り当てが束を指すとその束 | `src/ai_chat/provider.rs` (`chat_model_rows`)・`status_payload.rs`・`api.generated.ts`・`settings.generated.ts` |
| `docs/ai-features.md` に「LLM の束」の節、`docs/AI_Chat.md`・`rag-deploy.toml.example` に束の説明 | `docs/` |

## 判断

- **10-26 の問題には戻らない。** あのときの問題は「画面が出すモデルと、答えたモデルがずれる」だった。束は管理者が「同じモデル」と宣言した行の組で、画面は束の名前を出し、どの行が答えたかをメッセージが持つ。
- **行はターンの初めに選び、途中で変えない。** 枠は呼び出しの間だけ持つので、ターンの途中で選び直すと、行ごとのモデルの載せ換えが起きる。
- **「枠が空いている」は選ぶ時点の答え。** 取る時点とは別なので、同時に始まった 2 つのターンが同じ行を選ぶことはある。そのときは、後の呼び出しが枠で待つ (今までの行の枠と同じ)。
- **束の能力は、答えられる (落ちていない) 行だけの最小。** 落ちた行はターンを受けられないので、数えない。全部落ちた束はメニューに出さない。
- **束の `thinking_level` の既定は付けない。** 行ごとの既定の深さは、束の既定にならない。
- **サブエージェントの子は、これまでの選び方のまま。** `task` は行の id を取り、省くと親でない行から選ぶ。束の id は取らない (表に無い id として断る)。子は自分で行を選ぶので、方針の「サブエージェントの子は自分で選ぶ」は今の動きで満たされる。
- **確認待ちのカードの続きは、新しいターン。** 画面は会話の `model_id` (束) を送るので、束なら選び直す。前の行が空いていれば同じ行に戻る。カードの中の `chat_model_id` は、答えた行の id のまま。
- **入力中の予告 (`note_typing`) の GPU グループは、前の行を知らない。** 束のときは、前の行なしで選んだ行のグループになる。予告は目安なので、実際のターンと違うグループになることがある。
- **`router/` (R1) は変えていない。** R1 の束は「名前と行 id の配列」の自前の型で、`rag-core` の `ModelBundle` に読み替えるのは R2。ビルドと試験は通る。
- **移行のコードは書いていない。** 列 `row_id` は `metadata.sql` に足しただけ。dev の DB には `ALTER TABLE ... ADD COLUMN` で同じ形にした (下)。

## 試験

- `cargo test -p rag-core --lib`: 新規 (`llm_bundles` 8 件・`settings` 1 件・`row_choice`・`llm_slots`・`anthropic_compat`・`llm` の追加)。束の検査 (名前・members)・読み方 (trim・重複)・`chat_target` (行・束・既定・消えた束)・前の行を続ける・枠が埋まれば別の行・落ちた行を避ける・全部落ちても 1 つ・能力の最小 (画像・思考・深さ・窓)・思考の署名が別の行で外れる (`anthropic_compat` と `LlmClient`)。
- `cargo test -p fs --lib bundle_tests`: 束のターンの行 (前の行・枠・死活・既定の束)・メニューの束の項目 (最小の能力・落ちた行・全部落ちたら出ない)・束で 2 ターン流して、`row_id` がメッセージに残り、次のターンが前の行を続け、枠が埋まると別の行になる。
- 生成物: `RAG_WRITE_GENERATED=1` で `settings.generated.ts`・`api.generated.ts` を作り直した。フロントの tsc は 0 件 (`chatModelMenu.test.tsx` の `row` の見本に `kind`・`members`・`context_length` を足した)。

## 残したこと

- 画面で束を選ぶ・答えた行を出す表示は F5。
- 束を使う利用者ごとの公平な枠は A3。
- 束の設定を編集する画面は無い (設定ファイルか `PATCH /api/fs/config` だけ)。

## コミットと dev

- コミット `faae733c`。作業ツリーに別列 (F2) の書きかけがあるので、そのパスは入れていない。F2 が書き換え中の `chatModelMenu.test.tsx` には、`ChatModelRow` の新しい欄 (`kind`・`members`・`context_length`) を足す 1 行の直しを作業ツリーに入れた。コミットは F2 の列が持つ (入るまで、HEAD の `tsc` はこの 1 件で落ちる)。
- dev (rag-system-dev) の release を `faae733c` の clean-src から作り直し (`fs`・`rag_index_worker`、4 分)、`rag-backend` と `rag-index-worker` を入れ直した。`/api/fs/system/version` が `faae733c`・`dirty: false`、`/ai/status` の行に `kind: "row"` が出ている。
- スキーマが変わった (`ai_chat_messages.row_id`)。dev の DB は止めて写し (`metadata.db.bak-b2-2026-11-01`)、`ALTER TABLE ai_chat_messages ADD COLUMN row_id TEXT` を足した。ALTER が付ける列の位置は `metadata.sql` と同じ (UNIQUE の前) で、起動時の DDL 比べを通った。

## 次に確かめること

- 実機 (dev の DB に試験の会話を書かないため、この段では行っていない): 設定に `AI_MODEL_BUNDLES` で 2 行の束を足し (dev の GPU は 1 枚なので、同じモデルの行を 2 つ)、チャットのモデルに束を選んで 2 回送る。`/ai/chat/sessions/<id>` の各メッセージに `row_id` が付き、2 回目が同じ行になること。
