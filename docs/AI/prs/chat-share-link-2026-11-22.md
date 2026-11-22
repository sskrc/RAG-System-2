# AI チャットの URL と共有リンク (2026-11-22)

方針: `chat-share-link-2026-11-22.md` (plan)。調べたこと: 同名の research。

## 何が変わったか

**会話に URL が付いた。** チャットのタブは開いている会話を `/chat/<会話の id>` に書く。一覧から選んだ・
新しく作ったときは新しい履歴、チャットが自分で開いたとき (最初の 1 つ・削除の後) は置き換え。
戻る/進むで前の会話に戻る。URL を開くと、持ち主ならその会話が開く。持ち主でない・無い id は
「見つからないか、開く権限がありません」と出して、いつも通り新しいチャットを開く (他人の会話と
無い会話は同じ答え)。Ctrl+L の横のチャットは URL に触らない。

**会話を共有リンクにできる。** ヘッダーの共有ボタン (インスタンスが共有を許すとき) から、ファイルや
アルバムと同じ形のリンク (パスワード・期限付き) を作る。`/share/<token>` を開いた人は、ログインせずに
会話を読むだけで見る (一覧・入力欄・カードのボタン・編集は無い、道具の経過と思考は持ち主と同じに見える)。
共有は写しでなく、いまの会話。会話を消すとリンクも消える。全部の共有の一覧 (ダッシュボード) にも出る。

**共有先が開けるファイル。**

- 会話のファイル (添付・道具の作った図や曲・シミュレーション・ブラウザの画面): 持ち主が読むのと同じ探し方で。
- RAG-System のファイル: その会話のメッセージの `presented_files`・`sources`・カードの `uploaded` に
  `uuid` で出たファイルだけ。読むたびに持ち主にまだ見えるかを確かめる。フォルダは通さない
  (通すと ZIP の取り出しで下が全部出る)。HTML の中の相対参照 (`/relative`) も通さない。
  本文に uuid が書かれているだけのファイルも通さない。

## 実装

バックエンド:

- `shares.chat_session_id` (`ai_chat_sessions` へ `ON DELETE CASCADE`)。CHECK は 3 つのうち 1 つ。
- `ShareTarget::Chat(String)` (`Copy` を外した)、`ShareNode::Chat(SharedChat)`。`ensure_under_share_root` の
  会話の枝が「出たファイルか」を `AiChatStore::session_shows_file` (instr で絞って JSON で決める) で見る。
  子・歩き・名前の変更・写真の範囲・ダウンロードの根は会話では断る。
- `api/chat_shares.rs`: 持ち主の `GET/POST /api/fs/ai/chat/sessions/:session_id/shares`、公開の
  `/api/v1/public/shares/:token/chat`・`.../chat/messages/:message_id/details`・`.../chat/attachments/:attachment_id`
  (共有の公開ルーターに入れて、同じ層 (よそのサイトからの変更・重い読みの枠・鍵の Cookie) を通す)。
- 会話の頁・折り畳み・会話のファイルは、持ち主の手続きを uid を引数にした関数に分けて両方から呼ぶ
  (`session_page`・`message_details_of`・`serve_attachment`)。
- `PublicShareInfo.is_chat`、共有の頁の OGP は「共有された AI チャット」。

画面:

- チャットの中: `ChatReadOnlyView` (読むだけのスレッド)・`ChatReadOnlyContext` (編集・カード・質問の
  ボタンを隠す)・`ChatHost.ShareDialog`・ヘッダーの共有ボタン・`AIChat` の `openSessionId` /
  `onActiveSessionChange`・`useChatSessions` の `wanted` / `lookUp`。
- RAG-System の側: `RagSystemChat` の `followsAddress` (タブだけ)・`chatAddress.ts`・`SharedChat` と
  `sharedChatTransport` (共有の根の下の道だけ、ほかは断る)・`ChatShareDialog`。`RagFilePreview` と
  `RagFileThumbnail` は `ShareContext` の token があれば共有の URL で読む。
- `AlbumShareModal` を汎用の `LinkShareModal` (components/common) にし、アルバムと会話が使う。
  共通の文言は `share.*` に移した。

## 確かめたこと

- `cargo test -p fs -p rag-core` 全部 (1535 + 328)。新しい試験: 持ち主だけが作れて同じ設定は同じリンク・
  パスワード付きは Cookie なしで 401・ファイルの共有は会話を開かない・出たファイルだけ通る (フォルダ・本文の
  uuid・持ち主に見えないファイルは 404)・会話を消すとリンクも消える。
- `tsc`・`eslint` (変えたファイル)・`vitest` 全部。新しい試験: 会話の URL の作りと読み、共有の transport の
  URL と断り、`useChatSessions` の `wanted` (一覧にある・一覧より古い・開けない) と `lookUp`。
  `iframeSandbox.test.ts` の `chat/BrowserPanel.tsx:148` は afba1da8 からの失敗で、この変更では触っていない。
- 試験の一時 DB は `/tmp` (tmpfs) だとメモリの枠に当たって `disk I/O error` で落ちる。`TMPDIR` を
  ディスクに向けると全部通る。
- 画面の台本 `e2e/checks/chatShare.mjs` (模擬の API、本番ビルド): `/chat/<id>` で開いて一覧から選ぶと URL が
  変わり戻るで戻る・開けない id は言って新しいチャットの URL に置き換わる・共有ボタンからリンクを作る・共有の頁は
  読むだけ (一覧・入力欄・編集・カードのボタン無し、題名と注記あり) で絵とプレビューは共有の道から読み、
  `/api/fs/` には何も行かない・パスワード付きは先に聞く。4 回続けて通った。
- 既存の `e2e/checks/chat.mjs` は `open-in-explorer` の戻り先を `/chat/c-files` に直した。ほかに落ちる 10 件
  (`send disabled` ほか) は 174c4fe4 のビルドでも同じに落ちる (この変更の前から)。

dev・demo への入れ替え (`shares` の作り直しが要る) と、そこでの通し、利用者に決めてもらうことは
`chat-share-link-remaining-2026-11-22.md`。
