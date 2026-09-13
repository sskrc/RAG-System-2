# フロントエンド 未対応項目

`frontend.md` / `frontend-progress.md` / `frontend-followup.md` / `frontend-remaining.md` /
`frontend-style-audit.md` の 5 doc を 1 本に統合（2026-09-10）。
**完了項目は削除した**。残しているのは (1) まだ直っていないもの、
(2) 意図的に見送った判断とその理由（再監査で蒸し返さないため）、
(3) 型・テストまでは通っているが実機で見ていないもの。

1 件直すごとに ✅ を付ける（先書きしない）。

## 現在の到達点（実測 2026-09-13。09-10 の値は括弧内）

| 指標 | 値 |
|---|---|
| `pnpm lint` | 0 error / **272 warning**（09-10: 336。内訳は F 節） |
| `pnpm test` | 23 files / **368 tests** 全パス（09-10: 22 / 339） |
| 外部 CDN 実行時依存 | **0**（自己ホスト化 or 設定化 + 明示エラー） |
| `/api/` リテラル・`axios` 直 import・生 `fetch` | **すべて 0**（ESLint で禁止） |
| 一覧の仮想化 | grid / list 両方（200 件未満は素通し） |
| 未定義トークン参照 / 未定義 `className` / 潰れたホバー | **すべて 0**（テストで固定） |
| `onMouseEnter`（styling 目的） | **0**（残る 4 件は実 state） |
| `style={{` | **3,586**（09-10: 3,649）← 下記 A |
| `className=` | 735 |
| 3,000 行超のコンポーネント | 1（FileExplorer 3,017。FullPreviewOverlay は 2,037 に縮小済み） |

### 退行を止めている機構（消さないこと）

新しい指摘を入れるときは、まずこの表のどれかで機械的に捕まえられないかを見る。

| 機構 | 守っている不変条件 |
|---|---|
| `theme/__tests__/tokens.test.ts` | 全 `var(--x)` に書き手がいる / 両テーマが同じ集合を宣言 / 宣言した色は必ず参照される / 二重宣言なし / z 層に同値なし・宣言順が昇順 |
| `theme/__tests__/contrast.test.ts` | 文字と背景のトークン組み合わせのコントラスト（両テーマ、半透明は下地に合成して計算） |
| `theme/__tests__/styleConventions.test.ts` | インラインがクラスの `:hover` を潰していない / `className` に定義がある / **パーサ健全性**（JSX を TS のパーサで読む。正規表現版は「該当 0 件」と偽報告した） |
| `locales/__tests__/translationKeys.test.ts` | 静的キーの en/ja 存在と両 catalog の一致 |
| `Viewers/__tests__/registry.test.ts` | 拡張子索引が旧来の線形走査と全既知拡張子で一致（宣言漏れの検出） |
| `utils/__tests__/fileExtensions.test.ts` | 拡張子表の重複・大文字混じり・ビューア間の競合一覧（インラインスナップショット） |
| `preview-runtime/__tests__/reactEntry.test.ts` | 自己ホスト React エントリの re-export 列挙漏れ |
| `eslint.config.js` | `/api/` リテラル禁止 / `axios` 直 import 禁止 / 生 `fetch` 禁止（`src/lib/api/**` のみ除外） |

**実ブラウザ検証の注意**: `CSS.forcePseudoState` は `getComputedStyle` に反映されない
（`el.matches(':hover')` は true になるのに計算値は静止時のまま）ため、**死んでいるホバーも
生きているように見える**。`Input.dispatchMouseEvent` で実際にポインタを動かして測る。
併せて: プローブは 1 つずつ表示（`.modal-backdrop` が画面を覆いマウスを奪う）、
隠す → `scrollIntoView` → 測るの順、実行ごとにランダムポート + 使い捨てプロファイル
（前回の Chrome に繋がると古い CSS を測る）、テーマ切替後は 500ms 待つ（transition 中の値が返る）。
手順は [[video-player-gestures-and-cdp-harness]] と同じ。

---

## 🟠 A. `style={{}}` 3,649 箇所と寸法の語彙

元の #6（スタイリング二重化）と、スタイル監査の「寸法の語彙」、
`code-structure-audit.md` E-5（2026-09-12 に対応・削除、残りは
[remaining.md](remaining.md) の項目 10）が同じ根を指している。

