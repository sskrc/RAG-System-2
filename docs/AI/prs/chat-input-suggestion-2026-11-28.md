# チャットの入力欄に次の入力の候補を薄く出す (2026-11-28)

方針: `chat-input-suggestion-2026-11-28.md` (plan)。コミット `57242e51` と、見直しの `2c3c9d97`。

## 変えたこと

Claude Code と同じく、答えが終わると、次に打ちそうな 1 行を空の入力欄に薄く出し、Tab で入れられるようにした。

### サーバー

- `POST /api/fs/ai/chat/sessions/:session_id/suggestion` を足した (`api/ai_chat_suggestion.rs`)。答えは `{"suggestion": string | null}`。
  - 持ち主でない会話は 404。
  - 見える最後の発言が、正常に終わった (`complete`) モデルの答えのときだけモデルを呼ぶ。止めた・失敗した答えのあとは `null`。
  - まだ `streaming` と読める答えは、200 ms ずつ 10 回まで待つ (ストリームが閉じた直後に頼まれるため)。
- 頼み方と答えの整え方は `services/prompt_suggestion.rs`。
  - 最後の 6 発言の見える本文 (それぞれ 1,500 字まで) を送る。隠れた発言 (カードの続き)・添付の中身・道具の記録は送らない。
  - `RouterClient::chat` を `user_job` のクラスで、考えない・温度 0.3 で呼ぶ。20 秒で切る。
  - 答えは 1 行目だけを使う。`</think>` までの考えた跡・「User:」「ユーザー:」などの名乗り・全体を囲む引用符を外す。空か 120 字を超えるものは出さない。
  - 失敗はすべて `null` (画面はふだんの placeholder のまま)。
- 会話の見える末尾を読む `AiChatStore::shown_tail` を足した。

### 用途の割り当て

- `Purpose::PromptSuggestion` と `AiAssignments.prompt_suggestion` を足した。
- 既定は字幕の翻訳と同じく、この側のネットワークの行 (チャットの既定が手元の行ならそれ)。会話を頼まれずに外の API へ送らない。毎ターンの課金も増やさない。
- 空のリストは「使わない」(キャプションと同じ)。設定画面の「何に使うか」に「入力の候補」の行と説明を足した。
- `settings.generated.ts` を生成し直した。

### 画面

- `usePromptSuggestion` を足した。この画面で読んでいたターンが終わったとき (`loading` が true → false) に 1 回だけ頼む。会話を開いただけでは頼まない。
- ターンの開始・会話の切り替え・候補を入れたときに消す。会話を替えたら頼んでいた分は中止し、遅れて届いても出さない。
- `ChatComposer` は、入力欄が空・添付なし・ターンが走っていないときだけ、候補を placeholder に出す。下の列に「Tab」のチップ (押せるボタン、aria-label + title) を出す。
- Tab・→ で入る (`editText`、カーソルは末尾)。IME の変換中・修飾キー付き・候補が無いときは、Tab を奪わない。
- `ChatTransport.suggestNext` (任意) を足し、`ragChatTransport` で実装した。経路は `routes.aiChatSessionSuggestion`。

## 試験

- `cargo test -p fs -p rag-core --lib`: 1596 件・329 件通る。足した試験は次のとおり。
  - `prompt_suggestion` の 3 件 (正常に終わった答えだけ・順と切り詰め・1 行への整え)。
  - `ai_chat_suggestion` の 2 件 (手元の行で頼む・`user_job`・考えない・隠れた発言を送らない・他人の会話は 404。止めた答えのあとと「使わない」では呼ばない)。
  - 割り当ての既定と「使わない」。
- `cargo clippy -p fs -p rag-core --all-targets`: 警告 0。
- vitest 全体: 3949 件中、落ちたのは `unusedExports` の 1 件だけ。この変更の外のもの (`chatStreamEvents.ts: joinGeneration`・`gerberStack.ts: OUTLINE_GAP_MM`)。足した試験は `promptSuggestion.test.tsx` の 6 件 (ターンの終わりにだけ頼む・会話を替えたら捨てる・入れたら消える・Tab/→/チップで入る・変換中と Shift と入力ありでは Tab を奪わない・答えの途中は出さない)。
- `tsc -p tsconfig.app.json --noEmit`: 通る。

## dev に入れた (2026-11-28)

