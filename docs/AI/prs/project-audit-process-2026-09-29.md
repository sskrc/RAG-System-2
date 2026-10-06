# 監査 段 10: プロセスを止めない (2026-09-29)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/done/project-audit-fixes-remaining-2026-09-28.md) の段 10。
調査: [project-audit-2026-09-25.md](../research/done/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

段 10 の前の基準として、remaining.md 4 の unlink ループを測って remaining.md に書いた (p99 6 ms 前後、writer の待ちの p99 2 ms 以下。共有 dev なので写真の全再索引は重ねていない)。段 10 の後にもう一度測る。

## PA-28 (high)・PA-131 (low): fs バックエンドの下で FUSE からファイルを作るとプロセスごと落ち、mknod のファイルは開けない

- PA-28: create と mknod は保存と link の直後に `get_inode(ino).unwrap().unwrap()` で読み直していた。LocalFS (backend_type `fs`、設定画面でバックエンドを足すときの既定) の `next_inode` は常に 0 を返し、save_inode / link_child は実ファイルを作らないので、読み直しが None になって panic した。FUSE のセッションはメインスレッドで動いていて catch_unwind が無いので、API サーバーごと落ちた。
- PA-131: mknod で作った通常ファイルは blob もインラインパターンも持たず、どう開いても ENOENT だった。

| 何を変えたか | どこ |
| --- | --- |
| 読み直しを `read_back_created` にし、無い・読めないときはログを残して EIO を返す。VirtualFS の本番コードの unwrap はこの 2 つだけだった (残る expect は起動時の監査スレッドの spawn だけ) | `vfs/file.rs` |
| LocalFS の `next_inode` は 0 ではなくエラーを返す (ino はパスのハッシュで、ファイルができるまで決まらない)。fs バックエンドの下の FUSE の create / mknod / symlink / mkdir は、何かを保存する前に EIO になる。前は save_inode が無いファイルの親のパスに mode を当てにいっていた | `storage/local_fs_backend.rs` |
| mknod の通常ファイルは create と同じく `inline_pattern = Some(0)` (空) で始める | `vfs/file.rs` |

fs バックエンドに FUSE からの作成の経路を持たせる本対応 (パスで作ってから登録する) はしていない。今は「落ちずに断る」まで。

### 確認

- `cargo test --lib` 658 件 (足したもの 1 件: LocalFS は ino での作成を最初に断る)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE の `/_pa131/node` を `os.mknod(…, S_IFREG)` で作ると、stat は 0 バイト、読むと空、書いて読み直すと `hello`。確かめたあとフォルダは消した。dev には fs バックエンドが無いので、PA-28 の EIO は単体テストだけで見ている。

## PA-12 (high): SQLite のプレビューで止まらないビューを読ませると、tokio のワーカーが永久に止まる

プレビューの 2 つのハンドラは、async の中で rusqlite を同期のまま走らせ、時間の上限も中断も無かった。テーブル名は自由に指定でき、ビューの名前も通った。止まらない再帰 CTE のビューを入れたファイルを読ませると、`SELECT * FROM "v" LIMIT 100` が 1 行も返さずに回り続け、ワーカーを 1 本占有した。共有リンクがあれば未認証でも何度でも叩け、コア数ぶんで API 全体が止まった。

| 何を変えたか | どこ |
| --- | --- |
| `with_user_database`: 利用者のファイルを開いて問い合わせるのは spawn_blocking の中で、2 秒 (`USER_DATABASE_BUDGET`) で `InterruptHandle::interrupt` をかける。中断は 422 (「時間がかかりすぎたので止めた」)。rusqlite に hooks の feature を入れていないので、progress_handler ではなく interrupt にした | `api/db.rs` |
| 読むのは `sqlite_master` の `type='table'` の名前 (`table_names`) だけで、それ以外 (ビュー) は 404。一覧も同じ関数 | `api/db.rs` |
| 行の読み取りは、途中の行のエラー (中断を含む) を捨てずに返す。前は `filter_map(ok)` で、途中までの行を表の全部のように返していた | `api/db.rs` |

共有リンクの経路 (shares.rs) は同じハンドラを呼ぶので、そのまま効く。

### 確認

- `cargo test --lib` 659 件 (足したもの 1 件: 一覧は表だけ、表は読める、ビューは 404、止まらない CTE は 2 秒で 422)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE の `/_pa12/v.sqlite` (表 t と、監査に書かれた止まらないビュー v) に対して、一覧は `{"tables":["t"]}` (0.03 秒)、t は 2 行 (0.00 秒)、v は 404 (0.00 秒)。確かめたあとフォルダは消した。

## PA-13 (high)・PA-46 (medium): 全ルートで 1 GiB まで本文をメモリに溜め、WebDAV の PUT はファイル全体をメモリに載せた

- PA-13: `DefaultBodyLimit::max(1 GiB)` が、公開ルーター (共有・公開ページ・公開設定・cool.html のプロキシ) を merge した後に掛かっていた。axum の Json / Bytes はハンドラより前に本文を全部読むので、未認証で `POST /api/v1/public/shares/xxx/verify` に 1 GiB 近い本文を送るだけで、トークンを確かめる前にそれだけ確保した (数本で OOM、FUSE も同じプロセス)。Caddy にも上限が無かった。
- PA-46: webdav::handle は全メソッドで `body: Bytes` を取り、PUT は最大 1 GiB まで丸ごとヒープに載せ、さらに一時ファイルと import_file で複製していた。1 GiB を超える PUT は受け付けられなかった。

| 何を変えたか | どこ |
| --- | --- |
| 上限をルートごとに決める: 全体 16 MiB (`BODY_LIMIT_DEFAULT`)、未認証の 4 つのルーターと cool.html は 1 MiB (`BODY_LIMIT_PUBLIC`)、チャット (データ URL の添付) とアップロードのチャンクは 64 MiB、ファイルの中身 (アップロード・`PUT files/:uuid`・エディタの保存・WOPI の保存・共有へのアップロード) は 1 GiB (`BODY_LIMIT_FILE`)。ルート・ルーターに付けた層は外側の全体の層より内側なので、そちらが効く | `api/mod.rs`、`api/shares.rs` |
| ルーターの組み立てを `build_router` に切り出した (テストから本物のルートで上限を確かめるため) | `api/mod.rs` |
| WebDAV はルートの上限を外し、自分で読む。PUT は本文をストリームで一時ファイルへ書き (`StagedBody`、先頭 8KB だけ手元に置いて text / binary を判定)、ほかのメソッドの XML は 1 MiB まで (`XML_BODY_LIMIT`、超えたら 413)。書き込み権の確認は本文を読む前 | `api/webdav.rs` |
| 既存のファイルへの PUT は `replace_file_contents_from_file`: オブジェクトストレージはファイルから各ミラーの隣へコピーして rename (`durable::replace_all_from_file`、uuid はそのまま)、ローカルのバックエンドは `replace_user_file_from_file`、それ以外 (gdrive) は既定の実装で読み込んでから今までどおり。spawn_blocking で走らせる | `storage/durable.rs`、`storage/backend.rs`、`common/metadata.rs`、`storage/object_storage_backend.rs`、`storage/local_fs_backend.rs`、`storage/routing_metadata_store.rs` |
| Caddy は未認証の入口 (`/api/v1/public*` の共有へのアップロード以外、`/pages*`、`/api/auth*`、`/browser/dist/cool.html*`) に `request_body max_size 1MB`。`/api/fs*` と `/dav*` は Caddy では絞らない (チャットの動画は 2 GiB まで受け、WebDAV には上限が無い。どちらもバックエンドがルートごとに持つ) | `async-setup.sh` の `write_caddyfile` |

新しく作る PUT は、今までどおり一時ファイルから import_file でコピーして取り込む (同じ FS なら rename で取り込むのは PA-201 で、アップロードの入口とまとめて)。

### 確認

- `cargo test --lib` 662 件 (足したもの 3 件: 本物のルーターで、公開のルートは 1 MiB を超えると 413・小さければ通る、cool.html も 413、ふつうの API は 16 MiB を超えると 413・1 MiB 超は通る、チャットは 16 MiB 超でも通る / WebDAV の PUT はストリームで作り、上書きは inode と uuid をそのままに中身だけ替え、PROPFIND の 1 MiB 超は 413 / ファイルからの置き換え)。clippy 0 件。
  - 最初、上限のテストを無認証の状態で書いたら、ミドルウェアがプロセス全体の「無認証」フラグを立て、uid 1000 が管理者になって他の 7 件が落ちた。テストは認証ありにしてセッションの Cookie を付けた。
- dev の実機 (release ビルドを入れて再起動):
  - バックエンドに直接 `POST /api/v1/public/shares/nope/verify` を 2MB で送ると 413、小さい本文は 404 (今までどおり)。
  - Caddy は dev の設定を書き換えず、同じ変更を入れた写しを別のポートで一時的に動かして見た。`caddy validate` は通った。公開のルートと cool.html に 2MB を送ると Caddy が止める (Caddy 2.6.2 は reverse_proxy が本文の読み取りエラーを 502 で返す。413 ではない)。共有へのアップロードは Caddy を通ってバックエンドの 404、`/api/fs` の 2MB は Caddy を通ってバックエンドの 400。写しと一時ファイルは消した。dev の本物の Caddy には次の setup で入る。
  - WebDAV で 300MB のファイルを `/_pa46/big.bin` に PUT (新規 201 で 0.56 秒、上書き 204 で 0.60 秒)。バックエンドの VmRSS は 55.9MB → 最大 56.8MB (前は本文ぶん以上に増えていた)。中身は元のファイルと一致。フォルダは消した。

## PA-253 (low)・PA-32 (high): API サーバーが落ちてもプロセスが残り、gdrive に届かないとサービスごと起動しない

- PA-253: API サーバーと全ワーカーは 1 本のスレッドのランタイムで動いている。起動に失敗しても (ポートが使用中・バインドアドレスの誤り) エラーを記録するだけで、プロセスは FUSE だけで生き続け、systemd の Restart=always が効かなかった。
- PA-32: gdrive バックエンドの初期化 (トークンの更新と root フォルダの取得) に失敗すると、main が exit(1) した。起動時にネットワークがまだ上がっていない、refresh token が失効した (OAuth クライアントが「テスト」のままなら 7 日) だけで、NAS 全体が起動しなくなった。

| 何を変えたか | どこ |
| --- | --- |
| API のスレッドは本体を catch_unwind で包み、start_api_server が返ったら (Ok でも Err でも panic でも) 理由を error で残して exit(1) する。ランタイムは drop せず shutdown_background (drop は blocking のタスクを待つ)。残ったマウントは unit の ExecStartPre の `fusermount3 -uz` が片付ける | `main.rs` |
| gdrive バックエンドは root を `RootState` で持つ。起動時に届かなければオフラインで始まり (warn)、root の ino が求められたとき (ls・lookup など) に 30 秒おきに取り直す。届いたら info を出して root を登録する。オフラインの間、root の下は空で、作成などは「Google Drive is offline: <理由>」のエラー。uuid の検索 (他のバックエンドが答えなかったものが全部来る) はオフラインの間ネットワークに出ない | `storage/google_drive_backend.rs` |
| 設定の誤り (資格情報が無い・キャッシュのディレクトリが作れない・root がフォルダでない) で from_config が Err のとき、main は exit せず `GoogleDriveBackend::unavailable` (ずっとオフライン) を同じ位置に入れる。位置を詰めると、後ろのバックエンドの大域 ino がずれる | `main.rs`、`storage/google_drive_backend.rs` |

### 確認

- `cargo test --lib` 663 件 (足したもの 1 件: 使えない gdrive バックエンドは root も uuid の検索も None、一覧は空、作成のエラーに理由が出て、どれもネットワークに出ずに 1 秒未満で返る)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): 起動のログに `core API server listening`。dev には gdrive バックエンドが無く、API の起動失敗も共有の dev では起こしていない (2 つ目のインスタンスを立てると FUSE をマウントしにいく) ので、どちらも単体テストとコードの読み合わせだけ。

