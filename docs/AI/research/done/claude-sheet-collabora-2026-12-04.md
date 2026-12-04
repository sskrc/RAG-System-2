# 表計算を AI と一緒に編集する (ClaudeSheet) の下調べ (2026-12-04)

利用者の依頼 (2026-12-04): ClaudeSheet の機能が欲しい。Collabora Office をうまく使いたい (検討段階)。
pptx などの編集は、デザインの道具に読み込んで、そこで AI が編集したほうがよさそう。
同じ望みは 11-29 にも出ている (`chat-attachments-documents-office-2026-11-29.md`)。

ここには今の作りの事実だけを書く。直し方の判断は `claude-sheet-collabora-2026-12-04.md` (plan)。

## Collabora とのつなぎ

- 版は CODE `26.04.4.1.1` (`setup/host/10-settings.sh`)。
- WOPI は `api/wopi.rs` にある。フォルダのファイルは、権限があれば書ける。チャットのファイルは
  `chat_<添付 id>` で開き、いつも読み取り専用 (`id が版そのもの` のため)。
- 画面は `DocumentPreview.tsx` の iframe (`cool.html?WOPISrc=…`)。
- **Collabora の postMessage の API (`Send_UNO_Command`・`CallPythonScript`・`Action_*`) や UNO を、
  コードから使っている所は無い。** AI が開いている文書を外から操作する道は、今は無い。

## Collabora の中の AI (11-29 から)

- Collabora 26.04 の組み込みのアシスタントを、`api/office_ai.rs` が AI-Router へ中継している
  (`/api/wopi/ai/v1/chat/completions`・`/v1/images/generations`)。
- 鍵はサーバーに 1 つ (`AI_OFFICE_KEY`)。利用者は 1 人 (`rag-office-assistant`) として数える。
  利用者ごとの鍵は、`UserPrivateInfo` に置いても届かなかった。
- 道具は Collabora 自身のもの (`extract_document_structure`・`transform_document_structure` ほか)。
  呼ぶたびに画面で利用者が許す。流しながらの返事はしない。
- 11-29 に dev で確かめた。xlsx の数量を書き換え、D 列に見出しと式 (`=B2*C2`) を足して WOPI で保存できた。
- RAG-System のチャット (道具・メモリー・場所の許し・記録) とは別物。会話も、承認の仕組みも共有しない。

## チャットの道具と表計算

- **読む:** `document_text.rs` は xlsx・ods の XML から文字だけを抜く。セルの番地や表の形は残らない。
  `view_file` は頁の絵にする。CSV は文字として読む。
- **書く:** `run_code` (gVisor の中の Python。openpyxl・pandas・python-pptx・python-docx がある) だけ。
  出力は新しいファイルになる。開いているファイルをその場で直す道具は無い。式は openpyxl では計算されない。
- Rust の側に表計算の crate (calamine・umya・rust_xlsxwriter) は無い。

## デザインの道具と PPTX

- **読み込み: 無い。** `design_create`・`design_update` は、モデルが書いた HTML だけを受ける。
- **書き出し: ある** (`design/export.rs`)。1 枚を 1 スライドにし、文字は直せる文字の枠として、
  文字を抜いた絵の上に重ねる (`design-export-editable-pptx-2026-11-30.md`)。図形は PowerPoint の図形にならない。

## dev で確かめたこと (2026-12-04・05)

試験の xlsx (`claude-sheet-spike-2026-12-04.xlsx`、4 行 4 列、D 列は `=B2*C2` ほか) を e2e-admin で dev に置き、
`DocumentPreview.tsx` と同じ形の iframe をアプリのページの中に開いて確かめた。終わったあと、ファイルは消した。

### Collabora の受け口

- 親からの postMessage は、送り主が親のページと同じオリジンなら受ける (`_allowMessageOrigin`)。
  アプリと Collabora は同じオリジンで開いているので、CheckFileInfo に `PostMessageOrigin` を足さなくても届く。
