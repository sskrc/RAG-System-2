# 設定の表のベンチマークで、OCR・顔・Whisper が「未計測」と出ていた (2026-10-28)

## 起きていたこと

- AI バックエンドの表のベンチマークの欄 (`benchmarkText.ts` `benchmarkChip`) は、数値 (`metric_value`) の無い結果を「未計測」と出す。
- OCR・顔・Whisper のベンチマークは、所要時間 (`duration_ms`) だけを返していた (`result_from_duration`)。
- そのため、測れているのに「未計測」に見えていた。行と結果の突き合わせ (`row_item_key`) は合っていた。dev ではどの行も `operational` で、所要時間もあった (Whisper 2004 ms・OCR 340 ms・顔 147 ms)。
- 外のエンジンの生成 (画像・音楽) のベンチマークも、所要時間だけを返す (`heavy.rs`)。

## 変えたこと

- サーバー (`benchmarks/mod.rs`)
  - OCR と顔は、1 枚の画像を読んだ時間から「1 秒あたりの画像の数」(`images/s`、`images_per_second`) を返す。
  - Whisper は、読み上げ・分離と同じく「実時間の何倍か」(`x real time`) を返す。音の長さは、ベンチマークの音から切り出した FLAC を `probe_media` で測る。
- 画面 (`benchmarkText.ts`): 数値の無い結果でも、所要時間があれば秒で出す (生成など)。
- ダッシュボード (`BenchmarkCard`) は、所要時間で点数を付け、数値は並べて出すだけなので、変えていない。

## 確かめたこと

- 単体テスト: `benchmarks::an_image_reader_is_measured_in_images_a_second`、`benchmarkText.test.ts` の「所要時間だけの結果は秒で出す」。
- dev に入れて測り直した (2026-10-28)。表の値は次のとおり。
  - ollama 110.7 tokens/sec
  - Whisper 13.6 x real time
  - OCR 1.8 images/s
  - 顔 5.6 images/s
  - CLIP 615.4 queries/s
  - 読み上げ 4.1 x real time
  - 分離 3.0 x real time
  - Claude の 2 行は、課金される行の既定で測らない (`off`)。応答の無い Tesla V100 の 2 行は「計測失敗」。
