# インラインスタイルを CSS Modules へ移す計画 (2026-10-13)

[inline-style-inventory-2026-10-13.md](../../research/done/inline-style-inventory-2026-10-13.md) を受けた方針。事実は調査の側にあり、ここには判断を書く。

## 依頼と、外す判断

依頼は「インライン CSS は、実装コストを考えず完成品の質だけで比べるとどうか」に対する答え (静的なインラインは無い方が良い。ただし移し先は全体の CSS に名前を並べる形ではなく、部品の隣の CSS Modules) を受けた「では移してほしい」(2026-10-13)。

[frontend-design-decisions-2026-10-13.md](../../research/done/frontend-design-decisions-2026-10-13.md) の次の判断を外す。

> それ以外の静的インライン (2,690) は引き続き移さない —— 異なり署名 1,501 に名前を付けると CSS の方が管理しにくくなり、トークン経由の静的インラインは「一箇所で変えられる」を既に満たすため

外す理由: 「名前を付けると管理しにくい」は、名前が全体の CSS 2 ファイルに並ぶ前提で成り立つ。ファイルごとに閉じた CSS Modules なら、名前の衝突も、使われない規則の取り残しも、部品を消したときの消し忘れも起きない。「一箇所で変えられる」はトークンで満たせるが、要素ごとの条件 (状態・置かれた枠の幅・擬似要素) はインラインでは書けない。今インラインとクラスのぶつかりを見張っている検査 (`styleConventions` の大半) も、静的なインラインが無くなれば要らなくなる。

## 完成形

1. **部品の中だけの見た目は、部品の隣の `<Name>.module.css` に書く。** `import styles from './<Name>.module.css'` で読み、`className={styles.metaRow}` で付ける。クラス名は camelCase にする (CSS と TSX に同じ綴りが出るので、grep 1 回で定義と使い手が見つかる。Vite の `localsConvention` も要らない)。名前は見た目ではなく役割を言う (`header`・`metaRow`・`emptyNote`)。
2. **インラインに残すのは、描くたびに計算する値だけ。** 座標・寸法・進み具合・ユーザーが選んだ色など。状態で切り替わる 2 値は、状態のクラスにする。
3. **共有のクラス語彙 (`.ui-*`・`.modal-*`・`.vw-*` など) は、今までどおり全体の CSS に置く。**
4. **全体の CSS は、モジュール以外すべてを `@layer global` に入れる。** 対象は `index.css` とその `@import`、ライブラリの CSS ファイル、部品の `<style>` の 3 つ。モジュールはレイヤーの外に置く。こうするとモジュールの規則は、詳細度に関係なく全体の規則に勝つ。今のインラインと同じ順位なので、移しても見た目は変わらない。部品の作者が詳細度で全体の CSS と争う必要もなくなる。
5. **番人**: `style={{}}` にリテラルを書かない (理由付きの例外だけ許す)。`styles.x` は必ずモジュールに定義があり、モジュールのクラスは必ず使われている。全体の CSS は必ず `global` レイヤーを通る。

### 採らないもの

- **詳細度の水増し** (PostCSS でモジュールのセレクタに `:not(#\#)` を足す): 動きはするが、規則が隠れた魔法になる。レイヤーは標準の仕組みで、順位が `index.css` の 1 行に見える。
- **アプリの CSS だけをレイヤーに入れる**: ライブラリの CSS と部品の `<style>` がレイヤーの外に残り、今アプリの規則が勝っている組が逆転する。静的に数えると候補が 5,762 組出て、詰め切れない (調査)。
- **ライブラリの CSS を下のレイヤー (`@layer vendor, global`) に入れる**: アプリの要素セレクタ (`button {}` など) が、Excalidraw などの UI に勝つようになる。
- **全体の CSS に名前付きのクラスとして移す**: 一度しか使わない名前が千を超えて全体に並ぶ。今の判断が懸念したとおりになる。
- **Tailwind・StyleX など**: 依存が増える。Tailwind は独自の段の体系を持ち、今のトークンの段とそれを守るテストと二重になる。

## 進め方と検証

道具 (scratchpad の `mig/`。このセッションの外では作り直す):

- `scan.cjs`: 移せる宣言と、インラインに残す理由を、ファイルごとの一覧に出す。値の CSS 文字列は React の `renderToStaticMarkup` に作らせる。
- `apply.cjs`: 名前の対応 (要素 → クラス名) を受け取り、TSX とモジュールの CSS を書き換える。名前は、ファイルを読んだ下位のエージェントが付ける。道具は機械的に当てるだけにする。
- `verify.cjs`: HEAD の版と比べ、要素ごとに「インライン + モジュールのクラス」の宣言の集合が前のインラインと同じであることを確かめる。
- `cascade.cjs`: レイヤーの外に残る規則 (実行時に差し込まれるもの以外) が、モジュールの規則に勝ち得る組を挙げる。

各段の検証は次の 4 つ。

1. `verify.cjs` で差が 0。
2. `cascade.cjs` で、レイヤーの外の規則との新しい衝突が 0。
3. `tsc` と `eslint` (ホスト)、`pnpm test` と `vite build` (コンテナ)。
4. 本番ビルドを 127.0.0.1 で返し、`/api` をすべて模擬した headless Chrome で、移す前と後の計算済みスタイル (全プロパティ、全要素、2 テーマ) を比べる。構造の位置で要素を対応させ、差を 0 にする。

## 進捗

**先書き禁止**。1 件直して検証が通るごとに ✅ を付ける。

