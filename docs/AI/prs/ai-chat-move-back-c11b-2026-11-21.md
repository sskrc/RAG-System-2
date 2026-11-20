# ai-chat を戻す 段 C11b: `/run` の覆い (網のある変換器)・stdio の MCP の家 (2026-11-21)

方針: [ai-chat-move-back-2026-11-20.md](../plan/open/ai-chat-move-back-2026-11-20.md) の段 C11b。
前の段: [ai-chat-move-back-c11-2026-11-20.md](ai-chat-move-back-c11-2026-11-20.md) で残った 2 つ。利用者の指示は「チャットの機能はそのまま」。

## 1. 網のある変換器も `/run` を覆う

C11 で rag-core の `MountPlan` は `/run` を空の tmpfs で覆うようになったが、網のある変換器 (yt-dlp。`Converter::with_network`) は覆っていなかった。
このコンテナの `/etc/resolv.conf` は `../run/systemd/resolve/stub-resolv.conf` への symlink で、覆うと名前解決が壊れるためである。
ai-chat の設計は網のある変換器も覆っていたので、チャットから見て弱くなっていた。

- 覆うのは GPU の変換器以外の全部にした。GPU の変換器は今のまま覆わない (ランタイムが `/run` に鍵やソケットを置くため)。
- 名前解決に要るものは、計画を作るときに `/etc/resolv.conf` の実の行き先から求める (`resolver_files`)。symlink を 1 つずつ辿り (8 段まで)、`/run` の下にある線と最後のファイルを拾う。決め打ちの名前は無い。`/etc` の中の普通のファイルや `/run` の外へ向かう線なら何も戻さない。
- 覆う前に `open_tree(OPEN_TREE_CLONE)` でそのファイルのマウントの写しを手に取り、覆ったあとの `/run` に同じ道を作って `move_mount` で置き、読み取り専用で付け直す。`/run` 全体は今までどおり最後に読み取り専用にする。
- **指示は「行き先のディレクトリを bind する」だったが、ファイル 1 つにした。** systemd-resolved のディレクトリ (`/run/systemd/resolve`) には全 uid が開ける varlink のソケット (`io.systemd.Resolve`) が入っていて、ディレクトリごと戻すと、覆いが塞ごうとしていた「名前の引きを resolver に頼んで外へ送る道」が網のある変換器には開く。スタブはループバックの 53 番で、網のある変換器はループバックへ出られるので、ファイルだけで引ける。ディレクトリにしたければ `resolver_files` の戻り値を親にするだけで足りる。
- `MountPlan::for_workspace(workspace, network)` の第 2 引数の意味を「覆うか」から「網があるか」に変えた。

試験 (`converter_sandbox.rs`・`converter.rs`):
- `the_resolver_file_is_found_from_where_resolv_conf_leads` (root 不要): 相対 symlink・`/run` の中を経由する線・普通のファイル・`/etc` 内の線・無い・輪、の各場合。
- `only_a_converter_with_the_network_gets_the_resolver_file_back` (計画を作れない環境は skipped)。
- `a_converter_with_the_network_sees_only_the_resolver_file_in_run` (root のときだけ。名前解決のファイルが読める・`/run` 直下にディレクトリ以外が無い・resolver のディレクトリにはそのファイルだけ・書けない)。root でなければ今の流儀で skipped。**この作業をした環境は root でなく、この試験は走っていない。**

## 2. stdio の MCP サーバーの家をインストーラが作る

ai-chat の設計では、stdio の MCP サーバーを専用の uid の束・家・取り合いの置き場・nft の規則で閉じ込めて動かしていた。
RAG-System のインストーラは作っていなかったので、stdio の MCP は動かないか、閉じ込めが欠けた状態だった。
ai-chat のインストーラ (`setup/container/50-users.sh`・`85-loopback-guard.sh`・`92-ai-chat.sh`) を読んで、RAG-System の `setup/` の流儀で作るようにした。

名前は `setup/constants.json` の 1 か所 (`RAG_SYSTEM_MCP_*`)。値は ai-chat の数をそのまま使う。

