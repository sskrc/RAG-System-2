# デザインの道具は、作った絵をモデルに見せない (2026-12-01)

利用者の報告: 「デザインツールにキャプチャして画像をモデルに送る処理がなく、モデルがブラウザツールを呼び出してキャプチャを行うという迂回策を行っている」。

方針は `design-capture-for-model-2026-12-01.md` (plan)。

## 何が起きているか

### `design_create`・`design_update` の結果は言葉だけ

- 2 つの道具はハーネスの `Bookkeeping` の道具で、実体は `create_simulation_impl`・`update_simulation_impl` (`chat/harness/src/simulation.rs`)。
  `dispatch.rs` の `Tool::CreateDesign`・`Tool::UpdateDesign` はシミュレーションの関数をそのまま呼ぶ。
- `save_simulation_page` は HTML を会話のファイルに置き、`ToolPayload::Simulation` を付けて返す。モデルに返る言葉は
  「シミュレーション「…」を会話に出しました … 利用者が「動かす」を押すと動きます」で、デザインのときもこの文になる。
  `llm_images` (モデルに直接渡す画像) は空。
- だからモデルは、自分が作ったデザインがどう見えるかを道具の結果から知る道が無い。

### 決まりがブラウザの道具を使えと言っている

- デザインの決まり (`ai_chat/design/mod.rs` の `MAKING`、`design_create` の案内の下に入る) の 1 行:
  「出したあと、browser_preview_html が使えるときは、それで開いてスクリーンショットを見て、重なり・はみ出し・切れ・読みにくい色を直してから答えます」。
  モデルが `browser_preview_html` を呼ぶのは、この決まりに従っているから。
- `browser_preview_html` の案内 (`browser_host.rs` の `guide` と道具の説明) も「design_create・design_update … で作成した HTML を開く」と言う。
  経緯: `design-workspace-2026-11-23.md` (prs) で自己点検としてこの 1 行を足した。

### ブラウザの道具で撮る絵は、利用者が見ている絵と違う

デザイン領域 (`DesignCanvas.tsx`) が描くのは、`useDesignPictures` で `chat:<id>` の画像を `data:` に入れ、
`staticDesignDocument` (`designSanitize.ts`) で DOMPurify にかけた写しで、スクリプトは動かない (枠に `allow-scripts` が無い)。

`browser_preview_html` は `Tab::preview` で HTML をそのまま開く (`services/browser/tab.rs`)。

| | デザイン領域 | `browser_preview_html` |
| --- | --- | --- |
| スクリプト | 動かない | 動く (外との通信だけ止める) |
| `chat:<id>` の画像 | 中身が入る | 入らない (外への要求として失敗し、絵が欠ける) |
| `<meta>`・`<link>`・`<noscript>`・`<iframe>` | 消す | 残る |

スクリプトでスライドを 1 枚だけ見せるページは、ブラウザでは 1 枚、デザイン領域では全部が縦に並ぶ。モデルは利用者が見ていない絵を直すことになる。

### 迂回の代償

- **ブラウザの欄を奪う**: `browser_preview_html` は会話のブラウザのページ (利用者が見ているページ) を置き換える (`Tab::preview`)。開いていたページは消える。
- **確認のカード**: 会話がファイルなどを読んだ後は `HostApproval::AfterRead` で利用者の確認が要る。デザインを 1 回直すたびにカードが出る。
- **管理者のスイッチと方針**: `ai_chat_browser` が無効か、方針でブラウザの道具が止まっている所では使えず、モデルは絵を見られない。
- **呼び出しが 1 回増える**: 道具の往復が 1 回、文脈に結果が 1 つ増える。

## 使える部品 (ここにある)

- **書き出しの描き方** (`ai_chat/design/export.rs`): 利用者のサーバーのブラウザの、会話のものでないページ (`design-export`) で、
  デザイン領域が出す写しを `Tab::draw_static` (外との通信は止める) で描き、`Tab::sheets` で紙 (`[data-design-page]`、無ければページ全体) を取り、
  `shot_of_area` で撮る。ただし写しは画面 (利用者のブラウザの DOMPurify) が作って送ってくる。サーバーには DOMPurify が無い。
- **画面のページを答えるページ** (`ai_chat/view_page.rs`、`view_file` の道): `Tab::serve` で、ページのすべての要求をサーバーが答える
  (画面のファイルはアプリのサイト `FS_APP_INTERNAL_URL` から、`is_screen_file` で絞る。ほかは断る)。画面の `/file-view` を開き、
  エクスプローラのビューアで描く。
- **ハーネスの絵の渡し方**: `ToolResult::llm_images` (base64、送らない)。`run_code` は `state.images.copy_bytes` (`ImageCopies`) で
  変換器の写しにしてから入れる。画像を読まない行には `agent_step.rs` が絵を外して「渡していません」と書く (`withheld_pictures_note`)。
  古い絵は文脈があふれると古い順に外れる (`agent_step.rs` の画像の間引き)。
- **ハーネスとアプリの境目**: ハーネスの道具がアプリに頼むことは `ChatContext` の口 (`ImageCopies`・`ChatFiles` など) を通す。
  ターンの間のファイルはエンジンの置き場 (`TurnFiles`) にあり、ハーネスは `chat_files.find_in` で `chat:<id>` を引ける。
  エンジンは `Engine::open(app)` で作られ、`AppContext` (ブラウザ・設定) を持てる。
