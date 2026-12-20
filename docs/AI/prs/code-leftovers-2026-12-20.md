# Claude だけで進められる残りを片付けた (2026-12-20)

方針と進みは [code-leftovers-2026-12-20.md](../plan/done/code-leftovers-2026-12-20.md) (plan)。段ごとにコミットし、この文書に書き足す。

## L1・L2・L12 管理の設定と SMB の状態を、ほかの画面へ伝える (live-sync B6・B10)

### 起きていたこと

- 設定の画面は、開いたときに設定を 1 回だけ読む。保存では設定を丸ごと PATCH で送っていた。古いタブで保存すると、
  そのタブで触っていない設定まで送り直すので、ほかの管理者がその後に変えた値を黙って元に戻していた。
- SMB の状態 (用意済みの印) と、管理の外部マウントの一覧も、画面を開いたときに 1 回だけ読んでいた。

### 変えたこと

- **変えた設定だけを送る** (L1): 画面は読んだときの設定 (`loadedConfig`) を持ち、保存では、それと違う設定だけを送る
  (`configService.ts` の `changedSettings`)。サーバーは受け取った設定を、持っている設定の上に重ねる
  (`SettingsLayer::overlay`)。そのため、触っていない設定は送られず、ほかの管理者の値がそのまま残る。何も変えていなければ何も送らない。
- **ほかの管理者の保存を伝える** (L2): 利用者ごとの知らせ (`GET /api/fs/user/events`) に `{"type":"settings"}` を足した。
  設定の保存と、外部マウントを外したときに、サーバーは管理者全員にこれを言う。管理者全員へ言う知らせは、持ち主を
  `ADMINS` (`u32::MAX`。どのアカウントの uid でもない) にする。管理者かどうかは、ストリームを開いたときでなく、
  知らせを渡すときに確かめる (`user_events::event_for`)。
  - 設定の画面がこれを聞くと、設定を読み直す (`takeServerSettings`)。ここで編集して保存していない設定は残し、
    それ以外はサーバーの値にする。両方が変えた設定は、名前を挙げて「保存すると、ここでの値で上書きする」と言う。
  - 保存の途中なら読み直さない (保存のほうが、終わってから読む)。
- **SMB の状態とマウントの一覧** (L12): SMB を有効にしたら、その利用者に `{"type":"smb"}` を言う。設定の画面はこれを聞いて
  SMB の状態を読み直す。管理の外部マウントの一覧 (`DetachedMounts`) は、`settings` の知らせで読み直す。
  - SMB が使えるかどうか (`FS_SMB_ENABLED`) は env で決まり、動いている間は変わらないので、知らせは要らない。
- どの画面も、知らせを取りこぼしたとき (`resync`) には読み直す。

### 確かめたこと

- `cargo test -p fs --lib -- user_events user_news api::config api::smb`: 21 passed。新しい試験は
  `an_item_for_the_admins_reaches_admins_only` (管理者でない読み手には届かない)。
- tsc (`tsconfig.app.json`)・eslint (変えたファイル)・vitest (`configService.test.ts`・`components/Settings`・
  `components/Config`、42 passed)。新しい試験は、送るのが変えた設定だけであることと、ほかの管理者の値を取り込みつつ、両方が変えた設定を名指すこと。
- 2 つの画面で同時に開いて確かめるのは、user-actions に写す (この文書の最後に書く)。

## L3 出力の上限で切れた答え (chat-reply-cut-at-output-limit-2026-11-25.md)

- ハーネスは `finish_reason` を見ていなかった。モデルのサーバーが 1 回の出力の上限で切った答えも、言い終えた答えと
  同じく「完了」になっていた。思考だけで上限に達したときは、本文が空のまま止まって見えた。
- `AgentLoop::step` は、切れた答え (`FinishReason::Length`) を `cut_at_limit` に渡す。空の答えを聞き直す道
  (「直前の応答は空でした」) には入れない。
  - 1 ターンに 1 回だけ、続きを頼む (`cut_reply_reprompt`)。考えを短くすること、長いコードや文書はファイルを書く
    道具で分けて書くことを言う。それまでに書いた本文は画面に残す (`take_back`)。
  - 切れた答えの中の道具の呼び出しは、引数の途中で切れているかもしれないので、実行しない。会話には本文だけを
    残す (呼び出しには結果が要るので、残すと次の要求が壊れる)。実行しなかったことはモデルに言う。
  - もう一度切れたら (または最後の段なら)、答えの終わりに「上限に達したため、ここで切れている。続けるには
    『続けて』と送る」と書いて終える (`cut_reply_said`)。