| 定数 | 値 |
| --- | --- |
| `RAG_SYSTEM_MCP_HOME` | `/var/lib/rag-system-mcp` |
| `RAG_SYSTEM_MCP_UID_CLAIMS` | `/run/rag-system/mcp-uids` (seccomp の写しと `mcp-dev.*` の組み立て場もこの親 `/run/rag-system`) |
| `RAG_SYSTEM_MCP_UID_FIRST` / `LAST` | 3110000 / 3111023 |
| `RAG_SYSTEM_MCP_EGRESS_PORT` | 18411 |

**名前に `rag-mcp`・`RAG_MCP` を使わなかった。** ai-harness の番人 `the_chat_goes_by_names_of_its_own` の `GONE` が、これらをチャットの古い名前として禁じている。番人は緩めず、名前の側を `rag-system-mcp` にした。

- `setup/constants.json` に 5 行。rag-core の `SetupConstants` に同じ 5 つ (`deny_unknown_fields` なので要る)。インストーラは `bundle-container.sh` が値を書き込む。
- `ai-chat-base` の `setup_constants.rs` の定数の値を新しい名前にし、**`constants.json` と突き合わせる試験**を足した (`the_constants_are_the_installers`。uid の束は `MCP_UID_BASE`・`MCP_UID_COUNT` と)。
- `setup/container/85-users-and-storage.sh`: `ensure_mcp_home` (root 所有の 0711)。`ensure_parser_users` から呼ぶので、インストールと dev の相の両方で作られる。取り合いの置き場は `/run/rag-system` (tmpfiles で既にある) の下に、バックエンドが作る。
- `setup/container/90-loopback-guard.sh`: 既存の表 `rag_loopback_guard` の output 鎖に、MCP の uid の束から `127.0.0.1` の 18411 への accept とそれ以外の drop を足した。読み込みのあとに 2 行の存在を確かめ、無ければセットアップを止める (ai-chat と同じ)。
- `setup/container/95-units.sh`: `rag-backend.service` に `HTTP_PROXY`・`HTTPS_PROXY` (どちらも `http://127.0.0.1:18411`)。HTTP・SSE の MCP のライブラリのクライアントはこの環境変数しか受け口がなく、`library_proxy_problem` が無ければつながない。バックエンドの自前のクライアントは `rag_core::http` で `no_proxy()` を付けているので影響しない (試験あり)。
- ハーネス (`mcp.rs`) が `/run/ai-chat` に決め打ちしていた、サーバー用の `/dev` の組み立て場を、`AI_CHAT_MCP_RUN_DIR` (seccomp の写しと同じ置き場の親。サーバーには見せない) で受けるようにした。`ai-harness` の番人「ハーネスはアプリの名前を言わない」が `rag-system` の語を通さないため、名前は `ai-chat-base` の側にだけある。試験の置き場の名前も `rag-system-mcp-test` にした。
- 試験: セットアップの試験 `the_loopback_guard_covers_what_it_guards` に、描いた `static.nft` の MCP の 2 行 (accept が drop より前) と、ユニットの `HTTP_PROXY` の確認を足した。

## 検証

- `cargo test -j2 -p rag-core converter` (32 件) と `setup_` (32 件)、`-p ai-chat-base` (41 件)、`-p ai-harness` (263 件。番人を含む)。`cargo check -p fs`。
- `bash -n` (setup の全 sh)。shellcheck はこの環境に無い。

## dev で確かめること

1. root で `a_converter_with_the_network_sees_only_the_resolver_file_in_run` を走らせる (rag-system-dev の中)。`open_tree`・`move_mount` が LXD のコンテナで通るか。
2. yt-dlp のツールで実際に動画の URL を引けること (名前が引ける・`/run` が空)。
3. セットアップを流して `/var/lib/rag-system-mcp` (0711)・`nft list table inet rag_loopback_guard` に MCP の 2 行・`systemctl show rag-backend -p Environment`。
4. stdio の MCP サーバー 1 つを設定して、ツールの一覧と呼び出し・`network = true` が 18411 を通ること・LAN へ出られないこと・落ちたあとの掃除。
5. バックエンドに `HTTP_PROXY` が付いたことで、ほかの外向きの接続 (Google Drive・オブジェクトストレージ・AI-Router) が変わらないこと。
