# チャットのモデルの選択に、応答の無い行を出さない (2026-10-27)

方針 [ai-feature-availability-2026-10-27.md](../plan/open/ai-feature-availability-2026-10-27.md) の C4。事実は調査 [ai-feature-availability-2026-10-27.md](../research/open/ai-feature-availability-2026-10-27.md) の 5。

## 決めたこと

- ユーザーの指示 (2026-10-27): AI チャットのモデルの選択にも、応答の無いものは出さない。
- 前は ai-liveness-polling-2026-10-16.md で「印を付けて選べるまま」としていた (巡回の結果が最大 15 秒古いため)。ほかの機能と同じく「届かないものは出さない」に揃えて改めた。
  - 戻った行は、次の巡回 (15 秒) とチャットの読み直し (30 秒) で出る。
  - まだ聞いていない行は出す。

## 変えたこと

- `ai_chat::provider::chat_model_rows`: 死活の巡回で落ちていた行 (`Down`・`Disabled`) を返さない。`reachable` は、答えた行が `true`、まだ聞いていない行が `null` になる。
- 画面
  - `ChatModelMenu` から「応答なし」の印と文字を消した。訳語 `chat.modelUnreachable` と、その CSS 3 つも消した。
  - `useChatAgentSettings.current()` は、メニューに見えている行の ID を送る。前に選んでいた行が一覧から消えたときは、既定の行か先頭で答える。選んだ行は覚えたままなので、その行が戻ればまたそれで答える。
- `ai_chat::subagent::delegable_rows` は、SR-45 の制限に加えて、落ちていた行を外す。そのため次の 4 つが同じ判断になる。
  - `task` の `model_id` の一覧
  - 委任のスイッチ
  - 自動の選択 (`pick_subagent_row`)
  - 画像の説明の候補 (`resolve_image_model`)
- 落ちている行を名指しした `task` は「サーバーが応答していません」で断る。前は、外部の API の行と同じ文言になっていた。

## 変えなかったこと

- サーバーは、要求に書かれた行が落ちていても、その行で答えようとする (`TurnModels::resolve`)。画面はメニューに見えている行を送るので、この道は、画面より古いクライアント (モバイルなど) だけが通る。

## 確かめたこと

- `status_info::a_model_row_found_down_is_not_offered`: 落ちた行は一覧から消え、戻れば出る。
- `subagent::a_row_found_down_is_not_delegated_to`: 落ちた行は委任先の一覧にも自動の選択にも入らず、名指しすれば理由つきで断る。戻れば選べる。
- `chatModelMenu.test.tsx`: 渡された行を印なしで出し、どれも選べる。
- `useChatAgentSettings.test.tsx`: 選んだ行が一覧から消えると、メニューに見えている行の ID を送る。戻れば、また選んだ行で送る。
- `cargo test -p fs --lib` は、変換用のサンドボックスを使う 2 件を除いて通る。`vitest` の AIChat も通る。theme の 1 件は、前からある `PersonDetailView.tsx` の規約違反。
