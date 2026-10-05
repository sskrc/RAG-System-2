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
| [spa-csp-blockers-2026-10-05.md](research/open/spa-csp-blockers-2026-10-05.md) | SPA に `script-src` の CSP を付けると壊れるもの (`srcdoc` の 4 つのプレビュー・MIDI の音色・別のアプリのページ) と、ヘッダを付ける場所 |
| [project-audit-2026-09-25.md](research/open/project-audit-2026-09-25.md) | プロジェクト全体の監査。未修正の 1 件 (PA-n)。直したものは本文から消す |

### plan/open

| 文書 | 内容 |
| --- | --- |
| [project-audit-fixes-remaining-2026-09-28.md](plan/open/project-audit-fixes-remaining-2026-09-28.md) | 全体監査の修正の残り 段 4〜21 (1 件)。済んだ段 0〜3 は [plan/done](plan/done/project-audit-fixes-2026-09-26.md) |
| [spa-csp-2026-10-05.md](plan/open/spa-csp-2026-10-05.md) | SPA の CSP: 先に `srcdoc` のインラインのスクリプトをやめ、音色を自前で置き、Caddy と `/share` にヘッダを付ける (段 1〜5)。監査の段 4 から切り出した |
| [research-open-backlog-remaining-2026-10-05.md](plan/open/research-open-backlog-remaining-2026-10-05.md) | remaining.md の未解決の残りの直し方 (W-22・W-4・17・W-26・28 など)。2026-10-05 に、合理的でない・スマートでない直し方を改めた。済んだ段 A・B は [plan/done](plan/done/research-open-backlog-2026-09-29.md) |
