# 巨大コンポーネントの分割 (2026-10-15)

調査: [frontend-structure-leftovers-remaining-2026-10-14.md](../../research/open/frontend-structure-leftovers-remaining-2026-10-14.md) の「2026-10-15 の再分析」。

## 何をするか

`FileExplorer.tsx`・`AIChat.tsx`・`PeopleWorkspace.tsx`・`FullPreviewOverlay.tsx`・`PhotoExplorer.tsx` を、持ち主の決まった単位に分ける。
目的は行数ではなく、次の 3 つである。

- 状態ごとに持ち主を 1 つにする。親が持つ ref を、ほかの関心が読み書きしない。
- 「ファイルや画面が変わったら戻す」effect を無くす。戻すべき状態は、そのファイルや画面を `key` にした子か、`key` を持つ状態 (`{ key, value }`) に置く。外れて付け直されれば戻る。
- 分けた結果、親と子の往復が増えるなら分けない。

## 決めたこと

1. **再設計を含める。** 前の判断 (「人物の詳細を別の画面にしないと切れない」) のとおり、写真の人物の詳細は自分の画面 (`PersonDetailView`) にする。行き先 (タブと人物) は URL と履歴から決まる 1 つの値 (`PhotoSubject`) にする。
2. **SSE は購読の形にする。** 写真の SSE は 1 本の流れ (`usePhotoEventStream`) にし、一覧・人物の詳細・ライトボックス・人物の一覧・類似のグループ・カメラの一覧が、それぞれ自分の関心のある出来事だけを受ける。18 個を握る 1 つの関数を無くす。切れたら再接続するフック (`useReconnectingEventSource`) に載せる (AR-91 の写真の分)。
3. **選択の状態機械は 1 つにする (AR-84)。** FileExplorer の選択を `useFileNavigatorSelection` に寄せ、Home・End・Shift+Delete などの FileExplorer にしかないキーはその中に入れる。SharedView も同じものを使う。3 つ目の写しは作らない。
4. **プレビューの中身の振り分けを純関数にする。** IIFE の 8 段を `planPreviewBody()` (判別できる共用体を返す) にし、表のテストで順序を固める。コードが優先順の正本になる (AR-80 の一部)。
5. **全画面のオーバーレイから写真の顔の操作を出す (AR-90)。** `usePreviewFaceActions` に移し、オーバーレイは結果を `MediaInfoSheet` に渡すだけにする。
6. **描かれないコードは先に消す。** `RelationshipsView`・`FaceOrganizer` とその CSS・全体の規則・翻訳 (AR-115)、オーバーレイの届かない分岐と読まれない props、FileExplorer の書くだけの ref と重複した effect・アーカイブの先読み。
7. **読んでいて見つけた不具合は、その部分を分ける段で直す。** 分けると自然に消えるもの (チャットの開閉の Set の漏れ、写真の名前の下書きの上書き) が多い。直したことは段の欄に書く。
8. **lint を全部に掛ける。** オーバーレイは `try/finally` で Compiler の規則から外れている。最初の段で外れないようにし、そこで出る 14 件を直す。新しいファイルに eslint-disable を足さない。`any` を新しいファイルへ持ち込まない。
9. **CSS は部品について行く。** 子に移した JSX のクラスは、子の `.module.css` に移し、親のシートから消す (番人 `cssModules.test.ts`)。

## しないこと

- **AR-81 (Office を「保存して閉じる」で空にしうる筋)** は保存の設計 (ビューアが保存できるかを宣言する形) の話で、分割とは別に直す。`useFullPreview` へ移すときに挙動は変えない。
- **類似のグループの数のためにバックエンドへ数の欄を足すこと。** 一覧を読むフックを殻に置き、見出しと類似のグループの画面の両方へ渡せば足りる。
- **ショートカットの表を関心ごとのフックに分けること。** `useShortcuts` はスコープの表を描画のたびに丸ごと置き換える (`shortcuts/context.ts:96`) ので、同じスコープに 2 つのフックを掛けると互いに上書きする。表は親に 1 つ置き、フックの出力から組む。
- **薄い包み。** FileList と FileGrid を包むだけの `FileNavigator`、横の面やプレビューを包むだけの部品、ダイアログを束ねるだけの部品は作らない。props を素通しする段が増えるだけである。
- **28 の対象の外の大きいファイル** (`MidiDAWPlayer.tsx`・`Dashboard.tsx`・`GeoMapPreview.tsx`)。

## 確かめ方

- 段ごとに tsc・eslint (エラー 0、新しい disable 0)・`pnpm test` を通す。
- **画面の比較**: 部品ごとに、着手前の版と各段の版を本番ビルドし、模擬の API の場面を撮って画素で比べる。分けるだけの段は差が 0 であること。不具合を直した段は、差がその不具合の分だけであること。比べ終わったら PNG を消す。
- **操作**: 模擬の API の上で、CDP で操作の手順を流す (キーボード・ポインタ・タッチ・履歴)。SSE と実データが要るものは dev の実画面で見る (GET 以外と WebSocket は止める)。
- 純関数に出したものには、出した段でテストを付ける。

## 進捗

