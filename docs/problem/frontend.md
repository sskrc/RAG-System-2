問題点（優先度順）
🔴 1. 共有リンクで13個のビューアが確実に壊れる
Registry.tsx の propsMapper が shareToken を渡していないのに、ビューア側は /api/fs/...（認証必須）を直接叩いています。共有リンクの閲覧者（未認証）が該当ファイルを開くと 401 になります。

該当: psd, xcf, xbm, xpm, netpbm, dds, tga, torrent, url, x3d, sqlite, mmd, font

例: PsdPreview.tsx:63 は無条件に axios.get(\/api/fs/files/${fileUuid}`)`。

原因は構造的です。Viewers/Common/fileUrls.ts に buildContentUrl(uuid, shareToken) という正しい抽象があるのに、44ファイルがこれを import せず /api/fs/files/ を直書きしています。しかも ThreeDPreview.tsx:144-152、VideoPlayer.tsx:166-172、EpubPreview.tsx:511-517 は同じ分岐を各自コピペで再実装しています。

対策: ViewerProps から生 URL を排除し、propsMapper が組み立て済み URL を渡す。あるいは shareToken を Context にして propsMapper 経由の受け渡しを廃止。

🔴 2. ErrorBoundary が1つも存在しない
componentDidCatch / getDerivedStateFromError の実装はゼロ件です。85個のビューアが PSD・DICOM・STEP・GDS・v86 イメージなど任意のバイナリをブラウザ内でパースする設計なのに、1つの throw でアプリ全体がホワイトアウトします。React.lazy のチャンク取得失敗（配信中のデプロイ）も同様です。

対策: 最低限 <Suspense> の各所（renderContent() と Registry のビューア描画箇所）を ErrorBoundary で包み、「このファイルは表示できません」にフォールバックする。

🟠 3. ディレクトリ読み込みが O(N²·logN)
useFileOperations.ts:66-73:


eventSource.onmessage = (e) => {
    receivedItems.push(data);
    updateState();      // ← 毎エントリで配列全コピー + 全ソート + setState
};
SSE で1件届くたびに配列を丸ごとコピーしてソートし直し、React を再描画します。5,000ファイルのフォルダで 5,000 回のフルソートと 5,000 回の再描画が走ります。

対策: requestAnimationFrame か 100ms の間引きでバッチ flush。

🟠 4. 一覧描画に仮想化もメモ化もない
仮想化ライブラリなし（react-window 等の導入なし）。サムネイルの IntersectionObserver 遅延読み込みのみ。
React.memo はコードベース全体で1箇所。FileGrid も FileList も非メモ化。
FileExplorer.tsx:2728-2749 は FileGrid に 21個の props を渡し、うち複数がインライン矢印関数。
FileExplorer.tsx は useState 50個・useRef 43個。どの state が動いても全タイル・全行が再構築されます。3 の修正と併せないと大きいフォルダで固まります。

🟠 5. API 層が存在しない
/api/... のリテラルが 69ファイル・232箇所に散在。axios 36ファイル / 生 fetch 75箇所が混在し、swr は依存に入っているのに 1ファイルでしか使われていません。共通のエラーハンドリング・リトライ・キャンセルの掛け場所がない状態です。1 のバグもこれが根本原因です。

🟠 6. スタイリング戦略が二重化している
style={{...}} が 3,584箇所。対して index.css のセレクタは 372個。
Tailwind は非採用なのに flex-1 p-6 overflow-hidden 等の Tailwind 風クラスを 38個だけ自作して使用。
CSS 変数（--accent-primary など）を定義しているのに、tsx 内の色は ハードコード 2,363 / var(--) 1,048 で7割が token を無視。テーマ切り替えは実質不可能です（data-theme / prefers-color-scheme の実装は0件、ダーク固定）。
インラインスタイルは :hover を書けないため、onMouseEnter による JS ホバーが47箇所発生しています。
🟡 7. 巨大コンポーネント
FullPreviewOverlay.tsx は 3,919行 / props 32個 / useState 34 / useEffect 33 / useRef 41。画像ズーム・回転ジェスチャ、OCR 領域オーバーレイ、顔タグ付け、MIDI ハンドオフ、エミュレータ制御、アーカイブ閲覧、スワイプナビ、テキスト編集が1ファイルに同居しています。

特に 86〜410行の純粋ヘルパ群（clampImageOffset, touchAngleDeg, normalizeWheelDelta …）は単体で切り出せてテスト可能なのに埋もれています。同様に PhotoExplorer.tsx 3,797行（useState 50）、AIChat.tsx 3,521行。

🟡 8. fileUtils.ts の93個の述語
fileUtils.ts は isPsdFile isXcfFile … を 93個、それぞれ name.split('.').pop()?.toLowerCase() を書き直して実装。本来は拡張子→種別の1テーブルです。そして FullPreviewOverlay.tsx:2647 が VIEWER_REGISTRY.find(v => v.test(...)) で毎描画リニアスキャンします。拡張子 → viewer id の Map にすれば O(1) かつ拡張子競合も検出できます（この競合判断はメモリにも残っている論点です）。

🟡 9. テスト基盤がない
vitest / jest / testing-library いずれも devDependencies に無し。src/test/UtaformatixProcessorTest.ts が1本あるだけで、実行手段がありません。上記 8 のヘルパ群やショートカットの dispatch.ts は純粋関数なので、テストの費用対効果が最も高い箇所です。

🟡 10. 自己ホスト製品なのに外部CDNへ実行時依存
index.css:2 — Google Fonts を @import（Assistant フォントは自前バンドルしているのに Inter だけ外部）
DrawioPreview.tsx:117 — embed.diagrams.net の iframe にユーザーの図面内容を送信
GrowiMarkdownPreview.tsx:45 — PlantUML 既定が www.plantuml.com（設定可能なのは良い）
TextEditor.tsx:328 — esm.sh からの実行時 import
MidiDAWPlayer.tsx:840 — surikov.github.io から音色データ
OSM タイル（tile.openstreetmap.org）
LAN/クローズド環境の導入では無言で機能不全になります。

🟡 11. 未使用依存と i18n 欠落キー
loglevel hammerjs pngjs @webtoon/psd — import 実績ゼロ（ag-psd を使用中）
t('key', 'デフォルト日本語') 形式で 53キーが en/ja 両方に未定義 — 英語 UI でも日本語が出ます（preview.har.*, preview.gzip.*, preview.ebook.* 系が中心）
ESLint warning のうち react-hooks/exhaustive-deps 36件、set-state-in-effect 23件は stale closure / 余分な再描画の温床
推奨する着手順
ErrorBoundary の導入（1日）— 影響が最大で工数が最小
fetchFiles のバッチ flush（半日）— 大きいフォルダのフリーズ解消
URL 組み立ての一元化と shareToken の Context 化 — 13ビューアの共有バグを構造的に潰す
API クライアント層の新設 — 232箇所のリテラルを段階的に吸収（すでに入っている swr を活かす）
FileGrid/FileList のメモ化 + 仮想化 — 3 の後で
以降、FullPreviewOverlay からの純粋ヘルパ抽出とテスト導入
src/shortcuts/ が事実上のリファレンス実装になっています。 「単一の定義テーブル + React から独立した純粋な解決ロジック」というあの方針を、URL 組み立て・ファイル種別判定・API 呼び出しにも展開するのが、この規模のコードベースを維持可能にする最短路だと思います。
