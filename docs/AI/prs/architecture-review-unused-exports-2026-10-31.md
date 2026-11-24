# ほかのファイルが使わない export を外した (AR-116)

方針: [architecture-review-leftovers-2026-10-30.md](../plan/done/architecture-review-leftovers-2026-10-30.md) の AR-116。他の段が全部済んだ後に、最後の段として行った。

## 変えたこと

`apps/frontend-web/src` の関数・定数・クラスのうち、ほかのファイルが参照しないものの `export` を外した (181 か所、104 ファイル)。

- 洗い出しは、`node_modules/typescript` のコンパイラ API で行った。全ファイルの識別子を解決し、宣言ごとに「どのファイルが名指すか」を数えた。動的 `import()` の後の分割代入も、名前空間の型から宣言に結んだ。
- 型・interface・default export・`*.generated.ts`・barrel の再 export は対象にしていない。
- テストだけが使う口 (`sameSubject`・`resetRowDragForTest`・`readEagleBinRecords` など) は、テストも使い手に数えるので残る。動的 `import()` で呼ぶ `splitAndDownload` (`midiPolyphonySplitter.ts`) と、テストが呼ぶ `readUsd` も残した。
- `e2e/`・`vite.config.ts`・`vitest.config.ts`・`eslint.config.js`・`preview-runtime/` が `src` を import していないことを `grep` で確かめた。この外からの使い手はいない。
- `export` を外すと、ファイルの中でも使われない物が `noUnusedLocals` に引っかかった。これは物ごと消した: `kicadSexpr.ts` の `extOf` と `fileUtils.ts` の `isMmdFile`。
- `pcap/dissect.ts` の `export const TCP_SYN, TCP_FIN, TCP_RST, TCP_ACK` は 1 つの文なので、使われない `TCP_ACK` だけを別の `const` に分けた。

見た目と挙動は変わらない。

## 番人

`src/__tests__/unusedExports.test.ts`: 上と同じ洗い出しを試験にした。ほかのファイルが使わない関数・定数の export があると、名前を挙げて落ちる。新しい export を足すときは、使うファイルと一緒に足す。洗い出しの除外 (default・型・生成物・テストの使い) は試験の冒頭に書いてある。全体で約 10 秒かかる。

## 確かめ方

- tsc (`tsconfig.app.json`): 指摘なし。
- eslint `src`: 0 エラー (警告 103 件は元からの `no-explicit-any`)。
- vitest 全件: 264 ファイル・2220 件のうち 3 件が落ちる。前から落ちる 3 件と同じで、この変更の外: `focusVisible` の 2 件 (`components/AIChat/ChatThreadView.tsx:32`) と `styleConventions` の 1 件 (`components/Photos/PersonDetailView.tsx` の `.nameActionButton` まわり)。どちらのファイルも差分に入っていない。番人 `unusedExports` は通る。
- 本番の build (`e2e/build.sh WORKTREE`): 通る。

## 残ったこと

なし。AR-107 の pub の死蔵 (17 件) は別の判断待ちで、この段とは別 ([dead-pub-items-2026-10-30.md](../research/done/dead-pub-items-2026-10-30.md))。
