# 画面から AI の表の編集を消し、管理画面の `@rag-web` の別名を廃止 (段 C5 の画面側、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/open/ai-router-2026-11-01.md) の C5 (「管理画面の `@rag-web` 別名の廃止 (行の編集の部品を `mv` で管理画面へ)」と「C3 から回った分」)。前の段は [assignments-on-router-models-2026-11-01.md](assignments-on-router-models-2026-11-01.md) (C5a)・[ai-types-package-2026-11-01.md](ai-types-package-2026-11-01.md) (F6g)・[ui-kit-package-2026-11-01.md](ui-kit-package-2026-11-01.md) (F6b)。Rust 側 (`AiBackendsReport` の `rows` の廃止、表と設定の項目の削除) は別の担当が同時に直している。この文書は画面 (`apps/frontend-web`・`apps/ai-router-admin`・`apps/ai-types` の生成された型) の分だけ。

## 何が起きていたか

AI-Router の管理画面 (F7) は、エンドポイントの表の行の編集を RAG-System の画面の部品 (`apps/frontend-web/src/components/Config/AiBackends/` の 28 ファイル) から借りていた。vite の別名 `@rag-web` と `server.fs.allow: ['..']`、tsconfig の paths、vitest の別名、`src/i18n.ts` が RAG-System の訳 (`settings.aiBackends`・`setup.fields.secretConfigured`) まで読んでいた。表と編集が AI-Router に移るので、RAG-System の画面に行の編集が要らなくなり、借りる側が持つ形に直す。

## 何を変えたか

