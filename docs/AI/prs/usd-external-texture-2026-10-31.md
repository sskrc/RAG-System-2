# USD の外部のテクスチャを、組み立てる側が取りに行かないようにした (47b)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/done/security-leftovers-fixes-2026-10-30.md) の 47b。元の調査: [security-leftovers-remaining-2026-10-31.md](../research/done/security-leftovers-remaining-2026-10-31.md) の 47。

## 欠陥

`usdImport.ts` の `composeUsd` は、`USDComposer` に three 全体で共有の `DefaultLoadingManager` を渡していた。`USDComposer._loadTexture` は、USDZ の中に無いテクスチャの名前を、マネージャの `resolveURL` に通し、返った URL をそのまま `Image` に渡す。ほかのビューアやライブラリがグローバルのマネージャに URL の変換を置くと、USD のファイルの中の名前がその変換を通って外へ出る。今そうなっている所は無いが、結びつきがグローバルの状態に隠れている。

## 直し

`composeUsd` は `USDComposer` にマネージャを渡さない (`null`)。中に無いテクスチャは、どこにも解決されず省かれる。パッケージの中のテクスチャは、これまでどおり Blob の URL で読む。three を上げるときの見直し (USDComposer の内部・`usdParse.ts`・FBX の名前の検査) は、`composeUsd` のコメントに残した。

## 確かめ方

- 新しい `__tests__/usdComposeExternal.test.ts`: `DefaultLoadingManager` に URL の変換を置き、外部のテクスチャを名指す USDA を組む。変換が呼ばれず、`Image` も作られないこと。直す前の版では変換が呼ばれて落ち、直して通る。
- `vitest run --configLoader runner .../__tests__/usd` が 3 ファイル 13 件通る。tsc・eslint は 0 件。

## 残ったこと

- three を上げたときの見直しは、版を上げる段の話として残る。
