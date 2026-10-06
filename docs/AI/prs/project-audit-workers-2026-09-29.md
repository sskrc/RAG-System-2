# 監査 段 9: ワーカーの失敗・SKIP を空の成功にしない (2026-09-29)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/done/project-audit-fixes-remaining-2026-09-28.md) の段 9。
調査: [project-audit-2026-09-25.md](../research/done/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## PA-85 (medium): リース切れの回収が子タスクを直接 failed にするので、親が waiting のまま永久に残る

`fail()` には「試行を使い切った子を failed にすると親が永久に待つので、エラーを結果として complete_child する」という守りがある。ところが `claim_up_to` のリース切れの回収 (キューが空のときだけ走る) は、試行を使い切った running の行を、親があるかに関係なく `failed` にしていた。その親は二度と pending に戻らず、そのファイルは索引されなくなった。

| 何を変えたか | どこ |
| --- | --- |
| 回収で、試行を使い切ったリース切れの子 (parent_id がある行) は `{"error": "lease expired repeatedly"}` を結果として `complete_child_in_tx` に流す。`failed` にするのは親の無い行だけ | `stores/task_queue_store.rs` の `claim_up_to` |
| 同じトランザクションで、報告を待つ子 (pending / running / waiting) が 1 つも無い waiting の親を pending に戻す。前のコードで止まった親も拾う | 同上 |

この段の残りの「失敗を失敗として返す」修正は、子の失敗で親が止まらないことが前提なので、方針どおりこれを最初に入れた。

### 確認

- `cargo test --lib` 633 件 (足したもの 1 件: 最後の試行でリースが切れた子はエラーの結果になって親が走り直す・前のコードで failed にされた子の親も同じ回収で走り直す)。clippy 0 件。
- dev の実機: release ビルドを入れて再起動した。dev の DB では、取り残された waiting の親も failed の子も 0 件だった (読み取りで確かめた)。

## PA-24 (high): 索引結果の適用が、その段の結果が無いときも顔 (手動修正ごと) と画像ベクトル・pHash を消す

`apply_index_result` は、顔の結果があるかを見ずに毎回その資産の顔を全部消して `result.faces` を入れ直し、画像ベクトルと pHash も無条件に上書きしていた。`faces` はただの `Vec` で、「顔検出が走って 0 人だった」と「失敗した・走っていない・OFF」を区別できなかった。顔の子タスクが失敗して clip だけ成功した、顔検出を OFF にした後の再索引、AI 処理 OFF の skipped の結果、のどれでも、顔の行と手動の割り当て (人物への移動・確認・顔ではない) が戻らない形で消え、clip だけ失敗すればベクトルと pHash が NULL になった。

| 何を変えたか | どこ |
| --- | --- |
| `PhotoIndexResult.faces` を `Option<Vec<_>>` にした (`None` は触らない、`Some([])` は 0 人)。`clip_analyzed: Option<bool>` を足し、`clip_ran()` で判定する (HTTP の `/index-result` の呼び手が省いたときは、ベクトル・モデル・pHash のどれかがあれば走ったとみなす) | `stores/photo_store/mod.rs` |
| `apply_index_result` は、顔が `Some` のときだけ顔を置き換え (`replace_asset_faces` に分けた。手動修正の引き継ぎとクラスタの数え直しはこの中)、clip が走ったときだけベクトル・モデル・pHash・公開済みの印を書き換える。`has_faces` / `face_count` も顔が走ったときだけ。走らなかった段の列は `CASE` / `COALESCE` で今の値のまま。skipped / error の結果は status・last_error・時刻だけが変わる | `stores/photo_store/assets.rs` |
| Phase 2 (`combine_child_results`) は、成功した子の段だけを結果に入れる。顔の子が `faces skipped: …` を返したら SKIP として扱う (顔は触らない。ほかに成功した段が無ければ status は skipped) | `workers/photo_index_worker.rs` |
| ai-worker: 顔検出が OFF のとき、`faces: []` (0 人と同じ) ではなく `faces_skipped: "face detection is disabled"` を返す (1 枚の形とバッチの形の両方)。Rust の顔の子はそれを `faces skipped:` の失敗として返す | `apps/ai-worker/face_worker.py`、`workers/photo_index_worker.rs` |

### 確認

- `cargo test --lib` 635 件 (足したもの 2 件: 顔検出 OFF で skipped の結果・clip だけの結果を当てても、顔と手動の「確認」・顔の数・ベクトル・pHash が残る / 顔の子が SKIP か失敗のとき Phase 2 の faces は None で clip は走った扱い、顔の子の SKIP だけなら skipped)。clippy 0 件。
- ai-worker の unittest 23 件 (足したもの 1 件: 顔検出 OFF で 1 枚の形もバッチの形も `faces_skipped` を返し、検出器を呼ばない。1 枚の形の応答のキーの一覧も `faces_skipped` を入れて直した)。
- dev の実機: release ビルドを入れ、backend・index worker と ai-worker の face / clip を再起動した。face のサービスに benchmarks/Face.jpg を 1 枚送ると、顔 8 個と `faces_skipped: null` が返った (検出が ON のときは今までどおり)。

## PA-61・PA-62・PA-63 (medium)・PA-121 (low): 再索引で手動の顔修正が別の顔に付き、古い解析が適用され、切り抜きと代表顔が古いまま残る

- PA-61: 再索引の前後で手動の顔修正 (人物への移動・確認・顔ではない) を引き継ぐとき、`detector_face_id` (`insightface:{ms}:{添字}`) だけで照合していた。添字は検出器の出力順 (スコア順) なので、回転や編集で順番が変わると、修正が別の顔に付いた。
- PA-62: Phase 2 を待って pending に戻った親に同じファイルの再投入が来ると、payload だけ差し替えて AlreadyPending になり、古い内容を解析した子の結果が新しい payload で (鮮度の確認も通って) 適用され、再解析は失われた。
- PA-63: 顔の切り抜きは face.id をキーに「あれば作らない」で、誰も消さなかった。再索引で顔の行を入れ直すと古い切り抜きが残り、`photo_asset_faces.id` は AUTOINCREMENT ではないので、消した最大の id が新しい顔に再び使われると別人の切り抜きが出た。
- PA-121: 資産の削除は顔をカスケードで消すだけでクラスタを数え直さず、代表顔が消えた顔を指したまま残って人物のアイコンが 404 になった。切り抜きも残った。

| 何を変えたか | どこ |
| --- | --- |
| 手動修正のある顔を、埋め込み・箱・フレームごと読む (`load_manual_faces`)。新しい顔との対応は `match_manual_faces`: 同じフレームの中で、両方に埋め込みがあればコサイン類似度 (0.6 以上)、無ければ箱の IoU (0.5 以上) の高い組から 1 対 1。どれとも合わない新しい顔は手動修正なしで始まる | `stores/photo_store/faces.rs`、`stores/photo_store/assets.rs` (`replace_asset_faces`) |
| pending の行への enqueue は、その行の task_results を消す (Phase 1 からやり直す)。写真の子の結果に `analyzed` (解析したときの file_uuid・size・modified_at) を刻み、Phase 2 は今の payload と違う結果があれば適用せずに Phase 1 へ戻る (waiting 中の再投入で payload だけ変わった場合) | `stores/task_queue_store.rs`、`workers/photo_index_worker.rs` |
| 顔を置き換えた索引の適用では、その資産の切り抜きのディレクトリを全プールから消してから作り直す。`photo_asset_faces.id` を AUTOINCREMENT にした (新しい DB から効く。今の dev の DB は、消してから作り直す方で守られる) | `workers/photo_index_worker.rs`、`storage/mod.rs`、`stores/migrations/0001_init.sql` |
| 資産の削除は 1 トランザクションで、顔のあったクラスタを数え直す (`delete_asset_row`)。削除した写真の切り抜きを、blob が消えた後でも全プールから消す (`Storage::remove_photo_face_thumbnails`)。photo_event_worker の削除と、起動時のスキャンの削除の両方 | `stores/photo_store/assets.rs`、`storage/mod.rs`、`workers/photo_event_worker.rs`、`api/photos/assets.rs` |

### 確認

- `cargo test --lib` 641 件 (足したもの 6 件: 回転で順番が入れ替わった 2 つの顔に「確認」と「顔ではない」がそれぞれ付いて行き、新しい顔は手動修正なし / Phase 2 待ちの親への enqueue で子の結果が消える / 別の内容を解析した結果は Phase 2 で使わず、印の無いエラーの結果は通す / 削除でクラスタが数え直され代表顔が残った顔になる / 顔を入れ直しても id が再び使われない / 切り抜きが全プールから消え、無いときに消しても失敗しない)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE で `/_pa63/group.jpg` (benchmarks/Face.jpg の写し) を置くと、索引は ready・顔 8 行・切り抜き 8 枚。消すと資産・顔の行・切り抜きがどれも 0 になった。確かめたあとフォルダは消した。

## PA-170 (medium): OCR の例外 (推論中の CUDA OOM・モデルの読み込みの失敗) を、200 と provider="yomitoku" と空のテキストで返す

`YomitokuOcrProvider.analyze` は、読み込みの失敗も解析の例外も `except Exception` で握りつぶして空の結果を返し、エンドポイントはそれを 200 で返していた。provider は yomitoku のままなので、バックエンドは「文字が無かった」と「OCR が失敗した」を区別できず、保存済みの OCR の結果とレイアウトを空で上書きし、索引も文字の無い画像として ok で固まった。

| 何を変えたか | どこ |
| --- | --- |
| 解析の例外は握らずに上げる (エンドポイントが 500 を返す)。読めない画像 (cv2 が開けない) は今までどおり警告の付いた空の結果 (入力の問題で、やり直しても変わらない) | `apps/ai-worker/ocr_worker.py` |
| `OcrOutcome.failure`: OCR のワーカーがエラーを返したか、応答が読めなかったとき。成功したときだけ transcription (レイアウト) を保存するのは今までどおり | `workers/rag_index_worker/ocr.rs` |
| yomitoku の子は、失敗なら結果を報告せず `fail_task(requeue)` (キューの後退で再試行し、使い切ったら PA-85 のとおりエラーの結果として親へ)。子の結果のエラーは precomputed の `failure` に入れる | `workers/rag_index_worker/ocr.rs`、`workers/rag_index_worker/mod.rs` |

子を使わずに画像の単位を作る経路 (`build_image_units` の中の OCR) の失敗は、「一時的な失敗を ok で固めない」PA-95 と一緒に扱う。

### 確認

- `cargo test --lib` 641 件・clippy 0 件。ai-worker の unittest (OCR) 13 件 (足したもの 2 件: 解析の例外は上がり、空の結果にならない / 読めない画像は警告の付いた空の結果で、解析器は呼ばれない)。
- dev の実機: release ビルドを入れ、backend・index worker・yomitoku を再起動した。yomitoku に benchmarks/OCR.jpg を送ると 200・provider yomitoku・252 文字・警告なし (成功する OCR は今までどおり)。失敗する OCR は実機では起こしていない。

## PA-95 (medium): 項目ごとの一時的な失敗を空の結果のまま成功にし、rag_index_state=ok で固めるので再試行されない

サービスに届かないときは release して「空の結果で完了させない」のに、項目ごとの失敗 (キャプションのモデル呼び出しの失敗、試行を使い切った子) は空の結果のまま成功として Phase 2 に入り、`rag_index_state` に `ok` と今の指紋が刻まれた。そのファイルが書き換わるまで、欠けた部分は二度と埋まらなかった。

| 何を変えたか | どこ |
| --- | --- |
| `caption_image_payload` はモデル呼び出しの失敗を 3 つ目の値で返し、ollama の子の結果に `caption_failed` を入れる | `workers/rag_index_worker/ollama.rs`、`workers/rag_index_worker/units.rs` |
| Phase 2 (`precomputed_from_results`) は、子の結果の `error` (試行を使い切った子。OCR の失敗は PA-170 からここに来る) と `caption_failed` を `PrecomputedMedia.failures` に集める。1 つでもあれば、索引はできた分で作り、ack に `status: "partial"` を付ける | `workers/rag_index_worker/mod.rs`、`workers/rag_index_worker/backend.rs` |
| `/tasks/complete` は `status: "partial"` を `rag_index_state` に `partial` で記録する (ほかは今までどおり `ok`) | `api/tasks.rs` |
| `rag_index_state.status` の CHECK に `partial` を足した。0001 を書き換えるだけでは今の dev の DB に届かないので、採番の `0003_rag_index_state_partial.sql` で表を作り直す (行はそのまま写す) | `stores/migrations/0001_init.sql`、`stores/migrations/0003_rag_index_state_partial.sql`、`stores/db.rs` |
| reconcile の古いものの一覧 (`list_rag_stale_inos`) は、`partial` で 6 時間休んだものも拾う (直らない項目が毎回まわり続けないように間を置く)。`partial` は「今のものとして索引済み」(`is_indexed_and_current`) にならないので、投入されれば走り直す | `stores/metadata_store_sqlite.rs` |

残るもの: 子を使わずに Phase 1 のその場で索引する経路 (子を作れなかったとき、画像の AI が無効で OCR だけのときなど、`build_image_units` の中の失敗) は、まだ `ok` で記録する。

### 確認

- `cargo test --lib` 643 件 (足したもの 2 件: キャプションの失敗と OCR の子のエラーが集まり、成功した段は集まらない / `partial` は休んでいる間は古いものの一覧に出ず、休んだあとに出る。ok で今のものは出ない)。スキーマの版のテストの定数を 3 にした。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): 起動で `0003` が走り、`user_version` 2 → 3、`rag_index_state` の 893 行 (ok 892・failed 1) はそのまま、CHECK に `partial` が入った。

