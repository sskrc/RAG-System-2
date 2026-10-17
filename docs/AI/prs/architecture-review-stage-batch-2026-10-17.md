# ステージ主導のバッチを runner 1 つにし、チャットの側は InteractiveLease 1 つにした (段 J4、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 J4 (AR-43)。前の段: `architecture-review-arbiter-2026-10-17.md`。

ステージ主導のバッチは、RAG のインデックスのワーカーと写真のインデックスのワーカーが別々に書いていた。手順は同じで、次のとおり。

1. グループを取る。
2. 隣のサービスを退避する。
3. 一定の間隔で lease を延ばす。
4. チャットが要求したら譲る。
5. 届かなければタスクを返す。

振る舞いは食い違っていた。

- RAG は混んでいないグループを先に選び、グループが違えば同時に走らせた。写真は空いている最初のグループを取り、顔 → CLIP を 1 本ずつ流した。
- チャットに譲るとき、RAG は譲る前と戻った後の両方でグループ全体を退避し、ホスト型の API では譲らなかった。写真は自分のクライアントを外すだけで、戻った後は退避しなかった。
- 写真は、`common/gpu_group.rs` の `unload_group_endpoints` と同じ処理を、Ollama の `/api/ps` の解析まで自前で書き直していた (`unload_group_neighbors`)。

チャットの側も、ターンの要求 (`ChatGpuPriorityGuard`) と文字起こしのツールの番 (`WhisperTurn`) が別の型だった。

## 変えたこと

### runner (`workers::stage_batch`)

- バッチの手順を `StageRunner` の 1 つにした。
  - 1 パスごとに、空いているグループを段に配る。先に、まだバッチを持たない段に配り、余ったグループをすでに動いている段に回す (`dispatch_stages`)。
  - 段ごとの流れは次のとおり。
    1. 仕事があるかを見る。
    2. 構成のエンドポイントを使えるものに絞る。
    3. 混んでいないグループから調停役に借りる。どれも他が持っていれば、そのグループを待ちに回す。
    4. バッチをまとめて claim する (届くグループの数で割った分)。
    5. 別のタスクで走らせる。
  - 走るバッチは、グループを空けてから始め、`LeaseKeeper` が lease とグループの持ち分を延ばす。終わったらグループを空けて返す。panic しても、グループは返り、タスクは lease が切れると戻る。
  - エンドポイントが 1 つも無い段は、ワーカーに渡す (`without_endpoint`)。届くエンドポイントが無ければ、取った分を 60 秒後に戻す。
- バッチがグループを持っている間の手は `GroupTurn` にまとめた。
  - `yield_to_chat`: 品目の区切りで呼ぶ。チャットの要求があれば、グループを空け、譲った印を付け、要求の終わりを待ち、もう一度空ける。ホスト型の API (`is_local` が偽) では譲らない。
  - `empty_group`: グループの全部のモデルを降ろす (`gpu_group::unload_group_endpoints`)。
- ワーカーごとに違うところは `StageProcessor` にした: 段の構成のエンドポイント・分かっている不通・使えるエンドポイントの絞り込み・エンドポイントが無いときの扱い・1 バッチの処理。
  - RAG (`rag_index_worker/stages.rs`): キャプションは「RAG index に使う」を付けた行、ほかはそのサービスの行。到達の確認は 30 秒覚え、キャプションは画像を読める行に絞る。行が無ければ、キャプションはキャプション無しで完了し、ほかの段は失敗にする。処理は今までの段の関数で、区切りの譲りはバッチの `GroupTurn` を通す (`RemoteFlags.turn`)。
  - 写真 (`photo_index_worker.rs` の `PhotoStages`): そのサービスの行を毎回確かめる。行が無ければ失敗にする。処理は今までのラウンドで、区切りで `yield_to_chat` を呼ぶ。lease はラウンドごとでなく runner が延ばす。
- 写真のインデックスにも、混んでいないグループの選び方とグループごとの並行が入った (顔と CLIP が別のグループにあれば同時に走る)。チャットに譲るときと戻った後にグループを空けるのも、RAG と同じになった。`unload_group_neighbors`・`pause_photo_for_chat_priority`・自前の lease の延長を消した。
- RAG のインデックスのワーカーから `scheduler.rs` を消した (群の選び方・配り方は runner に、RAG だけのものは `stages.rs` に)。`RemoteFlags` の `active_group`・`active_group_is_local_resource` は `turn` に置き換えた。

### チャット (`InteractiveLease`)

- チャットの GPU の番は `common::arbiter::gpu::InteractiveLease` の 1 つにした。ターン・サブエージェント・文字起こしのツールが同じ規則に従う。
  - `for_turn`: ターンとサブエージェント。方針が認めれば要求 (Claim) を立て、認めなければ横で進む (Beside)。
  - `for_tool`: グループを空けて使うツール (whisper)。要求とバッチの譲りを待つか、要求が認められなければバッチより先にグループを持つ (Held)。どちらも上限まで待つ。
  - `wait_for_batches`: 要求の後でバッチが譲るのを待つ (チャットの「queue_wait」)。
  - 落とせば返る (panic でも、PA-251)。要求は 10 秒ごとに延び、終わりは方針の余韻の後。
- `ChatGpuPriorityGuard`・`WhisperTurn`・`wait_for_batch_to_yield` を消した。

## 確かめたこと

- 全体の試験 (Rust 1539 件)・clippy が通った。
  - 配り方とグループの選び方の試験は、runner に移した (`stage_batch.rs`)。分かっている不通は、偽のワーカーで与える。
  - ホスト型の API は譲らない。
  - 文字起こしのツールは、方針が off ならバッチと同じようにグループを持つ (`InteractiveLease::for_tool`)。
  - ターンが panic しても要求は消える。
  - チャットの方針の環境変数を変える試験は、互いに待つようにした (`POLICY_ENV_TEST`)。環境変数も調停役もプロセスに 1 つなので、並列の試験が互いの値を見ていた。
- dev に入れて確かめた。
  - 新しい画像を 3 枚置き、キャプションのバッチ (2 件) が gpu1 で走っている最中 (1 件目の 8 秒後) に、入力中の通知でチャットの要求を立てた。
    - バッチは 1 件目の区切り (23:41:34) で「batch pausing」となった。
    - グループを空けて譲り、要求が切れた後の 23:41:48 に「batch resuming」となって 2 件目に進んだ。
  - 3 枚とも `rag_index_state` は `ok`、写真の行は `ready` になった。写真の顔と CLIP のバッチは、runner の「running a batch」(worker="photo index worker") として gpu1 で順に走った。
