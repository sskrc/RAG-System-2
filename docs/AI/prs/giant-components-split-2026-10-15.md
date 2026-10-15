# 巨大コンポーネントを分けた (2026-10-15)

方針: [giant-components-split-2026-10-15.md](../plan/done/giant-components-split-2026-10-15.md)。
調査: [frontend-structure-leftovers-remaining-2026-10-14.md](../research/done/frontend-structure-leftovers-remaining-2026-10-14.md) の「2026-10-15 の再分析」(旧 remaining.md の 28)。

## 何が変わったか

1,800 行を超える 5 つの部品を、持ち主の決まった単位に分けた。目的は行数ではなく、状態ごとに持ち主を 1 つにすること、「ファイルや画面が変わったら戻す」effect を無くすこと、親と子の往復を増やさないことだった。行数はその結果である。

| ファイル | 行数 | useState | useRef | effect |
| --- | --- | --- | --- | --- |
| `Photos/PeopleWorkspace.tsx` | 1,951 → 390 | 25 → 3 | 3 → 1 | 9 → 1 |
| `Photos/PhotoExplorer.tsx` | 1,817 → 389 | 25 → 2 | 9 → 1 | 7 → 0 |
| `FileExplorer/FullPreviewOverlay.tsx` | 1,933 → 752 | 23 → 6 | 18 → 0 | 14 → 1 |
| `AIChat/AIChat.tsx` | 2,605 → 258 | 23 → 1 | 20 → 0 | 13 → 0 |
| `FileExplorer/FileExplorer.tsx` | 2,724 → 771 | 37 → 6 | 38 → 3 | 22 → 6 |

| 段 | 内容 | コミット |
| --- | --- | --- |
| P1 | 人物: 描かれない `RelationshipsView`・`FaceOrganizer` と、その CSS・全体の規則・翻訳を消す | 430bef6b |
| P2 | 人物: 型と落とす先の判定 (純関数) | e5aeaf15 |
| P3 | 人物: ドラッグ (`usePersonDrag`) | b226cf5b |
| P4 | 人物: `PersonTile`・`GroupTile` | e0f1ce7c |
| P5・P6 | 人物: `PersonFolderDialog`・`usePersonGroups`・`usePersonGroupHistory` | 6457c4fa |
| H1 | 写真: 行き先の純関数 (`photoRoute.ts`、`PhotoSubject`) | 33ef7c6d |
| H2 | 写真: `PhotoAssetTile`・`PhotoNavigationHeader` | 0f1dd849 |
| H3 | 写真: SSE を 1 本の流れと購読に (`usePhotoEventStream`) | 0295f1e1・8e4eadb1 |
| H4 | 写真: ライトボックスと派生画像の作り直し | 8ef1aa84・90d97bf6 |
| H5 | 写真: タブと行き先 (`usePhotoRoute`) | 2b975c2f |
| H6 | 写真: `PersonDetailView`・`usePhotoPeople` | 38b9da30 |
| H7 | 写真: `SimilarGroupsView` | a0c128ff |
| H8 | 写真: `PhotoGalleryView` | 6d90a703 |
| H9 | 写真: 選択の層 | b8bdc997 |
| O2 | プレビュー: 顔の操作 (`usePreviewFaceActions`) | 141fe19f |
| O5 | プレビュー: URL とメディアの出どころの純関数、型 | af1f288c |
| O7 | プレビュー: 読み込みを `useApiResource` に | 11d5a087 |
| O1・O6・O8・O9 | プレビュー: 回転・OCR・編集・閉じる確認・メディアのページ・スワイプ | 5b942351 |
| O3・O4 | プレビュー: `planPreviewBody` と描画の部品 | 020815db・8b1b0fac |
| C1 | チャット: ストリームの出来事の純関数 | 51a58907 |
| C2 | チャット: ジョブの登録 (`useChatJobs`) | adc368d8 |
| C3 | チャット: `ChatHeader`・`ChatModelMenu` | bb33ff8b |
| C4 | チャット: ファイルのプレビュー (`useChatFilePreview`) | ba4a0658 |
| C5 | チャット: `ChatMessage`・`ChatThreadView` | f4ccfdb7 |
| C6 | チャット: 消える通知とモデル・権限 | b1ef4ddf |
| C7 | チャット: 入力欄 (`useChatComposer`・`ChatComposer`) | 8934239e |
| C8 | チャット: 会話とターン (`useChatThread`)・承認 (`useOperationApprovals`) | df67428d |
| F1〜F11 | エクスプローラ: 関心ごとのフック、選択の状態機械を共有フォルダと 1 つに | dac1fa6e |

