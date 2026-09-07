# frontend.md 対応状況

対象: `docs/problem/frontend.md`（優先度順）。1件直すごとに ✅ を付ける。

## 🔴 1. 共有リンクで13ビューアが壊れる
- [ ] fileUrls.ts に thumbnail / children / metadata の builder を追加
- [ ] ShareContext（shareToken/shareSubPath/shareParentUuid）を新設し FullPreviewOverlay で provide
- [ ] Registry の propsMapper に share props を自動マージ
- [ ] psd
- [ ] xcf
- [ ] xbm
- [ ] xpm
- [ ] netpbm
- [ ] dds
- [ ] tga
- [ ] torrent
- [ ] url
- [ ] x3d
- [ ] mmd
- [ ] font
- [ ] sqlite（バックエンドに公開エンドポイントが無い → 判断保留）

## 🔴 2. ErrorBoundary が存在しない
- [ ] 汎用 ErrorBoundary コンポーネント新設（chunk load 失敗の再読込導線込み）
- [ ] PrivateAppShell renderContent() を包む
- [ ] FullPreviewOverlay のビューア描画（2箇所の Suspense）を包む

## 🟠 3. ディレクトリ読み込みが O(N²·logN)
- [ ] useFileOperations の SSE を rAF バッチ flush 化

## 🟠 4. 一覧描画にメモ化なし
- [ ] FileGrid / FileList のタイル・行を React.memo 化
- [ ] FileExplorer 側のインライン矢印関数を useCallback 化

## 🟠 5. API 層が存在しない
- [ ] （大規模: 今回は着手順 3 までを優先。未着手なら理由を記載）

## 🟠 6. スタイリング二重化
- [ ] （大規模: 未着手）

## 🟡 7. 巨大コンポーネント
- [ ] FullPreviewOverlay の純粋ヘルパ群を切り出し

## 🟡 8. fileUtils の93述語 / 毎描画リニアスキャン
- [ ] VIEWER_REGISTRY 検索の O(1) 化（拡張子 index + メモ化）

## 🟡 9. テスト基盤がない
- [ ] vitest 導入 + 抽出した純粋関数のテスト

## 🟡 10. 外部CDNへの実行時依存
- [ ] index.css の Google Fonts @import を排除

## 🟡 11. 未使用依存と i18n 欠落キー
- [ ] loglevel / hammerjs / pngjs / @webtoon/psd を package.json から削除
- [ ] 未定義の t() デフォルト文言を en/ja に追加
