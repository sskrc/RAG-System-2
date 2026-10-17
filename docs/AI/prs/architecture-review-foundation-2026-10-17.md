# 設計の監査の土台を入れた (段 F、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 F。
調査: [architecture-review-2026-10-10.md](../research/open/architecture-review-2026-10-10.md)。AR-9・AR-20 は本文から消し、AR-8・AR-38・AR-39・AR-48 は残りだけに書き換えた。

領域ごとの作り直し (段 S 以降) が乗る土台として、エラーの型・スキーマ・タスクの種類・env の読み方を 1 つずつにした。

## 変えたこと

| 段 | AR | コミット | 何をしたか |
| --- | --- | --- | --- |
| F5 | 38・109 | b621198c | エンドポイントの表と並ぶ `*_SERVICE_URL` と `OLLAMA_BASE_URL`、AI の鍵が無いと全権の鍵を使う戻り (Rust と ai-worker)、ブラウザの旧い保存の掃除を消した (旧い LLM の設定と移行は段 U10) |
| F1 | 8 | 9fa61a47・eb27a30c | 文言の部分一致の分岐を型にした (`FsError`・`PhotoStoreError`・7z の `HeaderError`、Qdrant の旧い経路は削除)。失敗した要求の答えを `{"error": <コード>, "message"}` の `AppError` 1 つにし、番人のテストを置いた。フロントの `errors.ts` とモバイルは `message` を読む |
| F2 | 20 | 4a51b22d | 0001〜0009 を `stores/schema/metadata.sql` 1 本に畳み、形の違う DB は開くときに止める。設定の DB も `Database` で `schema/config.sql` を開く。知らない API のパスも `AppError` で答える |
| F3 | 48 | babd87a9 | `TaskKind`・`Stage`・payload の構造体。キューの名前は種類から決まり、モデルの段は `tasks:caption`・`tasks:ocr`・`tasks:transcription` |
| F4 | 39 | 09e6f2e4 | env の読み口の別名を消してテストで禁じ、読めない値は 1 回だけ警告する。config.rs も読み口を通す。whisper.cpp の設定を `WhisperCppParams` 1 つに |
| F6 | 9 | 48eb2864 | コードが指す文書と番号を行き先のあるものに直し (255 か所を prs の文書へ)、`scripts/check-code-doc-refs.py` を CI に入れた |

## 判断したこと

- **API のエラーの形は WebDAV だけが例外。** WebDAV のクライアントはプロトコルの答え方を読むので、共通の関数から受けた `AppError` を `into_parts` で自分の形にする。WOPI のトークンの発行はブラウザの API なので `AppError`、PutFile の 409 (COOLStatusCode) は Collabora が読む WOPI の形として、名前を付けた関数に分けた。ページを返すハンドラ (共有のページ・公開ページ) の失敗も JSON になる。ナビゲーションの失敗を HTML のページにするのは、/share のページを作り直す段 H4 で行う。
- **スキーマの golden の写しは置かなかった。** スキーマのファイルが 1 本になると、写しはその中身の重複になる。代わりに、開くときにファイルのスキーマ (sqlite_master の DDL。コメントと空白は数えない。FTS5 の影の表は除く) を比べて、違えば「消せば作り直す」と言って止める。0001 だけを書き換えた変更が dev の DB に届かず、書き込みのたびに「列が無い」で落ちていた (段 Z で DB を手で直したのはこのため) のを、開く時点で止める。
- **畳んだスキーマが元と同じことは、構造で確かめた。** 9 本を順に当てた DB と新しいファイルだけの DB を、列 (順・型・既定・NOT NULL・主キー)・外部キー・索引・CHECK・ビュー・トリガーで突き合わせ、99 個とも同じだった。
- **`FsError` は common に置いた。** 段 S1 の `fsops` が持つ予定の型だが、ストアとバックエンドも返すので、葉の common に置いた。今はストアの `Box<dyn Error>` に包んで返し、受け手は downcast で見分ける。型をそのまま返すのは、ストアを作り直す段 S。
- **子タスクの結果とチャットのツールの失敗は型にしていない。** 子の結果を型にするのは段 J2 (`StageResult`)、ツールの失敗の「再試行しても無駄か」は段 L7 (`ToolResult`) で、方針の表に書き足した。
- **Qdrant の接続先とデータの場所の env** は、複数のモジュールが読んだまま残した。前者は Qdrant のクライアントを 1 つにする段 L11、後者は設定の表の段 C で直す。

## 段の途中で見つけて直したこと

- 変換器のブローカーの試験が半分ほど落ちた。ブローカーは名前の無い相手に要求を読む前に断って閉じるので、要求を書いている途中の側は「Broken pipe」しか見ず、断りの理由を出せなかった。書き込みに失敗したら、先に届いている断りを読んで返す。
- WOPI の共有の識別子は、パスワードの無い共有なら共有のトークンそのものも受けていた (古いフロントのため)。今のフロントは必ず署名したトークンを取るので、その経路を消した。
- 知らない API のパスと、ルートが受けないメソッドは、axum の空の 404・405 だった。`AppError` で答える。

## dev で確かめたこと

- F5: AI ワーカーが鍵付きで答える (`/ai/status` の ai_worker が operational)。
- F1: 存在しない共有・ファイル・inode・写真が `{"error":"not_found","message":…}` の 404 で答え、共有のページは「Share not found」をサーバーの文として出す。
- F2: dev の DB を新しいスキーマで作り直して行を写した (行数一致・外部キーの問題 0・integrity ok。旧ファイルは `/srv/rag-data/metadata/metadata.db.bak-f2-2026-10-17`)。dev の DB に残っていた、段 U5 で消した列 `has_faces`・`photo_index_task_id` もここで消えた。一覧・写真の要約・チャットの会話・設定・共有が答え、知らないパスは `{"error":"not_found"}`。
- F3: 画像を 1 枚置くと、`rag_index` が `caption`・`ocr` の子を、`photo_index` が `face`・`clip` の子を待ち、RAG の状態は ok、写真は ready (ベクトルを公開し、顔も解析済み) になった。
- F4: 3 つのバイナリを入れ替え、whisper サービスがモデルを解き、mp3 を置くと `transcription` の段で whisper-server (CUDA の束) が動いてインデックスが ok になった。

## 後に回したこと

- ダッシュボードの内部のキューの一覧 (`Dashboard.tsx` の `INTERNAL_QUEUES`) に `rag_repath` が無い。死活の方針 ([ai-liveness-polling-2026-10-16.md](../plan/done/ai-liveness-polling-2026-10-16.md)) の作業中のファイルなので、それが終わってから直す。同じ理由で、`status_payload.rs`・`service_health.rs` の、もう読まれない設定の名前を出す文言も残っている (AR-38)。
