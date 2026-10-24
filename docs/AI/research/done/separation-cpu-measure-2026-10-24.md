# 音源の分離を CPU で測った結果 (段 U0) (2026-10-24)

方針は chat-features-2026-10-22.md の U。測ったのは、手元のホストで、python-audio-separator が UVR-MDX-NET を CPU で動かせるかと、どれだけかかるか。
dev のコンテナと GPU は使っていない (dev のサービスは差し替えない決まりで、GPU は共有の dev が持つ)。

## 測ったこと

- 環境: ホスト (12 コア、ほかのビルドと同時に動いていた)。scratchpad に作った Python 3.14 の venv に `audio-separator 0.47.1` と CPU の onnxruntime。
- 入力: 30 秒・44.1 kHz・ステレオ・16 bit の WAV (読み上げの声を繰り返したもの。音楽ではない)。
- モデル: `UVR-MDX-NET-Inst_HQ_3.onnx` (66,759,214 バイト、sha256 `317554b0…`)。MDX の既定 (segment_size 256・overlap 0.25・denoise 無し)。

| 何 | 時間 |
| --- | --- |
| モデルの読み込み (ONNX のセッション。ダウンロード 2 秒を含む) | 35.8 秒 |
| 30 秒の音の分離 (CPU) | 75.3 秒 (実時間の 2.5 倍かかる) |
| 同じ 30 秒を、実際のサービス (子のプロセスにモデルを載せる分離のジョブ) で、読み込みを含めて | 40.1 秒 (2 回目。ホストの負荷が低かった) |

- 3 分の曲は、CPU で 6〜8 分。GPU が無い機械でも動くが、待たせるものとしては長い。長さの上限 (方針は例 30 分) は、CPU の機械では短くする必要がある (30 分は 1 時間以上)。
- 出力は WAV の 2 本 (`Vocals`・`Instrumental`)、入力と同じ長さ・同じ形式 (5,159,778 バイト)。
- 読み込みの 36 秒は、サービスのモデルを載せっぱなしにする理由になる (子のプロセスは、ジョブの間はモデルを持ち続け、アイドルか下ろしで終わる)。

## 見つけたこと

- **`audio-separator` は `audioread` を import するが、依存に書いていない** (librosa 1.0 が audioread を外したため)。`pyproject.toml` に明示して入れた。
- **`audio-separator` は `diffq` (C++ の拡張の sdist) を要求する。** wheel が無い。ブートストラップの一覧に Cython を足して、ハッシュ付きの一覧で組む。
- モデルを読み込むとき、`audio-separator` は UVR のリポジトリから、モデルの表 3 つ (`download_checks.json`・`mdx_model_data.json`・`vr_model_data.json`) を取りに行く。モデルのファイルとこの 3 つを先に置けば、何も取りに行かない。置く先と固定は `apps/ai-worker/models.json` (表は application_data の commit 3826b05 に固定)。

## 測れなかったこと (device-verification-pending に書く)

- GPU での時間と VRAM。dev の GPU は共有のサービスが載せている最中で、測りに行くと同じグループの仕事を止める。dev にインストールしてから、`rag-separator` を動かして測る。
- htdemucs (4 stem)・htdemucs_ft・6 stem・MDX23C・Roformer。この build は `UVR-MDX-NET-Inst_HQ_3` の 1 つだけを取る。管理者が許すモデルを足すときに、重みの固定 (`models.json`) と時間を一緒に測る。
- 音楽 (歌とバックの混ざった曲) での分離の質。手元の入力は声だけなので、時間だけを測った。