## 判断

- **再設計を含めた。** 写真の人物の詳細は自分の画面 (`PersonDetailView`) にし、行き先 (タブと人物) は URL と履歴から決まる 1 つの値 (`PhotoSubject`) にした。エクスプローラの選択は、共有フォルダが使っていた `useFileNavigatorSelection` と 1 つにした (AR-84 の選択の分)。共有の状態機械は変化を理由付きで返し (`click`・`toggle`・`range`・`keyboard`・`add`・`all`・`clear`)、エクスプローラはその上に、クリックの詳細の 300 ms の待ち・タッチの選択モード・作ったファイルを見せる処理を置く。共有フォルダにも Home・End が付き、Alt+矢印を選択に取らなくなった。
- **SSE は購読の形にし、切れたらつなぎ直すフックに載せた。** 写真は 1 本の流れ (`usePhotoEventStream`) を一覧・人物の詳細・ライトボックス・人物の一覧・類似のグループ・カメラの一覧がそれぞれ購読する。エクスプローラの `useFsWatcher` も `useReconnectingEventSource` に載せ、HTTP エラーで切れても戻り、戻ったら一覧を読み直す (切れている間の出来事は届かないため)。AR-91 の写真とエクスプローラの分。
- **プレビューの振り分けは純関数 `planPreviewBody` にした。** IIFE の 8 段は、判別できる共用体を返す関数とテストになり、優先順の正本がコードに移った。届かない画像と動画の分岐は消した (AR-115)。顔の操作・回転・OCR は、それぞれフックに出した (AR-90 のオーバーレイの分)。
- **戻す effect は、`key` を持つ状態か、出来事を起こした側の処理にした。** 例: プレビューの Gerber のタブ、チャットの開いたパネル (行の `key` はメッセージの `rowKey`)、エクスプローラのフォルダを移ったときの選択 (移した側が消す。`preserveSelectionForInoRef` を無くした)。
- **フックどうしが循環しないように並べた。** React Compiler は、後で宣言する変数を閉包から読むのを拒む。選択の状態は詳細の面より上に置き、フォルダの移動は「移したか」を返し、ページの表示は戻った回数を数え、プレビューは前後のファイルを答えるだけにした。
- **lint を全部に掛けた。** 新しいファイルに eslint-disable を足していない。`AIChat.tsx`・`chatTypes.ts`・`FileExplorer.tsx` は `any` が無くなり、`eslint.any-baseline.json` から外した。
- **CSS は部品について行った。** 子に移した JSX のクラスは、子の `.module.css` へ。ユーザーのメッセージのコピーと編集のボタンは、インラインの onMouseOver/out をやめ、全体の `.chat-message-action` とそのホバーにした (共有の `ui-icon-button--framed` にすると、その `backdrop-filter` で合成の層が増え、入力欄の SVG のにじみが変わった)。
- **しなかったこと:** AR-81 (Office を「保存して閉じる」で空にしうる筋) は保存の設計の話で別に直す。類似のグループの数のためのバックエンドの欄、ショートカットの表の分割、薄い包みは作らなかった。28 の外の大きいファイル (`MidiDAWPlayer.tsx` 1,896・`Dashboard.tsx` 1,710・`GeoMapPreview.tsx` 1,501) は対象外。`Dashboard.tsx` の `showLegacyBenchmarks = false` が隠す約 250 行 (AR-115) も残っている。

