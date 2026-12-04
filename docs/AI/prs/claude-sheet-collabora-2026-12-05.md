# 表計算を AI と一緒に編集する道具 (ClaudeSheet、2026-12-05)

チャットに表計算の道具を 2 つ足した。どちらも、利用者が Collabora で開いている文書を、開いたまま読み、直す。
判断は `claude-sheet-collabora-2026-12-04.md` (plan、A-2)、事実は同じ名前の research にある。PPTX は後に回した
(`claude-sheet-collabora-remaining-2026-12-05.md`)。

## 形

サーバーの道具が、coolwsd に **2 人目の編集者** として WebSocket でつなぐ (A-2)。画面を開いていなくても動く。
開いている画面には、直した所がそのまま出る。保存は今の WOPI の道 (PutFile) を通る。

- `services/office_socket.rs` (新): coolwsd の画面の取り決めの小さな客。
  - `OfficeView::open` は、`coolclient 0.1` と `load url=…` を送り、`status:` を待つ (60 秒)。
  - 命令は `uno`。読むのは `gettextselection`、保存は `save dontTerminateEdit=1 dontSaveIfUnmodified=1` (答えは `unocommandresult`)。
  - `status:` からシートの名前と使っている範囲を読む (`parse_status`)。選んだ範囲のタブ区切りを表に戻す (`cells_of_text`、引用符も)。
  - 答えを待つのは 1 つにつき 20 秒。
- `api/wopi.rs`: `OfficeViews` が `OfficeDocuments` (道具の側の trait) を実装する。
  - WOPISrc は `wopi_callback_base()` から作る。トークンはログインのセッションなしで、`ai: true` を付けて署名する (`sign_claims`)。
  - つなぐ先は Collabora の上流の候補 (`collabora_upstream_candidates`、`pub(crate)` にした) を順に試す。http は ws、https は wss に替える。
  - CheckFileInfo は `ai` の付いたトークンに、利用者の名前を `AI (<名前>)` で返す。開いている画面の編集者の一覧に、AI が別の人として出る。
  - `build_router` で `state.chat.office` に入れる (`page_server` と同じ配線)。
