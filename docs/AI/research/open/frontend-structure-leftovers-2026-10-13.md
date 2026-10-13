# フロントエンドの構造の残り (28・10・33)

巨大コンポーネントの残りと、140 桁超の行。10・33 は「長さそのものを目的に着手しない」判断で保留している (⏸)。

2026-10-13 に、常設の残課題表 remaining.md を廃止してこの文書に移した (本文は移しただけで、書き換えていない)。remaining.md の項目番号は、それまでのコードのコメントと過去の文書が指していた番号で、[docs/AI/README.md](../../README.md) の「remaining.md の廃止」に対応を書いた。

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

## [-] ⏸ 10. 140 桁超の行が 1,345 行 (インラインスタイル由来)

> ⏸ 2026-09-13: 本文どおり「長さそのものを目的に着手しない」。33 の行長と同時に処理する。
>
> 2026-10-13: 下の「インラインスタイルの全面 CSS 化はやらない」を外した。静的なインラインを CSS Modules へ移す [inline-style-to-css-modules-2026-10-13.md](../../plan/open/inline-style-to-css-modules-2026-10-13.md) が済めば、この項目と 33 は原因ごと無くなる。

`Dashboard.tsx` 103 行 / `VensimPreview.tsx` 91 行 / `UnifiedConfigForm.tsx` 89 行ほか
(2026-09-16 実測。`awk 'length>140'` を `src/**/*.ts(x)` に当てた総数 1,716)。
**2026-09-16 に 1,368 から増えた**のは寸法トークン化の代償で、
`'14px'` (6 文字) が `'var(--text-3)'` (15 文字) になったため
([frontend-style-plan-2026-09-15.md](../../plan/done/frontend-style-plan-2026-09-15.md) 段 6)。
つまりこれは独立した問題ではなく `style={{}}` **3,132 箇所**の見え方
(2026-09-19 実測。段 3 で画面幅の三項が消えて 1,390 → 1,345)。

**先に決着がついていること (蒸し返さない)**:

- **インラインスタイルの全面 CSS 化はやらないと決めてある** (2026-09-10 の第 2 巡、[フロントエンド設計の決着済みの判断](../done/frontend-design-decisions-2026-10-13.md)/ [[component-class-vocabulary]])。
  **2026-09-19 に範囲を 1 つ外した**: 画面幅で値が変わる宣言と `@media` の相手は CSS に置く
  (同じ文書の「決着済みの判断」)。それ以外の静的インラインは移さない。
  `padding` の上書き約 50 箇所は 3 段階が drift したのではなく最初から場当たりで、
  段階を決めて当てるとボタン約 50 個を目視でしか検証できない。
  ビューア 28 個のアイコンボタンはダーク固定の段階移行と同時にやるべき。
  2026-09-12 の監査が同じ提案を再掲したが、判断は理由ごと有効と再確認した
- **共有クラス語彙の趣旨 (形 = コンポーネントの同一性) に当てはまる塊だけ**を処理する方針
- `flex: 1` のような **1 プロパティの繰り返しはクラス化しない**。
  ユーティリティクラス層の新設になり、現行の設計判断と別物になる
- **Prettier / `max-len` の導入も採らない**。どちらも未導入で (確認済み)、今から入れると
  フロント全体が再フォーマットされ `git blame` が潰れる

- 方向: ダーク固定の解除 (33) は 2026-09-16 に完了。残りはそこで触った範囲を追って片付ける。
  長さそのものを目的に着手しない。
- 決着済みの判断の内側で何ができるかは
  [frontend-style-plan-2026-09-15.md](../../plan/done/frontend-style-plan-2026-09-15.md) に段分けしてある。

---

## [-] ⏸ 33. ビューアの長い行 (140 桁超 474 行)

> ⏸ 2026-09-16: ダーク固定の解除は完了 (下記)。残っているのは行の長さだけで、
> 上の 10 と同じ「長さそのものを目的に着手しない」判断が効くので保留する。
>
> 2026-10-13: 10 と同じく、[inline-style-to-css-modules-2026-10-13.md](../../plan/open/inline-style-to-css-modules-2026-10-13.md) で片付ける。

`style={{ ... }}` が 1 行に詰まっていることが原因で、474 行が 140 桁を超える。
共有クラス語彙への移行でインラインの宣言は大幅に減ったが、残った行は長い。

**2026-09-16 に「ビューア 89 ファイルのダーク固定」は完了した。**
`data-theme="dark"` はアプリ内に 1 箇所も無く、ビューアもプレビューのクロームも
ユーザーのテーマに従う。色の分類 (クローム / on-media / コンテンツ) と
共有語彙は `apps/frontend-web/src/viewers.css` の冒頭に書いてある。
`src/theme/__tests__/viewerColors.test.ts` が、描画データのファイル以外に
生の色リテラルが入らないこと・2 つの文脈を混ぜていないことを機械検査する。

同時にやる残件として挙げていたもののうち:
- `#1e1e2e` 直書き 31 箇所 → **0**
- レンジスライダーの `outline: 'none'` 3 箇所 → thumb にリングを付けて**解消**
- 正方形アイコンボタン → ビューア 11 ファイルが `.ui-icon-button` 系を使用。
  `:disabled` と `.is-active` もクラス側に入った
