# チャット / キャプションのプロバイダに OpenAI 互換 API を足した (2026-09-20)

調査: [research/done/openai-compatible-chat-provider-2026-09-19.md](../research/done/openai-compatible-chat-provider-2026-09-19.md)、
方針: [plan/done/openai-compatible-chat-provider-2026-09-19.md](../plan/done/openai-compatible-chat-provider-2026-09-19.md)。

Ollama に無いアーキテクチャ (Ternary Bonsai 2 など llama.cpp 系) と、ChatGPT / Gemini / Claude のクラウドモデルを、
**インストールに含めず外部 API へ切り替える**形で使えるようにした。足したのは `openai` という 1 種のサービス行で、
llama-server / OpenAI / Gemini 互換層 / Anthropic 互換層を同じアダプタで賄う。既定は `ollama` のまま。

## 何を変えたか

| 段 | 場所 | 内容 |
| --- | --- | --- |
| 1 | `common/config.rs` | `LlmProvider { Ollama, OpenAi }`、`chat_endpoint(spec, provider)`、`AiEndpoint.api_key` (openai 行のみ。空グループは `cloud` に既定)、`OPENAI_CHAT_MODEL` / `OPENAI_VISION_MODEL` / `OPENAI_TEMPERATURE` / `OPENAI_API_KEY` を設定チェーン 9 ファイル + `settings_table` + `settings-reference.toml` + `rag-deploy.toml.example` に |
| 2 | `common/openai_compat.rs` (新規) | ワイヤ層 1 か所: SSE 逐次解析 (`index` で束ねるツール引数の断片、`reasoning_content`、`[DONE]` 無しの切断、ストリーム中 `error`)、Ollama 形 → OpenAI 形のメッセージ変換 (user / tool の `images` → `image_url` part、tool 結果の画像は直後の user メッセージ、ツール引数オブジェクト → JSON 文字列)、エラー文 (401 / 404 / 429 の助言)、`/models` `/props` `/health` プローブ、`caption_image`。内部トークンを持たない専用クライアント。fixture 11 件 |
| 3 | `ai_chat/provider.rs` `ai_chat/openai.rs` (新規)、`runtime.rs` `attachments.rs` `fs_helpers.rs` `status_payload.rs`、`api/service_health.rs` `api/tasks.rs` | `ChatBackend` を設定から解決し `chat_once` / `analyze_image` / `resolve_image_model` / `chat_model_supports_images` を振る。状態ポーラーはクラウドでは `/health` 1 回で即 `inference` (クラウド API を 240 回叩かない)。GPU 優先権のグループはチャットの実行先の行から。`/ai/status` に `chat_backend` と `openai`、`models.chat/caption.provider` は実値。`/system/services` は openai 行を `/models` + Bearer で監視 |
| 4 | `rag_index_worker/{config,ollama,mod,video,ingestion}.rs`、`photo_index_worker.rs` | `RemoteFlags` に `caption_provider` / openai 行 / `OPENAI_*`。`select_caption_model` / `analyze_image` が振る (OpenAI 側はチャットと同じ `caption_image`)。`tasks:ollama` キューは名前を変えず、選ぶ行だけ `caption_provider.service()`。openai 行には keep_alive / ai-worker unload を送らず、クラウド宛は開始時 WARN、GPU 無しなので chat 優先の一時停止も no-op |
| 5 | `startup_benchmarks.rs`、`Dashboard.tsx` `BenchmarkCard.tsx` `benchmarkPerformance.ts` `UnifiedConfigForm.tsx` `types/config.ts`、`locales/{ja,en}` | ベンチは provider が openai なら非ストリーム 1 往復 (`timings` か `usage ÷ 実時間`)。Dashboard の旧 Ollama カードは `chat_backend`。設定画面にプロバイダ select ×2、OpenAI 互換のモデル・temperature、openai 行だけの API キー欄 (password)。`parseAiEndpoints` は `api_key` を往復で保つ |
| 6 | `docs/ai-features.md` `docs/setup.md` `docs/architecture.md` `docs/AI_Chat.md`、`remaining.md` W-25 | 使い方と llama-server の起動例、既存挙動の注意 |

## 判断の理由

**なぜ Ollama ネイティブ経路を残したか。** Ollama も `/v1/chat/completions` を出しているが、そこには `num_ctx` /
`keep_alive` / `show` / `pull` / `ps` が無い。自動 pull・コンテキスト長の自動決定・アンロード制御・ロード状態表示を
全部失うので、Ollama は今までどおり、OpenAI 互換は別経路にした。

