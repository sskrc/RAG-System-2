# 監査 段 13: 写真の検索と索引 (バックエンド) (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 13。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## PA-19 (high)・PA-20 (high): チャットの photo_search が、検索語の無い検索で 0 件を返し、`people_match=all` で人物の条件を落とす

- PA-19: 検索語が無いとき (「佐藤さんの写真」「2024 年に千葉で撮った写真」。プロンプトは人物名を people に入れるよう指示している) も、ツールは 3 つの retriever を融合する `ranked_assets` を呼んでいた。空のクエリは画像のエンコーダには 400、字句索引には「当たり無し」なので、候補が無く、条件に合う写真が何千枚あっても「件数: 0」になった。ギャラリーの側は、検索語が無ければ SQL の経路 (`paged_sql_search`) に回していた。
- PA-20: `people_match=all` のとき、人物は `person_id_groups` (名前ごとのグループを全部満たす) にだけ入り、`person_ids` は空になる。ところが `SearchPhotosRequest` にその欄が無く、`base_query` も空に固定していたので、人物の AND 条件を付けると人物の条件が丸ごと消えた。

| 何を変えたか | どこ |
| --- | --- |
| `SearchPhotosRequest` に `person_id_groups` を足し、統合検索の `base_query` と古い検索 (`search_assets`) がそのまま `PhotoAssetQuery` に渡す | `api/photos/mod.rs`、`api/photos/search_unified.rs`、`api/photos/assets.rs` |
| 検索語の無い検索を `filtered_newest_first` (フィルタだけで新しい順、`paged_sql_search` の包み) にまとめ、ギャラリーの `run_page` とチャットのツールの両方がそれを使う | `api/photos/search_unified.rs`、`ai_chat/tools.rs` |
| ツールは `resolve_photo_people` のグループを `person_id_groups` に渡す | `ai_chat/tools.rs` |

### 確認

- `cargo test --lib` 711 件 (rebase 後の main の上で)、clippy 0 件。足したテスト 2 本:
  - ツール: 佐藤・鈴木・両方・誰もいない の 4 枚で、`people=[佐藤]` だけ (検索語なし) が 2 枚、`any` が 3 枚、`all` が両方の 1 枚を返す。前は 3 つとも 0 件だった。
  - 統合検索: 語彙索引で当たる 3 枚から、人物グループ 2 つを満たす 1 枚だけが残る (検索語あり)。検索語を外した `filtered_newest_first` も同じ 1 枚。
- dev の実機では見ていない。チャットのツールを呼ぶには会話を書くことになり、dev には人物が 1 人もいない (`photo_people` 0 行)。検索語の無いギャラリーの検索は前から同じ SQL の経路なので、見た目は変わらない。

## PA-309 (low): 人物名を含む写真検索で、キャプション・OCR の検索が元のクエリで引かれない

写真検索のキャプション・OCR の retriever (`rag_search_photo_files`) は、クエリに知っている人物の名前があると、search_rag のツールと同じ展開 (`person=<名前>` / `face=<key>` / `{face=<key>}` の行を足す) をしてから埋め込んでいた。写真のユニットにその文字列を含むものは無いので、ベクトルが言葉から離れるだけで、元のクエリだけの検索も無くなっていた。

| 何を変えたか | どこ |
| --- | --- |
| 写真の経路は人物名を展開せず、入力されたクエリのまま埋め込む。人物で絞るのは SQL の人物の条件 (チャットは PA-20 の `person_id_groups`、ギャラリーは人物のチップ) の役目。search_rag のツールの展開はそのまま | `ai_chat/rag_search.rs` |

### 確認

- `cargo test --lib` 711 件、clippy 0 件。
- この経路は埋め込みサーバーと Qdrant を呼ぶので単体テストは足していない (消したのは展開の呼び出し 1 つ)。dev には人物が 1 人もいないので、dev の検索は前と変わらない。

## PA-89 (medium): 写真検索 1 回ごとに、RAG のコレクションから limit=5000 の近傍をペイロードごと引く