## PA-16 (high)・PA-15 (high): 生成された backend.env の既定値が管理画面の設定を上書きし、FS_AUTH_ENABLED の書き間違いで認証が外れる

- PA-16: async-setup.sh の write_backend_env は、表に `b` が付いた設定を既定値込みで全部 backend.env に書く。起動時の `Config::overlay` は env の null 以外を全部「env が勝つ」値として設定 DB に重ねて保存するので、管理画面で外部サービスを無効にしても (`FS_EXTERNAL_SERVICES=''`)、公開リンクを無効にしても (`FS_ALLOW_PUBLISHING=true`)、再起動のたびに既定値へ戻った。
- PA-15: FS_AUTH_ENABLED は `s.parse::<bool>()` で読まれ、小文字の true / false 以外 (`1` / `yes` / `True`) は None になり、None は無認証モード (全リクエストが管理者) と同じ扱いだった。env が読めないときの逃げ道も空の設定 = 無認証だった。

| 何を変えたか | どこ |
| --- | --- |
| setup は、設定ファイルを読んだ直後に「backend.env に書く設定のうち値が空のもの」を `RAG_DEFAULTED_SETTINGS` に控え (以降の既定値の適用で埋まる)、コンテナに渡し、write_backend_env が `FS_ENV_DEFAULTED='<名前 …>'` として backend.env に書く。既定値そのものは今までどおり書く (env を直接読むコードがあるため) | `async-setup.sh`、settings_table に `FS_ENV_DEFAULTED` の x 行、`docs/settings-reference.toml` |
| `Config::load_from_env_split`: 環境を「運用者が書いたもの」と「既定値」に分ける (読み口を `config_env` 1 つにして、スレッドローカルの見え方で片方を隠す。設定レジストリの検査が env 名を拾えるよう、名前付きの関数にした)。起動時は `overlay(overlay(既定値, 保存値), 明示)`: 既定値は保存値が無いところだけを埋め、明示した値は今までどおり勝つ。明示した値が保存値と違うときは設定の名前だけを WARN に出す (値は秘密のことがある)。`FS_ENV_DEFAULTED` の無い古い backend.env は、全部を明示として扱うので今までと同じ | `common/config.rs`、`main.rs` |
| 真偽値は `env::parse_bool` (true/false・1/0・yes/no・on/off、前後の空白と大文字小文字を問わない)。FS_AUTH_ENABLED が読めなければ load_from_env がエラーを返し、起動を止める。環境が読めないときに空の設定 (= 無認証) で起動していた分岐も、起動を止めるようにした。ほかの真偽値は、読めなければ WARN を出して未設定扱い (false にはしない) | `common/env.rs`、`common/config.rs`、`main.rs` |
| setup も FS_AUTH_ENABLED が真偽値でなければ止める | `async-setup.sh` |

