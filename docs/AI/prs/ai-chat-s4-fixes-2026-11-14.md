# S4 の実機で見つかった不具合のうち、RAG-System の側のものを直した (FX3、2026-11-14)

調査は [ai-chat-dev-s4-findings-2026-11-14.md](../research/done/ai-chat-dev-s4-findings-2026-11-14.md) (チャットサーバーへつなぎ替えたチャットを dev の実機で確かめた記録 [ai-chat-dev-s4-2026-11-14.md](ai-chat-dev-s4-2026-11-14.md) から出た 5 つと軽いもの)、前の段は [ai-chat-turns-s3-2026-11-13.md](ai-chat-turns-s3-2026-11-13.md) です。仕事の一覧と進みは [ai-chat-s4-fixes-2026-11-14.md](../plan/done/ai-chat-s4-fixes-2026-11-14.md)。互換・旧名・移行のコードは書いていません (利用者の方針、2026-11-13)。

**ai-chat の側の不具合 (調査の 1 と 4、`media_transcript` の理由、`run_code` の説明) は別の子が ai-chat で直しています**。残りは [ai-chat-dev-s4-findings-remaining-2026-11-14.md](../research/open/ai-chat-dev-s4-findings-remaining-2026-11-14.md) に分けました。dev のコンテナには触っていません (反映は親が指示する)。

| # | 不具合 | 直し |
| --- | --- | --- |
| 2 | `save_chat_files` のカードは実行できない (`400 files is required`) | カードの引数を呼び出しの引数にし、`preview` が決めたもの (フォルダと各ファイル) を印が持つ計画に移した |
| 5 | `rag-backend` の再起動で、走っていたターンが消え、チャットサーバー側は走り続ける | 走っているターンを SQLite に残し、起動時に行へ「中断」を書き、チャットサーバーの `stop` を送る |
| 3 | dev の Vite でチャットのタブが開かない | `optimizeDeps` で `@sskrc/chat-ui`・`@sskrc/ui-kit` を除き、その依存を `include` に書いた |
| 4 | `check-code-doc-refs.py` が HEAD で落ちる | ai-chat の文書の名指しから `docs/` を外した |
| 軽 | `search` の訳・`run_code` の規則・音声の無い動画・「常に許可」の鍵 | 下の「軽いもの」 |

## 2. `save_chat_files` のカード (調査の 2)

**原因 (実物で確かめた)**: `save_chat_files_pending` は、カードの引数 (`pending_operation` の第 2 引数) に `{parent_path, files}` を入れていた。カードを承認すると、画面は保存したカードの `arguments` を、チャットサーバーの `decisions` の道ではチャットサーバーが覚えた**呼び出しの引数** (`{ids, parent_path?}`) を持って `operation_of` を呼ぶ。`execute_save_chat_files` は引数の `files` を読むので、`ids` しか無い操作は `files is required` になった。S3 のレビューの M2 の `Issued` は、操作を**印・ツール・引数が同じ**ときだけ 1 度動かす。カードの引数を `preview` で作り替えると、`Execute` が持つ呼び出しの引数と合わず、`Issued` が断る。ほかの変える道具は呼び出しの引数をそのままカードに入れているので通っていた (`preview` が引数を作り替える道具は、ほかに `write_file` だけ。こちらは別名の引数 `path` を `target` に直すが、実行側が別名も読むので通る。試験で固めた)。

**直し**: 道具の引数と、`preview` が決めたものを分けた。

- カードの `arguments` は呼び出しの引数のまま (`save_chat_files_pending`)。`Issued` の「同じ引数」が保たれる。
- `preview` が決めたもの (フォルダの path、各ファイルを、このサーバーが覚えている id で) は、カードの**計画** `create_plan` にした。`operation_ref` は計画を印に入れて固定する (`operation_ref` の鍵に `create_plan` がもともと入っていた。書く側は `write_file` だけだった)。
- `execute_save_chat_files` は計画だけを読む。計画の無い操作 (別の道具の印・作り話の印) は何も保存せず、最終の失敗 (「確認待ち操作ではありません」) を返す。フォルダは実行のときもう一度解決し、書ける人かを確かめる (前のまま)。

