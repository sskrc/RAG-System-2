# docs/AI

AI エージェントとの作業記録。運用規約はリポジトリ直下の [CLAUDE.md](../../CLAUDE.md) にある。

| フォルダ | 中身 |
| --- | --- |
| [research/open/](research/open/) | 調査結果。まだ直していない |
| [research/done/](research/done/) | 調査結果。出た修正が全部入った (または、その話を行わないと決めた) |
| [plan/open/](plan/open/) | 修正方針。着手前または途中 |
| [plan/done/](plan/done/) | 修正方針。進捗表が全部 ✅ (または、行わないと決めた) |
| [prs/](prs/) | 修正内容。実装後に書く。移動しない |

一部だけ済んだ plan と research は、済んだ部分を元の名前のまま `done/` に置き、残りを `<元の slug>-remaining-YYYY-MM-DD.md` として `open/` に置く。
コードのコメントが元の名前で指しているのは実装済みの設計なので、名前は done の側に残す。
2026-09-28 に初めてこの形で分け ([open-plans-split-2026-09-28.md](prs/open-plans-split-2026-09-28.md))、2026-09-29 に CLAUDE.md の規約にした。

## いま置いてあるもの

`done/` と `prs/` は数が多いので、ここには一覧を置かない。ファイル名の日付で並ぶ。

### research/open

| 文書 | 内容 |
| --- | --- |
| [remaining.md](research/open/remaining.md) | 常設の残課題表。個別監査と 2026-09-12 の全体監査の未解決分。項目番号はコード中の 100 箇所以上から参照されている |
| [project-audit-2026-09-25.md](research/done/project-audit-2026-09-25.md) | プロジェクト全体の監査。未修正の 1 件 (PA-n)。直したものは本文から消す |
| [security-review-2026-10-07.md](research/open/security-review-2026-10-07.md) | 2 回目のセキュリティの精査。未修正の 1 件 (SC-n、critical 0 / high 0 / medium 0 / low 1)。直したものは本文から消す |

### plan/open

| 文書 | 内容 |
| --- | --- |
| [project-audit-fixes-remaining-2026-09-28.md](plan/done/project-audit-fixes-remaining-2026-09-28.md) | 全体監査の修正の残り 段 4〜21 (1 件)。済んだ段 0〜3 は [plan/done](plan/done/project-audit-fixes-2026-09-26.md) |
| [security-review-fixes-2026-10-07.md](plan/open/security-review-fixes-2026-10-07.md) | 2 回目のセキュリティの精査 (SC-n) の修正。段 1〜10 (80 件、段 1〜9 と段 10 の途中まで、79 件が済み)、着手前に決めることが 8 点。記録は [prs](prs/security-review-fixes-2026-10-07.md) |
| [hashed-installs-2026-10-10.md](plan/open/hashed-installs-2026-10-10.md) | root が入れる Python と pnpm をハッシュで固定する (SC-72 を切り出した)。段 1〜5 |
