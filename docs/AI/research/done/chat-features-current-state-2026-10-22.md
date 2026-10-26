# AI チャットの機能追加の前に確かめた現状 (2026-10-22)

方針は [chat-features-2026-10-22.md](../../plan/done/chat-features-2026-10-22.md)。ここには、コードを読んで確かめた事実だけを置く。
10-23 に足した要望 (TTS・分離・画像/音楽生成・設定画面・ベンチマーク・.ani) の現状は [ai-media-services-and-settings-2026-10-23.md](ai-media-services-and-settings-2026-10-23.md) にある。
思考 (Thinking) の受け取り側と行の形は [chat-thinking-control-2026-10-16.md](../done/chat-thinking-control-2026-10-16.md) にある。そのうち経路の節 (2 節) は、下の T の節のとおり形が変わった。

パスは `apps/` からの相対。行番号は 2026-10-22 (00ff9f06) の時点のもの。

## T. 思考の送り口 (10-16 の調査から変わったところ)

- `backend_for`・`ChatBackend`・`OllamaConfig`・`OpenAiConfig` は無くなった。LLM の呼び出しは `backend-rs/core/src/llm.rs` の `LlmClient::chat` の 1 つで、`Wire::{Ollama, OpenAi, Anthropic}` の 3 系統に分かれる。系統を見分けてよいのは `llm.rs` だけで、番人の試験 `families_are_told_apart_here_only` (`llm.rs:1305`) が見張る。
- チャットは `ai_chat/provider.rs` の `TurnModels` (`:51`) が行と `LlmClient` を持ち、`chat_once` (`:132`) は `client.chat(...)` を呼ぶだけになった。サブエージェントは `TurnModels::on` (`:71`) で子の行の client を作る。
- 能力の写しは既にある。`ModelCatalog` (`llm.rs:268`) が Ollama の `/api/show` (`ShowCache`)、llama-server の `/props`、Anthropic の `GET /v1/models/{model}` を 1 分 (`FACTS_TTL`) 覚える。`LlmClient::facts` (`:430`) が `ModelFacts { images, context_length }` を返す。`chat()` は毎回 `facts()` を呼ぶ (`:509`) ので、送る時点では写しが手元にある。
- 死活の巡回は `services::liveness` (15 秒) として入った。`/ai/status` のモデルの行 `ChatModelRow` (`provider.rs:232`) は `reachable` をその写しから読む。`images` も `thinking` も持たない。
- `LlmClient::measure` (`llm.rs:657`) は、Ollama に `"think": false` を既に送っている (ベンチマーク)。思考の指定を送る場所は、すでに 1 か所ある。
- Anthropic の系統 (`core/src/anthropic_compat.rs`、10-22 に追加):
  - 受け取りは `thinking` ブロックと `thinking_delta` を読む (`:300`・`:435`)。`signature` と `signature_delta` は捨てている。
  - `convert_messages` は Ollama 形の assistant の行から `text` と `tool_use` だけを作る (`:176` 付近)。thinking のブロックは送り返さない。
  - 本体には行の `temperature` を 0〜1 に丸めて必ず付ける (`:70-72`)。`max_tokens` は 16384 の固定 (`DEFAULT_MAX_TOKENS`)。
  - ツールの定義に `eager_input_streaming` は付けていない。
- Anthropic の API の現行の仕様 (claude-api のスキルの 2026-10 の記載。dev では未確認):
  - 今のモデルの思考は `thinking: {type: "adaptive"}` で、深さは `output_config: {effort}`。`budget_tokens` は今のモデルでは 400 になる。
  - 思考を切れるかはモデルで違う。Opus 5.5 は `{type: "disabled"}` が 400 で切れない。Sonnet 5.5 は `{type: "between_tools"}` で切る。Opus 5 は effort が `high` 以下のときだけ `disabled` を受ける。
  - 今のモデルは思考の表示の既定が `display: "omitted"` で、思考の文字列は空で届く。読める要約は `display: "summarized"` を送ったときだけ出る。
  - 今のモデルの多くは `temperature` などの標本化の値を 400 で拒む。
  - 思考のブロックは、送り返すときに変えずに返す。履歴を書き換えると、ブロックは無効になる (preserved thinking)。
  - 1 つのモデルの情報 (`GET /v1/models/{id}`) は `capabilities` を返す。思考の項目の名前は確かめていない。

