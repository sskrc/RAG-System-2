# チャットの会話のファイルを RAG のビューアで開く (2026-11-24)

調査 `chat-file-viewer-2026-11-24.md`・方針 `chat-attachment-viewer-2026-11-24.md` (どちらも `done/`)。

利用者の依頼は「AIChat でファイルを表示するとき、RAG-System 側のビューアを使ってほしい」。答えが指したファイルと出典は
前から `ChatHost.FilePreview` で RAG のビューアに開いていた。会話のファイル (添付・道具やジョブが作ったファイル) は
チャットが自分で描いていて、画像はチャットの拡大、楽譜はチャットの楽譜ビューア、それ以外は押しても開かないカードだった。

## 変えたこと

- **ビューアの中身の URL は `useFileUrls` だけ。** 素の `buildContentUrl(fileUuid, shareToken)` を呼んでいたビューア 47 ファイルを
  `useContentUrl(fileUuid, { shareToken })` (`ShareContext.ts`) に替えた。ほかのファイルを読む 2 つ (EcadPreview の兄弟のライブラリ・ThreeDPreview の参照) は
  `useFileUrls().contentUrl(uuid)`。DicomPreview・GeoMapPreview の中身の URL を組む関数は消した。
- **VFS に無いファイル (`DetachedFile`, `previewTypes.ts`)。** `FullPreviewOverlay` の `detachedFile` で開く。名前は `detached:<id>` で、
  `ShareProvider` の `detached` を通して `contentUrl` がその URL を返す。中身の URL のほかは読まない (rich metadata・アーカイブの一覧・ROM・写真の記録・OCR)。
  保存・回転・顔・ファイルに聞くチャットは出ない (`PreviewViewerContext.readOnly`)。
- **サーバーで読むビューアは選ばない。** 登録の行に `needsServer` を足し (Office・SQLite・DDS・漫画のアーカイブ)、`chooseViewer(…, { bytesOnly })` が飛ばす。
  アーカイブは 16 進 (`planPreviewBody` の `bytesOnly`)。
- **`ChatHost.AttachmentPreview`** (`chatHost.ts`)。チャットは添付と URL (`attachmentViewUrl`: 会話の URL、アプリのファイルの URL、送ったばかりの手元のバイト) を渡す。
  RAG の実装 `RagAttachmentPreview` は、`appFileId` があれば VFS のファイルとして uuid で、無ければ `detachedFile` で開く。`useRagChatHost` と `SharedChat` の両方。
- **`MessageAttachments`。** 部品があれば、画像とファイルのカードは押すとビューアで開き、動画・音声はその場の再生のまま「開く」ボタンが付く。楽譜もビューア (`AbcScoreViewer`) で開く。
  部品が無ければ今までどおり (拡大・楽譜ボタン)。`onOpenScore` は `onOpenAttachment(attachment, siblings)` になり、`useChatFilePreview` が同じ一覧の中の前後送りを持つ。

## 送ったあとの点検で直したこと (同じ日)

- **PDF。** 会話のファイルの応答は、PDF を `application/octet-stream`・`attachment`・`Content-Security-Policy: sandbox` で返す
  (`ai_chat.rs` の `attachment_headers`)。`PdfPreview` は枠に URL をそのまま入れるので、保存が始まるか、Chrome が砂場の中で PDF の表示を拒む。
  会話のファイル (`useFileUrls().isDetached`) のときは、バイトを読んで `application/pdf` の object URL で枠に入れる。応答の頭は緩めていない。
  URL を枠やタブにそのまま渡すビューアはほかに無かった (残りは fetch で読む)。
- **送ったばかりの添付。** 送ると画像の object URL は取り消されるので、`attachmentViewUrl` は `blob:` を使わず、会話の URL か data URL だけで開く。
  読み戻した会話の添付は、どれも会話の URL を持つ (`chatSessionsApi.ts`)。
- **共有リンクの訪問者。** 会話のファイルでも共有のトークンを `FullPreviewOverlay` に渡す。ビューアが中身のほかに聞くもの (動画のストーリーボードほか) が
  持ち主の `/api/fs` (訪問者には 401) でなく共有の経路 (見つからない) に行く。
- 読み取り専用のテキストエディタは共同編集を始めない (`TextEditor` の `useCollaborativeEditor` は `!readOnly` のとき)。

## 残したこと

- 会話のファイルの Office・SQLite・漫画のアーカイブは 16 進で出る。これらは VFS のファイル (Collabora の WOPI・サーバーでの解析) が要る。
  見るには、カードの「アプリに保存」で置いてから開く。会話のファイルを `files/:uuid` に混ぜる道は、会話を通してだけ見つかる設計
  (`chat-file-isolation-2026-11-20.md`) を崩すので取らなかった。
- 実画面の確かめは `user-actions-2026-11-24.md` の U14。

## 確かめ

- `tsc -p tsconfig.app.json --noEmit`・変えたファイルの eslint: エラー 0。
- vitest 全体: 451 ファイル・3922 件が通った。足した試験は `detachedFileUrls.test.tsx`・`registry.test.ts` (needsServer)・
  `planPreviewBody.test.ts` (bytesOnly)・`messageAttachments.test.tsx` (部品があるとき)・`chatAttachments.test.ts` (`attachmentViewUrl`)。
- ブラウザでは動かしていない (U14)。
