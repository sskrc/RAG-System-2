# 承認した読むツールの結果の本文がモデルに届かない不具合と、画像を読めない行で `video_frames` がターンを終わらせる不具合を直した (FX2、2026-11-14)

> **写し** (2026-11-24、Issue #1): `sskrc/ai-chat` の `docs/AI/prs/chat-product-split-fx2-2026-11-14.md` (main 1e2797ba)。このリポジトリのコードがこの名前で指すので、元のリポジトリを廃止しても読めるように取り込んだ。中の名前・パス・「このリポジトリ」は、書いた日の `ai-chat` のもの。相対リンクは元のリポジトリの中を指すので、リンクを外して行き先を文字で添えた。


RAG-System の段 S4 の実機で見つかった、チャットサーバーの側の不具合の 1 (調査の 1) と 4 (調査の 2) を直した記録です。調査は host-read-cards-s4-2026-11-14.md (`../research/done/host-read-cards-s4-2026-11-14.md`)、向こうの記録は RAG-System の `docs/AI/prs/ai-chat-dev-s4-2026-11-14.md`。方針は AI-Router (`sskrc/ai-router`) の [chat-product-split-2026-11-07.md](https://github.com/sskrc/ai-router/blob/main/docs/AI/plan/open/chat-product-split-2026-11-07.md)。利用者の方針 (2026-11-13) に従い、互換・旧名・移行のコードは書いていません。中断した前の子の途中の変更 (未コミット) を引き継ぎ、残り (画像の行・試験・記録) を直しました。

## 不具合

### 1. 読むツールの結果の本文がモデルに届かない (重い)

AI-Router の接続のモデルは `confirm_reads` が既定で有効なので、アプリの読むツール (`reads: true`。RAG-System の `list_files`・`read_file`・`search_rag` ほか) は全部カードになります。承認・「常に許可」・フルアクセスのどれでも、モデルが読むのは `{"action":"read_file","source_count":1,"status":"executed"}` だけでした。モデルは無いファイル名を答え、1 件ずつ確かめる道では同じカードが繰り返し出ました。

### 4. 画像を読めない行で `video_frames` を呼ぶとターンが終わる (中)

`images: false` の行で `video_frames` を呼ぶと、フレームは作られるのに、次の歩みが `HTTP 400 images_not_supported` で終わりました。チャットサーバー自身の道具 (`video_frames`・`view_image`) も、アプリの道具 (`HostToolOutcome::Done::images`) も、結果の画像を行が読めるかを見ずにメッセージへ付けていました。MCP の道具と `run_code` は前から見ていました (`file_media`・`run_code`)。

## 原因

1. アプリは、自分の呼び出しがカードの道かを知らず、カードを作らずに動く呼び出しにも、承認したカードの `Execute` にも、同じ `Done` (`content` と画面の `data`) を返します。`host-contract` の `approved_outcome` は、`data` がオブジェクトなら `data` だけをカードの結果にし、`content` を捨てていました。`content` を残すのは `data` が無い枝だけでした。RAG-System の読むツールは画面の欄を必ず `data` に入れるので、全部が当たりました。ファイルを渡す `copy_to_chat` が届いていたのは、`with_handed_files` が渡した行を `data` に足していたからです。
2. 同じ道では、フルアクセスや「常に許可」で動く読み取りも、カードを作ってその場で動かしていたので、結果が「確認待ちです」の文の後ろに、カードの 4,000 字の枠で届きました。
3. 画像は、行の `images` を見る道がターンの中の道具の結果と答えのターンの 2 つあり、どちらも見ていませんでした (カードの道は FX1 で画像を運ぶようにしたので、読めない行にも付いた)。

## 直し

### 1. 結果の本文

| 場所 | 変えたこと |
| --- | --- |
| `host-contract/src/contract.rs` | `approved_outcome` は、`data` の欄 (画面の欄) と `content` (`context` として)・`summary`・`sources` を両方残す。`content` が空でなければ `context` は `content` で、`data` の同名の欄では置き換わらない。画像は結果に入れず `approved_pictures` で別に運ぶ |
| `harness/src/host_tools.rs` | `card_run`: 承認したカードの `Execute` の答えを、渡したファイルの行 (`with_handed_files`、本文のあとに足す。`data` には混ぜない) → `approved_outcome` → `read_context` (読み取りの上限 16,000 字。超えたら先頭と「続きは範囲を絞って読み直してください」の一文を、合わせて上限の中に) で `CardRun` にする。`execute_host_operation`・`execute_own_operation` はそれを返す。フルアクセスと「常に許可」が通す、**読み取りだけの理由でカードになったアプリのツール**は、カードを作らずに動く呼び出し (`entry.execute`) として動かす (`is_a_card_as_a_read_alone`、鍵は `approval_key`)。ビルトインの読み取り (`AgentLoop::read_card`) と同じ扱い |
| `harness/src/dispatch.rs` | アプリのカード (`host_tool`・`host_call`) の道を、画像を運べる `CardRun` の道に載せた |
| `harness/src/approval.rs` | `read_context` を足し、ビルトインの読み取りもそれを使う。`settle_pending_result` の本文の枠を、種類ごとの `result_chars` にした (読むアプリのツールは読み取りの上限) |
| `harness/src/followup.rs` | `result_chars` はカードそのものを見る (読むアプリのツールは読み取りの上限、それ以外は 4,000 字) |

### 4. 画像

画像を読めない行 (または運用者が画像の直接入力を許さない配備) には、道具の結果に画像を付けず、「このツールが見せようとした画像 N 件は、このモデルが画像を読めないので渡していません。画像は見ずに続けてください (ファイルがあれば会話に置かれています)」の一文を足して、ターンを続けます。道具そのものは出し続けます (画像を読める行が、同じターンの途中で替わるものではないので、出し分けるより、結果で言うほうが決まりが 1 つで済む。道具の説明の「画像を読めるモデルだけ」は前のとおり)。

| 場所 | 変えたこと |
| --- | --- |
| `harness/src/llm_calls.rs` | `turn_shows_pictures` (配備が許し、行が読む)・`withheld_pictures_note` を足した。画像を付ける判断はこの 1 つ |
| `harness/src/agent_step.rs` | `finish_call` の 1 か所で、どの道具の結果でも (チャットサーバー自身の道具・アプリの道具・カードをその場で動かした結果)、`turn_shows_pictures` でなければ `llm_images` を空にして一文を足す |
| `harness/src/followup.rs`・`server/src/turns/run.rs`・`harness/src/testing.rs` | `operation_followup` が `shows_pictures` を受け、答えのターンの `tool` メッセージにも同じ判断で付ける・外す |
| `server/src/turns/tests/media.rs` | 既存の `ffmpeg_converts_and_cuts_frames_into_the_holders_files` は、画像を読めない行にフレームを見せることを確かめていた (この不具合を試験が固めていた)。画像を読む行にして確かめるよう直した |

## 安全の条件

| 条件 | どうなっているか |
| --- | --- |
| 結果の大きさの上限 | カードの結果は作る所 (`card_run`) で読み取りの上限 16,000 字に切る。答えのターンの `operation_followup` と `settle_pending_result` も、カードの種類ごとの `result_chars` で切る (読むアプリのツール 16,000・それ以外 4,000)。確認なしの道 (`done`) の結果は前から別の上限で、この直しで変えていない。試験 `an_approved_read_of_an_apps_tool_is_held_to_a_reads_limit`・`a_card_run_inside_the_turn_is_held_to_the_limit_of_its_kind` |
| 文脈の予算 | 本文は 1 回だけモデルに届く (試験は `吾輩は猫である (/本棚)` が 1 回)。画面の欄 (`data.raw` など) はモデルへ行かない (`SCREEN-ONLY` の試験) |
| 外へ出る道具の扱い | 変えていない。読んだあとの Web 検索・`http_request` などのカードは `has_read` で前のまま。「常に許可」の鍵は `host_read:<行>:app:<鍵>` のまま、別の行の鍵は何も通さない (試験) |
| `transcript_append` に残すもの | 答えのターンの `tool` メッセージは、カードを作らずに動いた道具の結果や、ビルトインの読み取りのカードと同じく、結果の本文を含めて返す (呼び手が次のターンの `messages` で返す、既存の決め)。画像は読めない行では付けないので残らない。利用者の添付の「言葉だけ残す」決まりは、利用者が上げたファイルの本文のことで、道具の結果には及ばない |
| 別の利用者・別の会話・別のカード | 結果は `(uid, operation_id)` のカードに結び付く。別の利用者の押下は何も動かさず、別のカードの結果は混ざらない。試験 `an_approved_read_is_its_own_cards_and_its_own_users` |
| 引数 | 動くのは保存したカードの引数のまま (`decision` は引数を運べない、FX1 のまま)。試験は、カードの引数でアプリが呼ばれる順を見る |
| 画像 | 画像を読まない行・許さない配備には付けない。付けるのは行が読むときだけで、カードが名指した行のモデルにだけ渡す (前のまま) |

## 試験

| 試験 | 見るもの |
| --- | --- |
| `host-contract` `an_approved_answer_keeps_the_words_for_the_model_beside_the_screens_fields` | `data` があっても `content`・`summary`・`sources` が残る。`data` の欄は画面のまま。空の本文は欄だけ。失敗・形違いは誤り |
| `harness` `an_approved_read_of_an_apps_tool_tells_the_model_what_it_read` | **この不具合そのもの。** 承認した読むツールの結果の本文が、確認なしの道と同じ形でモデルの次のメッセージに載る。押す前は何も読まない。カードの引数で動く。1 回だけ載る。画面だけの欄は載らない。次の要求は 1 回 (繰り返しのカードが出ない) |
| `harness` `a_read_the_policy_lets_through_is_the_call_it_would_be_with_no_card` | フルアクセスと「常に許可」の読み取りは、確認なしの道と同じ結果をモデルと画面に渡し、「確認待ち」と言わない。別の行の鍵は通さない |
| `harness` `an_approved_read_of_an_apps_tool_is_held_to_a_reads_limit` | 上限と、切ったことを言う一文 |
| `harness` `a_card_run_inside_the_turn_is_held_to_the_limit_of_its_kind` | その場で動いたカードの上限 (読む種類と、そうでない種類) |
| `harness` `an_approved_read_is_its_own_cards_and_its_own_users` | カードごと・利用者ごとの結果 |
| `harness` `a_picture_of_an_apps_tool_goes_to_a_row_that_reads_pictures_only` | 4 通り (確認の有無 × 画像を読む行・読まない行)。読まない行は文で言い、ターンが続く。カードの続きのターンも |
| `harness` `with_handed_files` の既存の試験 | 渡したファイルの行は本文のあと、`data` は画面のまま |
| `server` `the_frames_are_not_sent_to_a_row_that_reads_no_pictures` | **不具合 4 そのもの。** 画像を読まない行に `video_frames` を呼ばせると、フレームは付かず、文で言い、ターンが答えで終わる。フレームのファイルは会話に出る |

### 変異

試験が落ちることを確かめました (戻したら `touch` してから流した)。

| # | 変異 | 落ちた試験 |
| --- | --- | --- |
| M1 | `approved_outcome` が、`data` のあるとき `content` を捨てる (元の不具合) | host-contract 1 件・harness 8 件 (host-contract と別々の実行) |
| M2 | `read_context` の上限を外す | `an_approved_read_of_an_apps_tool_is_held_to_a_reads_limit` |
| M3 | カードの `result_chars` の読み取りの上限を 1,000 に | 同上・`a_card_run_inside_the_turn_is_held_to_the_limit_of_its_kind` |
| M4 | `finish_call` の画像の判断を外す | `a_picture_of_an_apps_tool_goes_to_a_row_that_reads_pictures_only`・server の `the_frames_are_not_sent_to_a_row_that_reads_no_pictures` |
| M5 | 答えのターンの画像の判断を外す | `a_picture_of_an_apps_tool_goes_to_a_row_that_reads_pictures_only` |
| M6 | 読み取りだけのカードを、通すときもカードにする | `a_read_the_policy_lets_through_is_the_call_it_would_be_with_no_card` |
| M7 | `OperationRuns::take` が、持ち主の別のカードの結果を返す (別のカードの結果が混ざる) | followup の 2 件 |
| M8 | `settle_pending_result` の本文の枠を外す | `a_card_run_inside_the_turn_is_held_to_the_limit_of_its_kind` (最初は通った: 試験を足した) |

## 確かめたこと

| コマンド | 結果 |
| --- | --- |
| `cargo test --workspace --locked --all-features --no-fail-fast` | base 75・sandbox-broker 29 (+1 ignored)・server 274 + 画像 11 + pictures 5・harness 247・host-contract 22。全部通る (前は server 273・harness 241・host-contract 21) |
| `cargo clippy --workspace --all-targets --locked --all-features -- -D warnings` | 0 件 |
| クレートごとの feature なしの `cargo check -p <クレート> --locked` (5 つ) | 通る |
| `cargo build -p ai-chat-server --release --locked` | 通る |
| `scripts/check-protocol.py` ほか (下の本文の確認のとおり) | 通る |

### 実機 (使い捨ての `ai_chat`)

release の `ai_chat` を、`unshare -Urmn --fork --pid --mount-proc` の中で、一時のポートと一時のデータで起こしました (ホストには何もマウントしない。dev のコンテナには触れていない)。AI-Router は台本 (`fakeRouter.mjs` の流儀で、画像を読まない行)。アプリは、スクリプト自身が `host_tool_call` に答える役で、読むツール `list_shelf` (`content` に本の名前・`data` に画面の欄 `raw`・`file_count`) と `show_cover` (画像を付ける) を渡します。12 項目が通りました。

- 読むツールはカードになってターンが待つ。押す前にアプリは呼ばれない。承認でアプリが保存した引数 (`/本棚`) で `execute` され、モデルへの次の要求に本の名前 (吾輩は猫である・坊っちゃん) があり、画面だけの欄 (`SCREEN-ONLY`) は無い。ターンは答えで終わる。
- `approval_mode: full` はカードを作らず、モデルが本の名前を読む。
- `show_cover` (画像付き) は、確認の有無どちらでも、モデルの要求に画像が付かず「画像を読めない」の一文が付き、ターンが答えで終わる。
- サーバーのログに `ERROR` が無い。

## 見られなかったもの

- **`ai-chat-dev`・`rag-system-dev` での確かめ。** どちらにも触れていません。RAG-System の `list_files`・`read_file` が、実際にこの直しで届くことは、`ai-chat-dev` を作り直して見ます (親の指示)。RAG-System の読むツールの `Done` の形 (`content` と `data.raw`) は、S4 の記録と同じ形の代役で見ました。
- **本物のモデルで、画像を読めない行の `video_frames` が、続きを答えること。** 台本のモデルで、文が届き、ターンが続くところまでを見ています。
- **画像を読める行で、フレームが実際に画像として届くこと。** サーバーの試験 (`ffmpeg_converts_and_cuts_frames_into_the_holders_files`) で `/9j/` が要求に載るところまでです。
- **`view_image` の画像を読めない行での実機。** `finish_call` の同じ 1 か所を通るので、試験は `video_frames` とアプリの道具で見ています。
- **「確認の道では同じカードが繰り返し出る」の本物のモデルでの再現。** 結果が届けば止まるはずで、台本では要求が 1 回で済むことを見ました。`qwen3:1.7b` での確かめは、`ai-chat-dev` を作り直してからです。

## 気づいたこと

- カードをその場で動かした結果の本文は、結果の行と `operation_result.context` の 2 か所に載ります (ビルトインの読み取りのカードでも前から)。それぞれが上限の中なので予算の破れではありませんが、同じ本文が 2 度モデルに行きます。直していません (文脈を減らす別の直し)。
- 調査の文書にある、`run_code` の説明に残るフォルダのパスの話・`media_transcript` の失敗の理由・止まらないターン・見失ったターン、は、この直しの範囲の外で、そのままです。調査の文書は `done/` に移しましたが、これらの軽い項目は、この PR では直していません。
