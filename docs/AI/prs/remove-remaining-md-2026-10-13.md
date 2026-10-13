# remaining.md の廃止

`research/open/remaining.md` (番号つきの常設の残課題表、520 行) を廃止した。

## なぜ

- 未解決の項目は 4・8・28・10・33・38〜47 の 13 件だけだった。
- コードのコメント 159 箇所のうち、本文が残っている番号を指していたのは 16 箇所で、残りの約 143 箇所は、解決済みで本文が消えた番号を指していた。読んでも答えのある場所に着かない。
- 番号を振り直さない規約のためだけに、約 60KB の文書を残していた。

## 何をしたか

- 本文を、書き換えずに種類ごとの調査文書へ移した (`docs/AI/research/`)。
  - open: `security-leftovers`・`sqlite-writer-hold-leftovers` (VFS の回帰確認の手順を含む)・`rag-score-threshold`・`frontend-structure-leftovers`・`device-verification-pending` (すべて 2026-10-13)。
  - done: `frontend-design-decisions` (行わないと決めた判断と、退行を止める検査の一覧)・`settled-limits-and-non-issues` (仕様として確定した制限と、問題ではないと判断したもの)。
- 移さなかったもの: 番号の規約・索引・「対象と規模 (2026-09-15 実測)」の表・「着手順の提案」。どれも廃止した表そのものの説明か、古い実測か、移した項目 4 の本文と重なる内容で、git の履歴に残る。
- コードのコメント (apps・scripts・async-setup.sh・ci.yml) から `remaining.md N` の参照を外した。文は残してある。未解決・決着済みの項目 (4・8・28・33・41・W-1・設計の判断) を指していたものは、移した先のファイル名に直した。
- 過去の文書のリンクを移した先へ直した。リンクでない「remaining.md 12」などの言及は、過去の記録としてそのまま残し、`docs/AI/README.md` に、当時の本文を git の履歴から読む手順を書いた。
- CLAUDE.md から、`remaining.md` の例外と「番号を振り直さない」の規約を外し、コードからの参照の例を直した。

## 検査

check-doc-links (切れ 0)・check-settings-registry・bash -n・py_compile が通った。コードの変更はコメントだけ (差分の全行を確かめた) なので、cargo・tsc・eslint は流していない。