## PA-94 (medium): whisper の子が失敗すると、Phase 2 がスロットもタイムアウトも無しに whisper-cli をコーディネータの中で実行する

Phase 2 は常駐の埋め込みサーバーだけで済むはずだが、whisper の子がエラーの結果を返すと precomputed の文字起こしが空になり、字幕も無ければ「whisper が有効ならその場で走らせる」分岐に落ちていた。GPU のグループのスロットを取らず、タイムアウトも無く、コーディネータ (索引の親を回す 1 本) を長いあいだ塞いだ。

| 何を変えたか | どこ |
| --- | --- |
| `PrecomputedMedia.from_children` (子の結果から組み立てたときに立つ) | `workers/rag_index_worker/units.rs`、`workers/rag_index_worker/mod.rs` |
| Phase 2 で文字起こしが無いときは whisper を走らせず、`TRANSCRIBE` の警告のイベントを出して文字起こし無しで仕上げる。子の失敗は PA-95 のとおり `partial` として記録され、しばらくして索引し直される | `workers/rag_index_worker/ingestion.rs` |

### 確認

- `cargo test --lib` 643 件 (Phase 2 の組み立てで `from_children` が立ち、既定では立たないことを、PA-95 のテストに足した)。clippy 0 件。
- dev の実機: release ビルドを入れて再起動した。whisper の子の失敗は実機では起こしていない。

