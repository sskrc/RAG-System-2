# 写真プレビューを「消えても戻る」ようにした (2026-09-20)

計画: [plan/done/photo-preview-self-heal-2026-09-20.md](../plan/done/photo-preview-self-heal-2026-09-20.md)。
調査: [research/open/photo-preview-cache-loss-2026-09-20.md](../research/open/photo-preview-cache-loss-2026-09-20.md)
(残作業だけに縮めた。ここに元の事実を残す)。

## 何が起きていたか

dev で写真アセット 535 件のうち、プレビュー (1280px webp / 720p webm) の実ファイルが **3 件**しか無かった。
DB は 535 件全部 `derivative_status = ready`。フロントは `ready` を信じて `preview_url` を `<img>` / `<video>` に
渡し、404 を受けて原寸へフォールバックしていたので「表示はされるが重い」だけで気づきにくかった。

原因は 3 つ重なっていた。

1. **設定 PATCH がプレビューキャッシュを丸ごと消す。**
   `config.rs` が保存済みの `Some(1280)` と PATCH ボディの `Option` を `!=` で比べていたので、
   ボディに `photo_preview_max_edge` などが**無い**部分 PATCH (curl / エージェント作業) は毎回
   `Some(1280) != None` で「変更あり」になり `clear_photo_preview_cache` (`remove_dir_all`) が走った。
   他のフィールドは全部「無い = 変更なし」なのに、この 3 つだけ逆だった (HEIC 側には `is_some()` ガードがあった)。
   証拠: `photo-previews/` の Birth が 15:41:49 (= 作り直された)、`audit_logs` の `Config Update` が
   15:22:46 / 15:33:50 (直前 15:17 の生成 13 件が消えた窓の中)、今日だけで 23 回。
2. **消えたプレビューは二度と作られない。**
   09-16 でリクエスト時生成を廃止したときの回収パスは「起動時 `run_photo_index_scan` が全件にイベントを撒く」
   だったが、09-19 の efficiency-fixes 段 2 で同スキャンが unchanged なアセットを skip するようになり
   (`unchanged=534`)、回収パスが消えていた。サムネイルには reconcile ワーカーがあったがプレビューには無かった。
3. **`derivative_status` の `generating` / `missing` はスキーマの CHECK に弾かれていた。**
   `0001_init.sql` は `CHECK (derivative_status IN ('pending','ready','error'))`。worker と再生成ハンドラは
   `generating` / `missing` を書いていたが、全部 `Err` になって `let _ =` で捨てられていた。
   だから列は `pending` → `ready` しか動かず、フロントの「生成中」バッジも一度も出ていなかった。
   実装中に `reset_all_derivative_status("generating")` のテストが CHECK で落ちて判明。

副次的に、サムネイル回収ワーカーが `generated=3` を 30 分ごとに報告していたのは、カバーアート無しの mp3 3 件に対して
`generate_thumbnail_data` が None を返しても「生成した」と数え、毎回 ffmpeg を 2 回ずつ回していたため。

## 変えたもの

### 消さない

| ファイル | 変更 |
| --- | --- |
| [config.rs](../../../apps/backend-rs/src/api/config.rs) | `preview_settings_changed(cfg, payload)` を純関数に。`payload.x.is_some() && cfg.x != payload.x`。テスト 4 本 (無い→false / 同値→false / 違う→true / 未設定→Some は true) |

### 消したら DB も嘘をつかない

| ファイル | 変更 |
| --- | --- |
| [preview.rs](../../../apps/backend-rs/src/api/photos/preview.rs) | `invalidate_photo_derivatives(state, previews, heic, reason)` = ファイル削除 + (生成が有効なら) 全件 `pending` + `PhotoEvent::DerivativesInvalidated` 発火。`config.rs` はこれを呼ぶ。`photo_derivative_generation_enabled` / `fresh_cached_photo_heic_high_quality` を追加 |
| [photo_store/assets.rs](../../../apps/backend-rs/src/stores/photo_store/assets.rs) | `reset_all_derivative_status(status, error)` (一括 UPDATE)、`list_asset_ids_after(after, limit)` (ページング) |
| [photo_store/mod.rs](../../../apps/backend-rs/src/stores/photo_store/mod.rs) | 定数 `derivative_status::{PENDING, READY, ERROR, ORIGINAL_NOT_FOUND}`。テスト: 3 定数が CHECK を通り `generating` / `missing` は通らないこと、reset が全行を書き換えること、ページングが昇順で終端すること |
| [event.rs](../../../apps/backend-rs/src/common/event.rs) / [events.rs](../../../apps/backend-rs/src/api/photos/events.rs) / [shares.rs](../../../apps/backend-rs/src/api/shares.rs) | `PhotoEvent::DerivativesInvalidated { count, reason }` 新設。SSE では常に relevant (一覧を再読込させる) |
| [files.rs](../../../apps/backend-rs/src/api/files.rs) (回転) / preview.rs (再生成) | `generating` → `PENDING`。書き込み失敗は `warn` に出す |
| [PhotoExplorer.tsx](../../../apps/frontend-web/src/components/Photos/PhotoExplorer.tsx) | `derivatives_invalidated` を受けたら一覧再読込。バッジは `pending` を生成中、`error` を失敗として扱う (旧 `generating` / `missing` は存在しない値だった)。派生生成が無効なときはバッジを出さない |

### 消えても戻る

