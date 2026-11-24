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
| [ai-router-security-review-remaining-2026-11-02.md](research/done/ai-router-security-review-remaining-2026-11-02.md) | AI-Router のセキュリティの見直し ([ai-router-security-review-2026-11-01.md](research/done/ai-router-security-review-2026-11-01.md)) の、確かめられていない範囲 (MCP の uid・実機の関門・RAG-System 本体の許可ホストの検査) |
| [ai-chat-dev-s4-findings-remaining-2026-11-14.md](research/done/ai-chat-dev-s4-findings-remaining-2026-11-14.md) | dev の実機で見つかったチャットの不具合のうち、ai-chat の側で直している分 (読むツールの結果の本文が届かない・画像を読めない行での `video_frames`)。直ったら dev で確かめ直してから `done/` へ |
| [architecture-review-remaining-2026-11-15.md](research/done/architecture-review-remaining-2026-11-15.md) | 設計の監査の残り 14 項目のうち、AR-107 の使われない pub だけ。ほかの 13 項目は [architecture-review-remaining-2026-10-26.md](research/done/architecture-review-remaining-2026-10-26.md)。直し方は [architecture-review-leftovers-remaining-2026-11-15.md](plan/done/architecture-review-leftovers-remaining-2026-11-15.md) |
| [dead-pub-items-2026-10-30.md](research/done/dead-pub-items-2026-10-30.md) | 使われない pub の 17 件 (AR-107)。消すか残すかの判断待ち |
| [fm-music-viewer-2026-11-14.md](research/done/fm-music-viewer-2026-11-14.md) | FM 音源ビューアの形式・コア・プレイヤー・組み込みの調査。F5・F8・F9・F10・F11・F13 の事実がまだ要るので `open/` に残す。残りの方針は [fm-music-viewer-remaining-2026-11-15.md](plan/done/fm-music-viewer-remaining-2026-11-15.md)。済んだ分の事実は [fm-chip-cores-2026-11-15.md](research/done/fm-chip-cores-2026-11-15.md)・[fm-compat-preview-2026-11-15.md](research/done/fm-compat-preview-2026-11-15.md) |
| [lfm3-on-linux-2026-10-28.md](research/done/lfm3-on-linux-2026-10-28.md) | LFM3 は Linux の Ollama では動かない (MLX が要る)。※本物の作業ツリーでは `research/done/` への移動が利用者の手でステージ済み |
| [security-leftovers-remaining-2026-10-31.md](research/done/security-leftovers-remaining-2026-10-31.md) | セキュリティの精査で見送ったもの・見ていない範囲・直した後に残った別の問題 (旧 remaining.md の 38〜47 の残り。済んだ 39 と 46 の 7z は [security-leftovers-remaining-2026-10-26.md](research/done/security-leftovers-remaining-2026-10-26.md))。直し方は [security-leftovers-fixes-2026-10-30.md](plan/done/security-leftovers-fixes-2026-10-30.md) |
| [yue2-capabilities-2026-10-29.md](research/done/yue2-capabilities-2026-10-29.md) | YuE2 と YuE2-Turbo でできること。方針 [yue2-music-backends-2026-10-29.md](plan/done/yue2-music-backends-2026-10-29.md) の実機の段が残る |

### plan/open

