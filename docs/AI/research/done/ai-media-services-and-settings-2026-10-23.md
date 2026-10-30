# 重い AI サービス (TTS・音源分離・画像/音楽生成)・AI の設定画面・ベンチマーク・.ani の現状 (2026-10-23)

方針は [chat-features-2026-10-22.md](../../plan/done/chat-features-2026-10-22.md)。10-23 の追加の要望 (Kokoro TTS・UVR-MDX-NET・Flux2・YuE2・AI の設定の整理・ベンチマークの明確化・.ani) の前に、コードと外の情報を確かめた事実だけを置く。
10-22 に確かめた各項目の現状は [chat-features-current-state-2026-10-22.md](chat-features-current-state-2026-10-22.md) にある。

パスは `apps/` からの相対。行番号は 2026-10-23 (b2d6d2e4) の時点のもの。

## 1. AI サービスの一覧・系統・GPU グループ

- `deploy/ai-services.json` は `services[]` の配列だけ。行は `name`・`family` (`llm`・`ai-worker`・`whisper`)・`unit`・`install`・`port`・`model`。ノードの役割とグループは持たない。
- `backend-rs/core/src/ai_services.rs:21-28` の `Family` は `Llm`・`AiWorker`・`Whisper`。
  - 同じファイルの試験 (`:97-98`) が「`Llm` 以外の系統は `install` を必ず持つ」と決めている。どこにも入れない (リモートだけの) 行は、今はこの試験に落ちる。
  - 系統で分けているのは、ほかに `core/src/setup_script.rs:1010-1031` (上流のホスト)、`setup/lib/ai-services.sh:36,71-75` (ユニットとゲートウェイの振り分け)、`ai-worker/main.py:38` (ai-worker の系統のポート)、`core/src/config.rs:439` (`default_ai_endpoints` は `install` のある行だけ)、`core/src/settings.rs:1078` (フロントの型 `AI_ENDPOINT_SERVICES`)。
- Whisper は Rust のバイナリ (`core/src/whisper_service/mod.rs`)。ルートは `/api/ai/status`・`load`・`unload`・`transcribe` で、`X-Internal-Token` を確かめる (`:47-64`)。ユニットは `setup/container/95-units.sh:220-246`、env は `40-env-files.sh:105-114`。ai-worker の系統のユニットは一覧からループで作る (`95-units.sh:190-218`)。
- 呼び出しは直接の HTTP (`core/src/ai_service_client.rs:174` `transcribe`)。`/api/ai/` のパスはこのファイルと whisper_service の外に書けない (試験 `:222-239`)。
- 死活は `src/services/liveness.rs:214-258`。LLM 以外は `GET /api/ai/status` の `busy` を読む (`:279-298`)。
- **タスクキューは GPU を持たない。** `src/stores/task_queue_store.rs:4-5`。キューは claim・lease・心拍・子タスクだけ。
- **GPU グループはエンドポイントの行の `group` の文字列** (`core/src/config.rs:3-5`、既定 `gpu1`、OpenAI 互換と Anthropic は `cloud`)。アービタは名前ごとに要るときに作る (`core/src/arbiter/gpu.rs:233`)。`local_group` はループバックの URL の行のグループ (`arbiter/mod.rs:74-83`)。`gpu.json` は機器の一覧で、グループとは関係しない。
- アービタは 1 グループに排他の保持を 1 つだけ出す。待つ順は `LeaseClass` の `Interactive` > `UserJob` > `Batch`、同じクラスは到着順 (`gpu.rs:25-32,75-86`)。
- `InteractiveLease::for_turn` (`gpu.rs:452`): 生きている間、そのグループの新しい排他の保持を出さない。インデックスのバッチは次の項目の境目で、グループの全エンドポイントを下ろして (`gpu_group.rs:25-46`) 終わりを待つ。**止まるのは同じグループのバッチだけ**で、他のグループ・`UserJob`・ffmpeg は止まらない。保持者の名前は `ai-chat-` で始まる固定。
- `InteractiveLease::for_tool` (`gpu.rs:460`): バッチの譲りを待つか、`Interactive` の排他を取る。チャットの Whisper (`src/ai_chat/media.rs:695-726`) がこの形。
- リモートの AI ノード: `RAG_NODE_ROLE=ai` (`setup/host/20-config.sh:230-238`)。秘密は `FS_AI_INTERNAL_API_TOKEN` だけ。Caddy が 1 ポートの `/<service>/*` を振り分ける (`setup/container/80-caddy.sh:12-54`)。メインの表に `http://ノード:port/<service>` の行を別のグループ名で足す (`setup/host/70-summary.sh:12-40`)。「このノードは X を動かさない」は `INSTALL_*=false`。
- `GroupTurn::is_local` (`src/workers/stage_batch.rs:75`) は、HostedApi の行だけ譲りを省く。私用のアドレスのノード (OtherNode) は、譲りと下ろしの対象になる。

