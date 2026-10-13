# FUSE の要求を 1 本のスレッドで処理していることの影響 (2026-10-06)

[sqlite-writer-hold-leftovers-2026-10-13.md](../open/sqlite-writer-hold-leftovers-2026-10-13.md) の 4 の「FUSE の処理スレッドが 1 本」を調べた。取り込みの最中に、1 つの要求がディスクや SQLite の書き込み接続を待つと、マウント全体が止まる。どの要求が何を待っているか、並列にするときに何が壊れるかを、コードと dev の測定で確かめた。直し方は書かない。

## いまの作り

- **fuser 0.14 の受信ループ** (`Session::run`): カーネルから要求を 1 件読み、`Filesystem` のメソッドを呼び、終わってから次を読む。メソッドは `&mut self` を取る。返事のオブジェクト (`ReplyEmpty` など) は `Send` で、どのスレッドからでも返せる。fuser のコメントは「読み取りと振り分けは並列にしないが、メソッドはスレッドを起こして並列に動いてよい」としている。
- **`VirtualFS` の状態**: `&mut self` が要るのは、ハンドル番号を振る `next_fh` だけ (`vfs/file.rs` の `open`・`create`、`vfs/dir.rs` の `opendir`)。開いたファイル (`open_files`)・開いたフォルダ・孤児・削除待ちの集合は `Mutex` で、メタデータのストアは `Arc`。要求 (`Request`) から使っているのは `uid()` と `gid()` だけ (60 か所と 32 か所)。
- **ハンドルの読み書き**: `read_handle` と `write` は、全ハンドル共有の `open_files` の `Mutex` を握ったまま、ブロブのファイルの seek と read / write をする。`write` はその中で `get_inode` も呼ぶ。
- **書き込み接続を使う要求**: create・mknod・mkdir・unlink・rmdir・rename・link・symlink・setattr・setxattr・removexattr・fallocate・fsync はメタデータを書く。release・flush と、書き込み中のハンドルがある inode の getattr は、たまったサイズを書く (`flush_handle_size`)。サイズの書き込みは、全体で 1 つの `size_writes` の `Mutex` で直列にしている。lookup・readdir・opendir・open (読み取り)・read・access・statfs は読むだけ。
- **カーネルが直列にしているもの** (Linux の VFS): 同じフォルダの中の作成・削除・名前の変更は、親フォルダのロックを排他で取ってから要求を送る。lookup と readdir は共有で取る。同じファイルへのバッファ付きの write と、サイズを変える setattr は、ファイルのロックの中で送る。close は FLUSH の返事を待つが、RELEASE は待たずに戻る (RELEASE はカーネルの背後の待ち行列から送られる)。

## 測定 (dev、静止画 300 枚の取り込み)

FUSE で写真 300 枚を `/mnt/rag/_bench_ingest/` に複製し、その間に次を測った。測るためのコードは一時的に入れ、コミットしていない。

- FUSE の各メソッドの所要時間 (100 ms 以上を記録)
- release と create の段ごとの時間
- カーネルの待ち行列 (`/sys/fs/fuse/connections/<番号>/waiting` を 10 ms ごと。2 以上なら後ろで待っている)
- 取り込みと関係の無いフォルダ (`/mnt/rag/icon`) での読み取り。20 ms ごとに、無い名前の stat (カーネルのキャッシュでは答えられない lookup)・フォルダの一覧・4 KiB の読み出しを繰り返した

ディスクの込み具合は回ごとに大きく違った (複製の時間が 6.3〜59 秒)。

| | 13:27 の回 (ディスクが詰まった、複製 59 秒) | 14:10 の回 (詰まらなかった、複製 6.3 秒) |
| --- | --- | --- |
| 100 ms を超えた FUSE の要求 | release 104 回 (最大 745 ms)・create 10 回 (最大 907 ms)・write 4 回 (最大 251 ms)・flush 1 回 (256 ms)・unlink 2 回 (最大 172 ms)・lookup 1 回 (117 ms) | release 4 回 (201〜516 ms)・create 1 回 (353 ms) |
| カーネルの待ち行列に 2 件以上たまった秒 | 65 回 (最大 4 件) | 30 回 (最大 4 件、1 秒に最大 750 ms) |
| 書き込み接続の待ちの最大 | 891 ms | 357 ms |

14:10 の回の段ごとの時間 (この回だけ段ごとに測った):

- **release の 4 回は、どれもブロブのファイルを閉じる段** (`drop(file)`、201〜516 ms) だった。サイズの書き込みは 0 ms (直前の flush で済んでいる)。dev の保存先は 1 つなので、閉じる前のミラーの印付け (`mark_pending`) は何もせずに戻る。残るのは close(2) そのもの。
- **create の 1 回は、inode の番号の払い出し** (`next_inode_for_parent`、349 ms) で、書き込み接続の待ちの最大 (357 ms) とほぼ同じだった。

