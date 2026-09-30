# ストレージバックエンド

このシステムのファイルは「ストレージ抽象化」の上に保存されます。バックエンドは 3 種類あり、複数のバックエンドを 1 つの仮想ファイルシステムツリーに同時にマウントできます。

| バックエンド | 種別文字列 | 用途 |
| --- | --- | --- |
| **ObjectStorage** | `object` | このシステムの標準バックエンド。全機能が使える |
| **FileSystem** | `fs` | ホスト上の既存ディレクトリをそのまま公開する |
| **GoogleDrive** | `gdrive` | Google Drive 上のディレクトリを公開する |

ObjectStorage 以外のバックエンドには機能制限があります (後述)。

## 仕組み

- 各バックエンドは `StorageBackend` トレイト ([apps/backend-rs/src/storage/backend.rs](../apps/backend-rs/src/storage/backend.rs)) を実装します。メタデータ操作 + データ操作 (open / truncate / import など) を提供します
- `RoutingMetadataStore` ([apps/backend-rs/src/storage/routing_metadata_store.rs](../apps/backend-rs/src/storage/routing_metadata_store.rs)) が複数のバックエンドを 1 つのツリーに合成します。各バックエンドは設定されたパスにマウントされ、inode 空間はバックエンドごとに 2^48 単位で分割されます
- ルート (`/`) にマウントできるバックエンドは 1 つだけです
- この仮想ツリーが FUSE (`fuser`) でマウントされ、API・WebDAV・AI ツールすべてが同じ抽象化を通してファイルにアクセスします

バックエンドは設定 (`BackendConfig`) で次のように定義します: `name` (マウントパス)、`backend_type` (`object` / `fs` / `gdrive`)、DB 接続、ストレージプール、Google Drive の認証情報など。

## ObjectStorage (標準)

ファイル本体を UUID 名のオブジェクトとして**ストレージプール**に保存し、メタデータは SQLite で管理します。

- **ストレージプール** — 複数のディスクをプールとして登録し、グループ化して**ミラーリング**できます。書き込み先は空き容量に基づいて自動選択されます
- **ミラー再構築** — プールグループ間のミラーを再構築するワーカーを内蔵
- **派生データ** — サムネイル (`thumbnails/`)、写真プレビュー (`photo-previews/`)、顔サムネイル (`photo-face-thumbnails/`) をプールごとに保存
- **起動時ベンチマーク** — 各プールのシーケンシャル読み書き・ランダム IOPS・レイテンシを起動時に計測し、性能順にプールを並べ替えます (FUSE マウント自体もベンチマークされます)

## FileSystem

ホスト上の既存ディレクトリを、フロントエンドを通してそのまま公開します。

- データベースを持たず、inode 番号はパスのハッシュ (48 bit) から合成されます。UUID も inode から合成された仮のものです
- WebDAV のプロパティは実ファイルの拡張属性 (xattr) に保存されます
- 既存のファイル構成を変えずに、この UI・共有・プレビュー機能だけを被せたい場合に便利です

## GoogleDrive

Google Drive 上のディレクトリを公開します。Drive API v3 + OAuth リフレッシュトークンで接続し、共有ドライブにも対応します。ダウンロードはローカルキャッシュディレクトリを経由します。

- 通常のファイルとディレクトリのみ対応します
- Google ドキュメント / スプレッドシートなどの Workspace ネイティブ形式は、エクスポートしない限りダウンロードできません
- 見えるのは `google_root_folder_id` のフォルダとその配下だけです。認証情報で読める Drive の別の場所 (別名 `root` のマイドライブ全体を含む) を、ファイル ID で開くことはできません
- Drive には uid が無いので、全部のファイルとフォルダが同じ所有者と ACL を持ちます。既定では所有者が uid 1000 / gid 1000、ACL は全員 (`*`) に読み・書き・削除・実行です。変えるときはバックエンドの定義に次を書きます。ACL の鍵は uid か `*` で、それ以外があるとそのバックエンドは起動せず空のままになります

  ```json
  {
    "name": "/drive",
    "backend_type": "gdrive",
    "google_owner_uid": 1001,
    "google_owner_gid": 1001,
    "google_acl": { "*": ["Read", "Execute"] }
  }
  ```

  この例では、所有者の uid 1001 だけが書けて、ほかの人は読むだけです (所有者の権限は mode の 755 / 644 から、ほかの人の権限は ACL から来ます)。

## ObjectStorage 以外の機能制限

FileSystem / GoogleDrive バックエンドでは、ObjectStorage のオブジェクト保存レイアウトに依存する機能が使えません。

| 機能 | ObjectStorage | FileSystem / GoogleDrive |
| --- | --- | --- |
| ストレージプール / ミラーリング | ✅ | ❌ |
| サムネイル生成 | ✅ | ❌ (物理ストレージのファイルはスキップ) |
| 写真プレビュー / 顔サムネイル | ✅ | ❌ |
| ディレクトリの再帰サイズ計算 | ✅ | ❌ |
| シンボリックリンク・特殊ファイル | ✅ | GoogleDrive は ❌ |

このほかにも、オブジェクト UUID を前提とする一部の API 操作が制限される場合があります。
