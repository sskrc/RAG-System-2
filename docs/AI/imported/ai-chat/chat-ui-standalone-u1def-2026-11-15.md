# chat-ui の自立: U1d (訳)・U1e (番人の直し)・U1f (ui-kit の依存を消す) (2026-11-15)

> **写し** (2026-11-24、Issue #1): `sskrc/ai-chat` の `docs/AI/prs/chat-ui-standalone-u1def-2026-11-15.md` (main 1e2797ba)。このリポジトリのコードがこの名前で指すので、元のリポジトリを廃止しても読めるように取り込んだ。中の名前・パス・「このリポジトリ」は、書いた日の `ai-chat` のもの。相対リンクは元のリポジトリの中を指すので、リンクを外して行き先を文字で添えた。


方針 chat-ui-standalone-2026-11-14.md (`../plan/done/chat-ui-standalone-2026-11-14.md`) の段 **U1d・U1e・U1f** をまとめて入れた (前の段は U1c5 (`chat-ui-standalone-u1c5-2026-11-14.md`))。3 つは別のコミット。設計の進捗表に ✅ は付けていない。結果として、**`apps/chat-ui` は `@sskrc/ui-kit` を 1 つも読まない**: `package.json` の依存・`tsconfig.json` の `paths`・Vite の `esbuild.jsx`・ESLint の import・訳の合流・themeProbe の一時の措置が全部消え、`rg '@sskrc/ui-kit' apps/chat-ui` は試験 (旧名の不在を見る側) だけに残る。

## 1. U1d: 訳

U1c1〜U1c5 が足した分を数え直すと、`chat.ui.*` に移していないのは **4 キー** だけだった (`preview.mute`・`preview.unmute`・`preview.audio.seekPosition`・`jobs.cancelled`)。

| ui-kit のキー | 新しいキー (ja・en 両方) |
| --- | --- |
| `preview.mute`・`unmute`・`audio.seekPosition` (`MiniAudioPlayer`) | `chat.ui.media.mute`・`unmute`・`seekPosition` |
| `jobs.cancelled` (`ToolTraceView`) | **`chat.progress.cancelled`** (設計 4.7 は `chat.toolTrace.jobCancelled`。`chat.progress.{queued,completed,failed}` が同じ表の隣にあるので、そこに並べた) |

- `elementLocales.ts` の `merged(kit, chat)` と `locales/index.ts` の `@sskrc/ui-kit/locales` を外した。`<ai-chat>` の i18next の実体は `chat` の木だけで始まる (`elementResources.en.translation === resources.en`)。
- `locales.test.ts`: (1) chat-ui のソースの全部の `t()` のキー (と `titleKey`・`labelKey`) が ja・en の両方にある、(2) どれも `chat.*` か `media.blocked.*` で、`common.*`・`preview.*`・`jobs.*`・`externalServices.*`・`shortcuts.*` を引かない (木の最上位も `chat` と `media` だけ)、(3) `` t(`…${x}`) `` の作るキーは、木 (その手前まで) が両言語にある、(4) `<ai-chat>` の訳が chat の木と同じで、移した 4 キーがそこにある。旧キーの「kit が言うことは繰り返さない」の試験は、kit が無いので消えた。

## 2. U1e: 番人の直し

| 番人 | 直し |
| --- | --- |
| `chatLayerGuard.test.ts` (新) と `chatLayerPlacement.test.tsx` | `chatContainerGuard.test.ts`・`chatContainer.test.tsx` の置き換え (旧は削除)。`createPortal` は `chatLayer.ts` だけ・`<body>`/`<html>` への追加 (`append`・`appendChild`・`prepend`・`insertBefore`・`insertAdjacent*`・`replaceChildren`) は**理由つきの 3 つ**だけ (`chatLayer.ts`=層・`mermaidFrameClient.ts`=隠した frame・`ui/clipboard.ts`=コピーのための textarea。同じ呼びの中で外す)・`data-ai-chat-layer` を作るのは 1 か所で 1 回・`container`/`useChatContainer`/`lightboxContainer` が無い・Mermaid の frame を持つ部品が `holdMermaidFrame` を呼ぶ。死んだ `GrowiMarkdownPreview` の行を持つ `PARTS` の表は無くなった。パターン自身が、壊れる文と通る文を見分けることも試験にした |
| Mermaid の frame の解放 (U1c4 のレビューが回したもの) | 下の 3 章 |
| `chatThemeContract.test.ts` | 設計 9.2 の (1)〜(6) は U1c4・U1c5 の途中でほぼ入っていたので、残りを直した。`KIT_NAME` に旧 ui-kit の変数のうち family の前置きで拾えなかった 9 つ (`--action-bg`・`--backdrop-blur`・`--gap-section`・`--glass-blur`・`--pad-{card,panel,section}`・`--paper-scrim`・`--transition-smooth`) を名前で足した (`--gap-` は `capture.mjs` の旗の名前でもあるので、前置きでは拾わない)。敵対的な例 `hostile-measures.css` にもその 9 つを足した |
| `packageBoundary.test.ts`・`sourceGraph.ts` | `@sskrc/ui-kit` を「入れたパッケージ」として辿る所を消した (`createRequire` も)。`packageSources` は `chat-types` だけ。chat-ui の `package.json` に `ui-kit` の文字が無いことを見る |
| `chatWorkspaceBoundary.test.ts` | `REPOSITORY_PACKAGES`・`vendor/ui-kit` の `pnpm.overrides` の行は、**消さずに残した** (資産の表と同じ。U2z が消す)。足したのは「chat-ui の `package.json` が ui-kit を名指さない」 |
| `chatScope.test.ts` | ui-kit の `tokens.css` との値の比べ (パレット・寸法・影・phone の title) を外した。残したのは形: 48 の別名と fallback・契約の名前を設定しない・暗と明がちがう・寸法は 39・phone で title が 1 段小さい・影 4 つ・`:where()` の下 |
| 新: `ui/markdown/__tests__/chatMarkers.test.tsx` | ソースと CSS から「チャットの印」(`data-chat-*`・`data-ai-chat-*`・`data-row-key`) を集め、**Markdown の経路と Mermaid の SVG の経路の両方で、どの要素に書いても落ちる**ことを見る (新しい印が足されれば、すぐ対象になる) |
| 新: `ui/markdown/__tests__/mermaidFrameProtocol.test.ts` | 設計 9.1 が回していた `protocol.ts` の `parseRenderRequest`・`parseFrameReply` の事例 (名前の取り決め・受け入れる形・断る形) |
| `examples/themeProbe.mjs`・`check.mjs` | 3 章の下に書く |
| `eslint.config.js` | `@sskrc/ui-kit/eslint-rules` の 3 つ (キーの listener・clipboard・history) を、chat-ui の中に写した (U1f) |

`examples/themeProbe.mjs` は、ui-kit の `tokens.css` を `adoptedStyleSheets` に付けて測る一時の措置をやめ、**`chatScope.module.css` の暗と明の fallback の値 (`chatDefaults`) を読んで、「アプリが 48 を全部書いたとき、chat-ui 自身の既定の色が 1 つも残らない」** を測る形に作り直した。出力は `leaks[].default`・`defaultColours`・`overlap`。「アプリの 3 つの配色と既定の 2 つの配色が重ならない」も測る (`check.mjs` が止める)。対照 (既定の濃い accent を層の外に置くと見える) は残した。`check.mjs` は、`<ai-chat>` が図を描いて外れたあと frame も `message` の listener も残らないこと (新しい 1 件) も見る。`examples/baseline/capture.mjs` は ui-kit の `mermaidFrame/entry` からの frame の組み立てをやめた (`out/mermaid-frame/mermaid-frame.js` があるか `--mermaid-frame <path>` を渡す。無ければ止まって言う)。

## 3. Mermaid の frame と `message` の listener の解放

`mermaidFrameClient.ts` は `document.body` に隠した iframe を足し、`window.addEventListener('message')` を足して、timeout 以外では外さなかった: `<ai-chat>` を外してもページに残った (U1c4 のレビューの指摘)。

- `holdMermaidFrame()` (解放の関数を返す): 図を描く部品 `MermaidDiagram` が、載っている間 hold する (`useEffect(() => holdMermaidFrame(), [])`)。**最後の hold が外れたら、frame を外し、待っているものを断り、listener を外す。** hold の無い直接の `renderMermaid` (試験) は今までどおり frame が残る。
- 外れたあとに、順番待ちの図 (描いた人は居ない) が frame を作り直すことがあった。`epoch` を足し、解放のあとは、前に頼まれた図を描かずに断る (`mermaidFrameRelease.test.tsx` の 2 つの root で見つけた)。
- 試験: `mermaidFrameClient.test.ts` に 2 件 (最後の hold で外れる・次の hold でまた始まる・同じ hold の 2 度目は数えない)、`mermaidFrameRelease.test.tsx` に実物の `ChatMarkdown` で 2 件、`check.mjs` に実ブラウザの 1 件。
- 画面は変わらない (frame が要る間は同じ)。最後の図が消えたあとに次の図が出ると、frame を読み直す (ブラウザの cache が効く。mermaid の束を読み直す分が 1 回増える)。

## 4. U1f: 依存を消す

| 直したもの | 内容 |
| --- | --- |
| `package.json` | `dependencies` から `@sskrc/ui-kit` を外した |
| `pnpm-lock.yaml` | **chat-ui の importer の `@sskrc/ui-kit` の 3 行が消え、ui-kit だけが引いていた約 830 行 (mermaid の周りの d3・chevrotain など) が消えた**。ほかの依存の版は動いていない (`pnpm install --lockfile-only` で書き、HEAD のロックから、ui-kit の importer と packages・snapshots の行が消えただけ)。ルートの `pnpm.overrides` の ui-kit の行は残る (U2z)。`--frozen-lockfile` が通り、chat-ui の `node_modules/@sskrc` には `chat-types` だけ |
| `tsconfig.json` | `paths` の 7 行 (ui-kit のソースを同じ React の型で読むため) を消した。型検査は通る |
| `vite.config.ts`・`vite.bundle.config.ts`・`vitest.config.ts`・`examples/plain-html/vite.config.js` | `esbuild: { jsx: 'automatic' }` を消した。理由 (ui-kit の tarball の下のソースが `React` を import しない) が無くなり、`tsconfig.json` の `jsx: react-jsx` を Vite が読む。`ScrollArea`・`SelectMenu`・`MessageFailed` が `React` を import しないままで、`vitest` 全部・`build`・`build:bundle`・例のビルドと `check:example` が通った |
| `eslint.config.js` | 上のとおり |
| `scripts/measures-codemod.mjs` | 一回きりの道具なので消した (`scripts/` ごと) |
| `scripts/pack-packages.sh` | 注 (「chat-ui は ui-kit を版で名指すので…」) を直し、**どの tarball も `dependencies`・`peerDependencies` などに ui-kit を持たない検査を足した** |
| `README.md`・`docs/chat-ui-theming.md` | 全面の書き直し。README は 280 行から 165 行: 組み込みの 2 つ・属性とプロパティ・`ChatTransport`・`ChatHost` の表 (`HostPart`・`PartScope`・`plantUmlServer`・`simulationPage`)・`--chat-*` の契約と `--chat-x-*` の内部・スコープ・`theme`・ダイアログとキーボードの約束・**ホストへの約束** (capture の Escape・`button:hover`・`inert` の限界・theme の読み直し・`style-src`)・束・訳・Markdown (Mermaid の frame を含む)・シミュレーションの CSP。theming 文書は表の「既定」の列を、ui-kit の変数名から**暗と明の既定の値**に替え (表は `chatScope.module.css` から書き出した)、「ui-kit の変数」の章を「内部の名前」に替えた。契約の番人が読む 2 つの表の形は変えていない |
| コメント | `chatScope.module.css`・`ChatMessage.module.css`・`ToolTraceView.module.css`・`aiChatElement.tsx` の「kit」を言う注を直した |

**消えたことの確認**:

- `rg '@sskrc/ui-kit' apps/chat-ui` (`node_modules`・`dist`・`examples/out` を除く): 試験 6 ファイル (`chatPiecesGuard`・`chatControls`・`chatScope`・`chatWorkspaceBoundary`・`packageBoundary`・`chatMarkdownGuard`。どれも「無いこと」を見る側) だけ。
- `scripts/pack-packages.sh` の `sskrc-chat-ui-0.1.0.tgz` を開いた: `package.json` の `dependencies` は `@sskrc/chat-types` と公開の 17 だけ。`dist/ai-chat.bundle.js`・`.css` に `ui-kit` の文字は 0。`src` の中の `ui-kit` は、上の試験 (tarball は `src` を丸ごと持つ。これまでどおり) だけ。

## 5. 検証

| 検査 | 結果 |
| --- | --- |
| `typecheck`・`lint` | 通る (`tsconfig.json` の `paths` を消したあとでも) |
| `vitest` | **108 ファイル・896 件** (今まで 105・874。新しい 5 ファイル: `chatLayerGuard`・`chatLayerPlacement` (旧 `chatContainer` の置き換え)・`chatMarkers`・`mermaidFrameProtocol`・`mermaidFrameRelease`。消した 2 ファイル: `chatContainerGuard`・`chatContainer`) |
| `build`・`build:bundle` | 通る。束 `ai-chat.bundle.js` 3.3 MB・`.css` 1.57 MB。`ui-kit` の文字は 0 |
| `check:example` | `check.mjs` **31 件** (新しい Mermaid の解放の 1 件を含む)・`modalLayerCheck.mjs` **34 件**、全部通る。3 つの配色で「チャット自身の既定の色が 1 つも残らない」「アプリの配色と既定が重ならない」 |
| `compare.mjs` (`capture.mjs --gap-div` で撮り直し、`before-standalone.json` と比べた) | 7 変種・83 画面・18,285 要素で、**U1c5 の最後の比べと出力の数が同じ** (同じ 17,329・動いた 83 (`btn` の幅 57→62)・違い 790・増 83・減 166・1,226 の違い)。この段で見た目は動いていない。U1b の基準との差は、U1c4・U1c5 の意図した変更 (Bootstrap の色・`font: inherit`・PlantUML の文) |
| `vendor-packages.py check`・`unittest` (66)・`check-doc-links.py`・`check-code-doc-refs.py` | 全部通る |
| `pack-packages.sh` | 通る。chat-ui の tarball を開いて、依存に ui-kit が無いこと・束に ui-kit の文字が無いことを確かめた (4 章) |
| `pnpm install --frozen-lockfile` | 通る。chat-ui の `node_modules/@sskrc` は `chat-types` だけ |

**変異試験は入れていない** (方針)。番人は、パターンが壊れる文と通る文を見分ける試験 (`chatLayerGuard`・`chatThemeContract` の「sees」の節) と、実物のツリーでの合格で守る。

## 6. 見られなかったこと・引き継ぎ

- **見られなかったこと**: 実画面 (dev・iOS・classic のスクロール棒) は見ていない (U1g)。`compare.mjs` は画面の全部を撮り直す (結果は 5 章)。
- **U1g へ**: (1) `examples/baseline/capture.mjs` は ui-kit なしで Mermaid の frame を組み立てられない (`out/mermaid-frame/mermaid-frame.js` を使う)。frame のページの出どころ (ホストの持ち物) を U1g で決める。(2) `themeProbe.mjs` の既定の色の測りは `check.mjs` が通る。U1g が「既定の暗の読めない文字 4 つ」の値を直したら、`chatScope.module.css` の値が測りに入る (表も `docs/chat-ui-theming.md` の「既定の値」の列を書き出し直す)。(3) 13 章の U1g の項目 (実機・敵対的なホスト・capture の Escape ほか) は手つかず。
- **U1h へ**: tarball を開いての確認は 4 章でやった (Release の前にもう一度)。`jsx: 'automatic'` を消したので、ソースを読む取り込み先のビルドが自動のランタイムであることが条件 (README に書いた)。
- **U4b へ**: README の「ホストへの約束」(capture の Escape の見送り・`button:hover` の除外・`inert` の限界・theme の読み直し・`style-src`) は、RAG-System 側で何をするかの入力。RAG-System の Vite は自動のランタイムで読むこと。取り込む `@sskrc/chat-ui` の tarball は ui-kit に依存しないので、取る側の `pnpm.overrides` から ui-kit の `file:` の行は要らなくなる (RAG-System が自分の部品で ui-kit を使うなら別)。
- **U2z へ**: `ui-kit-assets.manifest.json`・`vendor/ui-kit/`・ルートの `pnpm.overrides` の ui-kit の行・CI の `UI_KIT_ASSETS_TOKEN`・`chatWorkspaceBoundary.test.ts` の `REPOSITORY_PACKAGES` と `OVERRIDE_TARGETS` は、この段では消していない (chat-admin の U2a は済んだので、もう読み手が居ない)。
