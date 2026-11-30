# 道具は全部、必要なときに読み込む (ブラウザを開いている会話だけ、その主な道具を最初から) (2026-11-30)

調査は `chat-http-image-context-separation-2026-11-30.md` (research) の 2、決めと段は同じ名前の plan の C1・D1〜D3。
D4 (dev で 1 ターン目のトークン数を比べる) は残っている。

## 決まり

利用者の決め (11-30): ローカルの AI が前提なので、道具は基本的に全部、必要なときに読み込む。あわせて案 a: ブラウザを開いている
会話では、ブラウザの主な道具を最初から渡す。

- **道具は全部、後で読み込む。** 例外は `tool_search` と、アプリがそのターンだけ最初から渡すと言った道具 (`up_front`)。
  道具が自分で「後で読む・読まない」を言う旗は無くした。
- 読み込む前の道具は、システムプロンプトの一覧の 1 行 (説明の最初の文、90 字まで) だけで知られる。読み込むのは今までどおり
  `tool_search` か、名前で呼んだとき (その場で読み込み、「次の呼び出しから使える」と再試行できる失敗で返す)。
- 道具の案内の行は、最初から渡す道具のものだけをアプリが規則 (`rules`) に置き、ほかは道具の下 (`tool_guides`) に置く。
  `tool_guides` はモデルが `tool_search` で読み込んだときに読む。
- 最初から渡すのは、ターンの初めにその会話のページがブラウザに開いているときの、ページを操作する 10 の道具
  (`browser_navigate`・`snapshot`・`click`・`type`・`scroll`・`press`・`select`・`history`・`wait`・`handoff`) だけ。

## 変えたこと

### 取り決め (`ai-host-contract`)

- `HostToolSpec::defer` を `up_front: bool` にした (既定 false、false のときは書かない。TS では `up_front?: boolean`)。
  道具の事実でなく、そのターンのアプリの言い分。
- `ToolDef::defer: Option<bool>` を `up_front: bool` にした。
- `AppRules::within_limits` の `tool_guides` の数の上限を、行数の上限 (32) から、要求が持てる道具の数 (`MAX_HOST_TOOLS`、128) にした。
  案内は道具ごとで、最初から渡さない道具は全部そこに案内を持つ (ページを閉じた会話で 37 になり、32 では要求が断られる)。

### ハーネス (`ai-harness`)

- `ToolSpec::defer` を消した (`run_code`・`http_request`・`create_simulation`・`update_simulation`・`design_create`・
  `design_update`・`task` の `defer: true` と、`row()` の既定)。
- `tool_set::starts_deferred` は `def.name != tool_search && !def.up_front` の 1 つ。`ToolIndex` を引かなくなった。
- `ToolSet::guide_lines(name)`: 読み込んだ道具の案内。表の行がある道具はその `guide` とアプリの `tool_guides`、行が無い
  アプリの道具 (呼び手の道具) は `tool_guides`。前は `tool_search` の答えが行のある道具の案内しか出さず、ブラウザの後で読む道具や
  予定の道具の `tool_guides` はモデルに届いていなかった。
- システムプロンプトの案内は、ターンの初めに読み込んである道具 (`tool_search` と最初から渡す道具) について `guide_lines` で出す。
- `tool_set::first_sentence`・`cut_summary` を足した (D3 の試験が使う)。
- モジュールの説明 (`tool_set.rs` の先頭) を新しい決まりに書き直した。

### アプリ (`fs`)

- `FileToolFacts::defer` (`save_chat_files` の `true`)、`BrowserTool::host_spec` の `defer`、予定の道具の `defer: true`、
  メディアの道具 (`turns/media.rs`) の `defer: true` を消した。
- `chat_turn::app_rules`: 道具の種類ごとの分岐をやめ、渡す道具ごとに `up_front` なら規則、そうでなければ `tool_guides` に
  案内を置く 1 本にした (`guide_of` がファイル・ブラウザ・メモリー・予定の案内を名前で引く)。
