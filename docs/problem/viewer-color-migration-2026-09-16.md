# ビューアのスタイル移行 (2026-09-16)

`remaining.md` 33 の作業。**ビューアがダーク固定をやめられるようにする**。
全部片付いたらこの文書は消してよい。

2026-09-16 に方針を作り直した。以前の版は「色リテラル 524 箇所を ΔE の近い
トークンに置き換える」一覧だったが、**置き換え先を決めるより前に決めるべきこと**
(そもそもどの色がテーマに追従すべきか / 同じ見た目を 64 ファイルが別々に
インラインで書いている件) が抜けていたので、そこから書き直してある。

---

## 決めたこと — 色は 3 種類ある

ビューアの中で出会う色は 3 つに分かれる。**これを分けることが設計の全部。**

| 種類 | 何 | どうする |
| --- | --- | --- |
| **クローム** | 器。バー、パネル、行、ラベル、空表示 | 通常のセマンティックトークン。**テーマに追従する** |
| **on-media** | ユーザーのピクセルの**上**に乗るもの。写真上のバッジ、動画の操作列、キャンバス上の座標表示 | `--on-media-*`。**全テーマで同じ値**。背後はファイルであってアプリではないので、アプリが明るくなっても明るくならない |
| **コンテンツ** | ファイル自身の色。KiCad のレイヤ、MIDI のノート、スペクトログラム | 再着色しない。CSS には出てこない |

間に 2 つある。どちらもコンテンツだが**可読性が要る**ので専用の逃げ道を持つ:

- **構文色** → `--syntax-*` (両テーマ)。マークダウンの hljs とコードビューアの
  VS Code Dark+ 直書きが同じ出所になった。**light 半分が無かったことが
  ビューアをダーク固定にしていた原因**なのでここが本丸
- **紙** — 他人の文書 (EPUB の章、HTML メール本文、ノートブックの HTML 出力) が
  自分で描く白いページ。アプリが塗り替える筋合いがない。
  **こちらが組版する側の紙は `data-theme="light"` の島**にする
  (トークンが全部 light に再解決される)。sandbox iframe の中は CSS が届かないので
  `Viewers/Common/viewerPalette.ts` が同じ値を文字列で持つ

## 使うもの

- `src/viewers.css` の `.vw-*` — シェル / バー / パネル / ドロワー / 行 / カード /
  KV / 表 / スクロールバー / ステージ / プレート / 紙 / 構文 / diff
- 既存の `.ui-*` `.status-pane` `.modal-*` を**再実装しない**。
  ビューアがそれを使っていなかっただけ
- ホバーは全部 CSS 側。**インライン `style` は `:hover` に常に勝つ**ので、
  インラインで色を書いた時点でそのクラスのホバーは死ぬ

## 進め方

1 ファイルずつ。ビューアはまだ `FullPreviewOverlay` のダーク島の中にいるので、
**移行済みのファイルも見た目は変わらない** (トークンがダーク側に解決される)。
全部終わったら島を外す。

---

## 進捗

未着手は `[ ]`、完了は `[x] ✅`。**着手前にチェックを付けない。**

### 段 1〜3 (済)

- [x] ✅ テーマをレジストリ駆動に (`THEMES` テーブル / index.html の写し / テストの一般化)
- [x] ✅ `src/viewers.css` と `--on-media-*` / `--syntax-*` / `--diff-*` / `--viewer-bar` / `--row-stripe` / `--scrollbar-thumb*` / `--accent-on-soft` / `--media-ground` / `--checker-*`
- [x] ✅ `viewerPalette.ts` (three.js / canvas / srcDoc 用の定数 + 一致検査)
- [x] ✅ `.growi-markdown-light` 全廃、`--md-*` をトークンの別名に、hljs を `--syntax-*` に
- [x] ✅ `.ui-dark-*` の改名とトークン化、`.full-preview-nav` / サムネバッジ / `.text-editor-*`

### 段 4 — ビューア本体


**共有**

- [x] ✅ `Common/previewPanelStyles.ts` — **削除** (21 export → 0、最後に残った numberInputStyle も `.vw-field` に)
- [x] ✅ `Specialized/XschemPreview.tsx`
- [x] ✅ `Specialized/ScratchPreview.tsx`
- [x] ✅ `Specialized/VensimPreview.tsx`
- [x] ✅ `Specialized/EcadPreview.tsx`
- [x] ✅ `Specialized/EdaSchematicPreview.tsx`
- [x] ✅ `Specialized/IcLayoutPreview.tsx`

