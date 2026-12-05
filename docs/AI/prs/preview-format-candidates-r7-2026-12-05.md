# 新しいビューアを本番ビルドで 1 つずつ描く台本 (R7、2026-12-05)

`preview-format-candidates-remaining-2026-12-05.md` の R7。12-05 に足した約 70 のビューアは、どれも一度もマウントしていなかった。
本番の vite build を通し、ビューア 1 つに見本 1 つを開いて、エラーにならず何かが描かれるかを確かめる台本を作った。

## 台本

- `apps/frontend-web/e2e/viewer-smoke.mjs` と、行の表 `viewer-smoke.samples.json` (101 行。`{viewer, file, path, with?}`。`with` は隣に置く兄弟のファイル)。
- 見本はリポジトリに入れない (`~/preview-samples-2026-12-05/`。自作の見本は `r7-self/`)。
- 拾うもの: 選ばれたビューアの id (`RegistryViewerHost` に `data-viewer` を足した)・`pageerror`/`console.error` (`[ErrorBoundary:viewer:<id>]` を含む)・
  CSP 違反・失敗した要求と API 以外の 404・エラー表示・「未対応」・訳されていない i18n の鍵・何も描かれない・一色だけの canvas。
- 模擬が外への要求 (地図のタイル) を止めたものは問題に数えず、注記にする。
- PNG を `e2e/out/viewer-smoke/<id>.png` に、結果を `results.json` に書く。問題が 1 つでもあれば終了コード 1。`ONLY=` で絞る。
- 1 行 30 秒ほど (全部で 50 分ほど)。

## 結果

初回は 8 行に問題があり、直したあとは 101 行が全部通った。3D の行 (SwiftShader) も全部描けた。

## 直した不具合

1. **系統樹が空のまま** (`Viewers/Common/useElementWidth.ts`): `useElementSize`/`useElementWidth` が、マウントの時の `ref.current` を 1 度だけ見ていた。
   描く場所は解析のあとに出るので、測られず幅 0 のままだった。コミットごとに ref を見て、要素が替わったか現れたら見張り直す形にした
   (後から出る要素を測るほかのビューアも同じ穴にいた)。
2. **Live Photo (`.livp`) が出ない** (`imageExtra/useFileBytes.ts`): 毎回新しいオブジェクトを返していたので、それを鍵にした memo/effect が毎回走り、
   渡したばかりの blob の URL を取り消していた。`useMemo` で 1 回の読みに 1 つにした。`chartScore/useFileBytes.ts` も同じ形に揃えた。
3. **IGES が真っ黒な立方体** (`StepPreview.tsx`): occt-import-js は色を宣言しない IGES の形と面に `[0,0,0]` を返す。IGES に限り真っ黒は「宣言なし」と
   みなして、既定の灰色にする。本当に黒い IGES の部品も灰色に見える。

台本の判定の誤検知 (パレット・バイナリ JSON ほか 5 行) は、判定を直した (色見本を描いたと数える・文字の閾値・8 px の canvas)。
見本の誤り (Git LFS のポインタの `.wem`・シェルスクリプトだった `pw.in`) は見本を替えた。

## 後の束への教え

- 要素を見張るフックは、ref を 1 度だけ見ない。データのフックは安定したオブジェクトを返す。
- ビューアを疑う前に、見本が本物のファイルかを確かめる。
- 「通った」行も PNG を目で見る (初回は空の系統樹を通したことにした)。
- 台本は出来上がったビルドに対して流す (`build.sh` はビルド中に dist を空にする)。

## 確かめたこと

- `e2e/build.sh` で本番ビルドが通る (警告は前からあるものだけ)。
- tsc 0・変えたファイルに eslint 0・`src` の vitest は既知の cssModules の 3 件だけが落ちる (454 ファイル中 453、3937 件中 3934)。
