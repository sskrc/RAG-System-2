# ai-chat を戻す 段 C3: チャットの画面のソースを RAG-System へ (2026-11-20)

方針: [ai-chat-move-back-2026-11-20.md](../plan/open/ai-chat-move-back-2026-11-20.md) の判断 J5 と段 C3。挙動は変えていない。

## 変えたこと

- ai-chat の `9598738` (v0.5.2) から、追跡されたソースだけを `apps/frontend-web/src/chat/` (chat-ui の `src/` と `assets/`) と `src/chat/types/` (chat-types の `*.generated.ts` 8 本) に入れた。`apps/chat-ui` には置いていない。パッケージの形 (package.json・tsconfig・vite の束の設定・eslint 設定・examples・README) は持ち込まない。
- `@sskrc/chat-ui/*`・`@sskrc/chat-types/*` の import (RagSystemChat・i18n・UserJobsProvider・Dashboard・`types/fileTools.generated.ts`・試験) を相対パスに替えた。`apps/frontend-web/package.json` から `@sskrc/chat-ui`・`@sskrc/chat-types` を消し、chat-ui が持っていた依存のうち無かった `abcjs` 6.7.2 を足した。ルート `package.json` の `pnpm.overrides` から chat-ui・chat-types・chat-sdk の 3 行を消した。`pnpm-lock.yaml` は `pnpm install --lockfile-only` で更新した。
- `vite.config.ts`: シミュレーションのページは `src/chat/assets/` から配る。`optimizeDeps` の `@sskrc/chat-ui` の除外と `@sskrc/chat-ui > …` の 15 行は要らなくなったので消し、`abcjs` を include に足した。
- 色: `styles/chatTheme.css` が既に `--chat-*` を RAG-System のトークンから引いているので、寄せる所は残っていない。`<ai-chat>` の殻 (`aiChatElement.tsx`・`register.ts`・`bundle.ts`) は React の部品 (`AIChat`) を直接使う今の形のまま、ソースとして残した (消すかどうかは C4 以降)。

## 規約に合わせて直したもの

- `ui/clipboard.ts`: `navigator.clipboard` を直接触る実装をやめ、`utils/clipboard.ts` の `copyTextToClipboard` の再輸出にした (その分 `chatLayerGuard` の許可の行を消した)。
- `AIChatCore.tsx`: 効果の中の setState (`react-hooks/set-state-in-effect`) を、描画中の補正 (前の件数を state に持つ) に替えた。
- `ui/markdown/diagrams.tsx`: triple-slash の参照を消した (`.d.ts` は `src` に入っていて tsc が拾う)。
- `eslint.config.js`: `/api/` の直書きの禁止は `src/chat/testing/**` (作り物の transport。`__tests__` と同じ試験の補助) だけを除いた。
- 使われなくなった `eslint-disable` を消した。

## 試験の組み替え

- パッケージの形を見ていた試験を消した: `exports.test.ts`・`packageBoundary.test.ts`・`chatWorkspaceBoundary.test.ts`・`sourceGraphCopy.test.ts`・`e2eKitCopy.test.ts`・`chatThemeContract.test.ts` (docs・examples・README を読む)。「チャットは app を import しない」を見ていた `packageBoundary` は、1 つの製品になったので置き換えを作っていない。
- 置き場だけが変わった試験は読み先を直した (`appWords`・`chatSource` (読み先は `apps/backend-rs/chat/`)・`hostParts`・`partScope`・`hostTypeGuard`・`mermaidTheme`・`simulationHost`)。`typePackages`・`chatMount`・`devPrebundle`・`simulationFrame`・`sourceRoots`・`translationKeys`・e2e の `simulation.mjs` も、パッケージでなくソースとして読む形にした。

## 検証

- `tsc -p tsconfig.app.json --noEmit`: `abcjs` が見つからない 2 件だけ (下)。
- eslint (触ったファイル): 0 件。
- vitest (`src/chat`・`RagSystemChat`・`typePackages`・`chatMount`・`devPrebundle`・`simulationFrame`・`chatTheme`・`locales`): 通った。時間を測る 3 本 (`chatMarkdown`・`inputLimits`・`scoreViewFailure`) は他の重い処理と重なると落ちるので、単独で流し直して通った。
- 注意: 手元の `node_modules` は root 所有で書けず、`abcjs` が入っていない。vitest と vite build は一時の設定で `abcjs` を `.pnpm` の実体に向けて確かめた (設定は消した)。dev・CI では `pnpm install` で入る。

## 残り (他の段へ)

- ts-rs の出力先 (`src/chat/types/`) は C1 が `contract/src/guards.rs`・`testing.rs` で向けた。生成物の先頭の「Made from apps/backend-rs/host-contract/…」の文は C1 の「残り」のとおり。
- `ragChatTransport` はまだ今の RAG-System の API を呼ぶ (C2 で入れ替え)。
