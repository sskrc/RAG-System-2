# 巨大コンポーネントの分割 (2026-10-15)

調査: [frontend-structure-leftovers-remaining-2026-10-14.md](../../research/done/frontend-structure-leftovers-remaining-2026-10-14.md) の「2026-10-15 の再分析」。
修正内容: [giant-components-split-2026-10-15.md](../../prs/giant-components-split-2026-10-15.md)。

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

## 確かめたこと (P・H)

- 着手前 (430bef6b、P1 の後) と H9 の後 (11d5a087) を本番ビルドし、写真の 29 場面 (時系列・選択・アルバム・人物・フォルダ・ドラッグ・人物の画面・統合・クラスタ・検索・日付・地図・重複・場所・空の状態、フォルダの削除の確認) を撮って比べた。差は 7 場面で、どれも撮影の揺れ (URL のポート番号、読み込み中の回転の位相、入力欄のカーソル) だった。
- 模擬の API で操作を流した (`run-x-photos.mjs`、9 件)。後の版は全部通った。前の版で落ちたのは、直したもの 2 つ (入力中の名前が人物の読み直しで上書きされる、タッチのドラッグが動かすと途中で切れる)。
  - SSE で写真が消えると時系列から外れる。写真が変わると 1 回だけ読み直して入れる。最初の接続が空で終わっても再接続して受ける。
  - 写真を開くと URL に出て、→ で次へ、Escape で閉じて URL が戻る。
  - 人物を開くと人物の画面 (URL に人物) になり、Back で人物の一覧に戻る。検索から開いた人物から戻ると、結果が検索し直さずに残る。
  - 顔のクラスタを人物の上に落とすと、クラスタを人物にしてからフォルダを作って開く。Escape で閉じる。
  - フォルダの削除に失敗すると、エラーがフォルダの中に出る。

## 確かめたこと (O)

- 着手前 (430bef6b) と O3・O4 の後 (作業ツリー) を本番ビルドし、全画面のプレビューの 37 場面 (写真の顔のメニュー・閉じる確認と保存の失敗・情報と OCR・画像・コード・Markdown・音声・楽譜・共有・動画・MPEG-TS・PSD・エミュレータ・MIDI・アーカイブ・共同編集・PDF・CSV・16 進・Office・EPUB・Gerber・KiCad・Scratch・draw.io・v86・STL・音声の情報・gzip の画像・人物の削除) を撮って比べた。差は 3 場面で、STL は 3D の揺れ、EPUB と閉じる確認は撮り直すと同じだった。
- 模擬の API で操作を流した (`run-x-preview.mjs`、4 件: 前後に移ったあとの `i`・回転・未保存で閉じる・スワイプ)。後の版は全部通った。前の版は、前後に移ったあとの `i` で落ちた (O9 で直したもの)。

## 確かめたこと (C)

- 着手前 (430bef6b) と C5・C7・C8 の後を本番ビルドし、チャットの 11 場面 (できることの案内・思考と詳細・トレース・承認のカード・メディア・ファイル・添付・入力欄・待ちの段階・ストリームの途中・スマホ) を撮って比べた。C8 の後で 8 場面が同じ、残り 3 場面は回転する読み込みの印の位相だけ (着手前どうしでも出る)。
  - C5 の最初の版では、コピーと編集のボタンを共有の `ui-icon-button--framed` にした。その `backdrop-filter` で合成の層が増え、入力欄の SVG の縁のにじみが変わった。色も元と違ったので、チャットの `.chat-message-action` に戻した。
- 模擬の API で操作を流した (`run-x-chat.mjs`、10 件)。後の版は全部通った。前の版で落ちたのは直したもの 3 つ (会話を切り替えると `run_code` のコードが開いたまま残る、編集のあとの答えでコードが開いている、プレビューの Ctrl+L の面でモデルのメニューの Escape がプレビューごと閉じる)。
  - 開いたパネルは行のもの (会話の切り替え・編集で閉じる)。
  - 末尾の追従: 開いたとき・答えが伸びるときは末尾、上へ読みに戻ると留まる、止めて次を送るとまた末尾。
  - 断られた送信 (409) は本文が入力欄に戻り、理由が出る。
  - 添付: ファイルの選択と貼り付けで入り、× で外れる。
  - 承認: 実行するとカードが「実行しました」になり、続きの隠れたターンが `approved` で出る。却下はそのターンの終わりを待ってから `rejected` で出る。
  - 走っているターンのある会話を開くと、再生された出来事で吹き出しが埋まり、終わると止まる。
  - コピーのボタンのホバーの色は着手前と同じ。