- `--space-*` は 6 個定義されて **7 回**しか使われず、その 7 回は全部 E 節のユーティリティクラス
  （`.gap-2` `.p-6` など）の中。TSX からの直接参照は 0（`--space-xl` / `--space-2xl` は 0 回）
- `--radius-*` / `--font-size-*` は**トークン自体が存在しない**（borderRadius 22 種 / fontSize 23 種）
- インライン 3,649 対 `className` 720

- [ ] A-1. 未着手。**トークンだけ先に足すのは採らない** — 使われないトークンが増えるだけで、
      それはまさに `--space-xl` / `--space-2xl` が 0 回使用で放置されている今の状態そのもの。
      語彙の追加は移行とセットでなければ意味がない。
      「インラインでは表現できない」機能的な理由がある部分（ホバー・フォーカス・
      モーダル外枠）は既に片付いており、残りはレイアウト値で、
      CSS へ移す利得が小さいわりに全画面の再検証が要る
- [x] ✅ A-2. 前提だった E-1（`NestedModalShell` 化）は 2026-09-12 に実施済み。
      **対象は 7 ファイルではなく 6 ファイル**だった（`MediaInfoSheet` は
      `modal-sheet` という別 shape）。実測の変化はインライン 3,649 → 3,594 の
      **55 箇所**にとどまり、「シェル化で自然に減る分」は小さいことが分かった。
      その後ビューアのステータスパネルを `.viewer-status` に集約して 3,585。
      つまり**残りは自然には減らない**ので、A-1 の判断（全面移行は採らない）が
      そのまま残りの結論になる。経緯は [remaining.md](remaining.md) の項目 10。

## 🟠 B. z-index の第 2 の帯（2026-09-13 に修正・原因は別物だった）

オーバーレイ帯（9000〜12401）は 11 トークン（`--z-*`）に整理済み。その下に
トークン化されていない `position: fixed` の帯が残っていた。

**09-10 の記述**: ドロワーの背面 900 / 本体 1000 に対し `MobileActionToolbar` /
`PhotoSelectionToolbar` / `ExplorerToolbar` / `PlacesView` / `MapAreaPicker` /
`StorageTreemap` も 1000 で同値 → 「モバイルでサイドバーを開くと暗くなった背面の上に
ツールバーが明るく残る」。

**コードと突き合わせた結果（09-13）** — 番号の同値は事実だが、見え方の説明は半分違っていた:

- `#root` は `position: fixed` なので**アプリ全体が 1 つのスタッキングコンテキスト**。
  `createPortal(…, document.body)` で出るもの（ビューア / モーダル / `FileContextMenu`）は
  その外側にいるので、`#root` 内の番号がいくら大きくても常にポータル側が上。
  つまり「ドロワー 1000 とビューア 1000 の前後」は番号ではなく構造で決まっており、
  詳細シート 2000 がビューア 1000 を覆う心配も元から無かった
- `.animate-fade` が `animation: fadeIn 0.5s ease forwards` で、`to` が
  `transform: translateY(0)`。**`forwards` のせいでアニメ後も transform が `none` にならず**、
  このクラスを持つ `FileExplorer` のルートは containing block かつスタッキングコンテキストに
  なっていた（headless Chrome の合成ページで実測: fill 有りは `matrix(1,0,0,1,0,0)` で
  fixed 子がルート箱に固定、fill 無しは `none` で viewport に固定）。結果:
  - `MobileActionToolbar` の `position: fixed; bottom: 24px` は**エクスプローラの箱の下端から**
    24px（画面下端からは 40px）、z も箱の中に閉じ込められ、ドロワーの背面 900 より**下**に
    描かれていた。09-10 の「ツールバーが明るく残る」はエクスプローラでは起きていない
  - 同じ理由で `FileDetailsSidebar` のモバイルシート（`inset: 0`）は `main` の padding 分だけ
    小さく、タッチのドラッグゴーストは指から箱の offset 分ずれ、`AclEditor` /
    `ConflictModal` の背面は**サイドバーを暗くしていなかった**
  - 一方 `PhotoExplorer` のルートに `animate-fade` は無いので `PhotoSelectionToolbar`（1000）は
    `#root` 直下の文脈にいて、写真ビューで選択中にハンバーガーを押すと**背面 900 もドロワー
    1000（DOM 順で負ける）も突き抜けて明るく残る**。09-10 の症状はこちらでだけ本物
- `PlacesView` のピルは `.glass`（backdrop-filter）の section の中、`MapAreaPicker` はモーダルの
  中で、いずれも局所値。leaflet のコントロール（1000）も同じ section に閉じている

