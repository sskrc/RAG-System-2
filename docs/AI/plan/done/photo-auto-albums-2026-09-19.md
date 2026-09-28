# 写真の旅行/イベント自動アルバム (2026-09-19)

調査: [photo-auto-albums-2026-09-19.md](../../research/done/photo-auto-albums-2026-09-19.md)。

**行わない (2026-09-28 に利用者が判断)。何も実装していない。** 提案の記録として残す。
2026-09-28 の照合では、骨格 (材料が揃っている・FsEvent 駆動の先例がある) は成り立っていた。
ただし文面のいくつか (`asset_index_visible_for_user` は ACL を見ない、`AssetChanged` に `indexed` は無い、
ゾーンの無い EXIF の時刻は壁時計のまま UTC として保存されている、など) は今のコードと合っていない
([open-plans-review-2026-09-28.md](../../research/done/open-plans-review-2026-09-28.md) の 7)。やり直すなら、そこから書き直す。

## 方針

- **外部 OSS は持ち込まない**。材料 (時刻・GPS・逆ジオ・キャプション・人物・アルバム・イベント駆動 worker) は全部ある。
  欠けているのは「時間×位置で切る」小さいアルゴリズムと構造化住所と自動アルバムの列で、Ente v2 と Journeys の骨格を
  Rust で書く方が、写真の正 (VFS) を二重にインデックスするより安い。
- **旅行とイベントを分ける** (調査 2.6)。旅行 = 拠点から離れて複数日。イベント = 拠点近くの数時間の塊。
  誤検出が少ない旅行から入れ、イベントは任意の後段。
- 自動アルバムは `photo_albums` に同居させ `kind='auto'` で区別。**ユーザーの改名・非表示は冪等キーで保つ**。
- ファイル副作用は FsEvent 駆動 worker (fsevent-driven-architecture)。uid ごとに debounce して影響窓だけ再計算、日次で全体。
- 命名は決定論を既定 (`2026春 仙台旅行`)。LLM は任意の後段で、決定論の名前は必ず残す。

---

## 段 1. 下ごしらえ (構造化住所と時刻帯)

- [ ] `photo_geocode_cache` に `country_code` / `state` / `city` を足す (`0001_init.sql` を直接書き換え、db-redesign-no-legacy)。
      Nominatim の `address` から `state|province|region`、`city|town|village|municipality` を取る (`places.rs` に同じキー列挙が既にある)。
      `reverse_geocode_metadata` で同時に埋め、旧キャッシュは `resolved_at` を見て再解決 (1 req/s のレートは維持)。
- [ ] 日付・季節の計算に使う時刻帯を決める。`captured_at` の UTC 扱い (`media_values.rs`) は**変えない**。
      最初は設定 1 つ (`photos.auto_albums.tz`、既定 `Asia/Tokyo`) でよく、GPS→時刻帯推定と `OffsetTimeOriginal` は後回し。
      国内写真が主なら差が出ないため。

## 段 2. 旅行検出 worker

- [ ] `stores/photo_store/auto_albums.rs`: uid の母集団を SQL で取る (`asset_index_visible_for_user` と同じ条件、
      `captured_at` / `gps_*` / geocode の `state` `city` だけの細い行)。
- [ ] **拠点検出**: Ente 方式を簡略化。10 km グリッドでクラスタ → 写真 ≥N・撮影日 ≥D・期間 ≥45 日を満たすものを拠点。
      加えて設定に `home_location` (任意・手入力) を持ち、あればそれを優先 (Journeys / Trip Albummer 方式)。写真が少ない uid はこれが効く。
- [ ] **区切り**: 拠点外の写真を時間順に、gap > 36 h (旅行中は夜に写真が途切れる) か、拠点の写真を挟んだら切る。
      GPS 無し写真は Journeys 方式で補間 (前後 6 h 以内かつ前後同士 1 km 以内)。旅行ブロックの時間窓に入る GPS 無し写真は取り込む。
- [ ] **有効条件**: 写真 ≥ 設定値 (既定 15)。日帰りを旅行にするかは設定 (既定は 1 泊以上)。2 日以内・25 km 以内はマージ。
- [ ] **命名**: 期間の中央日から「年 + 季節」(3〜5 春 / 6〜8 夏 / 9〜11 秋 / 12〜2 冬、設定の時刻帯で)。地名は
      「過半を取れる最も細かい階層」(`city` → `state` → `country`) の上位 1〜2 個を「・」で連結。
      例: `2026春 仙台旅行` / `2026夏 仙台・松島旅行` / `2026冬 台湾旅行`。同じ uid で同名が衝突したら月を足す。
- [ ] **書き込み**: `photo_albums` に `kind ('manual'|'auto')`、`auto_key`、`title_auto`、`title_overridden`、`hidden` を足す。
      `auto_key = "trip:{start_day}:{geohash5}"` (uid は `owner_uid`)。items は差分更新。
      再計算で `auto_key` が変わったら Jaccard ≥0.5 の旧アルバムから改名・非表示を継承 (Journeys)。
- [ ] **worker** `photo_auto_album_worker`: `PhotoEvent::AssetChanged` (indexed) を購読し uid ごとに debounce (5 分) して
      影響窓 [t−30 日, t+30 日] だけ再計算。日次で全 uid 全期間。`PhotoEvent::AutoAlbumsChanged` を足して UI に流す。
- [ ] **設定**: `settings_table` に `photos.auto_albums.{enabled,min_photos,gap_hours,home_radius_km,tz,home_location}`
      (config-registry-and-toml の手順で 1 行ずつ、`check-settings-registry.sh` を通す)。

## 段 3. UI

- [ ] `AlbumsView` に「自動」セクション。手動と分け、期間と地名をサブタイトルに。カバーは中央日で顔ありを優先。
- [ ] 改名 → `title_overridden`、非表示 → `hidden`、「手動アルバムにする」→ `kind='manual'` にして `auto_key` を外す。
- [ ] 検証: 合成データの単体テスト (拠点 1 + 旅行 2 + 日帰り + GPS 欠落 + 拠点の国外)。
      `rag-system-dev` の実写真で目視 (dev-live-measurement-recipe)。

## 段 4 (任意). イベントと LLM 命名

- [ ] 拠点近くの写真を gap 6 h・距離 5 km で切り、写真 ≥10 だけ「イベント」。命名は
      「YYYY-MM-DD 地名 (POI の `place_label` 最多)」+ 人物上位 2 (LibrePhotos 式)。旅行より誤検出が多いので既定 off。
- [ ] LLM 命名: `OLLAMA_CHAT_MODEL` にキャプション上位・地名・期間を渡して 12 字以内の候補を出させ、
      設定 on のときだけ `title_auto` の代わりに使う。決定論の名前は `title_auto` に必ず残す。

## 入れないもの

| 案 | 理由 |
| --- | --- |
| HDBSCAN 等の密度クラスタリング | Journeys の作者が試して「不十分」と結論。時間 gap + 拠点距離で足りる |
| Immich / PhotoPrism の同居 | 写真の正は VFS。二重インデックスと二重 ACL になる |
| 説明欄マーカー方式の冪等性 (Immich 系 CLI) | 専用列 `auto_key` の方が壊れない。ユーザーが説明を編集しても消えない |
| 期限付き「メモリー」(Ente) | 求められているのはアルバム。表示の回転は別の話 |

## 進捗

| 段 | 内容 | 状態 |
| --- | --- | --- |
| 1 | 構造化住所と時刻帯 | — 行わない |
| 2 | 旅行検出 worker | — 行わない |
| 3 | UI | — 行わない |
| 4 | イベントと LLM 命名 (任意) | — 行わない |
