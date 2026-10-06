# 監査 段 14: AI チャット (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/done/project-audit-fixes-remaining-2026-09-28.md) の段 14。
調査: [project-audit-2026-09-25.md](../research/done/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## PA-194 (high・L) 段 1: サーバーのターンを止める

停止ボタンと生成中の編集は、ブラウザの fetch を止めるだけでサーバーに何も伝えず、サーバーのターンは最後まで走った。その間に同じ会話へ送ると 409 になり、画面は「AI サービスへの接続に失敗しました」と出して送った文を捨てた。規模が L なので方針は [chat-turn-stop-2026-09-30.md](../plan/done/chat-turn-stop-2026-09-30.md) に切り出した。この段はサーバー側。

| 何を変えたか | どこ |
| --- | --- |
| ターンの表を「会話 ID → (持ち主の uid, 止める印)」にした。`POST /api/v1/internal/ai/chat/stop {session_id}` (画面からは `/api/fs/ai/chat/stop`) は持ち主のときだけ止めて 204、違えば (走っていない・ほかの人) 404 | `ai_chat/persistence.rs` (`stop_turn`)、`ai_chat/runtime.rs` (`stop`)、`api/mod.rs`、`api/ai_chat.rs` |
| 止める印はターンの本体に task-local で持たせ (`run_turn_stoppable`・`turn_stopped`・`until_turn_stopped`)、呼び出しを書き換えずに次の所で止まる: Ollama と OpenAI 互換のストリームの読み取り (チャンクを待つ間も。閉じると Ollama は生成をやめる)、ツールの実行 (future を落とす。子プロセスは kill_on_drop、一時ファイルは drop で消える。トレースには `stopped by the user`)、ステップの間 | `ai_chat/persistence.rs`、`ai_chat/ollama.rs`、`ai_chat/openai.rs`、`ai_chat/runtime.rs` |
| 止めたときは、画面に出ていた下書きを本文として保存し、状態は Stopped。ツールを呼んだステップの下書きは今までどおり取り消される | `ai_chat/runtime.rs` |
| 走っている間の送信の 409 は `{"error": "turn_in_progress"}` の JSON にした (画面が接続の失敗と見分けられるように) | `ai_chat/runtime.rs` |

### 確認

- `cargo test --lib` 719 件 (足したもの 3 件: 止められるのはターンを始めた人だけで、終わった後の stop は 404 / 100 ms ごとに流れる偽の OpenAI 互換のサーバーで、3 つ目のトークンで止めると、返答はそこまでで 2 秒より早く返る / 同じ偽のサーバーで会話のターンを走らせて止めると、保存された答えの行は流れたところまで (`t0t1t2…` で `t9` を含まない) で状態は Stopped、会話はすぐ次のターンを取れる)。clippy 0 件。
- 共有の dev でチャットを走らせると会話の行を書くので、実機では見ていない。画面の側 (段 2) はこの後。

## 共通部品 (段 14 のサーバー側)

| 何を作ったか | どこ |
| --- | --- |
| チャットのファイルの道具が行を切る規則を 1 つにした: 行は `\n` で終わり、`\r\n` は 1 つの終わり、単独の `\r` は行の中の文字 (`str::lines` と同じ)。`lines` (終わり無し)・`lines_with_endings` (終わりつき)・`line_spans` (バイトの位置)。read_file の番号・grep・edit_file_lines・編集の一致 (`edit_match`)・承認カードの差分が使う | `ai_chat/lines.rs` |

## PA-117・PA-118・PA-119 (low): 編集の曖昧一致で空行が増え、edit_file_lines の行番号が read_file とずれ、末尾の改行と先頭の字下げが消える

- PA-117: 曖昧一致 (字下げ違い・空白違いなど) は、窓の最後の行の改行の手前までを当たりにする。SEARCH も REPLACE も改行で終わると、REPLACE の改行とファイルに残る改行で 2 つになり、空行が 1 行増えた。
- PA-118: edit_file_lines は単独の `\r` でも行を切っていたので、そういう行のあるファイルでは、read_file / grep の見せた行番号と違う行を書き換えた。
- PA-119: write_file の本文は前後を trim していた (1 行目の字下げ・先頭の空行・末尾の改行が消える)。最終行を置き換えると、ファイルの末尾の改行が消えた。承認カードの差分は末尾の改行の違いを出さなかった。

| 何を変えたか | どこ |
| --- | --- |
| 曖昧一致の当たりでは、SEARCH が改行で終わっていれば REPLACE の末尾の改行を 1 つ外す (ファイルの改行が残る)。字下げの付け直しもその後の REPLACE に対して行う | `ai_chat/edit_match.rs` |
| read_file の番号・edit_file_lines・grep・一致の行・差分を `lines.rs` の規則にした | `ai_chat/fs_helpers.rs`、`ai_chat/grep_tool.rs`、`ai_chat/edit_match.rs`、`ai_chat/text_diff.rs` |
| write_file の本文 (提案のときと実行のとき) は trim せずにそのまま使う (`file_content_arg`) | `ai_chat/fs_helpers.rs`、`ai_chat/tools.rs`、`ai_chat/operations.rs` |
| 行の置き換えは、置き換えた範囲の最後の行が改行で終わっていれば、ファイルの最後の行でも改行を残す | `ai_chat/fs_helpers.rs` (`replace_line_range`) |
| 差分は、改行で終わらないテキストの最後の行を別の行として扱い、git と同じく `\ No newline at end of file` を添える | `ai_chat/text_diff.rs` |

### 確認

- `cargo test --lib` 729 件 (足したもの 5 件: 3 つの道具が単独の `\r` を同じに扱う / 字下げ違いで見つかった SEARCH と REPLACE がどちらも改行で終わっても空行が増えない / 単独の `\r` のあるファイルで read_file の 3 行目と edit_file_lines の 3 行目が同じ / 最終行の置き換えで末尾の改行が残り、無かったファイルには足さない、write_file の本文は字下げも改行もそのまま / 末尾の改行だけの違いが差分に出て、+1 −1 と数える)。どれも前のコードでは落ちる。clippy 0 件。

## PA-198 (medium)・PA-200 (medium)・PA-250 (low): チャットの音声・動画の扱い

- PA-198: read_file / open_original_file は拡張子だけで音声・動画と決め、`go.mod`・`.dts`・TypeScript の `.ts` などのテキストの中身の代わりに「音声」の概要を返した。
- PA-200: 文字起こしの無い 1 時間を超えるファイルを media_transcript で読み進めると、続きのページのたびに最大 1 時間ぶんを Whisper で起こし直した (区間の結果を持たない)。
- PA-250: 長さが取れないファイル (ブラウザの MediaRecorder で録った WebM など) では上限が効かず、全体を Whisper に送った。

| 何を変えたか | どこ |
| --- | --- |
| 拡張子が音声・動画のときは、ffprobe で流れを確かめ、映像 (カバー画像でない) か音声の流れがあるものだけを音声・動画として扱う (`media_kind_from_probe`)。無ければ今までどおりテキストとして読む | `ai_chat/media.rs` |
| 上限より長いか長さの分からないファイルは、上限の倍数で区切った決まった区間を 1 つずつ起こし、その区間を 6 時間 (最大 32 区間) 覚えて、同じ区間の中のページで使い回す。鍵はファイルの中身 (保存されたファイルなら大きさと mtime) | `ai_chat/media.rs` (`section_cache`) |
| 長さの分からないファイルは、区間と同じく `-t` で上限まで取り出す。取り出した音声が上限より短ければファイル全体だったので、全体の文字起こしとして保存する | `ai_chat/media.rs` (`run_whisper` は取り出した長さも返す) |
| 区間が頼まれた範囲より手前で終わるときは、続きの start を道具の結果に添える | `ai_chat/media.rs` |
| 文字起こし用の音声の取り出し (ffmpeg) を共通のランナーに通した (30 分で止める、ゲートの枠は ffmpeg が終わるまで持つ)。`.output()` のままで、時間の上限も kill も無かった (段 11 の型の取り残し) | `common/transcription.rs` |

### 確認

- `cargo test --lib` 735 件 (足したもの 2 件: 本物の ffprobe で、TypeScript の `.ts` には概要を返さず、生成した WAV には「音声」の概要を返す / 偽の whisper サービスと上限 2 秒で、5 秒の WAV は [0,2) [2,4) [4,5) の区間で起こされ、同じ区間の 2 ページ目は whisper を呼ばず、パイプに書いて長さの無い 3 秒の WebM は最初の 2 秒だけ、上限 10 秒なら全体として保存されて次は保存済みから読む)。clippy 0 件。
- 共有の dev でチャットを走らせると会話の行を書くので、実機では見ていない。

## PA-284 (low): 送信の直後に停止・編集すると「接続に失敗しました」が出る

handleSend の catch は中断を `AbortError` の名前でしか見分けていなかった。応答のヘッダが返る前 (リクエストの本文を送っている間) に止めると、`apiFetch` が中断を `ApiError(kind='canceled')` に変えるので中断と認識されず、吹き出しが「エラー: AI サービスへの接続に失敗しました。」になった。生成中の編集では、1 つ前の返答の本文がこの文で置き換わった。

| 何を変えたか | どこ |
| --- | --- |
| catch の中断の判定を `isAbortLike(err)` (段 15 の PA-242 で作ったもの) にする | `components/AIChat/AIChat.tsx` |

### 確認

- eslint・tsc (AIChat.tsx) 0 件。
- 実画面 (headless Chrome、`/api/*` は CDP と `window.fetch` の差し替えで模擬し、共有の dev には書かない): 応答のヘッダを返さない `POST /ai/chat` を送り、停止を押すと「生成を停止しました。」が出て「接続に失敗」は出ない。直す前のコードで同じ手順を通すと「接続に失敗」が出ることも確かめた。

## PA-90 (medium)・PA-135・PA-136 (low): 起動時のベンチの待ち・接続先・失敗の保存

- PA-90: OCR のベンチも顔のベンチも、同じ「準備ができたか」を使い、OCR と顔の両方がそろわないと待ち続けた。顔を切った構成では OCR のベンチも、待ちの上限 (15 分) の後に失敗した。
- PA-135: OCR と顔のベンチの接続先は、設定画面のエンドポイントの表ではなく環境変数から決めていた。再利用の署名にも URL が入っていなかった。
- PA-136: 一時的に失敗したベンチの結果も「complete」として保存され、再起動をまたいで 7 日間使い回された。

| 何を変えたか | どこ |
| --- | --- |
| 待つのは部品ごと (`WorkerPart`: OCR は OCR、顔は顔、写真の埋め込みはワーカーが応えること) | `ai_chat/startup_benchmarks.rs` |
| OCR・顔・CLIP の接続先は、バックエンドのほかの所と同じく設定 (DB) の表から引く (`ai_worker_url`)。再利用の署名に 3 つの URL を入れた | 同上 |
| 有効な項目に失敗のある結果は表示するが保存しない (`has_failed_item`)。次の起動でやり直す | 同上 |

### 確認

- `cargo test --lib` 738 件 (足したもの 3 件: 顔が disabled でも OCR とワーカーは ready、顔は ready でない / 設定の表に入れた yomitoku と face の URL がそのまま接続先になる / 有効な項目の失敗があれば保存しない、無効な項目の失敗は数えない)。clippy 0 件。全体の実行では、負荷の高い間に時間制限のあるコードの実行のテストが 1 度落ち、単独では通った (2.4 秒)。

## 共通部品 (段 14 の画面の側)

| 何を作ったか | どこ |
| --- | --- |
| ターンコントローラ `createTurnController()`: 画面が今どの会話を出しているか (`ViewStamp` = 会話 ID と、切り替えのたびに増える世代) と、この画面が読んでいるターン (`ChatTurn` = 会話 ID・世代・AbortController・流している本文 `answer`・終わったら決まる `ended`。送ったものも、走っているところに入ったものも同じ) を 1 つにまとめた。`show(id)` は読んでいるターンを離れて世代を進める。`isShowing(stamp)` は await の後に描いてよいか、`isLive(turn)` はそのターンの事件を描いてよいか、`finish(turn)` はまだ読んでいたターンのときだけ true (入力欄を返してよいのはそのときだけ)。画面の 1 つのマウントに 1 つ | `components/AIChat/turnController.ts` |
| 中断の判定は段 15 の `isAbortLike` を使う (PA-284) | `lib/api/errors.ts` |

## PA-195 (high): 承認カードの実行を待つ間に会話を替えると、結果と続きの返答が今の会話に描かれ、その後の編集で元の会話が切り詰められる

`executePendingOperation` は `POST /ai/operations/execute` を await した後、クリックしたときのレンダーのまま、添字 (何番目のメッセージの何番目の trace) で結果を書き、続きの `handleSend` を呼んだ。会話を替えても止めず、会話の照合も無かったので、(a) 結果 (「実行しました」・ダウンロードしたファイルのカード) が切り替え先の会話の同じ位置に書かれ、(b) 続きは元の会話 A に送りながら、本文は切り替え先 B の最後の返答に足して描き、(c) `handleSend` が会話 ID の ref を A に書き戻したので、B で編集すると A が B の seq で切り詰められた。実行を待つ間に同じ会話で次を送った場合は、続きが 409 になり、走っている返答の本文を「接続に失敗しました」で上書きして、そのターンを止められなくした。

| 何を変えたか | どこ |
| --- | --- |
| 承認カードの実行・却下は、クリックした時点のスタンプ (会話・世代・その会話のモデル) を控え、カードは添字ではなく `operation_id` で探す (`updateOperationCard`)。await の後にスタンプが今の画面と違えば、カードも本文も触らない。変換・高解像度化のジョブの登録は、アプリ全体の転送ウィジェットのものなので、どの会話を出していても行う | `components/AIChat/AIChat.tsx`、`components/AIChat/chatMessages.ts` |
| 続き (承認の結果をモデルに伝えるターン) は、カードのあった会話に送る。この画面がその会話でターンを読んでいる間は、その終わりを待ってから送る (ぶつかって 409 にしない)。画面がほかの会話に移っていたら、描かずに送り、最後まで読む (読み手が居なくなると Stopped で保存されるため)。開き直すとサーバーの行に出ている | `components/AIChat/AIChat.tsx` (`sendOperationFollowUp`) |
| `handleSend` は会話を画面のスタンプから取り、閉包の `sessions.activeId` も会話 ID の ref の書き戻しも使わない。会話が無いときに作ったら、`show` で画面をそこに移す (読み込みの effect は、もう出ている会話なら読み直さない)。走っているかは閉包の `loading` ではなくコントローラで見る | 同上 |
| 送ったターン・入ったターン (followRunningTurn)・会話の切り替え・停止・編集・アンマウントを、ばらばらの ref (AbortController 2 つ・会話 ID・読み込みの番号・編集中の印) からコントローラにまとめた。遅れて届いた事件や catch は、そのターンがもう読まれていなければ何も描かず、finally は自分がまだ読まれていたターンのときだけ入力欄を返す | 同上 |

### 確認

- vitest: `turnController.test.ts` 6 件 (切り替えの後に届いた結果は、今出ている会話を変えない / A → B → A の A は最初の A と別の画面 / 切り替えで読んでいたターンは中断され、`ended` が決まり、もう描かれない / 遅れて終わった前のターンの `finish` は今のターンを終わらせない / 停止・編集の `leave` / 画面に無い会話のターンは描かれない)、`chatMessages.test.ts` に `updateOperationCard` の 2 件 (位置ではなく operation で見つける / 同じ位置にほかの操作のカードがある会話には触らない)。AIChat の vitest 57 件が通る。eslint・tsc 0 件。
- 実画面 (headless Chrome、`/api/*` は CDP と `window.fetch` の差し替えで模擬し、共有の dev には書かない): 会話 A で「実行」を押し (応答は 2.5 秒後)、待つ間に B を開く。直す前は、B に「実行しました」・`clip.mp4` のカード・A 向けの続きの本文が出て、B の質問を編集すると `sessions/A/truncate` が呼ばれた。直した後は、B は変わらず、続きは `session_id: A`・`hidden_user_message: true` で 1 回送られ、B の編集は `sessions/B/truncate` を呼ぶ。A に留まったときは、カードが「実行しました」になり、ファイルのカードと続きの本文が A に出る。実行を待つ間に A で次の質問を送ったときは、続きはそのターンが終わるまで送られず、終わってから送られて、走っていた返答は「接続に失敗」で上書きされない。

## PA-194 (high・L) 段 2: 画面の側 — 停止と生成中の編集をサーバーに伝え、409 は送った文を入力欄に返す

段 1 でサーバーに停止の API (`POST /ai/chat/stop`) と 409 の JSON (`turn_in_progress`) ができた。画面は停止・生成中の編集で fetch を止めるだけで、409 を「接続に失敗しました」と出して送った文を捨てていた。方針は [chat-turn-stop-2026-09-30.md](../plan/done/chat-turn-stop-2026-09-30.md) (段 2 も済んだので done へ移した)。

| 何を変えたか | どこ |
| --- | --- |
| 停止ボタンは、読み手を離す前に `stopChatTurn` (`POST /ai/chat/stop {session_id}`。204 は止めた、404 は走っていない) を送る。後から入ったターン (ほかのタブが送ったもの) も止める。止めた会話は、ターンが終わるまで (`waitForTurnToEnd`: 会話のストリームを終わりまで読む。204 なら走っていない) ターンコントローラの `settle` に積み、次の送信はそれを最大 15 秒待ってから送る | `components/AIChat/AIChat.tsx` (`stopServerTurn`)、`components/AIChat/chatSessionsApi.ts`、`components/AIChat/turnController.ts` (`settle`・`settled`) |
| 生成中の編集も、まず止めてから読み手を離し、truncate はその後。サーバーがまだ行の番号を返していなかった (`session` イベントの前の) 編集は、止めたターンが終わるのを待ってから会話を読み直し、同じ位置の質問の番号で truncate する (`fetchUserMessageSeq`)。この truncate も `settle` に積むので、次の送信が truncate より先に届かない | `components/AIChat/AIChat.tsx`、`components/AIChat/chatSessionsApi.ts` |
| 409 の `turn_in_progress` (と、待っても片付かなかったとき) は接続の失敗と分け (`isTurnInProgress`)、吹き出しを消し、送った文と添付を入力欄に戻し (`attachmentsBackInComposer`。画像は送るときに object URL を捨てたので data URL で出す。文字起こし中の録音は問い合わせを再開する)、「この会話はまだ前の返答を書いています。終わってからもう一度送信してください。」を出す。承認の続きが 409 になったときは、ターンの終わりを待って 1 回だけ送り直す | `components/AIChat/AIChat.tsx`、`components/AIChat/chatAttachments.ts` |
| 文言 `chat.errors.turnInProgress` (ja・en) | `locales/{ja,en}/translation.json` (PA-315 のコミット 0682be2 に一緒に入った) |
| 画面を離れる (アンマウント) だけでは止めない。読むのをやめるだけで、ターンはサーバーで続き、戻れば入り直せる | `components/AIChat/AIChat.tsx` |

### 確認

- vitest: `turnController.test.ts` に `settled` の 3 件 (何も無ければすぐ / 停止と truncate の両方を、失敗しても待つ / 片付かなければ時間で諦める)、`chatSessionsApi.test.ts` に 2 件 (409 の `turn_in_progress` だけを見分ける / stop はその会話を送り、404 は「走っていない」)、`chatAttachments.test.ts` に `attachmentsBackInComposer` の 2 件。AIChat の vitest 64 件が通る。eslint・tsc 0 件。
- 実画面 (headless Chrome、`/api/*` は CDP と `window.fetch` の差し替えで模擬し、共有の dev には書かない): (a) 返答の途中で停止 → `POST /ai/chat/stop` (会話 A) が読み手の中断と同じ時点かそれより先に出て、流れた本文は残る。すぐ次を送ると、止めた会話のストリーム (`.../stream`、204) を見てから送り、答えが出る。(b) 送信が 409 `turn_in_progress` のとき、吹き出しは増えず、入力欄に「third question」と添付の `note.txt` が戻り、上の文言が出る。「接続に失敗」は出ない。(c) 生成中に質問を編集 → stop が中断と truncate より先に出て、truncate は `from_seq` 5 (session イベントの番号)、入力欄に質問が戻る。(d) session イベントの前に編集 → post > stop > stream > truncate の順で、truncate は読み直した会話の同じ位置の質問の番号 (9)。(e) 返答の途中で設定のタブへ移る → チャットはアンマウントされ、読むのはやめるが stop は送らない。
- サーバーと通しては動かしていない (共有の dev でチャットを走らせると会話の行を書くため)。サーバーの停止は段 1 の単体テストで見ている。

## PA-246 (medium): 読み込み直した会話でテキスト添付付きの質問を編集すると、添付は先頭 512 文字のプレビューだけで truncated=false のまま送り直される

サーバーから読んだ会話の添付はバイトを持たず、テキスト添付の本文には行の preview (書き込み時に先頭 512 文字で切ったもの) が入る。編集はそれをそのまま入力欄に戻したので、送り直すとモデルは切れたファイルを全文だと思って答えた。画像・文書の添付は取り直していたが、truncate (添付のファイルも消す) と並んで走っていた。

| 何を変えたか | どこ |
| --- | --- |
| 読み込んだテキスト添付で、preview が保存されたバイト数より短いものに `partialContent` の印を付ける | `components/AIChat/chatSessionsApi.ts` (`hydrateStoredMessage`)、`components/AIChat/chatTypes.ts` |
| 編集で入力欄に戻すときは、印のあるテキスト添付の全文を `GET /ai/chat/attachments/:id` で取り直す (`fetchAttachmentText`)。読めなければ preview を `truncated: true` にして戻す。画像・文書の取り直しと録音を戻さない扱いも同じ関数にまとめた (`restoreAttachmentsForEditing`) | `components/AIChat/chatAttachments.ts`、`components/AIChat/chatSessionsApi.ts` |
| truncate は、添付の取り直しが済んでから送る (PA-194 の `settle` に積んだ同じ処理の中で、先に待つ) | `components/AIChat/AIChat.tsx` |

### 確認

- vitest: `chatSessionsApi.test.ts` に 1 件 (preview が保存したバイト数より短いときだけ印を付ける。かな 512 文字 = 1536 バイトの全文には付けない)、`chatAttachments.test.ts` に 3 件 (全文を取り直す / 読めなければ preview を truncated で / 全文のテキストは取りに行かず、画像は取り直し、録音は戻さない)。AIChat の vitest 68 件が通る。eslint・tsc 0 件。
- 実画面 (headless Chrome、`/api/*` は CDP と `window.fetch` の差し替えで模擬し、共有の dev には書かない): 1799 文字のテキスト添付 (preview 512 文字) のある質問を編集して送ると、添付の取得 > truncate > 送信 の順で、送った本文は 1799 文字・`truncated: false`。添付の取得が 404 のときは 512 文字・`truncated: true`。

## PA-287 (low): 変換ジョブの行が、ウィジェットが片付けた後や会話を開き直したときに「Pending · 0%」に戻る

チャットの変換ジョブの行は、転送ウィジェットの一覧で見つからないと「Pending · 0%」と描いた。PA-196 からウィジェットは成功したジョブを 3 秒後に消すので、終わった変換がその時点で未着手の表示に戻った。開き直した会話のジョブは一覧に無いので、全部が未着手に見えた。

| 何を変えたか | どこ |
| --- | --- |
| `useConversionJobRows`: ウィジェットの一覧で終わった (Completed・Failed・Cancelled) ジョブの最後の状態を覚え、一覧から消えてもその状態で描く (レンダー中の補正で、一覧が変わるたびに記録する) | `components/AIChat/useConversionJobRows.ts` |
| 会話を開いたら、その会話のジョブをサーバーに 1 回ずつ問う (`GET /convert/jobs/:id`)。まだ走っていればウィジェットに渡して見張らせ、終わっていれば覚え、404・403 (段 15 の PA-245 と同じく、二度と答えが変わらない) なら「サーバーに記録がありません」と描く。通信の失敗は次に開いたときに問い直す。問い合わせ中は「確認中…」 | 同上、`components/AIChat/AIChat.tsx` (`restoreConversation`・`renderFfmpegJobs`)、`locales/{ja,en}/translation.json` |

終わったジョブはウィジェットに戻さない (開き直すたびに「完了」や失敗の警告がウィジェットに出て、保存しない変換は自動のダウンロードがもう一度走るため)。

### 確認

- vitest: `useConversionJobRows.test.tsx` 3 件 (jsdom で偽のウィジェットの下に描く: 終わったジョブはウィジェットが消した後も Completed 100% / 開き直した会話のジョブは 1 回だけ問い、終わったものは覚え、走っているものはウィジェットに渡し、404 は「記録なし」、通信の失敗は次に問い直す / トレースからジョブの id を集める)。AIChat の vitest 71 件が通る。eslint・tsc 0 件。
- 実画面 (headless Chrome、`/api/*` は CDP と `window.fetch` の差し替えで模擬し、共有の dev には書かない): 開き直した会話の 2 件の行が「Completed · 100%」と「サーバーに記録がありません」。このターンで始めた変換は「Running · 30%」→「Completed · 100%」になり、ウィジェットの「タスクが完了しました」が消えた後も「Completed · 100%」のまま。

## PA-321 (low): yt-dlp のダウンロードは、`urls` / `queries` の最初の 1 つだけを承認待ちにし、残りを黙って捨てる

AI チャットの yt-dlp のダウンロード (と検索してのダウンロード) は、`urls` や `queries` に複数を渡されても、最初の 1 つだけを承認待ちの操作にして、残りを何も言わずに捨てていた。モデルは全部を頼んだつもりで「ダウンロードしました」と答えられた。

| 何を変えたか | どこ |
| --- | --- |
| 計画の 2 つの案のうち「2 つ目以降を断ってモデルに伝える」。1 回の呼び出しに 2 件以上あれば、全部を名指しして「1 件ずつ別の呼び出しにしてください」とエラーで返す (確かめのネットワークの前)。モデルは 1 件ずつ呼び直し、承認のカードも 1 件ずつになる | `ai_chat/tools.rs` |

### 確認

- `cargo test --lib` (足したもの 1 件: 2 つの URL も 2 つの検索語も、両方を名指ししたエラーになる)。clippy 0 件。

## PA-328 (low): 会話の検索が漢字 1 文字の語を、長い語の中で見つけない

会話の検索の索引 (`ai_chat_messages_fts`) は写真の字句索引と同じく和文を 2 文字ずつ持つので、「紅葉はいつが見頃」に「紅」が当たらなかった (写真の PA-137 と同じ穴)。

| 何を変えたか | どこ |
| --- | --- |
| 索引に `kanji` の列を足し、同じ文の漢字を 1 文字ずつ持つ。クエリは漢字 1 文字の語を `kanji` の列で、ほかを `grams` の列で引く (`text_tokens::fts_match_query_with_kanji`、写真と同じ関数) | `0001_init.sql`、`stores/ai_chat_store.rs` (`index_message_text`・`search_messages`) |

### 確認

- `cargo test --lib` (足したもの: 「紅」が「紅葉」の会話に当たり、「紅 京都」も当たり、他人の会話の「旅」には当たらない)。全体 753 件が通り、clippy 0 件。
- dev の DB は `ai_chat_messages_fts` だけを作り直す必要がある (バックエンドを止めて表を消して作り直し、起動すると `backfill_search_index` が全部の発言を入れ直す)。手順は写真の PA-137 と同じ。
