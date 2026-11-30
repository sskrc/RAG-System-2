# demo のインストールで、画面と Rust のビルドが同じ枠の中でメモリ不足になる (2026-11-30)

事実だけを書く。直し方は決めていない。

- 本番の形のインストーラ (`./async-setup.sh rag-demo.toml`) は、コンテナの中で画面のビルド (`pnpm build`、vite) と Rust のリリースビルド
  (`cargo build --release`、`fs` は `-C linker-plugin-lto`) を並べて走らせる (`setup/container/99-main.sh` の並べる段)。
- demo のコンテナには、ホストを守るためにインストールの間だけメモリの枠 (`limits.memory`) を付けている (`chat-memory-schedule-time` の
  記憶、11-23〜)。
- 落ちた回:
  - 11-23・11-24: 8 GiB の枠で、画面 (11-24 は Rust も) がメモリ不足。
  - 11-25: 11 GiB の枠で両方通った (ホストの空きが 15.6 GB あった)。
  - 11-30 21:28: 10 GiB の枠で、画面が `Killed` (137)。Rust は通った。
  - 11-30 23:24: 10 GiB の枠で、Rust の `rustc` (`fs` の lib) が `SIGKILL`。画面は通った。
- 片方が先にビルド済みになると、次の回はもう片方だけが走り、10 GiB で通る (11-30 23:29、Rust だけで 2 分 37 秒)。
- 枠を付けないと、ホストのほかのもの (11-23 は code-tunnel) がメモリ不足で落ちたことがある。ホストのメモリは 31 GB で、swap 2 GB は
  いつも使い切っている。`/tmp` は tmpfs で、Claude のセッションの作業場所が数 GB を占めることがある。
- dev の形のインストーラ (`--dev`) は画面をビルドしない (Vite の dev サーバー) ので、この件は起きない。
