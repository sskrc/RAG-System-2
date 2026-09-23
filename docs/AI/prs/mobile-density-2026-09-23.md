# スマートフォンでの一覧性を上げた (2026-09-23)

計画: [plan/done/mobile-density-2026-09-23.md](../plan/done/mobile-density-2026-09-23.md)。
調査: [research/done/mobile-density-2026-09-23.md](../research/done/mobile-density-2026-09-23.md)。
段 1〜6 全部入った。

## 何が変わったか (実測)

`scripts/mobile-density-measure.mjs` を dev (`http://100.89.33.65:28080`) に当てた数字。
「中身が始まる y」= 最初のファイル行 / ギャラリーのスクロール領域 / チャットのスレッドの上端。

| タブ | 寸法 | 中身が始まる y | 画面に対する割合 | 見えるもの |
| --- | --- | --- | --- | --- |
| エクスプローラー | 390×844 | 200 → **112** | 23.7% → **13.3%** | 13 → **14 行** |
| エクスプローラー | 360×800 | 200 → **112** | 25.0% → **14.0%** | 12 → **14 行** |
| エクスプローラー | **844×390** | 200 → **112** | **51.3% → 28.7%** | 3 → **5 行** |
| 写真 | 390×844 | 138 → **68** | 16.4% → **8.1%** | 4 列 88.75px → **5 列 77.4px** |
| 写真 | 360×800 | 155 → **68** | 19.4% → **8.5%** | タブの見切れ 239px → **0** |
| 写真 | **844×390** | 172 → **68** | **44.1% → 17.4%** | タブ帯 56px → 34px |
| チャット | 390×844 | スレッド 637 → **661** | 75.5% → **78.3%** | 入力欄 121 → 113px |
| チャット | **844×390** | 69 → **61** | — | ヘッダの重なり 83px → **0** |

副次的に直った 2 件:

- **チャットのヘッダの重なり (バグ)**。タイトルの文字がボタン群の上に 83px 描かれ、
  モデル名は幅 0 に潰れていた。`overflow` が無かっただけ。
- **写真のタブが 209px 分 (2.5 個) 画面外だった**。スクロールバーは同じ規則が消していたので、
  存在しないように見えていた。

デスクトップ (1200×900) は 3 タブとも見た目に変化なし。写真のタブ「タイムライン」が
2 行に折り返すのは**変更前からの挙動** (6 タブ × 131px で、ラベル 63px に対し使える幅が 59px)。

## 段ごとの中身

### 段 1. 画面の縁を返す

`.app-main` の余白を COMPACT で `16px` 四辺 → **上下 8 / 左右 0**。
横 32px は 390px 幅の 8.2% で、しかも写真は `.photo-gallery-body` の内側だけ 0 にしてあり、
外側の 16px が残るせいで効いていなかった。

自前の gutter を持たない 3 タブに戻す:

| タブ | やり方 |
| --- | --- |
| 設定 / 操作ログ | `.app-gutter` (`padding-inline: var(--space-5)`) を根に付ける |
| ダッシュボード | `.dash-root` に休息 `padding-right` + COMPACT の `padding-inline`。`.app-gutter` は使えない —— インラインの `paddingRight` をクラスに移すと、後ろにある `.dash-root` が `.app-gutter` の右側だけ勝ってしまう |

### 段 2. エクスプローラー

| やったこと | 回収 |
| --- | --- |
| `.explorer-title` を COMPACT で `display: none` | 24px |
| `.explorer-header` の `margin-bottom` を ≤1024 で 0 に (親の flex `gap: 16px` と二重だった) | 16px |
| `.file-list-header` を ≤1024 で `display: none` | 43px |
| 検索行の上下 padding を `--space-5` → `--space-4` | 8px |

列見出しが持っていた並べ替えを、**検索行の右端のボタン + メニュー**に移した
(`.explorer-sort-button` / `.explorer-sort-menu`、行はアプリの既存語彙 `.file-context-menu-item`)。
新しい行は増やしていない —— 検索の `input` が `flex: 1` なのでボタン分だけ縮む。

