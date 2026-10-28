# 保存した後は「変更をすべて保存」を出さない (2026-10-28)

## 変えたこと

- 設定の画面の下の帯は、未保存の変更・失敗・保存の結果のどれかがあるときに出る。その帯にいつも保存のボタンがあったので、
  保存した後も、保存するものが無いのにボタンが残っていた。ボタンは未保存の変更があるときだけ出すようにした
  (`UnifiedConfigForm` の `dirty`)。保存の結果 (「設定を更新しました」) は、次に何かを変えるまで帯に 1 つで残る。
- セットアップの画面は `dirty` を渡さない (既定 true) ので、ボタンはそのまま出る。
- e2e の `settings-saved` と `settings-saved-mobile` は、変更をせずに保存を押す台本だったので撮れなくなっていた
  (settings-screen-wording-2026-10-28.md)。スイッチを 1 つ変えてから保存し、保存の後にボタンが消えたことを確かめる台本にした。

## 確かめたこと

- `tsc -p tsconfig.app.json --noEmit` と `vitest run src/components/Config` (36 件) が通った。
- e2e の `settings-saved`・`settings-saved-mobile` を撮って、保存の後に帯が結果だけになることを見た。
