# チャットのファイルの表示と RAG-System のビューア (2026-11-24)

利用者の依頼: 「AIChat でファイルを表示するとき、せっかく RAG-System 側のビューアがあるので、それを使ってほしい」。
いまチャットがファイルをどう見せているかを、ファイルの出どころごとに調べた。直し方は
`chat-attachment-viewer-2026-11-24.md` (plan)。

## チャットに出るファイルは 2 種類

| 出どころ | 型 | 見せ方 | RAG のビューア |
| --- | --- | --- | --- |
| 答えが指したファイル (`presented_files`)・答えの出典 (`sources`) | `AppFile` (行の `uuid` が VFS の uuid) | `PresentedFiles`・`AnswerSources` から `ChatHost.FilePreview` (= `RagFilePreview` → `FullPreviewOverlay`) | **使っている** |
| 会話のファイル (利用者の添付・道具が作ったファイル・ジョブの出力) | `ChatAttachment` | `MessageAttachments` が自分で描く | **使っていない** |

`MessageAttachments` の中身:

- 画像: チャットの `ZoomableImage` (拡大は `MediaLightbox`)。
- 動画: 素の `<video controls>`。音声: `MiniAudioPlayer`。
- 楽譜 (`.abc`): チャットの楽譜ビューア (`ChatScoreDialog` → `ScoreViewer`)。RAG にも `AbcScoreViewer` がある。
- それ以外 (PDF・表・コード・Office・アーカイブ…): 名前と大きさと先頭 180 字のカード。**押しても何も開かない**。

## 会話のファイルの URL

- 持ち主: `GET /api/fs/ai/chat/sessions/:session_id/attachments/:attachment_id` (`ai_chat::get_attachment` → `serve_attachment`)。
  Range に答える (`serve_ranged`)。`Content-Security-Policy: sandbox`・`nosniff`・`immutable`。`?preview=1` は画像の縮小 webp。
- 共有リンクの訪問者: `GET /api/v1/public/shares/:token/chat/attachments/:attachment_id` (`chat_shares.rs`)。
- 画面では `ChatTransport.attachmentUrl(id, session)`。添付の `previewUrl` がこれになる (`serverFileId` はそれで見分ける)。
- ジョブの出力 (`jobOutputAttachments`) は `appFileId` を持ち、URL は `transport.fileUrl(id)` = `files/:uuid`。**中身は VFS のファイル**。
- 会話のファイルは会話を通してだけ見つかる (`chat-file-isolation-2026-11-20.md`)。id だけで `files/:uuid` に混ぜると、その設計を崩す。

## RAG のビューアが前提にしていること

- `FullPreviewOverlay` は `fileUuid` (無ければ `'root'`) から `previewEndpoint` で URL を組む: 中身・サムネイル・rich metadata・OCR・アーカイブの一覧・ROM の判定。
  写真の記録 (`photoAssetByFile`)・回転・顔・テキストの保存・共同編集・ファイルに聞くチャット (`PreviewAiChatPanel`) も uuid に結び付く。
- 本文の振り分け (`planPreviewBody`) は名前と先頭のバイトと rich metadata で決まる。中身の URL・名前・大きさがあれば、
  インラインの画像と動画・登録のビューア・テキスト・16 進は描ける。アーカイブは一覧 (サーバー) を待つので、一覧が無いと「読み込み中」のまま。
- ビューアは中身の URL を自分で組む。`buildContentUrl(fileUuid, shareToken)` が約 50 ファイル、`useFileUrls().contentUrl(fileUuid)` が約 20 ファイル、
  `apiUrl(routes.file, …)` が数ファイル (Drawio・Vensim・Scratch)。形はほぼ全部同じ。
- 規約は「ビューアは生の URL を組まず `useFileUrls()` を通す」(`ShareContext.ts`)。根 (持ち主か共有か) は `ShareProvider` が 1 回だけ与える。
  素の `buildContentUrl` を呼ぶビューアは、この規約から外れている (共有のトークンは props で通しているので、いまは動く)。
- サーバーで読む経路 (SQLite の表・アーカイブの取り出し・字幕・ストーリーボード・相対の参照) は VFS の inode が要る。会話のファイルには無い。

## チャットと画面の境目

- `chat/` は画面 (`components/` ほか) を import しない (`chatHost.ts` の冒頭)。番人の試験 `packageBoundary.test.ts` はもう無い。
- 画面の部品は `ChatHost` の任意の部品として渡す (`FilePreview`・`FileThumbnail`・`PlacePicker`…)。渡されなければチャットは自分の描き方に戻る (`standaloneChatHost`)。
- `useRagChatHost` (持ち主) と `SharedChat` (共有リンク) の 2 か所で組む。
