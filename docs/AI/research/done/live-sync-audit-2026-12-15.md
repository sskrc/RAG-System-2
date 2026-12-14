# 写真・ほかの機能で、ほかのクライアントへ伝わらないもの (2026-12-15)

利用者の報告 (2026-12-15): 「顔のグループ化、写真アルバムの生成とかも一部の機能で同期が行われない。私が上げた部分以外も
確認してすべてのクライアントで同期するように」。チャットは別に直した (chat-live-sync-2026-12-15.md)。

洗い出しはエージェントに頼み、ここにはコードで確かめたものだけを書く。確かめていないものは最後の節に分けて書く。

## 仕組み

- 写真の知らせは `FsEvent::PhotoUpdate { event: PhotoEvent }` で、`event_tx` (ファイルの木と同じ母線) を通る。
  `GET /api/fs/photos/events` (`api/photos/events.rs` の `photo_event_stream`) が、読む人に関わるもの
  (`photo_event_relevant`) を見える形 (`photo_event_as_seen_by`) にして SSE で流す。
- 画面は写真の面に 1 本 (`usePhotoEventStream`、`useReconnectingEventSource`)。300 ms まとめて `PhotoEventHub` に流し、
  面の部品が `usePhotoEvents` で受ける。問い (`photoEventScope`) に、開いているタブ (`tab`) と人・顔の塊を載せ、変わると
  つなぎ直す。
- 利用者ごとの知らせの流れ `GET /api/fs/user/events` (`UserNews`) は、チャットのために 2026-12-15 に作った。いまはチャットの
  知らせだけ。

## 伝わらないもの (確かめた)

- **A1 アルバム**: `api/photos/albums.rs` の作成・名前・削除・写真の追加と外し・表紙 (`create_album`・`patch_album`・
  `delete_album`・`add_album_items`・`remove_album_items`・`set_album_cover`) は何も知らせない。`AlbumsView` は写真の知らせも
  聞かない (`usePhotoEvents` を使う部品の中に無い)。アルバムは持ち主のもの (`photo_albums.owner_uid`、一覧は
  `WHERE a.owner_uid = ?1`)。
- **A2 人のフォルダー**: サーバーはフォルダーの作成・移動・外し・名前・削除で `PeopleChanged` を流す (`api/photos/people.rs`)
  が、画面の `usePersonGroups` は開いたときと自分の操作の後に読むだけで、知らせを聞かない。
- **A3 消えた人・人のいないフォルダーの知らせが、管理者でない人に届かない**: `PeopleChanged { asset_id: None }` は、管理者で
  なければ、その中の人・顔の塊の 1 つでも見えるときだけ届く (`photo_event_relevant`、`seen_people_and_clusters`、SR-94)。
  見えるかは届ける時に調べるので、`delete_person` (`person_deleted`) は人が消えた後で調べられ、した本人にも届かない。人の
  いないフォルダーの作成・削除 (`person_ids` が空) も同じ。
- **A4 開いている写真 (ライトボックス) の顔**: `usePhotoLightbox` は `asset_changed` と `asset_deleted` だけを見る。
  顔の移動・名前 (`people_changed`) では、開いている写真の顔の名前は替わらない。`people_changed` は画面へ出る前に写真の id を
  消される (`redact_photo_event_for_client`、SR-62) ので、どの写真の話かは画面には分からない。
- **A5 タブで絞った知らせ**: サーバーは `SimilarityChanged` を `tab` が `similar` の流れにだけ、人の絞りのある流れには
  その人のものだけを流す。写真の変化 (`asset_changed`) も、`tab` が `people`・`similar` の流れには流さず、人の絞りのある流れには
  その人の写真のものだけを流す (`photo_asset_event_matches`)。一方、似た写真の組 (`useSimilarGroups`)・人 (`usePhotoPeople`) は面 (`PhotoExplorer`) と同じ間ずっと
  在り、タブを替えても読み直さない。ほかのタブにいる間の変化は、戻っても出ない。
- **A6 取りこぼし**: ファイルの木の流れ (`api/system.rs` の `stream_events`) と写真の流れ (`photo_event_stream`) は、母線から
  遅れた (`Lagged`) 分を黙って捨てる (`res.ok()?`・`let Ok(..) = res else { return None }`)。写真の画面は、切れてつなぎ直した
  ときも読み直さない (`usePhotoEventStream` に `onOpen` が無い)。ジョブの流れ (`api/jobs.rs`) は遅れたら全体を送り直す。
- **A7 写真の索引の設定**: `patch_index_settings` (`api/photos/settings.rs`) は何も知らせない。ほかの画面は、どのフォルダーを
  写真に含めるかが変わったことを知らない。
- **A8 場所**: `PlacesView` は写真の知らせを聞かない。

A9・A10 と「まだ確かめていないもの」は [live-sync-audit-remaining-2026-12-15.md](../open/live-sync-audit-remaining-2026-12-15.md) に分けた。
A1〜A8 は [live-sync-photos-2026-12-15.md](../../prs/live-sync-photos-2026-12-15.md) で直した。

