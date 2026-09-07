結論: 土台は合理的。残る不合理は「索引と並行性」に集中
段1〜4の到達形は実物で確認できました。実運用DBの参照整合性は不変条件12本すべて0件（孤児 photo_assets.ino 0件、孤児 blob 0件、inode_paths 件数 = dir_entries+1、integrity_check = ok）。FK を張れない photo_assets／media_metadata でも乖離は起きていません。FS経路も健全で、lookup 0.005ms・get_path 0.004ms（covering index）・readdir(1000件) 0.295ms。

残課題6件のうち、①〜④は20万件で計測した実害です。

① タイムラインに索引が存在しない（最重要） — 並べ替えキー COALESCE(captured_at, modified_at) が段3で media_metadata（blobキー）に移った結果、駆動表 photo_assets に順序付け可能な列が1本もなく、毎ページが全表走査+temp B-tree。

現状	sort_time索引後
タイムライン1ページ目	151.9 ms	0.4 ms
類似候補走査（1資産あたり）	59 ms	0.03 ms
20万枚の初回インデックス累計	≈3.3時間	数秒
正規化自体は正しく、足りないのは並べ替えキーの実体化1列だけです（20万行のbackfill+索引作成で0.3秒）。段3で消した「23列の重複」とは別物です。

② ディレクトリ一覧が子ディレクトリごとに再帰CTEを回す — files.rs:92 の get_recursive_size を子全件に通すため、GET /files/1/children が20万件ツリーで 3,478 ms。索引では解決できません（集計自体がO(部分木)）。

③ compute_visibility が毎ファイル作成でO(子数) — 平坦ディレクトリへの一括取り込みが二次オーダー。子10万件で1回23.1ms、10万件取り込み累計**≈19分**。差分更新にすべきです。

④ FK子側索引が5本欠落 — photo_face_clusters 1件削除が顔40万件で75.9ms → 0.3ms。既存の式索引 COALESCE(manual_cluster_id, cluster_id) はFK照合に使われません。

⑤ 各ストアが Mutex<Connection> 1本 — WALの並行読みを使っておらず、①②の遅いクエリが互いをブロックします。Database::open_reader() は用意済みで、使い方だけ追いついていません。

⑥ 一貫性の穴（小） — dedupが完全に死んでいる（start_dedup_worker 呼び出し0件、blobs.hash/ref_count/inodes.content_hash は実DBで全NULL/0）、config だけ Database の外（インラインDDL・版管理なし・呼び出しごとに Connection::open）、size が3か所、全文検索が8列LIKEで368ms。

文書末尾に未着手の進捗表を付けてあります（先書き禁止の規約に従い全て未チェック）。修正に着手しますか。①と④だけでも写真系の主要経路が実測380倍・250倍改善します。
