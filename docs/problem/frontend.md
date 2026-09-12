# フロントエンド 未対応項目

`frontend.md` / `frontend-progress.md` / `frontend-followup.md` / `frontend-remaining.md` /
`frontend-style-audit.md` の 5 doc を 1 本に統合（2026-09-10）。
**完了項目は削除した**。残しているのは (1) まだ直っていないもの、
(2) 意図的に見送った判断とその理由（再監査で蒸し返さないため）、
(3) 型・テストまでは通っているが実機で見ていないもの。

1 件直すごとに ✅ を付ける（先書きしない）。

## 現在の到達点（実測 2026-09-10）

| 指標 | 値 |
|---|---|
| `pnpm lint` | 0 error / **336 warning** |
| `pnpm test` | 22 files / **339 tests** 全パス |
| 外部 CDN 実行時依存 | **0**（自己ホスト化 or 設定化 + 明示エラー） |
| `/api/` リテラル・`axios` 直 import・生 `fetch` | **すべて 0**（ESLint で禁止） |
| 一覧の仮想化 | grid / list 両方（200 件未満は素通し） |
| 未定義トークン参照 / 未定義 `className` / 潰れたホバー | **すべて 0**（テストで固定） |
| `onMouseEnter`（styling 目的） | **0**（残る 4 件は実 state） |
| `style={{` | **3,649** ← 下記 A |
| 3,000 行超のコンポーネント | 2（FullPreviewOverlay 3,464 / FileExplorer 3,086） |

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

- `--space-*` は 6 個定義されて 14 回しか使われない（`--space-xl` / `--space-2xl` は 0 回）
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

## 🟠 B. z-index の第 2 の帯（実バグを含む・要判断）

オーバーレイ帯（9000〜12401）は 11 トークン（`--z-*`）に整理済み。その下に
トークン化されていない `position: fixed` の帯が残っている。

**実害（未修正）**: ドロワーの背面が 900、ドロワー本体が 1000 に対し、以下も 1000 で同値 —
`Sidebar.tsx:107` / `MobileActionToolbar.tsx:49` / `PhotoSelectionToolbar.tsx:55` /
`ExplorerToolbar.tsx:167,243,325,401` / `PlacesView.tsx:623` / `MapAreaPicker.tsx:273` /
`StorageTreemap.tsx:363`。つまり **モバイルでサイドバーを開くと、暗くなった背面の上に
ツールバーが明るく残る**（背面 900 < ツールバー 1000）。さらに `--z-viewer` も 1000 で同値。

- [ ] B-1. 直すには「ドロワーはツールバーより上か」「ビューアとの前後」を決める必要があり、
      **実機（モバイル幅）で確認せずに番号を動かすのは、オーバーレイ帯の整理で一度やり直した失敗と
      同じ形**になる（`PeopleWorkspace` の 10020 と `AlbumPickerModal` の 12000 を 1 トークンに
      畳んだが、この 2 つは同時に開き得るため、畳むと直したばかりの同値衝突を新たに作っていた）
- [ ] B-2. `FileContextMenu`(1400) < `FileDetailsSidebar` モバイルシート(2000) は、
      シートが画面全体を覆うので同時に見えることは無く、**実害は確認できなかった**。
      B-1 で帯を決めるときに併せて整理する

なお `zIndex` の残り（0〜130 の局所的な値）は移行しない。これらは**同じ stacking context
の中での前後関係**で、グローバルな層ではない。ESLint で数値 `zIndex` を一律禁止すると
この正当な用法まで巻き込む。

## 🟠 C. ビューア 89 ファイルのダーク固定（段階移行の途中）

ビューア内の色リテラル（約 1,370 箇所）はもともと全部ダーク前提。`data-theme` を
`:root` 限定にせず**任意の深さでマッチ**させてあるので、`FullPreviewOverlay.tsx:2938` と
`:3138` のコンテナに `data-theme="dark"` を付けるだけで、その部分木のトークンが
すべてダーク側に再解決される。これにより light テーマでも破綻せず、
1 つずつトークン化しても**どちらのテーマでも正しい**。
写真/動画/3D/コードのキャンバスがダークなのは Google Photos や VS Code と同じ慣習。

- [ ] C-1. 移行手順: ビューアを 1 つトークン化 → そのビューアが
      `data-theme="dark"` の外に出せるか確認、を繰り返す。全ビューアが移行し終わった時点で
      `FullPreviewOverlay` の 2 箇所の属性を外す
