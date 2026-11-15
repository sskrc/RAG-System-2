# 利用者ごとの上限 (46b)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/done/security-leftovers-fixes-2026-10-30.md) の 46b。調査: [security-leftovers-remaining-2026-10-31.md](../research/open/security-leftovers-remaining-2026-10-31.md) の 46「容量」。

## 欠陥

空き容量の下限 (`common/disk_floor.rs`) は、ディスクの最後の余白を守るだけである。1 人の利用者が使える量・数・同時数には上限が無かった。

- チャットの録音の送信 (`ai_chat/uploads.rs` の `receive_upload`): 1 件ごとの上限 (2 GiB) だけで、同時に何本でも送れ、送信を待つ録音は何件でも、24 時間置けた。
- チャットのリクエストの添付 (`ai_chat/attachments.rs`・`persistence.rs`): 1 件 12 MiB の上限は、利用者が申告する `size` だけを見ていた。保存するのは中身なので、申告を小さくすれば上限を超えて保存できた。件数の上限も、利用者ごとの合計の上限も無かった。
- ジョブの出力 (`services/user_jobs/mod.rs`): 動く数は 1 人 8 件・同時 2 件 (SD-19) があるが、ダウンロード用に残る出力 (24 時間) は終わったジョブの数だけ溜まり、合計の上限が無かった。

## 直し方

既にある仕組み (空きの下限・`user_jobs` の件数・設定の表) の上に載せた。設定は 1 つにつき `settings!` の 1 行で、setup の表 (`10-settings.sh`)・`docs/settings-reference.toml`・`settings.generated.ts` も同じ変更に入れた。

1. 録音の送信 (`UploadSlots`): 1 人 3 件同時 (429)・送信を待つ録音は 24 件まで (429)。枠は送信の終わり方によらず (終わり・断り・切断) Drop で返る。
2. チャットのファイルの合計 (`ai_chat_files_max_bytes_per_user`、既定 20 GiB、0 で検査しない): 仮置きの録音の実バイトと、会話が持つファイル (`AiChatStore::attachment_bytes_of`: 添付と AI が作ったもの) の合計。録音は始める前・本文の途中・書き終わり (同時の送信が同じ余白を見ていた分) の 3 回測り、超えたら 507 で `.part` を残さない。
3. リクエストの添付 (`check_request_attachments`、`start_turn` の先頭): 32 件・合計 32 MiB・1 件 12 MiB まで (413)。1 件の大きさは申告でなく中身の長さから測る。利用者の合計を超える分は 507。ターンを作る前に断る。id で送る録音は仮置きの時点で数えてあるので、二重に数えない。
4. ジョブの出力 (`user_job_downloads_max_bytes_per_user`、既定 10 GiB): 動いているジョブが確保した分 (`expected_bytes`) と、終わったジョブの出力の実バイトを、始めるときに表の錠の中で数える。超えるジョブは `StartError::OutputQuota` (507) で、始めない。保存先のフォルダに入れる出力は数えない (利用者のファイルになる)。失敗・取り消しのジョブは出力を消すので 0、24 時間の掃除で消えた分も戻る。同時数は SD-19 のものがあり、足していない。

断りの文は日本語と英語の両方を 1 つの文に入れた (画面はサーバーの文をそのまま出す)。

## 確かめ方

- `cargo test -p fs --lib`: 1594 件通過。落ちるのは前から落ちる 2 件 (`a_child_cannot_read_the_workers_environment`・`pdftotext_and_soffice_give_the_text_through_the_converter`)。
- 新しい試験 (どれも設定の行が無い版では組めない):
  - `a_users_chat_files_are_limited_in_all`: 上限に達した利用者の録音が 507、`.part` が残らない、別の利用者は通る、会話の添付も同じ合計に入る、0 で検査しない。
  - `a_user_has_only_so_many_uploads_on_their_way_and_waiting`: 同時数と待ちの数、枠が戻る、利用者のない鍵が残らない。
  - `a_request_and_a_user_carry_only_so_much`: 件数・1 件・合計・利用者の合計・id で送る録音・0。
  - `what_a_user_holds_for_download_is_limited`: 動いているジョブの確保分と終わったジョブの実バイトが数えられ、別の利用者・フォルダへ保存する出力は数えられず、取り消し・失敗・消えた分は枠が戻る。
- `cargo clippy --workspace --all-targets -- -D warnings`: 触っていない `subtitle_translate.rs` の古い指摘 (`await_holding_lock`) だけ。
- `scripts/check-settings-registry.sh` が全部 OK、`./async-setup.sh settings --toml` と `docs/settings-reference.toml` の差が 0。

## 残したこと

- AI のツールが会話に作るファイル (`run_code` の図など) は、作る側では合計を測らない。次の添付・録音の送信で数えられ、断られる。
- 保存先のフォルダに入る変換・高解像度化・生成の出力には、利用者の総量の仕組みが無い (空き容量の下限だけ)。ファイルの割り当ては別の設計になる。
- 試験の全件実行で、録音の送信を何本も通す試験を足すと、別のジョブの試験が「終わらない」で落ちた (裏の文字起こしが共有の枠を塞ぐと見る。録音を置いた状態を直接書く形にして避けた)。原因は調べていない。
