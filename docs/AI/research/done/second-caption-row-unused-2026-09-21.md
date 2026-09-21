# 2 本目の ollama 行を足しても RAG index がそれを使わない (2026-09-21)

dev で ollama のモデル行をもう 1 本 (`http://100.112.73.45:11434`, group `H100`, `gemma4:e4b`,
RAG index チェック付き) 足したのに、索引のキャプションが新しい行で走らない、という確認。

> **その後 (同日)**: この「上から順に空いた group」を「混雑していない group から」に変え、
> group が違うステージは同時に走るようにした。2 本目 (H100) がキャプションを持つようになっている。
> `prs/index-group-aware-scheduling-2026-09-21.md`。以下は変更前の記録。

## 結論 (2026-09-21 昼時点)

**仕様どおり。** RAG index のキャプション行は「候補の中から 1 本」であって、負荷分散先ではない。
チェックの付いた行は**フェイルオーバーの候補列**で、バッチごとに上から 1 本だけ選ばれる。
dev では 1 本目 (ローカル `127.0.0.1:11434`, group `gpu1`) が常に条件を満たすので、
2 本目まで降りてこない。

## dev の実測 (2026-09-21)

`ai_endpoints` (system_config.db) の LLM 行は 2 本、どちらも RAG index チェック付き:

| 順 | url | group | model | caption | chat_default |
| --- | --- | --- | --- | --- | --- |
| 1 | `http://127.0.0.1:11434` | gpu1 | gemma4:e4b | ✔ | ✔ |
| 2 | `http://100.112.73.45:11434` | H100 | gemma4:e4b | ✔ | |

- 索引ワーカーのバッチは全部 1 本目:
  `RAG index worker running a batch queue="ollama" endpoint="http://127.0.0.1:11434" group="gpu1"`
  (09:52〜14:09 の全バッチ)。キャプション行も `provider=ollama; model=gemma4:e4b` で成功している。
- `journalctl -u rag-index-worker` / `-u rag-backend` を 09-19 以降で grep しても
  `100.112.73.45` も `H100` も **1 件も出ない**。
- 行を足した直後 (13:54:24 に config 更新) に、バックエンド側の `fs::ai_chat::ollama` が
  新エンドポイントへ `gemma4:e4b` を pull している (13:54:48 開始 → 13:56:44 完了。
  リモートの `/api/tags` の `modified_at` も同時刻)。**エンドポイント自体は生きていて到達できる。**
  索引が使っていないだけ。

## 選択の規則 (workers/rag_index_worker)

`mod.rs` のキュー処理 (`for model_queue in ["ollama", "yomitoku", "whisper"]`) で、
キャプションキュー (`tasks:ollama`) は次の順に候補を絞る。**どの段でも並び順は `ai_endpoints` の順のまま**。

1. `caption_candidates` = RAG index チェックの付いた行 (config.rs:211)。0 本ならキャプション無しで完了。
2. `service_reachable` で到達不能を落とす。全滅ならバッチをキューへ返す。
3. `vision_capable_caption_rows` で画像を読めない行を落とす (Ollama は `/api/show`。
   **モデルが無ければここで pull が走る**)。
4. 残った候補を**上から順に** `acquire_group_slot(group)` に掛け、**最初に空いていた group の行**を採用。
   取れなければ 10 秒待って先頭から再試行。
5. 採ったエンドポイントが `active_caption` になり、そのバッチはその 1 行だけで走る
   (`select_caption_model` も `active_caption` → 無ければ `caption_candidates.first()`)。

つまり 2 本目が選ばれるのは **1 本目が落ちている / 画像を読めない / 1 本目の group スロットが埋まっている**
ときだけ。group スロットは「1 グループ = 物理リソース 1 つ、同時実行 1」の排他で、
埋まるのは**別のワーカー (別ノード) が同じ group を掴んでいる**場合。

## 1 台の dev では 1 本目の group が埋まらない

`rag_index_worker::run()` はループが 1 本で、キューを順に回して**一度に 1 バッチ**しか処理しない
(`tokio::spawn` はハートビート用だけ)。yomitoku や whisper のバッチも同じループの中で直列に走る。
したがってキャプションバッチが始まる時点で `gpu1` のスロットは常に空いており、
毎回 1 本目が採用される。**1 ノードに行を足しても索引のスループットは上がらない**
(group スロットは AI ノード分離 (`RAG_NODE_ROLE=ai`) のように**ワーカーが複数ある**構成のための調停)。

## どの行が索引に使われるかを変える条件

- 索引を 2 本目で走らせたいなら、候補列の先頭に来るようにする = 1 本目の
  「RAG index に使う」チェックを外す (チェック 1 本なら必ずそれが選ばれる)。
- チャットは別系統で、行の選択は `model_id` (UI で選んだ行)。索引のチェックとは独立。
- ワーカーの行表の再読込は既定 30 秒 (`AI_INDEX_REMOTE_CONFIG_REFRESH_SECONDS`)。
  実行中のバッチは古い行のまま最後まで走る。

## 関連

- `prs/llm-model-rows-2026-09-20.md` (行モデルの導入)
- `research/open/vision-model-fallback-2026-09-21.md` (チャット側は行を順送り、索引側は乗り換えない)