## PA-36 (high)・PA-71 (medium)・PA-140 (low): AI 処理を切っている間のファイルが索引済みで固まり、切り替えが再起動まで効かない

- PA-36: AI 処理が無効のとき、索引ワーカーは何もせずに成功として ack し、バックエンドは `rag_index_state` に `ok` と今の指紋を刻んだ。reconcile は指紋が合う行を最新として飛ばすので、有効に戻しても、その間に来たファイルとキューに溜まっていたファイルは、書き換わるまで検索に出なかった。
- PA-71: `ai_processing_enabled` は起動時に 1 度だけ読まれ、その bool が RAG のイベントワーカー・reconcile・ApiState に渡っていた。reconcile は無効なら起動直後に終わって二度と動かず、設定画面で切り替えても再起動まで効かなかった (索引ワーカーだけは 30 秒ごとに読み直すので、イベントの経路が溜めた分を全部 ok で捌いた)。
- PA-140: whisper を無効にしても、キュー済みの whisper の子はダウンロードと文字起こしを続けた。

| 何を変えたか | どこ |
| --- | --- |
| `ConfigStore::ai_processing_enabled()`: 保存されている今の値 (読み込みはキャッシュ付き)。起動時の上書き (環境変数) も起動時に保存されるので、同じ値になる | `stores/config_store.rs` |
| RAG のイベントワーカーはイベントごとに、reconcile はパスごとに読む。reconcile は無効な間は待って次のパスで見直す (終わらない)。ApiState の起動時の `ai_processing_enabled` を消し、写真の索引の投入も今の値を読む | `workers/rag_event_worker.rs`、`workers/rag_reconcile_worker.rs`、`main.rs`、`api/mod.rs`、`api/photos/assets.rs`、`api/test_support.rs` |
| 索引ワーカーは、AI 処理が無効なら `coordinate_or_finalize` の先頭で SKIP し、`status: "skipped"` で ack する (`IndexAckStatus`)。バックエンドは skipped を何も記録しない (`record_index_ack`)。有効に戻すと、記録が無いか指紋が違うファイルとして reconcile が拾う。`process_ingestion` の中の古い SKIP (ok で ack していた) は消した | `workers/rag_index_worker/mod.rs`、`workers/rag_index_worker/backend.rs`、`workers/rag_index_worker/ingestion.rs`、`api/tasks.rs` |
| whisper が無効になった後のキュー済みの whisper の子は、ダウンロードせずに `{"disabled": true}` で完了する (保存済みの文字起こしが使えるときは、今までどおりそれを返す)。失敗ではないので partial にはしない | `workers/rag_index_worker/whisper.rs` |

