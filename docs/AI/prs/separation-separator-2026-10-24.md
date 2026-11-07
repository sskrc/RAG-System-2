# 音源の分離の最初のエンジン separator (UVR-MDX-NET) (段 U0・U1) (2026-10-24)

方針: chat-features-2026-10-22.md の U・S。約束は [docs/ai-service-protocols.md](https://github.com/sskrc/ai-router/blob/main/docs/ai-service-protocols.md) の `separation`。
測定は [separation-cpu-measure-2026-10-24.md](../research/done/separation-cpu-measure-2026-10-24.md)。
読み上げ (F1) と同じ作り: [tts-kokoro-2026-10-24.md](tts-kokoro-2026-10-24.md)。

設定画面の「許したモデル」の欄は、下の「設定画面」で入れた。U2 (ジョブの `Separation` の使い手・ファイルブラウザ・チャットのツール) もまだ。

## 入ったもの

| 何を変えたか | どこ |
| --- | --- |
| 行 `separator` (系統 `separation`、runtime `ai-worker`、unit `rag-separator`、`INSTALL_AI_SEPARATOR`、ポート 8606) | `deploy/ai-services.json`、`setup/host/10-settings.sh`、`rag-deploy.toml.example`、`docs/settings-reference.toml`、`docs/setup.md` |
| ai-worker の `separator` のモード: 約束の `GET /api/ai/models`・`about`・`POST /api/ai/separate` (WAV だけ、1 GiB まで)・`GET/DELETE /api/ai/jobs/{id}`・`GET .../outputs/{n}`。一度に 1 ジョブ、終わったジョブは 15 分で消える。断りは約束のコードで | `apps/ai-worker/separator_worker.py` (新)、`main.py` |
| **分離は子のプロセスで動かす。** 子 (`separator_engine.py`) は python-audio-separator とモデルを載せ、パイプで 1 件ずつ答える。ジョブを `DELETE` すると子を殺し、下ろしでも子を終わらせる (GPU のメモリと CUDA の文脈ごと戻る)。子は fork や spawn でなく別のプログラムとして起こし (spawn は親のモジュールをもう一度走らせる)、AI の鍵 (`FS_AI_INTERNAL_API_TOKEN`) は渡さない。子では `requests.get` を断る関数に替え、取りに行く道を塞ぐ | `separator_worker.py`・`separator_engine.py` (新) |
| モデルの取得: `UVR-MDX-NET-Inst_HQ_3.onnx` と、ライブラリが取りに行く表 3 つを、固定した URL から取り、大きさと sha256 を確かめる。表は application_data の commit に固定。**UVR の重みは再配布の可否が書かれていないので、リリースの束には入れず上流から取る** | `apps/ai-worker/models.json` の `separator`、`fetch_models.py` (`--set` を何回でも)、`setup/container/60-builds.sh` |
| 依存: `audio-separator` (MIT)・`audioread` (audio-separator が import するのに依存に書いていない)。`diffq` と、読み上げで足した `mojimoji` は C++ の拡張の sdist なので、ブートストラップの一覧に Cython を足して組む。`pip` には `--ignore-requires-python` を付ける (kokoro と misaki は `<3.13` と名乗るが 3.14 で動く。uv の lock は上限を見ない) | `pyproject.toml`・`uv.lock`・`locks/*.txt`・`requirements-bootstrap.txt`、`install_worker_requirements.py` |
| **許したモデル**: 行の項目 `allowed_models` (分離の行だけが持つ)。無ければエンジンの先頭のモデル (既定) だけ、あればエンジンが挙げたもののうち許したものを、エンジンの順で。id は 128 字まで・英数字と `_-.` だけ・重複なし・32 個まで。`AiEndpoint::permitted_models` | `core/src/config.rs`、`core/src/ai_backends.rs` (`RowField::AllowedModels`)、`settings.generated.ts` |
| **ベンチマーク (X)**: 読み上げ・分離・画像生成・音楽生成の行を、行の切り替え (`ai_backends::benchmarks`) に従って 1 行 1 項目で測る。読み上げは 1 文、分離は 30 秒の音 (どちらも実時間の何倍か)、画像は 512×512 を 1 枚、音楽は 10 秒 (どちらも時間)。モデルを載せてから測り、測ったあと下ろす。エンジンのジョブは消す。生成の 2 つは既定が OFF で、管理者が ON にしたときだけ | `src/benchmarks/heavy.rs` (新)、`benchmarks/mod.rs` の 5 か所 |
| 試験の模擬のエンジンが、WAV の大きさ (axum の 2 MB の既定) を超える本体を受ける | `core/src/ai_service_client/mock.rs` |

## 設定画面 (W2 の部品に足した)

- 分離の行の「上限と出どころ」の枠に「許したモデル」を足した (`AiBackends/LimitFields.tsx` の `AllowedModelsField`)。表 (`AI_SERVICE_TRAITS`) の `separator` の行に `allowed_models` が出ているので、`hasField` で出る。ほかの行には出ない。
- 入力は 1 行の id (カンマ・空白・読点で区切る。同じ id は 1 つに)。空にすると項目ごと消える (= エンジンの先頭のモデルだけ)。打っている途中のカンマが戻らないよう、入力中の文字は欄の中で持ち、行が外から変わったときだけ追う。区切りは `modelIds.ts` (部品でないファイル)。
- 読み上げの行 (`kokoro`) の項目は、ベンチマークの切り替えだけ (声は一覧から使い手が選ぶ)。クレジットは W2 が入れた `SpeechCredits` が `GET /ai/speech/engine` から出す。
- 試験: `BackendRowCard.test.tsx` に、分離の行に出ること・値・ほかの行に出ないこと・id の分け方。日本語・英語の文言。

## 判断

- **子を殺せる形にしたのは、約束の「取り消すとエンジンは GPU の仕事をその場で止める」を守るため。** python-audio-separator には取り消す手立てが無い。同じプロセスのスレッドで動かすと、取り消しても GPU は最後まで使われ、同じグループの他の仕事が待たされる。
- **進み具合は `null`。** ライブラリは進みを返さない (tqdm に書くだけ)。約束は「分からなければ `null`」。画面は段 (`stage`) の文字を出す。
- **モデルは 1 つだけ取る。** 既定の UVR-MDX-NET の 2 stem。htdemucs などを足すときは、`models.json` の組を足し、`separator_worker.MODELS` に行を足し、時間を測る (U0 の続き)。
- **`allowed_models` の既定は「先頭だけ」。** 管理者が何も言わないときに、重いモデルが選べるようになるのを避ける。

## 検証

- `apps/ai-worker` の unittest (CI と同じ venv): 126 件が通った (新規 `test_separator_api.py` 11 件 — ジョブの流れ・取った stem だけ残る・失敗の理由・DELETE で子が死ぬ・下ろしの断り・約束の断りのコード・上限・15 分で消える、`test_fetch_models.py`)。子は偽のエンジンを載せた本物のプロセス (パイプと殺す動きは本物)。
- バックエンド: `allowed_models` の整形と選び方、ベンチマークの 4 種 (模擬のエンジンに、各約束の要求が 1 回ずつ届き、`load`・`unload` が各 1 回、ジョブが残らない)・失敗しても下ろす・行の切り替え。`cargo clippy --workspace --all-targets -- -D warnings` が 0 件。
- **手元で、実物で通した。** ハッシュ付きの CPU の一覧 (`locks/cpu.txt`) を、空の venv に `pip install --require-hashes --no-deps --no-build-isolation --ignore-requires-python` で入れ (sdist 4 つが Cython と setuptools で組めた)、`fetch_models.py` で取ったモデルで、`SeparatorRuntime` が本物の子を起こして 30 秒の WAV を分け、`vocals`・`instrumental` の 2 本 (各 5,159,778 バイト) を得た (40.1 秒、CPU)。同じ venv で Kokoro が 1 文を合成できた。

## 実機で確かめていないこと

- dev のセットアップ: `rag-separator` のユニット・約 70MB の取得・GPU での分離 (onnxruntime-gpu が `CUDAExecutionProvider` で動くこと、Pascal の cu126)。([device-verification-pending-2026-10-13.md](../research/done/device-verification-pending-2026-10-13.md))
- バックエンドから実物のサービスへの通し (`AiService::separate` → 子の分離 → `fetch_job_output`)。バックエンドの試験は約束で話す模擬のエンジンで、サービスの試験は偽の子で、つないだものは実機で。
- 取り消しの GPU の側: 子を殺すと VRAM が戻ること。