- 受ける `MessageId` は 50 ほど。編集に使えるのは `Send_UNO_Command`・`Action_Save`・`Action_Copy`・`CallPythonScript`。
- **`CallPythonScript` は使えない。** CODE の像には `share/Scripts/python` も Python (pyuno) も無い。
- `Send_UNO_Command` には、命令ごとの結果は返らない。

### 1. 命令でセルに値・式を入れられるか: 入れられる

- `.uno:GoToCell` (`ToPoint`) と `.uno:EnterString` (`StringName`) で、数 (`C3` を 10 に)・文字 (`A5` に「合計」)・
  式 (`D5` に `=SUM(D2:D4)`) が入った。式はすぐ計算し直された (`D3` は 800、`D5` は 1760)。
- 範囲を選んで `.uno:Bold` を送ると、見出しの行が太字になった。
- 歓迎の画面が出たままでも、命令は通る。

### 2. 範囲の値を読む方法: 2 つある

- **保存させてファイルを読む。** `Action_Save` → `Action_Save_Resp {success:true}` が親に届き、
  WOPI の PutFile で保存された xlsx に、式 (`<f>SUM(D2:D4)</f>`) と計算済みの値 (`<v>1760</v>`) と書式の番号が入っていた。
  式も値も読める。保存のたびに版が増える。
- **選んだ範囲の中身を受け取る。** coolwsd に `gettextselection mimetype=text/plain;charset=utf-8` を送ると、
  `textselectioncontent:` にタブ区切りの値が返る (`text/html` なら書式も)。返るのは値だけで、式は返らない。
  postMessage の `Action_Copy` は、headless では `Action_Copy_Resp` が親に届かなかった (中身は同じ道で来ていた)。

### 3. 道具の結果をサーバーに返す道: 2 つある

- **画面を通す道。** 親のページには `Doc_ModifiedStatus`・`Action_Save_Resp`・`View_Added`・`Views_List` が届く。
  画面が受けてサーバーへ送り直せば返せる。ただし、今のチャットに「ターンの途中で画面の答えを待つ道具」は無い
  (`ask_user` や承認のカードは、ターンを終えてから続きのターンで答えを受ける)。
- **サーバーが自分で Collabora につなぐ道。** 画面と同じ WebSocket (`/cool/ws?WOPISrc=…&access_token=…`) に別の
  つなぎ手として入り、`coolclient 0.1` → `load url=<WOPISrc>` → `status:` を待つ → `uno .uno:GoToCell {…}`・
  `uno .uno:EnterString {…}` → `gettextselection` → `save dontTerminateEdit=1 dontSaveIfUnmodified=0`
  (`unocommandresult: {"commandName":".uno:Save","success":true}`) と送った。
  - 画面を開いたまま試した。つなぎ手が足した E 列 (見出しと `=ROUND(D2*1.1;0)` ほか 4 つ) が、**開いている画面にそのまま出た**。
    画面には、2 人目の編集者のカーソル (色違い、名前はトークンの利用者) が出た。
  - 書いて読むまで、往復 2.1 秒。保存した xlsx に式と値が入っていた。
  - この道は、Collabora の画面と coolwsd の間の取り決めで、公開の API ではない。版が変わると変わりうる
    (今は像を sha256 で固定している)。

## 道具が使う道を dev で確かめたこと (2026-12-05、plan の 2c)

dev のコンテナの中から、coolwsd (`127.0.0.1:9980`) に直に socket でつないだ。試験の xlsx を e2e-admin で置いて使った。

- **Origin:** `https://127.0.0.1:9980`・`http://127.0.0.1:9980`・Origin なし、どれでも開けた (ループバックからのつなぎ)。
- **トークン:** ログインのセッション (`sid`) の無いトークンでも、CheckFileInfo (`UserCanWrite: true`) と PutFile が通った。
- **保存の合図:**
  - 変わっていない文書に `save … dontSaveIfUnmodified=1` を送ると、`unocommandresult` が `success:false`・`result.value:"unmodified"` で約 50ms で返る (PutFile は無い)。
  - 変わった文書では `success:true`・`wasModified:true` が約 50ms で返る。ファイルの `LastModifiedTime` は、0.25 秒以内に新しくなった。
