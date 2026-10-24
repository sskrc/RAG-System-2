# 思考の選択をモデルのメニューにまとめた (2026-10-24)

前の段は [chat-thinking-depth-choice-2026-10-24.md](chat-thinking-depth-choice-2026-10-24.md) (T6)。方針は [chat-features-2026-10-22.md](../plan/done/chat-features-2026-10-22.md) の T。

ユーザーの指示 (10-24): Claude Code のモデルのメニュー (モデルの一覧の下に「エフォート」の行があり、横に段が開く) の画像を示して、「AIChat の Thinking の設定を画像のように。Thinking 無しをまとめる。無し → low → mid → high」。

それまでは入力欄の下の列に、思考の ON/OFF のチップと深さの選択 (`SelectMenu`) が別々に並んでいた。

## 何を変えたか

| 層 | 変更 | 場所 |
| --- | --- | --- |
| 状態 | `ChatModelRow.thinking_level`。行の既定の深さで、利用者が選べる深さがあるときだけ返す (まだ選んでいないときにメニューでその段にチェックを付けるため) | `src/ai_chat/provider.rs`・`types/api.generated.ts` |
| 段の一覧 | ON/OFF と深さを 1 つの段 `ThinkingEffort` (`off`・`on`・`low`・`medium`・`high`) にした。`off` は `toggle` の行だけ、そのあと許可された深さ、深さが 1 つも無い行だけ `on`。選んだ段から ON/OFF と深さの 2 つの保存値 (`aiChat.thinking`・`aiChat.thinkingLevel`) を書く。まだ選んでいないときは深さを送らず (行の既定)、行の既定が段にあればそこにチェック、無ければどこにも付けない。「無し」にしても深さは残す | `chatTypes.ts` (`ThinkingEffort`・`ThinkingChoice`)・`useChatAgentSettings.ts` |
| メニュー | モデルの一覧の下に区切りと「思考 ／ 今の段 ＞」の行。マウスは乗せると、タッチと Enter はクリックで横に段が開く。説明の一文、段、選んだ段のチェック。入力欄の中で左に 228px が無いとき (狭い画面・プレビューの横のチャット) は上に積む。モデルのチップに段を出す (「有り」とまだ選んでいないときは出さない、無しは「思考なし」)。listbox を menu・menuitemradio にした。キーは ↑↓ Home End で移動、思考の行で ← か → で開き、段の中の → と Escape で戻る | `ChatModelMenu.tsx`・`index.css` (`.chat-model-popover` など) |
| 入力欄 | 思考のチップと深さの選択を消した | `ChatComposer.tsx`・`ComposerThinkingToggle.tsx` (削除) |
| 文言 | `chat.thinking.efforts` (無し・有り・低・中・高)・`hint`・`offChip`。使わなくなった `onHint` などは消した | `locales/{ja,en}/translation.json` |

## 決めたこと

- **ON/OFF と深さは画面では 1 つ、保存とサーバーへの要求は今までどおり 2 つ。** サーバーの規則 (`pick_level`・`Off`) を変えずに済み、行ごとに `off` が無い行・深さの無い行が自然に縮む。
- **「既定」は出さない。** 最初は「既定」の印と、行の既定が深さの一覧に無いときの「既定」の段を置いたが、ユーザーの指示 (10-24「既定もいらない」) で消した。段は「無し → 低 → 中 → 高」だけ。行の既定の段を選ぶと、ほかの深さと同じくその深さを保存する (管理者が既定を変えても、選んだ深さのまま)。
- **段が 1 つしかない行 (`always` で深さを選べない・思考しない) は「思考」の行を出さない。**
- **段の位置は開くときに測る。** 左に余白があれば横、無ければ上。上に積んだときはマウスが他の行を通るので、乗せただけでは閉じない。

## 試験

- `useChatAgentSettings.test.tsx`: 段の一覧 (`toggle`・`always`・深さ無し)・まだ選んでいないときのチェック (既定が段にある/無い)・保存値・無しで深さが残る・壊れた保存値。
- `chatModelMenu.test.tsx`: 思考の行から段 (無し・低・中・高) が開き、チェックが 1 つ、選ぶと閉じる・チップの段・段の無い行に思考の行が無い。
- e2e `thinking-depth-is-sent`: メニューから「高」を選ぶと、段の並び (無し・低・中・高)、チップの「高」、要求の `thinking_level: high` と `thinking: true`。`model-menu-escape-in-preview` も通る。幅 390px で段が上に積まれるのを画面で見た。
- フロントの vitest 全件・tsc・eslint、バックエンドの `ai_chat::`・`model_answers` の試験。

## 確かめていないこと

- dev の実物のモデルの行での見た目 (T5 と一緒に見る)。
