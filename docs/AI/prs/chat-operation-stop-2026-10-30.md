# 承認した操作も、ターンの停止で止まるようにした (2026-10-30)

方針は [chat-stop-and-follow-2026-10-30.md](../plan/done/chat-stop-and-follow-2026-10-30.md) の CS1・CS2。
元の調査は [chat-generation-blocking-and-display-remaining-2026-10-29.md](../research/done/chat-generation-blocking-and-display-remaining-2026-10-29.md)。
SE-31・SE-33・SE-78 の詳細は [security-review-fixes-2026-10-12.md](security-review-fixes-2026-10-12.md) の段 8。

## 何が起きていたか

- 道具の呼び出しは、停止 (`until_turn_stopped`) と競わせてあった (`AgentLoop::route`)。
- しかし、承認した操作の実行は、その外にあった。
  - フルアクセスと「常に許可」で自動で走るカード (`settle_pending_result`) は、競わせる所の外で待たれていた。
  - カードの「実行」(`run_operation`) は、会話に結び付かない旗しか持たず、操作を名指しして止める口が無かった。
- どちらも、yt-dlp のダウンロードは終わるまで続いた。
- SE-31 の束縛 (実行の途中でセッションが終わったら止める) は、`task_delegate` の子のループにしか効かなかった。

## 変えたこと

### 停止と競わせる口を 1 つにした (CS1・CS2 の SE-31)

- `persistence.rs` の `unless_turn_stopped`: 仕事を停止と競わせる。止まったら仕事を捨てる。
  - 捨てると、起こした子のプロセスはグループごと殺され、作業の場所も消える。
  - 停止のあとに来た失敗は、停止の結果として返す。始める前に止まっていたら、始めない。
  - セッションが終わったときも、`bind_turn_to_session` が同じ旗を立てるので、同じ口で止まる。
- 掛けた所は、待つだけの操作に限った。
  - yt-dlp のダウンロード (`run_ytdlp_download` と `finish_download`)・yt-dlp の情報と検索・Web 検索・HTTP 要求・MCP の呼び出し。
  - ファイルを書き換える操作は掛けない。途中で捨てると半端に残る。短い操作でもあるので、最後まで走らせる。
  - 変換・高解像度化・分離・生成は、利用者のジョブとして始まり、呼び出しは待たないか、すでに停止でジョブを取り消す (`wait_for_job`)。
- `settle_pending_result` は、停止で終わった自動の実行を「確認なしで実行したが失敗」とは言わず、停止として返す。ターンは次の段の前で止まり、そのあとに送ったメッセージは返される。
- カードの「実行」は `SessionTurnGuard::acquire_operation` で、操作の id を鍵に登録する。
  - `POST /ai/chat/stop` が `operation_id` も受け、持ち主だけが止められる。
  - 同じカードを同時に 2 回走らせると、2 回目は 409 で断る。
  - 止めた操作は失敗として戻り、カードは押せる形に戻る (今までの失敗と同じ)。

### SE-33 (結果を渡す行)

- 行を名指しするのは、読みと委任のカードだけだった。
- 今は、結果が外から持ち込んだデータのカードも、作ったターンの行にだけ結果を渡す。
  - 対象: Web 検索・HTTP 要求・MCP の呼び出し・yt-dlp の情報と検索。
  - サーバーが、登録のときにカードへ `card_row_id` を付ける (`stamp_card_row`)。クライアントの写しは決めない。
  - 別の行の続きのターンでは、結果の代わりに固定の文 (`withheld`) が渡る。
- 書き換え・変換などのカードは束縛しない。結果が、承認した内容の 1 行にすぎないため。
- `card_row_id` の無いカード (この変更の前に出たもの) は、行を名指ししないものとして扱う。移行のコードは書かない。

### SE-78 (変換の停止スイッチ)

- 読んだ結果、見直しは `services::user_jobs::start_job` の 1 か所に既にあった。
- Web の API もチャットの承認も、ここを通る。呼び手ごとの見直しは残っていない。
- コードは変えず、番人の試験 `a_kind_that_is_switched_off_starts_no_job` を足した。

## どう確かめたか

- `cargo test -p fs --lib ai_chat`: 333 件が通った。足した試験:
  - `a_stop_kills_the_program_a_call_waits_on`: 止めないと終わらない `sh` と、その子の `sleep` が、停止で死ぬ。呼び出しは停止として返る。
  - `a_call_after_the_stop_does_not_start`: 止まったあとの呼び出しは始まらない。ターンの外では何も止まらない。
  - `a_card_run_is_stopped_by_its_operation_id`: id で止められる。ほかの利用者は止められない。2 重に走らない。
  - `an_automatic_run_ends_with_the_turn`: フルアクセスの自動の実行が、停止で止まる。
  - `a_card_of_outside_data_names_the_row_that_made_it`: SE-33。
  - `a_kind_that_is_switched_off_starts_no_job`: SE-78。
- `cargo clippy --workspace --all-targets -- -D warnings`: このセッションの変更に指摘は無い。`src/services/subtitle_translate.rs` の `MutexGuard` を await をまたいで持つ指摘 1 件が、触っていない所に出る。

## 残したこと

- カードの「実行」の途中で止める画面のボタンは無い。口は API にある (`operation_id`)。ボタンを足すには、カードの部品へ渡す props が数段要る。
- 検索・HTTP 要求・MCP の自動の実行が、実際の外部サーバーを待っている最中の停止は、試験では確かめていない (止める仕組みは同じ口で、子のプロセスの試験が代わり)。