キーは `SORT_KEYS` として `FileList.tsx` から export し、列見出しとメニューが同じ配列を読む
(片方にだけ列が増える形を作らない)。文言 `explorer.sort.*` を ja/en に 5 キーずつ足した ——
列見出しは `key.charAt(0).toUpperCase()` の英語直書きで、翻訳されていなかった。

**計画から外したこと**: 列見出しを隠すのは COMPACT (768) の予定だったが **≤1024 にした**。
並べ替えボタンを出す条件が `useIsMobile(BREAKPOINT.WIDE)` なので、768 で隠すと
768〜1024 の帯に並べ替え UI が 2 つ並ぶ。幅ごとに 1 つになる方を採った。

### 段 3. 写真

- タイトルと要約の行 (50px) を COMPACT で `display: none`。
  `display: flex` は**インラインからクラスへ移した** —— インラインのままだと
  `display: none` を毎回潰す (`styleConventions` が実際にこれを落とした)。
- ドロワーボタンを `.photo-tab-bar` でタブ帯と同じ行に入れた。タイトル行が消えても
  ナビへの戻り道が残る。
- **タブをアイコン中心に**: `.photo-tab-label` を COMPACT で隠し、選択中のタブだけラベルを出す。
  名前は `title` / `aria-label` に載せた。6 個が 1 行に収まり、見切れ 209px → 0。
- 日付バンド `.photo-gallery-bar` の padding を 1 段ずつ詰めた (38px → 30px)。

踏んだ罠 2 つ:

1. **`.photo-tab.is-active { padding }` は書けない**。`is-active` は他に 6 コンポーネントが
   使っている名前で、`padding` をそこに掛けるとインラインで `padding` を持つ全員が
   `styleConventions` に引っかかる (実際に 6 件落ちた)。
   `:not()` は subject に含まれないので **`.photo-tab:not(.is-active)`** に反転して解決。
2. **360px では 6 個が 27px 足りない**。`flex: 0 1 auto` + `min-width: 0` +
   ラベルの ellipsis にして、最後のタブが画面外に出る代わりに**選択中のラベルが縮む**ようにした。
   アイコンは `flex-shrink: 0` で固定 (縮むタブが唯一の手がかりを失わないように)。

### 段 4. AI チャット

**重なりの修正**: `.chat-header-heading` / `.chat-header-title` に `overflow: hidden` を通した。
ボックスは元から `flex: 1; min-width: 0` で縮んでいたが、**描画を切る指定がどこにも無かった**ので、
`nowrap` のタイトルが 44px の箱に 271px 描き続けていた。併せて縮む順を逆にした ——
以前はタイトルが `nowrap` で、末尾のモデル名が不足を全部かぶって幅 0 になっていた。

**COMPACT のヘッダ**: `h2` ごと隠し、代わりに**今の会話名 + ▾** のボタンを出す。押すと会話一覧。

- 画面名「AI アシスタント」はナビと同じ文字列。
- **モデル名も隠した**。入力欄のモデルチップが同じ文字列を同時に出しており、両方残すと
  会話名が「7…」まで潰れた。
- これで `.chat-sessions-toggle` (`PanelLeft` のドロワーボタン) が**全幅で不要**になったので、
  ボタンと 2 つの CSS 規則を削除した。ナビと同じ見た目のボタンが 2 つ並ぶ問題も消えた。
- 2 行に積む案を先に試したが、ヘッダが 36 → 56px になり、タイトル行を消して得た分の
  大半を返してしまったので 1 行に畳んだ。

**入力欄**: `.chat-composer` の padding を `--space-5` → `--space-4` (121 → 113px)。

### 段 5. 高さの条件

横持ちは幅 844px なので COMPACT にも WIDE にも入らない。**幅の規則をいくら詰めても届かない**ので、
`breakpoints.ts` に高さの軸を足した:

```ts
export const HEIGHT = { SHORT: 480 } as const;
export const COMPACT_CHROME = `${below('COMPACT')}, ${shorterThan('SHORT')}`;
```

`index.css` 側は、既存の `@media (max-width: 768px)` ブロックから**クロムを詰める規則だけを抜き出し**、
`@media (max-width: 768px), (max-height: 480px)` の 4 ブロックに集めた (部品の近くに置いてある)。
**宣言は複製していない** —— 同じルールを 2 か所に書くと片方だけ直る事故が起きる。

