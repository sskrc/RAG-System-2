# フロントエンドの構造の残り: 巨大コンポーネント (28)

[frontend-structure-leftovers-2026-10-13.md](../done/frontend-structure-leftovers-2026-10-13.md) から、まだ済んでいない 28 を 2026-10-14 に分けた。そちらの 10・33 (140 桁超の行) は、インラインスタイルを CSS Modules へ移して原因が無くなったので閉じた。

2026-10-15 に 5 つのファイルを読み直した。結果は下の「2026-10-15 の再分析」にある。直し方は [giant-components-split-2026-10-15.md](../../plan/done/giant-components-split-2026-10-15.md) に書いた。

**2026-10-15 に全部直した** ([prs/giant-components-split-2026-10-15.md](../../prs/giant-components-split-2026-10-15.md))。5 つのファイルは 258〜771 行になった。下の記述は直す前の事実である。28 の外の大きいファイル (「次に大きいもの」) は対象に入れていない。

---

## [x] 28. 巨大コンポーネントの残り (3-11)

**3,000 行超は 0 に戻った** (2026-10-05): `AIChat.tsx` は 2,875 行 (2026-09-14) → 4,092 行 (2026-10-05) と増えたが、
描画だけの部分 (ツールの記録・思考・todo・提示ファイル・添付・入力欄の添付) を `ToolTraceView.tsx`・`PresentedFiles.tsx`・
`MessageAttachments.tsx`・`ComposerAttachments.tsx` に出して 2,811 行にした。状態は親のまま
(状態の芯は監査の段 14 で `turnController.ts`・`useChatSessions.ts` に出ている)。

| ファイル | 行数 | useState | useRef |
| --- | --- | --- | --- |
| [`AIChat.tsx`](../../../../apps/frontend-web/src/components/AIChat/AIChat.tsx) | 2,811 | 22 | 20 |
| [`FileExplorer.tsx`](../../../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx) | 2,807 | 38 | 39 |
| [`PeopleWorkspace.tsx`](../../../../apps/frontend-web/src/components/Photos/PeopleWorkspace.tsx) | 2,560 | 25 | 3 |
| [`FullPreviewOverlay.tsx`](../../../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx) | 2,062 | 20 | 24 |
| [`PhotoExplorer.tsx`](../../../../apps/frontend-web/src/components/Photos/PhotoExplorer.tsx) | 1,988 | 33 | 13 |

(`AIChat.tsx` は 2026-10-05、ほかは 2026-09-29 の実測。`useState` / `useRef` は `grep -oE '\buseState[<(]'` で数えた実呼び出し数。
下の `PhotoExplorer.tsx` のクラスタ分けは 2026-09-13〜15 の数え方のまま。)

### `PhotoExplorer.tsx` に残るクラスタ (2026-09-13 に 44 useState / 14 useRef を全件分類)

ギャラリー拡大 (`utils/useGalleryZoom.ts`) と絞り込み (`PhotoFilterBar.tsx`) は切り出し済み。
残りを結合の少ない順に並べたもの:

| クラスタ | 状態 | 規模 | 他クラスタへの依存 |
| --- | --- | --- | --- |
| ライトボックス | `detail` / `previewAsset` / `previewItems` / `regeneratingPreviewIds` (+ 履歴 ref 3) | 約 370 行 | popstate 復元 effect が people / nav と深く絡む |
| 人物・顔 | `people` / `clusters` / `personAssets` / `activePersonId` / `activeClusterId` / `personNameDraft` / `personNameSaving` / `personMerge*` ほか (13) | 約 500 行 | nav / selection / lightbox / assets |
| 資産読み込み + ページング | `assets` / `assetTotalCount` / `loading` / `loadingMoreAssets` / `hasMoreAssets` (+ ref 5) | 約 140 行 | 絞り込みのペイロード生成と一体で、分けると往復が増える |
| SSE (`handlePhotoEvents`) | ref 2 | 約 175 行 | assets / people / lightbox / similar / filters / nav の**全部**。依存配列 15。切らない |
| 選択 | `photoSelectionMode` / `selectedPhotoIds` | — | ジェスチャ層は `usePhotoMultiSelect.ts` へ出してあり、残るのは store だけ |
| `error` | 1 本 | — | 書き込み 19 箇所の共通シンク。単独では切れない |

