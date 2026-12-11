# 表計算の道具で会話のファイルを読み、直す (2026-12-11、#35)

事実は `sheet-tools-chat-files-2026-12-11.md` (research)、判断は同じ名前の plan。

`sheet_read`・`sheet_edit` の `path` に、会話のファイル `chat:<id>` を渡せるようにした。会話のファイルは書き換えない。
直したものは新しい会話のファイルになり、答えにその `chat:<id>` が書かれる。

## 形

- `services/office_documents.rs` (新): チャットの道具が Collabora に開く、木に無い文書 (`OwnDocuments`)。WOPI の識別子は `ai_<uuid>`。
  - `reading`: 会話のファイルそのものを、読み取り専用で指す。
  - `working_copy`: 置き場 (staging、ディスクの下限つき) に写しを作る。PutFile は `replace` で写しを差し替え、`saves` を 1 つ増やす。
  - 道具が `OwnDocumentHandle` を手放すと、文書は消える (写しも消える)。
  - `ServerState::office_documents` に 1 つ持つ。
- `api/wopi.rs`:
  - `OfficeViews::open_view` は `ViewOf` (木のファイルの uuid か、`ai_<uuid>`) を受ける。トークンの形は今までと同じ (`ai: true`)。
  - `ai_<uuid>` の CheckFileInfo・GetFile・PutFile (`own_file_info`・`own_file_contents`・`own_put_file`)。
    - トークンは `ai` が付き、会話の claim もログインの session も無いものだけ。`sub` が文書を開いた利用者と合うときだけ通す。手放した文書は 404。
    - CheckFileInfo: 写しは書ける。読む文書は `ReadOnly`。版は保存の回数。名前は `AI (<利用者>)`。
    - PutFile: 写しだけを書く (読む文書は 403)。本文は今の PutFile と同じ上限で置き場に受ける。
- `turns/engine.rs`: `ChatLine::file_path` は、場所に加えて記録 (`FileRecord`、名前と大きさ) を返す。ターンの中で作ったファイルの名前を知るため。
  使っていた `bring_in` (`chat_turn_files.rs`) と試験の線 (`scripted_line.rs`) を合わせた。
- `ai_chat/sheet_tools.rs`:
  - `sheet_file` が `chat:<id>` を受ける (`SheetFile::Chat`)。会話が持つファイル (`chat_files::resolve`) を先に、無ければターンの線でエンジンの置き場を引く (`chat_sheet`)。
    拡張子の確かめは名前で、木のファイルと同じ。
  - `run_sheet_tool` は会話 (`SheetConversation`: session と線) を受ける。`fs_host.rs` がターンのものを渡す。
  - `sheet_read`: 会話のファイルは読む文書として開き、今までと同じ読み方で読む。答えの頭は `chat:<id> のシート: …`。
  - `sheet_edit` (会話のファイル、`edit_chat`): カードを出さず、Preview でも Execute でもその場で直す。
    写しを作る → 書ける view で開く → 打って読み返す (`typed`) → 保存して写しの PutFile を待つ (15 秒) → view を閉じる → 写しを線で会話に入れる。
    答えは「`chat:<元>` は会話のファイルなので書き換えず、直したものを新しい会話のファイル `chat:<新>` (名前) にしました。続けて読む・直すときは `chat:<新>` を渡してください。」と読み返し。
    `files` に新しい id を入れるので、会話と画面に渡る。保存しても変わらなかったときは、新しいファイルを作らない。
    途中で失敗したときは「新しいファイルは作っていません (`chat:<元>` はそのままです)」。線の無いターン (定期実行など) では断る。
  - 打って読み返す所 (`typed`、誤りは `Untyped`) は、木のファイルの直し (`edit_in`) と共有した。木のファイルの直しの流れ・カード・写しは変えていない。
  - 案内と引数の説明: `path` は「フォルダのファイルの path (/ から始まる) か、会話のファイルの chat:<id>」。
    `sheet_edit` の案内に、会話のファイルは書き換えず新しいファイルになること、続きは新しい id を渡すこと、フォルダに置くのは頼まれたときだけで、
    `save_chat_files` に渡せるのはターンが終わってから (このターンのファイルは、まだ会話の行が無い) を足した。
- `chat_turn.rs` の `base_rules`: 会話のファイルの行に「表計算の道具 sheet_read・sheet_edit も chat:<id> を受け取ります」を書き添えた (行は増やさない)。
- `fs_host.rs`: `list_chat_files` の案内の、`chat:<id>` を受ける道具の並びに `sheet_read`・`sheet_edit` を足した。

## 確かめたこと

- `cargo check -p fs --tests`: 警告なし。
- `cargo test -p fs --lib -- ai_chat::sheet_tools api::wopi services::office_documents services::office_socket ai_chat::fs_host the_engine_tells_where ai_chat::chat_turn`:
  58 通り、1 つ落ちた。落ちたのは `fs_host` の `every_tool_is_named_by_a_whole_first_sentence` で、`browser_preview_html` の説明の最初の文が長い。
  ほかの作業が `browser_host.rs` を直している途中のもので、この修正とは別。
- 番人: `layering`・`chat_files_of_the_server`・`mutable_statics`・`duplicate_functions`・`ai_chat::turns::guards` の 4 つほか、`source_scan` を使う api・fsops などの試験。上の 1 つのほかは通った。
- 足した試験:
  - `a_read_is_never_written_and_a_working_copy_takes_each_save` (office_documents): 読む文書は保存を受けない。写しは保存を受け、元は変わらない。手放すと消える。
  - `a_document_of_the_chats_own_is_saved_into_its_copy_alone` (wopi): 上を WOPI の口で。ほかの利用者のトークン・`ai` の無いトークン・手放した文書は通らない。
  - `a_file_of_the_conversation_is_a_spreadsheet_by_its_id` (sheet_tools): 会話が持つファイルとこのターンのファイルを `chat:<id>` で引く。表計算でないもの・ほかの会話からは断る。
- 読み取り専用の Collabora で読めることは、ソースで確かめた (research)。dev ではまだ試していない (下)。

## 残り (利用者の操作)

- dev で、xlsx を会話に添付し、`sheet_read` に `chat:<id>` を渡して読めること。
  `sheet_edit` で直すと新しい `chat:<id>` ができて会話に出ること、元のファイルが変わらないこと、続けて新しい id を読む・直せること。
  coordinator が user-actions に写す。
