# チャットの Office ファイルは Collabora で開く (2026-11-30)

方針: `chat-attachment-office-2026-11-30.md` (plan、done)。

## 変えたこと

- 会話に送った Office ファイル (pptx・docx・xlsx など) を開くと、16 進の表示に落ちていた。いまは Collabora で開く。読み取り専用。
  道具が作った Office ファイルも同じ。
- WOPI に会話のファイルの識別子 `chat_<添付の id>` を足した (`wopi.rs`)。
  - CheckFileInfo は `ReadOnly`・`UserCanWrite=false` を返す。版は添付の id で、ファイルは変わらない。PutFile は 403 で断る。
  - どの会話の誰のファイルか、どのリンクから開いたかは、トークンの `chat` (`ChatFileClaim`) に持たせる。`sub` は会話の持ち主。
  - 持ち主のトークンは、発行したログインの間だけ使える。訪問者のトークンは、リンクが同じ持ち主の同じ会話を開いている間だけ使える。
  - 会話のファイルのトークンでは木のファイルを開けない (`validate_wopi_token` が断る)。木のファイルのトークンでも会話のファイルは開けない。
- トークンを渡す口を 2 つ足した。どちらも `{identifier, access_token, expires_at}` を返す。
  - 持ち主: `GET /api/fs/ai/chat/sessions/:session_id/attachments/:attachment_id/office`
  - 共有リンクの訪問者: `GET /api/v1/public/shares/:token/chat/attachments/:attachment_id/office`。パスワードの鍵は `shared_chat` が確かめる。
  - 会話の記録に無いファイル、ほかの会話のファイル、ほかの人のファイルは 404。
- 画面:
  - `DetachedFile.office`: Collabora の WOPI を求める先。`RagAttachmentPreview` が、チャットの渡した URL から作る (`attachmentOffice.ts` の `officeUrlOf`)。
    送ったばかりで、まだ data URL しか無いファイルには付かない。
  - `chooseViewer` の `served`: バイトだけのファイルでも、持ち主がそのビューアに出すなら選ぶ。ここでは office。
  - `DocumentPreview` の `wopiFrom`: そこから識別子とトークンを受け取り、`permission=readonly` で開く。
- 直したいときは、今までどおりアプリへ保存してから開く。

## 確かめたこと

- 試験を足した。Rust は `a_file_of_a_conversation_opens_read_only_for_its_owner_and_its_link`。
  - 持ち主が読める。中身は送ったバイトと同じで、書き込みは 403。
  - ほかの人とほかの会話は 404。トークンを取り違えると断る。
  - リンクから開いた訪問者は Guest として読める。リンクを消すと 404 になる。
- 画面の試験も足した: registry の `served`、`officeUrlOf` (持ち主・リンク・data URL・アプリのファイル)。
- fs 1633・rag-core 330 の試験、clippy、tsc、eslint (エラー 0)、関係する vitest 156 件が通った。
- dev で確かめた。チャットに 3 枚の pptx を添えて送り、会話の画面で添付のカードを押した。
  - `/office` → `wopi/src/chat_…` → `cool.html` がどれも 200 だった。
  - Collabora に 3 枚のスライドが出て、上の帯と下の欄に「読み取り専用」と出た。
  - 利用者と同じ道でも確かめた。入力欄で pptx を添付し、送って、同じ画面のまま送ったカードを押した。
    答えている途中でも、答え終わった後でも Collabora で開いた。文書は先に送る道で送るので、送った吹き出しの URL は会話の URL になっている。
  - 確かめた会話は消した。
- トークンを得られないときは、「初期化中」のまま止まらずに「Office で開けませんでした。ダウンロードして開いてください。」と出すようにした。

## 確かめていないこと

- 共有リンクの訪問者が画面から開くところは、Rust の試験だけで確かめた。
- 前からある試験 `unusedExports.test.ts` が落ちている (`joinGeneration`・`OUTLINE_GAP_MM`)。この修正とは関係が無い。