- **重複削除は切り出し済み** (2026-09-15、`utils/useDuplicateDelete.ts`)。1,949 行 / 34 useState →
  1,910 行 / 31。削除対象の決定と類似グループの刈り込みは純関数
  (`duplicateDeletionTargets` / `pruneDeletedFromGroups`) にしてテスト 7 件を付けてある。
- 次の 1 手は無い、というのが現状の判断。**人物・顔** (12 状態 / 約 500 行) は
  nav・ライトボックス・資産読み込みと相互に呼び合うので、「人物詳細を別ビューにする」
  再設計を伴わないと、切っても親子の往復が増えるだけになる。
  1,910 行 / 31 useState は「クラスタ分割で減らせる分は出し切った」水準と見ている
  (残る 31 の内訳: 人物・顔 12 / 資産とページング 5 / ライトボックス 4 / 選択 3 /
  絞り込みの親側 3 / タブとナビ 2 / `similarGroups` と `error` 2)。
- `FileExplorer.tsx` 側は塊を出し切ったので、次に切るなら
  プレビュー / アップロード / URL 履歴のいずれかを改めて分析してから。

---

## 2026-10-15 の再分析

上の「次の 1 手は無い」は、行数を減らすための切り出しを前提にした判断だった。
今回は、完成品の質 (持ち主の決まった状態、関心をまたぐ effect の少なさ、親子の往復の少なさ) を基準に、再設計を含めて読み直した。
行の番号は 2026-10-15 の版 (41e0ade4) のものである。

| ファイル | 行数 | useState | useRef | effect |
| --- | --- | --- | --- | --- |
| `FileExplorer.tsx` | 2,724 | 37 | 38 | 22 |
| `AIChat.tsx` | 2,605 | 23 | 20 | 13 |
| `PeopleWorkspace.tsx` | 1,951 | 25 | 3 | 9 |
| `FullPreviewOverlay.tsx` | 1,933 | 23 | 18 | 14 |
| `PhotoExplorer.tsx` | 1,817 | 25 | 9 | 7 |

5 つに共通すること:
- どれも、部品そのものを描くテストが無い。守っているのは番人 (CSS Modules・焦点の輪・クリック・名前・モーダル・JSX の注釈) だけである。
- 状態の大半は、ファイルが変わったとき・画面が変わったときに effect でまとめて戻している。この「戻す effect」が、関心の違う状態をいくつも同時に触る。
- 操作の手順は、親が持つ ref を子の関心が読み書きする形でつながっている。

### `PeopleWorkspace.tsx`

- **ファイルの 37% は描かれない。** `RelationshipsView` (1232–1635) と `FaceOrganizer` (1637–1949) は export されているが、import の元が無い (AR-115)。
  - 25 の useState のうち 14 はこの 2 つの中にある。生きている部分は useState 11・useRef 3 である。
  - 使う CSS Modules のクラスは 89 個 (約 555 行)、`index.css` の全体の規則は 8 個 (`people-groups-loading` ほか)、翻訳のキーは 35 個 (ja・en)。
  - `FaceOrganizer` は、`GET face-clusters/:id/faces`・`POST face-clusters/split`・`POST faces/:id/ignore` の唯一の呼び手である (AR-114)。
