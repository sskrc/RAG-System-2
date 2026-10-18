# フロントエンドの構造: 分割のあとの改善 (2026-10-15)

調査: [frontend-structure-followups-2026-10-15.md](../../research/done/frontend-structure-followups-2026-10-15.md)。設計の監査の残り ([architecture-review-2026-10-10.md](../../research/done/architecture-review-2026-10-10.md) の AR-81・84・90・91・115) も含める。

## 何をするか

巨大コンポーネントの分割で、5 つの部品は持ち主の決まったフックに分かれた。まだ残っているのは 3 種類である。

- **確かめる仕組みが残っていない。** 分割の正しさは、セッションの一時ディレクトリにあった台本と画面の比較で確かめた。リポジトリには入っていないので、次に誰かが触れても同じ確認ができない。
- **持ち主が分かれたままの状態がある。** エクスプローラの一覧 (書く所が 3 つ) とダイアログ (持ち主が 3 つ)、共有フォルダの一覧の操作、顔の API の呼び方。
- **使われないコードと、切れたら戻らない購読が残っている。**

ほかに、28 の対象の外の大きいファイルがある。これは読んでいないので、方針の前に調査をする。

## 決めたこと

1. **最初に、確かめる仕組みをリポジトリに入れる (A1)。** ほかの段はどれも動作を変えうるので、先に回帰を拾える形にする。台本は npm の依存が無く、Node 22 と `google-chrome` だけで動く。`apps/frontend-web/e2e/` に置き、模擬の API・操作の台本・画面の比較を分けて持つ。`vitest` には混ぜない (ブラウザを起こすので遅く、揺れのある比較を含む)。
2. **エクスプローラの一覧の持ち主を 1 つにする (B1)。** 一覧の状態と読み込みを `useDirectoryListing` に移し、`useFileOperations` は操作だけを持つ。一覧への書き込みは、このフックが出す関数 (読み直す・足す・消す・差し替える) を通す。`sortInodes` は消す (画面の並べ替えは `sortExplorerFiles` だけ)。読み込みの SSE が `end` の前に切れたら、受け取った分は使わず JSON で全件を取り直す。
3. **ダイアログの持ち主を 1 つにする (B2)。** 削除の確認・移動・名前の衝突を `useExplorerDialog` の共用体に入れる。`modal` スコープはダイアログが開いているかで決める (AR-92 のエクスプローラの分)。
4. **共有フォルダは、エクスプローラの部品を使う (C1)。** 並べ替えは `sortExplorerFiles`、隠しファイルも同じ扱いにする。行の id は、パスの文字列を数値の型に入れるのをやめる。数値の id を振るか、`Inode` と別の行の型を作るかは、`FileList`・`FileGrid`・選択の状態機械が id に何を求めるか (比べるだけか) を見て決める。アップロードは、公開の経路に分割の送信があるかを先に調べる (C2)。
5. **顔と人物の API を 1 つのモジュールにする (D1、AR-90)。** プレビューと写真の画面が同じ関数を呼ぶ。
6. **切れたら戻らない購読を無くす (D2、AR-91)。** 要約の進みは `useReconnectingEventSource` に載せる。高解像度化は SSE とポーリングの片方にする。どちらを残すかは、進みの細かさとサーバーの負荷を比べて決める。300 ms のまとめは小さな共有の関数にする。
7. **使われないコードを消す (E1、AR-115)。** 登録表の `'video-native'` の行、`setForceEmulatorActive` の prop、`Dashboard.tsx` の `showLegacyBenchmarks` が隠す約 250 行。MIDI の位置の往復は、プレビューの中でビューアが作り直されるときに使われるかを確かめてから決める。`compact` の分岐 (38 ファイル) は量が多いので、別の段 (E2) にする。
8. **28 の対象の外の大きいファイルは、先に調査する (F1)。** `MidiDAWPlayer.tsx` (useRef 35)・`ZoomablePreviewImage.tsx` (effect 16)・`VideoPlayer.tsx` (effect 15)・`Dashboard.tsx`・`GeoMapPreview.tsx`・`EcadPreview.tsx` (useState 25)・`SharedView.tsx`。今回と同じく、行数ではなく、状態の持ち主・戻す effect・親子の往復を見て `research/open/` に書き、方針は別の文書にする。
9. **AR-81 は実機で確かめてから直す (G1)。** データが消える筋なので、最初に dev で再現を試す。直すなら、ビューアが「保存できるか」を宣言し、宣言の無いビューアでは保存の道を出さない形にする。