- `ai_chat/sheet_tools.rs` (新):
  - `sheet_read`: シートの一覧と、範囲の値と式を返す (`=式 → 値`)。範囲を省くと、値のある範囲 (200 行 × 40 列まで)。
    値を読み、`.uno:ToggleFormula` で式を読み、戻す。
  - `sheet_edit`: 確認のカードを出してから直す。
    - 引数は `cells` (`at`+`values`)・`clear`・`bold`・`not_bold` (どれも範囲の並び)・`add_sheets`。順は シートを足す → clear → cells → bold・not_bold。
      はじめは 1 つの直しに 5 つの欄 (`at`・`values`・`range`・`clear`・`bold`) を持たせていた。dev のモデルは太字を `{"range": "E1", "values": …}` と書き、
      `bold` を一度も渡さなかったので、欄ごとに並びを分けた。
    - 式の引数の区切りは `;` に替えて打つ (`native_separators`。文字列・シート名・`{…}` の中は替えない)。利用者の画面 (`ja`) が開いていると、
      道具の `en-US` の view でも `,` は通らない (`=ROUND(D2*1.1, 0)` が Err:509、`=SUM(1,2)` が #NAME?)。`;` はどの場合も通った。
      `{"typed": "=…"}` の式も同じに替える。
    - 値の解釈: `null` はそのまま、`""` は空、真偽と数はそのもの、`=` で始まる文字は式。それ以外の文字は前に `'` を付けて文字のまま入れる
      (`00123`・`1-2` が数や日付に化けないため)。`{"typed": …}` は打ったとおり。
    - 流れ: 読み取り専用を断る → 保存して待つ → 写しを取る (`backup_inode_file`) → 直す → 直した所を読み返す → 保存して待つ。
    - 答え: 読み返した値と式、行った書式 (「行ったこと: E1 を太字にする」)、出た式の誤りとその意味 (`FORMULA_ERRORS`: Err:522 は循環参照など)。
      引数が誤りで断ったときは「この呼び出しでは何も直していません」と形の例を添える (断られた呼び出しを「半分済んだ」と答えたため)。
    - カードに `writes: [path]` が付くので、場所の許しと定期実行の判定はファイルの書き込みと同じ。カードの前に書き込みの権限を見る。
    - 同じファイルへの直しは、ファイルの uuid ごとに 1 つずつ (`KeyedLocks`)。
  - 上限: 直しは 1 回に 100 件、セルは 2000、読むのは 8000 セル。1 回の呼び出しは 120 秒。
  - 拡張子: xlsx・xlsm・xls・ods・fods・csv。
- 画面 (`fileToolLabels.ts`): 案内の組「表計算」に 2 つを足した (`sheet_read` は読む、`sheet_edit` はファイルを変える)。
- 依存: `tokio-tungstenite 0.24`。

## 一緒に読み込む道具 (`loads_with`)

dev のモデル (Gemma4-E4B) は、`sheet_read` だけを読み込み、直すつもりの所で `sheet_read` を 4 回呼んで止められた
(「まず E1 を設定します」と書いてから読む)。`sheet_edit` の定義が要求に無かったので、呼べる形が `sheet_read` しか無かった。

- 契約の `HostToolSpec` と `ToolDef` に `loads_with` を足した。`ToolSet::load_with` が、読み込んだ道具と一緒に、名前の挙がった道具も読み込む。
  `tool_search` の答えには両方の説明と案内が出る。名前で直に呼んだときも同じ。
- 確認のカードのあとのターン (`load_called`) も一緒に読み込む。`sheet_read` のカードを許したあとのターンが `sheet_read` だけを読み込み、
  モデルは `sheet_edit` のつもりで `sheet_read` を呼び続けた (確認を求めるモードで見つけた)。
- `sheet_read` と `sheet_edit` は互いを挙げる。
- `hostTools.generated.ts` を作り直した。

## ついでに直したもの (#26・#29 の番人)

12-04 の #26・#29 の直しで、fs の番人の試験が 3 つ落ちていた。

- チャットのファイルの一覧 (`lib.rs` の `FILES`) に `album_tools`・`share_tools`・`sheet_tools` を足した。
- アルバムの名前・説明・写真の並びを整える 3 つの関数を、`api/photos/albums.rs` から `services/sharing.rs` へ移した (道具が api を読んでいた)。
- `services/sharing.rs` の `now_secs` を消し、`common::util::unix_now_secs` を使う。

## 確かめたこと

- 試験: `office_socket` 3 つ・`sheet_tools` 5 つ (式の区切りを含む)・`tool_set` の一緒に読み込む 1 つ。fs の番人。契約の型の書き出し。
- dev (ログインあり、e2e-admin) で、本物のモデルのターンを通した: 下の「dev の通し」。
- 利用者の目での確かめは user-actions の U32。
- 読み取り専用のファイルは試していない (`claude-sheet-collabora-remaining-2026-12-05.md` の段 0)。

## dev の通し

dev (ログインあり、e2e-admin、モデルは dev の既定の Gemma4-E4B) で、試験の xlsx を利用者の画面 (Chrome、Collabora を `ja` で開く) に開いたまま、
チャットに「`sheet_read` で読んでから、`sheet_edit` で E1 に「税込」、E2〜E4 に小計の 1.1 倍を四捨五入した式を入れ、E1 を太字に」と頼んだ。
直すたびに dev を入れ直して、7 回通した。

| 回 | 起きたこと | 直したこと |
| --- | --- | --- |
| 1・2 | `sheet_read` だけを読み込み、それを 4 回呼んで止められた | `loads_with` |
| 3 | `sheet_edit` を呼んだが、太字を `{"range": "E1", "values": …}` と書いて断られ、「E1 から E4 まで入れた」と答えた | 断りに「何も直していません」と形の例 |
| 4 | 同じ形を 9 回続けた | 引数を `cells`・`bold`・`clear`・`not_bold` に分けた |
| 5 | 書けた。E1 は太字。式は `ROUND(D2*1.1, 0,0)` と保存され Err:509 | 区切りを `;` に。利用者の画面が開いているときだけ起きることを、socket と画面で確かめた |
| 6 | E2 に `=ROUND(E2*1.1; 0)` (自分を指す) を書き Err:522。繰り返した | 誤りの意味を答えに書く |
| 7 | **1 回の呼び出しで全部通った。** E1「税込」(太字)・E2〜E4 `=ROUND(D2*1.1; 0)` → 396・440・660。保存したファイルにも同じ式と値が入り、利用者の画面にもそのまま出た。編集者の一覧に「AI (e2e-admin)」 | |

ここまでは、どれもフルアクセス (`permission_mode: full`) で通した。カードのクリックの道は、次の通しで確かめた。

**確認を求めるモード (`ask`):** 画面と同じ要求 (`/ai/operations/execute` に `operation`、続けて `operation_followup` と `hidden_user_message` のターン) で、カードを順に許した。

| 回 | 起きたこと | 直したこと |
| --- | --- | --- |
| 1 | `sheet_read` のカード (dev の AI-Router は読み取りも確かめる) を許すと、次のターンで `sheet_read` のカードがまた出た。3 回続いた。比べに `list_files` で同じことをすると、許したあとに答えた | `load_called` も一緒に読み込む |
| 2 | `sheet_read` のカード → 許す → `sheet_edit` のカード (「4 セル」) → 許す → 書いて保存し、答えた。保存したファイルに E1「税込」(太字)・E2〜E4 の式と 396・440・660 | |

5 回目と 6 回目では、モデルが誤った結果のあとに「できました」と書いた。道具の答えは誤りを言っていたので、これはモデルの側の問題として残す。
