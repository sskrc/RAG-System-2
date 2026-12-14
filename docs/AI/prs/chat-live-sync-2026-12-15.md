# AI チャットを全クライアントで同期する (2026-12-15)

利用者の依頼 (2026-12-15): 「AIChat もエクスプローラーと同じように全クライアントで、チャットの追加、生成、などを WSS で同期するようにしてほしい」。

調査は [chat-not-synced-across-clients-2026-12-15.md](../research/done/chat-not-synced-across-clients-2026-12-15.md)、
方針は [chat-live-sync-2026-12-15.md](../plan/done/chat-live-sync-2026-12-15.md)。

## 前

チャットの一覧は開いたときに 1 回読むだけで、ほかのタブ・ほかの機械での会話の作成・名前の変更・ピン・削除・予定の実行は、
開き直すまで出なかった。開いている会話も、ほかの面が送った質問とその答えは開き直すまで出なかった (答えに加わる仕組みは
あったが、始まったことを知る道が無かった)。

## 方式 (依頼の「WSS」について)

エクスプローラーの同期は WebSocket でなく、`GET /api/fs/fs/events` の **Server-Sent Events** (https の上の 1 本の長い応答) である。
チャットもこれに揃えた。向きはサーバーから画面への一方で足り、認証・1 利用者の本数の上限 (`take_user_stream`)・前段の
Caddy の扱いはエクスプローラーのものと同じ。

## 変えたこと

- **サーバーの母線** (`common/user_news.rs`): `UserNews` (持ち主の uid と知らせ)。`ChatChange` は `created`・`updated`・
  `deleted`・`messages`・`turn_started`・`turn_ended`。知らせは会話の id と種類だけを運び、題名・本文は運ばない。
  `AppContext.user_news` に置き、会話の店 (`AiChatStore::with_news`) に渡す。
- **会話の店が知らせる** (`stores/ai_chat_store/`): `create_session` (created)、`update_session`・`set_auto_title`・
  `replace_auto_title`・`set_session_unread` (updated、変わったときだけ)、`delete_session`・`delete_empty_sessions`・
  `prune_sessions` (deleted、消えた会話ごと)、`append_message`・`append_version`・`truncate_from`・`switch_version`・
  `remove_camera_words` (messages)。キャンバスは 1 行ごとには知らせず、`design/canvas.rs` が `set_canvas_trace` の後に
  1 回知らせる。
- **ターン** (`ai_chat/chat_turn.rs`): 答えの行が開いた後 (`Opening::open` の `begin_turn` の後) に `turn_started`、答えを
  書き終えた後 (`finish` の後) に `turn_ended`。始まりを受けた画面の `followTurn` は必ず加われる (`relay_turn` は先に登録済み)。
- **流れ** (`api/user_events.rs`): `GET /api/fs/user/events` (SSE)。読む人の uid の知らせだけを流す。母線から取りこぼした
  (`Lagged`) ときは `{"type":"resync"}`。1 利用者の本数は `take_user_stream` (`"user-events"`)。ほかの機能の利用者ごとの
  知らせも、あとでこの流れに載せる (ページに開く長い流れを機能ごとに増やさない)。
- **チャットの約束** (`chat/chatTransport.ts`): `ChatTransport.watchChanges` (省ける)、`ChatChange`・`ChatChangeListener`。
  省いたアプリでは前のとおり。
- **RAG の運び手** (`components/RagSystemChat/userChanges.ts`): ページに 1 本の `EventSource` を共有する (チャットのタブと
  横の面が両方聞いても 1 本)。切れたら倍々で待ってつなぎ直し、戻ったら `onResync`。最後の聞き手が止めたら閉じる。
- **一覧** (`chat/useChatSessions.ts`): 知らせを受けると 300 ms まとめて一覧を読み直す。開いている会話はこの面の選びのまま
  (一覧の頁より古い会話を開いているときも、一覧に残す)。ほかで消された会話はすぐ一覧から外し、開いていたなら次の会話へ移る。
  全部がほかで消されたときは、この面では新しい会話を作らない (開いている面がそれぞれ空の会話を作ってしまうため)。
  ほかの面が作った会話が一覧に来て、ここで送れば会話が作られる。`resync` でも読み直す。
