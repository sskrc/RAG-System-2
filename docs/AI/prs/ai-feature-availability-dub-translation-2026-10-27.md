# 字幕の翻訳と吹き替えは、要るエンジンが全部届くときだけ出す (2026-10-27)

方針 [ai-feature-availability-2026-10-27.md](../plan/done/ai-feature-availability-2026-10-27.md) の C3。事実は調査 [ai-feature-availability-2026-10-27.md](../research/done/ai-feature-availability-2026-10-27.md) の 4。先の変更は [ai-feature-availability-2026-10-27.md](ai-feature-availability-2026-10-27.md)。

## 決めたこと (ユーザーの指示)

- 字幕の翻訳は、LLM があっての機能。
- 吹き替えは、UVR (分離)・TTS (読み上げ)・LLM (翻訳) の全部が要る。
- 1 つでも欠けていれば、表示しない。「欠けている」は、行が無いことと、届かないこと (死活の巡回で落ちている) の両方。

## 変えたこと

- サーバー
  - `services::subtitle_translate::translation_available`: 翻訳の行 (`translation_rows`) のどれかが届くか。
  - `services::user_jobs::separation_offered`: 分離の行のどれかが届くか。
  - `services::user_jobs::dubbing_offered`: 分離・読み上げ・翻訳の全部が届くか。前は、分離と読み上げの行があるかだけを見ていた。
  - ジョブを始めるとき (`start_job`) も、分離と吹き替えは同じ判断で断る。
  - `Liveness::serves` は、AI サービスの行も LLM の行も受け取る (`row_choice::Row`)。
  - `/jobs/capabilities` に `dubbing` と `subtitle_translation` を足した。`separation` も `separation_offered` から作る。
- 画面
  - 動画のプレイヤーは、`subtitle_translation` が偽のとき、文字起こしのパネルの言語メニューを出さない。選んでいた言語も外す。
  - 吹き替えのボタン (`DubControl`) は、`dubbing` が偽か、読み上げに声が無いときは出さない。前は出したまま「使えません」と書いていた。進んでいる吹き替えだけは、止められるようにボタンを残す。
  - `/jobs/capabilities` は、ページで 1 回でなく、30 秒ごとに聞き直す (`useJobCapabilities`、読む部品どうしで 1 回の答えを分ける)。取れなかったときは前の答えを残す。
  - 使わなくなった訳語 `preview.dub.unavailable` を消した。
- `docs/ai-features.md` に、翻訳と吹き替えを出す条件を書いた。

## 確かめたこと

- `api::jobs::the_dub_is_offered_only_while_every_engine_it_takes_answers`
  - 翻訳の行だけ、分離が足りない、読み上げが足りない、翻訳が足りない、全部ある、の各場合を確かめた。
  - 3 つのエンジンのどれか 1 つが落ちれば、吹き替えは出ない。
  - 翻訳の行が落ちれば、翻訳も吹き替えも出ない。
- `DubControl.test.tsx`: 出せるときはボタンがあり、出せないときと声が無いときは無い。進んでいる吹き替えではボタンが残る。
- e2e の画面 `vwa-video-subtitle-translate`: 翻訳ありで英語の字幕に切り替わり、吹き替えのボタンが出ないことを見た。
  - 模擬の `/jobs/capabilities` に 2 つの値を足した (viewers-a・explorer)。
  - 吹き替えのボタンが消える分、前の版との画面の比較には差が出る。
- `cargo test -p fs --lib` は、変換用のサンドボックスを使う 2 件を除いて通る。この 2 件は、このホストの環境で前から落ちる。
- `vitest` の FileExplorer・services・locales はすべて通る。
