# `present_files` のカードにサムネイルが出ない (2026-10-23、段 C0)

方針は [chat-features-2026-10-22.md](../../plan/open/chat-features-2026-10-22.md) の C。修正は [present-files-thumbnail-2026-10-23.md](../../prs/present-files-thumbnail-2026-10-23.md)。

パスは `apps/` からの相対。行番号は 2026-10-23 (776388b6) の時点のもの。

## 結論

見立てどおりだった。チャットのカードは、書いた直後のファイルで 404 を受け、アイコンのまま戻らない。
サーバーはその後にサムネイルを作るが、カードに「できた」と伝わる道が無い。

## 確かめたこと

### サーバー: 出力は FileOps を通り、サムネイルは作られる

- チャットの書き込みは全部 `FileOps` を通る。
  - `write_file`: `ai_chat/operations.rs:1091` の `commit_create`。
  - yt-dlp の保存: `operations.rs:926` の `commit_create`。yt-dlp と ffmpeg の後処理 (`ytdlp_post.rs:157` の `create_file`) は、チャットの作業場所 (Workspace) に書くだけで、利用者のフォルダへはこの `commit_create` で取り込む。
  - `run_code` の図とファイル: `run_code.rs:352` の `commit_create`。
  - 変換とアップスケールのジョブ (`ffmpeg_convert` など): `services/user_jobs/mod.rs:442` の `create_unique` (中は `commit_create`)。
- `commit_create` は `FileCreated` を出す (`fsops/create.rs:173` → `fsops/effects.rs:56`)。サムネイルのワーカーはそれで動き (`workers/thumbnail_worker.rs:373-376`)、作り終えると `AttributesChanged` を出す (`:213`)。
- `GET files/:uuid/thumbnail` は、作り終わるまで 404 を返す (`api/files.rs:1195-1205`)。

### フロント: 404 のあと、問い直す道が無い

- カードは `PresentedFiles.tsx` が `<Thumbnail file={presentedFileToInode(file)}>` で出す。
- `presentedFileToInode` (`AIChat/chatMessages.ts:96`) は `id: 0`、`mtime: ''`、`content_version` 無しで作る。
  - `Thumbnail.tsx:33` の `versionKey` は空になる。
  - `:38` の `useThumbnailNonce(file.id)` は id 0 を見る。
- `<img>` の `onError` (`Thumbnail.tsx:114-120`) で `error=true` になり、アイコンに替わる。src が変わらない限り、もう一度は問わない。
- src を変える道は nonce だけ。nonce を進めるのは `useLiveInodeSync.ts:104` (エクスプローラが開いているフォルダの `attributes_changed`) だけで、チャットは fs のイベントを購読していない。購読していても、カードの id は 0 なので当たらない。
- 会話を開き直すと、カードが作り直されて問い直すので出る (「再読み込みで出る」の理由)。
- サーバーの項目 (`build_presented_file`、`ai_chat/fs_helpers.rs:922`) にも、inode の id と `content_version` が無い。yt-dlp の保存の `uploaded` の項目 (`operations.rs:932`) も同じ。

### 種類ごと

- 画像・動画・音声: `hasServerThumbnail` (`utils/fileExtensions.ts:289` の `SERVER_THUMBNAIL_EXTENSIONS`) にあり、上の 404 の道に乗る。書いた直後のファイルは出ない。
- PDF・Office (docx・pptx・xlsx): サーバーがサムネイルを作らない形式 (`core/src/media_types.rs` の `document(…)`) で、`SERVER_THUMBNAIL_EXTENSIONS` に無い。カードは最初からアイコンで、要求もしない。エクスプローラと同じで、不具合ではない。
- フォルダ: アイコン (要求しない)。

### 再現 (CDP の模擬)

`apps/frontend-web/e2e/checks/chat.mjs` に台本 `presented-thumbnail-arrives` を足した。
カードの `graph.png` のサムネイルを最初は 404 で返し、その後 200 に切り替えて `attributes_changed` (ino 731) を流す。

| 版 | 404 でアイコン | イベントのあと画像が出る | fs のイベントの購読 |
| --- | --- | --- | --- |
| 776388b6 (直す前) | 出る | **出ない** | 0 本 |
| 直した後 | 出る | 出る | 1 本 |

共有の dev には書いていない (チャットで実際にファイルを書かせる確かめは、device-verification-pending に回す)。

### ついでに見つけたこと

- `e2e/checks/chat.mjs` の `openChat` は、最初の会話が開いている前提だった。05e41768 (「開くときは新しい会話にし」) から、チャットは新しい会話で開くので、全部の台本が `chat not ready` で落ちていた。会話の行を押して開くように直した (同じ修正に入れた)。`e2e/scenarios/chat.mjs` の画面の場面 (`screens.mjs`) も、`/chat` を開いて会話のメッセージを待つ同じ前提に見える。流して確かめてはおらず、直していない。
