# 写真の絞り込みを MediaFilter の 1 つにした (段 P3、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 P3 (AR-68)。前の段: `architecture-review-photo-ids-2026-10-18.md`。

写真の絞り込みを 1 つ足すには、10 か所以上を直す必要があった。

- 要求の型 (`SearchPhotosRequest`) と、ストアの問い合わせの型 (`PhotoAssetQuery`) が、同じ欄を別々に持っていた。要求から問い合わせへの変換は、全欄を手で並べていた (検索とチャットのツール)。
- カメラと場所は、単数の欄と複数の欄が並んでいた (`camera`・`cameras`、`place`・`places`)。
- 人物は 3 つの欄で表していた (`person_ids`・`person_match`・`person_id_groups`)。チャットの `people_match=all` は `person_id_groups` にしか無く、落とすと人物の絞り込みごと消えた (PA-20)。

メディアのメタデータの検索の写し (`MediaMetadataQuery` とその SQL、`ListAssetsQuery`、補助の関数の重複) は、前の段で消えていた。

## 変えたこと

- `photo_store::MediaFilter` を置いた。写真の一覧と検索が受ける絞り込みは、これ 1 つである。
  - 欄: `media_type`・`cameras` と `camera_match`・`places` と `place_match`・`gps_bounds`・`date_from`・`date_to`・`dir_prefixes`・`person_groups`・`cluster_ids`
  - `Match` は `any`・`all` の列挙型 (`or`・`and` も受ける)。
  - 人物は `person_groups` の 1 表現にした。どのグループも写っている必要があり、グループの中は誰か 1 人でよい (名前が何人かに当たることがある)。「A か B」は `[[A, B]]`、「A と B」は `[[A], [B]]`。
- `PhotoAssetQuery` は `filter: MediaFilter` を持ち、自分の欄は一覧の都合 (語・uuid・ino・範囲・見える範囲・ページ) だけにした。
- SQL は `append_media_filter` の 1 本にした。`list_assets` はこれを呼ぶ。
  - 緯度の順と範囲の整え (`PhotoGpsBounds::normalized`) は、ここで行う。API の側の `GpsBoundsRequest` と変換は消した。
- 要求 `SearchPhotosRequest` は、語と `MediaFilter` (serde の flatten) とページだけにした。
  - 検索の変換 `base_query` は、絞り込みをそのまま渡す。
  - 共有のギャラリーは、`filter.dir_prefixes` を共有の中に絞る。
- チャットの photo_search も `MediaFilter` を組む。人物は、名前ごとに 1 グループ (`all`) か、全部の当たりで 1 グループ (`any`)。
- フロントの要求を新しい形にした。
  - 絞り込みのバー: `cameras: [カメラ]`、人物は `person_groups`。
  - 人物のページ: `person_groups: [[id]]`。場所のページは前から `places`・`gps_bounds` だった。

写真のイベント (SSE) の聞き手の絞り込み (`PhotoEventsQuery`) は、要らない読み直しを減らす目安で、種類・フォルダ・人物・クラスタだけを見る。SQL の絞り込みとは別のものとして残した。

## 確かめたこと

- 全体の試験 (Rust 1574 件、フロント 1816 件)・clippy・tsc が通った。
  - 一覧の試験 (カメラ・場所・日付・フォルダ・人物の any と all とグループ・候補との交わり) と、検索の試験 (種類・人物のグループ) は、新しい型でそのまま通る。
  - 足した試験 (フロント): 人物の `any` は 1 グループで送る。
- dev に入れて確かめた。

  | 絞り込み | 件数 |
  | --- | --- |
  | 無し | 60 (続きあり) |
  | `cameras: [iPhone]` | 6 |
  | `cameras: [iPhone, Pixel]` | 7 |
  | `cameras: [iPhone, Pixel]`、`camera_match: all` | 0 |
  | `places: [横浜市]` | 110 |
  | `places: [横浜市, 川根本町]` | 160 |
  | `places: [横浜市, 平戸]`、`place_match: all` | 81 |
  | 場所の名前そのもの (平戸五丁目, 横浜市, 日本) | 77。場所の一覧の数と同じ |
  | `person_groups: [[1, 2]]` | 19 |
  | `person_groups: [[1], [2]]` | 1 |
  | `media_type: video` | 25 |
  | 緯度を逆に書いた `gps_bounds` | 60 (続きあり)。整えてから絞る |

  - チャットの photo_search (`places: [横浜市]`・`queries: [建物]`) は 7 件を返した。