| 段 | 内容 | 規模 | 状態 |
| --- | --- | --- | --- |
| 0 | 判断の書き換えと、この計画・調査を置く | 文書 | ✅ 2026-10-13 |
| 1 | 全体の CSS を `@layer global` に入れる (`index.css` の読み込み、ライブラリの CSS 4、部品の `<style>` 6)。番人「全体の CSS は global を通る」 | 約 12 ファイル + 検査 1 | ✅ 2026-10-13 |
| 2 | 番人の土台: `styles.x` の定義と使用の検査、`styleConventions` などがモジュールの宣言をインラインと同じに扱う、リテラルのインラインを禁じる検査 (未移行のファイルは一覧で除外し、移すたびに一覧から消す) | 検査 | ✅ 2026-10-13 |
| 3 | 試し: `Dashboard.tsx` (206 か所) を通しでやり、道具と手順を固める | 1 ファイル | ✅ 2026-10-13 |
| 4 | ダッシュボードの残り・設定・管理 (`Dashboard/`・`Settings/`・`Config/`・`LogViewer/`) | 8 ファイル | ✅ 2026-10-13 |
| 5 | 写真 (`Photos/`) | 16 ファイル | ✅ 2026-10-13 |
| 6 | チャット (`AIChat/`) | 5 ファイル | ✅ 2026-10-13 |
| 7 | エクスプローラ本体 (`FileExplorer/` のビューア以外: `Sidebar/`・`Modals/`・`Components/`・`MediaInfoSheet`・`FullPreviewOverlay` など) | 29 ファイル | ✅ 2026-10-13 |
| 8 | ビューア (`FileExplorer/Viewers/`) | 94 ファイル | ✅ 2026-10-14 |
| 9 | 残り (`common/`・`shortcuts/`・共有ページ・アプリの枠など) | 10 ファイル | ✅ 2026-10-14 |
| 10 | 文字列 2 つの三項 (477) を状態のクラスに | 94 ファイル | ✅ 2026-10-14 |
| 11 | 道具が扱わないもの: 部品への `style` (17)、展開のある要素 (5)、`style={x}` (116)、`motion.*` の残り、重なりで残した宣言 (58)。下の 11a〜11e に分けた | 手作業 | ✅ 2026-10-14 |
| 11a | 重なりの判定の誤り (`border` と `border-radius` など) を直し、同じファイルの定数のスタイルをその場に展開して、移せるようになった宣言を移す | 34 ファイル | ✅ 2026-10-14 |
| 11b | 部品へのリテラル: 中身をそのまま 1 つの要素に渡す部品 (`SmartThumbnailImage`・`DeferredThumbnailImage`) は素の要素と同じに扱う。`PlaybackToggleButton`・`VerticalResetSlider`・`SvgMarkupGroup` は `className` を受け取る | 部品 5 + 呼ぶ側 | ✅ 2026-10-14 |
| 11c | 状態の段の二巡目: 重なりの直しで移せるようになった三項、入れ子の三項、`style={cond ? {…} : undefined}` | | ✅ 2026-10-14 |
| 11d | `style={関数()}`・残りの定数・スプレッドのある要素 (`TranscriptPanel` の配置を含む) を手で直す | 手作業 | ✅ 2026-10-14 |
| 11e | インラインに残すもの (計算した値と重なる宣言、framer-motion が持つ宣言) を数え直し、残す理由を書く | 文書 | ✅ 2026-10-14 |
| 12 | 部品の `<style>{…}</style>` (4) を CSS ファイルへ | 4 ファイル | ✅ 2026-10-14 |
| 13 | 番人を最終形に (除外の一覧を消す)。記録 (`prs/`)、判断の文書・関係する調査 (frontend-structure-leftovers の 10・33) の更新 | 文書 + 検査 | ✅ 2026-10-14 |

---

## 段の中身

### 段 1. `@layer global`

- `main.tsx` は `./index.css` ではなく `./global.css` を読む。`global.css` は `@layer global;` と `@import "./index.css" layer(global);` の 2 行だけにする。`index.css` 本体は触らない (6,000 行を字下げし直さない)。
- ライブラリの CSS (leaflet・katex・Excalidraw・x3dom) は、JS から直接読むのをやめる。`src/vendor/<名前>.css` に `@import "<パッケージの CSS>" layer(global);` を 1 行書き、部品はそれを読む。遅延読み込みのチャンクに入る点は今と同じ。
- 部品の `<style>` の中身は `@layer global { … }` で包む。
- 番人: JS が読む `.css` は、`*.module.css`、`global.css`、`src/vendor/*.css` のどれかに限る。`vendor/*.css` は `layer(global)` 付きの `@import` だけを持つ。部品の `<style>` の中身は `@layer global` で始まる。
- 検証: モジュールがまだ無いので、計算済みスタイルは全画面で前と同じはず。変わり得るのは Monaco が差し込む `<style>` との勝負だけなので、コードエディタも開く。地図・数式・Excalidraw・X3D・DICOM も開く。

**✅ 2026-10-13**。

- `<style>` は 4 ではなく 6 だった。番人 (`cssLayers.test.ts`) が `Dashboard.tsx` と `FontPreview.tsx` を見つけた。
  - Dashboard のものは、段がすべて無効 (`0 %` と空白入り) の `@keyframes pulse` だった。同じ名前の後勝ちで `index.css` の `pulse` を空にしていたので、別のコミットで消した (f0ba1643)。
  - FontPreview のものは `@font-face` なので、包んだ。
- ビルドを見ると、Monaco の CSS だけがレイヤーの外に出る。Monaco は自分の JS の中から CSS を読むので、`src/vendor/` を通らないためである。全体の CSS に、エディタの DOM に効く規則は無い (`.monaco` を含むセレクタも、エディタの容器を祖先にとる要素セレクタも無い)。`global.css` に書いた。
- 番人をわざと壊して確かめた。leaflet の CSS を直接読む形に戻すと落ち、`<style>` のレイヤー名を崩しても落ちる。
- `pnpm test` は 167 ファイル / 1,653 件が通った。`tsc` と `eslint` も通った。
- 実画面は 19 画面 × 2 テーマで比べた。画面はエクスプローラ (広い幅と狭い幅)、Markdown の分割表示 (Monaco と katex)、コード、Excalidraw、X3D、DICOM、画像、音声、楽譜、写真、人物、場所 (leaflet)、ダッシュボード、設定、操作ログ、チャット。全要素の全プロパティを比べ、差は 0 だった。同じビルドを 2 回撮っても変わる 2 要素 (ダッシュボードの回転の途中、Excalidraw の Web フォントの届き方で幅が変わるボタン) は除いた。

### 段 2. 番人の土台

**✅ 2026-10-13**。