- `57242e51` を `git archive` で dev の `clean-src` に置いた (`vendor/ai-router-crates` も一緒に送った)。`rag-dev-build` で `cargo build --release --locked --workspace --bins` を組んだ (3 分 11 秒、`RAG_BUILD_DIRTY=0`)。
- 走っているターンが 0 件なのを確かめてから、`rag-backend`・`rag-index-worker` を再起動した。再起動の回数は 0。
- 画面は Vite の dev サーバー (作業ツリーのバインドマウント) なので、そのまま入っている。
- サーバーと同じ頼み方で、AI-Router の手元の行に 3 つの会話を送った。会話は作り物。

  | モデル | 時間 | 候補 |
  | --- | --- | --- |
  | Inkling-2Mini (既定になる行) | 13.1 秒 (読み込み込み)・0.9 秒・0.6 秒 | 「そのコードでエラーが出ます。どう直せばいいですか?」「清水寺の見学時間や混雑状況をもう少し詳しくしてくれませんか？」「What if I want to keep the commit but change its message?」 |
  | Gemma4-E4B | 7.1 秒 (読み込み込み)・0.1 秒・0.1 秒 | 「ありがとう！試してみるね」「もっと詳しく教えて」「Got it, thanks!」 |

  どれも利用者の言葉で、会話の言語に合っていた。

## 見直しで直したこと (`2c3c9d97`)

- **答えた行で頼む**。割り当てが無いときは、最後の答えを書いた行 (`row_id`) がこの側のネットワークの行で、答えるならその行に頼む。
  - きっかけは dev での測定。同じ GPU の行どうしは、互いを追い出して読み込み直していた。

    | 順 | 時間 |
    | --- | --- |
    | qwen3.8-27b → Inkling-2Mini → qwen3.8-27b | 29.5 秒 (初回)・10.6 秒・0.3 秒 (別の GPU、追い出されない) |
    | Gemma4-12B → Inkling-2Mini → Gemma4-12B | 7.6 秒・10.6 秒・4.9 秒 (互いに読み込み直し) |

  - 固定の既定の行だと、利用者のモデルが毎回の答えのあとに追い出されることがあった。答えた行なら読み込み済みで、会話も同じ所に留まる。
  - 管理者が選んだ行があればそれ、外の API やもう無い行なら今までの既定。`AiChatStore::shown_tail` は `ShownMessage` (`row_id` 付き) を返すようにした。
- **最後まで読んだターンのあとだけ頼む**。`loading` は、止めた・編集した・会話を離れたときも false になり、そのたびに頼んでいた。
  - スレッドに `answered` を足した。送ったターンを最後まで読んだとき、または途中から加わったターンが終わりまで届いたときだけ変わる。
  - カードで止まったターン (`cardWaitsRef`) では変わらない。
  - 通話の中は渡さない (入力欄が隠れている)。
- **長い候補が切れていた**。ブラウザは placeholder を `scrollHeight` に数えない。
  - 候補を文字として入れて測り、すぐ空に戻す。
  - 欄の幅が変わったら測り直す (`ResizeObserver`)。電話の向きや横のチャットの幅が変わったときも、打った文字の高さが合うようになった。
  - 480px 以下の欄では「Tab」の字を隠し、矢印の印だけにする (権限のチップと同じ)。
- e2e の `checks/chat.mjs` に `input-suggestion` を足した。模擬の API で、ビルドした画面を Chrome で動かす。確かめることは次のとおり。
  - 会話を開いただけでは頼まない。
  - 答えのあとに候補が出て、広い画面でも 400px の画面でも欄が候補の全体の高さになる (400px では 3 行)。
  - 「Tab」のチップが画面の中にある。
  - Tab で欄に入り、チップが消える。
  - 頼んだのは 1 回だけ。
- 同じ台本の他の試験 (`stick-to-bottom` ほか) は、送るボタンの探し方 (`_sendButton_`) が古く、この変更の前から `send disabled` で落ちる。この変更とは別の話なので、直していない。
- 試験は次のとおり。
  - `cargo test -p fs -p rag-core --lib`: 1597 件・329 件通る。`the_row_that_answered_guesses_unless_one_is_assigned` を足した。
  - clippy: 警告 0。
  - vitest: `unusedExports` の上の 2 件 (この変更の外) を除いて通る。
  - tsc: 通る。
- dev に `2c3c9d97` を入れ直した (同じ手順、3 分 11 秒)。再起動の回数は 0。

## 残り

ログインした dev の画面で、実際のモデルの候補を目で確かめていない。試験用の管理者 `e2e-admin` のパスワードが、この会話の手元に無かったため。

- サーバーの経路は試験で確かめた。
- 実際のモデルの答えは、同じ頼み方で確かめた。
- 画面は、実際のブラウザで模擬の API を使って確かめた。

demo (`rag-system-demo`) には入れていない。
