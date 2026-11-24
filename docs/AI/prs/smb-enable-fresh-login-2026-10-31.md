# SMB の有効化に、その場で確かめたサインインを求める (46a)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/done/security-leftovers-fixes-2026-10-30.md) の 46a。調査: [security-leftovers-remaining-2026-10-31.md](../research/done/security-leftovers-remaining-2026-10-31.md) の 46「強制ログアウトと SMB」。

## 欠陥

- SMB の有効化の画面 (`api/smb.rs` の `enable`) は、パスワードの確認に WebDAV と同じ `WebdavLogins::login` を使っていた。これはキャッシュ (既定 60 秒) の答えも通す。IdP でパスワードを変えただけで強制ログアウトをしないとき、古いパスワードがキャッシュで通り、そのまま Samba の passdb に書かれた。WebDAV の経路は `login_verified` が「ディレクトリが今確かめた」ものだけを写していたが、この画面にはその検査が無かった。
- 強制ログアウトの `Passdb::forget_user` は、スレッドを起こして戻るだけで、呼び手が終わりを待てなかった。管理者の応答は、SMB のパスワードが消える前に返っていた。
- `Passdb::remove` は、`pdbedit -x -u` が 0 以外で終わると、行が残ったかどうかを見ずにエラーを返していた。

## 直したこと

- `WebdavLogins::login_fresh` を足した。キャッシュを読まず、ディレクトリに毎回聞く。試行の数え方は今までと同じ。先行する同じ資格のログインが、キャッシュの答えで返っているかもしれないので、その答えを共有しない。確かめている最中に強制ログアウトが追い越したときは `Unavailable`。`enable` はこれを使う。使い道が無くなった `login` は消した。
- `forget_user` は `SmbForget` を返す。`finished().await` で passdb のツールの終わりまで待て、消えた行数が分かる。`end_sessions_of` は `EndedSessions { ended, smb }` を返し、管理者の強制ログアウトの応答と、辞めた利用者の掃除は、SMB の行が消えてから返る (応答に `smb_removed`)。
- `remove` は、`pdbedit` が失敗したら passdb の一覧を引き直し、その名前の行が無ければ成功とする。どちらの結果でも行が残らない形になる。

## 確かめたこと

- 試験 `a_fresh_login_is_never_answered_from_the_cache` (webdav_login.rs): キャッシュが温まっていても、新しい確認はディレクトリに聞いて断られる。強制ログアウトが追い越すと通らない。`enabling_needs_a_fresh_check_and_a_logout_can_be_waited_for` (smb.rs): `enable` が `login_fresh` だけを使う番人と、`SmbForget` が仕事の終わりを待つこと。直す前のコードでは、前者は `login_fresh_with` が無くコンパイルできず、後者の番人は落ちる。`cargo test -p fs --lib api::smb`・`api::webdav_login` が通る (本物の pdbedit を使う既存の試験も含む)。
- `pdbedit -x -u` の終了コード: 一時の passdb で、NSS に無い名前を消すと、dev のコンテナの Samba 4.23.6 とホストの 4.19.5 のどちらも「does not exist in the passdb」で 255。passdb にだけ残った名前 (uid 列が `4294967295`) を消すと、4.23.6 は「Failed to find a Unix account」と出して終了コード 0、行は消える。ホストの 4.19.5 は、root でないと passdb に行を作れず確かめられなかった。本番の 4.19.5 での終了コードは未確認のまま、`remove` が行の有無で決めるので、どちらでも結果は変わらない。

## 残ったこと

- パスワードを IdP で変えただけで、強制ログアウトも SMB の有効化もしないときの WebDAV のキャッシュ (最長 60 秒) は、変えない。WebDAV のサインインそのものの有効期限で、SMB には写されない (`mirror_verified_login`)。
- `cargo clippy -p fs --all-targets -- -D warnings` は `services/subtitle_translate.rs` の古い指摘 (触っていない) で止まる。
