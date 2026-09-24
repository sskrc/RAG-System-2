# AI チャットの提示ファイルを左右で送れるようにする (2026-09-24)

## 何を変えたか

AI チャットの回答に「提示ファイル」カードが複数あるとき、プレビューを開いたまま
前後のファイルに移れるようにした。ファイルエクスプローラーと同じ操作
(左右ボタン・←/→ キー・スワイプ) がそのまま効く。

- `FullPreviewOverlay` は元から `onPrev` / `onNext` / `hasPrev` / `hasNext` を持っている。
  AI チャットはこれを渡していなかっただけなので、渡すようにした。
- 送る範囲は**同じメッセージのカード**だけ。会話全体をまたいでは送らない
  (どの回答で出たファイルか、が崩れるため)。
- フォルダと uuid の無いカードは、元々プレビューを開けないので送る対象から外す
  (`chatMessages.ts` の `previewablePresentedFiles`)。
- 送るたびに inode を解決し直す。解決は既存の `previewRequestSeqRef` で連打時に古い応答を捨てる。
- オーバーレイは開いたまま中身だけ変わるので、開くときに積んだ履歴 1 件をそのまま使う。
  ブラウザの「戻る」は今までどおりプレビューを閉じる。

## 検証

- `tsc -p tsconfig.app.json --noEmit` 通過
- vitest `src/components/AIChat` 31 件通過 (`previewablePresentedFiles` のテストを追加)
