# frontend-web

RAG System の Web UI。React 19・TypeScript・Vite で書いた SPA で、ファイルエクスプローラーとプレビュー、写真ビュー、AI チャット、ダッシュボード、ログ、設定の画面を持つ。
100 種類を超えるファイル形式をブラウザの中で開くので、npm の依存のほかに、WASM などのランタイムを `public/` に置いて URL で読み込む。対応する形式と各ビューアの機能は [docs/frontend-preview.md](../../docs/frontend-preview.md) にある。

## 動かし方

パッケージマネージャは pnpm で、リポジトリ全体が 1 つの pnpm の workspace になっている。`pnpm-workspace.yaml` が `apps/*` (`package.json` を持つアプリ) を束ね、`pnpm-lock.yaml` と `.npmrc` はリポジトリ直下の 1 つ、pnpm の版 (`packageManager`、`pnpm@10.30.1`) と `pnpm.overrides`・`pnpm.auditConfig` も直下の `package.json` が持つ。依存は直下の `node_modules/.pnpm` に入り、各アプリの `node_modules` はそこへのリンク。`node_modules` は開発用の LXD コンテナ `rag-system-dev` の `rag-frontend-dev` が入れたもので、ホストのユーザーは書き込めない。そのため、`node_modules` に書き込むコマンド (`pnpm install` など) はコンテナの中で動かす。コンテナは `./async-setup.sh --dev` が作り、リポジトリを `/opt/rag-system` にマウントして、直下の `package.json` の版の pnpm を入れる。依存を変えたら、直下で `pnpm install` して直下の `pnpm-lock.yaml` を更新する (アプリの下に lockfile は置かない)。

```bash
lxc exec rag-system-dev -- bash -lc 'cd /opt/rag-system/apps/frontend-web && pnpm test'   # 依存を入れるときは /opt/rag-system (直下) で pnpm install
```

| コマンド | 中身 | 動かす場所 |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | workspace 全体の依存 (リポジトリ直下で) | コンテナ。開発モードでは `rag-frontend-dev.service` が起動のたびに、ロックが変わっていれば行う |
| `pnpm dev` | Vite の開発サーバー | コンテナ。開発モードでは `rag-frontend-dev.service` が `127.0.0.1:5173` (既定) で常駐させる |
| `pnpm build` | `tsc -b && vite build` | コンテナ (`tsc -b` が `node_modules/.tmp/` に書く) |
| `pnpm test` | `vitest run` | コンテナ (vitest が `node_modules/.vite/` に結果を書く) |
| `node_modules/.bin/eslint .` | `pnpm lint` と同じ | ホストでもよい |
| `node_modules/.bin/tsc -p tsconfig.app.json --noEmit` | 型検査だけ | ホストでもよい |

開発モードでは、Caddy がページを Vite の開発サーバーへ中継するので、ソースの変更はビルドし直さずに画面に出る。Vite の開発サーバーは `/api/fs` などのバックエンドの経路を `INTERNAL_BACKEND_URL` (既定 `http://127.0.0.1:${FS_API_PORT}`、`FS_API_PORT` の既定は 3000) へ中継する (`vite.config.ts` の `server.proxy`)。
本番で同じ中継をするのは Caddy で、経路の表は `deploy/proxy-routes.json` の 1 つ。Caddy (`setup/container/80-caddy.sh`) も Vite (`vite.proxy.ts`) も同じ行から作るので、経路を足すときはこの表に 1 行足す。試験 (`proxyRoutes.contract.test.ts` と、Rust の `caddy_proxies_the_rows_of_the_one_route_table`) が、表と両方の中継の食い違いを見る。

本番では、`async-setup.sh` が直下で `pnpm install --frozen-lockfile` を、`apps/frontend-web` で `pnpm build` を動かし、ビルドの結果と `public/` を `/var/lib/rag-system/frontend/current` に並べて、Caddy がそこを配る。`vite build` は `public/` を `dist/` にコピーしない (`copyPublicDir: false`) ので、`dist/` だけではランタイムが足りない。

## `public/` のランタイム

- v86・netron・chiptune3・ammo.js などのランタイムは `public/` の下 (`public/lib/v86/`・`public/netron/`・`public/libs/` など) に置き、git で管理する
- 大きい 3 つ (`public/emulatorjs/`・`public/libs/ruffle/`・`public/libs/scratch/gui/`) は git に入れない。リポジトリ直下の `web-assets.manifest.json` に版と sha256 があり、`scripts/assets-dist.py ensure web-assets.manifest.json` が GitHub Releases から取得して展開する。セットアップは本番ではコンテナの木に、dev ではホストの木に展開する。手順は [docs/assets-distribution.md](../../docs/assets-distribution.md)
- 12-05 に足した `public/libs/` のランタイム (どれも `README.md` に元の `node_modules` のパスを書いた): `rive/` (Rive の WASM 2 つ)・`alphatab/` (alphaTab の `*.min.mjs`・フォント・SoundFont)・`web-ifc/` (IFC の WASM)・`rhino3dm/` (3DM の WASM と ESM)・`laz-perf/` (LAZ の WASM)・`sql.js/` (SQLite の WASM)。git に入れるのはここまで
- 大きいので git に入れない 2 つ (`public/libs/duckdb/` は 34MB の WASM と worker、`public/libs/typst/` は 28MB の WASM とフォント) も `.gitignore` に入れた。`web-assets.manifest.json` の束にして Release へ上げるのは `assets-dist.py pack`・`upload` で行う (まだ束にしていない)
- `/libs/tsx-preview/` は `public/` には無く、`vite.config.ts` が `node_modules` から作る ([preview-runtime/README.md](preview-runtime/README.md))

