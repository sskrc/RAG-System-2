# デザインの道具が、作った絵を自分でモデルに見せる (2026-12-01)

方針は `design-capture-for-model-2026-12-01.md` (plan)、調査は同じ名前の research。

利用者の報告: デザインの道具にキャプチャしてモデルに送る処理がなく、モデルがブラウザの道具 (`browser_preview_html`) で撮る迂回をしていた。
原因は 2 つ。`design_create`・`design_update` の結果が言葉だけだったことと、デザインの決まりが「browser_preview_html で開いて確かめる」と指示していたこと。

## 変えたこと

### ハーネス

- `loop_context.rs`: 口 `DesignViews` (`draw(html) -> DesignShots`) と `DesignShots` (PNG の絵と、何を見せたかの言葉)。
  口はターンの利用者に結んでアプリが作る (ハーネスの `uid` は持ち主ごとのエンジンの番号で、アプリの利用者ではない)。
  `ChatContext::designs`。ブラウザの無い所の `NoDesignViews` (撮れないと言う)。
- `design_view.rs` (新規): ページが `chat:<id>` で使う会話の画像を `data:` に入れる (`designImages.ts` と同じ正規表現・24 件・1 件 8 MiB、
  合わせて 12 MiB まで)。口に描かせ、絵を `images.copy_bytes` の写しにして `llm_images` へ。撮れなかったときは理由の言葉だけ。
- `simulation.rs`: `PageKind` (シミュレーション・デザイン)。`create_design_impl`・`update_design_impl`。デザインの結果の言葉を
  「デザイン「…」をデザイン領域に出しました」と絵の説明にした (前はシミュレーションの「動かすを押すと動きます」だった)。
  シミュレーションは撮らない。`design_create`・`design_update` の説明に「結果に絵が付く」を足した。
- `dispatch.rs`: `Tool::CreateDesign`・`Tool::UpdateDesign` を新しい関数へ (uid を渡す)。

### fs

- `ai_chat/design/view.rs` (新規): `draw_design`。利用者のサーバーのブラウザの、会話のものでないページ `design-view` を `page_turn` で
  1 人 1 枚ずつ使う。
  1. 画面の `/design-view` を `Tab::serve` で開く。答えるのは画面のファイル (`is_screen_file` で絞り、アプリのサイトから) と
     デザインの本文 (`/design-view/page`、text/plain) だけで、ほかは断る。
  2. 画面が作った写し (`window.designViewCopy`) を読み、書き出しと同じ `Tab::draw_static` (外との通信を止める) で描く。
     組む幅はデザイン領域と同じで、`@page { size }` だけのページは紙の幅 (画面の `pageSizeOf` が答える)、ほかは 1280。
  3. `Tab::sheets` の紙があれば初めの 3 枚、無ければページを上から 1280 (紙のページは紙の高さ) ずつ 3 枚まで撮る。長辺は 1024 px まで
     (絵 1 枚は窓の千〜二千トークン。dev の 16k の窓に収める)。
- `view_page.rs`: 画面のファイルをサイトから取る部分を `screen_file` に出して共有した。`is_screen_file`・`not_found` を `pub(super)` に。
- `turns/engine.rs`: `FsDesigns` (AppContext を持つ) と、利用者に結んだ `UserDesigns`。`Turns::new` に `designs` を足し、
  `run.rs` でターンの end user (`Caller::of_user` が fs の uid を文字で入れる) から `Turns::designs_for` で口を作って `ChatContext` へ。
- 決まり (`design/mod.rs` の `MAKING`): 自己点検の行を「結果の絵で確かめ、ブラウザの道具は使わない」に替えた。
- `browser_preview_html` の案内と説明: シミュレーションのためのものとし、デザインには使わないと書いた。

### 画面

- `pages/DesignView.tsx` (新規) と `App.tsx` の `/design-view`: 本文を読み、`staticDesignDocument` (デザイン領域と同じ DOMPurify の写し) にかけ、
  `window.designViewCopy` に置き、デザイン領域が組む紙 (`pageSizeOf`) を `window.designViewPaper` に置いて `data-design-copy="ready"` を付ける。
  失敗は `failed` と理由。

### 文書

- `docs/AI_Chat.md` のデザインの節、`docs/chat-harness.md` のデザインの節。

## 確認のカードを出さない理由

`browser_preview_html` は会話が何かを読んだ後はカードを出す (HTML はモデルのもので、読んだ物を含みうる)。こちらは出さない。
会話のページを使わず (利用者が見ている欄は変わらない)、ページの要求はすべてサーバーが答えるか断り、写しを描く段は外との通信を止め、
モデルのスクリプトは写しから消えている。デザイン領域が利用者のブラウザで描くのと同じことしか起きない。

## 確かめたこと

- ハーネス: `a_design_is_shown_to_the_model_as_the_design_area_draws_it` (絵が `llm_images` に入る・会話の画像が `data:` で入り、
  無い id はそのまま・新しい版も撮る・シミュレーションは撮らない)、`a_design_that_could_not_be_drawn_is_made_all_the_same`、
  `design_view` の 2 件。`simulation` の既存の試験も通った。
- fs: `the_page_is_given_the_design_and_the_screens_files_alone` (答え方)、`a_tall_page_is_shown_from_its_top_in_pieces`、
  `a_design_is_drawn_for_the_backends_user` (ターンの end user から fs の uid を取る)。
- 実物: ホストの `chrome-headless-shell` と dev の画面 (Vite、この作業ツリー) で `a_design_is_drawn_as_the_design_area_draws_it`
  (`RAG_TEST_CHROMIUM`・`RAG_TEST_APP_SITE=http://100.89.33.65:28080`)。紙 5 枚のうち 3 枚が 600×400 で撮れ、ページのスクリプトが
  紙を青にする前の赤のまま (スクリプトは動かない)。高さ 3000 のページは 1024×1024 から 3 枚に分かれた。`@page { size: A4 }` だけの
  ページは紙の幅 794 で組まれ、紙の高さずつ 2 枚になった。絵は目でも確かめた。
- fs の `ai_chat::design`・`view_page`・`chat_turn_tests`・`turns`・`fs_host` (114 件)、clippy (fs・ai-harness、0 件)、画面の tsc・eslint・vitest (455 ファイル・3938 件)。

## 試していないこと・前と変わること

- モデルへの要求に絵が載ることは、`llm_images` が要求に載る道 (`run_code` と同じ、`prompt.rs`) に任せ、この道具の通しの試験は書いていない。
- 画像を読まない行は絵を外され「渡していません」と言われる。前の `browser_preview_html` は、画像を読めるモデルの説明の言葉を返していた。
  その行は、デザインの見た目を言葉でも受け取らなくなった (決まりの 6)。
- 窓があふれると、この結果の絵も古い順に外れ、外したと書かれる (`fit_turn_to_window`)。

## 残り

- dev のチャットで Qwen と通す (利用者のログインが要る): `user-actions-2026-11-24.md` の U23 へ移した。