写真検索のキャプション・OCR の retriever は search_rag の汎用のプロフィール (`build_query_profile`) を使い、候補数は `top_k * 10` だった。写真の経路の top_k は 500 (300 ファイルの 2 倍) なので、1 回の検索で 5,000 点をペイロードごと Qdrant に頼み、Rust の側でも全部に字句の採点とパスの解決をしていた。dev では写真・動画のユニットは 2,702 点しかないので、毎回その全部 (12.2 MB) が返っていた。

| 何を変えたか | どこ |
| --- | --- |
| 写真の経路のプロフィール `photo_query_profile`: 候補数を `top_k * 2` (1,000) にし、採点とファイルの束ねが読むペイロードのキー (`PHOTO_PAYLOAD_FIELDS`、18 個) だけを返させる。search_rag のツールのプロフィールは変えていない | `ai_chat/rag_search.rs` |
| `search_units` はプロフィールに `payload_fields` があればそれを Qdrant に渡す。`qdrant::query_points` に返すキーの指定 (`fields`、`None` で全部) を足した (呼び手はこの 1 か所) | `ai_chat/rag_search.rs`、`common/qdrant.rs` |

候補を減らしても足切りを越えるファイルは落ちない: 足切り (0.52) は各ファイルの一番近いユニットの素のコサインで見るので、足切りを越えるユニットが 1,000 点より少なければ、越えるファイルは必ず候補に入る。候補が減ると上位 500 ユニットに入る競争相手が減るだけなので、前に残ったユニットは残る。

### 確認

- `cargo test --lib` 712 件、clippy 0 件。足したテスト: プロフィールの候補数が 1,000 (汎用は 5,000)、キーを絞ったペイロードと全部のペイロードで、字句の点・一致の理由・ユニットの重みが同じ (採点が新しいキーを読み始めたら落ちる)。
- dev の Qdrant に直接、10 クエリ (ケーキ・集合写真・海・夜景・猫・文字が書かれた看板・フィギュア・花・車・山) を投げて比べた (読むだけ): 返る量は 1 回 12.2 MB → 3.3〜6.6 MB、時間は 120〜390 ms → 72〜159 ms。足切りを越えるユニットは最大 237 点 (夜景)、越えるファイルの一番近いユニットの順位は最大 236 位で、どれも 1,000 位の内側。キーを絞るだけでは 12.19 → 11.65 MB (ペイロードの大半は採点が読む本文のキー)。
- バックエンドを入れ替えての実機の検索は見ていない (共有の dev にはデプロイしない)。

## 共通部品

| 何を作ったか | どこ |
| --- | --- |
| `CatchUp`: イベントバスの購読者 1 つにつき 1 つ (static)。`recv(rx)` は `Lagged` を受けたらログを出して取り直しの pass を頼み、受信は続ける (`Closed` で `None`)。`requested(settle)` は頼まれてから `settle` の間、次の頼みが来なくなるまで待つ (取り込みの間じゅう溢れ続けても、pass は取り込みの後に 1 回)。`next_pass(period, settle)` は定期の pass の待ちで、`period` か頼まれたときの早い方に起き、どちらで起きたか (`Wake`) を返す。頼みは誰も待っていなくても 1 つ覚えておく (pass の最中の溢れは次の pass が拾う) | `workers/catch_up.rs` |

## PA-64 (medium): 大量取り込みでイベントバスが溢れると、写真の資産が次の起動まで作られない

写真のイベントワーカーは、デバウンスの期限が来た ino を `select!` の期限の枝の中で 1 件ずつ処理していた (1 件ごとに exiftool / ffprobe を起動する)。その間はキューを読まないので、一括取り込みではキュー (4,096) が埋まり、バスから受ける側がキューへの送信で止まり、バス (1,024) が溢れて `FileCreated` が捨てられた。捨てられたファイルの写真の資産を作る道は起動時の走査しか無かった。サムネイルと RAG の索引は、取りこぼしを拾う pass を持っていたが、溢れても 30 分ごとの順番を待つだけだった。

