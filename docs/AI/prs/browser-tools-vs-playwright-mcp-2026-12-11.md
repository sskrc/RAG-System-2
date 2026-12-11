# チャットのブラウザの道具を Playwright MCP に並ぶ所まで直した (Issue #38、2026-12-11)

調べたことは research `browser-tools-vs-playwright-mcp-2026-12-11.md`、直し方は plan `browser-tools-vs-playwright-mcp-2026-12-11.md`。
plan の S1〜S10 を入れた。S11 のうち dev でモデルに通しで頼む確認は利用者の操作として user-actions へ移す (coordinator が写す)。

## 変えたもの

- **番号を安定させた (S1)** (`services/browser/scripts.rs`・`tab.rs`・`mod.rs`):
  - 要素の番号 (`data-rag-ref`) は snapshot のたびに振り直さなくなった。番号の無い要素にだけ、会話ごとの数え (`Browsers.refs`、ページを作り直しても続きから) で新しい番号を振る。役割と名前は `data-rag-sig` に残り、変わった要素は新しい番号になる。
  - 読む前に、2 つ以上の要素にある番号と、タブが振っていない番号を外す。`find` は当たりを全部数え、2 つ以上なら押さない。
- **snapshot を木にした (S2)** (`scripts.rs` の `SNAPSHOT`・新しい `services/browser/outline.rs`):
  - ページを 1 本の木 (役割・名前・状態・番号・`cursor`・`/url`・値) で返す。行は Playwright MCP と同じ形 (`- button "保存" [ref=e7] [cursor=pointer]`)。
  - 役割は暗黙の役割の表 (`roleOf`)、名前は aria-labelledby → aria-label → label → … の順 (`nameOf`)。
  - 隠れた所は読まない。番号は押せる役割と、`cursor:pointer` で親が押せない要素に付ける。名前も番号も無い `generic` は畳む。
  - 読み続けは行の `offset` 1 つ (`text_offset`・`element_offset` と `MAX_ELEMENTS` は消した)。
- **操作の後の差分 (S3)** (`outline.rs` の `diff`・`Tab::changes`・`browser_host.rs` の `change_lines`):
  - 読む操作の道具の結果に、直前に読んだ木との差分が付く (3,000 字まで)。
  - 文書が変わったときは新しいページの木の先頭 (4,000 字) が付く。
  - 差分の並べ方は番号で同じ要素を決め、前後の一致を除いて LCS で取る。変わらない兄弟は `...` にまとめる。
- **待ちと落ち着き (S4)** (`LOCATE`・`Tab::locate_with`・`QUIET`):
  - 押す前に、見えている・止まっている・覆われていない・有効であることを確かめる。そうなるまで 5 秒まで 100ms ごとにやり直す。
  - 操作の後は、DOM の変化が 300ms 止むまで (3 秒まで) 待つ。
- **カードと照らし (S5)** (`DESCRIBE`・`Browsers::describe`・`browser_host::page_seen`・`PageSeen`・`pin_expected`・`tab::not_as_pinned`):
  - カードは、直前の木とページから要素を役割と名前で言う (「ボタン「削除」(e5)をクリックします」)。パスワードの欄への入力には注意を添える。
  - 言った要素はカードの印 (`target.elements`) に留める。実行の時に違えば実行しない。
- **ページの知らせ (S6)** (`Notice`・`take_notices`・`page_state`):
  - ダイアログ (受けたか断ったか)・新しいウィンドウ・ファイルの選択を 10 件まで溜め、ページを読む次の道具の結果で知らせる。断った確認には `browser_handoff` を勧める。
  - アドレスを見ただけでは知らせは消えない。
  - エラーのページは HTTP の状態を言う (`responseStatus`)。
- **一部を読む (S7)**: `browser_snapshot` に `query` (語を含む行と、その要素の行と前後 2 行、50 件まで) と `ref_id` (その要素の中だけ)。
- **押し方・1 文字ずつ・時間・複数選択 (S8)**:
  - `browser_click`: `button`・`double`・`modifiers`。
  - `browser_type`: `slowly`。
  - `browser_wait`: `seconds`。
  - `browser_select`: `value`・`label` に配列も受ける (1 つしか選べない欄に 2 つは断る)。
- **`browser_file_upload` (S9、D1 は「行う・持ち主のクリックだけ」)**:
  - 会話のファイル (添付と、このターンに作ったもの) を、ページが開いたファイルの選択へ渡す。渡し方は次のとおり (`Browsers::upload`・`Tab::upload`):
    - ブラウザのホームの `uploads/<uuid>/` に写す (名前は `download_name` で安全にし、重なれば番号)。置き場はサーバーの持ち物で、開いた口から置く (下の「追い」)。
    - `DOM.setFileInputFiles` で渡す。
  - 写しは文書が変わる・タブを閉じるときに消す (`Upload` を捨てると消える)。置き場は起動の時に作り直す。
  - 10 個・合わせて 100MiB まで。
  - カードはファイルの名前と大きさとホストを言い、毎回 `owner_only`。ファイルの選択の知らせは「browser_file_upload で選べます」になった。
