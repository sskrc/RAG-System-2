# チャットの Office ファイルを Collabora で開く (2026-11-30)

修正内容: `prs/chat-attachment-office-2026-11-30.md`。

利用者の報告: 「Chat に送った pptx を開いてもバイナリで表示されるだけで Collabora で表示されなかった」。

## 原因

- 会話のファイル (添付・道具が作ったファイル) は、エクスプローラの木 (VFS) に無い。
  ビューアはこれを `DetachedFile` として開き、中身のバイトだけを読む (`chat-attachment-viewer-2026-11-24.md`)。
- Collabora は WOPI でファイルを読む。WOPI の識別子は木のファイルの uuid と共有リンクだけだった。
  そのため Office のビューアは `needsServer` として外され、ファイルは 16 進の表示に落ちていた。

## 方針

- 会話のファイルに WOPI の識別子 `chat_<添付の id>` を足す。**読み取り専用**で、書き戻しは無い。
  会話のファイルは変わらない。直したいときは、先にアプリへ保存して開く。
- どの会話の、誰のファイルか、どの共有リンクから開いたかは、トークンに持たせる (`ChatFileClaim`)。識別子には持たせない。
  - 持ち主: `GET /api/fs/ai/chat/sessions/:session_id/attachments/:id/office`。トークンは、発行したログインの間だけ使える。
  - 共有リンクの訪問者: `GET /api/v1/public/shares/:token/chat/attachments/:id/office`。パスワードの鍵を確かめてから発行する。
    トークンは、リンクが同じ会話を開いている間だけ使える。
  - 会話の記録に無いファイル、ほかの会話のファイル、ほかの人のファイルは 404 にする。木のファイルのトークンでは開けない。逆に、会話のファイルのトークンでは木のファイルを開けない。
- 画面:
  - `RagAttachmentPreview` は、チャットが渡した URL から上の口を求め、`DetachedFile.office` に入れる。
  - `chooseViewer` の `served` に入ったビューア (ここでは office) は、バイトだけのファイルにも出す。
  - `DocumentPreview` は、その口から識別子とトークンを受け取り、読み取り専用で Collabora を開く。

## 進捗

| # | 項目 | 状態 |
| --- | --- | --- |
| 1 | WOPI の `chat_<id>` (CheckFileInfo・GetFile は読み取り専用、PutFile は断る)・トークンを発行する口 2 つ・試験 | ✅ |
| 2 | 画面: `DetachedFile.office`・`chooseViewer` の `served`・`DocumentPreview` の `wopiFrom`・試験 | ✅ |
| 3 | dev: チャットに pptx を送り、開くと Collabora で表示される | ✅ |
