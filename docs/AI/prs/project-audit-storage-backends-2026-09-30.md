# 監査 段 12: ストレージのバックエンド (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/done/project-audit-fixes-remaining-2026-09-28.md) の段 12。
調査: [project-audit-2026-09-25.md](../research/done/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## PA-76 (high): gdrive の uuid の解決が、マウントしたフォルダの外の Drive を全員に開く

`RoutingMetadataStore::get_inode_by_uuid` は、SQLite に無い uuid を全部のバックエンドに順に尋ねる。gdrive の実装は受け取った文字列で files.get を呼び、Drive が答えればその inode を返していた。認証情報で読めるものなら何でも答えるので、`google_root_folder_id` で一部のフォルダだけをマウントしても、別名 `root` (マイドライブ全体) や、ID を知っている別のファイルを開けた。gdrive の inode はどれも ACL が `*` に読み・書き・削除・実行なので、ログインできる全員が、マウントの外を読み書き・削除できた。`get_file_relative_content` に uuid=root を渡すと、相対パスでマイドライブの全体を辿れた。

マウントしたフォルダ自身の inode も、Drive 上の親 (マウントの外) を `parent_id` として登録していたので、ルートから `..` で外に出る道がもう 1 つあった。

| 何を変えたか | どこ |
| --- | --- |
| `get_inode_by_uuid` は、答えのファイルがマウントしたフォルダそのものか、その下にあるときだけ返す。親を 1 段ずつ Drive に尋ねて、マウントしたフォルダに着くかを見る (`walk_up_to_root`)。親の無いもの (マイドライブの root)・外のフォルダに着くもの・循環・読めない親・64 段を超えるものは返さない。親が 2 つあれば、どちらかが中に着けばよい | `storage/google_drive_backend.rs` |
| 中にあると分かったフォルダは 60 秒覚え (`inside_folders`)、同じフォルダのファイルが続くときは 1 回の辿りで済ませる | 同上 |
| マウントしたフォルダの inode は `parent_id` を 0 にし、Drive 上の親を登録しない (ほかのバックエンドのルートと同じ) | 同上 |
| 全部の inode が持つ所有者と ACL を、バックエンドの定義で決められるようにした (`google_owner_uid`・`google_owner_gid`・`google_acl`)。書かなければ今までどおり所有者は 1000:1000、ACL は `*` に全部。ACL の鍵が uid か `*` でなければ設定の誤りとして、そのバックエンドは空のまま起動する (PA-32 の `unavailable`)。全許可に戻ることはない | `common/config.rs` (`BackendConfig` に 3 つ)、`storage/google_drive_backend.rs` (`DriveAccess`) |
| 利用者向けの説明 (見えるのはマウントしたフォルダの下だけ・所有者と ACL の書き方) | `docs/backends.md` |

フロントの設定画面はバックエンドの項目を spread で持ち回るので、画面に出ない 3 つの項目も保存で消えない。画面に入力欄は足していない (FS_BACKENDS の JSON に書く)。

### 確認

- `cargo test --lib` 690 件 (足したもの 4 件: マウントの下のファイルだけが中で、マイドライブの root・隣のフォルダ・循環・読めない親は外、親が 2 つなら片方で足りる、覚えたフォルダで辿りが止まる / 64 段を超える鎖は 64 回尋ねたところで断る / 設定した所有者と ACL が inode に載り、ルートは `parent_id` が 0 で Drive 上の親を登録しない、書かなければ前と同じ全許可 / ACL の鍵が uid でも `*` でもなければ設定の誤り)。警告 0 件。
- dev の実機: release ビルドを入れて再起動し、今の FS_BACKENDS (object 1 つ) のまま起動して一覧が返ることを見た。dev には gdrive のバックエンドも Google の認証情報も無いので、Drive に対する実機の確認はしていない。

## PA-73・PA-74・PA-75 (medium): gdrive のキャッシュが Drive の更新を読まず、書き込み中のハンドルの内容を捨て、未キャッシュの truncate が NUL を送る

- PA-73: open はキャッシュのファイルがあれば、Drive の内容と照らさずに使っていた。キャッシュはプロセスをまたいで残るので、Drive 側で直した内容は読めず、次に書くと古い内容で上書きした。
- PA-74: API の読み出し (`get_local_path`) は毎回全体をダウンロードし、キャッシュのパスへ rename で差し替えていた。書き込み中の FUSE のハンドルは古い inode に書き続け、アップロードはパスを開き直して送るので、書いた内容が捨てられた。
- PA-75: キャッシュの無いファイルの truncate は、空のファイルを作って `set_len` し、そのまま Drive に送っていた。Drive の内容が NUL の列になった。

| 何を変えたか | どこ |
| --- | --- |
| キャッシュの隣に、写した内容の版 (`<id>.version`: Drive の size と md5、md5 が無ければ modifiedTime) を置く。`cached_copy` は Drive の版と同じなら写しをそのまま使い、違えばダウンロードし直す。open・API の読み出し・materialize・truncate がこれを使う。open は Drive のメタデータを 1 回だけ取る | `storage/google_drive_backend.rs` |
| 書き込みのハンドルは開いている間、Drive の id ごとの数 (`WriterSlot`) を持つ。ほかの書き手がいる写しは差し替えない (ダウンロードの後に書き手が来たら捨てる)。ハンドルが書き始めたら版の記録を消し (Drive と違う内容になった)、アップロードが済んだら、パスがまだ自分のファイルを指しているときだけ新しい版を書く | 同上 |
| アップロードはハンドル自身のファイルから `read_at` で読んで送る (パスを開き直さない)。応答の Drive のメタデータを返すようにした | 同上 |
| truncate は `cached_copy` で今の内容を用意してから `set_len` して送る | 同上 |
| Drive と OAuth の宛先をクライアントの値にした (`DriveEndpoints`、既定は今までの Google の URL)。テストで手元の偽の Drive に向けるため | 同上 |

### 確認

- `cargo test --lib` 693 件 (足したもの 3 件。偽の Drive (axum) を別スレッドで立て、バックエンドを本物の HTTP で繋ぐ: Drive が同じならダウンロードは 1 回、Drive で変えたら次の open で新しい内容 / 書き込みのハンドルがある間は API の読み出しで写しが差し替わらず、パスを別のファイルに替えてもアップロードはハンドルが書いた内容で、その後の読み出しはダウンロードし直す / キャッシュの無い `hello world` を 5 に truncate すると Drive は `hello`)。3 件とも、前のコードでは落ちる形 (古い内容・差し替わった写し・パスの内容・NUL)。clippy 0 件。
- dev には gdrive のバックエンドが無いので、実機の Drive では確かめていない。

## PA-31 (high)・PA-100 (medium)・PA-98 (medium): ミラーの同期が mtime で同期元を選び、API の書き込みを丸ごと写し直し、マウントされていないプールへ全部を写す

- PA-31: FUSE / SMB の書き込みは 1 つのプールにしか入らず、ほかのミラーへは release の FileModified で写す。ところが truncate は全部のミラーに `set_len` を掛けたので、まだ書き込みが届いていないミラーが古い内容のまま短くなり、しかも最後に触ったので mtime が一番新しくなった。同期は mtime が一番新しいものを同期元にするので、利用者が書いた内容の上に古い内容が写された (`f.seek(0); f.write(new); f.truncate()` のよくある書き換え)。
- PA-100: API の書き込み (import・replace) は各プールに順に書くので、後に書いたミラーほど mtime が数 ms 新しい。そのイベントでの同期は「少しでも古い」ミラーを全部写し直していた。その間の FUSE の書き込みは、写し直しで消えうる。
- PA-98: 同期は「無いコピー」を写すべきものとみなして、プールのディレクトリへ写していた。マウントされていないプールのディレクトリは下のディスク (ルートの FS) にあるので、そこへ全部の blob が写された。起動時のベンチマークも 512 MB を書いた。

| 何を変えたか | どこ |
| --- | --- |
| 書き込みのハンドルは、最初の書き込みの前 (O_TRUNC なら open のとき) と、書いたハンドルを閉じるときに、そのプールの `.mirror-pending/<uuid>` に「このコピーがほかのミラーより新しい」と記録する (`mark_pending`)。truncate は全部のミラーではなく、FUSE が書くコピー (`get_write_path`: 記録のあるコピー、無ければ先頭) だけを切って記録する。読み出しも記録のあるコピーから読む (同期の前に、プールの並びが変わっても古いコピーを読まない) | `storage/object_storage_backend.rs` (`MirroredWrite`)、`storage/mod.rs` |
| 同期は記録のあるコピーを同期元にし、大きさと mtime が同期元と同じミラー (写したものは同期元の mtime を持つ) 以外に写してから、同期を始めた時点までの記録を消す (その後に書いたハンドルの記録は残る)。記録が無ければミラーは揃っているはずなので、無い・大きさが違う・2 秒より古い (外れていたプールが戻った) ものだけを、一番新しいものから直す。イベント側と定期の見回りで同じ規則にし、`force` をなくした | `workers/rebuild_worker.rs` |
| API の置き換えは全部のミラーに書くので、書き始めた時点までの記録を消す | `storage/object_storage_backend.rs` (`replace_blob`) |
| プールごとに識別のファイル (`.rag-pool-id`) を置き、id をバックエンドの DB (`storage_pool_ids`) に覚える。起動時に、覚えているのに識別のファイルが無い (マウントされていない) か別の id のプールはオフラインにする。初めて見るプール (この仕組みより前からあるものも) には id を作る。オフラインのプールは書き込み先・読み出し・ミラーの組・派生物・ベンチマークから外れる。識別のファイルは 5 秒ごとに見直し、戻ったプールはオンラインに戻る。同期は写す直前にも写し先のプールの識別を確かめる | `storage/mod.rs` (`adopt_pool_identities`・`refresh_pool_health`・`is_pool_present`)、`main.rs` |
| 起動時のベンチマークは、識別を確かめた後に始める (`start_benchmarks`) | `storage/mod.rs`、`main.rs` |

### 確認

- `cargo test --lib` 698 件 (足したもの 5 件: 2 つのプールにある 100 バイトのファイルを FUSE の経路で 60 バイト書いて truncate して閉じると、同期の後は両方とも書いた 60 バイトで、記録は消え、2 回目の同期は何も写さない / 2 番目のプールに書いた記録があれば、読み出しも追記もそのコピーに行く / API の import と replace の後の同期は何も写さず、replace は前の記録を消す / 起動し直したときに、識別のファイルを失ったプールと別の id のプールには書き込みも同期も行かない / 走っている間に識別のファイルが消えたプールにも同期は写さない)。既存の 4 件は新しい規則のまま通る。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): 1 プールの構成で、`/srv/rag-data/files/.rag-pool-id` ができ、ベンチマークはその後に走り、一覧は 200。dev はミラーの構成ではないので、2 プールでの実機の確認はしていない (単体テストは本物のファイルとプールで見ている)。