## しないこと

- 行数を目標にした切り出し。調査の 1 の表の大きいファイルも、F1 の調査で持ち主の問題が見つからなければ分けない。
- 今回分けたフックの組み直し。B1・B2 で触るエクスプローラの一覧とダイアログのほかは、分けた形のままにする。

## 確かめ方

- A1 の台本と画面の比較を、段ごとに前後の版で流す。分けるだけの段は差が 0、不具合を直した段は差がその不具合の分だけであること。
- 段ごとに tsc・eslint (エラー 0、新しい eslint-disable 0)・`pnpm test` を通す。
- 書き込みを含む操作 (アップロード・移動・削除・承認) は模擬の API で確かめる。dev では GET だけを通す。

## 進捗

| 段 | 内容 | 状態 |
| --- | --- | --- |
| **A1** | 操作の台本・模擬の API・画面の比較を `apps/frontend-web/e2e/` に入れ、流し方を README に書く | ✅ prs `frontend-e2e-harness-2026-10-18.md`。台本 37 件・場面 255、`build.sh` でコミットをビルドし `compare.mjs` で比べる |
| **B1** | エクスプローラの一覧を `useDirectoryListing` に。`sortInodes` を消し、途中で切れた読み込みは全件を取り直す | ✅ prs `explorer-directory-listing-2026-10-18.md`。行を書くのは `useDirectoryListing` だけ (`reload`・`upsert`・`remove`)、台本 `partial-stream` を足した |
| **B2** | 削除の確認・移動・名前の衝突を `useExplorerDialog` に。`modal` スコープをダイアログから決める | ✅ prs `explorer-dialogs-2026-10-18.md`。共用体に `delete`・`move`・`nameConflict`、`useFileOperations` は `deleteItems` と `onNameConflict`、`modal` はダイアログが開いているか |
| **C1** | 共有フォルダの並べ替えと隠しファイルを `sortExplorerFiles` に。行の id の型を実際の値に合わせる | ✅ prs `shared-view-explorer-rules-2026-10-18.md`。`useExplorerView` と `useShowHidden`、行の id はパスごとの番号、台本 `shared-view-rules` |
| **C2** | 共有のアップロード: 公開の経路の分割の送信を調べ、あれば `FileUploadProvider` に載せる | ✅ prs `shared-upload-chunks-2026-10-18.md`。公開の経路に分割の送信は無かったので作った (セッションの持ち主・共有の枠をセッションが持つ・取り消し)。`FileUploadProvider` は行き先 (利用者のフォルダか共有のフォルダ) を受け、共有のページはジョブの右下の部品と衝突の確認を出す |
| **D1** | 顔と人物の API を 1 つのモジュールに (AR-90) | ✅ prs `photo-people-api-2026-10-18.md`。`Photos/photoPeopleApi.ts`、本文と答えはバックエンドの型 (`api.generated.ts`) |
| **D2** | 要約の進みを `useReconnectingEventSource` に。高解像度化は SSE かポーリングの片方に。300 ms のまとめを共有の関数に (AR-91) | ✅ prs `event-stream-followups-2026-10-18.md`。高解像度化は利用者のジョブの SSE だけになっていた。まとめは `utils/eventBatch.ts` |
| **E1** | `'video-native'` の行・`setForceEmulatorActive`・`Dashboard.tsx` の約 250 行を消す。MIDI の位置の往復を確かめて決める (AR-115) | ✅ prs `frontend-dead-wiring-2026-10-18.md`。4 つとも消した。MIDI の往復は同じファイルでは使われず (中身はファイルごとの key)、進んで戻ると勝手に再生が始まっただけだった |
| **E2** | 使われない `compact` の分岐 (38 ファイル) を消す (AR-115) | ✅ prs `viewer-compact-removal-2026-10-18.md`。ビューアの `compact` と分岐、縮小だけの操作と CSS、`usePanelOpen` の 2 つ目の引数を消した (TranscriptPanel などの値が渡る `compact` は残す) |
| **F1** | 28 の外の大きいファイルを調査し、`research/open/` に書く | ✅ research `frontend-large-files-2026-10-18.md`。7 つ (MidiDAWPlayer・ZoomablePreviewImage・VideoPlayer・Dashboard・GeoMapPreview・EcadPreview・SharedView) とも状態の持ち主の問題があった (Dashboard は 1 か所)。直し方は別の方針の文書にする |
| **G1** | AR-81 を dev で再現し、直すなら保存の宣言の形にする | ✅ |