- [x] ✅ B-1. 2026-09-13 修正。決めた順序は「浮動ツールバー < ドロワー背面 < ドロワー < ビューア」
      （スクリムはツールバーも暗くする。ビューアはポータルなので構造上必ず上）。
      - `index.css` の `--z-viewer` の手前に `--z-floating-toolbar: 800` /
        `--z-drawer-backdrop: 900` / `--z-drawer: 950` を追加（`tokens.test.ts` の
        「昇順・同値なし」は通る。ドロワーだけ 1000 → 950 に動いたが、ビューアとの前後は
        ポータルで決まっているので見え方は変わらない）
      - `Sidebar.tsx` の背面 / 本体、`MobileActionToolbar.tsx`、`PhotoSelectionToolbar.tsx`
        をトークン参照に置換
      - `.animate-fade` の `forwards` を外した（`to` は自然状態と同値なので見た目は同じ）。
        これで `FileExplorer` 内の fixed 要素が viewport 基準・`#root` 文脈に戻り、
        シート / ゴースト / ACL・競合ダイアログの背面も本来の位置と大きさになる
      - `StorageTreemap` の矩形コンテナに `isolation: 'isolate'`（深さ z と 1000 のツールチップを
        箱の中に閉じる。`animate-fade` の副作用で偶然閉じていたものを明示にした）
      - **実機（モバイル幅）では未確認** — V-4 に残す。確認手順は合成ページと同じで、
        `document.elementFromPoint` でツールバー中心の最前面要素を読む
- [x] ✅ B-2. `FileContextMenu`(1400) はポータルで `#root` の外、`FileDetailsSidebar` の
      モバイルシート(2000) は `#root` の中。番号の大小に関係なくメニューが常に上で、
      かつ同時に見えることは無い（シートを開く操作はメニュー / ツールバー経由で、その時点で
      メニューは閉じる）。**トークン化は不要**と判断し据え置き

なお `zIndex` の残り（0〜130 の局所的な値、`ExplorerToolbar` のドロップダウン 1000、
`Sidebar` のユーザーメニュー 1100、ドラッグゴースト 1200、モバイルシート 2000）は移行しない。
これらは**同じ stacking context の中での前後関係**で、グローバルな層ではない。
`ExplorerToolbar` のメニューは `pointerdown` の外側判定で閉じるので、ハンバーガーを押した
時点でドロワーと同時には見えない。ESLint で数値 `zIndex` を一律禁止すると
この正当な用法まで巻き込む。

## 🟠 C. ビューア 89 ファイルのダーク固定（段階移行の途中）

ビューア内の色リテラル（約 1,370 箇所）はもともと全部ダーク前提。`data-theme` を
`:root` 限定にせず**任意の深さでマッチ**させてあるので、`FullPreviewOverlay.tsx:1511` と
`:1711`（分割後の行番号。09-10 時点は 2938 / 3138）のコンテナに `data-theme="dark"` を付けるだけで、その部分木のトークンが
すべてダーク側に再解決される。これにより light テーマでも破綻せず、
1 つずつトークン化しても**どちらのテーマでも正しい**。
写真/動画/3D/コードのキャンバスがダークなのは Google Photos や VS Code と同じ慣習。

- [ ] C-1. 移行手順: ビューアを 1 つトークン化 → そのビューアが
      `data-theme="dark"` の外に出せるか確認、を繰り返す。全ビューアが移行し終わった時点で
      `FullPreviewOverlay` の 2 箇所の属性を外す
- [ ] C-2. **ビューア移行と同時にやるべき残件**（今切り離すともう一度触ることになる）:
      - 正方形アイコンボタン残 28 箇所（寸法 18〜56px の 9 種・角丸 4/6/8/50%/999px の 5 種）。
        テーマ移行済みのクローム部分だけ `.ui-icon-button--framed` / `--round` に寄せてある
      - レンジスライダー 3 箇所の `outline: 'none'`（`::-webkit-slider-thumb` まで書く必要がある。
        09-13 再測でも 3: `MMDPreview.tsx:527` / `VerticalResetSlider.tsx:27` / `MidiDAWPlayer.tsx:1827`）

