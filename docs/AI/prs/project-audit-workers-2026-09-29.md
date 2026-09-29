# 監査 段 9: ワーカーの失敗・SKIP を空の成功にしない (2026-09-29)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 9。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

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
