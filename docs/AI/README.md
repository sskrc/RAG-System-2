# docs/AI

AI エージェントとの作業記録。運用規約はリポジトリ直下の [CLAUDE.md](../../CLAUDE.md) にある。

| フォルダ | 中身 |
| --- | --- |
| [research/open/](research/open/) | 調査結果。まだ直していない |
| [research/done/](research/done/) | 調査結果。出た修正が全部入った (または、その話を行わないと決めた) |
| [plan/open/](plan/open/) | 修正方針。着手前または途中 |
| [plan/done/](plan/done/) | 修正方針。進捗表が全部 ✅ (または、行わないと決めた) |
| [prs/](prs/) | 修正内容。実装後に書く。移動しない |
| [imported/](imported/) | ほかのリポジトリ (ai-chat・AI-Router) の文書の写し。このリポジトリのコードが名指すものだけを、元を廃止しても読めるように取り込んだ (2026-11-24、Issue #1)。直さない・移動しない |

一部だけ済んだ plan と research は、済んだ部分を元の名前のまま `done/` に置き、残りを `<元の slug>-remaining-YYYY-MM-DD.md` として `open/` に置く。
コードのコメントが元の名前で指しているのは実装済みの設計なので、名前は done の側に残す。
2026-09-28 に初めてこの形で分け ([open-plans-split-2026-09-28.md](prs/open-plans-split-2026-09-28.md))、2026-09-29 に CLAUDE.md の規約にした。

## いま置いてあるもの

`done/` と `prs/` は数が多いので、ここには一覧を置かない。ファイル名の日付で並ぶ。

2026-11-24 に open の調査と方針をすべて片付けた ([open-docs-cleanup-2026-11-24.md](plan/done/open-docs-cleanup-2026-11-24.md))。
利用者の操作が要るものは [user-actions-2026-11-24.md](plan/open/user-actions-2026-11-24.md) に集める。
2026-12-01 からは、実装が入った plan と research はすぐ `done/` に移し、利用者の確認だけが残る行はこの文書へ写す
(CLAUDE.md の「移動のタイミング」、経緯は [open-docs-done-after-implementing-2026-12-01.md](prs/open-docs-done-after-implementing-2026-12-01.md))。
`open/` にあるのは、まだ直していないもの・利用者の判断を待つものだけ。

## remaining.md の廃止 (2026-10-13)

`research/open/remaining.md` は、番号つきの常設の残課題表だった。未解決の項目は 4・8・28・10・33・38〜47 の 13 件だけで、残りの本文は、解決済みの番号をコードのコメント (約 160 箇所) から指し続けるための置き場になっていた。
そこで、未解決の項目と、決着済みの判断を、種類ごとに上の調査文書へ移して廃止した。本文は書き換えずに移している。

- 決着済みのもの: [frontend-design-decisions-2026-10-13.md](research/done/frontend-design-decisions-2026-10-13.md) (行わないと決めた判断と、退行を止める検査の一覧)、[settled-limits-and-non-issues-2026-10-13.md](research/done/settled-limits-and-non-issues-2026-10-13.md) (仕様として確定した制限と、問題ではないと判断したもの。旧 W-1・W-24 の測定を含む)。
- コードのコメントからは、解決済みの番号への参照を外した (文は残してある)。未解決・決着済みの項目を指していたものは、上のファイル名に直した。
- 過去の文書 (`plan/done/`・`prs/`・`research/done/`) に残る「remaining.md 12」「W-21」などの番号は、廃止前の表の番号である。当時の本文は git の履歴にある: `git log --diff-filter=D --format=%h -- docs/AI/research/open/remaining.md` で削除のコミットを探し、`git show <そのコミット>^:docs/AI/research/open/remaining.md` で読む。
