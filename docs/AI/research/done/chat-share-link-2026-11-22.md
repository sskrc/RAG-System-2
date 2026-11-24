# AI チャットの URL と共有: いまの形 (2026-11-22)

> **2026-11-24 に done へ** (`open-docs-cleanup-2026-11-24.md`、利用者の指示「今の状態が正しい・必要なものだけ・利用者の操作が要るものだけ残す」): 方針の段は済み。dev で通すのは `user-actions-2026-11-24.md` の U3。


利用者の依頼: AI チャットごとに個別の URL を作り、開けば (権限があれば) その会話が開くようにする。
その会話を共有できるようにする。会話の中のファイルと、AI が `present_file` などで会話に出した
RAG-System のファイルは、共有先に見せてよい。

決めてもらったこと (11-22):

- 共有の相手は **ログイン不要のリンク** (ファイルの共有と同じく、パスワードと期限を付けられる)。
- 共有先に見せる範囲は **画面と同じ全部** (道具の経過・思考も)。読むだけ。

この文書は事実だけを書く。直し方は `chat-share-link-2026-11-22.md` (plan) に書く。

## 1. 会話に URL が無い

- 画面の頁は `router/tabs.ts` の `TABS` の 1 行で、チャットは `/chat`。`tabFromPath` は最初の段しか
  見ないので、`/chat/<id>` もチャットの頁になる (二段目は誰も読まない)。
- 開く会話は `chat/useChatSessions.ts` が決める。最初の一覧のあと、空の会話があればそれ、無ければ
  新しく作る。URL は見ない。`select` は状態を変えるだけで、履歴にも URL にも書かない。
- チャットはタブ (`PrivateAppShell.tsx` の `chat`) と、プレビューの Ctrl+L の横の枠
  (`PreviewAiChatPanel.tsx`、`embedded`) の 2 か所に置かれる。どちらも `RagSystemChat` → `AIChat`。
- バックエンドで会話を読むのは `GET /api/fs/ai/chat/sessions/:session_id` (`ai_chat_view::get_session`)。
  `ai_chat_store.get_session(id, uid)` が持ち主で絞るので、他人の会話は 404。
- 会話の id は `ai_chat_sessions.id` (TEXT)。作るところは `create_session`。

## 2. 共有の仕組み (ファイル・アルバム)

- 表は `shares` 1 つ (`metadata.sql`)。`inode_id` か `photo_album_id` のどちらか 1 つ (CHECK)。
  パスワードの hash・期限・作った人 (`created_by`)・書き込み可・写真の画面。
- Rust では `rag_core::metadata::ShareTarget { Tree(ino), Album(id) }` と `Share`。保存と読み出しは
  `stores/system_store.rs` (`create_share`・`get_share`・`map_share`・`list_*`)。
- 公開の入口は `/share/<token>` (SPA の `pages/SharedView.tsx`) と `/api/v1/public/shares/:token/...`。
  `load_public_share` が `(Share, ShareNode)` を返し、`ShareNode { Album, Inode }` が共有の根。
  鍵 (パスワード) は `link_gate.rs` の `LinkGate` (Cookie)。期限切れは 410。作った人が IdP から消えたら 404。
- ファイルを読む道は 1 つ: `file_routes(prefix, owner)` を `/api/fs` と `/api/v1/public/shares/:token` の
  両方に置き、`FileAccess` (`file_access.rs`) が `:token` から `Reader::Share` を作って
  `resolve_shared_inode_by_uuid` で共有の中の uuid だけを通す。読む権利は作った人のもの。
- 画面の側は `ShareContext` に `shareToken` を置くと、ビューアが全部 `/api/v1/public/shares/<token>/files/...`
  を使う (`useFileUrls`)。`FullPreviewOverlay` も同じ。
- 作る画面は 2 つ。ファイルは `FileExplorer/Sidebar/ShareSection.tsx`、アルバムは
  `Photos/AlbumShareModal.tsx` (エンドポイントと見出しのほかはほぼ汎用)。
  全部の共有の一覧は `GET /api/fs/shares` (`list_all_shares`)。

## 3. 会話の中のファイル

会話の画面に出るファイルは 3 種。それぞれ読む道が違う。

| 種類 | どこに書かれるか | どう読むか |
| --- | --- | --- |
| 添付・道具の作った図や曲・シミュレーション・ブラウザの画面 | `ai_chat_attachments` (と AI-Router の側のファイル) | `GET /api/fs/ai/chat/sessions/:session_id/attachments/:attachment_id` (`ai_chat::get_attachment`)。会話と持ち主の両方で探す。無ければ AI-Router の `fetch_server_file` |
| AI が出した RAG-System のファイル | メッセージの `presented_files`・`sources`、カードの trace の `uploaded` | 行の `uuid` で `/api/fs/files/:uuid/...` (読む人の権利で) |
| 道具が頼んだジョブの出力 | trace の `job_id` | 画面がジョブの一覧 (`host.jobs`、読む人のジョブ) から出力の uuid を知る |

- `presented_files` の行は `fs_helpers::app_file_row` が作る: `id` (inode の番号)・`name`・`uuid`・
  `path` (持ち主の側の全体のパス)・`place`・`content_version`、フォルダなら `kind: "folder"`。
- `sources` の行は `build_file_source` (`uuid`・`path`・`id`) と、RAG 検索の結果
  (`rag_search.rs`、こちらも `uuid` を持つ)。
- trace の `uploaded` は、カードで保存したファイルの行 (同じく `uuid`)。
- ジョブの出力は読む人のジョブの一覧から引くので、ログインしない共有先には出ない。

## 4. 画面の部品

- `AIChatCore.tsx` は一覧・スレッド・入力欄・通話・ブラウザの枠を全部持つ。読むだけの形は無い。
- スレッドの描画は `ChatThreadView` + `ChatMessage`。会話の読み込みは `ChatTransport` の
  `fetchSession`・`fetchMessageDetails`、ファイルの URL は `attachmentUrl`・`attachmentPreviewUrl`・
  `fileUrl`・`readUrl`。`unsupportedTransport(overrides)` があり、使わない呼び出しは断る形で作れる。
- RAG-System のファイルのプレビューは `ChatHost.FilePreview` (`RagFilePreview` → `FullPreviewOverlay`)、
  小さい絵は `RagFileThumbnail` (`Thumbnail`)。どちらも `ShareContext` の下に置けば共有の URL になる。
