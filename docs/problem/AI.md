総評
**設計は全体として合理的です。**特に良く出来ているのは:

FsEvent 駆動 + SQLite 耐久キュー — rag_event_worker.rs が単一エントリポイントになっており、リース期限切れでの再配布、親子タスク展開、既知の制約（ディレクトリ移動で path が陳腐化する）までコメントで正直に書かれている
GPU の排他制御 — グループ単位のスロット + 「隣を unload してから自分を load」+ チャット優先クレーム（yield マーカーで実際の GPU 使用状況を見る）。ローカル GPU 1 枚を複数モデルで共有する前提に対して、必要な設計がほぼ揃っている
tool loop — 同一シグネチャの連続失敗を 2 回で打ち切り、retryable/permanent の区別、破壊的操作を pending_operation で承認待ちにする。40 ステップ上限あり
Python ワーカー — _INFERENCE_LOCK + asyncio.to_thread、モード別プロセス分離（フラグを間違えても他家系のモデルを載せない）、アイドルリーパー + RSS 閾値での自己再起動
キャプションプロンプト — 「見えている事実だけ」「検索キーワード5〜10個（同義語・上位概念含む）」は検索用として的を射ている
一方で、**推論そのものより「モデルに渡す前後のデータ量」の設計に無理があります。**重要度順に挙げます。

1. チャット文脈の膨張（最重要・実質的に機能を壊している）
prompt.rs:87 の tool_result_message は、同一チャンク本文を 1メッセージ内に約7回入れています:

場所	回数
content（context_block の body = display_text 無トリム, rag_search.rs:1648)	1
tool_result.sources[] の source_text / display_text / search_text (prompt.rs:126)	3
workflow_state.found_sources[] の同3フィールド (prompt.rs:171)	3
search_text は filename: X\n + チャンク、source_text/display_text はチャンクそのもので、ほぼ同一文字列です。

top_k 既定 3、チャンク 1800 文字で概算すると 1回の search_rag の tool メッセージだけで約 38,000 文字。日本語はほぼ 1 文字 1 トークンなので num_ctx の 32,768 (config.rs:74) を初回の検索で超えます。top_k=10 なら約 12 万文字。

さらに workflow_state はツール呼び出しごとに毎回再送されるため、ステップ数に対して二次的に増えます（40 ステップ上限がある以上、これは効きます）。Ollama は超過分を黙って切り捨てるので、system prompt と tool 定義が先頭から落ち、ループが劣化します。

修正方針: sources に渡すのは source_key / filename / path / summary / relevance だけにし、本文は content の1箇所のみ。workflow_state は差分または source_key の一覧だけにする。

2. boolean 検索の候補数増幅
rag_search.rs:508 で candidate_top_k = max(top_k*4, 80) → 80 が下限。これが search_units に top_k として渡り、rag_search.rs:251 で candidate_limit = top_k*10 = 800 になります。

build_search_variants は最大 4 variant を返すので、1クエリあたり Qdrant から 800×4 = 3,200 点、複数クエリ（queries 配列）3件なら 9,600 点を with_payload: true（source_text 等が最大 12,000 文字）で取得します。数十 MB の JSON を取得・パースして、最終的に使うのは top_k 件（3〜10件）です。

3. 同期 DB アクセスを async 内でループ
rag_search.rs:301 の resolve_current_projection は候補1点ごとに get_inode_by_uuid + check_visible + get_path（同期 SQLite）を呼びます。spawn_blocking なし、メモ化なし（同一 uuid が variant ごと・ユニットごとに何度も引き直される）。上の 9,600 点と組み合わせると 1 検索で 1万回近い同期クエリが Tokio ワーカースレッドを塞ぎ、SSE ストリームやファイル配信まで巻き込みます。

HashMap<uuid, Option<(name, path)>> のローカルキャッシュを入れるだけで大半が消えます。

また ACL が後段フィルタなので、権限の狭いユーザーでは上位候補が全部落ちて再現率が下がります（安全側なので漏洩はありません）。Qdrant 側にテナント/ACL フィールドを持たせて事前フィルタにするのが本筋です。

4. チャンク重複の退化（実測）
rag_index_worker.rs:1008 の chunk_text は overlap_lines=3 を行の長さに関係なく保持します。3行の合計が chunk_size（1800）以上になると、オーバーラップが 100% 近くになり、1行ごとに1チャンクが生成されます。ロジックを再現して測りました:


1行200文字: チャンク数=  5 増幅率=1.40
1行400文字: チャンク数= 14 増幅率=2.30
1行450文字: チャンク数= 28 増幅率=3.70   ← ここで退化
1行900文字: チャンク数= 30 増幅率=3.87
日本語で1段落=500文字×20段落: 増幅率=3.55
段落1行の日本語文書、PDF/Office 抽出結果、OCR 出力、文字起こしはこの領域に普通に入ります。埋め込みコストと Qdrant 容量が 3.5〜3.9 倍、かつ近重複チャンクが検索結果を占有します（max_units_per_file=2 で部分的に緩和されてはいます）。

