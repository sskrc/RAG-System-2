# 監査 段 15: フロントの共通の約束 (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 15。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## 共通部品

| 何を作ったか | どこ |
| --- | --- |
| `isImeComposing(e)`: IME の変換中のキーか (`isComposing`、または Safari が変換を確定する Enter に付ける keyCode 229)。DOM の KeyboardEvent と React の合成イベント (`nativeEvent` を見る) のどちらも受ける。Enter や Escape で動く処理は先にこれを聞く | `utils/ime.ts` |

## PA-293 (low): IME の変換を取り消す Esc で、プレビューやモーダルが閉じる

ショートカットのディスパッチャ (window の keydown 2 本) は、IME の変換中のキーを除いていなかった。macOS の Chrome・Safari と Firefox は、変換を取り消す Escape を `key: 'Escape'` + `isComposing: true` で送るので、プレビューの AI チャット欄や名前の入力欄で変換を取り消すと、`preview.close` や `modal.close` が先に動いて閉じた。

| 何を変えたか | どこ |
| --- | --- |
| dispatch の先頭で `isImeComposing(event)` なら何もしない (capture・bubble の両方) | `shortcuts/ShortcutProvider.tsx` |

### 確認

- vitest `utils/__tests__/ime.test.ts` 4 件 (isComposing・keyCode 229・React の合成イベントは nativeEvent を読む・ふつうのキーは false)。eslint・tsc (React の KeyboardEvent と DOM の KeyboardEvent の両方を渡せることを型で確かめた) は通る。
- 実画面 (dev の Vite を headless Chrome で開き、/api/* は CDP で全部手元で返す): window に `isComposing: true` の `?` と keyCode 229 の `?` を送ってもショートカット一覧は開かず、ふつうの `?` で開く。開いた一覧は `isComposing: true` の Escape では閉じず、ふつうの Escape で閉じる。
