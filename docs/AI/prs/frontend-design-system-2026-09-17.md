# フロントエンドのデザイン実装 段 1〜10 (2026-09-17)

[frontend-design-system-2026-09-17.md](../plan/done/frontend-design-system-2026-09-17.md) の実装。
方針と**採らなかった案の理由**は計画側にある。ここは**何を変えたか**。

コミット: `7b933e1` (段 1) / `176ff2e` (段 2) / `20504ee` (段 3) / `b9704c3` (段 4) /
`86b05f3` (段 5) / `33910ae` (段 7) / `c117d21` (段 6) / `6ba60e2` (段 8) /
`b47dd0b` (段 9) / `565a058` (段 10) / 段 8 の補遺と後片付けは本コミット

**段 6 と段 7 は計画と逆順に入れた** —— 段 6 が体を与えようとしていた
「色だけクラス」の呼び出し側が、その大半が段 7 で消えるダイアログの中にあったため。

## 直したバグ 3 件

計画は「番人の穴を塞ぐ」ものだったが、塞ぐ過程で**実際に壊れているもの**が出た。

| 症状 | 場所 | 原因 |
| --- | --- | --- |
| **light テーマで共有ページのタブ文字が消える** (コントラスト 1.2:1) | `SharedView.tsx:898` | `color: 'white'` を `--accent-soft` (light では 10% の藍 tint) の上に書いていた。`--text-primary` にして 14.4:1 |
| 狭い幅でヘッダの gap が詰まらない | `index.css` `@media (max-width: 768px) .full-preview-header` | インライン `gap` が `@media` に勝つ。同ブロックの `padding` には `!important` が付いていた |
| ログビューアのメニューボタンに中央揃えと `cursor: pointer` が無い | `LogViewer.tsx:167` | 他の 5 つのドロワーボタンには在った |

`.full-preview-shell { flex-basis }` と `.full-preview-file-info { min-width }` も
死んでいたが、前者はナビが消える幅なので結果に差が無く、後者はインラインと同値だった。

## 足した機械検査 6 本

すべて `src/theme/__tests__/` に入り、CI (`pnpm test`) で毎 push 走る。
**全部、実際に落ちることを変異テストで確かめてある。**

| 検査 | 不変条件 | 導入時に見つけた数 |
| --- | --- | --- |
| `styleConventions` ルール→`className` | 使い手のいない CSS ルールが無い | 9 クラス / 11 ブロック |
| `styleConventions` `@media` ×インライン | `@media` の宣言をインラインが潰していない | 3 |
| `styleConventions` `@media` ×並び順 | 休息値が、それを絞り込む `@media` より後ろに無い | 0 (増やさないため) |
| `styleConventions` 再記述 | クラスが既に言っている値をインラインに書いていない | 146 宣言 / 104 要素 |
| `breakpoints` 幅の比較 | 幅を生の数値と比べていない / `breakpoint` を名に持つ定数が数値リテラルでない | 5 |
| `breakpoints` `@container` | コンテナ幅が `CONTAINER` 表に載っている | 0 (新設) |

既存の検査も 3 つ広げた: `dimensionScale` に角丸 long-hand 4 プロパティ、
`viewerColors` の走査を `src/` 全体へ + 色名リテラル、
`hoverFeedback` の読み込みに `markdown.css`。

## 語彙の変化

| | 前 | 後 |
| --- | --- | --- |
| ボタンの世代 | 3 (完全形 / 色だけ / `.ui-btn` 系) | 2 (`.ui-btn` 系 3 クラス削除) |
| ドロワーを開くボタン | 6 箇所が手書き・5 対 1 で値が割れる | `.ui-drawer-button` |
| 確認ダイアログ | 3 ファイル 288 行 (差分 10 行) | `common/ConfirmDialog.tsx` + 呼び出し 111 行 |
| 入力の上のラベル | 30 個 / 11 綴り | `.ui-field-label` (20) / `--sub` (9) / 据え置き 1 |
| 補助文 | 15 個 / 3 綴り | `.ui-field-hint` |
| 状態パネルのバッジ | 3 ファイルにインライン 8 宣言 | `.confirm-dialog-badge` |
| 開閉セクション | `UtaformatixModal` がモジュール読み込み時に `<style>` を `document.head` に注入 | `.section-toggle-content` (index.css) |

## ファイルと数字

| | 前 | 後 |
| --- | --- | --- |
| `index.css` | 4,090 行 | **3,088 行** |
| `markdown.css` | — | 1,029 行 (純粋な移動) |
| `index.css` の `!important` | 118 (うち 63 は Markdown) | **53** (Markdown の 63 は `markdown.css` へ) |
| インライン `style={{}}` | 3,242 | **3,168** |
| `className=` | 1,465 | **1,502** |
| テスト | 33 ファイル / 429 ケース | 33 ファイル / **438 ケース** |

## 検証のやり方

実インスタンスは authentik の後ろで開けないので、
**合成ページ + headless Chrome の `getComputedStyle`** で「前後で何が変わったか」を数値で出した。
目視は段 8 のギャラリー 1 枚だけ。

| 段 | 何を測ったか | 結果 |
| --- | --- | --- |
| 2 | `FullPreviewOverlay` のヘッダを 760px / 1200px で | 狙いどおり gap 16px → 12px、他 4 プロパティ不変 |
| 4 | `.growi-markdown` の表の 4 隅 | 全部 8px |
| 5 | タブの文字と地を両テーマで合成してコントラスト | 1.2:1 → 14.4:1 |
| 6 | 旧綴り 3 種 × `.ui-drawer-button` / `.ui-primary-action` | 5 サイトと SharedView は**完全一致** |
| 7 | バッジの 8 プロパティを両テーマで | **完全一致** |
| 8 | 旧綴り 9 種と新クラスを左右に並べたギャラリー (両テーマ) | 一致 22 / 変化 8 (全部 drift の解消) |
| 9 | **落とした 146 宣言の全件** × 2 テーマ | `DIFFERENT: 0` |
| 10 | 分割前後の CSS で Markdown を描画、43 要素 × 17 プロパティ | `DIFFERENT: 0` |

**手で書いたプローブは 2 回とも間違えた** (段 6 の `.vw-bar-tabs`、段 9 の同じ罠)。
「旧」のマークアップを人間が書き起こすと、クラスが持っていない宣言を足してしまう。
**コドモッドの出力から生成する**と 0 件になった。この形でしか信用できない。

## やらなかったこと

計画の段 6 の半分 —— **「色だけクラスに体を与える」は実測して取り下げた**。
呼び出し側 7 つの padding / radius / 字 / 太さに**過半数が無く**、
どれを選んでも 5 箇所が目視でしか検証できない形で動く。
決着済みの「`padding` 上書き約 50 箇所を一括吸収しない」と同じ問題。

他に据え置いたもの: `CloseConfirmModal` / `ConflictModal` の統合 (同時に 6〜7 軸で違う) /
`AlbumsView` の `window.confirm` (挙動の変更になる) / `<Field>` コンポーネント化 /
`.modal-sheet` 形ダイアログ 3 つ / ユーティリティ署名のクラス化。
理由は計画側の「採らないもの」節にある。