## `src/` の中身

入口は `main.tsx` → `App.tsx`。共有リンクと Web 公開のページ (`/share/`・`/pages/`) なら `pages/SharedView.tsx` を、それ以外なら `PrivateAppShell.tsx` を開く。`PrivateAppShell.tsx` は URL の先頭のパス (`/explorer`・`/photos`・`/chat` など) でタブを決める。

| ディレクトリ | 中身 |
| --- | --- |
| `components/` | 画面ごとの部品。`FileExplorer/` (一覧とプレビュー。ビューアは `FileExplorer/Viewers/`、どの拡張子をどのビューアで開くかの表は `Viewers/Registry.tsx`)、`Photos/`、`RagSystemChat/` (チャットのパッケージ `@sskrc/chat-ui` に、RAG-System のファイルビューア・フォルダの選択・履歴・ジョブ・サーバーの API を渡す `ChatHost` と `ChatTransport`)、`Dashboard/`、`LogViewer/`、`Settings/`、共通部品の `common/` (ドロップダウン `SelectMenu`・確認ダイアログ・`StatusPane`・拡大表示など)、Markdown の描画の `Markdown/` (`GrowiMarkdownPreview` とその道具) |
| `pages/` | 共有リンクと Web 公開のページ |
| `contexts/` | アップロード・変換・高解像度化のジョブと設定を、画面をまたいで持つ React のコンテキスト |
| `hooks/` | アプリの共通のフック (API の読み込み、ファイルの変更の監視、`useEventCallback`・`useModalLayer`・パンとズーム (`useStagePanZoom`)・読み上げ (`useSpeech`) など) |
| `lib/` | `api/` (バックエンドの API クライアントとパス)、Monaco の読み込み、歌声合成のファイル変換 (`utaformatix-core/`・`webutau/`) |
| `libs/mmd/` | MMD (MikuMikuDance) のモデルの読み込みと描画 |
| `services/` | 変換・高解像度化・設定の API 呼び出しと、楽譜 (MusicXML) の再生・歌声合成ファイルの変換 |
| `config/` | ビューアが外部のサービス (draw.io・PlantUML・地図タイル・音色データ) を呼んでよいかと、その URL |
| `locales/` | `ja` と `en` の `translation.json`。コードが使うキーが両方にあることと、両方のキーが揃っていることを `translationKeys.test.ts` が確かめる |
| `utils/`・`types/`・`shims/` | 小さな関数、型、Node 向けのパッケージをブラウザで動かすための差し替え。拡張子の表 (`utils/fileExtensions.ts`)・その述語 (`utils/fileUtils.ts`)・utaformatix の形式 (`utils/utaformatixFormats.ts`) もここ。Rust の試験が書く生成された型のうち、RAG-System の答えと設定 (`api.generated.ts`・`settings.generated.ts`・`conversionAdvanced.generated.ts`) はここ。AI の取り決めの型は、持ち主の製品のパッケージにある: AI-Router のもの (arbiter・AI の設定・ジョブ) は `@sskrc/ai-router-types`、チャットのもの (チャットのツール・呼び手のツール・AI の状態と会話の答え) は `@sskrc/chat-types` |
| `__tests__/` | `src/` と、入れたパッケージ `@sskrc/chat-ui` の `src/` の一部を歩いて決まりを確かめる番人 (`style/` は CSS と配色の決まり、`markdown/` は Markdown の試験) |

キーボードの仕組み (`shortcuts/`)・テーマ (`theme/`・最初の描画の前に色を決める `theme/theme-init.js` は `vite.config.ts` の `themeInitPlugin` が配る)・尺度の変数と基本の CSS (`styles/tokens.css`・`base.css`・`shell.css`・`markdown.css`。`index.css` が `@import` する)・Mermaid の図を組む枠のソース (`mermaidFrame/`。`vite.config.ts` の `mermaidFramePlugin` が束ねて `/libs/mermaid-frame/` から配る)・ESLint の規則の `eslint-rules.js` も、このアプリ自身のソースである (以前は別のリポジトリのパッケージ `@sskrc/ui-kit` で、2026-11 に `src/` へ戻した)。アプリのスタイルは `index.css`・`viewers.css`・`widgets.css`。キーボードの表は `shortcuts/registry.ts` がショートカット一覧の `?` とダイアログ・メニューの Escape を持ち、エクスプローラ・プレビュー・プレイヤーのスコープと行は `shortcuts/appShortcuts.ts` が `registerShortcuts` で足す (`main.tsx` が最初に読み込む)。チャットの画面は `@sskrc/chat-ui` (ai-chat の Release の tarball。`ChatHost`・`ChatTransport` を受け取り、アプリのソースは読まない。訳の束は `locales`) で、`i18n.ts` がその訳をアプリの訳に足す。テストは各ディレクトリの `__tests__/` に置き、vitest は Node の環境で動かす (`vitest.config.ts`)。