- D2: `chat_turn::run` で、予定の道具を外した後、`app_rules` の前に、`Browsers::has_page(uid, 会話)` を見て
  `browser_host::give_up_front` を呼ぶ。`has_page` は新しく足した読むだけの問い (ブラウザを起動しない。`page_url` は
  `Tab::page()` を通り、ページのダイアログを取り去ってしまうので使わない)。`BrowserTool::browses()` が主な 10 の道具。
- `turns/capabilities.rs`: 組み込みの道具は `tool_search` 以外どれも後で読むので、`tool_search` を出すかは「ほかに何かあるか」だけ。

## 最初の文を直した道具 (D3)

全部の道具の最初の文が空でなく 90 字以内であることを試験にした (ハーネスの `every_built_in_tool_is_named_by_a_whole_first_sentence`、
アプリの `every_tool_is_named_by_a_whole_first_sentence`: ファイル・ブラウザ・メモリー・予定・メディアの全部)。落ちた 3 つを直した。

| 道具 | 前 | 後 |
| --- | --- | --- |
| `update_simulation` | 既存の create_simulation / update_simulation で出した HTML ページを差分編集し、新しいプレビューとして出し直します (200 KB まで)。(92 字) | 「既存の」を取った (89 字) |
| `browser_press` | キーを押します (Enter・Escape・Tab・ArrowUp/Down/Left/Right・…・Control+A のような組み合わせ)。(124 字) | 開いているページでキーを押します (Enter・Escape・矢印・Control+A などの組み合わせ)。キーの一覧は次の文へ |
| `browser_preview_html` | design_create / design_update / create_simulation / update_simulation で作成した HTML をブラウザのページで開き、…(118 字) | 作成したデザインやシミュレーションの HTML をブラウザのページで開き、レイアウト確認用のスクリーンショットを返します。4 つの道具の名前は次の文へ |

## 大きさ (試験の手伝いで 1 ターンを流して数えた。アプリがエンジンに渡すもの)

| 中身 | 前 | 後 (ページを閉じた会話) | 後 (ページを開いた会話) |
| --- | --- | --- | --- |
| アプリの道具で定義を最初から送るもの | 29 個・15,786 字 | 0 | 10 個・4,447 字 |
| アプリの道具の一覧の行 | 13 個・705 字 | 42 個・2,113 字 | 32 個・1,506 字 |
| アプリの規則 (`rules`) | 30 行・4,663 字 | 3 行・558 字 | 13 行・2,037 字 |
| ハーネスの組み込みで定義を最初から送るもの | 4 個 (`web_search`・`todo_write`・`ask_user`・`tool_search`) 2,810 字・案内 578 字 | `tool_search` 371 字 (ほかの 3 つは一覧の行 132 字) | 同じ |
| 合計 (上の 4 行) | 約 24,500 字 | 約 3,200 字 | 約 8,500 字 |
| `tool_guides` (エンジンに渡し、読み込んだときだけモデルが読む) | 14 道具・4,484 字 | 37 道具・8,589 字 | 27 道具・約 7,100 字 |

このほかに、ハーネスの決まった文、後で読むハーネスの道具の一覧の行 (`run_code`・`task`・`http_request`・`create_simulation` ほか、
スイッチ次第)、メディアの道具の一覧の行 (19 個・986 字) が入る。これは前と変わらない。トークン数は D4 で dev の会話で比べる。

## 試験と番人

