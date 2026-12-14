# 写真の同期を全クライアントへ (2026-12-15)

調査は [live-sync-audit-2026-12-15.md](../../research/done/live-sync-audit-2026-12-15.md) (A1〜A10)。チャットは
chat-live-sync-2026-12-15.md で直した。

## 方式

- 写真のものは写真の流れ (`/photos/events`) に、持ち主だけのもの (アルバム・索引の設定) は利用者ごとの流れ
  (`/user/events`、`UserNews`) に載せる。新しい流れは足さない。
- 取りこぼしたとき (`Lagged`)・つなぎ直したとき・問いが替わったときは、画面が全部読み直す (`resync`)。写真の画面では
  `PhotoEventBatch.resync` として部品の全部に渡し、各部品は「スキャンが終わった」と同じに読み直す。
- 人の知らせ (`PeopleChanged`) には、した人 (`actor`、画面には出さない) を持たせ、した人の画面には必ず届ける (A3)。
  ほかの人に届ける決まり (SR-94) は変えない。

## 段

| # | 内容 | 状態 |
| --- | --- | --- |
| P1 | サーバー: ファイルの木と写真の流れが、遅れたら `{"type":"resync"}` を送る (A6) | ✅ |
| P2 | 画面: 写真の流れの `resync` (知らせ・つなぎ直し・問いの替わり) を `PhotoEventBatch.resync` で全部品へ。ギャラリー・人・似た写真・カメラ・数・ライトボックス・人の写真が読み直す (A5・A6) | ✅ |
| P3 | サーバー: `PeopleChanged.actor`。した人には見える人が無くても届く (A3) | ✅ |
| P4 | 画面: 人のフォルダー (`usePersonGroups`) が `people_changed`・`resync` で読み直す (A2) | ✅ |
| P5 | 画面: ライトボックスが、開いている写真の `people_changed` で詳しい情報を読み直す (A4) | ✅ |
| P6 | サーバー: `UserNewsItem::Photos { change: albums / settings }`。アルバムの操作と索引の設定で持ち主へ知らせる (A1・A7) | ✅ |
| P7 | 画面: 利用者ごとの流れを写真からも聞けるようにする (`userChanges.ts` を一般にする)。アルバムの面が `albums`・写真の消え・`resync` で読み直す。索引の設定の知らせは写真の面の全部を読み直す (A1・A7) | ✅ |
| P8 | 画面: 場所 (`PlacesView`) が写真の変化・消え・`resync` で読み直す (A8) | ✅ |
| P9 | 試験・tsc・eslint・cargo test・clippy。dev に入れる。2 つの画面で見るのは user-actions へ | ✅ (dev に入れた。2 つの画面で見るのは user-actions の U71) |

A9 (権限の変更)・A10 (ジョブ)・調査の「まだ確かめていないもの」は、この段の後に分けて扱う (調査は open に残す)。
実装は [live-sync-photos-2026-12-15.md](../../prs/live-sync-photos-2026-12-15.md)。
