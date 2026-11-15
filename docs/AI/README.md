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
| [architecture-review-remaining-2026-10-26.md](research/open/architecture-review-remaining-2026-10-26.md) | 設計の監査 (AR-1〜119) の方針が全段済んだ後に残った 14 項目。済んだ AR-39・AR-48・AR-55 は [architecture-review-remaining-2026-10-19.md](research/done/architecture-review-remaining-2026-10-19.md)、そのほかの済んだ部分は [元の文書](research/done/architecture-review-2026-10-10.md)。直し方は [architecture-review-leftovers-2026-10-30.md](plan/open/architecture-review-leftovers-2026-10-30.md) |
| [ai-router-security-review-remaining-2026-11-02.md](research/open/ai-router-security-review-remaining-2026-11-02.md) | AI-Router のセキュリティの見直し ([ai-router-security-review-2026-11-01.md](research/done/ai-router-security-review-2026-11-01.md)) の、確かめられていない範囲 (MCP の uid・実機の関門・RAG-System 本体の許可ホストの検査) |
| [dead-pub-items-2026-10-30.md](research/open/dead-pub-items-2026-10-30.md) | 使われない pub の 17 件 (AR-107)。消すか残すかの判断待ち |
| [security-leftovers-remaining-2026-10-31.md](research/open/security-leftovers-remaining-2026-10-31.md) | セキュリティの精査で見送ったもの・見ていない範囲・直した後に残った別の問題 (旧 remaining.md の 38〜47 の残り。済んだ 39 と 46 の 7z は [security-leftovers-remaining-2026-10-26.md](research/done/security-leftovers-remaining-2026-10-26.md))。直し方は [security-leftovers-fixes-2026-10-30.md](plan/done/security-leftovers-fixes-2026-10-30.md) |
| [yue2-capabilities-2026-10-29.md](research/open/yue2-capabilities-2026-10-29.md) | YuE2 と YuE2-Turbo でできること。方針 [yue2-music-backends-2026-10-29.md](plan/open/yue2-music-backends-2026-10-29.md) の実機の段が残る |

### plan/open

| 文書 | 内容 |
| --- | --- |
| [ai-router-remaining-2026-11-02.md](plan/open/ai-router-remaining-2026-11-02.md) | AI-Router (AI の機能を RAG-System から別のサーバーに分ける) の残り: D2 (リポジトリの分離は済み。残りは switch-remaining)・C3 と C5 の実機の確かめ・設計の判断が要る持ち越し。済んだ段 A・B・R・C・F・D1・D3 の設計は [ai-router-2026-11-01.md](plan/done/ai-router-2026-11-01.md)、プロンプトは [ai-router-sonnet-prompts-2026-11-01.md](plan/done/ai-router-sonnet-prompts-2026-11-01.md)、調査は [ai-router-current-state-2026-11-01.md](research/done/ai-router-current-state-2026-11-01.md) |
| [ai-router-switch-remaining-2026-11-07.md](plan/open/ai-router-switch-remaining-2026-11-07.md) | D2 の段 5b の残り: CI を動かして確かめる (Actions の秘密と課金が要る)・`wav.rs` の写し (AI-Router 側が音の長さを返してから)・画面の規約の番人の持ち主。済んだ分は [ai-router-switch-2026-11-02.md](plan/done/ai-router-switch-2026-11-02.md) |
| [ai-router-security-fixes-remaining-2026-11-02.md](plan/open/ai-router-security-fixes-remaining-2026-11-02.md) | 段 S (セキュリティの見直しの直し) の残り ([ai-router-2026-11-01.md](plan/done/ai-router-2026-11-01.md) の段 S): 実機の関門 (`cargo audit`・Caddy・AI ノード)・MCP の uid・`read_header`・RAG-System 本体の許可ホストの検査 |
| [chat-features-remaining-2026-10-24.md](plan/open/chat-features-remaining-2026-10-24.md) | AI チャットと AI サービスの機能追加の残り: 実機の確認 (Z)。カメラの文の吹き出しと削除 (H4) は 10-30 に済んだ。判断待ちは 10-30 に全部決まった |
| [chat-ask-user-remaining-2026-10-29.md](plan/open/chat-ask-user-remaining-2026-10-29.md) | ask_user の実機の確認 (Anthropic の行・音声会話) |
| [architecture-review-leftovers-2026-10-30.md](plan/open/architecture-review-leftovers-2026-10-30.md) | 設計の監査の残り 14 項目の直し。AR-107 の pub の死蔵 (17 件、[dead-pub-items-2026-10-30.md](research/open/dead-pub-items-2026-10-30.md)) だけが残る (AR-8・AR-110 は行わない) |
| [security-leftovers-fixes-2026-10-30.md](plan/done/security-leftovers-fixes-2026-10-30.md) | セキュリティの精査の残り (39・42・45〜47) の直し |
| [yue2-music-backends-2026-10-29.md](plan/open/yue2-music-backends-2026-10-29.md) | 音楽生成の 2 系統。別の PC の作業 (B0) と本物での確認 (B11) が残る |

## remaining.md の廃止 (2026-10-13)

`research/open/remaining.md` は、番号つきの常設の残課題表だった。未解決の項目は 4・8・28・10・33・38〜47 の 13 件だけで、残りの本文は、解決済みの番号をコードのコメント (約 160 箇所) から指し続けるための置き場になっていた。
そこで、未解決の項目と、決着済みの判断を、種類ごとに上の調査文書へ移して廃止した。本文は書き換えずに移している。

- 決着済みのもの: [frontend-design-decisions-2026-10-13.md](research/done/frontend-design-decisions-2026-10-13.md) (行わないと決めた判断と、退行を止める検査の一覧)、[settled-limits-and-non-issues-2026-10-13.md](research/done/settled-limits-and-non-issues-2026-10-13.md) (仕様として確定した制限と、問題ではないと判断したもの。旧 W-1・W-24 の測定を含む)。
- コードのコメントからは、解決済みの番号への参照を外した (文は残してある)。未解決・決着済みの項目を指していたものは、上のファイル名に直した。
- 過去の文書 (`plan/done/`・`prs/`・`research/done/`) に残る「remaining.md 12」「W-21」などの番号は、廃止前の表の番号である。当時の本文は git の履歴にある: `git log --diff-filter=D --format=%h -- docs/AI/research/open/remaining.md` で削除のコミットを探し、`git show <そのコミット>^:docs/AI/research/open/remaining.md` で読む。
