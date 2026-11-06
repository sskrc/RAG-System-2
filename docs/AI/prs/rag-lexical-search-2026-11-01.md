# RAG の文書の検索に字句の索引を足し、C2 が呼び手で回避した 3 点を直す (段 C2b、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/done/ai-router-2026-11-01.md) の C2b。前の段は [index-on-ai-router-2026-11-01.md](index-on-ai-router-2026-11-01.md) (C2)。利用者向けの文書は [docs/ai-router.md](https://github.com/sskrc/ai-router/blob/main/docs/ai-router.md) の「インデックスと検索 (段 C2)」の「字句の索引」。

## 何が起きていたか

C2 のあと、AI-Router に届かない間 (または埋め込みのモデルが変わって密が止まっている間)、写真の検索は字句 (FTS5) で答えたが、RAG の文書の検索は結果が空になった。文書の検索は Qdrant のベクトルで候補を出し、字句は点の付け直しにだけ使っていたため、候補を出す字句の道が無かった。また C2 は、`router/` に触れない決めのために、3 つを呼び手で回避していた: 顔の API が動画のフレームの時刻 (`frame_ms`) を渡さないので呼び手が付け直す・`RouterClient::transcribe` の待ちが 600 秒で 1 時間の音声に足りないので 15 分ずつに切る・`RouterClient` に `chat` が無いので `ChatRoute` を作る。

## 何を変えたか

### 文書の字句の索引

- スキーマ (`metadata.sql`): `rag_unit_texts` (単位 1 つ: `blob_id`・`unit_index`・`unit_type`・`modality`。`blob_id` は inode への外部キーで消える) と、FTS5 の `rag_units_fts` (`grams` と `kanji`。写真の `photo_search_fts` と同じ作り、`common::text_tokens`)。単位が消える・置き換わる・inode ごと消えるとき、トリガが FTS の行も消す
- 書く所: インデックスのワーカーが、Qdrant に点を書いたあと、同じ単位の文字 (`search_text`、なければ本文) を、バックエンドの `POST /api/v1/worker/files/:uuid/lexical` に 500 単位ずつ送る (最初の 1 回が前の単位を置き換える)。書けなければタスクを失敗にして繰り返す。ファイルが消えていた (404) ときは何もしない
- 消える所: `rag_delete` (`DELETE …/lexical`)・inode の削除 (外部キー)・管理者の再インデックス (全部消してから作り直す)。名前の変更 (`rag_repath`) は名前の単位だけを書き直す
- 検索 (`search::rag::search_units`): ベクトルの候補に、字句の候補 (BM25 の上位、検索語の言い換えごと) を足す。字句の候補の中身と「見てよいか」は、Qdrant から点の id で読む (`Qdrant::points_by_ids`。呼んだ人の見える範囲の絞り込みを一緒に渡す)。両方が見つけた単位は 1 つで、ベクトルの得点で数える。今の点の付け方 (ベクトルの得点と字句の重なりの重み付き和) をそのまま使う
- ベクトルを得られなかったとき (AI-Router に届かない・行が無い・モデルの食い違い): 字句の候補だけが残り、字句の重なりの順で答える。結果の `stats.degraded` に `dense` が出る (写真の検索の `degraded` と同じ形)。`stats.lexical_candidate_count` に字句だけで見つけた数
- 写真の検索は、字句の候補を足さない (`photo_query_profile` の `lexical: false`)。写真には自分の字句の retriever (写真の字句の索引) があり、同じ字句を 2 つ融合すると字句に偏る

### C2 が回避した 3 点

