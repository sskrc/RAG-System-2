# 木と関係の無い全体のデータを SystemStore に分けた (段 S8 の後半、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 S8 (AR-1)。
前半: `architecture-review-storage-2026-10-17.md` (木を 1 つの `TreeStore` にし、バックエンドとトレイトを消した)。

`TreeStore` は木 (inode・名前・パス・ACL・可視性・マウント) を持つ型である。ところが、木と関係の無いものも持っていた。

- 監査の行と、それを書くスレッド
- サーバー自身の設定 (`system_kv`)
- 共有リンク・公開ページ
- ファイルごとのインデックスの状態 (`rag_index_state`)

木を書き換える経路は FileOps 1 つに絞ったが、型のほうは木とそれ以外の両方を開いたままだった。

## 変えたこと

- `stores::system_store::SystemStore` を置いた。同じデータベースを使う。上の 4 種類のデータと、監査の行を 100 ms ずつまとめて書くスレッド・保存期間の掃除を、`TreeStore` から移した。
- 持つ所:
  - `ApiState::system`
  - `FileOps::system()`: 監査の行と、最後の名前が消えたファイルの公開ページの削除
  - RAG のインデックスの結末 (`RagIndexOutcomes`) と、照合のワーカー (`rag_reconcile_worker`)
  - ミラーの見回りの位置 (`rebuild_worker`)・サムネイルの照合の位置・プールの識別子 (`Storage::adopt_pool_identities`)
- 版を言わずに終わったインデックスの作業の状態は、SQL の中でファイルの今の版を読んで記録する (`record_rag_index_state_current`)。そのために木のストアを引くことが無くなった。
- 監査・共有・インデックスの状態の試験は、`system_store` の試験に移した。インデックスの状態の試験は、2 つのストアを同じデータベースで開く。

## 確かめたこと

- 全体の試験 (1509 件) と clippy。
- dev: 監査の一覧 (`GET /api/fs/logs`) に、マウントでの削除の行とインデックスのワーカーの行が出る。ファイルの共有を作り、一覧で見え、消せた。
