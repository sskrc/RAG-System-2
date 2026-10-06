# 監査 段 7: 写真の人物・グループの認可 (2026-09-29)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/done/project-audit-fixes-remaining-2026-09-28.md) の段 7。
調査: [project-audit-2026-09-25.md](../research/done/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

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

## PA-18 (high)・PA-55 (medium): 人物の名前の解決が、ほかの利用者だけに見える人物まで照合する

PA-18: AI チャットの photo_search の people 引数 (`resolve_photo_people`) と、スキーマに載っていないが名前で呼べる photo_people (`photo_people_impl`) は、全員の人物を見える範囲で絞らずに照合していた。他人の非公開の写真にしか写っていない人物の名前・別名・写真数・顔の数・cluster_keys が、結果の本文と raw.meta に出た。1 文字ずつ試せば名前を並べられた。PA-55: Web の写真検索 (`POST /photos/search` と `POST /photos/assets`) の `resolve_people_from_query` も同じで、LIKE の部分一致のフォールバック (最大 20 件) も絞っていなかった。

| 何を変えたか | どこ |
| --- | --- |
| `resolve_photo_people(state, uid, …)` と `photo_people_impl` は、`visible_people` (PA-58) で絞った人物の中だけで照合する | `ai_chat/tools.rs` |
| `resolve_people_from_query(state, query, uid)`: 名前の照合も、LIKE のフォールバックも `visible_people` で絞る。統合検索 (`run_page`) では索引の持ち主 (本人、公開共有なら共有の作成者) として解決する。公開共有に返す人物は、前から共有の中の人物だけ (`resolve_people_for_share_query`) | `api/photos/assets.rs`、`api/photos/search_unified.rs` |
| テスト用に、顔検出を通さずに顔とクラスタを作る `PhotoStore::seed_face_for_tests` | `stores/photo_store/mod.rs` |

### 確認

- `cargo test --lib` 608 件 (足したもの 2 件: 1000 の写真の田中太郎と、2000 の非公開の写真の田中花子。Web の解決は、名前を全部書いても他人の人物は出ず、部分一致のフォールバックでも自分に見える人物だけ・2000 には田中花子だけ / AI の `resolve_photo_people` は「田」で田中太郎だけ、「田中花子」は解決できない語になる、photo_people の一覧にも田中花子は出ない)。clippy 0 件。
- dev の実機: release ビルドを入れて再起動した。dev には人物が 0 件なので、名前の解決は実機では比べられなかった。

## PA-22 (high)・PA-56・PA-57・PA-60 (medium): 人物・クラスタの割り当て・類似グループ・人物グループの変更が、対象が見えるかを確かめない

- PA-22: `PATCH /photos/people/:id` は対象の人物が見えるかを見ておらず、id を順に送れば他人の人物の名前・別名が読め、改名もできた。`primary_cluster_id` は確かめずに渡り、見えないクラスタを他の人物から奪えた。
- PA-56: `POST /photos/face-clusters/:id/person` は、割り当て先の人物が見えるかを見ていなかった。
- PA-57: `PATCH /photos/similarity/groups/:id` は状態を書き換えて配信したあとで、見える写真が無ければ 404 を返していた。
- PA-60: 人物グループの改名とメンバーの移動は、対象のグループを確かめていなかった (削除だけは確かめていた)。一覧は、見える人物のいないグループの名前も返していた。

| 何を変えたか | どこ |
| --- | --- |
| 共通部品 `require_person_visible` / `require_person_group_visible` / `require_similarity_group_visible` (見えなければ、無いときと同じ 404 の `Response`)。グループを変えられるのは、メンバー全員が見えるとき (削除の規則をそのまま)。一覧の `group_listed_for` は、見えるメンバーが 1 人でもいるか、メンバーがいないとき | `api/photos/visibility.rs` |
| 1 件を読む `get_person` / `get_person_group` / `get_similarity_group`。類似グループの状態の更新のあとの読み直しは、新しい 500 件 (と、その前の prune と backfill) の中から探すのをやめて 1 件だけ読む (PA-25 の後半) | `stores/photo_store/people.rs`、`stores/photo_store/similarity.rs` |
| patch_person と merge_person は先頭で人物を確かめる。触るクラスタ (`cluster_ids` と `primary_cluster_id`) は全部見えること。見える人物でも、他人の写真にあるクラスタは `cluster_ids` の置き換えで外さずに残す | `api/photos/people.rs` |
| assign_cluster_to_person は割り当て先の人物も確かめる | `api/photos/faces.rs` |
| patch_similarity_group は書く前に確かめる | `api/photos/faces.rs` |
| patch_person_group・move_people_to_person_group・delete_person_group は先頭でグループを確かめる。list_person_groups は見える人物のいないグループを出さない | `api/photos/people.rs` |
| テスト用の `seed_similarity_group_for_tests` | `stores/photo_store/mod.rs` |

### 確認

- `cargo test --lib` 612 件 (足したもの 4 件。写真 2 枚 (1000 のものと、2000 の非公開のもの) で: 2000 の人物は、空の PATCH も改名も 404 で名前は変わらない・他人のクラスタを主クラスタにする PATCH は 404・両方の写真に写る人物は `cluster_ids: []` でも 2000 の写真のクラスタが残る・2000 の人物への統合は 404 / 自分のクラスタを 2000 の人物に割り当てるのは 404 で、両方に写る人物にはできる / 2000 の写真だけの類似グループは 1000 からは 404 で状態は pending のまま、2000 からは変えられる / 2000 の人物だけのグループは 1000 から改名もメンバーの移動もできず、一覧にはメンバーのいないグループだけが出る)。clippy 0 件。
- dev の実機: release ビルドを入れて再起動し、人物・人物グループ・顔クラスタの一覧が今までどおり返ることを見た (件数 0 / 0 / 168)。

## PA-204 (medium): 写真のプレビューの再生成と再索引が「見えるだけ」で通る

派生物はアップロードのときに作るのが決まりで、リクエストで作ってよいのは再生成のボタン (キャッシュを捨てて 202) だけ。その入口 `regenerate_asset_preview` と再索引の `reindex_asset` は、見えるかしか確かめていなかった。読み取りだけで共有されたユーザーが、他人の写真のプレビューを捨てて全編のトランスコードを何度でも起こせ、再索引で顔の手動の修正がずれる (PA-61) のも起こせた。

| 何を変えたか | どこ |
| --- | --- |
| `require_asset_writable`: 見えなければ 404、見えてもファイルの Write・所有者・管理者のどれでもなければ 403 | `api/photos/visibility.rs` |
| プレビューの再生成と再索引が先頭で呼ぶ | `api/photos/preview.rs`、`api/photos/assets.rs` |
| フロントは、再生成が 403 のとき、写真のプレビューを「失敗」の表示にせず元のままにして理由だけを出す (何も捨てられていない) | `components/Photos/PhotoExplorer.tsx` |

### 確認

- `cargo test --lib` 613 件 (足したもの 1 件: 2000 が 1000 に Read だけで共有した写真は、1000 からは再生成も再索引も 403・共有されていない 3000 には 404・2000 は 202)。clippy 0 件。tsc 0 件、eslint はエラー 0 (警告 1 件は前からの 831 行目)。
- dev の実機: release ビルドを入れて再起動した。無認証の dev では操作者が管理者なので、断る側は単体テストで見ている。

## PA-25 (high): 類似グループの一覧 (GET) が writer を握ったまま、毎回数百回の全表走査を伴うバックフィルを実行する

`list_similarity_groups` は pending (か未指定) のとき、共有の writer を握ったまま prune と backfill を走らせていた。backfill は pending が limit に届かない限り、直近の最大 1,000 枚について毎回候補を探し (1 回ごとに `photo_assets` の全表走査)、グループにならない写真を何度でも探し直すので収束しなかった。合成 DB の見積もりで 1 リクエスト約 25 秒 writer を塞ぎ、そのあいだ FUSE の書き込み (マウント全体) が止まった。公開共有の写真の画面からも、未認証で起こせた。

| 何を変えたか | どこ |
| --- | --- |
| `list_similarity_groups` は reader で読むだけ。写真の削除で 1 枚しか残っていないグループは出さない (次の手入れで消える) | `stores/photo_store/similarity.rs` |
| `maintain_similarity_groups(target, tried)`: prune (1 トランザクション) → pending の数と候補を reader で読む → 写真 1 枚ごとに writer を取り直してグループを作る。グループにならなかった写真は `tried` に入れて、次の手入れからは探さない。prune は消した数を返す | `stores/photo_store/similarity.rs` |
| photo_similarity_worker が、起動時と 10 分ごとに手入れをする (spawn_blocking)。何か変わったら SimilarityChanged を 1 回出す。ある写真のジョブが来たら (索引し直された)、その写真を `tried` から外す | `workers/photo_similarity_worker.rs` |

### 確認

- `cargo test --lib` 614 件 (足したもの 1 件: 一覧は何も消さず、1 枚だけになったグループを出さない・グループにならない写真は 1 回目の手入れで `tried` に入り、2 回目は何も変えない)。一覧が冗長なグループを消すことを見ていた既存のテストは、手入れを呼んでから一覧を見るようにした。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): `GET /photos/similarity/groups?status=pending&limit=80` は 51 件で 24〜55 ms、`?limit=50` は 49 件で 11〜22 ms。起動時の手入れはエラー無しで、変えたものは無かった (ログが出ない)。直す前の GET は、共有の dev に書き込む (backfill) ので測っていない。

