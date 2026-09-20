# 写真プレビュー (縮小画像 / 縮小動画) がほぼ全件 404 になっている (2026-09-20)

「プレビュー用の小さい画像 / 動画を取得する機能がほとんど動いていない」の調査。
検証環境は `rag-system-dev`。数値は 2026-09-20 19:10〜19:25 (JST) の実測。

## 症状

| 計測 | 値 |
| --- | --- |
| 写真アセット (`photo_assets`) | 535 件 |
| うち `derivative_status = 'ready'` | **535 件** (error / missing / generating は 0) |
| `/srv/rag-data/files/photo-previews/` の実ファイル | **3 件** (19:10)。19:25 に 3 件アップロードされて 6 件 |
| `/srv/rag-data/files/thumbnails/` の実ファイル | 535 件 (アセット数と一致) |
| `GET /api/fs/photos/assets/{8,10,11}/preview` | 404 (1 ms 以内) |
| `GET /api/fs/photos/assets/{702,704,706}/preview` | 200 (ファイルがある 3 件だけ) |
| `GET /api/fs/files/<uuid>/thumbnail` | 200 (試した 4 件全部) |

つまり**サムネイル (256px) は全件ある**が、**プレビュー (1280px webp / 720p webm) は 535 件中 3 件しか無い**。
DB は全件 `ready` と言っているので、API の JSON も `derivative_status: "ready"` と
`preview_url` を返し、フロントはそれを信じて `<img>` / `<video>` に渡す。

### フロントで何が起きるか

- 画像: [ZoomablePreviewImage.tsx](../../../../apps/frontend-web/src/components/FileExplorer/ZoomablePreviewImage.tsx) の
  `onError` が `displaySrc === previewSrc` のとき `onLoadOriginal()` を呼ぶ → **原寸を読む**。
- 動画: [VideoPlayer.tsx](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Video/VideoPlayer.tsx) の
  `handleVideoError` → `onLoadOriginal()` → **原寸 (1080p 数十 MB) を読む**。
- Photos の格子は `thumbnail_url` を使うので無事。「再生成」ボタン
  ([PhotoExplorer.tsx](../../../../apps/frontend-web/src/components/Photos/PhotoExplorer.tsx) `previewDerivativeOverlay`) は
  `status === 'error' || 'missing'` のときだけ出るので、`ready` のままの今は**出ない**。

見え方としては「表示はされるが遅い / 重い」で、縮小版が使われていないことに気づきにくい。

### 生成経路そのものは生きている

19:23 / 19:25 のアップロード 3 件は、サムネイルが 1〜2 秒、プレビューが 2〜15 秒で付いた
(`photo preview worker cached a preview`)。壊れているのは**生成**ではなく、**作ったものが消えること**と
**消えた後に作り直されないこと**の 2 点。

## 原因 1: 設定の PATCH がプレビューキャッシュを丸ごと消す

