# インデックスは埋め込みの窓を待つ: 窓が 204 でもファイルを失敗にしない (2026-11-15)

AI-Router が埋め込みを常駐から外した (ai-router の `embedding-not-resident-2026-11-15.md`、`docs/ai-router.md` の「埋め込みを常駐から外したこと」)。
埋め込みのモデルもほかと同じ規則になり、同じグループで別のモデルが部屋を持っていると、埋め込みの行の窓は `204` で返る。
アイドルのあとの最初の要求は、モデルの読み込みの分だけ遅れる。

直す前は、`EmbeddingRuntime::window()` が 5 秒だけ窓を頼み、取れなければ「AI-Router gave no window」でそのファイルを失敗にしていた (試行回数を使い、5 回で parked)。
チャットや caption の窓が部屋を持っているあいだ、索引に入るはずのファイルが次々と失敗になる筋だった。

## 入ったもの

| 何を変えたか | どこ |
| --- | --- |
| 窓が `204` のあいだは頼み直す (1 回 5 秒のロングポーリング + 1 秒の間隔、1 ファイルあたり 60 秒まで)。ルーターは需要を 60 秒覚えるので、頼み直しが順番を保つ | `workers/rag_index_worker/embedding.rs` `window` |
| 60 秒で取れなければ `EmbedError::NoRoom`。ファイルは**失敗にせず**キューへ返す (`release_batch`、試行回数を使わない)。同じバッチの残りも処理せずに返す | `ingestion.rs` (`Indexed::waits_for_room`)、`mod.rs` (`CoordinationOutcome::WaitsForRoom`) |
| `NoRoom` のあと 30 秒は、窓を頼まず (手元のファイルは即返す)、`answers()` が false を返してゲートを閉じる。ファイルの解析だけが空回りしない | `embedding.rs` (`no_room_until`)、`mod.rs` (ゲートの TTL を捨てる) |
| ルーターが 30 分続けて窓を出さなければ、1 ファイルだけ失敗にする (次のファイルはまた 30 分の猶予)。部屋が空かない故障を、キューが永遠に待たない | `embedding.rs` (`no_room_since`、`WindowPace::give_up`) |
| 停止の要求で待ちを抜ける (`EmbeddingRuntime::stop`、`run` の停止の処理から)。ファイルは返る | `embedding.rs`、`mod.rs` |
| 窓は要求 (16 件) ごとに見直す。ファイルの途中でルーターが窓を引き上げても (`yield`)、閉じた窓へは送らず頼み直す | `embedding.rs` `embed` |
| リネームのベクトル更新 (最善努力) は窓を 1 回だけ頼み、待たない | `embed_texts_if_room`、`mod.rs` |
| 失敗のままにしたもの: ルーターに届かない・トークンを断られる・モデルが変わった | 変更なし |
| 「resident」「always-resident」のコメントを今の事実 (同じ規則・窓は部屋が無ければ `204`・最初の要求で載る) に直した | `embedding.rs`、`mod.rs` |

## 検索の問い合わせ (`interactive`)

窓を使わず、呼びの時間切れは AI-Router のクライアントの 600 秒 (`WORK_TIMEOUT`)。`search/rag.rs` と `index_router::embed_queries` に短い時間切れは無く、変更なし。
アイドルのあとの最初の 1 件が数秒遅れるだけで失敗しない (試験 `the_first_query_after_the_model_was_left_alone_is_only_late`)。

## 試験

- `ingestion.rs` `window_wait_tests`: 窓が `204` を 2 回返してから取れる場面でファイルが索引に入る (`finalize_units` を通し、Qdrant への upsert まで)・時間内に取れなければ返る (upsert なし・ゲートが閉じる・次のファイルは頼み直さない・開いてから索引に入る)・上限を超えると失敗・トークンを断られる/ルーターが無いと失敗・停止の要求で待ちを抜ける。
- `fake_router.rs`: `deny_windows` (次の N 回の窓を `204`)・`embed_delay_ms` を足した。
- 変異: (a) `NoRoom` を失敗にする (`waits()` を常に false) → 待つ試験と返す試験が落ちる。 (b) 待ちを上限なしにする (`patience` を無視する) → 返す試験と上限の試験の 2 本が終わらない (30 秒で打ち切って確認)。

## 判断

- 窓の待ちで主ループを止めるのは、1 ファイルあたり最長 60 秒で、`NoRoom` のあとの 30 秒は待たない。ゲートが閉じているあいだは、削除・リネームのキューも取らない (埋め込みが答えないときと同じ扱い。削除は埋め込みを要らないが、ゲートは親のキュー全部のもの)。無限に待たず、キューに戻して次の回に任せる形にした。
- 失敗の上限 (30 分) は、AI-Router の方針 (載せ替えを待つ需要は窓をもらったのが古いトークンから、最大保持は 20 分) より長く取った。正常な混み方では失敗にならない。