## PA-72 (medium): 複数バックエンドの構成で、list 系の問い合わせが ino を変換しない

`RoutingMetadataStore` は、バックエンドが 2 つ以上あると各バックエンドの inode を大域の ino (`(idx+1) * BACKEND_RANGE + local`) で見せる。ところが `list_file_inos_after` と `list_rag_stale_inos` はバックエンド 0 のローカルの ino をそのまま返し、`list_descendant_files` は大域の ino をローカルに直さずに渡していた。サムネイルの補完と RAG の再照合は、返った ino を引いても何も見つからず、無言で止まった (`list_descendant_files` は結果なしで、呼び出し側が木を辿る遅い経路に落ちていた)。

| 何を変えたか | どこ |
| --- | --- |
| `list_file_inos_after` は大域の ino の順 (バックエンド `i` の ino は全部 `i + 1` のものより小さい) に、`after_ino` の属するバックエンドから順に問い合わせ、大域の ino にして返す。上限はバックエンドをまたいで数える | `storage/routing_metadata_store.rs` |
| `list_rag_stale_inos` は全部のバックエンドから集めて大域の ino にする | 同上 |
| `list_descendant_files` は、ディレクトリの属するバックエンドにローカルの ino で尋ね、返った ino とパスを大域にする (パスはマウントの位置を前に付ける。`get_path` と同じ `global_path`)。マウントの点しか持たない仮想のディレクトリは `None` (呼び出し側が辿る) | 同上 |