### 確認

- `cargo test --lib` 645 件 (足したもの 2 件: skipped の ack は何も記録せず、partial は partial、ほかは ok で記録する / `ai_processing_enabled()` は保存した値にすぐ追いつき、何も無ければ無効)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): 起動のログで、RAG のイベントワーカーは `indexing="enabled"`、reconcile は `started first_pass_secs=120 interval_secs=1800` (今までどおり)。共有の dev の設定は切り替えていないので、無効にしたときの動きは単体テストだけで見ている。

## PA-35 (high)・PA-97 (medium): 子タスクが読んだ内容と指紋がずれ、古い子の結果で仕上げる

- PA-35: 画像・音声・動画は、Phase 1 の子 (ollama / yomitoku / whisper) が先にファイルを読むのに、ack に添える指紋は Phase 2 の始めに取っていた。子が読んでいる間に書き込みが終わると、途中までの内容から作った文字起こし・キャプションが、完成後の指紋で `ok` と刻まれた。書き込みの rerun で子が正しい内容を読み直しても、Phase 2 は「今のものとして索引済み」で SKIP して捨てた。
- PA-97: `task_results` を消すのは `complete()` と `spawn_children()` だけで、failed になった親の子の結果は残った。復活や同じ id での再投入で、古い子の結果のまま仕上げた。

