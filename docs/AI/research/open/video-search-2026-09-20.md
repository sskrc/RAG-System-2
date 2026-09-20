# 動画の索引と検索 — 現状と実測 (2026-09-20)

調査だけ。どう直すかは [plan/open/video-search-2026-09-20.md](../../plan/open/video-search-2026-09-20.md)。
他所の実装と文献は [video-search-prior-art-2026-09-20.md](video-search-prior-art-2026-09-20.md) に分けた
(この文書は**当システムの事実と実測**だけを持つ)。
画像検索の統合 ([image-search-architecture-2026-09-20.md](image-search-architecture-2026-09-20.md)) の続きで、
そこで「後続」にした動画を実データで測った。dev の実動画 17 本 (合計 1 時間 50 分、30 秒〜31 分) が対象。

## 1. 今できていること

動画にも派生物は一通り揃っている。17 本すべてが `photo_index_status = ready` で、

| 派生物 | 有無 | 作る場所 |
| --- | --- | --- |
| フレームキャプション | 17/17 (31 分の動画で 32 件) | `rag_index_worker/video.rs`、既定 60 秒間隔 |
| 文字起こし | 17/17 (74 チャンク、`start`/`end` 秒付き) | `whisper.rs` → `media_transcriptions` |
| 顔 | あり | `photo_index_worker`、3 フレーム |
| 画像ベクトル | 17/17 | 後述。**1 フレームだけ** |
| 知覚ハッシュ | 17/17 | 同じ 1 フレーム |
| プレビュー (WebM) | 17/17 ready | `photo_preview_worker` |

検索も一応届く。キャプションと文字起こしは Qdrant の `rag_units_v3` に `modality = "video"` で入っており、
統合検索は `PHOTO_MODALITIES = ["image", "video"]` で引くので、テキスト retriever 経由なら当たる。

## 2. 効いていないこと (実測)

### 2-1. 動画のベクトルは「真ん中の 1 フレーム」

`photo_index_worker.rs:929` の `extract_video_frames(&read_path, 1)` → `video_frame_timestamps(duration, 1)` が
`duration / 2.0` を返す (`:841-843`)。31 分の動画は **15 分 30 秒の 1 枚**で代表される。プーリングはどこにも無い。
`PHOTO_VIDEO_MAX_FRAMES = 3` は顔検出専用で、CLIP には効かない。

17 本の全キーフレーム (1,838 枚) を SigLIP 2 で埋め込み、日本語クエリ 10 本で上位 1 件を比べた:

| | 今 (中間 1 枚) | 全キーフレーム | 上位 1 件が変わる |
| --- | --- | --- | --- |
| 10 クエリ | — | — | **5 / 10** |

中間フレームの cosine は最良フレームより**中央値 0.028 低い** (下位 10% で 0.059 低い)。
変わった例: 「夜の街」「屋外の風景」「地図が映っている」「複数人が映っている場面」「アニメのキャラクター」。

### 2-2. 平均プーリングでは足りない

全キーフレームを平均して 1 本 1 ベクトルにする案も測った。上位 1 件が「フレームごとの最大」と一致したのは
**8 クエリ中 3 件**だけ。最大フレームとプーリングの cosine 差は中央値 0.012、上位 10% で 0.032。
1 本の動画の中で場面が変われば、平均はどの場面でもないベクトルになる。

### 2-3. フレームキャプションが字句索引に入っていない

`search_text_for_asset` (`stores/photo_store/search.rs:269-291`) が読むのは `media_image_captions` (静止画) と
`media_transcriptions`。動画のキャプションは `media_frame_captions` にあり、**読まれない**。
`post_frame_captions` (`api/media_meta.rs:319-349`) は `Text` ジョブも投げない
(`post_transcription` と `post_image_caption` は投げる)。

文字起こしは入っている。ただし変数名が `ocr` のクエリが `media_transcriptions` を無差別に読んでいるだけで、
意図した配線ではない。4,000 字で切られる。

### 2-4. 動画のベクトルが顔検出のスイッチに縛られている