**安全の条件 (M2 を弱めていない)**: 作り話の印・別の引数・別の道具・2 度目は、前と同じく動かない (`a_card_of_save_chat_files_saves_what_it_showed`: 別のファイルの id を持つ `Execute` と、同じ印の 2 度目は `failed`、フォルダに入るのは 1 部ずつ)。計画は印 (サーバーが作り、チャットサーバーが覚えるだけ) の中にあるので、画面にも呼び出しの引数にも計画は無い: 利用者やモデルが `files` を書き込んで別のファイルを保存させることはできない。ほかの利用者の添付の id は、実行のとき持ち主として引き直す (前のまま)。

## 5. 再起動をまたぐターン (調査の 5)

**原因**: ターンはチャットサーバーで走り、読み手が去っても止まらない。`rag-backend` が落ちると、読み手 (このプロセス) も、チャットサーバーが答えを待つ自分のツールも失われる。起動時の掃除 (`sweep_orphan_streaming`) は行を `stopped` にするだけで、チャットサーバーには何も言わない。行は空のまま・理由も出ない。チャットサーバーのターンは、モデルが終わるまで (約 1 分) 走って、利用者ごとの同時数 (`concurrency_per_user` 2) と資源を食う。

**判断: 続けず、止める (a)**。チャットのつなぎ直し (`GET /v1/turns/{id}/stream?after=`、ai-chat の `chat-protocol.md` 3.3) は、チャットサーバー側は再起動後の新しい短いトークンでも許す。しかし続けるのに要るものはこのプロセスのメモリにしか無かった: `Issued` (出した確認待ちの印)・プレビューの控え・画面が描いた言葉の台帳・開いた行の記録・待っていた自分のツールの呼び出し。ログから組み直すと、利用者が見ていない出来事で会話を書き、答えの付いていない呼び出しを新しい呼び出しと区別できないまま自分のツールをもう一度動かす (ファイルの変更を含む) ことになる。承認待ちのカードは SQLite に残る既存の設計 (`ai_chat_pending_operations`) で再起動をまたぐが、それはターンが**終わって**カードが出ている場合で、走っている途中のターンとは別。だから、走っていたターンは止めて、利用者に「中断された」と見せ、もう一度送ってもらう。

**直し**:

- 表 `ai_chat_running_turns` (`turn_id`・`owner_uid`・`message_id`・`started_at`、`schema/metadata.sql`)。ターンを始めた (`stream` を得た) ときに書き (`begin_running_turn`)、行を開いたら答えの行の id を付け (`attach_running_turn`)、ストリームが終わったら消す (`end_running_turn`)。承認の続き (`decide`) は同じターンの id なので置き換える。
- 起動前 (`app::startup::before_serving`): `sweep_orphan_streaming(RESTART_NOTE)` が、表に残るターンの答えの行 (カードの続きは `complete` の行に書くので、`streaming` でなく表で見つける) と、`streaming` のまま残った行を `stopped` にし、「(エラー: サーバーが再起動したため、このターンは中断されました。もう一度送ってください)」を、あった言葉の後ろに足す。
- 起動後の作業 `chat-interrupted-turns` (`Once`、`ai_chat/interrupted.rs`): **API が待ち受ける前に**表を読んだ一覧 (`turns_left_running`、新しいプロセスが始めるターンを止めないため) の各ターンに、持ち主の短いトークンを作り直して `stop` を送り、済んだら表から消す。チャットサーバーが知らないターン (終わった・期限切れ・持ち主違い) は消す。つながらない間は 10 秒おきに 12 回まで試し、だめなら警告を出して消す (チャットサーバーはモデルが終わると自分で終える)。チャットサーバーが設定から外れていれば何もせず消す。

**注意**: スキーマが 1 つ増えたので、既存の DB は `SchemaMismatch` で開けない。dev の DB は行を写して作り直す必要がある (記憶 `db-redesign-no-legacy`)。

## 3. dev の Vite でチャットのタブが開かない (調査の 3)

**再現**: `~/rag-s2-verify` の写しで `vite --port 28911` を起こし、headless Chrome で `/chat` を開くと、調査と同じ `style-to-js … does not provide an export named 'default'` と `[ErrorBoundary:tab:chat]`。

**原因は 2 つ重なっていた**。

