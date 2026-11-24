# チャットの会話のファイルを RAG のビューアで開く (2026-11-24)

調査: `chat-file-viewer-2026-11-24.md`。答えが指したファイルはもう RAG のビューアで開く。残りは**会話のファイル**
(`MessageAttachments`)。

## 方針

1. **ビューアの中身の URL を 1 か所に寄せる。** ビューアは中身の URL を `useFileUrls().contentUrl(uuid)` だけで得る
   (素の `buildContentUrl`・`apiUrl(routes.file)` をビューアから無くす)。規約どおりで、根を決めるのは `ShareProvider` だけになる。
2. **VFS に無いファイル (`DetachedFile`) をビューアが開けるようにする。** `FullPreviewOverlay` に `detachedFile`
   (`{ key, url, size, mime }`) を足す。そのとき:
   - `ShareProvider` に `detached` を渡し、`contentUrl(key)` がその URL を返す。ほかの uuid は今までどおり。
   - 中身の URL 以外 (サムネイル・rich metadata・OCR・アーカイブ・ROM の判定・写真の記録) は読まない。
   - 保存・共同編集・回転・顔・ファイルに聞くチャットは出さない。
   - サーバーで読む経路が要るビューア (SQLite の表など) は選ばない (`needsServer`)。アーカイブは 16 進に落とす。
   - `fileUuid` は `'root'` に落とさない。`key` は `detached:<id>` で、どの VFS のファイルとも重ならない。
3. **`ChatHost.AttachmentPreview` を足す。** チャットは添付と、その中身の URL (会話の URL か、アプリのファイルの URL) を渡す。
   URL はチャットが作る (共有リンクでは違う URL になり、画面からは作り直せない)。
   - RAG の実装 (`RagAttachmentPreview`): `appFileId` があれば VFS のファイルとして uuid で開く。無ければ `detachedFile` で開く。
   - `useRagChatHost` と `SharedChat` の両方で渡す。
4. **`MessageAttachments` から開く。** `useChatFilePreview` が会話のファイルも持つ (`BackLayer` と同じメッセージの中の前後送りはそのまま)。
   - ファイルのカード: 押すと開く。
   - 画像: 押すとビューアで開く (チャットの拡大は、部品が無いときだけ)。
   - 動画・音声: その場の再生はそのまま。開くボタンを足す。
   - 楽譜: 部品があれば RAG の `AbcScoreViewer` で開く。無ければ今の `ChatScoreDialog`。

## 進捗

| # | 段 | 状態 |
| --- | --- | --- |
| 1 | ビューアの中身の URL を `useFileUrls` に寄せる | ✅ |
| 2 | `FullPreviewOverlay` の `detachedFile` | ✅ |
| 3 | `ChatHost.AttachmentPreview` と RAG の実装 (持ち主・共有リンク) | ✅ |
| 4 | `MessageAttachments`・`useChatFilePreview` から開く | ✅ |
| 5 | tsc・eslint・vitest | ✅ |

実画面での確かめは利用者の操作の一覧 (`user-actions-2026-11-24.md` の U14) に回した。修正の記録は `prs/chat-attachment-viewer-2026-11-24.md`。