分けるときに見つけて直したもの:
- 人物: 入力中の名前が人物の読み直しで上書きされた。タッチのドラッグが動かすと途中で切れた。フォルダの中の失敗がフォルダの外に出ていた。
- 写真: 殻の購読が自分の Provider の外で空振りし、出来事を受けていなかった。変更の直後に一覧がちらついた。
- プレビュー: 前後に移ったあとで `i` が情報のページへ動かなかった (古いカードが外れるとき、新しいカードの ref まで空にしていた)。Gerber のタブがファイルごとに戻らなかった。アーカイブを続けて開くと、前のアーカイブの一覧が一瞬出た。
- チャット: 会話を切り替えても `run_code` のコードが開いたまま残った。編集のあとの答えで、差分・コード・サブエージェントが開いていた。全画面のプレビューの Ctrl+L の面で、モデルのメニューの Escape がプレビューごと閉じた。承認の続きが、前のターンを待ったあと古い描画の値 (選んでいるファイル・言語) で送られうった。
- エクスプローラ: ファイルの変更を知らせる流れが HTTP エラーで切れると、再読込まで戻らなかった。

## 番人とテスト

純関数とフックのテストを 102 件足した。人物の落とす先、写真の行き先とイベントの範囲、プレビューの URL と振り分け、チャットのストリームの出来事・ジョブ・添付・生の詳細・承認のカード、エクスプローラの URL と履歴・フォルダの取り込み・並べ替え・イベントの分類と対象・選択の状態機械、`useTimedNotice`。既存の番人 (CSS Modules・焦点の輪・クリック・名前・モーダル・JSX の注釈) は全部通る。

## 確認

- **前後のビルドの画面の比較**: 着手前 (430bef6b) と各段の後を本番ビルドし、模擬の API の場面をダークのテーマで撮って画素で比べた。写真 29 場面、プレビュー 37 場面 (エクスプローラの段のあとに 15 場面を撮り直した)、チャット 11 場面、エクスプローラと共有と全体 53 場面。差は撮影の揺れ (回転する読み込みの印、入力欄のカーソル、URL のポート番号、3D の描き方、ジョブの一覧の字の縁) と、意図した差だけだった。途中で見つけた差 (見出しの字詰め、コピーのボタンの合成) は直して撮り直した。
- **模擬の API の操作**: 写真 9 件 (`run-x-photos.mjs`)、プレビュー 4 件 (`run-x-preview.mjs`)、チャット 10 件 (`run-x-chat.mjs`)、エクスプローラ 15 件 (`run-x-explorer.mjs`)。後の版は全部通った。前の版で落ちたのは、上の「見つけて直したもの」の再現である。
- **dev の実画面** (実データ。GET 以外は写真の読み取りの問い合わせ 2 つだけ通し、WebSocket は止めた):
  - エクスプローラ: クリックですぐ選ばれ、詳細は少し後に出る。矢印で選択とカーソルが動く (`aria-activedescendant` が実在の行を指す)。画像をダブルクリックするとプレビューが開き (`&preview=1`)、→ で次のファイル、Escape で閉じる。フォルダに入ると `?dir=` が付き、選択は空、Back で戻る。
  - `?file=` の深いリンクで親のフォルダが開いてファイルが選ばれ、Back で上へ。zip を `&preview=1` で開くと、プレビューが自分で一覧を読んで出す。
  - 写真: ライトボックスを開いて閉じる。人物の一覧から人物の画面へ入り、Back で一覧へ。
  - チャット: 会話の詳細を開き、別の会話へ切り替えると閉じている。スレッドは末尾にいる。
  - スマホ幅: 長押しで選択モード、Back で抜ける。