### 確認

- `cargo test --lib` 665 件 (足したもの 2 件: 真偽値のいろいろな書き方、FS_AUTH_ENABLED の書き間違いはエラー、ほかの書き間違いは未設定 / 既定値は保存値を上書きせず空きを埋め、明示は勝って WARN の対象になる)。clippy 0 件。`scripts/check-settings-registry.sh` は (a)〜(c) とも OK。
- setup の控えのループを表だけ読み込んで単体で回した: 値を書いた FS_ALLOW_SHARING・FS_AUTH_ENABLED は明示、書いていない FS_EXTERNAL_SERVICES・FS_ALLOW_PUBLISHING は既定値の側に入る。FS_AUTH_ENABLED の検証は `True`・`1` を通し、`ture` で止まる。
- dev の実機 (release ビルドを入れて再起動): 今の dev の backend.env は前の setup が書いたもの (`FS_ENV_DEFAULTED` 無し) なので、全部が明示として扱われ、動きは前と同じ。起動のログに上書きの WARN は出ていない (env と保存値が同じ)。dev の setup は回していない。

## PA-115 (low)・PA-84 (medium): AI エンドポイントの表が 1 行の誤りで全部消え、キューの状態の表示が 2 秒ごとに共有の writer を止める

- PA-115: `parse_ai_endpoints` は表を丸ごと `Vec<AiEndpoint>` として読み、1 行でも型が違うと (真偽値の欄に文字列など) 全体が失敗して、黙って既定の表に置き換わっていた。
- PA-84: `queue_status` は冒頭で writer を取り、キュー全表の集計・pending 全行のウィンドウ関数などを writer の上で走らせていた。ダッシュボードの SSE は見ている人ごとに 2 秒おきにこれを呼ぶので、その間 FUSE を含む全部の書き込みが待った。writer が要るのは期限切れのスロットの DELETE だけだった。

