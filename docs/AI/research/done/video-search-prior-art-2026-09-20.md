# 動画を検索可能にする方法 — OSS 実装と文献の調査 (2026-09-20)

写真は text→image ベクトル + キャプション/OCR テキストベクトル + FTS5 の融合で検索できるようになった。
動画が空白。この文書は「他所は何をやっているか」の事実のみ。**当リポジトリへの提案は書かない。**
当システム側の事実と実測は [video-search-2026-09-20.md](video-search-2026-09-20.md)、方針は
[video-search-2026-09-20.md](../../plan/done/video-search-2026-09-20.md)。

**当システムへの適用は 2026-09-21 に済んだ** (方針の段 1〜5)。ここは他所の実装と文献の記録として残す。

測定値のうち「実測」と明記したものはこの調査中にこのホスト (Ryzen 5 5600X / 12 スレッド, ffmpeg 6.1.1)
で取ったもので、文献の数字ではない。

---

## 1. OSS の写真/動画マネージャが動画検索で実際にやっていること

要約: **5 つのうち 4 つは動画から 1 フレームしか見ていない。5 つとも音声を文字起こししない。**

| | 動画の中身を埋め込むか | フレーム数 | 選び方 | 格納 | 文字起こし |
|---|---|---|---|---|---|
| Immich | する (間接的) | **1** | scene 検知つきヒューリスティック | 1 資産 1 ベクトル | **なし** |
| PhotoPrism | しない (顔以外にベクトルなし) | **1** | 尺に応じた固定オフセット | ラベル/キャプション文字列 | なし |
| Ente | mobile はする / web・desktop はしない | **1** | OS 生成サムネイル | 1 ファイル 1 ベクトル | なし |
| LibrePhotos | する | **1** | **先頭フレーム (t=0)** | 1 資産 1 ベクトル | なし |
| NC Memories | 本体はしない。Recognize が**動画内を見る唯一の例** | 最大 **60** (先頭 30 秒 @2fps) | 一様 | ベクトルでなく**タグ** | なし (音楽ジャンルのみ) |

### Immich — scene 検知つきの 1 枚ポスターフレーム

