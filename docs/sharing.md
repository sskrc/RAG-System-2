# 共有・公開・共同編集

ファイルを外部に共有・公開する機能と、複数人での同時編集機能を説明します。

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
- Office 文書は Collabora で**読み取り専用**表示されます

管理者は全共有の一覧・削除ができます。

## Web 公開 (Pages)

`html` `htm` のファイルとディレクトリを Web ページとして公開できます (`allow_publishing` 設定でゲート。公開できるのは書き込み権限のある対象だけ)。公開したページは `/pages/<slug>` から認証なしで配信されます。パスワード (入力画面を出す) と有効期限 (過ぎると 410) を付けられます。ディレクトリは `index.html` (`index.htm` / `index.xhtml`) があればそれを、無ければファイルの一覧を出し、中のファイルは種類に合った Content-Type で配信します。HTML はサンドボックス (スクリプトは動くが、アプリのオリジンの Cookie や API には触れられない) で配信します。

`.tsx` はプレビューではその場でコンパイルして動かせますが、公開では変換せずに `application/octet-stream` で配信されるので、Web ページにはならずダウンロードになります。

## WebDAV

`/dav` で WebDAV アクセスを提供します。認証は HTTP Basic で、Authentik の LDAP アウトポストへの bind により検証されます。OS のネットワークドライブとしてマウントして利用できます。

## SMB (ネットワーク共有)

`FS_SMB_ENABLED=true` にすると、コンテナ内の Samba が FUSE マウント (`FS_MOUNT_POINT`) を `\\<ホスト>\<FS_SMB_SHARE_NAME>` (既定: `rag`) として公開し、ホストの 445 番ポートが LXD proxy で転送されます。ユーザー名・パスワードは Web フロントと同一です。

**仕組み**: SMB2/3 の認証 (NTLMv2) はチャレンジレスポンス方式のため、smbd は Authentik にパスワード検証を委譲できず、NT ハッシュを自前 (tdbsam) に持つ必要があります。そこで backend が平文パスワードを検証できる唯一のタイミング — WebDAV Basic 認証の成功時、および設定ページの「SMB アクセスを有効化」ダイアログ — に `smbpasswd` で Samba へ同期します (実装: [apps/backend-rs/src/api/smb.rs](../apps/backend-rs/src/api/smb.rs))。uid/gid の解決は SSSD 経由なので、FUSE の権限モデルは WebDAV と同一に効きます。

**権限モデル**: FUSE コールバックが Web API と同一の ACL / 可視性ロジック (`check_acl` / `is_visible`) を接続ユーザーの uid で評価するため、SMB 上の権限・可視性は Web と一致します。カーネルの mode ビット判定 (`DefaultPermissions`) は使いません — 使うと ACL で許可した非所有者アクセスが 0644/0755 の固定 mode で拒否されてしまうためです。

管理者特権は 2 経路で解決され、どちらも Authentik のグループが情報源です:

1. Web ログイン時の OIDC ロールクレーム (セッション中は即時反映)
2. NSS (SSSD → Authentik LDAP) のグループ所属を `FS_OIDC_ADMIN_ROLES` と照合 ([common/admin_groups.rs](../apps/backend-rs/src/common/admin_groups.rs)、60 秒キャッシュ)

経路 2 により、Web ログインなしでも SMB / WebDAV セッションに管理者特権が付きます。Authentik でのグループ変更 (付与・剥奪) は最大 60 秒で反映されます。

利用手順と注意点:

- 初回は設定ページの「SMB アクセスを有効化」でログインパスワードを一度入力するか、WebDAV で一度認証すると使えるようになります
- **Authentik でパスワードを変更すると Samba 側が古くなり SMB ログインが失敗します**。Web UI / WebDAV で再認証すれば自動で再同期されます
- Authentik でユーザーを削除しても Samba の passdb エントリは残ります。完全に無効化するにはコンテナ内で `pdbedit -x -u <user>` を実行してください
- プロトコルは SMB3 以上・NTLMv2 のみに制限しています。それでも NT ハッシュはパスワード等価なので、445 番ポートは信頼できるネットワーク (LAN / Tailscale) にのみ公開してください
- Web UI や AI ワーカーとの同時アクセスに備え、oplock / SMB2 リースは無効化しています

## テキストの共同編集

テキストファイルは **Yjs (CRDT)** ベースのリアルタイム共同編集に対応しています (実装: [apps/backend-rs/src/api/editor_collab.rs](../apps/backend-rs/src/api/editor_collab.rs)、フロントは Monaco Editor)。

- 1 ファイル = 1 セッション (Y.Doc)。WebSocket で `doc_update` / `awareness_update` / `sync` メッセージを交換します
- カーソル位置などのプレゼンス情報 (awareness) を共有し、UI に接続中の人数を表示します
- 編集セッションには 120 秒の猶予期間があり、リロードしても未保存の状態が維持されます
- ファイルが外部から変更された場合 (別クライアントや FUSE 経由)、ディスク上の変更を CRDT 編集として自動マージします
- 保存は明示的な保存 API で行います

## Office 文書の編集 (Collabora / WOPI)

Office 文書 (docx / xlsx / pptx / ODF / PDF など) は **Collabora Online** で表示・編集します。テキストの共同編集とは別系統で、WOPI プロトコルにより backend がファイルの読み書きとトークン検証を担当します。

- Collabora はループバックのみで待ち受け、ブラウザからのアクセスは単一エントリポイント経由でプロキシされます
- WOPI トークンは `FS_WOPI_TOKEN_SECRET` で署名・検証されます
- 共有リンク経由では更新が無効化され、読み取り専用になります

構成の詳細は [architecture.md](architecture.md) の「Office (Collabora) 連携」を参照してください。