- `theme/__tests__/styleSites.ts` (テストが共有する部品): 要素ごとに、インラインの宣言と、付いているモジュールのクラスの規則を返す。モジュールはインラインと同じ順位なので、「インラインがクラスを潰していないか」を見る検査は両方を読む。
  - `styleConventions` (`:hover`・`@media` を潰す、クラスと同じ値、登録クラスの書き直し) をこれに載せ替え、全体の CSS の解析からモジュールを外した。
  - `viewerColors` (生の色はモジュールも持ち主の `.tsx` の分として数える。面と文字色の取り合わせは要素の実効の宣言で見る)、`focusVisible` (モジュールの `outline: none` には `/* no-outline: … */` が要る)、`paperFrameFill` (モジュールのクラスが高さを言えばよい) も同じ。
  - `dimensionScale` のインラインの件数の下限は、移すほど減って崩れるので、CSS との合計にした。インラインの読み取りが働いていることは、固定の例で確かめる。
- `theme/__tests__/cssModules.test.ts` (新しい番人)。
  - `Foo.tsx` は `./Foo.module.css` を `styles` で読む。
  - `styles.x` は定義があり、定義は使われる。クラス名は camelCase。
  - 規則は自分のクラスで終わる。`!important`・ID・`:hover` は使わない (`:hover` は代わりのホバーの除外の一覧にモジュールの名前を載せられないため)。`@media` は全体の CSS と同じ書き方にする。
  - 移せるリテラルは `inlineStyleBaseline.json` に載ったファイルにしか残せない。数は減るだけで、0 になったら一覧から消す。「移せる」の判定はコドモッドと同じ規則で、両者の数がファイルごとにちょうど一致することを確かめた。
- 判定を揃える途中で、コドモッドの穴を 1 つ直した。`style={{ fontFamily, fontSize: … }}` の省略記法 (`fontFamily`) を重なりの判定から落としていたので、15 宣言を誤って移すところだった。
- 値の正規化を React と同じにしたら、前の検査が見落としていた重複が 10 か所見つかった。インラインの `minWidth: 0` で、付いているクラスが同じ値を言っていたもの (前の検査は数値の `0` を `0px` と読んでいた)。消した。
- モジュールを読む道筋は、違反を詰め込んだ使い捨ての部品とモジュールを置いて確かめた。12 種類の違反が、それぞれの検査で落ちた。
- `pnpm test` は 168 ファイル / 1,663 件が通った。

### 段 3. 試し (Dashboard)

**✅ 2026-10-13**。

- 道具 (scratchpad の `mig/`):
  - `scan.cjs` で一覧を作る。
  - 名前は下位のエージェントが付ける。手引きは `mig/NAMING.md` で、役割で名付け、同じ役割で同じ宣言なら同じ名前にし、宣言が同じでも役割が違えば分ける。
  - `checknames.cjs` で名前の対応を確かめる (全部に名前があり、同じ名前は同じ宣言)。
  - `apply.cjs` で書き換え、`verify.cjs` で HEAD と要素ごとに比べる。
- Dashboard は 208 要素、170 クラス、784 宣言を移した。2,007 行 → 1,757 行、モジュールは 1,178 行。名前の例: `queueCard`・`queueCardHeader`・`runningTaskTarget`・`shareRow`・`shareToken`・`poolUsageBar`。
- 宣言の後ろのコメント (`// indigo border` など) は、CSS の宣言の上に移る。`className` が三項のときは、テンプレートの後ろに足す。
- `verify.cjs` の差は 0 だった。`pnpm test` (1,663 件)・`tsc`・`eslint` も通った。
- 実画面は、ダッシュボードの全セクションにデータが入る模擬 (`snap/mocks/dashboard.mjs`) で比べた。1,025 要素 × 2 テーマで、計算済みスタイルの差は 0 だった。模擬は 2 回撮っても一致する。前に揺れとして除いていた要素も、データが入ると揺れないので、除外から外した。

### 段 4. ダッシュボードの残り・設定・構成・操作ログ

**✅ 2026-10-13**。

- 移したのは BenchmarkCard・StorageTreemap・Settings・EnableSmbModal・UnifiedConfigForm・BackendAccessFields・ExternalServicesSection・LogViewer。313 要素・1,187 宣言を 260 クラスにした。
- `verify.cjs` の差は 0 だった。`pnpm test`・`tsc`・`eslint` も通った (lint の 15 件は、もとからある `any` の警告)。
- 実画面は、データの入ったダッシュボード (1,025 要素)、設定 (管理者の構成フォームの全部が出る、1,050 要素)、SMB のモーダル、初回設定、操作ログで比べた。どれも 2 テーマで差は 0 だった。模擬は `snap/mocks/admin.mjs`。
  - 設定の速度の表示は、計測が失敗すると `navigator.connection.downlink` を出し、その値は起動ごとに変わる。模擬は計測に一定の応答を返す。
- 比べる道具に正規化を 1 つ足した。本番ビルドの圧縮は、グラデーションの最初の色の `0%` と最後の色の `100%` を省く。位置を書かない最初の色は 0%、最後の色は 100% に置かれる (CSS Images 3) ので、描画は同じである。インラインはこの位置を書いたまま残るので、計算済みの値の書き方だけが変わる (ツリーマップのラベルの帯の 60 か所)。

### 段 5. 写真

**✅ 2026-10-13**。

- 写真の 16 ファイル (PeopleWorkspace・PhotoExplorer・AlbumsView・AlbumShareModal・PhotoFilterBar・PhotoDatePicker・PlacesView・MapAreaPicker・PhotoMap・PersonMergeModal・DuplicateDeleteModal ほか) を移した。400 要素・1,840 宣言を 383 クラスにした。名前の例: `personTile`・`dropFolderBadge`・`dateBar`・`calendarPopover`・`placeCard`。
- `verify.cjs` の差は 0 だった。`pnpm test`・`tsc`・`eslint` も通った。
- 検証の道具の誤検出を 1 つ直した。属性の中の JSX (`fallback={<ImageIcon style={…} />}`) を書き換えると、外側の要素の「その他の属性」が違うと出ていた。内側の要素は別に照合されるので、属性の中の JSX は伏せて比べる。
- 実画面は 25 画面で比べた (`snap/mocks/photos.mjs`)。比べた状態は次のとおり。どれも 2 テーマで差は 0 だった。
  - タイムライン、選択とツールバー
  - アルバムの一覧・詳細・選ぶダイアログ・共有のダイアログ
  - 人物の一覧・フォルダ・ドラッグ中・結合、人物のページ・結合のダイアログ
  - 検索とメニュー、日付の選び方 3 種、地図の範囲の選び方
  - 重複の削除、場所の一覧と詳細、空の状態