| 段 | 内容 | 状態 |
| --- | --- | --- |
| **P1** | PeopleWorkspace: 描かれない `RelationshipsView`・`FaceOrganizer` と、それだけが使う CSS・`index.css` の規則・翻訳のキーを消す | ✅ 1,951 → 1,209 行。CSS のクラス 89 個 (556 行)、全体の規則 8 個、翻訳のキー 35 個 (ja・en) |
| **P2** | PeopleWorkspace: 型と、落とす先の判定 (`peopleDropTarget.ts`、重なりの計算を純関数に) とテスト | |
| **P3** | PeopleWorkspace: ドラッグを `usePersonDrag` に | |
| **P4** | PeopleWorkspace: `PersonTile` (人物と名前の無いクラスタで 1 つ)・`GroupTile` | |
| **P5** | PeopleWorkspace: `PersonFolderDialog` (名前の変更・削除の確認・Escape の連鎖を持つ。`key` で戻す)。フォルダの中の失敗をフォルダの中に出す | |
| **P6** | PeopleWorkspace: 履歴 (`usePersonGroupHistory`)・グループの読み込み (`usePersonGroups`)・`PeopleOverview` を殻へ畳む | |
| **H1** | PhotoExplorer: 行き先の純関数 (`photoRoute.ts`、`PhotoSubject`) とテスト。人物とクラスタの id の組を `subject` 1 つに | |
| **H2** | PhotoExplorer: `PhotoAssetTile`・`PhotoNavigationHeader`、殻の根と見出しを 1 つに | |
| **H3** | PhotoExplorer: SSE を `usePhotoEventStream` と購読に (再接続するフックに載せる) | |
| **H4** | PhotoExplorer: ライトボックスを `usePhotoLightbox`・`PhotoLightbox` に、派生画像の作り直しを `usePreviewRegeneration` に | |
| **H5** | PhotoExplorer: タブと行き先を `usePhotoRoute` に | |
| **H6** | PhotoExplorer: 人物の一覧 (`usePhotoPeople`) と `PersonDetailView`。名前の下書きの上書きと、変更直後のちらつきを直す | |
| **H7** | PhotoExplorer: `SimilarGroupsView` | |
| **H8** | PhotoExplorer: `PhotoGalleryView` (時系列と検索)・カメラの一覧を絞り込みの側へ | |
| **H9** | PhotoExplorer: 選択の層 (ツールバーとアルバムの選択を 1 つに) | |
| **O1** | FullPreviewOverlay: `rotateBy` の `finally` を外して lint を掛け、出る 14 件を直す | |
| **O2** | FullPreviewOverlay: 顔の操作を `usePreviewFaceActions` に | |
| **O3** | FullPreviewOverlay: 見出し・前後のボタン・回転のボタン・AI チャットの面を子に | |
| **O4** | FullPreviewOverlay: `planPreviewBody()` と `PreviewBody` (テキスト・Gerber のタブ・再生できないメディア・画像の舞台)。届かない分岐と読まれない props を消す | |
| **O5** | FullPreviewOverlay: URL とメディアの出どころを純関数に、型を `previewTypes.ts` に | |
| **O6** | FullPreviewOverlay: 回転 (`usePhotoRotation`) と OCR (`usePreviewOcr`) | |
| **O7** | FullPreviewOverlay: 読み込み (rich metadata・アーカイブ・ROM・写真の詳細・先頭の読み取り) を `key` を持つ状態に | |
| **O8** | FullPreviewOverlay: 編集と閉じる確認を `usePreviewEditing`・`useUnsavedCloseGuard` に。戻す effect (639–655) を無くす | |
| **O9** | FullPreviewOverlay: メディアのページとスワイプを `useInlineMediaPage`・`InlineMediaPage`・`useSwipeNavigation` に (前後に移ったあとの ref の疑いを確かめて直す) | |
| **C1** | AIChat: 純関数 (ストリームの出来事の反映・添付の読み取り・生の詳細) とテスト | |
| **C2** | AIChat: ジョブの登録を `useChatJobs` に (高解像度化の 3 つの写しを 1 つに) | |
| **C3** | AIChat: `ChatModelMenu` (Escape を単一のディスパッチャで受ける)・`ChatHeader` | |
| **C4** | AIChat: ファイルのプレビューを `useChatFilePreview` に | |
| **C5** | AIChat: `ChatMessage` (メモ化、開閉は行が持つ、ホバーは CSS)・`ChatThreadView` (スクロールを持つ) | |
| **C6** | AIChat: 通知 (`useTimedNotice`) とモデル・権限 (`useChatAgentSettings`) | |
| **C7** | AIChat: 入力欄を `useChatComposer`・`ChatComposer` に | |
| **C8** | AIChat: 会話とターンを `useChatThread` に、承認を `useOperationApprovals` に | |
| **F1** | FileExplorer: 書くだけの ref・重複した URL の effect・アーカイブの先読み・`midiHandoff` の名残を消し、MIDI のメニューを横の面へ | |
| **F2** | FileExplorer: 履歴の補助とフォルダの読み取りの補助を純関数のモジュールに、テスト | |
| **F3** | FileExplorer: `ExplorerSearchRow`・`UploadDropOverlay`・`TouchDragGhost`・`useExplorerView` (並べ替えを純関数に) | |
| **F4** | FileExplorer: タッチのドラッグ移動を `useTouchDragMove` に | |
| **F5** | FileExplorer: SSE の 1 件ごとの反映を `useLiveInodeSync` に | |
| **F6** | FileExplorer: アップロードとクリップボードを `useExplorerUpload`・`useExplorerClipboard` に | |
| **F7** | FileExplorer: 全画面のプレビューを `useFullPreview` に | |
| **F8** | FileExplorer: 選択を `useFileNavigatorSelection` に寄せる (AR-84)。タッチの選択モードと作ったファイルを見せる処理も同じ持ち主に | |
| **F9** | FileExplorer: フォルダの移動・一覧の読み込み・画面の表示状態を分け、`preserveSelectionForInoRef` を無くす | |
| **F10** | FileExplorer: 履歴と URL を 1 つの popstate にまとめる (`useExplorerUrlSync`) | |
| **F11** | FileExplorer: ダイアログを 1 つの共用体に (`useExplorerDialog`) | |
