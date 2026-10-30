# 写真: 空の人物の削除・重い読みの門・語の検索の順位 (46d)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/open/security-leftovers-fixes-2026-10-30.md) の 46d。調査: [security-leftovers-remaining-2026-10-31.md](../research/open/security-leftovers-remaining-2026-10-31.md) の 46「写真」。前の段の記録は [security-review-fixes-2026-10-12.md](security-review-fixes-2026-10-12.md) の段 4 (SE-1・SE-5)。

## 1. クラスタが 0 本になった人物を消す (SE-1)

欠陥: 統合や付け替えでクラスタが 0 本になった人物は、SE-1 の直しで作成者と管理者にしか見えなくなったが、消す手段が無く、一覧に残り続けた。

直し方:
- API `DELETE /api/fs/photos/people/:id` (`delete_person`)。`require_person_writable` を通す。クラスタの無い人物が見えて書けるのは作成者と管理者だけなので (`person_has_visible_assets`・`person_writable`)、ほかの人には、無い人物と同じ 404。クラスタが残っている人物は 409 (顔のある人物は統合で消える。名前を写真から落とす削除にはしない)。確かめと削除は 1 つの書き込み (`PhotoStore::delete_empty_person`) で、間に付け替えられたクラスタを巻き込まない。グループの所属は外部キーで落ちる。`people_changed` (`person_deleted`) を流す。
- 画面: 人物の詳細に、顔のない人物だけ「顔のない人物を削除」を出す (`PersonDetailView`)。出す条件は、共有でなく (`canEdit`)、クラスタの人物でなく、`cluster_ids` が空。一覧がそういう人物を見せるのは作成者と管理者だけなので、画面の条件はサーバーの規則と同じ向きで、最後の判断はサーバー。確認のダイアログ (`ConfirmDialog`) を挟み、消した後は人物を読み直し、一覧に戻る。ルート表 (`routes.ts`) に DELETE を足した。

## 2. 重い読みの門

欠陥 (調査の `list_public_photo_assets` と `list_similarity_groups` は、その後の整理で名前が変わっている。今のコードで読み直した):
- 共有の言葉なしの新しい順のページ (`search::photos::run_page` の `filtered_newest_first`) は、共有の見える規則に当たるまで最大 1 万行を 1 行ずつ走査するのに、門の外で、非同期のワーカーの上で動いた。
- `PhotoAccess::heavy` は、共有の訪問者だけ門を通し、持ち主側はその場で走らせていた。類似グループ (`list_similarity_groups`)・顔クラスタ・場所の一覧は、持ち主でも多数の行を走査する。

直し方:
- `run_page` は、共有の範囲 (`PathMatch` が絶対でない) の言葉なしのページで門の枠を取り、取れなければ 503 (`lexical_candidates` と同じ決まり)。持ち主のページは数えない。
- `PhotoAccess::heavy` は持ち主側も、門の中のブロッキングスレッドで走らせる (`share_heavy_read`)。既存の番人の試験 `every_photo_listing_that_pages_the_photos_runs_in_the_gate` はそのまま通る。

## 3. 語の検索の順位に隠れたフォルダ名が効く (SE-5)

欠陥: 語の検索の保存された文書 (`photo_search_fts`) は、写真の上 2 段のフォルダ名を含む。共有の訪問者には当否は見える文書で確かめ直していた (`search_fts_seen_as`) が、候補の順位と上位 `limit` 件の選択は保存された文書の BM25 で、共有の外のフォルダ名が順位に効いた。

方針の文は「文書から隠れたフォルダの名前を外す」だったが、そうすると持ち主の語の検索がフォルダ名で見つからなくなる (フォルダ名で探すのは今ある機能) ので、文書は変えず、共有の訪問者の順位を、訪問者に見える文書だけで付けることにした。

直し方: `search_fts_seen_as_within` は、`limit` 件が揃っても止めず、上限 (1,200 件) まで候補を読み、見える文書を入れたメモリ上の FTS5 表で、`ORDER BY bm25(seen), rowid` の上位 `limit` 件を返す。読む件数の上限は変わらない。上限を超えて当たる語では、保存された順位が選択に残る (既に許容している縮退)。

## 4. PhotoExplorer の SSE の再接続

欠陥なし。`usePhotoEventStream` は `useReconnectingEventSource` (AR-91、10-15) を使い、HTTP の失敗 (429 を含む) で `EventSource` が `onerror` に来ると、閉じて、倍々の待ち (1.5 秒から 30 秒) の後に `url()` から作り直す。調査は 10-12 の時点の事実だった。

## 確かめ方

- `cargo test -p fs --lib`: `api::` 460 件・`photo` 182 件・`api::shares` 97 件・`search::` 25 件・`stores::photo_store` 53 件が通る。
- 新しい試験: `a_person_with_no_cluster_is_deleted_by_its_creator_or_an_admin` (作成者・管理者・他人・作成者なし・顔のある人物・グループの所属)、`a_shares_page_without_words_waits_in_the_heavy_read_gate`、`the_owners_similarity_listing_waits_in_the_heavy_read_gate` (門の枠を使い切った要求者は 503、枠が空けば通る)、`the_visitors_ranking_does_not_count_hidden_folder_names` (保存された索引は 62 を先にするが、訪問者には同じ 2 つの文書で、id の順)。
- フロント: `vitest run --configLoader runner` の契約の試験 (ルート表) と全件のうち、今回の変更で増えた落ちは無い。`styleConventions` の `.nameActionButton` の指摘は、元からあるボタン 2 つにも出ている (別の作業の変更が原因)。`ChatThreadView.tsx` の `focusVisible` 2 件も別の作業。tsc・eslint は、触ったファイルで通る。

## 残ったこと

- 画面での操作 (空の人物を作って消す) は、dev で未確認。
- 持ち主側の重い読みが門を使うので、同じ IP から続けて重い一覧を開くと、待ちが出ることがある (1 要求者あたり 2 枠、待ちは 10 秒まで)。
