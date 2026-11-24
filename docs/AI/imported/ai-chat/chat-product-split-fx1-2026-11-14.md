# 承認した `run_code` のカードが会話のファイルを読めない不具合を直した (FX1、2026-11-14)

> **写し** (2026-11-24、Issue #1): `sskrc/ai-chat` の `docs/AI/prs/chat-product-split-fx1-2026-11-14.md` (main 1e2797ba)。このリポジトリのコードがこの名前で指すので、元のリポジトリを廃止しても読めるように取り込んだ。中の名前・パス・「このリポジトリ」は、書いた日の `ai-chat` のもの。相対リンクは元のリポジトリの中を指すので、リンクを外して行き先を文字で添えた。


chat-product-split-i2-2026-11-14.md (`chat-product-split-i2-2026-11-14.md`) の「動かなかったもの」の 1 と、「気づいたこと」の 1〜3 を直した記録です。方針は AI-Router (`sskrc/ai-router`) の [chat-product-split-2026-11-07.md](https://github.com/sskrc/ai-router/blob/main/docs/AI/plan/open/chat-product-split-2026-11-07.md)。利用者の方針 (2026-11-13) に従い、互換・旧名・移行のコードは書いていません。

## 不具合

`input_files: ["chat:<id>"]` を書いた `run_code` は、読み取りを確かめる接続 (`confirm_reads`。AI-Router の接続の既定) ではカード (`kind: read_tool`) になります。そのカードを承認すると、続きのターンの `operation_done` が `failed` で、文は「chat:<id> はこの会話のファイルではありません」でした。確認を省く側 (`approval_mode: full`) は、同じ呼び出しが通って図ができます。

1 件ずつ確かめる安全な側のほうが、できることが少なかった、という不具合です。RAG-System の S4 (置き場の CSV を会話のファイルにして `run_code` で図にする) は、確認の道では通りませんでした。

## 原因

承認したカードを動かす道が、会話を渡していませんでした。

- `server/src/turns/run.rs` の `run_approved` は、`execute_pending_operation_in(ctx, uid, &taken.operation, None)` と呼んでいました。最後の引数は「カードが作ったものを置く会話のメッセージ」(`FileTo`) で、承認の道では無しでした。
- `harness/src/approval.rs` の `execute_read_tool_operation` は、`dispatch_tool` の `turn` に `None` を渡していました。
- `run_code` は `turn` の会話で `chat:<id>` を探します (`chat_lookup::resolve` → `ai_host_contract::chat_files::resolve_chat_file`)。会話が無い呼び出しは、まだメッセージに付いていないアップロード (`staged`) しか読めない決まりです。チャットサーバーの `TurnFiles::find` は持ち主のファイルを「このターンの会話にある」と答えるので、`session != Some(owner_session)` に当たって断られていました。

同じ原因で、承認の道には欠けているものがほかに 2 つありました。

- **図が会話のファイルにならない。** `run_code` の出力は `store_outputs` が `turn` の下に置きます。`turn` が無いと何も置かず、図は捨てられていました。
- **モデルに画像が渡らない。** 道具がモデルに見せる画像 (`ToolResult::llm_images`: `run_code` の図の写し・`view_image` の写し) は、承認の道では結果の文だけを運ぶので、落ちていました。元のコードの注記「画像 N 枚は、確認待ちの経路ではモデルに渡せません」は `ToolResult::images` (画面に出す画像の行) を数えていて、チャットの読み取りの道具はこの欄を使わないので、注記は出ないまま画像だけが消えていました。

## 直し

承認したカードは、**答えのターンの会話の中で**動かします。カードの呼び出しが、カードを出したターンで動いたときと同じ扱いです。

| 場所 | 変えたこと |
| --- | --- |
| `harness/src/dispatch.rs` | `execute_pending_operation_in` の最後の引数を、置き先 (`Option<&FileTo>`) から会話 (`Option<&TurnRecord>`) に替えた。読み取りのカードには会話をそのまま渡し、MCP のカードにはそこから置き先を作る。返す型を `CardRun { outcome, images }` にした (画像は、画面とトレースへ行く `outcome` と分けて運ぶ) |
| `harness/src/approval.rs` | `execute_read_tool_operation` が会話を受けて `dispatch_tool` に渡す。道具の `llm_images` を `CardRun::images` で返す。効いていなかった注記は消した。`settle_pending_result` も会話を受ける (ターンの中でカードを動かす道。呼び手は `AgentLoop::finish_call` の 1 つ) |
| `harness/src/followup.rs` | `OperationRun::Executed` に `images` を足した。`operation_followup` は、承認して動いたカードの画像を、結果の `tool` メッセージの `images` に載せる (ターンの中の道具の結果 `tool_result_message` と同じ形)。文にも「画像が N 件添付されています」と書く。`OperationRun::of_card` を足し、サーバーと試験の土台が同じ関数で記録を作る |
| `server/src/turns/run.rs` | `run_approved` が、答えのターンの `TurnRecord` を渡す。ターンの会話の記録は、カードを動かす前に作る |
| `harness/src/testing.rs` | `click_card` が会話を渡す (`drive` と同じ `s1`)。別の会話で押す `click_card_in`・カードを覗く `MemoryPending::peek`・仲立ちの代役 `StandInBroker` を足した |

結果として、承認した `run_code` は、会話のファイルを読み、図を答えのターンのファイルにし (そのターンの `files` に出る)、画像を読めるモデルには図の写しを見せます。MCP のカードが作った絵と音も、同じ引数の替えで、答えのターンのファイルになります (前は置き先が無く、捨てていた。この道はサーバーの試験では見ていない: 下の「見られなかったもの」)。

## 安全の条件

読める範囲は広げていません。**承認の道が読むのは、そのターンの会話のファイルだけ**です。

**(a) 別の会話・別の利用者・別のトークンのファイルは読めない。** 持ち主の検査は 1 つの関数 (`resolve_chat_file`) のままで、承認の道もそこを通ります。

- ハーネス (会話を持つ置き場の試験 `MemoryFiles`): 別の会話のファイルを名指すカードは「この会話のファイルではありません」、別の利用者のファイルは「見つかりません」で、どちらも何も動かず、カードは戻る。カードを別の会話で押しても、会話なしで動かしても読めない。カードは持ち主の利用者しか取り出せない。
- チャットサーバー: 会話に当たるのは、ターンの持ち主 (トークンと `end_user`) のファイルです。答えのターンの `TurnFiles` は、`decisions` の要求のトークンと `end_user` から作る持ち主のもので、カードも同じ持ち主しか取り出せません (`DbPending::take`)。別の `end_user` のファイル・アプリ自身のファイル・別のトークンのファイル・無い id を名指すカードは、どれも同じ文 (`chat:<id> が見つかりません`) で `failed` になります。別の `end_user`・別のトークン・`end_user` なしの `decisions` は `404 operation_not_found` です。

**(b) 承認したカードの引数と違う引数では動かない。** 動くのは、カードを出したときにチャットサーバーが `chat.db` に保存したカードです。`decision` は id と答えだけを運び、`Decision` は知らない欄を断ります (`400 invalid_turn`)。答えのターンの `input.files` に別のファイルを書いても、実行の入力はカードのファイルだけです。

**(c) 承認のあとでファイルが差し替わらない。** カードは id を固定し、チャットのファイルは id のあるあいだ中身が変わりません。指紋 (sha256) をカードに持たせる形は取りませんでした。

- 中身が変わらない根拠: 書き換える API は無い (`POST /v1/files` はいつも新しい id)。道具が id を名指して書けるのは、自分のターンが作ったファイルと、誰も持っていない id だけ (`TurnFiles::writable`。既存の試験 `a_tool_writes_over_no_file_it_did_not_make`)。カードを出したターンは終わっているので、そのターンの「作ったファイル」の表ももう無い。
- 足した試験: カードを出したあとにファイルを消し、同じ名前で別の中身を上げ直すと、承認は「見つかりません」で `failed` になり、何も動かない (新しいファイルは別の id で、代わりには読まない)。
- 指紋を足さなかった理由: 読み取りのカードになる道具は `run_code` だけではない (サーバー自身の `view_image` などは、`TurnFiles::input` で同じ持ち主の置き場を読む)。`run_code` のカードだけに指紋を付けると、守りが道具ごとに違う形になる。id と中身の対応は置き場の 1 か所で守られているので、そこに任せた。置き場に「id のまま中身を替える」道を足すときは、この前提が崩れる (下の「親に聞きたいこと」の 1)。

**(d) 画像。** 直しました。画像は文と同じ決まりで渡ります。

- 道具は、カードが名指した行で動く (`TurnModels::resolve(chat_model_id)`)。`run_code` が図の写しを作るのは、その行が画像を読めて、機械が直接の画像入力を許すときだけ (前からの決まり)。写しは変換の子が作り直したもので、コードが書いたバイトそのものは渡さない (SD-22)。
- 続きのターンは、カードが名指した行で動くときだけ結果を受け取る (`runs_on_named_row`、SE-33)。別の行のターンには、文も画像も渡さない (「結果は渡していません」)。

## 足した試験

Rust は 10 件 (サーバー 268 → 273、ハーネス 236 → 241)、Python は 3 件 (62 → 65) です。

| 試験 | 見ること |
| --- | --- |
| `server` `turns::tests::approved::an_approved_run_code_reads_the_holders_file_and_keeps_its_figure` | 利用者のファイルを上げる → `run_code` がカードになる (カードに `chat:<id>` が見える・押す前は何も動かない) → 承認で `operation_done: executed` → 実行にファイルのバイトが渡る → モデルが結果の文と図の写しを受け取る (コードが書いたバイトは渡らない) → 図が `files` に出て、持ち主だけが読める → 同じカードは 2 度動かない |
| 同 `…_reads_nobody_elses_file` | 別の `end_user`・アプリ自身・別のトークン・無い id のファイルを名指すカードは同じ文で `failed`、何も動かず、中身はモデルに届かない。別の持ち主の `decisions` は 404 |
| 同 `…_runs_the_card_as_it_was_shown` | `decision` に引数を足すと 400。答えのターンの `input.files` は実行の入力にならない |
| 同 `…_reads_the_file_the_card_named_or_none` | カードのあとに消して同じ名前で上げ直すと `failed` で、新しいファイルを代わりに読まない |
| `harness` `approval::approved_run_code_tests` の 3 件 | 会話のファイルを読んで動く・別の会話と別の利用者のファイルは読まない (会話なしでも)・動くのは保存したカード |
| `harness` `followup::tests::the_pictures_of_an_approved_read_go_to_the_row_the_card_named` | 画像は名指した行の `tool` メッセージに載り、別の行には文も画像も渡らない |

`run_code` の入れ物は起こしていません。仲立ちの代役 (`ai_harness::testing::StandInBroker`) が、仲立ちの socket と同じ言葉 (`sandbox-broker/src/wire.rs`) で実行を受け、渡されたコードと入力を覚え、入力の名前と中身を標準出力に、決めたファイルを出力に返します。封じ込めそのものの試験は、前からある `code_sandbox_tests.rs` (root・docker・gVisor が要る) です。

**試験は直しの後に書きました。** 先に落ちることは、直しを元に戻す変異で確かめました: `run_approved` の引数を元の `None` に戻すと、サーバーの 4 件のうち 3 件が落ちます (残りの 1 件は「消したファイルは見つからない」で、会話なしでも同じ文になる)。

## 変異

直した所ごとに、変異を入れて試験が落ちることを見ました (23 個、全部落ちた)。戻したあとは `touch` してから流し直しています。

| 所 | 変異 | 落ちた試験 |
| --- | --- | --- |
| 承認の道 (8) | `run_approved` が会話を渡さない (元の不具合) | サーバーの 3 件 |
| | `execute_read_tool_operation` が `dispatch_tool` に会話を渡さない | ハーネスの 3 件 |
| | `resolve_chat_file` の会話の検査を外す | ハーネスの「別の会話」 |
| | 置き場の `get_now` が持ち主を見ない | サーバーの 2 件 |
| | 別の行でも画像を消さない | ハーネスの画像の試験 |
| | `CardRun` に画像を入れない / `OperationRun` に画像を写さない (2 個) | サーバーの 1 件 |
| | `Decision` が知らない欄を受ける | サーバーの「引数」 |
| `vendor/` のモード (6) | インストーラが `--readable` を付けない・束に掛けない・上のディレクトリに掛けない・ファイルの印に掛けない・書き込みも許す・木の根に掛ける | Python の 3 件のどれか |
| favicon (4) | 道を消す・無いときに 404 を返す・`/v1/admin/favicon.ico` も無認証にする・別のファイルを返す | サーバーの 1 件 |
| 空の応答 (5) | 何度でも差し戻す・最後のステップでも差し戻す・空白だけの応答を見ない・読み込んでいない道具を言わない・差し戻さない | ハーネスの 1 件 |

## ついでに直したもの

### (a) `umask 077` の殻から `--dev` を流すと、ビルドが `vendor/` を読めない

`--dev` は資産をホストの木の `vendor/` に展開し、コンテナのビルドの利用者 (`ai-chat-dev-build`) が、マウント越しに「その他」として読みます。殻の umask が 077 だと、展開が作るディレクトリが 0700 になり、ビルドが最初の `Cargo.toml` で止まっていました (ファイルのモードは tar のものなので 0644 のまま。読めなかったのはディレクトリ)。

- `scripts/assets-dist.py` の `unpack` に `--readable` を足しました。manifest が置いたもの (束のディレクトリの中の全部・1 つのファイルとその印・木の根からそこまでのディレクトリ) を、誰でも読める (ディレクトリと実行ファイルは入れる) モードにします。書き込みは足しません。
- **既に置いてあるものにも掛けます。** 束は印 (sha256) が合えば展開し直さないので、前に 077 で展開した木は、展開のときにだけ直す形では直りません。
- `setup/host/50-payload.sh` の dev の展開が `--readable` を付けます。本番の形 (木を tar で送り、コンテナの中で root が展開する) は変えていません。
- **秘密には掛けません。** 触るのは manifest の `dir`・`path` の下と、そこまでのディレクトリだけです。試験は、隣の `*.secrets.env` (0600)・manifest が名指さないディレクトリ (0700)・キャッシュのディレクトリ (0700) が変わらないことを見ます。
- `assets-dist.py` は AI-Router のものの写しで、`--readable` はこのリポジトリだけの差になりました (ファイルの頭に書いた。下の「親に聞きたいこと」の 2)。

### (b) 管理画面を開くと、favicon の 401 が `WARN … no_token` で 1 行出る

ブラウザは、ページと一緒に `/favicon.ico` をトークン無しで尋ねます。この道は画面のものではなかったので、トークンの層が 401 にし、断ったトークンとして記録と数 (相手のアドレスごと。多いとその 1 分は見てもらえない) に入れていました。

- `server/src/admin_ui.rs` の画面の道に `GET /favicon.ico` を足しました。画面のファイルと同じ扱いで、ビルドに `favicon.ico` があればそれを、無ければ 204 を返します。トークンの層を通らないので、記録にも数にも入りません。
- **認証の入口は変えていません。** 道が有るのは `[server] admin_ui_dir` を書いたときだけ (無ければ今までどおり 401)。`/v1/admin/…`・`/v1/files/…`・ほかの知らない道 (`/favicon.png`・`/robots.txt`) は、今までどおりトークンを求めて数えます (試験が見る)。
- 画面のページは変えていません (アイコンは足していない)。

### (c) モデルが、まだ読み込んでいない道具を呼ぶと、ターンが空の答えの `done` で終わる

実物を読むと、道は 2 つありました。

- **呼び出しがチャットサーバーに届くとき**は、前から正しく扱っています。`ToolSet::check` が定義を読み込み、「定義を読み込みました。もう一度呼んでください」を道具の誤り (やり直せる) で返します。
- **I2 で見たのは、呼び出しが届かない場合**でした。小さいモデルと Ollama が、定義を渡していない道具の呼び出しを捨て、AI-Router の答えは本文も呼び出しも無い空の応答です。ループは、呼び出しの無い応答を答えとして受け取るので、空の答えの `done` になっていました。

届いていない呼び出しの名前は分からないので、「その道具はまだ読み込まれていない」とは言えません。そこで、**空の応答 (空白だけも) を答えにせず、1 回だけ差し戻します** (`AgentLoop::answer_or_reprompt`、`loop_support::empty_reply_reprompt`)。モデルには、いま呼べる道具・定義をまだ読み込んでいない道具の名前・それは先に `tool_search` で読み込むこと・道具が要らないなら本文で答えること、を伝えます。

- 1 ターンに 1 回だけです。最後のステップでは差し戻しません (答えるステップが残らない)。2 回目の空の応答は、今までどおり受け取ります。
- `loop_guard` (同じ呼び出しの繰り返しの番) は、失敗した呼び出しの署名を数えるもので、呼び出しの無い応答は通りません。ほかの差し戻し (やり直せる誤りの後・やり残し・聞き返すだけの答え) は条件が合うときに先に効き、空の応答の差し戻しはその後です。
- 安全には関わりません (道具も読み取りも増えない)。空の応答のたびに、モデルの呼び出しが 1 回増えます。
- 2 回続けて空だったターンを誤りで終えるかどうかは、決めていません (下の「親に聞きたいこと」の 3)。

## 確かめたこと

| コマンド | 結果 |
| --- | --- |
| `cargo test --workspace --locked --all-features --no-fail-fast` | base 75・sandbox-broker 29 (+1 ignored)・server 273 + 画像 11 + pictures 5・harness 241・host-contract 21。全部通る |
| `cargo clippy --workspace --all-targets --no-deps --locked --all-features -- -D warnings` | 0 件 |
| クレートごとの feature なしの `cargo check -p <クレート> --locked` (5 つ) | 通る |
| `cargo build -p ai-chat-server --release --locked` | 通る |
| `python3 -m unittest discover -s scripts/tests` | 65 件通る |
| `scripts/check-shell.sh`・`python3 -P scripts/check-doc-links.py`・`check-code-doc-refs.py`・`check-protocol.py` | 通る |

画面 (chat-ui・SDK) には触れていません。

### 実機 (使い捨ての `ai_chat`)

release の `ai_chat` を、`unshare -Urmn --fork --pid --mount-proc` の中で、一時のポートと一時のデータで起こしました (ホストには何もマウントしない。dev のコンテナには触れていない)。AI-Router は台本 (`apps/example-minimal-chat/check/fakeRouter.mjs` の流儀: `/v1/capabilities` と Anthropic の形の `/v1/messages` の流れ)、仲立ちは socket の言葉を話す代役です。20 項目が通りました。

- `run_code` が出る (代役が「走らせられる」と答えた)。
- CSV を上げる → ターンがカード (`read_tool`) で止まる → 押す前は何も動かない → 承認で `operation_done: executed` → 実行に CSV のバイトが渡る → モデルが「渡したファイル: sales.csv (20 bytes)」を読む → `files` に `chart.png` → 持ち主が `attachment` で取れ、別の利用者は 404 → 続きの答えで `done`。
- 別の利用者のファイルを名指すカードは、承認しても「見つかりません」で何も動かない。引数を足した `decision` は 400。別の利用者の `decisions` は 404。
- 空の応答の次に答えが来る (モデルへの 2 回目の要求に、差し戻しの文と `tool_search`・`run_code` の名前がある)。
- トークン無しの `GET /favicon.ico` は 204 で、ログに `refused for its token` が出ない。そのあとのトークン無しの `/v1/admin/tokens` は 401 で、ログに出る。
- ログの `ERROR` は 1 行 (`the converter user ai-chat-convert does not exist`)。名前空間の中の root に変換の利用者が無いためで、この確かめの環境のものです。

## 見られなかったもの

- **`run_code` の本物の実行 (gVisor の入れ物) を、承認の道で通すこと。** root と docker が要るので、試験も実機も仲立ちの代役です。代役は「入力のバイトが仲立ちに渡る」「出力がファイルになる」までを見ます。入れ物の中で pandas が CSV を読んで図を書くことは、確認を省く側で I2 が見たものと同じ道 (`run_python`) で、承認の道に固有の部分は無いと読んでいます。
- **`ai-chat-dev`・`rag-system-dev` での確かめ。** どちらにも触れていません。dev の release は作り直していないので、RAG-System の S4 を確認の道で見るには、`ai-chat-dev` をこのコミットから作り直します。
- **本物のモデルで、図の写しが画像として届くこと。** 台本のモデルは画像を読まない行にしました (名前空間の中では、画像の写しの子が変換の利用者になれない)。画像が `tool` メッセージの `images` に載ることは、サーバーの試験 (画像を読む行と、写しを作る代役) で見ています。AI-Router がそれを行の形に直すところは、ターンの中の道具の結果と同じ形 (`images` の付いた `tool` メッセージ) なので、同じ道です。
- **承認した MCP のカードの絵と音が、答えのターンのファイルになること。** 引数の替えで置き先が渡るようになりましたが、サーバーの道を通す試験は足していません。置き先を渡したときの `execute_mcp_operation` の試験は前からあります (`mcp.rs`)。
- **空の応答の差し戻しが、`qwen3:1.7b` で道具の呼び出しにつながるか。** 台本のモデルでしか見ていません。
- **本物の LXD での `--dev` を `umask 077` で流すこと。** Python の試験が、077 の殻で `unpack --readable` を流してモードを見るところまでです。
- **本物のブラウザで管理画面を開くこと。** `GET /favicon.ico` を直に呼んで見ました。

## 親に聞きたいこと

1. **差し替えの守りは、id の固定と「id のまま中身は変わらない」置き場の決まりに任せました** (上の (c))。カードに中身の指紋を持たせ、実行のときに照らす形にも直せます。その場合は、読み取りのカードになる道具の全部 (`run_code` の入力と、サーバー自身の `view_image`・`video_frames`・`media_transcript` など) を同じ形にするのがよいので、範囲が広がります。要るなら別の段にします。
2. **`assets-dist.py` の `--readable` は、AI-Router と RAG-System の写しには無い差になりました。** AI-Router の `--dev` も、同じ形 (ホストの木に `vendor/` を展開してマウントする) なら同じ不具合を持つはずです。そちらは見ていません。
3. **空の応答が 2 回続いたターンは、今までどおり空の答えの `done` で終わります。** 誤り (`turn_end: failed`) で終えるほうが正直ですが、ターンの終わり方の意味が変わり、画面とアプリの扱いに関わるので、決めずに残しました。
4. **承認の道の `tool` メッセージの画像は、`transcript_append` にも載ります** (ターンの中の道具の結果と同じ)。アプリが会話に持ち続ける量が増えます。利用者の添付の画像は「言葉だけを残す」決まりなので、道具の結果もそちらに揃えるかどうかは、ターンの中の道も含めた別の判断です。
