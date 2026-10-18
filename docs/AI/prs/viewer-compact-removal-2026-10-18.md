# ビューアの使われない `compact` の分岐を消した (段 E2、2026-10-18)

方針: [frontend-structure-followups-2026-10-15.md](../plan/done/frontend-structure-followups-2026-10-15.md) の段 E2 (AR-115)。前の段: `frontend-dead-wiring-2026-10-18.md` (E1)。

ビューアの多くが `compact?: boolean` を受け、縮小表示の分岐を持っていた。`true` を渡すのは詳細のサイドバーの縮小プレビュー (`SidebarPreview`) だけで、その部品は最初のコミットから一度も描かれず、2026-10-14 に消した。38 ファイルの分岐 (184 か所) は、どの画面からも届かないまま、ビューアを足すたびに書き足されていた (2026-09-25 の科学系のビューアにもある)。スタイルの機械検査も、この死んだ分岐を含めて回っていた。

## 変えたこと

- ビューアの `compact` の prop と、それが分けていた分岐を消した。どのビューアも、前の「compact でない」側の描き方だけになる。
  - 音声: `AudioAnalysisPlayer` (縮小の線のスペクトラム、`TranscriptPanel` に渡す `compact`)・`MidiDAWPlayer` (縮小の描画まるごと約 100 行と CSS のクラス 17)・`TrackerPlayer`。
  - コードと画像: `ParquetPreview`・`EmbeddedImagePreview`。
  - 専用のビューア: `AiPdfPreview`・`CalendarContactPreview`・`CertificatePreview`・`ComicViewer`・`DicomPreview`・`DxfPreview`・`EbookPreview`・`EcadPreview`・`EdfPreview`・`EmailPreview`・`EpubPreview`・`FitsPreview`・`GCodeViewer`・`GeoMapPreview`・`IcLayoutPreview`・`MoleculePreview`・`MsgPreview`・`NiftiPreview`・`PcapPreview`・`PlaylistPreview`・`SequencePreview`・`StepPreview`・`SwfPreview`・`ThreeDPreview`・`TouchstonePreview` (`touchstone/plot.ts` の `compact` の選択肢も)・`UrlPreview`・`VcdPreview`・`VensimPreview`・`VoxPreview`・`X3dPreview`・`XschemPreview`。
  - 縮小のときだけ出していた操作 (FITS・IC レイアウト・分子・VCD の「収める」ボタン、地図の区間の数の重ね書き) と、縮小のときの早い return (`PcapPreview`・`SequencePreview`)、子の部品の `compact` (`PcapView`・`SequenceGrid`) も消した。
- CSS Modules の `XCompact` のクラスを消し、対になっていた `XRegular`・`XFull` は元のクラスに畳むか、元の名前にした (例: `shellRegular` → `shell`)。
- `usePanelOpen(narrow, compact)` の 2 つ目の引数 (いつも `false`) を消した。脇の欄は幅だけで決まる。
- サイドバーや縮小表示に触れていたコメントと、e2e の「届かない」の注記 (`MidiDAWPlayer` の縮小の描画、`SidebarPreview`)、`docs/frontend-preview.md` の「サイドバー用のコンパクト表示」を消した。

## 残したもの

- 幅で決まる縮小 (`narrow`、`touchstone/plot.ts` の `w < 480`) は、配置の仕組みなのでそのまま。
- 実際に値が渡る `compact` は別の部品のもの: `TranscriptPanel` (`VideoPlayer` が狭い帯で渡す)、`ExternalServiceUnavailable` の `compact`、楽譜のライブラリの `'compacttight'`。

## 確かめたこと

- tsc・eslint (エラー 0、新しい eslint-disable 0)・vitest が通った (負荷で時間切れになった時間の試験は単独で流して通った)。触った `.module.css` は、定義したクラスがどれも部品で使われ、部品が使うクラスがどれも定義されている。
- 画面の比較 (e2e、ビューアを含む 255 場面、C2 と合わせた版) で、前の版との差は撮るたびに向きの変わる 1 場面 (顔のメニューの 0.02 px) だけだった。ビューアの場面は差 0 (縮小の分岐は、どの画面からも届いていなかった)。`setup` と `vwc-cad` の 2 場面は、前の版でも今の版でも撮れなかった (模擬の API のずれ)。