**Common**

- [x] ✅ `Common/TranscriptPanel.tsx`
- [x] ✅ `Common/PreviewSourceMenu.tsx`
- [x] ✅ `Common/MediaInfoPanel.tsx`
- [-] ⏸ `Common/ViewModeTabs.tsx` — 生の色リテラルが無く、すでにクラスとトークンだけ
- [x] ✅ `ArchiveViewer.tsx`

**Video / Audio**

- [x] ✅ `Video/VideoPlayer.tsx`
- [x] ✅ `Video/MpegtsPlayer.tsx`
- [x] ✅ `Audio/MidiDAWPlayer.tsx`
- [x] ✅ `Audio/VocaloidPreview.tsx`
- [x] ✅ `Audio/AudioAnalysisPlayer.tsx`
- [x] ✅ `Audio/TrackerPlayer.tsx`

**Code**

- [x] ✅ `Code/TextEditor.tsx`
- [x] ✅ `Code/DatabasePreview.tsx`
- [x] ✅ `Code/IpynbPreview.tsx`
- [x] ✅ `Code/AsciidocPreview.tsx`
- [x] ✅ `Code/LatexPreview.tsx`
- [x] ✅ `Code/ParquetPreview.tsx`
- [x] ✅ `Code/JsonlPreview.tsx`
- [x] ✅ `Code/PlistPreview.tsx`
- [x] ✅ `Code/HarPreview.tsx`
- [x] ✅ `Code/BinaryPreview.tsx`
- [x] ✅ `Code/SubtitlePreview.tsx`
- [x] ✅ `Code/DiffPreview.tsx`
- [x] ✅ `Code/GraphvizPreview.tsx`
- [x] ✅ `Code/EditorShortcutHelp.tsx`
- [x] ✅ `Code/EditorLanguagePicker.tsx`
- [x] ✅ `Code/CollaborativeMonacoEditor.tsx`

**Image**

- [x] ✅ `Image/PsdPreview.tsx`
- [x] ✅ `Image/XcfPreview.tsx`
- [x] ✅ `Image/XpmPreview.tsx`
- [x] ✅ `Image/XbmPreview.tsx`
- [x] ✅ `Image/NetpbmPreview.tsx`
- [x] ✅ `Image/EmbeddedImagePreview.tsx`

**文書系**

- [x] ✅ `Specialized/EpubPreview.tsx`
- [x] ✅ `Specialized/EbookPreview.tsx`
- [x] ✅ `Specialized/EmailPreview.tsx`
- [x] ✅ `Specialized/MsgPreview.tsx`
- [x] ✅ `Specialized/MhtmlPreview.tsx`
- [x] ✅ `Specialized/CalendarContactPreview.tsx`
- [x] ✅ `Specialized/CertificatePreview.tsx`
- [x] ✅ `Specialized/DocumentPreview.tsx`
- [x] ✅ `Specialized/DrawioPreview.tsx`
- [x] ✅ `Specialized/PdfPreview.tsx`
- [x] ✅ `Specialized/AiPdfPreview.tsx`
- [x] ✅ `Specialized/UrlPreview.tsx`
- [x] ✅ `Specialized/TorrentPreview.tsx`
- [x] ✅ `Specialized/PlaylistPreview.tsx`

**3D / CAD**

- [x] ✅ `Specialized/StepPreview.tsx`
- [x] ✅ `Specialized/CadPreview.tsx`
- [x] ✅ `Specialized/DxfPreview.tsx`
- [x] ✅ `Specialized/X3dPreview.tsx`
- [x] ✅ `Specialized/VoxPreview.tsx`
- [x] ✅ `Specialized/ThreeDPreview.tsx`
- [x] ✅ `Specialized/MMDPreview.tsx`
- [x] ✅ `Specialized/GCodeViewer.tsx`
- [x] ✅ `Specialized/VolumePreview.tsx`

**チェックリストから漏れていた 9 ファイル** (2026-09-16 追加。色リテラルは計 3 個だけだった)