修正は1行: オーバーラップ保持を文字数で上限を付ける（例 chunk_size/4 を超えたら打ち切る）。

5. 日本語で lexical スコアが機能していない
rag_search.rs:1409 の tokenize_query は非英数字で分割しますが、Rust の is_alphanumeric() は漢字・かな・カナすべて true です。つまり「会議の議事録の場所」は1トークンになり、lexical_score は全文一致か 0 の二値になります。Yomitoku で日本語 OCR まで積んでいるシステムで、ハイブリッド検索の lexical 側が日本語では実質死んでいます。

文字 bi-gram（window(2)）を足すだけで大きく改善します。

6. 検索 variant が密ベクトルには無意味
rag_search.rs:1107 の variant は「記号を空白に置換した同じ文」で、BGE-M3 のベクトルはほぼ同一になります。それに対して variant ごとに埋め込み1回 + Qdrant 検索1回を直列で実行（rag_search.rs:264）。variant が必要なのは lexical 側だけなので、埋め込み・検索は元クエリ1回にし、lexical は variant で回すのが正しい切り分けです。埋め込みが必要な場合も embed_texts はバッチ対応なので 1 リクエストにまとめられます。

7. リネームで GPU パイプライン全再実行
filename: をチャンクの埋め込みテキストに焼き込んでいるため（rag_index_worker.rs:1141）、ファイル名変更が全チャンク再埋め込みを要求します。rag_event_worker.rs:53 はそれを承知で Upsert を積みますが、再インデックスは保存済み文字起こしを再利用しません（persist_media_transcription で書き戻しているのに読み戻す経路がない）。結果、2時間の動画をリネームすると whisper とフレームキャプションが丸ごと再実行されます。

ファイル名は別ユニット（または payload のみ）にすれば、リネームは Qdrant の set_payload で済みます。

8. CLIP / 顔検出にバッチがない
photo_index_worker.rs:1143 は 1 枚ずつ base64 で HTTP を叩き、main.py:262 側もグローバルロックで1件ずつ推論します。CLIP は batch 16〜32 で GPU 効率が桁で変わるので、数万枚の写真インデックスでは大きな差になります。

ただしこれは意図的なトレードオフでもあります（item 境界でチャット優先に譲る / 個別リトライ）。バッチサイズ 8〜16 程度でも譲渡の粒度は実用的なので、中間を取るのが良いと思います。

9. その他
llava:7b の日本語 — キャプションプロンプトは日本語出力を要求しますが、llava:7b の日本語生成品質は低く、索引テキストとして弱いです。qwen2.5-vl:7b などに既定を寄せる価値があります（select_caption_model の仕組み自体はモデル差し替えに対応済み）
埋め込みサーバー失敗時に CLI へフォールバックしない — embedding_native.rs:351 は run_llama_embedding_server(...).await? で即 return。サーバーが上がっているが 500 を返す場合、せっかく用意した CLI + バックエンド多段フォールバックが使われません
score_threshold なし — Qdrant は常に limit 件返すので、無関係な候補も必ず文脈に入ります。加点（+0.18 等、rag_search.rs:322）は手調整の定数で、dense_score が 0〜1 の中では相当大きい影響です。閾値と、可能ならリランカ（軽量 cross-encoder）を検討する余地があります
AI_OLLAMA_NUM_CTX=auto が実は「最大値」 — 常に 32,768 を要求するので、7B 以上のモデルでは KV キャッシュの VRAM が無駄になります。名前と挙動が一致していません
優先順位としては 1 → 4 → 3 → 5 が投資対効果で圧倒的です。1 と 4 は「モデルを変えずに品質が上がる」類で、しかも 4 は数行の修正です。手を付けるなら、この4件をこの順で追跡用の一覧ファイルにしてから1件ずつ潰す形にしましょうか。監査結果を共有用のページとして公開することもできます。

---

## 修正進捗 (2026-09-12)

コードと突き合わせた結果、9 項目すべて妥当と判断(検証メモは下記)。優先順位 1→4→3→5 に加え、変更が閉じている 2・6・9b も同じ作業で修正する。1 件直すごとにここへ ✅ を付けて commit する。

