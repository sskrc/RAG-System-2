# フロントエンドの構造の残り: 巨大コンポーネント (28)

[frontend-structure-leftovers-2026-10-13.md](../done/frontend-structure-leftovers-2026-10-13.md) から、まだ済んでいない 28 を 2026-10-14 に分けた。そちらの 10・33 (140 桁超の行) は、インラインスタイルを CSS Modules へ移して原因が無くなったので閉じた。28 の本文は分けたときのまま (実測の日付も当時のまま) である。

---

## [~] 28. 巨大コンポーネントの残り (3-11)

**3,000 行超は 0 に戻った** (2026-10-05): `AIChat.tsx` は 2,875 行 (2026-09-14) → 4,092 行 (2026-10-05) と増えたが、
描画だけの部分 (ツールの記録・思考・todo・提示ファイル・添付・入力欄の添付) を `ToolTraceView.tsx`・`PresentedFiles.tsx`・
`MessageAttachments.tsx`・`ComposerAttachments.tsx` に出して 2,811 行にした。状態は親のまま
(状態の芯は監査の段 14 で `turnController.ts`・`useChatSessions.ts` に出ている)。

| ファイル | 行数 | useState | useRef |
| --- | --- | --- | --- |
| [`AIChat.tsx`](../../../../apps/frontend-web/src/components/AIChat/AIChat.tsx) | 2,811 | 22 | 20 |
| [`FileExplorer.tsx`](../../../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx) | 2,807 | 38 | 39 |
| [`PeopleWorkspace.tsx`](../../../../apps/frontend-web/src/components/Photos/PeopleWorkspace.tsx) | 2,560 | 25 | 3 |
| [`FullPreviewOverlay.tsx`](../../../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx) | 2,062 | 20 | 24 |
| [`PhotoExplorer.tsx`](../../../../apps/frontend-web/src/components/Photos/PhotoExplorer.tsx) | 1,988 | 33 | 13 |

(`AIChat.tsx` は 2026-10-05、ほかは 2026-09-29 の実測。`useState` / `useRef` は `grep -oE '\buseState[<(]'` で数えた実呼び出し数。
下の `PhotoExplorer.tsx` のクラスタ分けは 2026-09-13〜15 の数え方のまま。)

### `PhotoExplorer.tsx` に残るクラスタ (2026-09-13 に 44 useState / 14 useRef を全件分類)

ギャラリー拡大 (`utils/useGalleryZoom.ts`) と絞り込み (`PhotoFilterBar.tsx`) は切り出し済み。
残りを結合の少ない順に並べたもの:

| クラスタ | 状態 | 規模 | 他クラスタへの依存 |
| --- | --- | --- | --- |
| ライトボックス | `detail` / `previewAsset` / `previewItems` / `regeneratingPreviewIds` (+ 履歴 ref 3) | 約 370 行 | popstate 復元 effect が people / nav と深く絡む |
| 人物・顔 | `people` / `clusters` / `personAssets` / `activePersonId` / `activeClusterId` / `personNameDraft` / `personNameSaving` / `personMerge*` ほか (13) | 約 500 行 | nav / selection / lightbox / assets |
| 資産読み込み + ページング | `assets` / `assetTotalCount` / `loading` / `loadingMoreAssets` / `hasMoreAssets` (+ ref 5) | 約 140 行 | 絞り込みのペイロード生成と一体で、分けると往復が増える |
| SSE (`handlePhotoEvents`) | ref 2 | 約 175 行 | assets / people / lightbox / similar / filters / nav の**全部**。依存配列 15。切らない |
| 選択 | `photoSelectionMode` / `selectedPhotoIds` | — | ジェスチャ層は `usePhotoMultiSelect.ts` へ出してあり、残るのは store だけ |
| `error` | 1 本 | — | 書き込み 19 箇所の共通シンク。単独では切れない |

- **重複削除は切り出し済み** (2026-09-15、`utils/useDuplicateDelete.ts`)。1,949 行 / 34 useState →
  1,910 行 / 31。削除対象の決定と類似グループの刈り込みは純関数
  (`duplicateDeletionTargets` / `pruneDeletedFromGroups`) にしてテスト 7 件を付けてある。
- 次の 1 手は無い、というのが現状の判断。**人物・顔** (12 状態 / 約 500 行) は
  nav・ライトボックス・資産読み込みと相互に呼び合うので、「人物詳細を別ビューにする」
  再設計を伴わないと、切っても親子の往復が増えるだけになる。
  1,910 行 / 31 useState は「クラスタ分割で減らせる分は出し切った」水準と見ている
  (残る 31 の内訳: 人物・顔 12 / 資産とページング 5 / ライトボックス 4 / 選択 3 /
  絞り込みの親側 3 / タブとナビ 2 / `similarGroups` と `error` 2)。
- `FileExplorer.tsx` 側は塊を出し切ったので、次に切るなら
  プレビュー / アップロード / URL 履歴のいずれかを改めて分析してから。
