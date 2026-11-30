# `svgSanitize.ts` を 1 本にした (2026-11-30)

Issue #15。裏取りは `github-issues-12-18-triage-2026-11-30.md` (research)、段は `github-issues-12-18-2026-11-30.md` (plan) の A2。

## 変えたこと

- `apps/frontend-web/src/chat/ui/svgSanitize.ts` とその試験を消した。中身は `src/utils/svgSanitize.ts`
  と同じで、違いはコメントだけだった (チャットの画面を ai-chat から戻したときの写し)。
- チャットの `chat/ui/markdown/imagePolicy.ts` は `utils/svgSanitize.ts` の `cssFetchesOutside` を読む。
  `src/chat/` から `src/utils/` を読む前例は `chat/ui/clipboard.ts`。
- `MediaLightbox.tsx` と `chatMarkdownLightbox.test.tsx` のコメントの指す先を `utils/svgSanitize.ts` にした。
- `imagePolicy.ts` の 2 本は中身が違うので、今回は触っていない (Issue のとおり)。

## 確かめたこと

- `tsc -p tsconfig.app.json --noEmit`: 0 件。eslint: 0 件。
- vitest 全体: 454 ファイル・3,934 件が通る。