- 撮影の台本の 1 つが、落とし込み先の印をインラインの値 (`style*="translate(-50%, -65%)"`) で探していた。移行の後はクラスに移るので見つからない。印の中のアイコンで探す形に直した。
- 撮影の台本を作る途中で、移行とは別のことが 2 つ分かった。
  - `visiblePeople.map(renderPersonTile)` は map の添字を `sourceGroupId` に渡してしまう。そのため、フォルダに入っていない人物を別の人物や顔へドラッグできない。別のコミットで直した。
  - `PeopleWorkspace.tsx` の `RelationshipsView` と `FaceOrganizer` は export されているが、どこからも描かれていない。

### 段 6. チャット

**✅ 2026-10-13**。

- 移したのは AIChat・ToolTraceView・PresentedFiles・MessageAttachments・ComposerAttachments。136 要素・632 宣言を 133 クラスにした。名前の例: `capabilityGuide`・`messageBubble`・`operationCard`・`todoIconInProgress`・`chipThumbnail`。
- 段 5〜9 の名前付けは、手引き `mig/NAMING.md` を渡した下位のエージェントが並行して行った。適用と検証は段ごとに行い、コミットも段ごとに分けた。
- `verify.cjs` の差は 0 だった。`pnpm test`・`tsc`・`eslint` も通った。
- 実画面は、保存された会話を模擬した 11 画面で比べた (`snap/mocks/chat.mjs`)。比べた状態は次のとおり。どれも 2 テーマで差は 0 だった。
  - 機能の案内、Markdown の答え、数式、詳細の JSON
  - todo・思考・ツールの記録・承認待ちの操作・下位のエージェント
  - ffmpeg・yt-dlp・画像検索
  - 提示されたファイル、添付、入力欄の添付
  - 流れている途中の 2 状態、スマホの幅
- 前からあった `chat` の撮影は、模擬の形が違っていてエラー画面を撮っていたので外した。

### 段 7. エクスプローラ本体

**✅ 2026-10-13**。

- `FileExplorer/` のビューア以外の 29 ファイルを移した。対象は一覧・格子・パンくず・ツールバー・メニュー・詳細欄・共有と公開と ACL の欄・モーダル 11 種・全画面プレビューの枠・メディア情報のシート・拡大画像。721 要素・3,131 宣言を 621 クラスにした。名前の例: `draftNameInput`・`shareRow`・`saveAndCloseButton`・`ocrRegion`・`touchDragGhost`。
- 道具は、`className` が同じファイルの文字列の `const` を指すとき (`className={cardClassName}`) も足し込めるようにした。
- `verify.cjs` の差は 0 だった。`pnpm test`・`tsc`・`eslint` も通った。
- 実画面は 34 画面で比べた (`snap/mocks/explorer.mjs`)。比べた状態は次のとおり。どれも 2 テーマで差は 0 だった。
  - 一覧・メニュー・格子と下書き・複数選択・空のフォルダ・右クリックのメニュー
  - 詳細欄 (写真・読み込み中・動画・公開・フォルダ)
  - 名前の変更の衝突・移動・共有・公開・ACL・衝突・変換・高解像度化・AI インデックス・Utaformatix・閉じる確認
  - プレビューのメディア情報・OCR
  - スマホの複数選択・並べ替え・詳細・スワイプ・ドラッグ
- 撮影の台本を作る途中で、`Sidebar/SidebarPreview.tsx` がどこからも読まれていないことを確かめた (前から分かっていたこと)。サイドバーの外の `PublishSection` も、公開のモーダルからしか描かれない。

### 段 8. ビューア

**✅ 2026-10-14**。

- `FileExplorer/Viewers/` の 94 ファイルを移した。1,341 要素・4,100 宣言を 1,234 クラスにした。名前の例: `pianoKey`・`transportBar`・`residueLine`・`stabilityLegend`・`boardStage`・`viewerStage`。3D の 3 つのビューアは、同じ部分に同じ名前 (`viewerStage`・`sceneMount`・`resetPlate`) を使っている。
- 道具は、`className` が文字列の表を引く形 (`className={lineClass[kind]}`、`Record<…, string>` の定数) も足し込めるようにした。
- PcapPreview で、`off-scale:` の注記が `style` の 1 行上にあって CSS に運ばれていなかった 1 か所を、手で宣言の上に移した。
- `verify.cjs` の差は 0 だった。`pnpm test`・`tsc`・`eslint` も通った。
- 実画面は、ビューアの見本ファイルを作って開く 148 画面で比べた。どれも 2 テーマで差は 0 だった。
  - A 組 29 画面 (`snap/mocks/viewers-a.mjs`): MIDI・音声・トラッカー・VOCALOID・動画・字幕パネル・PSD/XCF・各種画像形式・エミュレータの枠
  - B 組 50 画面 (`viewers-b.mjs`): 書庫・テキストの表示の各ペイン・エディタの部品・SQLite・バイナリ・HAR・ノートブック・Parquet・plist・メール・予定と連絡先・証明書・電子書籍・プレイリスト・Torrent・gzip・フォント・PDF・DjVu・Office の枠
  - C 組 69 画面 (`viewers-c.mjs`): Vensim・配列・地図・pcap・FITS・NIfTI・GDS・分子・Touchstone・KiCad/EAGLE・xschem・エディタに載る各種のビュー・V86・MMD・漫画・VCD・Gerber・EDF・3D と CAD
  - 撮影の揺れで差が出た漫画ビューアの 1 枚は、ホバーの位置によるものだった。撮り直すと 4 回とも差は 0 だった。
- iframe・shadow DOM の中 (PDF の中身、EPUB の章、メールの本文など) は撮れない。外側の枠だけを比べた。
- 撮影の台本を作る途中で、移行とは別の不具合が 3 つ分かった。
  - MpegtsPlayer は、worker に相対 URL を渡していて、.flv/.m2ts/.mts が必ず失敗する
  - PlaylistPreview の手元の HLS は、blob の目録の中のルート相対 URL を hls.js が解決できず、再生できない
  - VideoPlayer は、源の URL があとから解決されると再生時間を 0 に戻し、「0:00」のまま残ることがある
  - あわせて、`Sidebar/SidebarPreview.tsx` がどこからも読まれていないことと、`.csv` が Office のビューアで開くことも確かめた