## 2. 利用者のジョブ (`services::user_jobs`)

- `src/services/user_jobs/mod.rs`。`JobKind` は `Conversion`・`Upscale` (`:45`)。API とチャットは同じ `start_job` を呼ぶ。
- 利用者ごとに 8 件まで受け、同時に走るのは 2 件 (`:38-40`)。全体で 64 件。順番待ちはこの数と、GPU を使う種類ではアービタの待ち。
- 出力は 1 つのファイル (`:192-196`)。`$RAG_DATA_DIR/tmp/user-jobs/<id>/` に作り、終わったら `FileOps::create_unique` で空いている名前に取り込む (`:445`)。取り込まないときはダウンロードとして 24 時間残す。
- アップスケールは `LeaseClass::UserJob` で `local_group` を保持する (`upscale.rs:253-272`)。変換は NVENC の共有を数えるだけ (`conversion.rs:88-94`)。
- 音源分離・TTS・Kokoro・Demucs・UVR のコードは無い。onnxruntime は ai-worker の顔 (`ai-worker/face_worker.py:77`) だけで使っている。

## 3. AI の設定画面

- 専用の画面は無い。全部 `frontend-web/src/components/Config/UnifiedConfigForm.tsx` (1,220 行) の「AI 設定」の節 (582-1138 行) にある。管理者の設定 (`Settings/Settings.tsx:593`) と初回のセットアップ (`SetupWizard.tsx:138`) が同じものを使う。
- 節の中: 「RAG AI 処理」の親の切り替え (590)、メディア処理 (616-639)、AI チャット、**RAG インデックス設定** (OCR のデバイス・最大画素・フレーム間隔・バッチ)、写真のカード (1011-)。**エンドポイントの表 (768-1005) は「RAG インデックス設定」の中にある。**
- 行の項目は 4 段:
  1. 全サービス: service (7 種)・URL・group (自由入力)・削除 (787-839)
  2. LLM の行だけ: model・label (842-867)
  3. LLM の行だけ: caption・chat_default・confirm_reads・images・temperature・context_length (870-960)
  4. openai と anthropic だけ: api_key (962-982)
- 同じ値の置き場が複数ある:
  - 既定の表が `default_ai_endpoints()` (`core/src/config.rs:439`) と `setup/host/20-config.sh:10` `installed_ai_endpoints_json` の 2 か所にある (一致は試験で見ている)。
  - `rag-deploy.toml.example:56-69` の `AI_ENDPOINTS` と鍵の env、設定の DB (`core/src/settings.rs:579`)。優先は「セットアップの既定 < DB < 明示した env」(`src/main.rs:55-62`)。env が上書きしていても、画面には出ない。
  - `INSTALL_*` と表の行の有無で、切り替えが実際に効くかが決まる (`settings.rs:645-653` `in_effect`)。画面は保存した値をそのまま出す。
- 分かりにくいところ:
  - 「ホスト型の API か」をフロントは service で (`types/config.ts:24` `isHostedLlmService`)、バックエンドは URL で (`RowReach::HostedApi`、`config.rs:362-395`) 決めていて、答えが食い違う。
  - 文言が実態と合わない。「API キー (openai 行のみ)」(`locales/*/translation.json:2545`) は anthropic の行にも出る。説明 (2569) は anthropic に触れず、group の意味・課金の注意・URL の規約が 1 段落に混ざる。indexingGroupDescription (2535) の「アイドル猶予」に入力欄が無い。
  - context_length の意味は Ollama・ホスト型・llama-server で違う (2567)。images は Ollama と llama-server ではサーバーの答えが勝ち、手で決めてもほぼ効かない (`core/src/llm.rs:465-468`)。anthropic の temperature の 0〜1 の制約は画面に無い。
  - OCR のデバイスだけ表の外の項目 (2616)。
  - service を変えると、`gpu1` のときだけ `cloud` に書き換え、鍵とモデルの項目を消す (801-808)。画面には出ない。