バックエンドが 1 つのときは、どれも今までどおりそのまま渡す。

### 確認

- `cargo test --lib` 699 件 (足したもの 1 件: 2 つのバックエンドのそれぞれにファイルを作り、`list_file_inos_after` は両方の大域の ino を順に返し、途中からの続きと上限もバックエンドをまたいで効き、返った ino は全部 `get_inode` で引ける / `list_rag_stale_inos` も両方 / 2 つ目のマウントの下の `list_descendant_files` は大域の ino と `/b/two.txt` を返し、仮想のルートは `None`)。clippy 0 件。
- dev は 1 バックエンドの構成なので、実機では変わらない (そのまま渡す経路)。

## PA-70 (medium): close(2) のたびに flush が fsync を掛ける

FUSE の flush は fd を閉じるたびに (読み取り専用のハンドルでも、dup した fd でも) 送られる。fsync の要求ではないのに、実装は毎回 `sync_all` (= fsync) を呼んでいたので、小さなファイルを大量にコピーすると 1 つ閉じるごとにディスクへの書き出しを待った。

| 何を変えたか | どこ |
| --- | --- |
| `BackendFile` に `flush_on_close` (既定は何もしない) を足し、FUSE の flush はサイズの記録とこれだけを行う (`flush_open_file`)。耐久性は fsync (と段 8 の書き込みの経路) が持つ | `storage/backend.rs`、`vfs/file.rs` |
| Google Drive のハンドルは `flush_on_close` でアップロードする (閉じたときに Drive に届き、失敗は close(2) が返す)。`sync_all` は fsync してからアップロードする | `storage/google_drive_backend.rs` |

