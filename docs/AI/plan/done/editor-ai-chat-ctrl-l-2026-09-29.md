# テキストエディタ内の Ctrl+L で AI チャットを開く (2026-09-29)

調査: [editor-ai-chat-ctrl-l-2026-09-20.md](../../research/done/editor-ai-chat-ctrl-l-2026-09-20.md)

## 方針

`preview.toggleAiChat` を **capture 段**に移す。
window の capture リスナーは Monaco のリスナー (エディタの DOM ノード) より先に走る。
そこで `preventDefault` + `stopPropagation` すれば、Monaco には Ctrl+L が届かない。
行選択 (`expandLineSelection`) も走らない。

2026-09-07 の裁定は「Ctrl+L はエディタ内でも AI チャット」。
リファクタ前の `FullPreviewOverlay` も window の capture で取っていた。挙動をそこに戻す。

Monaco 側でキーバインドを外す案は取らない。
`addKeybindingRule` は全エディタに効くグローバル設定で、キーの裁定がディスパッチャの外に出る。

## 段

| # | 内容 | 状態 |
| --- | --- | --- |
| 1 | 修正前に落ちるテストを書く (capture 定義が、伝播を止めるエディタより先に勝つ) | ✅ |
| 2 | `registry.ts` の `preview.toggleAiChat` に `phase: 'capture'` を付ける | ✅ |
| 3 | preview スコープの他の `whenFocused: 'always'` を点検する | ✅ |
| 4 | tsc / eslint / vitest | ✅ |
| 5 | dev 実機 (CDP) で確認する | ✅ |

## 段 1 — テスト

`shortcuts/__tests__/dispatch.test.ts` に足す。vitest は node 環境で DOM が無い。
ブラウザが keydown を配る順 (window capture → フォーカス中のウィジェット → window bubble) を
テスト内で再現する。ウィジェット役は Monaco の keybinding service と同じく、
自分のキーなら `preventDefault` と `stopPropagation` の両方を呼ぶ。
`ShortcutProvider` の `defaultPrevented` ガードも同じ形で再現する。

## 段 2 — 修正

定義に `phase: 'capture'` を 1 行足す。理由はコメントに残す。
`phase` の説明 (capture は Escape 用) も Ctrl+L を含むように直す。

## 段 3 — preview スコープの他の `always`

| id | キー | phase | 判断 |
| --- | --- | --- | --- |
| `preview.close` | Escape | capture | 済み |
| `preview.save` | Mod+S | bubble | bubble のまま |

`preview.save` を bubble のままにする理由:

- Monaco 0.55 に Ctrl+S の既定バインドは無い。エディタ内でも window の bubble まで届く
- `editorShortcuts.ts` の和音 Ctrl+K Ctrl+S (ショートカット一覧) は 2 打目が Ctrl+S
- capture にすると、この和音の 2 打目を保存が奪う

テストに「エディタが Ctrl+S を取ったときは保存しない / 取らないときは保存する」を足して固定する。

`explorer.focusSearch` (Mod+F, always, bubble) は explorer スコープ。
プレビュー中は exclusive な preview スコープの下なので対象外。

## 段 4・5 — 検証

- tsc (`tsconfig.app.json`)・触ったファイルの eslint・vitest
- dev (`http://100.89.33.65:28080`) をヘッドレス Chrome + CDP で開く。GET 以外は CDP Fetch で失敗させる
- エディタ内の Ctrl+L でチャットが開閉すること。行選択が動かないこと
- エディタ外の Ctrl+L も今まで通り開閉すること
- Ctrl+D / Ctrl+Shift+L / Ctrl+F / Ctrl+S / Ctrl+K Ctrl+S / Escape が本来の持ち主のまま動くこと

結果の数字は [editor-ai-chat-ctrl-l-2026-09-29.md](../../prs/editor-ai-chat-ctrl-l-2026-09-29.md) (prs)。

## 直さないこと

Monaco の和音 **Ctrl+K Ctrl+L** (`editor.toggleFold`) の 2 打目も AI チャットが取る。

- 1 打目の Ctrl+K で Monaco は和音待ちに入り、2 打目を受け取れない
- 和音待ちは 5 秒か、ページのフォーカスが外れると解ける
- チャットは `autoFocus` で入力欄にフォーカスを移すので、続けて打った文字はエディタに入らない
- エディタのショートカット一覧 (`editorShortcuts.ts`) に Ctrl+K Ctrl+L は載っていない
- 09-07 より前の capture リスナーも同じだった

Ctrl+L を AI チャットにする裁定の範囲に入るものとして扱う。
折りたたみは Ctrl+Shift+[ / ] が残っている。