- インラインの `style={{` は、`UnifiedConfigForm.tsx` 1 (96、`ToggleRow` の `paddingLeft: indent`)、`Settings/Settings.tsx` 2 (101・721、深さの字下げ)、`Dashboard/BenchmarkCard.tsx` 5 (215・225・230・242・301)。

## 4. ベンチマーク

- `LlmClient::measure` (`core/src/llm.rs:657-711`) は "Hi" を 1 回生成させる (時間切れ 120 秒、`src/benchmarks/mod.rs:815`)。
  - Ollama: `eval_count / eval_duration` (`think: false`)。
  - OpenAI 互換: `timings.predicted_per_second`。llama-server だけが返す。
  - Anthropic: 呼ぶが `tokens_per_second: None` (`:708`)。
- 動くのは、起動時 (`src/app/workers.rs:128-130`) と設定の保存のたび (`src/api/config.rs:159`)。Auto では、署名が同じで 7 日以内の結果があれば使い回す (`benchmarks/mod.rs:1446-1546`)。env `RAG_STARTUP_BENCHMARKS` (always/off/auto)。画面のボタンも API も無い。
- 結果は system param `startup_benchmarks_snapshot`。`/ai/status` (`src/ai_chat/status_payload.rs:267`) から `Dashboard/BenchmarkCard.tsx` に出る。
- **Anthropic の行が測られないのは、service でなく URL の判定による。** `resolve_llm_configs` が `row.reach() != RowReach::HostedApi` で絞る (`benchmarks/mod.rs:244-250`、理由は課金と回線の測定になること、コメント 88-90)。
  - `api.openai.com` や Gemini を指す openai の行も同じく外れる。
  - 私用のアドレスの anthropic 互換の行は測られるが、Anthropic の `measure` は速さを返さない。
  - 測れる行が 1 つも無いときだけ、"rows on a hosted API are monitored but not benchmarked" が出る (273-279)。設定画面は何も言わない。
- 系統で違う振る舞いで、画面が説明しないもの: 自動の pull は Ollama だけ (`llm.rs:430-434`)。能力の読み先 (Ollama `/api/show`・llama-server `/props`・Anthropic `/v1/models/{m}`)。死活 (Ollama `/api/version`、他は鍵付きの `GET /models`、401 も「つながる」)。下ろす (unload) のは Ollama だけ。HostedApi の行はキャプションで警告のログ (`rag_index_worker/captions.rs:340`)・チャットとの譲りをしない (`stage_batch.rs:77`)・サブエージェントの委譲を制限 (`ai_chat/subagent.rs:50`)。

## 5. .ani とカーソル

- `.cur` は `core/src/media_types.rs:232` (`photo().convert().magick()`、サムネイルは ImageMagick)、`.ico` は `:282` (`browser()`、サムネイルは image クレート)。フロントは `utils/fileExtensions.ts:79-80`・`SERVER_THUMBNAIL_EXTENSIONS` (`:292,295`)。専用のビューアは無く、写真のページでサーバーのサムネイルを出す (`previewMediaSources.ts:52`)。
- `.ani` はリポジトリのどこにも無い。
- 近い土台は `Viewers/Image/ImageStage.tsx` (自前でデコードした canvas にパン・ズーム・`pixelArt`)。DDS・TGA・XPM などがこれを使う。フレームを送る機能は無い。
- 新しい形式の配線は 10 か所 ([architecture-review-remaining-2026-10-26.md](../open/architecture-review-remaining-2026-10-26.md) の AR-82)。バックエンドで扱うなら `media_types.rs` の `FORMATS` (アルファベット順、試験 `:762`)。

形式 (RIFF `ACON`):

- `anih` (36 バイト: cbSize・nFrames・nSteps・cx・cy・bitCount・planes・jifRate・flags)、`rate` (DWORD × nSteps、1/60 秒)、`seq ` (DWORD × nSteps、フレームの番号)、`LIST` `fram` の中の `icon` × nFrames (中身は ICO/CUR、PNG を含みうる)。奇数長のチャンクは詰め物で偶数にする。
- CVE-2007-0038 (MS07-017) は、2 つ目の `anih` の長さを見ずに固定長のスタックに読んでいた。その前の MS05-002 は、フレーム数や rate が 0 での停止。
- 出典: https://en.wikipedia.org/wiki/ANI_(file_format) ・ https://www.daubnet.com/en/file-format-ani ・ https://cyberdetails.org/cve/CVE-2007-0038

