# 動画サムネイルが真っ黒・真っ白にならないようにし、プレビューの CRF を名前どおりにする (2026-09-29)

方針: [photo-preview-cache-loss-remaining-2026-09-29.md](../plan/done/photo-preview-cache-loss-remaining-2026-09-29.md)。
調査: [photo-preview-cache-loss-2026-09-20.md](../research/done/photo-preview-cache-loss-2026-09-20.md)。

## 入ったもの

| 項目 | 何を変えたか | どこ |
| --- | --- | --- |
| 動画サムネイル | `video_poster_frame`: 1 秒地点のフレームが平坦なら、尺の 10%・50% も試す。平坦かどうかは 64px の輝度の標準偏差 (14 未満) で見る | `api/files.rs` |
| CRF | 既定を 80 → 63 にし、`clamp_photo_preview_video_crf` で 63 を超える値を 63 として読む。読み込み・env・保存・セットアップ・プレビューの生成の全部がこれを通る | `common/config.rs`、`stores/config_store.rs`、`api/config.rs`、`main.rs`、`api/photos/preview.rs` |
| CRF | 変更の判定 (`preview_settings_changed`) も両側を 63 までに丸めてから比べる | `api/config.rs` |
| CRF | av1_nvenc には CRF の 4 倍を QP として渡す | `api/photos/preview.rs` |
| CRF | 設定画面の入力を 0〜63 にし、名前を「動画 WebM の CRF」に、説明に「63 が最小」を足した。検証も 0〜63 | `UnifiedConfigForm.tsx`、`configService.ts`、`types/config.ts`、`locales/{ja,en}` |
| CRF | `settings_table` の既定と説明を直し、`docs/settings-reference.toml` を作り直した | `async-setup.sh` |

テストは 5 本足した・直した:
- 試す地点の並び
- 黒・白は平坦で、明かりのある夜景は平坦でない
- CRF が両方のエンコーダで同じ意味になる
- 古い 80 は 63 として読む
- 80 から 63 への保存は変更と見なさない

## 確認

- `cargo test --lib` 566 件通過。`scripts/check-settings-registry.sh` 通過。フロントの 3 ファイルは tsc のエラー 0・eslint のエラー 0。
- dev の動画 15 本のサムネイルを測った。平坦だったのは 3 本で、消して回収ワーカーに作り直させた。
  | ino | 前 | 後 |
  | --- | --- | --- |
  | 2 | 224 バイト、黒 (平均 12.6・標準偏差 6.0) | 6,598 バイト (標準偏差 56.0) |
  | 4 | 346 バイト、暗い (標準偏差 11.6) | 882 バイト (標準偏差 31.4) |
  | 883 | 736 バイト、白 (平均 252.8・標準偏差 12.5) | 4,238 バイト (標準偏差 49.6) |
  - 元のファイルは dev の `/root/thumb_backup/` に残した。
- `GET /api/fs/config` は、保存済みの 80 を 63 として返した。
- `PATCH {"photo_preview_video_crf":63}` の後、保存値は 63 になり、`photo-previews` は 766 件のまま (作り直しは起きない)。