| 何を変えたか | どこ |
| --- | --- |
| 写真: 期限が来た ino は処理の担当のタスクに渡すだけにし、デバウンスのループは受信を止めない。待っている ino は ino ごとに最新の種類 (Upsert / Delete) を 1 つだけ持つ (`ReadyInodes`。同じファイルを続けて 2 回処理しない) | `workers/photo_event_worker.rs` |
| 写真: 溢れたら、バスが 30 秒静かになってから取り直しの pass (`catch_up_items`) を 1 回走らせる。ファイルの inode を順に見て、資産が無いか、資産が今の中身 (blob・大きさ・更新時刻・名前) を表していないメディアを Upsert に、ファイルが無くなった資産を Delete にして、イベントと同じキューに入れる (キューが処理のときにもう一度確かめる。Delete は名前の残る inode なら資産を残す)。inode を読めなかったものや、一覧が途中で失敗したときは消さない | `workers/photo_event_worker.rs` |
| サムネイル: 溢れたとき (と、生成の待ち行列が満杯で捨てたとき) は、バスが 60 秒静かになってから木を 1 回全部なめる (`reconcile_sweep`。ふだんの pass はカーソルから 5,000 inode の窓しか見ないので、新しいファイルのある端まで届かない)。生成は今までどおり一番低い優先度 | `workers/thumbnail_worker.rs` |
| RAG: 溢れたら `rag_reconcile_worker` の次の pass を前倒しする。pass は 10 分より新しいファイルを見ないので、最後の溢れから 10 分待ってから | `workers/rag_event_worker.rs`、`workers/rag_reconcile_worker.rs` |

### 確認

- `cargo test --lib` 717 件、clippy 0 件。足したテスト 5 本:
  - `CatchUp`: 容量 2 のバスに 5 件送ると、受信は新しい 2 件で続き、pass が頼まれている (settle の後に起きる) / 30 ms ごとに 4 回頼むと、最後の頼みの settle 後に 1 回だけ起き、残りは無い / `next_pass` は期限なら `Period`、頼まれたら `Requested`。
  - 写真の取り直しの pass: 今の資産 1 枚・書き直された資産 1 枚・ファイルが消えた資産 1 枚・資産の無い動画 1 本・テキスト 1 つから、書き直されたものと動画を Upsert に、消えたものを Delete にし、今の資産とテキストには触らない。
  - `ReadyInodes`: 待っている ino に別の種類が来たら 1 つのまま新しい種類になり、取り出した後はまた待てる。
- 実機での溢れは起こしていない (共有の dev に大量に書くことになる)。

## PA-101 (medium)・PA-142 (low)・PA-144 (low): サムネイルが一時名で書かれたファイルに付かず、回収の pass が新しいファイルまで届かず、作り直しの間は消える

- PA-101: サムネイルワーカーは `FileCreated` / `FileModified` / `FileDeleted` しか見ていなかった。書き込みが終わった時点の名前が一時名 (rsync の `.name.XXXXXX`、ブラウザの `.crdownload`、Syncthing の `.tmp`) だと非対応の型なので何もせず、`.jpg` に rename されても作らなかった。
- PA-142: 回収の pass (30 分ごとに 5,000 inode) のカーソルはメモリにしか無く、起動のたびに先頭からやり直したので、大きな木では新しいファイルのある端まで届かなかった。
- PA-144: 作り直しのときは、先にキャッシュのサムネイルを消してから media_jobs のゲートを待っていたので、待っている間は一覧からサムネイルが消えた。

| 何を変えたか | どこ |
| --- | --- |
| `Renamed` で拡張子 (小文字) が変わったファイルを作り直しに回す (`ino_to_regenerate`)。同じ拡張子なら、中身で引くサムネイルはそのまま。拡張子で判定する他のワーカーは確かめた: 写真 (`Renamed` で Upsert)・メディアのメタデータ (同じ)・RAG (拡張子が変われば `rag_index`) は見ていて、写真のプレビューは写真のイベントから動く | `workers/thumbnail_worker.rs` |
| 回収の pass のカーソルを `system_kv` の `thumbnail_reconcile_cursor` に置き、起動時に読み、pass ごとに書く | `workers/thumbnail_worker.rs` |
| 作り直しは先に消さない。できたら隣に一時名 (`.<名前>.<uuid>.tmp`) で書いて rename で差し替え、古い HEIC の印と否定の印を消す。何も作れなかったときだけ、古いサムネイル (別の中身のもの) を消して否定の印を置く。起動時の一時ファイルの掃除 (`sweep_stale_derivative_temp_files`) に `thumbnails` も入れた | `workers/thumbnail_worker.rs`、`api/photos/preview.rs` |

