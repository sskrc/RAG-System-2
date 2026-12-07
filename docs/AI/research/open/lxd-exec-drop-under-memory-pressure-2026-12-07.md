# 本番の形のビルドの途中で `lxc exec` が切れる (2026-12-07)

12-07 に demo と lan を最新にしたとき、インストーラのコンテナの段 (`--phase workers`) が 2〜4 分で
`Error: websocket: close 1006 (abnormal closure): unexpected EOF` で終わり、コンテナの中の並列のジョブ (Rust・画面・authentik) が
`Hangup` を受けて止まった。demo で 3 回、lan で 2 回。記録は prs `dev-demo-lan-update-2026-12-07.md`。

## 分かったこと

- 切れるのは、本番の形 (`./async-setup.sh rag-demo.toml` など) で画面の `vite build` (`NODE_OPTIONS=--max-old-space-size=6144`) が走っている間。
  dev (`--dev`、画面は Vite の dev サーバーでビルドしない) は同じ日に通った。
- ホストの `MemAvailable` を 2 秒ごとに記録した。切れた回は最小が約 1.1 GB まで下がっていた (lan の 1 回目 1.11 GB・2 回目 1.09 GB)。
  通った回は demo が 1.55 GB (lan を止めた)、lan の 3 回目 (demo を止め、Rust はビルド済み)。スワップ 1.9 GB は使い切ったまま。
- カーネルの OOM killer は動いていない (`kern.log`)。systemd-oomd の止めた記録も無い。
- LXD の側は `Failed getting exec control websocket reader, killing command`。1 回は同じ時刻に LXD 自身の DB の読み出しの誤り
  (`Failed to fetch from "projects" table … transaction has already been committed or rolled back`) が出ていた。
- 何もしない `lxc exec` (`-t` あり・なし) を 5 分つないでも切れない。端末の有無 (tmux の画面が `terminal does not support clear` で開けない) も関係しない
  (`script` で疑似端末を付けても切れた)。
- Claude Code は、メモリが足りないとアイドル中の裏のコマンドを止める (`CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP`)。最初の回はこれと重なった可能性があるが、
  systemd の一時ユニットに切り離した後も切れたので、主な原因ではない。
- ホストの大きな使い手: 4 つのコンテナ (各 1.7〜2.3 GiB)・`engine` 1.3 GB・`llama-server` 1.0 GB・Claude Code の複数のプロセス・別のセッションの headless Chrome。

## まだ分からないこと

- メモリが減ると、なぜ LXD の exec の接続が切れるのか (LXD のデーモンの止まり・dqlite の遅れのどれか)。LXD のデバッグのログは取っていない。
