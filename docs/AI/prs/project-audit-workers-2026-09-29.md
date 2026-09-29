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
