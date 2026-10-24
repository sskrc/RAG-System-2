# 画像生成・音楽生成の行の項目 (2026-10-23、段 N1・R1)

方針: [chat-features-2026-10-22.md](../plan/open/chat-features-2026-10-22.md) の N と R。

## 入ったもの

| 項目 | 行 | 意味 |
| --- | --- | --- |
| `max_images` | `image-gen` | 1 回の要求で作る枚数の上限。省くと 4。1〜8 に収める (約束の範囲) |
| `max_image_side` | `image-gen` | 画像の長辺の上限 (px)。省くと 1024。64〜4096 で 16 の倍数に切り下げる。エンジンが返す画像にも同じ上限をかける (N2) |
| `max_duration` | `music-gen` | 曲の長さの上限 (秒)。省くと 120。5〜600 に収める |
| `license_note` | `image-gen`・`music-gen` | エンジンの版とライセンスを管理者の言葉で書く欄 (200 字まで、制御文字は捨てる)。FLUX.2 は版でライセンスが違い (klein 4B は Apache-2.0、9B と dev は非商用)、YuE2 の重みは CC BY-NC 4.0 に追加の許諾が付く。バックエンドはサーバーに聞けないので、行に書く |

- 項目は `ai_backends.rs` の service ごとの項目の表 (W1) に `RowField::{MaxImages, MaxImageSide, MaxDuration, LicenseNote}` として登録した。`image-gen` は 3 つと `license_note`、`music-gen` は `max_duration` と `license_note` だけを持ち、他の service の行では読み込むときに捨てる (`normalize_ai_endpoints`)。
- 値の読みは `AiEndpoint::{image_count_limit, image_side_limit, music_seconds_limit}` の 1 か所。画面もチャットも同じ関数で上限を読む。
- `settings.generated.ts` を生成し直した (行の型と `RowField`)。フロントの行は生成した型から往復するので、この段で往復のコードは足していない。
- **設定画面の欄は W2 の後。** 表に項目があるので、W2 の画面は表から欄を出せる。それまでは `AI_ENDPOINTS` の JSON か TOML で書く。

## 検証

- `cargo test -p rag-core --lib -- ai_backends config:: the_frontend_types settings`: 35 件が通った。新しい試験 `a_generators_limits_are_kept_to_its_family_and_the_protocols_bounds` が、範囲への収め方・16 の倍数・family 以外での削除・ライセンスの欄の切り詰めを確かめる。
