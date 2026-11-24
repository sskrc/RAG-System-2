# ai-chat を戻す 段 C4b: エンジンの作り直しと状態の表示 (2026-11-20)

方針: [ai-chat-move-back-2026-11-20.md](../plan/done/ai-chat-move-back-2026-11-20.md) の段 C4b。C4 の記録は [ai-chat-settings-ui-2026-11-20.md](ai-chat-settings-ui-2026-11-20.md)。

## 変えたこと

- **再起動なしの作り直し**: 設定の保存の後始末 `api::config::apply_changes` (変わったキーを `changed_from` で見る今の仕掛け) が、`ai_chat_` で始まるキーの変化を見つけたら `ServerState::replace_engine` を呼ぶ。`ServerState` のエンジンは `OnceLock` から `Mutex` の枠になり、新しいエンジンを作って枠を替える。最初の呼び出しがまだエンジンを作っていなければ何もしない (その最初のエンジンが今の設定で作られる)。新しいエンジンが作れないときは古いのを残す。
- **古いエンジン**: `Engine::retire`。背景のタスク (カードとファイルの掃除・15 秒の巡回・サンドボックスの見張り) は `CancellationToken` ですぐ終わる。走っているターンは古いエンジンを持ったまま最後まで走り (ターンは呼び出しの時点の `ServerChat` のエンジンを使う)、ターンが 0 になってから (遅くとも 30 分で) MCP の接続を `McpHost::close_all` で閉じる。`close_all` と `Turns::running` は試験専用をやめた。
- **状態の口**: 管理者の `GET /api/fs/ai/chat/engine` (`ai_chat/engine_status.rs`)。MCP のサーバーごとに `connected` / `failed` / `pending`・ツールの数・失敗の文 (サーバーが言ったまま)、外部 API ごとに `up` / `down` / `refused` / `unknown` と最後に確かめた時刻・モデルの数。**何も問い合わせない**: MCP は `McpHost` が持つ一覧 (`status` は掃引を背景で始めるだけ)、外部 API は `Turns::round_externals` の 15 秒の巡回の結果を読む。API は文でなくコードを返し、画面が言葉にする (失敗の生の文だけは詳しくとして添える)。型は `api.generated.ts` に生成。
- **画面**: 設定画面のチャットの節が 15 秒ごとに口を読み、外部 API と MCP の各行に状態を出す (失敗は赤字で「つながりません (生の文)」)。節の頭の注意書きを「保存すると作り直される。走っているターンは古い設定のまま最後まで動く」に替えた。
- **run_code の既定を true に** (ai-chat では既定が有効だった): `settings.rs`・`setup/host/10-settings.sh`・`65-code-sandbox.sh` の `:-true`・文書 (settings-reference・setup・AI_Chat)。試験は、仲立ち無しの描画に `AI_CHAT_CODE_SANDBOX = "false"` を付ける。**`units_that_share_a_user_do_not_see_each_other_in_proc` の root の許可の名簿に `ai-chat-sandbox-broker.service` を足した** (既定で入るため。Docker を操作する root のユニット。PID の隔離をかけるかは別に判断してよい)。

## 試験

- `ai_chat::engine_status::tests`: 設定を変えて `replace_engine` すると別のエンジンになり、新しい接続・MCP が状態に並ぶ (`pending`・`unknown`)。古いのは `retire` できる。
- fs の `ai_chat`・`api::config`・`settings`・`the_frontend_types`・`route` (289+70 件)、rag-core の `setup`・`settings` (46 件)、画面の vitest (Config・lib/api・locales) は通る。tsc・eslint は触ったところで 0 件 (abcjs が無い落ちは環境)。

## 行っていないこと

- 実機 (dev) での確認: 本物の MCP につないだ状態表示、走っているターンの途中の保存。
- 失敗の文の日本語化は MCP では行っていない (コードは `failed` だけ。理由はサーバーの生の文)。
- `ai_chat_` のうちエンジンが読まないもの (例: `ai_chat_files_max_bytes_per_user`) の変更でも作り直す (MCP の接続が切れて次の呼び出しで張り直される)。
