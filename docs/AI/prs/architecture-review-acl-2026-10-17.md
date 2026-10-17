# 権限と可視性の評価を 1 つにした (段 S11、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 S11 (AR-15)。

ACL の意味が 5 か所に書かれていた。`Inode::check_acl_as` (マウント)、API の Policy、写真のストアの SQL (読みと書き)、木のストアの SQL (フォルダの大きさ・可視性の索引)、検索の索引の payload と絞り込み (写真と RAG)。しかも食い違っていた。

- ACL の `*` を、マウントは利用者 (ディレクトリの uid の範囲) にだけ効かせ (SR-61)、API は身元のある全員に効かせた。
- 名前を外すのに、マウントはフォルダの Write と Execute を求め、API は Write だけを求めた。
- 写真の書き込みの SQL は、持ち主なら mode に関わらず書けるとし、Rust の判定は mode の書き込みの bit を見た。

## 変えたこと

- `common::acl` を置いた。判定は 2 つの量から作る。
  - **呼び手の名前** (`Subject::names`): uid と、利用者なら `*`。`*` は SR-8 のディレクトリの範囲のアカウントにだけ効き、サービスの利用者やローカルのアカウント、身元の無い呼び手 (SE-17) には効かない。
  - **直接読める人** (`readers`): 持ち主 (mode に関わらず、PA-130) と、ACL が Read を与えた principal。
  判定は `reads` (見える)・`writes` (書ける。持ち主は mode の書き込みの bit)・`grants` (マウントの open と探索。持ち主は mode の bit、フォルダの Read は探索も許す、PA-67)。
- SQL の形も同じ所から作る。`push_reads`・`push_writes` (一覧・写真の目録・フォルダの大きさ)、`readers_sql` (フォルダの可視性の集合)、呼び手の名前は `json_each` で渡す。検索の索引の `acl_principals` は `readers`、絞り込みは `Subject::names`。RAG の索引のワーカーも、inode の JSON から同じ `readers_of` を使う。写真の削除の通知の受け手 (`names_any`) も同じ。
- `Policy` (fsops) はこれの上にあり、管理者を先に通す。マウント (VFS) の `is_visible`・`check_acl`・`authorize_unlink`・`can_change_acl` は Policy を呼ぶだけになった。`Inode` の ACL の判定のメソッドは消した。
- 名前を外す規則は POSIX に揃えた。フォルダの Write と探索 (Execute) が要り、sticky のフォルダで持ち主でなければ `FsError::NotPermitted` (EPERM、Web は 403) を返す。
- 写真の書き込みの判定も `writes` に揃えた (持ち主でも mode が読み取り専用なら書けない)。
- 検索の絞り込みから、名前の無い古い点を通す枝 (`allow_missing_principals`) を消した。移行の名残で、古い点は索引し直せばよい。

## 判断したこと

- **`*` は利用者の範囲で決める。** API の呼び手は、ログインの時点でディレクトリのアカウントに限られている (SR-8)。範囲の外の呼び手は、root・管理者 (どちらも先に通る) か身元の無い呼び手だけである。なので API の挙動は実際には変わらず、規則が 1 つになる。
- **一致は表で確かめる。** `common::acl::tests::cases` (ファイルとフォルダ × mode 4 通り × ACL 7 通り) と、呼び手 4 種 (利用者 2 人・ローカルのアカウント・身元なし) のすべてについて、SQL の読み・書き・フォルダの可視性の集合・検索の絞り込みの形が Rust の答えと同じことを試験する (`the_sql_forms_of_the_acl_say_what_the_rust_says`・`the_search_filter_says_what_reads_says`)。
- **試験の uid を利用者の範囲に移した。** `*` に頼る試験の多くが uid 1000〜1003・2000・4242 を「利用者」として使っていた。実際の利用者と同じく 10000 以上にした。uid の範囲の環境変数を書き換える試験は、ほかの試験と干渉するので、純粋な関数 (`directory_uid_start_from`) の試験にした。

## 確かめたこと

- 全体の試験 (1504 件) と code_sandbox (19 件)、clippy。
- dev の FUSE で、根 (`*` に Read と Execute) を nobody (65534) とローカルのアカウント (500) は開けず、ディレクトリの利用者 (10001) は開け、`*` に全権のあるホストのフォルダの中も見えた。
