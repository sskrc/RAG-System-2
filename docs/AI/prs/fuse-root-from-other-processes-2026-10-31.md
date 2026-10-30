# FUSE が uid 0 を通す範囲を、バックエンド自身に絞った (45a)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/open/security-leftovers-fixes-2026-10-30.md) の 45a。
調査: [security-leftovers-remaining-2026-10-31.md](../research/open/security-leftovers-remaining-2026-10-31.md) の 45。

## 欠陥

FUSE は uid 0 の要求を、持ち主と ACL の判定なしで通していた (`Policy::is_admin` が uid 0 を管理者にする)。
マウント越しの uid 0 は、バックエンドだけのつもりだった。実際には、root で動くどのプロセスも uid 0 で届く。
SE-29 は smb.conf で、smbd が root に戻ってやり直す経路を止めただけだった。
smbd に別の root のやり直しが増えれば、同じ穴が戻る。ホストの root も同じ扱いだった。

## 変えたこと

- `vfs/def.rs` の `Caller::of_request` が、要求元のプロセス (`req.pid()`) がバックエンド自身のときだけ uid 0 のままにする。
  それ以外の uid 0 は `FOREIGN_ROOT_UID` (4294967294、カーネルの「対応なし」の id) に置き換える。
  この id は、持ち主の行にも ACL にも出ず、管理者の出所 (セッションの付与・NSS のグループ・認証なしの運用者) のどれにも当たらない。
  ディレクトリの利用者の範囲にも入らないので、ACL の `*` も効かない。何も持たない利用者として、同じ判定を受ける。
- 例外は 1 つだけ。マウントのルートフォルダの `getattr` と、書き込みでない `access` は通す (`Caller::may_stat_mount_root`)。
  smbd は共有を接続するときに、root のままで接続先のパスを調べる。これを断ると、全部の接続が `NT_STATUS_BAD_NETWORK_NAME` で落ちる (dev で再現した)。
  中身の一覧・ルートの書き込みは通さない。ルートの属性は、どの利用者にも見えるものである。
- 監査の行に出る uid は、この要求では 4294967294 になる (0 ではない)。
- `docs/sharing.md` の SMB の節を、今の形に直した。smb.conf の 4 行は、念のため残す。

## 確かめたこと

- `cargo test -p fs --lib root_from_another_process_is_judged_as_a_user`: 自分の要求は uid 0 のまま。ほかの root は管理者でなく、持ち主が別の 0600 のファイルを見られず、読み書きも ACL の変更も link もできない。uid 0 以外は変わらない。ルートの例外が、ルートだけ・ほかの root だけに効く。
  この試験は `Caller::of_request` が無い直前のコードでは組み上がらない。
- `cargo test -p fs --lib vfs::` 35 件、`smb::` 9 件が通る。
- rag-system-dev に release を入れ直した (HEAD の clean-src + この差分。版は dirty と出る)。
  - コンテナの root の `ls /mnt/rag` は `No such file or directory` になった。
  - 一時的な Samba の利用者を作って `smbclient //127.0.0.1/rag` が通り、一覧が出た (例外を入れる前は `NT_STATUS_BAD_NETWORK_NAME`)。一時の利用者と smbclient は片づけた。

## 残したこと

- smbd が root に戻る別の経路が増えたとき、拒まれたことを実際の smbd で再現する確認はしていない (今の設定ではその経路が閉じている)。
- 要求元のプロセスが `req.pid()` で名前空間の外のとき (pid が 0 になる) は、バックエンドの要求でないものとして扱う。バックエンドを `PrivatePIDs` に入れる構成にするなら、自分の pid の見え方を見直す。