## 確かめたこと (F)

- 着手前 (430bef6b) と F6 の後・F11 の後を本番ビルドし、エクスプローラと共有と全体の 53 場面 (一覧・作成と取り込みのメニュー・格子・空のフォルダ・文脈のメニュー・横の面・名前の衝突・移動・共有と公開・ACL・変換・高解像度化・AI のインデックス・UtaFormatix・閉じる確認と保存の失敗・情報と OCR・スマホの複数選択と並べ替えと詳細とスワイプとドラッグ、共有の各画面、削除の確認・ジョブ・ショートカット・オフライン・エラーの境界) を撮って比べた。差は回転する読み込みの印、入力欄のカーソル、URL のポート番号、ジョブの一覧の字の縁 (着手前どうしでも出る) だけだった。
- プレビューを開く道筋と保存が変わったので、プレビューの 15 場面 (画像・コード・Markdown・音声・動画・エミュレータ・アーカイブ (2)・共同編集・PDF・Office・Gerber (2)・gzip の画像・MIDI) も前後で撮った。15 場面とも同じ。
- 模擬の API で操作を流した (`run-x-explorer.mjs`、15 件)。後の版は全部通った。前の版で落ちたのは直したもの 2 つ (イベントの流れが切れると戻らない、共有フォルダで End が効かない)。
  - クリックですぐ選び、詳細は 300 ms 後に出る。ダブルクリックでプレビューが開き、URL に `?file=…&preview=1` が出る。Escape で閉じて URL が戻る。
  - Ctrl のクリックで足し引き、Shift で範囲、詳細は複数のまとめになる。
  - 矢印・Shift+矢印・Home・End・Ctrl+A、Delete で削除の確認、Enter でフォルダに入る。F2 で名前の変更、Alt+Enter で詳細、Ctrl+F で検索、Alt+↑ で親のフォルダ。
  - フォルダに入ると `?dir=`、Back で戻り、Forward でまた入る。
  - `?file=` で親のフォルダが開いてファイルが選ばれ、Back で上のフォルダへ。`&preview=1` でプレビューが開き、Back で閉じる。`?dir=` でフォルダが開く。
  - プレビューの → ← で前後のファイル (フォルダは飛ばす)。
  - イベントで行が消え (選択も外れる)、名前の変更で行が読み直される。流れが切れても戻り、一覧を読み直す。
  - OS のファイルをドロップすると重ねの表示が出て、開いているフォルダに入り、選ばれる。
  - Ctrl+C のあとフォルダを移って貼り付けると、そのフォルダへ複製する。
  - 右クリックのメニューから名前の変更。
  - スマホで長押しすると選択モード、タップで足す、Back で抜ける。選択モードで押さえてフォルダの上へ動かすと、フォルダが光り、離すとそこへ移る。
- プレビューの操作 (`run-x-preview.mjs`、4 件) とチャットのプレビューのモデルのメニュー (`run-x-chat.mjs`) も後の版で通った。

## 進捗

