# チャットのブラウザの道具と Playwright MCP の比較 (2026-12-11)

Issue #38「Playwright MCPと今のブラウザツールを比較する。改善点をかんがえ改善する。」の調査の半分。事実だけを書く。直し方は
browser-tools-vs-playwright-mcp-2026-12-11.md (plan) に書く。確かめていないことは「未確認」、コードから読んだだけで動かしていないことは「コードから読んだ」と書く。

- こちら: HEAD `f49a442a` (2026-12-11。書き終えた時の `ddd95bae` でも、引いたファイルは変わっていない)。行番号はこの版のもの。関数名を併記する (`browser_host.rs` は別の作業 #34/#36 が同時に直しているので、行はずれうる)。
- Playwright MCP: `microsoft/playwright-mcp` の `a01a6ab3` (2026-12-10、`@playwright/mcp` 0.0.87)。道具の実装はこのリポジトリに無く、
  `microsoft/playwright` の `packages/playwright-core/src/tools/` にある (`src/README.md` がそう書く)。読んだのは `010c0b19` (2026-12-11)。
  0.0.87 が固定する `playwright-core@1.66.0-alpha-2026-12-10` の npm の tarball を開き、下の §2.3 の「操作の後の返し方」(PR #44623、2026-12-10 に取り込み) が入っていることを確かめた (`lib/coreBundle.js` に `Snapshot changes since` と `snapshotToFile = this._includeSnapshot !== "explicit" || ...` がある)。

出どころの略記:

- **[R]** = https://github.com/microsoft/playwright-mcp/blob/a01a6ab31664b05cae989d2037fa3aa373002f46/README.md
- **[S]/x** = https://github.com/microsoft/playwright/blob/010c0b19313297d37a37c7e5905677c8a844c962/packages/playwright-core/src/tools/backend/x
- **[C]** = https://github.com/microsoft/playwright/blob/010c0b19313297d37a37c7e5905677c8a844c962/packages/playwright-core/src/tools/mcp/config.ts
- **[A]** = https://github.com/microsoft/playwright/blob/010c0b19313297d37a37c7e5905677c8a844c962/packages/injected/src/ariaSnapshot.ts
- **[Y]** = https://github.com/microsoft/playwright/blob/010c0b19313297d37a37c7e5905677c8a844c962/packages/isomorphic/ariaSnapshotRenderer.ts
- **[T]/x** = https://github.com/microsoft/playwright/blob/010c0b19313297d37a37c7e5905677c8a844c962/tests/x
- **[D]** = https://github.com/microsoft/playwright/blob/010c0b19313297d37a37c7e5905677c8a844c962/docs/src/actionability.md

こちらの略記: `bh` = `apps/backend-rs/src/ai_chat/browser_host.rs`、`tab` = `apps/backend-rs/src/services/browser/tab.rs`、
`js` = `apps/backend-rs/src/services/browser/scripts.rs`、`mod` = `apps/backend-rs/src/services/browser/mod.rs`。

## 1. 全体の形

| 項目 | Playwright MCP | こちら |
| --- | --- | --- |
| 動かし方 | MCP サーバー (stdio/HTTP)。Playwright で Chromium・Firefox・WebKit を操作 [R] L1-L17・L401- | fs の中の道具 18 個。利用者ごとの閉じ込めた `chrome-headless-shell` を CDP のパイプで直接操作 (`bh` L51 `browser_tools!`、`services/browser/launch.rs`) |
| モデルへの見せ方 | 「アクセシビリティの木の snapshot。スクリーンショットや画像を読むモデルは要らない」[R] L3・L13-L17 | 平らな要素の一覧 (最大 120) と、別の段に本文 (`body.innerText`、最大 20,000 字) (`bh` L29-L30・L941-L967 `worded`、`js` L73-L170 `SNAPSHOT`) |
| 安全の考え | 「セキュリティの境界ではない」[R] L895-L897 | 操作は毎回カード (ホストを固定)・evaluate は持ち主だけ・ログインと CAPTCHA は引き継ぎ (`bh` L93-L101 `approval`、L445-L568 `card_of`) |
| 道具の数 | 既定の core で 25 前後 + 任意の能力 (`--caps=vision,pdf,devtools,network,storage,testing,config`) [R] L957-L1746 | 18。うち 10 はページが開いた会話で最初から渡す (`bh` L105-L107 `browses`・L582-L589 `give_up_front`) |

## 2. 設計の比べ

### 2.1 snapshot の形と ref

**Playwright** (mode `ai`):

- ページ全体を **木** (YAML) で返す。各行は `- 役割 "名前" [状態] [ref=eN] [cursor=pointer]`。状態は `checked`・`checked=mixed`・`disabled`・`expanded`・`active`・`level=N`・`pressed`・`selected` ほか ([Y] L50-L82)。リンクは子に `/url:`。本文の文字も木の中に `- text:` や子として入る (本文と要素が別の段に分かれていない)。
  例 ([T]/page/page-aria-snapshot-ai.spec.ts L26-L55): `- generic [active] [ref=e1]:` の下に `- button "One" [ref=e2]`。
- **ref を付ける要素**: 見えていて (box が visible) ポインタの出来事を受ける要素すべて (`refs: 'interactable'`)。役割が `generic` の `div` も含む ([A] L58-L71・L242-L255)。`cursor: pointer` の要素には `[cursor=pointer]` を付ける ([A] L519-L524、[T]/page/page-aria-snapshot-ai.spec.ts L355-L383 `AR-058`)。`onclick` 属性も役割も無い `<div style="cursor:pointer">` のアイコンも ref を持つ (同 L527-L546 `AR-067`)。`pointer-events:none` の要素は ref を持たない (同 L252 `AR-055`)。
- **ref の安定**: ref は要素そのものに付けて覚える (`element._ariaRef`)。役割と名前が変わらない限り、次の snapshot でも同じ番号 ([A] L248-L254)。名前が変わった要素は新しい番号 ([T]/page/page-aria-snapshot-ai.spec.ts L45-L54: `"Two"`→`"Not Two"` で e3→e5)。
  別の文書へ移ると番号に枠の接頭辞が付き、**古い文書の ref は新しい文書で解決しない** (同 L172-L200 `AR-053`)。同じ文書の中の移動 (`pushState`) では番号は保たれる。
- 古い ref を渡すと `Ref eN not found in the current page snapshot. Try capturing new snapshot.` ([S]/tab.ts L665-L671)。
- ref の代わりに CSS セレクタや `getByRole(...)` の形のロケータも受ける (`target`、[S]/snapshot.ts L23・[S]/tab.ts L653-L673)。
- `browser_snapshot` は `target` (その要素の下だけ)・`depth` (深さの上限)・`boxes` (各要素の座標)・`filename` を受ける ([R] L1178-L1188)。
- `browser_find` は snapshot の中を文字か正規表現で探し、当たった節点と前後の数行を、根からの道筋つきで返す (「snapshot 全体を取るより安い」) ([R] L1066-L1076)。
- iframe の中も 1 本の木に縫い込む (ref は `f1e4` のように枠の接頭辞つき) ([T]/page/page-aria-snapshot-ai.spec.ts L103-L170 `AR-052`)。

**こちら**:

- 要素の一覧と本文が別の段。要素は `[e3] <a link> 文字 -> href (状態) [枠の中]` の 1 行ずつ (`bh` L379-L412 `element_lines`)。本文は `body.innerText` と同じオリジンの枠の `innerText` をつないだもの (`js` L152-L155)。どの文字がどの要素の近くにあるか (見出し・表・リスト・ダイアログの中か) は一覧から分からない。
- **一覧に入る要素**: CSS セレクタ `wanted` に当たり、幅か高さが 0 でなく、`visibility:hidden`・`display:none` でないもの (`js` L81-L86 `visible`・L109 `wanted`)。`wanted` は `a[href]`・`button`・`input`・`select`・`textarea`・`summary`・いくつかの `role` (button・link・checkbox・radio・switch・tab・menuitem・option・combobox・textbox・slider)・`[onclick]` 属性・`contenteditable`・`tabindex` (-1 以外)。
  - コードから読んだ: `addEventListener('click', …)` で押せるようにした `div`/`span` (SPA の多くの作り) は、`role`・`tabindex`・`onclick` 属性が無ければ一覧に入らない。`cursor: pointer` は見ていない。
  - `wanted` に無い役割: `menuitemcheckbox`・`menuitemradio`・`treeitem`・`gridcell`・`row`・`searchbox`・`spinbutton`・`listbox` (明示の role)・`img` (押せる画像)。
  - `aria-hidden="true"`・`inert`・画面の外・他の要素 (モーダル) の裏も、大きさがあれば一覧に入る (クリックの時に `coveredBy` で断る)。
- 役割は明示の `role` か、タグからの短い表 (`js` L95-L108 `implicit`)。名前は `aria-label`→`aria-labelledby`→`<label>`→`innerText`→`value`→`title`→`alt` の順で 120 字 (`js` L87-L94 `label`)。状態は checked・selected・expanded/collapsed・disabled・required・pressed (`js` L138-L147)。
- **番号の振り方**: `text_offset` と `element_offset` が両方 0 の snapshot は、ページの全部の `data-rag-ref` を消して 1 から振り直す (`js` L79・L111-L121)。続きを読む呼び出しでは振り直さない。
  - コードから読んだ: 2 回目の snapshot の後は、1 回目の `e5` が**別の要素**を指しうる。古い番号を渡すと、その別の要素が押される (エラーにならない)。番号は要素の属性 `data-rag-ref` で、別の文書へ移ると消える (移った先で同じ番号が出れば、それが押される)。
  - 要素が DOM から消えたときは `no such element (take a new browser_snapshot: the numbers change when the page does)` (`js` L61)。
- 上限: 要素 120 (`MAX_ELEMENTS`)、本文 20,000 字 (`MAX_PAGE_CHARS`)、結果全体は 24,000 字で切る (`bh` L29-L30・L1091)。続きは `element_offset`・`text_offset`。部分だけを読む・探す引数は無い。
- 同じオリジンの iframe と開いた shadow root は通しの番号で読む。別オリジンの枠は「中は読めない」と名前を 1 行 (`js` L29-L65 `documents!`・`bh` L953-L956)。
- セレクタで指すと、最初に当たった要素を使う (いくつ当たったかは見ない) (`js` L51-L60 `find`)。

### 2.2 操作の前の待ち (actionability)

| | Playwright | こちら |
| --- | --- | --- |
| 待つか | クリックの前に「1 つに決まる・見える・止まっている (動いていない)・出来事を受ける (覆われていない)・有効・inert でない」が揃うまで待ち、時間内に揃わなければ失敗 ([D] L8-L17)。時間は既定 5,000ms (`timeouts.action`、[C] L109-L114) | 待たない。`LOCATE` を 1 回だけ走らせ、無い・見えない・無効・覆われていれば、その場で失敗 (`tab` L935-L949 `locate`・`js` L177-L221 `LOCATE`)。覆われている判定は中心の 1 点 (`elementFromPoint`) |
| 止まっているか | 見る (Stable) | 見ない (動いている途中の要素の中心を押しうる) |
| 入力の欄 | `fill` は Visible・Enabled・Editable を待つ ([D] L32) | 入力できる要素か (`input`・`textarea`・contenteditable) を 1 回見る (`js` L205-L218) |

### 2.3 操作の後に返すもの

**Playwright**:

- click・drag・hover・select_option・navigate・wait_for・file_upload・tabs (new)・type (`submit` か `slowly` のとき)・press_key (Enter のとき) は、結果にページの snapshot を付ける (`response.setIncludeSnapshot()`、[S]/snapshot.ts L75・L116・L142・L166、[S]/keyboard.ts L39・L101・L111、[S]/wait.ts L71、[S]/files.ts L36、[S]/tabs.ts L48。navigate は [T]/mcp/snapshot-diff.spec.ts L33-L39)。
- 操作の後は、まず仕事が落ち着くのを待つ (`waitForCompletion`): 操作の後 `settle` (既定 500ms) 待ち、その間に出た要求のうち文書・CSS・スクリプト・XHR・fetch の応答が終わるのを最大 5 秒待つ。ナビゲーションになったら `load` を最大 10 秒待つ ([S]/utils.ts L20-L56)。
- 返し方 (0.0.87 の版。PR #44623、2026-12-10): 結果は `### Page` (URL・題・2xx 以外の HTTP の状態・コンソールのエラーと警告の数)・`### Modal state`・`### Snapshot rN` (版の番号)・`### Events` の節に分かれる ([S]/response.ts L273-L385・L388-L404)。
  操作の後の snapshot の全体は**ファイルに書いてリンクだけ**を返し、前の版からの変化が 4,000 字以下で全体より小さければ、木の形の差分 (`-`/`+` の行、変わっていない先祖の行つき) を `### Snapshot changes since rN` として本文に入れる。変化が無ければ `- None` で版も変えない ([S]/response.ts L52・L295・L333-L352、[S]/snapshotDiff.ts L25-L72)。
  例 ([T]/mcp/snapshot-diff.spec.ts L30-L57): ボタンを押すと `-     - checkbox "Agree" [ref=e7]` / `+     - checkbox "Agree" [checked] [ref=e7]` が返る。大きく変わったら差分は付かない (同 L90-L102)。
  `browser_snapshot` を明示して呼んだときだけ、木を本文にそのまま返す ([S]/response.ts L295・L341-L342)。差分の同一性は ref で取る ([S]/snapshotDiff.ts L37-L38)。
- 操作の結果には、実行した操作を Playwright のコードにしたもの (`### Ran Playwright code`) も付く ([S]/response.ts L287-L292)。

**こちら**:

- click・type・press・select・drag は、要素の短い名前とページの状態 (URL・題・`loading`/`complete`・ダイアログ) だけを返す (`bh` L968-L1000、`tab` L958-L967 `click` ほか)。何が変わったか (チェックが入った・メニューが開いた・エラーの文が出た) は返さない。確かめるには `browser_snapshot` をもう一度呼ぶ。そのとき番号は振り直される (§2.1)。
- hover は `<tag> の上にマウスを置きました。開いたものは browser_snapshot で見てください。` だけ、wait は待った結果だけ、scroll は位置だけ (`bh` L1029-L1040・L1053-L1055)。この 3 つは `reads: false` (`bh` L324 `host_spec`)。試験が固定しているのは hover と wait だけ (`bh` L1194-L1196)。中身を返す道具は `reads: true` で、読みを確かめる行ではカードになる (利用者の判断で今のまま、browser-server-chromium-remaining-2026-11-29.md R6)。
- navigate は URL・題・状態・`timedOut`・error だけ (`bh` L935-L940)。HTTP の状態 (404 など) は返さない。
- 操作の後の待ち: クリックとキーは 700ms のあいだにナビゲーションが始まったかを見て、始まれば `load` を最大 15 秒、そのあと 300ms (`tab` L117-L119・L859-L866 `settle_after`)。XHR・fetch の終わりは待たない (通知を有効にしていないので、見る手段も無い。§2.6)。

### 2.4 ダイアログ・ファイルの選択・新しいウィンドウ

| | Playwright | こちら |
| --- | --- | --- |
| alert/confirm/prompt | ページを止めたまま「モーダルの状態」として結果に出す (`- ["confirm" dialog with message "…"]: can be handled by browser_handle_dialog`)。モデルが `browser_handle_dialog {accept, promptText}` で答える。答えるまで他の道具は断られる ([S]/tab.ts L250-L257・L739-L746、[S]/dialogs.ts、[S]/tool.ts L70-L96、[T]/mcp/dialogs.spec.ts) | **決めてある方針**: alert と beforeunload は受け、confirm と prompt は断る (`tab` L482-L489)。文言は `{種類}: {メッセージ}` で、次に `Tab::page()` を呼んだ結果に「ページのダイアログ (閉じました): confirm: …」と出る (`tab` L842-L850・`bh` L371-L374)。**断ったか受けたかは言わない** |
| ダイアログが複数 | 1 つずつモーダルの状態になる (`two alert dialogs`、[T]/mcp/dialogs.spec.ts L212) | 最後の 1 つだけ残る (`State.dialog: Option<String>`、`tab` L305-L306 を上書き) |
| ダイアログの知らせが消える所 | — | コードから読んだ: `Tab::page()` は知らせを取り出して消す (`state.dialog.take()`、`tab` L845)。これを呼んで結果を捨てる所が 2 つある: カードを作る前のホストの読み取り `Browsers::page_url` (`mod` L411-L417、呼ぶのは `chat_turn.rs` L398-L401 `OurHost::answer`) と、実行の前のホストの見直し (`bh` L651-L659 `on_server` の `tab.fresh_page()`)。どちらかが先に呼ばれると、ダイアログはモデルに伝わらない。`Browsers::has_page` の注記 (`mod` L399-L400) は「ダイアログは残す」と書く |
| ファイルの選択 | `filechooser` の出来事をモーダルの状態にし、`browser_file_upload {paths}` で選ぶ (paths を省くと取り消し)。ページを移ると状態は消える ([S]/tab.ts L167-L174、[S]/files.ts L21-L57、[T]/mcp/dialogs.spec.ts L191) | `Page.setInterceptFileChooserDialog {enabled: true}` で選択の窓を出さない (`tab` L392)。`Page.fileChooserOpened` を受ける所は無い (`services/browser/` に `fileChooser` はこの 1 行だけ)。モデルには何も伝わらない。文書は「ファイルの選択は開きません」と書く (chat-harness.md の「ブラウザ操作」) |
| 外から落とす | `browser_drop {target, paths?, data?}` ([R] L1010-L1020) | 無い |
| 新しいウィンドウ | タブとして持ち、`browser_tabs {list,new,close,select}` で扱う。今のタブが閉じたら結果に `Current tab was closed: URL` ([R] L1234-L1246、[S]/response.ts L357-L361) | **決めてある方針** (browser-tools-more-2026-11-29.md の表の 12「行わない」): 閉じて、そのアドレスを会話のページで開く (`mod` L514-L525・L576-L590 `redirect_popup`)。モデルには「開いた」と言わない。移った後のページはクリックの結果の URL に出うるが、クリックの待ち (§2.3) と別の流れなので、間に合うかはコードから決まらない (未確認) |
| ダウンロード | 結果の `### Events` に「Downloading」「Downloaded file … to …」([S]/response.ts L364-L373) | 会話のファイルに入れて結果に書く (`bh` L755-L788 `with_downloads`)。同等 |

### 2.5 入力・キー・クリックの種類

| | Playwright | こちら |
| --- | --- | --- |
| click | `doubleClick`・`button` (left/right/middle)・`modifiers` (Alt・Control・ControlOrMeta・Meta・Shift) ([S]/snapshot.ts L58-L62) | 左の 1 回だけ (`tab` L951-L956 `mouse_click`)。座標 `{x, y}` (直前のスクリーンショットの画素) はある (`bh` L670-L673) |
| type | `fill` で一度に入れる。`slowly: true` で 1 文字ずつキーを押す (「ページのキーの処理を起こすため」)。`submit` で Enter ([S]/keyboard.ts L79-L122) | `Input.insertText` で一度に入れる (`tab` L993)。1 文字ずつの道は無い。未確認: CDP の `Input.insertText` は「IME の確定のように文字を入れる」もので `keydown`/`keyup` を出さない、と理解しているが、CDP の文書でも実測でも確かめていない (キーの出来事で候補を出す欄で候補が出ないかどうかも未確認) |
| まとめて入力 | `browser_fill_form {fields:[{target, name, type: textbox/checkbox/radio/combobox/slider, value}]}` ([S]/form.ts L22-L56) | 無い (1 欄ずつ、ask ではカードも 1 欄ずつ) |
| チェック | `fill_form` の checkbox/radio で `setChecked` | クリックで切り替える |
| キー | `browser_press_key {key}` (Enter のときだけ snapshot と落ち着き待ち) ([S]/keyboard.ts L22-L44) | `browser_press {key, ref_id?}` (`Control+A` の形、要素へのフォーカス付き) (`bh` L204-L215)。同等以上 |
| select | `values` の配列 (複数選択) ([S]/snapshot.ts L151-L172) | `value` か `label` の 1 つ (`js` L287-L309) |
| hover・drag | 要素どうし (ref かセレクタ) | 同じ (`tab` L1052-L1105) |

### 2.6 待つ・コンソール・通信

| | Playwright | こちら |
| --- | --- | --- |
| wait | `browser_wait_for {time?, text?, textGone?}`。時間だけ (30 秒まで) も可。終わると snapshot ([S]/wait.ts L22-L73) | `browser_wait {text?, selector?, gone?, timeout_ms?}` (30 秒まで)。時間だけの待ちは無く、どちらも無ければ `readyState == complete` を待つ (`bh` L258-L270・`js` L312-L318 `PRESENT`) |
| コンソール | 最初から記録。`browser_console_messages {level, all?}`。結果の `### Page` に毎回エラーと警告の数 ([S]/console.ts L22-L41、[S]/response.ts L401-L402) | **決めてある方針** (browser-tools-more-2026-11-29.md L7): 最初に `browser_console` を呼んだ時から記録 (Runtime・Log・Network の通知を普段のページで有効にしない)。最初の呼び出しは「始めた」だけ (`tab` L646-L667、`bh` L1001-L1007) |
| 通信 | 一覧 `browser_network_requests {static?, filter?}` と、1 件の詳細 (ヘッダと本文) `browser_network_request {index}` ([R] L1115-L1136) | 一覧だけ (URL・方法・種類・状態・失敗)。ヘッダと本文は持たない (L7 の決め) |

### 2.7 道具ごとの対応

Playwright の列の L は [R] の行、こちらの列の L は `bh` の `definition` の行。

| Playwright (既定の core) | こちら | 差 |
| --- | --- | --- |
| browser_navigate [R] L1098 | browser_navigate L151-L155 | P は snapshot を返す。こちらは URL・題・状態 |
| browser_navigate_back [R] L1107 | browser_history {back/forward/reload} L253-L257 | こちらの方が広い |
| browser_snapshot {target, depth, boxes, filename} [R] L1178 | browser_snapshot {text_offset, element_offset} L156-L166 | 木か平らか・部分を読む引数 (§2.1) |
| browser_find {text/regex, maxResults} [R] L1066 | — | 無い |
| browser_click {target, element, doubleClick, button, modifiers} [R] L966 | browser_click {ref_id/selector/x,y} L167-L179 | 種類 (§2.5)・`element` (§2.8) |
| browser_type {target, element, text, submit, slowly} [R] L1205 | browser_type {ref_id/selector, text, submit} L180-L192 | `slowly` が無い |
| browser_fill_form [R] L1057 | — | 無い |
| browser_select_option {values[]} [R] L1167 | browser_select {value/label} L216-L228 | 複数選択が無い |
| browser_hover [R] L1088・browser_drag [R] L998 | browser_hover L229-L239・browser_drag L240-L252 | 同じ。P の hover は snapshot を返す |
| browser_drop [R] L1010 | — | 無い |
| browser_press_key [R] L1138 | browser_press L204-L215 | こちらの方が広い |
| browser_wait_for [R] L1218 | browser_wait L258-L270 | 時間だけの待ちが無い |
| browser_handle_dialog [R] L1078 | — (自動で受ける・断る) | 方針で無い |
| browser_file_upload [R] L1048 | — | 無い (選択の窓は黙って消える) |
| browser_tabs [R] L1234 | — | 方針で無い |
| browser_resize [R] L1147 | — | 無い。こちらのページは見ている画面の大きさで組む (`tab` L775-L800 `lay_out`・`resize`、chat-harness.md「ライブの画面」) |
| browser_take_screenshot {target, fullPage, type, scale} [R] L1190 | browser_screenshot {full_page} L296-L300 | 要素だけの撮影が無い |
| browser_evaluate {function, target?} [R] L1035 | browser_evaluate {expression} L291-L295 | 要素を渡せない。こちらは毎回持ち主のカード |
| browser_console_messages [R] L987・browser_network_requests [R] L1126・browser_network_request [R] L1115 | browser_console L281-L285・browser_network L286-L290 | §2.6 |
| browser_emulate_media [R] L1022 | — | 無い |
| browser_run_code_unsafe [R] L1157 | — | 無い (P 自身が「RCE と同じ」と書く [R] L1157-L1165) |
| browser_close [R] L979 | — | 無い (止めるのはサーバーの見回り) |
| (vision) browser_mouse_click_xy・drag_xy・wheel ほか [R] L1607-L1673 | browser_click {x, y} L167-L179 | こちらは左クリックだけ |
| (pdf) browser_pdf_save [R] L1675-L1687 | browser_pdf L276-L280 | 同じ |
| (network・storage・testing・devtools・config) [R] L1252-L1746 | — | 無い |
| — | browser_scroll L193-L203・browser_handoff L271-L275・browser_preview_html L301-L311 | P に無い |

### 2.8 承認のカード

- Playwright は、要素を指す道具に任意の引数 `element` を持つ: 「Human-readable element description used to obtain permission to interact with the element」([S]/snapshot.ts L25-L33)。モデルが書く文字で、MCP の利用側が許可を聞くときに使うためのもの。Playwright は ref を解決するときにこれをロケータの説明にするだけで、ページの要素と一致するかは見ない ([S]/tab.ts L664-L667)。
- こちらのカードの文は `ブラウザの要素「e3」をクリックします`・`ブラウザの要素「e4」へ入力します` (`bh` L534・L539、`card_of`)。要素の役割も名前も出ない。引数の JSON はカードの「中身」に出る (`bh` L556-L558)。カードを作る所 (`fs_host.rs` L1108、`FsHost::call` の Preview の段) はページを読まない。ページのホストだけを先に読んで渡している (`chat_turn.rs` L398-L402 `with_page_host`)。

### 2.9 規則の行の上限

- ページが開いた会話で最初から渡す道具の説明の行は、アプリの規則 (`rules`) に入る (`bh` L582-L589、chat-harness.md L195)。規則は 32 行・1 行 2,000 字まで (`chat/contract/src/contract.rs` L322-L337 `AppRules::MAX_LINES`・`MAX_LINE_CHARS`・`within_limits`)。超えるとターンが `invalid_app_prompt` で断られる (`apps/backend-rs/src/ai_chat/turns/request.rs` L73-L75)。2026-11-29 に一度これで断られた (browser-tools-more-2026-11-29.md S11)。番人の試験は `fs_host.rs` の `the_rules_guide_the_tools_offered`。
- 後で読む道具は `tool_search` で読み込む。dev の既定のモデル Gemma4-E4B は `tool_search` を呼ばず、後で読む道具に届かなかった (browser-tools-more-2026-11-29.md S11)。
- `apps/frontend-web/src/chat/types/chatTools.generated.ts` の頭の注記は、生成の試験を `ai-chat-server` の `the_frontend_table_of_the_chat_tools` と書くが、そのクレートと試験はこのリポジトリに無い (grep で 0 件)。

### 2.10 試験

- 本物の Chromium の試験は `apps/backend-rs/src/services/browser/tests.rs` (12 個)。環境変数 `RAG_TEST_CHROMIUM` が無いと**黙って飛ばす** (L10-L13 `chromium()`)。ホストには `/home/<利用者名>/claude-tmp/chs/chrome-headless-shell-linux64/chrome-headless-shell` がある (2026-12-11 に見た)。
- 道具の言葉とカードは `bh` の `mod tests` (L1120-) の純粋な単体の試験。

## 3. 依頼の中の「足りない点」の確かめ

依頼に挙がった点を、上の事実と突き合わせた。

| 挙がった点 | 確かめた結果 |
| --- | --- |
| アクセシビリティの木が無い (平らな CSS の一覧・最大 120・本文が別) | その通り (§2.1) |
| SPA のクリックの処理・`cursor:pointer` を見落とす | その通り (コードから読んだ、§2.1)。Playwright は `cursor:pointer` と出来事を受ける要素に ref を付ける |
| 役割が足りない | その通り (§2.1 の `wanted` に無い役割) |
| 操作の後にページの状態を返さない (snapshot の往復が増え、番号が振り直される) | その通り (§2.3)。Playwright 0.0.87 は全体をファイルに書き、小さい差分だけを本文に入れる |
| ref が安定しない | その通り。加えて、振り直しの後の古い番号は別の要素を押しうる (§2.1) |
| カードが「要素「e3」をクリック」だけ | その通り (§2.8) |
| file_upload・fill_form・tabs・resize・時間の待ちが無い | その通り (§2.7)。tabs は方針で行わない、resize は画面の大きさで組む作りと関わる |
| click にダブル・右・修飾キーが無い、type に 1 文字ずつが無い | その通り (§2.5) |
| 操作の前に待たない | その通り (§2.2) |
| コンソールと通信は最初の呼び出しから記録 | その通り。方針 (L7) |
| (依頼に無かった) ダイアログの知らせが消える | コードから読んだ (§2.4)。カードの前と実行の前の `Tab::page()` が取り出して捨てる |
| (依頼に無かった) confirm を断ったと言わない・ダイアログは最後の 1 つだけ | その通り (§2.4) |
| (依頼に無かった) ファイルの選択が黙って消える | その通り (§2.4) |
| (依頼に無かった) セレクタが複数に当たっても最初の 1 つを押す | その通り (§2.1)。Playwright は「1 つに決まる」まで待つ ([D] L12) |
| (依頼に無かった) HTTP の状態を返さない | その通り (§2.3)。Playwright は 2xx 以外を `### Page` に出す |
