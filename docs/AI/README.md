# docs/AI

AI エージェントとの作業記録。運用規約はリポジトリ直下の [CLAUDE.md](../../CLAUDE.md) にある。

| フォルダ | 中身 |
| --- | --- |
| [research/open/](research/open/) | 調査結果。まだ直していない |
| [research/done/](research/done/) | 調査結果。出た修正が全部入った |
| [plan/open/](plan/open/) | 修正方針。着手前または途中 |
| [plan/done/](plan/done/) | 修正方針。進捗表が全部 ✅ |
| [prs/](prs/) | 修正内容。実装後に書く。移動しない |

## いま置いてあるもの

### research/open

| 文書 | 内容 |
| --- | --- |
| [remaining.md](research/open/remaining.md) | 常設の残課題表。個別監査と 2026-09-12 の全体監査の未解決分。項目番号はコード中の 100 箇所以上から参照されている |
| [agent-tooling-2026-09-17.md](research/open/agent-tooling-2026-09-17.md) | AI エージェント向け設定 (CLAUDE.md / skill / hook / MCP / 個人メモリ) の現状。手順と不変条件がリポジトリ外にある実測 |
| [frontend-style-management-2026-09-17.md](research/open/frontend-style-management-2026-09-17.md) | フロントエンドのスタイル管理の監査。検査 11 本は CI で回っていて全パス。ずれ 7 件はすべて「検査が片方向」「検査の外側」の形 |

### plan/open

| 文書 | 内容 |
| --- | --- |
| [agent-tooling-2026-09-17.md](plan/open/agent-tooling-2026-09-17.md) | 上の調査を受けた改善プラン 段 1〜6。入れないもの (MCP / カスタム subagent / 自動 commit hook) の理由も含む |
| [frontend-design-system-2026-09-17.md](plan/open/frontend-design-system-2026-09-17.md) | スタイル監査を受けた 段 1〜10。番人の穴 5 件 (A 群) → コンポーネント共通化 4 件 (B 群) → 置き場所。採らない案の理由も含む |

### plan/done

| 文書 | 内容 |
| --- | --- |
| [frontend-style-plan-2026-09-15.md](plan/done/frontend-style-plan-2026-09-15.md) | フロントエンドのスタイル合理化 段 1〜9。実測値と**採らなかった案の理由**を残すための文書 |
| [media-job-queue-2026-09-16.md](plan/done/media-job-queue-2026-09-16.md) | 派生生成のアップロード限定化と ffmpeg の優先度キュー |
| [progress-2026-09-15.md](plan/done/progress-2026-09-15.md) | remaining.md から抜いた 7 項目の実装リスト |
