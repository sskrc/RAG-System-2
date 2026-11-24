# CI に vite build と pub の死蔵の検査を足した (AR-107、2026-10-30。途中)

方針 [architecture-review-leftovers-2026-10-30.md](../plan/done/architecture-review-leftovers-2026-10-30.md) の AR-107。調査は [architecture-review-remaining-2026-10-26.md](../research/done/architecture-review-remaining-2026-10-26.md) の同じ節。**vite build は済み。pub の死蔵は、指摘が 17 件残るので途中** (方針の行は ✅ にしていない)。

## 何を変えたか

- `.github/workflows/ci.yml` の frontend に、`scripts/assets-dist.py ensure web-assets.manifest.json` と `vite build` の 2 段を足した。冒頭のコメントも直した。
  - 方針の前提は「vite build は、取らない資産に依存する」だった。実際は、組み立て自体は `public/` を読まない (`copyPublicDir: false`)。取らない木でも組める。それでも ensure を前に置くのは、セットアップが配るのが `dist` と `public/` で、リリースの資産が取れなくなる・sha256 が合わなくなるのを CI で見つけるため。コメントにそう書いた。
  - WebVensim は別のリポジトリ (`sskrc/WebVensim`、非公開) のリリースなので、既定の `github.token` では読めない。`GH_TOKEN: ${{ secrets.WEB_ASSETS_TOKEN || github.token }}` にした。**`WEB_ASSETS_TOKEN` (その 2 つのリポジトリのリリースを読める鍵) は運用者が Actions の secret に置く必要がある。** Actions は今は動かないので、置いていない。
- backend に `scripts/dead-pub-scan.sh` の段を足した。`continue-on-error: true` (指摘が残るため。理由はコメントと下)。
- `scripts/dead-pub-scan.sh` を直した。2026-10-19 の workspace 分割から、クレートが `include_str!` で読む `../../deploy`・`../../setup/constants.json`・`../../scripts/setup/gpu_probe.py` が写しに無く、組めずに落ちていた (出る指摘が無かったのは「0 件」ではなく「組めない」だった)。写しをリポジトリの並び (`apps/backend-rs`・`deploy`・`setup`・`scripts/setup`) で作るようにした。

## 確かめ方 (手元で 1 回ずつ)

- `scripts/assets-dist.py ensure web-assets.manifest.json --into <木> --cache <dir>`: 4 つの束 (333MB) が取れて展開された。`verify` が OK。
- `vite build`: 木は `git archive HEAD` の clean なもの (node_modules は作業ツリーのものへのリンク)。資産を取る前 (1 分 33 秒) も取った後 (2 分 13 秒) も、`built` で通る。
- `scripts/dead-pub-scan.sh`: 直した後は組めて、17 件を出す (終了コード 1)。`shellcheck` は指摘なし。
- ci.yml は YAML として読める。

## 残ったこと

- 17 件の使われない pub (fs クレート)。[dead-pub-items-2026-10-30.md](../research/done/dead-pub-items-2026-10-30.md) に一覧を書いた。0 件にして、`continue-on-error` を外す。AR-116 (ファイルの中でしか使わない export) とは別の話 (向こうはフロント)。
- rag-core (`core/`) の `pub` は、このスクリプトが絞らない。core の死蔵は見ていない。
