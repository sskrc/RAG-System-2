# インラインスタイルの棚卸し (2026-10-13)

`style={{…}}` を CSS Modules へ移す前に測った事実。直し方は [inline-style-to-css-modules-2026-10-13.md](../../plan/done/inline-style-to-css-modules-2026-10-13.md) に書く。

数え方: `apps/frontend-web/src` の `.tsx` を TypeScript のパーサで読んだ (`__tests__` と `mermaidFrame/` を除く)。値の CSS 文字列は React 19 の `renderToStaticMarkup` に作らせた。数値に `px` を付けるかどうかなど、React 自身の規則で数えるためである。

## 量

| | 数 |
| --- | --- |
| オブジェクトリテラルの `style={{…}}` | 3,444 (このほかに、変数や関数呼び出しを渡す `style={x}` が 116) |
| 値が全部リテラルのもの (`'var(--…)'` を含む) | 2,931 (85%) |
| リテラルと動的な値が混ざるもの | 408 |
| 動的な値だけのもの | 105 |
| 宣言の総数 / そのうちリテラル | 13,363 / 12,612 (94%) |
| ファイル単位で数えた、リテラルの宣言の組の種類 | 1,677 (1 か所でしか使われない組が 1,263) |
| 140 桁を超える行 | 1,802 |

動的な値 751 の内訳は、文字列 2 つの三項 (`active ? 'a' : 'b'`、`undefined` との三項を含む) が 477、それ以外 (計算した値・変数・テンプレート) が 274。

## 要素の種類

リテラルの宣言を 1 つ以上持つ 3,339 要素の内訳:

| 種類 | 数 | 備考 |
| --- | --- | --- |
| 素の要素 (`div` など。SVG を含む) | 3,158 | |
| `motion.*` | 54 | framer-motion は `transform` と `opacity` を自分で書く |
| 部品 | 127 | うち lucide のアイコンが約 110。lucide 0.564 は `className` を `svg` に渡し、`style` を `...rest` で同じ `svg` に渡す |
| `className` を併せ持つ | 892 | うち `className` が式のもの 53 |
| 要素に `{...props}` を展開しているもの | 5 | 展開の中の `className` が上書きし得る |

移す道具 (scratchpad の `scan.cjs`) で数えると、移せる宣言は 3,286 要素の 12,414 になる。インラインに残すのは、同じ要素に残る動的な値と重なる (`padding` と `paddingTop` など) もの 58 と、framer が持つもの 2。素の要素以外の部品 17 と展開 5 は、道具では扱わない。

## インラインとクラスの優先順位の差

インラインは、`!important` の無いすべての規則に勝つ。単一クラスのモジュールの規則 `.x` (詳細度 0,1,0) は勝たない。移した後の見た目が変わるのは、この差が出る所である。

`.x` に勝ち得る規則を全体の CSS (`index.css` とその `@import`、ライブラリの CSS 4 つ、部品の `<style>` 4 つ) から集め、移す要素と突き合わせた (scratchpad の `cascade.cjs`):

- 要素 × 規則の組は 7,715、規則は 282。祖先を条件にしない規則は 83、祖先を条件にする規則は 199。
- 祖先を条件にする規則の大半は `.growi-markdown …`、`.leaflet-* …`、`.katex …` などで、要素がその中に入らなければ効かない。ただ、部品が別のファイルの `children` として入るので、ファイルの中だけを見ても入るかどうかは決まらない。
- 祖先を条件にしない規則の例: `[aria-disabled='true']:hover` (0,2,0) が 69 要素の `box-shadow` と重なる。

## 全体の CSS をレイヤーに入れたときの差

全体の CSS を `@layer` に入れ、モジュールをレイヤーの外に置けば、モジュールは詳細度に関係なく勝つ。これは今のインラインと同じ順位である。

このとき勝ち負けが変わり得るのは、レイヤーの中の規則と、レイヤーの外に残る規則の組だけである。

- アプリの CSS だけをレイヤーに入れると、ライブラリの CSS ファイルと部品の `<style>` がレイヤーの外に残る。その組を静的に数えると 5,762 組の候補が出た。祖先を条件にする規則が多く、静的には詰め切れない。
- ライブラリの CSS ファイル (leaflet・katex・Excalidraw・x3dom) と部品の `<style>` も同じレイヤーに入れれば、その間の勝ち負けは今と同じになる (同じレイヤーの中では詳細度と順序で決まる)。
- それでもレイヤーの外に残るのは、実行時にライブラリが差し込む `<style>` である。移す前の本番ビルドを検索すると、差し込むのは次のものだった。
  - Monaco (エディタの DOM に効く)
  - mermaid (自分の SVG に ID のセレクタで効く)
  - react-remove-scroll (`!important` 付き。`percentages` チャンク)
  - React 本体 (`<style precedence>` の仕組み。アプリは使っていない)
  - EPUB の foliate-js (iframe の中)
- 全体の CSS に `.monaco` を含むセレクタは無い。ライブラリの DOM に効くアプリの規則は、`.katex-display` と `.hljs-*` だけだった (hljs は CSS を持ち込まない)。
- `index.html` にインラインの `<style>` は無い。

## Vite 7.3.1 の挙動 (コンテナで試しのプロジェクトを作って確かめた)

- `@import "./index.css" layer(global);` は、入れ子の `@import` まで同じレイヤーに入れる。
- `.module.css` の規則はレイヤーの外に出る。
- ライブラリの CSS を `@import "katex/dist/katex.min.css" layer(global);` で読むと、フォントの相対 URL は付け直される (`url(/assets/KaTeX_Main-Regular-….woff2)`)。
- `.module.css` の中の `animation: spin 1s` は、名前が `_spin_<hash>` に書き換えられ、全体の `@keyframes spin` を見失う。`animation: global(spin) 1s` と書けば `spin` のまま残る。
- Excalidraw 0.18.1 の `index.css` は、`exports` の `development` / `production` 条件で `dist/dev/index.css` と `dist/prod/index.css` に分かれる。

## クラスに移すと挙動が変わり得るコード (無かった)

- 要素の `el.style.x` をインラインの値として読むコード: 無い (`document.body.style.overflow` だけで、React の要素ではない)
- React の DOM を `XMLSerializer` や `outerHTML` で書き出すコード: 無い (EPUB と COLLADA の、パースした文書だけ)
- `[class*=…]` のセレクタ、`className ===` の比較、`getAttribute('class')`: 無い
- ポータルの行き先: すべて同じ文書の `document.body`。別の窓や iframe に描く部品は無い
- 既に `styles` という名前を使っているファイル: 無い

## 移すと前提が崩れるテスト

インラインの `style` か CSS ファイルを読んでいるテスト: `styleConventions` (インラインがクラスの `:hover` や `@media` を潰していないか・クラスと同じ値を書いていないか・件数の下限)、`dimensionScale`、`viewerColors`、`focusVisible` (インラインの `outline: 'none'` には理由が要る)、`paperFrameFill` (紙のフレームはインラインで高さを言う)、`breakpoints`、`important`、`hoverFeedback`。