## A. 会話の行の重さ

- 会話を開くときは `GET /api/fs/ai/chat/sessions/:session_id` (`frontend-web/src/lib/api/routes.ts:153`、`backend-rs/src/api/ai_chat.rs:256` `get_session`)。中は `ai_chat_store.list_messages` (`backend-rs/src/stores/ai_chat_store.rs:604`) で、全メッセージを全列で返す。ページ分けは無い (ページ分けがあるのは会話の一覧だけ)。添付は行ごとに線形に探して結び付ける (`:637`)。
- メッセージ単位の API は無い。近い形は `ai/chat/attachments/:attachment_id`。
- `thinking` は、保存のときに**先頭** 32,000 字で切る (`MAX_THINKING_CHARS`、`ai_chat_store.rs:32`)。全ステップの思考を 1 本につないでから切る (`ai_chat/persistence.rs:768`)。サーバーは 32,000 字を越えた分を持っていない。
- JSON の列は 512K 字を越えると、列ごと捨てる (切らない。`MAX_JSON_CHARS`、`:36`・`:282`)。
- サーバーの `tool_trace` に `thinking` の項目は無い。持つのは `tool_start`・ツールの結果・`assistant_text` だけ (`ai_chat/agent_step.rs:291,325`、`runtime.rs:210,318`)。`thinking` の項目は、ストリームの間にフロントだけが作る (`chatStreamEvents.ts:151`)。
- ツールの結果は 900/700 字の要約に切ってある (`runtime.rs:368-420` `event_result_for_user`)。ただし `present_files`・`run_code`・`ffmpeg_*`・`yt_dlp_download*` とエラーは全文を持つ。確認待ちのカードは `pending_operation.arguments` を持ち、`write_file` ならファイルの本文が丸ごと入る (`fs_helpers.rs:959`)。
- フロント:
  - 保存済みの行は `hydrateStoredMessages` (`chatSessionsApi.ts:245`) で画面のメッセージにする。
  - ストリームの思考は `appendThinkingChunk` (`chatStreamEvents.ts:151-166`) が、トレースの項目の `content` と `rawDetails.thinking` の **2 か所**に毎チャンクつなぐ。
  - `updateLastAssistantMessage` (`useChatThread.ts:129`) は、イベントごとにメッセージの配列をまるごと写す。
  - `requestAnimationFrame` でまとめる処理は無い。React 18 の自動のまとめは、1 回の `reader.read()` に入ったイベントの間だけ効く (`chatStream.ts:24-52`)。
  - 窓掛けは無い。`AIChat.tsx:201` が全メッセージを描く (`ChatMessage` は `memo`)。
- 進行中のターンは、つなぎ直しのために最大 8 MB のイベントをサーバーが持つ (`live_turns.rs:20`)。

## B. ツールの引数のストリーム

- OpenAI 互換: `StreamAccumulator` が引数の断片を `partial_tool_calls` に集める (`core/src/openai_compat.rs:483`、`apply_chunk` は `:634` 付近)。断片のイベントは出さない。`StreamEvent` は `Content`・`Reasoning`・`Done` だけ (`:457`)。
- Anthropic: `content_block_start` でツールの id と名前が分かり (`anthropic_compat.rs:415`)、`input_json_delta` を黙って集める (`:441`)。
- Ollama: ストリームを読むのは `llm.rs:753-827` の `read_ollama_reply`。`message.tool_calls` は 1 つのチャンクに完成した形で来る (`:810`)。Ollama の `/api/chat` は、引数を断片では送らない。
- チャットへ届く道は `ReplySink { content, thinking }` (`llm.rs:371`) だけ。チャットの実装は `StepEvents` (`provider.rs:108-127`)。
- `tool_progress` イベントは既にある。形は `{type, call_id, message}` で、`media.rs:258` (`Progress::Tool`) が送り、フロントの `useChatThread.ts:192` → `withToolProgress` がカードの `progress` の行にする。
- `tool_start` は、返答を全部読んで解析したあとに送る (`agent_step.rs:280-290`)。引数がストリームしている間、カードはまだ無い。