### 確認

- `cargo test --lib` 703 件 (足したもの 1 件: 数えるハンドルを開いた状態にして flush を 2 回呼ぶと、`sync_all` は 0 回、`flush_on_close` は 2 回。Drive の書き込みのテストに、`flush_on_close` で閉じる前に内容が Drive に届くことを足した)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE 越しに小さなファイル 82 個を読む時間は前後で同じ (0.19〜0.25 秒。変更のないファイルの fsync は軽い)。効くのは書いたばかりのファイルを閉じるときで、共有の dev の FUSE に書かないよう、プールと同じディスクで同じ形を測った: 4 KiB のファイル 200 個を書いて閉じるのは 0.005 秒、閉じる前に fsync すると 0.123 秒 (NVMe。回転するディスクでは 1 つ数 ms〜10 ms)。

## PA-128 (low): インラインのまま開いた読み取りハンドルが、別のハンドルが実体化して書いた後もゼロを返し続ける

中身の無いファイル (インライン: 同じバイトの繰り返しとして大きさだけを持つ) を読み取りで開いたハンドルは、実ファイルを持たず (`NullFile`)、パターンを答える。別のハンドルが書き込みで開くとバックエンドが実体化して書くが、先に開いた読み取りハンドルは開いたときのパターンを持ったままなので、inode の大きさの分だけゼロを返し続けた。

| 何を変えたか | どこ |
| --- | --- |
| 読み取りで、ハンドルがパターンを持っていても inode がもうインラインでなければ、そのハンドルに実ファイルを開き直して付け (`attach_materialized_file`)、パターンを外して、以後は普通のハンドルとして読む | `vfs/file.rs` |
| `read` の本体を要求を取らない `read_handle` にした (テストから呼ぶため) | 同上 |

### 確認

