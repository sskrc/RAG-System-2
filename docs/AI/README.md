# docs/AI

AI エージェントとの作業記録。運用規約はリポジトリ直下の [CLAUDE.md](../../CLAUDE.md) にある。

| フォルダ | 中身 |
| --- | --- |
| [research/open/](research/open/) | 調査結果。まだ直していない |
| [research/done/](research/done/) | 調査結果。出た修正が全部入った (または、その話を行わないと決めた) |
| [plan/open/](plan/open/) | 修正方針。着手前または途中 |
| [plan/done/](plan/done/) | 修正方針。進捗表が全部 ✅ (または、行わないと決めた) |
| [prs/](prs/) | 修正内容。実装後に書く。移動しない |

一部だけ済んだ plan と research は、2026-09-28 に次の形に分けた。
済んだ部分は元の名前のまま `done/` に置き、残りは `<元の slug>-remaining-2026-09-28.md` として `open/` に置く。
コードのコメントが元の名前で指しているのは実装済みの設計なので、名前は done の側に残した。
経緯は [open-plans-split-2026-09-28.md](prs/open-plans-split-2026-09-28.md)。

## いま置いてあるもの

`done/` と `prs/` は数が多いので、ここには一覧を置かない。ファイル名の日付で並ぶ。

### research/open

| 文書 | 内容 |
| --- | --- |
| [remaining.md](research/open/remaining.md) | 常設の残課題表。個別監査と 2026-09-12 の全体監査の未解決分。項目番号はコード中の 100 箇所以上から参照されている |
| [project-audit-2026-09-25.md](research/open/project-audit-2026-09-25.md) | プロジェクト全体の監査。未修正の 279 件 (PA-n)。直したものは本文から消す |
| [ai-chat-session-storage-remaining-2026-09-28.md](research/open/ai-chat-session-storage-remaining-2026-09-28.md) | 会話をサーバーに移したあとに残る事実: 承認待ちがプロセス内のメモリにある・履歴を件数で選ぶ |
| [yomitoku-ocr-slow-remaining-2026-09-28.md](research/open/yomitoku-ocr-slow-remaining-2026-09-28.md) | OCR の主因を直したあとに残る事実: 検出器が次の律速・AR デコードが上限まで回る・版が 0.4.1 に張り付く |
| [chat-context-window-display-2026-09-22.md](research/open/chat-context-window-display-2026-09-22.md) | チャットのコンテキストのリングで残っている穴 (ホスト型 API には分母の出所がない) |
| [chat-prompt-fixed-overhead-2026-09-22.md](research/open/chat-prompt-fixed-overhead-2026-09-22.md) | 「こんにちは」が 5,972 トークンになる、プロンプトの固定費の内訳 |
| [editor-ai-chat-ctrl-l-2026-09-20.md](research/open/editor-ai-chat-ctrl-l-2026-09-20.md) | テキストエディタにフォーカスがあると Ctrl+L で AI チャットが開かない |
| [midi-player-timing-2026-09-20.md](research/open/midi-player-timing-2026-09-20.md) | MIDI プレイヤーの主因を直したあとに残る事実 (Set Tempo が効かない など) |
| [photo-preview-cache-loss-2026-09-20.md](research/open/photo-preview-cache-loss-2026-09-20.md) | 写真プレビューの主因を直したあとに残る事実 (動画サムネが `-ss 1` 固定 など) |
| [virtual-disk-preview-oom-2026-09-24.md](research/open/virtual-disk-preview-oom-2026-09-24.md) | 仮想 HDD を開くと OOM になる件の経路ごとの事実 |
| [vision-model-fallback-2026-09-21.md](research/open/vision-model-fallback-2026-09-21.md) | ビジョンモデルのフォールバックの現状 (チャットは行の順送り、RAG index は乗り換えない) |

### plan/open

| 文書 | 内容 |
| --- | --- |
| [project-audit-fixes-remaining-2026-09-28.md](plan/open/project-audit-fixes-remaining-2026-09-28.md) | 全体監査の修正の残り 段 4〜21 (279 件)。済んだ段 0〜3 は [plan/done](plan/done/project-audit-fixes-2026-09-26.md) |
| [image-search-unified-remaining-2026-09-28.md](plan/open/image-search-unified-remaining-2026-09-28.md) | 画像検索の統合の残り: 段 7 の実機検証と、実装から漏れた小さな項目 |
| [video-search-remaining-2026-09-28.md](plan/open/video-search-remaining-2026-09-28.md) | 動画のフレーム単位化の残り: 文字起こしからの時刻・`media_type` での絞り込み・検証 |
| [ai-chat-multi-session-remaining-2026-09-28.md](plan/open/ai-chat-multi-session-remaining-2026-09-28.md) | AI チャットの複数会話の任意の後段 5 項目 |
| [index-group-aware-scheduling-remaining-2026-09-28.md](plan/open/index-group-aware-scheduling-remaining-2026-09-28.md) | 索引のグループ割り振りの実機検証 (今の dev はキャプションの行が 1 本なので、そのままではできない) |
| [yomitoku-ocr-speedup-remaining-2026-09-28.md](plan/open/yomitoku-ocr-speedup-remaining-2026-09-28.md) | OCR 高速化の段 2〜6 (fp16・検出器・AR の上限・所要時間の記録・Python 3.13) |
