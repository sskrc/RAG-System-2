# 写真プレビュー (縮小画像 / 縮小動画) がほぼ全件 404 になっていた (2026-09-20)

「プレビュー用の小さい画像 / 動画を取得する機能がほとんど動いていない」の調査。
主因 (設定 PATCH がキャッシュを丸ごと消す・消えても作り直されない・`derivative_status` の
`generating` / `missing` がスキーマの CHECK に弾かれて黙って捨てられていた) と、サムネイル回収ワーカーの
永久再試行は **2026-09-20 に修正済み**。経緯・証拠・修正内容は
[prs/photo-preview-self-heal-2026-09-20.md](../../prs/photo-preview-self-heal-2026-09-20.md) にまとめた。
ここに残していた 2 件も 2026-09-29 に直した ([photo-preview-cache-loss-remaining-2026-09-29.md](../../prs/photo-preview-cache-loss-remaining-2026-09-29.md))。

## 残作業

### 1. 動画サムネイルが `-ss 1` 固定で、冒頭が黒い動画は真っ黒になる

[files.rs:1472](../../../../apps/backend-rs/src/api/files.rs#L1472) がフレーム抽出を常に 1 秒地点で行う。
実例 (dev): `サマータイムレコード ⧸ 双葉湊音 【Cevioカバー】.mkv` のサムネイル `999831e5-….webp` は
256×144 で **224 バイトの黒一色**。フェードインで始まる動画は全部こうなる。

参考: RAG のフレーム抽出 (`rag_index_worker`) は「5 秒以上の動画は 5 秒地点から」という規則を持っている
(`five_second_video_starts_at_five_seconds` テスト)。サムネイルだけが 1 秒固定。
ffmpeg の `thumbnail` フィルタ (代表フレーム選択) や、黒判定 (`blackdetect` / 平均輝度) で再抽出する案がある。
判断は plan 側。

### 2. `PHOTO_PREVIEW_VIDEO_CRF` の意味が UI の見せ方と逆

既定 80 (env / DB とも) は libvpx-vp9 で 63 に丸められる
([preview.rs `video_preview_encoder_quality`](../../../../apps/backend-rs/src/api/photos/preview.rs)) = **VP9 の最低品質**。
UI ([UnifiedConfigForm.tsx](../../../../apps/frontend-web/src/components/Config/UnifiedConfigForm.tsx)) と
`configService.ts` の検証は 0〜100 の「品質」として扱うが、CRF は大きいほど低品質。
実機のプレビューは 720p で 165〜690 kbps。

低ビットレートを狙った既定なら現状で妥当。問題は「値の意味が逆」なことだけで、
直すなら (a) UI の名前を CRF にして 0〜63 に絞る、(b) 品質 0〜100 を内部で CRF に写像する、のどちらか。
既定値を変えると既存のプレビュー全件が再生成対象になる (設定変更 = 無効化) ことに注意。
