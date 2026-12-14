# AI の会話のファイルの画面 (2026-12-15)

調査は [chat-files-view-2026-12-15.md](../../research/done/chat-files-view-2026-12-15.md)。

## 方式

- **サーバー**: `GET /api/fs/ai/chat/files` (呼んだ人の会話だけ)。`?origin=uploaded|generated` (無ければ両方)、
  `?before=<created_at>:<id>` と `?limit=` で新しい順に頁を送る。行は `id`・`session_id`・`session_title`・`name`・`mime`・
  `kind`・`size`・`created_at`・`origin` (`uploaded`・`generated`)。ファイルでない行 (`is_file` と同じ: 検索のサムネイル・
  カメラの印) と退けた枝 (`stashed_in`) の行は出さない。バイトの道は足さない: 画面は今の会話の道
  (`sessions/:session_id/attachments/:id`) で開く。
- **入口**: チャットの会話の一覧に「ファイル」のボタン (`ChatHost.showFiles`、無ければ出さない)。`RagSystemChat` が
  `/chat?view=files` で画面を出す。チャットは下に置いたまま (書きかけ・流れている答えはそのまま)。
- **画面** (アプリの部品、`components/ChatFiles/`): エクスプローラーと同じ一覧・格子 (`FileList`・`FileGrid`)・同じ
  プレビュー (`FullPreviewOverlay` の `detachedFile`、前後送り)。切り替えは URL に持つ:
  - 出どころ: すべて・アップロード・生成物
  - 会話: すべて・1 つの会話に絞る (`?chat=`。会話の名前の選び箱)
  - 並べ方: 新しい順・古い順 (作った時刻)。一覧では列の見出しでも並べ替えられる (エクスプローラーと同じ)
  - 名前で絞る (エクスプローラーの検索の欄)
  - 一覧・格子 (`?as=`。エクスプローラーと同じ表示の切り替え)
  - 選んだ行から: 開く、会話を開く、ダウンロード、フォルダーに保存 (今の道 `attachments/:id/save`)。消すことはしない
    (添付を消すと前のメッセージがモデルの下で変わる)。
- **同期**: 利用者ごとの流れのチャットの変化で、静かに読み直す。
- 共有の会話には出さない (持ち主だけ)。

日ごと・会話ごとの見出しは作らなかった: エクスプローラーの `FileList`・`FileGrid` は見出しの行を持たず、見出しを足すと一覧の部品を分けることになる (「エクスプローラーと共通」から離れる)。時系列は並べ方と列の日付で、会話ごとは会話で絞ることで見る。

## 段

| # | 内容 | 状態 |
| --- | --- | --- |
| F1 | サーバー: `ChatStore::list_user_files` と `GET /api/fs/ai/chat/files`。試験: 他人の会話は出ない・出どころで分ける・頁送り・カメラの印と検索のサムネイルと退けた枝は出ない | ✅ cargo test (store・API の試験)・clippy |
| F2 | 画面: 道の表 (`routes.ts` の `aiChatFiles`) と契約の試験。取ってくる部品 (`chatFilesApi.ts`) と、行を `Inode` の形にする | ✅ `chatFilesApi.test.ts` 4 件 |
| F3 | 画面: `ChatFilesView` (道具の帯・出どころ・会話で絞る・並べ方・一覧と格子・プレビュー・行の操作)、ja/en の言葉 | ✅ `chatFilesView.test.tsx` 5 件・スタイルの番人 |
| F4 | 入口: `ChatHost.showFiles` と会話の一覧のボタン、`RagSystemChat` の `?view=files`、戻る | ✅ `chatFilesEntry.test.tsx` 2 件・tsc |
| F5 | 同期: チャットの変化で読み直す。試験 | ✅ `chatFilesView.test.tsx` (変化で読み直す) |
| F6 | 試験・tsc・eslint・cargo test・clippy。dev に入れる。目で見るのは user-actions へ (U73) | ✅ 03:12〜03:18 に dev へ (prs に記録)・U73 |