| 何を変えたか | どこ |
| --- | --- |
| Phase 1 は、子の payload に子が読む内容の指紋 (`analyzed_fingerprint`: size・mtime_ns) を載せる。子は結果にそれを写して返す (`complete_child_for`、5 か所) | `workers/rag_index_worker/mod.rs`、`ollama.rs`、`ocr.rs`、`whisper.rs` |
| Phase 2 は子の結果の指紋 (`PrecomputedMedia.analyzed_fingerprint`) を今のファイルと比べ、違えば何も保存も ack もせず、Phase 1 として子を出し直す (出し直しで古い結果は消える)。合っていれば今までどおり仕上げる。子が読んだ内容と今の内容が同じなので、その時点の指紋での保存と ack は正しい | `workers/rag_index_worker/mod.rs` |
| 親が failed になったら、その子の結果を消す (`fail()` の requeue で使い切ったときと requeue なしのとき)。復活 (failed などの行への enqueue) と、古い failed の掃除 (`prune_failed`) でも消す。再試行 (まだ pending に戻るとき) は同じ実行の続きなので残す | `stores/task_queue_store.rs` |

### 確認

- `cargo test --lib` 646 件 (足したもの 1 件: failed になった親の子の結果は消え、復活しても空から始まる。ほかに、Phase 2 の組み立てが子の結果の指紋を拾うことを PA-95 のテストに足した)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE で `/_pa35/note.jpg` (benchmarks/OCR.jpg の写し) を置くと、子 (キャプション・OCR) を経て `rag_index_state` が `ok`・指紋はファイルと一致・残るタスクは 0。確かめたあとフォルダは消した。子が読んでいる間に書き換わる場合は実機では起こしていない。

