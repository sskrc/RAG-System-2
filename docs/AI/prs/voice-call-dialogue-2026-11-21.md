# 通話の画面を全二重の音声対話につなぐ (2026-11-21)

方針: [voice-call-dialogue-2026-11-21.md](../plan/done/voice-call-dialogue-2026-11-21.md)。残り: [voice-call-dialogue-remaining-2026-11-21.md](../plan/open/voice-call-dialogue-remaining-2026-11-21.md)。AI-Router 側は `dialogue-haru-2026-11-21.md` と `haru-server.md` (向こうのリポジトリの `docs/`)。モデルを動かすバックエンドは `sskrc/haru-server`。

利用者の言葉: 「Haru-4B を対話モードでは使いたい」。

## 変えたこと

AI-Router が `dialogue` の種類を出すとき、チャットの通話の画面が、文字起こし・チャット・読み上げの 3 段でなく、全二重の speech-to-speech のモデル (Haru-4B) と直接話す。出さないとき (または `ai_chat_dialogue_enabled = false`) は、今までの通話のまま。

### バックエンド

- **経路** `GET /api/fs/ai/chat/sessions/:session_id/dialogue` (WebSocket、`api/ai_chat_dialogue.rs`)。同じオリジンの層 (`require_same_origin`)・`AuthUid` (無認証でも通る)・会話の持ち主だけ (他人の会話は 404 `session_not_found`)・1 人 1 本 (429)・出していないときは 503。ログアウト・無認証が有効になる・タブが閉じるで終わる (ターンと同じ `bind_to_login` → `bind_turn_to_session`)。最大のメッセージは 64 KiB。
- **中継の核** `ai_chat/dialogue.rs`。チャンネルの上で書き、WebSocket なしで試せる。ブラウザの最初のメッセージ `{"type":"start","language":"ja"}` を 10 秒待ち (`language` は省略可、モデルの 9 言語のどれか。既定は日本語)、`card` を設定から作って `RouterClient::dialogue` を `LeaseClass::Interactive` で開く (`router_line` を通すので `X-AI-End-User` が付く)。`wait`・`ready`・`text`・`error`・`end` と 6,400 バイトの枠を**そのまま**両方向に流す。枠の長さが違う・最初が `start` でない・途中のその他の指示は `error` (`invalid`) で閉じる。AI-Router が開けなかったときは、その code を `busy`・`model_down`・`not_allowed`・`engine_failed` に直してページに伝える。
- **会話への保存**: モデルの `text` をつなげ、終わったとき (どんな終わり方でも。ソケットを閉じる前に) 会話に 1 つの答えとして書く。前に隠しのユーザーの行 (「(音声通話)」。モデルには「利用者は音声で通話した。声は文字にされていない」と読める `model_content`) を置き、答えの行の `row_id` は `dialogue`。モデルが何も言わなければ何も書かない。
- **設定** (`core/src/settings.rs` の `settings!`・`settings_table`・`settings-reference.toml`・`settings.generated.ts`): `ai_chat_dialogue_enabled` (既定 true)・`_persona`・`_name`・`_gender` (female/male/空)・`_backchannel` (low/mid/high/空)・`_relationship`・`_situation`・`_voice` (空で既定の声)。文字は 1,000 文字まで (声は 64) の検査が付き、1 つの悪い値が全部の通話を止めない。既定は日本語の親しい話し相手。
- **`/ai/status` に `dialogue: bool`** (`ai_host_contract::AiStatus`、生成の型 `chatApi.generated.ts`、鍵の集合の試験)。
- 試験の補助: `services/fake_router.rs` に `/v1/dialogue` (本物の WebSocket。`wait`・`ready`・枠 0・枠ごとの枠と文字・`end`)。ガード 2 つに新しいファイルを足した (`lib.rs` の `FILES`・`turns/mod.rs` の「チャットの外は利用者の名で AI-Router に頼む」の許可)。

### フロントエンド

