# 紙フレームの iframe に `--fill` を戻す (2026-09-20)

調査: [paper-frame-fill-2026-09-20.md](../research/done/paper-frame-fill-2026-09-20.md)

段 4-A (`b48f90b`) で iframe のインライン `height: 100%` を `.vw-paper-frame` に置き換えたとき、
同じコミットで高さは `.vw-paper-frame--fill` に分離されていたのに、置き換えた 4 つの iframe に
`--fill` が付かなかった。HTML の「プレート」、TSX プレビュー、AsciiDoc プレビュー、埋め込み PDF が
ブラウザ既定の 150 px の帯で止まっていた。

## 変えたもの

| ファイル | 内容 |
| --- | --- |
| `Viewers/Code/TextEditor.tsx` | HTML プレートと TSX プレビューの iframe に `vw-paper-frame--fill` を追加 |
| `Viewers/Code/AsciidocPreview.tsx` | 同上 |
| `Viewers/Image/EmbeddedImagePreview.tsx` | 埋め込み PDF の iframe に同上 (`no-sandbox:` 注釈は直上の行のまま) |
| `Viewers/__tests__/paperFrameFill.test.ts` (新規) | `vw-paper-frame` を持つ iframe は `--fill` か、inline `style` で `height` / `flex` を言う。内容依存の 2 ファイル (Ipynb / Mhtml) は列挙で固定 |

## 判断の理由

**なぜ基底クラスに `height: 100%` を戻さないのか。** `IpynbPreview` は出力フレームの高さを
`contentDocument.body.scrollHeight` から測って inline で書く。基底に 100% があると、測定前の一瞬と
測定に失敗した場合 (opaque origin) に親いっぱいに伸びる。段 4-A が高さを分離した理由はそこにあり、
分離自体は正しい。抜けていたのは呼び出し側の 4 か所なので、そこだけ直す。

**なぜテストを足すのか。** `iframeSandbox.test.ts` と同じ形 (TypeScript パーサで `<iframe>` を拾う) で、
「`--fill` 無しの紙フレームは inline で高さを言う」を固定する。段 4-A の検証は色の解決を見ていて
寸法を見ていなかった。列挙は「増やすのは判断であって既定ではない」の意味で、`iframeSandbox` の
`no-sandbox` 一覧と同じ扱い。`--fill` を 1 か所外すと 2 件落ちることを変異で確認した。

## 検証

dev (`100.89.33.65:28080`) にマーカー付き HTML を上げ、headless Chrome + CDP で「プレート」と
「分割」を押して計測 (Vite dev サーバーが変更を即時反映)。

| | プレビュー枠 | `<iframe>` |
| --- | --- | --- |
| 修正前 (プレート) | 1190 × 683 | 1190 × **150** |
| 修正後 (プレート) | 1190 × 683 | 1190 × **683** |
| 修正後 (分割) | 587 × 643 | 587 × **643** |

スクリーンショットで TOP / 200px / 400px / BOTTOM の 4 マーカーとスクリプト挿入行が全部見える。

`corepack pnpm test` 37 ファイル 465 件通過 (新規 3 件含む)。`tsc --noEmit -p tsconfig.app.json` 通過、
`eslint` 該当 4 ファイル 0 件。検証に使ったファイルは dev から削除した。