**固定色のまま残すもの**（ユーザーコンテンツの上に乗るため、テーマに追従させてはいけない）:
`Dashboard/StorageTreemap.tsx`（彩度の高い矩形の上のラベル）/ `Sidebar/SidebarPreview.tsx`
（メディアサムネの上の再生アイコン）/ `Photos/PhotoMap.tsx`・`MapAreaPicker.tsx`
（地図タイルを filter で暗くした自己完結スキン）/ `FileExplorer/utils/ocrRegions.ts`
（スキャン画像の上の OCR 領域配色）/ `.file-grid-media-badge` / `.file-list-swipe-delete`。
`--text-on-accent` と `--*-solid` は**両テーマで白文字が乗る前提**の値にしてある
（既存ユーザー＝ダーク固定で使ってきた全員の見た目を変えずに light を足すため）。

## 🟡 D. ボタンの寸法（`padding` 上書き 50 箇所）

`ui-primary-action` / `ui-secondary-action` の利用 104 箇所（要素として数えると 95）のうち
66〜68 箇所がインライン上書き。軸の内訳は `padding` 50〜52 / `fontSize` 19〜20 /
`borderRadius` 17〜18 / `flex` 15〜17 / `width` 13〜15 / `minWidth` 8〜11
（幅は 09-10 の grep 集計と 09-13 の JSX 要素単位の再集計の差。結論は変わらない）。

- [ ] D-1. **`padding` の一括吸収は採らない**。上書き 50 箇所の値を数えたら
      `'10px'` 7 / `'8px 10px'` 6 / `'6px 4px'` 6 / `'14px'` 4 … と **23〜25 種に散っていて、
      3 段階が drift したのではなく最初から場当たり**だった。sm/md/lg を決めて当てるのは
      約 50 個のボタンの寸法を目視でしか検証できない変更で、A-1 と同じ判断に当たる。
      背景が状態を表す呼び出し側には `.ui-secondary-action` の `--action-bg` の継ぎ目が既にある
- [ ] D-2. ホバー反応が無い `<button>` は **244 / 415**（着手前 263）。
      残りはダーク固定ビューア内が大半なので C-1 に従う

## 🟡 E. 自作ミニユーティリティ層（`index.css` 222-320 の 23 クラス）

Tailwind 風の自作クラス。使用 0 だった 6 クラス（`gap-1` `p-2` `px-4` `py-2` `m-0` `mb-4`）は
削除済み。残る 23 クラスも `className` 内での実使用を数え直すと**合計 95 回**しかない
（最多が `flex` 16 / `p-6` 13 / `text-muted` 12、10 クラスは 1〜3 回）。
同じ役目を `style={{}}` 3,649 箇所が担っている。

- [ ] E-1. 層ごと消すか残すかは **A-1 の判断に従う**（先に消すと、移行先が無いまま
      インラインが増える）

## 🟡 F. ESLint warning 272 件（0 error。09-10: 336）

実測の内訳（`eslint . -f json` で集計）:

| 09-10 | 09-13 | ルール |
|---|---|---|
| 261 | **260** | `@typescript-eslint/no-explicit-any` |
| 29（実測 31） | **0** | `react-hooks/exhaustive-deps` |
| 25 | **0** | `react-hooks/set-state-in-effect` |
| 12 | 12 | `react-refresh/only-export-components` |
| 8 | **0** | Unused eslint-disable directive（ルール ID なし） |
| 1 | **0** | `react-hooks/unsupported-syntax` |

- [x] ✅ F-1. **`set-state-in-effect` 25 件 → 0**（2026-09-13、21 ファイル）。
      統合前の doc の「既に 0 件」は誤りだった（`grep` で数えた形跡）。
      直し方は 3 通りに収まった:
      - **レンダー中の state 補正**（React 公式の「前回の props を state に持って比較」）が
        大半。`SidebarPreview` / `ScoreView` / `DjvuPreview` / `NetronPreview` / `XschemPreview` /
        `PreviewSourceMenu` / `FaceThumbnailAvatar` / `PhotoDatePicker` / `photoShared` /
        `MediaInfoSheet` / `XpmPreview` / `AudioAnalysisPlayer` / `ZoomablePreviewImage` /
        `PrivateAppShell`（photos タブ無効時の退避。URL の `replaceState` だけ依存配列なしの
        effect に残す — 理由は F-3 の検証欄）。
        「effect で消す前の 1 フレームに前ファイルの値が見える」問題も同時に消えている
      - **派生値化**: `ConversionModal` の mediaType / error は `useMemo` に、
        `UnityStructureView` の parsedData は `useMemo` に。`CollaborativeMonacoEditor` の
        status / isReady は `CollabSession` が持つ値なので `useSyncExternalStore` で読む
      - **理由付き抑止 5 箇所**（`-- 理由` を同じ行に書く。理由が消えたら F-2 と同じく
        Unused として lint が教える）: `MoveToModal`（open 時に loading を同 commit で立てる）/
        `XpmPreview`（commit 後の clientWidth が要る自動ズーム）/ `CadPreview`（three.js の
        canvas を append した後にスピナーを落とす）/ `ZoomablePreviewImage`（`new Image()` の
        preload を ref に持つ設計）/ `useRowWindow`（スクロール要素消失時の同 commit 計測）。
        `setTimeout` / microtask で包んで黙らせたものは **0**
