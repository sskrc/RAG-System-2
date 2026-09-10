# frontend.md 対応状況

対象: `docs/problem/frontend.md`（優先度順）。1件直すごとに ✅ を付ける。

## 🔴 1. 共有リンクで13ビューアが壊れる
- [x] ✅ fileUrls.ts に thumbnail / children / metadata の builder を追加
- [x] ✅ ShareContext（shareToken/shareSubPath/shareParentUuid）を新設し FullPreviewOverlay で provide
- [x] ✅ Registry の propsMapper に share props を自動マージ
- [x] ✅ psd
- [x] ✅ xcf
- [x] ✅ xbm
- [x] ✅ xpm
- [x] ✅ netpbm
- [x] ✅ dds
- [x] ✅ tga
- [x] ✅ torrent
- [x] ✅ url
- [x] ✅ x3d
- [x] ✅ mmd
- [x] ✅ font
- [x] ✅ sqlite（公開 share ルート 2 本を backend に追加して対応。共有は元々 /content で DB 丸ごと配っているため情報開示は増えない）

## 🔴 2. ErrorBoundary が存在しない
- [x] ✅ 汎用 ErrorBoundary コンポーネント新設（chunk load 失敗の再読込導線込み）
- [x] ✅ PrivateAppShell renderContent() を包む
- [x] ✅ FullPreviewOverlay のビューア描画を包む（+ App ルートにも最終防衛線）

## 🟠 3. ディレクトリ読み込みが O(N²·logN)
- [x] ✅ useFileOperations の SSE を rAF バッチ flush 化

## 🟠 4. 一覧描画にメモ化なし
- [x] ✅ FileGrid / FileList のタイル・行を React.memo 化（FileGridCard / FileListRow を抽出、selectedFiles は Set 化、Thumbnail / FileIcon も memo）
- [x] ✅ FileExplorer 側のインライン矢印関数を安定化（useEventCallback 新設）
- [ ] 仮想化（react-window 等）— 未着手、依存追加が必要なため別判断

## 🟠 5. API 層が存在しない
- [ ] 未着手。232箇所の段階的な吸収は独立した設計判断（swr を軸にするか、薄い client を置くか）が要るため、
      今回は 1 の根本原因だった「URL 組み立ての一元化」だけを fileUrls.ts / ShareContext に閉じ込めた。

## 🟠 6. スタイリング二重化 / テーマ切り替え
- [x] ✅ トークン層を二重定義に再構築（`:root` は非色トークンのみ、色は dark / light を必ず両方定義）
- [x] ✅ `data-theme` を**深さを問わず**マッチする設計に（`[data-theme='dark']` セレクタ）→ 部分木をテーマ固定できる
- [x] ✅ `src/theme/` 新設: `theme.ts`（純ロジック）/ `ThemeContext.ts` / `ThemeProvider.tsx` / `index.ts`
- [x] ✅ `system` / `light` / `dark` の3状態。system は `prefers-color-scheme` を購読（`useSyncExternalStore`）
- [x] ✅ localStorage 永続化（`rag-theme`）。private mode で throw する環境も try/catch で縮退
- [x] ✅ 初回描画前に `index.html` のインラインスクリプトで `data-theme` を刻印（light ユーザーがダークの一瞬を見ない）
- [x] ✅ `color-scheme` を両テーマで指定（ネイティブのスクロールバー・フォームがテーマに追従）
- [x] ✅ 設定画面に「外観」セクション（セグメント3択 + system の解決結果表示）。i18n は en/ja 両方
- [x] ✅ index.css / widgets.css の色リテラル 197箇所をトークン化（残るのは Bootstrap 互換 `.growi-markdown .bg-*` 等の意図的固定値）
- [x] ✅ クロームの tsx 色リテラルをトークン化（約 1,415 → 442。残 442 のうち 127 は黒シャドウ）
- [x] ✅ GrowiMarkdownPreview の `variant` はアプリテーマ追従を既定に（TextEditor の文書プレビューだけ `light` 固定を維持）
- [x] ✅ テスト 14 件追加（theme.ts の縮退経路: storage throw / matchMedia 不在 / 未知の保存値）
- [x] ✅ **system の device 検出を両側問い合わせに修正 (2026-09-08)**: `(prefers-color-scheme: light)` 片側だけを見て「light でなければ dark」としていたため、機能未実装や旧 `no-preference` を返すブラウザの**無回答をデバイスの dark 指定と誤読**していた。dark → light の順に両方問い合わせ、どちらも false のときだけ `DEFAULT_THEME` に落とす（`theme.ts` / `index.html` の両方）
- [x] ✅ 購読を `watchSystemTheme()` に集約 (2026-09-08): クエリ文字列の持ち主を 1 箇所に。両クエリを購読し、`addEventListener` が無い環境（Safari 13・旧 WebView）は `addListener` にフォールバック。以前は `useSyncExternalStore` の subscribe 内で throw → commit ごと落ちる経路だった
- [x] ✅ `<meta name="color-scheme" content="light dark">` を追加 (2026-09-08): CSS 到達前のキャンバス色をデバイスに合わせ、Chrome の自動ダーク化（algorithmic darkening）にページを触らせない
- [x] ✅ テスト 22 件（+8）: device=light/dark/**no-preference**/matchMedia throw、両クエリ購読、addListener フォールバック、解除
- [ ] ビューア 85 個（色リテラル 1,370箇所）は**ダーク固定**。段階移行のため（下記「7 について」）
- [ ] `style={{}}` 3,584箇所そのものの CSS 化・`onMouseEnter` ホバー 47箇所の `:hover` 化は未着手