- 生きている部分は `PeopleWorkspace` (78–175、グループの読み込みとエラー) と `PeopleOverview` (177–1230) の 2 段で、`PeopleOverview` に 17 個の props を素通しする。エラーは `onError` で親へ戻す。
- `PeopleOverview` の状態のまとまり:
  - 引き当て (265–292): グループ・人物・クラスタの Map と、表示する一覧。
  - フォルダを開く・閉じる・履歴 (254、294–322、364–374): 名前の変更と削除の確認を **4 か所** で同じ 4 行で戻す。
  - Escape の連鎖と画面のスクロールの固定 (324–345): window の keydown。
  - 名前の変更 (258–259、376–417)、削除の確認 (260、419–441)。
  - ドラッグ (257、261–263、443–626、744–773): ポインタの捕捉、タッチは 260 ms の長押しで始まり 10 px 動くと取り消す。フォルダの枠の外かどうかを読む。
  - 所属の変更 (628–742): 再読み込みと `showGroup` の順序に意味がある (逆にすると古いグループを閉じる effect が新しいフォルダを閉じる)。
  - タイルの描画 (775–965): 名前の無いクラスタのタイル (904–965) は人物のタイルとほぼ同じ写しである。
- すでに壊れていること:
  - タイルの `onTouchMove` の `preventDefault` (805、935) は、React が passive で登録するので効かない。
  - フォルダの中の操作の失敗は、フォルダの後ろ (ぼかした幕の下) のエラー欄に出る。

### `PhotoExplorer.tsx`

| まとまり | 状態と ref | 主なコード | 読む | 書く |
| --- | --- | --- | --- | --- |
| タブと人物の行き先 | `tab` 170、`navigationResetToken` 175、`personHistoryEntryRef` 239 | 529–544、560–648 (popstate)、797–839、1240–1260 | ライトボックス | 人物・選択・ライトボックス・アルバムの URL |
| 人物の詳細 | `activePersonId`・`activeClusterId`・名前の下書きと保存中・統合の 3 つ (211–218) | 357–380、855–890、1084–1179 | 人物の一覧・行き先 | 行き先・エラー |
| 人物の一覧 | `people`・`clusters` 177–178 | 243–257、841–853 | — | エラー |
| ライトボックス | `detail`・`previewAsset`・`previewItems`・`previewStartMs`・`regeneratingPreviewIds` (220–230)、ref 3 | 394–522、546–558、650–795 | `tab` (456、498) | 行き先・人物・**ギャラリーと人物の一覧** (650–661) |
| 絞り込み | `filterValues` 186–210、`mapPickerOpen` 181 | 293–307、893–903 | `tab` | — |
| ギャラリーの一覧 | フックの中 | 317–349、1181–1192 | 絞り込み・人物 | エラー |
| 補助 | `assetTotalCount` 176、`similarGroups` 179、`cameraOptions` 180 | 259–289、350–355、405–410 | — | エラー |
| SSE | ref 2 | 90–144、905–1075 | **18 個** (人物 2・タブ・絞り込み 4・一覧の setter 全部・読み込み 6) | ほぼ全部 |
| 選択 | 3 (231–233) | 412–416、1202–1238 | 行き先 | アルバムの URL |
| エラー | 1 (219) | 1316–1320 | — | — |

- **共通のエラー欄は本質ではなかった。** 書き込み 16 か所の出どころは約 5 つで、隣の画面 (`AlbumsView` 118、`PlacesView` 195、`PeopleWorkspace` 148) は自分のエラーを自分で持っている。
- 人物の行き先の URL を 2 回組み立てている (481–491、805–815)。共有のギャラリーの印も 2 回読む (566–574、605–614)。
- SSE の処理は、どれか 1 つの一覧を読み直すときに、ほかの一覧とライトボックスの差分の反映も全部飛ばす (993)。消えた写真はライトボックスの前後の一覧に残る。
- ツールバーとアルバムの選択のモーダルが、人物の分岐とギャラリーの分岐で 2 回書かれている (1560–1574 と 1796–1810 は同じ)。`.personView` と `.galleryView` は同じ CSS である。
- すでに壊れていること:
  - 名前の下書きを人物から写す effect (880–890) は、人物の一覧を読み直すたびに入力中の文字を上書きする。
  - 名前の変更と統合のあと (1113、1151)、一覧の読み直しが終わる前に行き先を変えるので、一瞬人物が見つからずギャラリーが描かれる。
  - SSE は自前の EventSource で、HTTP のエラーで切れると再接続しない (AR-91)。

