# dev の実機で見つかった、チャットの不具合 (S4 の調査、2026-11-14)

[ai-chat-dev-s4-2026-11-14.md](../../prs/ai-chat-dev-s4-2026-11-14.md) (チャットサーバーへつなぎ替えたチャットを dev の実機で確かめた記録) で見つけた不具合です。このうち RAG-System の側のもの (2・3・5 と軽いもの) は [ai-chat-s4-fixes-2026-11-14.md](../../prs/ai-chat-s4-fixes-2026-11-14.md) で直しました。ai-chat の側 (1・4 と、軽いものの ai-chat の持ち分) は [ai-chat-dev-s4-findings-remaining-2026-11-14.md](../open/ai-chat-dev-s4-findings-remaining-2026-11-14.md) に分けました。確かめた構成は、`rag-system-dev` (`59f93018`)・`ai-chat-dev` (ai-chat `0083401`)・`ai-router-dev` (0.3.0) で、モデルは `dev-qwen3` (`qwen3:1.7b`)、利用者は無認証の dev の uid 1000 です。項目の (a)〜(j) は、その記録の節です。

重さの順は 1・3・2・4・5 です。1 と 3 が入るまで、dev のチャットは利用者が試せる形になっていません。1 と 4 は ai-chat (`sskrc/ai-chat`) の側で、そちらの `docs/AI/research/open/host-read-cards-s4-2026-11-14.md` に同じ事実を書きました。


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


## 5. `rag-backend` を再起動すると、走っていたターンの本文が消え、チャットサーバーの側は走り続ける (中・RAG-System)

- **証拠**: 記録の (g) の 3 行目。画面には 3 万バイトの出来事が流れていたが、再起動の後の記録は 0 文字の `stopped`。チャットサーバーの側は、モデルが終わるまで約 1 分走った。
- 走り続けるターンは、利用者ごとの同時数 (`concurrency_per_user` 2) を塞ぐ。起動の時に、止めた印を付けたターンをチャットサーバーにも止めさせる手段は、今は無い (短いトークンはメモリだけで、再起動で忘れる。アプリのトークンで `end_user` の短いトークンを取り消す道はある)。


## 気づいたこと (軽い)

- **設定の画面の AI-Router の節で、種類 `search` の名前が訳されていない** (S2 で増えた種類。画面)。
- **`media_transcript` の失敗の理由が伝わらない。** 音声の無い動画は「AI-Router でできませんでした (upstream_error)」だけ。(RAG-System の側の持ち分は直した。ai-chat の側は残りの文書)
- **`run_code` の説明に、置き場のパスの話が残っている。** (RAG-System の側の規則は直した。道具の説明は ai-chat のもので、残りの文書)
- **`write_file`・`edit_file_replace` の「常に許可」は行ごと** (記録の (b) の鍵)。意図どおりかは親の判断。
- **`scripts/check-code-doc-refs.py` が HEAD (`59f93018`) で落ちる** (11 件。`apps/backend-rs/src/ai_chat/` と `services/chat_server/` のコメントが `docs/chat-protocol.md` を指すが、それは ai-chat のリポジトリの文書)。この段はコードを変えていない。S3 の記録は「通る」と書いている。
