# dev の実機で見つかった、チャットの不具合 (S4 の調査、2026-11-14)

[ai-chat-dev-s4-2026-11-14.md](../../prs/ai-chat-dev-s4-2026-11-14.md) (チャットサーバーへつなぎ替えたチャットを dev の実機で確かめた記録) で見つけた不具合です。どれも直していません。確かめた構成は、`rag-system-dev` (`59f93018`)・`ai-chat-dev` (ai-chat `0083401`)・`ai-router-dev` (0.3.0) で、モデルは `dev-qwen3` (`qwen3:1.7b`)、利用者は無認証の dev の uid 1000 です。項目の (a)〜(j) は、その記録の節です。

重さの順は 1・3・2・4・5 です。1 と 3 が入るまで、dev のチャットは利用者が試せる形になっていません。1 と 4 は ai-chat (`sskrc/ai-chat`) の側で、そちらの `docs/AI/research/open/host-read-cards-s4-2026-11-14.md` に同じ事実を書きました。

## 1. 読むツールの結果の本文がモデルに届かない (重い・ai-chat と RAG-System の間)

- **見え方**: 「`/s4-check` の中身を一覧して」→ カードを承認する (またはフルアクセス) → モデルは、無いファイルの名前 (`check.txt`・`check2.txt`…) を答える。1 件ずつ確認のときは、モデルが同じ `list_files` をもう一度呼び、カードが繰り返し出る。
- **再現**: AI-Router の接続のモデルで、`list_files` か `read_file` を呼ばせる。許可の形 (承認・「常に許可」・フルアクセス) によらない。
- **証拠**: フルアクセスの `tool_result` の `content` は `[executed without confirmation: full_access] {"action":"list_files","status":"executed"}` で、同じ出来事の `operation_result.raw.files` には 5 行ある。承認の道の会話の記録 (`ai_chat_messages.transcript`) の `tool` のメッセージは `結果: {"action":"read_file","source_count":1,"status":"executed"}`。
- **原因 (コードから読んだ)**: 読み取りを確かめる接続では、アプリの読むツール (`approval: none`・`reads: true`) もカードになり、実行はカードの道 (`ai-harness` の `execute_host_operation`) を通る。そこで `ai_host_contract::contract::approved_outcome` は、`Done` に `data` があると `data` だけをカードの結果にし、`content` (モデルが読む本文) を捨てる。RAG-System の読むツールは `data` に画面の欄 (`raw`・`source_count`・`file_count`) を入れるので、いつもこの枝に当たる。続く `outcome_for_model` が `raw` も落とす。`copy_to_chat` は、渡したファイルの行が `data` に足されるので届く。
- 接続の `confirm_reads` を切れば通らない道のはずだが、確かめていない (インストーラの書く接続は `AI_CHAT_EXTRA_TOML` から変えられない)。

## 2. `save_chat_files` のカードは実行できない (重い・RAG-System)

- **見え方**: 「チャットのファイルを保存」のカードで「実行」を押すと失敗する。
- **再現**: 会話のファイルがある会話で、`save_chat_files` を `{"ids": ["<id>"], "parent_path": "<フォルダ>"}` で呼ばせ、カードを承認する。
- **証拠**: `POST /api/fs/ai/operations/execute` が `400 {"error":"bad_request","message":"files is required"}`。チャットサーバーの `decisions` の道でも、ログに `AI chat: a card the chat server ran failed error="files is required"`。
- **原因 (コードから読んだ)**: `ai_chat/fs_host.rs` の `operation_of` は、`execute` の操作の引数に、モデルが書いた引数 (`ids`) を入れる。`save_files.rs` の `execute_save_chat_files` が読むのは、`preview` が作った引数 (`files`: id と名前の組) で、形が違う。ほかの変える道具は、モデルの引数と操作の引数が同じ形なので通る。`preview` が引数を作り替える道具が、ほかに無いかも見る。
- 失敗した後の続きのターンの扱い (カードが戻るか) は、見ていない。

## 3. dev の画面 (Vite) で、チャットのタブが開かない (重い・dev だけ)