`photo_index_worker.rs:1131` `video_face_enabled = is_video && face_enabled && video_enabled`、
`:1166` `if similarity_enabled && (is_image || video_face_enabled)`。
**顔検出を切ると動画の画像ベクトルと知覚ハッシュが丸ごと消える**。ベクトルと顔に依存関係は無い。

### 2-5. 時刻に飛べない

ヒットはファイルを指すだけで「何分何秒」が無い。材料はある
(`video_frame_caption` の `frame_ms`、文字起こしチャンクの `start`/`end`) が、検索の応答に出ていない。

### 2-6. コストが逆立ちしている

| 処理 | 31 分の動画あたり | 実測 |
| --- | --- | --- |
| キーフレーム抽出 `-skip_frame nokey` | 390 枚 | **8.6 秒** |
| SigLIP 2 での埋め込み (RTX 2060, fp16, batch 16) | 390 枚 | **1.6 秒** (251 枚/秒) |
| 一様サンプリング `fps=1/10` | 188 枚 | 46.4 秒 (5 倍遅い。全フレームをデコードするため) |
| VLM キャプション (既定 60 秒間隔) | 32 回 | 1 回数秒 × 32 = 分単位 |

安い方 (フレーム埋め込み、17 本全部で抽出 47.9 秒 + 埋め込み 16.3 秒 = **約 64 秒**) をほとんど使わず、
高い方 (VLM) に上限なく払っている。RAG のフレーム数は `while timestamp < duration` で**無制限** (`video.rs:48-51`)。

シーン検出 (`select='gt(scene,0.3)'`) も試したが、この dev の webm/mkv では mjpeg 出力が
`Invalid argument` (-22) で 0 枚。キーフレームは初回で通った。

### 2-7. その他

- フレームは**原寸 PNG** で AI ワーカーへ送られる (`PHOTO_ANALYSIS_MAX_EDGE = 1536` は画像専用、`:778`)。4K 動画なら 4K の PNG。
- `photo_index_worker` のフレーム抽出は media_jobs の許可を取らない (`:855-883`)。RAG 側の双子 (`video.rs:70-73`) は取る。
- 動画フレームに OCR は無い (`ingestion.rs` の `build_media_modality` に OCR 分岐が無い)。
- `photo_clip_v1` の `media_type` は payload 索引があるのに誰も絞り込んでいない。

## 3. 1 動画 1 ベクトルをやめたときの副作用と、その解

フレームごとに点を持つと、1 本の動画が候補枠を占有する。dev の Qdrant で確認した:

```
素の検索 limit 5           → [100, 100, 100, 100, 100]   (同じ動画の 5 フレーム)
points/query/groups
  group_by=ino, group_size=1 → [(100, 0.995, frame_ms=40000), (200, 0.954, 0), (300, 0.914, null)]
```

`points/query/groups` が **1 資産 1 件**に畳み、**当たったフレームの `frame_ms` も返す**。
占有問題と時刻表示が同じ 1 つの API で解ける。静止画の点は `frame_ms` が無いだけで同じ扱いになる。

規模: 17 本で 1,838 点 (1 本平均 108)。1 本 240 点で頭打ちにすれば、動画 5,000 本で最大 120 万点。
768 次元 f32 で約 3.5 GB — 量子化なしでは重いので上限とスカラー量子化の検討が要る。

## 4. 出典 (コード)

`workers/photo_index_worker.rs:836-853, 855-883, 921-942, 1126-1137, 1163-1168`、
`workers/rag_index_worker/video.rs:33-53, 223-272`、`workers/rag_index_worker/units.rs:816-887, 956-973`、
`stores/photo_store/search.rs:189-305`、`api/media_meta.rs:226-268, 319-349, 403`、
`api/photos/search_unified.rs:431-486`、`common/hwaccel.rs:1-12`。

計測スクリプトは scratchpad (`model_probe.py` / `video_retrieval_probe.py` / `video_current_vs_frames.py` /
`frame_embed_cost.py`)。実行は dev の ai-worker venv、GPU は RTX 2060 12 GB。
