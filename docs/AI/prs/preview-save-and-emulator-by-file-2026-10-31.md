# プレビューでできることを、開いた呼び手でなくファイルで決めた (AR-80・81、2026-10-31)

方針 [architecture-review-leftovers-2026-10-30.md](../plan/open/architecture-review-leftovers-2026-10-30.md) の AR-80・AR-81。調査は [architecture-review-remaining-2026-10-26.md](../research/open/architecture-review-remaining-2026-10-26.md) の同じ ID の節。
対象は `FullPreviewOverlay.tsx` とその周り。

## 何を変えたか

- **テキストの保存はオーバーレイが持つ。** 前はエクスプローラだけが `onSave` と `editContent` を渡していて、チャットや写真から開いたテキストは読み取り専用だった。
  - 本文と編集は `usePreviewText` の中だけにある (呼び手の `editContent`・`setEditContent` は無くなった)。ファイルへの書き込みは `usePreviewTextWrite` (`useEventCallback` の 1 本) で、共同編集のセッションがあればそれを保存し、無ければ本文を PUT する。この書き込みは `Viewers/Code/writeFileText.ts` の 1 つで、譜面の「テキスト」タブ (`useTextFileSave`) も同じものを使う。
  - 書けるかどうかはサーバーが決める。書けない利用者の保存は、前のエクスプローラと同じく「保存に失敗」の表示になる。共有のページは、これまでどおり読み取り専用。
  - 保存の登録 (`registerSaveHandler`) は 1 本のまま。保存ボタン・Ctrl+S・未保存の確認は、登録されたものだけを動かす。
  - 呼び手には、書けたことを知らせる `onSaved` だけを渡せる (エクスプローラは行を読み直す)。
- **「エミュレータで開く」は、ファイルと選んだ開き方で決める。** `forceEmulatorActive` をやめ、`openAs?: 'emulator'` (どう開くと選んだか) にした。
  - ROM か、zip の中身を見て ROM と分かったか、`openAs` の指定があったかの判定を `Preview/emulatorChoice.ts` の `chooseEmulator` 1 つにした。Gerber の zip は、どれでもエミュレータにしない。
  - 詳細の欄の「エミュレータで開く」を出すかも、同じ `canOpenAsEmulator` を使う (前は拡張子の判定を欄に書き写していた)。
- 呼び手ごとに渡す props を洗った。ファイルで決まるものは、これで全部オーバーレイの中にある。
  - 残した 3 つ: 顔の選択 (`onPhotoFaceSelect`) と顔の変更の通知 (`onPhotoFacesChanged`) は、写真の画面へ移る・一覧を読み直すという呼び手の動作で、ファイルからは決まらない。送り (`onPrev`・`onNext`) と `videoStartMs` も呼び手の並びと検索の当たりの位置。
  - MIDI の位置の受け渡しはオーバーレイの props に残っていなかった (調査より後に消えている)。

## 確かめ方

- `tsc -p tsconfig.app.json --noEmit`、変えたファイルの eslint (新しい警告は無い)、`vitest run src/components/FileExplorer` 132 ファイル 1,264 件。
- 新しい番人: `emulatorChoice.test.ts` (ROM は拡張子で・zip は中身か指定で・Gerber は常に不可・offer の条件)。`usePreviewText.test.tsx` は、保存が編集したテキストをそのまま書き込むことを確かめるように直した。
- e2e (`e2e/checks/preview.mjs`): 新しい `text-saves-from-chat` は、チャットの提示ファイルから `notes.md` を開き、編集して保存すると PUT が 1 回出る。着手時の HEAD は保存ボタンが出ず落ち、直した版は通る。`dirty-close`・`vensim` も通る。エクスプローラの台本 (`explorer`) は直した版で流した。

## 残したこと

- 読み取りしかできない利用者にも、テキストの編集欄は出る (保存で初めて断られる)。これは前のエクスプローラと同じ。ファイルの書き込み権限をフロントが持つ設計は別の話なので、広げていない。
