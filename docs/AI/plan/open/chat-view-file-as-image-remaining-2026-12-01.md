# チャットの道具 view_file: 残り (2026-12-01)

元の方針は `chat-view-file-as-image-2026-12-01.md` (plan、done)。調査は同じ名前の research (done)。実装の記録は
`prs/chat-view-file-2026-12-01.md`。道具 `view_file` は入っていて、ここは元の表で「一部」「dev で通すのを待つ」だった行の残りだけ。

1 件済んで検証が通るごとに ✅ を付ける (先書きしない)。

| # | 中身 | 元の段 | 待つもの | 状態 |
| --- | --- | --- | --- | --- |
| R1 | DICOM の枚: DICOM のビューアの行に `takes` (枚を選ぶ欄) を宣言し、`props` が `openAt` から読む。`registry.test.ts` の突き合わせに乗せる | V6 | なし (Claude) |✅ 12-21 (code-leftovers-2026-12-20.md L14)。枚は `page` で受ける。何枚もある実物で描くのは R2・R4 で見る |
| R2 | 閉じ込めた dev のブラウザ (利用者ごとの cgroup) で、3D・STEP・DICOM・KiCad・ガーバーを描き、メモリと描き終わりの判定を見る。ガーバーは rich metadata が要る | P0 | dev のログイン (利用者) | |
| R3 | 文書の頁の一部 (`document_pages::draw_page_part`) を dev の変換器で通す (ホストは変換器を起こせず、実物の試験が飛ぶ) | V1 | dev | |
| R4 | dev のチャットで Qwen (`qwen3.8-27b`) と通す: 3D の向き・ガーバーの zip・DICOM・PDF の頁の一部・会話のファイル | V3・V4・V5・V7 | dev のログイン (利用者) | |
| R5 | 会話のファイルのアーカイブ (ガーバーの zip など) を描けるようにするか。会話のファイルにアーカイブの取り出しの道を足すことになる | V9 | 利用者の判断 | |
| R6 | 上が済んだら、確かめたことを prs に 1 本書く (`chat-view-file-2026-12-01.md` の続き) | V8 | R1〜R4 | |