## PA-93 (medium)・PA-138 (medium): 内容が同じファイルでも子がキャプション・OCR を回し、拡張子が変わる rename は SKIP される

- PA-93: 「索引済みで size・mtime が同じなら SKIP」と保存済みキャプションの再利用は Phase 2 と inline の経路にしか無く、Phase 1 は拡張子とメディア種別だけで ollama / yomitoku の子を必ず出していた。内容が変わっていないファイルでもキャプション (静止画・動画フレーム) と OCR を回し、結果は Phase 2 の SKIP で捨てた。
- PA-138: 拡張子が変わる rename は rag_index に回すが、rename は size も mtime も変えないので、SKIP されて名前・パス・パイプラインが古いまま残った。force を立てる経路が無かった。

| 何を変えたか | どこ |
| --- | --- |
| Phase 1 は、`is_indexed_and_current` で force でなければ子を出さず、そのまま process_ingestion に渡す (中の SKIP で終わる)。子なしで仕上げる 3 か所は `finalize_inline` 1 つにした | `workers/rag_index_worker/mod.rs` |
| ollama の子は、モデルを呼ぶ前 (到達確認の前) に保存済みの静止画キャプション / フレームキャプションを見て、今の指紋のものがあればそれを `caption_reused: true` 付きで返す (`reused_caption_result`)。whisper の子の `reusable_transcription` と同じ形 | `workers/rag_index_worker/ollama.rs` |
| Phase 2 は `caption_reused` を `PrecomputedImage.caption_reused` / `PrecomputedVideo.reused` に拾い、保存済みのものを書き戻さない | `workers/rag_index_worker/mod.rs`、`units.rs`、`ingestion.rs` |
| rag_event_worker は rag_index の payload に `force` を必ず入れ、拡張子が変わる rename だけ true にする。書き込みの後の索引は false (キューが pending の行の payload を差し替えるので、前の force を残さないため明示する) | `workers/rag_event_worker.rs` |

OCR は再利用していない。OCR の結果は指紋つきで保存する場所が無いので、使い回すには保存先から作ることになる。Phase 1 の SKIP で、内容が同じ `ok` のファイルでは OCR も走らなくなるので、残るのは force・`partial`・状態の行が無いときだけ。

### 確認

- `cargo test --lib` 648 件 (足したもの 2 件: 子の結果の `caption_reused` を静止画・動画とも拾い、無ければ立たない / 拡張子が変わる rename の rag_index は force が true、書き込みのものは false)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動、FUSE で `/_pa93/shot.png` に docs/assets/MD.png の写しを置いた):
  - 初回は ollama の子のキャプション 27 秒・OCR を経て `ok`。
  - 内容を変えずに書き込みで開いて閉じる (FileModified) と、`PATH_RESOLVE` → `SKIP` だけで、キャプション・OCR のイベントは出ない (子を出していない)。
  - `shot.jpg` に rename すると、force で索引し直され、ollama の子は `reused the stored image caption (content unchanged); caption_chars=1058` でモデルを呼ばず、OCR は走り、`image_caption`・`image_ocr`・`metadata` の 4 点が新しい名前で upsert された。
  - 確かめたあとフォルダは消した。動画のフレームキャプションの再利用は単体テストだけで見ている。

## PA-37 (high)・PA-91 (medium): 大きなファイルの点を 1 リクエストで送り、先に全部消していた。テキストの索引に上限が無かった

- PA-37: finalize は `delete_by_uuid` でそのファイルの点を全部消してから、全部の点を 1 本の JSON で upsert した。Qdrant の既定のリクエスト上限 32MB を超える大きさ (日本語でおよそ 1,000 ユニット) だと必ず拒否され、その時点で旧ベクトルは消えていた。再試行も同じ所で落ち、failed で止まった。
- PA-91: テキストの索引はファイルを丸ごとメモリに読み、全文をチャンクにした。巨大なログや CSV では、埋め込み (1 チャンク 0.15 秒ほど、検索と同じ 1 スロット) がコーディネータのループを何時間も止めた。

