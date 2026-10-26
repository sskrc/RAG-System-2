# AI バックエンドの行の一覧を表にし、並べ替えと LLM 以外のベンチマークを出した (2026-10-26)

続きの元は [ai-backends-status-chips-wording-2026-10-26.md](ai-backends-status-chips-wording-2026-10-26.md)。
行ごとに右端へ寄せたチップは、幅が揃わず列として読めなかった。

## 何を変えたか

### 表にした (フロント)

- 行の一覧を、見出し行の付いた 1 つの表にした。列は「サービス・グループ・接続・モデル・ベンチマーク」と操作。見出しと各行は同じ `grid-template-columns` (`BackendRowCard.module.css` の `.line`/`.lineLive`) なので、列が縦に揃う。
- 行は枠で 1 つずつ囲まず、表の中の罫線で区切る。開くと、欄はその行の下に出る。
- グループは列に出し、行の 2 行目 (サービス・ホスト) からは外した。
- 状態はピルをやめ、色の点と文字だけにした (`RowStatusCells`)。当てはまらない欄 (モデルを下ろさない行・ベンチマークを切った行) は「—」。
- 初回のセットアップ (状態の API が無い) では、表の列はサービスとグループだけ。
- 狭い画面 (768px 以下) は列が入らないので、名前と操作を 1 行目に、残りの欄を 2 つずつ、ラベル付きで折り返す。見出し行は並べ替えのボタンだけを残す。
- 広い画面の欄のラベルは見た目では隠し、読み上げには残す (見出し行の文字は読み上げから外した。同じ語を 2 度読ませないため)。

### 並べ替え (フロント)

- 「サービス・グループ・接続」の見出しを押すと、昇順 → 降順 → 表の順 に切り替わる (`rowOrder.ts` の `nextSort`)。
- 接続の昇順は「オンライン → 未確認 → 無効 → オフライン → 未保存」。同じ値の行は、どちらの向きでも表の順のまま。グループは数を数として比べる (gpu2 < gpu10)。
- 並べ替えは見え方だけ。保存される順 (欄の編集が添字で指す) は変えない。

### LLM 以外の行のベンチマーク (バックエンド)

- 状態の API (`GET /api/fs/config/ai-backends`) は、行とベンチマークの項目を結ぶ鍵を自前で持ち、LLM・Whisper・Yomitoku・Face しか知らなかった。CLIP (`photo_embedding`) と、読み上げ・音の分離・画像生成・音楽生成 (`<service>:<id>`、heavy.rs) の行は、測っていても「未計測」と出ていた。
- 鍵は `benchmarks::row_item_key` 1 つにした。サービスごとの項目の表 `SERVICE_ITEMS` (切った行の印を付ける所と共有) と、heavy.rs の `item_key`・`measures` を使う。API の側の写し (`benchmark_key`) は消した。

## 試験

- `rowOrder.test.ts` (表の順・グループ・接続・名前・押す順)。
- `api::ai_backends` に、CLIP・読み上げ・画像生成・Yomitoku・Face の行が自分の項目を見つける試験を足した。`ai_backends`・`benchmarks` の試験が dev のコンテナで通った。
- tsc・ESLint・vitest (`src/components`・`src/locales`・`src/theme`・`src/lib`、1828 件) が通った。
- e2e の模擬を、LLM 以外の行も項目を持つ形にし、場面 `settings-ai-backends-rows`・`-rows-mobile`・`-sorted` を足した。両テーマで撮って見た。実機の画面は見ていない。
