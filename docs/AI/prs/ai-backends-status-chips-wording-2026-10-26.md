# AI バックエンドの行の状態チップを短くした (2026-10-26)

元は [ai-backends-settings-2026-10-24.md](ai-backends-settings-2026-10-24.md) で足した行の見出しのチップ。
「つながる」「下ろしている」「測っていません」が分かりにくく、くどいと言われた。

## 何を変えたか

- 死活のチップ: つながる/つながらない/使わない設定 → オンライン/オフライン/無効 (未確認はそのまま)。
- モデルのチップ: 載っている/下ろしている → 読み込み済み/未読み込み。何の状態かはホバーで出す (`status.loadedHint`)。
- ベンチマークのチップは一言にし、長い理由はホバーへ回した (`benchmarkChip` が `detail` を返す)。
  - 速度不明 (理由「応答に速度が含まれていません」)・計測失敗 (理由はエラーの文)・計測待ち・未計測。
  - 切り替えが OFF の行はチップを出さない。カードの中の切り替えが同じことを言っているので、見出しで繰り返さない。訳語 `benchmark.off` は消した。
- 英語も同じ形に揃えた (Online/Offline/Disabled・Not loaded・No speed/Failed/Queued/Not measured)。

## 試験

- `benchmarkText.test.ts` を新しい形 (OFF は null・失敗の理由は `detail`) に直した。
- tsc・ESLint・vitest (`src/components/Config`・`src/locales`) が通った。実機の画面は見ていない。
