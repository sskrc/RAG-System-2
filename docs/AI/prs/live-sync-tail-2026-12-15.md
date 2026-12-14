# 同期の残り: 権限の変更・ほかのタブのジョブ・消えた人・人のフォルダー (2026-12-15)

利用者の依頼 (2026-12-15): 「顔のグループ化、写真アルバムの生成とかも一部の機能で同期が行われない。私が上げた部分以外も
確認してすべてのクライアントで同期するように」。前の分は [live-sync-photos-2026-12-15.md](live-sync-photos-2026-12-15.md)・
[chat-live-sync-2026-12-15.md](chat-live-sync-2026-12-15.md)。

調査は [live-sync-audit-remaining-2026-12-15.md](../research/open/live-sync-audit-remaining-2026-12-15.md) (A9〜A11)、
方針は [live-sync-tail-2026-12-15.md](../plan/done/live-sync-tail-2026-12-15.md)。

## 変えたこと

- **権限の変更で写真の面が読み直す** (A9・T4): 写真のワーカーの横に `relay_access_changes` (`workers/photo_event_worker.rs`)。
  母線の `AclUpdated` (持ち主・モード・ACL の変更と、木がフォルダーを作る・移すたびに出す読める人の集まりの知らせ) を集め、
  0.8 秒静かになったら (続くときは長くて 5 秒で) 1 回だけ見る。集めた inode のどれかが写真か、下に写真のあるフォルダー
  (または根) のときだけ `PhotoEvent::AccessChanged` を 1 つ出す。2000 個より多いときは 1 つずつ見ずに出す。母線に遅れて
  取りこぼしたときも出す。写真の流れ (持ち主・フォルダーの共有・アルバムの共有) はこれを `{"type":"resync"}` として送る
  (`photo_event_for_client`。中身は何も言わない)。画面はもともと `resync` で全部を読み直す。一覧の見える・見えないは
  その場の `inodes` を読む (`append_asset_visibility_filter`) ので、知らせのあとに読めば新しい。写真の検索の索引は別の
  仕事 (`Visibility`) で追いつく。
- **ほかのタブ・機械で始めたジョブ** (A10・T2・T3): `UserJobManager::with_news` で、ジョブが始まると利用者ごとの流れに
  `{"type":"jobs"}` (`UserNewsItem::Jobs`)。断られたジョブは知らせない。画面の `UserJobsProvider` は、その知らせ・ページを
  開いたとき・流れが戻ったときに `GET /api/fs/jobs` を読み、知らない**動いている**ジョブを「ほかの画面のもの」
  (`adopted`、`downloaded: true`) として転送の欄に加える。ダウンロードは始めた画面だけがする。終わったものは加えない
  (消した履歴を戻さない)。始めた画面では、知らせが `startJob` の答えより先に来て「ほかの画面のもの」として加わることが
  あるので、自分の言葉 (`start`・`track`) が来たら置き換える (ダウンロードの印も自分のものに)。ジョブの流れ
  (`/jobs/events`) は前のとおり動いているジョブがあるときだけ開く。`routes.jobs` に `GET` を足し、`listJobs` を足した。
- **消えた人を見ていた人** (A11・T1): 確かめると、消せるのは顔の無い人だけで、顔の無い人が見えるのは作った人と管理者
  だけだった。管理者が消す・ほかの人に合わせると、作った人の画面には届かなかった (先に試験を書いて落ちることを見た)。
  `PeopleChanged` の `actor` の横に `also_told: AlsoTold` (画面へは出さない): 消す・合わせる前に作った人を読み
  (`who_sees_only_by_creation`)、その人にも届ける。
- **人のフォルダー (組) の知らせ** (T1 で見つけた): 組の知らせは頼みが名指した人だけを名指していたので、名前だけの変更は
  誰も名指さず、した人と管理者にしか届かなかった。人のいない組は誰の一覧にも出る (`group_listed_for`) のに、作る・名前を
  変える・消す知らせはほかの人に届かなかった。`GroupNews` で、触った組 (作った組・移した先・抜けた組・変えた組・消した組) の
  前と後の人を名指し、どれかが前か後に空なら皆へ (`AlsoTold::Everyone`)。共有の流れには前のとおり届けない。

## 試験

- `an_empty_person_an_admin_removes_is_heard_by_its_creator` (直す前に落ちた)・`a_person_groups_news_reaches_whoever_lists_the_group`
  (`api/photos/mod.rs`)。
- `a_job_that_begins_is_told_to_its_owners_screens` (`services/user_jobs`)・`an_item_reads_as_the_screen_reads_it` に `jobs`。
- `changes_of_who_reads_what_are_told_once_when_they_concern_photos`・`a_change_of_readers_concerns_photos_when_photos_are_at_or_below_it`
  (`workers/photo_event_worker.rs`)・`a_change_of_who_reads_what_tells_every_listener_to_read_again` (`api/photos/mod.rs`)・
  アルバムの共有の `album_event_relevant` の 1 行 (`public_stream_tests.rs`)。
- 画面: `UserJobsProvider.test.tsx` に 3 件 (知らせで加わり、ダウンロードしない・開いたときと戻ったときに動いているもの
  だけ・知らせと答えのどちらが先でも始めた画面のものになり、1 回ずつダウンロードする)。前の 4 件は利用者ごとの流れと
  `listJobs` を差し替えて通る。

## 確かめたこと

- `cargo test -q` (fs): 1766 passed。`cargo clippy -q --all-targets`: 何も言わない。
- tsc・eslint (変えたファイル): 何も言わない。
- vitest (`src/contexts`・`src/lib`・`src/components/Photos`・`src/components/ChatFiles`・`src/components/RagSystemChat`・`src/chat`・
  `src/__tests__`・`src/hooks`・`src/components/FileExplorer`・`src/utils`・`src/pages`・`src/router`): 3842 passed。落ちるのは前からの
  style の番人 (`breakpoints`・`cssModules` の 2 つ) だけ。

## dev に入れたこと

- 2026-12-15 03:54〜04:00 に `./async-setup.sh --dev rag-dev.toml` (exit 0)。入れたのはこの記録と同じコミットの中身
  (コミットの前の作業ツリー。入れたあとに変えたのは文書だけ)。
- `rag-backend`・`rag-index-worker`・`rag-frontend-dev`・`rag-sandbox-broker` が active、失敗したユニットは無い。
  `journalctl -u rag-backend` に 03:59 から warning 以上・panic は無い。`/api/fs/jobs`・`/api/fs/user/events`・`/api/fs/photos/events` は
  ログイン無しで 401。dev の画面 (vite) が新しい `UserJobsProvider.tsx` (`listJobs`) を出している。
- 2 つの画面・2 人の利用者で見るのはログインが要るので U74 に回した。

## 利用者が見ること

U74 (`user-actions-2026-11-24.md`)。

## 残り

調査の「まだ確かめていないもの」(エクスプローラーの開いているフォルダー自体の変化・上書きされたファイルのビューアー・共有の
訪問者・管理の設定など) は、[live-sync-audit-remaining-2026-12-15.md](../research/open/live-sync-audit-remaining-2026-12-15.md) に
残る。