- `chat/dialogueFrames.ts` (純): `FrameChopper` がどんな大きさの入力も、ちょうど 3,200 サンプルの PCM16LE (6,400 バイト) に切る (範囲外はクリップ)。`dialogueCapture.worklet.ts` がそれを持つ AudioWorklet (`?worker&url`、FM のものと同じ読み込み。CSP は `script-src 'self'` のまま)。
- `chat/dialogueSession.ts` (純): 通話の状態機械 (`connecting`・`waiting`・`loading`・`live`、失敗の code の表、文字の字幕は最後の 240 文字)。
- `chat/dialogueCall.ts`: 24 kHz の `AudioContext` (作れなければ `unsupported`)・`getUserMedia` (echoCancellation・noiseSuppression・autoGainControl)・WebSocket・再生 (`AudioBufferSource` を文脈の時計に順に並べる)。マイクの枠は `ready` のあとだけ送る。利用者が終えると `end` を送り、サーバーが会話に書いて閉じるのを待つ (5 秒で打ち切る)。
- `chat/useDialogueCall.ts`: 上の 2 つをつなぐ。通話が閉じたら `thread.reloadConversation()` で会話を読み直す (残した答えが出る)。別の会話を開いたら通話を終える。使わない間は何も開かない。
- 通話ボタン (`ComposerSendButton`) は、`status.dialogue` が true なら `voice_input`・`speech_output` が無くても出て、対話の通話を始める。マイクの使えるかの確認 (安全な接続・録音の有無) は今のまま。`VoiceCallView` は `dialogue` が渡されると、カメラ・画面共有・声・モデルと考えるの操作を出さず、順番待ち (「順番待ち (前に n 件)」)・「モデル読み込み中」・字幕・状態の円・「声は文字にならず、道具もファイル検索も使わない」の 1 行を出す。吹き出しは `row_id` が `dialogue` の答えに「音声通話 (対話モデル)」と出す。
- 失敗は `chat.voiceChat.dialogue.failures.*` (busy・model_down・no_voice・not_allowed・engine_failed・timeout・invalid・unauthorized・microphone・unsupported・unreachable・unavailable と、上限・無音で終わったときの 2 つ)。ja / en。
- 管理者の設定の画面「チャット」の節に「音声の対話モード」の部を足した (有効・人格・名前・性別・相づち・関係・場面・声)。
- 経路は `routes.ts` の `aiChatDialogue`。トランスポートに任意の `dialogueSocketUrl` (RAG-System のものが同じオリジンの `ws:`/`wss:` を作る)。

## 試験

- バックエンド (`cargo test -p fs --lib`): `ai_chat::dialogue::tests` 5 本 (偽のルーターで `start` → `wait` → `ready` → 枠 0 → 枠と文字の往復 → `end` → 会話に隠しの行 + 答え・履歴が user/assistant の組・ルーターが card を設定から受け取りページの `card` を使わない・`interactive` と `rag-user-<uid>`、短い枠で閉じる、最初が `start` でない、他人の会話・二重・設定 off・行なしの拒否、既定の card を AI-Router が受け取れる)・`/ai/status` の鍵の集合。fs の lib は全部 (1,527 本) 通った。
- フロント: `dialogueFrames.test.ts` (1・127・128・素数・1 枠より大きい入力の切り分け、クリップ、戻し)・`dialogueSession.test.ts`・`chat`・`lib/api` の契約・`RagSystemChat`・設定の画面・`src/__tests__` の番人。型 (`tsc -p tsconfig.app.json --noEmit`)・eslint は通る。
- `rag-core` のうち `setup_script` の Caddy の 2 本 (`/browser*` の handle)、`src/__tests__` の `e2eLibCopy`・`unusedExports` (`SOURCE_OFFER_PATH`)・`cssModules` (`McpServersPart`) は落ちているが、どれもこの変更が触らない所 (Caddy の生成・FM の表記・MCP の画面の CSS・e2e の写し) で、HEAD での確認はしていない。

## 行っていないこと

[remaining](../plan/open/voice-call-dialogue-remaining-2026-11-21.md) のとおり。実機 (マイク・Web Audio の実際の音・Firefox の 24 kHz の MediaStream) は確かめていない。`other_name` は渡さない。AI-Router の版の固定は親が行う (`vendor/ai-router-crates/ai-router` は、このリポジトリの作業用の複製では `~/Desktop/ai-router` への symlink)。