### 段 9. 残り (共有ページ・アプリの枠・共通の部品)

**✅ 2026-10-14**。

- 移したのは SharedView・Sidebar・SetupWizard・BackendOffline・JobMonitoringWidget・PrivateAppShell・ShortcutHelp・ConfirmDialog・ErrorBoundary・NestedModalShell。161 要素・715 宣言を 151 クラスにした。名前の例: `passwordCard`・`pageTab`・`selectionAction`・`userMenuPopover`・`offlineCard`。
- 理由の注記 (`// no-outline:`) が `style` 属性の 1 行上に書かれていた所は、道具が CSS に運ばない。宣言の直前のコメントだけを運ぶからである。SharedView の 1 か所は手で CSS の宣言の上に移した (段 8 の PcapPreview の `off-scale:` も同じ)。
- `verify.cjs` の差は 0 だった。`pnpm test`・`tsc`・`eslint` も通った。
- 実画面は 16 画面で比べた (`snap/mocks/misc.mjs`)。比べた状態は次のとおり。どれも 2 テーマで差は 0 だった。
  - 共有ページの読み込み中・エラー・パスワード・画像 1 枚・フォルダ・ファイル一覧・プレビュー・スマホ 2 種
  - 削除の確認、ジョブの小窓の開いた状態と閉じた状態、ショートカットの一覧
  - バックエンド停止の画面と再試行中、エラーの受け止め画面
- サイドバー・初回設定・アプリの枠・入れ子のモーダルの殻は、ほかの段の画面にも出ていて、そこでも差は 0 だった。

### 段 10. 文字列 2 つの三項を状態のクラスに

**✅ 2026-10-14**。

- `color: active ? 'A' : 'B'` のような、2 つのリテラル (または片方が `undefined`) から選ぶ三項を、状態のクラスにした。要素の `className` に `${active ? styles.tabActive : styles.tabIdle}` を足し、モジュールに 2 つのクラスを書く。
  - 片方が `undefined` なら、クラスは 1 つだけにする (`${cond ? styles.x : ''}`)。
  - 同じ条件の宣言は 1 組のクラスにまとめる。
  - 偽の側を共有の基本のクラスに足す形は採らなかった。同じクラスを使うほかの要素にまで効いてしまうためである。
- 94 ファイル、285 要素、305 の条件を、545 の状態のクラスにした。名前は役割と状態で付けた (`queueStateDotRunning`・`slotRowYielded`・`languageButtonSelected`・`shellCompact`/`shellRegular`)。手引きは `mig/NAMING-STATE.md`、道具は `mig/tern.cjs`。
- 入れ子の三項 19 と、インラインに残るほかの宣言と重なる三項 20 は、段 11 に回した。
- 道具の不具合を 2 つ直した。
  - `className` が無く、インラインも全部移る要素で、`className` の差し込みと `style` の削除が重なり、要素が壊れていた。このとき `style` 属性を `className` で置き換えるようにした。`verify.cjs` が 3 ファイルで要素のタグの違いとして拾った。
  - `animation: pulse 1.5s infinite` が、`global()` で包まれずに状態のクラスに移っていた。モジュールが名前を書き換えると、点滅が止まる。包む処理を足し、番人 (`cssModules.test.ts`) にも「モジュールの `animation` が全体の `@keyframes` を指すなら `global()` で包む」を足した。わざと外すと落ちることを確かめた。
- `verify.cjs` を広げた。
  - HEAD の側のモジュールのクラスも、HEAD の版の CSS で解決する。
  - 前の三項と後の `cond ? styles.on : styles.off` を、条件の文字列で対応させる。
- 意図して変えたのは 1 か所。パンくずのボタンは、ドロップ先でないときの `outline: 'none'` が、キーボードの焦点の輪まで消していた。理由の注記を書ける意図は無かったので、状態のクラスから `outline: none` を外した。焦点が無いときの見た目は変わらない (ボタンの既定も輪なし)。キーボードで焦点が来たときだけ、全体の `:focus-visible` の輪が出る。前の検査は文字列 1 つの `outline: 'none'` しか見ておらず、三項の枝は見逃していた。
- `pnpm test` (1,664 件)・`tsc`・`eslint` が通った。
- 実画面は全 252 画面 × 2 テーマで、段 9 のビルドと比べた。差が出たのは 4 画面で、撮り直すとどれも揺れだった。
  - ACL エディタの操作の途中・カードの縮小アニメーション・サムネイルの読み込み: 撮り直すと 2 回とも差は 0
  - VOCALOID の音源の初期化の失敗の表示: 同じビルドどうしでも出たり出なかったりする

### 段 11a. 重なりの判定の誤りと、定数のスタイル

**✅ 2026-10-14**。

- 移す道具と番人 (`cssModules.test.ts`) は、同じ要素でインラインに残る宣言と「重なる」宣言を移さない。その判定が、互いを変えない組まで重なると見ていた。名前の頭が同じなら重なる、という規則だったためである。次の組を外した。道具 (`mig/lib.cjs`) と番人は同じ規則を持つ。
  - `border`・`border-top` などと、角の丸み (`border-radius`・`border-top-left-radius` など)。`border` の一括指定は丸みを変えない
  - `flex` と `flex-direction`・`flex-wrap`・`flex-flow`。`flex` は伸び縮みと基準の大きさだけを持つ
  - `overflow` と `overflow-wrap`
  - `outline` と `outline-offset`
  - `grid` と `grid-row`・`grid-column`・`grid-area`
- 残りの分類で、この誤りが一番多かった。`border` を状態で計算し、丸みは固定、という要素が多く、丸みが移せずに残っていた。
- 同じファイルの中の、値が全部リテラルの定数のスタイル (`const num = { textAlign: 'right', … }` を `style={num}` や `{ ...panelStyle, … }` で使うもの) を、使う所に展開した (`mig/expand.cjs`)。11 ファイルの 12 個、51 か所。展開すると静的な段の道具で移せる。
  - 道具は定数の前のコメントまで一緒に消していた。消えたコメント 5 か所は手で CSS の宣言の上に移した。ShortcutHelp では、消えたのは定数ではなく部品の説明だったので元に戻した。