- [x] ✅ F-2. **Unused eslint-disable 8 件** — 2026-09-12 に 8 行すべて削除
      （`collabSession.ts:116,462` / `siblings.ts:88` / `DocumentPreview.tsx:65` /
      `DrawioPreview.tsx:103` / `ScratchPreview.tsx:122` / `LatexPreview.tsx:3` /
      `UserContext.tsx:231`）。lint で Unused directive 0 件を確認。
      `@ts-ignore` → `@ts-expect-error` で潰したのと**同じ形の負債**（理由が消えても
      黙って残る）だった。併せて `react-hooks/unsupported-syntax` 1 件
      （`XcfPreview.tsx` がコンポーネント内で `class PatchedTextDecoder` を宣言し、
      React Compiler がコンポーネント全体をスキップしていた）を、TextDecoder の
      差し替えをモジュールスコープの `withShiftJisFallback()` に出して解消
- [x] ✅ F-3. `react-hooks/exhaustive-deps` **31 件 → 0**（2026-09-13、19 ファイル）。
      1 ファイル 1 エージェントで個別判断し、**重い一回限りのセットアップ（three.js /
      Ammo / AudioContext / EventSource / WebSocket / Collabora iframe）が新たに再実行される
      変更は 0**（依存に足した関数は全部 `useCallback([])` か state setter か `t`）:
      - 素直に足せたもの: `FileDetailsSidebar`（`singleFile.id` を変数に出す）/
        `FileExplorer`（`closeAiIndexModal` は `useCallback([])`）/ `UtaformatixModal`
        （`availableFormats` を `useMemo`）/ `GerberViewer` `StepPreview`（`resolveUrl` を
        `useCallback`）/ `DrawioPreview`（`onDirtyStateChange` は Registry の `setIsDirty`、
        `t`）/ `VocaloidPreview`（自己再帰の `setTimeout` を while ループにして `useCallback`
        化）/ `MMDPreview`（`getMixer` は `useCallback([])`）
      - **`useEffectEvent`（React 19.2）で「最新値は読むが再実行はしない」を表現**したもの:
        `MidiDAWPlayer`（毎レンダー作り直される `draw` / `togglePlay` を rAF・keydown から呼ぶ）/
        `AudioAnalysisPlayer`（音声グラフ生成時の初期 volume）/ `CadPreview` `ThreeDPreview`
        `MMDPreview`（URL 組み立てや physics フラグ。親の `parentUuid` が遅れて解決しても
        シーンを作り直さない）/ `DocumentPreview`（dirty 通知。コールバックの identity で
        Collabora を再ロードしない）/ `LogViewer` `Settings` `SetupWizard` `SharedView`
        （mount 一回の初期化から最新の `fetchLogs` / `t` / `initialize` を呼ぶ）/
        `ConversionContext` `ImageUpscaleContext`（1 秒ポーリングの interval を active な
        job id 集合にだけキーする。`ref.current` を cleanup で読む警告も同時に解消）
      - 「機械的に依存を足すと再実行ループになる」ものはこの `useEffectEvent` の形に
        逃がしたので、抑止コメントは exhaustive-deps では **0**
      - 検証: 全 37 ファイルで tsc / 該当ファイルの lint、全体 lint 0 error・vitest 368 全パス。
        変更ごとに「挙動・ループ」「ルール黙らせ」の 2 視点で別エージェントが反証を試みた
        （31 ファイルは両視点、`PhotoDatePicker` `Settings` は挙動側のみ、`ConversionContext`
        `ImageUpscaleContext` `SetupWizard` `SharedView` `ZoomablePreviewImage` `photoShared` の
        6 ファイルは人手レビューのみ）。**反証が立ったのは 1 件**: `PrivateAppShell` の URL 修復
        effect を `[activeTab, photosDisabled]` に依存させると、戻るボタンで `/photos` に来た
        とき（レンダー中の補正で commit される state が前回と同じ 'explorer' のまま）effect が
        走らず URL が `/photos` のまま残る — react-dom 19.2.4 のスタブ DOM で再現。依存配列を
        外して毎 commit で 3 比較する形に直し、同じハーネスで `FINAL url=/explorer` を確認。
        **実行時（ブラウザ）の確認はしていない**（V 節）