- 前の「最初から渡す道具」を確かめていた試験を、新しい決まりに直した (消していない)。
  - `fs_host::the_rules_guide_the_tools_offered`: 本物の `FsHost::tools()` (ファイル・ブラウザ・メモリー・予定、写真の検索も入り) で、
    ページを閉じた・開いた両方について、`within_limits`、写真の検索・編集・メモリー・予定・`browser_pdf` の案内が `tool_guides` にあること、
    `browser_click` の案内がページを開いたときだけ規則にあること、規則の行数がアプリの 2 行 + デザインの 1 行 + 主な道具の行であること。
  - `fs_host::the_app_offers_the_files_tools_with_the_facts_of_the_rows`: どの道具も自分では `up_front` でない。
  - `chat_turn_tests`: 1 ターンの要求に `up_front` の道具が無く、`read_file`・`browser_click` の案内が `tool_guides` にあり、
    `app_prompt` が `within_limits`。メモリーの案内は `tool_guides`。
  - `prompt::the_prompt_guides_the_tools_offered`: 道具は 1 行で名前が出て案内は出ない。`up_front` の道具は案内がプロンプトに出る。
- ハーネスの試験で、道具をすぐ呼ぶ台本は、試験のアプリ (`FakeFiles`・メモ・棚) が道具を `up_front` で渡すか、台本の先に
  `tool_search` を置くか、試験の中で `ToolSet::load` するように直した。
- 新しい試験: 読み込んでいない道具を名前で呼ぶと読み込まれ、同じ呼び出しをもう一度すると動く (ループを通して。`host_tools`)。
  `tool_search` で読み込んだ呼び手の道具に、アプリの `tool_guides` が付く。

## D5: 名前で呼んだ道具は、読み込んでそのまま走らせる (同じ日の後から)

- 前は、読み込んでいない道具を名前で呼ぶと、読み込んで「もう一度呼んで」と再試行できる失敗で返していた (`ToolSet::check`)。
  ほとんどの道具が後で読み込むようになって、これがほぼ全部の道具の最初の 1 回に当たる (`failed_calls` に入る・「同じ引数で繰り返すな」と
  食い違う・`ask_user` が 3 回目でカードになる・案内が出ない。事実は research の 4)。
- 今は、名前で呼ばれた道具は読み込んで、その呼び出しをそのまま走らせる。引数が合うかは、読み込み済みの道具と同じく道具が判断する。
  `ToolSet::check` は、このとき道具の案内の行 (`ToolSet::guide_lines`、ハーネスの表の道具もアプリの道具も) を返す。ループはそれを
  呼び出しの id で覚え (`AgentLoop::loaded_guides`)、その結果をモデルに渡すメッセージの `tool_result.guide` に入れる
  (`tool_result_message_with_guide`)。定義は次の段から送る (今までと同じ)。
- 確認のカードで止まった呼び出し (`StepEnd::Pending`) は、結果のメッセージを作らないので案内は付かない。カードに答えた後のターンは、
  道具を最初から読み込んでいる (`load_called`)。
- 試験: `calling_a_tool_not_loaded_loads_it_and_lets_the_call_run`・`a_tool_called_by_name_before_it_is_loaded_runs_at_once_with_its_guide`
  (1 回目で走り、失敗の出来事が無い)・`the_call_that_loaded_a_tool_carries_its_guide`・アプリの案内が名前で読み込んだときにも返ること。
  harness 294 件・fs 1,646 件、clippy 0 件。

## 確かめたこと

- `cargo clippy --workspace --all-targets -- -D warnings` 0 件。
- `cargo test -p ai-harness --lib` 293 件 (前 291、足した 2 件)。`cargo test -p fs --lib` 1,646 件・1 ignored (前 1,645、足した 1 件)。
  `cargo test -p ai-host-contract --features ts` 29 件 (`hostTools.generated.ts` を書き直した)。
- `turn.generated.ts` は作る試験がもう無い (手で保つ) ので、`AppRules::tool_guides` の説明を手で合わせた (直した後に contract の試験 29 件をもう一度流した。`guards.rs` がこのファイルを読む)。
- 画面: `tsc -p tsconfig.app.json --noEmit` 0 件、`vitest run src/chat` 907 件。
- 本物のモデルではまだ試していない (D4)。
