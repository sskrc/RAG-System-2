# AI-Chat を廃止し、チャットを RAG-System に戻す (2026-11-20)

利用者の指示 (2026-11-20):
- AI-Chat を廃止し、RAG-System に全部戻す。それ以外 (機能) はそのまま。
- AI-Chat の issue も直す。
- ブラウザの機能は [HeyPuter/firefox-wasm](https://github.com/HeyPuter/firefox-wasm) をクライアント側で動かす。
- チャットに渡したファイルが、ほかのチャットからも見えてしまう問題を直す。
- yt-dlp と ffmpeg の実行は RAG-System に移す。
- 「モデル読み込み中」「順番待ち」の状態を出す。API が足りなければ AI-Router に足す。
- OpenAI 互換の Chat Completions API は維持する。UVR など AI-Router を使うものも維持する。

事実 (調査):
- [ai-chat-move-back-inventory-2026-11-20.md](../../research/done/ai-chat-move-back-inventory-2026-11-20.md) — ai-chat の木・つなぎ目・衝突・issue
- [chat-file-isolation-and-media-tools-2026-11-20.md](../../research/done/chat-file-isolation-and-media-tools-2026-11-20.md) — 漏れの経路 A〜E・yt-dlp/ffmpeg の呼び出し箇所
- [firefox-wasm-client-browser-2026-11-20.md](../../research/done/firefox-wasm-client-browser-2026-11-20.md) — 今のブラウザの仕組みと firefox-wasm の要件

AI-Router の側の方針 (ファイルを持たない・ジョブの取り決め・待ちの出来事・音声のストリーミングの client): AI-Router の `router-holds-no-files-2026-11-20.md`。ジョブ・待ちの出来事・client の関数の形はそこで固定した。

## 判断

| # | 判断 | 理由 |
| --- | --- | --- |
| J1 | **チャットは fs のプロセスの中で動かす (別のサーバーにしない)。** ai-chat の server のうち、ネットワークの境目のためだけにあるもの (アプリのトークン `aic_`・短いトークン・`ai-chat-client`・SDK (ts/py)・example-minimal-chat・管理のトークン) は戻さずに消す。ターンのループ・組み込みツール・MCP・run_code・状態は戻す | 呼び手が RAG-System だけになる。境目の層は守るものが無い |
| J2 | **戻す順は 2 段**: まずソースだけ (クレートを workspace に入れ、vendor の `ai-host-contract` を path に替える。挙動は変えない)、次に `services/chat_server` (今 fs がチャットサーバーに頼むことの一覧) の裏を、プロセスの中のターンのエンジンに替える | 1 段でやると、壊れたときにどちらのせいか分からない |
| J3 | クレートの置き場: `apps/backend-rs/chat/{harness,contract,sandbox-broker,base}` (クレート名 `ai-harness`・`ai-host-contract`・`ai-chat-sandbox-broker`・`ai-chat-base` は最初はそのまま)。**`ai-chat-base` は最初は別のクレートのまま**にし、rag-core との重複 (converter・converter_sandbox・process・env・ffmpeg・http ほか 12) はあとで 1 ファイルずつ寄せる (段 C9)。converter・converter_sandbox・process の差は子の封じ込めなので、寄せるときは利用者・uid の束の違いを親が見る | 一度に寄せると、子の封じ込めの差を見落とす |
| J4 | 状態 (ai-chat の `chat.db` の cards・files・blobs・files_held・secrets ほか) は RAG-System の `metadata.sql` の表にする。**新しい表は 1 回のスキーマ変更にまとめる** (dev の DB を作り直すのは 1 回)。移行のコードは書かない (dev のデータは壊してよい) | 規約 (db-redesign-no-legacy) |
| J5 | 画面: `@sskrc/chat-ui` のソースは `apps/frontend-web/src/chat/` に入れる (別のパッケージにしない。`apps/chat-ui` には置かない: 追跡外の古い `apps/chat-ui/` があり、`pnpm-workspace` の `apps/*` に入ってしまう)。chat-types は ts-rs の生成先を `apps/frontend-web/src/types/` に | 製品は 1 つ。外に配る部品ではなくなった |
| J6 | MCP のサーバー・接続・ツールの方針 (ai-chat の chat-admin の画面と管理 API) は、RAG-System の管理者の設定画面に移す。トークンの画面は消す (J1) | 設定は RAG-System の settings の 1 つ |
| J7 | **チャットのファイルは「会話」に属する。** 持ち主 (uid) と会話 (conversation id) の両方を、ファイルを引く全部の入口で見る。漏れの経路 A〜E を塞ぐ: A 毎ターンの「前のファイル」の一覧は、この会話のものだけ・B 道具が開くときは会話を必ず照合・C 「見つからない」の答えに他の会話の id を出さない・D `GET /ai/chat/attachments/:id` は会話 id を要求して照合 (画面の URL も会話 id を含める)・E `save_to_folder` は会話を指定。試験: 会話 A のファイル id を、同じ利用者の会話 B と別の利用者から、HTTP の道と道具の道の両方で断る | 調査の漏れ A〜E |
| J8 | yt-dlp と ffmpeg は RAG-System の基盤で動かす: ffmpeg は `core/src/converter.rs` の `Converter::run_media` (メディアの順番待ち `arbiter::media`・入力の守り)、yt-dlp は ai-chat の `deploy/yt-dlp` の uv のプロジェクトを RAG-System の `scripts/hashed-locks.py` の流儀に入れ、変換用の利用者・網あり (公開 Web だけの egress proxy) で動かす。ダウンロードは今どおり確認待ち | 利用者の指示。RAG-System にはメディアの順番待ちと入力の守りが既にある |
| J9 | run_code のサンドボックス (Docker + gVisor の仲立ち `ai_chat_sandbox_broker`・`code-sandbox` の像) は RAG-System のインストーラが入れる。rag-system-dev は nesting が有効で docker がある (2026-11-20 に確認) | 機能はそのまま |
| J10 | **ブラウザは firefox-wasm を利用者のブラウザで動かす。** 道具の名前と引数 (7 つ) は今のまま、実行は画面の側 (チャットのタブ → ブラウザのページ)。ブラウザのページは COOP/COEP を付けた専用の最上位のページ (`/browser.html`、ここだけヘッダを付ける。全体に COEP を付けると Collabora・Scratch・WebVensim ほかの iframe が壊れうる)。チャットのタブとは `BroadcastChannel` (会話 id ごと) で話す。ネットワークは RAG-System のバックエンドの WISP の口 (`/api/fs/ai/browser/wisp`、ログインした利用者だけ・**名前を引いた後の IP で**プライベート・ループバック・リンクローカルを断る・無認証の構成では使えない)。ページが開いていないときは、カードの「ブラウザを開く」ボタン (ポップアップは利用者の操作が要る) で開き、開かれなければ道具は「ブラウザが開いていない」の失敗を返す。dev は平文 HTTP で安全なコンテキストが無いので、そこでは「使えない」と出す | 利用者の指示。調査の要件 (SharedArrayBuffer・COOP/COEP・JSPI・WISP) |
| J11 | **ブラウザは先に試作 (B0) で確かめ、通らなければ止めて利用者に返す** (別のブラウザに替えない)。通る条件: 隔離された最上位のページで動く・WISP 経由で実際のサイトが開く・`evalChrome` で本文を取れてクリックが効く・チャットのタブと話せる。試作は localhost の転送か https のホストで行う | firefox-wasm は若い (v0.0.1、外から操作する API は無い) |
| J12 | 待ちの状態: AI-Router の `ai_router_wait` の `stage` (`slot`・`queue`・`loading`) をハーネスの `status` に通し、chat-ui が既に持つ文言 (`model_loading`・`queue_wait`) を出す。ジョブ (画像・音楽・UVR ほか) は取り決めの `progress.state` を `tool_progress` に通す | chat-ui に文言があり、出元が無かった |
| J13 | 音声のストリーミング: 読み上げは `speech_stream` の片を順に再生する (全部受けてから再生しない)・声の入力は `transcribe_stream` の `delta` を入力欄に順に出す | 調査 (AI-Router の streaming-audio-and-wait-status) で、呼び手が全部受けていた |
| J14 | ai-chat の issue #1 (束が 1 つのモデルになった: `bundles[]`・`X-AI-Row`・`X-AI-Prefer-Row` の追従) は、AI-Router v0.6.0 を取り込む段で直す。`ai_chat/router_vision.rs` と `services/assignments.rs` の `capabilities.bundles` も同じ | v0.6.0 にその変更 (`3d8cf62`) が入る |
| J15 | ai-chat のリポジトリのアーカイブ・ai-chat-dev のコンテナの撤去・Release は、**利用者に知らせてから**。`docs/AI/` の ai-chat の方針の残り (plan/open の 6 件) は、戻した先で要るものだけこのリポジトリに書き、ai-chat の側は「行わない (廃止)」で done へ | 外に見える操作 |

## 段と進捗

1 件直して検証が通るごとに ✅ を付ける (先書きしない)。

| 段 | 中身 | 依存 | 状態 |
| --- | --- | --- | --- |
| C1 | ソースだけ戻す: harness・host-contract・sandbox-broker・base を `apps/backend-rs/chat/` に (ai-chat の HEAD `9598738` = v0.5.2 から)。vendor の `ai-host-contract` を path に。`rust-mcp-sdk`・`toml` を lock に。番人 (layering・mutable_statics ほか) が当たるところは名簿に足すか直す (外さない)。`cargo check --workspace` | — | ✅ (prs/ai-chat-move-back-c1-2026-11-20.md) |
| C2 | ターンのエンジンを fs の中へ: ai-chat の server の `turns/` (ループの呼び出し・道具・upstream・media・video・make3d・pictures・ytdlp・ports) を `src/ai_chat/` の下に。`services/chat_server` のクライアントをプロセスの中の呼び出しに替える。状態を `metadata.sql` に (J4)。設定 (`[turns]` の browser・yt_dlp・searxng ほか) は `common/settings.rs` の `settings!`。`ai_chat_url`・`ai_chat_token` の設定を消す。cargo test (ai_chat の分) | C1 | ✅ (prs/ai-chat-move-back-c2-2026-11-20.md。エンジンは中・chat_server は消した。外部 API の接続 `ai_chat_connections`・`ChatLine` の台本の試験 8 本・落ちていた 2 本を戻した。rag-core の `the_setup_runs_no_ai` と `no_media_command_bypasses_the_input_guard` は C6・C7 の分で、まだ落ちる) |
| C3 | 画面: chat-ui と chat-types のソースを `apps/frontend-web/src/chat/` へ (J5)。`@sskrc/chat-ui`・`@sskrc/chat-types`・`@sskrc/chat-sdk` の依存と overrides を消す。tsc・vitest (chat の分) | C1 (C2 と並行可) | ✅ (prs/ai-chat-move-back-c3-2026-11-20.md) |
| C4 | MCP・ツールの方針の設定を RAG-System の管理者の設定画面へ (J6) | C2, C3 | ✅ (prs/ai-chat-settings-ui-2026-11-20.md。外部 API・MCP・ツールの切り替えと上限。設定を変えたら再起動。MCP の状態・外部 API の死活の表示とエンジンの作り直しは行っていない) |
| C4b | 設定の変更で再起動せずにエンジンを作り直す (MCP の接続と背景のタスクを閉じて作り直す)・MCP のサーバーの状態 (つながったか・失敗の文) と外部 API の死活を返す口と、設定画面での表示 | C4, C8 | ✅ (prs/ai-chat-engine-reload-2026-11-20.md。保存でエンジンを作り直す・`GET /ai/chat/engine`・設定画面に MCP と外部 API の状態・run_code の既定を true に) |
| C5 | ファイルの分離 (J7)。試験 4 本 (同じ利用者の別の会話・別の利用者 × HTTP・道具) | C2, C3 | ✅ (prs/chat-file-isolation-2026-11-20.md。A〜E を塞いだ。URL は `/ai/chat/sessions/:session_id/attachments/:id`) |
| C6 | yt-dlp と ffmpeg を RAG-System の基盤で (J8)。uv のプロジェクトとハッシュの一覧・インストーラ | C2 | ✅ (prs/ai-chat-move-back-c6-2026-11-20.md。ffmpeg は `common::ffmpeg` + `run_media`・yt-dlp は rag-core の `Converter::with_network`・`scripts/hashed-locks.py` と `install_yt_dlp`。rag-core の試験は全部通る) |
| C7 | インストーラ: run_code の仲立ち・gVisor・像 (J9)、yt-dlp。`ai-chat-assets.manifest.json` と `scripts/assets-dist.py` の ai-chat の束・`setup/` の ai-chat の URL・トークンの設定を消す | C2, C6 | ✅ (prs/ai-chat-move-back-c7-2026-11-20.md。`65-code-sandbox.sh` 新規・gVisor は `install_gvisor`・既定は `AI_CHAT_CODE_SANDBOX = false` のまま・仲立ちの試験の ignore を外した。dev での通しは C13) |
| C8 | AI-Router v0.6.0 の取り込み (ジョブの取り決め・`files` の消滅・issue #1 の束・待ちの出来事・音声の client)。ai-chat の `lend/run_job/fetch` と `services/user_jobs/router_job.rs` を 1 つのジョブの呼び手にまとめてから替える。成果物は part ごとにディスクへ | C2, AI-Router R1 | ✅ (prs/ai-chat-move-back-c8-2026-11-20.md。`services/router_jobs.rs` に 1 本化・issue #1 追従・camera-words を会話で絞った) |
| C9 | 待ちの状態の表示 (J12) | C8 | ✅ (prs/wait-status-display-2026-11-20.md。`stage` を status に・ジョブは `tool_progress` の `state`/`ahead`・ファイルの画面は `stage` の符号) |
| C10 | 音声のストリーミングの再生と部分結果 (J13) | C8 | ✅ (prs/audio-streaming-ui-2026-11-20.md。読み上げは WAV の頭を見てから流す・片ごとの先読みを保った Web Audio・声の入力は SSE で部分結果。道具の `speak` は `speech()` のまま) |
| B0 | firefox-wasm の試作 (J11) | — | ✅ 2026-11-20 (5 項目すべて通った。`firefox-wasm-spike-2026-11-20.md`、`7e663eb7`。gecko.js の tarball だけで足りる・env 無しの `evalChrome` はページの中で評価される) |
| B1a | ブラウザの土台: 資産 (`assets-dist.py` で gecko.js の tarball を sha256 で固定)・`/browser.html` (COOP/COEP はこのページだけ)・BroadcastChannel の取り次ぎ・WISP の口 | B0 | ✅ 2026-11-20 (`browser-b1a-2026-11-20.md`。headless Chrome の通しと、wisp-js の client での口の通しが通った。fs 本体を起動しての通しは未) |
| B1b | 道具 7 つを画面で実行する配線とカード (「ブラウザを開く」) | B1a, C2, C3 | ✅ 2026-11-20 (`browser-b1b-2026-11-20.md`。HostTools の 1 つにして、画面が取って答える。試験は通ったが、本物の fs と gecko.js をつないだ実ブラウザの通しは未。`setup/host/10-settings.sh` の 1 行は C7 待ち) |
| C11 | `ai-chat-base` と rag-core の重複を寄せる (J3) | C2 | ✅ (prs/ai-chat-move-back-c11-2026-11-20.md。converter・converter_sandbox・process は別コミットで寄せ、差の表を prs に書いた。`ai-chat-base` は egress_proxy・mcp_confine・source_tokens が残るので消さない。`/run` の覆いの root 試験は dev で未確認) |
| C11b | C11 で残った 2 つ: 網のある変換器 (yt-dlp) も `/run` を覆う (名前解決の 1 ファイルだけ戻す)・stdio の MCP サーバーの家・取り合いの置き場・nft の規則をインストーラが作る | C11 | ✅ (prs/ai-chat-move-back-c11b-2026-11-21.md。rag-core・ai-chat-base・ai-harness の試験とセットアップの試験は通った。root が要る `/run` の試験と、実機の MCP の起動は dev で未確認) |
| C12 | 文書: `CLAUDE.md` の「AI との境目」・`docs/AI_Chat.md`・`docs/ai-features.md`・`docs/setup.md`。ai-chat の方針の残りの扱い (J15) | C2〜 ✅ (prs/ai-chat-move-back-c12-2026-11-20.md。残りは ai-chat-leftovers-2026-11-20.md) |
| C13 | dev に載せる (DB の作り直し 1 回)・`/system/services` から ai-chat の行が消える | C7, C8 | ✅ 2026-11-21 (prs/ai-chat-move-back-c13-2026-11-21.md。dev と demo に載せ、確かめ a〜f が通った。ただし dev の run_code は gVisor 20261116 が入れ子の LXD で動かず、前の版に固定して通した: research/done/gvisor-20261116-in-lxd-2026-11-21.md) |
| C13b | C13 の残り 3 つ: gVisor を 20261109 に固定して入れる・画面のビルドの失敗でインストーラが止まる・stdio の MCP の実機の確認 | C13 | ✅ 2026-11-21 (prs/ai-chat-move-back-c13b-2026-11-21.md。dev と demo にインストーラを流し直し、runsc 20261109.0 で docker run が通る) |
| C14 | 利用者に知らせて: ai-chat のアーカイブ・ai-chat-dev の撤去・issue #1 を閉じる | C13 | ✅ 2026-11-21 (利用者の許可で、issue #1 を RAG-System 側で済ませた旨の文を付けて閉じ、sskrc/ai-chat をアーカイブし、LXD のコンテナ ai-chat-dev を消した。ホストの写し `~/ai-chat-dev-2026-11-14-clean` はコンテナが読んでいただけで、残してある) |
