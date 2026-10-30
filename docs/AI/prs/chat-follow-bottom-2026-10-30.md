# チャットが最下部を追いかけ続けるようにした (2026-10-30)

方針は [chat-stop-and-follow-2026-10-30.md](../plan/done/chat-stop-and-follow-2026-10-30.md) の CF1。
元の調査は [chat-ui-feedback-remaining-2026-10-29.md](../research/open/chat-ui-feedback-remaining-2026-10-29.md) の 2。

## 何が起きていたか

- 台本 `long-opens-and-follows-at-the-bottom` は、10-29 の HEAD で 22 回中 20 回落ちた。今回の手元 (CPU に負荷を掛けた状態) でも、前の版は 15 回中 14 回落ちた。
- 落ち方は `openedAtBottom: false` だった。会話を開いたあと、8 秒待っても最下部に着かない。
- `useStickToBottom` は、メッセージが変わったときだけ最下部へ送っていた。
  - 会話を開くと、一度は最下部へ送る。そのあとに画面の外の行 (`content-visibility`) が本当の高さで描かれて、`scrollHeight` が伸びる。
  - 伸びても、メッセージは変わらないので、誰も送り直さない。最下部から外れたまま残る。
  - 計測では、`scrollTop` 1971、`scrollHeight` 5846 のまま止まっていた (最下部は 5183)。
- 追従を外す条件も、読み手の操作と関係なかった。`scrollTop` が下がって、`scrollHeight` が縮んでいなければ外していた。行の高さの変化で `scrollTop` が動いただけでも、外れる形だった。

## 変えたこと

- `useStickToBottom.ts`:
  - **追従を外すのは、読み手の操作で上へ動いたときだけにした。**
    - 読み手の操作: ホイールを上へ回す・指を下へ動かす (タッチ、離したあと 1.5 秒は慣性の分)・上へ動くキー (`ArrowUp`・`PageUp`・`Home`・Shift+Space)・スクロールバーのつまみのドラッグ。
    - 判定は `followChange` の関数に切り出した。最下部の近くなら追従し直す。離れていて、読み手が上へ動かしたときだけ外す。それ以外は変えない。
  - **行の高さが変わったときも、追従中なら最下部へ送る。** `ResizeObserver` で、リストと行を見る。行が増えたら `MutationObserver` で足す。
- キーは、リストが焦点を受けられるように `tabIndex={-1}` を付け (`ChatThreadView.tsx`)、枠線は出さない (`ChatThreadView.module.css`)。キーの聞き取りは、規約どおり `window`・`document` ではなく、リストの `onKeyDown`。
- つまみのドラッグは、`OverlayScrollbar.tsx` が `READER_SCROLL_EVENT` (`common/readerScroll.ts`) を、動かすリストに送って知らせる。
- 台本 `reader-wheel-up-lets-go-of-the-bottom` を足した。ホイールを上へ回すと追従が外れ、最下部へ戻すと追従が戻ることを確かめる。

## どう確かめたか

- 台本 `long-opens-and-follows-at-the-bottom` を、前の版 (着手時の HEAD) と直した版で、12 本の CPU の空回しの下で交互に流した。2 組取った。

  | 組 | 版 | 通った | 落ちた (`openedAtBottom: false`) |
  | --- | --- | --- | --- |
  | 1 (15 回ずつ) | 前 | 1 | 14 |
  | 1 | 後 | 15 | 0 |
  | 2 (15 回ずつ、別のポート) | 前 | 0 | 13 |
  | 2 | 後 | 8 | 0 |

  組 2 の残り (前 2・後 7) は、負荷で会話の一覧が 40 秒以内に出ず、台本が始まる前に止まった回 (`session list not ready`)。判定には数えていない。
  `followed` が落ちた回は、どちらの版にも無い。
- もっと重い負荷 (30 本の空回し) で、直した版を 5 回流して全部通った。そのうち 2 回は、開いた直後は最下部から外れていて、行の高さの変化を見て最下部へ戻った。
- `vitest` の `stickToBottom.test.ts` に、`followChange` の取り決めを置いた。`src/components/AIChat`・`common` の 223 件が通る。tsc・eslint も通る。
- チャットの台本 (`e2e/checks/chat.mjs`) を、直した版で全部流した。21 件中 20 件が通った。`give-back` は前の版でも落ちる (前の版で 2 回・直した版で 2 回落ち、直した版で 1 回通った。行数が 2 か 4 でゆれる)。
- 既存の台本 2 件を、読み手の操作に合わせて直した。
  - `stick-to-bottom`: 読み手が上へ動いたことを `scrollTop = 0` と `scroll` イベントで真似ていた。実際のホイール (`Input.dispatchMouseEvent`) に変えた。
  - `older-page-above` は変えなくてよい。前のページを読み込むときに、追従を外す (`follow.release()`) ようにしたため。

## 残したこと

- 最初の組 (前の版と並べて流す前) で、直した版が 9 回全部落ちたことがある。そのとき、別のセッションが同じ既定のポート (28898・28899) で自分のビルドを配っていたため、前後が取り違えていた可能性が高い。ポートを分けて取り直したのが、上の 2 組。
- `e2e/serve.mjs` を `pkill` で止める人が居ると、ほかのセッションの配信も落ちる。台本が「session list not ready」で全部落ちたら、まず配信が生きているかを見る。