## 6. 音声のプロジェクトファイル

- `.ccs` は `fileExtensions.ts:110-113` の `vocaloid` で、`Registry.tsx:599-602` → `VocaloidPreview.tsx:351` → `services/UtaformatixService.ts:182` `parseCcs`。
- 中身で見分ける仕組みは 2 つある。バックエンドは `media_types.rs:442-480` の `SharedExt`・`SHARED` (`.ts` が使う)。フロントは Registry の行の `sniff: { extensions, test(head, filename) }` (`Registry.tsx:48-51,687-716`)。
- AI.VOICE・CeVIO トーク・VOICEVOX・AivisSpeech のコードは無い。

外の情報:

- CeVIO の `.ccs` (プロジェクト) と `.ccst` (トラック) は平文の XML (LibSasara のソース)。トークは `<Unit Category="TextVocal" CastId=… Language="Japanese" Text="…">`。調声は `Metadata` 属性の base64 で、中身は解析されていない (音声ではない)。オーディオのトラックは `<Unit Category="OuterAudio" FilePath="…">` で**外のファイルを参照する**。音声を埋め込んだ例は見つからない。https://github.com/InuInu2022/LibSasara
- **`.aisp` は A.I.VOICE でなく AivisSpeech の形式** (文・話者・アクセント)。https://github.com/Aivis-Project/AivisSpeech/blob/master/public/howtouse.md
- VOICEVOX の `.vvproj` は JSON。

A.I.VOICE の実物 (10-23 にユーザーがリポジトリの直下の `sample/` に置いた。`.gitignore:46` で git の外):

- **A.I.VOICE の `.aieproj`** (`sample/sample.aieproj`、3.5 KB): BOM 付き UTF-8 の XML。根は `<ProjectSettings>` (xsd・xsi の名前空間)。
  - 文は `<Text>こんにちは</Text>` の 1 つ。`<Kana/>`・`<Sentences/>` はこのサンプルでは空。話者の名前は入っていない。
  - ほかは設定: `VoicePreset`・`LangDic` (辞書のパス)・`SaveWave` (書き出しの形式)・`MasterControl` (音量・速さ・高さ・間)。
  - パスは `<PartialPath>A.I.VOICE Editor\VoicePresets\user.vpc</PartialPath>` のように、Windows の特別なフォルダ (`SpecialFolder`) からの相対で入る。
  - 音声のデータは入っていない。
- **A.I.VOICE 2 の `.aieprojx`** (`sample/Sample.aieprojx`、1.3 KB): JSON。`{"version": "3.0", "textblocks": [...]}`。
  - ブロックは `character` (例 `唯世かのん(NV)`)・`text`・`imkana`・`tuning`。
  - `imkana` は JSON の文字列で、`{"header": {"contentType": "imkana", "version": [1,0,0], "encryption": "basic"}, "body": "<base64>"}`。**暗号化された読み (仮名) で、音声ではない。**
  - `tuning` は `slider` (volume・speed・pitch・emph・styles) と `diffDetail` (文 → アクセント句 → モーラごとの値)。
  - 音声のデータは入っていない。
- どちらの拡張子も、今のリポジトリのどこにも出てこない (競合なし)。

## 6.5 チャットのモデルの選択欄

- `frontend-web/src/components/AIChat/ChatModelMenu.tsx:135-140`: 選択肢の表示名の下に、`[provider, model, group].join(' · ')` を薄い文字 (`chat-model-option-meta`) で出している。
- 同じファイルの `:16-20` `describe`: チップの `title` に `provider · model · url · (つながらない)`。`url` は管理者だけに届く (`ChatModelRow.url`、`ai_chat/provider.rs:245-248`、SR-51)。
- 表示名が空の行の既定は `format!("{model} @ {}", endpoint.group)` (`core/src/config.rs:296`)。例 `gemma4:e4b @ gpu1` (試験 `:664`)。

## 7. 外のエンジン (2026-10-23 に Web で確かめた)

### Kokoro TTS

