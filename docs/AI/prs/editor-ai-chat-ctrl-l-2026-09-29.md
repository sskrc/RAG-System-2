# テキストエディタ内の Ctrl+L で AI チャットを開く (2026-09-29)

- 調査: [editor-ai-chat-ctrl-l-2026-09-20.md](../research/done/editor-ai-chat-ctrl-l-2026-09-20.md)
- 方針: [editor-ai-chat-ctrl-l-2026-09-29.md](../plan/done/editor-ai-chat-ctrl-l-2026-09-29.md)

プレビューの Monaco にカーソルがあると、Ctrl+L で AI チャットが開かなかった。
`preview.toggleAiChat` が bubble 段で、Monaco の行選択 (`expandLineSelection`) が先に
`preventDefault` + `stopPropagation` していた。
定義を capture 段に移した。window の capture は Monaco のリスナーより先に走る。
2026-09-07 のリファクタ前の挙動に戻った。

## 変えたところ

| ファイル | 内容 |
| --- | --- |
| `shortcuts/registry.ts` | `preview.toggleAiChat` に `phase: 'capture'`。理由をコメントに残した |
| `shortcuts/registry.ts` | `phase` の説明に Ctrl+L を足した (capture は Escape だけではなくなった) |
| `shortcuts/registry.ts` | `preview.save` に「bubble のまま」の理由をコメントで残した |
| `shortcuts/__tests__/dispatch.test.ts` | `keys a focused editor also binds` の 3 件 |

コンポーネントとディスパッチャ本体は触っていない。

## テスト

vitest は node 環境で DOM が無い。
テスト内の `pressInsideWidget` が、ブラウザの配る順を再現する。

1. provider の window capture
2. フォーカス中のウィジェット (Monaco 役。自分のキーなら `preventDefault` と `stopPropagation`)
3. provider の window bubble

`ShortcutProvider` の `defaultPrevented` ガードも同じ形で入れてある。

| テスト | 見ていること |
| --- | --- |
| toggles the AI chat ahead of the editor's line selection | エディタ内の Ctrl+L でチャットが 1 回開き、エディタには届かない |
| toggles the AI chat exactly once when nothing else wants Ctrl+L | エディタ外で 1 回だけ (capture と bubble で 2 回走らない) |
| saves from inside the editor, but leaves a pending chord to the editor | Ctrl+S は保存。エディタが和音の 2 打目として取ったときは保存しない |

- 修正前: 1 件目が落ちた (`expected "vi.fn()" to be called once, but got 0 times`)
- 修正後: `src/shortcuts` 2 ファイル 28 件、全体 60 ファイル 890 件が通った
- 3 件目は `preview.save` を capture にすると落ちる。和音の 2 打目を保存が奪うため

## 検証

- `tsc -p tsconfig.app.json --noEmit`: エラー 0
- `eslint src/shortcuts/registry.ts src/shortcuts/__tests__/dispatch.test.ts`: エラー 0・警告 0

### dev 実機 (2026-09-29)

ヘッドレス Chrome + CDP。`?file=<message.txt の uuid>&preview=1` を開いた。
GET 以外は CDP Fetch で失敗させた (実際に出た GET 以外の要求は 0 件)。
キーは `Input.dispatchKeyEvent`。選択は `monaco.editor.getEditors()[0].getSelection()` で読んだ。
カーソルは 1 行 1 列に置いてから始めた。

| 操作 | 修正前 | 修正後 |
| --- | --- | --- |
| エディタ内で Ctrl+L | パネル 0・選択 `1,1,2,1` (1 行目を行選択) | パネル 1・選択 `1,1,1,1` のまま・フォーカスはチャット入力欄 |
| エディタに戻して Ctrl+L | パネル 0・選択 `1,1,3,1` | パネル 0 (閉じた)・選択そのまま |
| エディタ外 (body) で Ctrl+L | – | パネル 1 |
| もう一度 | – | パネル 0 |

修正後、他のキーは本来の持ち主のまま動いた。

| 操作 | 結果 |
| --- | --- |
| Ctrl+D | 選択 `1,1,1,12` (次の一致を選択)。修正前と同じ |
| Ctrl+Shift+L | Monaco が処理 (検索ウィジェットの DOM ができる)。修正前と同じ |
| Ctrl+F | 検索ウィジェットが開き、フォーカスが検索欄に移る |
| Ctrl+S (未変更のファイル) | window の bubble に `defaultPrevented` で届いた = `preview.save` が取った。保存要求は出ない |
| Ctrl+K Ctrl+S | エディタのショートカット一覧が開く。保存は走らない |
| Escape (一覧の上) | 一覧だけ閉じる。プレビューは残る |
| Escape (エディタ内) | プレビューが閉じる |

- ファイルの `mtime` は前後とも `1790228642626`。モデルの版 (`getAlternativeVersionId`) は 1 のまま
- 修正前の列は、同じドライバで `phase: 'capture'` の 1 行だけ外して取った。取ったあと戻した

### 数え方の注意

`.full-preview-overlay aside` はチャットを開くと **2** になる。
外側のパネルと、AIChat 内の `aside.chat-sessions` (会話一覧) の 2 つ。
09-20 の調査のときは 1 だった。上の表の「パネル」は外側だけを数えた値。

## 直していないこと

Monaco の和音 **Ctrl+K Ctrl+L** (`editor.toggleFold`) の 2 打目も AI チャットが取る。

- Monaco は Ctrl+K で和音待ちに入ったまま、5 秒かページのフォーカスが外れるまで待つ
- チャットが入力欄にフォーカスを移すので、続けて打った文字はエディタに入らない
- エディタのショートカット一覧に Ctrl+K Ctrl+L は載っていない
- 09-07 より前の capture リスナーも同じだった

Ctrl+L を AI チャットにする 09-07 の裁定の範囲に入るものとして扱った。
折りたたみは Ctrl+Shift+[ / ] で使える。