## C. `present_files` のサムネイル

- バックエンドは `Tool::PresentFiles` (`tools.rs:895`) → `build_presented_file` (`fs_helpers.rs:922`)。項目は `{path, filename, uuid, kind, size, is_dir, note, source}` で、`mtime`・`content_version`・inode の id は無い。
- フロントは `PresentedFiles.tsx` が `<Thumbnail file={presentedFileToInode(file)}>` を出す。`presentedFileToInode` (`chatMessages.ts:96`) は `id: 0, mtime: ''` にする。
- `Thumbnail.tsx:39-40` の URL は `apiUrl(routes.fileThumbnail, {uuid}, {query: {v, d}})`。`useFileUrls` は通らない (あれはビューアのため)。
- サムネイルを作るのはアップロードに限らない。`thumbnail_worker.rs` は FsEvent の `FileCreated`/`FileModified` で動く (`:373-376`)。AI の書き込み (`operations.rs:926,1091`、`run_code.rs:352`) は `FileOps::commit_create` を通り、`FileCreated` を出す (`fsops/create.rs:173` → `effects.rs:56`)。メディアの順番待ちの後で作られる。
- `get_file_thumbnail` は、作り終わるまで 404 を返す (`api/files.rs:1195-1205`)。
- 見立て (まだ再現していない): カードは書き込みの直後に出て 404 を受け、`onError` が `error=true` を立てて戻らない (`Thumbnail.tsx:114-120`)。立て直しの道 `useThumbnailNonce(file.id)` は、ワーカーの `AttributesChanged` で進む。これを購読しているのはファイルエクスプローラだけ (`useLiveInodeSync.ts:104`) で、チャットの id は常に 0 になる。`versionKey` も空なので、URL が変わらない。
- 確かめていないこと: yt-dlp の `download.create_file` (`ytdlp_post.rs:157`) と ffmpeg のジョブの出力が `FileOps` を通るか。`hasServerThumbnail(name)` (`Thumbnail.tsx:51`) が種類ごとに切っているもの。

## D. 利用者ごとの指示

- `system_prompt` (`ai_chat/prompt.rs:227-266`) は 1 つの `format!` の文字列。順は、基本の規則 → `{approval_instruction}` → `{tool_guide}` → 【セキュリティ】の行 → `{reply_instruction}` → Markdown の規則 → 利用可能な tools。引数は `(tool_defs, language, approval)`。
- もう 1 つのプロンプト `direct_system_prompt` (`prompt.rs:441`) がある。
- 利用者ごとの設定の表は無い。`stores/schema/config.sql:9` の `settings` は全体の設定。

## E・F・G・N. AI サービスと音

- `deploy/ai-services.json` の系統は llm (ollama/openai/anthropic)・whisper (8604)・ai-worker (yomitoku/face/clip)。tts と画像生成は無い。
- `core/src/ai_services.rs:21` の `enum Family {Llm, AiWorker, Whisper}` は serde の kebab-case で、`include_str!` で読む。系統を足すには、この列挙とセットアップ (`async-setup.sh` の下) の両方が要る。
- `core/src/ai_service_client.rs` の入口は `ocr`・`faces`・`embed`・`transcribe`・`encode_text`。`transcribe` (`:174`) はファイルのパスを `/api/ai/transcribe` へ流す。
- 短い音声を受けて文字を返す API は無い。`POST /api/fs/ai/chat/uploads` (`api/mod.rs:610`) は音声・動画を受け、文字起こしを裏で始め、フロントが状態を取りに行く (`useChatComposer.ts:60-100`、`uploads.rs:115,147`)。
- VOICEVOX や TTS のコードは無い。
- `.ccs` は CeVIO のソングのプロジェクトとして `vocaloid` の形式に取られている (`frontend-web/src/utils/fileExtensions.ts:111`、UtaFormatix / `VocaloidPreview.tsx`)。`.vvproj` は無い。

