# Claude だけで進められる残りを片付ける (2026-12-20)

利用者の依頼 (2026-12-20): 開いている文書のうち、利用者の操作や判断を待たずにコードで直せるものを全部やる。

元の文書 (どれも `open/` か `done/` のどちらか):

- `live-sync-audit-remaining-2026-12-15.md` (research): B1・B2・B6・B7・B8・B10・B13
- `chat-reply-cut-at-output-limit-2026-11-25.md` (research): 出力の上限で切れた答え
- `yt-dlp-youtube-bot-check-2026-12-18.md` (research): 失敗の理由が記録に残らない
- `webm-audio-only-remaining-2026-12-15.md` (plan): R1〜R3
- `chat-view-file-as-image-remaining-2026-12-01.md` (plan): R1 (DICOM の枚)
- `claude-sheet-collabora-remaining-2026-12-05.md` (plan): 段 0 (読み取り専用のファイルでの `sheet_edit`)

試験は、型の検査と、触ったモジュールの試験・番人だけにする。1 件直して検証が通るごとに ✅ を付ける (先書きしない)。

| # | 中身 | 出どころ | 状態 |
| --- | --- | --- | --- |
| L1 | 管理の設定の保存は、読んだときから変えた設定だけを送る。古いタブがほかの管理者の変更を戻さない | live-sync B6 | ✅ |
| L2 | ほかの管理者が設定を変えたら、開いている設定の画面に伝える (未保存の編集は消さない) | live-sync B6 | ✅ |
| L3 | 出力の上限 (`finish_reason: length`) で切れた答え: 1 回だけ続きを頼み、また切れたら上限で切れたと書いて終える。切れた道具の呼び出しは実行しない | chat-reply-cut | ✅ |
| L4 | yt-dlp の失敗の理由 (stderr の `ERROR:` の行) を記録に残し、モデルにも言う | yt-dlp の記録 | ✅ |
| L5 | チャットの道具が見せるエクスプローラーのファイル: サーバーが先頭を読んで、音だけの `.webm` に `kind: audio` を付ける | webm R1 | ✅ |
| L6 | チャットに前に上げた `.webm` の添付 (`video/webm` の記録): 読むときに先頭で決める | webm R2 | ✅ |
| L7 | メディアのメタデータの種類 (写真の絞り込み・詳しい情報の `mediaType`) で、音だけの `.webm` を動画と言わない | webm R3 | ✅ |
| L8 | エクスプローラー: 開いているフォルダ自体の名前の変更・削除・見えなくなったこと | live-sync B1 | ✅ |
| L9 | ビューアで開いているファイルの上書き | live-sync B2 | ✅ |
| L10 | 詳細の面の要約・メタデータの作り直し | live-sync B7 | ✅ |
| L11 | チャットの記憶・予定・共有・カスタム指示 (共有した会話の訪問者を含む) | live-sync B8 | ✅ |
| L12 | SMB の状態 | live-sync B10 | ✅ |
| L13 | 共有アルバムの訪問者 (写真の追加・外し・名前) | live-sync B13 | ✅ |
| L14 | DICOM のビューアに `takes` (枚を選ぶ欄) を宣言する | view_file R1 | ✅ |
| L15 | 読み取り専用のファイルで `sheet_edit` がカードの前に断る | ClaudeSheet 段 0 | 単体の試験は足した。dev での確かめは user-actions の U81 へ移した |

## 終わったあと (2026-12-21)

全部の段が入った。利用者の画面・dev でしか確かめられないものは `user-actions-2026-11-24.md` へ写した:

| user-actions | 中身 | ここの段 |
| --- | --- | --- |
| U81 | 読み取り専用の表計算を AI に直させる | L15 |
| U82 | 管理の設定と SMB を 2 つの画面で | L1・L2・L12 |
| U83 | エクスプローラーを 2 つの画面で | L8・L9・L10 |
| U84 | チャットの窓と共有した会話を 2 つの画面で | L11 |
| U85 | 共有アルバムの訪問者 | L13 |
| U86 | 出力の上限で切れた答え | L3 |
| U87 | チャットの道具と添付の音だけの WebM | L5・L6・L7 |

元の文書の行き先:

- `live-sync-audit-remaining-2026-12-15.md` (research) は直したもの (B1・B2・B6・B7・B8・B10・B13) を残して `done/` へ移した。
  直していないもの (B4 ほか) は `live-sync-audit-remaining-2026-12-21.md` に分けた。
- `chat-view-file-as-image-remaining-2026-12-01.md` (plan) は R1 だけ済んだ。R2〜R6 (dev・利用者の判断) が残るので `open/` のまま。
- `claude-sheet-collabora-remaining-2026-12-05.md` (plan) は段 0 を U81 へ移した。段 1・2 (PPTX) は利用者が言ってからなので `open/` のまま。
- `yt-dlp-youtube-bot-check-2026-12-18.md` (research) は理由を残すようにした。ボットの判定そのものは直していないので `open/` のまま。
