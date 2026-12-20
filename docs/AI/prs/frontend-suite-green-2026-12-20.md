# 画面の試験と型の検査の残りの失敗を直す (2026-12-20)

利用者の指示 (2026-12-20): [chat-places-say-folder-2026-12-20.md](chat-places-say-folder-2026-12-20.md) のときに残っていた、
画面の試験の失敗 3 件と `tsc` の誤り 2 件も直す。

## 変えたこと

- **閉じるボタンと検索ボタンの hover** (`FileExplorer.module.css`・`PhotoFilterBar.module.css`): CSS Modules に `:hover` を
  書いていた (`cssModules.test.ts`「hover は共有の語彙に任せる」)。モジュールのクラスは名前が変わるので、`index.css` の
  ボタンの色付けの除外に載らず、色が二重に付く。2 つとも中身は共有の `.ui-icon-button` と同じ (透明 → `--surface-hover`・
  文字は primary へ) だったので、ボタンに `ui-icon-button` を付け、モジュールには大きさと位置だけを残した。
  モジュールは層の外で `global` の層に勝つので、`color`・`background` をモジュールに残すと共有の `:hover` が効かなくなる。
  そのため、それも消した。`.ui-icon-button` と同じ宣言 (`display` ほか) も消した (`styleConventions.test.ts`)。
- **`.restoreNotice > span`** (`FileExplorer.module.css`・`FileExplorer.tsx`): モジュールの規則はモジュールのクラスで
  終わる決まり。`span` に `.restoreNoticeText` を付けた。
- **`useChatComposer.ts` の型**: `recording` を真偽値にしてから `uploaded.kind` を使っていたので、TS が `'file'` を
  除けなかった。録音の種類 (`'audio' | 'video' | null`) を先に取り出して、それを渡す。
- **`photoLiveSync.test.tsx` の型**: `let faces = [{ person_name: null }]` は `null` 型に決まり、あとで名前を入れられない。
  型を書いた。
- **`breakpoints.test.ts` の時間切れ**: 全部のソースを TypeScript のパーサで読む項目が、単独で約 3 秒かかる。
  全体を一度に流すと既定の 5 秒を超えていた。ソース全体を読むほかの試験 (`typePackages.test.ts`) と同じく、
  `30_000` を付けた。

## 試験

- `vitest run src` (全体): 476 ファイル・4,068 件が通った。途中の 1 回は `cssLayers.test.ts` が、別の 1 回は
  `kicadPcbLayers.test.ts` の時間の項目が、それぞれ 1 回だけ落ちた。単独ではどちらも余裕をもって通る
  (179 ms / 上限 500 ms)。全体を流すと負荷が 12 コアで 16 を超えるため、と見ている。
- `tsc -p tsconfig.app.json`: 誤りは 0 件。
- 変えたファイルの eslint は通った。