| 何を変えたか | どこ |
| --- | --- |
| 表は JSON の配列として読んでから 1 行ずつ `AiEndpoint` にし、読めない行だけを行番号付きの WARN で捨てる。配列でなければ WARN を出して空 | `common/config.rs` |
| `queue_status` は reader で読む。期限切れのスロットは消さず、`expires_at >= now` で読み飛ばす (消すのは取得・延長のときに writer 側がしている) | `stores/task_queue_store.rs` |
| `GET tasks/status` と SSE の `tasks/events` は `queue_status_snapshot` を通す: 1.5 秒以内に作った結果があればそれを返し、無ければ spawn_blocking で作る。見ている人が何人でも 2 秒に 1 回ほど (watch チャンネルの代わり) | `api/tasks.rs` |

### 確認

- `cargo test --lib` 667 件 (足したもの 2 件: 型の違う行だけが落ち、ほかの行は残る / writer を握ったままでも queue_status が返る)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): `GET /api/fs/tasks/status` を続けて 3 回呼ぶと、1 回目 3.2 ms、2・3 回目は 0.7・0.5 ms で同じ内容 (キャッシュ)。SSE は 2 秒おきに届く。

## PA-47 (medium)・PA-43 (medium): PROPFIND の無限の深さと batch-copy が async のスレッドを長くふさぐ

