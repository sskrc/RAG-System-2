# 音だけの WebM を mp3 と同じに扱う (2026-12-15)

利用者の依頼 (2026-12-15): 「AIChat、エクスプローラー、その他すべての中で音楽しかない WebM は mp3 などと同じような表示にする」。

調査は [webm-audio-only-shown-as-video-2026-12-15.md](../research/done/webm-audio-only-shown-as-video-2026-12-15.md)、
方針は [webm-audio-only-2026-12-15.md](../plan/done/webm-audio-only-2026-12-15.md)。

## 変えたこと

- **見分け方は先頭のバイト** (W1): `media_types::is_audio_only_webm_head`。EBML を要素ごとにたどり (バイトを探さない)、
  Segment の中で最初の Cluster より前にある Tracks の TrackEntry の TrackType が、音 (2) があって動画 (1) が無いときに音。
  Tracks が先頭 (`WEBM_SNIFF_BYTES` = 64 KiB) に収まっていないもの・大きさが合わないものは、前のとおり動画。種類の表の
  `SHARED` に `webm` の行 (`audio("webm").convert()`、写真ではない) を足したので、先頭を読む道 (サムネイル・メタデータの
  抜き出し・チャットのファイル・ストーリーボード・RAG の索引の計画) は音として扱う。見本のファイルは
  `apps/backend-rs/core/tests/fixtures/webm/` (ffmpeg の bitexact で作った opus だけ・vorbis だけ・vp9+opus・動画だけ・切れたもの)。
- **写真に入れない** (W2): 写真の索引に入る道は `photo_event_worker` の `run_photo_work_item` の 1 本で、そこで名前が動画でも
  先頭が音なら写真にせず、前に作った写真 (動画) は消す (`bytes_say_no_photo`)。
- **チャット** (W3): アップロード (`uploads.rs`) は保存した後に先頭を読み、音だけの `.webm` を `audio/webm`・`kind: audio` に
  する (書き起こしは音として走る)。中身の見分け (`turns/files/sniff.rs`) は EBML の頭で Tracks を見る。yt-dlp (`ytdlp.rs`) は
  落としたファイルを写したあとに `ext_info_at_async` で見る。
- **画面の見分け方** (W4): `components/FileExplorer/utils/webmSniff.ts` はサーバーと同じたどり方で、試験はサーバーの見本を
  そのまま読む (`backendBytes`、`src/__tests__/backendSource.ts` に足した)。プレビューは、メタデータが音だけと言う `.webm` を
  前のとおり先頭を読まずに音の解析プレーヤー (`audio-analysis`) で開き、それ以外の `.webm` は同じプレーヤーのもう 1 つの行
  (`audio-analysis-webm`、`sniff` つき) が先頭を読んでから選ぶ (メタデータを待たない。チャットの添付・書庫の中のような
  `bytesOnly` でも)。音でなければ前のとおり動画の頁。メタデータが動画を持つと言うものは先頭を読まない
  (`webmHasVideoStream`)。行を分けたのは、Tracks が先頭に無くメタデータが音と言うものを、先頭で動画に戻さないため。
- **エクスプローラーのアイコン** (W5): 一覧の行には名前しか無いので、描かれた行の `.webm` だけ先頭を 1 回 Range で読み
  (同時に 3 本まで)、答えを `file_uuid` と `content_version` で覚える (`utils/webmSound.ts` の `useWebmSound`)。音なら
  mp3 と同じアイコン (`FileIcon`)、格子の印は音符 (動画の再生の印を出さない)、一覧の動画の印も出さない。読めなかった
  ときは動画のままで、答えを覚えず、あとで描かれたときにまた読む。読む番が来る前にどの行も描かれなくなったファイルは
  読まない。共有のページでは共有の道で読む (行の `content_url`、無ければ `ShareContext` の共有の印をつけた道。持ち主の道は
  訪れた人を断り、その断りはログインしている訪問者をサインインの頁へ送る。後のコミットで直した)。共有のリンクには
  取り出しの回数の制限も記録も無いので、読んでも数えられない。
- **チャットの添付** (W6): 方針では手元のファイルの先頭を読むつもりだったが、チャットの部品 (`src/chat`) はアプリの
  コードを読めず、見分け方を 3 つ目に写すとずれる。`.webm` は先にアップロードされるので、サーバー (W3) の答えの `kind` で
  添付のカードを替える (`useChatComposer.ts`)。アップロードが済むまでの間だけ動画と出る。
- 試験: サーバーは `a_webm_of_sound_alone_is_audio_and_any_other_stays_the_video_its_name_says`・
  `a_webm_head_that_lies_about_its_sizes_is_no_sound`・`a_webm_of_sound_alone_is_no_photo`・
  `a_webm_is_sound_or_video_by_its_tracks`・`a_webm_of_sound_alone_is_taken_as_audio`・
  `the_catch_up_pass_looks_again_at_a_video_with_no_picture`。画面は `webmSniff.test.ts`・
  `webmViewer.test.ts`・`webmSound.test.tsx`・`composerWebmSound.test.tsx`。`serverThumbnailExtensions.test.ts` の
  `SHARED` の一覧に `webm` を足した。

