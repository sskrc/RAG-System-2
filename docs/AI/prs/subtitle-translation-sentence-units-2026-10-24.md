# 字幕の翻訳を「文」単位にした (段 J0〜J5、2026-10-24)

調査は [subtitle-translation-weak-model-2026-10-24.md](../research/done/subtitle-translation-weak-model-2026-10-24.md)、方針は [subtitle-translation-sentence-units-2026-10-24.md](../plan/done/subtitle-translation-sentence-units-2026-10-24.md)。前の実装は [subtitle-translation-2026-10-24.md](subtitle-translation-2026-10-24.md) (JSON の配列を 20 cue ずつ)。

## 何を変えたか

- **文の塊** (`services/subtitle_translate.rs` の `units_of`): cue を、文末 (`. ? ! 。 ？ ！ …`、閉じ括弧・引用符は越える)・6 cue・400 文字・1.5 秒の無音で区切って連ねる。句読点の前と CJK 同士の間には空白を入れない。句読点だけの塊は「空」で、モデルに送らず原文のまま通す。
- **翻訳**: 6 塊を 1 回で、番号付きの行 (`N. 文`) で頼み、`N. 訳` を番号で読む。
  - 番号の無い行は前の行の続き。範囲外・重複の番号は捨てる。`[about 3.9 s]` の写しと全体を囲む引用符を剥がす。番号の無い答えは「答え無し」(拒否や断りを訳にしない)。
  - 答えが無かった塊だけを 1 塊ずつ頼み直す。それでも無ければ、その塊だけ `fallback` (原文)。他の塊は巻き込まない。
  - 直前 2 塊を「訳さない文脈」として付ける。思考は `ThinkingAsk::Least` のまま。写し (メモリ・30 分・2 万) の鍵は塊の原文の hash (吹き替えは `room` も)。
  - JSON の方式 (`parse_answer` の配列・件数の検査・全体の訊き直し) は消した。
- **吹き替え**: 同じ翻訳器。`rooms` は塊単位 (塊の始まりから次の塊の始まりまで)。各行に `[about S s]` を付け、指示で写さないよう言う。
- **API** (`api/subtitle_translate.rs`): 応答の要素は塊で、`index` (最初の cue の番号)・`last` (最後の cue の番号)・`start`・`end`・`text`・`fallback`・(吹き替えは `room`)。`total` は cue の数のまま。
  - `from` はその cue を含む塊から。`at` は「まだ終わっていない最初の塊」から。`count` は cue の数で、塊を丸ごと、数に届くまで。ストリームは 6 塊ごとに 1 行。
  - 呼び出しの最中に要求が中断されたら、`tx.closed()` で LLM の呼び出しを打ち切り、利用者の枠 (`running`) と GPU の枠を手放す。前は最大 120 秒握り、その間の次の要求が 429 になっていた。
- **画面** (`Viewers/Common/subtitleTranslation/`): `TranslatedCue` に `last`。`planRequest` は `index..last` を既知とし、`captionAt` は「次の塊」を `last + 1` で見る。失敗は 15 秒後 (`RETRY_AFTER_MS`) に同じ要求をやり直す (言語かファイルが変わると今まで通り作り直し)。吹き替え (`useDubbing`・`dubSession`) は `index`・`start`・`end`・`room` で動いていたので、型の `last` 以外は変えていない。
- 試験の模擬 (`e2e/scenarios/viewers-a.mjs`、`dubSession.test.ts`) に `last` を足した。

## 試験

- バックエンド: `services::subtitle_translate::tests` (文の塊・番号付きの答えの読み方・番号での 1 まとまり・答えの欠けた塊だけの頼み直しと原文・巻き戻しの写しと空の塊・吹き替えの room と指示・行の選択)、`api::subtitle_translate::tests` (6 塊ごとの流れ・`at`・文の途中の `from`・他人の 404・言語と数の 400・2 本目の 429・文字起こし無しの 404・吹き替えの言語と room・**呼び出しの最中に離れると枠が空く**)。16 件。
- フロント: `translationCues.test.ts` (`last` の読み方・既知の範囲・塊の字幕)・`TranslatedCaption.test.tsx` (失敗から 15 秒後の再試行を含む)。Viewers 配下 104 ファイル 1,054 件、tsc、eslint が通った。
- 実物 (dev、gemma4:e4b、思考なし、同じ動画 260 cue):

  | 言語 | 塊 | 取りこぼし | エラー | 時間 |
  | --- | --- | --- | --- | --- |
  | ja | 117 | 0 | 0 | 44 秒 |
  | zh | 117 | 0 | 0 | 32 秒 |
  | en | 117 | 0 | 0 | 23 秒 |

  同じ動画は、前の方式 (JSON 20 cue) で 260 cue のうち 240 が原文のままだった。ja 吹き替え (`purpose: "dub"`、4 塊): 1 秒あたり 6.0〜7.2 文字 (目安 7)・取りこぼし 0。無作為の 6 文を ja・zh・en で読み、意味は合っていた。
- 画面: e2e の場面 `vwa-video-subtitle-translate` (模擬の API) で、言語を選ぶと訳の字幕が出るのを画像で確かめた。

## 確かめていないこと

- 最初に画面に出た「字幕の翻訳に失敗しました」の原因。実物では再現しなかった。枠の握りっぱなし (429) と呼び出しの失敗は塞いだが、どれが実際の原因だったかは分からない。
- gemma4:e4b 以外のモデル。1 つの動画・英語の音声だけ。
- 吹き替えの画面を通した確認 (音を出して聞く)。翻訳の API だけ。
- 訳の質は人が読んだもので、数値の評価ではない。
