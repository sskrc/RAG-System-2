# 写真の旅行/イベント自動アルバム — 今ある材料と OSS の実装 (2026-09-19)

調査だけ。どう作るかの判断は [photo-auto-albums-2026-09-19.md](../../plan/done/photo-auto-albums-2026-09-19.md)。

**自動アルバムは行わない (2026-09-28 に利用者が判断)。** 調べた事実の記録として残す。ここに書いた行番号と関数の形は 2026-09-19 のもの。

## 調べたこと

「2026春 仙台旅行」のようなアルバムを写真から自動で作るために、
(1) このリポジトリに今ある材料と欠けているもの、(2) OSS の写真管理がどう実装しているか、
を一次ソース (コード) で確認した。

## 1. このリポジトリに今あるもの

| 材料 | 場所 | 状態 |
| --- | --- | --- |
| 撮影時刻 | `media_metadata.captured_at` | EXIF `DateTimeOriginal` を **UTC 秒として保存** (ゾーン無視、`common/media_values.rs` の規約)。`OffsetTimeOriginal` は読んでいない |
| GPS | `media_metadata.gps_lat / gps_lon / gps_alt` | あり |
| 逆ジオコーディング | `api/photos/places.rs` → Nominatim reverse (`zoom=18`) → `photo_geocode_cache` | `place_label` (POI か地名)・`full_address`・`postal_code` の 3 列だけ。日本の `full_address` は都道府県+市区+…を**区切り無しで連結**しており、都道府県・市を後から取り出せない |
| キャプション / CLIP | キャプションは Qdrant payload のみ (静止画は `media_frame_captions` に書かれない、動画フレームだけ)、CLIP は `photo_assets.image_embedding` | あり (`rag_index_worker` / `photo_index_worker` の clip)。詳細は image-search-architecture-2026-09-20.md §2 |
| 人物 | `photo_people` / `photo_face_clusters` | あり |
| アルバム | `photo_albums(owner_uid, title 1..100, cover)` + `photo_album_items(position)` | 手動のみ。自動/手動の区別や「ユーザーが改名した」の列は無い |
| 自動生成 + ユーザー判定の先例 | `photo_similarity_groups(group_key UNIQUE, status pending/notified/accepted/dismissed)` | 類似写真で既にこの形 |
| 可視性 / 母集団 | `asset_visible` / `asset_visibility_filter`、`photo_user_index_*` | 写真の母集団は **uid ごと**に違う (ACL + インデックス設定) |
| イベント駆動 worker | `photo_event_worker` (FsEvent → `PhotoEvent`)、`photo_similarity_worker` (mpsc で 1 asset ずつ) | 派生物をイベント駆動で作る先例 |
| LLM | `OLLAMA_CHAT_MODEL` / `OLLAMA_VISION_MODEL` | 命名に使える |
| API / UI | `/api/v1/internal/photos/albums` CRUD、`PhotoExplorer` の tab `'albums'` (`AlbumsView.tsx`) | 表示先はある |

### 欠けているもの

1. **構造化住所** (`country_code` / `state` / `city`)。`full_address` からは復元できないので、Nominatim の `address` から別列に保存し直す必要がある。
2. **タイムゾーン**。`captured_at` が UTC 扱いなので、「何日目か」「季節」の境界が JST で最大 9 時間ずれる。gap で切る処理には影響しないが、日付を出す処理には要る。
3. **時間×位置でまとまりを作る処理**。どこにも無い。
4. **自動アルバムの列** (種類・冪等キー・ユーザー改名・非表示)。

## 2. OSS の実装 (一次ソース)

### 2.1 Ente Photos (AGPL / Flutter / 端末内計算) — "Trips"

`mobile/apps/photos/lib/services/smart_memories_trip_calculator_v2.dart`

1. **拠点 (base) 検出**: 半径 10 km で位置クラスタ → 1.5 km でマージ。写真 ≥10 枚、撮影日 ≥10 日、≥6 週、≥2 月、期間 ≥45 日、
   120 日窓の中に ≥12 撮影日、を全部満たすクラスタを拠点。直近 90 日に写真があれば「現在の拠点」。
2. **区切り**: 拠点外の写真だけを時間順に見て、前の拠点外写真との **gap >15 日**、または**間に拠点の写真が挟まった**ら切る (`_segmentAwayFilesByTime`)。
3. ブロック内を半径 25 km で位置クラスタ、5 枚未満は捨て、800 km 以内の連鎖をまとめる。
4. **有効な旅行**: 日数 ≥2 かつ ≤30、写真 ≥20、拠点から 10 km 以上。2 日以内・25 km 以内の近い旅行はマージ。
5. **命名**: 逆ジオ API を使わず、端末内の都市索引 (`CitySearchIndex`) に写真を当てる。最多都市が**過半**なら都市名、
   過半が無く国が 1 つなら国名 (拠点の国は除外)、それ以外は無名。
6. 再計算は 3 日ごと (`kMemoriesUpdateFrequencyDays = 3`)。identity key で前回の旅行と対応付ける。

「アルバム」ではなく期限付きの「メモリー」(表示 10 日) として出す。

### 2.2 Nextcloud Journeys (thrillfall/journeys, AGPL / PHP) — Memories 依存の別アプリ

