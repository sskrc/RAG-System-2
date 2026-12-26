# dev の実機で見つかった、チャットの不具合の残り (S4 の調査から分けた、2026-11-14)

> **2026-11-24 に done へ** (`open-docs-cleanup-2026-11-24.md`、利用者の指示「今の状態が正しい・必要なものだけ・利用者の操作が要るものだけ残す」): 1 は契約の `approved_outcome` で直った (`chat-product-split-fx2-2026-11-14.md`)。4 は、画像を読めない行には画像を送らず文で伝える形になった (`agent_step.rs`)。「ai-chat の側に送るもの」は、チャットがこのリポジトリに戻って送り先が無くなった。


[ai-chat-dev-s4-findings-2026-11-14.md](../done/ai-chat-dev-s4-findings-2026-11-14.md) から、RAG-System の側で直した分 (2・3・5 と軽いもの) を [ai-chat-s4-fixes-2026-11-14.md](../../prs/ai-chat-s4-fixes-2026-11-14.md) に移し、残りをここに分けました。残りは **ai-chat (`sskrc/ai-chat`) の側**で、別の子が ai-chat で直しています。そちらの `docs/AI/research/open/host-read-cards-s4-2026-11-14.md` に同じ事実があります。直し終わったら、dev の実機で確かめ直してから、この文書を `done/` に移します。

## 1. 読むツールの結果の本文がモデルに届かない (重い・ai-chat)

- **見え方**: 「`/s4-check` の中身を一覧して」→ カードを承認する (またはフルアクセス) → モデルは、無いファイルの名前を答える。1 件ずつ確認のときは、モデルが同じ `list_files` をもう一度呼び、カードが繰り返し出る。
- **証拠**: フルアクセスの `tool_result` の `content` は `[executed without confirmation: full_access] {"action":"list_files","status":"executed"}` で、同じ出来事の `operation_result.raw.files` には 5 行ある。
- **原因 (コードから読んだ)**: 読み取りを確かめる接続では、アプリの読むツールもカードになり、実行はカードの道 (`ai-harness` の `execute_host_operation`) を通る。そこで `ai_host_contract::contract::approved_outcome` は、`Done` に `data` があると `data` だけをカードの結果にし、`content` (モデルが読む本文) を捨てる。続く `outcome_for_model` が `raw` も落とす。RAG-System の読むツールは `data` に画面の欄を入れるので、いつもこの枝に当たる。
- RAG-System の側で直せることは無い (`HostToolOutcome::Done` の `content` と `data` の渡し方は取り決めどおり)。

## 4. 画像を読めない行で `video_frames` を呼ぶと、ターンが誤りで終わる (中・ai-chat)

- **再現**: `dev-qwen3` (`images: false`) で、動画を `copy_to_chat` してから `video_frames` を呼ばせる。
- **証拠**: `tool_result` は「切り出したフレーム: 1.0 秒 …」で、その次の歩みが `(エラー: AI-Router refused the step: HTTP 400 images_not_supported)`。
- 道具の説明は「(画像を読めるモデルだけ)」と言うが、読めない行にも道具が出て、画像がモデルへの要求に付く。`view_image` も同じ形のはず (見ていない)。

## ai-chat の側に送るもの (FX3 で見つけたもの)

- **`run_code` の説明に、置き場のパスの話が残っている**: `input_files` を「`/` から始まる path (この会話のファイルは `chat:<id>`)」と説明するのは ai-chat の `harness/src/schema.rs` (33 行あたり) で、チャットサーバーは RAG-System のフォルダを開けない。RAG-System の側は、プロンプトの規則 (`chat_turn.rs` の `base_rules`) と `copy_to_chat` の案内で「フォルダのファイルは先に `copy_to_chat`」と言うようにした。道具の説明そのものは ai-chat のもの。
- **`media_transcript` の失敗が理由を伝えない**: 音声の無い動画で「AI-Router でできませんでした (upstream_error)」だけが返る (ai-chat の `server/src/turns/services.rs` の 94 行あたり)。RAG-System の側は、会話のファイルを読んだときの案内で「音声がありません」と言うようにした (`chat_files::media_pointer`)。チャットサーバーの `media_transcript` の答えは、ai-chat か AI-Router で理由を言う必要がある。

## 気づいたこと (軽い・どちらも直さない)

- **dev の既定のモデルは答えない。** 既定の行 `6600b5867acd` (`gemma4:e4b`) は example-ai-router にモデルが無く、画面の新しい会話は `(エラー: AI-Router refused the step: HTTP 502 upstream_error)` になる (英語の文がそのまま出る。S3 の V1 の「英語固定の文」)。dev で試すときは、モデルを `dev-qwen3` に替える。
- **小さなモデルが、頼んだ道具の代わりに `search_rag` を呼ぶ・root のファイルを `~/名前` と書く・答えも呼び出しも無いまま終わる。** どれも `qwen3:1.7b` の側。
- **読むツールのカードの「実行」の答えは `{"deferred": true, "status": "approved"}`** で、画面のカードは「実行済み」になるが、動くのは続きのターンの中 (取り決めどおり)。