- **値の解釈 (view の言語が ja のとき):**

  | 打った値 | 入ったもの |
  | --- | --- |
  | `00123` | 123 |
  | `1-2` | 1月2日 |
  | `3/4` | 3月4日 |
  | `1,5` | 文字の `1,5` |
  | `'=literal` | 文字の `=literal` |
  | `=SUM(1,2)`・`=SUM(1;2)` | どちらも 3 |
  | `true` | TRUE |
  | `10%` | 10% |

  前に `'` を付けると、どれも文字のまま入る (`'00123` は 00123、`'2026-12-05` は文字の 2026-12-05、`'日本語` は日本語)。
- **別のシート:**
  - `.uno:Insert` (`Name`・`Index`) で「売上 2026」が足せた。
  - `.uno:GoToCell` に `$'売上 2026'.B2` や `$sheet-spike.B7` を渡すと、そのシートのセルに書けて、読めた。
- **元に戻す:** AI の view が打ったセルに、別の view (利用者の役) から `.uno:Undo` を送っても戻らなかった。AI の view の `.uno:Undo` では戻った。元に戻すは view ごとにある。
- **順番:** `uno` の命令のすぐ後に `gettextselection` を送っても、命令の後の中身が返った (待ちなしで 20 回とも、1 往復約 50ms)。
- **使っている範囲:** `status:` の `parts` に、シートごとの `lastcolumn`・`lastrow` (0 から) がある。
- **式を読む:** `.uno:ToggleFormula` の後の `gettextselection` は、式 (`=B2*C2`) を返す。もう一度送ると値に戻る。
- **読み取り専用のファイル:** 確かめていない。道具は、カードの前に書き込みの権限を見る。

### 利用者の画面が開いているときの式の区切り (2026-12-05)

socket の view だけのときは、`en-US` でも `ja` でも `,` と `;` の両方が通った (上の表)。**利用者の画面 (Chrome の cool.html、`lang=ja`) を開いたまま** 同じ式を打つと、
道具と同じ `en-US` の view でも次のようになった。

| 打った式 | 値 |
| --- | --- |
| `=ROUND(D2*1.1, 0)`・`=SUM(1, 2)` | Err:509 |
| `=ROUND(D2*1.1,0)`・`=SUM(1,2)` | #NAME? |
| `=ROUND(D2*1.1;0)`・`=ROUND(D2*1.1; 0)` | 396 |
| `=D2*1.1` | 396 |

`;` はどの場合も通った。式の文字はそのまま入るので、`gettextselection` の数式表示では、打ったとおりの `=ROUND(D2*1.1, 0)` が見える。xlsx に保存すると
`ROUND(D2*1.1, 0,0)` (値 `#VALUE!`) になった。

### dev のモデルと道具の形 (2026-12-05)

- 道具の定義が要求に無いと、モデルは定義のある道具を呼ぶ。`sheet_read` だけを読み込んだ dev のモデル (Gemma4-E4B) は、「まず E1 を設定します」と書いてから `sheet_read` を呼んだ。
- 1 つの直しに欄を 5 つ (`at`・`values`・`range`・`clear`・`bold`) 持たせた形では、太字を `{"range": "E1", "values": [["税込"]]}` と書き、`bold` を一度も渡さなかった。
  `"bold": ["E1"]` の並びにすると、初回から渡した。
- 確認のカードのあとのターンは、道具の一覧を作り直し、カードの呼び出しの道具だけを読み込む (`ToolSet::load_called`)。`sheet_read` のカードを許したあとのターンでも、
  モデルは読んだ結果を受け取って `sheet_edit` を呼ぶつもりで考え、`sheet_read` を呼んだ (考えの中に「sheet_edit を呼ぶ」と書いてある)。
- 引数の誤りで断られた呼び出しや、式の誤りが出た答えのあとにも、「できました」と答えることがある。