| 何を変えたか | どこ |
| --- | --- |
| `upsert_points` は 256 点ずつ送る (1 点 30KB ほどなので 8MB 弱) | `workers/rag_index_worker/qdrant.rs` |
| `replace_points_for_uuid`: 先に upsert し、そのあと uuid が同じで今回の id に無い点だけを消す (`must_not: has_id`)。点の id は (uuid, 何番目, 種類) から決まるので、残るユニットは上書きになる。途中で失敗しても旧ベクトルは残り、新旧が混ざるのは再試行までの間だけ。finalize はこれを使う | `workers/rag_index_worker/qdrant.rs`、`ingestion.rs` |
| テキストは `get_bytes_prefix` で先頭 4 MiB (`MAX_TEXT_INDEX_BYTES`) までしか読まない。切ったときは、途中で切れた UTF-8 の文字を落とし (`trim_partial_utf8_tail`。残すと UTF-8 と判定されず別の文字コードを当てにいく)、CHUNK のイベントとユニットの `extraction_warnings` に `truncated: …` を残す | `workers/rag_index_worker/backend.rs`、`units.rs`、`ingestion.rs` |
| 1 ファイルのチャンクは 2000 (`MAX_TEXT_UNITS`) まで。文書 (PDF など) の抽出テキストにも効く。超えた分は捨て、警告を残す | `workers/rag_index_worker/units.rs` |

上限は定数で、設定にはしていない。切った索引は `ok` で記録する (失敗ではないので `partial` にはしない。`partial` にすると 6 時間ごとに同じ所で切り直し続ける)。

### 確認

- `cargo test --lib` 653 件 (足したもの 5 件: 1 ファイルの点は 256 点ずつ upsert してから、今回の id 以外を消す (Qdrant のモックで順番と中身を見る) / 点が 0 件ならそのファイルの点を全部消す / 上限を超えた本文は切れて印が付く (バックエンドのモック) / 切れた多バイト文字を落とし、途中の他の文字コードのバイトは触らない / チャンクの上限)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動、FUSE で `/_pa91/big.txt` に 5MB の日本語テキストを書いた):
  - `truncated: indexed the first 4194303 bytes of the file` (4 MiB から切れた 1 バイトを落とした) で 957 ユニットになり、957 点が Qdrant に入った (256 点ずつ 4 回)。
  - 2 行に書き換えると 2 ユニットになり、Qdrant のそのファイルの点も 2 点になった (古い 955 点は消えた)。
  - フォルダを消すと点は 0 点。チャンクの上限 (2000) は、実機では埋め込みが 5 分かかるので単体テストだけで見ている。

## PA-92 (medium): 字幕トラックからの文字起こしが、ふつうの経路では一度も動かなかった

subtitles.rs と前の prs には「字幕があれば whisper を回さず、whisper が off でも字幕は読む」とあった。しかし字幕を読むのは Phase 2 (子なしの inline) で、子の文字起こしが無く、動画をダウンロードしてあるときだけだった。子を出すふつうの経路では、whisper の子が必ず whisper を回し、whisper が off なら子も出ず、字幕はどちらでも読まれなかった。

| 何を変えたか | どこ |
| --- | --- |
| `GET /api/v1/internal/files/:uuid/subtitles`: 保存されている blob から最初のテキスト字幕を文字起こしの形で返す (無い・このノードのディスクに無いときは 204)。ffmpeg はメディアジョブのゲートの Index の枠で走る | `api/media_meta.rs`、`api/mod.rs` |
| whisper の子は、保存済みの文字起こしの次に、動画ならこれを聞く (`stored_subtitles`、ゲート待ちも含めて 300 秒まで)。あれば `provider=subtitles` の文字起こしを返し、ダウンロードも whisper もしない | `workers/rag_index_worker/whisper.rs`、`units.rs`、`backend.rs` (`get_json_with_timeout`) |
| Phase 1 は whisper が off でも動画には whisper の子を出す。子は字幕が無ければ今までどおり `{"disabled": true}` で終わる。字幕があるかを確かめるために動画を tmpfs にダウンロードしないよう、バックエンドに聞く形にした | `workers/rag_index_worker/mod.rs` |

音声ファイル (字幕トラックを持つことはまず無い) は今までどおり、whisper が off なら子を出さない。子なしの inline の経路は、ダウンロード済みの一時ファイルから字幕を読むまま。

