# 全体の精査の残り

済んだ分: [project-review](../../research/done/project-review-2026-12-26.md)・[project-review-fixes](../../prs/project-review-fixes-2026-12-26.md)。
どれも今の動きを壊すものではない。

| 進捗 | # | 内容 | 直すときに要るもの |
|---|---|---|---|
| [ ] | N1 | 会話の全文の索引で、メッセージを消すときに索引の表を全部読む。id から索引の行を引く対応表を足す | DB の形の変更 (今の DB は作り直しになる) |
| [ ] | N2 | `task_queue.parent_id` の索引。受け取りの判定は組み直したので、今の数では無くても足りる | DB の形の変更。N1 と一緒に |
| [ ] | N3 | ビューアの判定のためだけに解析器の本体を読む所 (地学・UML・点群・分子・ロボットほか) から、判定の関数を別のファイルに分ける | Issue #44 のあと |
| [ ] | N4 | `.gltf` が読む `.bin` とテクスチャ、MMD のモデルは、プレビューを閉じても読み込みが止まらない。three.js のローダーが読むため | ローダーに渡す読み込みを自前にする |
| [ ] | N5 | `e2e/checks.mjs` の 7 件 (`voice-unavailable`・`schedule-permissions`・`design-runs-as-it-opens`・`sse-change`・`search-back`・`chat-preview-back`・`a document over 200 KB is not written`) が落ちる。精査の前の版でも同じ。画面の言葉や作りが変わって台本が古いものと、画面の側の不具合 (`search-back` は、人物の画面から戻ると検索を 2 回し直す) を 1 件ずつ見分ける | |
| [ ] | N6 | 本番の形のビルドが Node のヒープを 5 GB 以上使う。インストーラの上限は 6,144 MB で、余裕が少ない | 何が使うかを測る |
| [ ] | N7 | バックエンドの試験が、一時フォルダ `ai-chat-engine-*` を消さずに残す | 試験の後に消す仕組み |

## 直さないと決めたもの

- 本人が見ている会話での記憶の保存に確認を出すこと: 設計の決定。予定の実行では、記憶の道具を出さない。
- 会話の一覧の索引: 1 人の会話の数では効かない。
- `DevArtifactPreview` と `DevForensicPreview` の同じ CSS: 部品 1 つに CSS 1 枚という規約 (`cssModules.test.ts`) に合わせて別々に置く。
- キャプションと文字起こしで一時ファイルを 2 回作ること: 間が何時間も空きうるので、使い回すほうが場所を取る。
