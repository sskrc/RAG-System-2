# 同期の残り: 権限の変更・ほかのタブのジョブ・消えた人 (2026-12-15)

調査は [live-sync-audit-remaining-2026-12-15.md](../../research/open/live-sync-audit-remaining-2026-12-15.md) (A9〜A11)。
同じ依頼の前の分は `live-sync-photos-2026-12-15.md`・`chat-live-sync-2026-12-15.md`。調査の「まだ確かめていないもの」は
この方針に入れない (調べて分けるのは調査の仕事)。

## 方式

- **A9 権限の変更**: `AclUpdated` は珍しくない (木の読める人の集まりの記録が、フォルダーを作る・移すたびに出す。再帰の
  chmod は inode ごとに出す)。1 件ごとに写真の流れへ `resync` を送ると、取り込みのあいだギャラリーが読み直し続ける。
  写真のワーカーの中継で `AclUpdated` の inode を集め、静かになってから (最大の待ちあり) 1 回だけ見る: 集めた inode の
  どれかが写真そのもののときだけ、`PhotoEvent::AccessChanged` を 1 つ出す (写真が見えるかは写真自身の inode だけで決まる。
  フォルダーの下に写真があるかで決めると、フォルダーを作る・移すたびに全員が読み直す。コミットの後に直した)。写真の流れはこれを `resync` として送る
  (中身は何も言わない)。ギャラリーの一覧の見える・見えないは、その場の `inodes` の表を読む
  (`append_asset_visibility_filter`) ので、権限の書き込みが済んでから出る知らせのあとに読み直せば新しい。写真の検索の
  索引 (`Visibility` の仕事) は別に追いつく。共有のギャラリーの流れも同じに送る (共有は作った人として見るので、作った人の
  権限が変われば中身が変わる)。
- **A10 ほかのタブのジョブ**: 利用者ごとの流れに `{"type":"jobs"}` (`UserJobManager` がジョブを始めたときに知らせる)。
  画面 (`UserJobsProvider`) は、それと、開いたとき・流れが戻ったとき (`onResync`) に `GET /api/fs/jobs` を読み、知らない
  **動いている**ジョブだけを「ほかの画面のもの」(`adopted`、ダウンロードしない) として加える。終わったものは加えない
  (消した履歴が戻らない)。ほかの画面のものは流れを開かず、状態・段・進みの 1 割ごとの知らせで一覧を読み直して進める
  (HTTP/1.1 のブラウザーは 1 つのサーバーへ 6 本まで。コミットの後に直した)。ジョブの流れ (`/jobs/events`) はその画面の
  ものが動いているときだけ開く。始めた画面では、
  知らせが `startJob` の答えより先に来ることがある: 自分で始めた (`start`・`track`) ものは、先に加えた「ほかの画面のもの」を
  置き換える (どちらの順でも、始めた画面だけがダウンロードする)。
- **A11 消えた人**: 確かめると、消せる人は顔の無い人だけ (`delete_empty_person`) で、顔の無い人が見えるのは作った人と
  管理者だけ (`person_has_visible_assets`)。管理者は SR-94 の道で必ず聞く。漏れるのは、管理者が消したときの作った人だけ。
  消す前に作った人を読み、その人にも届ける (`actor` と同じく画面へは出さない)。顔の無い人を合わせて消すとき
  (`people_merged`) も同じ。先に落ちる試験を書いて確かめる。
- **A11 で見つけたこと — 人のフォルダー**: 組の知らせは頼みが名指した人だけを名指していた。名前だけ変える
  (`person_group_updated` の `members` 無し) と誰も名指さず、した人と管理者にしか届かない。人のいない組は誰の一覧にも
  出る (`group_listed_for`) のに、その知らせはほかの人へ届かない。触った組 (作った・移した先・抜けた組・変えた組・消した組) の
  前と後の人を名指し、どれかが前か後に空なら皆へ (`AlsoTold::Everyone`、共有の流れは除く)。

## 段

| # | 内容 | 状態 |
| --- | --- | --- |
| T1 | A11: 管理者が作った人の顔の無い人を消す・合わせると、作った人の流れに届く試験 (先に落ちることを見る) と直し。人のフォルダー (組) の知らせも: 触った組の前後の人を名指し、空の組 (誰の一覧にも出る) は皆へ | ✅ `an_empty_person_an_admin_removes_is_heard_by_its_creator` (直す前に落ちた)・`a_person_groups_news_reaches_whoever_lists_the_group` |
| T2 | A10 サーバー: `UserNewsItem::Jobs` と `UserJobManager::with_news`、始めたときに知らせる。試験 | ✅ `a_job_that_begins_is_told_to_its_owners_screens`・`an_item_reads_as_the_screen_reads_it` |
| T3 | A10 画面: `UserJobsProvider` がほかの画面の動いているジョブを加える (知らせ・開いたとき・`onResync`)。始めた画面が置き換える (両方の順)・ほかの画面はダウンロードしない・終わったものは加えない。試験 | ✅ `UserJobsProvider.test.tsx` の 3 件 (知らせで加わりダウンロードしない・開いたときと戻ったときに動いているものだけ・どちらの順でも始めた画面のもの) |
| T4 | A9: 写真のワーカーが `AclUpdated` を集めて、写真に関わるときだけ `AccessChanged` を 1 つ。写真の流れ (持ち主・共有) が `resync` で送る。試験 (まとめて 1 つ・写真の無いフォルダーは出さない) | ✅ `changes_of_who_reads_what_are_told_once_when_they_concern_photos`・`a_change_of_readers_concerns_photos_when_photos_are_at_or_below_it`・`a_change_of_who_reads_what_tells_every_listener_to_read_again`・`album_event_relevant` の 1 行 |
| T5 | 試験・tsc・eslint・cargo test・clippy。dev に入れる。目で見るのは user-actions へ (U74) | ✅ 03:54〜04:00 に dev へ (prs に記録)・U74 |