- [x] ✅ 1 チャット文脈の膨張 — 修正済み(2026-09-12)。`tool_result_message` の AI 向け投影で `sources` から source_text/display_text/search_text と null フィールドを落とし summary は 240 字、`workflow_state.found_sources` は source_key/filename/path/unit_type/relevance だけにした。本文は `content` の 1 箇所のみ。UI へ流れる `result.sources` は無変更。テスト: prompt.rs `tool_result_message_carries_each_chunk_body_once`
- [x] ✅ 4 チャンク重複の退化 — 修正済み(2026-09-12)。`retain_overlap` でオーバーラップを行数に加えて chunk_size/3 文字で打ち切る(最悪でも再出力 1.5 倍)。500 字段落×20 行: 18→7 チャンク(3.55→1.30 倍)、900 字行×30: 30→15 チャンク(3.87→1.0 倍)。短行 3 行オーバーラップは維持。テスト 3 本追加(rag_index_worker.rs tests)
- [x] ✅ 3 同期 DB アクセスのループ — 修正済み(2026-09-12)。`ProjectionCache`(uuid→現ファイル名/パス、不可視も None で記録)を search_rag 呼び出し単位で共有し、variant・boolean サブクエリ間で同一 uuid を 1 回しか引かない。採点処理全体(`score_variant_hits`)は `tokio::task::spawn_blocking` に移し、同期 SQLite が Tokio ワーカーを塞がないようにした。ACL の Qdrant 事前フィルタ化は未着手(7 と同じ payload 設計判断)
- [x] ✅ 5 日本語で lexical が死んでいる — 修正済み(2026-09-12)。`tokenize_query` が CJK 連続部分を文字 bi-gram に展開(英数字語はそのまま、単独漢字は保持、単独かなは捨てる)。「会議の議事録の場所」は 1 トークン→8 bi-gram になり lexical_score が段階値を返す。determine_match_reason のトークン一致も同じ関数なので加点側も改善。テスト 4 本追加(rag_search.rs tests)
- [x] ✅ 2 boolean 検索の候補数増幅 — 修正済み(2026-09-12)。サブクエリごとの Qdrant 取得を `boolean_candidate_limit` = candidate_top_k×3 (60〜600) に固定(80 単位なら 800→240 点)。search_units 側の既定下限も top_k×10 → top_k×2 に下げた。ファイル集合の交差に必要な candidate_top_k=80 自体は維持
- [x] ✅ 6 検索 variant の埋め込み重複 — 修正済み(2026-09-12)。variant 全件を `embed_queries` の 1 リクエストで埋め込み、cos≥0.97 の近似重複ベクトルは Qdrant 検索をスキップ(パス末尾のような別ベクトルだけ追加検索)。採点は全ヒット×全 variant で lexical/加点を計算して最良を採用するので、スキップした variant も lexical 側には効く。stats に skipped_variants / dense_query_count を追加
- [x] ✅ 9b 埋め込みサーバー失敗時の CLI フォールバック — 修正済み(2026-09-12)。`embed_texts_with_report` は llama-server が Err を返したら stderr に記録して既存の CLI + バックエンド多段フォールバックへ進む(CLI 候補が無い場合のみサーバーのエラーを即返す)。全経路失敗時のエラー文にサーバー側のエラーも併記
- [-] ⏸ 7 リネームで GPU パイプライン全再実行 — Qdrant payload 構造と文字起こし再利用経路の設計判断が必要。別タスク
- [-] ⏸ 8 CLIP / 顔検出のバッチ化 — ai-worker の HTTP API 変更を伴う。別タスク
- [-] ⏸ 9a llava 既定モデル変更 / 9c score_threshold・リランカ / 9d NUM_CTX auto の意味論 — 運用環境と実データでの調整判断が必要。別タスク

### 検証メモ (2026-09-12 のコード突き合わせで判明した補足)

- **1 の Ollama 切り詰め機序**: /api/chat は system メッセージを残して古い非 system メッセージから落とす。system プロンプトとツール定義が消えるのは「最後の 1 メッセージ単体が num_ctx を超えた」ときだけ。top_k=3 の約 38,000 字ならその条件に達しうるので結論は同じだが、軽い場合の症状は「ユーザーの質問と過去の tool 結果が消える」。
- **2 の 3,200 点は上限値**: 純日本語クエリは記号がないため variant が 1〜2 件に dedupe されがち。4 件になるのはパス形式か括弧入りクエリ。
- **3 は文書より深刻**: メタデータ SQLite の読み取りは stores/metadata_store_sqlite.rs の単一 `Mutex<Connection>` なので、Tokio スレッドを塞ぐだけでなくプロセス内の全読み取りと直列化する。
- **4 の増幅率**: chunk_text を移植して再計算し、表の 5 行とも一致(5/1.40, 14/2.30, 28/3.70, 30/3.87, 18/3.55)。既存テストはユニット数 >1 しか見ていないため退化を検出できない。
- **1 の修正上の制約**: `result.sources` は UI イベントと最終回答の sources にそのまま流れる(runtime.rs)ので、削減は tool_result_message の AI 向け投影で行う。
