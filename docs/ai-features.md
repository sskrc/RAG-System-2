# AI 機能

RAG-System は **AI のモデルを動かしません**。GPU の判別も、モデルや推論エンジンの取得も、Ollama・Whisper・埋め込みサーバー・Python の AI ワーカーも、RAG-System のセットアップは入れません。AI が要る仕事 (埋め込み・キャプション・OCR・顔・画像のベクトル・文字起こし・読み上げ・音の分離・高解像度化・画像と音楽の生成) は、**AI-Router** という別のサーバーに頼みます。チャットのターンは、もう 1 つの別のサーバー **チャットサーバー (ai-chat)** に頼みます (チャットサーバーがモデルを AI-Router か外部 API に頼みます)。AI-Router は別のリポジトリ ([sskrc/ai-router](https://github.com/sskrc/ai-router)、非公開) で作り、別のコンテナ (別の機械でもよい) に入れます。このリポジトリは、その Release (`v0.5.0`) の型を [ai-router-assets.manifest.json](../ai-router-assets.manifest.json) に、チャットの画面と型 (ai-chat の Release `v0.2.0`) を [ai-chat-assets.manifest.json](../ai-chat-assets.manifest.json) に固定して使います ([architecture.md](architecture.md))。

RAG-System のセットアップが AI について受けるのは、AI-Router の URL と、トークンが 2 つだけです (次の「AI-Router への接続」)。1 台に RAG-System と AI-Router を入れる道はありません。チャットサーバー (ai-chat) へつなぐ先 (URL とトークン) も受けます。これが無いと、チャットだけが使えません (「チャットサーバーへの接続」)。AI-Router の API・モデルの行と束・GPU の割り振り・窓・管理画面・ツールの実行・インストーラは、AI-Router のリポジトリの `docs/ai-router.md` に書かれています。

AI チャットのうち、RAG-System が持つファイルのツールとカードの流れは [AI_Chat.md](AI_Chat.md) を参照してください。

## 分担

| RAG-System がすること | AI-Router に頼むこと |
| --- | --- |
| ファイルの保存・共有・権限・FUSE・SMB | |
| ファイルイベントから索引のタスクを積む (SQLite の耐久キュー) | |
| 内容の抽出 (テキスト・PDF・Office・字幕トラック)、チャンク化 | |
| ベクトルの登録・検索 (Qdrant)、字句の索引 (SQLite の FTS5)、検索の融合 | テキストの埋め込み (BGE-M3 など) |
| 写真の一覧・アルバム・人物クラスタ・類似グループ・プレビュー | 顔の検出と埋め込み・画像の埋め込みと知覚ハッシュ (CLIP の系統) |
| 画像・動画フレーム・音声の取り出しと縮小 (ffmpeg・変換器) | キャプション (画像を読める LLM)・OCR・文字起こし (Whisper) |
| 変換ジョブ (ffmpeg・サムネイル・NVENC/VAAPI は AI ではない動画変換なので RAG-System が動かす) | 高解像度化・音の分離・読み上げ・画像と音楽の生成・字幕の翻訳の LLM |
| チャットの会話の保存、ファイルのツール、確認待ちのカード | チャットのターンのループ、モデルの選択と枠、組み込みのツール (Web 検索・コード実行・MCP など) |

AI-Router は、どのモデルをどの GPU に載せるか、順番待ち、窓の許可を決めます。RAG-System は GPU を借りも貸しもしません。

## AI-Router への接続

接続は 4 つの設定だけです (設定画面の「AI バックエンド」の節、または env。セットアップの設定ファイルにも同じ名前で書けます。一覧は [settings-reference.toml](settings-reference.toml))。

| 設定 | 既定 | 内容 |
| --- | --- | --- |
| `ai_router_url` (`AI_ROUTER_URL`) | 空 | AI-Router の URL。空なら AI-Router は無いものとして扱う |
| `ai_router_token` (`AI_ROUTER_TOKEN`) | 空 | アプリのトークン (`air_…`)。チャット・検索・ジョブ・設定の画面が使う。AI-Router の側では `rag-system` の名前で作る |
| `ai_router_worker_token` (`AI_ROUTER_WORKER_TOKEN`) | 空 | 索引のワーカー (`rag-index-worker`) のトークン。AI-Router の側では `rag-index` の名前で作る |
| `ai_router_allow_plaintext` (`AI_ROUTER_ALLOW_PLAINTEXT`) | false | `ai_router_url` に、ほかの機械の `http://` のアドレスを許すか |

- 2 つのトークンは**別のもの**です。索引のワーカーは、ファイルを読む最も権限の低い利用者で動く別のプロセスなので、チャットのツールや MCP を使えるアプリのトークンを持たせません。`ai_router_worker_token` が空のときは、索引のワーカーは AI-Router に何も頼まず、索引は待ちます (アプリのトークンへは戻りません)。起動のとき、バックエンドはこの空を警告に書きます。
- 値は秘密 (`ai_router_token`・`ai_router_worker_token`) を除いて設定画面で見え、画面は秘密の値を返しません。
- `ai_router_url` が `http://` で、ループバックでも `localhost` でもないアドレスは、`ai_router_allow_plaintext` を true にしない限り保存を断ります (トークンと、利用者が AI に送る内容が暗号化されずに流れるため)。
- AI-Router の URL・トークンの置き方と、AI-Router のコンテナへ届く経路 (LXD のネットワーク・proxy・nftables) は [setup.md](setup.md) を参照してください。

### チャットサーバーへの接続

チャットのターンは、AI-Router とは別のサーバー ai-chat (チャットサーバー) で動きます。そのつなぐ先は、AI-Router の 2 つと対の設定です。URL とトークンの両方が無いと、チャットは使えません (索引・写真・ジョブは AI-Router のもので、こちらには関わりません)。バックエンドは、裏の巡回でチャットサーバーの `GET /v1/capabilities` を聞き、モデルの一覧 (`/ai/status`)・「できること」(`/ai/chat/capabilities`)・設定の画面の死活に使います。ターンは利用者ごとの短いトークンで頼みます ([AI_Chat.md](AI_Chat.md) の「チャットサーバーで動くターン」)。

| 設定 | 既定 | 内容 |
| --- | --- | --- |
| `ai_chat_url` (`AI_CHAT_URL`) | 空 | チャットサーバーの URL。鍵 (利用者名とパスワード・問い合わせ・トークン) を含む URL は断る。セットアップの画面には origin だけを出す |
| `ai_chat_token` (`AI_CHAT_TOKEN`) | 空 | チャットサーバーのアプリのトークン (`aic_` で始まる 47〜256 文字。AI-Router のトークンと同じ値は断る)。秘密で、セットアップの画面と索引のワーカーには渡さない |
| `ai_chat_allow_plaintext` (`AI_CHAT_ALLOW_PLAINTEXT`) | false | `ai_chat_url` に、ほかの機械の `http://` のアドレスを許すか。`ai_router_allow_plaintext` とは別 |

置き方は [setup.md](setup.md) の「チャットサーバーにつなぐ」。

### 使える機能の表示

AI-Router は、トークンが使えるものを `GET /v1/capabilities` で答えます (使える種類の AI サービス・その行の数と生きている数・使えるツールの名前・トークンの名前)。画面とバックエンドの判断は、この答えだけから決まります (`services/ai_router.rs`)。AI の機能の有無を、RAG-System の設定の表や env から決める所はありません。

- バックエンドは 15 秒ごとの巡回 (`services::liveness`) で、`GET /v1/capabilities` と、エンジンが言う能力 (`GET /v1/engines`: 読み上げの声・分離と高解像度化のモデル・音楽の長さ・画像の上限・画像のベクトルのモデル名) を、2 秒の待ちで尋ね、答えを覚えます。要求の中では AI-Router に尋ねません。
- **offered** (トークンが使える種類) と **answers** (最後の巡回で届き、その種類の行が全部は落ちていない) を分けて見ます。索引の段は offered で決まり、AI-Router が少しのあいだ届かなくても、待つ仕事はキューで待ちます。画面の機能と、チャットに渡すツールは answers で決まり、届かない機能は出しません。
- 設定画面の AI-Router の欄と、ダッシュボードの `ai-router` の行は、つながるか (`up`・`down`・`unknown`・`disabled`)・版・トークンの名前・種類ごとの行の数と生きている数・外のサービスを使うか、を出します。
- `/api/fs/ai/status` は、チャットが開く画面のための一覧 (使えるモデルの行と束、声の入力と読み上げが使えるか) を、AI-Router の答えから作って返します。

### 届かないとき・設定が無いとき

- URL かトークンが無いとき: AI の機能は何も出ません。設定画面にそう出ます。
- AI-Router に届かないとき: **ファイルの機能 (保存・共有・変換・検索の字句の部分) は止まりません**。索引のタスクはキューで待ちます (試行回数を使いません)。画面の AI の機能 (チャット・読み上げ・分離・高解像度化・字幕の翻訳など) は出ません。最後に聞いた答えは、一時的な失敗のあいだは覚えているので、巡回 1 回の取りこぼしで機能が出入りすることはありません。トークンを AI-Router が受け付けないとき、または URL が変わったときは、覚えた答えを捨てます。
- 検索: ベクトルが得られないとき (AI-Router に届かない・埋め込みのモデルが索引と違う) は、字句の索引だけで答え、そう画面に出します。

## RAG インデックスパイプライン

`ai_processing_enabled` が有効なとき、ファイルイベントから SQLite の耐久キューにタスクが積まれ、ファイルは次の順でインデックスに入ります。

```
ファイルイベント → SQLite キュー → (ステージのバッチ: キャプション / OCR / 文字起こし) → 内容抽出 → チャンク化 → 埋め込み → Qdrant 登録
```

キューはタスクの種類ごとに 1 つで、名前は種類から決まります (`stores/task_kind.rs`)。タスクは SQLite (`task_queue`) に永続化され、クラッシュしたときはリースの期限切れで配り直されます。索引のワーカー (`rag_index_worker`) は別プロセスで、バックエンドの内部 API (`/api/v1/worker`) から設定とキューを使い、AI-Router を直接呼びます。

| キュー | 仕事 | AI-Router に頼むもの |
| --- | --- | --- |
| `tasks:caption` | 画像・動画フレームのキャプション | 用途の割り当て (`ai_assignments.caption`) のモデル (画像を読めて、落ちていないもの) |
| `tasks:ocr` | OCR | OCR の行 (落ちていない最初のもの) |
| `tasks:transcription` | 音声・動画の文字起こし | Whisper の行 |
| `tasks:face` | 顔検出 (写真) | 顔の行 |
| `tasks:clip` | 画像のベクトルと知覚ハッシュ (写真・動画フレーム) | CLIP の系統の行 |
| `tasks:rag_index` | コーディネータと仕上げ: 子タスクを出し、済んだら単位を作り、埋め込んで Qdrant に登録する | テキストの埋め込み |
| `tasks:rag_delete` / `tasks:rag_repath` | 削除と、改名・移動での名前とパスの書き換え | 無し (モデルを使わず、索引の作成より先に処理する) |
| `tasks:photo_index` | 写真解析のコーディネータと仕上げ (バックエンドの中) | 無し |

ファイルの種類と、どの段を回すかは、1 か所の `IndexPlan` が決めます (`workers/rag_index_worker/plan.rs`)。仕上げの段はモデルを呼びません。段のスイッチは `image_ai_processing_enabled` (キャプション)・`yomitoku_ocr_enabled`・`whisper_transcription_enabled`・`ai_processing_enabled` (全体) で、トークンが使えない種類の段は、スイッチが入っていても切った扱いです。

### 窓の下のバッチ

モデルの段 (キャプション・OCR・文字起こし・顔・画像のベクトル) は、段ごとのバッチで処理します (`workers::stage_batch` の 1 つの runner を、RAG の索引と写真の索引が使います)。やることの一覧 (キュー) はワーカーが持ち、AI-Router には「この仕事が何件あって、一番古いのが何秒待っているか」の数だけを伝えます。

1. ステージのキューに仕事があるかを見る
2. その段の窓を AI-Router に頼む (件数と古さを添える。順番が来なければ何も claim せず、3 秒ごとに頼み直す)
3. 窓をもらったら、まとめて claim する (`AI_INDEX_BATCH_SIZE` 件まで、既定 128)
4. 窓の下 (`X-AI-Window`、クラス `batch`) で 1 項目ずつ処理する。窓は 20 秒ごとに更新する
5. AI-Router が窓を引き取る (チャットなど急ぎの仕事が同じ GPU を待っている) と、手元の 1 項目を終え、始めていない項目は試行回数を使わずにキューへ返し、窓を返して、頼み直す
6. キューが空になれば窓を返す

どのモデルをいつ載せ、同じグループのモデルをいつ下ろすかは AI-Router が決めます。RAG-System はモデルを下ろさず、グループも借りません。

**埋め込みのモデルも、ほかのモデルと同じ規則です** (AI-Router の `v0.5.0` のあとの変更。AI-Router の `docs/ai-router.md` の「埋め込みを常駐から外したこと」)。BGE-M3 は使うときに載り、使われない時間が 600 秒続くか、別のモデルが部屋を要ると下ります。RAG-System に効くのは次の 3 つです。呼び方 (URL・トークン・`POST /v1/embeddings`・`capabilities`) と、取り込む `ai-contract`・`ai-router-client` の型は変わりません。

- 下りたあとの最初の埋め込み (検索の問い合わせも、索引も) は、モデルを載せ直す分 (数秒) 遅れます。呼び手の時間切れは数秒より長く取ります。
- 部屋が無いとき、埋め込みの窓も `204` (順番が来なかった) になります。索引のワーカーは、ほかの段と同じに、3 秒ごとに頼み直します (上の「窓の下のバッチ」の 2)。
- AI-Router の設定の `[arbiter] embedding_mb` と、埋め込みサーバーの鍵の設定は無くなりました。AI-Router の運用者の側の話です (RAG-System の設定は変わりません)。

キャプションのモデルは、`ai_assignments.caption` に書いた AI-Router のモデルの `id` (行でも束でもよい) のうち、AI-Router が落ちていないと答え、画像を読めるものを、バッチごとに 1 つ選び、窓の頼みごとにその `id` のまま入れます。書かなければ既定を使います (`services/assignments.rs`)。`[]` と書くと、インデックスはキャプション無しで完了します。クラウドの API の行を割り当てると、すべての画像と動画のフレームがその API に送られて課金されるので、割り当てるときに注意してください。

### 行が無いとき・届かないとき

- **トークンに行が無い (その種類を使えない)**: その段はキューに入れません。スイッチが求めているのに行が無い段は、ファイルの索引の記録 (`rag_index_state.unserved`) に残し、その段が使えるようになったら、再点検がそのファイルを拾い直します。動画の文字起こしだけは、Whisper の行が無くても字幕のトラックを読みます。
- **行はあるが届かない・全部落ちている**: タスクはキューで待ち、試行回数を使いません (60 秒ごとに見直す)。送った 1 件の最中にサービスが落ちたときは、その 1 件だけをキューで数えて試し直します (サービスを落とすファイルが回り続けないように)。AI-Router の埋め込みか Qdrant に届かない間は、親タスク (索引・削除・名前の変更) を取らずに待ちます。
- **索引のトークンが無い**: 索引のワーカーは AI-Router に何も頼まず、待ちます (前の「接続」)。

### 1. 内容抽出 (ファイル種別ごと)

| 種別 | 抽出方法 |
| --- | --- |
| テキスト | そのまま読み取り |
| PDF | `pdftotext` (変換器の別の uid で走る。タイムアウト `AI_DOCUMENT_PDFTOTEXT_TIMEOUT_SECONDS`) |
| Office 文書 | `soffice` (LibreOffice) で変換して抽出 (`AI_DOCUMENT_SOFFICE_TIMEOUT_SECONDS`) |
| 音声 | AI-Router の Whisper で文字起こし (音声は ffmpeg で 16 kHz モノラルの FLAC にして送る) |
| 動画 | 文字起こし (テキストの字幕トラックがあればそれ、無ければ Whisper) + フレームのキャプション |
| 画像 | キャプション (割り当てたモデル) + OCR |

動画の内容検索には、フレームごとの画像ベクトルを使います。キーフレームを動画 1 秒あたり 2 枚 (`PHOTO_VIDEO_KEYFRAME_MAX_FPS`) まで埋め込み、直前に残したフレームとの cosine が 0.90 を超えるものは間引いて、`photo_clip_v1` へ 1 フレーム 1 点で登録します。検索は `group_by=ino` で 1 動画 1 件に畳み、当たったフレームの時刻を返します。

フレームキャプションは、動画の場面を文章で説明させるものです。写真インデックスが出したシーンの代表フレームだけを `AI_INDEX_VIDEO_MAX_CAPTION_FRAMES` (既定 12) 枚まで説明させます (シーンが上限より多いときは、長く続くシーンを残す)。写真インデックスの処理がまだ済んでいない動画では、`AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS` (既定 60 秒) 間隔で位置を取り、上限を超えたらその中から等間隔に上限の枚数だけ選びます。最初のフレーム位置は 5 秒以上の動画は 5 秒、5 秒未満は 0 秒です。

字幕トラックがある動画は文字起こしをしません。`ffprobe` でテキスト系の字幕を見つけたら `ffmpeg -f webvtt` で取り出し、そのまま文字起こしとして扱います (Whisper の設定が off でも使います)。

抽出結果 (文字起こし・OCR・リッチメタデータ) は内部 API に書き戻され、プレビューの文字起こしパネルや OCR 領域選択でも使われます。

### 2. チャンク化

行ベースで約 1,800 文字 (OCR は 1,600 文字) ごとに分割します。前のチャンクの末尾を最大 3 行 (チャンクの 1/3 まで) 重ね、チャンクより長い 1 行はその長さで切り、ソースコード (`py` `rs` `ts` `js` `c` `cpp` `java` `go` `php` など) は関数・クラスの行で区切ります。各チャンクは `IndexUnit` になります。

ファイル名 (`filename: <名前>`) を持つのはファイルごとの `metadata` のユニットだけで、本文のチャンクには入れません。そのため改名は、`tasks:rag_repath` でそのユニットを書き換えるだけで済みます。

### 3. 埋め込みとベクトル登録

- 埋め込みは AI-Router の埋め込みの行に頼みます。索引は専用の窓 (`batch`) の下で 16 件ずつ、検索の問い合わせは `interactive` で頼みます (`services/index_router.rs`)。
- ベクトルは Qdrant (既定 `http://127.0.0.1:6333`) のコレクション `rag_units_v3` (`RAG_COLLECTION_NAME`) に登録します。
- 各ユニットの本文は、字句の索引 (SQLite の `rag_unit_texts`・`rag_units_fts`、日本語は 2 文字ずつ) にも入れます。

### 検索

検索の問い合わせは同じ埋め込みでベクトルにして Qdrant を検索します。AI チャットの `search_rag` も同じ検索です。複数の検索語の any/all と、写真の人物名による展開に対応します。ベクトルが得られないときは、字句の索引だけで答えます。

### 埋め込みのモデルが変わったとき

RAG のコレクションに入っているベクトルは 1 つのモデルのものです。最初のベクトルを作ったとき、モデルの名前と次元を記録します (`system_kv` の `rag_embedding_record`)。AI-Router の埋め込みの行や答え (`/v1/embeddings` の `model` とベクトルの長さ) が記録と違うと、別のモデルのベクトルは比べられないので、索引は新しいベクトルを作らず (ファイルは試行回数を使わずキューで待つ)、検索は問い合わせの埋め込みを頼まずに字句で答えます。設定画面の AI-Router の欄に警告が出て、管理者が「再インデックスを始める」(`POST /api/fs/ai/embedding/reindex`) を押すと、RAG のコレクションを新しい次元で作り直し、全部のファイルを未インデックスにして、記録を新しいモデルにします。キャプション・OCR・文字起こしは残っているので、モデルを呼び直さず、文を埋め込み直すだけです。

## 写真 AI (Photo Explorer)

写真ワーカー群がインデックス・プレビュー・類似判定を行い、結果はフロントエンドの Photos タブ (タイムライン / アルバム / 人物 / 検索 / 類似 / 場所) に反映されます。顔と画像のベクトルは、AI-Router の顔の行と CLIP の系統の行に、窓の下で頼みます (バックエンドの写真インデックスワーカーが、RAG の索引と同じ runner で動かします)。

- 顔クラスタリング — AI-Router が返した顔の埋め込みをもとに人物クラスタを作ります。UI からクラスタの統合・分割・顔の割当/除外/確認、人物への名前付けができます。
- 類似グループ — 画像のベクトルと知覚ハッシュで類似・重複写真をグループ化し、重複削除に使えます。
- 写真プレビュー — 閲覧用の軽量プレビュー (画像は WebP、動画は WebM) を ffmpeg で生成します。
- 統合写真検索 — Photos タブの検索欄と AI チャットの `photo_search` は、同じ融合検索を使います。検索語があると、3 つの retriever で同時に探します。
  - 画像そのもののベクトル: クエリを画像と同じモデルで同じベクトル空間に埋め込み、Qdrant の `photo_clip_v1` を検索します。画像のベクトルのモデル名は、AI-Router の `GET /v1/engines` の `clip` で知ります (聞けていない間は、索引の古さを判定せず、検索は字句だけです)。動画はキーフレームごとに点を持ち、当たったフレームの時刻も返します。
  - キャプション・OCR・ファイル名のテキストのベクトル (RAG と同じ Qdrant の索引)
  - 字句の索引 (SQLite の FTS5。日本語は 2 文字ずつに分けて入れるので、「東京」のような 2 文字の語でも当たります)

  ベクトルの 2 つは、上位 300 件から関係の薄いものを足切りで落とします。足切りの値は埋め込みモデルごとの表 (`common/embedding_profile.rs`) にあり、表に無いモデルを測るときは設定 (`PHOTO_SEARCH_CLIP_MIN_SCORE`・`PHOTO_SEARCH_CLIP_MIN_MEDIAN_RATIO`・`PHOTO_SEARCH_TEXT_MIN_SCORE`) で上書きします。字句の索引は当たったものだけを返します。3 つを順位で融合 (RRF) してから、人物・カメラ・場所・撮影日時の条件を SQL の AND で絞り込みます。検索語のベクトル (画像側とテキスト側) は AI-Router に `interactive` で頼みます。画像のベクトルが使えないときは残りの 2 つで、AI-Router に全く届かないときと、埋め込みのモデルが変わって止めているときは、字句の索引だけで返し、検索欄の下にそう出します。

## ファイルのジョブと、AI-Router に頼む機能

利用者が画面の前で待つ・始める仕事は、1 つの枠組み (`services/user_jobs`、API は `/api/fs/jobs`) で動きます。変換 (ffmpeg) は RAG-System が動かし、次のものは AI-Router のジョブや API に頼みます。AI-Router の側が使えると答え、巡回が落ちていないときだけ、画面に出ます (`/api/fs/jobs/capabilities`)。エンジンが何を作れるか (モデル・声・長さ・上限) は、`GET /v1/engines` の答えで読み、RAG-System はエンジンの名前を見ません。

- **高解像度化**: 画像を PNG に直して AI-Router の `POST /v1/jobs` (`upscale`) に送り、できた PNG をフォルダに保存します。モデルと上限は AI-Router が言います (`image_upscale_enabled` で切れる)。
- **音の分離**: ffmpeg で最初の音声トラックを FLAC (44.1 kHz・ステレオ・16 bit) にして渡し、できた stem を選んだ形式 (flac・wav・mp3) で、元のファイルと同じフォルダに `<元の名> (ボーカル).flac` などで保存します (同じ名前があれば上書きせず `_1` を付ける)。使えるモデルは AI-Router が答えたものだけで、`SEPARATION_MAX_MINUTES` (既定 30 分) より長い録音は断ります (`audio_separation_enabled` で切れる)。
- **読み上げ**: `POST /api/fs/ai/speech` が文を 4,096 字まで受け、AI-Router の `POST /v1/audio/speech` に `stream: true` を付けて `interactive` で渡し、WAV の頭を確かめてから、音を作られる順に流して返します (保存しません。利用者ごとに同時 1 本)。画面は届いた順に鳴らします。ストリームを持たないエンジン (`/tts/stream` の無い `tts-wrapper`) は、1 回だけ `stream` なしでやり直して 1 片で返します。声の入力 (`POST /api/fs/ai/chat/transcribe`) は、録音を 16 kHz モノの PCM WAV に切り、文字を server-sent events で順に返します (`delta`・`done`・`error`。15 秒以上の録音は窓ごと、それより短い録音は終わりに 1 つ)。声とクレジットは `GET /api/fs/ai/speech/engine`。
- **画像と音楽の生成**: チャットのツールとして AI-Router が提供します。承認のあとの保存は RAG-System の利用者のジョブが受け持ちます。
- **字幕の翻訳**: 動画の文字起こしの cue を、LLM で別の言語に訳して重ねて出します。使うモデルは用途の割り当て `subtitle_translation` (AI-Router のモデルの `id`。無ければチャットと同じ) で、AI-Router の `/v1/chat/completions` に `user_job` で頼みます。保存せず、訳はメモリに 30 分だけ写します。翻訳の行が無いか届かないときは、言語のメニューを出しません。
- **吹き替え**: 分離で作った伴奏に、訳した台詞を読み上げの声で重ねます。分離・読み上げ・翻訳のどれか 1 つでも使えないときは、ボタンを出しません。

人が完了を待つ仕事 (読み上げ・吹き替え) は `interactive`、それ以外の利用者のジョブは `user_job`、索引は `batch` で頼みます。AI-Router には、利用者のファイルの容れ物 (mp4 など) を渡さず、バックエンドが ffmpeg で作った FLAC か PNG だけを渡します。外から来るバイト列は上限を決めて読み、形を確かめてから使います。

## AI チャット

チャットのターン (モデルに聞き、ツールを呼び、答える往復) はチャットサーバー (ai-chat) で動きます。RAG-System は、ターンをチャットサーバーの `POST /v1/turns` で、利用者ごとの短いトークンで頼み、流れを画面へ中継し、会話を保存し、**ファイルのツール 18 個** (`FsHost`) をチャットサーバーの頼みで走らせる「呼び手」です。画面は RAG-System のバックエンドだけを呼びます。確認待ちのカードの承認・却下・「常に許可」・読んでから編集の規則・バックアップも RAG-System が持ちます。詳しくは [AI_Chat.md](AI_Chat.md) です。

- 使うモデルは、AI-Router の `GET /v1/models` の行か束です。リクエストの `model_id` (チャット画面の切替。ブラウザに残る)、無ければ `ai_assignments.chat`、それも無ければ AI-Router が答えている最初の束か行です。
- `ai_assignments` (env `AI_ASSIGNMENTS`) は、用途を AI-Router のモデルの `id` に結ぶ RAG-System の設定です。用途は `chat` (id を 1 つ)・`caption`・`subtitle_translation` (id の配列。複数のときは落ちていない最初の 1 つ)。行・束の解決は AI-Router がします。
- 同時に走るターンは、全体で `AI_CHAT_MAX_TURNS` (既定 16)、1 人で `AI_CHAT_MAX_TURNS_PER_USER` (既定 3) までで、超えると、書き込む前に `429 {"error":"chat_busy"}` で断ります (0 でその上限を使いません)。
- 利用者の添付の上限は `AI_CHAT_MEDIA_ATTACHMENT_MAX_BYTES`・`AI_CHAT_FILES_MAX_BYTES_PER_USER` ほか ([AI_Chat.md](AI_Chat.md))。
- 設定 `ai_tool_policy` (env `AI_TOOL_POLICY`) は、チャットが出すツールを提供元・ツールごとに切ります。AI-Router のツール (Web 検索・MCP・コード実行など) の有無は、AI-Router の設定とトークンの方針が決め、`GET /v1/capabilities` の答えで画面に反映されます。
- 声の入力 (マイク) は、AI-Router の Whisper と読み上げの両方が使えるときだけ出ます。

## AI バックエンドの設定画面

管理者の設定の「AI バックエンド」の節 (`components/Config/AiBackends/`) は、AI-Router の場所 (URL とトークン) と、「何に使うか」(用途ごとのモデルの選択。選択肢は AI-Router の `/v1/models` の行と束。AI-Router に届かないときは、保存した値を出して、届かないことを言います) だけを編集します。AI-Router の状態 (つながるか・使える機能) も出します。行の表 (どこで何が動いているか)・束の編集・モデルの入れ替えは AI-Router の管理画面にあります。env が上書きしている値は読み取りで示します。