- そのうえで静的な段をもう一巡した。34 ファイル・100 要素・292 宣言。
  - 51 要素は、要素が既に持つ役割のクラスに宣言を足した (例: `personTile` に `border-radius`)。足すのは、そのクラスを持つ要素がみな同じ宣言を移すときで、モジュールのほかのクラスがその性質を書いていないときに限る (`mig/mergeprop.cjs` が確かめ、`apply.cjs` の `joins` で足す)。丸み 1 行のために `…Frame` という別のクラスを作るより、役割のクラス 1 つにまとまる方がよい。
  - 残りは新しいクラスにした (`numericCell`・`fieldLabel`・`listPanel`・`detailPanel`・`turnZoneLeft`/`Right` など)。
- 手で直したもの:
  - 2 つのショートカットの一覧が同じキーの見た目を別々の定数で持ち、「ずれると不具合に見える」と注記していた。共有の部品 `shortcuts/KeyChip.tsx` (と `KeyChip.module.css`) 1 つにした。
  - 字幕パネルの「文字起こしが無い」と「読めない」は同じ静かなカードなので、クラス 1 つ (`notice`) にした。
  - 配列のビューアの特徴の表で、3 種のセルが同じ `vertical-align: middle` を持っていた。`featureCell` を全部のセルに付け、位置と要約のセルには幅などのクラス (`featureLocation`・`featureSummary`) を重ねた。
  - チャットの提示ファイルの 4 か所は、はみ出しを … で切る 3 宣言を共有のクラス `ui-text-ellipsis` と同じ値で持っていたので、それを付けた。
- 道具の直し:
  - `apply.cjs` は、名前がモジュールに既にあるとき、TSX を書き換えた後で止まっていた。先に確かめて、何も書かずに止まる。同じ宣言のクラスなら使い回す。
  - `verify.cjs` は、HEAD の側の定数を展開してから比べる。HEAD の側に既にある状態のクラス (段 10) も数に入れる。
- `verify.cjs` の差は、手で直した上の 2 か所 (`ui-text-ellipsis`・`KeyChip`) だけだった。`tsc`・`eslint`・`pnpm test` (1,664 件) が通った。`pnpm test` は全画面の比較の Chrome と同時に流したため 2 件が 5 秒の上限を超えた。その 2 ファイルを単独で流し直すと通った。
- 全画面の比較 (252 画面 × 2 テーマ) で、HEAD (段 10 の後の修正まで) と比べた。両方とも 504 枚そろい、差が出たのは 2 枚で、どちらも前から出ている揺れだった。
  - SMB 設定: 重ねるスクロールバーのつまみが消える途中で撮れた
  - VOCALOID: 音源の初期化の失敗の表示が、同じビルドどうしでも出たり出なかったりする
  - 1 回目に差が出た 5 画面 (ACL エディタの操作の途中・公開のモーダルの期限のボタン・名前の衝突の入力欄の遷移・OCR の詳細の読み込み・公開完了のアニメーション) は、撮り直すとどれも差は 0 だった。どれも 11a が触っていないファイルの画面である。
- 比較の途中で、ルートのディスク (938GB) が満杯になった。撮影の結果が 1 回の全画面の比較で 6GB ほどあり、前の段の分 (67GB) を残していたためである。前の段の撮影を消し、満杯で落ちた画面を撮り直した。これからは、比べ終わった撮影の画像は消す。
- 撮影の台本の 2 つ (`vwa-mpegts`・`vwb-hls`) は、直す前の失敗の表示 (`NetworkError`・`fragLoadError`) を待っていて、直した後は必ず時間切れになっていた。動画のメタデータを読み終えるのを待つように直した。

### 段 11b〜11d. 部品・状態の二巡目・手で直したもの

**✅ 2026-10-14**。

3 つは同じファイルに重なって入ったので、1 つのコミットにまとめた。50 の部品 (`.tsx`) と、そのモジュールを変えた。

**11b. 部品へのリテラル**

- `SmartThumbnailImage` と `DeferredThumbnailImage` は、`className` と `style` をそのまま 1 つの `<img>` に渡し、自分ではインラインを書かない。この 2 つに渡すリテラルは、素の要素に書いたものと同じに扱える。道具 (`mig/lib.cjs` の `PASS_THROUGH`) をそう広げ、写真とメディア情報の 10 か所を移した。`DeferredThumbnailImage` には `className` を足し、使われなくなった `style` を消した。
- `PlaybackToggleButton` は `className` を受け取る。呼ぶ側の `flexShrink: 0` と、部品の中の `aspectRatio: 1` は、共有のクラス `.ui-playback-toggle` と同じ値だったので消した。使われなくなった `style` も消した。
- `VerticalResetSlider` は自分のモジュールを持ち、幅は `width` で受け取る (呼ぶ側のクラスで上書きさせると、2 つのモジュールの読み込み順で勝ち負けが決まるため)。無効のときに薄くする宣言は部品の無効の状態に入れた (使うのはイコライザーだけで、無効にする所も同じ)。効いていなかった `writing-mode: bt-lr` (古い IE の値) は消した。
- `SvgMarkupGroup` は props を `<g>` にそのまま渡すので、そのまま `className` を渡した。
- `TranscriptPanel` は、土台のスタイルを作る関数をクラスを返す関数にした (置き場所・種類・詰めた表示で決まる固定の値)。呼ぶ側の配置は、固定の部分を `className`、計算する部分 (`bottom` など) を `style` で渡す。字幕の重ね表示も同じ形 (`subtitleClassName`) にした。

**11c. 状態の段の二巡目**

- 状態の段の道具は、`motion.*` の要素を丸ごと避けていた。静的な段の道具と同じく、framer-motion が動かす性質 (`transform`・`opacity` とアニメーションの props に名前の出るもの) だけを避けるようにした。
- 28 要素・29 の条件のうち 17 は、同じ条件の状態のクラスを要素が既に持っていた。新しいクラスを作らず、そのクラスに宣言を足した (`tern.cjs` の `joins`。そのクラスを持つ要素がみな同じ宣言を移し、同じ要素のほかのクラスが重なる性質を書いていないときだけ)。残りの 12 は新しい組にした (`messageRowAssistant`/`User`・`cardFocused`/`Unfocused`・`toolbarDockRight`/`Centered` など)。
- 道具は三項の上のコメントを CSS に運ばない。ダッシュボードの構成図のノードの 1 か所 (重要なノードを塗りでなく枠と光彩で示す理由) を手で運んだ。

