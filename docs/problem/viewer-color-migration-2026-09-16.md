# ビューアの色リテラル — 置き換え一覧 (2026-09-16)

`remaining.md` [33](remaining.md#--⏸-33-ビューア-89-ファイルのダーク固定-段階移行の途中) の作業リスト。
**ビューアがダーク固定をやめられるようにする**ために、何をどのトークンに置き換えるかを
1 件ずつ並べたもの。全部片付いたらこの文書は消してよい。

## 何が対象で、何が対象でないか

ビューアの色には **2 種類**ある。混ぜて数えると作業量を誤る。

- **描画データ** — KiCad のレイヤ色、MIDI のノート色、スペクトログラムの周波数色、DICOM の階調。
  **表示している中身そのもの**で、テーマに追従させてはいけない。
  「表面銅箔」の色をライトテーマで変えたら、それはもう KiCad の基板ではない。
  **541 箇所 / 22 ファイル**あり、[末尾](#触ってはいけないファイル)に別に並べた
- **クローム** — ツールバー、パネルの地、境界線、ラベル。**中身を囲む器**の側。
  アプリの他の画面と同じ色であるべきなのにビューアごとに決め打ちされている。**これが対象**

## 規模

| 帯 | 意味 | 箇所 | 値の種類 |
| --- | --- | --- | --- |
| **A** | ΔE < 5。**見分けがつかない** — そのまま置き換えてよい | **216** | 48 |
| **B** | ΔE 5〜12。近いが**わずかに変わる** — 1 度見て決める | **108** | 37 |
| **C** | ΔE ≥ 12。**対応するトークンが無い** — 設計判断が要る | **190** | 76 |
| 除外 | canvas 描画・影・解析不能 | 10 | 8 |
| | | **524** | 64 ファイル |

**A だけで 216 箇所 (41%)。ここは機械的に片付く。**

## この一覧の作り方 (再現と、信用してよい範囲)

色リテラルは**プロパティ名とセットで**拾っている — `background: '#111'` の `#111` は面の色、
`color: '#111'` なら文字色で、同じ値でも置換先が違う。そのうえで **CIE Lab の ΔE** で
ダークトークンとの知覚距離を測り、プロパティに対応するトークン族から最も近いものを候補にした。

判定を歪めていた点を 3 つ直してある。**同じ手口で別の一覧を作るときは同じ罠を踏む。**

1. **同じ値のトークンが複数ある**。`#ffffff` は `--text-on-accent` でも `--on-solid` でもある。
   距離だけで選ぶと `color: '#fff'` に対して `--text-on-accent`
   (アクセントチップの上のラベル用) を提案してしまう。
   ΔE 2.5 以内を「区別がつかない」とみなし、**役割の優先順**で決めている
2. **半透明を合成後の色だけで比べると同じに見える**。`rgba(0,0,0,0.6)` のスクリムは
   ページの上では `--bg-color` とほぼ同色だが、**置き換えると背後が見えなくなる**。
   面 (`background`) に限り、不透明↔半透明の置換を禁止し、α の差を距離に加算している
3. **ただし境界線と文字では α 差を罰しない**。このパレットの境界線は
   `rgba(255,255,255,0.1)` のように**元から半透明**で、手書きの不透明な `#333` が
   `--border-color` になるのは**意図した方向**だから

> **この表に載っていない色がある。** 拾えるのは `プロパティ: 値` の形の色だけで、
> テンプレートリテラルの中や配列の要素は入っていない。
> 生の正規表現で数えると 667 箇所なので、**約 140 箇所が表の外**にある。
> ファイルを開いたときは表に無い色も確認すること。

---

## A. そのまま置き換えてよい (216 箇所 / 48 種)

ΔE < 5 は、並べて比べても違いが分からない範囲。**ダークでの見た目は実質変わらない**まま、
ライトテーマに追従するようになる。

| 値 | 用途 | 置換先 | ΔE | 箇所 | 主なファイル |
| --- | --- | --- | --- | --- | --- |
| `#fff` | 文字 | `var(--text-primary)` | 2.2 | 67 | Video/VideoPlayer×10, Image/XpmPreview×6, Image/NetpbmPreview×5 ほか27 |
| `#333` | 境界 | `var(--border-strong)` | 3.1 | 23 | Specialized/VectorPlotPreview×6, Specialized/VolumePreview×3, Specialized/UITreePreview×2 ほか10 |
| `rgba(255,255,255,0.12)` | 境界 | `var(--border-color)` | 2.4 | 16 | Video/VideoPlayer×4, Specialized/EpubPreview×3, ArchiveViewer ほか8 |
| `rgba(255,255,255,0.08)` | 境界 | `var(--border-color)` | 2.5 | 12 | Common/TranscriptPanel×4, Code/EditorShortcutHelp, Code/HarPreview ほか6 |
| `#111` | 背景 | `var(--bg-color)` | 3.8 | 10 | Code/DatabasePreview×2, Specialized/VectorPlotPreview×2, Image/PsdPreview ほか5 |
| `#000` | 背景 | `var(--bg-color)` | 2.3 | 10 | Specialized/X3dPreview×2, Image/NetpbmPreview, Image/XpmPreview ほか6 |
| `#252533` | 背景 | `var(--code-bg)` | 3.7 | 7 | Code/HarPreview×2, Specialized/EbookPreview, Specialized/EmailPreview ほか3 |
| `rgba(0,0,0,0.2)` | 背景 | `var(--bar-sunken)` | 3.4 | 6 | Specialized/UrlPreview×2, ArchiveViewer, Code/HarPreview ほか2 |
| `rgba(255,255,255,0.04)` | 背景 | `var(--surface-color)` | 1.3 | 5 | Specialized/CalendarContactPreview×2, Common/MediaInfoPanel, Common/TranscriptPanel ほか1 |
| `rgba(255,255,255,0.08)` | 背景 | `var(--surface-hover)` | 3.3 | 4 | Code/ParquetPreview×2, Code/EditorShortcutHelp, Common/previewPanelStyles |
| `rgba(0,0,0,0.35)` | 背景 | `var(--bar-sunken)` | 3.0 | 4 | Common/previewPanelStyles×4 |
| `rgba(20,20,25,0.95)` | 背景 | `var(--sheet-bottom)` | 3.7 | 4 | Image/PsdPreview×3, Image/XcfPreview |
| `rgba(255,255,255,0.02)` | 背景 | `var(--surface-color)` | 1.2 | 3 | Code/DatabasePreview, Image/PsdPreview, Image/XcfPreview |
| `#eee` | 文字 | `var(--text-primary)` | 4.3 | 3 | Code/HarPreview, Specialized/OsuPreview, Specialized/TraceFlowPreview |
| `rgba(16,16,24,0.96)` | 背景 | `var(--sheet-bottom)` | 1.8 | 3 | Video/VideoPlayer×2, Common/PreviewSourceMenu |
| `#050505` | 背景 | `var(--bg-color)` | 1.7 | 2 | Code/DatabasePreview, Specialized/OsuPreview |
| `#111827` | 背景 | `var(--code-bg)` | 4.6 | 2 | Code/DiffPreview, Specialized/EpubPreview |
| `#f3f4f6` | 文字 | `var(--text-primary)` | 2.0 | 2 | Code/EditorLanguagePicker, Code/EditorShortcutHelp |
| `rgba(255,255,255,0.04)` | 境界 | `var(--border-hairline)` | 1.0 | 2 | Code/JsonlPreview, Code/ParquetPreview |
| `rgba(255,255,255,0.15)` | 境界 | `var(--focus-ring)` | 1.2 | 2 | Specialized/DxfPreview×2 |
| `#0b0b10` | 背景 | `var(--bg-color)` | 1.7 | 2 | Specialized/EpubPreview, Specialized/TorrentPreview |
| `#0a0a0a` | 背景 | `var(--bg-color)` | 2.0 | 1 | Code/DatabasePreview |
| `rgba(255,255,255,0.02)` | 境界 | `var(--border-hairline)` | 2.7 | 1 | Code/DatabasePreview |
| `#0a0a0a` | 境界 | `var(--border-hairline)` | 3.9 | 1 | Code/DatabasePreview |
| `rgba(74,222,128,0.14)` | 背景 | `var(--success-soft)` | 3.7 | 1 | Code/DiffPreview |
| `rgba(255,255,255,0.16)` | 境界 | `var(--focus-ring)` | 0.0 | 1 | Code/EditorShortcutHelp |
| `rgba(255,255,255,0.14)` | 境界 | `var(--border-color)` | 4.8 | 1 | Common/PreviewSourceMenu |
| `rgba(6,8,14,0.82)` | 背景 | `var(--overlay-scrim)` | 4.9 | 1 | Common/TranscriptPanel |
| `rgba(10,12,18,0.98)` | 背景 | `var(--sheet-bottom)` | 2.5 | 1 | Common/TranscriptPanel |
| `rgba(8,8,12,0.98)` | 背景 | `var(--sheet-bottom)` | 4.3 | 1 | Common/TranscriptPanel |
| `rgba(11,14,19,0.96)` | 背景 | `var(--sheet-bottom)` | 3.3 | 1 | Common/previewPanelStyles |
| `rgba(255,255,255,0.12)` | その他 | `var(--surface-active)` | 2.4 | 1 | Common/previewPanelStyles |
| `rgba(129,140,248,0.18)` | 背景 | `var(--accent-soft)` | 2.7 | 1 | Common/previewPanelStyles |
| `#2a2a2a` | その他 | `var(--segment-active)` | 3.0 | 1 | Image/EmbeddedImagePreview |
| `#222` | その他 | `var(--surface-active)` | 3.0 | 1 | Image/EmbeddedImagePreview |
| `#0a0a0f` | 背景 | `var(--bg-color)` | 1.4 | 1 | Specialized/GerberViewer |
| `rgba(0,0,0,0.6)` | その他 | `var(--bg-color)` | 1.4 | 1 | Specialized/GerberViewer |
| `#121212` | 背景 | `var(--bg-color)` | 4.1 | 1 | Specialized/OsuPreview |
| `#222` | 境界 | `var(--border-color)` | 3.0 | 1 | Specialized/OsuPreview |
| `#0d0d0d` | 背景 | `var(--bg-color)` | 2.6 | 1 | Specialized/OsuPreview |
| `#ffffff05` | 背景 | `var(--surface-color)` | 1.3 | 1 | Specialized/OsuPreview |
| `#0b0e13` | 背景 | `var(--bg-color)` | 2.6 | 1 | Specialized/ScratchPreview |
| `rgba(11,16,32,0.86)` | 背景 | `var(--panel-bg)` | 4.2 | 1 | Specialized/StepPreview |
| `#6366f1` | 背景 | `var(--accent-solid)` | 1.7 | 1 | Specialized/TorrentPreview |
| `#0f0f0f` | 背景 | `var(--bg-color)` | 3.1 | 1 | Specialized/TraceFlowPreview |
| `#3d3d3d` | 境界 | `var(--border-strong)` | 3.1 | 1 | Specialized/UnityStructureView |
| `rgba(11,14,19,0.85)` | 背景 | `var(--panel-bg)` | 4.6 | 1 | Specialized/XschemPreview |
| `rgba(0,0,0,0.36)` | 背景 | `var(--bar-sunken)` | 3.4 | 1 | Video/VideoPlayer |

---

## B. 1 度見て決める (108 箇所 / 37 種)

近いが、**同じではない**。役割として正しいかを 1 度見てから当てる。
`rgba(0,0,0,0.5)` → `--bar-sunken` のように、**α が違うもの**がここに来る。

| 値 | 用途 | 置換先 | ΔE | 箇所 | 主なファイル |
| --- | --- | --- | --- | --- | --- |
| `#ddd` | 文字 | `var(--text-primary)` | 10.1 | 19 | Specialized/EmailPreview×4, Specialized/MsgPreview×3, Specialized/CalendarContactPreview×2 ほか8 |
| `rgba(0,0,0,0.6)` | 背景 | `var(--overlay-scrim)` | 7.6 | 12 | Image/NetpbmPreview×2, Image/XpmPreview×2, Specialized/ComicViewer×2 ほか6 |
| `#1a1a1a` | 背景 | `var(--bg-color)` | 7.8 | 12 | Specialized/CadPreview×2, Specialized/OsuPreview×2, Image/NetpbmPreview ほか7 |
| `#444` | 境界 | `var(--border-strong)` | 5.8 | 8 | Code/JsonlPreview×2, Code/ParquetPreview×2, Code/PlistPreview ほか3 |
| `rgba(0,0,0,0.5)` | 背景 | `var(--bar-sunken)` | 9.3 | 7 | Specialized/DxfPreview×2, Specialized/XschemPreview×2, Common/previewPanelStyles ほか2 |
| `#1e1e1e` | 背景 | `var(--bg-color)` | 9.7 | 5 | Specialized/UnityStructureView×2, Image/EmbeddedImagePreview, Specialized/MusicXmlViewer ほか1 |
| `#e5e7eb` | 文字 | `var(--text-primary)` | 6.7 | 3 | Code/BinaryPreview, Code/EditorLanguagePicker, Code/EditorShortcutHelp |
| `rgba(0,0,0,0.4)` | 背景 | `var(--bar-sunken)` | 5.1 | 3 | Common/previewPanelStyles, Specialized/DxfPreview, Specialized/VoxPreview |
| `#222` | 背景 | `var(--bg-color)` | 11.7 | 3 | Image/NetpbmPreview, Image/PsdPreview, Image/XcfPreview |
| `rgba(15,23,42,0.9)` | 背景 | `var(--panel-strong)` | 7.7 | 2 | Code/CollaborativeMonacoEditor×2 |
| `#3b82f6` | 背景 | `var(--info-solid)` | 9.3 | 2 | Code/DatabasePreview, Specialized/CalendarContactPreview |
| `rgba(0,0,0,0.45)` | 背景 | `var(--bar-sunken)` | 7.2 | 2 | Code/EditorLanguagePicker, Common/previewPanelStyles |
| `#6b7280` | 文字 | `var(--text-muted)` | 6.0 | 2 | Code/EditorLanguagePicker, Code/EditorShortcutHelp |
| `#9ca3af` | 文字 | `var(--text-secondary)` | 5.6 | 2 | Code/EditorLanguagePicker, Code/EditorShortcutHelp |
| `#2d2d3a` | 背景 | `var(--code-bg)` | 7.5 | 2 | Code/JsonlPreview, Code/ParquetPreview |
| `rgba(0,0,0,0.55)` | 背景 | `var(--overlay-scrim)` | 9.5 | 2 | Common/PreviewSourceMenu, Video/VideoPlayer |
| `#e6edf3` | 文字 | `var(--text-primary)` | 5.5 | 2 | Specialized/XschemPreview×2 |
| `rgba(239,68,68,0.1)` | 背景 | `var(--danger-soft)` | 6.4 | 1 | Code/DatabasePreview |
| `rgba(5,5,5,0.6)` | 背景 | `var(--overlay-scrim)` | 7.4 | 1 | Code/DatabasePreview |
| `rgba(99,102,241,0.12)` | 背景 | `var(--accent-soft)` | 6.3 | 1 | Code/DiffPreview |
| `rgba(56,189,248,0.12)` | 背景 | `var(--info-soft)` | 5.3 | 1 | Code/DiffPreview |
| `rgba(255,255,255,0.6)` | 文字 | `var(--text-secondary)` | 12.0 | 1 | Code/DiffPreview |
| `rgba(30,30,46,0.7)` | 背景 | `var(--overlay-scrim)` | 9.7 | 1 | Code/ParquetPreview |
| `rgba(255,255,255,0.92)` | 文字 | `var(--text-primary)` | 5.2 | 1 | Common/PreviewSourceMenu |
| `rgba(0,0,0,0.62)` | 背景 | `var(--overlay-scrim)` | 6.8 | 1 | Common/TranscriptPanel |
| `rgba(255,255,255,0.28)` | 境界 | `var(--border-strong)` | 8.8 | 1 | Common/previewPanelStyles |
| `#a78bfa` | 文字 | `var(--accent-primary)` | 11.3 | 1 | Specialized/CertificatePreview |
| `#1a1a24` | 背景 | `var(--bg-elevated)` | 6.2 | 1 | Specialized/DxfPreview |
| `#0f172a` | 背景 | `var(--code-bg)` | 5.4 | 1 | Specialized/EpubPreview |
| `#facc15` | 文字 | `var(--warning)` | 9.6 | 1 | Specialized/OsuPreview |
| `#0b1020` | 背景 | `var(--bg-elevated)` | 7.2 | 1 | Specialized/StepPreview |
| `rgba(11,16,32,0.92)` | 背景 | `var(--panel-strong)` | 5.9 | 1 | Specialized/StepPreview |
| `rgba(0,0,0,0.52)` | 背景 | `var(--bar-sunken)` | 10.2 | 1 | Specialized/StepPreview |
| `rgba(255,255,255,0.62)` | 文字 | `var(--text-secondary)` | 11.8 | 1 | Specialized/StepPreview |
| `rgba(0,0,0,0.42)` | 背景 | `var(--bar-sunken)` | 5.9 | 1 | Specialized/StepPreview |
| `rgba(11,14,19,0.92)` | 背景 | `var(--sheet-bottom)` | 5.0 | 1 | Specialized/XschemPreview |
| `rgba(0,0,0,0.8)` | 背景 | `var(--overlay-scrim)` | 6.4 | 1 | Video/VideoPlayer |

---

## C. 対応するトークンが無い (190 箇所 / 76 種)

**ここが 33 の本体**で、機械的には片付かない。「最も近いもの」列は参考値であって提案ではない
(`background: #fff` に対する `--success-solid` のように、**帯の外では意味を成さない**)。

よくある型と、判断の筋:

- **ダークなビューアの中の明るい面** (`#fff`, `#fff5f5`, `#fffbeb` を背景に)。
  本文が白い前提のビューア (Asciidoc, Epub) の名残。
  **その面自体をテーマに乗せるのか、紙として固定するのか**をビューアごとに決める
- **パレットの段の間にあるグレー** (`#888`, `#ccc`, `#555`, `#444`)。
  `--text-secondary` (#94a3b8) と `--text-muted` (#64748b) のどちらでもない中間値。
  **どちらの役割だったのか**を決めれば片付く
- **シンタックスハイライトの色** (`#9cdcfe` など VS Code 由来)。
  これは描画データ寄り — **クロームではなく中身**として固定するのが妥当なことが多い
- **古いトークン値の写し** (`#ef4444`, `#fca5a5`)。`--danger-solid` は 2026-09-16 に
  `#d53d3d` へ動いた ([frontend-style-plan-2026-09-15.md](frontend-style-plan-2026-09-15.md) 段 8)。
  **当時の値をコピーしたもの**なので、現在のトークンに寄せてよい可能性が高い

| 値 | 用途 | 最も近いもの (参考) | ΔE | 箇所 | 主なファイル |
| --- | --- | --- | --- | --- | --- |
| `#fff` | 背景 | `var(--success-solid)` | 66.3 | 23 | Code/TextEditor×6, Code/IpynbPreview×3, Code/AsciidocPreview×2 ほか11 |
| `#ccc` | 文字 | `var(--text-primary)` | 16.2 | 16 | Code/ParquetPreview×3, Code/HarPreview×2, Specialized/ComicViewer×2 ほか9 |
| `#252526` | 背景 | `var(--bg-color)` | 13.1 | 15 | Specialized/VectorPlotPreview×3, Code/BinaryPreview, Code/ParquetPreview ほか10 |
| `#888` | 文字 | `var(--text-secondary)` | 16.0 | 11 | Specialized/UnityStructureView×3, Code/BinaryPreview, Code/GraphvizPreview ほか6 |
| `#9cdcfe` | 文字 | `var(--text-secondary)` | 23.7 | 8 | Code/PlistPreview×2, Code/TextEditor×2, Specialized/UnityStructureView×2 ほか2 |
| `#333` | 文字 | `var(--text-muted)` | 30.7 | 6 | Code/TextEditor×3, Code/AsciidocPreview, Code/DatabasePreview ほか1 |
| `#d1d5db` | 文字 | `var(--text-primary)` | 13.2 | 5 | Code/EditorShortcutHelp×2, Code/BinaryPreview, Code/DiffPreview ほか1 |
| `#fca5a5` | 文字 | `var(--danger)` | 26.0 | 5 | Code/DatabasePreview, Specialized/EdaSchematicPreview, Specialized/StepPreview ほか2 |
| `#555` | 文字 | `var(--text-muted)` | 19.0 | 4 | Specialized/OsuPreview×2, Code/DatabasePreview, Code/LatexPreview |
| `#333` | 背景 | `var(--code-bg)` | 14.9 | 4 | Image/EmbeddedImagePreview, Specialized/AiPdfPreview, Specialized/PdfPreview ほか1 |
| `rgba(255,255,255,0.4)` | 文字 | `var(--text-muted)` | 13.6 | 4 | Image/PsdPreview, Image/XbmPreview, Image/XcfPreview ほか1 |
| `#444` | 文字 | `var(--text-muted)` | 24.3 | 3 | Code/DatabasePreview×2, Code/LatexPreview |
| `#ddd` | 境界 | `var(--border-strong)` | 64.7 | 3 | Code/IpynbPreview×2, Code/TextEditor |
| `#ef4444` | 文字 | `var(--danger)` | 21.0 | 3 | Specialized/CertificatePreview×2, Specialized/OsuPreview |
| `rgba(255,255,255,0.7)` | 文字 | `var(--text-secondary)` | 13.8 | 3 | Specialized/EdaSchematicPreview×2, Specialized/XschemPreview |
| `#ffb74d` | 文字 | `var(--warning)` | 16.9 | 3 | Specialized/XschemPreview×2, Specialized/EdaSchematicPreview |
| `#fecaca` | 文字 | `var(--text-primary)` | 23.9 | 2 | Code/CollaborativeMonacoEditor, Code/DiffPreview |
| `#222` | 文字 | `var(--text-muted)` | 38.0 | 2 | Code/DatabasePreview, Code/IpynbPreview |
| `#93c5fd` | 文字 | `var(--info)` | 20.5 | 2 | Code/EditorShortcutHelp, Specialized/TraceFlowPreview |
| `#fff5f5` | 背景 | `var(--success-solid)` | 66.2 | 2 | Code/IpynbPreview, Code/TextEditor |
| `#569cd6` | 文字 | `var(--info)` | 15.8 | 2 | Code/PlistPreview, Code/TextEditor |
| `#f59e0b` | 文字 | `var(--warning)` | 16.8 | 2 | Code/SubtitlePreview, Specialized/CertificatePreview |
| `rgba(255,255,255,0.55)` | 文字 | `var(--text-secondary)` | 13.6 | 2 | Common/previewPanelStyles, Video/VideoPlayer |
| `rgba(255,255,255,0.5)` | 文字 | `var(--text-secondary)` | 16.5 | 2 | Image/PsdPreview, Specialized/UrlPreview |
| `#666` | 文字 | `var(--text-muted)` | 15.4 | 2 | Specialized/CadPreview, Specialized/VectorPlotPreview |
| `#aaa` | 文字 | `var(--text-secondary)` | 13.0 | 2 | Specialized/CalendarContactPreview, Specialized/UnityShaderGraphView |
| `#22c55e` | 文字 | `var(--success)` | 24.9 | 2 | Specialized/CertificatePreview, Specialized/OsuPreview |
| `#ec4899` | 文字 | `var(--danger)` | 38.6 | 2 | Specialized/OsuPreview×2 |
| `rgba(255,255,255,0.78)` | 文字 | `var(--text-primary)` | 17.5 | 2 | Specialized/StepPreview, Video/VideoPlayer |
| `#4fc1ff` | 文字 | `var(--info)` | 20.2 | 2 | Specialized/VolumePreview×2 |
| `rgba(251,191,36,0.6)` | 境界 | `var(--warning-border)` | 27.5 | 1 | Code/CollaborativeMonacoEditor |
| `#fde68a` | 文字 | `var(--warning)` | 34.3 | 1 | Code/CollaborativeMonacoEditor |
| `rgba(248,113,113,0.65)` | 境界 | `var(--danger-border)` | 25.6 | 1 | Code/CollaborativeMonacoEditor |
| `#3b82f6` | 文字 | `var(--accent-primary)` | 12.8 | 1 | Code/DatabasePreview |
| `rgba(59,130,246,0.2)` | 境界 | `var(--border-color)` | 16.8 | 1 | Code/DatabasePreview |
| `#c7d2fe` | 文字 | `var(--text-secondary)` | 21.7 | 1 | Code/DiffPreview |
| `#bae6fd` | 文字 | `var(--text-primary)` | 19.4 | 1 | Code/DiffPreview |
| `#bbf7d0` | 文字 | `var(--text-primary)` | 30.2 | 1 | Code/DiffPreview |
| `rgba(255,255,255,0.7)` | 背景 | `var(--overlay-scrim)` | 72.6 | 1 | Code/GraphvizPreview |
| `#ff4b2b` | 文字 | `var(--danger)` | 34.8 | 1 | Code/IpynbPreview |
| `#313131` | 文字 | `var(--text-muted)` | 31.5 | 1 | Code/IpynbPreview |
| `#f8f8f8` | 背景 | `var(--success-solid)` | 64.5 | 1 | Code/IpynbPreview |
| `#f0f0f0` | 背景 | `var(--success-solid)` | 62.4 | 1 | Code/IpynbPreview |
| `#c53030` | 文字 | `var(--danger)` | 23.4 | 1 | Code/IpynbPreview |
| `#fc8181` | 境界 | `var(--danger-border)` | 52.4 | 1 | Code/IpynbPreview |
| `#f3f3f3` | 背景 | `var(--success-solid)` | 63.2 | 1 | Code/LatexPreview |
| `#bbb` | 境界 | `var(--border-strong)` | 52.5 | 1 | Code/LatexPreview |
| `#fafafa` | 背景 | `var(--success-solid)` | 65.0 | 1 | Code/LatexPreview |
| `#b45309` | 文字 | `var(--danger)` | 37.0 | 1 | Code/TextEditor |
| `#fffbeb` | 背景 | `var(--success-solid)` | 63.2 | 1 | Code/TextEditor |
| `#fcd34d` | 境界 | `var(--warning-border)` | 65.5 | 1 | Code/TextEditor |
| `#ffc1c1` | 境界 | `var(--danger-border)` | 59.5 | 1 | Code/TextEditor |
| `#eee` | 境界 | `var(--border-strong)` | 70.7 | 1 | Code/TextEditor |
| `#f44` | 文字 | `var(--danger)` | 25.9 | 1 | Code/TextEditor |
| `rgba(255,255,255,0.35)` | 文字 | `var(--text-muted)` | 15.6 | 1 | Common/previewPanelStyles |
| `#bbb` | 文字 | `var(--text-secondary)` | 15.7 | 1 | Specialized/CalendarContactPreview |
| `#8b5cf6` | 背景 | `var(--accent-solid)` | 15.5 | 1 | Specialized/CalendarContactPreview |
| `#a78bfa` | 境界 | `var(--accent-border)` | 50.7 | 1 | Specialized/CertificatePreview |
| `#ef4444` | 境界 | `var(--danger-border)` | 61.4 | 1 | Specialized/CertificatePreview |
| `#f3f4f6` | 背景 | `var(--success-solid)` | 63.7 | 1 | Specialized/DocumentPreview |
| `rgba(255,255,255,0.8)` | 背景 | `var(--panel-bg)` | 79.0 | 1 | Specialized/DrawioPreview |
| `#1f2937` | 文字 | `var(--text-muted)` | 32.3 | 1 | Specialized/EpubPreview |
| `#2563eb` | 文字 | `var(--accent-primary)` | 25.2 | 1 | Specialized/EpubPreview |
| `#e5e7eb` | 背景 | `var(--success-solid)` | 60.7 | 1 | Specialized/EpubPreview |
| `rgba(15,23,42,0.48)` | 背景 | `var(--overlay-scrim)` | 14.4 | 1 | Specialized/EpubPreview |
| `#a855f7` | 文字 | `var(--accent-secondary)` | 26.8 | 1 | Specialized/OsuPreview |
| `#ec4899` | 境界 | `var(--danger-border)` | 59.7 | 1 | Specialized/OsuPreview |
| `rgba(255,255,255,0.72)` | 文字 | `var(--text-secondary)` | 14.9 | 1 | Specialized/StepPreview |
| `#a855f7` | 背景 | `var(--accent-solid)` | 25.1 | 1 | Specialized/TorrentPreview |
| `#666` | 背景 | `var(--code-bg)` | 33.3 | 1 | Specialized/TraceFlowPreview |
| `#666` | 境界 | `var(--border-strong)` | 19.8 | 1 | Specialized/TraceFlowPreview |
| `#ce9178` | 文字 | `var(--danger)` | 31.9 | 1 | Specialized/UITreePreview |
| `#ff4444` | 文字 | `var(--danger)` | 25.9 | 1 | Specialized/VectorPlotPreview |
| `#44ff44` | 文字 | `var(--success)` | 60.8 | 1 | Specialized/VectorPlotPreview |
| `#4444ff` | 文字 | `var(--accent-secondary)` | 48.3 | 1 | Specialized/VectorPlotPreview |
| `#ff5555` | 文字 | `var(--danger)` | 17.2 | 1 | Specialized/VolumePreview |

---

## 除外 (10 箇所)

canvas への直接描画 (`fillStyle` / `strokeStyle`)、影、解析できなかったもの。
canvas は中身を描いている可能性が高いので、開いて確認すること。

| 値 | 用途 | 最も近いもの (参考) | ΔE | 箇所 | 主なファイル |
| --- | --- | --- | --- | --- | --- |
| `rgba(99,102,241,0.3)` | その他 | — | — | 2 | Code/BinaryPreview, Specialized/UrlPreview |
| `rgba(129,140,248,0.5)` | その他 | — | — | 2 | Image/PsdPreview, Image/XcfPreview |
| `rgba(59,130,246,0.3)` | その他 | — | — | 1 | Code/DatabasePreview |
| `rgba(0,0,0,0.2)` | その他 | — | — | 1 | Code/DatabasePreview |
| `rgba(0,0,0,0.8)` | その他 | — | — | 1 | Common/TranscriptPanel |
| `#1a1a24` | その他 | — | — | 1 | Specialized/DxfPreview |
| `#0004` | 背景 | — | — | 1 | Specialized/TraceFlowPreview |
| `#0003` | 背景 | — | — | 1 | Specialized/TraceFlowPreview |

---

## ファイル別 — どのビューアから手を付けるか

33 は「1 ビューアずつトークン化 → `data-theme="dark"` の外に出せるか確認」の繰り返し。
**C の少ないファイルから始めると 1 本まるごと片付く** (`Video/VideoPlayer.tsx` が典型)。

| ファイル | A | B | C | 除外 | 計 |
| --- | --- | --- | --- | --- | --- |
| [`Code/TextEditor.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/TextEditor.tsx) | 0 | 1 | 23 |  | 24 |
| [`Video/VideoPlayer.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Video/VideoPlayer.tsx) | 18 | 3 | 2 |  | 23 |
| [`Code/DatabasePreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/DatabasePreview.tsx) | 8 | 3 | 9 | 2 | 22 |
| [`Specialized/VectorPlotPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/VectorPlotPreview.tsx) | 12 | 1 | 9 |  | 22 |
| [`Specialized/OsuPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/OsuPreview.tsx) | 8 | 3 | 9 |  | 20 |
| [`Common/previewPanelStyles.ts`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Common/previewPanelStyles.ts) | 10 | 4 | 2 |  | 16 |
| [`Specialized/EpubPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EpubPreview.tsx) | 9 | 1 | 6 |  | 16 |
| [`Specialized/UnityStructureView.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/UnityStructureView.tsx) | 4 | 3 | 7 |  | 14 |
| [`Code/IpynbPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/IpynbPreview.tsx) | 0 | 0 | 13 |  | 13 |
| [`Code/ParquetPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/ParquetPreview.tsx) | 4 | 5 | 4 |  | 13 |
| [`Specialized/VolumePreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/VolumePreview.tsx) | 5 | 1 | 7 |  | 13 |
| [`Code/EditorShortcutHelp.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/EditorShortcutHelp.tsx) | 5 | 4 | 3 |  | 12 |
| [`Common/TranscriptPanel.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Common/TranscriptPanel.tsx) | 10 | 1 |  | 1 | 12 |
| [`Image/PsdPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Image/PsdPreview.tsx) | 6 | 3 | 2 | 1 | 12 |
| [`Specialized/CalendarContactPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/CalendarContactPreview.tsx) | 6 | 3 | 3 |  | 12 |
| [`Specialized/CertificatePreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/CertificatePreview.tsx) | 3 | 3 | 6 |  | 12 |
| [`Specialized/StepPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/StepPreview.tsx) | 2 | 6 | 4 |  | 12 |
| [`Code/HarPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/HarPreview.tsx) | 7 | 1 | 3 |  | 11 |
| [`Specialized/ComicViewer.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ComicViewer.tsx) | 5 | 3 | 3 |  | 11 |
| [`Code/DiffPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/DiffPreview.tsx) | 2 | 3 | 5 |  | 10 |
| [`Image/NetpbmPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Image/NetpbmPreview.tsx) | 6 | 4 |  |  | 10 |
| [`Specialized/EmailPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EmailPreview.tsx) | 5 | 4 | 1 |  | 10 |
| [`Specialized/TraceFlowPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/TraceFlowPreview.tsx) | 3 | 1 | 4 | 2 | 10 |
| [`Specialized/XschemPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/XschemPreview.tsx) | 1 | 5 | 4 |  | 10 |
| [`Image/XcfPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Image/XcfPreview.tsx) | 4 | 3 | 1 | 1 | 9 |
| [`Image/XpmPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Image/XpmPreview.tsx) | 7 | 2 |  |  | 9 |
| [`Specialized/DxfPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/DxfPreview.tsx) | 4 | 4 |  | 1 | 9 |
| [`Specialized/UnityShaderGraphView.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/UnityShaderGraphView.tsx) | 3 | 2 | 4 |  | 9 |
| [`Code/BinaryPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/BinaryPreview.tsx) | 3 | 1 | 3 | 1 | 8 |
| [`Code/PlistPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/PlistPreview.tsx) | 1 | 1 | 6 |  | 8 |
| [`Code/LatexPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/LatexPreview.tsx) | 0 | 0 | 7 |  | 7 |
| [`Image/XbmPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Image/XbmPreview.tsx) | 5 | 1 | 1 |  | 7 |
| [`Specialized/MsgPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/MsgPreview.tsx) | 3 | 3 | 1 |  | 7 |
| [`Specialized/TorrentPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/TorrentPreview.tsx) | 5 | 0 | 2 |  | 7 |
| [`Specialized/UITreePreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/UITreePreview.tsx) | 2 | 1 | 4 |  | 7 |
| [`Code/CollaborativeMonacoEditor.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/CollaborativeMonacoEditor.tsx) | 0 | 2 | 4 |  | 6 |
| [`Code/EditorLanguagePicker.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/EditorLanguagePicker.tsx) | 2 | 4 |  |  | 6 |
| [`Code/JsonlPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/JsonlPreview.tsx) | 2 | 4 |  |  | 6 |
| [`Image/EmbeddedImagePreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Image/EmbeddedImagePreview.tsx) | 3 | 1 | 2 |  | 6 |
| [`Specialized/CadPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/CadPreview.tsx) | 1 | 2 | 3 |  | 6 |
| [`Specialized/PlaylistPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/PlaylistPreview.tsx) | 4 | 2 |  |  | 6 |
| [`Specialized/X3dPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/X3dPreview.tsx) | 3 | 2 | 1 |  | 6 |
| [`Common/PreviewSourceMenu.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Common/PreviewSourceMenu.tsx) | 3 | 2 |  |  | 5 |
| [`Specialized/EbookPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EbookPreview.tsx) | 3 | 1 | 1 |  | 5 |
| [`Common/MediaInfoPanel.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Common/MediaInfoPanel.tsx) | 3 | 1 |  |  | 4 |
| [`Specialized/EdaSchematicPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EdaSchematicPreview.tsx) | 0 | 0 | 4 |  | 4 |
| [`Specialized/UrlPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/UrlPreview.tsx) | 2 | 0 | 1 | 1 | 4 |
| [`ArchiveViewer.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/ArchiveViewer.tsx) | 3 | 0 |  |  | 3 |
| [`Code/AsciidocPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/AsciidocPreview.tsx) | 0 | 0 | 3 |  | 3 |
| [`Code/GraphvizPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/GraphvizPreview.tsx) | 0 | 0 | 3 |  | 3 |
| [`Code/SubtitlePreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/SubtitlePreview.tsx) | 1 | 1 | 1 |  | 3 |
| [`Specialized/MhtmlPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/MhtmlPreview.tsx) | 2 | 0 | 1 |  | 3 |
| [`Specialized/MusicXmlViewer.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/MusicXmlViewer.tsx) | 1 | 1 | 1 |  | 3 |
| [`Specialized/DocumentPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/DocumentPreview.tsx) | 0 | 0 | 2 |  | 2 |
| [`Specialized/DrawioPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/DrawioPreview.tsx) | 0 | 0 | 2 |  | 2 |
| [`Specialized/GerberViewer.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/GerberViewer.tsx) | 2 | 0 |  |  | 2 |
| [`Specialized/ScratchPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ScratchPreview.tsx) | 1 | 0 | 1 |  | 2 |
| [`Specialized/AiPdfPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/AiPdfPreview.tsx) | 0 | 0 | 1 |  | 1 |
| [`Specialized/FontPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/FontPreview.tsx) | 1 | 0 |  |  | 1 |
| [`Specialized/GzipPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/GzipPreview.tsx) | 1 | 0 |  |  | 1 |
| [`Specialized/PdfPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/PdfPreview.tsx) | 0 | 0 | 1 |  | 1 |
| [`Specialized/SwfPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/SwfPreview.tsx) | 1 | 0 |  |  | 1 |
| [`Specialized/VoxPreview.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/VoxPreview.tsx) | 0 | 1 |  |  | 1 |
| [`Video/MpegtsPlayer.tsx`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Video/MpegtsPlayer.tsx) | 1 | 0 |  |  | 1 |

---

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