1. **見当どおり**: `react-markdown` などを読むのは `@sskrc/ui-kit` の原本で、アプリの依存ではない。`node_modules` に入ったパッケージの中の import は Vite が先に束ねないので、CommonJS の `style-to-js` がそのままブラウザへ出る。
2. **直すと次が出た**: `useChatHost must be used within a ChatHostContext.Provider`。Vite は、アプリが import する `@sskrc/chat-ui/chatHost` を別の依存として束ねる (サブパスごとに 1 つ)。一方 `@sskrc/chat-ui` の中のファイルは `./chatHost` を相対で読み、束ねていない原本を得る。`chatHost.ts` が 2 つ、`ChatHostContext` が 2 つになる。

**直し** (`apps/frontend-web/vite.config.ts`、`optimizeDeps`): `@sskrc/chat-ui`・`@sskrc/ui-kit` を `exclude` に (原本のまま 1 つだけ配る) し、2 つのパッケージの依存のうちアプリが持たないもの (`react-markdown`・`remark-*`・`rehype-*`・`highlight.js/lib/common`・`plantuml-encoder`・`abcjs`) を `include` に `@sskrc/ui-kit > react-markdown` の形で書いた (その依存を、そのパッケージの入れ方で解く)。試験 `src/__tests__/devPrebundle.test.ts` が、2 つが `exclude` にあること、パッケージが依存を増やしたら `include` にも書くことを見る。本番のビルド (rollup) は元から開き、`vite build` も通る。

**確かめたこと**: 直した後、headless Chrome で `/chat` を開くと、コンソールに誤りは無く、入力欄 (`何でもどうぞ`) が出る。`/`・`/settings`・`/photos` も誤り 0 件。ホストの dev (`rag-system-dev`) には触っていない。実機の dev に入れるのは親の指示で (`dev-env-drift-on-deploy`)。

## 4. `check-code-doc-refs.py` が HEAD で落ちる (調査の気づき)

**原因**: S3 で足した `apps/backend-rs/src/ai_chat/` と `services/chat_server/` のコメント 11 件が `docs/chat-protocol.md` を指すが、その文書は ai-chat のリポジトリのもの。この検査は `docs/...` の名前をこのリポジトリのものとして探す。**直し**: コメントを「ai-chat's `chat-protocol.md`」(別のリポジトリの文書は `docs/` を付けず、ファイル名だけ) に直し、検査の説明にその決めを書いた。

## 軽いもの

- **種類 `search` の訳** (調査の軽い 1): `settings.aiBackends.router.kinds.search` を ja「Web 検索」・en「Web search」に。試験 `AiRouterPart.test.tsx` に「どちらの言葉も、router の 12 種類全部の名前を持つ」を足した。種類の一覧のコメント (`AiRouterServiceStatus` と生成した型) に `search` を足した。
- **`run_code` の規則** (調査の軽い 4): 道具の説明 (`input_files` を「`/` から始まる path」と説明する) は **ai-chat の `harness/src/schema.rs`** のもので、RAG-System は直さない (残りの文書に送った)。RAG-System が足す規則 (`chat_turn.rs` の `base_rules`) の「ファイル引数には必ず `/` から始まる仮想パス」が、`run_code` の入力にまで読めるので、「このアプリのファイルの道具の」と範囲を絞り、「`run_code` やメディアの道具の入力は会話のファイル (`chat:<id>`)・フォルダのファイルは先に `copy_to_chat`」を足した。
- **音声の無い動画** (調査の軽い 3): `media_transcript` の失敗の文 (「AI-Router でできませんでした (upstream_error)」) は ai-chat のもの (残りの文書)。RAG-System が会話のファイルを `read_file` で読んだときの案内 (`chat_files::media_pointer`) が、ffprobe で音声が無いと分かった動画に「音声がありません」「`video_frames` で場面を見る」と言うようにした (ストレージのファイルの案内は前から「音声なし」と言っていた)。
- **「常に許可」の鍵** (調査の軽い 7): 意図どおりで、直さない。`write_file`・`edit_file_replace` は `approval: Always` (毎回カード) で `reads: true` (本文を読み、差分を出す・外すと原文を引く)。チャットサーバーは `reads: true` の道具の鍵を `host_read:<行>:app:<名前>` にし、許可は許した**行の間だけ**効く (ai-chat の `chat-protocol.md`)。読まない道具の `host:app:<名前>` (全モデル) より**狭い**。広い許可にはならない。許しても、確認待ちの検査 (読んでから編集・読んだ後に変わっていない・バックアップ・既存ファイルは `overwrite=true`) は `Preview` と `Execute` で毎回通る (`safety.rs`) ので、`ai-edit-tool-safety` の決めは弱まらない。モデルを替えると聞き直すのが、副作用。`fs_host` の試験に `write_file` の (Always, reads) を固定した。

