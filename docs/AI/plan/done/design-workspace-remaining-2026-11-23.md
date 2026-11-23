# デザインの頁の残り: dev の実機 (2026-11-23)

**R1 は済み。R2〜R5 は行わない (この形では)。** 2026-11-23、利用者が「デザインは別枠にしないで、チャットと完全に統合して」と決めた。デザインの頁 (`/design`・会話の種類) は消えるので、本物のモデルでの確かめは、統合したあとの形で [chat-design-memory-schedule-2026-11-23.md](../open/chat-design-memory-schedule-2026-11-23.md) (plan) の段 Z で行う。

[design-workspace-2026-11-23.md](../done/design-workspace-2026-11-23.md) (段 D1〜D10 と Z の済んだ分) から、実機の確かめを分けた。事実は [design-workspace-2026-11-23.md](../../research/done/design-workspace-2026-11-23.md) (research)、記録は [design-workspace-2026-11-23.md](../../prs/design-workspace-2026-11-23.md) (prs)。

これまでの確かめは、試験 (cargo・vitest) と、API を模擬した headless Chrome の e2e だけ。本物のモデルのターンはまだ 1 度も通していない。

## 判断待ち (済み)

1. **dev と demo に入れてよいか。** → 2026-11-23 に利用者が OK。DB は消さず、変わった表だけを組み直した (記録は prs)。 スキーマが変わった (`ai_chat_sessions.kind`・`design_system`、表 `ai_chat_design_systems`) ので、既存の `metadata.db` は開けない (`db.rs` が断る)。入れるには dev と demo の `metadata.db` を消して作り直す。会話・写真の索引など、その DB のものは消える。

## 段

先書きで ✅ を付けない。

| 段 | 内容 | 状態 |
| --- | --- | --- |
| **R1** | dev に入れる (上の判断のあと)。`/design` が開き、チャットの頁にデザインの会話が出ないこと | ✅ 2026-11-23 dev・demo に `edd37af1`。demo で `/design` が 200・デザインシステム 4 つ・デザインの会話は `kind` の無い一覧にも `chat` の一覧にも出ない。dev はログインが要るので画面は見ていない (バイナリの版と起動だけ) |
| ~~**R2**~~ | 本物のモデルで: 新しいデザインの会話で LP を頼み、モデルが `tool_search` → `create_simulation` に届くか。決まり (日本語の字体・`:root` の変数・`data-design-id`・つまみの宣言・スクリプトなしで完成) を守るか。守らない所は決まりの文を直す | 行わない (統合の plan の Z へ) |
| ~~**R3**~~ | コメントを送り、モデルが `update_simulation` で指した要素だけを直すか。直接の編集・つまみで残した版のあと、次の直しがその版を元にするか (`canvas_note`) | 行わない (統合の plan の Z へ) |
| ~~**R4**~~ | デザインシステムを選んだ会話で、色と字がそれに従うか。`generate_image` の画像を `chat:<id>` で使うか | 行わない (統合の plan の Z へ) |
| ~~**R5**~~ | 印刷の画面から PDF に保存して、スライドが 1 枚 1 頁になるか (実のブラウザ) | 行わない (統合の plan の Z へ) |

## 分かっている足りない所

- フォルダに保存した HTML は `chat:<id>` の画像を持たない (会話の外では読めない)。端末への保存は画像を入れた写し。フォルダへの保存も写しにするかは R4 のあとで決める。
- `browser_preview_html` は通信を遮断しない (決まりは「外を読むページは開かない」と言うだけ)。安全の再点検 (LC-11) で見る。