- 試験: `a_reply_cut_at_the_output_limit_is_asked_to_go_on_once_and_then_said_cut`。試験のモデル (`recording_model`)
  は、返事に `finish_reason` を書けるようにした。`cargo test -p ai-harness --lib`: 319 passed。

## L4 yt-dlp の失敗の理由を残す (yt-dlp-youtube-bot-check-2026-12-18.md)

- `ytdlp.rs` の `run` は、失敗の終了コードしか記録しておらず、stderr を捨てていた。
- `failure_reason` は、stderr の最後の `ERROR:` の行を取る。先頭の `[抜き出し器] <動画の id>:` を外し、URL を `<URL>` に
  替え、300 文字で切る。この理由を記録 (`reason`) に出し、モデルへの答えにも付ける
  (「yt-dlp が失敗しました: Sign in to confirm you're not a bot. ...」)。頼まれた URL・動画は記録に残さない。
- プロキシの経路でボットの判定にかかる件は直していない (research は open のまま)。

## L5 チャットの道具が見せる音だけの WebM (webm-audio-only-remaining-2026-12-15.md R1)

- `present_files` のカードと、会話のファイルをフォルダへ保存した行は、`kind` を付けていなかった。チャットの画面は
  名前で種類を決めるので、音だけの `.webm` を動画のタイルにしていた。
- サーバーが、`.webm` のファイルに限って先頭を読み (`ext_info_at_async`。W1 の見分け方と同じ)、音だけなら `kind: "audio"`
  を付ける (`fs_helpers.rs` の `kind_by_head`・`say_kind_by_head`)。画面は行の `kind` を名前より先に読む (`appFileKind`)
  ので、画面は変えていない。見分け方を 3 か所目に写すこともしていない。
- 試験: `a_webm_of_sound_alone_says_audio_by_its_head` (サーバーの見本で、音だけ・映像あり・切れたもの・別の拡張子)。
  `cargo test -p fs --lib -- ai_chat::fs_helpers ai_chat::fs_host ai_chat::chat_files ai_chat::turns::ytdlp ai_chat::uploads`: 62 passed。

## L6 前に上げた音だけの WebM の添付 (webm-audio-only-remaining-2026-12-15.md R2)

- ブラウザーは `.webm` を全部 `video/webm` として送る。サーバーが先頭を見るようになる (W3) より前に上げた添付は、
  行の MIME が `video/webm` のままで、会話の吹き出しのカードが動画として鳴らしていた。
- 会話の頁を返すとき (`ai_chat_view.rs` の `session_page`。持ち主にも、共有リンクの訪問者にも) に、MIME が
  `video/webm` の添付だけ先頭を読み、音だけなら `audio/webm` として返す (`sound_alone_mime`)。行は書き直さない
  (移行のコードは書かない)。画面は MIME で音か動画かを決める (`mediaKindOfAttachment`) ので、画面は変えていない。
- 試験: `a_webm_attachment_of_sound_alone_is_sent_as_audio`。

## L7 メディアのメタデータの種類 (webm-audio-only-remaining-2026-12-15.md R3)

- メディアのメタデータの表 (`media_metadata`、写真と動画だけ) に入れるかどうかを、名前で決めていた
  (`media_kind_for_name`)。音だけの `.webm` も `media_type: video` の行になり、詳しい情報の種類が「動画」になっていた。
- `media_types` に `media_kind_by_head` (名前を 2 つの型が分け合い、その片方が写真か動画か) と `media_kind_at`
  (先頭を読んで決める) を足した。`.webm` は先頭で決める。音だけなら、`.mp3` と同じく表の行を作らず、ファイルの
  自分の行 (rich metadata) に音として書く。
  - 決める所: ワーカー (`process_media_event`)・`ensure_media_metadata`・`extract_inode_rich_metadata`・
    `extraction_does_work`・詳しい情報の答え (`rich_metadata_answer`)。
  - 遅れを拾う道 (`needs_redo`・`MediaMetadataStore::describes`): `.webm` は、ファイルの自分の行が今のバイトを
    指していれば済んだとみなす。ワーカーは、動画の `.webm` でも自分の行に「見た」印を書く。
- 試験: `a_webm_of_sound_alone_has_no_photo_kind_by_its_head` (rag-core)・`a_webm_is_a_video_or_sound_by_its_bytes`
  (処理の後に、音だけには表の行が無く自分の行があること・動画には video の行があること・どちらも遅れとされないこと)。
- `cargo test -p rag-core --lib -- media_types`: 17 passed。`cargo test -p fs --lib -- media_metadata media_meta metadata_extractor
  ai_chat_view photo_event_worker photo_index`: 76 passed。
- 音だけの WebM の残り (R1〜R3) はこれで全部入ったので、plan の `webm-audio-only-remaining-2026-12-15.md` と research の
  `webm-audio-only-shown-as-video-2026-12-15.md` を done へ移した。

## L8 開いているフォルダ自体の名前の変更・削除・見えなくなったこと (live-sync B1)

- エクスプローラーの知らせの絞り (`affectsFolder`) は、開いているフォルダの中の行の変化しか拾っていなかった。
  フォルダ自体や上のフォルダの名前が変わっても、パンくずは古い名前のままだった。消えたり見えなくなったりしても、
  行が消えるだけで、そのフォルダに留まっていた。
- `useFsWatcher` に「ほかにも聞く知らせ」を渡せるようにした。エクスプローラーは、パンくずのフォルダ (根を除く) の
  `renamed`・`directory_deleted`・`acl_updated` を聞く (`movesShownFolder`)。
- 聞いたら `useFolderNavigation.followShownFolder` が開いているフォルダを読み直す。
  - まだ読めるなら、パンくずを今の名前と場所で作り直す。上のフォルダが読めないときは、古いパンくずの最後の名前だけ替える。
  - 消えた・見えなくなった (404・403) なら、古いパンくずを上へたどり、開ける最初のフォルダへ移る (根は必ず開ける)。
  - 網の失敗では何もしない。読んでいる間に利用者がほかへ移ったら、そちらを優先する。
  - 知らせを取りこぼしたとき (`resync`) にも確かめる。
- 試験: `movesShownFolder` (fsEventTargets.test.ts)。

## L9 ビューアで開いているファイルの上書き (live-sync B2)

- 上書きでは uuid が変わらず、`content_version` だけが上がる。プレビューは uuid で描くので、画像・PDF・動画・専用の
  ビューアは、古いバイトのまま残っていた。
- 上書きの知らせで、ファイルの行は新しい版になって戻る (`useLiveInodeSync` → `preview.follow`)。プレビューはその版
  (`bytesVersion`) を見て、古いバイトを描いている部品を作り直す。
  - 専用のビューア (`RegistryViewerHost`) は、版が替わると作り直す。ただし、ファイルに書くことがあるビューア
    (行が `readOnly` を渡すもの: 文字の編集・Office・draw.io など) は作り直さない。自分の保存でも版が上がるので、
    作り直すと開いている中身を失う。
  - 画像と動画の段 (`ZoomablePreviewImage`・`VideoPlayer`) は、版を key に入れる。画像の元の URL と縮小画像の URL には
    `v=<版>` を付け、ブラウザーの手元の写しを使わせない (サーバーは知らない問いを読まない)。
  - `contentKey` は変えていない。「文字で開く」・ガーバーのタブのような利用者の選びも持っているので、上書きで消さない。
    文字のエディターは、これまでどおり共同編集で取り込む。

## L10 詳細の面の要約・メタデータ (live-sync B7)

- 詳細の面は、ファイルの要約とメタデータを uuid ごとに 1 回だけ読んでいた。上書きの後も前の中身を見せていた。
- 面の鍵 (`sidebarDetailsKey`) に `content_version` を入れた。上書きで版が上がると、要約を読み直す。
- 要約の状態が `stale` (前のバイトの要約。作り直しは頼まれている) のときも、進みの流れ
  (`files/:uuid/summary/events`) を開く。作り直しが終わったら、新しい要約を読む。流れは、開いている間ずっと、見える
  ファイルの知らせを渡す (`stream_summary_events`)。
- メタデータ (`useRichMetadata`) は `version` を受け、版が替わったら問い直す (URL に `v=` を付ける)。答えが `pending`
  の間は、これまでどおり数秒ごとに問い直す。プレビューも同じ版で問う。
- tsc・eslint (変えたファイル)・vitest (`src/components/FileExplorer`・`src/hooks`): 222 ファイル 2277 passed。

## L11 チャットの記憶・予定・カスタム指示・共有、共有した会話の訪問者 (live-sync B8)

- 記憶・予定・カスタム指示・共有のリンクの窓は、どれも開いたときに 1 回だけ読んでいた。利用者ごとの知らせには、
  その種類が無かった。共有した会話の訪問者は、ページを開いた後のターンを受け取らなかった。
- **持ち主の窓**: 利用者ごとの知らせに `{"type":"chat_settings","change":"memory|schedules|instructions|shares"}` を足した。
  - 記憶は、足す・消す・オンオフで言う (モデルが記憶を足したときも)。
  - 予定は、作る・変える・消すと、実行を取ったとき・終えたときに言う (実行は持ち主を読んで言う)。
  - カスタム指示は、保存で言う。
  - 共有は、会話のリンクを作ったとき・消したときに言う (`services::sharing`。チャットの道具の作成も同じ道)。
  - チャットの部品は `ChatTransport.watchSettings` (任意) で聞く。記憶・予定・カスタム指示の窓は、`useChatSettingsNews`
    の数を読み込みの依存に入れて読み直す。カスタム指示の下書きは、ここで書き換えていなければ新しい値に替える。
    共有の窓 (`LinkShareModal`) は `reloadKey` で読み直す。
- **共有した会話の訪問者**: `GET /api/v1/public/shares/:token/chat/events` を足した。持ち主の知らせのうち、
  その会話の `chat` のものだけを渡す (`shared_chat_event`)。ほかの会話・ほかの人・持ち主のほかの知らせは渡さない。
  共有の写真の流れと同じく、共有と送り元の数で数え (`ShareStreams::take`)、共有が訪問者を入れなくなったら流れを
  終える (`end_stream_with_share`)。
  - 訪問者の画面 (`ChatReadOnlyView`) は、変化を聞いたら少し待って最新の頁を読み直す。読み直した頁の最初の
    メッセージより上に読み込んだ分は残す。ターンが始まったという知らせでは読まない (答えは終わりに読む)。
  - `sharedChatTransport` に `watchChanges` を足した (切れたら倍々で待って繋ぎ直し、繋がったら読み直す)。
- 試験: `a_visitor_hears_the_shared_conversation_only`・`an_item_reads_as_the_screen_reads_it` に `chat_settings` を足した。
  `cargo test -p fs --lib -- user_news user_events chat_shares ai_chat_store services::sharing api::shares schedules memory`:
  163 passed。tsc・eslint・vitest (`src/chat`・`src/components/RagSystemChat`・`src/components/common`・`src/lib`・
  `src/__tests__`・`src/services`): 188 ファイル 1323 passed。

## L13 共有アルバムの訪問者 (live-sync B13)

- アルバムの変更 (作る・名前・写真を足す・外す・表紙・消す) は、持ち主の利用者ごとの流れにしか言っていなかった。
  アルバムのリンクの訪問者の流れは、開いたときにアルバムにあった写真の知らせしか渡さず、足された写真や名前の変更は
  読み直すまで見えなかった。
- 利用者ごとの知らせの `photos` に、アルバムの変更ではその id を足した (`{"type":"photos","change":"albums","album_id":N}`、
  `UserNews::album`)。持ち主の画面はこれまでどおり読む (余分の欄は読まない)。
- 訪問者の流れ (`shared_gallery_events` のアルバムの枝) は、木の流れと持ち主の知らせを合わせて聞く。そのアルバムの
  知らせ (`album_news_reads_again`) を聞いたら、`resync` を送って読み直させ、何が変わったかは言わない。そのとき
  アルバムの写真を読み直し、足された写真の削除も渡すようにする。どちらかの流れで遅れて知らせを落としたときも読み直させる。
- 訪問者の頁 (`SharedView`) は、アルバムの名前を共有の情報 (`shareInfo`) から 1 回だけ読んでいた。写真の流れが
  `resync` を言ったら (`PhotoExplorer` の `onReadAgain`)、共有の情報を、読み込み中の表示を出さずに読み直す
  (`readInfoAgain`)。読めなかったときは今の表示を残す (共有が訪問者を入れなくなれば、流れのほうが閉じる)。
- 試験: `an_album_stream_says_to_read_again_when_its_album_changes` (ほかのアルバムの名前では何も言わず、このアルバムの
  名前で `resync`)・`only_the_albums_own_news_or_lost_news_reads_it_again`、`user_events` の試験に `album_id` を足した。
  `cargo test -p fs --lib -- user_news user_events api::shares photo_store`: 158 passed。

## L14 DICOM の枚 (view_file R1)

- チャットの `view_file` は、DICOM の何枚目かを選べなかった (ビューアの行が `openAt` を何も受けなかった)。
- DICOM の行に `takes: ['page']` を宣言し、`props` が `openAt.page` を `slice` として渡す。枚は文書の頁と同じく 1 から数える。
  `DicomPreview` は読み込みが終わったら、その枚へ動かす (`dicomSlice.ts` の `showSlice`、DWV の `setCurrentIndex`)。
  枚の数より大きければ最後の枚、動かせない像なら最初の枚のまま。
  - 1 つのファイルで枚があるのは多フレームの DICOM だけで、DWV はフレームを 4 番目の次元に置く (`[x, y, 1, フレーム]`)。
    DWV がスクロールする次元 (3 番目) は 1 なので、枚は「平面の次 (2 以上) で 1 より多い最初の次元」に沿って動かす
    (`sliceDimension`。DWV の道具もフレームは 4 番目の次元で動かす)。最初はスクロールの次元だけで動かしていて、
    多フレームのファイルでは何も動かなかった (見直しで見つけた)。
- `view_file` の `page` の説明に「DICOM は枚」を足した。
- 試験: `registry.test.ts` に `is the slice of a DICOM, asked as a page` を足した (宣言と `props` の突き合わせは前からの試験が全部の行で見る)。
  `dicomSlice.test.ts` (多フレーム・スクロールの次元・1 枚だけ)。tsc・eslint・vitest (`registry.test.ts`・`dicomSlice.test.ts`): 33 passed。
- 本物の DWV で: 見本の `test.dcm` から 3 フレームの DICOM を作り (1 枚目は元の絵・2 枚目は全部 0・3 枚目は縞)、
  `showSlice` を DWV と一緒に束ねてヘッドレスの Chrome で描いた。大きさは `[128,128,1,3]`、1・2・3 を頼むと
  位置が `[64,64,0,0]`・`[…,1]`・`[…,2]` になり、描いた絵 (赤の和) は 8367596・0・1764352 と替わった。9 を頼むと 3 枚目。
  アプリの中で描くのは、閉じ込めた dev のブラウザでの確かめ (chat-view-file-as-image-remaining-2026-12-01.md の R2・R4) で見る。

## L15 読み取り専用の表計算への `sheet_edit` (ClaudeSheet 段 0)

- 道具は、カードを作る前に `check_writable` を見て断る (前からのコード)。これを通す試験が無かった。
- 試験 `an_edit_of_a_sheet_the_user_may_only_read_is_refused_before_the_card` を足した。ほかの利用者の xlsx を、読めるが
  書けない利用者として直させると、カードを作る段でも、カードを押した後の段でも「書き込む権限がありません」で断る。
  Office の view は 1 つも開かない (数える偽の Office で見た)。自分の xlsx ではカードが出る。
  `cargo test -p fs --lib -- sheet_tools`: 7 passed。
- dev で本物のモデルに通すのは user-actions の U81 へ写した。

## 利用者に写した確かめ

2 つの画面・dev・本物のモデルでしか見られないものは、`user-actions-2026-11-24.md` の U81〜U87 に写した
(どの段のものかは plan の「終わったあと」)。

## 最後に流した試験

- `cargo test -p fs --lib` (絞りなし): 1786 passed。1 回目は `a_share_that_expired_during_the_body_takes_nothing`
  (共有へのアップロード、ここでは触っていない) が 1 度落ち、単独で 3 回・全体でもう 1 回流すと通った (負荷の下での時間の揺れ)。
- vitest (`src/components/Photos`・`src/pages`・`src/components/FileExplorer/Viewers`): 196 ファイル 2139 passed。
- clippy と、画面の試験の全部は流していない。dev には入れていない (U81〜U87 は dev を入れ直してから)。