## PA-59 (medium): 顔クラスタの一覧が LIMIT の後で可視性を絞り、次のページを読む手段も無い

`list_face_clusters` は SQL で face_count の順に LIMIT / OFFSET を切ってから、見えないクラスタを落としていた。返すのは配列だけで、has_more も next_offset も無い。フロントの人物の画面は limit=300 で 1 回読むだけだったので、先頭 300 件に他人のクラスタが多いと、自分のクラスタがその先にあっても出なかった。類似グループの一覧 (本人用と公開共有用) と、公開共有の顔クラスタの一覧も同じ形だった。

| 何を変えたか | どこ |
| --- | --- |
| `fill_page(start, page_size, fetch, keep)`: 見えるものが page_size に届くか行が尽きるまで次の行を読み、次のページの始まりを読んだ行数で返す (`search_assets` と同じやり方。1 回に読むのは 5,000 行まで)。`keep` はバッチをまとめて判定するので、顔クラスタはバッチごとに `visible_cluster_ids` の SQL 1 本で済む。SQL の LIMIT の前で絞るのではなくこの形にしたのは、別のバックエンドの写真 (SQL で決められない) も同じ判定で扱えるから | `api/photos/mod.rs` |
| 応答を `{clusters, next_offset, has_more}` / `{groups, next_offset, has_more}` にした: 顔クラスタと類似グループの一覧、本人用と公開共有用の 4 つ。類似グループの store に offset を足した | `api/photos/faces.rs`、`api/shares.rs`、`stores/photo_store/similarity.rs`、`stores/photo_store/faces.rs` |
| フロントは顔クラスタを最後のページまで読む (`readAllPages`、20 ページまで)。類似グループは画面に出す最初のページだけ読む | `components/Photos/photoShared.ts`、`components/Photos/PhotoExplorer.tsx` |

