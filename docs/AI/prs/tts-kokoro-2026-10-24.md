# 読み上げ (`tts`) の最初のエンジン Kokoro と、中継の API (段 F1 のバックエンド) (2026-10-24)

方針: chat-features-2026-10-22.md の F・S (段 F1)。約束は [docs/ai-service-protocols.md](https://github.com/sskrc/ai-router/blob/main/docs/ai-service-protocols.md)。
枠は [heavy-ai-service-frame-2026-10-23.md](heavy-ai-service-frame-2026-10-23.md)。

F1 のうち、設定画面のクレジットの欄 (W2 の後) は入れていない。段は ✅ にしていない。
ベンチマークは [separation-separator-2026-10-24.md](separation-separator-2026-10-24.md) の `benchmarks/heavy.rs` (4 つの系統をまとめて) で入れた。

## 入ったもの

| 何を変えたか | どこ |
| --- | --- |
| 行 `kokoro` (系統 `tts`、runtime `ai-worker`、unit `rag-kokoro`、`INSTALL_AI_KOKORO`、ポート 8605) | `deploy/ai-services.json`、`setup/host/10-settings.sh`、`rag-deploy.toml.example`、`docs/settings-reference.toml`、`docs/setup.md` |
| ai-worker の `kokoro` のモード: 約束の `GET /api/ai/voices`・`GET /api/ai/about` (クレジット)・`POST /api/ai/speech` (1〜1,000 字・速さ 0.5〜2・16 bit モノラルの WAV)。断りは約束の `{error: {code, message}}` | `apps/ai-worker/tts_worker.py`・`heavy_protocol.py` (新)、`main.py` |
| モデルの取得: 重み (`kokoro-v1_0.pth`)・日本語の声 5 つ・UniDic 3.1.0 を、固定した版の URL から取り、大きさと sha256 を確かめる。置き場は `AI_MODEL_DIR` (root のもの、サービスは読むだけで取りに行かない、`HF_HUB_OFFLINE=1`)。zip は中の `unidic/` だけを、外へ出る名前を断って展開する | `apps/ai-worker/models.json`・`fetch_models.py` (新)、`setup/container/{20,40,60}-*.sh` |
| 依存: `kokoro`・`misaki`・`fugashi`・`jaconv`・`mojimoji`・`unidic`・`pyopenjtalk-plus`。mojimoji の sdist は C++ の拡張で、ブートストラップの一覧に Cython を足して組む | `apps/ai-worker/pyproject.toml`・`uv.lock`・`locks/*.txt`・`requirements-bootstrap.txt` |
| 中継: 文を 5,000 字まで受け、エンジンの受ける 1,000 字以下に文の切れ目で切って順に読ませ、1 つの WAV にして返す。利用者ごとに同時 1 本 (2 本目は 429)。対話の優先度 (`InteractiveLease`、保持者 `speech-<uid>`) で同じグループの裏の仕事を止め、同じグループの他のサービスを下ろす。音は保存せず、`Cache-Control: no-store`。文はログに出さない。エンジンの場所と失敗の文は利用者に返さない | `src/services/speech/` (`mod.rs`・`split.rs`・`wav.rs`)、`src/api/speech.rs` |
| API: `POST /api/fs/ai/speech` `{text, voice, speed}` → `audio/wav`、`GET /api/fs/ai/speech/engine` → `{available, about (エンジン・版・ライセンス・クレジット), voices}` (30 秒覚える)。型は ts-rs で `api.generated.ts` に | `src/api/mod.rs`、`response_types.rs` (`routes.ts` の行は、呼ぶ画面を入れる F2 で足す。呼び手の無い行は契約の試験が断る) |
| 設定画面のサービスの選択肢に Kokoro TTS (ja/en) | `UnifiedConfigForm.tsx`、`locales/*/translation.json` |

## 判断

- **日本語の読みは misaki の cutlet と UniDic。** misaki の `ja` の extra は `pyopenjtalk` (sdist。Open JTalk を組み、辞書を実行時に取る) を要求する。misaki は import するだけなので、同じモジュール名の `pyopenjtalk-plus` (wheel、辞書入り) を入れた。extra は使わず、その中身の名前を `pyproject.toml` に並べた。
- **UniDic は上流 (cotonoha-dic の S3) の zip を sha256 で固定して取る。** `unidic` パッケージの `download` は実行時に URL の中身を信じて展開するので使わない。`unidic.DICDIR` を取った場所に向ける。
- **日本語の声だけにした。** 英語の読みは espeak-ng を使う。`espeakng-loader` 0.2.4 の espeak-ng は、起動 (`EspeakBackend` を作るとき) に `Error processing file .../espeak-ng-data/phontab` と出してプロセスごと終わる (終了コード 1)。データのパスを `espeak-ng-data` にしても、その親にしても、環境変数でも変わらず、手元の 2 つの venv で同じだった。例外ではなく、サービスごと落ちるので、英語の声は出さない (取らない・一覧に出ない・`lang` が `ja` でない要求は 422)。英語が要るときは、espeak-ng の側を直してから足す。声の一覧は `models.json` の取る声から作る (取っていない声は選べない)。
- **依存を `pip --ignore-requires-python` で入れる。** kokoro と misaki は `Requires-Python: <3.13` と名乗るが、3.14 で動く (1 文の合成を確かめた)。uv の lock は上限を見ないので通り、pip は断る。入るのは一覧に名前とハッシュのあるものだけなので、落とす検査はこの上限だけ。
- **エンジンの断りは約束のコードで返す。** 中継は `422 unsupported` と `413 too_large` を区別でき、それ以外はまとめて「失敗」にする。
- **利用者の 2 本目は待たせず 429 にする。** 画面は文を順に頼むので、同時に 2 本来るのは 2 つ目の画面か、取り消した前の要求の残りだけ。

## 検証

- `apps/ai-worker` の unittest (CI と同じ、requirements-test の venv): 通った (新規 `test_tts_api.py` 9 件・`test_fetch_models.py` 8 件)。ハッシュ付きの CPU の一覧を空の venv に入れて (`--require-hashes --no-deps --no-build-isolation --ignore-requires-python`)、そこで合成した。
- `cargo test -p rag-core --lib`・`-p fs --lib` の新しい試験: 文の切り方 (文末・読点・長さ・欠けないこと)・WAV の結合 (形式の違い・PCM でないもの・切れたヘッダー)・長い文が 1 つの音になること・受けない要求がエンジンに届かないこと・利用者ごとに 1 本・行が無い/エンジンが無いときの 503・エンジンの失敗が利用者に漏れないこと。
- **手元で、実物の Kokoro で 1 文を合成した** (dev の venv は使わず、scratchpad の venv に CPU で)。重み・声・UniDic を `fetch_models.py` で sha256 を確かめて取り (UniDic は別に取った zip を展開)、「こんにちは。今日は良い天気ですね。」を `jf_alpha` で読ませて、24 kHz・モノラル・2.92 秒の WAV を得た。CPU で初回 (モデルの読み込みを含む) 23.5 秒、ハッシュ付きの一覧の venv で 12.9 秒。読みは `koɲɲiʨiβa kʲoː βa joi teŋkʲi desɨ ne` で、英単語を含む文は未知語を `AI` のままにする (misaki の既知の挙動)。
- mojimoji・unidic・docopt の sdist が、ブートストラップの一覧の Cython と setuptools で `--no-build-isolation` のまま組めることを手元で確かめた。
- `scripts/hashed-locks.py check` の形 (`lock` で書き出し直したもの。既にある版は動いていない)。

## 実機で確かめていないこと

- dev のセットアップを流していない: `rag-kokoro` のユニット・env の `AI_MODEL_DIR`・約 1.1GB の取得・GPU での合成 (CUDA の torch で `cuda` に載ること、`pick_cuda_device`)。
- `/api/ai/speech` の本物のエンジンへの HTTP は、ai-worker の試験の TestClient (エンジンは偽) と、バックエンドの試験 (エンジンは約束で話す偽) でだけ確かめた。2 つをつないだ実機の通しは次のデプロイのあと ([device-verification-pending-2026-10-13.md](../research/done/device-verification-pending-2026-10-13.md))。
- misaki #106 (「キョ」などの音素が落ちる) が直ったか: 手元の 1 文 (「キョウ」を含む) では `kʲoɯ` と読めた。ほかの文は見ていない。
