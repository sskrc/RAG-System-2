# FUSE の名前の操作を FileOps に通した (段 S12a、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 S12a (AR-10・AR-14)。

マウント (FUSE と、その上の SMB) の名前の操作は、VFS が自分で木を書いていた。権限の確かめ方、新しい子の持ち主と ACL、イベント、監査の行を、ほかの入口と別に揃えていた。

- FUSE の mkdir は、親が ACL を受け継がせないフォルダでも、新しいフォルダに受け継ぎの印を付けた (AR-14)。
- 監査の行は操作の前に書き、名前だけで ino が無く、失敗しても status 0 だった。
- ホストのフォルダの名前に届かないので、マウントからの mkdir・削除・名前の変更は EROFS で断っていた。

## 変えたこと

- `fsops::names` を置いた。POSIX の形の名前の操作で、1 回に 1 つの名前を扱う。
  - `make_node`: 空のファイル・FIFO・ソケット・シンボリックリンク
  - `link`: ハードリンク
  - `unlink_name`: unlink と rmdir
  - `rename_name`: rename。置き換えと `RENAME_NOREPLACE` を扱う
  mkdir は既にある `FileOps::mkdir` を使う。VFS の mknod・create・mkdir・symlink・link・unlink・rmdir・rename は、名前を文字列にして FileOps を呼び、`FsError` を errno にするだけになった。呼び手は `Actor::Local { uid, gid }`・`Source::Mount`。
- 新しい子の持ち主・グループ・mode・ACL は `NewChild::derive` が決める。照合で見つけたフォルダの「常に受け継ぐ」も外した。
- 中身の出どころは Sources が決める。ホストのフォルダの mkdir・ファイルの作成・名前の変更・削除はホストで行い、名前の操作の EROFS (`names_writable_in`) を消した。名前だけの項目 (シンボリックリンク・FIFO・ソケット) はネイティブのストアにだけ作る。ホストのフォルダと Drive では EROFS を返す (シンボリックリンクはマウントの外を指しうる、SR-18)。ハードリンクもネイティブのストアだけで、ほかのマウントでは EPERM、マウントをまたぐと EXDEV。
- 監査の行は FileOps が書く。成功したときに、全体のパスと ino を入れる。マウントの行は FS_AUDIT_LEVEL に従う (`FileOps::mount_audit`、設定画面からその場で切り替わる)。FUSE の受け口で操作の前に書いていた行は消した。
- 名前の操作の権限は Policy の 1 つ。ハードリンクの「持ち主か、読み書きできる人」(SR-59) を `Policy::authorize_link` に移した。名前を足すのはフォルダの Write (Web の落とし箱と同じ)、外すのは Write と探索 (段 S11)。
- 確かめてから変えるまでの間に名前が動いたときは、何もせずに断る (SE-19・SE-21)。この規則と、その試験のための差し込み口 (`after_authorized`) を FileOps に移した。断ったときの errno は ENOENT (`FsError::Changed`)。
- API の rename (`FileOps::rename`) も、同じ `move_one` を通る。

## 段の途中で見つけて直したこと

- 1 つのフォルダに同じ inode の名前が 2 つあると (ハードリンク)、一覧に最初の名前しか出なかった (`TreeStore::get_children_metadata` が 2 つ目を捨てていた)。`rm -r` がそのフォルダを空にできなかった。

## 確かめたこと

- 試験: 新しい名前の規則 (SD-51) と新しい子の ACL (AR-14)、unlink・rmdir・rename の POSIX の答え (EISDIR・ENOTDIR・ENOTEMPTY・EEXIST)、置き換えで消えたファイルの通知、ハードリンクの権限、マウントの監査の行 (段階・パス・ino)、ホストのフォルダでの名前の操作、同じフォルダのハードリンクの一覧。VFS の競合の試験 (確かめた後で名前が入れ替わる・名前が増える・フォルダに項目が増える) も通る。
- dev の FUSE: ホストのフォルダで mkdir・ファイルの作成・mv・rm・rmdir がホストに反映された。シンボリックリンクと FIFO は EROFS、ハードリンクは EPERM。ネイティブの領域では mkdir・touch・シンボリックリンク・ハードリンク・mv ができ、同じフォルダのハードリンクを含むフォルダを `rm -r` で消せた (直す前はハードリンクの 2 つ目が見えず、`rm -r` が ENOTEMPTY で止まった)。