### 確認

- `cargo test --lib` 732 件、clippy 0 件。足したテスト 3 本: `.crdownload` や rsync の一時名から `.jpg` への rename は作り直し、`.JPG` → `.jpg` は作り直さない / カーソルを書いて読み直すと同じ値 / 古いサムネイル (`old`) と否定の印がある PNG で作り直すと、サムネイルは新しい中身に替わり、否定の印は消え、ディレクトリに一時ファイルが残らない。
- 実機では見ていない (共有の dev に書くことになり、バックエンドも入れ替えられない)。

## PA-65 (medium)・PA-127 (low): 写真のベクトルの可視性が公開した時のままで、AssetChanged のたびに全点を消して入れ直す

- PA-65: 写真のベクトルの payload の `owner_uid` / `acl_principals` は、公開した時点の inode から計算していた。非管理者の意味検索 (`clip_candidates`) はこの payload で前段の絞り込みをするので、あとで共有された相手の画像検索には出ず、非公開にした写真の点も前の相手を指したままだった。
- PA-127: `AssetChanged` (rename・回転・プレビューの完了など) のたびに `Clip` のジョブが走り、資産の全点 (長い動画では数百のフレーム) を消して入れ直していた。消した後の upsert が失敗しても公開済みの印は残り、点の無い資産が公開済みに見えた。

| 何を変えたか | どこ |
| --- | --- |
| `Visibility { ino }` のジョブを足した。`AclUpdated` (chmod・chown・ACL の変更は全部これで来る) で積み、公開済みの資産なら、点の `owner_uid` / `acl_principals` だけを `set_payload` で今の inode に合わせる。`AttributesChanged` は時刻・普通の xattr・サムネイルの完成で、読める人を変えないので見ない | `workers/photo_search_index_worker.rs`、`stores/photo_store/search.rs` (`is_clip_published`) |
| 公開済みの印 (`clip_published_model`) が今のモデルなら送らない (新しいベクトルを書くと印は消えるので、印があれば同じベクトルが入っている) | `workers/photo_search_index_worker.rs`、`stores/photo_store/search.rs` (`ClipPublishRow.published_model`) |
| 送り直すときは先に印を消してから点を消して入れ、終わったら印を付ける。印は、送ったベクトルがまだ保存されているものと同じときだけ付ける (送っている間に索引し直されたら付けない。付けると新しいベクトルが二度と送られない) | `stores/photo_store/search.rs` (`mark_clip_unpublished`、`mark_clip_published`) |
| 起動時にコレクションが無ければ印を全部消す (`forget_marks_of_a_lost_collection`)。前は `AssetChanged` のたびの送り直しが、消えたコレクションを偶然埋め戻していた | `workers/photo_search_index_worker.rs`、`stores/photo_store/search.rs` (`clear_clip_published`) |

### 確認

- `cargo test --lib` 737 件、clippy 0 件。足したテスト 3 本と 1 本の書き足し:
  - 動画を公開した後、何も変わらない `publish_vector` は送らない (upsert 1 回のまま)。ベクトルを替えると送り、upsert が失敗したら再試行の一覧に戻り、次の送りでフレームが新しいものだけになる。
  - コレクションがある間は印を消さず、無くなったら資産が再試行の一覧に戻る。
  - 公開した写真の ACL に 2000 の Read を足して `Visibility` を走らせると、点の `acl_principals` が `["1000", "2000"]` になり、ベクトルは送り直さない。点の無い資産では何もしない。
  - ストアのテストに、保存と違うベクトルでは印が付かないこと・印の消し方 2 つを足した。
