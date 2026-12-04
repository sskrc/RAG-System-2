# GitHub Issue #19〜#30 の残り (2026-12-04)

`github-issues-19-30-2026-12-04.md` (plan・research、どちらも done) から分けた残り。Issue #22 の「遅い」のうち、
12-04 の直し (b7345a17: `?dir=` の復元で根の一覧を出さない・一覧の SSE に `X-Accel-Buffering: no`) で触れなかった 2 つ。

## 事実 (12-04)

- demo の画面は本番のビルド (Caddy の `file_server`・gzip/zstd) で出ている。Vite の開発サーバーではない。
- このホストから demo を開くと、`index.html` は 0.10 秒、入口の JS (`index-*.js`、264 KB) は 0.02 秒で届いた。
  報告の「Loading... が約 10 秒」は、この経路では再現しない。
  - 「Loading...」は `App.tsx` の Suspense の代わりの表示で、`PrivateAppShell` の塊を読む間に出る。
- 一覧の SSE (`api/files/listing.rs` `get_children_stream`) は、子のフォルダ全部の合計サイズ (再帰 CTE) を求め終えてから、最初の行を送る。
  根の一覧では木の全体を数える。覚えておくのは 5 秒だけ。

## 段

| # | 段 | 状態 |
| --- | --- | --- |
| R1 | 初回の読み込みを外の回線で測る: `PrivateAppShell` の塊の大きさと、ルーターの nginx を通したときの時間。10 秒の内訳 (JS・`/api/auth`・最初の一覧) を分ける | |
| R2 | 一覧の SSE は行を先に送り、フォルダの合計サイズは後から `sizes` の知らせで送る。`useDirectoryListing` がそれを行に合わせる | |