### `FullPreviewOverlay.tsx`

- **lint がこの部品を見ていない。** `rotateBy` (350–370) の `try/finally` で React Compiler がこの部品全体を諦める (`react-hooks/todo`)。その結果、`refs`・`set-state-in-effect` などの規則がこのファイルに掛かっていない。`finally` を外すと `react-hooks/refs` が 14 件出る:
  - 796–797: `photoDetailLoadKeyRef` を描画の中で読む。
  - 827–830: `neutralPreviewUrlRef`・`sessionRotatedRef` を描画の中で読み書きする。
  - 1541・1779: その値を使う props。
  - 1661: `registerSaveHandler` を描画の中で `resolveViewerProps` に渡す。
- ファイルが変わったときに戻す effect が 639–655 にあり、7 つのまとまりを同時に触る。ほかにも 454–462、943–951、832–836 と、430・657・893 の先頭の同期の set がある。ショートカットの表 (564–626) は 9 つのまとまりを読む。
- まとまり: 身元と URL (174–302、共有の分岐 11)、ビューアの判定、先頭の読み取り (`.ts` の判別と本文)、rich metadata・アーカイブ・ROM、写真の詳細、**顔の操作 (1098–1290、約 190 行、AR-90)**、メディアの出どころ、回転、OCR、編集と閉じる確認、メディアのページ、スワイプと前後、Gerber のタブ (ファイルごとに戻らない)、AI チャット、ダウンロード。
- 中身の振り分けは 1631–1881 の IIFE 1 つで、優先順の正本は `docs/frontend-preview.md` の写しになっている (AR-80)。
- 画像の拡大と右クリックメニューの組が 2 回書かれている (1536–1560、1774–1797)。
- 疑い (実画面で確かめる): メディアのページの 3 つの ref (1416–1418) は、`key={actualFileUuid}` のカードの中にある。前後に移ると、新しいカードが ref を付けたあとで、出ていくカードが外れるときに `null` にするので、写真から写真へ移ったあとは `i` と情報のボタンでスクロールしない可能性がある。
- `setForceEmulatorActive` は props にあり FileExplorer が渡すが、読まれていない (AR-115)。

### `AIChat.tsx`

| まとまり | 行 | 状態と ref |
| --- | --- | --- |
| 会話とターン (SSE) | 428–556、698–1103、1574–1606、1738–1957 | `messages`・`loading`・`contextUsage`・`turns`・`messagesRef`・`stoppedTextRef` |
| 承認 | 216、238–244、1124–1301 | `autoApproveKindsRef` |
| ジョブの登録 | 329、397–426、647–696、1042–1069 | `registeredAiJobIdsRef` (高解像度化の登録を 3 回書く) |
| モデルと権限 | 168、177–233、1105–1122 | `aiStatus` (30 秒ごと)、`chatModelId`、`permissionMode` と ref |
| モデルのメニュー | 252–311、2517–2570 | 開閉と ref 2 |
| 入力欄 | 147、160–166、313–327、342–350、381–391、563–645、1304–1572 | 入力・添付・通知 2・ドラッグ中と ref 8 |
| スクロール | 312、340、361–379 | `stickToBottomRef` (会話の側が書く) |
| 開閉 | 245–251、2053–2099 | Set 6 |
| ファイルのプレビュー | 151–159、337–338、1971–2051 | 履歴と popstate |