- PA-47: Depth ヘッダが無いと infinity 扱いで、明示の infinity も拒まず、見える木の全体を async のハンドラの上で同期的に辿り (子ごとに可視性の確認)、応答全体を 1 つの文字列に組み立てていた。
- PA-43: batch_copy_files は async fn なのに、ファイル本体の複製 (ミラーがあればもう一度) を含む copy_inode_recursive を直接呼んでいた。

| 何を変えたか | どこ |
| --- | --- |
| PROPFIND の Depth が infinity (ヘッダ無しも RFC 4918 9.1 で infinity) なら、`403` と `<D:propfind-finite-depth/>` の本文を返す (RFC が用意している断り方。クライアントは 1 段ずつ聞き直す)。0 と 1 の走査と XML の組み立ては spawn_blocking の中 | `api/webdav.rs` |
| batch-copy の複製のループを spawn_blocking に出す | `api/files.rs` |

### 確認

- `cargo test --lib` 669 件 (足したもの 2 件: Depth 無しと infinity は 403 で propfind-finite-depth、Depth 1 は 207 / batch-copy は中身ごと複製して 200)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): `PROPFIND /dav/` は Depth 無しで 403 (本文に propfind-finite-depth)、`Depth: infinity` も 403、`Depth: 1` は 207 (2 ms)。batch-copy は共有 dev に書くことになるので、実機では呼んでいない。

## PA-49 (medium)・PA-50 (medium)・PA-110 (low)・PA-120 (low): return_to の抜け、SSE の文字化け、Range の解析が 5 通り

- PA-49: ログイン後の `return_to` は `//`・`/\`・CR/LF だけを弾き、タブを通した。ブラウザは URL のタブを取り除くので `/<TAB>/evil.example` は `//evil.example` (外部サイト) になった。CR/LF/TAB 以外の ASCII 制御文字は `Redirect::temporary` の中で panic した (接続のタスクだけ)。
- PA-50: OpenAI 互換と Ollama のストリームは、受け取ったチャンクを 1 つずつ `from_utf8_lossy` で文字列にしていた。チャンクの境界が UTF-8 の文字の途中に来ると、その文字が置換文字 2 つになった。
- PA-110・PA-120: Range の解析が files.rs・写真のプレビュー (AI チャットの添付も使う)・webdav.rs・system.rs の速度計測に別々にあり、files.rs とプレビューは `bytes=-N` (末尾 N バイト) を先頭の N+1 バイトと読み、逆順の範囲を末尾までと読んでいた。