**関係の無い読み取りが止まった**: 14:10 の回、`/mnt/rag/icon` の読み取りが 5 回止まった (readdir 211 ms、lookup 343・242・414・516 ms)。5 回とも、上の release (201・242・414・516 ms) と create (353 ms) と秒まで同じ時刻だった。それ以外の時間の読み取りは、p99 が 2〜10 ms。13:27 の回は、複製の最中の unlink の最大が 764 ms で、その間 FUSE の処理スレッドは release と create が握っていた。

## close が遅い理由

ブロブは、FUSE の open / create の O_TRUNC をそのまま付けて開く (`ObjectStorageBackend::open`)。create のときは、直前の `materialize` が空のブロブを作った後に、もう一度 O_TRUNC で開く。ext4 は、0 バイトへの切り詰めの後に書かれたファイルを、close のときに書き出し始める (`auto_da_alloc`)。

最初は、大きな書き込みと fsync の負荷の下で、2 KiB を書いて閉じる close を比べた。O_TRUNC で開き直したファイルの close は重い処理をしていたが (中央値 0.03 ms 対 0.00 ms)、0.2〜0.5 秒の待ちは再現しなかった。

後で、FUSE の並列の試験 (書き手 8 本が作成・読み返し・上書き・名前の変更・削除を繰り返す) を流しながら、プールの ext4 の上で直接測ると再現した。

| 閉じたファイル | p99 | 最大 |
| --- | --- | --- |
| 新しく作って 256 KiB〜1 MiB 書いた | 0.01 ms | 0.16 ms |
| 0 バイトに切り詰めて 64 KiB 書いた | 73 ms | 507 ms |
| 書いた後に読み取り専用で開いて読んだ | 0.01 ms | 1.4 ms |
| (負荷が無いとき) 0 バイトに切り詰めて書いた | 0.08 ms | 2.0 ms |

書き出しの印は inode に付くので、最初に閉じられた方が払う。カーネルは RELEASE を待たずに送るので、書いたハンドルの RELEASE より先に、確かめのために開いた読み取り専用のハンドルの RELEASE が処理されることがある。そのときは読み取り専用の close が遅くなる (並列の試験で、読み取り専用の release の 100 ms 超が 122〜136 回)。

## open の返事のフラグ

open・create・opendir の返事に、要求の open(2) のフラグをそのまま入れていた (`reply.opened(fh, flags as u32)`)。返事のこの欄は FOPEN_* (カーネルへの指示) なので、値の重なりで次の意味になっていた。

- O_WRONLY (1) → `FOPEN_DIRECT_IO`。書き込み専用の open は、ページキャッシュを通らない
- O_RDWR (2) → `FOPEN_KEEP_CACHE`。読み書きの open は、開き直しても前のページキャッシュを使い続ける
- O_CREAT (64、create のとき) → `FOPEN_PARALLEL_DIRECT_WRITES`

## 並列にするときに壊れうるところ

いまは 1 本のスレッドなので、次の組み合わせが割り込まれずに済んでいる。

- **unlink と open**: unlink は「開いたハンドルが無い」を確かめてから削除待ちの印を付け、open は印を見てからハンドルを登録する。並列になると、unlink の確認と印付けの間に open がハンドルを登録できる。そうなると、開かれたファイルのブロブを削除のスレッドが消してしまう。
- **release と getattr**: release はハンドルを `open_files` から外してから、たまったサイズを書く。その間に別のスレッドで getattr が来ると、ハンドルが見えないので、古いサイズを DB から返す。
- **ハンドルの読み書きのロック**: `open_files` の `Mutex` を握ったまま読み書きするので、並列にしても、1 つの読み書きがディスクで止まると、全部のハンドルの読み書き (と、サイズを書く背後のスレッド) が止まる。
- **`next_fh`**: `&mut self` で増やしている。
- **属性の読み取りと、たまったサイズ**: getattr と lookup は、書き込み中のハンドルにたまったサイズを、まず DB に書いてから答える (`flush_pending_size_for_ino`)。読むだけの要求が、書き込み接続を待つ。
- **サイズの書き込みのロック**: `flush_handle_size` は、たまったサイズがあるかを見る前に、全体で 1 つの `size_writes` を取る。読むだけのファイルの close (flush・release) も、書き込み接続を待つ別のファイルのサイズの書き込みの後ろで待つ。

## SQLite の書き込み接続との関係

書き込み接続は 1 本 (`Database::writer()`) なので、FUSE を並列にしても、メタデータを書く要求どうしは書き込み接続の前で順に待つ。並列にして待たなくなるのは、読むだけの要求 (lookup・getattr・readdir・読み取りの open・read) と、ファイルの操作だけの要求が、書き込み接続やディスクを待つ要求の後ろに並ぶことの方。上の測定の、関係の無い読み取りの 211〜516 ms はこれに当たる。