- [ ] F-4. `@typescript-eslint/no-explicit-any` 260 件（`XcfPreview` の 1 件だけ減）。
      大半は型を提供しないライブラリとの境界（three.js のローダー / x3dom / v86 / capstone /
      WebAudioFont）で、正しく直すには vendor の型を書くことになる。F-2 と違って
      **「間違いを隠している」類ではない**ので後回し
- [ ] F-5. `react-refresh/only-export-components` 12 件（`ShareContext` / `photoShared` /
      `UserContext` / `ConfigContext` / `ConversionContext` / `FileUploadContext` /
      `ImageUpscaleContext`）。context + hook + Provider を 1 ファイルに置いているため。
      直すなら [[theme-switching-architecture]] の `theme.ts` / `ThemeContext.ts` /
      `ThemeProvider.tsx` と同じ 3 分割。開発時の Fast Refresh だけの話で本番挙動には無関係

## 🟡 G. パレットの判断（別件）

- [ ] G-1. dark の `--accent-solid` (#6366f1) は `--on-solid` の白文字で **4.19:1**（4.5 未満）。
      色を変えると既存ユーザーのボタンの見た目が変わるため、**下げずに実測値を閾値として
      `contrast.test.ts` に記録**してある（該当ペアの `min: 4`）。パレット全体の見直しとして扱う

---

## 実機で見ていないもの

型・lint・テスト・`pnpm build`（LXD コンテナ内）・headless Chrome での部分検証までは通っているが、
実インスタンスで描画を見ていない。本番は authentik SSO の後ろにあり、ヘッドレスから
ログインできないため、コンポーネント単体を esbuild で iife バンドルして CDP で見る方式を採っている。

- [ ] V-1. **共有リンクでの 13 ビューアの実機動作**（psd / xcf / xbm / xpm / netpbm / dds / tga /
      torrent / url / x3d / sqlite / mmd / font）。
      特に **mmd は共有時にサブディレクトリのテクスチャを解決できない**
      （share の children 一覧は inode を返さず、ディレクトリに uuid も無いため再帰不可）。
      **共有フォルダ直下のテクスチャのみ解決する縮退動作**にしてある
- [ ] V-2. 共有リンクでの `.ipynb`（`useFileUrls()` 経由に修正済み）
- [ ] V-3. **light テーマの実描画**: サイドバー / ダッシュボード / 写真ビュー / AIChat。
      モーダル・ボタン・ステータス配色・外観セクション・トークン一覧は CDP で両テーマ確認済み
- [ ] V-4. B-1 の修正後のモバイル幅の重なり確認。写真ビューで選択ツールバーを出した状態で
      ドロワーを開き、ツールバーがスクリムの下に沈むこと / エクスプローラのモバイルシートが
      画面全体を覆うこと / ドラッグゴーストが指の位置に出ることを見る。
      合成ページでの `elementFromPoint` 確認までは済み、実インスタンスは未確認

---

## ここでは扱わないもの

`code-structure-audit.md` が担当していたが、2026-09-12 に全 23 項目対応のうえ
同文書は削除した。残りは [remaining.md](remaining.md) の「コード構造」節。

| 対象 | 結果 |
|---|---|
| `FullPreviewOverlay.tsx` 3,464 行の分割 | ✅ `ZoomablePreviewImage.tsx` を分離し 2,037 行 |
| `FileExplorer.tsx` 3,086 行の分割 | 一部 ✅（3,017 行 / useState 46）。残りは remaining.md 項目 9 |
| モーダルシェルの 60 行コピー | ✅ `components/common/NestedModalShell.tsx`（7 ではなく 6 ファイル） |
| 140 桁超の行 | ✗ 未解消（1,337 行）。remaining.md 項目 10 |
| backend 側（`api/photos.rs` / `api/shares.rs` のテスト 0 ほか） | ✅ 分割・テスト追加済み |
