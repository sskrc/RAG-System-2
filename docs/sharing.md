# 共有・公開・共同編集

アカウントを持たない人にファイルを見せる方法は 2 つあります。共有リンクはこのアプリの画面ごと見せ、Web 公開は HTML を Web ページとして配ります。
アカウントを持つ人は、WebDAV・SMB でファイルを OS から直接開けます。テキストと Office 文書は、複数の人が同時に編集できます。

## 共有リンク

ファイルまたはディレクトリごとに共有リンクを発行できます (`allow_sharing` 設定で全体を無効化可能)。トークンはランダムな UUID で、URL を知っている人だけがアクセスできます。

作成時のオプション:

| オプション | 内容 |
| --- | --- |
| パスワード | 閲覧前にパスワード入力を要求 |
| 有効期限 | 指定秒数で自動失効 |
| 書き込み許可 | ディレクトリ共有のみ。アップロード・フォルダ作成・削除・リネームを許可 |
| フォトモード | ディレクトリ共有のみ。共有フォトギャラリーとして表示 (写真ルートを自動作成) |

共有ページ (`/share/...`) は認証なしでアクセスでき、通常の UI とほぼ同じ機能が使えます:

- ファイル一覧 (リスト / グリッド)、[フルプレビュー](frontend-preview.md) (文字起こしパネル含む)
- サムネイル・低解像度プレビュー・メタデータ (基本 / EXIF / OCR)・AI 要約・AI 文字起こし
- 単体ダウンロードと選択ファイルの ZIP 一括ダウンロード
- アーカイブの中身閲覧・取り出し
- フォトモードでは写真 API の大部分が読み取り専用で使えます
- Office 文書は Collabora で読み取り専用で表示されます

管理者は全共有の一覧・削除ができます。

## Web 公開 (Pages)

`html` `htm` のファイルとディレクトリを Web ページとして公開できます。公開できるのは書き込み権限のある対象だけで、`allow_publishing` 設定を切ると機能ごと止まります。
公開したページは `/pages/<slug>` から認証なしで配信されます。パスワード (入力画面を出す) と有効期限 (過ぎると 410) を付けられます。

ディレクトリを公開すると、`index.html` (`index.htm` / `index.xhtml`) があればそれを、無ければファイルの一覧を出し、中のファイルは種類に合った Content-Type で配信します。
HTML はサンドボックスの中で配信します。スクリプトは動きますが、アプリのオリジンの Cookie や API は使えません。

`.tsx` はプレビューではその場でコンパイルして動かせますが、公開では変換せずに `application/octet-stream` で配信されるので、Web ページにはならずダウンロードになります。

## WebDAV

`/dav` から WebDAV で読み書きできます。認証は HTTP Basic で、Authentik の LDAP アウトポストへの bind で検証します。OS のネットワークドライブとしてマウントできます。

## SMB (ネットワーク共有)

`FS_SMB_ENABLED=true` にすると、コンテナ内の Samba が FUSE マウント (`FS_MOUNT_POINT`) を `\\<ホスト>\<FS_SMB_SHARE_NAME>` (既定: `rag`) として公開し、ホストの 445 番ポートが LXD proxy で転送されます。ユーザー名・パスワードは Web フロントと同一です。

### パスワードを Samba に同期する理由

WebDAV と同じように、Samba にも Authentik でパスワードを確かめさせられれば、パスワードを Samba に写す必要はありません。
ところが SMB2/3 の認証 (NTLMv2) はチャレンジレスポンス方式で、パスワードそのものは送られてきません。検証には NT ハッシュが要るので、smbd は Authentik に検証を任せられず、ハッシュを自分 (tdbsam) で持つ必要があります。

backend が平文のパスワードを受け取るのは、WebDAV の Basic 認証が成功したときと、設定ページの「SMB アクセスを有効化」ダイアログだけです。この 2 つのときに `smbpasswd` で Samba へ同期します (実装: [apps/backend-rs/src/api/smb.rs](../apps/backend-rs/src/api/smb.rs))。

### 権限と管理者