- **開いている会話** (`chat/useChatThread.ts`): 開いている会話の `messages`・`turn_started`・`turn_ended` と `resync` で、
  150 ms まとめて読み直し、答えが動いていれば加わる。この面がターンを読んでいる間と、そのターンが終わってから 1.5 秒は
  読み直さない (その知らせは自分のターンのもので、流れが描いている。終わった時刻はターンの係 `turnController` が覚える
  `lastEndedAt`)。この面が止めたターンがサーバーで終わりきるまで (`isSettling`) も読み直さない (読み直すと、まだ
  `streaming` の行を見て、止めたターンに加わり直してしまう)。会話を開いていない面は流れを持たない。
- 一覧は、この面が消している会話の知らせ (自分の削除の返り) を、ほかで消されたものとは扱わない。
- e2e の偽のサーバー (`e2e/lib.mjs`) も、`/api/fs/user/events` を `fs/events` と同じに開いたままにする。
- 足した後に `vitest run src/chat src/components/RagSystemChat` の 135 ファイル・995 件が通る。
- `cargo clippy --all-targets` は何も言わない。

## dev に入れたこと

- 2026-12-15 01:19–01:25 に `./async-setup.sh --dev rag-dev.toml` (終わりの値 0、6 分 8 秒)。`rag-backend`・`rag-frontend-dev` は
  active、`journalctl -u rag-backend -p err` は空。
- `GET /api/fs/user/events` はログイン無しで 401 (`fs/events` と同じ。無い道は 404)。ログインした流れで知らせが届くことは、
  ここからは見ていない (利用者の U70)。
- コミットは `930eaf72`。
- そのあと画面だけを直した (自分のターンの静けさ・止めたターン・自分の削除の返り)。画面は dev の vite がそのまま出す。

残したこと: ほかで何かが変わると、開いている会話は最新の頁から描き直す (さかのぼって読んだ古い頁は畳まれる)。

## 確かめたこと

- サーバー: `cargo test` が通る (`fs` の lib 1752 件)。足した試験は `user_news.rs` の 2 件 (知らせが画面の読む形の JSON になる・
  聞き手はどれも、持ち主の uid つきで知らせを受ける)、`user_events.rs` の 2 件 (同じ利用者の 2 つの画面が作成・名前・行・行・未読・削除の
  6 つを順に受け、ほかの利用者は自分のものだけを受ける・取りこぼしは `resync`)、`chat_turn_tests.rs` の 1 件 (持ち主のほかの
  画面は、答えの行が開いた後に `turn_started` を、答えが書かれた後に `turn_ended` を受ける)。
- 画面: `tsc --noEmit`・eslint が通る。足した試験は `chatLiveSync.test.tsx` の 10 件 (一覧: 作成・名前の変更をまとめて 1 回読み
  直し、開いている会話は替えない・一覧の頁より古い開いている会話を残す・開いている会話がほかで消されたら次へ移る・全部消されても
  自分では作らない・`resync` で読み直す・閉じたら聞くのをやめる。会話: ほかのタブの行が出る (ほかの会話と一覧だけの変化では
  読まない)・ほかのタブで始まったターンに加わる・長く走った自分のターンの前後は読み直さず、そのあとのほかのタブの変化は読む・
  止めたターンが終わりきるまで加わり直さない) と `userChanges.test.ts` の 5 件 (読み方・
  ページに 1 本・切れて戻ったら `onResync`・`resync` の知らせ・聞き手がいなければつなぎ直さない)。dev のコンテナで
  `vitest run src/chat src/components/RagSystemChat src/__tests__` が、前からの見た目の番人 (breakpoints・cssModules の 2 件)
  と、重いときに時間切れになる `cssLayers`・`modalDialogs` (単独では通る) のほかは通る。チャットの中にアプリの言葉
  (エクスプローラー・フォルダー) を書いてしまい `appWords` が落ちたので、注釈から外した。
