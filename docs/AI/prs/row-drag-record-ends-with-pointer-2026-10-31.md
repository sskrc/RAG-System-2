# 行のドラッグの記録を、dragend が届かなくても終える (47e)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/done/security-leftovers-fixes-2026-10-30.md) の 47e。前の段: [security-review-fixes-2026-10-12.md](security-review-fixes-2026-10-12.md) の SE-49。

## 欠陥

`internalRowDrag.ts` は、行の dragstart で inode の一覧を記録し、drop がその記録と一致するときだけ移動する。記録は dragend・次の dragstart・drop の直後・blur で消えるが、dragend はドラッグを始めた要素に届く。ドラッグ中に一覧が描き直されてその行が DOM から外れると、dragend は来ず、記録は次の操作まで残った。その間も記録と一致する drop しか通らないので、別のドラッグの番号は移せないが、記録は「ドラッグが続いている間だけ」という形になっていなかった。

## 直し

ドラッグの間、ブラウザは pointer の動きを送らない。そこで、window の capture で `pointerdown` と、ボタンが押されていない `pointermove` を、ドラッグの終わりとして記録を消す。ドラッグ中はボタンが押されたままなので、ボタンが押された動きでは消さない。drop の直後・dragend・blur・dragstart で消える従来の道は、そのまま。

## 確かめ方

- 新しい `utils/__tests__/rowDragRecord.test.ts` 4 件: ボタンを押した動きでは記録が残る、押さない動きと押下で消える、dragend でも従来どおり消える。つなぎを外すと 2 件が落ちる。
- `vitest run src/components/FileExplorer` が 1272 件通る (`rowDragPath.test.tsx`・`foreignRowDrag.test.tsx` を含む)。tsc・eslint は 0 件。

## 残ったこと

- 実ブラウザでの行のドラッグの確認はしていない (headless では本物のドラッグを起こせない)。ドラッグ中に pointer の動きが届くブラウザがあると、その drop は何も移さなくなる (安全側で、行は動かせないだけ)。次に実機で行を別のフォルダへドラッグして、移ることを確かめる。
