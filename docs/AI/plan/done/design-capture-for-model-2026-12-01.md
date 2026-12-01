# デザインの道具が、作った絵を自分でモデルに見せる (2026-12-01)

調査は `design-capture-for-model-2026-12-01.md` (research)。

## 決めたこと

1. **`design_create`・`design_update` の結果に、デザイン領域が描くとおりの絵を付ける。** モデルはブラウザの道具を呼ばずに、
   出した直後の結果で見た目を確かめる。決まりの「browser_preview_html で開いて確かめる」の 1 行は、「結果の絵で確かめる」に替える。
2. **描くのは利用者が見ている写し。** 写しは画面の `staticDesignDocument` (DOMPurify) が作る。サーバーに同じものを書き直すと 2 つがずれるので、
   画面の新しいページ `/design-view` に写しを作らせ、それを書き出しと同じ `Tab::draw_static` で描いて撮る。`chat:<id>` の画像は、
   デザイン領域と同じく `data:` にしてから写しを作る (`designImages.ts` と同じ正規表現・同じ上限)。
3. **確認のカードを出さない。** 次の 3 つが成り立つので、デザイン領域が描くのと同じだけのことしか起きない。
   - 会話のページを使わない。自分のページ (`design-view`) で、`page_turn` で 1 人 1 枚ずつ描く。利用者が見ているブラウザの欄は変わらない。
   - ページのすべての要求はサーバーが答えるか断る (`Tab::serve`、画面のファイルは `is_screen_file` で絞る)。写しを描く段は外との通信を止める (`draw_static`)。
   - モデルのスクリプトは動かない (写しから消えている)。
4. **撮れなくても道具は成功する。** ページは撮る前に会話に置き終わっている。ブラウザが無効・時間切れ・失敗のときは、撮れなかったことと理由を言葉で返す。
5. **絵の枚数と大きさ。** 1 回の結果に 3 枚まで、長辺 1024 px まで (絵 1 枚は窓の千〜二千トークンで、dev の 16k の窓に収める)。
   紙 (`[data-design-page]`) があれば紙ごとに先頭から、無ければページ全体を上から 1280 ずつに切る。どこまで見せたか
   (紙の何枚中何枚、ページの高さの何 px まで) を言葉で言う。古い絵は、文脈があふれると古い順に外れる (今の間引きのまま)。
   組む幅はデザイン領域と同じ: `@page { size }` だけのページは紙の幅 (`pageSizeOf`、画面が答える) で組み、紙の高さずつ切る。ほかは 1280。
9. **描くのはターンの利用者のブラウザ。** ハーネスの `uid` はエンジンが持ち主ごとに付ける番号で、fs の利用者ではない (`turns/users.rs`)。
   口は fs がターンごとに、ターンの end user (`Caller::of_user` が fs の uid を文字で入れる) に結んで作る (`Turns::designs_for`)。
6. **画像を読まない行は、今の `run_code` と同じ。** ハーネスが絵を外して「渡していません」と書く。言葉にする呼び出し (`router_vision::describe`) は、
   デザインを 1 回直すたびにもう 1 回モデルを呼ぶことになるので足さない。
7. **シミュレーションは今のまま。** スクリプトを抜くと動かないので、撮らない。`browser_preview_html` はシミュレーションのためのものとして残し、
   案内からデザインの道具の名を外す。
8. **デザインの結果の言葉を自分のものにする。** 「シミュレーション … 動かすを押すと動きます」でなく、デザイン領域に出したこと・id・絵のことを言う。

## 段

1 件済んで検証が通るごとに ✅ を付ける (先書きしない)。

| # | 中身 | 状態 |
| --- | --- | --- |
| D1 | ハーネス: 口 `DesignViews` (`loop_context.rs`、`ChatContext::designs`)。無い所は `NoDesignViews` (撮れないと言う)。テストの偽物 | ✅ |
| D2 | ハーネス: デザインの保存の道 (`save_design_page`)。`chat:<id>` の画像を `data:` に入れて口に渡し、返った絵を `images.copy_bytes` の写しにして `llm_images` へ。撮れなかったら言葉だけ。`dispatch.rs` から uid を渡す | ✅ |
| D3 | fs: `ai_chat/design/view.rs` の `draw_design` (組む幅は画面が答える紙の幅)。ターンの end user に結んだ口 (`Turns::designs_for`)。`design-view` のページで `/design-view` を `Tab::serve` で開き、写しを読んで `draw_static`・`sheets`・`shot_of_area`。`view_page` の画面のファイルの答え方を共有する。エンジン (`Turns`) に `FsDesigns` を持たせ、`run.rs` で `ChatContext` へ | ✅ |
| D4 | 画面: `pages/DesignView.tsx` と `App.tsx` の `/design-view`。HTML を読んで `staticDesignDocument` にかけ、写しをページに置いて「できた」と印を付ける | ✅ |
| D5 | 言葉: `MAKING` の自己点検の行、`browser_preview_html` の案内と説明、`design_create`・`design_update` の説明、`docs/AI_Chat.md`。`within_limits` と `chat_turn_tests` の決まりの試験 | ✅ |
| D6 | 試験: ハーネスの単体 (絵が `llm_images` に入る・撮れなくても成功・画像の差し込み)、fs の実物の Chromium とサイトでの描画 (`RAG_TEST_CHROMIUM`・`RAG_TEST_APP_SITE`)、clippy・vitest・tsc | ✅ |
| D7 | dev のチャットで Qwen と通す (デザインを作らせ、ブラウザの道具を呼ばずに直すか)。利用者のログインが要るので user-actions へ | user-actions の U23 へ移した |