### 確認

- `cargo test --lib` 654 件 (足したもの 1 件: 字幕トラックのある保存済みの動画は字幕の言葉で 200、無いものとディスクに無いものは 204。テスト用の mkv は ffmpeg で作る)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動、FUSE で `/_pa92/clip.mkv` に 2 キューの SRT 字幕を持つ 4 秒の動画を置いた): whisper の子は `provider=subtitles; text_chars=50; chunks=2` で終わり、whisper は走らず、`media_transcript`・`video_frame_caption`・`metadata` の 3 点で `ok`。確かめたあとフォルダは消した。whisper が off のときの動きは、共有の dev の設定を変えていないので実機では見ていない。

## PA-257 (low)・PA-143 (medium)・PA-169 (medium)・PA-317 (low): 段 9 の残り

- PA-257: 空ファイルの索引完了イベントに `summary` が無く、バックエンドの `SummaryEvent` (Completed は summary 必須) として読めずに 422 で捨てられた。画面は「索引中」のままになった。`push_summary_event` は失敗を黙って捨てていた。
- PA-143: メディアメタデータのワーカーのデバウンスは FS 全体で 1 本のタイマーで、イベントのたびに 2 秒延び、上限が無かった。どこかで 2 秒未満の間隔の書き込みが続く限り、全メディアの EXIF 抽出と、上書きされたメディアの古い文字起こし・キャプションの破棄が進まなかった。
- PA-169: 写真の埋め込みモデルは、fp16 の推論が失敗すると `_load_embedding_model(force_fp32=True)` で読み直すはずが、先頭の「設定が同じなら何もしない」で return し、同じ fp16 のモデルでもう一度失敗した。
- PA-317 (PA-91 の実機確認で見つけた): 索引完了のイベントは全ユニットの要約をつないだ文字列をそのまま運んでいた (957 ユニットのファイルで 47 万字、チャンクの上限いっぱいなら 1MB ほど)。イベントバスの受け手の数だけ複製されるのに、唯一の読み手 (サイドバー) は status しか見ず、要約は別に取り直している。

| 何を変えたか | どこ |
| --- | --- |
| 空ファイルの完了イベントを `empty_file_completed_event` にまとめ、`summary: ""` を入れる。`push_summary_event` は届かなかったら warn を出す | `workers/rag_index_worker/ingestion.rs`、`backend.rs` |
| デバウンスは `collect_batch` に切り出し、最初のイベントから 10 秒 (`MEDIA_EVENT_MAX_WAIT`) で必ず区切る | `workers/media_metadata_event_worker.rs` |
| `embedding_force_fp32` を覚え、以後の読み込み (アイドルでのアンロード後や設定の変更後も) は最初から fp32 にする。常駐しているモデルが fp32 の規則で読んだものでなければ、設定が同じでも読み直す。覚えるのはプロセスの間だけ | `apps/ai-worker/face_worker.py` |
| 完了イベントの summary は 1000 字で切る (ログの `summary_chars` は切る前の長さのまま) | `workers/rag_index_worker/ingestion.rs` |

### 確認

- `cargo test --lib` 657 件 (足したもの 3 件: 空ファイルの完了イベントは `SummaryEvent` として読める / 2 秒未満で続くイベントでもバッチは上限で区切られる / 静かになればデバウンスで区切られる)。clippy 0 件。
- ai-worker の unittest 105 件 (足したもの 1 件: fp32 の再試行は fp16 のモデルを捨てて fp32 で読み直し、アンロード後の読み込みも fp32)。rag-face・rag-clip を再起動した。
- dev の実機 (release ビルドを入れて再起動):
  - FUSE の `/_pa257/e.txt` (1 バイト) を索引させてから summary の SSE を開き、`truncate -s 0` すると `{"status":"completed","summary":""}` が届いた。worker のログに「届かなかった」の warn は 0 件。
  - `/_pa317/m.txt` を 4000 行に書き換えると、75 ユニット・要約 37,084 字 (ログ) に対して、SSE の completed の summary は 1015 字 (1000 字 + 切った印) だった。
  - どちらのフォルダも消した。PA-143 と PA-169 は実機では起こしていない (fp16 の推論が失敗する GPU が dev に無い)。