| 何を変えたか | どこ |
| --- | --- |
| `sanitize_return_to`: 制御文字 (タブを含む) とバックスラッシュを含めば `/`。仮のオリジンに対して URL として解決し、オリジンが変わるなら `/`、同じなら path・query・fragment だけを残す。`//` と `/api/auth/` で始まるもの、HeaderValue にならないものも `/` | `api/auth.rs` |
| `common::byte_lines::ByteLineBuffer`: バイト列のまま改行で切り、行ごとに UTF-8 にする (`\n` は多バイト文字の途中に現れない)。OpenAI 互換の `StreamAccumulator` と Ollama のチャットのストリームが使う。モデルの pull は元から行で切ってから読んでいた | `common/byte_lines.rs`、`common/openai_compat.rs`、`ai_chat/ollama.rs` |
| `common::http::parse_byte_range` と `ByteRange` (Full / Partial / NotSatisfiable): webdav の実装を RFC 9110 に合わせて移したもの。`bytes=-N` は末尾 N バイト、別の単位・複数の範囲・読めない範囲・逆順の範囲は無視して全体 (200)、始まりが大きさ以上と `-0` は 416。5 か所ともこれを使い、プレビューの `resolve_preview_range` / `PreviewRange` はこの関数と型の別名にした | `common/http.rs`、`api/files.rs`、`api/webdav.rs`、`api/photos/preview.rs`、`api/system.rs` (AI チャットはプレビュー経由) |

### 確認

- `cargo test --lib` 673 件 (足したもの 4 件: 同じサイトに残る return_to と `/` に倒すもの (タブ・`//`・バックスラッシュ・外部 URL・制御文字・CR/LF・`/api/auth/`) / 文字の途中で切れた行 / 1 バイトずつ流した SSE の日本語と絵文字 / Range の形ごとの答え)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE の `/_pa110/r.txt` (`0123456789`) に、`/api/fs/files/<uuid>` と `/dav/_pa110/r.txt` の両方で Range を付けて GET した。`bytes=-3` は `789` (206)、`bytes=2-4` は `234` (206)、`bytes=5-2` は全体 (200)、`bytes=20-` は 416。どちらも同じ答え。フォルダは消した。

## PA-318 (段 10 の途中で見つけた): テストの一時 DB が消されず、dev の tmpfs に 11GB 溜まっていた

PA-201 の下調べで dev の `/tmp` を見たら、tmpfs (16GB、RAM) の 12GB が使われていた。中身の大半は `rag-db-<pid>-<uuid>` (15,115 個・11.4GB) と `rag-share-test-<pid>-<uuid>` (5,243 個): `Database::open_temp` とテスト用の ApiState が作る一時ディレクトリで、どちらも誰も消さないので、`cargo test --lib` を 1 回回すごとに数百個ずつ増えていた。`FS_UPLOAD_TEMP_DIR` も同じ `/tmp` なので、埋まればアップロードが失敗する。

| 何を変えたか | どこ |
| --- | --- |
| `Database` は `open_temp` で作ったときだけ一時ディレクトリを覚え、drop で消す | `stores/db.rs` |
| テスト用の ApiState の config.db は、同じテスト DB のディレクトリに置く (DB と一緒に消える) | `api/test_support.rs` |
| dev の `/tmp` の `rag-db-*` と `rag-share-test-*` のうち 5 分より古いもの (20,357 個) を消した。走っている別のテストのものを消さないよう、新しいものは残した | 実機の作業 |

vite の ssr キャッシュらしいもの (143 個・280MB) も残っていたが、作り手を確かめていないので remaining.md 37 に書いた。

### 確認

- `cargo test --lib` を 1 回回したとき、`/tmp/rag-db-*` は 15,115 → 15,116 (1 つは drop されないまま終わるテストがある)。前は 1 回で数百増えていた。
- 消したあと dev の `/tmp` は 12GB → 365MB。

## PA-201 (medium): アップロードの取り込みがファイル本体の全量コピーを async のハンドラの上で同期に走らせる

通常のアップロード・分割アップロードの確定・WebDAV の新規 PUT・共有へのアップロードは、一時ファイルを書き終えた後に `state.metadata.import_file(...)` を spawn_blocking 無しで呼んでいた。オブジェクトストレージの import_file は本体を丸ごと `fs::copy` し、ミラーがあればもう一度コピーする。