「狭いから 1 列に畳む」類 (`.photo-candidate-grid` / `.chat-result-grid` / `.dup-modal-grid` …) は
素の `(max-width: 768px)` に残した。**短い画面はたいてい横に広い**ので、そこに掛けると逆効果になる。

JS 側は `useIsCompact()` を新設して同じ条件を `matchMedia` で購読し、写真とチャットの
「何を描くか」の分岐 2 か所を差し替えた。`useIsMobile` は残る ——
`FileExplorer` が `BREAKPOINT.WIDE` を渡して「横にサイドバーを置けるか」という
別の問いに使っており、そちらは幅だけの話。

**この段は「レイアウトが変わる幅は 2 つだけ」という不変条件を明示的に 1 本ゆるめる**ので、
`breakpoints.test.ts` を同じコミットで広げた (下記)。

### 段 6. 計測と文書

`scripts/mobile-density-measure.mjs` を残した。3 寸法 × タブを CDP で開き、
中身が始まる y / 見える件数 / タブ帯の `scrollWidth` と `clientWidth` /
**ヘッダ内の矩形の交差**を吐く。`--shots` でスクリーンショット、`--computed` で
全要素の `getComputedStyle`、`--diff=a,b` で 2 回分の突き合わせ。

自動検査 (vitest) にはしていない。実ブラウザの実レイアウトでしか測れず、
CI に headless Chrome と dev インスタンスを持ち込むのは守る不変条件の重さに見合わない。
数字は調査文書に固定してある。

## 足した / 広げた機械検査

`breakpoints.test.ts` に 4 本 (130 → 137 件):

| 検査 | 何を固定するか |
| --- | --- |
| 高さは 1 つだけ | `HEIGHT` が `[480]`、`shorterThan('SHORT')` と `COMPACT_CHROME` の文字列 |
| スタイルシートの `max-height` | `@media` の `max-height` が 480 以外に無い |
| **高さは必ず COMPACT と対で書く** | `max-height` を含む prelude の集合が `COMPACT_CHROME` ちょうど 1 種。高さ単独の `@media` を禁じる |
| コンポーネントの `max-height` | `.tsx` 側の `@media` も同じ (理由付きは `off-scale:` で除外) |

`@media (max-height: 500px)` を足す変異で **3 本目と 2 本目が落ちる**ことを確認した。
それまで `max-height` は全スキャンの外にあり、書き足しても誰も気づかなかった。

## 検証

- `scripts/mobile-density-measure.mjs` を段ごとに回した。**段 5 の後の縦持ちの数字が段 4 と完全に一致**
  (112 / 68 / 61) —— CSS をブロック間で動かしたのが無害だったことの確認。
- デスクトップ 1200×900 の 3 タブをスクリーンショットで確認。`.photo-tab-bar` は幅を 1px も食っていない
  (`navInner` = `barW` = `tabsW` = 828)。
- `pnpm test` (コンテナ): **42 ファイル / 573 件 全パス**。
- `tsc --noEmit` / `eslint`: エラー 0。

途中で `styleConventions.test.ts` が **2 回落ち、2 回とも実バグだった**:

1. `.photo-title-row` のインライン `display: flex` が `@media` の `display: none` を潰していた
2. `.photo-tab.is-active { padding }` が他 6 コンポーネントの `is-active` を巻き込んでいた

どちらも目で見て気づける類ではない (1 は「タイトルが消えない」、2 は無関係のビューアが壊れる)。

## 残したもの

- **デスクトップの `.explorer-header` は `margin-bottom: 24px` + 親の `gap: 16px` = 40px のまま**。
  二重なのは同じだが、今回の範囲は電話で、1200px は差分 0 が条件だった。
- **写真のタブがデスクトップで 2 行に折り返す**。変更前からの挙動で、6 タブ × 131px が
  「タイムライン」に足りない。幅の問題なので今回の範囲外。
- **CJK の強調が markdown で閉じない** (`**「…」**` がそのまま出る)。
  `remaining.md` の **W-25** に立てた。
