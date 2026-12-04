# チャットの添付の数・読み取りの確認・会話ごとの場所 (2026-12-04)

Issue #27・#24 (1)・#28 の直し。判断は `github-issues-19-30-2026-12-04.md` (plan)、事実は同じ名前の research にある。

## #27 添付の数の上限を外した

利用者が最初に当たっていたのは、画面の「画像は 4 枚まで」だった。ほかに、数の上限 32 が 3 か所にあった。
モデルは会話のファイルを要るときに道具で読む。直に見せる画像は今のターンの 8 枚まで (`MAX_SHOWN_PICTURES`) なので、
添付を増やしても、モデルの入力は膨らまない。そこで、数の上限は全部外した。

- 画面 (`chatAttachments.ts`): `MAX_IMAGE_ATTACHMENTS` と、断りの `extraImageIgnored` を消した。
  リクエストに入れる大きさ (合計 24 MiB) を超える画像は、今までどおり先に送る。
- サーバー:
  - `attachments.rs` の `MAX_ATTACHMENTS_PER_REQUEST` を消した (断りの `TooMany` も)。
  - `uploads.rs` の送信を待つ件数 `MAX_STAGED_UPLOADS` を消した。`staged_held` は件数を数えなくなった。
  - 契約の `turn_api.rs` の `MAX_FILES` を消した。本文の上限 (`MAX_TURN_BODY_BYTES`) が抑える。
- 残したもの:
  - 1 件の大きさ。
  - リクエストに入れる合計 (32 MiB)。
  - 同時に送れる 3 件。
  - 利用者ごとのチャットのファイルの枠 (`AI_CHAT_FILES_MAX_BYTES_PER_USER`)。これが「チャットの上限」になる。
- 試験: 上限を確かめていた試験を、上限が無いことを確かめる形に直した (`attachments.rs`・`chatAttachments.test.ts`)。
  `request.rs` と `uploads.rs` の試験から、数の上限の行を消した。

## #24 (1) 読み取りの確認を設定で切れるようにした・「常に許可」を効く時だけ出す

読み取りの道具が毎回確認を求めていたのは、AI-Router の接続が `confirm_reads: true` で固定だったためだった (SR-25: モデルが
AI-Router の別の機械で動いていることがある)。利用者の決め (12-04) で、管理者の設定で切れるようにした。既定は今と同じ (確認する)。

- 設定 `ai_chat_confirm_router_reads` (`AI_CHAT_CONFIRM_ROUTER_READS`、既定 true)。`core/src/settings.rs`・`setup/host/10-settings.sh`・
  `docs/settings-reference.toml` (`./async-setup.sh settings --toml` で作り直した)・設定の画面 (`UnifiedConfigForm`) に足した。
- 切ると、そのターンの `Policy::router_reads_unconfirmed` が立ち、`turn_settings` が AI-Router が自分で動かす行 (`on_router()` で
  `external` でない行) の `confirm_reads` を外す。AI-Router を通る外部の API の行と、`ai_chat_connections` の行は、それぞれの値のまま。
  方針はターンごとに設定から作るので、再起動は要らない。
- 「常に許可」: 管理者のフルアクセスの設定が切れていると、サーバー (`chat_turn::Approval::of`) は鍵を全部捨てる。なのに、カードには
  ボタンが出ていた。`ApprovalCard` は、`fullAccessEnabled` が偽ならボタンを出さない。
- ボタンの説明を、実際の範囲に合わせた。行の入った鍵 (読み取り・検索・委任) は「この道具を、この会話とこのモデルで」(新しい鍵
  `alwaysAllowRowHint`)。ほかは「この種類の操作を、このタブで」。MCP は「この MCP ツールを、このタブで」。前は「このページを開いている間」で、
  別のパスや別の道具でまた聞かれる理由が分からなかった。
- 試験: `cargo test -p fs --lib` の `ai_chat::turns::settings`・`caller`・`chat_turn_tests` (通った)。設定の型を
  `RAG_WRITE_GENERATED=1` で作り直した。`scripts/check-settings-registry.sh` は、前からある 2 件 (`RAG_BROWSER_*`) のほかは何も言わない。

## #28 会話ごとの「確認なしで書き込める場所」

定期実行と同じ選び方で、通常の会話でも「この場所の下の書き込み・削除・移動は確認なしでよい」を選べるようにした。利用者の決め (12-04) で、
会話ごとに持つ。unattended (定期実行) の意味は使い回さない。Web 検索・MCP・読み取りのカード・質問の道具は、これまでどおり。

- DB: `ai_chat_sessions.writable_places` (JSON の配列、既定 `[]`) を `metadata.sql` に足した。**dev・demo に入れるときは表の組み直しが要る**
  (形の違う DB は開かない)。
- 店: `ChatSession.writable_places`・`SessionPatch.writable_places`・`AiChatStore::writable_places`。場所を変えても、会話の一覧の順は動かさない。
- API: `PATCH /api/fs/ai/chat/sessions/:session_id` の `writable_places` を、定期実行と同じ `schedules::writable_places_of` で整える
  (不正なら 400)。
- ターン: `chat_turn::Approval::of` が会話の行の場所を受ける (リクエストの値は使わない)。管理者のフルアクセスの設定と、トークンの
  `skip_confirmation` の両方が要る。`full` のときは送らない。`turn_body` は `approval_mode: ask` と `writable_places` を送る。
- エンジン:
  - `turns/request.rs`: `writable_places` を ask でも受ける (`full` とは不可)。
  - `ApprovalPolicy::places` と `card_reason`: カードの `writes` の全部が場所の下にあるときだけ、クリックなしで実行する
    (`auto_approved="places"`)。`settle_pending_result` はこれを使う。読み取り・Web 検索・HTTP のカードの判定は `auto_reason` のまま。
  - 確認の文 (`approval_instruction`) に、場所を書き添える。
- 画面:
  - 選ぶ部品を `ChatPlacesEditor` に出し、定期実行のフォーム (`ChatScheduleDialog`) もそれを使う。文言の鍵は `chat.places.*` に移した。
  - 入力欄に「場所」のチップ (`ChatComposer`) を足した。管理者がフルアクセスを許していて、会話があり、`full` でないときだけ出る。
    押すと `ChatPlacesDialog` で選んで保存する (`useChatSessions.setPlaces`)。
- 試験: `chat_turn_tests` に、場所がターンに乗る試験を足した。`approval.rs` に、場所の下の書き込みだけが通る試験を足した。
  画面の番人 (`chatControls.test.ts`) のダイアログの一覧と背景の数を直した。会話の行の型が増えたので、試験の行に `writable_places: []` を足した。
- 残り (利用者の操作): dev の実画面で、場所を選んだ会話で書き込みがカードなしで進み、場所の外ではカードで止まるか。user-actions の U28 へ移した。
