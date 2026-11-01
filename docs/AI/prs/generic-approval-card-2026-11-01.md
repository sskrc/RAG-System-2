# 汎用の確認カードと、種類ごとの描き方の登録 (段 F4、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/open/ai-router-2026-11-01.md) の F4 (設計は §7 のカードの形)。
前の段は [host-tools-contract-2026-11-01.md](host-tools-contract-2026-11-01.md) (B3a、カードの型 `ApprovalCard`)・[files-as-host-2026-11-01.md](files-as-host-2026-11-01.md) (B3b、今のカードに `host_call` を足した形)・[chat-host-2026-11-01.md](chat-host-2026-11-01.md) (F1、`ChatHost`)・[chat-transport-2026-11-01.md](chat-transport-2026-11-01.md) (F3)。

**RAG-System のカードの見た目は変えていない。** 変わったのは、カードの本文を誰が描くかだけ。

## 何を変えたか

確認待ちのカードは、見出し (「実行確認が必要です」)・本文・ボタン (実行・常に許可・却下) の 3 つで出来ている。見出しとボタンはチャットのもので、どのカードも同じ。本文は次の順で決まる。

1. アプリが `ChatHost.cardKinds` (種類 → 描く部品) に登録した描き方。引く名前は、アプリのカード (サーバーの種類 `host_tool`) ではアプリが付けた `ApprovalCard::kind`、サーバー自身の確認待ち (編集・移動・MCP など) ではその操作の `kind`。
2. 登録が無ければ汎用の描き方: `title` (太字)・`summary`・`preview` を `format` で描き分ける。

| 何 | どこ |
| --- | --- |
| カードの殻 `ApprovalCardView` (見出し・本文・ボタン) と汎用の本文。`ToolTraceView` の `renderOperationCard` を移した | `AIChat/ApprovalCard.tsx` |
| 本文の部品: 一行の概要・警告・対象・差分 (`DiffPreview`)・引数 (`ArgumentsPreview`)・文字 (`TextPreview`)・Markdown (`MarkdownPreview`)。長い中身を畳む仕組みは 1 つ (8 行か 800 文字から先) | `AIChat/CardBlocks.tsx` (+ `.module.css`) |
| `cardOf` (操作が持つカード。サーバーが前から作っていた形 `preview.summary/diff/arguments` は同じ形に作り直す)・`cardKindOf`・`maskedJson`・秘密らしいキーの語 | `AIChat/cardPreview.ts` |
| `ChatHost.cardKinds`・本文が受け取るもの `ChatCardBodyProps` | `AIChat/chatHost.ts` |
| 畳みの状態 `useOpenPanels` を単独のファイルに | `AIChat/openPanels.ts` |
| RAG-System が自分の操作の種類を登録 (ファイルのツール・MCP・生成・ytdlp・読みの確認など)。本文は今のカードの描き方そのまま | `RagSystemChat/ragCardKinds.ts`・`OperationCardBody.tsx`・`useRagChatHost.ts` |
| 訳 `chat.operations.content`・`hideContent`・`hiddenValue` (ja・en) | `locales/*/translation.json` |
| `docs/AI_Chat.md` に画面でのカードの描き方 | `docs/` |

### `preview` の 4 つの形 (汎用)

- `diff`: 差分。`+`/`−` の行数つき (ファイルの見出し `+++`・`---` は数えない)。8 行から先を畳む。
- `markdown`: 返事と同じ Markdown。画像はチャットが読み込んでよい所のもの (`useChatPictures`) だけで、アプリが何を書いても外の画像は読まない。
- `json`: 「送る引数」として。**キーの名前に `secret`・`token`・`password`・`passwd`・`api_key`・`apikey`・`api-key`・`authorization`・`cookie`・`session`・`credential`・`client_secret` を含む値を `[伏せ字: N 文字]` (en は `[hidden: N chars]`) に伏せる**。MCP のカードが前から行っている決まり (サーバーの `is_secret_key`) と同じ語で、`cardPreview.test.ts` が `mcp.rs` を読んで語の一覧が同じことを見ている。入れ子・配列にも効き、サーバーが伏せた値は二重に伏せない。JSON でない本文、伏せるキーが無い本文は、書かれたまま。
- `text`: 書かれたまま。

## 判断

- **本文だけを登録にして、見出しとボタンはチャットに残した。** カードは「どのアプリが描いても同じ手順で答える」もの。ボタンまで登録にすると、「常に許可」の鍵 (`alwaysAllowKey`)・実行中の表示・親のカードで答える子のカードの扱いをアプリごとに作り直すことになる。
- **登録の無い種類が、サーバー自身の古い形 (`preview`) で来ても描ける。** `cardOf` が同じ形に作り直す (本文は概要と差分か引数)。RAG-System は種類を全部登録するので、この道は使わないが、サーバーが新しい種類を足して登録を忘れても、概要と差分は出る。
- **RAG-System の登録は `CHAT_TOOLS` の全部の名前 + サーバーが別の名前で付ける 6 つ。** 操作の種類は、ほとんどがツールの名前 (`edit_file_replace` など) で、`mcp_call`・`read_tool`・`web_search`・`http_request`・`task_delegate`・`code_sandbox_save` だけがツールの名前でない。`host_tool` は登録しない (アプリのカードは、アプリが付けた `kind` で引くため)。試験が両方を見ている。
- **`host_tool` に種類が無いカードは、汎用で描く。** 「常に許可」の鍵は、`host_tool` だけでは空 (全アプリの全ツールを通してしまうので。`mcp_call` と同じ扱い)。サーバーは必ず `host:<id>:<鍵>` を付けるので、実際には鍵が出る。
- **MCP の「常に許可」の説明 (このツールだけ) はチャットの殻に残した。** MCP は AI-Router 側の組み込みで、アプリの登録ではないため。
- **`styles.operationTarget` の取りこぼし。** カードの CSS を新しいファイルに移したとき、済んだカードの行 (`renderOperationOutcome`) が移した規則の名前を 1 つ使い続けていた。CSS Modules では、無い名前は `undefined` になって型にも出ず、`overflow-wrap` が変わった (e2e の比較で見つけた)。部品に置き換え、`src/__tests__/cssModuleClasses.test.ts` (チャットの 2 フォルダで、`styles.名前` が CSS に有ること) を足した。