## 試験と変異

| 直し | 足した試験 | 変異 (落ちた) |
| --- | --- | --- |
| 2 | `ai_chat::chat_turn_tests::a_card_of_save_chat_files_saves_what_it_showed` (クリック・チャットサーバーの `Execute`・別の id の印・2 度目)・`ai_chat::fs_host::tests::the_click_runs_with_the_arguments_of_the_call` | (1) カードの引数を作り替えに戻す・(2) 計画のフォルダを読まず `/`・(3) `operation_ref` の鍵から `create_plan` を外す・(4) `Issued::take` の引数の比較を外す |
| 5 | `a_running_turn_is_on_the_record_until_its_stream_ends`・`a_restart_stops_the_turn_it_cut_off`・`a_turn_that_cannot_be_stopped_is_given_up_on`・store の `a_restart_marks_the_message_a_running_turn_was_writing` (`a_crash_leaves_no_message_streaming_for_ever` は注意の引数を足した) | (1) 表への記録を外す・(2) 終わりの削除を外す・(3) 行の id を付けるのを外す (最初は生き残り、試験に「`complete` の行を表で見つける」を足して落ちるようにした)・(4) 止めた後の表からの削除を外す・(5) 起動前の一覧を空にする・(6) 掃除の表で見つける文を殺す・(7) 注意を足さない |
| 3 | `devPrebundle.test.ts` (3) | (1) `react-markdown` を `include` から外す・(2) `@sskrc/chat-ui` を `exclude` から外す・(3) `abcjs` を外す |
| 軽 | `AiRouterPart.test.tsx` の訳・`the_rules_send_a_folders_file_to_run_code_through_copy_to_chat`・`a_video_without_sound_is_not_sent_to_the_transcript`・`write_file` の事実 | 音声の判定を逆に・規則の `copy_to_chat` を別の語に・`reads` から `EditsText` を外す |

(`lib.rs` の `FILES` の一覧 (チャットのサーバー側のファイル) に `interrupted` を足した。)

検証: 結果は記録の最後の「検証」に。

## 見られなかったもの

- 実機の dev での、再起動をまたぐターンの停止と、`save_chat_files` のカードの承認 (dev のコンテナには触らない決め)。`stop` がチャットサーバーに届くところまでは、チャットサーバーの代役 (`fake_chat_server`、停止したターンの id を記録する) で見た。
- 別のチャットサーバーの版 (ai-chat の `stop` が、利用者の新しい短いトークンを同じ持ち主として受けるか) は、`chat-protocol.md` の取り決め (「続きの `stream`・`host-results`・`stop` には、同じ利用者の新しい短いトークンを使えます」) を信じた。実物では見ていない。
- ホストの dev の Vite は起こし直していない (`~/rag-s2-verify` の写しで確かめた)。`@sskrc/ui-kit`・`@sskrc/chat-ui` の依存が増えたら、`devPrebundle.test.ts` が教える。

## 検証

- `cargo test --workspace --locked --no-fail-fast`: fs 1,479 通過 (無視 2。前は 1,471。足したのは 8)・rag-core 290。`cargo clippy --workspace --all-targets --locked -- -D warnings`・`cargo check --workspace --bins --locked` は 0 件。
- 画面 (`~/rag-s2-verify`): `tsc -b`・`eslint .`・`vitest run` (229 ファイル・1,844 通過・1 件は前から skip)・`vite build` が通る。
- `scripts/tests` (26)・`check-code-doc-refs.py` (11 件 → 0)・`check-doc-links.py`・`check-settings-registry.sh`・collabora の門・`assets-dist.py verify` (3 つの表)・`vendor-packages.py check` が通る。
