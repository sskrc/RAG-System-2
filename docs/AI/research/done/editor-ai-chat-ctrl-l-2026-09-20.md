# テキストエディタから AI チャットが Ctrl+L で開かない (2026-09-20)

調査だけ。方針は [plan/done/editor-ai-chat-ctrl-l-2026-09-29.md](../../plan/done/editor-ai-chat-ctrl-l-2026-09-29.md)、
修正は [prs/editor-ai-chat-ctrl-l-2026-09-29.md](../../prs/editor-ai-chat-ctrl-l-2026-09-29.md) に入った。

## 症状

プレビュー (FullPreviewOverlay) でテキストファイルを開き、Monaco エディタにカーソルがある状態で
Ctrl+L を押しても AI チャットのサイドパネルが出ない。エディタの外 (ヘッダーなど) にフォーカスを
移してから Ctrl+L を押すと開く。画像や PDF など Monaco を使わないプレビューでは元から効いている。

「機能が無くなった」のではなく、**エディタにフォーカスがあるときだけ届かなくなっている**。
導線は Ctrl+L の 1 本だけで、ボタンやメニューは最初から無い (初回コミットから同じ)。

## 再現 (dev 実機、ヘッドレス Chrome + CDP、2026-09-20)

`http://100.89.33.65:28080/?file=<uuid>&preview=1` で `index.html` を開き、`Input.dispatchKeyEvent`
で Ctrl+L を送って `.full-preview-overlay aside` の数を見た。

| フォーカス | Ctrl+L 後の aside | Monaco `.focused` |
| --- | --- | --- |
| Monaco の `.native-edit-context` | 0 (開かない) | true |
| body (エディタを blur) | 1 (開く) | – |

Monaco 0.55 は Chrome では textarea ではなく EditContext (`.native-edit-context`) を入力面に使う。
セレクタは `.monaco-editor .inputarea, .monaco-editor .native-edit-context` の両方を見る必要がある。

## いつから

2026-09-07 の `2c1e29f add shortcut key` (キーボードを `src/shortcuts/` の単一ディスパッチャに寄せた
リファクタ) から。

- **前**: `FullPreviewOverlay` が `window.addEventListener('keydown', handleKeyDown, true)` で
  **capture 段**に自前リスナーを張り、Ctrl+L を `preventDefault` + `stopPropagation` してトグルしていた。
  capture 段の window は Monaco 自身のリスナーより先に走るので、エディタ内でも取れていた。
- **後**: `shortcuts/registry.ts` の `preview.toggleAiChat` は `phase` 未指定 = **bubble 段**。
  `whenFocused: 'always'` と `stopPropagation: true` は付いているが、`phase: 'capture'` は付いていない
  (同じ preview スコープの `preview.close` と modal の `modal.close` には付いている)。

## なぜ bubble 段だと届かないか

1. Monaco の標準キーバインドで Ctrl+L は `expandLineSelection` (行選択) に割り当て済み
   (`vs/editor/contrib/lineSelection/browser/lineSelection.js`、`KeyMod.CtrlCmd | KeyCode.KeyL`、
   `kbExpr: textInputFocus`)。
2. `StandaloneKeybindingService` はエディタの DOM ノードに keydown リスナーを持ち、バインドが解決すると
   `keyEvent.preventDefault()` **と** `keyEvent.stopPropagation()` を呼ぶ
   (`vs/editor/standalone/browser/standaloneServices.js` の `_dispatch` 直後)。
3. したがってイベントは window の bubble リスナーまで伝播しない。仮に届いても
   `ShortcutProvider.tsx` の `dispatch` 冒頭で `if (event.defaultPrevented) return;` で捨てられる。

Monaco 側では `expandLineSelection` を外す配線は無い (`grep expandLineSelection` は src で 0 件)。
2026-09-07 の裁定 (editorShortcuts.ts / ショートカット一覧の文言「AIチャットの開閉（VS Codeの行選択では
ありません）」) は「Ctrl+L は AI チャット」だが、実際にはエディタ内では行選択の方が勝っている。

## 関係する場所

- `apps/frontend-web/src/shortcuts/registry.ts` … `preview.toggleAiChat` の定義 (phase 未指定)
- `apps/frontend-web/src/shortcuts/ShortcutProvider.tsx` … capture / bubble の 2 リスナーと `defaultPrevented` ガード
- `apps/frontend-web/src/shortcuts/dispatch.ts` … `definition.phase ?? 'bubble'`
- `apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx` … `'preview.toggleAiChat'` ハンドラと `<AIChat selectedFileUuid=… />` の aside
- `apps/frontend-web/src/components/FileExplorer/Viewers/Code/editorShortcuts.ts` … 一覧に Ctrl+L = AI チャットと表示している行
- `apps/frontend-web/src/locales/{ja,en}/translation.json` … `editorShortcuts.keys.aiChat`, `shortcuts.keys.previewToggleAiChat`

テストは無い (`toggleAiChat` / `Mod+L` を含む *.test.* は 0 件)。
