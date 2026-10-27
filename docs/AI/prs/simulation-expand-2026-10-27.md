# シミュレーションの拡大表示

動かしている間だけ出る「拡大」ボタンを足した。押すと画面いっぱいのダイアログ (useModalLayer、Escape と × で閉じる) に
同じ simulation-host の枠を出し、カード内の枠は外す。

- 枠を別の親へ移すと iframe は読み込み直しになるので、拡大と元に戻すのたびにシミュレーションは最初から始まる。
- 文言は chat.simulation.expand / collapse (ja・en)。
- 試験: SimulationCard.test.tsx に拡大と戻しを足した。