**なぜワイヤ層を `common/` に 1 つ置いたか。** Ollama クライアントはチャット側とインデックス側に複製されていて
既にずれていた。OpenAI 形式の知識 (SSE の断片結合、メッセージ変換) を 2 か所に書くと同じことになる。

**なぜ鍵をエンドポイント行に持たせたか。** `ai_endpoints` は管理者専用 (`PublicShellConfigResponse` に入らない) で
`oidc_client_secret` と同じ露出クラス。行ごとに鍵を持てば llama-server (鍵無し) とクラウド (鍵あり) を同時に登録できる。
env だけの構成には `OPENAI_API_KEY` のフォールバック。**内部トークンは openai 行へ絶対に送らず、鍵は openai 行以外へ絶対に送らない**
(共有クライアントの `X-Internal-Token` 既定ヘッダは `FS_INTERNAL_API_TOKEN` に落ちることがあり、外へ出すと万能鍵の漏出になる)。

**なぜ openai 行の既定グループが `cloud` か。** クラウド API はローカル GPU を使わない。`gpu1` に入れるとチャットのたびに
ローカルのバッチが止まって unload される。GPU に載せた llama-server は運用者が明示的に `gpu1` に入れる。

**なぜチャットとキャプションを別スイッチのままにしたか。** 索引は全画像・全動画フレームをバッチで流す。クラウドに向けると
全部が外へ出て課金される。チャットだけクラウドにしてキャプションはローカルのまま、が典型なので、切替を別にし、クラウド宛の
バッチには WARN を出す。

**なぜ Anthropic ネイティブ (Messages API) を後回しにしたか。** 互換層は公式に「比較・テスト用」で思考テキストも返らないが、
まず互換層で動くことを見てから。native アダプタは思考表示とプロンプトキャッシュが欲しくなった時点で足す。

## 検証

dev (`rag-system-dev`、RTX 2060) で、native-stack 同梱の `llama-server` (b10087 cuda) を 2 本立てて確認した。

| 確認 | 構成 | 結果 |
| --- | --- | --- |
| ツール呼び出し | `ggml-org/Qwen3-VL-2B-Instruct-GGUF:Q8_0`、`http://127.0.0.1:8081/v1`、`--jinja` | 「ルート直下を一覧して」→ `list_files` の tool_call がストリーム断片から組み立てられ、結果を踏まえた回答が `token` で流れた。`status` は `inference` 1 回だけ |
| 画像添付 | 同上 (`--mmproj` 自動) | 64×64 の合成 PNG を `image` data URL で添付 → 「赤い背景に青い正方形」 |
| 思考の表示 | `ggml-org/Qwen3-1.7B-GGUF:Q8_0`、`--reasoning-format deepseek` | `thinking` イベント 294 個の後に `token` で「391」(23 × 17) |
| 鍵違いのエラー文 | 行を `https://api.openai.com/v1` + 偽鍵に | `HTTP 401 Unauthorized: Incorrect API key provided … (API key rejected: check the endpoint row's api_key / OPENAI_API_KEY)` がチャットのエラーと `chat_backend.error` の両方に |
| 索引キャプション | `ai_caption_provider = openai`、JPEG 2 枚をアップロード | `audit_logs` の `CAPTION` に `provider=openai; model=qwen3-vl-2b`、`COMPLETE` は `unit_types={"image_caption":1,"metadata":1}`。行が無いときは `no endpoint configured; releasing the batch service="openai"` で retry |
| 単体テスト | `cargo test --lib` | 323 件 (新規: `common::config` 5、`common::openai_compat` 11、`ai_chat::openai` 1) |
| 静的検査 | `scripts/check-settings-registry.sh`、`tsc`、`eslint` | OK / 0 件 / 新規警告 0 |

未実施: クラウド (OpenAI / Gemini / Anthropic) の**実鍵**での往復。互換層ごとの差分はワイヤ層の fixture で押さえた。

## 見つけた既存挙動

バックエンドは起動時に env が「完全」なら env の設定で設定 DB を上書き保存する。dev では再起動で `ai_chat_provider` が
`ollama` に戻り、`ai_endpoints` の openai 行が消えた。この plan では直さず `remaining.md` W-25 に立てた。
運用上は TOML (`AI_ENDPOINTS` / `AI_CHAT_PROVIDER` / `OPENAI_*`) に書けば再起動でも残る。

## 後段 (別 plan)

Anthropic Messages API ネイティブ、クラウド埋め込み (Qdrant コレクションの移行を伴う)、openai 行を複数 (名前付き) で同時利用、
llama-server ルーターモードの load / unload、AI ゲートウェイの `/llama` ルート、`tasks:ollama` → `tasks:caption` の改名。