**11d. 手で直したもの**

- 関数で作るスタイル:
  - `FileIcon` の `iconStyle('#dea584')` は、固定の色を関数に通していただけだった。種類ごとのクラス (`rust`・`python`・`spreadsheet` など 43) にした。
  - `MediaInfoSheet` の顔のメニューのボタン、`VensimPreview` の役割の札・メッセージ・選ぶ札は、クラスにした。Vensim の役割の色は図と同じ色 (描画のデータ) なので、文字の色だけをインラインで渡し、枠は `currentColor` で文字の色に従わせた。
- 定数とスプレッド:
  - `aiIndexUtils` の定数のスタイル (行数の打ち切り・等幅の欄・単位の種類ごとの色の表) は、`aiIndexUtils.module.css` にした。種類ごとの色は、カードの根に付けるクラスがカスタムプロパティ (`--unit-border`・`--unit-soft`・`--unit-ink`) を決め、カード・札・欄の規則がそれを読む。番人の規則 1 (`Foo.tsx` は `./Foo.module.css` だけを読む) に合わせ、共有のクラスは `aiIndexUtils.tsx` がクラス名として書き出す。
  - pcap のパケット一覧のセルは、行の高さ (仮想の一覧がスクロールに使う数) を `--pcap-row-h` で受け取る。数の出所は JS の 1 か所のままである。
  - 設定の「親のスイッチが切れているときに薄くする」スプレッド 4 か所は、状態のクラスにした。
  - `NestedModalShell` の `contentStyle`・`bodyStyle` は、どこからも渡されていない props だった。消して、固定の宣言をクラスにした。
- 入れ子の三項: 日付の選択の日・月・年のボタン、写真の人物の札のカーソル、ツールの進み具合のバー、性能のメーター、トレースのノード、ディスクの使用率のバー、保存ボタンを、2 状態の組から 3 状態のクラスにした。性能のメーターは、段の色を `--tier-color` で渡し、光彩の `color-mix` もクラスに入れた。
- 共有の語彙と同じ値を持っていたもの: `.media-info-inline__content` (メディア情報の内側の縦並び 5 宣言) と同じインラインは消した。
- 番人が拾ったもの:
  - ファイルの格子のカードの `outline: none` は、焦点の番人の例外の一覧に無い新しい例外になった。カードは焦点を取らないので、既定と同じで効いていない。消した。
  - `aiIndexUtils.tsx` で、`FIELD_MONO_CLASS = styles.fieldMono` のように大文字で始まる名前に式を入れると、react-refresh の規則が部品の書き出しと見なし、ほかの書き出しを全部とがめた。小文字始まり (`fieldMonoClass`) にした。
- 重なりの判定をもう 1 つ直した。`transform` と `perspective` は一括指定ではなく、`-origin` などを変えない。`border` も表の `border-collapse`・`border-spacing` を変えない。これで移せるようになった `transform-origin` 2 か所を、要素の役割のクラスに足した。
- 全画面の比較に入っていなかった 2 つの状態の撮影を足した (`vwa-video-skip`: 動画のダブルタップの送り表示。消すタイマーを止めてから撮る / `ex-preview-face-menu`: メディア情報の顔のメニュー)。

**確認**

- `tsc`・`eslint` (エラー 0)・`pnpm test` (1,667 件) が通った。`verify.cjs` の差は、関数・スプレッド・入れ子の三項を手で直した所 (道具が追えない形) だけで、その所は差分を読んで確かめた。
- 全画面の比較 (254 画面 × 2 テーマ) で、段 11a のコミットと比べた。両方とも 508 枚そろった。
  - 本物の差は 1 つだった。pcap の詳細で、16 進表示を囲む箱に付けた新しいクラス `.hexPane` が、同じモジュールに既にあった中の 16 進表示の `.hexPane` と名前がぶつかり、2 つの規則が混ざって、広い幅で木の欄が 664px から 3,169px に広がっていた。手で CSS を書くときに既存の名前を確かめていなかった。`hexColumn` に改名すると差は 0 になった。同じクラスを 2 回定義しない検査を、段 13 の番人に足す。
  - ほかの差は揺れだった。撮り直すと、ACL エディタ・SMB 設定のつまみ・共有ページのサムネイル・MIDI のヘッダの UTAU 系のアイコン (比較用のビルドに画像が無く、読み込みの失敗が届く前か後かで幅が変わる) は差が 0 になった。顔のメニューの位置の 0.022px の差は、前のビルドどうし・後のビルドどうしでも撮るたびに出たり出なかったりした。
  - 撮影の台本の Gerber の層の表示は、層の `<g>` をインラインの `mix-blend-mode` で探していたので、クラスに移した後は見つからなかった。構造で探すように直した。

### 段 11e. インラインに残るもの

**✅ 2026-10-14**。

- インラインの `style` は、移行前の 3,560 か所から 213 か所になった。残りは次のどちらかで、番人 (`cssModules.test.ts`) と同じ規則の分類 (`mig/remaining.cjs`) で確かめた。
  - 描くたびに計算する値: 位置・大きさ・変形 (仮想の一覧の行、ズーム、読み出しの位置、パネルの `bottom`)、描画のデータの色 (系列の色・ルールの色・図の色)、計算するカスタムプロパティ (`--row-base`・`--tier-color`・基板の色)、呼ぶ側から渡される `style` をそのまま渡す部品 (`PhotoThumbnails`・`ZoomableImage`・`TranscriptPanel`)
  - framer-motion が持つ値: アニメーションする要素の `opacity` (ダッシュボードの 2 か所) と、`transform-origin` (画像のズームの 1 か所)。framer-motion は `transform` を自分で組み立て、`animate` に書いた値をインラインで上書きするので、クラスに移すと勝ち負けが変わりうる。
- 計算した値と重なるためにリテラルを残したものは、0 になった (段 10 の時点で 23)。

### 段 12. 部品の `<style>` をなくす

**✅ 2026-10-14**。

部品が描いていた `<style>` は 5 つだった (表の「4」は書いた時点の数え違い)。中身ごとに行き先を決めた。部品は `<style>` を 1 つも描かない。

