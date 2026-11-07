# rag-core と fs から AI の部品を消した (D2 段 5 の Rust の側、2026-11-07)

利用者の方針 (2026-11-07): RAG-System は AI らしい動作を一切しない。AI は AI-Router (`sskrc/ai-router`、別のコンテナ) が行い、RAG-System は URL とトークンで頼むだけ。ここは、そのうち **Rust のコード (`apps/backend-rs`)** で、`fs` が読まない AI の部品を `rag-core` から消した記録。全体の段取りは [ai-router-switch-2026-11-02.md](../plan/done/ai-router-switch-2026-11-02.md)。`router/`・`harness/` の削除は AI-Router のリポジトリへ移し終えた後に行った (向こうの `apps/backend-rs/router`・`harness` に同じ内容がある)。

## 消したもの

| 何 | どこ | 理由 |
| --- | --- | --- |
| AI-Router のサーバーと実行ファイル・チャットのループ | `router/` (`router/client` を除く)・`harness/` | AI-Router のリポジトリにある |
| LLM のワイヤ (`llm`・`openai_compat`・`anthropic_compat`・`ollama`・`llm_call`・`llm_slots`・`llm_bundles`・`row_choice`・`tool_draft`) | `core/src/` | `fs` が読まない。AI-Router の持ち物 |
| 推論のサーバー (`embedding_server`・`whisper_cpp`・`whisper_service`・`bin/whisper_service.rs`・`bin/llama-native-launcher.rs`・`backend_runtime`) | `core/src/` | AI のユニットを走らせる側。RAG-System は走らせない |
| GPU の順番待ちとメモリ (`gpu_group`・`gpu_memory`・`arbiter/gpu.rs`・`arbiter/models.rs`・`GpuClient`・GPU/モデルの要求の型) | `core/src/` | `fs` は media の枠だけ使う。`arbiter` は media の枠と、別のプロセス (索引ワーカー) へ貸す `protocol` の media の 3 つだけが残る |
| AI サービスの HTTP の呼び手・偽物 (`ai_service_client/`) | `core/src/` | `fs` が使うのは型 (`ai-contract`) だけ。呼び手は AI-Router の側 (`ai-router-client`) |
| 実行ファイルの選び方 (`native_binaries`: llama・whisper の束と GPU の候補) | `core/src/` | AI の束。`fs` は `warm_resolution_cache` を呼んでいただけ (起動時のワーカーも消した) |
| GPU の一覧 (`gpu_inventory`、`RAG_GPU_FILE`、`/etc/rag-system/gpu.json` を読む) | `core/src/` | 下の「GPU と NVENC」 |
| 外向きの通信の代理 (`egress_proxy`・`Clients::egress`・`EgressClient`)・ネットワークを残す変換器 (`Converter::with_network`) | `core/src/` | yt-dlp のためだけだった。AI-Router の側にある |
| エンドポイントの行の表 (`ai_backends` の `traits`・`RowField`・`ServiceTraits`・ベンチマーク)・`config` の `AiEndpoint`・`LlmModel`・`endpoints_*`・`row_reach`・`normalize/parse/check`・`Settings` の `Vec<AiEndpoint>`・`Vec<ModelBundle>` の読み書き | `core/src/` | 行の表は AI-Router のもの (11-01 C5)。`Settings` にそれを載せる行はもう無かった |
| `rust-mcp-sdk` の依存 | `Cargo.toml` | MCP は AI-Router が起こす。`fs` は読まない |
| `chrono`・`async-trait`・`ai-host-contract` の依存 | `core/Cargo.toml` | `rag-core` が使わない |

## 残したもの (理由)

- `ai_backends::{AiAssignments, Purpose}`: 管理者が「チャット・キャプション・字幕の翻訳を、AI-Router の一覧のどのモデルに行かせるか」を決める RAG-System の設定 (`ai_assignments`)。`fs` の `services::assignments` が AI-Router の答えに当てて読む。
- `tool_policy` (`check_tool_policy`): 設定 `ai_tool_policy` の検査。
- `transcription` (保存の形・クエリの検索・音声の取り出し)・`image_upscale` (どの拡張子を渡すか)・`music_score`・`text_tokens`: `fs` の画面・索引が読む。AI の動作ではない。
- `arbiter::media` と `protocol` の media の 3 つ: ffmpeg・ImageMagick・サムネイル・変換の枠 (NVENC の分け前を含む)。
- `fs` の `common::parser_unit_storage`: 名前は古いが、書くのは索引ワーカー (`rag-index-worker`) と変換器 (`rag-convert@`) のユニットが見るストレージの隠し方 (`apply-storage-hide`)。AI のユニットのためだけではないので残した。名前の付け替えは、セットアップの道具の名前と一緒に決める。
- `Clients::ai`: `ai-router-client` が使う HTTP クライアント。