- **`browser_fill_form` (S10)** (`Tab::fill`):
  - `fields` の欄を種類で入れ分ける (入力欄は入力、チェックボックス・ラジオボタンは違うときだけ押す、`<select>` は表示名)。
  - カードは 1 枚で欄ごとに「入力欄「名前」(e4) ← 「太郎」」。照らしも欄ごと。
  - 止まったら何番目の欄か、いくつ入れたかを言う。
  - `LOCATE` は、チェックできる要素の `checked` を真偽で返すようになった。
- **道具の名前を並べる所**:
  - `capabilityGuide.ts`・`locales/{ja,en}.json` (説明と名前。snapshot の説明も木に)。
  - `chatTools.generated.ts` は手で足した。生成の試験はこのリポジトリに無く、頭の注記は古い。
- **ほかのファイル**:
  - `fs_host.rs`: `page_host` を `page: Option<PageSeen>`、`with_page_host` を `with_page` に。
  - `chat_turn.rs`: `page_seen` を呼ぶ。
  - `chat_turn_tests.rs`: `PageSeen` を使う。
- **番人の修正**: `browser_preview_html` の説明の最初の文が 133 字で、番人 `every_tool_is_named_by_a_whole_first_sentence` (90 字まで) に落ちていた。括弧の部分を次の文に分けた。
- **案内の行**: `browser_console` の案内にあった「シミュレーション」を消した (道具は 287944ad で消えている)。
- **文書**: `docs/chat-harness.md` の「ブラウザ操作」(読み方・操作の後の変化・操作の道具・操作・ページの知らせ・カードと照らし・ファイルを渡す) と `docs/AI_Chat.md` のブラウザの行。

## 確かめたこと

- `cargo test -p fs --lib -- services::browser ai_chat::browser_host` と番人 `the_rules_guide_the_tools_offered`・`every_tool_is_named_by_a_whole_first_sentence`・`a_click_card_only_approves` を、`RAG_TEST_CHROMIUM` (`chrome-headless-shell`) 付きで流し、56 件が通った (本物の Chromium の試験も飛ばさずに走った)。新しい本物の試験は次のとおり:
  - 番号が同じ要素に残り、写しや偽の番号は外れる。
  - 木の役割と名前が `Accessibility.getPartialAXTree` と合う。
  - 差分。
  - 待ちと落ち着き。
  - 知らせ。
  - 押し方・1 文字ずつ・複数選択。
  - ファイルを渡す (選択が無ければ断る・1 つの欄に 2 つは断る・名前を安全にして番号を付ける・文書が変わると写しが消える)。
  - フォームの入れ分け。
- `DOM.setFileInputFiles` は、`DOM.enable` 無しで `backendNodeId` だけで渡せた。ページの `change` が名前と大きさを読めた。
- 画面: `capabilityGuide`・`browserHandoff`・`approvalCard`・`browserPanel`・`locales`・`traceTimeline` の vitest (57 件) が通った。`tsc -p tsconfig.app.json --noEmit` はきれい。ESLint (変えた TS) も通った。
- 残り (利用者の操作、user-actions へ):
  - dev で Gemma4-E4B と Qwen の行に通しで頼む。
    - SPA のメニューを開いて項目を押す。
    - フォームを入れて送る (`browser_fill_form` は後で読む道具なので、`tool_search` を呼ぶ行だけ)。
    - 確認のダイアログが出る操作で handoff を頼む。
    - ファイルの欄を押して会話のファイルを渡す (カードが毎回出て、「常に許可」が無いこと)。

## 追い: ファイルを渡す置き場をサーバーの持ち物にした (同じ日)

plan の S9 は「閉じ込めた uid の持ち物にする (ダウンロードの置き場と同じやり方)」だった。最初の版 (e604c3d7) はそのとおり、ブラウザが動いている間に、サーバー (root) が `uploads/<uuid>/` を道で作り、写して chown していた。

これには穴がある。ホームはブラウザの持ち物なので、ページのコードに乗っ取られたブラウザ (Chromium のサンドボックスは切ってあり、外の閉じ込めが境) は `uploads` や `<uuid>/<名前>` をよそへのリンクに替えられる。`copy`・`chown` はリンクをたどるので、root が会話のファイル (このターンにモデルが作ったものもある) をよその場所に書き、ブラウザの uid の持ち物にしてしまう。ダウンロードの置き場は、chown がブラウザの起動の前なので、この形にならない。

直し方 (`services/browser/uploads.rs`):

- `uploads` はブラウザの起動の前に作り、サーバーの持ち物のまま (0755、ブラウザは読むだけで、中に置く・消す・替えることはできない)、開いたまま `UserBrowser` が持つ。
- 写すときは、その開いた口から `mkdirat` で `<uuid>` を作り、`openat` (`O_CREAT|O_EXCL|O_NOFOLLOW`、0644) で書く。ブラウザが道を替えても、書く先は開いた口の中だけになる。
- 消すときも、同じ口から `unlinkat` で消す。
- 試験 `the_files_go_into_the_place_held_open_and_never_through_a_link`: 置き場を動かしてリンクに替えても、ファイルは開いた口の中に入り、リンクの先には何も書かれない。
- 確かめたこと: `cargo check -p fs --tests` はきれい (警告なし)。`cargo test -p fs --lib -- services::browser ai_chat::browser_host ai_chat::fs_host ai_chat::chat_turn_tests` を `RAG_TEST_CHROMIUM` 付きで 92 件通した (ファイルを渡す本物の試験も、新しい置き場で通った)。
