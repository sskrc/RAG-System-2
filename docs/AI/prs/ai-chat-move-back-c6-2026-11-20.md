# C6: yt-dlp と ffmpeg を RAG-System の基盤で (J8)

方針: ai-chat-move-back-2026-11-20.md の J8・段 C6。

## 変えたこと

- ffmpeg: `ai_chat/turns/media.rs` の `run_ffmpeg` が、ai-chat から持ってきた `ai_chat_base::converter` の写しでなく、rag-core の `common::ffmpeg::ffmpeg()` と `Converter::run_media` (メディアの順番待ち `arbiter::media`) で走る。呼び手が `MediaJobClass` を渡す (画像の変換は `ConvertImage`、ほかは `ConvertMedia`)。`run_watched` と `Ended` の `RunError` も rag-core のもの。`Turns::confines_children` が見る `can_start` も rag-core のもの。番人 `ffmpeg::no_media_command_bypasses_the_input_guard` は緩めず、コードの側で通した。
- yt-dlp: rag-core の `Converter::with_network` を足した (変換用の利用者・作業場所・空の環境はそのままで、空のネットワーク名前空間だけ作らない。ブローカー経由では使えない)。`turns/ytdlp.rs` はそれで動かし、公開 Web だけの egress proxy (`ai_chat_base::egress_proxy`) を `--proxy` に渡す今の作りのまま。ダウンロードは今どおり確認待ち。yt-dlp は 1 時間走りうるので、メディアの枠 (`arbiter::media`) には入れず、`Turns::media_run` の数だけで抑える。
- `scripts/hashed-locks.py` を ai-chat から取り入れた (対象は `deploy/code-sandbox` と `deploy/yt-dlp`)。`check` は uv 0.13.5 で通る (手元の uv 0.11 は `--emit-index-url` を知らない)。
- インストーラ: `setup/container/10-packages.sh` に `install_uv`・`managed_python`・`install_yt_dlp` (D2 段 5 で消したものを戻した)。venv は `/usr/local/lib/rag-system/yt-dlp` (データディレクトリの外・利用者全員が読める)、`/usr/local/bin/yt-dlp` に張る。`99-main.sh` が展開の後に流す。
- 試験: `the_setup_runs_no_ai` から `yt-dlp` を外した (AI ではない)。`searxng` は、設定の表に `AI_CHAT_SEARXNG_*` (運用者が別に立てた SearXNG の URL を `web_search` が聞く設定) があるだけで、インストーラは入れない。語を「入れる」側 (`install_searxng`・`searxng/searxng`・`searxng.service`・`rag-searxng`) に替えた。C2 で消えた `AI_CHAT_URL` などの backend.env の確認も外した。C2 から残っていた `replies_of_ai_services_are_read_through_the_bounded_readers` に `turns/upstream.rs` を足した。

## 確かめたこと

rag-core の `cargo test --lib` 319 件、fs の `ai_chat::` と `layering`・`guards` 238 件、`hashed-locks.py check`。root でないので、変換用の利用者の実行 (yt-dlp の実機・dev での通し) は未確認。

## 残り

- `ai_chat_base` の `converter`・`process`・`ffmpeg` の写しはまだ残る (MCP の閉じ込み・run_code の仲立ちが使う)。消すのは C7 以降。
- dev (rag-system-dev) で `install_yt_dlp` を通して `AI_CHAT_YT_DLP=true` の実機確認は未実施。