[config.rs:392-394](../../../../apps/backend-rs/src/api/config.rs#L392-L394):

```rust
let preview_settings_changed = cfg.photo_preview_max_edge != payload.photo_preview_max_edge
    || cfg.photo_preview_webp_quality != payload.photo_preview_webp_quality
    || cfg.photo_preview_video_crf != payload.photo_preview_video_crf;
```

`cfg.*` は保存済み (`Some(1280)` / `Some(80)` / `Some(80)`、system_config.db に 3 件とも入っている)、
`payload.*` は PATCH ボディ由来の `Option`。**ボディに 3 値が無いと `None` になり、`Some(1280) != None` で
「変更あり」**と判定され、[`clear_photo_preview_cache`](../../../../apps/backend-rs/src/api/photos/preview.rs#L829)
が `photo-previews/` を `remove_dir_all` する。

- 他のフィールドは全部 `if let Some(val) = payload.x { cfg.x = Some(val) }` で「無い = 変更なし」。
  この 3 つだけ「無い = 変更あり」になっている。同じ形の `heic_high_quality_changed` (395 行) には
  `payload.photo_heic_high_quality_enabled.is_some() &&` のガードがある (2026-07-30 に付いた) が、
  プレビュー側 (2026-07-23 に書かれた) には付いていない。
- 消すだけで `derivative_status` は触らない。DB は `ready` のまま (原因 2 と合わさって永続化する)。

### 証拠

| 事実 | 出所 |
| --- | --- |
| `photo-previews/` の Birth が **15:41:49** (thumbnails/ の Birth は 09-17)。ディレクトリが作り直された = `remove_dir_all` された | `stat` |
| `remove_dir_all("photo-previews")` するコードは `clear_photo_preview_cache` だけ。呼び出し元は `PATCH /api/fs/config` の 1 か所 | `grep` |
| 15:10〜15:17 に 13 件のプレビューを生成 (ログ) → 15:41 に残っていたのは 0 件、15:41 以降の 3 件だけ | journal + `ls` |
| `audit_logs` の `Config Update` が **15:22:46** と **15:33:50** (13 件が消えた窓の中) | metadata.db |
| `Config Update` は 2026-09-20 だけで **23 回** (00:16〜00:45 に 10 回、12:15〜12:45 に 9 回、14:46、15:06、15:22、15:33) | metadata.db |
| 09-19 21:05〜22:11 に生成された約 530 件も、いずれかの PATCH で消えている (00:16 が最初の PATCH) | 同上 |

### どのクライアントが消したか

- 設定画面 ([configService.ts](../../../../apps/frontend-web/src/services/configService.ts) `saveRuntimeConfig`) は
  `GET /config` で受けた全項目を `...config` で送り返す。GET は 3 値を返しているので (実測 `1280 / 80 / 80`)、
  **UI からの保存では等値になり消えない**。
- **部分 PATCH (curl / スクリプト / エージェント作業) は毎回消える**。今日の 23 回は LLM 設定
  (openai-compatible / llm-model-rows / ollama-pull-progress) の実機作業の時間帯と一致する。
- ただし UI からでも、max_edge などを**本当に変えた**ときは同じく全消しになり、原因 2 のせいで復活しない。
  「設定変更でキャッシュを捨てる」自体は妥当でも、捨てた後の再生成が無いのが問題。

再現 (未実施。ユーザーが dev を使用中だったため):
`photo-previews/` を退避 → `curl -X PATCH .../api/fs/config -H 'content-type: application/json' -d '{"default_language":"ja"}'`
→ ディレクトリが消えることを確認 → 退避から戻す。

## 原因 2: 消えたプレビューは二度と作られない

プレビューを作るのは [photo_preview_worker.rs](../../../../apps/backend-rs/src/workers/photo_preview_worker.rs) だけで、
入口は `PhotoEvent::AssetChanged` (reason が `preview_` で始まらないもの) の 1 本。イベントが来なければ何もしない。

| 時期 | プレビューが消えたときの回復手段 |
| --- | --- |
| 〜2026-09-16 | HTTP ハンドラが無ければ生成していた (**消えても次のリクエストで復活**。この不具合を隠していた) |
| 2026-09-16 [media-job-queue](../../plan/done/media-job-queue-2026-09-16.md) | リクエスト生成を廃止。回収パスは「起動時の `run_photo_index_scan` が全アセットに `index_scan` を撒く」と記録 |
| 2026-09-19 [efficiency-fixes 段 2](../../plan/done/efficiency-fixes-2026-09-19.md) | `run_photo_index_scan` が `photo_asset_is_current` なアセットを **skip し、イベントも撒かない** (`unchanged=534`)。**プレビューの回収パスがここで消えた** |

- [assets.rs:538-544](../../../../apps/backend-rs/src/api/photos/assets.rs#L538-L544): `photo_asset_is_current` は
  uuid / size / mtime / filename / index status しか見ない。**派生物の有無は見ない**。
- サムネイルには [`start_thumbnail_reconcile_worker`](../../../../apps/backend-rs/src/workers/thumbnail_worker.rs#L298)
  (30 分ごとに「ファイルが無い inode」を拾う) があるが、**プレビューには相当物が無い**。
  同ファイルのコメント「Photos recover through the startup `run_photo_index_scan`」は 09-19 以降は成り立っていない。
- `derivative_status` は「最後に生成が成功した」記録であって「今ファイルがある」記録ではない。
  `clear_photo_preview_cache` / 手動削除 / プール移動のどれでも乖離する。乖離を検出する場所が無い。
- 個別の再生成は `POST /assets/:id/preview/regenerate` (202 + イベント) で動くが、UI のボタンは
  `error` / `missing` のときだけ出るし、一括の手段は無い。

つまり 09-16 と 09-19 の 2 つの変更で、原因 1 の「キャッシュ無効化」が「永久喪失」に格上げされた。

## ついでに見つかったもの (プレビュー本体とは別)

1. **サムネイル回収ワーカーが同じ 3 ファイルを 30 分ごとに再試行し続けている。**
   ログ `thumbnail reconcile pass generated backfills generated=3` が 15:32 から 30 分おきに同じ値で出る
   (15:1x に mp3 が 2 件増える前は `generated=1`)。対象は mp3 3 件 (`DECO_27 - ヒバナ`, `幽艶` ×2、カバーアート無し)。
   `is_thumbnail_supported_extension` は mp3 を true にするが `generate_thumbnail_data` は None を返し、
   [`generate_for_inode`](../../../../apps/backend-rs/src/workers/thumbnail_worker.rs#L139-L146) は `Ok(())` で戻る。
   [`reconcile_pass`](../../../../apps/backend-rs/src/workers/thumbnail_worker.rs#L350-L365) はそれを `generated += 1` と数える。
   毎回 ffmpeg を 2 回 (フレーム抽出 → カバーアート抽出) 起動して何も残さず、ログは「生成した」と誤報する。
2. **動画サムネイルが `-ss 1` 固定** ([files.rs:1472](../../../../apps/backend-rs/src/api/files.rs#L1472))。
   冒頭が黒い動画は真っ黒になる。実例: `999831e5-….webp` は 256×144 で **224 バイト**の黒一色。
3. **`PHOTO_PREVIEW_VIDEO_CRF` の既定 80** (env / DB とも) は libvpx-vp9 で 63 に丸められる
   ([preview.rs:625-631](../../../../apps/backend-rs/src/api/photos/preview.rs#L625-L631)) = **VP9 の最低品質**。
   UI は 0〜100 の「品質」として見せているが CRF は大きいほど低品質。実機のプレビューは 720p で 165〜690 kbps。
   (低ビットレートを狙った設定なら妥当。値の意味が UI の見せ方と逆なことだけ記録)
4. [media-job-queue-2026-09-16.md](../../plan/done/media-job-queue-2026-09-16.md) の
   「プレビュー / HEIC は起動時の `run_photo_index_scan` が回収パス」という記述は 09-19 以降古い。

## 壊れている場所 (一覧)

| 場所 | 何が |
| --- | --- |
| [config.rs:392-394](../../../../apps/backend-rs/src/api/config.rs#L392-L394) | payload に無い値を「変更あり」と判定 |
| [preview.rs `clear_photo_preview_cache`](../../../../apps/backend-rs/src/api/photos/preview.rs#L829) | ファイルを消すが `derivative_status` を戻さず、再生成も撒かない |
| [assets.rs `run_photo_index_scan`](../../../../apps/backend-rs/src/api/photos/assets.rs#L508) | unchanged なアセットの派生物の有無を見ない |
| [photo_preview_worker.rs](../../../../apps/backend-rs/src/workers/photo_preview_worker.rs) | イベント以外の入口 (回収パス) が無い |
| [thumbnail_worker.rs `reconcile_pass`](../../../../apps/backend-rs/src/workers/thumbnail_worker.rs#L350-L365) | 「生成できなかった」を「生成した」と数えて永久再試行 |
| [files.rs:1472](../../../../apps/backend-rs/src/api/files.rs#L1472) | 動画サムネイルの 1 秒固定シーク |

## 計測手順

- DB: `lxc exec rag-system-dev -- python3 - < script.py` で `metadata.db` (`mode=ro`) と
  `/srv/rag-data/system/system_config.db` を読んだ (sqlite3 CLI はコンテナに無い)。
- 時系列: `journalctl -u rag-backend.service` を `sed -E 's/\x1b\[[0-9;]*m//g'` で色を剥がしてから grep。
- ディレクトリの再作成: `stat` の Birth。
- HTTP: コンテナ内から `curl -s -o /dev/null -w '%{http_code} %{content_type} %{size_download}B'` を Caddy (`:28080`) 経由で。