## V0・G・H. マイク・カメラ

- Caddy は平文の HTTP だけを出す (`setup/container/80-caddy.sh:406`)。TLS は前に立つものに任せ、`APP_PUBLIC_URL` が https のときは HSTS を足すだけ (`:399`)。
- Caddy は `Permissions-Policy "camera=(), microphone=(), geolocation=()"` を送る (`80-caddy.sh:398`)。この見出しがある限り、HTTPS でも `getUserMedia` は拒まれる。
- フロントに `getUserMedia`・`MediaRecorder` は無い。`isSecureContext` を見るのは `TrackerPlayer.tsx:77` だけ。
- モバイルアプリは `apps/mobile-app/`。iOS の `Info.plist:38` に `NSCameraUsageDescription` はあるが `NSMicrophoneUsageDescription` は無い。`AndroidManifest.xml` に CAMERA と RECORD_AUDIO は無い。`server_web_screen.dart:144` の `InAppWebViewSettings` に `onPermissionRequest` は無い。
- チャットの画像は `ai-chat-uploads` を通らない。要求の本体に base64 の data URL で入る (`AIChat/chatAttachments.ts:183`)。アップロードの経路は音声・動画だけ (`uploads.rs:233` 以下、`media.rs:72` `media_kind_of`)。
- `/ai/status` は、行が画像を受けるかを出さない。判断はサーバーの `model_supports_images` (`provider.rs:154`) で、画像を受けない行には、キャプションの行が画像を文字にしてから渡す。

## I. 字幕

- プレイヤーに `<track>` や WebVTT の処理は無い。字幕にあたるのは `TranscriptPanel` (`Viewers/Common/TranscriptPanel.tsx`、cue の処理は 170-200 行付近) で、`VideoPlayer.tsx:1135` に置く。中身は `GET files/:uuid/transcript` (`api/mod.rs:296`) で、保存済みの Whisper のチャンクか、動画から抜いた字幕 (`src/common/subtitles.rs:86`)。
- `common::arbiter` は LLM の要求の順番を付けない。`core/src/arbiter/gpu.rs:25` の `LeaseClass {Interactive, UserJob, Batch}` は、モデルを載せる GPU の独占の順番。チャットのターンは `InteractiveLease::for_turn(group)` (`runtime.rs:786`、`subagent.rs:330`) でグループを取り、裏の仕事を止めるだけ。

## K・L. ツールの表とサブエージェント

- `tool_spec.rs` の `tools!` マクロが `enum Tool` と `Tool::ALL` (27 個) を作る (`:20-62`)。`ToolSpec` (`:171`) は `name, class, switch, definition, detail, sources, body, guide, job` を持つ。`guide` の行は、そのツールを出している間、システムプロンプトに入る。
- 定義は、ターンに 1 回 `schema.rs:484` `build_tool_definitions` が作る。呼ぶのは `runtime.rs:35`・`approval.rs:731`・`subagent.rs:197`。
- MCP のツールは `state.chat.mcp.tool_definitions()` (`mcp.rs:1088`) から `mcp__server__tool` の名で、組み込みの後ろに足す。名前がぶつかれば外す (`schema.rs:495-508`)。フロントはツールの表を `chatTools.generated.ts` で持つ。
- `task` の公開は `subagents_available(delegable)` = 行が 2 本以上 (`subagent.rs:35`)。`run_task_tool` でも同じ条件をもう一度見る (`:595`)。`delegable_rows` (`:46`) には親の行も入り、`pick_subagent_row` (`:145-190`) は、他の候補が無ければ親の行を使う。
- 複数の task は `futures::future::join_all` (`subagent.rs:625`) で全部同時に走る。`MAX_PARALLEL_TASKS = 4` は受け付ける数の上限で、同時に走る数の上限ではない。行が 2 本以上でも、task が行より多ければ、今でも 1 つの行に同時に当たる。行ごとの同時数の制限はどこにも無い。