## 前からあるファイル

- エクスプローラーのアイコン・プレビュー・チャットのファイルの見分けは、開く・描くたびに先頭を読むので、前からある
  ファイルもそのまま音になる。
- 写真のギャラリーにすでに入っている音だけの WebM: 前から索引のワーカーは「動画の流れが無い」(`no video stream`) として
  解析を飛ばし、写真の行には残していた。写真の取りこぼしを拾う道 (`PhotoWalk`、起動のときと母線から遅れたとき) が、
  この印のある写真をもう一度キューに入れ、キューが先頭を読んで外す (`photo_needs`、試験
  `the_catch_up_pass_looks_again_at_a_video_with_no_picture`)。dev に入れて起動したあとに消える。先頭で分からない
  WebM (Tracks が 64 KiB より後ろ) は、拾う道のたびに読み直されて、また印が付くだけ。`.webm` だけを拾い直す: 音だけの
  `.mp4` なども同じ印が付くが、先頭で何も分からないので、拾い直すと拾う道のたびにキューに入ってしまう。
- 写真の行の無い音だけの WebM は、拾う道のたびにキューに入り (行が無いので)、先頭を 1 回読んで何もしない (消すものが
  無く、知らせも出ない)。拾う道の記録の `changed` の数にはそれが入る。
- チャットに前に上げた `.webm` の記録 (`UploadMeta`) は `video/webm` のまま (書き直さない)。

## 確かめたこと

- `cargo test -q` (fs): 1758 passed (2 つの cargo を並べて流したときに `a_folder_of_the_callers_own_is_deleted_whole` が
  1 度落ちたが、単独でも、全体を 1 つで流し直しても通る)。`cargo test -q -p rag-core`: 332 passed・1 failed
  (`logging::tests::source_tree_logs_through_tracing_not_the_console` が `src/ai_chat/design/import/tests.rs` の `println!` を
  言う。この変更より前のコミット `682fd810` のもので、ここでは触っていない)。`cargo clippy -q --all-targets`: 何も言わない。
- tsc・eslint (変えたファイル。前からの `any` の警告だけ)。
- vitest (`src/components/FileExplorer`・`src/chat`・`src/components/RagSystemChat`・`src/__tests__`・`src/utils`・`src/lib`・
  `src/pages`): 落ちるのは前からの style の番人 (`breakpoints`・`cssModules` の 2 つ・`cssLayers`) と、負荷で揺れる
  `modalDialogs` だけ (前の回では `controlNames`・`voxParser` も揺れたが、単独で通る)。`registry.test.ts` の拡張子を
  分け合うビュワーの一覧に `webm: audio-analysis > audio-analysis-webm` を足した。

## まだ名前で動画と出る所

依頼の「その他すべて」のうち、次は名前で決めたまま ([webm-audio-only-remaining-2026-12-15.md](../plan/done/webm-audio-only-remaining-2026-12-15.md) に分けた):

- チャットの道具が見せるエクスプローラーのファイル (`present_files` などのカード): サーバーは種類を付けず
  (`fs_helpers.rs`、画面が名前で読む)、チャットの部品は名前で動画のタイルにする (`appFileKind`)。タイルのサムネイルが
  無ければアイコンは音になる (`FileIcon`) が、タイルの形は動画のまま。開くとプレビューは音のプレーヤー。
- チャットに前に上げた `.webm` の記録 (`video/webm`) の添付カード。
- 種類で数える所 (写真の絞り込みの `video`、メディアの詳しい情報の `mediaType`) は、メタデータの種類 (名前で決まる
  `media_kind_for_name`) を使う。

## dev に入れたこと

- コミット `001f35fb`。2026-12-15 02:46〜02:52 に `./async-setup.sh --dev rag-dev.toml` (exit 0)。この前の 02:33 の入れ直しは、写真の拾い直し
  (`photo_needs`) を足す前のもので、数えない。
- `rag-backend`・`rag-index-worker`・`rag-frontend-dev`・`rag-sandbox-broker` が active、失敗したユニットは無い。
  `journalctl -u rag-backend` に 02:51 から warning 以上・panic は無い。`/api/fs/user/events` はログイン無しで 401。
- dev の画面 (vite) が新しい `webmSniff.ts` と `audio-analysis-webm` の行を出していることを見た。
- dev の写真の行に `.webm` は 1 つも無かった (`photo_assets` の `extension = 'webm'` が 0 件) ので、前からある音だけの
  WebM が外れるところは dev では見られない (試験 `the_catch_up_pass_looks_again_at_a_video_with_no_picture` と
  `a_webm_of_sound_alone_is_no_photo` で見た)。
- 音だけの WebM を dev に置いて画面で見るのは、ログインが要るので U72 に回した。

## 利用者が見ること

U72 (`user-actions-2026-11-24.md`)。