- **見え方**: `http://100.89.33.65:28080/chat` が、誤りの枠 (「再試行」「詳細を表示」) になる。エクスプローラーと設定は開く。
- **証拠**: コンソールの `SyntaxError: The requested module '/@fs/opt/rag-system/node_modules/.pnpm/style-to-js@1.1.21/node_modules/style-to-js/cjs/index.js' does not provide an export named 'default'` と `[ErrorBoundary:tab:chat]`。Vite の依存のキャッシュを消して作り直しても同じ。キャッシュの印が 11-13 22:28 (S2 の反映) のものだったので、その時からのもの (S2・S3 は実物の画面を開いていない)。
- **原因 (見当)**: `react-markdown` を読むのは `@sskrc/ui-kit` の `src/markdown/*.tsx` (パッケージの中の TypeScript の原本) で、アプリ自身の依存ではなくなった。Vite は `node_modules` の中の原本から読まれる依存を先に束ねないので、`hast-util-to-jsx-runtime` が読む CommonJS の `style-to-js` が、そのままブラウザに出る。
- 本番のビルド (rollup) には関係しない。`rag-system-dev` で利用者が試すのは Vite の画面なので、**今の dev では、利用者はチャットを開けない**。

## 4. 画像を読めない行で `video_frames` を呼ぶと、ターンが誤りで終わる (中・ai-chat)

- **再現**: `dev-qwen3` (`images: false`) で、動画を `copy_to_chat` してから `video_frames` を呼ばせる。
- **証拠**: `tool_result` は「切り出したフレーム: 1.0 秒 (77403 bytes) chat:file_…」で、その次の歩みが `(エラー: AI-Router refused the step: HTTP 400 images_not_supported)`。フレームのファイルは会話に残る。
- 道具の説明は「(画像を読めるモデルだけ)」と言うが、読めない行にも道具が出て、画像がモデルへの要求に付く。`view_image` も同じ形のはず (見ていない)。

## 5. `rag-backend` を再起動すると、走っていたターンの本文が消え、チャットサーバーの側は走り続ける (中・RAG-System)

- **証拠**: 記録の (g) の 3 行目。画面には 3 万バイトの出来事が流れていたが、再起動の後の記録は 0 文字の `stopped`。チャットサーバーの側は、モデルが終わるまで約 1 分走った。
- 走り続けるターンは、利用者ごとの同時数 (`concurrency_per_user` 2) を塞ぐ。起動の時に、止めた印を付けたターンをチャットサーバーにも止めさせる手段は、今は無い (短いトークンはメモリだけで、再起動で忘れる。アプリのトークンで `end_user` の短いトークンを取り消す道はある)。

## 気づいたこと (軽い)

- **dev の既定のモデルは答えない。** 既定の行 `6600b5867acd` (`gemma4:e4b`) は ai-router-dev にモデルが無く、画面の新しい会話は `(エラー: AI-Router refused the step: HTTP 502 upstream_error)` になる (英語の文がそのまま出る。S3 の V1 の「英語固定の文」)。dev で試すときは、モデルを `dev-qwen3` に替える。
- **設定の画面の AI-Router の節で、種類 `search` の名前が訳されていない** (S2 で増えた種類。画面)。
- **`media_transcript` の失敗の理由が伝わらない。** 音声の無い動画は「AI-Router でできませんでした (upstream_error)」だけ。
- **`run_code` の説明に、置き場のパスの話が残っている** (「input_files に / から始まる path」)。チャットサーバーの `run_code` が読めるのは会話のファイル (`chat:<id>`) で、フォルダのファイルは `copy_to_chat` を通す。モデルを誤らせる (ai-chat。パスを渡したときの振る舞いは見ていない)。
- **小さなモデルが、頼んだ道具の代わりに `search_rag` を呼ぶ・root のファイルを `~/名前` と書く・答えも呼び出しも無いまま終わる。** どれも `qwen3:1.7b` の側。長い文を頼むと同じ文を繰り返して止まらないことがあり (280 秒・3 万字)、その間「止める」は効いた。
- **`write_file`・`edit_file_replace` の「常に許可」は行ごと** (記録の (b) の鍵)。意図どおりかは親の判断。
- **読むツールのカードの「実行」の答えは `{"deferred": true, "status": "approved"}`** で、画面のカードは「実行済み」になるが、動くのは続きのターンの中 (取り決めどおり)。
- **`scripts/check-code-doc-refs.py` が HEAD (`59f93018`) で落ちる** (11 件。`apps/backend-rs/src/ai_chat/` と `services/chat_server/` のコメントが `docs/chat-protocol.md` を指すが、それは ai-chat のリポジトリの文書)。この段はコードを変えていない。S3 の記録は「通る」と書いている。
