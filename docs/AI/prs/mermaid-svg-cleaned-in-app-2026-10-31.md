# Mermaid の SVG を、アプリの側でも無害化してから入れる (47d)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/open/security-leftovers-fixes-2026-10-30.md) の 47d。前の段: [security-review-fixes-2026-10-12.md](security-review-fixes-2026-10-12.md) の SE-3。

## 欠陥

図は隠した枠 (opaque origin) で組まれ、アプリには SVG の文字列だけが返る (`mermaidFrameClient.ts`)。アプリ側はその文字列から、外を指す資源の参照だけを外して (`withoutDisallowedSvgResources`)、`dangerouslySetInnerHTML` で自分の DOM に入れていた。script・イベントハンドラ・`javascript:` の URL を落とす層は無く、mermaid の `securityLevel: 'strict'` だけが頼りだった。mermaid か図の種類の追加に誤りが入ると、枠の返事がそのままアプリの文書で動く。

## 直し

`components/Markdown/mermaidSvg.ts` の `sanitizeMermaidSvg` を足し、`GrowiMarkdownPreview.tsx` で枠の返事に先に掛けた (そのあとで画像の方針)。DOMPurify の SVG と HTML の表を使い、図が本来持つものは残す: `<style>`・marker・gradient・ノードのラベルを載せる `<foreignObject>` (中の HTML も、`foreignObject` の中だけ)。script・イベントハンドラ・`javascript:`・frame・plugin・`animate`・`set` は落とす。`<use>` は文書の中 (`#...`) を指すものだけ残す。

## 確かめ方

- `mermaidSvg.test.ts` (4 件): mermaid の出力の形が残ること、実行できるものが落ちること、`use`、空の答え。
- `mermaidFrameAnswer.test.tsx`: 枠が script・ハンドラ・`javascript:` を返す模擬で、画面の SVG に残らない。`GrowiMarkdownPreview` のつなぎを外すと落ちる。
- 本物の mermaid 11.17.2 を headless Chrome で 8 種 (flowchart・sequence・class・ER・gantt・pie・state・mindmap) 描き、掛ける前と後で要素数・文字数・`foreignObject` の数が全部同じ。
- `vitest run src/components/Markdown` が 51 件通る。tsc・eslint は 0 件。

## 残ったこと

- 本番ビルドの画面での確認は、していない (上の headless は、本物の mermaid と本物の sanitizer を同じページで通した)。
