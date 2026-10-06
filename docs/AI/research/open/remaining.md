# 残課題

**この文書には未解決のものだけを置く。** 1 件直したらその節を削除し、要約はコミットメッセージに残す。
部分完了は見出しを `[~]` にして**残作業だけに本文を縮める**。`⏸` は理由付きの保留。
検証環境は `rag-system-dev` (`/mnt/rag`)。

## 番号の規約 (重要)

**番号は絶対に振り直さない。** コード中の 148 箇所 (2026-10-06) のコメントが `remaining.md <n>` を参照しており
(`grep -rn 'remaining\.md' apps scripts async-setup.sh`)、その多くは**既に解決して本文から消えた
項目**を指している。番号を再利用すると、それらのコメントが別の話を指すようになる。

番号は 2 つの名前空間に分かれている。

| 接頭辞 | 由来 | 例 |
| --- | --- | --- |
| 数字のみ | 個別監査 (VFS / AI・RAG / コード構造 / セキュリティ / フロントエンド) | `4`, `12`, `28` |
| `W-` 付き | 2026-09-12 の全体監査 | `W-1`, `W-3` |

## 索引

| 節 | 項目 |
| --- | --- |
| [VFS / ストレージ](#vfs--ストレージ) | [4](#-4-共有-writer-を長く握る書き込み) |
| [AI / RAG](#ai--rag) | [8](#-8-しきい値の調整余地-score_threshold) |
| [フロントエンド構造](#フロントエンド構造) | [28](#-28-巨大コンポーネントの残り-3-11) ・ [10](#---10-140-桁超の行が-1345-行-インラインスタイル由来) |
| [フロントエンド設計](#フロントエンド設計) | [33](#---33-ビューアの長い行-140-桁超-474-行) |


## 対象と規模 (2026-09-15 実測)

| | |
| --- | --- |
| `apps/backend-rs` | Rust 143 ファイル / 84,285 行 |
| `apps/frontend-web` | TS/TSX 94,805 行 |
| `apps/ai-worker` | Python 4,043 行 (うちテスト 1,166 行) |
| `async-setup.sh` | 3,801 行 / 設定 251 項目 |
| テスト | Rust 287 関数 / フロント 30 ファイル / CI あり ([ci.yml](../../../../.github/workflows/ci.yml)) |

---

## VFS / ストレージ

## [~] 4. 共有 writer を長く握る書き込み

SQLite の書き込み接続は `Database::writer()` の 1 本なので、誰かが長く握ると、FUSE のメタデータ書き込み (= マウント全体) がその分待つ。
`GET /system/stats` の `database` に、待ち (`writer_wait`)・握った時間 (`writer_hold`。取った行ごとの合計と最大を `longest_in_total` に上位 15)・背後のチェックポイント (`checkpoint`) が出る。

**2026-10-06 に dev で測った** (写真 767 枚の再インデックス中に、FUSE で 300 回の作成と削除を 20 秒ごと)。安い書き込み (1 行の FUSE 更新・タスクの完了) が 130〜250 ms 握ることがあり、原因は commit の中で走る SQLite の自動チェックポイントだった。チェックポイントを専用のスレッドに移して直した ([sqlite-writer-checkpoint-2026-10-06.md](../../prs/sqlite-writer-checkpoint-2026-10-06.md))。写真検索の全文インデックス (FTS5) のセグメントの併合も、書き込みの中から、上限付きの別の手順に移した ([sqlite-fts-merge-2026-10-06.md](../../prs/sqlite-fts-merge-2026-10-06.md))。FUSE の unlink のブロブの削除を専用のスレッドへ出し、監査ログを 1 本のスレッドでまとめて書くようにした ([fuse-removals-and-audit-batching-2026-10-06.md](../../prs/fuse-removals-and-audit-batching-2026-10-06.md))。直し方と進捗は [sqlite-writer-holds-2026-10-06.md](../../plan/done/sqlite-writer-holds-2026-10-06.md)。

**残り**:

- **FUSE の処理スレッドが 1 本**: FUSE の要求は 1 本のスレッドで順に処理されるので、1 つが遅いと、その後ろの要求が全部待つ。静止画 300 枚の複製の最中 (2026-10-06) は、`release` (100 ms 超が 104 回、最大 745 ms) と `create` (最大 907 ms) がスレッドを握り、その後ろで unlink が最大 764 ms 待った。カーネルの待ち行列 (`/sys/fs/fuse/connections/*/waiting`) に 2 件以上たまった秒が 65 回。`release` と `create` は書き込み接続の 1 行の書き込み (サイズ・inode の作成) を待っていた。再起動の直後 (たまったタスクの追いつき) にも同じ止まりが出る。
- **ディスクの待ちで伸びる 1 行の書き込み**: 取り込みの山では、1 行の書き込みが数百 ms 握る (inode の削除 647 ms・メディアのメタデータの `upsert` 457 ms・タスクの登録 476 ms)。背後のチェックポイントも 1 回に最大 2.6 秒かかる。dev の保存先は ext4 で使用率 95%、ホストのデスクトップと同じディスクなので、本番のディスクで同じかは分からない。
- **顔のクラスタの照合がクラスタの数に比例する**: `apply_index_result` は、顔 1 つごとに有効なクラスタの埋め込みを全部読んで比べる (書き込み接続を握ったまま)。今のクラスタ 176 個で顔 1 つ 0.12 ms。1 万個なら顔 1 つ約 7 ms、20 人の集合写真で 140 ms ほどになる見込み。今は長い書き込みの上位に入らない (方針の 2 は「行わない」にした)。
- **大量の取り込み**: 新しい写真を数千枚まとめて置く試験は、1 回目にホストのメモリを使い切って落ちた (サムネイル・キャプション・OCR が一斉に走り、そこにビルドと古いブラウザが重なった)。そのときの最初の 4 分 (詰まる前) で、unlink の p99 は約 7 ms → 90〜330 ms、`writer_wait` の最大は 0.8 秒。
  静止画 300 枚では 4 回測った (2026-10-06、空きメモリで止まる監視つき)。チェックポイントを外へ出した後は、unlink の p99 が最大 194 ms、`writer_wait` の最大 899 ms で、握った側の最大は FTS5 の更新 (994 ms)。FTS5 を直した後は、FTS5 の更新の最大が 330 ms、`writer_wait` の最大が 454 ms で、握った側の最大は `apply_index_result` (1,091 ms。その後の 2 回では再現しなかった)。unlink のブロブの削除を外へ出した後は、複製が終わった後の 5 分の unlink の最大が、直後の 1 回 (134 ms) の後は 42 ms 以下になった。複製の時間が 5.8〜59 秒とばらつき、ディスクの条件は揃っていない。数千枚は、監視つきで段階的に。
  なお、新しい写真の顔と CLIP は、同じ GPU のグループで RAG のキャプション (300 枚で 1 時間以上) が終わるまで進まなかった (グループの排他どおりの動き)。
- 測定の作成と削除そのものも、1 件ごとに監査ログと RAG のインデックスのタスクを作る (今回の書き込みの取得の大半)。

---

## セキュリティ

未解決は無い (最後の 17 は 2026-10-05 に閉じた。フロントの `pnpm audit --prod --audit-level high` は 0 件で、CI で失敗扱い)。

---

## AI / RAG

## [~] 8. しきい値の調整余地 (score_threshold)

既定値の複製 (前半) は 2026-10-05 に片付けた: `bootstrap/setup.rs` は `AppConfig::default()` から読み、
TS の `types/config.ts` と async-setup.sh の設定表は `common/app_config.rs` のテストが突き合わせる。

**残り (実データと利用者の判定が要る)**:

- Qdrant に `score_threshold` が無く常に `limit` 件返る (`grep -rn score_threshold` が 0 件)。
  加点 ([`"filename" => 0.18` など](../../../../apps/backend-rs/src/ai_chat/rag_search.rs#L1103)) は
  手調整の定数で dense_score 0〜1 の中では大きい。閾値と軽量 cross-encoder リランカの検討余地。
  実データで効果を測らないと閾値は決められない。
- 2026-10-05: 判定済みのクエリ集 (どの文書が当たりか) は、利用者の文書と探す目的を知らないと作れないので、
  エージェントだけでは進めない ([research-open-backlog-remaining-2026-10-05.md](../../plan/done/research-open-backlog-remaining-2026-10-05.md) の「決めたこと」)。

---

## バックエンド構造

未解決は無い (最後の W-19 は 2026-10-06 に閉じた。古いロゴの `branding.__root_backup/` はユーザーが消した)。

---


## フロントエンド構造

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

`Dashboard.tsx` 103 行 / `VensimPreview.tsx` 91 行 / `UnifiedConfigForm.tsx` 89 行ほか
(2026-09-16 実測。`awk 'length>140'` を `src/**/*.ts(x)` に当てた総数 1,716)。
**2026-09-16 に 1,368 から増えた**のは寸法トークン化の代償で、
`'14px'` (6 文字) が `'var(--text-3)'` (15 文字) になったため
([frontend-style-plan-2026-09-15.md](../../plan/done/frontend-style-plan-2026-09-15.md) 段 6)。
つまりこれは独立した問題ではなく `style={{}}` **3,132 箇所**の見え方
(2026-09-19 実測。段 3 で画面幅の三項が消えて 1,390 → 1,345)。

**先に決着がついていること (蒸し返さない)**:

- **インラインスタイルの全面 CSS 化はやらないと決めてある** (2026-09-10 の第 2 巡、下の
  [フロントエンド設計](#フロントエンド設計) 節の「決着済みの判断」/ [[component-class-vocabulary]])。
  **2026-09-19 に範囲を 1 つ外した**: 画面幅で値が変わる宣言と `@media` の相手は CSS に置く
  (同節参照)。それ以外の静的インラインは移さない。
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

## フロントエンド設計

**未実装のもの**と、**意図的に見送った判断とその理由** (再監査で蒸し返さないため)。

**到達点 (2026-09-19 実測)**: `pnpm lint` **0 error / 258 warning** (全て `no-explicit-any`、
baseline 55 ファイル内) ・ `pnpm test` **34 ファイル / 456 ケース全パス** (コンテナ内で実測) ・ 外部 CDN 実行時依存 0
(`src/` に `cdn.*` / `unpkg` / `esm.sh` の参照 0 件。EmulatorJS だけは 2026-09-13 まで実行時に
`cdn.emulatorjs.org` を読んでいた。`public/emulator.html` を vendoring 済みの
`public/emulatorjs/` に向け、ライブラリ自身が持つ CDN 経路 2 つも `fetch` /
`XMLHttpRequest.open` の差し替えで同ファイルから遮断した) ・
`/api/` リテラル / `axios` 直 import / 生 `fetch` 0 (ESLint で禁止) ・
未定義トークン参照 / 未定義 `className` / 潰れたホバー 0 (テストで固定) ・
`style={{` **3,132** 対 `className=` **1,626** ・ 3,000 行超のコンポーネントは 0 (上の 28。2026-09-29 に `AIChat.tsx` が 3,923 行で戻り、2026-10-05 に 2,811 行にした) ・
寸法はトークン 2 層 (段 + 役割) で、生の px は 0 (`dimensionScale.test.ts` が固定) ・
**画面幅で変わる塗りは class + `@media` の 1 機構** (`isMobile ? A : B` の `style` は 0、
`useIsMobile` の購読 8 は全部挙動) ・ `index.css` の `!important` は **0** (`important.test.ts` が固定) ・
**レイアウトが変わる条件は幅 2 (COMPACT 768 / WIDE 1024) + 高さ 1 (SHORT 480)**。
高さは「クロムを詰める」だけに使い、必ず `(max-width: 768px), (max-height: 480px)` の
1 条件として書く (2026-09-23 に追加。それまで幅 2 本だけで、横持ちの電話 844×390 には
どの幅規則も届かず、クロムが画面の 44〜51% を占めていた)。

**退行を止めている機構 (消さないこと)** — 新しい指摘を入れるときは、まずこの表のどれかで
機械的に捕まえられないかを見る (全ファイル 2026-09-14 に存在を確認):

| 機構 | 守っている不変条件 |
|---|---|
| `theme/__tests__/tokens.test.ts` | 全 `var(--x)` に書き手がいる / 両テーマが同じ集合を宣言 / 宣言した色は必ず参照される / **`:root` の非色トークン (役割・viewport・`--z-*`) も必ず参照される** (段は除外) / 二重宣言なし / `--z-*` に同値なし・宣言順が昇順 |
| `theme/__tests__/important.test.ts` | アプリの 3 スタイルシート (`index` / `viewers` / `widgets`) の `!important` は直前行に `/* important: 理由 */` が要る (今 0 件)。`markdown.css` は他人の Bootstrap クラスの打ち消し 64 個で、上限付きで除外 |
| `theme/__tests__/contrast.test.ts` | 文字と背景のトークン組み合わせのコントラスト (両テーマ、半透明は下地に合成して計算) |
| `theme/__tests__/styleConventions.test.ts` | インラインがクラスの `:hover` を潰していない / `className` に定義がある / **使い手のいない CSS ルールが無い** (逆向き) / **`@media` の宣言をインラインが潰していない** / **休息値が、それを絞り込む `@media` より後ろに無い** / **クラスが既に言っている値をインラインに書いていない** / **登録したクラス (`GUARDED_CLASSES` 10) の宣言を値ごとインラインで書き直していない** (opt-in。名前が部品・中身がユーティリティのクラスは判定不能なので登録制。宣言 3 つ未満は登録できない) / パーサ健全性 (JSX を TS のパーサで読む。正規表現版は「該当 0 件」と偽報告した。`style` 総数と `className` 併記数も下限で記録) |
| `theme/__tests__/dimensionScale.test.ts` | `font-size` / `border-radius` / `line-height` / `font-weight` / `gap` / `padding` / `margin` が**生の px ではなくトークン**で書かれている (`.tsx` と `.css` の両方、三項の分岐の中も) / index.css の宣言が階調 (字 10 12 14 16 20 24 32 / 角丸 0 4 8 12 16 24 / 余白 0 2 4 6 8 12 16 20 24 32 40 48 64 / 太さ 400 500 600 700 / 行間 1 1.2 1.5 1.7) とちょうど一致する / 役割トークン 8 つが両ブレークポイントで**段を指している** (生の値を指していない) / 段は 2px 以上離れている。例外は直前行に `off-scale: 理由` (今 4 箇所) |
| `theme/__tests__/breakpoints.test.ts` | レイアウトが変わる幅は 2 つ (`COMPACT` 768 / `WIDE` 1024) だけ、**高さは 1 つ (`SHORT` 480) だけで、必ず `COMPACT_CHROME` = `(max-width: 768px), (max-height: 480px)` の形で書かれている** (高さ単独の `@media` はクロム以外を巻き込むので不許可)。`@media` は custom property を読めないので数字は `breakpoints.ts` と index.css の 2 箇所に存在する — その一致を固定する / 役割トークンが COMPACT で切り替わる / アプリが所有しないフレーム (epub 本文など) は `off-scale: 理由` |
| `theme/__tests__/hoverFeedback.test.ts` | ホバーのフォールバックが在る / 触覚画面では効かない (`@media (hover: hover)`) / **既にホバーを持つクラスの除外リストがスタイルシートから再生成した集合と一致する** (漏れると二重掛け、余ると無反応) / 除外が `:where()` (詳細度 0) で書かれていて既存ルールを outrank しない / disabled は対象外 |
| `theme/__tests__/motionAndElevation.test.ts` | `transition` の秒数と曲線がトークン (`--duration-fast/base/slow` / `--ease-standard`)。`animation` の秒数と `linear` は対象外 (速さと等速は意思) / 中立色・単層・外向きの `box-shadow` が `--shadow-ambient/sm/md/lg`。色付きグロー・リング・inset・方向つきは対象外 / 影トークンが両テーマに宣言されている (手書きの影は `rgba(0,0,0,…)` でライトテーマに追従しない) |
| `theme/__tests__/focusVisible.test.ts` | `index.css` に要素セレクタの `:focus-visible` ルールが在る (消しても他に何も落ちないので) / インライン `outline: 'none'` は直前行に `// no-outline: 理由` が要る (理由付き 10 ファイルを明示列挙) |
| `locales/__tests__/translationKeys.test.ts` | 静的キーの en/ja 存在と両 catalog の一致 (現在 1,878 キー、差分 0) |
| `Viewers/__tests__/registry.test.ts` | 拡張子索引が旧来の線形走査と全既知拡張子で一致 (宣言漏れの検出) |
| `config/__tests__/externalServices.test.ts` | `FS_EXTERNAL_SERVICES` の正規化: `services` 無し (旧設定 / バックエンド既定) は全 on、明示 `false` だけ off、master off が常に勝つ。外部送信の宛先はこの 1 モジュールに集約 (設定画面の「外部送信が発生する機能」と `MediaInfoSheet` の OSM 埋め込みも同じスイッチ) |
| `Viewers/__tests__/iframeSandbox.test.ts` | 全 `<iframe>` に `sandbox` があるか、直前行に `no-sandbox:` の理由がある / 理由付き 5 ファイルを明示列挙 (PDF 3: Chrome は sandbox 属性のある frame で内蔵ビューアを起動しない — Chrome 139 で実測 / Collabora / scratch-gui) / 両方付きは不許可 |
| `utils/__tests__/fileExtensions.test.ts` | 拡張子表の重複・大文字混じり・ビューア間の競合一覧 (インラインスナップショット) |
| `preview-runtime/__tests__/reactEntry.test.ts` | 自己ホスト React エントリの re-export 列挙漏れ |
| `eslint.config.js` | `/api/` リテラル禁止 / `axios` 直 import 禁止 / 生 `fetch` 禁止 (`src/lib/api/**` のみ除外) / `react-hooks` 3 ルールと Unused eslint-disable は `error` / `react-refresh/only-export-components` は `error` (context は `<Name>Context.ts` + `<Name>Provider.tsx` に分ける) / `no-explicit-any` は `eslint.any-baseline.json` (55 ファイル) の**外**で `error` — 締めるときは baseline から消す、足すのは禁止 |

**決着済みの判断 (蒸し返さない)**:

- **`style={{}}` 3,540 箇所の全面 CSS 化と寸法トークン (`--radius-*` / `--font-size-*`) は採らない**。
  「インラインでは表現できない」機能的な理由がある部分 (ホバー・フォーカス・モーダル外枠) は
  片付いており、残りはレイアウト値で、CSS へ移す利得が小さいわりに全画面の再検証が要る。
  **トークンだけ先に足すのも採らない** — `--space-*` は 6 個宣言して 7 回しか使われず
  (全部ユーティリティクラス内、`--space-xl` / `--space-2xl` は 0 回。2026-09-14 実測)
  使われないトークンが増えるだけ。
  **2026-09-16 追記 — この判断はユーザーの指示で外した**。寸法の階調を入れ (段 5)、
  その階調をトークンにした (段 6)。2 層構造で、`--space-1..12` / `--text-1..7` /
  `--radius-0..5` が **段**、`--pad-section` / `--text-title` など 8 つが **役割**。
  役割だけが `@media (max-width: 768px)` で別の段を指す。
  当時の懸念 (使われないトークンが増える) は外れた — 参照は 5,700 箇所を超える。
  代わりに**行が長くなる**という別の代償が出た (上の 10)。
  ([frontend-style-plan-2026-09-15.md](../../plan/done/frontend-style-plan-2026-09-15.md) 段 5・6)。
  `NestedModalShell` 化で減ったのは 55 箇所、`.viewer-status` 集約で 9 箇所と「自然に減る分」は小さい。
  共有クラス語彙の趣旨 (形 = コンポーネントの同一性) に当てはまる塊だけを処理する (上の 10)。
  **2026-09-19 追記 — 範囲を 1 つ外した (ユーザーの指示: 変更の大きさを理由にした判断は外してよい)**。
  **画面幅で値が変わる宣言と、`@media` が上書きしようとしている宣言は CSS に置く**。
  応答は class + `@media (max-width: 768px)` (FileExplorer 系は 1024) の **1 機構**で、
  `isMobile ? A : B` を `style` に書かない (200 → 0)。`useIsMobile` は「何を描くか」を変える挙動だけ (購読 12 → 8)。
  `index.css` の `!important` 53 は全部インラインに勝つためのものだったので、休息値をクラスに置いて 0 にした。
  役割トークン 8 個は semantic alias として残すが、新しい応答をトークンで足さない。
  **2026-09-23 追記 — 「幅 2 本だけ」を 1 本ゆるめた (ユーザーの指示)**。
  高さ `SHORT: 480` を足した。理由は大きさではなく**届かないから**: 横持ちの電話は
  幅 844px なので COMPACT にも WIDE にも入らず、縦 390px の窓にデスクトップ相当の
  クロムが入る。幅の規則をいくら詰めても 1px も動かない。高さは
  `(max-width: 768px), (max-height: 480px)` の 1 条件としてだけ書き、
  「狭いから 1 列に畳む」類の規則には**使わない** (短い画面はたいてい横に広い)。
  JS 側は `useIsCompact()` が同じ条件を購読する
  ([mobile-density-2026-09-23.md](../../plan/done/mobile-density-2026-09-23.md))。
  それ以外の静的インライン (2,690) は**引き続き移さない** —— 理由は大きさではなく、異なり署名 1,501 に
  名前を付けると CSS の方が管理しにくくなり、トークン経由の静的インラインは「一箇所で変えられる」を既に満たすため
  ([style-responsive-single-mechanism-2026-09-19.md](../../plan/done/style-responsive-single-mechanism-2026-09-19.md))。
- **`ui-primary-action` / `ui-secondary-action` の `padding` 上書き約 50 箇所の一括吸収は採らない**。
  値は 23〜25 種に散っていて 3 段階が drift したのではなく最初から場当たり。sm/md/lg を当てるのは
  約 50 個のボタンを目視でしか検証できない変更。背景が状態を表す呼び出し側には
  `.ui-secondary-action` の `--action-bg` の継ぎ目がある ([[component-class-vocabulary]])。
- **`index.css` の自作ユーティリティ 17 クラスの存廃は上の判断に従う**。
  先に消すと移行先が無いままインラインが増える。使用 0 の 6 クラスは削除済み。
  **名前が段と食い違う 6 つ** (`.gap-2` = `--space-4` など Tailwind の段の名前) は 2026-09-19 に削除し、
  読み込み中の代替表示 10 箇所は `.ui-loading-note` に、残りはインラインにした。
- **z-index の局所値 (0〜130、`ExplorerToolbar` のドロップダウン 1000、`Sidebar` ユーザーメニュー
  1100、ドラッグゴースト 1200、モバイル詳細シート 2000) はトークン化しない**。同じ stacking
  context 内の前後関係でグローバルな層ではない。`#root` が `position: fixed` なのでアプリ全体が
  1 つの stacking context で、`document.body` へのポータル (ビューア / モーダル / `FileContextMenu`)
  は番号に関係なく常に上。ドロワー帯は `--z-floating-toolbar` 800 / `--z-drawer-backdrop` 900 /
  `--z-drawer` 950 (`--z-viewer` 1000 の下)。`.animate-fade` に `forwards` を戻さないこと —
  `to` の `translateY(0)` が残ると containing block になり fixed 子が箱に閉じ込められる
  ([[z-index-bands-and-containing-blocks]])。ESLint で数値 `zIndex` を一律禁止すると正当な用法まで巻き込む。
- **固定色のまま残すもの** (ユーザーコンテンツの上に乗るため、テーマに追従させてはいけない):
  `Dashboard/StorageTreemap.tsx` (彩度の高い矩形の上のラベル) / `Sidebar/SidebarPreview.tsx`
  (メディアサムネの上の再生アイコン) / `Photos/PhotoMap.tsx`・`MapAreaPicker.tsx` (地図タイルを
  filter で暗くした自己完結スキン) / `FileExplorer/utils/ocrRegions.ts` (スキャン画像の上の OCR
  領域配色) / `.file-grid-media-badge` / `.file-list-swipe-delete`。`--text-on-accent` と `--*-solid`
  は**両テーマで白文字が乗る前提**の値 (既存ユーザー = ダーク固定で使ってきた全員の見た目を
  変えずに light を足すため)。
- **実ブラウザでホバーを測るときは `CSS.forcePseudoState` を使わない** — `getComputedStyle` に
  反映されず、死んでいるホバーも生きているように見える。`Input.dispatchMouseEvent` で実際に
  ポインタを動かす。プローブは 1 つずつ表示 (`.modal-backdrop` がマウスを奪う)、隠す →
  `scrollIntoView` → 測るの順、実行ごとにランダムポート + 使い捨てプロファイル、テーマ切替後は
  500ms 待つ ([[video-player-gestures-and-cdp-harness]])。
- **フロントのコード分割は適切** — `React.lazy` / `lazy()` の呼び出しは **146 箇所**
  (2026-09-14 実測)。最大の `capstone.min` 5.1MB も遅延ロードされている。

## [-] ⏸ 33. ビューアの長い行 (140 桁超 474 行)

> ⏸ 2026-09-16: ダーク固定の解除は完了 (下記)。残っているのは行の長さだけで、
> 上の 10 と同じ「長さそのものを目的に着手しない」判断が効くので保留する。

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

---

## 実機確認が残っている修正

09-06 で修正したが動作を実機で見ていないもの。コードの問題ではなく**確認作業**。

- [ ] **5-8** WOPI ハンドラの共有 (`share_`) 経路 — パスワード付き共有を Collabora で開く / 長時間編集の保存
- [ ] **8-4** systemd ハードニング — 次回 `async-setup.sh` 実行後にサービス起動を確認
- [ ] **5-5** セッション Cookie の期限・世代 — デプロイ直後の全員再ログインを確認
- [ ] **ミラー同期** — 2 プール 1 グループの構成で FUSE 越しに `cp` し、両プールに同じ実体が
      できること / 片方を消しても読めること。ユニットテスト (`rebuild_worker`) は実ファイルで
      同期関数を確認済みだが、実マウントでのイベント発火は見ていない
- 運用メモ: 新しい秘密 `FS_SHARE_COOKIE_SECRET` は次回セットアップで自動生成される。
  それまでは共有 / 公開ページのパスワード Cookie がバックエンド再起動で失効する (WARN ログで通知)。

---

## 仕様として確定した制限 (問題としては扱わない)

- `RENAME_EXCHANGE` / `RENAME_WHITEOUT` は `EINVAL`。
- `setlk(F_OFD_SETLKW)` はヘルパースレッドで待つ。待機中に呼び出し側が死んでも、ロックが
  空くまでスレッドは残る (取得後すぐ解放される)。
- FUSE 監査キュー (65536 件) が溢れた分はドロップして計数・警告する。
- FUSE 書き込み中のサイズは 1 秒間隔でしか inode 行に反映されない (getattr / lookup /
  flush / fsync / release では強制反映、書いた後に止まったハンドルは見回りが 0.5 秒ごとに書く)。
  Web の一覧表示だけ最大 1.5 秒ほど遅れる (PA-129)。
- ディレクトリ移動・同名移動では RAG を再インデックスしない (`rag_repath` で名前とパスだけ直す)。
- 文字起こしと動画フレームキャプションは blob 単位で RDB に持ち、保存時の (size, mtime) を
  指紋として付ける。再インデックスでは指紋が現在の inode と一致するときだけ再利用し、
  一致しなければ GPU 段をやり直す。size も mtime も変えない上書きは検出できない
  (rsync と同じ割り切り。FUSE 経由の書き込みは必ず mtime を更新する)。

### VFS の回帰確認 (dev、修正前は 100% 失敗 / 22 回目で EIO だったもの)

```bash
cd /mnt/rag && rm -rf _t && mkdir _t && cd _t && git init -q repo \
  && (cd repo && touch a && git add . && git -c user.email=t@t -c user.name=t commit -qm i) \
  && git clone -q /mnt/rag/_t/repo c1 && echo "clone OK"
python3 - <<'PY'
import os, time
lat = []; eio = 0
for i in range(300):
    p = f"f{i}"; open(p, "wb").write(b"x")
    t = time.perf_counter()
    try: os.unlink(p)
    except OSError: eio += 1; continue
    lat.append((time.perf_counter() - t) * 1000)
lat.sort(); print(f"eio={eio} p99={lat[int(len(lat)*0.99)-1]:.2f}ms")
PY
cd / && rm -rf /mnt/rag/_t
```

---

## 問題ではないと判断したもの

読んで確認したうえで、指摘しないもの。

- **ai-worker のブロッキング処理** — `asyncio.to_thread` で正しくオフロードされている。
- **`stores/db.rs` の writer 設計** — `BEGIN IMMEDIATE` 統一と `WRITER_BUSY_TIMEOUT` (500ms) の
  根拠がコメントで明示されていて、判断が追える。
- **スキーマ設計そのもの** — `dir_entries` 単一正・`inode_paths` / `inode_visibility` の
  マテリアライズは筋がよい。
- **`public/emulatorjs` 296MB など** — git 管理外で GitHub Releases 配布
  (`scripts/web-assets-dist.sh`)。意図どおり。
- **W-1 FUSE のメタデータ問い合わせ / W-24 FsEvent の受け手ごとの `get_inode`** (2026-10-05 に測って閉じた) —
  `get_inode` は 1 回 15.7 µs、`get_path` は 6.1 µs (release、10 万 inode の一時 DB で 2 万回の平均)。
  `FileCreated` 1 件で受け手 7 本が引き直しても約 0.12 ms で、各ワーカーの実作業 (サムネイル・索引) に比べて小さい。
  dev の FUSE の `lstat` は、属性の TTL (1 秒) が切れた後で 1 回 49〜79 µs、TTL の中で約 4 µs (自分で作って消した 500 ファイル)。
  inode のキャッシュで削れるのは切れた後の 3 分の 1 ほどで、書き込みの経路のどれかが無効化を漏らすと古い ACL を返す。
  カーネルのキャッシュの能動的な無効化で TTL を上げる案は、認証ありの構成では非公開の inode を TTL 0 で返す (PA-132) ので、
  効くのは公開のファイルと無認証の構成だけで、`inval_entry` のデッドロックの危険と釣り合わない。
  `git status` のような同じ木の繰り返しの `stat` が遅いという実害が出たら、そのときに測り直す。

---

## 着手順の提案

1. **[4] 長く握る書き込み** — `database.writer_hold` が取った行ごとの最大を出すようになったので、
   残りの 3 つ (FTS5・顔と CLIP の結果の反映・監査ログ) を 1 つずつ直し、同じ再インデックスで測り直せる。

CI は既にあるので ([ci.yml](../../../../.github/workflows/ci.yml))、上の作業はそのまま
`cargo test` / `pnpm test` / registry 検査に載る。