| 何を変えたか | どこ |
| --- | --- |
| `upload::import_uploaded_file`: spawn_blocking の中で `import_temp_file` を呼ぶ。4 つの入口と AI チャットの write_file がこれを通る | `api/upload.rs`、`api/webdav.rs`、`api/shares.rs`、`ai_chat/operations.rs` |
| `import_temp_file` (MetadataStore・StorageBackend・振り分けの層): 呼び手が手放す一時ファイル用。既定は import_file と同じコピー。オブジェクトストレージは `durable::durable_move` で最初のプールへ移す (同じ FS なら rename して fsync、違えば EXDEV を見てコピー)。大きさは移した先の blob から取る。別の blob・添付・サンドボックスの出力など、残すべきものには使わない (batch-copy・WebDAV の COPY・添付の保存・run_code は import_file のまま) | `common/metadata.rs`、`storage/backend.rs`、`storage/routing_metadata_store.rs`、`storage/object_storage_backend.rs`、`storage/durable.rs` |
| WebDAV の COPY は、複製の再帰 (copy_inode_to_destination) ごと spawn_blocking に出す | `api/webdav.rs` |
| AI チャットの write_file は、`/tmp/ai-chat-write-<uuid>.txt` を取り込んだあと消していなかった。消すようにし、dev に残っていた 11 個も消した | `ai_chat/operations.rs` |

dev の `FS_UPLOAD_TEMP_DIR` の既定は `/tmp/rag-system-uploads` で、`/tmp` は tmpfs なので、rename は効かずにコピーに落ちる。置き場をプールと同じ FS に移すのは PA-103 (段 11) に書き足した。

### 確認

- `cargo test --lib` 675 件 (足したもの 2 件: アップロードの一時ファイルは移され、ふつうの import はコピーして元を残す / durable_move は同じ FS では rename、`/dev/shm` から (別の FS) はコピーして元を残す)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): 起動と既存の画面の読み込みは変わらない。アップロードは共有 dev に書くことになるので、実機では呼んでいない。

## PA-102 (medium)・PA-116 (low): 画像の高解像度化とネイティブバイナリの解決が async のスレッドをふさぐ (2026-09-30)

- PA-102: `run_job` は tokio のタスクの中で、入力のデコード (失敗すると `magick` を同期で起動)・RGBA / RGB への変換・PNG の保存と、出力の読み込み・アルファの Lanczos3 での拡大・2 回目の PNG の保存を、spawn_blocking 無しで行っていた。大きな画像では数秒ぶん、tokio のワーカーを 1 本ふさいだ。
- PA-116: ネイティブバイナリ (whisper-cli・llama-server・llama-embedding) の解決は、呼ばれるたびに `nvidia-smi -L` (dev で 34 ms)・`ldconfig -p` (1 回 4 ms)・`rocminfo` とバイナリの木の走査を同期で走らせていた。AI の状態の表示・チャット・索引がリクエストごとに呼んでいた。

| 何を変えたか | どこ |
| --- | --- |
| 入力の正規化を `prepare_upscale_input` (デコード、アルファを取り分け、モデルに渡す RGB の PNG を書く)、出力の仕上げを `finish_upscale_output` (読み込み、アルファを出力の大きさに合わせて戻し、保存) にし、どちらも spawn_blocking で走らせる。読めない入力 (利用者のファイル) と書けない出力 (こちらの失敗) は今までどおり分けて扱う。起動時のベンチマークも同じ 2 つを使う | `workers/image_upscale_worker.rs` |
| 解決の結果を (種類, CPU 限定か) ごとにプロセスの間キャッシュする。API の起動時に spawn_blocking で 3 種類とも解決しておく (`warm_resolution_cache`)。テストは環境変数を変えて解決し直すので、テスト用の `with_env` がキャッシュを消す | `common/native_binaries.rs`、`api/mod.rs` |

`magick` を時間制限つきのランナーで動かすのは段 11 のまま。

### 確認

- `cargo test --lib` 677 件 (足したもの 2 件: 透過のある画像を通すと、モデルに渡すのは RGB で、出力には元のアルファが大きさを合わせて戻る / 解決は 2 回目にキャッシュから返り、見つけたファイルを消した後も同じ答え)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): `GET /api/fs/ai/status` は 18 ms (起動直後) のあと 7 ms。高解像度化は共有 dev に書くことになるので、実機では走らせていない。