元は Memories 本体への PR (pulsejet/memories#1439, TimeGap / HDBSCAN)。作者が
「このクラスタリングでは不十分。本体に統合するのも重すぎる」として 2025-05 に閉じ、別アプリにした。

- `Clusterer::clusterImages`: 時間順に舐め、**gap > 時間閾値** または **直前の位置付き写真との距離 > 距離閾値**で切る (関数既定 24 h / 100 km)。
- `clusterImagesHomeAware`: 自宅 (lat/lon/半径、既定 50 km) の内/外で写真にフラグを付け、**近くと遠くで閾値を変える**
  (README 既定: 近 24 h・25 km、遠 36 h・50 km)。近⇄遠の切り替わりも境界。
- `HomeLocationDetector`: 位置をグリッドに丸めて数え、最多セルの重心を自宅。
- `ImageLocationInterpolator`: GPS 無し写真は前後 6 h 以内で、前後の写真同士が 1 km 以内なら位置を補間。
- `ClusterMerger`: 同じ国 (OSM admin_level=2) で 7 日以内の隣接クラスタをマージ (ロードトリップの休息日対策)。
- `ClusterLocationResolver`: Memories の Places (OSM 行政境界 admin_level ≤8) で最多の名前。広い階層を優先するオプションあり。
- 増分 (前回の最後のクラスタ以降だけ)。`--from-scratch` でもユーザーの改名は **Jaccard ≥0.5** の重なりで新クラスタに再付与。日次 BackgroundJob。

### 2.3 LibrePhotos (MIT / Django) — Auto Albums ("Events")

`apps/backend/api/autoalbum.py`, `api/models/album_auto.py`

- **時間だけ**。`exif_timestamp` 順に、直前の写真との差が **1 日 12 時間未満**なら同じグループ。位置は使わない。2 枚以上でアルバム。
- タイトル: 「曜日 時間帯 (Morning 等) + `with` 人名上位 2 + `in` 地名上位 2」。空なら `Album from YYYY-MM-DD`。
- 毎回全件再生成。gap が一定なので**家での日常写真も全部アルバムになる**。

### 2.4 PhotoPrism (AGPL / Go) — Moments

`internal/photoprism/moments.go`, `internal/entity/query/moments.go`

- SQL の集計だけ: 月×年 (閾値 1)、国×年 (閾値 `log2(N)+1`、最小 3)、州×国 (1)、ラベル (同)。
- タイトルは `Germany 2020` / `Bavaria / 2020` / `Bavaria / January 2020` / `January 2020`。
- 旅行やイベントの切り出しは無い。「国×年」が旅行に一番近い粒度。

### 2.5 Immich (AGPL) — 本体には無い

- Roadmap に「events / locations / people に基づく memories 自動作成」「ルールに基づくアルバム自動作成」は載っているが、
  Discussion #7437 (Enhanced Memories / Trips) は 2024-11 時点で未実装。
- 外部 CLI が 3 つ。`immich-auto-albums` (説明欄に `[auto-albums] kind=trip key=YYYY-MM-DD` マーカー、
  ユーザーがタイトルを変えたらそれを所有扱いで保持、45 日以内・50% 重なりで同一視)、
  `immich-my` (時間・lat・lon のスイープ、市/国名で命名)、`Immich Trip Albummer` (自宅の市を設定、時間 gap と国の変化で分割、説明欄マーカーで冪等)。

### 2.6 共通して見えること

- 全実装が「**時間順に並べて gap で切る**」を骨格にしている。位置の使い方は 2 つ:
  (a) 拠点/自宅からの距離で「旅行か日常か」を分ける、(b) クラスタ内の距離 jump で切る。
- 「自宅」を持つ実装 (Ente / Journeys / Trip Albummer) だけが旅行を日常から分離できている。持たない LibrePhotos は全部がイベントになる。
- 命名は「地名 (最多・過半) + 期間」。LLM を使う実装は無い。地名の階層は「過半を取れる最も細かい階層」(Ente) か「最多の行政区」(Journeys)。
- 冪等性: identity key (Ente) / 説明欄マーカー (Immich 系) / Jaccard 再付与 (Journeys) のいずれかで、再計算後もユーザーの改名を保つ。
- 計算は端末内か日次のバックグラウンド。全部 O(N log N) の単純処理で、ML は使っていない。
- 密度クラスタリング (HDBSCAN) を試した Journeys の作者は「不十分」と結論して時間 gap + 距離に戻した。

## 出典

- Ente: https://github.com/ente-io/ente (`smart_memories_trip_calculator_v2.dart`, `smart_memories_service.dart`, `smart_memory_constants.dart`)
- Journeys: https://github.com/thrillfall/journeys 、元 PR https://github.com/pulsejet/memories/pull/1439
- LibrePhotos: https://github.com/LibrePhotos/librephotos (`apps/backend/api/autoalbum.py`, `api/models/album_auto.py`)
- PhotoPrism: https://github.com/photoprism/photoprism (`internal/photoprism/moments.go`, `internal/entity/query/moments.go`)、https://docs.photoprism.app/user-guide/organize/moments/
- Immich: https://immich.app/roadmap 、https://github.com/immich-app/immich/discussions/7437 、
  https://github.com/elevatebart/immich-auto-albums 、https://github.com/faeton/immich-my
