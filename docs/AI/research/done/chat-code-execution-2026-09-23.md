# AIチャットにコード実行 (Gemini 風) を足せるか — 現状調査 (2026-09-23)

この調査から出た修正は **案 B** として全部入った:
[plan/done/chat-code-execution-2026-09-24.md](../../plan/done/chat-code-execution-2026-09-24.md) /
[prs/chat-code-execution-2026-09-24.md](../../prs/chat-code-execution-2026-09-24.md)。
以下は判断の材料として残す当時の事実。

「グラフを表示する」は **今日でもできる**。足りないのは **実行** の方。
この 2 つは別の話なので、まず分けて記録する。

## Gemini の「コード実行」が実際にやっていること

1. モデルが Python を書く
2. **サンドボックスで走らせる** (ネットワーク無し・数十秒で打ち切り)
3. stdout と、matplotlib が吐いた PNG を結果としてモデルに返す
4. 失敗したらモデルがエラーを読んで書き直し、もう一度走らせる
5. 最終的な絵と数値を会話に貼る

このうち 1・5 はこのリポジトリに既にある。2・3・4 が無い。

## 既にあるもの (表示側)

| 部品 | 場所 | 状態 |
| --- | --- | --- |
| コードフェンスの分岐点 | `GrowiMarkdownPreview.tsx` の `CodeBlock` | `mermaid` / `plantuml` / `katex` / 区切りテーブルが既に分岐済み。1 本足すだけで新しい描画先を持てる |
| 図を描く能力 | `mermaid` 11.16 (`xychart-beta` / `pie`)、`@viz-js/viz` (graphviz)、KaTeX | 依存追加なしで折れ線・棒・円は描ける |
| モデルへの告知 | `prompt.rs:274` | 「図は ```mermaid / ```plantuml が使える」と既にシステムプロンプトに書いてある |
| ツールが画像を残す経路 | `image_upscale` → storage に PNG を書き、trace とパネルに出す | 「ツールが作ったファイルを会話に出す」は前例がある |
| ファイルを会話に貼る | `present_files` (`ToolKind::PresentFiles`) | 同上 |

つまり**モデルが既に手元に持っている数値を絵にするだけ**なら、
プロンプトに 1 行足すだけで今日から動く。チャート専用ライブラリは
`package.json` に無い (recharts / chart.js / plotly いずれも未導入)。

## 無いもの (実行側)

- **任意コードを走らせる口が 1 つも無い。** `ToolKind` (`ai_chat/mod.rs:131-155`) の 23 個は
  すべて用途固定 (検索・読み書き・ffmpeg・yt-dlp・アップスケール・MCP・task・todo)。
  shell も eval も無い。
- **プロセス起動は固定バイナリだけ。** `Command::new` の呼び出し箇所 (ffmpeg / yt-dlp /
  whisper / exiftool など) は全部名前が決まっている。引数にユーザー文字列は流れるが、
  実行ファイル自体は選べない。
- **隔離の道具が 1 つも入っていない。** `bwrap` / `nsjail` / `firejail` / `seccomp` /
  `unshare` / `systemd-run` を `apps` `scripts` `deploy` 全体で grep して 0 件。
- **バックエンドは root で動いている。** `async-setup.sh` の `rag-backend.service` には
  `User=` が無く、FUSE を mount する。`rag-index-worker` と `rag-*` (AI サービス) には
  `NoNewPrivileges=yes` / `ProtectSystem=full` が付いているが、**バックエンドには付いていない**。
  → バックエンドのプロセス内・同一ユーザーでコードを走らせる案は検討対象にすらならない。

## 使える土台

- **docker は既に前提。** `async-setup.sh` が docker を install / `enable --now` し、
  Qdrant・Collabora・Authentik の PostgreSQL をコンテナで動かしている。
  サーバー側サンドボックスを足すのに新しいインフラは要らない。
- **ブラウザ内実行の前例が 2 つある。**
  - `TextEditor.tsx`: sucrase で TSX をコンパイルし、importmap 付きの
    sandbox iframe で React コンポーネントを実際に走らせている
  - `V86Preview.tsx`: x86 ゲストを丸ごとブラウザで動かしている
  「閲覧者のマシンで、ブラウザの隔離に任せて走らせる」はこの repo の既定路線。
- **WASM ランタイムの置き場が決まっている。** `public/libs/` にベンダリングし、
  `web-assets.manifest.json` + GitHub Releases で配る (ruffle / scratch と同じ)。
- **承認の 2 段が既にある。** `approval.rs` の `settle_pending_result` に
  `pending_operation` を返せば、「確認を挟む / full access なら即実行」に自動で乗る。
- **ツール 1 本の配線箇所**は 5 つ: `mod.rs` の `ToolKind`、`schema.rs` の
  `base_tool_definitions`、`tools.rs` の `dispatch_tool`、`runtime.rs:577-670` の
  引数キー別名表、フロントの trace 表示。

## 取りうる形

| | 実行場所 | できること | 主なコスト |
| --- | --- | --- | --- |
| **A. フロント完結** | ブラウザ (Pyodide を sandbox iframe で) | numpy / matplotlib が動く。図も数値も出る。サーバーは 1 バイトも実行しない | 初回 10MB 級の WASM ダウンロード。`public/libs/` + web-assets 配布の手当て。storage 上のファイルを読ませるにはフロントが明示的に渡す必要がある |
| **B. サーバー側コンテナ** | `docker run --network none --read-only` + CPU/メモリ/時間上限 | ユーザーが見られる storage のファイルをそのまま解析できる。結果 PNG を storage に書き戻せる (`image_upscale_worker` と同じ形) | ジョブキューとワーカーが 1 本増える。root のバックエンドから docker を叩く経路のセキュリティ審査が要る |
| **C. 実行しない** | しない | モデルが持っている数値を ```mermaid xychart や JSON 仕様のフェンスで描くだけ | `CodeBlock` に分岐 1 本 + `prompt.rs` に 1 行。実行リスクゼロ。計算はモデルの暗算のままなので数字は保証されない |

## 決めるときに効く制約

- **ACL を迂回させないこと。** 全ツールが `check_visible` / `check_writable` を手で通す規約
  (`security-audit-2026-09`)。サンドボックスが storage を読むなら、読む主体はあくまで
  バックエンドで、uid のチェックを通した中身だけをサンドボックスに渡す形にする。
- **内部トークンはサンドボックスに触れさせない。** 公開経路から uid を詐称できる万能鍵なので、
  B を採るなら `--network none` は交渉の余地がない。
- **B の出力ファイルはアップロード扱いの経路に乗せる。** 派生生成はアップロード限定という
  既存方針 (`media-job-gate-and-derivatives`) と矛盾させないこと。
