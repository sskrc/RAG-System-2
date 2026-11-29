# デザインの PPTX は文字を直せる (2026-11-30)

方針: `design-export-editable-pptx-2026-11-30.md` (plan、done)。
前の段: `chat-attachments-documents-office-2026-11-29.md`。前の段の PPTX は紙ごとの画像だった。

## 変えたこと

- デザインを PPTX に書き出すと、スライドごとに 2 つの層ができるようになった。下は文字を消した紙の画像で、その上に文字の枠を重ねる。
  枠の文字は PowerPoint や Collabora で直せる。書き出しの欄の形式は今までどおり 4 つで、PPTX が新しい形になった。
- 文字の抜き出しは `services::browser::scripts::LIFT_WORDS` が行う。`Tab::lift_words` がこれを呼ぶ。
  - ブロックの中の、行に流れる文字を 1 つの枠にする。分け目は display が inline か contents でない要素で、inline-block・flex の子・表のセルも枠になる。
  - 各枠に持たせるもの: 文書の中の位置、揃え、1 行か、行の送り、run の並び。
  - run ごとに持たせるもの: 大きさ、太さ、斜体、下線、取り消し線、色、不透明度 (祖先の opacity も掛ける)、字体の並び、字間、上付きと下付き。
  - `<br>` は `<a:br/>` にする。空白は CSS の white-space どおりに詰め、text-transform も当てる。
  - 色は canvas に 1 画素塗って読む。oklch() などの色もこれで読める。
- 抜いた文字は、そのページの中で隠す。
  - CSS Custom Highlight の `::highlight(rag-lifted)` で文字と線を透明にする。DOM は変えないので、`:first-child` などのセレクタも配置もそのまま。
  - highlight では影が消えなかった。そのため文字の親に `data-rag-lifted` を付け、`text-shadow` と `-webkit-text-stroke` を消す。
- 枠に描けない文字は抜かずに画像に残す。回転・縦書き・filter・mix-blend・background-clip: text・SVG・ruby・input などがこれにあたる。
  途中で切った文字 (text-overflow: ellipsis・line-clamp) も画像に残す。枠に入れると、切る前の全文が出てしまうため。
- 大きすぎる枠も、隠さずに画像に残す。上限は run 400・run 1 つに 20,000 字・全部で 3,000 枠と 200,000 字。上限はページの中で当てる (`LiftLimits`)。
  Rust の側で切ると、ページでは隠したのに枠には書かれない文字ができるため。
- 紙 (`data-design-page`) の無いページは、文書全体を 1 枚にする。範囲は `Tab::sheets` と同じ。
  初めは body の矩形を使っていたが、`html, body { height: 100% }` のページでは 1 画面より下の文字がどちらにも入らなくなるので、`sheets` と同じ測り方にした。
  箇条書きの印と疑似要素の文字も画像に残る。どの文字も、画像か枠のどちらか 1 か所だけに入る。
- `export.rs` の `slide` は、画像の上に `text_box` を重ねる。
  - 位置・大きさ・字の大きさ (`px × 0.75`)・行の送り (`spcPts`)・字間には、画像と同じ比率を掛ける。
  - 1 行のブロックは `wrap="none"`、2 行以上は `wrap="square"` にする。どちらも `spAutoFit` (直すと枠が伸びる) で、内側の余白は 0。
  - 上付きは `baseline="30000"`、下付きは `-25000`。大きさは行の大きさで書く。PowerPoint が自分で小さくするので、そのぶん先に縮めない。
- 字体 (`typeface`) は CSS の並びから選ぶ。
  - Windows か Office にある字体が並びにあれば、それを使う (例: `"Hiragino Sans", "Noto Sans JP", "Yu Gothic UI"` は Yu Gothic UI)。
  - 無ければ、並びの種類で決める。ゴシックは Yu Gothic、明朝は Yu Mincho、等幅は Consolas。
- 画像の代替テキストに紙の文字を入れるのはやめた。文字は枠に入っている。`Sheet.words` も消した。
- 書き出しの欄の PPTX の説明を書き換えた。新しい説明は「文字は直せる文字の枠で入り、図・写真・背景は画像で入ります」。
- デザインの指示に一文を足した。PowerPoint では SVG の中の文字と回転した文字は絵のまま入るので、見出しと本文は HTML の文字で書く、という内容。

## 確かめたこと

- 単体の試験を足した: `a_box_is_placed_and_sized_by_the_sheets_fit`・`a_runs_font_is_one_powerpoint_has`。
  前からある `a_pptx_has_a_slide_for_each_picture_and_its_words` は、文字が枠に入ることを見るように書き換えた。
- 実際の Chromium の試験 `a_designs_words_are_lifted_and_its_picture_is_without_them` を足した。`RAG_TEST_CHROMIUM` を渡したときに走る。
  - 抜いた後の画像に、暗い文字と影の画素が 1 つも無い。
  - 回転した文字は画像に残り、枠にはならない。
  - 段落は 300 px の幅で 2 行以上になり、行の送りは 30 px、run の太さは分かれている。
  - 紙の無いページ (`html, body { height: 100% }`) では、範囲が `sheets()` と同じになる。1 画面より下の文字も枠になり、ellipsis で切った文字は枠にならない。
- 手元の見本で確かめた: 1280 と 1920 の紙、箇条書き、バッジ、カードの中央揃え、半透明、上付き・下付き、取り消し線。
  LibreOffice で PPTX を描き直すと、元の画面とほぼ同じになった。ずれは縦に数 px。
- dev で確かめた。
  - Qwen に 2 枚のスライドを作らせ、画面の書き出しの欄から PPTX と PNG を保存した。
  - python-pptx で読むと、各スライドに画像 1 つと文字の枠 (4 つと 5 つ) があった。
  - LibreOffice で描いた PPTX と PNG を並べると、ほぼ同じだった。
- その PPTX を dev のファイルに置き、Collabora で開いた。
  - 見出しの枠をダブルクリックして「（改訂版）」を足すと、字体は Yu Gothic UI・42 pt・太字だった。
  - 保存すると、WOPI で戻ったファイルのスライドに「来期の計画（改訂版）」が入っていた。画像もそのまま残っていた。
- fs 1632・rag-core 330 の試験が通り、clippy も通った。画面の locale と Design の試験も通った。

## 確かめていないこと・限り

- 本物の PowerPoint では開いていない。LibreOffice と Collabora と python-pptx で確かめた。
- 開く端末に、サーバーの Chromium と同じ字体があるとは限らない。字体が違うと、折り返しや幅が少しずれることがある。
  その場合も枠は `spAutoFit` なので、文字は切れずに枠が伸びる。
- 文字の影・縁取り・グラデーションの文字は、枠では再現しない。影と縁取りは消え、グラデーションの文字は画像に残る。
- 箇条書きの印は画像に残る。文字を消しても印は残る。
- 図・写真・背景・枠線は 1 枚の画像なので、個別には動かせない。
