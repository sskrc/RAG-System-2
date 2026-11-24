# C13b: gVisor の版の固定・画面のビルドの失敗で止まる・stdio の MCP の実機 (2026-11-21)

C13 ([ai-chat-move-back-c13-2026-11-21.md](ai-chat-move-back-c13-2026-11-21.md)) で残った 3 つ。方針は [ai-chat-move-back-2026-11-20.md](../plan/done/ai-chat-move-back-2026-11-20.md) の C13b、元の事実は [gvisor-20261116-in-lxd-2026-11-21.md](../research/done/gvisor-20261116-in-lxd-2026-11-21.md)。

## 1. gVisor を 20261109 に固定

- `setup/constants.json` に `RAG_GVISOR_RELEASE` (`20261109`)。`common::setup_constants` が読み、インストーラに同名の変数で入る。
- `install_gvisor` (`setup/container/10-packages.sh`): apt のリポジトリは同じ (鍵の指紋の検査も同じ) で、`Suites:` を `release` でなく日付つきの suite `20261109` にし、`runsc=20261109.0` を `--allow-downgrades` で入れる。パッケージの版と suite の両方が合っているときだけ「入っている」とみなす。別の版 (20261116 や手で写したもの) は置き換わり、手で付けた `apt-mark hold` は外れる。`gvisor-bin/` (sidecar) も同じパッケージなので版がそろう。`--ignore-cgroups` は使っていない (メモリの上限は効く)。
- 版を上げるときは、入れ子の LXD で `run_code` が動くと確かめてから `RAG_GVISOR_RELEASE` を替える。
- dev: インストーラを流し直し、runsc 20261109.0・hold 無し・`--memory 128m` つきの `docker run --runtime=runsc` が `42`。demo も同じ (20261116 から 20261109.0 へ置き換わった)。

## 2. 画面のビルドの失敗

`build_frontend_site` (`setup/container/60-builds.sh`) の `pnpm build` と `pnpm install` に `|| die`、ビルド後に `dist/index.html` の検査を足した。どちらも、bundle の入れ替え・ビルドの印 (`frontend-build.sha256`)・公開 (`publish_frontend_site`) より前なので、失敗すると止まり、前のサイトが残り、印は古いまま (次の流しで作り直す)。`pnpm` を失敗させる偽物で、止まること・前の bundle が残ること・index.html の無い成功も止まることを確かめた。試験 `a_failed_frontend_build_stops_the_setup_and_gvisor_is_pinned` (rag-core)。

なぜ C13 では「完了」と言ったかは再現できていない (ジョブは `set -e` で動くはずだった)。明示の `|| die` と index.html の検査で、どの文脈でも止まるようにした。

## 3. stdio の MCP の実機 (dev)

echo と fetch の 2 つのツールを持つ数十行の Python のサーバーを `ai_chat_mcp_servers` に `network: true` で入れ、チャット (SSE) から確かめた。

| | 結果 |
| --- | --- |
| 一覧 | `tool_search` が `mcp__echo__echo` を読み込む |
| 呼び出し | `hello uid=3110000 pid=1 proxy=http://127.0.0.1:18411` (MCP の uid の池・自分の PID 名前空間・代理の指定) |
| 公開 Web | `https://example.com` は `OK 200` (18411 の代理を通る) |
| LAN | `192.168.5.3:28090`・`10.172.186.1:8443` は代理が 403。代理を通さず uid 3110000 で直接つなぐと LAN は timeout・名前解決も失敗 (nft の規則) |
| 掃除 | backend を `systemctl kill -s KILL` したあと古いサーバーのプロセスは残らなかった。設定を空に戻し backend を再起動すると 0 |

設定は空に戻し、置いたファイルは消した。

## demo

インストーラを流し直した (rc=0)。runsc 20261109.0・hold 無し・`docker run --runtime=runsc --memory 128m` が `42`・トップ 200・`index.html` あり。チャットでは `run_code` が `tool_search` で読み込まれるところまで確かめた (呼び出しは書き込みの確認待ちで止まるので、実行そのものは docker 直と dev のチャットで確かめた分)。
