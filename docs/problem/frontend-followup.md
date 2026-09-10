# frontend-progress.md 検証で残った問題の対応状況

`docs/problem/frontend-progress.md` の完了項目を実コード / 実行で検証した結果、
まだ残っていた問題。1件直すごとに ✅ を付ける。

## 🔴 A. ErrorBoundary 自身が翻訳キーを生で表示する
`errors` セクションが en/ja の translation.json に無く、ErrorBoundary の 9 箇所は
`defaultValue` なしで `t()` を呼んでいる。i18n.ts に `parseMissingKeyHandler` も無いため、
ビューアがクラッシュすると画面に `errors.boundary.title` などのキー文字列がそのまま出る。

- [x] ✅ A-1. `errors.boundary.*`（9キー）を en/ja に追加
- [x] ✅ A-2. `chat.assistantLabel` を en/ja に追加（defaultValue 付きなので表示は正常だが欠落は同じ）
- [x] ✅ A-3. 一度きりの検出スクリプトではなく vitest で恒久化（`locales/__tests__/translationKeys.test.ts`: 静的キーの en/ja 存在 + 両catalogの一致 + boundary 9キー）
- [x] ✅ A-4. 欠落 0 を再確認

## 🟠 B. `.ipynb` が共有リンクで 401 になる
Registry は `shareToken` を渡しているが、IpynbPreview が `({ fileUuid })` しか分解せず
`/api/fs/files/${fileUuid}` を無条件に叩いている。

- [x] ✅ B-1. IpynbPreview を `useFileUrls()` 経由に修正

## 🟠 C. ライトテーマが崩れるクロームが 3 ファイル残っている
progress.md の「意図的な固定色」リストにも「light 未確認」リストにも入っていないもの。

- [x] ✅ C-1. `shortcuts/ShortcutHelp.tsx` — 色リテラル 13 → 0（面/境界/本文/見出し/影/スクリム を全てトークン化）
- [x] ✅ C-2. `Config/UnifiedConfigForm.tsx` — 黒パネルを `--panel-strong` に。あわせて `color: 'white'` 4 箇所を `--text-primary` に
- [x] ✅ C-3. `Modals/AiIndexModal.tsx` — パステル文字色 6 箇所を対応する `--danger` / `--warning` / `--info` / `--success` / `--accent-secondary` に。`aiIndexUtils.tsx` の image_caption ラベルも同様

### C-4. 監査から漏れていた「名前付きカラー」（今回の作業中に発覚）
progress.md と当方の集計はどちらも hex / rgba だけを数えていたため、CSS の名前付き
カラーが両方の監査をすり抜けていた。

- [x] ✅ C-4a. `index.css` の `.glass-input { color: white }` — `--surface-hover`（light では
      ほぼ白）の上に白文字。**このクラスを使う 14 ファイル全部**で light 時に文字が消えていた。
      `--text-primary` に修正。
- [ ] C-4b. **未着手（意図的に保留）**。tsx の `color: 'white'` 系は全 199 箇所。うち
      ビューア内 82 はダーク固定の部分木なので無害。残る **クローム 117 箇所 / 25 ファイル**が
      light で怪しい。solid 塗り（`--*-solid`）の上なら白が正しく、面トークンの上なら破綻するが、
      その判定は囲みの style オブジェクトを読まないと確定できない。`--text-primary` への一律置換は
      **solid 塗りの上のラベルを light で黒にしてしまう**ため機械的にはできない。
      現状 dark では 1px も変わらないので緊急性は無い。ファイル別内訳:

      | 件数 | ファイル |
      |---|---|
      | 30 | `Modals/UtaformatixModal.tsx` |
      | 12 | `Photos/PeopleWorkspace.tsx` |
      | 9 | `Photos/PhotoExplorer.tsx` |
      | 8 | `Components/ExplorerToolbar.tsx` |
      | 6 | `Modals/ImageUpscaleModal.tsx` / `Sidebar/ShareSection.tsx` |
      | 5 | `Dashboard/Dashboard.tsx` / `FullPreviewOverlay.tsx` |
      | 4 | `Dashboard/StorageTreemap.tsx` / `Components/MobileActionToolbar.tsx` |
      | 3 | `Modals/ConversionModal.tsx` / `Sidebar/PublishSection.tsx` / `Components/FileList.tsx` / `pages/SharedView.tsx` |
      | 1-2 | 他 11 ファイル |
