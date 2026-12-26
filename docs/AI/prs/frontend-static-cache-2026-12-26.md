# 画面の静的ファイルに期限を付け、圧縮を作り置きした (2026-12-26)

Issue #45 の対応。

| 対象 | `Cache-Control` |
|---|---|
| `/assets/<名前>-<ハッシュ>.<拡張子>` | `public, max-age=31536000, immutable` |
| `/assets/workers/*` (名前にハッシュが無い) | `no-cache` |
| 無い `/assets/*` | 404・`no-store` (前は `index.html` を 200 で返していた) |
| それ以外 (`index.html` を返す全部のアドレス・`theme-init.js`・`/libs/*` など) | `no-cache` |

- `no-cache` は毎回確かめる指定で、変わっていなければ 304 (本文 0 バイト) で済む。`/libs/*` は版が替わっても同じ名前なので、これにした。
- `apps/frontend-web/precompress.mjs` が、ビルドの後に `.br` と `.gz` を作る (921 個、約 30 秒、約 46 MB 増える)。Caddy は `precompressed` で配る。
  ブラウザは平文の HTTP では brotli を受けないので、gzip も最高の圧縮で作る。`encode` は API の応答などのために残した。
- 古いチャンクの CSS を読めなかったときも「アプリが更新されました」と出す (`ErrorBoundary.tsx`)。

## 確かめたこと

- インストーラが書き出した Caddyfile を実物の Caddy で動かし、14 種類のアドレスの見出しを `curl` で読んだ (br・gzip・圧縮なし)。
  CSP はどの応答にも付いている。
- `caddyFrontendPolicy.test.ts` が、期限の付け方と、ハッシュの付かない名前が 1 年残らないことを見る。
- 開発用の環境は Vite が画面を配るので、この変更は本番の形の環境に入れたときに効く。
