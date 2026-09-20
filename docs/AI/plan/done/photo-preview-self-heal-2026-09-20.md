# 写真プレビューを「消えても戻る」ようにする (2026-09-20)

調査: [photo-preview-cache-loss-2026-09-20.md](../../research/open/photo-preview-cache-loss-2026-09-20.md) (残作業だけに縮めた)。
記録: [prs/photo-preview-self-heal-2026-09-20.md](../../prs/photo-preview-self-heal-2026-09-20.md)。
ユーザー指示: dev の既存プレビューを手で戻す必要は無い。**再発しないようにする**。

## 方針

1. **消さない**: 設定 PATCH のボディに無い値は「変更なし」。他の全フィールドと同じ規則にする。
2. **消したら DB も嘘をつかない**: キャッシュ破棄は「ファイル削除 + 全件 `generating` + 回収パス起動」の 1 操作にする。
3. **消えても戻る**: プレビューにもサムネイルと同じ**回収ワーカー**を置く (起動 2 分後 + 30 分ごと + 破棄直後)。
   `derivative_status` と実ファイルの乖離をここで検出し、無いものをワーカーの通常経路 (`generate_for_asset`) に流す。
   回収分は media job gate の `Index` クラス (最下位) で、新規アップロードのプレビューを邪魔しない。
4. **サムネイル回収の誤報と永久再試行**も同じ「回収パス」の話なので一緒に直す。
   生成できなかった (None) ものは数えず、負のマーカーを残して再試行しない (ファイル変更で消える、7 日で期限切れ)。

リクエスト時生成には戻さない (media-job-queue-2026-09-16.md の方針のまま)。
`-ss 1` の黒フレームと CRF の意味は別件 (research に残す)。

## 進捗

### 段 0. 設定 PATCH の判定

| # | 項目 | 状態 |
|---|------|------|
| 0a | `api/config.rs`: `preview_settings_changed(cfg, payload)` を純関数に。`payload.x.is_some() && cfg.x != payload.x` | ✅ |
| 0b | 単体テスト: 無い→false / 同値→false / 違う→true | ✅ |

### 段 1. キャッシュ破棄 = 無効化

| # | 項目 | 状態 |
|---|------|------|
| 1a | `PhotoStore::reset_all_derivative_status(status, error)` (一括 UPDATE) と `list_asset_ids_after(after, limit)` (ページング) + テスト | ✅ |
| 1b | `PhotoEvent::DerivativesInvalidated { count, reason }` を新設。`events.rs` (SSE は relevant=true) / `shares.rs` の match に腕を足す | ✅ |
| 1c | `api/photos/preview.rs`: `invalidate_photo_derivatives(state, previews, heic)` = ファイル削除 + (生成が有効なら) 全件 `pending` + イベント発火。`config.rs` はこれを呼ぶ | ✅ |
| 1f | 実機で判明: 生成中に 2 回目の無効化が重なると出力ディレクトリを失った行が `error` に落ち、回収パスが `error` を飛ばすので戻らない。`clear_photo_preview_cache` が世代カウンタを進め、worker は生成前後で世代が変わっていたら `pending` に留める。加えて `error` の行も 1 時間経てば回収パスが再試行 (`error_retry_due` + テスト) | ✅ |
| 1e | 実装中に判明: スキーマの `CHECK (derivative_status IN ('pending','ready','error'))` が worker の `generating` / `missing` 書き込みを黙って弾いていた。定数 `photo_store::derivative_status` に寄せ (`generating`→`pending`、`missing`→`error`+メッセージ)、書き込み失敗はログに出す。フロントは `pending` を生成中バッジに | ✅ |
| 1d | フロント `PhotoExplorer.tsx`: `derivatives_invalidated` を型に足し、受けたら一覧を再読込 | ✅ |

### 段 2. プレビューの回収パス

| # | 項目 | 状態 |
|---|------|------|
| 2a | `photo_preview_worker.rs`: 作業キューを `(asset_id, MediaJobClass)` にし、`ensure_cached_photo_preview` / `generate_photo_preview_file` / `ensure_cached_photo_heic_high_quality` にクラスを渡す | ✅ |
| 2b | `reconcile_pass`: `list_asset_ids_after` でページング、`fresh_cached_photo_preview` (と HEIC 高品質) が無いものを `Index` クラスでキューへ。1 パスの上限あり | ✅ |
| 2c | 回収タスク: 起動 120 秒後 → 30 分ごと。`DerivativesInvalidated` を受けたら `Notify` で即時 | ✅ |
| 2d | `thumbnail_worker.rs` / `main.rs` の「Photos は起動時スキャンで回復する」コメントを直す | ✅ |

### 段 3. サムネイル回収の誤報と永久再試行

| # | 項目 | 状態 |
|---|------|------|
| 3a | `generate_for_inode` → `Result<bool>` (書いたら true)。`reconcile_pass` は attempted で上限、generated は実数 | ✅ |
| 3b | 負のマーカー `<uuid>.webp.nothumb` (`common/thumbnail.rs` に path 関数 + テスト)。None のとき書く、`needs_thumbnail` は 7 日以内のマーカーを「済」とみなす | ✅ |
| 3c | `remove_cached_thumbnails` / `Storage::delete_physical_file` でマーカーも消す | ✅ |

### 段 4. 検証

| # | 項目 | 状態 |
|---|------|------|
| 4a | `cargo test --lib` / `cargo clippy` (コンテナ) | ✅ |
| 4b | フロント `tsc` / `eslint` (`derivatives_invalidated` の追加分) | ✅ |
| 4c | dev デプロイ → 起動 2 分後の回収で欠けていたプレビューが埋まる (`/assets/8/preview` が 200 に) | ✅ |
| 4d | 部分 PATCH (`{"default_language":"ja"}`) で `photo-previews/` が**残る** | ✅ |
| 4e | 実変更 PATCH (webp_quality 80→81) で全件 `generating` → 即時回収 → `ready` に戻る | ✅ |
| 4f | mp3 3 件に `.nothumb` ができ、`generated=` の誤報が止まる | ✅ |

### 段 5. 記録

| # | 項目 | 状態 |
|---|------|------|
| 5a | `docs/AI/prs/photo-preview-self-heal-2026-09-20.md` | ✅ |
| 5b | research を残作業 (`-ss 1` 黒フレーム / CRF の意味) に縮める | ✅ |