| 何 | どこ |
| --- | --- |
| **行の編集の部品を `mv` で管理画面へ** (frontend-web には 1 つも残さず、写しも置かない): `BackendRowCard`・`ConnectionFields`・`GroupOverview`・`GroupPicker`・`LimitFields`・`LlmFields`・`OperationFields`・`RowBlock`・`RowStatusCells` (.tsx と CSS Modules)、`endpointRows`・`kinds`・`modelIds`・`rowEditor`・`rowOrder`・`serviceIcons`、試験 3 つ (`BackendRowCard`・`endpointRows`・`rowOrder`) | `apps/ai-router-admin/src/screens/endpoints/editor/` |
| `RowField` (管理画面の 3 画面が使う) | `apps/ai-router-admin/src/components/RowField.tsx` |
| 管理画面に要らない部品は移さず消した: `BenchmarkField`・`benchmarkText` とその試験・`rowStatus.ts` の `useAiBackendsReport` の行の分。ベンチマークの列・欄・`benchmark` の引数、サーバーの「自動の答え」(`status.auto`) を見る所 (管理画面は一度も渡していなかった) は、動きを変えずに消した。行の状態の型は管理画面の `RowStatus` (`api/types.ts`) をそのまま使い、`AiBackendRowStatus` への写し (`endpointsDraft.statusOf`) を消した | 同上 |
| **訳**: `settings.aiBackends` のうち行の編集の分を管理画面の束 (`locales/{ja,en}.json`) の `rowEditor` へ。`apiKey` の 3 文は、管理画面が上書きしていた `admin.reusedText` を `rowEditor.apiKey` に畳み (`reusedText` は廃止)、`setup.fields.secretConfigured` の文は `rowEditor.apiKey.configured` に置いた。`embedding`・`separator` の行の名前を足した (これまでは id がそのまま出ていた) | `apps/ai-router-admin/src/locales/` |
| `src/i18n.ts` から `@rag-web/locales` の読みを外し、訳の見張り (`locales.test.ts`) に `rowEditor.` の鍵・`AI_SERVICE_TRAITS` の行の名前・行の状態の訳を足した | `apps/ai-router-admin/src/i18n.ts`・`locales/locales.test.ts` |
| **`@rag-web` の別名・`server.fs.allow: ['..']`・tsconfig の paths・vitest の別名を廃止**。ui-kit・ai-types は workspace のルートの中にあり、vite の `server.fs.allow` の既定 (workspace のルート) が許すので、許可は何も残していない (dev のサーバーで ui-kit と ai-types が 200 で読めることを確かめた)。`dedupe` と tsconfig の `react` などの paths は、ui-kit・ai-types を源で読むために残した (理由を書き直した) | `vite.config.ts`・`vitest.config.ts`・`tsconfig.app.json` |
| 管理画面の組み立てが frontend-web を見なくなったので、ハッシュの対象と `pnpm install` の filter から frontend-web を外した | `setup/container/60-builds.sh` |
| **RAG-System の設定画面**: `AiBackendsSection` は「AI-Router の場所と使える機能 (`AiRouterPart`)」と「用途の割り当て (`UsageAssignments`)」を並べる殻に縮めた。`rowStatus.ts` は `aiBackendsReport.ts` (報告を読む 1 本と `isPinned`) に。`AiRouterPart` が借りていた `RowField`・`State`・`Tone` は、使うのが 2 欄と状態の点だけなので `AiRouterPart` の中の小さな部品と CSS にした (管理画面へ移した部品を frontend-web に残さないため)。`PURPOSES` は `UsageAssignments` へ | `apps/frontend-web/src/components/Config/AiBackends/` |
| RAG-System の設定の項目から、チャットに効かなくなった `code_sandbox_enabled`・`ai_chat_ytdlp_enabled`・`ai_chat_http_request_enabled`・`ai_chat_http_allow_hosts` の入力、コードのサンドボックスの準備の読み (`GET /config/code-sandbox`、`routes.configCodeSandbox`) を消した。`ai_endpoints`・`ai_model_bundles`・`ai_chat_max_parallel_*`・外部 MCP の設定は、画面がもともと読み書きするのは行の編集だけだったので、行の編集と一緒に消えた。訳 (`settings.ai` の該当、`settings.aiBackends` の残り) も消した | `UnifiedConfigForm.tsx`・`lib/api/routes.ts`・`locales/*/translation.json` |
| ダッシュボードの「起動時のベンチマーク」のカード (`BenchmarkCard`・`benchmarkPerformance`・CSS・`.bench-*`・`dashboard.benchmarks` の訳) を消した。バックエンドがベンチマークを消す (`StartupBenchmarkItem` の型が無くなる) ため | `components/Dashboard/`・`index.css` |
| **生成された型を手で直した** (Rust の試験が `RAG_WRITE_GENERATED=1` で作り直し、差が 0 かを確かめる): `AiBackendsReport.rows`・`AiBackendRow`・`AutoAnswers`・`RowReach`・`StartupBenchmarkItem`・`StartupBenchmarksSnapshot`・`AiStatus.benchmarks`・`AiStatus.mcp` を消し、import から `ThinkingWire` を外した | `apps/ai-types/src/aiApi.generated.ts` |
| e2e の模擬: 設定の模擬から `ai_endpoints`・消した項目・`rows`、ダッシュボードの模擬から `benchmarks`・`mcp` を消した。行の編集を見る場面 (`settings-ai-backends`・`-rows`・`-sorted`) は管理画面の台本 (本物の AI-Router) に移ったので消し、`settings-ai-backends-rows-mobile` は `settings-ai-router-mobile` (AI の節をスマホ幅で) に替えた | `apps/frontend-web/e2e/scenarios/` |
| 試験: `UnifiedConfigForm` の yt-dlp の試験は「AI-Router が持つ分のスイッチが無く、アプリ自身の分は残る」に替え、`rows: []` を `AiBackendsReport` の試験の部品から外した | `__tests__/` |
| 利用者向けの文書 | `docs/ai-features.md`・`docs/ai-router.md` |

## 判断

- **管理画面が使わない分は frontend-web に残した。** 残ったのは `AiRouterPart`・`UsageAssignments`・`aiAssignments`・`aiBackendsReport`・`AiBackendsSection` だけで、どれも管理画面は読まない。frontend-web と管理画面の両方が使う部品は無い (`RowField` と `State` は、frontend-web 側は 2 欄と点だけなので自分の CSS で持ち、管理画面の分とは別の部品にした。ui-kit へ寄せるほどの数ではなく、ui-kit は別の担当が触っている)。
- **ベンチマークとサーバーの自動の答えは管理画面にも持ち込まなかった。** 管理画面は元からどちらも渡していない (ルーターが測らず、行の「今の答え」を持たない) ので、持ち込むと動かない部品が残る。
- **訳の鍵は `settings.aiBackends.*` から `rowEditor.*` に替えた。** 管理画面の束の中に RAG-System の「設定」の名前が残るのを避けた。

