# チャット欄に出す生成は確認なしでターンの中で作り、添付と同じ形で出す (2026-10-28)

方針: [chat-generation-blocking-and-display-2026-10-28.md](../plan/done/chat-generation-blocking-and-display-2026-10-28.md)。
調査: [chat-generation-blocking-and-display-2026-10-28.md](../research/done/chat-generation-blocking-and-display-2026-10-28.md)。

## 何が起きていたか

- 音楽の生成 (`output=chat`) をカードの「実行」で承認すると、生成はターンの外 (`/ai/operations/execute`) で走った。会話は止まらず、停止ボタンも出ず、その間に送ったメッセージの LLM は生成と同時に走った。画像も yt-dlp も、カードの「実行」なら同じ。dev で「止まる」と見えた画像と yt-dlp は、全部フルアクセスで走っていた。
- `output=chat` のジョブは `save_to_storage: false` のまま転送の窓に登録され、窓が「一時ダウンロード」とみなしてブラウザにダウンロードさせた。
- 生成物は、直後はカードの中に名前だけのプレイヤー、開き直すと吹き出しの先頭の添付のカード、と場面ごとに違う形で出た。カードには「ffmpegジョブを開始中...」「変換ジョブ completed · 100%」「保存先: 一時ダウンロードのみ」と、生成に合わない文が付いた。

## 変えたもの

| 何 | どこ |
| --- | --- |
| `output=chat` の呼び出しはカードを作らず、ターンの中でジョブを始め (`beside_turn`)、終わるまで待ち、出力をターンの assistant メッセージの添付に置く。ターンが続くので会話は止まり、停止ボタンでジョブも取り消される | `ai_chat/generation.rs` の `generation_call`・`generate_into_chat` |
| 待ちの取り消しを `CancelUnlessOver` (待ちが捨てられたら、終わっていないジョブを取り消す) にした。ループはツールの呼び出しを停止と競わせ、停止が先なら呼び出しを捨てる (`agent_step.rs`) ので、待ち自身が停止を見る前に捨てられることがある | 同上 `wait_for_job` |
| 結果は `generated` (添付の id・名前・種類・大きさ) を載せ、`jobs` は載せない。転送の窓に渡らないので、ダウンロードは起きない。結果は記録の `tool_trace` に入るので、開き直しても同じ所に出る | `ai_chat/mod.rs` の `ToolPayload::Generated`、`generation.rs` の `GeneratedPayload` |
| カードの道 (`execute_generation_operation`) はフォルダに保存する生成だけにした。カードに会話とメッセージの id を入れて運ぶ仕組みと、`output=chat` の注意書きを消した | `generation.rs` |
| ツールの説明と手引き: `output=file` は確認待ち、`output=chat` は確認なしにその場で作る | `ai_chat/schema.rs`・`tool_spec.rs` |
| 画面: 生成物を、メッセージの添付と同じ部品 (`MessageAttachments`) でカードの中に出す。`generated` を結果から読む。生成物を出した結果には完了の帯を出さない。実行中の文をジョブの種類ごとにした (生成は「生成中...」、分離は「分離ジョブを開始中...」) | `AIChat/ToolTraceView.tsx`・`chatStreamEvents.ts`・`chatMessages.ts`・`chatTypes.ts`・`locales/*/translation.json` |
| 利用者向けの説明 | `docs/ai-features.md` |

## 判断

- **確認を外すのは `output=chat` だけ。** ユーザーの指示。フォルダに書く生成は、今までどおりカードを出し、カードの「実行」は yt-dlp と同じくターンの外で走る (会話は止めない)。
- **転送の窓に渡さない。** 窓は「保存した・ダウンロードする」ジョブのためのもの。会話に置いた生成物はカードが出す。

## 検証

- `cargo test -p fs --lib ai_chat` 309 件が通った。
  - 書き直した `music_kept_in_the_chat_is_saved_to_a_folder_when_asked`: カードが出ないこと、結果に `jobs` が無く `generated` があること、フォルダに何も書かないこと、添付がターンの会話に置かれること。
  - 新規 `stopping_the_turn_cancels_a_generation_into_the_chat`: ループと同じく呼び出しを停止と競わせ、停止が先に呼び出しを捨てても、ジョブが取り消されること。
- `cargo clippy -p fs --all-targets -- -D warnings` は `services/subtitle_translate.rs` の `await_holding_lock` 1 件で止まる。**この変更の前からあるもので、触っていない。**
- `tsc --noEmit`・eslint (変えたファイル) が通った。vitest の AIChat・theme・i18n は 338 件中 337 件が通った。落ちた 1 件は `styleConventions` の `Photos/PersonDetailView.tsx` (3c0b7aba) で、この変更の前から落ちている。
- 作業ツリーを本番ビルドし、e2e の模擬で撮った (使い捨ての台本、dark と light):
  - 生成中は停止ボタンと「生成中...」が出て、ffmpeg の文は出ない。
  - 終わると、カードの中に音符のアイコン・名前・7.8 MB・プレイヤーが出る (利用者の添付と同じ形)。ブラウザのダウンロードは 0 回。
  - 開き直しても同じ所に同じ形で出て、吹き出しの先頭には重ならない。画像も添付の画像カードの形で 1 枚だけ出る。
- e2e のチャットの台本は 1 件 (`long-opens-and-follows-at-the-bottom`) だけ落ち、流し直すと通った。HEAD のビルドでも同じく揺れて落ちる。
- 本物のエンジン (dev) では通していない。

## 残り

[chat-generation-blocking-and-display-remaining-2026-10-28.md](../research/open/chat-generation-blocking-and-display-remaining-2026-10-28.md):

- カードの「実行」の結果が記録に残らず、開き直すとカードが確認待ちに戻る (全部のカード)。
- yt-dlp が停止を見ていない。