CLIP の入力は必ず `AssetFileType.Preview` の 1 枚。
[`server/src/repositories/asset-job.repository.ts`](https://github.com/immich-app/immich/blob/main/server/src/repositories/asset-job.repository.ts):

```ts
getForClipEncoding(id: string) {
  return this.db.selectFrom('asset')
    .select(['asset.id', 'asset.visibility'])
    .select((eb) => withFiles(eb, AssetFileType.Preview))   // ← Preview 1 枚だけ
```

動画の Preview は [`server/src/services/media.service.ts`](https://github.com/immich-app/immich/blob/main/server/src/services/media.service.ts) の
`generateVideoThumbnails` が ffmpeg で作る。フラグは [`server/src/utils/media.ts`](https://github.com/immich-app/immich/blob/main/server/src/utils/media.ts) の `ThumbnailConfig`:

```
入力:  -skip_frame nointra -sws_flags accurate_rnd+full_chroma_int
フィルタ: fps=12:start_time=0:eof_action=pass:round=down,
         thumbnail=12,
         select=gt(scene\,0.1)-eq(prev_selected_n\,n)+isnan(prev_selected_n)+gt(n\,20),
         trim=end_frame=2,
         reverse
出力:  -fps_mode vfr -frames:v 1 -update 1
```

これは 5 つの中で唯一まともなフレーム選択をしている。読み解くと:

1. `-skip_frame nointra` … デコーダに I フレームだけ通させる (デコード費用を落とす)
2. `fps=12` → `thumbnail=12` … 12 フレームごとに「最も代表的な 1 枚」を選ぶ = 実質 1 秒 1 候補
3. `select=...` … `isnan(prev_selected_n)` で先頭を必ず 1 枚、以後 `scene>0.1` の変化点、`n>20` で強制
4. `trim=end_frame=2, reverse, -frames:v 1` … 候補を 2 枚だけ残して逆順にし 1 枚出す → **2 番目の候補が出る**

**実測で確認**した (この chain をそのまま 120 秒のクリップに掛け、select 直後に `showinfo` を挿入):
候補は `pts_time:0`, `8.33`, `10`, `18.33` …。`trim` が先頭 2 枚 (0 と 8.33) を残し、`reverse` + `-frames:v 1` で
**t=8.33 s のフレームが書き出された** (checksum 一致で確認)。つまり Immich のポスターフレームは
「先頭」ではなく「最初のシーン変化の直後」。動画のベクトルはこの 1 枚の CLIP/SigLIP 埋め込み。

- 公式 FAQ: *"Immich's machine learning feature operates on the generated thumbnail. If a face is visible
  in the video's thumbnail it will be picked up by facial recognition."* / 動画全体の走査は *"may be
  implemented in the future"* — <https://docs.immich.app/FAQ/>
- 文字起こし: リポジトリ全文検索で `whisper` / `transcribe` **0 件**。字幕ストリームを読む処理も無し
  (`subtitle` のヒットは全部 UI の subtitle プロパティ)。機能要望は
  [Discussion #13503 "[Feature] Transcript of the video"](https://github.com/immich-app/immich/discussions/13503) が open。

### PhotoPrism — 尺に応じた固定オフセットの 1 枚、ベクトル検索なし

[`internal/ffmpeg/extract_image_cmd.go`](https://github.com/photoprism/photoprism/blob/develop/internal/ffmpeg/extract_image_cmd.go):

```go
"-ss", opt.SeekOffset,   // open video at this position
"-i", videoName,
"-ss", opt.TimeOffset,   // extract image at this position
// "-skip_frame", "nokey",   ← コメントアウトされている
"-vf", "setparams=...,scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,format=yuvj422p",
"-frames:v", "1",
```

オフセットは尺で分岐する ([`internal/ffmpeg/encode/offset.go`](https://github.com/photoprism/photoprism/blob/develop/internal/ffmpeg/encode/offset.go)):

| 尺 | TimeOffset |
|---|---|
| ≤ 1 分 | 0.001 s |
| > 1 分 | 9 s |
| > 3 分 | 30 s |
| > 10 分 | 1 分 |
| > 1 時間 | 2 分 30 秒 |

コメント: *"If the video is long enough, don't use the first frames to avoid completely black or white
thumbnails in case there is an effect or intro."*

この静止画が photo エンティティの primary file になり、TensorFlow ラベル分類と (設定すれば) 外部 Vision API の
キャプション生成が掛かる ([`internal/workers/vision.go`](https://github.com/photoprism/photoprism/blob/develop/internal/workers/vision.go) は `m.PrimaryFile()` を使う)。
検索は SQL のラベル/キーワード/キャプション/EXIF 照合。`embedding`/`vector` の Go コード検索でヒットするのは
**顔の埋め込みだけ** (`internal/entity/face.go` など)。`whisper` は 0 件。

### Ente — web/desktop は動画を飛ばす、mobile はサムネイル 1 枚

web/desktop ([`web/packages/new/photos/services/ml/index.ts`](https://github.com/ente-io/ente/blob/main/web/packages/new/photos/services/ml/index.ts)):

```ts
if (file.metadata.fileType != FileType.image) return;   // 動画は ML に回らない
```

mobile は逆に動画も回す。[`mobile/apps/photos/lib/utils/ml_util.dart`](https://github.com/ente-io/ente/blob/main/mobile/apps/photos/lib/utils/ml_util.dart) の
`getLocalGalleryFilesForMlIndexing` は `FileType.other` だけを除外し、実際の画素取得は:

```dart
Future<String> getImagePathForML(EnteFile enteFile) async {
  final bool isVideo = enteFile.fileType == FileType.video;
  if (isVideo) {
    file = await getThumbnailForUploadedFile(enteFile);   // ← 動画は OS 生成サムネイル 1 枚
  } else { ... }
```

つまり mobile の動画ベクトル = プラットフォーム生成サムネイル 1 枚の CLIP 埋め込み。端末内で完結し、
1 ファイル 1 ベクトル。文字起こしは無し。

### LibrePhotos — 文字通り先頭フレーム

[`apps/backend/api/thumbnails.py`](https://github.com/LibrePhotos/librephotos/blob/dev/apps/backend/api/thumbnails.py):

```python
def create_thumbnail_for_video(input_path, output_path, hash, file_type):
    command = [binaries.ffmpeg(), "-i", input_path, "-ss", "00:00:00.000", "-vframes", "1"]
```

CLIP はそのサムネイルから ([`apps/backend/api/batch_jobs.py`](https://github.com/LibrePhotos/librephotos/blob/dev/apps/backend/api/batch_jobs.py)):

```python
def store_clip_embeddings(objs):
    imgs = [obj.thumbnail.thumbnail_big.path for obj in objs]
    imgs_emb, magnitudes = create_clip_embeddings(imgs)
```

`Photo.clip_embeddings` (JSONField) + `clip_embeddings_magnitude` に 1 資産 1 本。FAISS で類似検索。
`whisper` の検索結果 0 件。

### Nextcloud Memories / Recognize — 本体は空、Recognize だけが動画の中を見る

Memories 本体は `embedding` / `transcribe` ともにコード検索 0 件。タグは Recognize / Face Recognition 任せ。

Recognize は**この調査で唯一、動画を複数フレームで扱う OSS**。
[`src/movinet/MovinetModel.js`](https://github.com/nextcloud/recognize/blob/master/src/movinet/MovinetModel.js):

```js
const FRAME_SIZE = 176
...
const proc = execa(ffmpeg, [
  '-t', '30',              // read 120s max  ← コメントは 120 だが実際は 30 秒
  '-i', videoPath,
  '-s', `${FRAME_SIZE}x${FRAME_SIZE}`,
  '-vf', 'fps=2',
  '-c:v', 'mjpeg', '-f', 'image2pipe', '-',
])
...
const frameTensor = tf.stack(frameTensors)
const frameBatch  = tf.expandDims(frameTensor.div(255), 0)
const logits = this.predict(tf.cast(frameBatch, 'float32'), topK)
```

- **先頭 30 秒を 2 fps → 最大 60 フレーム**を 176×176 で取り、1 本のクリップテンソルに積んで MoViNet-A3 に通す
- [`src/classifier_movinet.js`](https://github.com/nextcloud/recognize/blob/master/src/classifier_movinet.js): topK=6、**確率 0.85 以上**だけ採用
- 出力は**ベクトルではなくラベル**。[`lib/Classifiers/Video/MovinetClassifier.php`](https://github.com/nextcloud/recognize/blob/master/lib/Classifiers/Video/MovinetClassifier.php) が
  `$this->tagManager->assignTags($queueFile->getFileId(), $results)` で Nextcloud のシステムタグにする →
  Memories の「タグ」節と Files 検索から引ける。タグ語彙 = Kinetics の行動クラス。
- WASM モードでは動作しない (`'Movinet does not support WASM mode'`)、タイムアウト 480 秒
- 音声は `musicnn` で**音楽ジャンル分類**のみ。ASR は無い。公式 admin manual は GPU なら
  *"about 1GB of VRAM or less"*、CPU なら *"10-20 cores"* と *"~4GB of RAM"* と書く
  (<https://docs.nextcloud.com/server/stable/admin_manual/ai/app_recognize.html>)

### 対照例 — immich-moments (サードパーティ)

[Booyaka101/immich-moments](https://github.com/Booyaka101/immich-moments) (MIT)。**2026-09-16 作成・star 0 の個人プロジェクト**なので
「広く使われている実装」ではない。ただし「シーン単位で索く」とどうなるかの具体例として有用:

- PySceneDetect でシーン分割 (`scene_threshold` 27.0, `min_scene_seconds` 1.5, `max_scene_seconds` 20.0)、
  各シーンの**中央フレーム**を埋め込む
- 埋め込みは Immich 自身の ML エンドポイントを叩いて同じモデルを使う (`/api/system-config` からモデル名を読む)
- ベクトルは SQLite の隣に float32 行列として置く。**シーン 1 本 1 ベクトル**、プーリングしない
- faster-whisper で文字起こし → **FTS5 で BM25**。*"Whisper transcribes, it does not diarise."*
- ヒットは資産ではなく**シーン**: *"a result links to the asset and tells you where to scrub to"*
- README 記載の実測 (RTX 4090, 動画 16 本 / 31 分): visual 491.2 s (30.7 s/資産)、speech 22.0 s (1.4 s/資産)、
  シーン 210 本、transcript セグメント 118 本
- モデル差の実測: `ViT-L-16-SigLIP-384__webli` は `ViT-B-32__openai` より **1.35 s/frame 対 0.045 s/frame**
  (同じ CPU コンテナ) = 約 30 倍。検索品質は "food on a table" が「机の上のグラス 3 枚」から
  「食事している人 3 枚」に変わった、と書かれている (定量評価ではない)

---

## 2. フレーム選択

### 2.1 一様サンプリング — ベンチマークの事実上の標準

- **CLIP4Clip** (<https://github.com/ArrowLuo/CLIP4Clip>): 前処理は *"compress the video to 3fps with width 224"*、
  学習は `--feature_framerate 1` (1 fps) + `--max_frames 12` (MSR-VTT / MSVD / LSMDC)、
  `--max_frames 64` (ActivityNet / DiDeMo)、`--slice_framepos 2` = 一様抽出。実装は
  `np.linspace(0, raw_video_slice.shape[0]-1, num=self.max_frames, dtype=int)` だけ。
  論文の ablation: *"'Uniform' is relatively a good choice, and 'Head' is comparable."*
- **X-CLIP** ([arXiv 2207.07285](https://arxiv.org/abs/2207.07285)) も同じ: 1 fps、max frame 12 (短尺) / 64 (長尺)
- **商用の既定はもっと粗い**: Vertex AI の multimodal embeddings は `videoSegmentConfig` 省略時
  `{"startOffsetSec": 0, "endOffsetSec": 120, "intervalSec": 16}` = **16 秒に 1 本**、`intervalSec` 下限 4、
  1 リクエスト先頭 120 秒まで
  (<https://docs.cloud.google.com/vertex-ai/generative-ai/docs/model-reference/multimodal-embeddings-api>)
- **何フレーム要るのか**: CLIP-Hitchhiker ([arXiv 2205.08508](https://arxiv.org/abs/2205.08508)) —
  *"performance … improves with increasing the number of input frames at test time, albeit with diminishing after 1fps."*
  SINGULARITY ([arXiv 2206.03428](https://arxiv.org/abs/2206.03428)) は逆方向から:
  *"a single-frame trained model that does not consider temporal information can achieve better performance
  than existing methods that use multiple frames"* (MSRVTT 1 フレーム 17M 事前学習で R@1 41.5)。
  ただし本当に時間依存な SSv2-Label では 1 フレーム 36.4 対 4 フレーム 44.1 で負ける。
  → **標準の検索ベンチマークはほぼ「見た目」のベンチマーク**で、フレーム数への報酬が小さい

### 2.2 キーフレーム / I フレーム抽出

公式ドキュメントの定義 (<https://ffmpeg.org/ffmpeg-codecs.html>):

> `skip_frame integer (decoding,video)` — *"Make decoder discard processing depending on the frame type
> selected by the option value."* `nokey` = *"Discard all frames excepts keyframes"*、
> `nointra` = *"Discard all frames except I frames."*

現行の書き方 (`-vsync` は現行 master の option table にもマニュアルにも無い。`-fps_mode` が正):

```bash
# キーフレームだけを PNG に (公式 ffmpeg-filters.html の tile 節にある例)
ffmpeg -skip_frame nokey -i file.avi -vf 'scale=128:72,tile=8x8' -an -fps_mode passthrough keyframes%03d.png
```

*"The -fps_mode passthrough is necessary to prevent ffmpeg from duplicating each output frame"* (公式)。

**重要な落とし穴**: `-vf select='eq(pict_type\,I)'` は**デコード後**に捨てるだけなので費用が全く減らない。
実測 (副調査): 5 分 1080p で `-skip_frame nokey` 0.58 s に対し `select='eq(pict_type,I)'` 5.77 s、
全デコード 5.97 s — **同じ 36 枚を出すのに 10 倍**。デマルチプレクサ段の `-discard nokey` はさらに速い
(0.25 s) が、公式に *"selective discarding of frames from a stream occurs at the demuxer and is not
supported by all demuxers"* と書かれている。

### 2.3 シーン変化検知

公式の 2 系統。**スケールが違うので数値を流用してはいけない**:

| | 範囲 | 既定 | 公式の推奨 |
|---|---|---|---|
| `select` の `scene` 変数 | 0–1 | — | *"Comparing scene against a value between 0.3 and 0.5 is generally a sane choice."* |
| `scdet` の `threshold` | 0–100 | 10 | *"Good values are in the [8.0, 14.0] range."* |

公式の例 (ffmpeg-filters.html §20.17.1):

```bash
ffmpeg -i video.avi -vf select='gt(scene\,0.4)',scale=160:120,tile -frames:v 1 preview.png
```

`scdet` はフレームごとに `lavfi.scd.mafd` / `lavfi.scd.score` / `lavfi.scd.time` をメタデータに出す。
`sc_pass=1` でシーン変化フレームだけを下流に通す。

**PySceneDetect の既定** (<https://www.scenedetect.com/docs/latest/api/detectors.html>):
`ContentDetector` 27.0 (HSV 空間の差分)、`AdaptiveDetector` 3.0 (移動平均でカメラ移動の誤検知を抑える)、
`ThresholdDetector` 12、`HashDetector` 0.395、`HistogramDetector` 0.05。

**しきい値は素材依存で、公式の既定は安全ではない — 実測**。
Big Buck Bunny 1080p30 (24.5 Mbps) の 10 秒クリップを 12 本連結した 120 秒 (= 真のカットが 11 か所) で:

| `select=gt(scene,T)` | 選ばれた枚数 |
|---|---|
| T ≤ 0.2 | **11** (真のカットと完全一致) |
| T ≥ 0.25 | **0** |

`scdet` のスコア分布 (3600 フレーム): 中央値 **0.016**、p90 0.038、p99 0.12、最大 **9.598**。
1.0 を超えるのはちょうど 11 フレーム = 真のカット。**既定の `t=10` では 1 つも検知されなかった**し、
公式推奨レンジ [8,14] も下端 8 でしか当たらない。

対照として副調査が合成素材 (`testsrc2` → `smptebars` → `color=blue`) で測った真のハードカットは
`scdet` スコア **25–29**、`select` の 0.4 でも確実に取れた。
→ **同じ「カット」でもスコアが 3 倍違う**。私の連結は同じ作品内の映像どうしの繋ぎなので色調が近く、
無関係なショット間のハードカットより低く出ている。いずれにせよ**固定しきい値は素材で当たり外れが出る**。

### 2.4 フレーム埋め込みのクラスタリング

- **CenterCLIP** ([arXiv 2205.00823](https://arxiv.org/abs/2205.00823), SIGIR'22): 動画を S 個の時間セグメントに割り、
  各セグメント内でトークンをクラスタリングして K 個の center token だけ残す。k-medoids++ (KKZ 初期化) と
  spectral の 2 種。MSR-VTT T2V 44.2 / 71.6 / 82.1、**GPU メモリ 32–35 % 削減・推論最大 14 % 高速化**
- **埋め込みの貪欲重複除去**が実務的には一番効く (次節の 2408.03340)。直前に採用したフレームとの cosine が
  しきい値 (0.9 / 0.95) 未満のときだけ採用する、というストリーミングで済む方式
- KeyVideoLLM ([arXiv 2407.03104](https://arxiv.org/abs/2407.03104)) や submodular 選択
  ([2608.00714](https://arxiv.org/html/2608.00714), [2603.20180](https://arxiv.org/html/2603.20180v2)) は
  **video-LLM の QA 向けで、text→video 検索の R@K では評価されていない**

### 2.5 検索品質の実測比較

**(i) 同一予算でのフレーム選択法の比較** — *An Empirical Study of Frame Selection for Text-to-Video Retrieval*
([arXiv 2311.00298](https://arxiv.org/abs/2311.00298), EMNLP 2023 Findings)。16 枚から k 枚選ぶ設定、MSR-VTT / BLIP:

| 予算 | 方式 | R@1 |
|---|---|---|
| 16→12 | Uniform | 51.7 |
| 16→12 | Redundancy-aware | 52.3 |
| **16→6** | **Redundancy-aware** | **52.2** |
| 16→4 | Redundancy-aware | 49.0 |

費用: 16 枚 = 1107.6 GFLOPs / 245.8 ms / 19.2 GB → 16→6 = 861.7 GFLOPs / **112.1 ms** / 14.9 GB。
→ **16 枚を 6 枚に削っても R@1 はほぼ落ちない (−0.1) が、4 枚まで削ると 3 ポイント落ちる。**
※ arXiv PDF がサイズ制限で取れず ar5iv 版から抜いた数字。桁は確かだが個別の値は要再確認。

**(ii) RAG 的な設定での比較** — *An Empirical Comparison of Video Frame Sampling Methods for Multi-Modal
RAG Retrieval* ([arXiv 2408.03340](https://arxiv.org/html/2408.03340))。MSR-VTT 1000 本、1 fps を基準、
CLIP 512 次元、**「その動画のフレームが 1 枚でも top-k に入れば正解」= 実質 max-over-frames**:

| 方式 | text→video R@1 | R@10 |
|---|---|---|
| uniform stride=1 (1 fps 全部) | **32.7 %** | 55.1 % |
| cosine 重複除去 resnet50 (≤0.95) | 32.4 % | **56.2 %** |
| cosine 重複除去 resnet152 (≤0.95) | 32.1 % | 56.1 % |
| AutoShot (ショット境界) | 27.1 % | 54.0 % |
| SSIM (≤0.2) | 22.4 % | 48.7 % |

フレーム数: stride=1 で約 60,000 枚 → CLIP cosine 0.9 の重複除去で 25,000–30,000 枚 (**約半分**)。
索引サイズは 100 MB–240 MB。結論の引用: *"no single method is best for all types of videos."*
→ **一様サンプリングは強いベースライン。意味的重複除去は品質を落とさず索引を半減させる。
ショット境界検知と SSIM は品質を落とす。**

### 2.6 費用 — 1 分あたり (実測)

Big Buck Bunny 1080p30 / 24.5 Mbps / 120 秒 (キーフレーム 24 枚 ≒ 5 秒間隔)、
Ryzen 5 5600X (12 スレッド)、ffmpeg 6.1.1、既定スレッド数、JPEG エンコード込みの wall clock:

| コマンド | 実測 | **1 分あたり** | 出力枚数 |
|---|---|---|---|
| `-f null -` (デコードのみ) | 9.36 s | 4.68 s | — |
| `-vf fps=1` → JPEG | 9.85 s | 4.93 s | 120 |
| `-vf fps=1,scale=224:224` → JPEG | 9.75 s | 4.88 s | 120 |
| **`-skip_frame nokey`** | **2.49 s** | **1.25 s** | 24 |
| `-vf select=gt(scene\,0.4)` | 9.77 s | 4.89 s | 0 |
| `-vf scdet=t=10:s=1` | 9.84 s | 4.92 s | 0 |
| `-skip_frame nokey` + `select=gt(scene\,0.4)` | 2.41 s | 1.21 s | 0 |
| `thumbnail=100,scale=160:-1,tile=5x5` (コンタクトシート) | 7.32 s | 3.66 s | 1 |
| **`ffprobe -show_entries packet=pts_time,flags`** | **0.18 s** | **0.09 s** | (キーフレーム表) |

合成素材 (`testsrc2` 1080p30 / 180 秒 / `-g 60` / キーフレーム 90 枚): デコードのみ 4.36 s、
`-skip_frame nokey` 1.29 s、`fps=1` 4.52 s。

読み取り:
- **シーン検知は全デコードと同じ値段**。`scene` も `scdet` も全フレームをデコードしないと出ない
- `-skip_frame nokey` の効きは **GOP 長次第**。この素材 (5 秒 GOP) で 3.8 倍、副調査の `-g 250` 素材で 10 倍、
  Jellyfin の [issue #11336](https://github.com/jellyfin/jellyfin/issues/11336) は trickplay 生成で
  *"roughly 110 times faster (244 vs 2.2 FPS)"* と報告 (ただし基準が `fps=0.1` の全デコードなので比率が膨らむ)
- **キーフレームの時刻表はデコード無しでほぼタダ** (1 分あたり 0.09 s)
- 査読済み/ベンダ公式の「1 分あたり何秒」は**見つからなかった**。上表と副調査の表と Jellyfin の issue が全て

---

## 3. プーリング vs フレームごと格納

### 3.1 CLIP4Clip の 3 つの similarity calculator

[arXiv 2104.08860](https://arxiv.org/abs/2104.08860)。3 方式: **parameter-free (meanP)** = フレーム特徴の平均、
**sequential (seqLSTM / seqTransf)** = LSTM か 3 層 Transformer を通してから平均、
**tight (tightTransf)** = キャプショントークンとフレーム特徴を 1 本の Transformer に連結してスカラーを出す
= クロスエンコーダで、**独立した動画ベクトルが存在しない**。

text→video R@1 / R@5 / R@10 / MdR (ViT-B/32):

| データセット | meanP | seqLSTM | seqTransf | tightTransf |
|---|---|---|---|---|
| MSR-VTT (9K) | 43.1 / 70.4 / 80.8 / 2 | 42.5 / 70.8 / 80.7 / 2 | **44.5 / 71.4 / 81.6 / 2** | 40.2 / 71.5 / 80.5 / 2 |
| MSVD | **46.2 / 76.1 / 84.6 / 2** | 46.2 / 75.3 / 84.5 / 2 | 45.2 / 75.5 / 84.3 / 2 | 40.0 / 71.5 / 82.1 / 2 |
| LSMDC | 20.7 / 38.9 / 47.2 / 13 | 21.6 / 41.8 / 49.8 / 11 | **22.6 / 41.0 / 49.1 / 11** | 18.9 / 37.8 / 46.7 / 13 |
| ActivityNet † | 40.5 / 72.4 / 98.1 / 2 | 40.1 / 72.2 / 98.1 / 2 | **40.5 / 72.4 / 98.2 / 2** | 19.5 / 47.6 / 93.1 / 6 |
| DiDeMo | **43.4 / 70.2 / 80.6 / 2** | 43.4 / 69.9 / 80.2 / 2 | 42.8 / 68.5 / 79.2 / 2 | 25.8 / 52.8 / 66.3 / 5 |

† ActivityNet の 3 列目は **R@50 であって R@10 ではない** (論文の列見出しが `R@1, R@5, R@50, MdR, MnR`)。
98.1 を R@10 として引用してはいけない。

論文自身の説明: *"it is hard to learn extra parameters beyond the pre-trained parameters given a small
dataset. With a large dataset, it is capable of learning the extra parameters."*

**読み取り**: 無料の mean pooling と学習済み時間エンコーダの差は**最大 1.9 R@1、MSVD と DiDeMo では
mean pooling の方が勝つ**。一方で索引化できない tight クロスエンコーダは長尺で壊滅する
(ActivityNet 19.5 対 40.5、DiDeMo 25.8 対 43.4)。

### 3.2 X-CLIP の multi-grained と Attention Over Similarity Matrix

[arXiv 2207.07285](https://arxiv.org/abs/2207.07285) (ACM MM'22)。video-sentence / video-word /
frame-sentence / frame-word の 4 粒度を平均して統合。MSR-VTT text→video R@1: **X-CLIP B/32 46.1**、
**B/16 49.3** (CLIP4Clip-seqTransf B/32 44.5 / B/16 46.4)。MSVD 50.4、LSMDC 26.1、DiDeMo 47.8、ActivityNet 46.2。

**粒度の ablation (Table 6)**: 単独の粒度はどれも **42.7–43.0** で、CLIP4Clip の素の mean pool 43.1 と誤差の範囲。
利得は全部「組み合わせ」から来ていて、**フレームごと・語ごとのベクトルを保持しないと得られない**。

**プーリングの ablation (Table 7, MSR-VTT)** — 本題に一番近い表:

| 方式 | T2V R@1 | T2V R@5 | V2T R@1 |
|---|---|---|---|
| Max-Max | 44.0 | 72.6 | 44.4 |
| **Mean-Mean** | **43.2** | 71.2 | 42.5 |
| Mean-Max | 44.4 | 71.1 | 44.2 |
| Max-Mean | 44.9 | 71.3 | 43.8 |
| **Attention (AOSM)** | **46.1** | **73.0** | **46.8** |

論文の分析: *"the Mean-Mean strategy performs worst… Max-Mean, Mean-Max and Max-Max … adopt the highest
similarity during aggregation, so contrast scores between unnecessary frames and unimportant words will be
filtered out. However, since these strategies adopt the top-1 similarity score, some important similarity
scores will also be ignored."*

→ **どんな形でも max を入れると mean より +0.8〜+1.7 R@1、softmax 重み付けなら +2.9。**
温度 τ の ablation: τ=1 → 43.9、τ=0.1 → 45.2、**τ=0.01 → 46.1**、τ=0.001 → 45.6。

### 3.3 クエリ時 max-over-frames を実際にやっているのは誰か

- **CLIP-Hitchhiker** ([arXiv 2205.08508](https://arxiv.org/abs/2205.08508)) が最強の論拠。各フレームをクエリで
  スコアリング (`s_i = I^(i)·T`) し、温度つき softmax で重み付き平均を取る:
  *"predicting the relevance of each frame and using these scores to perform a simple weighted mean of the
  frame embeddings outperforms all the more complex temporal modelling attempts."*
  **学習パラメータは温度 1 個**。MSR-VTT 47.7 / 74.1 / 82.9 (CLIP4Clip mean-pool 43.1 / 70.4 / 80.8)、
  ActivityNet 44.0 対 42.0、Condensed Movies 27.0 対 24.4。
  ただし**クエリ依存なので、フレームごとのベクトルをクエリ時に持っていないと計算できない**
- **arXiv 2408.03340** (前掲) は文字通り「フレーム 1 本 1 点」のフラット索引で hard max を取っている
- **Twelve Labs Marengo 2.7** は本番側の主張: *"Unlike Marengo-2.6 that compress all information into a single
  embedding, Marengo-2.7 decomposes the raw inputs into multiple specialized vectors"* (外観 / 動き / 音声 / OCR)
  で *"over 15 % improvement over its predecessor"*。
  ※ 15 % は multi-vector 化だけの寄与に分解されていない。セグメントあたりのベクトル数も次元数も非公開

### 3.4 ベクトル DB 側の対応と索引サイズ

**Qdrant は multivector を公式サポート** (<https://qdrant.tech/documentation/concepts/vectors/>):
`"multivector_config": {"comparator": "max_sim"}`、スコアは
`score = Σ_{i=1..N} max_{j=1..M} Sim(vectorA_i, vectorB_j)`。
上限は `number_of_sub_vectors * vector_size < 1,048,576`。超える場合の公式の指示は
*"pool the token vectors before storing, or split the document into multiple points and aggregate scores at
query time."*

**重大な制約**: *"MaxSim returns a single combined score per point, not per subvector"* —
**サブベクトルとして持つと「どのフレームが当たったか」は返ってこない**。だからタイムスタンプが要るなら
**セグメント 1 本 = 1 point** にして payload にオフセットを置く、という形になる。Qdrant の
Twelve Labs 統合ページがまさにその形:

```python
PointStruct(id=idx, vector=v.embeddings_float,
            payload={"start_offset_sec": v.start_offset_sec,
                     "end_offset_sec":   v.end_offset_sec,
                     "embedding_scope":  v.embedding_scope})
```

**索引サイズの実数** ([Weaviate MUVERA](https://weaviate.io/blog/muvera)): ColBERT で 100 万文書 ×
約 100 トークン × 96 次元 × 4 B = **約 40 GB**、文書 1 本 768 次元 1 本なら **約 3.1 GB** — **約 13 倍**。
動画に直すと 1 本 12 フレームで 12 倍、10 分の動画を 1 fps なら **600 倍**。
MUVERA は固定次元符号化で *"almost 80 %"* 削減するが recall を失い、`ef > 512` で 80 %+、
2048 で 90 %+ まで戻す、と書かれている。

Qdrant 公式チュートリアルの構成は 2 段: *"store both the single vector and the output token embeddings …
using the single vector for the initial retrieval step and then reranking the results with the output token
embeddings"*、oversampling 5 倍 (50 件取って 10 件に絞る)。multivector 側は
`HnswConfigDiff(m=0)` で HNSW を切って rerank 専用にする。

**まとめ**: 1 本にプーリングすると MSR-VTT で max/attention 比 **1〜3 R@1** 落ちる代わりに索引が
**12〜600 倍**小さくなり、素の単一ベクトル ANN が使える。文献が支持する中間案は Qdrant の 2 段
(プール済みベクトルで oversampling 付き ANN → フレームごとベクトルで max-sim rerank)。

### 3.5 タイムスタンプへ飛べるかどうか

これは**プーリングが確実に潰す唯一の能力**で、上のどの ablation も測っていない。
12 本のフレームベクトルの平均から「3:47」は復元できない。

抽出側で時刻を運ぶ公式の方法は 2 つ:
- image2 muxer の `frame_pts` — *"If set to 1, expand the filename with the packet PTS"* (既定 0)。
  つまり出力ファイル名そのものがタイムスタンプになる
- フィルタグラフの `showinfo` が選ばれたフレームごとに `pts_time:` をログに出す (本調査でも使用)

```bash
ffmpeg -skip_frame nokey -i in.mp4 -fps_mode passthrough -frame_pts 1 out-%d.jpg
```

---

## 4. 動画ネイティブモデル

### 4.1 数字を読む前の 3 つの罠

1. **zero-shot と fine-tuned の混同。** CLIP4Clip の Table 7 が一番きれいな証拠:
   MSR-VTT t2v R@1 で zero-shot 30.6 → HowTo100M 事前学習 32.0 → **MSR-VTT で fine-tune 43.1**。
   有名な 43.1 のうち **12.5 ポイントは MSR-VTT への fine-tuning で、動画事前学習の寄与は 1.4 しかない。**
2. **"X-CLIP" が 2 つある。** HF の `microsoft/xclip-base-patch32` は
   [arXiv 2208.02816](https://arxiv.org/abs/2208.02816) の**動画分類**モデル (Kinetics-400 で fine-tune、
   タグも `video-classification`)。検索の X-CLIP は別著者の [2207.07285](https://arxiv.org/abs/2207.07285)。
   前者を汎用キャプション検索エンコーダに使うのは カテゴリ違い
3. **Dual Softmax / inverted softmax** ([arXiv 2109.04290](https://arxiv.org/abs/2109.04290)) は推論時に
   **テスト集合全体**で類似度行列を正規化する transductive な手法で、生きた索引では使えない。
   MSR-VTT で 44.6 → 47.3 のように +5〜8 動く。**MSR-VTT R@1 が 50 を超える行は protocol を疑う。**

### 4.2 同条件 zero-shot の比較表

Meta の Perception Encoder 論文 ([arXiv 2504.13181v2](https://arxiv.org/html/2504.13181v2), Table 6) が
唯一の「全行同条件」の表 — **全部 zero-shot、8 フレーム一様、フレーム埋め込みを平均プール**:

| モデル | vision params | MSR-VTT t2v R@1 (ZS) |
|---|---|---|
| SigLIP 2 L/16 | 0.32B | 41.5 |
| SigLIP 2 g-opt | 1.1B | 43.1 |
| **PE-Core B16** | **0.09B** | **47.6** |
| PE-Core L14-336 | 0.32B | 50.3 |
| PE-Core G14-448 | 1.88B | 51.2 |
| InternVideo2-1B (動画ネイティブ) | 1.0B | **51.9** |

論文の記述: *"we uniformly sample N=8 frames from video clips and extract frame-level embeddings with the
image encoder. We then apply average pooling over these frame embeddings … Despite being extremely simple,
we find this technique surprisingly effective."*
InternVideo2 自身の論文 ([arXiv 2403.15377v2](https://arxiv.org/html/2403.15377v2)) も同じ 51.9 を報告していて一致する。

→ **0.09B のフレーム単位画像エンコーダを素朴に平均プールしただけ (47.6) が、fine-tune 済み CLIP4Clip (43.1)
を上回り、1B の動画ネイティブ Transformer との差は 4.3 ポイント。**

### 4.3 モデル一覧 (12 GB 1 枚で動くか)

| モデル | パラメータ | ライセンス (重み) | 出力 | 12 GB | 備考 |
|---|---|---|---|---|---|
| CLIP4Clip | ViT-B/32 or B/16 + head | **MIT** | 共有空間、meanP | 余裕 | **fine-tune 済みチェックポイント未公開** — 自分で学習が要る |
| X-CLIP (検索版) | ViT-B/32 or B/16 | 未確認 | **単一ベクトルでない** (多粒度) | 可 | クロス粒度スコアリングのため **ANN 索引に載らない** |
| X-CLIP (MS, HF) | 0.2B | `mit` | K400 ラベル向け | 可 | **動画分類。キャプション検索用ではない** |
| VideoCLIP-XL | ~ViT-L | **cc-by-nc-sa-4.0** | 共有空間 | 可 | 非商用 |
| **InternVideo2** | 1B / 6B | `apache-2.0` だが **HF gated** | 共有空間、8 フレーム | 1B のみ | `1B_clip.pth` は 14 MB のヘッドだけで、別に Stage2 の 2.82 GB が要る。`transformers` クラス無し |
| LanguageBind | ViT-L / ViT-H | **コード MIT / HF 重み `mit`** (NC はデータセット VIDAL-10M 側) | video/audio/depth/thermal/image ↔ text | 可 | ZS MSR-VTT 42.6–44.8。**PE-Core B (47.6) より低い** |
| ImageBind | ViT-H | **CC-BY-NC-4.0 (コードも重みも)** | 6 モダリティ共有空間 | 可 | **非商用。除外** |
| **VideoPrism** | 248M / 580M | **Apache-2.0 + CC-BY-4.0**、重みは公開されている | 動画埋め込み + テキスト埋め込み | 可 | **JAX/Flax のみ。PyTorch 経路なし** |
| **Perception Encoder (PE-Core)** | 0.09B / 0.32B / 1.88B | **Apache-2.0 (コード・重みとも)** | 普通の CLIP 型共有空間 | 全部可 | gated でない。**12 GB 内での ZS 最強** |
| SigLIP 2 | 86M–1B | `apache-2.0` | **画像–テキストのみ (確認済み)** | 可 | 動画モジュールは無い |
| Apple AIMv2 | 0.3B+ | `apple-amlr` (OSI でない) | **テキスト塔が無い** | 可 | **検索モデルではない** |
| V-JEPA 2 | 300M–2B | コード MIT/Apache-2.0 | **表現のみ、テキストエンコーダ無し** | 可 | **検索モデルではない** |
| Twelve Labs Marengo | — | **クローズド** | 1024 次元 multi-vector | — | **API / Bedrock のみ。重み配布なし** |

VRAM の可否はチェックポイントのファイルサイズからの**私 (調査側) の算術**で、
**どのプロジェクトも検索推論の VRAM / スループットを公表していない**。

### 4.4 正直な結論

**12 GB のオープン重みという条件では、フレーム単位 CLIP/SigLIP は「まだ現実的」どころか、
ほぼ最適解であり、その最良の選択肢自体がフレーム単位の画像モデル。**

1. **動画ネイティブのプレミアムは約 4 R@1、15 ではない。** PE-Core-G (フレーム平均、Apache-2.0、pip で入る)
   51.2 対 InternVideo2-1B (gated、独自リポジトリ、分割チェックポイント) 51.9 = **0.7 ポイント**。
   PE-Core-B は 0.09B で 47.6 = 1B 動画モデルとの差 4.3
2. **fine-tune できないなら時間モデリングの価値は約 1.5 R@1。** CLIP4Clip の HowTo100M 事前学習は
   ZS 30.6 → 32.0。seqTransf は fine-tune 後でも meanP 比 +1.4 にとどまり、MSVD / ActivityNet / DiDeMo では
   **mean pooling が勝つ**。論文自身の結論: *"With the powerful pre-trained CLIP, it is better not to
   introduce new parameters and adopt a mean pooling mechanism on video frames for small datasets."*
3. **目を引く数字は使えない。** CLIP4Clip 43.1 も X-CLIP 49.3 も MSR-VTT の 9k 本で fine-tune した結果。
   50 超の行は DSL が入っている可能性が高い
4. **アーキテクチャ上の代償が一方通行。** フレーム単位なら N 本の独立ベクトルが手に入り、平均プールも、
   max-sim も、**当たったフレームの時刻へのジャンプ**も、追記時の差分索引も、静止画と同じエンコーダの
   使い回しもできる。InternVideo2 / VideoPrism は固定長クリップ 1 本 1 ベクトルで窓を先に決めさせられる。
   X-CLIP (検索版) はクロスエンコーダなので**そもそも ANN 索引に載らない**
5. **ライセンスで半分消える。** ImageBind は CC-BY-NC (コードも重みも)、VideoCLIP-XL は CC-BY-NC-SA、
   AIMv2 は `apple-amlr`、Marengo はクローズド

---

## 5. 音声 — 文字起こしの「その先」

### 5.1 時間でのチャンク分け

**Whisper の素の粒度は 30 秒固定**。[`whisper/audio.py`](https://github.com/openai/whisper/blob/main/whisper/audio.py):

```python
CHUNK_LENGTH = 30
N_SAMPLES = CHUNK_LENGTH * SAMPLE_RATE      # 480000 samples in a 30-second chunk
TOKENS_PER_SECOND = exact_div(SAMPLE_RATE, N_SAMPLES_PER_TOKEN)   # 20ms per audio token
```

セグメントのタイムスタンプはモデル自身の `<|t|>` トークン由来で **20 ms 量子化**だが実際は数百 ms ずれる。
**単語タイムスタンプは別パス**: `--word_timestamps` は `transcribe.py` で *"(experimental)"* と注記され、
[`whisper/timing.py`](https://github.com/openai/whisper/blob/main/whisper/timing.py) が cross-attention を
median filter して DTW で整列する。

**WhisperX** ([arXiv 2303.00747](https://arxiv.org/abs/2303.00747)) は wav2vec2 の強制アライメントに差し替える。
確認した既定値: `--chunk_size 30` (*"Chunk size for merging VAD segments"*)、`--vad_method pyannote`、
`--vad_onset 0.500` / `--vad_offset 0.363`、`--batch_size 8`、`--beam_size 5`、
**`--condition_on_previous_text False`** (幻覚ループの主因なので既定で切ってある)。
出力は `all | srt | vtt | txt | tsv | json | aud`。README は *"requires <8GB gpu memory for large-v2 with
beam_size=5"*、論文はバッチ推論で **12 倍**高速と主張。

**faster-whisper** (MIT) は Silero VAD、既定は *"conservative and only removes silence longer than 2 seconds"*
(`min_silence_duration_ms: 2000`)。この分野で唯一まともな VRAM / スループット表を公開している
(13 分の音声 / large-v2 / GPU): fp16 **1 分 03 秒 / 4,525 MB**、int8 59 秒 / 2,926 MB、
バッチ 8 fp16 **17 秒 / 6,090 MB**、バッチ 8 int8 16 秒 / 4,500 MB。

**whisper.cpp** はチャンクを「表示」の問題として扱う: `--max-len N` は**文字数**であって秒ではない
(字幕の行長向けで、検索のチャンカーとしては誤り)。`--split-on-word`、`-dtw MODEL` でトークン単位時刻。

**実際に索引に入れている例で一次資料があるのは Pinecone の YouTube + Whisper 記事**
(<https://www.pinecone.io/learn/openai-whisper/>) のコードだけ:

```python
window = 6   # number of sentences to combine
stride = 3   # number of sentences to 'stride' over, used to create overlap
```

= **Whisper セグメント 6 個で 1 チャンク、3 個ずつ進める (50 % 重複)**、およそ 25–28 秒。
payload は `start` / `end` / `text` / `title` / `url`、id は `"{video_id}-t{start_time}"`。

二次資料 (ベンダブログ) は「30 秒窓を 20–25 秒ごと (5–10 秒重複)」や「200–500 語、10–20 % 重複」に収束するが、
**窓サイズを統制して比較した研究は見つからなかった**。繰り返し引用される民間伝承であって測定結果ではない。

設計上の要点として各資料が一致するのは: **埋め込みはチャンク単位、ジャンプは単語単位**。
30 秒チャンクは意味的 recall には適切で「その単語へ飛ぶ」には使えない。
`(chunk_text, start_sec, end_sec)` を検索用に、単語配列をチャンク内位置決め用に別々に持つ。

### 5.2 話者ダイアライゼーション

**pyannote.audio**: コードは **MIT**。`speaker-diarization-community-1` のモデルカードは
*"This pipeline is released under the CC-BY-4.0 license and will always remain freely accessible."*
= 商用可 (要帰属) だが **HF リポジトリは gated** (連絡先の提供と同意が要る) なのでトークンが要る。
報告 DER: AMI (IHM) 17.0、DIHARD 3 20.2、VoxConverse 11.2、AISHELL-4 11.7、AliMeeting 20.3。
WhisperX の `--diarize_model` の既定は今は **community-1** (3.1 と書いてある記事は古い)。
NVIDIA NeMo は MarbleNet VAD → TitaNet 埋め込み → クラスタリング → MSDD の従来型と、
end-to-end の **Sortformer** (ストリーミング版は最大 4 話者)。

**検索に効くのか**: 一次資料の範囲では **ほぼ表示用・絞り込み用で、ランキングには効いていない**。
ダイアライゼーション側の評価指標 (DER, cpWER, SA-WER, TDER/DF1) は全部**書き起こしと帰属の正確さ**を測っていて、
検索品質を測っていない。**ダイアライゼーションが R@k を上げたという研究は見つからなかった。**
実益があるのは (a) 「Alice: …」と出す UI、(b) `speaker == "SPEAKER_01"` という payload 述語での絞り込み、
(c) チャンク境界が話者交代をまたがないようにする (= チャンキングの利益であってランキングではない)。
1 人しか話さない素材 (講義・画面録画・ボイスメモ) では純粋なコスト。

### 5.3 キーワード抽出 / 要約

一次評価が最も乏しい領域。道具は KeyBERT (MIT)、KeyLLM、YAKE (教師なし統計)、
LLM-TAKE ([arXiv 2312.0909](https://arxiv.org/pdf/2312.0909)) など。
**書き起こしに対するキーワード拡張検索を評価した一次資料は見つからなかった。**
現実的な用途は (a) 密ベクトルの横に置く BM25 用フィールド (書き起こしは固有名詞と専門語だらけで
埋め込みがぼかす)、(b) 結果に付ける人間可読なアンカー (章タイトル)、(c) 埋め込み前にチャンクへ付ける 1 行の文脈。

### 5.4 書き起こしを検索して、その時刻へ飛ぶ

**仕様側**:

- **W3C Media Fragments URI 1.0** は 2012-09-25 の**勧告 (REC)** — <https://www.w3.org/TR/media-frags/>。
  `#t=10,20` / `#t=,20` / `#t=10` / `#t=npt:10,20` / `#t=0:02:00,121.5`。
  NPT が既定 (*"The specification of the 'npt:' identifier is optional since NPT is the default time scheme."*)。
  MDN は *"Temporal fragments work on video and audio file URLs … in all modern browsers"* と書く。
  **注意**: 直接のメディアファイル URL では効くが、MSE/HLS/DASH プレイヤーは自前のタイムラインを持つので
  効かない。そこでは `video.currentTime = t` を呼ぶ必要がある
- **WebVTT** は 2026-05-20 の Candidate Recommendation Draft — <https://www.w3.org/TR/webvtt1/>。
  検索→シークで効くのは 3 点: (1) **cue identifier** (時刻行の前の任意の 1 行) が索引と DOM の安定したアンカーになる、
  (2) **cue テキスト内の WebVTT タイムスタンプ** `<00:00:11.500>` — 文単位の cue にしつつ内部に単語時刻を持てる
  (カラオケ用の仕組みだが、この用途にちょうど合う。あまり使われていない)、
  (3) `kind="metadata"` の cue は *"arbitrary strings, often JSON"* を運べる
- **HTML `<track>`** (WHATWG): `chapters` と `metadata` は *"tracks intended for use from script. Not displayed
  by the user agent"*。`textTracks` / `TextTrackCue.startTime` / `cuechange` イベントで読む

**実装側**:

- **YouTube** が典型の UX (書き起こしパネルの行をクリックでシーク)。**パネル内検索窓は無く**、
  利用者は Ctrl+F する。共有形は `?t={seconds}` のクエリパラメータで media fragment ではない
- **Kaltura** が最も明文化された商用実装: *"Search in Transcript"* フィールド、一致を黄色でハイライト、
  **ハイライト語をクリックするとタイムラインがシークする** (<https://knowledge.kaltura.com/help/transcript>)
- **Podlove Web Player** (OSS): WebVTT を取り込み、*"you can search and find text within your podcast –
  and by clicking on it, the player skips to the corresponding audio"*
- **aeneas** (AGPL v3): テキストが既にある場合の強制アライナ (MFCC + DTW、38 言語)。
  出力は SMIL (EPUB 3 Media Overlays) / SRT / TTML / VTT / CSV。EPUB 3 が要らないなら
  WhisperX の wav2vec2 アライメントに置き換わっている
- **Jellyfin / Plex は前例にならない (否定的結果)**: あちらの「字幕検索」は**字幕ファイルを配信元から
  ダウンロードするための検索**であって、字幕の中身を検索してシークする機能ではない

### 5.5 ベクトル DB の payload にタイムスタンプを置く

Qdrant の payload 型は *"Integer, Float, Bool, Keyword, Geo, Datetime, UUID"*、
範囲条件 (`gte`/`lte`) は Integer と Float で効き、payload index を張れる。素直に落ちる形:

```
point = {
  vector: embed(chunk_text),
  payload: { media_uuid, start_sec (float index), end_sec, speaker (keyword), text, words[] }
}
```

各資料が一致していて間違えやすい 2 点:
1. `start_sec`/`end_sec` は**窓の算術でなく実際の ASR セグメント境界**を入れる (Pinecone の実装も
   最初のセグメントの `start` と最後の `end` を取る)。でないとシークが単語の途中に落ちる
2. **重複ありのチャンクは同じ瞬間の重複ヒットを生む。** 提示前に `(media_uuid, 時間区間の重なり)` で
   まとめないと、50 % 重複なら top-k が同じ 10 秒の 3 つの見え方で埋まる

---

## 6. 安い割に効くもの

### 6.1 埋め込み字幕トラック (本調査で実行して確認)

```bash
# 字幕ストリームの列挙
ffprobe -v error -select_streams s \
        -show_entries stream=index,codec_name:stream_tags=language,title -of json in.mkv
# → {"streams":[{"index":1,"codec_name":"subrip", ...}]}

# WebVTT へ取り出す (そのまま <track> にも FTS にも入る)
ffmpeg -i in.mkv -map 0:s:0 -f webvtt out.vtt
# → WEBVTT / 00:01.000 --> 00:04.000 / hello world from an embedded subtitle
```

`-select_streams` のストリーム指定子は公式に `'v' or 'V' for video`、`'a' for audio`、`'s' for subtitle`。
**既に字幕が入っているファイルでは Whisper を回す必要が無い**。上の 5 つのマネージャはどれもこれを読んでいない
(Immich のコード検索で `subtitle` のヒットは全部 UI のプロパティ名)。

### 6.2 チャプターマーカー (本調査で実行して確認)

```bash
ffprobe -v error -show_chapters -of json in.mkv
```

出力は `id` / `time_base` / `start` / `start_time` / `end` / `end_time` / `tags.title`:

```json
{"id": 2, "time_base": "1/1000000000", "start_time": "5.000000", "end_time": "10.000000",
 "tags": {"title": "The bicycle part"}}
```

公式 ffprobe ドキュメントは *"Show information about chapters stored in the format. Each chapter is printed
within a dedicated section with name 'CHAPTER'."* とだけ書いていてフィールドは列挙していない (上は実測)。
人間が付けたタイトル + 時刻区間がタダで手に入る。

### 6.3 キーフレーム時刻表 — デコード無し

```bash
ffprobe -v error -select_streams v -show_entries packet=pts_time,flags -of csv=p=0 in.mp4 | grep ',K'
# 0.000000,K__  /  8.333333,K__  /  10.000000,K__ ...
```

**実測で 120 秒の 1080p に対し 0.18 秒** (= 1 分あたり 0.09 秒)。デコードしていないのでほぼタダ。
シーク可能点の表、GOP 長の推定、サンプリング計画の下敷きになる。

### 6.4 ストーリーボード / コンタクトシート

公式のモザイク例 (ffmpeg-filters.html):

```bash
ffmpeg -i video.avi -vf select='gt(scene\,0.4)',scale=160:120,tile -frames:v 1 preview.png
```

**本番実装の一次資料**として Memories の go-vod がきれい
([`go-vod/ffmpeg/storyboard.go`](https://github.com/pulsejet/memories/blob/master/go-vod/ffmpeg/storyboard.go)):

```go
StoryboardInterval  = 5.0   // 最小間隔 (秒)
StoryboardMaxThumbs = 150   // 総数上限。長尺は間隔を広げて「1 パスで済ませる」
StoryboardCols, StoryboardRows = 10, 10
StoryboardWidth, StoryboardHeight = 160, 90
StoryboardQuality = 4       // MJPEG q:v

// 1 パス、キーフレームのみデコード
"-skip_frame", "nokey", "-i", input, "-an",
"-vf", "fps=1/<interval>:eof_action=pass,scale=160:90:force_original_aspect_ratio=decrease,
        format=yuv420p,pad=160:90:(ow-iw)/2:(oh-ih)/2,tile=10x10",
"-frames:v", <sprites>, "-q:v", "4", "-f", "image2", pattern
```

そして **WebVTT + Media Fragments の空間指定**で参照する:

```
WEBVTT

00:00:00.000 --> 00:00:05.000
storyboard-0.jpg#xywh=0,0,160,90
```

つまり **「5 秒ごとのサムネイルを 10×10 のスプライトに詰め、WebVTT の cue が時刻 → スプライト内座標を指す」**。
キーフレームのみの 1 パスなので安い (私の実測では `thumbnail=100,tile=5x5` の全デコード版で 1 分あたり 3.66 秒、
`-skip_frame nokey` 版なら 1.25 秒以下)。

### 6.5 コンテナ / EXIF メタデータとファイル名

- Immich は **exiftool (QuickTime タグ含む) + ffprobe** の併用。
  [`server/src/services/metadata.service.ts`](https://github.com/immich-app/immich/blob/main/server/src/services/metadata.service.ts) は
  `shouldProbe = asset.type === AssetType.Video || ...originalPath.endsWith('.gif')` で動画だけ probe し、
  `Duration` は動画タグ優先、回転は QuickTime の `Rotation` を ExifOrientation に写す。
  さらに `probePackets` でキーフレームの PTS 表 (`keyframePts` / `keyframeAccDuration` / `keyframeOwnDuration`) を保存している
- PhotoPrism は動画から取った静止画を primary file にして、以降は写真と同じラベル/キャプション/EXIF 経路に乗せる
- ファイル名・撮影日時・GPS は**どのシステムも最初から検索軸にしている**もので、
  ベクトル検索より前にある「タダの検索可能性」

---

## 出典

### OSS 実装 (一次 = ソースコード)
- Immich: [asset-job.repository.ts](https://github.com/immich-app/immich/blob/main/server/src/repositories/asset-job.repository.ts) ·
  [media.service.ts](https://github.com/immich-app/immich/blob/main/server/src/services/media.service.ts) ·
  [utils/media.ts (ThumbnailConfig)](https://github.com/immich-app/immich/blob/main/server/src/utils/media.ts) ·
  [metadata.service.ts](https://github.com/immich-app/immich/blob/main/server/src/services/metadata.service.ts) ·
  [FAQ](https://docs.immich.app/FAQ/) · [Discussion #13503](https://github.com/immich-app/immich/discussions/13503)
- PhotoPrism: [extract_image_cmd.go](https://github.com/photoprism/photoprism/blob/develop/internal/ffmpeg/extract_image_cmd.go) ·
  [encode/offset.go](https://github.com/photoprism/photoprism/blob/develop/internal/ffmpeg/encode/offset.go) ·
  [workers/vision.go](https://github.com/photoprism/photoprism/blob/develop/internal/workers/vision.go)
- Ente: [web ml/index.ts](https://github.com/ente-io/ente/blob/main/web/packages/new/photos/services/ml/index.ts) ·
  [mobile utils/ml_util.dart](https://github.com/ente-io/ente/blob/main/mobile/apps/photos/lib/utils/ml_util.dart) ·
  [mobile ml_service.dart](https://github.com/ente-io/ente/blob/main/mobile/apps/photos/lib/services/machine_learning/ml_service.dart)
- LibrePhotos: [api/thumbnails.py](https://github.com/LibrePhotos/librephotos/blob/dev/apps/backend/api/thumbnails.py) ·
  [api/batch_jobs.py](https://github.com/LibrePhotos/librephotos/blob/dev/apps/backend/api/batch_jobs.py)
- Nextcloud: [recognize MovinetModel.js](https://github.com/nextcloud/recognize/blob/master/src/movinet/MovinetModel.js) ·
  [classifier_movinet.js](https://github.com/nextcloud/recognize/blob/master/src/classifier_movinet.js) ·
  [MovinetClassifier.php](https://github.com/nextcloud/recognize/blob/master/lib/Classifiers/Video/MovinetClassifier.php) ·
  [admin manual: Recognize](https://docs.nextcloud.com/server/stable/admin_manual/ai/app_recognize.html) ·
  [memories go-vod/ffmpeg/storyboard.go](https://github.com/pulsejet/memories/blob/master/go-vod/ffmpeg/storyboard.go)
- [Booyaka101/immich-moments](https://github.com/Booyaka101/immich-moments) (2026-09-16 作成・star 0・MIT)

### FFmpeg 公式
[ffmpeg-filters.html](https://ffmpeg.org/ffmpeg-filters.html) (`select`/`scene`, `scdet`, `thumbnail`, `tile`) ·
[ffmpeg.html](https://ffmpeg.org/ffmpeg.html) (`-fps_mode`, `-discard`) ·
[ffmpeg-codecs.html](https://ffmpeg.org/ffmpeg-codecs.html) (`skip_frame`) ·
[ffmpeg-formats.html](https://ffmpeg.org/ffmpeg-formats.html) (image2 `frame_pts`) ·
[ffprobe.html](https://ffmpeg.org/ffprobe.html) ·
[PySceneDetect detectors](https://www.scenedetect.com/docs/latest/api/detectors.html)

### 論文
[CLIP4Clip 2104.08860](https://arxiv.org/abs/2104.08860) ·
[X-CLIP (検索) 2207.07285](https://arxiv.org/abs/2207.07285) ·
[X-CLIP (分類) 2208.02816](https://arxiv.org/abs/2208.02816) ·
[CenterCLIP 2205.00823](https://arxiv.org/abs/2205.00823) ·
[CLIP-Hitchhiker 2205.08508](https://arxiv.org/abs/2205.08508) ·
[SINGULARITY 2206.03428](https://arxiv.org/abs/2206.03428) ·
[Frame Selection for TVR 2311.00298](https://arxiv.org/abs/2311.00298) ·
[Frame Sampling for Multi-Modal RAG 2408.03340](https://arxiv.org/html/2408.03340) ·
[Dual Softmax 2109.04290](https://arxiv.org/abs/2109.04290) ·
[Perception Encoder 2504.13181v2](https://arxiv.org/html/2504.13181v2) ·
[InternVideo2 2403.15377v2](https://arxiv.org/html/2403.15377v2) ·
[SigLIP 2 2502.14786](https://arxiv.org/abs/2502.14786) ·
[LanguageBind 2310.01852](https://arxiv.org/pdf/2310.01852v7) ·
[WhisperX 2303.00747](https://arxiv.org/abs/2303.00747)

### 実装・仕様・ベンダ
[Whisper audio.py](https://github.com/openai/whisper/blob/main/whisper/audio.py) ·
[Whisper timing.py](https://github.com/openai/whisper/blob/main/whisper/timing.py) ·
[WhisperX](https://github.com/m-bain/whisperX) · [faster-whisper](https://github.com/SYSTRAN/faster-whisper) ·
[whisper.cpp CLI](https://github.com/ggml-org/whisper.cpp/blob/master/examples/cli/README.md) ·
[pyannote community-1](https://huggingface.co/pyannote/speaker-diarization-community-1) ·
[W3C Media Fragments URI 1.0](https://www.w3.org/TR/media-frags/) · [WebVTT](https://www.w3.org/TR/webvtt1/) ·
[WHATWG `<track>`](https://html.spec.whatwg.org/multipage/media.html#the-track-element) ·
[MDN Media fragments](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment/Media_fragments) ·
[Qdrant vectors/multivectors](https://qdrant.tech/documentation/concepts/vectors/) ·
[Qdrant late interaction](https://qdrant.tech/articles/late-interaction-models/) ·
[Qdrant × Twelve Labs](https://qdrant.tech/documentation/embeddings/twelvelabs/) ·
[Weaviate MUVERA](https://weaviate.io/blog/muvera) ·
[Twelve Labs Marengo 2.7](https://www.twelvelabs.io/blog/introducing-marengo-2-7) ·
[Vertex AI multimodal embeddings](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/model-reference/multimodal-embeddings-api) ·
[Pinecone: Fixing YouTube Search with Whisper](https://www.pinecone.io/learn/openai-whisper/) ·
[Kaltura Transcript](https://knowledge.kaltura.com/help/transcript) ·
[Podlove Web Player](https://podlove.org/podlove-web-player/) ·
[Jellyfin issue #11336](https://github.com/jellyfin/jellyfin/issues/11336)

---

## 確認できなかったこと (推測で埋めていない)

1. **ffmpeg のデコード / キーフレーム抽出の「1 分あたり」の権威ある公表値は存在しない。**
   §2.6 の表は本調査の実測、Jellyfin の 110 倍は GitHub issue の報告
2. 動画検索モデルの **VRAM / スループットを公表しているプロジェクトが 1 つも無い**。§4.3 の可否は
   チェックポイントのファイルサイズからの算術
3. **CLIP4Clip の fine-tune 済みチェックポイントは公開されていない** (README は CLIP の素の重みとデータのみ)
4. UMT / CLIP-ViP / VideoCLIP / X-CLIP (検索版) / NeMo diarisation の**重みのライセンス**は未確認
5. TS2-Net などの MSR-VTT R@1 = 54.0 級がどの protocol の行か (B/16? DSL?) は未確認
6. Twelve Labs の `video_clip_length` の既定値、Marengo のセグメントあたりベクトル数と次元数 (ドキュメントが 404 / 再編)
7. **書き起こしのチャンクサイズ・重複率を統制比較した研究**、および
   **ダイアライゼーションが検索の R@k を上げたという研究**は、どちらも見つからなかった
8. キーワード拡張が書き起こし検索を改善したという一次評価も見つからなかった
9. §2.3 の実測しきい値は**同一作品内の繋ぎ**が対象なので、無関係なショット間のハードカットより
   スコアが低く出ている可能性が高い (副調査の合成ハードカットは scdet 25–29、本調査の繋ぎは 8–9.6)
