# 消したファイルのベクトル・サムネイル・プレビューが残る (2026-10-18)

段 L11 (Qdrant のクライアントを 1 つに) を dev で確かめていて見つけた。Web でファイルを消しても、そのファイルの RAG のベクトルが Qdrant に残った。

## 起きていること

- dev で、インデックス済みのテキストを Web の削除 (`DELETE /api/fs/fs/files/:ino`) で消した。
  - バックエンドの記録は「Content still referenced by another inode; RAG vectors kept」(`DELETE_SKIPPED`) だった。
  - `rag_delete` は積まれず、点は 2 つ残った。
- 同じ判定は 3 か所にあった。どれも `FileDeleted { file_uuid }` (写真は `AssetDeleted`) を受けて uuid ごとの状態を捨てる前に、`TreeStore::uuid_in_use` に聞く。
  - RAG のイベントのワーカー (`enqueue_rag_delete`): ベクトル
  - サムネイルのワーカー (`ThumbnailWork::Forget`): サムネイルのキャッシュ
  - 写真のプレビューのワーカー (`PreviewWork::Forget`): プレビューのキャッシュ
- `uuid_in_use` は「その uuid の inode の行があるか」を返していた。

## 原因

- `FileDeleted` に uuid が付くのは、最後の名前が消えたときだけである (`fsops::effects::unnamed`、PA-7)。
- 名前の無くなった inode の行は、すぐには消えない (`fsops::lifecycle`)。
  - 消すのは削除のスレッドで、イベントの受け手と並んで走る。
  - マウントがハンドルを開いていれば、最後に閉じるまで残る。
- 受け手が聞く時点では、行はほぼ必ずまだある。だから `uuid_in_use` は真になり、削除は飛ばされた。
  - dev では、削除のスレッドが先に行を消した回だけ、ベクトルが消えていた。
- 判定の説明は「ハードリンクの inode は、消えた名前より長く生きる。`FileDeleted` は名前ごとに出る」だった。重複排除を消してから、uuid は inode に 1 つで (`inodes.uuid` は UNIQUE)、ハードリンクは同じ行である。この説明は古い。
- イベントで消し損ねたベクトルを後から拾う仕組みは無かった。
  - RAG の見回り (`rag_reconcile_worker`) は「インデックスの無いファイル」を探すだけで、逆向き (ファイルの無いベクトル) は探さない。
  - 削除の後、イベントの受け手が `rag_delete` を積む前にプロセスが止まれば、ベクトルは残り続ける。
- dev の Qdrant には、ベクトルを持つファイル 1,640 件のうち、名前のある inode が無いものが 17 件あった。
- 影響:
  - 検索は、候補を生きている木と突き合わせて落とす。消したファイルの中身が見えることは無い。
  - ただし落とされる候補は枠を取る。上位 K 件の中の、本物の結果が減る。
  - サムネイルとプレビューは、消したファイルの分がキャッシュに溜まる。

## 直したこと

prs [architecture-review-qdrant-2026-10-18.md](../../prs/architecture-review-qdrant-2026-10-18.md) の「削除で消えなかったベクトル」。

- `uuid_in_use` を `uuid_is_named` に替えた。その uuid の inode に名前 (`dir_entries` の行) があるかを返す。
- RAG の見回りに、逆向きの掃除を足した。Qdrant の点の uuid を全部読み、名前の無いファイルの `rag_delete` を積む。