## 🟡 7. 巨大コンポーネント
- [x] ✅ FullPreviewOverlay の純粋ヘルパ群を切り出し（utils/previewZoomMath.ts + utils/ocrRegions.ts、3,919→3,492行。重複していた asFiniteNumber / toFiniteNumber も統合）
- [ ] PhotoExplorer.tsx / AIChat.tsx の分割 — 未着手

## 🟡 8. fileUtils の93述語 / 毎描画リニアスキャン
- [x] ✅ VIEWER_REGISTRY 検索を useMemo 化（拡張子→id の Map 化は test が任意述語のため見送り。理由は本文末尾）

## 🟡 9. テスト基盤がない
- [x] ✅ vitest 導入（vitest.config.ts / pnpm test / test:watch）
- [x] ✅ テスト 102 件・全パス: fileUrls / siblings / previewZoomMath / ocrRegions / shortcuts keys / shortcuts dispatch / theme

## 🟡 10. 外部CDNへの実行時依存
- [x] ✅ index.css の Google Fonts @import を排除（Inter はインストール済みなら使用、以降はシステムUIフォント）
- [ ] drawio / esm.sh / surikov / OSM タイル / PlantUML — 未着手（設定化＋明示エラーが必要で範囲が大きい）

## 🟡 11. 未使用依存と i18n 欠落キー
- [x] ✅ loglevel / hammerjs / pngjs / @webtoon/psd を package.json から削除
- [x] ✅ 未定義の t() デフォルト文言を en/ja に追加（57件、検出スクリプトで残0を確認）

---

## 補足

### 8 について（拡張子 → viewer id の Map 化を見送った理由）
`ViewerDefinition.test` は単なる拡張子一致ではなく任意の述語で、
`audio-analysis` / `video-native` は `richMetadata` を見て `.webm` の音声のみ判定まで行う
（`isWebmAudioOnly`）。拡張子キーの Map にすると、この 2 件を含む条件付き判定を
テーブルに写し取る必要があり、写し間違いは「特定形式だけ無言でビューアが変わる」
という気付きにくい退行になる。
今回は毎描画リニアスキャンという実害の方だけを `useMemo` で潰した。
Map 化する場合は、まず `fileUtils.ts` の 93 述語を拡張子テーブルへ寄せ、
そのテーブルから `test` を生成する順序で行うべき。