- **顔・CLIP の `frame_ms`** (`router/src/vision_api.rs`・`router/client`): 配列の欄 `frame_ms` (1 枚に 1 つ、`null` は静止画) を受け取って、ワーカーの `options.frame_ms` に渡す。枚数と合わない・負の値・JSON でないときは `400 invalid_frame_ms`。クライアントは `faces(images, frame_ms, options)`・`clip_images(images, frame_ms, hash, options)` で、「持ち込んだ画像が先、預けた画像が後」の順に合わせて時刻を並べ替えて送る。呼び手の `restore_frame_times` は消した
- **文字起こしの待ち** (`RouterClient::transcribe`): 1 時間待つ。長い音声を区切るのは R5 で文字起こしのサービスと決めてあり (R5 の prs の「長い音声の区切りは AI-Router では行わない」)、ルーターの上流の待ちも 1 時間 (`TRANSCRIBE_TIMEOUT`) なので、区切る側はサービスのまま、クライアントの待ちをそれに合わせた。呼び手の 15 分ずつの区間は消し、16 kHz の FLAC を 1 つで送る
- **`ChatRoute`**: C4 が足した `RouterClient::chat` に替えて消した。キャプションの画像は `chat` の `messages` に `image_url` の部分で入れる。thinking モデルが答えを空にして考えだけ返したときの代替 (考えを答えにする) は無くなり、空の答えはキャプションの失敗になる

## 判断

- **候補の足し方**: 方針は「ベクトル + 字句の融合 (RRF など)」。RAG の検索は、候補の単位を重み付き和で点付けする作り (ベクトルの得点・字句の重なり・単位の重み) で、順位だけを使う RRF に替えると、その重み (単位の種類・プレフィックスの一致など) を捨てることになる。候補を足して同じ点の付け方に通す形にした。ベクトルがあるときの順位は、字句だけの単位が下に付くだけで変わらない
- **字句の索引に ACL を置かない**: 見てよいかは、読んだ点の持ち主・ACL と、今の木 (`resolve_current_projection`) で決まる。索引に写すと、ACL の変更で食い違う。代わりに、候補を点の id で読むときの絞り込みに呼んだ人の見える範囲を付ける。字句の上位 `candidate_limit` 件を先に取るので、見える範囲が小さい人には、見えない単位に上位を取られて候補が減ることがある (ベクトルの絞り込みと違い、字句の順位は全体で付く)
- **単位の文字を Qdrant の点から取らない**: Qdrant が落ちていると、そもそも単位の中身を読めない。字句の索引は、ベクトルを得られない場合の道で、Qdrant は要る
- **前から入っているインデックスに字句の索引は無い**: 移行のコードは書かない。ファイルが書き直されるか、管理者の再インデックスで作られる

## 確かめたこと

`HEAD` の写しにこの段のファイルを重ねて、別の `CARGO_TARGET_DIR` で組んで確かめた (作業ツリーは C3 の書きかけで組めない)。生成物の書き込み試験は流していない (型は変えていない)。

- `cargo clippy --workspace --all-targets -- -D warnings`: 0 件
- `cargo test -p fs --lib`: 1644 件が通る。落ちるのは前からの `a_child_cannot_read_the_workers_environment`・`pdftotext_and_soffice…` と、C3 の書きかけへの番人の指摘 (`api_errors_are_app_errors`・`every_file_of_the_chat_has_a_place`・`the_tree_changes_only_through_file_ops`・`a_layer_names_only_the_layers_below_it`)。`a_full_wal_is_checkpointed_off_the_writer` は負荷で一度落ちたが、単独では通る
- `cargo test -p ai-router -p ai-router-client`: 298 件と 7 件が通る (負荷が高いとき、分離のジョブの試験が一度揺れた。流し直して通る)
- `cargo test -p rag-core --lib`: 522 件が通る。落ちるのは前からの `converter_sandbox` の 1 件と、C3 の書きかけへの `save_inode_is_only_called_where_inodes_are_made` (rag-core は変えていない)
- 新規の試験:
  - `system_store` 1 件: 単位の文字が、語・日本語 (2 文字・漢字 1 字)・拒まれる検索語・写真の単位だけ・共有のファイルだけ・上限で見つかる / 名前の変更が名前の単位だけを置き換える / やり直しで前の単位が残らない / ファイルの削除と inode の削除で FTS ごと消える / inode の無いファイルは何も残さない
  - `search::rag` 1 件 (偽の Qdrant): ルーターが無いとき、字句だけで答え、`degraded` が `dense`・点を id で読み、見える範囲の絞り込みを一緒に渡す / 写真の検索は字句を足さない / ルーターがあって両方が見つけた単位は 1 つ
  - `router` の `vision_api` 1 件: `frame_ms` がワーカーに順どおり届く・無ければ `null`・合わない/負/JSON でないは `400 invalid_frame_ms`。`client_tests` で、時刻が「持ち込んだ画像が先、預けた画像が後」の順で届く

