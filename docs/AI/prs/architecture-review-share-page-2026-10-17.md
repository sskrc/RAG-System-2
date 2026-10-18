# /share のページの index.html をセットアップが渡し、CSP の正本を 1 つのファイルにした (段 H4、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 H4 (AR-28)。

バックエンドは `/share` のページを、ビルドしたフロントの index.html に OGP の meta を差し込んで作る。index.html の場所は、カレントディレクトリからの相対パスを含む 5 つの候補を順に試していた。セットアップは、そのためにフロントのディレクトリに `dist` のシンボリックリンクを張っていた。

アプリの CSP の文字列は 3 か所にあった: async-setup.sh・vite.config.ts・shares.rs。Rust の試験と TS の試験が、それぞれ片側ずつを突き合わせていた。

## 変えたこと

- CSP の正本: `deploy/content-security-policies.env` を足した。アプリ・プレビューのフレーム・STEP の worker・SWF のフレーム・Netron の 5 つの方針を、`NAME="value"` で 1 行ずつ持つ。各方針の説明もここに移した。
  - async-setup.sh は、このファイルを `source` して Caddyfile に書く。
  - vite.config.ts は、アプリの方針をこのファイルから読んで、ビルドした index.html の meta に入れる。
  - バックエンドは `include_str!` で取り込み、`spa_content_security_policy()` が `/share` のページのヘッダに付ける。
  - TS の試験 (caddyFrontendPolicy・swfFrame・stepImportWorker・netronSinks) と Rust の試験は、このファイルを読む。
- index.html の場所: 設定の表に `FS_FRONTEND_SITE_DIR` (既定は `/var/lib/rag-system/frontend/current`、セットアップがビルドしたサイトを置く場所) を足した。バックエンドはそこの `index.html` を読む。5 つの候補と `dist` のリンクは消した。`docs/settings-reference.toml` を作り直した。

dev の `/share` は今までどおり Vite が答える。調査の AR-28 には、この経路の違いだけを残した。

## 確かめたこと

- 試験: Rust 1513 件 (MCP の stdio の試験 1 件が全体の実行で 1 回落ち、単独では通った。この変更とは関係のない揺れ)・clippy・フロント 1821 件・tsc。`check-settings-registry.sh` も通った。
- dev:
  - `FS_FRONTEND_SITE_DIR` を backend.env に足した。指す先は、ソースの index.html を置いた仮のサイト。
  - バックエンドのポートに `/share/<token>` を問うと、200 で `og:title` の入ったページが返った。`content-security-policy` のヘッダは正本の値だった。