- [x] ✅ C-4c. `index.css` の残りの名前付きカラーを確認（`.growi-markdown` の Bootstrap 互換と
      トグルのノブのみ。いずれも意図的で修正不要）

## 🟡 D. レジストリ外の内蔵ビューアが ErrorBoundary の外にある
`TextEditor` / `VideoPlayer` / `ArchiveViewer` / `GerberViewer` / `MediaInfoPanel` は
app ルートの境界まで落ちるので、プレビュー枠ではなくアプリ全体がフォールバックに変わる。

- [x] ✅ D-1. プレビュー本体（レジストリ分岐 + 内蔵ビューア全部）を 1 つの ErrorBoundary で包んだ。
      レジストリ分岐の内側の境界はそのまま（クラッシュ時にビューア名が出る方が親切なので二重で置く）。
      ダーク固定コンテナの外側に置いてあるので、フォールバックはアプリのテーマで描画される。

## 🟡 E. 「/api/fs/ 直書き禁止」が規約のままで機構になっていない
fileUrls.ts 冒頭に禁止と書いてあるが約 20 ビューアが直書きしている。
動作は正しい（shareToken で自前分岐）が、B と同じ取りこぼしが再発しうる。

- [x] ✅ E-1. content URL の自前分岐 13 ブロックを `buildContentUrl` / `buildThumbnailUrl` に統合
      （StepPreview / GCodeViewer / DicomPreview / BinaryPreview / GeoMapPreview / V86Preview /
      NetronPreview / DrawioPreview / MusicXmlViewer / VocaloidPreview / MidiDAWPlayer /
      AudioAnalysisPlayer×2）。V86Preview の使われていない `shareSubPath` 依存も除去
- [x] ✅ E-2. children URL を `buildChildrenUrl` に統合（XschemPreview / PlaylistPreview）
- [x] ✅ E-3. archive URL を `buildArchiveExtractUrl` / `buildArchiveListUrl` に統合（GerberViewer）。
      GerberViewer は share 時に `&entry=`、private 時に `path=` を使っていたが、backend は
      `entry` → `path` の順で両方受けるので置換は等価（`shares.rs:3529`）
- [x] ✅ E-4. `buildTranscriptUrl` を fileUrls.ts に移動（TranscriptPanel の分岐は元から正しかった）。
      共有できない 6 箇所に理由付きの `eslint-disable-next-line` を付けた:
      collab ws / collab save / WOPI トークン（private 側）/ Drawio 保存 PUT / Scratch 保存 PUT /
      siblings.ts の前方一致判定（URL 生成ではない）
- [x] ✅ E-5. ESLint に `Viewers/**` の `/api/fs/` リテラル禁止（`no-restricted-syntax`、
      `Literal` と `TemplateElement` の両方）を追加。`fileUrls.ts` と `__tests__/**` は除外。
      ダミーファイルで string / template 両方が error になること、public share URL は通ることを実測

## 検証（実行結果）
- [x] ✅ `tsc -p tsconfig.app.json --noEmit` — エラー 0
- [x] ✅ `eslint .` — エラー 0 / warning **341**（着手前 342。V86Preview の依存配列整理で 1 減）
- [x] ✅ `vitest run` — 8 files / **105 tests** 全パス（i18n キー網羅の 3 件を追加）
- [ ] `vite build` — このホストでは実行不可（`node_modules` が root 所有で
      `node_modules/.vite-temp/` に設定バンドルを書けない）。LXD コンテナ内で要実行
- [ ] 共有リンクでの ipynb 実機確認 / light テーマの実描画確認 — 型・lint・テストまで

### 数値
| 指標 | 着手前 | 現在 |
|---|---|---|
| i18n 欠落キー | 12 | **0** |
| ErrorBoundary 設置箇所 | 3 | **4** |
| Viewers/ の生 `/api/fs/` リテラル | 25 | **6**（全て理由付き例外）+ 散文コメント2 |
| ShortcutHelp の色リテラル | 16 | **0** |
| AiIndexModal の色リテラル | 16 | 10（残りは黒スクリムと低アルファのアクセント） |
| tsx 全体の色リテラル | 1,358 | **1,332** |
| テスト件数 | 102 | **105** |