- [x] ✅ `Audio/ScoreView.tsx` — 楽譜は紙なので `data-theme="light"` の島に
- [x] ✅ `Audio/PlaybackToggleButton.tsx` — lucide の `fill="#fff"` を `currentColor` に
- [-] ⏸ `Audio/VerticalResetSlider.tsx` `Common/ShareProvider.tsx` `Image/DdsPreview.tsx` `Image/LayerTree.tsx` `Image/TgaPreview.tsx` `Specialized/DjvuPreview.tsx` `Specialized/ExcalidrawPreview.tsx` — 生の色リテラルが 0 個

**その他**

- [x] ✅ `Specialized/OsuPreview.tsx`
- [x] ✅ `Specialized/UnityStructureView.tsx`
- [x] ✅ `Specialized/UnityShaderGraphView.tsx`
- [x] ✅ `Specialized/UITreePreview.tsx`
- [x] ✅ `Specialized/TraceFlowPreview.tsx`
- [x] ✅ `Specialized/VectorPlotPreview.tsx`
- [x] ✅ `Specialized/ComicViewer.tsx`
- [x] ✅ `Specialized/MusicXmlViewer.tsx`
- [x] ✅ `Specialized/GerberViewer.tsx`
- [x] ✅ `Specialized/FontPreview.tsx`
- [x] ✅ `Specialized/GzipPreview.tsx`
- [x] ✅ `Specialized/SwfPreview.tsx`
- [x] ✅ `Specialized/NetronPreview.tsx`
- [x] ✅ `Specialized/V86Preview.tsx`
- [x] ✅ `Specialized/DicomPreview.tsx`
- [x] ✅ `Specialized/DwiPreview.tsx`
- [x] ✅ `Specialized/GeoMapPreview.tsx`

計 80 ファイル

### 段 5 — 島を外す

- [ ] `FullPreviewOverlay.tsx` の `data-theme="dark"` 2 箇所を外し、
      メディアのステージだけ `.vw-stage` に置き換える
- [ ] `Registry.tsx` に `ground?: 'media' | 'document'` を足し、1 ビューア 1 行で宣言
- [ ] Monaco の `theme="vs-dark"` 2 箇所を解決済みテーマから引く
- [ ] `Settings` の「プレビューは常にダーク」の文言を実態に合わせる
- [ ] ビューアのクロームに生の色リテラルが戻らないことを検査するテスト

## 触ってはいけないファイル

描画データを持つファイル。**色リテラルの数は多いが対象ではない。**
将来の監査がここを数え直して「まだ 541 箇所ある」と言わないように残しておく。

| ファイル | 色リテラル |
| --- | --- |
| [`Audio/MidiDAWPlayer.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Audio/MidiDAWPlayer.tsx) | 58 |
| [`Specialized/ic/kicadPcb.ts`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/kicadPcb.ts) | 50 |
| [`Specialized/VensimPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/VensimPreview.tsx) | 48 |
| [`Specialized/GeoMapPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/GeoMapPreview.tsx) | 47 |
| [`Specialized/vensim/vensimDraw.ts`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/vensim/vensimDraw.ts) | 40 |
| [`Audio/VocaloidPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Audio/VocaloidPreview.tsx) | 37 |
| [`Audio/AudioAnalysisPlayer.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Audio/AudioAnalysisPlayer.tsx) | 37 |
| [`Specialized/ic/kicadDraw.ts`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/kicadDraw.ts) | 36 |
| [`Specialized/DwiPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/DwiPreview.tsx) | 30 |
| [`Specialized/MMDPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/MMDPreview.tsx) | 26 |
| [`Specialized/ic/xschemParser.ts`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/xschemParser.ts) | 22 |
| [`Specialized/GCodeViewer.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/GCodeViewer.tsx) | 17 |
| [`Specialized/ic/gdsParser.ts`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/gdsParser.ts) | 16 |
| [`Specialized/ThreeDPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ThreeDPreview.tsx) | 15 |
| [`Specialized/IcLayoutPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/IcLayoutPreview.tsx) | 14 |
| [`Specialized/EcadPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EcadPreview.tsx) | 12 |
| [`Audio/TrackerPlayer.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Audio/TrackerPlayer.tsx) | 10 |
| [`Specialized/V86Preview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/V86Preview.tsx) | 9 |
| [`Specialized/NetronPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/NetronPreview.tsx) | 6 |
| [`Specialized/DicomPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/DicomPreview.tsx) | 6 |
| [`Specialized/ic/icDraw.ts`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/icDraw.ts) | 4 |
| [`Specialized/ic/__tests__/eagle.test.ts`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/__tests__/eagle.test.ts) | 1 |