- **外のライブラリが作る DOM の外皮** (Leaflet の 2 つの地図、DICOM の dwv): 部品の隣の `Foo.skin.css` にした。中身は `@layer global { … }` の 1 つだけで、ライブラリの CSS (`vendor/leaflet.css`) の後に読む。レイヤーの中では、今までどおり詳細度と順序で Leaflet の規則と競う。CSS Modules にはできない。モジュールの規則は自分の要素しか塗れない (番人の規則 3) し、Leaflet の要素は自分のものではない。
  - 地図の 2 つは、同じ暗い外皮を別々の文字列で持っていた。外皮 1 つ (`Photos/photoMap.skin.css`) にまとめ、2 つの地図の器は同じクラス `photo-map-skin` を付ける。器の上の「地図のタイルが無い」案内も 1 つのクラスにした。
  - マーカーの大きさは JS の定数 `MARKER_SIZE` から、器にカスタムプロパティ `--photo-map-marker-size` で渡す。Leaflet の `iconSize` と箱の大きさが同じ 1 つの数から決まる。このインラインが 1 つ増え、インラインの `style` は 214 か所になった。
  - マーカーの `:hover` もモジュールでは書けない (モジュールの `:hover` は禁止。共有の語彙の淡い色と重なるため)。これも外皮に置いた理由の 1 つである。
- **V86 の `iframe:focus { outline: none }`**: 全体の規則として書かれていて、仮想マシンを開いている間、アプリの全部の iframe から焦点の輪を消していた。自分の `.machineFrame:focus` に絞り、モジュールに移した。焦点の番人の例外 (「キー入力を受けるためだけに焦点を取る器」) に足した。
- **フォントのプレビューの `@font-face`**: ファイルごとに URL が変わるので、`<style>` をやめてブラウザの FontFace API で登録する (`document.fonts.add`、外すときに `delete`)。読めないフォントは、今までどおり見本が代わりの書体のまま残る。
- 共同編集のカーソルの色を `document.head` に入れる `<style>` は残した。y-monaco が人ごとに付けるクラスに、人ごとの色を当てるもので、実行時にしか作れない。Monaco 自身の CSS と同じくレイヤーの外にある。`global.css` に書いた。
- 番人:
  - レイヤーの番人 (`cssLayers.test.ts`): `.skin.css` は部品の隣にあり、中身が `@layer global` の 1 ブロックだけで、隣の部品が読んでいること。部品が `<style>` を描かないこと (前の「`<style>` の中身はレイヤーに入っている」を置き換えた)。
  - 寸法の番人が外皮も読むようになった。12px と 999px の丸みは段階 (`--radius-3`・`--radius-pill`) に替え、段階に無い 4 つ (件数の札の 5px・11px・800、写真の 9px の丸み) には理由を書いた。
  - 使われていないクラスの番人は、外のライブラリが作る DOM の中を「外部の範囲」として扱う (`photo-map-skin`・`dwv-dicom-layerGroup`)。
  - 色の番人は外皮のシートも読む。地図の色の例外は `PhotoMap.tsx` からシートへ移した。範囲選択の部品は、地図の上に浮かぶ件数の札の色がモジュールにあるので、例外を残した。
- 撮影の台本の地図の範囲選択は、器の古いクラス名 (`photo-map-picker`) で地図を探していた。前後どちらのビルドでも見つかる書き方にした。
- 段 11 のビルドと比べた。地図 (場所の一覧・場所の詳細・範囲選択・検索のメニュー)・DICOM・V86 の 2 つ・フォント 2 つの 10 場面 × 2 テーマで、計算済みスタイルの差は 0 だった。フォントが読み込まれて見本が描かれること、地図のマーカーが 54px の四角で件数の札が付くことは、画像でも確かめた。

### 段 13. 番人の最終形と記録

**✅ 2026-10-14**。

- `cssModules.test.ts` を最終形にした。
  - `style` に残してはいけないものを広げた: リテラルに加えて、リテラルだけの三項 (入れ子も)、同じファイルのリテラルだけの定数 (`style={X}`・`{ ...X }`)、`style={cond ? { リテラル } : undefined}`。中身をそのまま 1 つの要素に渡す部品も素の要素と同じに調べる。残してよいのは、計算した値と同じ要素で重なるものと、framer-motion が持つもの。検出器が本当に拾うことは、7 種類を並べた見本の TSX で確かめる (アプリが 0 件なのは、拾えていないからではないと分かる)。
  - 未移行のファイルの一覧 (`inlineStyleBaseline.json`) と、それを使う 4 つの検査は、一覧が空になったので消した。
  - 「1 つのクラスには平らな規則 (`.x { … }`) を 1 つだけ」を足した。段 11 で、新しいクラスが既にあるクラスと同じ名前になり、2 つの規則が黙って混ざった (pcap の `.hexPane`)。
- 140 桁を超える行を数え直した。`src` の `.ts`/`.tsx` で 1,128 行 (テストを除くと 989 行。2026-09-19 は同じ数え方で 1,345 行)。そのうち `style=` を含む行は 33 行で、長い行の原因だったインラインのスタイルは無くなった。いま長い行の主な形は、状態のクラスを並べた `className` のテンプレート (414 行) である。「長さそのものを目的に着手しない」判断はそのまま効くので、これは追わない。[frontend-structure-leftovers-2026-10-13.md](../../research/done/frontend-structure-leftovers-2026-10-13.md) の 10・33 を閉じ、残る 28 を [frontend-structure-leftovers-remaining-2026-10-14.md](../../research/open/frontend-structure-leftovers-remaining-2026-10-14.md) に分けた。
- 記録は [inline-style-to-css-modules-2026-10-14.md](../../prs/inline-style-to-css-modules-2026-10-14.md)。この計画と棚卸しは done へ移した。dev の実機の画面で見ていないことを [device-verification-pending-2026-10-13.md](../../research/open/device-verification-pending-2026-10-13.md) に足した。

### 段 3 以降の 1 段の手順

1. `scan.cjs` で一覧を作る。
2. 下位のエージェントにファイルを読ませ、要素ごとの名前を付けさせる。名前の対応は JSON で返させる。
3. `apply.cjs` で書き換える。
4. `verify.cjs`・`cascade.cjs`・`tsc`・`eslint` を通す。
5. 未移行の一覧からファイルを消し、`pnpm test` を通す。
6. 区切りごとに本番ビルドで計算済みスタイルを比べる。
7. ✅ を付けてコミットする。
