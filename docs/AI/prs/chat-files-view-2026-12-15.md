# AI の会話のファイルの画面 (2026-12-15)

利用者の依頼 (2026-12-15): 「AI の会話ファイルだけを見れるような機能が欲しい。アップロードしたものと、生成物が別々でみれる、
時系列で見れる。などを切り替えられるとよい。ビュワーやデザインはエクスプローラー部と共通の感じで」。

調査は [chat-files-view-2026-12-15.md](../research/done/chat-files-view-2026-12-15.md)、
方針は [chat-files-view-2026-12-15.md](../plan/done/chat-files-view-2026-12-15.md)。

## 変えたこと

- **サーバー** (F1): `GET /api/fs/ai/chat/files` (`api/ai_chat.rs` の `list_files`)。呼んだ人の会話の添付だけを、作った時刻の
  新しい順に返す (`ChatStore::list_user_files`、`stores/ai_chat_store/attachments.rs`)。`?origin=uploaded|generated` で
  出どころを分け (利用者の言葉に付いたものがアップロード、それ以外が生成物)、`?before=<created_at>:<id>` と `?limit=`
  (既定 200、1〜500) で頁を送る。答えは `{files, next}`。行は `id`・`session_id`・`session_title`・`name`・`mime`・`kind`・
  `size`・`created_at`・`origin`。ファイルでない行 (検索のサムネイル・カメラの印、`is_file` と同じ) と、退けた枝
  (`stashed_in`) のメッセージの添付は出さない。バイトの道は足していない: 画面は今の会話の道
  (`sessions/:session_id/attachments/:id`、`?preview=1`・Range あり) で開く。
- **画面** (F2・F3、`components/ChatFiles/`): `chatFilesApi.ts` が 500 件ずつ (5000 件まで) 取り、行を `Inode` の形にする
  (画像だけ `file_uuid` と `?preview=1` のサムネイルを持つ。ほかは `content_url` だけ)。`ChatFilesView` は
  エクスプローラーの道具の帯 (`ExplorerToolbar`、題を替えられるように `title` を足した)・検索の欄・一覧と格子
  (`FileList`・`FileGrid`)・全画面プレビュー (`FullPreviewOverlay` の `detachedFile`、前後送り) をそのまま使う。
  切り替えは URL に持つ: 出どころ (`?from=`: すべて・アップロード・生成物)・会話で絞る (`?chat=`)・新しい順・古い順・
  一覧と格子 (`?as=`)・名前で絞る。一覧では列の見出しでも並べ替えられる。選んだファイルから: 会話を開く・
  ダウンロード・フォルダーに保存 (今の道 `attachments/:id/save`、`PathPickerModal`)。消すことはしない (添付を消すと
  前のメッセージがモデルの下で変わる)。
- 日ごと・会話ごとの見出しは作らなかった (方針に理由)。時系列は並べ方と列の日付、会話ごとは会話で絞ることで見る。
- **入口** (F4): 会話の一覧の下に「ファイル」のボタン (`ChatHost.showFiles`。チャットの部品はアプリを知らないので口だけ)。
  `RagSystemChat` が `?view=files` で画面を出し、チャットは下に置いたまま隠す (書きかけ・流れている答えは消えない)。
  戻ると `view`・`from`・`chat`・`as` を外す。共有の会話 (`SharedChat`) には口を渡さないので出ない。
- **同期** (F5): 利用者ごとの流れ (`watchUserNews`) のチャットの変化 (`messages`・`turn_ended`・`deleted`) で 0.6 秒まとめて
  静かに読み直す。流れが切れて繋ぎ直したとき (`onResync`) も読み直す。
- 音だけの WebM の見分け (`useWebmSound`) は `file_uuid` の無い会話のファイルも `content_url` で読むようにした
  (覚える鍵はその URL。添付のバイトは変わらない)。

## 試験

- サーバー: `a_users_files_of_every_conversation_are_listed_newest_first` (他人の会話は出ない・出どころ・カメラの印・検索の
  サムネイル・退けた枝)、`the_callers_files_come_page_by_page_with_their_conversation` (頁送り・`before` の誤り)。
- 画面: `chatFilesApi.test.ts` (4: 行の形・画像のサムネイル・頁送り・画面のアドレス)・`chatFilesView.test.tsx` (5: 新しい順・
  出どころと会話で絞る・古い順・ファイルはその会話の道で開く・変化で読み直す)・`chatFilesEntry.test.tsx` (2: ボタンは口があるときだけ)。
- エクスプローラーの部品をそのまま描く試験 `chatFilesSmoke.test.tsx` (2: 一覧・格子): 行の `id` は一覧の中の順で、
  `file_uuid` は画像の添付の id でしかないので、持ち主の道 (`routes.file*`) を作り上げた id で呼ぶと断られ、断りは
  サインインの頁へ送る。本物の `FileList`・`FileGrid` で描いて、頼むのが一覧と会話の添付の道 (画像は `?preview=1`、
  `.webm` の先頭読みも添付の道) だけであることを見る。あわせて、列・格子の右クリック・ドラッグ・名前の変更・消すことは
  画面が口を渡していないので動かない (ドラッグの印 `beginRowDrag` を受けるのはエクスプローラーの列・格子・パンくずだけで、
  この画面ではどれも受け口を持たない)、全画面プレビューの `detachedFile` の道は `file_uuid` を使わないことをコードで見た。
- 会話の一覧 (`list_sessions`) も持ち主だけで絞り、隠す・消しかけの会話は無いので、ここに出るファイルの会話は必ず開ける。

## 確かめたこと

- `cargo test -q` (fs): 1760 passed。`cargo clippy -q --all-targets`: 何も言わない。
- tsc: 何も言わない。eslint (足した・変えたファイル): 前からの `any` の警告だけ。
- vitest (`src/components/FileExplorer`・`src/components/ChatFiles`・`src/chat`・`src/components/RagSystemChat`・`src/__tests__`・
  `src/utils`・`src/lib`・`src/pages`・`src/router`): 3676 passed。落ちるのは前からの style の番人 (`breakpoints`・
  `cssModules` の 2 つ) だけ (一度 `styleConventions` が `.sessionSelect` の `.glass-input` との重複を言ったので直した)。

## dev に入れたこと

- 2026-12-15 03:12〜03:18 に `./async-setup.sh --dev rag-dev.toml` (exit 0)。入れたのはコミット `67bea1fa` の中身
  (コミットの前の作業ツリー。入れたあとに変えたのは文書と試験 `chatFilesSmoke.test.tsx` だけ)。
- `rag-backend`・`rag-index-worker`・`rag-frontend-dev`・`rag-sandbox-broker` が active、失敗したユニットは無い。
  `journalctl -u rag-backend` に 03:17 から warning 以上・panic は無い。`/api/fs/ai/chat/files` はログイン無しで 401。
- dev の画面 (vite) が `ChatFiles/ChatFilesView.tsx` と `chatFilesApi.ts` (`aiChatFiles`) を出していることを見た。
- 入れたあとの node_modules で vitest (`src/lib` の契約の試験・`src/components/ChatFiles`・`chatFilesEntry`・
  `src/components/RagSystemChat`) を流し直して 156 passed。
- 画面を目で見るのはログインが要るので U73 に回した。

## 利用者が見ること

U73 (`user-actions-2026-11-24.md`)。