| 段 | 内容 | 状態 |
| --- | --- | --- |
| **P1** | PeopleWorkspace: 描かれない `RelationshipsView`・`FaceOrganizer` と、それだけが使う CSS・`index.css` の規則・翻訳のキーを消す | ✅ 1,951 → 1,209 行。CSS のクラス 89 個 (556 行)、全体の規則 8 個、翻訳のキー 35 個 (ja・en) |
| **P2** | PeopleWorkspace: 型と、落とす先の判定 (`peopleDropTarget.ts`、重なりの計算を純関数に) とテスト | ✅ e5aeaf15。代表の顔は主クラスタを先に見る形に揃えた |
| **P3** | PeopleWorkspace: ドラッグを `usePersonDrag` に | ✅ b226cf5b。タッチのドラッグ中にページが動かないよう、passive でない touchmove を足した |
| **P4** | PeopleWorkspace: `PersonTile` (人物と名前の無いクラスタで 1 つ)・`GroupTile` | ✅ e0f1ce7c |
| **P5** | PeopleWorkspace: `PersonFolderDialog` (名前の変更・削除の確認・Escape の連鎖を持つ。`key` で戻す)。フォルダの中の失敗をフォルダの中に出す | ✅ 6457c4fa (P6 と同じコミット)。フォルダの中の失敗をフォルダの中に出す |
| **P6** | PeopleWorkspace: 履歴 (`usePersonGroupHistory`)・グループの読み込み (`usePersonGroups`)・`PeopleOverview` を殻へ畳む | ✅ 6457c4fa。PeopleWorkspace.tsx 1,209 → 390 行、useState 3 |
| **H1** | PhotoExplorer: 行き先の純関数 (`photoRoute.ts`、`PhotoSubject`) とテスト。人物とクラスタの id の組を `subject` 1 つに | ✅ 33ef7c6d |
| **H2** | PhotoExplorer: `PhotoAssetTile`・`PhotoNavigationHeader`、殻の根と見出しを 1 つに | ✅ 0f1dd849 |
| **H3** | PhotoExplorer: SSE を `usePhotoEventStream` と購読に (再接続するフックに載せる) | ✅ 0295f1e1・8e4eadb1 (殻の購読が自分の Provider の外で空振りしていたのを直した) |
| **H4** | PhotoExplorer: ライトボックスを `usePhotoLightbox`・`PhotoLightbox` に、派生画像の作り直しを `usePreviewRegeneration` に | ✅ 8ef1aa84・90d97bf6 (一覧への反映の購読を足した) |
| **H5** | PhotoExplorer: タブと行き先を `usePhotoRoute` に | ✅ 2b975c2f |
| **H6** | PhotoExplorer: 人物の一覧 (`usePhotoPeople`) と `PersonDetailView`。名前の下書きの上書きと、変更直後のちらつきを直す | ✅ 38b9da30。件数・類似・カメラの読み込みもフックに。React Compiler がこのファイルに掛かるようになった |
| **H7** | PhotoExplorer: `SimilarGroupsView` | ✅ a0c128ff |
| **H8** | PhotoExplorer: `PhotoGalleryView` (時系列と検索)・カメラの一覧を絞り込みの側へ | ✅ 6d90a703 |
| **H9** | PhotoExplorer: 選択の層 (ツールバーとアルバムの選択を 1 つに) | ✅ b8bdc997。PhotoExplorer.tsx 1,817 → 400 行、useState 25 → 2 |
| **O1** | FullPreviewOverlay: `rotateBy` の `finally` を外して lint を掛け、出る 14 件を直す | ✅ 5b942351 (O6・O8・O9 と同じコミット)。`finally` を外すと Compiler が掛かり、lint のエラーは 0 になった |
| **O2** | FullPreviewOverlay: 顔の操作を `usePreviewFaceActions` に | ✅ 141fe19f。人物の行き先は `photoSubjectPath` で作る |
| **O3** | FullPreviewOverlay: 見出し・前後のボタン・回転のボタン・AI チャットの面を子に | ✅ 020815db (O4 と同じコミット)。見出しの 2 行目は大きさと MIME を別々の文字ノードのまま渡す (1 つの文字列にすると字の縁のにじみが変わった) |
| **O4** | FullPreviewOverlay: `planPreviewBody()` と `PreviewBody` (テキスト・Gerber のタブ・再生できないメディア・画像の舞台)。届かない分岐と読まれない props を消す | ✅ 020815db。登録表の全部の画像・動画の拡張子から IIFE の画像と動画の分岐へは届かなかったので消した (AR-115)。FullPreviewOverlay.tsx 1,103 → 757 行 |
| **O5** | FullPreviewOverlay: URL とメディアの出どころを純関数に、型を `previewTypes.ts` に | ✅ af1f288c |
| **O6** | FullPreviewOverlay: 回転 (`usePhotoRotation`) と OCR (`usePreviewOcr`) | ✅ 5b942351 |
| **O7** | FullPreviewOverlay: 読み込み (rich metadata・アーカイブ・ROM・写真の詳細・先頭の読み取り) を `key` を持つ状態に | ✅ 11d5a087。rich metadata・アーカイブ・ROM・写真の詳細を `useApiResource` に |
| **O8** | FullPreviewOverlay: 編集と閉じる確認を `usePreviewEditing`・`useUnsavedCloseGuard` に。戻す effect (639–655) を無くす | ✅ 5b942351。編集は `usePreviewText`、閉じる確認は `useUnsavedCloseGuard`。FullPreviewOverlay.tsx 1,552 → 1,103 行 (O1・O6・O9 と合わせて) |
| **O9** | FullPreviewOverlay: メディアのページとスワイプを `useInlineMediaPage`・`InlineMediaPage`・`useSwipeNavigation` に (前後に移ったあとの ref の疑いを確かめて直す) | ✅ 5b942351。前後に移ったあとで `i` がページを動かさなかったのを直した (古いカードが外れるとき、新しいカードの ref まで空にしていた)。Gerber のタブがファイルごとに戻らなかったのも直した |
| **C1** | AIChat: 純関数 (ストリームの出来事の反映・添付の読み取り・生の詳細) とテスト | ✅ 51a58907。ストリームの出来事は `chatStreamEvents.ts` の純関数 (テスト 14 件)。生の詳細は C5 で `chatMessages.ts` に移した (テスト 2 件) |
| **C2** | AIChat: ジョブの登録を `useChatJobs` に (高解像度化の 3 つの写しを 1 つに) | ✅ adc368d8。高解像度化のジョブの 3 つの写しを `pendingImageUpscaleJob` 1 つに |
| **C3** | AIChat: `ChatModelMenu` (Escape を単一のディスパッチャで受ける)・`ChatHeader` | ✅ bb33ff8b。全画面のプレビューの Ctrl+L の面で、メニューの Escape がプレビューごと閉じていたのを直した (着手前の版で再現) |
| **C4** | AIChat: ファイルのプレビューを `useChatFilePreview` に | ✅ ba4a0658 |
| **C5** | AIChat: `ChatMessage` (メモ化、開閉は行が持つ、ホバーは CSS)・`ChatThreadView` (スクロールを持つ) | ✅ 開閉は行が持つ (`ToolTraceView`・`ThinkingStream`・`ChatMessage` の局所の状態)。行の `key` はメッセージの `rowKey` (保存済みはサーバーの id、送ったものは新しい id)。位置の番号で持っていた 6 つの Set は、会話を切り替えても `run_code` のコードが開いたまま残り、編集のあとも差分・コード・サブエージェントが次の答えで開いていた (着手前の版で再現)。コピーと編集のボタンのホバーはインラインの onMouseOver/out から全体の `.chat-message-action` へ。AIChat.tsx 2,605 → 1,672 行 (C1〜C5) |
| **C6** | AIChat: 通知 (`useTimedNotice`) とモデル・権限 (`useChatAgentSettings`) | ✅ b1ef4ddf。送るときの値は `current()` で読む (描画中に ref を書かない)。`/ai/status` の `any` を型に |
| **C7** | AIChat: 入力欄を `useChatComposer`・`ChatComposer` に | ✅ 添付の読み取り (`readAttachmentFiles`)・送る形 (`attachmentPayloads`・`sentAttachments`)・モデルが読む文 (`requestTextWithAttachments`) は `chatAttachments.ts` の関数 (テスト 6 件)。録音のアップロードと文字起こしの見張り、ドロップ・貼り付け・ファイルの選択、断られた送信を入力欄へ戻す処理は `useChatComposer`。AIChat.tsx 1,672 → 1,054 行 (C6 と合わせて) |
| **C8** | AIChat: 会話とターンを `useChatThread` に、承認を `useOperationApprovals` に | ✅ 読み込みの effect は `useEventCallback` の関数を呼ぶ形にし、eslint-disable を消した。`send` を固定の関数にしたので、承認の続きが前のターンを待ったあとでも、その時の値で送る (選んでいるファイル・言語を古い描画から読んでいた)。ストリームの出来事と承認の結果は `any` をやめて読み分けた。承認の操作・結果・変換のジョブに型を付け、`AIChat.tsx`・`chatTypes.ts` (と、もう無い `chatHistoryPersistence.ts`) を `eslint.any-baseline.json` から外した。AIChat.tsx 1,054 → 258 行 |
| **F1** | FileExplorer: 書くだけの ref・重複した URL の effect・アーカイブの先読み・`midiHandoff` の名残を消し、MIDI のメニューを横の面へ | ✅ 書くだけの ref・重複した URL の effect・`SidebarPreview` の名残を消した。アーカイブの一覧の先読みを消し、プレビューが自分で読む (前のアーカイブの一覧が一瞬出ることも無くなった)。読み込み中はプレビューの読み込み中の表示を出す。MIDI の「ほかの操作」のメニューは横の面のもの (別のファイルを選ぶと閉じる) |
| **F2** | FileExplorer: 履歴の補助とフォルダの読み取りの補助を純関数のモジュールに、テスト | ✅ `utils/explorerUrl.ts` (URL と履歴の印、テスト 7 件)・`utils/directoryHandles.ts` (フォルダの取り込みと貼り付け、テスト 4 件) |
| **F3** | FileExplorer: `ExplorerSearchRow`・`UploadDropOverlay`・`TouchDragGhost`・`useExplorerView` (並べ替えを純関数に) | ✅ `useExplorerView` と純関数 `sortExplorerFiles` (テスト 3 件)。並べ替えのメニューの外のクリックは `ExplorerSearchRow` が持つ |
| **F4** | FileExplorer: タッチのドラッグ移動を `useTouchDragMove` に | ✅ `useTouchDragMove`。毎回の描画で ref を書き直す effect を無くした |
| **F5** | FileExplorer: SSE の 1 件ごとの反映を `useLiveInodeSync` に | ✅ `useLiveInodeSync` と純関数 `fsEventTargets` (テスト 2 件)。消えたファイル・変わったファイルは、選択とプレビューがそれぞれ受ける。`useFsWatcher` は `useReconnectingEventSource` に載せ、切れて戻ったら一覧を読み直す (AR-91 のエクスプローラの分、テスト 2 件) |
| **F6** | FileExplorer: アップロードとクリップボードを `useExplorerUpload`・`useExplorerClipboard` に | ✅ `useExplorerUpload`・`useExplorerClipboard` |
| **F7** | FileExplorer: 全画面のプレビューを `useFullPreview` に | ✅ `useFullPreview`。開く・閉じる・保存・前後・履歴の印をこのフックが持つ。前後のファイルは `neighbour` で答え、開くのは親 |
| **F8** | FileExplorer: 選択を `useFileNavigatorSelection` に寄せる (AR-84)。タッチの選択モードと作ったファイルを見せる処理も同じ持ち主に | ✅ 選択の状態機械は `useFileNavigatorSelection` の 1 つ (AR-84 の選択の分)。変化を理由付きで `onSelect` に渡し、エクスプローラは `useExplorerSelection` (クリックの詳細の 300 ms の待ち・タッチの選択モードとその履歴・なぞり・作ったファイルとアップロードしたファイルを見せる) をその上に置く。共有フォルダにも Home・End が付き、Alt+矢印を選択に取らなくなった。テスト 8 件 |
| **F9** | FileExplorer: フォルダの移動・一覧の読み込み・画面の表示状態を分け、`preserveSelectionForInoRef` を無くす | ✅ `useFolderNavigation`・`usePageVisibility`。フォルダを移ると、移した側が選択を消す。`preserveSelectionForInoRef` と「フォルダが変わったら選択を戻す effect」を無くした |
| **F10** | FileExplorer: 履歴と URL を 1 つの popstate にまとめる (`useExplorerUrlSync`) | ✅ `useExplorerUrlSync`。popstate の listener は 1 つ (プレビュー・タッチの選択モード・復元の順)。復元は固定の関数で、依存が `[]` の effect と eslint-disable を無くした |
| **F11** | FileExplorer: ダイアログを 1 つの共用体に (`useExplorerDialog`) | ✅ `useExplorerDialog`。設定で切られた変換と高解像度化は、ダイアログの状態ではなく描く条件で閉じる。FileExplorer.tsx 2,724 → 771 行、useState 37 → 6、useRef 38 → 3、effect 22 → 6。`any` が無くなったので `eslint.any-baseline.json` から外した |