- 実機では見ていない (dev に ACL の変更を書くことになり、バックエンドも入れ替えられない)。

## PA-125 (low)・PA-126 (low)・PA-124 (low): 人物の名前の変更が字句索引に届かず、フォルダの移動では先頭 2,000 件で止まり、`[` を含むフォルダでは 1 件も直らない

- PA-125: 写真の字句索引の文書には、写っている人物の名前が入る。ところが資産を指さない `PeopleChanged` (人物の作成・改名・統合、クラスタの割り当て・統合・分割) は無視していたので、名前を付けても変えても、その人の写真の文書は古いままだった。
- PA-126: フォルダの移動 (`AssetsMoved`) では、配下の資産を先頭 2,000 件だけ引いて `Text` のジョブを 1 件ずつ積んでいた。残りは直らず、キュー (8,192) が埋まれば積んだ分も捨てられた。
- PA-124: 配下の資産を `GLOB '<フォルダ>/*'` で探していたので、フォルダ名がパターンとして読まれた。`[` を含めば 1 件も当たらず、`*` や `?` を含めば同じ形の別のフォルダまで拾った。

| 何を変えたか | どこ |
| --- | --- |
| `TextIn { scope }` のジョブ: 範囲 (`TextScope::UnderPath` / `TextScope::People`) の資産を ino の順に 500 件ずつ引き、全部の文書を作り直す。イベントの側は 1 イベントに 1 ジョブを積むだけ | `workers/photo_search_index_worker.rs` |
| 資産を指さない `PeopleChanged` で、人物かクラスタの id があれば `TextScope::People` を積む (人物グループの変更は id を持たず、名前も変えないので積まない)。資産は、顔の自動のクラスタか手で移したクラスタが、渡されたクラスタか人物のクラスタのどれかであるもの (`asset_inos_for_people`。id は JSON の配列で渡し、束縛の数の上限に当たらない) | 同上、`stores/photo_store/search.rs` |
| `inos_under_path_prefix` は `after_ino` からのページにし、配下は GLOB ではなく `inode_paths` の主キーの範囲 (`>= '<フォルダ>/' AND < '<フォルダ>0'`、写真の絞り込みのフォルダの条件と同じ) で引く。計画の「substr の比較」と同じ意味で、索引が効く | `stores/photo_store/search.rs` |

### 確認

- `cargo test --lib` 743 件 (1 回目はコードサンドボックスの時間制限のあるテスト 3 本が負荷で落ち、単独と全体の再実行で通った)、clippy 0 件。足したテスト 2 本:
  - `旅行[2024]` と `旅行[2024]x` の 2 つのフォルダに写真を移すと、1 件ずつのページで `旅行[2024]` の 3 枚だけを最後まで辿り、作り直すと 3 枚とも「旅行」で当たる (前は古い文書のまま当たらない)。
  - 2 枚に写っている人を「山田」と名付けた後、人物の範囲で作り直すと 2 枚が「山田」で当たり、クラスタの範囲でも引ける。
- 実機では見ていない (dev で名前を付けたり移動したりすることになる)。

## PA-123 (low): `_` や `%` を含む検索語が写真の絞り込みに 1 件も当たらない

写真のストアの `like_pattern` は `%` と `_` をバックスラッシュでエスケープしていたが、`LIKE` に `ESCAPE` 句が無かった (SQLite には既定のエスケープ文字が無い)。バックスラッシュがただの文字になり、`IMG_0001` のような名前・カメラ・場所の検索は何にも当たらなかった。メディアのメタデータのストアの `like_pattern` は逆にエスケープしておらず、`_` がどの 1 文字にも当たった。

