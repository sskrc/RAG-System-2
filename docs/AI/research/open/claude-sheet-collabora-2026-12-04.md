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
