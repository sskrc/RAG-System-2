---
name: frontend-design
description: RAG-System の画面 (apps/frontend-web の TSX・CSS) を新しく作る・直す・見た目を点検するときに使う。DESIGN.md の決まりとトークンに沿って書き、ビルドした画面を撮って、配置・整列・余白・階層・スマートフォンの表示を確かめて直すまでの手順。
paths:
  - "apps/frontend-web/src/**/*.tsx"
  - "apps/frontend-web/src/**/*.css"
---

# 画面のデザインと受け入れの確認

決まりはリポジトリ直下の `DESIGN.md` にある。ここには手順だけを書く。

## 1. 始める前

1. `DESIGN.md` を読む。値は `apps/frontend-web/src/styles/tokens.css`、切り替え幅は `src/theme/breakpoints.ts`。
2. 変える画面を写す場面を選ぶ。`node e2e/screens.mjs --list` で名前が出る。無ければ `e2e/scenarios/` に足す。
3. 変える前の版をビルドして撮る (下の「撮る」の `HEAD`)。

## 2. 書く

- 余白・文字・角丸・部品の高さはトークンで書く。1 列に並ぶ部品は、同じ `--control-*` にする。
- 先に、いまある部品 (`.ui-*`・`.glass-input`・`SelectMenu`・`StatusPane`) を探す。
- 幅で変わる見た目は `@media` (768・1024 だけ) か、役割のトークンで書く。
- `src/chat/` の中では `--chat-x-*` を使う。

## 3. 試験

`apps/frontend-web` で行う。vitest は開発用のコンテナの中で動かす (`apps/frontend-web/README.md` の「動かし方」)。

```sh
pnpm exec vitest run src/__tests__/style     # コンテナの中
node_modules/.bin/tsc -p tsconfig.app.json --noEmit
node_modules/.bin/eslint <変えたファイル>
```

## 4. 撮る

ビルドはメモリを多く使う。2 つ同時に流さず、ビルドと撮影も重ねない。`OUT` は作業用の一時フォルダにする。

```sh
e2e/build.sh HEAD "$OUT/before"      && node e2e/serve.mjs "$OUT/before" 28898 &
e2e/build.sh WORKTREE "$OUT/after"   && node e2e/serve.mjs "$OUT/after" 28899 &

APP=http://127.0.0.1:28898 node e2e/screens.mjs before <場面>...
APP=http://127.0.0.1:28899 node e2e/screens.mjs after <場面>...                  # 1440x1000。-mobile の場面は 390x844
APP=http://127.0.0.1:28899 VIEW=820x1180 node e2e/screens.mjs after-820 <場面>...
APP=http://127.0.0.1:28899 VIEW=390x844 node e2e/screens.mjs after-390 <場面>...
node e2e/compare.mjs before after    # 変えたつもりの無い差が無いか
```

- 場面が多いときは、名前を分けて 3〜4 個のプロセスで同時に撮る (出力先の名前も分ける)。
- PNG は `e2e/out/<名前>/<場面>.<テーマ>.png`。場面の行の下に出る `overflow`・`uneven`・`type`・`small` が採寸の結果。
- 「ERROR」になった場面は撮れていない。模擬の API が古いことが多いので、直してから撮る。
- 終わったら、自分が立てた `serve.mjs` を止める。

## 5. 見て直す

PNG を Read で開き、`DESIGN.md` の「受け入れの確認」の 4 の項目を 1 つずつ見る。見つけた問題は直し、ビルドからやり直す。撮っていない画面を「確かめた」と書かない。
