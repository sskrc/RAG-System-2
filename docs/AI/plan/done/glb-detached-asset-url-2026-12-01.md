# 会話のファイルの 3D などが開けないのを直す: 参照の解き方に自分の URL と「フォルダが無い」を渡す (2026-12-01)

調査は `glb-detached-asset-url-2026-12-01.md` (research)。

## 決め

- `createAssetResolver` に 2 つを足す: ファイル自身の URL (`ownUrl`) はそのまま通す。会話のファイル (`detached`) はフォルダを
  持たないので、中の相対参照は塞ぐ (無い uuid の道を作らない)。
- 呼び手が渡し忘れないよう、`useFileUrls()` に `assetResolver(baseFileUuid, remap?)` を足し、`contentUrl` と同じ判断で
  `ownUrl` と `detached` を埋める。8 つの呼び手 (3D・MMD・X3D・ECAD・xschem・プレイリスト・ノートブック・テキスト) を全部これに替える。

## 段

| # | すること | 状態 |
| --- | --- | --- |
| G1 | `createAssetResolver` の `ownUrl`・`detached`、`useFileUrls().assetResolver` | ✅ `siblings.test.ts` に会話のファイルの試験 |
| G2 | 8 つの呼び手を `assetResolver` に替える | ✅ tsc・eslint・画面の vitest (254 files) |
| G3 | 実物の Chromium と dev の画面で、dev の 4 つの .glb を会話のファイルの形で開く | ✅ 4 つとも 3D ビューアが描いた (直す前は 4 つとも `Invalid typed array length: 4`) |
| G4 | 利用者が dev の画面で、チャットの 3D 生成の .glb とエクスプローラの .glb を開く | user-actions の U22 へ移した |