## A6 の積み残し

[chat-mcp-connections-2026-11-01.md](chat-mcp-connections-2026-11-01.md) の「カードを押した画面は、再読み込みするまで、置いたファイルを描かない」を直した。`useOperationApprovals` が実行の答えの `generated` (結果の直下、無ければ `operation_result` の中) を読み、カードの行の `generated` に入れる。カードの行は `generated` の添付を描く (`renderGeneratedFiles`) ので、押した直後に MCP の画像が出る。`filedBy` を試験した。

## 試験

- `tsc -p tsconfig.app.json --noEmit` 0 件・`eslint src/components/AIChat src/components/RagSystemChat` 0 件。
- `vitest run` の関係する所 (`src/components/AIChat`・`RagSystemChat`・`src/__tests__`・`src/theme`) が通る。新規:
  - `genericCard.test.tsx` (15): 汎用の 4 つの形 (差分は行数つき・Markdown は見出しと太字・text は書かれたまま・JSON は秘密のキーを伏せる)・長い中身の畳みと開き (text と diff)・チャットのボタンが答える (常に許可はアプリの鍵)・アプリが登録した種類が汎用に勝つ (欄 `fields` も受け取る・見出しとボタンはチャットのまま)・登録していない種類は汎用・`host_tool` への登録は引かれない・`constructor` のような名前を種類として引かない・サーバー自身の種類は操作の `kind` で引く・畳みの場所が済んだ行と同じ・登録の無い古い形も描ける。
  - `cardPreview.test.ts` (11): `cardOf`・`cardKindOf`・`diffLineCounts`・伏せ字 (入れ子・配列・文字でない値・二重に伏せない・JSON でない本文)・語の一覧がサーバーと同じ・大文字小文字。
  - `ragCardKinds.test.tsx` (5): 登録の中身 (`CHAT_TOOLS` の全部とサーバーの別名)・編集・削除の警告・前からの MCP のカードの 2 件 (引数が出る・畳む)。`approvalCard.test.tsx` から移した。
  - `operationApprovals.test.ts` (2)・`cssModuleClasses.test.ts` (1。取りこぼしの再現で落ちることを確かめた)。
- 全件の `vitest run` で落ちるのは、前から落ちる `styleConventions.test.ts` の `PersonDetailView` 3 か所 (範囲外) と、負荷で時間切れになる試験 (`modalDialogs`・`breakpoints`・`cssLayers`・`voxParser`・`kicadPcbLayers`。単独で流すと通る)。

## 画面の前後の比較 (e2e)

`e2e/build.sh` で前 (`ad9b13d2`) と作業ツリーを別々に作り、チャットの場面 21 (暗い・明るい) を撮って `compare.mjs` で比べた (API は模擬)。

- 確認待ちのカードの場面 `ch-ops` (編集の差分・MCP の引数・削除の警告・実行中・済んだ行・子のカード) は 0 差。`ch-trace`・`ch-thread`・`ch-question` も 0 差。
- 残った差は、スクロールバーのつまみの位置 (`ui-oscroll-thumb`) だけで、`ch-embedded`・`ch-embedded-drawer`・`ch-question-mobile` に出る (前から出る揺れ)。
- 模擬の API の種類 2 つを実物に合わせた (`ch-ops` の `edit_file` → `edit_file_replace`)。実物のサーバーに `edit_file` という種類は無い。前後の両方に同じ台本を使っている。
- 新しい場面 `ch-generic-cards`・`ch-generic-cards-mobile`: アプリのツールのカード 4 枚 (差分・Markdown・JSON・畳んだ長い文字) を撮り、目で確かめた (秘密のキーは伏せ字・長い文字は 8 行で畳み、押すと全部)。台本は `ch-generic-cards` が、秘密の値が画面の文字に出ないことも見る。
- 台本 `chat` (`e2e/checks.mjs`): 確認待ちのカードの台本 `approvals` (実行・却下・続きの返事) を含め、`give-back` 以外が通る。`give-back` は HEAD でも落ちる (F2 の prs にある、範囲外)。

## 残したこと・気づいたこと

- アプリのカードを画面で実際に出す道 (呼び手をつなぐ HTTP) は、R6 (ターン API) 以降。いまの画面に出るのは、前からのカードだけで、汎用の描き方は試験と新しい場面で確かめた。
- ファイルのカードの `kind` (`write_file` など) は、サーバーがアプリのカードの `kind` にも同じ綴りで出す (B3b)。F6 で部品をパッケージにするとき、`ragCardKinds.ts` はアプリ側 (RAG-System) に残り、`OperationCardBody` が使う部品 (`CardBlocks`) はパッケージが出す。
- 汎用の描き方は、済んだ後の行 (`renderOperationOutcome`) を持たない。済んだカードの行には、概要と対象だけが出る (サーバーの結果が `summary` を持つ)。呼び手が `data` で何を言うかが決まったら見直す。
