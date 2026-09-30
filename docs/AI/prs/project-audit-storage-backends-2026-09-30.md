# 監査 段 12: ストレージのバックエンド (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 12。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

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