## GPU と NVENC (hwaccel)

`src/common/hwaccel.rs` は、動画変換を NVENC か VAAPI で行うかを ffmpeg を 1 回走らせて確かめる。これまでは `gpu_probe.py` が書く `gpu.json` (`gpu_inventory`) を読み、どの GPU があるかを知っていた。これは AI の判別と同じ仕組みなので、**RAG-System からは消し**、必要な分だけをこのファイルの中の本物の判別にした。

- CUDA: `/dev/nvidiactl` があるときだけ `ffmpeg -init_hw_device cuda=probe` を 1 回 (今までと同じ。起動後 1 回・キャッシュ)。
- VAAPI: `/dev/dri/renderD*` を名前順に引き、1 つずつ `vaapi=probe:<node>` を試す。
- 環境変数 `RAG_FFMPEG_HWACCEL=cuda|vaapi|none` の指定は今まで通り。
- `RAG_GPU_FILE` は `setup/constants.json` と `SetupConstants` (`deny_unknown_fields`) から消す必要がある。`gpu.json` を書く側 (ホストのセットアップ) と、コンテナへ GPU を渡す判断 (`gpu_attach_plan.py`) は、セットアップの側の仕事。コンテナに GPU のデバイスが入っていれば、上の判別でそのまま見つかる。

## 呼び出し側の付け替え

- `common::ai_services`・`common::thinking`・`common::byte_lines` (rag-core が `ai-contract` から再エクスポートしていた) をやめ、`fs` は `ai_contract::…` を直に読む。
- `common::ai_service_client::{heavy,music,mock}` → `ai_contract::{engine,music,testing}`。`common::llm::{ToolCall,ContextUsage}` → `ai_host_contract`。`rag_core::openai_compat::{image_part,guess_image_mime}` → `ai_contract::image_message`。
- 生成物の書き先: 管理者が AI について決める 2 つ (`AiAssignments`・`Purpose`)・`ToolPolicy` は `apps/frontend-web/src/types/settings.generated.ts` に直に書く (`@rag-system/ai-types/aiSettings` から読むのをやめた。`apps/ai-types` は AI-Router のもの)。media の枠の型 (`MediaJobSnapshot` ほか) は `apps/frontend-web/src/types/mediaArbiter.generated.ts` に新しく書く。`api.generated.ts` はそれを相対で読む。`frontend-web` の 3 つの import を付け替えた。
- 試験: 消した部品だけが対象の試験・番人 (`http` の「AI のクライアントを使うファイル」の表・`converter` の「起動するプログラムの帳」・`PROCESS_WIDE` の名簿・PID 1 の SIGTERM の確かめ) を、実際のファイルに合わせた。`rag_index_worker/backend.rs` の AI サービスの OCR の「終わらない返事」の確かめ 2 件は消した (`ai-router-client` の側にある上限付きの読みが持つ)。

## 確かめたこと

`cargo test` は `systemd-run` の枠 (メモリ 9G) の中で、`CARGO_INCREMENTAL=0` で流した。

| 確かめ | 結果 |
| --- | --- |
| `cargo check --workspace --all-targets` | ✅ |
| `cargo clippy -p fs -p ai-contract -p ai-router-client -p ai-host-contract --all-targets -- -D warnings` | ✅ 0 件 (`--workspace` は、セットアップの側の試験 `core/src/setup_script.rs` の未コミットの書き換えにある `for env in ["…"]` の 1 件で止まる。このコミットが触らない所) |
| `cargo test -p fs --lib` | ✅ 1,411 件通り、1 件は ignored (前は 1,409 通り・2 落ち)。`parser_unit_storage` の 4 件を含む |
| `cargo test -p rag-core --lib` | ✅ 280 件 (前は 506 件。消した部品の試験が 226 件分減った) |
| `cargo test -p ai-contract` | 2 件落ちる。`ts_tests` が `apps/ai-types/src` に書く生成物を探すが、そのパッケージは Release の tarball に替わった。`contract/` ごと Release の path 依存に替わる段 (5b-1) で消える |
| 生成物 (`settings.generated.ts`・`api.generated.ts`・`mediaArbiter.generated.ts`) | ✅ `RAG_WRITE_GENERATED=1` で書き直し、書いた後の試験が通る |
| 画面 (`tsc`・`vitest`・e2e) | 未 (この記録の範囲外。`UsageAssignments`・`aiAssignments` の import を 3 か所付け替えただけで、型は同じ) |
