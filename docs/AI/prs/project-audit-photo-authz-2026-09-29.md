# 監査 段 7: 写真の人物・グループの認可 (2026-09-29)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 7。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## PA-58 (medium): クラスタ / 人物の可視性の判定が先頭 24 件しか見ず、自分の写真がある人物・クラスタが見えなくなる

`cluster_has_visible_assets` と `person_has_visible_assets` は、そのクラスタ (人物) の写真を撮影日時の新しい順に 24 件だけ取り、その中に見えるものがあるかで判定していた。取る SQL は ACL を見ないので、新しい 24 件が全部他人の非公開の写真だと、もっと古い自分の写真があっても、その人物もクラスタも見えなかった。1 件ごとに `get_inode` (3 クエリ) も引いていた。

| 何を変えたか | どこ |
| --- | --- |
| `clusters_with_visible_assets` / `people_with_visible_assets`: id の一覧 (500 件ずつ) について、見える写真に顔があるものを 1 本の SQL で返す。見えるかは既にある `append_asset_visibility_filter` (`check_visible` の SQL 版) と、利用者の索引の規則 (`append_user_index_filter`)。別のバックエンドの写真 (この DB に inode の行が無い) は SQL で決められないので、まだ見えていない id の分を `foreign` として返す | `stores/photo_store/faces.rs` |
| `visible_cluster_ids` / `visible_person_ids` / `visible_people`: 上を呼び、`foreign` の写真だけ `check_visible` で見る。問い合わせが失敗したら何も見せない。`clusters_visible` / `person_has_visible_assets` / `group_members_visible` はこれを使う。クラスタの無い人物は今までどおり誰にでも見える (顔を割り当てる前の空の人物) | `api/photos/visibility.rs` |
| 一覧の絞り込みを 1 回の問い合わせにした: 人物の一覧・人物グループの一覧 (メンバーの絞り込み)・顔クラスタの一覧 | `api/photos/people.rs`、`api/photos/faces.rs` |
| AI チャットの人物名の展開は、同じ 24 件の判定の複製 (`photo_person_has_visible_assets`) を持っていたので、Web と同じ `person_has_visible_assets` にした | `ai_chat/rag_search.rs` |

顔クラスタの一覧が LIMIT の後で絞る件 (PA-59) と、人物の解決が見える範囲を見ない件 (PA-18・PA-55) は、この部品を使って別に直す。

### 確認

- `cargo test --lib` 606 件 (足したもの 1 件: 1000 の写真 1 枚が他人の非公開の写真 29 枚より古いクラスタも 1000 に見える・他人の写真しか無いクラスタと人物は見えない・存在しない id は入らない・管理者は全部・別のバックエンドの写真は `foreign` で返る)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): 件数と応答時間だけを見た (中身は読んでいない)。顔クラスタの一覧 (limit=300) は 168 件で直す前と同じ、応答は 46 ms → 14 ms。dev には人物が 0 件なので、人物の一覧は比べられなかった。