## 確かめたこと

- `apps/ai-router-admin`: `tsc -p tsconfig.app.json --noEmit` 0 件・`eslint src` 0 件・`vitest run --configLoader runner` 9 ファイル 46 件・`vite build --configLoader runner` が通る・画面の台本 `e2e/checks.mjs` (本物の `ai_router`) が全場面通る (1 度だけ鍵を空にする場面が揺れた。続けて 3 回流して 2 回は全部通り、揺れは再現しない)。
- `apps/frontend-web`: `tsc -p tsconfig.app.json --noEmit` 0 件・`eslint` (`components/Config`・`components/Dashboard`・`lib/api/routes.ts`) error 0・`vitest run --configLoader runner` (全件)。
- e2e の場面: `settings`・`settings-ai-usage`・`settings-ai-usage-bundle`・`settings-ai-usage-away`・`settings-saved`・`settings-saved-mobile`・`settings-ai-router-mobile`・`setup`・`dashboard` を暗い・明るいで撮った。
- **未**: 実機 (dev の実画面・人の操作・`:hover`)。`setup/container/60-builds.sh` の変更 (シェルの構文だけ確かめた)。`--perf-1`〜`--perf-4` (下)。

## 残したこと

- `apps/ui-kit/src/styles/tokens.css` の `--perf-1`〜`--perf-4` (両テーマ) は、ダッシュボードのベンチマークのカードだけが使っていた。frontend-web の `tokens.test.ts` (宣言した色が使われているか) が落ちる。ui-kit は別の担当が持っているので触らなかった。
- `RowReach` (`aiApi.generated.ts`) は `AiBackendRow` だけが使っていたので手で消したが、Rust 側が残していれば再生成の差になる。
- `apps/chat-ui/src/__tests__/aiChatElement.test.tsx` が `AiStatus` の形に `mcp: null` を書いている。型から `mcp` が消えるので、chat-ui の担当が外す。
- `apps/frontend-web/src/types/settings.generated.ts` の `Settings` (`ai_endpoints` ほか) は Rust 側が変える。画面はもう読み書きしない。

## 続き: Rust 側の型の作り直しに画面を合わせた (2026-11-01)

Rust 側が `QueueResources` (`media` だけ)・`AiModels` (`chat`・`caption` だけ)・`AiStatus` (`web_search`・`resource_policy` を消した)・`ServiceHealth` (`/system/services` は office・qdrant・ai-router の 3 行)・`JobKind` (生成の 2 種を消した) を変え、生成された型を作り直した。画面を合わせた。

| 何 | どこ |
| --- | --- |
| ダッシュボード: GPU の順番 (チャットの優先の印・スロットの一覧・「GPU を待つ」「チャットのために止まっている」の状態) を外した。キューの状態は動いている・待っている・空きの 3 つ | `components/Dashboard/Dashboard.tsx`・`Dashboard.module.css`・訳の `queueMonitor` |
| ダッシュボード: 「AI デバイス」(埋め込みのデバイス) の札を「AI-Router」の札 (つながっている・つながらない) に。「RAG のモデル」の埋め込み・OCR・顔の行と、AI ワーカーの `detail` を読む所を外した | 同上・訳の `stats`・`overview` |
| ダッシュボード: サービスの行は、モデルの一覧・使用中・グループの表示を外し、URL・版・応答時間だけに。名前の訳から ollama・openai・anthropic などを外した | 同上・訳の `services` |
| `JobMonitoringWidget` の `image-generation`・`music-generation` の種別を外した | `components/JobMonitoringWidget.tsx` |
| e2e の模擬: `/system/services` を 3 行 (`state`・`detail`) に、`/ai/status` を `chat`・`caption` だけに、キューの `slots` を外した | `e2e/scenarios/dashboard.mjs` |

`apps/chat-ui/src/useChatJobs.ts` は `JobKind` の消えた 2 種を書いていて、frontend-web の `tsc` がそこで落ちる。chat-ui は別の担当なので触っていない。