### 確認

- `cargo test --lib` 616 件 (足したもの 2 件: `fill_page` は見えない行を飛ばして埋め、次の始まりを返す・何も残らなければ最後まで読んで終わる / 顔クラスタの一覧を 1 件ずつ next_offset でたどると、1000 に見えるクラスタが全部、それだけ出る)。clippy 0 件。vitest 989 件 (足したもの 3 件: next_offset をたどる・進まない offset と maxPages で止まる・応答の形が違っても空で読む)。tsc 0 件、eslint はエラー 0。
- dev の実機 (release ビルドを入れて再起動): 顔クラスタの一覧は limit=300 で 168 件 (has_more false)、limit=100 で 100 件 → next_offset=100 から 68 件で合わせて 168 件。類似グループ (pending、limit=80) は 51 件。実画面は他人の写真が出るので開いていない (応答の読み方は vitest で見ている)。

## PA-122 (low): 排他メンバーの保存・割り当ての解除のたびに、関係の無い空の人物グループまで全部消える

`delete_empty_person_groups` は、メンバーも子グループも無いグループをライブラリ全体から消していた。人物画面のドラッグや「グループの外へ」(排他の移動・解除) のたびに、意図して空で作ったグループや、統合で空になった他の利用者のグループまで消えた。

| 何を変えたか | どこ |
| --- | --- |
| `delete_emptied_person_groups(candidates, protected)`: 今回人を外したグループのうち空になったものだけを消し、消したグループの親が子を失って空になれば、それも消す。移動先のグループは残す | `stores/photo_store/people.rs` |

### 確認

- `cargo test --lib` 617 件 (足したもの 1 件: 移動で空になった子と、その子だけを持っていた親は消え、はじめから空のグループと移動先は残る・解除で空になった移動先も消え、はじめから空のグループだけが残る)。clippy 0 件。
- dev の実機: release ビルドを入れて再起動した (dev には人物グループが無い)。

段 7 はこれで全部済んだ。
