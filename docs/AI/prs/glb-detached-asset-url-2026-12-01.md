# 会話のファイルの 3D などが開けないのを直す (2026-12-01)

調査と方針は `glb-detached-asset-url-2026-12-01.md` (research・plan、どちらも done)。

## 変えたこと

- `Viewers/Common/siblings.ts`: `createAssetResolver` に `ownUrl` (ファイル自身の URL はそのまま通す) と `detached`
  (フォルダの無い会話のファイルの相対参照は塞ぐ) を足した。
- `Viewers/Common/ShareContext.ts`: `useFileUrls().assetResolver(baseFileUuid, remap?)`。`contentUrl` と同じ判断で 2 つを埋める。
- 3D (`ThreeDPreview`)・MMD・X3D・ECAD (`EcadPreview`)・xschem・プレイリスト・ノートブック (`IpynbPreview`)・テキスト (`TextEditor`) を
  `assetResolver` に替えた。`createAssetResolver` を直に呼ぶビューアは無くなった。

## 確かめたこと

- `siblings.test.ts` (会話のファイルの自分の URL は通り、中の参照は塞がる)・tsc・eslint・画面の vitest (254 files / 2,441)。
- 実物の Chromium と dev の画面 (Vite、作業ツリー) で、dev の 4 つの .glb を会話のファイルの形で開き、4 つとも 3D ビューアが
  描いた。直す前は 4 つとも `Failed to load: Invalid typed array length: 4`。エクスプローラのファイルとしては、前も後も描ける。

## 利用者に残したこと

user-actions の U22 (dev の画面で開いて確かめる)。
