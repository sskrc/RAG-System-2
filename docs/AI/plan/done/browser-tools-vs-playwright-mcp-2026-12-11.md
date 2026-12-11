# チャットのブラウザの道具を Playwright MCP に並ぶ所まで直す (2026-12-11)

Issue #38「Playwright MCPと今のブラウザツールを比較する。改善点をかんがえ改善する。」の方針。
比べた事実は browser-tools-vs-playwright-mcp-2026-12-11.md (research)。以下の §・行番号はそちらと HEAD `f49a442a` のもの。
`browser_host.rs` は別の作業 (#34/#36) が同時に直している。`browser_preview_html` と、その案内の行 (`guide` の PreviewHtml) は、この方針では触らない。

段の順は「モデルが頼まれた操作をやり遂げる率」への効きの大きい順。S1〜S3 はひと続き (S3 は S1・S2 の上に立つ)。S6 は独立で、いつ入れてもよい。

## 変えない方針 (決めてあるもの)

| # | 方針 | 出どころ |
| --- | --- | --- |
| F1 | confirm・prompt は自動で断り、alert・beforeunload は受ける (`browser_handle_dialog` は作らない) | `tab.rs` L482-L489・chat-harness.md |
| F2 | 操作の道具はカードで、「常に許可」は道具とページのホストごと。実行の時にホストを見直す | browser-tools-more-2026-11-29.md L6 |
| F3 | `browser_evaluate` と `browser_handoff` は持ち主のクリックだけ (`owner_only`) | 同 L1・L7 |
| F4 | ログイン・CAPTCHA・支払いは `browser_handoff` で利用者に頼む | 同 L1 |
| F5 | 会話ごとに 1 ページ。新しいウィンドウは閉じて、そのアドレスを会話のページで開く (`browser_tabs` は作らない) | 同 (表の 12「行わない」)・`mod.rs` L576-L590 |
| F6 | コンソールと通信は、最初に `browser_console`・`browser_network` を呼んだ時から記録する (普段のページで Runtime・Log・Network の通知を有効にしない)。通信のヘッダと本文は持たない | 同 L7 |
| F7 | ページは見ている画面の大きさで組む (`browser_resize` は作らない) | chat-harness.md「ライブの画面」 |
| F8 | 中身を返す道具は `reads: true`、返さない hover・wait・scroll は `reads: false` (読みを確かめる行で毎回カードになるのを避ける) | browser-tools-more-2026-11-29.md L13・browser-server-chromium-remaining-2026-11-29.md R6 |
| F9 | 最初から渡す道具の説明の行は規則に入り、規則は 32 行まで。新しい道具は増やさず、できるものは今の道具の引数にする。新しく作る道具は後で読む (規則の行を使わない) | research §2.9 |

## 決めること (利用者の判断)

| # | 問い | 推す答え | 状態 |
| --- | --- | --- | --- |
| D1 | S9 (ファイルを送る) を行うか。行うなら、そのカードを (a) 持ち主のクリックだけ (`owner_only`、「常に許可」なし、無人の予定では動かない) にするか、(b) クリックと同じ「サイトごとに常に許可」にするか | 行う・(a)。会話のファイル (利用者のファイルの写し) を外のサイトへ送る操作で、`browser_evaluate` と同じく持ち出しの口になるため | 行う・(a) (coordinator、2026-12-11) |

## 決めたこと (この方針の判断)

| # | 決め |
| --- | --- |
| K1 | **番号 (ref) はタブの一生で使い回さない**。タブが次の番号 (`next_ref`) を持ち、snapshot の台本は番号の無い要素にだけ新しい番号を振る。役割か名前が変わった要素は新しい番号にする (Playwright の `_ariaRef` と同じ考え、research §2.1)。番号が二度出ないので、古い番号が別の要素を押すことは起きず、「その番号はもう無い」と失敗する。ただしこれは**1 つの番号が 1 つの要素にだけ、タブが振った所にだけある**ときに限る: 番号は DOM の属性 `data-rag-ref` なので、`cloneNode(true)` (カルーセルの輪・ドラッグの影) は属性ごと写し、ページが自分で属性を書くこともできる (今は snapshot のたびに全部消すので消える、`scripts.rs` L112)。そこで snapshot のたびに、2 つ以上の要素にある番号と、タブが振っていない番号 (`next_ref` 以上) を外して振り直す (Playwright は番号を DOM でなく要素の JS の値 `_ariaRef` に持つので写しに付かない、research §2.1)。LOCATE も、番号が 2 つ以上に当たったら押さずに失敗する |
| K2 | **snapshot はページの中の台本で木にする** (CDP の `Accessibility` は使わない)。比べた 3 点: ① 同じオリジンの枠・開いた shadow root を読み、`data-rag-ref` で LOCATE が要素を引ける形を保てる (台本 ○ / CDP の木 は LOCATE を DOM の別の道に作り直す) ② `cursor:pointer` と `pointer-events` を見られる (台本 ○ / CDP の木 ×: 要素ごとに CSS を聞くことになる) ③ 普段のページで新しい CDP の通知を有効にしない (台本 ○: 今と同じ `Runtime.evaluate` / CDP の木: ページから気付かれるかは未確認)。役割と名前の計算の正しさは、試験の中でだけ CDP の `Accessibility.getPartialAXTree` と突き合わせて確かめる (S2 の試験) |
| K3 | **操作の後の差分は Rust の純粋な関数で取る** (台本は木を JSON で返すだけ)。同一性は番号 (K1)。差分は木の形で、`+`/`-` の行と、変わっていない先祖の行を付ける (Playwright の `snapshotDiff.ts` と同じ形。モデルが見たことのある形に寄せる) |
| K4 | **大きさの上限** (dev の Qwen の行は文脈 16k): 操作の後の差分は 3,000 字まで。別の文書へ移った後 (navigate・history・handoff・クリックでの移動) は新しいページの木の頭を 4,000 字まで。超えたら「大きく変わった (要素 N→M 件)。browser_snapshot で読んでください」の 1 行。明示の `browser_snapshot` は今の 20,000 字のまま |
| K5 | **操作の後の状態を付けるのは `reads: true` の道具だけ** (navigate・click・type・press・select・drag・history・handoff)。hover・wait・scroll には付けない (F8)。Playwright は hover と wait にも付けるが、こちらでは付けるとそれらが「読んだ」になり、読みを確かめる行で毎回カードになる |
| K6 | **操作の前に待つ**: 要素が見える・止まっている (2 回続けて同じ矩形)・覆われていない・有効になるまで、5,000ms (Playwright の既定 `timeouts.action`) まで 100ms ごとに LOCATE をやり直す。番号の要素が無いときは待たない (K1 で、番号の要素が戻ることは無い)。セレクタが 2 つ以上に当たったら押さずに「N 件に当たった。ref_id で指してください」 |
| K7 | **操作の後の落ち着き**は、ページの中で DOM の変化が 300ms 止まるまで (最大 3 秒) 待つ台本 (`MutationObserver`、`Runtime.evaluate` の Promise を待つ) で見る。通信の通知は有効にしない (F6)。ナビゲーションの待ち (`settle_after`) はそのまま |
| K8 | **カードの要素の説明はサーバーが見た要素から作る** (モデルの書いた説明は使わない。カードは「ページの文に言わされたクリック」を止めるためのもの)。直前の木で覚えた番号 → 役割・名前を使い、カードに固定し、実行の時に LOCATE で今の役割・名前と照らす (ホストの見直し F2 と同じ形)。違えば押さずに失敗 |
| K9 | **新しい道具は 2 つだけ** (`browser_file_upload`・`browser_fill_form`)、どちらも後で読む。後で読む道具には、dev の既定の Gemma4-E4B は届かなかった (`tool_search` を呼ばない、browser-tools-more-2026-11-29.md S11)。だから S9・S10 と、S6 の「browser_file_upload で選べます」の知らせが効くのは、`tool_search` を呼ぶ行だけ。そのほか (探す・部分を読む・クリックの種類・1 文字ずつ・時間の待ち) は今の道具の引数にする (F9) |

## 段

### S1 番号を安定させる (K1)

- `scripts.rs` の `SNAPSHOT`: `renumber` で全部の `data-rag-ref` を消す所 (L79・L111-L121) をやめる。引数に `firstRef` を受け、`data-rag-ref` の無い要素 (と、役割か名前が前と変わった要素) に `firstRef` から振り、使った次の番号 `nextRef` を返す。前の役割と名前は要素の `data-rag-sig` に置く (`data-rag-ref` と同じくページから見える。research の注記どおり、ページはこれらに嘘をつける)。
- `tab.rs`: `Tab` に `next_ref: AtomicU64` (1 から、タブの一生で戻さない)。`snapshot_from` が渡して受け取る。続きを読む呼び出し (`element_offset` など) は文書の順で並べる (番号の順でなく)。
- 不変の条件: 1 つの番号は 1 つの要素にだけある。snapshot は始めに全文書の `data-rag-ref` を数え、2 つ以上の要素にある値と `firstRef` 以上の値 (タブが振っていない値) を外す (外した要素は新しい番号をもらう)。`find` は番号でも当たりを全部数え、2 つ以上なら押さない。
- `scripts.rs` の `find` の失敗の文 (L61) を「e5 は今のページにありません (ページが変わったか、要素が消えました)。browser_snapshot で番号を取り直してください」にする。
- `browser_host.rs` の `guide` の Snapshot の行から「続きを読む間は番号が変わりません」を「番号は同じ要素に付いたまま変わりません」に。
- 試験 (本物の Chromium、`services/browser/tests.rs`、`RAG_TEST_CHROMIUM=/home/riichi/claude-tmp/chs/chrome-headless-shell-linux64/chrome-headless-shell` を付けて走らせる。付けないと黙って飛ぶ): snapshot → 文字の変わらないボタンは 2 回目も同じ番号・文字を変えたボタンは新しい番号・足した要素は新しい番号・消えた要素の番号は `Refused`・別のページへ移った後に前のページの番号を渡すと `Refused` (同じ番号の別の要素を押さない)・番号の付いたボタンを `cloneNode(true)` で写したページで、次の snapshot が写しと元に別の番号を付け、古い番号では押さない・ページが自分で `data-rag-ref="999999"` を書いた要素は番号を外される。

### S2 snapshot を木にする (K2)

- `scripts.rs` の `SNAPSHOT` を、要素の一覧と本文の 2 段から、1 本の木 (JSON の節点: `role`・`name`・状態・`ref`・`cursor`・`url`・子、文字の節点) を返す形に作り直す。
  - 辿り方: 文書の順。開いた shadow root は合成の順で、同じオリジンの枠は `iframe` の節点の子に。別オリジンの枠は今と同じく名前だけ。
  - 外す: `display:none`・`visibility:hidden`・`aria-hidden="true"`・`inert` の下。
  - 役割: 明示の `role`、無ければ HTML の暗黙の役割の表 (今の `implicit` L95-L108 に、見出し `heading` と `level`・`list`/`listitem`・`table`/`row`/`cell`/`columnheader`・`img` (`alt`)・`dialog`・`navigation`/`main`/`banner`/`contentinfo`・`form`・`paragraph` などを足す)。役割の無い `div`/`span` は `generic`。
  - 名前: `aria-labelledby` → `aria-label` → 欄の `<label>` → `alt`/`title`/`placeholder` → 中身の文字 (button・link・heading・cell・option・menuitem・tab・treeitem など、中身から名前を取る役割だけ)。120 字。
  - 番号を付ける要素: 今の `wanted` (L109) の要素に加え、`menuitemcheckbox`・`menuitemradio`・`treeitem`・`gridcell`・`row`・`searchbox`・`spinbutton`・`listbox` の役割と、**計算した `cursor` が `pointer` で親が `pointer` でない要素**。どれも、大きさがあり `pointer-events` が `none` でないものだけ。`cursor:pointer` の要素には `[cursor=pointer]` を付ける。
  - 名前も番号も無い `generic` は畳み、子を親へ上げる。
- `browser_host.rs`: 木を Playwright の形に近い行にする (新しい `fn outline_lines`、今の `element_lines` L379-L412 を置き換える): `- button "保存" [ref=e7] [cursor=pointer]`・`- checkbox "同意する" [checked] [ref=e9]`・`- link "次へ" [ref=e3]:` の下に `- /url: …`・文字は `- text: …`。字下げは深さ。
  - 上限は全体で 20,000 字 (`MAX_PAGE_CHARS`)。続きは `text_offset`・`element_offset` の代わりに `offset` (行) 1 つで読む (互換は残さない)。`MAX_ELEMENTS` は無くす。
  - 先頭の `OUTSIDE` (サイトの文字は信頼しない) はそのまま。
- `browser_host.rs` の `definition` と `guide` の Snapshot の文を、木と `offset` の説明に (行の数は増やさない)。
- 試験:
  - 単体 (`browser_host.rs` の `mod tests`): 節点の JSON から行への変換 (状態・`cursor`・`/url`・字下げ・畳み・上限で切って続きの `offset` を言う)。
  - 本物の Chromium: `addEventListener('click')` だけの `div style="cursor:pointer"` に番号が付き、押せる・`aria-hidden` の下が出ない・`pointer-events:none` に番号が無い・見出しとリストの文字が木の中にある・同じオリジンの枠と shadow の中のボタンを押せる (今の試験 `frames_shadow_roots_states_and_reading_on` を木に合わせて直す)。
  - 本物の Chromium (正しさの突き合わせ): 見本のページ (label・aria-labelledby・alt・見出し・表) で、台本の役割と名前を `Accessibility.getPartialAXTree` の役割と名前と比べ、表に書いた要素で一致する。CDP の木は試験の中だけで使う。

### S3 操作の後に差分を返す (K3・K4・K5)

- 新しいファイル `apps/backend-rs/src/services/browser/outline.rs` (純粋): 木の型 `Outline`、行にする `render`、差分 `diff(before, after) -> Vec<String>` (同一性は番号、番号の無い節点は中身。並べ方は先頭と末尾の一致を除いて LCS。Playwright の `snapshotDiff.ts` の形)。S2 の `outline_lines` はこれを使う。
- `tab.rs`: `Tab` に `last_outline: Mutex<Option<(String /* 文書の URL */, Outline)>>`。`snapshot_from` (offset 0) と、下の「操作の後」で更新する。
- `browser_host.rs` の `on_server` (L622-L750): click・type・press・select・drag・history・handoff・navigate の後、落ち着いてから (S4) 木を取り、
  - 前の木が無い・文書が変わった → 「いまのページ (先頭):」と新しい木の頭を 4,000 字まで。
  - 同じ文書で変化なし → 「ページの見た目の変化はありません。」
  - 差分が 3,000 字まで → 「ページの変化:」と差分。
  - それより大きい → 「ページが大きく変わりました (要素 N→M 件)。browser_snapshot で読んでください。」
  - どの場合も `OUTSIDE` の印の下。
- hover・wait・scroll は今のまま (K5)。
- `definition` と `guide` の click・type などの文に「結果にページの変化が付きます (確かめるための browser_snapshot は要りません)」を、今の行の中に足す (行は増やさない)。
- 上限の定数 (3,000・4,000) は `MAX_PAGE_CHARS` の隣に置く。
- 試験:
  - 単体 (`outline.rs`): 状態だけ変わった (`- … [ref=e7]` / `+ … [checked] [ref=e7]`)・足した節点の前に `...`・消えた節点・同じなら空・同じ番号で役割が変わったら別の節点。
  - 本物の Chromium: チェックボックスを押すと結果に `[checked]` の `+` 行・何も起きないボタンで「変化はありません」・リンクで別のページへ移ると新しいページの頭。

### S4 操作の前に待ち、操作の後に落ち着くのを待つ (K6・K7)

- `tab.rs` の `locate` (L935-L949): `LOCATE` を 100ms ごとに、`ACTION_WAIT = 5s` までやり直す。やり直すのは「見えない・覆われている・無効・矩形が前回と違う (動いている)」と、セレクタの「無い」。番号の「無い」はすぐ失敗。時間切れの文は、最後に見た理由 (今の文) に「5 秒待ちました」を足す。
- `scripts.rs` の `LOCATE` (L177-L221): 矩形 (`x`・`y`・`w`・`h`) を返す。`find` (L51-L60) はセレクタの当たりを全部数え、2 つ以上なら `ambiguous: N` を返し、`locate` は押さずに「N 件に当たりました。browser_snapshot の ref_id で指してください」。
- `scripts.rs` に `QUIET` (新): `MutationObserver` で、変化が 300ms 止まるか 3 秒経つまで待つ Promise。`tab.rs` の click・type・press・select・drag・click_at の `SETTLE` の固定の待ちを、`settle_after` の後の `QUIET` に替える。
- 試験 (本物の Chromium): 1 秒後に出るボタンを押せる・500ms 後に消える覆いの下のボタンを押せる・ずっと無効のボタンは約 5 秒で「無効」の失敗・2 つに当たるセレクタは押さずに失敗・押すと 800ms 後に fetch の結果で文字が出るページで、S3 の差分にその文字が入る。

### S5 カードに要素の役割と名前を出し、実行の時に照らす (K8)

- `tab.rs`: `Tab` が最後の木から `described: Mutex<HashMap<u64, (String /* 役割 */, String /* 名前 */)>>` を持つ (S2・S3 で更新)。
- `mod.rs`: `Browsers::describe(uid, conversation, refs) -> Vec<Option<(String, String)>>` (ページを読まない・ダイアログを取り出さない)。セレクタは、カードを作る時に読むだけの台本 `DESCRIBE` (新、`find` で引いて役割と名前を返す。押さない) で引く。
- `chat_turn.rs` の `OurHost::answer` (L398-L402) で、ホストと一緒に説明を `FsHost` へ渡す (`with_page_host` を、ホストと説明を持つ `with_page` に)。`fs_host.rs` L1108 から `card_of` へ。
- `browser_host.rs` の `card_of` (L445-L568): 文を「ブラウザのボタン「削除」(e5) をクリックします」の形に。type は欄の名前と、入れる文字の頭 80 字 (パスワードの欄なら「パスワードの欄です」と警告を足す)。drag は両端。番号が直前の木に無ければ「e5 (直前に読んだページに無い要素)」。カードの `fields` に `element: {ref, role, name}` を置く。
- `on_server` (L651-L659 のホストの見直しの隣): カードに固定した `element` を、LOCATE が返す今の役割・名前と照らし、違えば「確認した要素 (ボタン「削除」) と今の要素 (…) が違うので実行しませんでした」。
- 試験:
  - 単体 (`browser_host.rs` の `mod tests`、今の `a_hand_off_is_a_card_only_its_owner_answers_and_the_others_say_what_they_do` の隣): 説明があればカードの文に役割と名前・無ければ「無い要素」・照らす関数 (純粋) が違いを断る。
  - 本物の Chromium: カードの後で要素の文字を変えると実行が断られる (または、照らす関数の単体だけで足りるなら省く)。

### S6 ページの知らせを正しく伝える (独立)

- `tab.rs`: `Tab::page()` (L842-L850) を、取り出さない `page_state()` と、知らせを取り出す `take_notices()` に分ける。`Browsers::page_url` (`mod.rs` L411-L417) と実行の前のホストの見直し (`browser_host.rs` L651-L659) は `page_state()` を使い、知らせを消さない (research §2.4)。
- `State.dialog: Option<String>` を `notices: Vec<Notice>` (10 件まで) に。種類:
  - ダイアログ: 種類・文・受けたか。文: alert は「ページの知らせ (alert)「…」を閉じました」。confirm・prompt は「ページが確認 (confirm)「…」を出しました。確認のダイアログは自動で断る決まりなので、断りました。進める必要があるなら browser_handoff で利用者に頼んでください」(F1・F4 を守ったまま、断ったことと次の手をモデルに言う)。
  - 新しいウィンドウ: `redirect_popup` (`mod.rs` L576-L590) が、開いた側のタブに「ページが新しいウィンドウを開こうとしたので、このページで開きました: URL」(F5 のまま)。
  - ファイルの選択: `on_event` に `Page.fileChooserOpened` を足し、「ファイルの選択の窓が開きましたが、選べません」(S9 の後は「browser_file_upload で会話のファイルを選べます」)。`backendNodeId` と `mode` は S9 のために覚える。ページを移ったら捨てる。
- 知らせは `reads: true` の道具の結果にだけ出す (K5 と同じ理由。hover などの後に出たものは次の結果まで残る)。
- HTTP の状態: navigate と history の後、ページの中で `performance.getEntriesByType('navigation')[0].responseStatus` を読み (通信の通知は使わない、F6)、2xx でなければ `page_lines` に「HTTP の状態: 404」。まず本物の Chromium で、固定の `chrome-headless-shell` がこの値を返すかを確かめる (未確認)。返さなければこの小項目は行わないと書く。
- 試験:
  - 単体: `page_lines` の文 (confirm は「断りました」と `browser_handoff`・alert は「閉じました」・2 件とも出る)。今の `a_page_that_did_not_finish_or_open_or_asked_says_so` を直す。
  - 本物の Chromium: confirm を出すボタン → 結果に「断りました」・alert を 2 回 → 2 件・`page_url` を呼んだ後でも次の click の結果に出る・`<input type=file>` を押す → 知らせ・`window.open` → 知らせ・404 のページ → 状態。

### S7 snapshot の一部を読む (K9)

- `browser_snapshot` に引数 `query` (文字。大文字小文字を区別しない部分一致) と `ref_id` (その要素の下だけ) を足す。`query` は当たった節点を、根からの道筋 (先祖の行) と前後 2 行つきで、50 件まで返す (Playwright の `browser_find` と同じ働き。道具は増やさない)。
- 純粋な部分は `outline.rs` の `find(outline, query)`・`subtree(outline, ref)`。
- `guide` の Snapshot の行に、長いページでは `query` で探す、を足す (行は増やさない)。
- 試験: 単体 (`outline.rs`): 当たりと道筋・前後の行・件数の上限・`ref_id` の部分。

### S8 クリックの種類・1 文字ずつの入力・時間の待ち (K9)

- `browser_click` に `button` (`left`・`right`・`middle`)・`double` (真偽)・`modifiers` (`Shift`・`Control`・`Alt`・`Meta` の配列)。`tab.rs` の `mouse_click` (L951-L956) が受ける (`clickCount` 2 の 2 度押し・`modifiers` のビット)。カードの文に「右クリック」「ダブルクリック」「Shift を押しながら」。
- `browser_type` に `slowly` (真偽): 1 文字ずつ `Input.dispatchKeyEvent` (keyDown に `text`・keyUp)。キーで打てない文字 (日本語など) はその 1 文字を `Input.insertText`。打つ間に 20ms ほど空ける。
- `browser_wait` に `seconds` (1〜30): `text`・`selector` が無いときは、その秒だけ待つ (今の「読み込みの完了を待つ」は `seconds` も無いとき)。
- `browser_select` の `value`・`label` に配列も受ける (`multiple` の `<select>`)。
- `definition` の引数の説明を足す。`guide` の行は今の行の中で直す (増やさない)。
- 試験 (本物の Chromium): `dblclick`・`contextmenu`・Shift+クリックの処理が動く・`slowly` で `keydown` の数が文字数と同じ・`seconds` の待ち・複数選択。単体: カードの文。

### S9 会話のファイルをページへ送る `browser_file_upload` (D1 の後)

- D1 で「行わない」なら、この段は行わないと書いて閉じる (S6 の知らせは「選べません」のまま)。
- 道具 `browser_file_upload {files: ["chat:<id>", …]}` (後で読む、K9)。S6 で覚えたファイルの選択 (`backendNodeId`) が無ければ「ファイルの選択が開いていません。先にファイルの欄を browser_click で押してください」。
- 会話のファイルを、ブラウザのホームの下 `uploads/<uuid>/<名前>` に写し (閉じ込めた uid の持ち物にする。`mod.rs` L328-L334 のダウンロードの置き場と同じやり方)、`DOM.setFileInputFiles {files, backendNodeId}` で渡す。`DOM.enable` 無しで動くかを先に本物の Chromium で確かめる。写しはページが移る・タブを閉じる・ブラウザを止める時に消す。大きさの上限 (たとえば合わせて 100MiB) を置く。
- カード: 操作の道具 (`acts_on_page` に入れ、ホストを固定)、ファイルの名前と大きさとホストを出す。`owner_only` かどうかは D1 の答え。`reads: true`。
- 道具の名前を並べる所 (`capabilityGuide.ts`・`locales/{ja,en}.json`・`chatTools.generated.ts`・chat-harness.md) をそろえる。`chatTools.generated.ts` の生成の試験はこのリポジトリに無い (research §2.9) ので、手で足すか、生成の元を探して直す。
- 試験: 本物の Chromium: `change` でファイル名を書き出すページに渡すと名前が出る・選択が開いていなければ失敗。単体: カード (ファイル名・ホスト・D1 の印)。

### S10 まとめて入力 `browser_fill_form`

- 道具 `browser_fill_form {fields: [{ref_id, value}]}` (後で読む、K9)。欄の役割 (S2 の木) で振る舞いを分ける: textbox・searchbox は S1〜S4 の入力、checkbox・radio は `"true"`/`"false"` で切り替え、combobox (`<select>`) は表示名で選ぶ。
- カードは 1 枚で、欄ごとに「役割「名前」(eN) ← 値」の行 (S5 の説明)。照らしも欄ごと。
- 試験: 本物の Chromium: 3 種の欄を 1 回で入れる。単体: カードの行。

### S11 文書と dev での通し

- chat-harness.md の「ブラウザ操作」・docs/AI_Chat.md を、木・番号・差分・待ち・知らせ・新しい引数に合わせて直す。prs に記録を書き、この plan と research を done へ移す。
- dev でモデルに通しで頼む (目で見る確認) は、利用者の操作として user-actions へ移す: Gemma4-E4B と Qwen の行で、SPA (押せる `div` の多いサイト) のメニューを開いて項目を押す・フォームを入れて送る・確認のダイアログが出る操作で handoff を頼む、を通す。

## 行わない (Playwright MCP にあって、作らないもの)

| 道具・働き | 理由 |
| --- | --- |
| `browser_tabs` | F5 |
| `browser_handle_dialog` | F1 (代わりに S6 で断ったことと次の手を言う) |
| `browser_resize` | F7 |
| コンソールの最初からの記録・結果ごとのエラーの数・通信の詳細 (ヘッダと本文) | F6 |
| `browser_run_code_unsafe` | サーバーの中で任意のコードが走る。ページの中の JS は `browser_evaluate` (F3) がある |
| cookie・localStorage・sessionStorage・storage state・route (通信の差し替え)・offline の道具 | チャットの依頼に要らず、ログインの持ち出しの口になる |
| 試験の道具 (`browser_verify_*`・`browser_generate_locator`)・録画・追跡・`Ran Playwright code` の節 | 試験を書くための働きで、チャットに要らない (録画は browser-tools-more-2026-11-29.md L11 で行わないと決めた) |
| `browser_drop` (外からファイルを落とす) | S9 の後、要る場面が出たら別に考える |
| `browser_emulate_media` | 会話のページの見た目を変える要りようが見当たらない |
| 要素だけのスクリーンショット | 表示範囲の撮影と座標のクリックで足りている |

## 進捗

1 件直して検証が通るごとに ✅ を付ける (先書きしない)。

| 段 | 中身 | 状態 |
| --- | --- | --- |
| S1 | 番号を安定させる (K1) | ✅ |
| S2 | snapshot を木にする (K2) | ✅ |
| S3 | 操作の後に差分を返す (K3・K4・K5) | ✅ |
| S4 | 操作の前の待ちと、操作の後の落ち着き (K6・K7) | ✅ |
| S5 | カードに要素の役割と名前・実行の時の照らし (K8) | ✅ |
| S6 | ページの知らせ (ダイアログ・新しいウィンドウ・ファイルの選択・HTTP の状態) | ✅ |
| S7 | snapshot の一部を読む (`query`・`ref_id`) | ✅ |
| S8 | クリックの種類・1 文字ずつの入力・時間の待ち・複数選択 | ✅ |
| S9 | `browser_file_upload` (D1 の後) | ✅ |
| S10 | `browser_fill_form` | ✅ |
| S11 | 文書・dev での通し (目の確認は user-actions へ) | 文書は ✅ (chat-harness.md・AI_Chat.md)。dev での通しは user-actions へ移す (coordinator) |

結果 (2026-12-11): `cargo test -p fs --lib -- services::browser ai_chat::browser_host` と番人 (`the_rules_guide_the_tools_offered`・`every_tool_is_named_by_a_whole_first_sentence`・`a_click_card_only_approves`) を `RAG_TEST_CHROMIUM` 付きで 56 件通した (本物の Chromium の試験も飛ばさずに走った)。記録は prs の browser-tools-vs-playwright-mcp-2026-12-11.md。

各段で流すもの: `cargo check -p fs --tests`、触ったモジュールの試験 (`cargo test -p fs --lib -- services::browser ai_chat::browser_host`、本物の Chromium の試験は `RAG_TEST_CHROMIUM` を付けて)、規則の行の番人 `the_rules_guide_the_tools_offered` (`fs_host.rs`)。道具の引数や説明を変えた段は、規則が 32 行・1 行 2,000 字に収まることをこの番人で確かめる。