- hexgrad/Kokoro-82M。重み・コード (kokoro)・G2P (misaki) は Apache-2.0。学習データの一部 (Koniwa の CC BY 3.0 など) について、モデルカードに帰属の節がある。声ごとの表記を利用者に求める記述は見つからない。
- 日本語の声は 5 つ: jf_alpha (C+)・jf_gongitsune (C)・jf_tebukuro (C)・jf_nezumi (C-)・jm_kumo (C-)。日本語の学習データは数時間しかない。
- 日本語は `misaki[ja]` (fugashi・jaconv・mojimoji・unidic・pyopenjtalk)。フルの UniDic は別にダウンロードし、約 1GB。espeak-ng は英語の側だけ。
- 既知の問題: misaki #106 (「キョ」などの音素が落ちる。9-11 に閉じたが、直ったかは未確認)。
- 速さ: GPU で実時間の 35〜100 倍、最初の音まで約 300 ms。CPU でも数秒。
- OpenAI 互換のサーバー Kokoro-FastAPI (Apache-2.0) が `POST /v1/audio/speech` を持つ。ONNX 版 kokoro-onnx (MIT) は約 300MB。
- https://huggingface.co/hexgrad/Kokoro-82M ・ https://github.com/hexgrad/misaki ・ https://github.com/remsky/Kokoro-FastAPI

### UVR-MDX-NET と楽器の分離

- UVR-MDX-NET の ONNX のモデル (Inst_HQ_3/4・Kim_Vocal_2・Voc_FT など) は TRvlvr/model_repo で配られる。UVR の本体は MIT。**model_repo に LICENSE は無く、重みの再配布の可否は明記されていない** (Kim_Vocal_2 は作者が別)。
- 動かすのは python-audio-separator (MIT)。MDX (.onnx)・VR・Demucs・MDXC/Roformer を扱い、`[gpu]` で onnxruntime-gpu。長い曲は `--chunk_duration` で分ける。
- 楽器の分離: Demucs (MIT) の htdemucs は 4 stem、htdemucs_6s は 6 stem (試験的)、htdemucs_ft は約 4 倍遅い。質は Roformer > MDX23C > Demucs。重さは概ね MDX-Net < htdemucs < htdemucs_ft・MDX23C < Roformer (同じ機材での比較は見つからない)。
- Wakapippi Vocal Remover は Chrome/Firefox の拡張。再生中の音をブラウザの中で UVR-MDX-NET で分ける (TensorFlow.js + WebGPU、約 71MiB)。ソースは確認できない。
- https://github.com/nomadkaraoke/python-audio-separator ・ https://github.com/TRvlvr/model_repo ・ https://github.com/facebookresearch/demucs ・ https://extscope.org/extension/mfdkjbkokfdnegolbddbacaafcekijgf

### 画像生成 (FLUX.2)

- [klein] 4B は Apache-2.0 (VRAM 8〜13GB)。[klein] 9B と [dev] (32B) は非商用のライセンス。[dev] は FP8 で約 32GB、4bit で約 19GB。[pro]・[flex]・[max] は API だけ。
- 動かし方は diffusers (`Flux2Pipeline`・`Flux2KleinPipeline`)・ComfyUI・BFL の API (非同期)。BFL の OpenAI 互換の画像のエンドポイントは見つからない。
- https://github.com/black-forest-labs/flux2 ・ https://docs.bfl.ai/

### 音楽生成 (YuE2 ほか)

- YuE2 は 2026-09-10 に公開 (YuE の本線)。YuE2-3B。日本語の歌に対応。コードは Apache-2.0、重みは CC BY-NC 4.0 に作者の追加の許諾 (個人の収益化は可、企業の商用は別の契約)。VRAM は推奨 24GB (4090 の実測のピークは 11〜14GiB)。4090 で 3.6 分の曲に約 71 秒。公式は Python の API と ComfyUI のノードだけで、HTTP のサーバーは無い。
- ACE-Step 1.5 (MIT) は REST のサーバー (`acestep-api`) を持つ。Stable Audio Open (年商の条件付きで商用可)、MusicGen (重みは CC BY-NC)。
- https://github.com/multimodal-art-projection/YuE ・ https://github.com/ACE-Step/ACE-Step-1.5

## 確かめていないこと

- UVR の重みの再配布の可否。
- CeVIO のトークとソングを見分ける印 (実物で測る)。
- ImageMagick が `.ani` を読めるか。
- misaki #106 が直ったか (dev で Kokoro の日本語を聞いて確かめる)。
