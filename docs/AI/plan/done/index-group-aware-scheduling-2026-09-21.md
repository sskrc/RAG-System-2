# 索引のステージをグループ単位で賢く割り振る (2026-09-21)

前提の調査: `research/open/second-caption-row-unused-2026-09-21.md`
(2 本目の ollama 行が使われない理由)。

## 狙い

dev の実情は「`gpu1` = whisper / yomitoku / face / clip / ollama / 埋め込みが同居する 1 台」、
「`H100` = LLM しか無い 1 台」。いまの索引ワーカーは

- キャプション行を **`ai_endpoints` の並び順で最初に空いていた group** から採るので、常にローカル `gpu1`。
- キュー (`ollama` → `yomitoku` → `whisper`) を **直列**に 1 バッチずつしか回さない。

そのため H100 は遊んだまま、gpu1 がキャプションで数十分埋まり、その間 OCR も whisper も動かない。

やること:

1. **専用グループを優先する**。そのグループに他サービスが何本ぶら下がっているかで候補を並べ替え、
   LLM しか居ない group を先に採る。
2. **group が別なら同時に走らせる**。group = 物理リソース 1 つなので、H100 のキャプションと
   gpu1 の OCR は並行してよい。1 group = 同時 1 バッチは維持する。

## 効く条件と、効かない構成

- 1 台構成 (全部 `gpu1`) では候補が 1 つなので **今と完全に同じ**動き (直列・同じ行)。
- 分かれている構成でだけ、キャプションが専用機に寄り、gpu1 が他ステージに空く。

## 注意点 (実装前に確認済み)

- `queue_slots` の `acquire_slot` は **同じ holder の再取得を renew として常に許可**する
  (`api/tasks.rs` → `stores/task_queue_store.rs`)。ワーカー ID は安定名 1 つなので、
  スロットだけでは自分自身の 2 バッチを同じ group に並べてしまう。
  **in-flight の group をワーカー内でも持つ**こと。
- チャット優先 (`priority:<group>`)・yield・`unload_group_endpoints` は全部 group 引数を取るので、
  並列にしても group ごとに閉じている。
- 埋め込み (llama-server, gpu1 常駐) はスロットを取らない。並列化すると H100 のキャプション中にも
  gpu1 の埋め込みが走るが、これは今でも OCR バッチ中に起きていることなので変えない。
- バッチを claim してから group が埋まっていると分かると、タスクをキューへ返すことになる。
  claim の前に「このキューが使える group が全部埋まっているか」を**エンドポイント表だけで**判定し、
  埋まっていれば claim しない (プローブも打たない)。

## 段

| 段 | 内容 | 状態 |
| --- | --- | --- |
| 1 | `scheduler.rs` を新設し、候補エンドポイントを「同 group の他サービス数 → 表の並び順」で並べ替える。単体テスト付き | ⬜ |
| 2 | キューのループを group 単位の並列実行にする (`JoinSet`、in-flight group 集合、1 キュー 1 バッチ) | ⬜ |
| 3 | 空き group が無いときの扱い: 何も走っていなければ従来どおり待つ / 走っていれば claim せず次のキューへ | ⬜ |
| 4 | `cargo build` + `cargo test --lib` (scheduler と既存の worker テスト) | ⬜ |
| 5 | dev に配って実測: H100 のキャプションと gpu1 の OCR が同時に走るログを取る | ⬜ |
| 6 | `prs/` に記録、memory 更新 | ⬜ |

## 検証の観点 (段 5)

- `journalctl -u rag-index-worker` に `queue="ollama" ... group="H100"` と
  `queue="yomitoku" ... group="gpu1"` が**時間的に重なって**出ること。
- 同じ group のバッチが 2 本同時に出ていないこと。
- チャットを打った時に gpu1 のバッチだけが `index batch pausing` で止まり、H100 のキャプションは走り続けること。
- 1 台構成 (H100 行を外す) に戻したとき、従来どおり直列で回ること。
