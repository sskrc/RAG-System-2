# WebVensim を取り込むための調査 (2026-10-28)

`.mdl` は今、自前のビューア (`VensimPreview.tsx` と `vensim/` の 3 モジュール、計 2,591 行) で見ている。
利用者が別に作った [sskrc/WebVensim](https://github.com/sskrc/WebVensim) のエディタをこちらで使い、
上流の更新を取り込み続けたい (AI 機能の融合は主目的ではない)。そのための事実をまとめる。
直し方は [webvensim-integration-2026-10-28.md (plan)](../../plan/done/webvensim-integration-2026-10-28.md) に書く。

調べた上流の版は `4ec4ad9` (コミットは 2 つだけ。まだ形が動く時期)。

## WebVensim の形

pnpm の monorepo で、全部 TypeScript。パッケージは TS のソースのまま (`"main": "src/index.ts"`) 互いに `workspace:*` で参照する。

| パス | 中身 | 外への依存 |
| --- | --- | --- |
| `packages/model` | モデルの型・名前の規則・Y.Doc との変換 | yjs |
| `packages/engine` | 式のパーサ・コンパイラ・シミュレータ・解析 (原因/使用先/ループ)・単位・感度分析・最適化 | なし |
| `packages/mdl` | `.mdl` の読み書き | なし |
| `packages/edit` | 名前で指す編集の操作 (`applyOps`)・自動配置・差分→Y.Doc のパッチ・診断と要約 (`describeModel`/`diagnose`) | yjs, zod |
| `apps/server` | Fastify・認証 (ローカル+OIDC)・PostgreSQL/PGlite・Hocuspocus (同時編集)・REST・MCP | 多数 |
| `apps/web` | React SPA (Vite・Tailwind・Radix・CodeMirror・ECharts・i18next)・Pyodide のノートブック | 多数 |

下の 4 つは純粋な関数の集まりで、サーバーにも画面にも依存しない。

## エディタはサーバーに固く結ばれている

- `apps/web/src/editor/session/collab.ts` の `CollabSession` は、作るとすぐ `HocuspocusProvider` で `/collab` につなぐ。トークンは `api.collabToken(projectId)`。
- `EditorPage.tsx` はプロジェクトを `api.project(id)` で読み、利用者を `useMe()` で取る。
- モデルの置き場所は「プロジェクト」(サーバーの DB の Y.Doc)。ファイルではない。
- 外から埋め込む入口 (iframe 用のページ・postMessage の取り決め) は無い。`postMessage` を使うのはシミュレーションの Worker だけ。

つまり今の `apps/web` のビルドをそのまま iframe に入れても、WebVensim のサーバー無しでは開けない。

## `.mdl` に入らないもの

`.mdl` の書き出しに乗らないものがある (ARCHITECTURE.md の Y.Doc の節)。

- ノートブック (`doc.getMap('notebooks')`)。「`.mdl` には書き出さない」と明記
- SyntheSim の共有スライダーの値 (`doc.getMap('synthesim')`)。モデルの外
- スナップショット (サーバーの DB)
- シナリオ・グラフの定義は共有文書に入る。`.mdl` に何が残るかは書き出し (`packages/mdl/src/write.ts`) を見て確かめる必要がある (未確認)

こちらはファイルが正本なので、`.mdl` に入らないものは保存すると消える。

## AI まわり

- `POST /api/mcp`: MCP サーバー (Streamable HTTP・状態なし)。ツールは `list_projects`・`get_model`・`edit_model`・`simulate`・`analyze_loops`・`export_mdl`・`list_functions`・スナップショット 3 つ・ノートブック 5 つ。どれも「プロジェクト」を id か名前で指す。
- 認証は利用者ごとの API トークン (`wvt_...`)。
- 編集の操作 (`EditOp`) は `packages/edit/src/ops.ts` の zod のスキーマで、`.describe()` の説明が MCP のスキーマと Agent Skill の参照に流れる。操作を足すと REST・MCP・Skill・ノートブックに自動で出る。
- AI への説明文 (`apps/server/src/integrations/guide.ts`) は MCP の instructions と Skill の `SKILL.md` で共有。
- MCP のツールの処理 (`apps/server/src/mcp/tools.ts`) は、プロジェクトの解決 (DB) とモデルへの処理が同じ関数に混ざっている。モデルへの処理の中身は `packages/edit`・`packages/engine` を呼ぶだけ。
- ノートブックの Python はブラウザの Pyodide。AI からの実行は、その利用者が開いているブラウザに渡す (`notebook-runs`)。

## こちらの側の事実

- **チャットは MCP のホスト** (`apps/backend-rs/src/ai_chat/mcp.rs`)。サーバーの定義は `AI_MCP_CONFIG_PATH` / `AI_MCP_SERVERS_JSON` で全体に 1 つ。利用者ごとのトークンは持てない。
- チャットのツールは `ai_chat::tool_spec` の表 (`Tool`+`ToolSpec`)。ファイルを変えるツールは `ChangeFiles` の類で確認待ちになり、バックアップと read 強制がかかる (ai-edit-tool-safety)。MCP のツールが自分でファイルを書くと、この層を通らない。
- 外部の画面を取り込んだ前例は Scratch (`ScratchPreview.tsx`)。上流のビルドを GitHub Releases の束にし、`web-assets.manifest.json` で tag と sha256 を固定し、`scripts/assets-dist.py` で取る。同じオリジンの iframe と postMessage で、保存は `.sb3` のバイト列を PUT。
- `assets-dist.py` の manifest は 1 ファイルに `repo` と `release_tag` が 1 つずつ。別の manifest を作れば別のリポジトリのリリースを指せる。
- 本番の CSP は `script-src 'self'`。eval が要るものは専用の Worker とその Worker だけの CSP にしている (STEP の `STEP_WORKER_CONTENT_SECURITY_POLICY`)。WebVensim のエンジンは生成したコードを `new Function` で動かすので、シミュレーションの Worker に `'unsafe-eval'` が要る。
- Pyodide は既定で jsDelivr から読む。こちらの CSP では読めない。`vendor:python` で `public/python/` に写せる (約 30 MB)。割り込みに `SharedArrayBuffer` を使うので COOP/COEP も要る。
- 同時編集のサーバー (`api/editor_collab.rs`) は yrs で、文書は Y.Text `monaco` 1 本の前提。WebVensim の文書は Y.Map の集まりで形が違う。
- コンテナには Node.js 20 以上が入る (`setup/container/10-packages.sh`)。
- チャットには Python のサンドボックス (`run_code`) と、HTML を枠で動かす `create_simulation` がある。

## 未確認 (と、その後)

実装 (prs `webvensim-integration-2026-10-28.md`) で分かったことを各項目の後に書いた。

- WebVensim の画面を `sandbox` 付き (同じオリジンでない) iframe に入れたとき、シミュレーションの Worker が起動できるか。
  → 試さなかった。WebVensim の画面が HTML を差し込むのはノートブック (埋め込みでは出さない) だけで、`new Function` も Worker の中だけなので、Scratch と同じく同じオリジンの iframe にし、`connect-src 'none'` の方針で通信を止めた。
- `.mdl` を読んで書き出したとき、Vensim で作ったファイルの見た目 (スケッチの細部・色・フォント) がどこまで残るか。互換テストは数値 (0.1% 以内) だけを見ている。
  → 未確認のまま。保存すると WebVensim の書き出しの形になる。読めない部分 (マクロなど) は `wv:loaded` の警告としてビューアのバーに件数が出る。
- WebVensim の画面の狭い幅 (スマホ) での動き。
  → 右のパネルが全幅を取って図が見えなくなる。こちらでは 960×560 で組んで外から縮める (Scratch と同じ) ことにした。狭い幅に合わせた画面は上流の仕事。
- 今の `.mdl` が RAG のインデックスにどう入っているか (生のテキストのままか)。