| ファイル | 変更 |
| --- | --- |
| [photo_preview_worker.rs](../../../apps/backend-rs/src/workers/photo_preview_worker.rs) | 作業キューを `PreviewJob { asset_id, class }` に。**reconcile ループ**: 起動 120 秒後 → 30 分ごと、`DerivativesInvalidated` を `Notify` で受けたら即時 (cursor を 0 に戻す)。`list_asset_ids_after` で 500 件ずつページング、`fresh_cached_photo_preview` / HEIC 高品質が無いアセットを `MediaJobClass::Index` でキューへ。1 パス 20,000 件走査 / 2,000 件キュー、上限に当たったら次は 60 秒後。`error` の行は明示的な再試行に任せる。ステータス書き込みは `set_derivative_status` でログを出す |
| preview.rs | `ensure_cached_photo_preview` / `ensure_cached_photo_heic_high_quality` / `generate_photo_preview_file` に `class: MediaJobClass` を通す |

### サムネイル回収の誤報と永久再試行

| ファイル | 変更 |
| --- | --- |
| [thumbnail_worker.rs](../../../apps/backend-rs/src/workers/thumbnail_worker.rs) | `generate_for_inode` → `Result<bool>` (書いたら true)。生成が None なら負のマーカーを書く。`reconcile_pass` は attempted で上限、ログは `generated= attempted=`。`needs_thumbnail` は TTL 内のマーカーを「済」とみなす。`remove_cached_thumbnails` でマーカーも消す |
| [common/thumbnail.rs](../../../apps/backend-rs/src/common/thumbnail.rs) | `thumbnail_negative_marker_path` (`<uuid>.webp.nothumb`)、`thumbnail_negative_marker_is_current` (TTL 7 日)、テスト |
| [storage/mod.rs](../../../apps/backend-rs/src/storage/mod.rs) | `delete_physical_file` でマーカーも消す |

## 検証

- `cargo test --lib` 367 passed (新規 7 本を含む)。`cargo clippy` は触った箇所に新規警告なし
  (`generate_photo_preview_file` の引数 8 個は理由付きで抑止)。フロント `tsc` / `eslint` 通過。
- dev (`rag-system-dev`) に新バイナリをデプロイ (20:10)。

| 確認 | 結果 |
| --- | --- |
| 起動ログ | `photo preview reconcile worker started first_pass_secs=120 interval_secs=1800` |
| 初回パス (起動 120 秒後) | `photo preview reconcile pass queued backfills queued=532 scanned=540` (既存 8 件は skip) |
| 再生成の進み | 2 分で 57 件、4 分で 299 件、6 分で 535 件 (画像は 4 並列で約 2 秒/件、残りは動画)。`derivative_status` に **`pending` 4 件**が出た = 生成中の状態が初めて DB に載った |
| `GET /photos/assets/{8,10,11}/preview` | 修正前 404 → **200 image/webp** |
| 部分 PATCH `{"default_language":"ja"}` | 200。`photo-previews/` は 8 件のまま、Birth 不変、`derivative cache dropped` ログ 0 行 |
| サムネイル回収 | `thumbnail reconcile pass generated backfills generated=0 attempted=4` (以前は `generated=3` の誤報)。mp3 3 件 + 1 件に `.webp.nothumb`。mp3 の `/thumbnail` は 404 のまま |
| 再生成完了 | 20:20:53 に 540/540、全件 `ready`、`失敗 0`、ffmpeg 0 本 (532 件を約 8.5 分。動画 15 本を含む) |
| 実変更 PATCH `{"photo_preview_webp_quality":81}` | 200。3 秒後: ディレクトリは作り直され (Birth 20:21:06) 14 件、`pending 526 / ready 14`。ログ: `photo derivative cache dropped; reconcile pass requested count=540` → `running the reconcile pass now` → `reconcile pass queued backfills queued=540 scanned=540`。20 秒で 103 件 |
| 実変更 PATCH で 80 に戻す (前の再生成が進行中 = 生成中に無効化が重なる競合) | 全件 `pending` に戻り再生成は始まったが、**2 件が `error` (`No such file or directory`)**: 進行中だった ffmpeg の書き込み先ディレクトリが消え、一時ファイルの rename に失敗した。回収パスは `error` を飛ばしていたので、このままでは戻らない → 下の「競合の修正」 |

### 競合の修正 (実機で見つけたもの)

無効化が生成中のジョブと重なると、そのジョブは出力ディレクトリを失って `Err` になり、行が `error` に落ちる。
回収パスが `error` を飛ばす設計 (失敗する変換を 30 分ごとに回さないため) と合わさって、**設定変更のたびに
ワーカー数 (最大 4) 件までのプレビューが戻らなくなる**。2 段で塞いだ。

1. `clear_photo_preview_cache` が世代カウンタ (`derivative_cache_generation`) を進める。worker は生成の前後で
   世代を比べ、変わっていれば `error` ではなく **`pending` に留める** (無効化が要求した回収パスが拾う)。
2. `error` の行も **1 時間経てば**回収パスが再試行する (`RECONCILE_ERROR_RETRY_AFTER`、`error_retry_due` にテスト)。
   一時的な失敗 (再起動で ffmpeg が落ちた・ディスクフル) がそのまま残らないための一般の網。

修正後に再デプロイ (20:32) して確認:

| 確認 | 結果 |
| --- | --- |
| 再生成の途中で再起動 | 起動時に `swept derivative temp files … removed=2`、`pending 2 / ready 538`。120 秒後の回収パスが `queued=2 scanned=540` → 540/540 `ready` |
| 競合の再現 (PATCH 81 → 25 秒後に PATCH 80) | 2 件が `cache dropped mid-run; left pending for the reconcile pass` (`No such file or directory`) → **`error` 行 0**。以前は同じ操作で 2 件が `error` に残った |
| 最終状態 (20:46) | 540/540 プレビュー、全件 `ready`、`error` 0、ffmpeg 0 本、`webp_quality` は 80 に戻っている。20:37 以降の失敗ログ 0 行 |

`cargo test --lib` 368 passed。