- 送信 (`handleSend`) は入力欄を読み、送ったら消し、断られたら戻し、ポーリングを再開し、通知を出す。会話・入力欄・ジョブ・スクロールを 1 つの関数がまたぐ。
- すでに壊れていること:
  - 会話を切り替えても `expandedCode` は戻らない。編集で送り直すと、開閉の Set 6 つのうち 3 つしか詰めないので、同じ位置の次のメッセージで差分・コード・サブエージェントの欄が開いたまま残る。
  - 入力欄の通知のタイマー (`composerNoticeTimerRef`) は、外れるときに止めない。
  - モデルのメニューの Escape は React の `onKeyDown` と `stopPropagation` で受ける (291–296)。window の捕捉で受ける単一のディスパッチャに負ける形で、Ctrl+L のパネル (プレビューの排他のスコープの中) では Escape がプレビューごと閉じる可能性がある。
  - 自分のメッセージのボタンのホバーを、マウスの出入りでインラインのスタイルを書き換えて出している (2225–2253)。
  - トークンが届くたびに、全部のメッセージ (Markdown を含む) を描き直す。行がメモ化されていない。
- 会話を読み込む effect (525–556) の eslint-disable は、Compiler の規則をこの部品から外している可能性がある。

### `FileExplorer.tsx`

- まとまり: 表示 (検索・並べ替え・一覧と格子)、フォルダの移動、一覧の読み込みと再読み込み、選択とキーボード、作ったファイルを選んで見せる、タッチの選択モードとなぞり、タッチのドラッグ移動、SSE による 1 件ごとの反映、アップロードと OS からのドロップ、クリップボード、全画面のプレビュー、履歴と URL、詳細の横の面、ダイアログ 6 種、ショートカット。
- **選択の状態機械が 2 つある (AR-84)。** `useFileNavigatorSelection` (`utils/fileNavigator.ts:143-361`) は SharedView だけが使い、FileExplorer は同じことを約 260 行で書き直している (1355–1405、1983–2218)。Home・End・Shift+Delete・Ctrl+C/X は FileExplorer にしか無い。
- 履歴と URL: popstate の listener が 2 つあり (540 と 1473)、前の方が立てる ref を後の方が読むので、順序に意味がある。復元の effect (1473–1644) は依存が `[]` で、最初の描画の関数を握る。URL の effect は 1646–1654 が 1656–1670 に全部含まれる。
- 1143–1188 の effect は、ref の同期・読み込み・選択を戻す・URL のフォルダの印の 4 つを兼ねる。選択を戻すかどうかは `preserveSelectionForInoRef` で切り替える。
- SSE による反映 (913–1035) は、一覧・選択・プレビュー中のファイル・キーボードのカーソル・範囲の起点・クリックの保留を書く。
- 使われていないもの・重複:
  - `mediaHandoffTimeRef` (367、525) は書くだけ。
  - アーカイブの一覧の先読み (415、348、1704–1713、1468) はプレビューの側の取得 (`FullPreviewOverlay.tsx:430-452`) と同じで、次のアーカイブを開いたときに前のアーカイブの一覧が一瞬出る。
  - `activateSingleFileSidebar` の `midiHandoff` を戻す行 (1312–1316) は、消した `SidebarPreview` の名残である。
  - MIDI のメニューの状態 (361–366、1748–1758) を使うのは `FileDetailsSidebar` だけ。
- 描画の中で ref を書く所が 2 つ (1319、1687)、毎回の描画で走る effect が 1 つ (1689) ある。
- `eslint.any-baseline.json` に入っている (`archiveEntries: any[]` 415、`stableDropToFolder(inos: any[])` 2031)。
- `handleSave` は、共同編集が無ければ `editContent` を PUT する。Office は本文を読まないので `""` のまま送りうる (AR-81、実機で未確認)。

### 次に大きいもの

5 つのほかに 1,500 行を超えるのは `MidiDAWPlayer.tsx` (1,896)、`Dashboard.tsx` (1,710)、`GeoMapPreview.tsx` (1,501) である。28 の対象には入っていない。
`Dashboard.tsx` の `showLegacyBenchmarks = false` (889) が隠している約 250 行は描かれない (AR-115)。