- [ ] C-2. **ビューア移行と同時にやるべき残件**（今切り離すともう一度触ることになる）:
      - 正方形アイコンボタン残 28 箇所（寸法 18〜56px の 9 種・角丸 4/6/8/50%/999px の 5 種）。
        テーマ移行済みのクローム部分だけ `.ui-icon-button--framed` / `--round` に寄せてある
      - レンジスライダー 3 箇所の `outline: 'none'`（`::-webkit-slider-thumb` まで書く必要がある）

**固定色のまま残すもの**（ユーザーコンテンツの上に乗るため、テーマに追従させてはいけない）:
`Dashboard/StorageTreemap.tsx`（彩度の高い矩形の上のラベル）/ `Sidebar/SidebarPreview.tsx`
（メディアサムネの上の再生アイコン）/ `Photos/PhotoMap.tsx`・`MapAreaPicker.tsx`
（地図タイルを filter で暗くした自己完結スキン）/ `FileExplorer/utils/ocrRegions.ts`
（スキャン画像の上の OCR 領域配色）/ `.file-grid-media-badge` / `.file-list-swipe-delete`。
`--text-on-accent` と `--*-solid` は**両テーマで白文字が乗る前提**の値にしてある
（既存ユーザー＝ダーク固定で使ってきた全員の見た目を変えずに light を足すため）。

## 🟡 D. ボタンの寸法（`padding` 上書き 50 箇所）

`ui-primary-action` / `ui-secondary-action` の利用 104 箇所のうち 66 箇所がインライン上書き。
軸の内訳は `padding` 50 / `fontSize` 20 / `borderRadius` 18 / `flex` 17 / `width` 13 / `minWidth` 11。

- [ ] D-1. **`padding` の一括吸収は採らない**。上書き 50 箇所の値を数えたら
      `'10px'` 7 / `'8px 10px'` 6 / `'6px 4px'` 6 / `'14px'` 4 … と **25 種に散っていて、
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

## 🟡 F. ESLint warning 336 件（0 error）

実測の内訳（`eslint . -f json` で集計、2026-09-10）:

| 件数 | ルール |
|---|---|
| 261 | `@typescript-eslint/no-explicit-any` |
| 29 | `react-hooks/exhaustive-deps` |
| **25** | `react-hooks/set-state-in-effect` |
| 12 | `react-refresh/only-export-components` |
| 8 | Unused eslint-disable directive（ルール ID なし） |
| 1 | `react-hooks/unsupported-syntax` |

- [ ] F-1. **`set-state-in-effect` 25 件 — 統合前の doc は「既に 0 件」と記録していたが誤り**。
      当時 `grep` で数えた形跡があり、現行の lint では 25 件出る（プラグイン側の
      検出範囲が変わった可能性がある）。effect 内の `setState` は余分な再描画か
      無限ループの温床なので、`exhaustive-deps` より先にここを見る
- [x] ✅ F-2. **Unused eslint-disable 8 件** — 2026-09-12 に 8 行すべて削除
      （`collabSession.ts:116,462` / `siblings.ts:88` / `DocumentPreview.tsx:65` /
      `DrawioPreview.tsx:103` / `ScratchPreview.tsx:122` / `LatexPreview.tsx:3` /
      `UserContext.tsx:231`）。lint で Unused directive 0 件を確認。
      `@ts-ignore` → `@ts-expect-error` で潰したのと**同じ形の負債**（理由が消えても
      黙って残る）だった。併せて `react-hooks/unsupported-syntax` 1 件
      （`XcfPreview.tsx` がコンポーネント内で `class PatchedTextDecoder` を宣言し、
      React Compiler がコンポーネント全体をスキップしていた）を、TextDecoder の
      差し替えをモジュールスコープの `withShiftJisFallback()` に出して解消
- [ ] F-3. `react-hooks/exhaustive-deps` **29 件**。実害のあった形（stale closure に
      なり得た `fetchShares` / `fetchEntries` / `fetchTables`、`ConversionModal` の `t` 欠落、
      `BinaryPreview` の不要依存）は解消済み。**残る 29 件は個別判断が要る**
      （意図的な mount-only、id をキーにした再実行、重い一回限りのセットアップ）。
      機械的に依存を足すと再実行ループになるものが混ざっており、実行して確かめられない状態で
      一括変更するのは危険
- [ ] F-4. `@typescript-eslint/no-explicit-any` 261 件。大半は型を提供しないライブラリとの境界
      （three.js のローダー / x3dom / v86 / capstone / WebAudioFont）で、正しく直すには
      vendor の型を書くことになる。F-2 と違って
      **「間違いを隠している」類ではない**ので後回し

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
- [ ] V-4. B-1 のためのモバイル幅の重なり確認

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