## PA-87 (medium): メディアメタデータの検索が OFFSET を伸ばしながら全件の並べ替えを繰り返す (2026-09-30)

`MediaMetadataStore::search` は q (名前・パス・場所・カメラの部分一致) とフォルダの範囲を SQL ではなく Rust で判定するので、目標の件数が集まるまで、並べ替えた全件の問い合わせを `LIMIT batch OFFSET raw_offset` で繰り返していた。あまり当たらない q では、表の大きさの 2 乗に近い読み取りになり、それを async のハンドラの上で同期に走らせていた。

| 何を変えたか | どこ |
| --- | --- |
| 並べ替えた問い合わせを 1 回だけ流し、行を読み進めて Rust の判定に通し、`offset + limit` 件たまったら止める (OFFSET の繰り返しはやめた。キーセットにしても 1 回ごとの並べ替えは残るので、1 回で読み切る形にした) | `stores/media_metadata.rs` |
| フォルダの範囲は、パスを inode に引き (`resolve_directory`)、再帰 CTE の部分木 (`scope`) に入る行だけを SQL で残す。引けないフォルダだけなら空 | 同上 |
| q は、ASCII の 1 語 (空白と `/` を含まない) のときだけ SQL で先に絞る: 名前がその語を含む項目とその下の全部 (`named`、ファイル名と祖先のフォルダ名を覆う)、または場所・住所・郵便番号・カメラ・レンズの列。`%` `_` `\` はそのまま比べる (`ESCAPE`)。空白や `/` を含む語、ASCII 以外 (SQLite の LIKE は ASCII しか大小を畳まない) は SQL で絞らず、今までどおり Rust だけで判定する。どの場合も最後は Rust の厳密な判定を通す | 同上 |
| `POST …/media/search` は検索と ACL の絞り込みを spawn_blocking で走らせる | `api/media_meta.rs` |

### 確認

- `cargo test --lib` 678 件 (足したもの 1 件: 当たらない 300 行の中で、フォルダ・その下のフォルダ・無いフォルダ・祖先の名前・大文字の場所・`100%`・`/` をまたぐ語・ページ送りが、どれも厳密な判定と同じ答え)。既存の検索のテストもそのまま通る。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): 検索は共有 dev の写真の一覧を読むことになるので、実機では呼んでいない。

## PA-202 (medium): ZIP のダウンロードが、作る前に配下の木全体を async の上で同期に辿り、上限も無い

ZIP 本体の書き出しは `stream_zip_response` で spawn_blocking に出してあったが、入れるファイルを集める `gather_files_recursive` は同期の再帰で、async のハンドラ (選択のダウンロード `download_batch`、公開共有の `get_public_share_download` と `post_public_share_download_selection`) から直接呼ばれていた。ノードごとに `get_inode` と `check_visible`、フォルダごとに `readdir` を出し、件数にも時間にも上限が無かった。

| 何を変えたか | どこ |
| --- | --- |
| 集める処理を `collect_zip_entries(state, roots, uid)` 1 つにし、3 つのハンドラは spawn_blocking で呼ぶ。根はフォルダでもファイルでもよく、ZIP の中のパスを渡せる (公開共有の相対パス) | `api/files.rs`、`api/shares.rs` (`collect_share_zip`) |
| フォルダの下は、配下のファイルの問い合わせ (`list_descendant_files`) 1 回と、その inode の 512 件ずつの一括の読み出しで集め、ファイルごとに `check_visible` する。問い合わせの無いバックエンドと、マウントの点だけのフォルダは今までどおり辿る (同じ上限の下で) | `api/files.rs` (`collect_directory`・`walk_directory`) |
| 上限は 50,000 ファイル・合計 64 GiB。超えたら ZIP を作らず 413 を返す。見えないファイルは数えないが、読む量は上限の 4 倍までで打ち切る | 同上 |

### 確認

- `cargo test --lib` 701 件 (足したもの 2 件: /photos の下の a.jpg と sub/b.jpg は入り、他人の secret.txt は入らず、パスは `photos/sub/b.jpg`、辿る経路でも同じ結果 / 件数か合計の大きさが上限を超えると 413、ちょうどなら通る)。clippy 0 件。
- 実機のダウンロードは、共有の dev に POST するか共有を作ることになるので、単体テストで見た。