## M. スクリプトを動かすフレーム

- `frontend-web/public/preview-frame.html` と `preview-frame.js` がある。親から来た同じオリジンの `postMessage` だけを受け、`document.write(data.html)` する (`:20-25`)。呼び手は `ScriptedPreviewFrame.tsx:51-63`。
- このフレームの CSP は `sandbox allow-scripts allow-popups` だけ (`deploy/content-security-policies.env` の `PREVIEW_FRAME_CONTENT_SECURITY_POLICY`、`80-caddy.sh:302`)。`default-src`・`connect-src` が無いので、中のスクリプトは外へ fetch でき、ポップアップも開ける。不透明なオリジンなので、クッキーとストレージには触れない。vite の dev サーバーは、この CSP を送らない。`SWF_FRAME_CONTENT_SECURITY_POLICY` が、絞ったフレームの CSP の例になる。

## O. 外への HTTP

- URL を取りに行く汎用のツールは無い。
- 使える部品:
  - `common::egress_proxy::is_public_address` (`core/src/egress_proxy.rs:40`)。私用・ループバック・リンクローカル・CGNAT・文書用・v4 写像・NAT64 を弾く。
  - `EgressPolicy::public_web()` (80/443)。名前を解決し、公開でないアドレスが 1 つでもあれば拒み、確かめたアドレスへつなぐ (`:106-148`)。
  - `EgressProxy::start(policy)` は reqwest のプロキシになり、リダイレクトのたびの CONNECT を検査し直す (試験 `:453`)。
  - `fs_helpers.rs:790-855` の `check_public_http_url_shape`・`validate_public_http_url`。
  - `http.rs:192,227` の `read_capped`・`read_text_capped`。
- `web_search` は、会話が何かを読んだあと (`has_read`) は確認待ちのカードになる (SC-51、`ai_chat/mod.rs:379-382`)。クエリ文字列付きの GET も、同じく読んだ中身を外へ出せる道になる。

## P. シークバー

- シークバーはネイティブの `<input type="range">` (`VideoPlayer.tsx:968-980` 付近)。スプライトやストーリーボードのコードは無い。
- `src/common/video_extract.rs` に `bounded_scale_filter` (`:68`)・`spaced_times_ms` (`:76`)・`frames_at` (`:122`) がある。`frames_at` は 1 フレームごとに ffmpeg を 1 回起こす (`frame_at` の繰り返し)。`spaced_times_ms` は等分した区間の中点で、10 秒ごとの格子ではない。
- メディアの順番待ちの種類は `core/src/arbiter/media.rs:39` の `ConvertImage, ConvertMedia, Thumbnail, Preview, Index`。
- 指紋で再利用する `get_fresh_*` の形は `src/stores/media_metadata.rs:336,400,493` と `src/api/media_meta.rs:105,128,180`。

## Q. ffmpeg の変換

- `FileExplorer/Modals/ConversionModal.tsx`、`services/user_jobs/conversion.rs` の `build_ffmpeg_command` (`:158`)・`execute_ffmpeg` (`:245`)・品質の項目 (`:202`)、`core/src/ffmpeg.rs` の `output_format_args` (`:129`)・`Converter::ffmpeg_output` (`:197`)、`src/common/hwaccel.rs` の実プローブ (`:59`) は、どれもある。
- 入力には既に `-format_whitelist <DEMUXERS>` と `-protocol_whitelist fd` を付けている (`ffmpeg.rs:105-116`)。`LEFT_OUT` が concat・hls・ネットワーク・lavfi を外す。
- 出力は 1 つのファイル記述子。複数のファイルを書く muxer (hls・dash・segment・連番の image2) は、この形では書けない。
- チャットの `ffmpeg_convert` は `ai_chat/schema.rs:251`・`tool_spec.rs:302` で、引数は `source, sources, target_format, quality`。`operations.rs:454` から `user_jobs::start_job` に入る。

## J. HyperFlame

リポジトリと文書のどこにも出てこない (古い方針の文書だけ)。10-23 にユーザーの指示で項目ごと消した。