| 何を変えたか | どこ |
| --- | --- |
| 検索語の `LIKE` はすべて、メディアのメタデータのストアにあった `escaped_like_pattern` (`%` `_` `\` を文字として扱う) と `LIKE_ESCAPE` (` ESCAPE '\'`) の組にした。写真のストアの `like_pattern` はそれを呼ぶだけにし、メディアのメタデータのストアの `like_pattern` は消した | `stores/media_metadata.rs`、`stores/photo_store/sql.rs` |
| 写真のストアの `LIKE` 3 か所 (絞り込みのカメラ・場所、`q` の 8 列、人物名の解決) に `ESCAPE` を付けた | `stores/photo_store/sql.rs`、`assets.rs`、`people.rs` |

### 確認

- `cargo test --lib` 745 件、clippy 0 件。足したテスト: `IMG_0001.jpg` (カメラ `X_T5`) と `IMGx0001.jpg` (`XyT5`) から、`q=IMG_0001` とカメラ `X_T` はどちらも前者だけを返し、`0%` は何も返さない / 人物 `a_b` と `axb` から `_b` は `a_b` だけ / メディアのメタデータの検索で、カメラ `Z_` と `Z%` は Nikon の `Z8` に当たらない。

## PA-256 (low): 共有ギャラリーの写真検索が、動画の当たった時刻を落とす

共有ギャラリーの検索 (`search_public_photo_assets`) は持ち主と同じ統合検索 (`run_page`) を通り、動画が絵で当たった時刻 (`match_frame_ms`) も受け取っていたが、共有の形の応答 (`PublicPhotoAssetResponse`) に欄が無く、捨てていた。共有ギャラリーでは時刻のバッジが出ず、その位置からの再生もできなかった (フロントは持ち主のギャラリーと同じ部品で、欄が来れば使う)。

| 何を変えたか | どこ |
| --- | --- |
| `PublicPhotoAssetResponse` に `match_frame_ms` (無ければ出さない) を足し、検索の行は `public_search_hit` で時刻ごと渡す。一覧などほかの応答は今までどおり出さない | `api/shares.rs` |

### 確認

- `cargo test --lib` 746 件、clippy 0 件。足したテスト: 共有のディレクトリの中の動画の検索の行は `match_frame_ms: 261000` と共有の中のパスを持ち、同じ資産の一覧の形には `match_frame_ms` の鍵が無い。
- 実機では見ていない (共有リンクを作ることになる)。

## PA-137 (low): 写真の字句索引は、漢字 1 文字のクエリ (犬・猫・海) で文中の出現に当たらない

字句索引 (`photo_search_fts`) は和文を 2 文字ずつの bigram にして持つので、「犬の散歩」は 犬の・の散・散歩 になる。クエリの「犬」は 1 文字の語として `"犬"` を探すが、文書には単独の「犬」が無いので、キャプションに犬と書いてあっても当たらなかった。当たるのは、フォルダ名や場所の名前のように漢字 1 文字が単独で書かれていたときだけだった。

| 何を変えたか | どこ |
| --- | --- |
| `photo_search_fts` に `kanji` の列を足した (`fts5(grams, kanji, ...)`)。同じ文の漢字を 1 文字ずつ、繰り返しも残して持つ (`fts_kanji`。よく出る文書ほど上に来る) | `stores/migrations/0001_init.sql`、`common/text_tokens.rs`、`stores/photo_store/search.rs` |
| クエリは語ごとに列を選ぶ (`fts_match_query_with_kanji`): 漢字 1 文字の語は `kanji : "犬"`、ほかの語は今までどおり `grams : "<bigram の並び>"`。式が列を名指すので、`MATCH` は表に対してかける。チャットの履歴の検索 (`fts_match_query`) は列が 1 つなので形を変えていない | `common/text_tokens.rs`、`stores/photo_store/search.rs` |

### 確認

- `cargo test --lib` 750 件 (rebase 後の main の上で。その前の 1 回目は負荷でコードサンドボックスの時間制限のあるテスト 3 本と、環境変数のキャッシュのテスト 1 本が落ち、再実行で全部通った)、clippy 0 件。足したテスト: 「東京都港区芝公園」の写真が「港」で、「松島」が「島」で当たり、フォルダの「海」もそのまま当たり、「港 東京」は AND で当たり、「港 島」は当たらない / `fts_kanji` と、語ごとの列の選び方。
- dev の DB の写しで、今の文書 (768 件) の中の漢字 1 文字の当たり方を比べた (bigram の列だけ → 漢字の列も): 犬 0 → 1、猫 0 → 5、海 79 → 177、山 76 → 193、花 9 → 24、車 12 → 110、夜 1 → 24、雪 0 → 2、桜 3 → 7、駅 28 → 61、空 94 → 309、人 29 → 652。「人」「空」のように多くの語に入る字は広く当たる (字句の retriever は足切りしないので、上位は bm25 の順)。
- 同じ写しで、古い 1 列の表に `kanji : "犬"` を投げると `no such column: kanji` (検索は字句の retriever が空になるだけ)、`grams : "東京"` はそのまま当たることを確かめた。

### dev で要ること

0001 を書き換えたので、今の dev の DB の `photo_search_fts` は 1 列のまま。新しいバックエンドはそこへ `kanji` を書けず、文書の作り直しが失敗する。表は派生物なので、新しいバックエンドを入れたら、起動の前に表だけを作り直す:

```
systemctl stop rag-backend
python3 -c "import sqlite3; c = sqlite3.connect('/srv/rag-data/metadata/metadata.db'); c.execute('DROP TABLE photo_search_fts'); c.execute(\"CREATE VIRTUAL TABLE photo_search_fts USING fts5(grams, kanji, tokenize = 'unicode61')\"); c.commit()"
systemctl start rag-backend
```

起動時の写真の検索索引の照合 (`inos_missing_search_text`、1 回 2,000 件) が、行の無い資産の文書を全部作り直す (dev は 768 件なので 1 回で済む)。写しで、作り直した直後に 768 件全部が照合の対象になることを確かめた。

## PA-329 (low): 写真のプレビュー・メディアの EXIF・写真の検索索引の購読が、取り残されても見回りを頼まない

イベントのバスに取り残される (`Lagged`) と、3 つの購読はログを出して続けるだけだった。落ちたイベントが名指したファイルは、プレビューは 30 分ごとの見回りまで、EXIF の行と写真の検索索引は再起動まで (あるいはずっと) そのままだった。PA-64 で写真・サムネイル・RAG の購読に入れた `CatchUp` を、この 3 つにも使う。

| 何を変えたか | どこ |
| --- | --- |
| プレビュー: 取り残されたら、または作業の列があふれたら、見回りを頼む。見回りの待ちは `CatchUp::next_pass` にし、頼まれたら (キャッシュが消えたときと同じく) ライブラリの頭から歩き直す。上限で止まった見回りは 1 分後に続くので、端まで届く | `workers/photo_preview_worker.rs` |
| メディアの EXIF: 取り残されたら、静かになってから全部のファイルを見て、派生の行が今の中身を表していないもの (行が無い・古い・字幕や説明が別の中身のもの・メディアでなくなったのに行が残るもの) を upsert として積む | `workers/media_metadata_event_worker.rs` (`catch_up_items`)、`stores/media_metadata.rs` (`MediaMetadataStore::describes`・`metadata_is_fresh` を `ensure_media_metadata` と共有) |
| 写真の検索索引: 取り残されたら、静かになってから `CatchUp` のジョブを列に積む。ジョブは全部の字句文書を作り直し、消えた写真の行を捨て、公開済みの全部の写真の見える人を書き直し、未公開のベクトルを起動時と同じく積む。消えた写真の点は残す (写真に解決しないので何にも答えない) | `workers/photo_search_index_worker.rs` (`PhotoSearchIndexJob::CatchUp`・`TextScope::Everything`)、`stores/photo_store/search.rs` (`asset_inos_after`・`published_clip_inos_after`・`delete_orphan_search_text`) |

### 確認

- `cargo test --lib` (足したもの 2 件: EXIF の見回りが、新鮮なファイルとただの文書を除いた 4 種の古いファイルだけを積む / 索引の見回りが、作られなかった文書・届かなかった共有・消えた写真の行を直し、ベクトルを送り直さない)。全体 753 件が通り、clippy 0 件。
- 実機でバスを取り残させる確認はしていない (数千ファイルの一括取り込みが要り、共有の dev には書かない)。