## dev での確かめ

`0104031d` の `git archive` を dev の `clean-src` でビルドし (`fs`・`rag_index_worker`、release、`--locked`)、`rag-backend`・`rag-index-worker` を入れ直した。**スキーマが変わった** (2 表とトリガが増えただけ) ので、dev の DB (`metadata.db`) に、スキーマの同じ文 (`CREATE TABLE rag_unit_texts`・`CREATE VIRTUAL TABLE rag_units_fts`・トリガ) をそのまま足した (ほかの表は変わっていないので、行を写して作り直す必要は無かった。バックアップを取り、確かめのあとに消した)。バックエンドは `SchemaMismatch` を出さずに起きた。

| 確かめたこと | 結果 |
| --- | --- |
| 文書のインデックスが字句の索引も作る | 管理者の再インデックス (`POST /api/fs/ai/embedding/reindex`) のあと、76 ファイルで `rag_unit_texts` が 324 行 (`text_chunk` 123・`metadata` 76・`video_frame_caption` 64・`media_transcript` 27・`image_caption` 17・`image_ocr` 17)、`rag_units_fts` も 324 行 |
| 検索が融合する | チャットの `search_rag` (本物の AI-Router・gemma4:e4b で、使い捨ての会話。終わりに消した) で「使い方」を検索 → 文字起こしの単位が関連度 1.042 で出て、答えに `使い方.txt` |
| ベクトルが止まっても字句で答える | 記録を `old-model` に書き換える (`router.embedding.state` が `changed`) と、同じ検索が、名前の単位 (`使い方.txt`、一致理由 `filename`、関連度 0.570) と文字起こし (0.470) を字句だけで返し、答えに `使い方.txt` |
| 戻る | 記録を `bge-m3` に戻す (`compatible`) と、同じ検索が 1.042 の融合に戻った |
| 再インデックスで作り直される | 上の再インデックスで、全ファイルの字句の索引を消してから作り直した (324 行) |
| 写真 | 写真 2 枚の分析を消して再起動すると、顔・CLIP が `frame_ms` を持つ新しい呼び方で通り、2 枚とも `ready` に戻った |

- AI-Router を止めての文書の検索は、確かめていない。チャットがルーターで動くので、ルーターを止めるとチャット (`search_rag` を呼ぶ側) も動かない。ベクトルを得られない同じ道を、記録の食い違いで確かめた。ルーターが無いときの道は、偽の Qdrant の試験で確かめた
- dev の `rag-ai-router` (別のバイナリ) は作り直していない。顔の `frame_ms` の実機の通し (動画のフレーム) は、ルーターの試験 (`vision_api`・`client_tests`) まで。静止画は `frame_ms` を送らないので、今のルーターでも通った
- 音声の無い動画 2 本の文字起こしの失敗 (`partial`) は、前から


## 残したこと・範囲外

- 前からのインデックスの字句の索引 (上の判断)。dev は再インデックスで作る
- `rag-core` の `http.rs` の `AI_SERVICE_FILES` に残る、消した `rag_index_worker/ai_services.rs` は、C5 の仕事
- キャプションの行の選び方は C5a
- 字句の上位を先に取るので、見える範囲が小さい人の候補が減ることがある (上の判断)
