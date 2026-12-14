# 写真の同期を全クライアントへ (2026-12-15)

利用者の依頼 (2026-12-15): 「顔のグループ化、写真アルバムの生成とかも一部の機能で同期が行われない。私が上げた部分以外も確認して
すべてのクライアントで同期するように」。

調査は [live-sync-audit-2026-12-15.md](../research/done/live-sync-audit-2026-12-15.md) (A1〜A8。残りは
[live-sync-audit-remaining-2026-12-15.md](../research/open/live-sync-audit-remaining-2026-12-15.md))、
方針は [live-sync-photos-2026-12-15.md](../plan/done/live-sync-photos-2026-12-15.md)。チャットは
[chat-live-sync-2026-12-15.md](chat-live-sync-2026-12-15.md) で先に直した。

## 変えたこと

- **取りこぼしを言う** (A6): ファイルの木の流れ (`api/system.rs`)・写真の流れ (`photo_event_stream`)・利用者ごとの流れが、
  母線から遅れたら `{"type":"resync"}` を送る (`api::util::resync_event`)。前は黙って捨てていた。エクスプローラー
  (`useFsWatcher`) はこれを受けて開いているフォルダーを読み直す。
- **写真の面の読み直し** (A5・A6) — タブ・人を替えてつなぎ直すと全部を読み直すのは、サーバーが写真の変化もタブ・人で絞る
  (`photo_asset_event_matches`) ので、ギャラリーもほかのタブにいる間の変化を知らないため: `PhotoEvent` に `resync` を足し、`PhotoEventBatch.resync` にした。写真の流れが
  つなぎ直したとき (切れて戻った・タブや人を替えて開き直した)、サーバーが `resync` と言ったとき、利用者の写真の設定が
  ほかで変わったときに出る。ギャラリー・数・カメラ・人・似た写真・人の写真・ライトボックス・アルバム・人のフォルダー・場所が
  読み直す。タブで絞った知らせ (似た写真・人) をほかのタブにいる間に落としても、戻ったときに読み直される。
- **人の知らせを、した人に必ず届ける** (A3): `PhotoEvent::PeopleChanged.actor` (した人の uid、画面には出さない)。
  届ける決まりで、読む人がした人なら、見える人が 1 人もいなくても届く (共有の流れは除く)。人を消したとき・人のいない
  フォルダーを作った・消したときに、した人のほかの画面が知らなかった。ほかの人に届ける決まり (SR-94) は変えていない。
  画面の API (`people.rs`・`faces.rs`) からの知らせに付け、ワーカーのものには付けない。
- **人のフォルダー** (A2): `usePersonGroups` が `people_changed`・`resync` で静かに読み直す (スピナー無し、失敗しても
  エラーの行を替えない)。
- **ライトボックス** (A4): `people_changed` (顔の移動・名前) か `resync` で、開いている写真の詳しい情報 (顔) を読み直す。
  `people_changed` は画面へ出る前に写真の id を消される (SR-62) ので、どの写真の話かは問わない。最初は写真の id で絞って
  いたが、本物の流れでは id が来ないので一度も働かなかった (試験は id のある束を直に流していた)。後のコミットで直した。
- **アルバム・写真の設定は持ち主へ** (A1・A7): `UserNewsItem::Photos { change: albums | settings }`。写真の店
  (`PhotoStore::with_news`) がアルバムの作成・名前・削除・写真の追加と外し・表紙、写真の索引の設定の保存で知らせる。
  画面の API もチャットのアルバムの道具も、店を通るので両方とも届く。変わらなかったとき (ほかの人のアルバム、0 枚の
  追加・外し) は知らせない。
- **利用者ごとの流れを共有にする**: `lib/userNews.ts` (`watchUserNews`・`readUserNews`)。ページに 1 本で、チャット
  (`components/RagSystemChat/userChanges.ts` はこの上の薄い層になった)・写真が一緒に聞く。
- **アルバムの面** (A1): `albums` の知らせ・写真の消え・`assets_moved`・`resync` で、一覧と開いているアルバムを静かに
  読み直す (読み込んだ分は保つ)。開いているアルバムがほかで消されたら、エラーを出さずに閉じる。
- **場所** (A8): `PlacesView` が、場所の変わりうる写真の変化 (`file_event`・`rescan`・`analysed`)・消え・スキャン・移動・
  `resync` で場所の一覧を静かに読み直す。索引づけ中は知らせが続くので、止んでから 2 秒後に 1 回読む。選んでいる場所の写真は、
  消えたものを外す。

## 確かめたこと

- サーバー: 足した試験は `user_events.rs` の 1 件 (アルバムの作成・名前・削除・設定の保存が持ち主に届き、変わらなかった
  操作とほかの人には届かない)、`api/photos/mod.rs` の `a_people_change_reaches_only_who_sees_the_people` への追記 (した人は
  見えない人の知らせも受け、共有の流れとほかの人は受けない。ids は見えるものだけ)、`events.rs` の 1 件 (遅れた写真の流れが
  最初に `resync` を送り、その後は前のとおり)。
- 画面: `tsc --noEmit`・eslint が通る。足した試験は `photoLiveSync.test.tsx` の 6 件 (束の `resync`・
  写真の流れが戻ったとき・`resync` の知らせ・設定の知らせで全部を読み直し、アルバムの知らせではそうしない・人のフォルダーが
  静かに読み直す・アルバムの面がほかの画面で作ったアルバムを出す・ライトボックスが開いている写真の顔を読み直す・場所が
  まとめて 1 回だけ読み直す) と `useFsWatcherResync.test.tsx` の 1 件 (エクスプローラーが `resync` で開いているフォルダーを
  読み直す)。dev のコンテナで `vitest run src/components/Photos src/components/RagSystemChat src/chat
  src/__tests__ src/lib src/hooks` が、前からの見た目の番人 (breakpoints・cssModules の 2 件) と重いときの `cssLayers` のほかは通る。
- `cargo test` (`fs` の lib 1754 件) が通り、`cargo clippy --all-targets` は何も言わない。

## dev に入れたこと

- 2026-12-15 02:00–02:07 に `./async-setup.sh --dev rag-dev.toml` (終わりの値 0、6 分 21 秒)。`rag-backend`・`rag-frontend-dev` は
  active、`journalctl -u rag-backend -p err` は空。`/api/fs/user/events`・`/api/fs/photos/events` はログイン無しで 401。
- 2 つの画面で見るのは user-actions の U71。

## 残したこと

調査の A9 (共有の権限が変わった写真の出入り)・A10 (ほかのタブのジョブ)・A11 (消えた人を見ていたほかの人には届かない)、
調査で「まだ確かめていないもの」の機能 (live-sync-audit-remaining-2026-12-15.md)。

## コミット

- `dd40da2e`: 本体。
- 次のコミット: ライトボックスを id で絞らないように直した・`/api/fs/user/events` もログアウトで終わる試験 (SC-26) を足した。

