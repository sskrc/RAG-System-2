# 予定をモデルの道具で直せるようにし、実行のモデルを選べるようにし、iPhone の時刻欄のはみ出しを直した (2026-11-29)

方針: `schedule-edit-model-phone-2026-11-29.md` (plan)。コミット `4e692bc1`。

## 変えたこと

### モデルの道具 `schedule_update`

- 引数は `id` と、変えたい項目だけ。今の予定に重ねて (`merged_input`)、作るときと同じ検査とモデルの検査をする。
- カードには、変わる項目だけを「前 → 後」で書く (`change_lines`)。変わる項目が無ければ断る。
- 書き込みを許す場所が広がる変更 (新しい場所が今の場所のどれの下にも無い) は `owner_only`。キーは `schedule:schedule_update:writes`。狭めるだけなら普通のカード。
- 定期実行のターンには、作る・消すと同じく渡さない。
- `schedule_list` は、モデルと権限も書く。

### 実行のモデル

- `ChatScheduleInput.model_id` は、省くと「変えない」(新しい予定は既定)、空の文字は「チャットの既定」にした (`Checked.model_id: Option<Option<String>>`)。
- 前は、画面で予定を直す (有効・無効のチェックを含む) と、モデルが既定に戻っていた。画面が `model_id` を送らず、送られないものを既定として書いていたため。
- モデルは、チャットのモデルメニュー (`chat_model_rows`) の id。一覧が分かっていてそこに無い id は断り、使える id と名前を並べる。一覧が空 (AI-Router に届かない) ときは、そのまま受ける。
- `schedule_create`・`schedule_update` の `model_id` の説明に、使えるモデル (30 件まで) をその場で並べる。
- 画面の作成・編集に「実行のモデル」(`SelectMenu`) を足した。先頭は「チャットの既定」。メニューに無くなったモデルは「(いまはありません)」として残して見せる。一覧には予定ごとのモデルを出す。

### iPhone の時刻欄

- iPhone の Chrome は WebKit で描く。WebKit の `type="time"`・`type="datetime-local"` は自分の幅を持ち、欄からはみ出していた (利用者の報告)。
- 時刻・日時の欄に `.when` を付けた。iOS の WebKit だけ (`@supports (-webkit-touch-callout: none)`) は `appearance: none`・`min-width: 0` にし、高さをほかの欄に揃え、値を左に寄せる。
- ダイアログの最大の高さを `90dvh` にした (電話のブラウザのバーの裏を数えない)。

## 試験

- `cargo test -p fs -p ai-harness --lib`: 1605 件・279 件通る。足した試験は次のとおり。
  - `a_schedules_model_is_one_of_the_menu_and_kept_unless_asked`
  - `the_model_changes_a_schedule_through_a_card_that_says_what_changes`
  - 定期実行のターンに `schedule_update` を渡さないこと
- `ai-host-contract`: 通る。`chatApi.generated.ts` を生成し直した。clippy の警告は 0。
- vitest: 落ちたのは `unusedExports` の前からの 2 件だけ。`chatScheduleDialog.test.tsx` に、モデルを保つ・選ぶ・既定に戻す、を足した。
- tsc: 通る。
- e2e: `schedule-dialog-phone` を足した。
  - 電話の幅 (360px・320px) で、一覧・欄・繰り返しごとの欄 (日時・時刻・数)・開いたモデルの一覧のどれも画面より広くならず、保存が押せる。
  - 会話の一覧は引き出しから開く。電話の画面として初めから開く。
  - `schedule-permissions`・`input-suggestion` も通る。
  - ただし Chrome (Blink) では WebKit の時刻欄の描き方は再現できない。直ったかは iPhone で見る。

## dev に入れた (2026-11-29)

- `4e692bc1` を `clean-src` で組んだ (3 分 12 秒)。表は変えていない。
- 走っているターンが 0 件のときだけ再起動するコマンドにし、0 件で再起動した。再起動の回数は 0。
- 画面は Vite が作業ツリーから配るので、そのまま入っている。

## 残り

iPhone の Chrome で、時刻欄がはみ出さないことを利用者に見てもらう。
