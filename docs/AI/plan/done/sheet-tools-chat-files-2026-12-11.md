# 表計算の道具で会話のファイルを読み、直す (2026-12-11、#35)

事実: `research/sheet-tools-chat-files-2026-12-11.md`。修正内容: `prs/sheet-tools-chat-files-2026-12-11.md`。

## 守ること (決めごと)

- 会話のファイルは書かない (id が版そのもの、2026-11-30)。会話の Office は読み取り専用のまま。
- 直したものは、利用者のフォルダに勝手に置かない。

## 方針

- `sheet_read`・`sheet_edit` の `path` に `chat:<id>` を受ける。会話のファイルは、会話が持つもの (`chat_files::resolve`) を先に引き、
  無ければターンの線 (`ChatLine::file_path`) でエンジンの置き場を引く。同じターンで作ったファイルを続けて読む・直すため。
  `file_path` は名前の入った記録 (`FileRecord`) も返す形にする。
- Collabora には、会話のファイルを **チャットの道具の文書** として渡す。WOPI の識別子は `ai_<uuid>`。
  - `services/office_documents.rs` が、開いている文書を持つ (`OwnDocuments`、`ServerState::office_documents`)。道具が手放すと消える。
  - 読む文書は、会話のファイルそのものを読み取り専用で指す。写しは作らない。
  - 直す文書は、置き場 (staging) に作った写し。PutFile は写しを差し替える。元のファイルには届かない。
  - トークンはサーバーが自分の view のために署名したもの (`ai`、会話の claim 無し、ログインの session 無し) だけを受け、
    文書を開いた利用者の uid と合うときだけ通す。
  - 会話のファイルの口 (`chat_<id>`) を使わないのは、ターンの中で作ったファイル (まだ会話の行が無い) にも同じ道で届くためと、
    直す写しにも同じ口が要るため。
- `OfficeDocuments::open_view` は、木のファイル (uuid) か、チャットの道具の文書 (`ai_<uuid>`) かを受ける (`ViewOf`)。
- 読む: 読み取り専用の view で、今までどおり範囲を選び、式の表示にして読む。research のとおり、これはソースでは通る。dev では利用者が確かめる。
- 直す (会話のファイル):
  1. 写しを作り、書ける view で開く。
  2. 今までと同じ打ち方で打ち、読み返す (`typed`、木のファイルの直しと同じ関数)。
  3. 保存し、写しの PutFile が届くのを待つ (`saves` が増える)。
  4. view を閉じ、写しを線で会話に入れる (`upload_file_path`)。新しい `chat:<id>` を答えに書き、`files` で会話に渡す。
  5. 写しを手放す (消える)。元のファイルはそのまま。
  - 保存しても変わらなかった (`unmodified`) ときは、新しいファイルを作らない。
  - 途中で失敗したときは「新しいファイルは作っていません (元はそのまま)」と言う。
- **直すたびに新しいファイル** にする。1 本の作業用のファイルを書き換え続ける形は採らない。
  - 同じ `chat:<id>` の中身が変わるのは「id が版そのもの」に反する (WOPI の `Version` も id)。
  - 1 回の呼び出しで 100 件まで直せるので、まとめて直せばファイルは増えにくい。
  - どの版も会話に残り、利用者はどれでも開ける。次の呼び出しは、答えに書かれた新しい `chat:<id>` を渡す。
- 承認のカード: 会話のファイルの直しは **カードを出さない**。木のファイルは何も変わらず、元のファイルも残る。
  会話のファイルを作るほかの道具 (画像・ブラウザの PDF・`copy_to_chat`) もカードを出さない。
  Preview に直した結果 (`Done`) を答える。カードのクリックの道 (`FsHost::for_card`、ターンも線も無い) は通らない。
  - 木のファイルの直しは今までどおり (`check_writable`・カードの `writes: [path]`・写し `backup_inode_file`・ファイルごとの鍵)。
  - `target_args: ["path"]` はそのまま (やり残しの帳簿が `chat:<id>` の文字で追う)。
- 線が無いとき (定期実行など会話の無いターン) は、会話のファイルを直せないと断る。読むほうは `chat:<id>` が見つからずに断られる。
- 文: 道具の案内と引数の説明に `chat:<id>` と「新しい会話のファイルになる」を足す。`base_rules` の会話のファイルの行に表計算の道具を書き添える
  (行は増やさない)。`list_chat_files` の案内の、`chat:<id>` を受ける道具の並びに `sheet_read`・`sheet_edit` を足す。

## 進捗

| # | 項目 | 状態 |
| --- | --- | --- |
| 1 | research: 読み取り専用の Collabora で読めるかをソースで確かめる (coolwsd・kit・core の co-26.04) | ✅ |
| 2 | `services/office_documents.rs` (読む文書・直す写し・手放すと消える)・試験 | ✅ |
| 3 | WOPI の `ai_<uuid>` (CheckFileInfo・GetFile・PutFile、トークンの確かめ)・`OfficeViews::open_view` の `ViewOf`・試験 | ✅ |
| 4 | `ChatLine::file_path` が記録 (名前) も返す | ✅ |
| 5 | `sheet_file` が `chat:<id>` を受ける (会話のもの・このターンのもの)・`sheet_read` が読む・試験 | ✅ |
| 6 | `sheet_edit` が写しに打ち、新しい会話のファイルにする (カードなし)。木のファイルの直しと打ち方を共有 (`typed`) | ✅ |
| 7 | 案内・引数の説明・`base_rules`・`list_chat_files` の案内 | ✅ |
| 8 | `cargo check -p fs --tests`・`sheet_tools`・`wopi`・`office_documents`・`fs_host` の試験 (fs_host の 1 つは、ほかの作業中の `browser_host.rs` の説明で落ちる。この修正とは別) | ✅ |
| 9 | dev: `sheet_read` に `chat:<id>` (xlsx の添付) を渡して読める。`sheet_edit` で直すと新しい `chat:<id>` ができ、元は変わらない。続けてその id を読む・直す | user-actions へ移す (coordinator) |