- `cargo test --lib` 706 件 (足したもの 1 件: インラインの 4 バイトのファイルを読み取りで開くとゼロ 4 つ、書き込みで開いて `real` を書いた後は、同じ読み取りハンドルが `real` を返し、パターンを持たない)。前のコードではゼロ 4 つのまま。clippy 0 件。

## PA-86 (medium・L) 段 1・2: inode を列ごとに変える `update_inode` と、VFS の書き手

inode を変える手段が `save_inode(完全な Inode)` だけで、全部の列を渡された値で上書きしていた。呼び出し側は reader で読んでから書き換えて書くので、その間に別の書き手がコミットした変更 (ACL の取り消し・大きさ・mode・所有者・xattr) は、古いコピーで巻き戻った。規模が L なので方針は [inode-column-updates-2026-09-30.md](../plan/done/inode-column-updates-2026-09-30.md) に切り出した。

| 何を変えたか | どこ |
| --- | --- |
| `InodeUpdate` (変える列だけを持つ: 大きさ・mode・所有者・4 つの時刻・ACL の丸ごと・xattr の追加と削除・中身の場所) と `MetadataStore::update_inode(ino, &update)`。計画の 6 つの関数ではなく 1 つにした (大きさと mtime と ctime のように、1 回で複数の列を変える場所が多い) | `common/metadata.rs` |
| SQLite は 1 つの書き込みトランザクションで、渡された列だけを `UPDATE` する。ACL は行と inherit の 2 列を置き換え、xattr は名前ごとに入れる・消す。大きさを変えたら blob の行も揃える。trait の既定 (gdrive・ローカル FS) は今までどおり読んで当てて保存する | `stores/metadata_store_sqlite.rs`、`storage/routing_metadata_store.rs`、`storage/object_storage_backend.rs` |
| VFS の書き手を全部これにした: 書き込みごとの `update_content_metadata` (大きさ・mtime・ctime)、chmod、chown、utimens、setattr の ctime / crtime、link (ctime)、setxattr / removexattr (`system.acl` は ACL だけ、`user.*` はその名前だけ)。どれも行を読まずに書く | `vfs/def.rs`、`vfs/attr.rs`、`vfs/link.rs`、`vfs/xattr.rs` |

### 確認

- `cargo test --lib` 709 件 (足したもの 2 件: ストアで ACL の取り消し・大きさ・mode と gid・xattr の追加と削除を別々に当てると全部が残り、ほかの列と名前は変わらず、blob の行の大きさも揃い、中身の場所の差し替えも効き、無い inode は `false` / VFS の chmod・chown・utimens・書き込みの記録が、別の書き手の ACL と xattr を残す)。clippy 0 件。
- API とバックエンドの書き手 (段 3) と、残る `save_inode` の検査 (段 4) はこの後。

## PA-86 段 3・4: API とバックエンドの書き手、残る `save_inode` の検査

| 何を変えたか | どこ |
| --- | --- |
| ACL の更新 (`apply_acl_update`、再帰も) は ACL と所有者の列と ctime だけを書く | `api/files.rs` |
| 画像の回転の後の記録は、大きさ・ctime (と、ミラーの片方にしか書けなかったときの mtime) だけ | 同上 |
| WebDAV の PROPPATCH は、変わった dead property の xattr だけを入れる・消す (`InodeUpdate::xattrs_between`) | `api/webdav.rs`、`common/metadata.rs` |
| object の置き換え (`replace_blob`) は大きさ・時刻・中身の場所だけ、実体化 (`materialize`) は中身の場所だけ。trait の既定の `replace_file_contents` も大きさと時刻だけ | `storage/object_storage_backend.rs`、`storage/backend.rs` |
| `save_inode` を呼んでよいのは、ストア自身・trait の既定と転送・WebDAV の COPY (新しい inode を作る) だけ、というテスト。ソースを読む検査の共通部品 (`common/source_scan.rs`) にし、env の読みの検査もこれにした。どちらの検査も、ファイルの最初のテストのモジュールより後ろを全部読み飛ばしていた (`api/files.rs` はテストのモジュールの後ろに本番のコードが続く)。今はテストの項目だけを飛ばす。直した検査で見ても、env の読みの違反は無かった | `common/metadata.rs`、`common/source_scan.rs`、`common/env.rs` |