| 文書 | 内容 |
| --- | --- |
| [ai-router-remaining-2026-11-02.md](plan/done/ai-router-remaining-2026-11-02.md) | AI-Router (AI の機能を RAG-System から別のサーバーに分ける) の残り: D2 (リポジトリの分離は済み。残りは switch-remaining)・C3 と C5 の実機の確かめ・設計の判断が要る持ち越し。済んだ段 A・B・R・C・F・D1・D3 の設計は [ai-router-2026-11-01.md](plan/done/ai-router-2026-11-01.md)、プロンプトは [ai-router-sonnet-prompts-2026-11-01.md](plan/done/ai-router-sonnet-prompts-2026-11-01.md)、調査は [ai-router-current-state-2026-11-01.md](research/done/ai-router-current-state-2026-11-01.md) |
| [ai-router-switch-remaining-2026-11-07.md](plan/done/ai-router-switch-remaining-2026-11-07.md) | D2 の段 5b の残り: CI を動かして確かめる (Actions の秘密と課金が要る)・`wav.rs` の写し (AI-Router 側が音の長さを返してから)・画面の規約の番人の持ち主。済んだ分は [ai-router-switch-2026-11-02.md](plan/done/ai-router-switch-2026-11-02.md) |
| [ai-router-security-fixes-remaining-2026-11-02.md](plan/done/ai-router-security-fixes-remaining-2026-11-02.md) | 段 S (セキュリティの見直しの直し) の残り ([ai-router-2026-11-01.md](plan/done/ai-router-2026-11-01.md) の段 S): 実機の関門 (`cargo audit`・Caddy・AI ノード)・MCP の uid・`read_header`・RAG-System 本体の許可ホストの検査 |
| [chat-features-remaining-2026-10-24.md](plan/done/chat-features-remaining-2026-10-24.md) | AI チャットと AI サービスの機能追加の残り: 実機の確認 (Z)。カメラの文の吹き出しと削除 (H4) は 10-30 に済んだ。判断待ちは 10-30 に全部決まった |
| [chat-ask-user-remaining-2026-10-29.md](plan/done/chat-ask-user-remaining-2026-10-29.md) | ask_user の実機の確認 (Anthropic の行・音声会話) |
| [architecture-review-leftovers-remaining-2026-11-15.md](plan/done/architecture-review-leftovers-remaining-2026-11-15.md) | 設計の監査の残りの直し ([済んだ 13 項目](plan/done/architecture-review-leftovers-2026-10-30.md)) のうち、AR-107 の使われない pub 17 件を 0 にして CI の `continue-on-error` を外す |
| [yue2-music-backends-2026-10-29.md](plan/done/yue2-music-backends-2026-10-29.md) | 音楽生成の 2 系統。別の PC の作業 (B0) と本物での確認 (B11) が残る |
| [fm-music-viewer-remaining-2026-11-15.md](plan/done/fm-music-viewer-remaining-2026-11-15.md) | FM 音源ビューアの残り: F2e-2 (PMD の欠け)・F5 (VGM ほか。libvgm は使わず自前で書く決め)・F8 (GME)・F9・F10・F11 の音色ファイル・F12 のサーバー側・F13 (全体の検証・耳での聴き取り・Release)・細かい残り。済んだ分は [fm-music-viewer-2026-11-14.md](plan/done/fm-music-viewer-2026-11-14.md)・[fm-chip-core-choice-2026-11-15.md](plan/done/fm-chip-core-choice-2026-11-15.md)・[fm-compat-preview-2026-11-15.md](plan/done/fm-compat-preview-2026-11-15.md) |
| [cleanup-and-dev-redeploy-leftovers-2026-11-15.md](plan/done/cleanup-and-dev-redeploy-leftovers-2026-11-15.md) | ui-kit の解体のあとの実画面の確認・`variant`・`benchmarks/`・dev のバックエンドの作り直し (窓 204・ai-chat v0.3.0・死んだコードの削除)・`rag-frontend-dev` の起動前処理の実機確認・利用者の作業 |

## remaining.md の廃止 (2026-10-13)

`research/open/remaining.md` は、番号つきの常設の残課題表だった。未解決の項目は 4・8・28・10・33・38〜47 の 13 件だけで、残りの本文は、解決済みの番号をコードのコメント (約 160 箇所) から指し続けるための置き場になっていた。
そこで、未解決の項目と、決着済みの判断を、種類ごとに上の調査文書へ移して廃止した。本文は書き換えずに移している。

- 決着済みのもの: [frontend-design-decisions-2026-10-13.md](research/done/frontend-design-decisions-2026-10-13.md) (行わないと決めた判断と、退行を止める検査の一覧)、[settled-limits-and-non-issues-2026-10-13.md](research/done/settled-limits-and-non-issues-2026-10-13.md) (仕様として確定した制限と、問題ではないと判断したもの。旧 W-1・W-24 の測定を含む)。
- コードのコメントからは、解決済みの番号への参照を外した (文は残してある)。未解決・決着済みの項目を指していたものは、上のファイル名に直した。
- 過去の文書 (`plan/done/`・`prs/`・`research/done/`) に残る「remaining.md 12」「W-21」などの番号は、廃止前の表の番号である。当時の本文は git の履歴にある: `git log --diff-filter=D --format=%h -- docs/AI/research/open/remaining.md` で削除のコミットを探し、`git show <そのコミット>^:docs/AI/research/open/remaining.md` で読む。