SMB でつないだ利用者の uid/gid は SSSD で解決し、FUSE のコールバックが Web API と同じ ACL / 可視性の判定 (`check_acl` / `is_visible`) をその uid で行います。SMB の上で見えるファイルと権限は、Web と一致します。
カーネルの mode ビットによる判定 (`DefaultPermissions`) は使いません。使うと、ACL で許可した所有者以外のアクセスが、0644/0755 の固定の mode で拒否されてしまうためです。

管理者かどうかは 2 つの方法で判定し、どちらも Authentik のグループを見ます。

1. Web ログイン時の OIDC ロールクレーム (セッション中は即時反映)
2. NSS (SSSD → Authentik LDAP) のグループ所属を `FS_OIDC_ADMIN_ROLES` と照合 ([common/admin_groups.rs](../apps/backend-rs/src/common/admin_groups.rs)、60 秒キャッシュ)

2 つめの方法があるので、Web にログインしていなくても SMB / WebDAV の接続に管理者特権が付きます。Authentik でのグループの変更 (付与・剥奪) は最大 60 秒で反映されます。

### 使い方と注意

- 初回は設定ページの「SMB アクセスを有効化」でログインパスワードを一度入力するか、WebDAV で一度認証すると使えるようになります
- **Authentik でパスワードを変更すると Samba 側が古くなり SMB ログインが失敗します**。Web UI / WebDAV で再認証すれば自動で再同期されます
- Authentik でユーザーを削除しても Samba の passdb エントリは残ります。完全に無効化するにはコンテナ内で `pdbedit -x -u <user>` を実行してください
- プロトコルは SMB3 以上・NTLMv2 のみに制限しています。それでも NT ハッシュはパスワード等価なので、445 番ポートは信頼できるネットワーク (LAN / Tailscale) にのみ公開してください
- 445 は LXD proxy が送信元を渡さずに中継するので、smbd には全部の接続が 127.0.0.1 から来たように見えます。送信元のアドレスで絞ることはコンテナの中ではできません。公開するアドレス (`PUBLIC_BIND_ADDRESS`) を信頼できる網のものにしてください
- パスワードを 10 回続けて間違えたアカウントは、SMB では 30 分ロックされます (30 分間違えなければ回数は戻ります。security-review-2026-10-07.md SC-75)。ロックの間は正しいパスワードでも SMB に入れません。Web と WebDAV には影響しません。すぐ解くには、コンテナ内で `pdbedit -z -u <user>` で回数を戻し、`pdbedit -r -c "[]" -u <user>` で印を外します
- oplock / SMB2 リースは無効にしています。Web UI や AI のワーカーが同じファイルを書き換えたとき、SMB のクライアントが手元のキャッシュではなく新しい内容をすぐ読めるようにするためです

## テキストの共同編集

テキストファイルは Yjs (CRDT) ベースのリアルタイム共同編集に対応しています (実装: [apps/backend-rs/src/api/editor_collab.rs](../apps/backend-rs/src/api/editor_collab.rs)、フロントは Monaco Editor)。

- 1 ファイル = 1 セッション (Y.Doc)。WebSocket で `doc_update` / `awareness_update` / `sync` メッセージを交換します
- カーソル位置などのプレゼンス情報 (awareness) を共有し、UI に接続中の人数を表示します
- 編集セッションには 120 秒の猶予期間があり、リロードしても未保存の状態が維持されます
- ファイルが外部から変更された場合 (別クライアントや FUSE 経由)、ディスク上の変更を CRDT 編集として自動マージします
- 保存は明示的な保存 API で行います

## Office 文書の編集 (Collabora / WOPI)

Office 文書 (docx / xlsx / pptx / ODF / PDF など) は Collabora Online で表示・編集します。テキストの共同編集とは別系統で、WOPI プロトコルにより backend がファイルの読み書きとトークン検証を担当します。

- Collabora はループバックのみで待ち受け、ブラウザからのアクセスは単一エントリポイント経由でプロキシされます
- WOPI トークンは `FS_WOPI_TOKEN_SECRET` で署名・検証されます
- 共有リンク経由では更新が無効化され、読み取り専用になります

構成の詳細は [architecture.md](architecture.md) の「Office (Collabora) 連携」を参照してください。