### 確認

- `cargo test --lib` 710 件 (足したもの: `save_inode` の呼び出しの検査、テストの項目だけを飛ばすことの検査)。既存の ACL の再帰・回転・PROPPATCH・置き換えのテストはそのまま通る。clippy 0 件。

## PA-129 (low): 書き込んだあと開いたまま止まったハンドルの大きさが、close まで inode の行に入らない

FUSE の書き込みは大きさをハンドルに持ち、行へは 1 秒に 1 回、次の書き込みのときにしか書かない (stat・lookup・flush・release では必ず書く)。書いた後に開いたまま止まると、行の大きさは閉じるまで古いままで、行を読む Web の一覧だけが古い大きさを出し続けた。remaining.md の「最大 1 秒遅れる」は不正確だった。

| 何を変えたか | どこ |
| --- | --- |
| 別のスレッド (`fuse-idle-sizes`) が 0.5 秒ごとに開いているハンドルを見て、最後に行へ書いてから 1 秒たったハンドルの大きさを書く (`flush_idle_sizes`)。書くのは大きさと時刻の列だけ (PA-86 の `update_inode`) なので、別のスレッドから書いても chmod や ACL を巻き戻さない。ファイルシステムが無くなるとスレッドも終わる | `vfs/def.rs` |
| ハンドルの大きさを行へ書く 3 か所 (書き込みの途中の `flush_handle_size`、release、この見回り) は 1 つのロック (`size_writes`) で順に書く。見回りが読んだ古い大きさが、release の書いた新しい大きさの後に入ることはない | `vfs/def.rs`、`vfs/file.rs` |
| remaining.md の「仕様として確定した制限」の記述を、今の動きに直した | `research/open/remaining.md` |

PA-86 はこれで全部の段が入った ([inode-column-updates-2026-09-30.md](../plan/done/inode-column-updates-2026-09-30.md) は done へ移した)。

### 確認

- `cargo test --lib` 711 件 (足したもの 1 件: 2 秒前に書いて止まったハンドルの大きさは見回りで行に入り、ハンドルの保留は消える / たった今書いたハンドルは次の回)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE の `/_s12/growing.bin` を開いたまま 251,000 バイト書いて止めると、Web の一覧 (`/api/fs/metadata/{ino}/children`) は 1.5 秒後に 251,000 を出した (前は閉じるまで 0)。フォルダは消した。

## PA-323 (low): FUSE のマウントの計測がどこからも呼ばれず、ダッシュボードの「FUSE システムパフォーマンス」が常に空

`Storage::benchmark_fuse_mount` (FUSE を通した順次の読み書き・ランダム読み・遅延の計測) はあったが、呼ぶ所が無く、ストレージの状態の `fuse_performance` は常に null だった。docs/backends.md は「FUSE マウント自体もベンチマークされます」と書いていた。

| 何を変えたか | どこ |
| --- | --- |
| マウントの前に別のスレッドを立て、マウントポイントが FUSE になるのを待ってから (statfs の FUSE の magic、60 秒まで) 1 回計測する。計測のファイル (`.noscan_benchmark_*`) は終わりに消える | `main.rs`、`storage/mod.rs` (`wait_for_fuse_mount`) |

### 確認

- `cargo test --lib` (足したもの 1 件: ただのディレクトリは FUSE のマウントと見なさず、期限で諦める)。clippy 0 件。全体の実行では、負荷の高い間にコードの実行のテスト 3 件が時間切れで落ち、単独では 11 件とも通った。
- dev の実機 (release ビルドを入れて再起動): 起動から 1 秒ほどで「FUSE performance」のログが出て、`/api/fs/system/stats` の `storage.fuse_performance` に値が入り (順次の書き込み 352 MiB/s・読み 540 MiB/s)、`/mnt/rag` に計測のファイルは残っていない。
