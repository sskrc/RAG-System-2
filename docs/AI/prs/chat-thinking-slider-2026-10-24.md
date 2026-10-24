# 思考の段をスライダーにした (2026-10-24)

前の段: [chat-thinking-effort-menu-2026-10-24.md](chat-thinking-effort-menu-2026-10-24.md)・[thinking-levels-all-2026-10-24.md](thinking-levels-all-2026-10-24.md)。

ユーザーの指示 (10-24): 段の名前 (「中」)、モデルの名前と「>」、右上のリセット、点の付いたスライダーが並ぶカードの画像を示して、「ThinkingEffort はスライダーにして」。

## 何を変えたか

| 層 | 変更 | 場所 |
| --- | --- | --- |
| メニュー | 選べる段のある行では、チップを押すと思考のカードを開くようにした。カードには今の段、モデルの名前 (押すとカードがモデルの一覧に変わる)、リセット、スライダーを置く。一覧の先頭には思考のカードへ戻る行を置く。Escape は一覧ではカードへ戻り、カードでは閉じる。選べる段の無い行では、今までどおり一覧を開く。横に開く段のメニューと、その置き場を測る仕組みは消した | `ChatModelMenu.tsx`・`ChatModelMenu.module.css`・`index.css` |
| スライダー | ネイティブの range (矢印・Home・End・読み上げは `aria-valuetext` で段の名前) の下に、段ごとの点と、つまみまで塗った線を敷いた。段が選ばれていないとき (行の既定が段に無い) は、つまみを真ん中に薄く置き、上に「未選択」と出す | `ThinkingEffortSlider.tsx`・`ThinkingEffortSlider.module.css` |
| 状態 | `ThinkingChoice` に `picked` (行の既定から動かしたか) と `reset` (思考を ON に戻し、深さの選択を消す) を足した | `chatTypes.ts`・`useChatAgentSettings.ts` |
| 文言 | `chat.thinking.reset` (リセット)・`chat.thinking.unset` (未選択) | `locales` |

## 試験

- `chatModelMenu.test.tsx`: カードが開いてスライダーの範囲・値・読み上げ名が段と合う、動かすと `select`、リセットで `reset`、モデルの名前で一覧に変わる。段が選ばれていないときは真ん中で「未選択」、リセットは押せない。選べる段の無い行は一覧を開く。
- `useChatAgentSettings.test.tsx`: リセットで行の既定に戻り、保存した深さが消える。
- e2e `thinking-depth-is-sent`: スライダーを最大へ動かすと、読み上げ名・チップ・保存値・要求の `thinking_level: max` が合う。`model-menu-escape-in-preview` も通る。幅 1440px と 390px で画面を見た。
- フロントの vitest 全件 (2069 件)・tsc・eslint。