### 6 について（ビューアをダーク固定にした理由と移行のしかた）
`data-theme` を `:root` 限定にせず**任意の深さでマッチ**させてあるので、
`FullPreviewOverlay` のビューアコンテナと写真/動画キャンバスに `data-theme="dark"` を付けるだけで、
その部分木のトークンがすべてダーク側に再解決される。
これにより:
- ビューア内の 1,370箇所のハードコード色（もともと全部ダーク前提）が light テーマでも破綻しない
- ビューアを 1 つずつトークン化しても、**どちらのテーマでも正しい**（部分木は常にダークなので）
- 写真/動画/3D/コードのキャンバスがダークなのは Google Photos や VS Code と同じ慣習に沿う

移行を進める場合は、ビューアを 1 つトークン化 →`data-theme="dark"` を外す、を繰り返せばよい。
全ビューアが移行し終わった時点でコンテナの属性を外す。

### 6 について（ダークの見た目を変えないための制約）
`--text-on-accent` と `--*-solid` は**両テーマで白文字が乗る前提**の値にしてある。
`--accent-primary` を dark で `#818cf8` のまま白文字にすることで、
既存ユーザー（＝ダーク固定で使ってきた全員）の見た目を変えずに light を足せる。
逆に「ダークでコントラストを上げる」変更は、テーマ追加とは別の判断として分離した。

固定色のまま残したもの（ユーザーコンテンツの上に乗るため、テーマに追従させてはいけない）:
- `Dashboard/StorageTreemap.tsx` — 彩度の高い矩形の上のラベル
- `Sidebar/SidebarPreview.tsx` — メディアサムネの上の再生アイコン
- `Photos/PhotoMap.tsx` / `MapAreaPicker.tsx` — 地図タイルを filter で暗くした自己完結スキン
- `FileExplorer/utils/ocrRegions.ts` — スキャン画像の上の OCR 領域カテゴリ配色
- `.file-grid-media-badge` / `.file-list-swipe-delete` — 任意の画像の上のバッジ / 破壊的スワイプの赤

### 1 について（backend の追加分）
`apps/backend-rs/src/api/shares.rs` に以下 2 ルートを追加した:
- `GET /api/v1/public/shares/:token/sqlite/tables`
- `GET /api/v1/public/shares/:token/sqlite/tables/:table/content`

既存の `archive/contents` と同じ委譲パターン（`load_public_share` →
`resolve_public_share_inode` → `make_fake_user_headers` → 認証側ハンドラ）。
`db.rs` 側は read-only + `immutable=1` + 識別子クォート済みで、
共有リンクは元々 `/content` で DB ファイルそのものを配っているため情報開示は増えない。

### 検証
- `pnpm exec tsc -p tsconfig.app.json --noEmit` — エラー 0
- `pnpm lint` — エラー 0、warning 342（**変更前のベースラインは 343**。新規 warning はゼロ）
- `pnpm test` — 102 件全パス（theme 14 件を追加）
- `pnpm build` — 成功
- `cargo check` — 成功

### テーマの実機確認について
本番インスタンスは authentik SSO の後ろにあり、ヘッドレスからログインできないため、
実コンポーネント（DeleteConfirmModal / ConflictModal / CloseConfirmModal + 外観セクション + トークン一覧）を
esbuild で iife バンドルして headless Chrome / CDP で light・dark 両方をスクリーンショット確認した
（[[video-player-gestures-and-cdp-harness]] と同じ手順）。確認できたこと:
- `data-theme` の刻印とトークンの解決（body 背景が dark `rgb(5,6,10)` / light `rgb(246,247,251)`）
- モーダルパネル・ボタン・ステータス配色が両テーマで読める
- セグメント選択状態が両テーマで弱すぎたため `--segment-active` を追加（dark は白16%、light は白+shadow）

未確認: サイドバー / ダッシュボード / 写真ビュー / AIChat の実描画は light 未確認（型・ビルド・トークン設計まで）。

### 未検証
共有リンクでの 13 ビューアの実機動作は未確認（型・ビルドまで）。
特に mmd は共有時にサブディレクトリのテクスチャを解決できない
（share の children 一覧は inode を返さず、ディレクトリに uuid も無いため再帰不可）。
共有フォルダ直下のテクスチャのみ解決する縮退動作にしてある。
