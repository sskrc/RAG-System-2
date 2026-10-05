# research/open の残り — 修正 (2026-10-05)

計画: [research-open-backlog-remaining-2026-10-05.md](../plan/open/research-open-backlog-remaining-2026-10-05.md)。
項目ごとに、直したら下に足していく。

## 文書: 計画を分け、直し方を改めた

09-29 の計画 (段 A〜G) のうち、済んだ段 A と段 B の 4 件を `plan/done/research-open-backlog-2026-09-29.md` に残し、残りを `plan/open/research-open-backlog-remaining-2026-10-05.md` に分けた。
残りは今のコードと照らし合わせ、合理的でない・スマートでない直し方を改めた (W-26・W-22・8・W-4・28・W-1・W-24・SPA の CSP。理由は計画の「決めたこと」)。

## W-27: 暗号化された ZIP は一覧ごと失敗する

ZIP の一覧 (`archive/list`) と ROM の判定は、エントリごとに `by_index` を呼んでいた。`by_index` は暗号化されたエントリで `Password required to decrypt file` を返すので、1 つでも暗号化されたエントリがあると、一覧も判定も全体がエラーになっていた。

- 一覧は `list_zip_entries` (`api/files.rs`) にまとめ、`by_index_raw` で中央ディレクトリから名前・大きさ・日時を読む。暗号化されたエントリには `encrypted: true` を付ける (ほかのエントリと、ZIP 以外の形式では出さない)。アーカイブのビューアは、その行に鍵のアイコンと「パスワードで暗号化されています (開けません)」を出す。
- ROM の判定も `by_index_raw` で読む。暗号化された ROM は、エミュレータに渡す候補にしない (エミュレータは ZIP を自分で開き、パスワードを渡す手段が無い)。
- 取り出し (`archive/extract`) は、暗号化されたエントリで 500 の代わりに 422「Archive entry is encrypted; opening it needs a password」を返す。
- 同じ形の箇所が 2 つあった: Gerber の ZIP の判定 (`metadata_extractor.rs`) と、Office 文書のテキスト抽出の部品名 (`rag_index_worker/documents.rs`)。どちらも `by_index(i).ok()` で暗号化された部品を黙って飛ばしていたので、名前は `file_names()` で読むようにした (読めない部品は、読むときに警告になる)。

検証:

- `cargo test --lib`: 足したもの 3 件 (ZipCrypto のエントリを含む ZIP で、一覧に 2 件とも出て暗号化の印は片方だけ・JSON にも片方だけ / `by_name` が `PASSWORD_REQUIRED` を返す (取り出しの 422 はこの形を見る) / 暗号化された `game.gba` だけの ZIP は ROM と判定しない)。`rom_detection_tests` と `documents` の 8 件が通る。`cargo clippy --all-targets -D warnings` は 0 件。
- フロント: tsc・eslint 0 件、翻訳キーのテストが通る。

## W-21: 閉じた

clippy は 09-29 に 0 件にしてあり、残りの `unwrap()` の数は監査の PA-28 (要求の経路にある unwrap を洗う) に任せていた。PA-28 は 09-29〜30 に済んだので、remaining.md から消した。

## W-22: 何も取れない claim で writer を取らない

アイドルの dev で、backend の writer の取得は 120 秒に 340 回 (170 回/分) あった。同じ時間帯の 60 秒で、metadata.db と system_config.db のどの表も行数も `updated_at` の最大も変わらなかったので、ほぼ全部が何も取れない claim だった。
`claim_up_to` (`stores/task_queue_store.rs`) は、取れる行が無くても `BEGIN IMMEDIATE` を取り、期限切れの lease を返す UPDATE などを 3 本流していた。RAG ワーカーの長ポーリング (20 秒の間に 5 秒ごとに 2 回) と、写真の索引ワーカー (5 秒ごとに 3 本) がこれを払い続けていた。

- 前の計画の案 (モデルの 3 キューも長ポーリングに入れる) は採らず、根で止めた: `claim_has_work` が reader で「期日の来た pending の行」「期限切れの lease」「子の残っていない waiting の親」のどれかがあるかを見て、どれも無ければ writer を取らずに空を返す。後片付けの 2 つはキューに関係なく見るので、別のキューを待つ消費者でも今までどおり片付く。
- 確かめた直後に入ったタスクは、enqueue が `claim_or_wait` を起こすので取りこぼさない (前と同じ)。

検証:

- 単体テスト 2 本: writer を別の手が持ったままでも、空のキューの claim はすぐ返る (前は writer を待った) / キュー A の期限切れの lease を、キュー B の claim でも pending に戻す。`task_queue` の 23 本が通る。
- dev (release ビルドを入れて backend を再起動): アイドルの writer の取得は 120 秒に **340 回 → 1 回**。

## 8 の前半: 既定値を 1 か所に

既定値の文字列が `common/app_config.rs`・`bootstrap/setup.rs`・`types/config.ts`・async-setup.sh の 4 か所に複製されていた。見ると、モデル名だけでなく setup.rs の初期設定の画面の既定値 (約 30 個) が全部手で写してあった。

- setup.rs の `get_setup_defaults` は、環境変数で決まらないものを `AppConfig::default()` から取る。
- ワーカーの複製 2 つ (写真の索引ワーカーのアイドルの猶予 30 秒・RAG ワーカーの画像の最大画素数) は `common/config.rs` の定数 `DEFAULT_AI_INDEX_IDLE_GRACE_SECONDS`・`DEFAULT_AI_INDEX_MAX_IMAGE_PIXELS` にし、`AppConfig::default()` もそれを使う。
- TS と async-setup.sh は Rust から読めないので、`common/app_config.rs` のテストが `AppConfig::default()` の各スカラーの項目を、設定表の `NAME` / `FS_NAME` の行と `defaultUnifiedConfig` の値に突き合わせる。前の計画の案 (段 18 の bash の検査スクリプト) は、Rust の既定値を読めないので採らなかった。わざと違う `auth_enabled` (アプリは「OIDC がまだ無い」で false、セットアップは authentik があるので true) は、理由を付けて外した。設定表の空の既定は「設定しない = アプリの既定」なので比べない。

検証: テストが通る (設定表とフォームのそれぞれで 35 項目以上を比べる。比べた数がそれを下回ると、読み方が壊れたとみなして落ちる)。今は 3 か所とも一致していた。`ai_endpoints` を設定表の空と比べて落ちたのを見て、空の扱いを決めた。

## W-4: Google Drive のブロッキング HTTP がランタイムを止める

gdrive のバックエンドは `reqwest::blocking` で、同期の StorageBackend トレイトの裏にある。API の非同期のハンドラはストアを同期で呼ぶので、gdrive の inode に届いた呼び出しは tokio のワーカーのスレッドで Drive の往復を待っていた (timeout 120 秒。ワーカー数 = コア数なので、詰まった Drive への要求がコア数あればランタイムが止まる)。

- 前の計画の案 (gdrive に触れうるハンドラを `spawn_blocking` に包む) は採らなかった。呼び出し側は 246 か所あり、どれが gdrive に届くかは inode しだい。代わりに、ブロックする側で印を付けた: `GoogleDriveClient` の Drive に行くメソッド 10 個を `off_runtime` で包む。マルチスレッドのランタイムの上では `tokio::task::block_in_place` で、そのワーカーの他のタスクを別のスレッドに渡してから往復する。FUSE のスレッド・`spawn_blocking`・current_thread のランタイム (`block_in_place` は panic する) では、その場で走る。
- timeout: メタデータの往復は 30 秒。中身の転送 (ダウンロードとアップロード) は 120 秒 + 1 MiB ごとに 1 秒 (前は転送にも一律 120 秒で、大きいファイルは途中で切れた)。ダウンロードの大きさは、`cached_copy` が持っている Drive のメタデータから渡す。

検証:

- 単体テスト 2 本: ワーカー 1 本のマルチスレッドのランタイムで、偽の Drive の files.get が 1.5 秒かかる間に、別のタスクの 50 ms のタイマーが 1 秒以内に終わる (`block_in_place` を外すと落ちる。デバッグビルドの reqwest は、非同期の文脈の中で使うと panic する) / `off_runtime` はランタイムの外・current_thread・マルチスレッドのワーカー・`spawn_blocking` のどれでも値を返す。gdrive の既存の 8 本も通る。
- `cargo test --lib` 765 件、`cargo clippy --all-targets -D warnings` 0 件。dev には gdrive のバックエンドが無いので、実際の Drive では確かめていない。

## W-26: 入れ子のスクロール領域のバーを、指で触る画面ではプラットフォームのオーバーレイに戻す

`::-webkit-scrollbar { width: 6px }` は、スタイルを当てた時点でバーを従来型 (レイアウトの幅を取る) にする。2026-09-23 に主スクロール領域 6 つは `.ui-oscroll` + `OverlayScrollbar` にしたが、モーダルの本文・ビューアのスクロール枠・textarea などの入れ子の領域 (`overflow: auto` が 159 か所) は 6px (`.vw-scroll` は 10px) を取ったままだった。

- 前の計画の案 (全部に `.ui-oscroll` と部品を付け、付け忘れをテストで止める) は採らなかった。取り返したいのは狭い画面の幅で、159 か所に部品を付けて縛り続けるより、スタイルの条件 1 つで済む。
- index.css の従来型のバーと、viewers.css の `.vw-scroll` のバー (`scrollbar-width` / `scrollbar-color` も) を `@media (pointer: fine)` の中に入れた。マウスの画面は今までどおり。指で触る画面では、入れ子の領域のすべてがプラットフォームのオーバーレイのバー (幅 0) になる。主スクロール領域の `OverlayScrollbar` (つかめるバー) は、どちらの画面でもそのまま。

検証: dev の実画面に、/api を CDP で全部止めたまま、200×100 のスクロール領域を差し込んで `offsetWidth - clientWidth` を測った。マウス (`--blink-settings` で fine pointer) では素の領域 6・`.vw-scroll` 10・`.ui-oscroll` 0。タッチ (端末の寸法とタッチの模擬) では 3 つとも 0。テーマのテスト 12 ファイル 134 件が通る。

## 28: AIChat.tsx の描画を別のコンポーネントに出す

`AIChat.tsx` は 4,092 行になっていた (09-29 に 3,923 行)。監査の段 14 で状態の芯 (`turnController.ts`・`useChatSessions.ts`) は出たが、行の大半は props だけで描ける描画の関数だった。

- 前の計画の案 (状態と副作用ごとにフックへ分ける) は採らず、描画だけを出した。状態・effect・`applyStreamPayload`・ターンコントローラは触っていない。
- `renderToolTrace` → `ToolTraceView.tsx` (`renderThinkingStream` → `ThinkingStream`、`renderTodos` → `TodoList` も同じファイル)、`renderPresentedFiles` → `PresentedFiles.tsx`、`renderAttachments` → `MessageAttachments.tsx`、`renderAttachmentComposer` と `mediaChipStatus` → `ComposerAttachments.tsx`。本体は字下げを戻しただけで、親の関数を呼んでいた所は props (`onExecuteOperation`・`onToggleDiff` など) にした。
- `useConversionJobRows` は自分の状態 (終わったジョブの記録) を持つので、子で呼ぶと別物になる。結果は親から props で渡す。`isMobile` も、メッセージごとに media query を購読しないように props にした。
- 添付のファイルを `ChatAttachments.tsx` にしなかったのは、既にある `chatAttachments.ts` と大文字小文字しか違わないため。
- `renderMessageDetails` (`buildMessageRawDetails` に `any` が 5 か所) は、新しいファイルに出すと `no-explicit-any` のエラーになるので、親に残した。3,000 行を下回るのに要らなかった。

検証: tsc 0、eslint 0 エラー / 207 警告 (前後で同じ。ファイルごとの数も同じ)、vitest 114 ファイル 1,233 件。dev の実画面を /api の模擬で開き (ツールの記録 21 件・思考・todo・提示ファイル・添付 5 種の会話)、閉じた状態・開閉を全部開いた状態・入力欄に 7 件添付した状態を 1440px と 390px で撮って、前後の DOM が一致した (画像の `blob:` URL だけ揃えて比べた)。props で渡した操作 (実行・常に許可・却下・プレビュー・時刻付きの動画・チップの削除・エクスプローラーへ) も 1 回ずつ押して確かめた。

## W-1・W-24: 測って閉じた

どちらも「メタデータの問い合わせが多い」という指摘で、困った実測は無かった。前の計画では規模 L の設計の変更 (inode のキャッシュ・カーネルのキャッシュの能動的な無効化・`Arc<Inode>` を配る dispatcher) にしていたが、先に測った。

- `get_inode` は 1 回 15.7 µs、`get_path` は 6.1 µs。release ビルドで、10 万 inode (100 フォルダ × 1,000 ファイル、3 分の 1 に ACL・5 分の 1 に xattr) の一時 DB に、ランダムに 2 万回引いた平均 (使い捨てのテストで測り、コードには残していない)。`FileCreated` 1 件で受け手 7 本が引き直し、パスを 2 回引いても約 0.12 ms。各ワーカーの実作業 (サムネイル・索引) に比べて小さいので、W-24 の dispatcher は作らない。
- dev の FUSE で、自分で作った 500 個の空のファイルの `lstat`: 属性の TTL (1 秒) が切れた後は 24.3 / 39.3 ms (1 回 49〜79 µs)、TTL の中は 2.1 / 1.6 ms (約 4 µs)。フォルダは測った後に消した。
  - inode のキャッシュで削れるのは、TTL が切れた後の 1 回のうち `get_inode` の 16 µs (3 分の 1 ほど)。書き込みの経路のどれかが無効化を漏らすと古い ACL を返すので、釣り合わない。
  - カーネルのキャッシュを FsEvent から無効化して TTL を上げる案は、認証ありの構成では非公開の inode を TTL 0 で返す (PA-132) ので、効くのは公開のファイルと無認証の構成だけ。`inval_entry` のデッドロックの危険と釣り合わない。
- remaining.md から W-1 と W-24 を消し、数字と理由を「問題ではないと判断したもの」に残した (同じ木を繰り返し `stat` する使い方で実害が出たら測り直す)。

## 17: フロントの依存の脆弱性 (`pnpm audit --prod` 67 件 → 2 件、high 以上は 0)

前の計画の案 (dompurify・ws・engine.io を overrides で上げる) より広く見直した。

| もの | 経路 | 直し方 |
| --- | --- | --- |
| dompurify 3.4.8 | 直接 | ^3.4.16 |
| smol-toml 1.6.0 | 直接 | ^1.9.0 (TOML の木表示は前と同じ) |
| uuid 8.3.2 | 直接 (utaformatix-core の `v4` だけ) | ^14.0.0 (mermaid が既に使っている版にそろえ、複製は増えない) |
| dompurify 3.2.7 | monaco-editor 0.55.1 | Monaco を 0.57.0 に上げた。Monaco の ESM は npm の dompurify を import せず、同梱のコピー (`esm/vs/base/browser/dompurify/`) を使うので、overrides では動くコードが変わらない。0.57.0 の同梱は 3.4.15 |
| tar・brace-expansion・ip-address・http-cache-semantics | opensheetmusicdisplay > gl > node-gyp | `"opensheetmusicdisplay>gl": "-"` で外した。gl は OSMD の optional 依存 (Node で描くとき用のネイティブのアドオン) で、ブラウザの版は import しない |
| braces (修正版なし) | @excalidraw/excalidraw > sass > chokidar | `"@excalidraw/excalidraw>sass": "-"`。excalidraw の dist は sass も chokidar も import しない |
| nanoid 3.3.3 / 4.0.2 | excalidraw / mermaid-to-excalidraw | ^3.3.18 / ^5.1.16 (4→5 は `nanoid()` だけを使うことを確かめた) |
| lodash-es・picomatch・ws・ip-address | chevrotain (親 3 つ)・tinyglobby・bittorrent-tracker と simple-websocket・socks | 同じメジャーの直った版に overrides |

残った 2 件:

- **ip 2.0.1 (high、修正版なし)**: webtorrent > load-ip-set > ip-set > ip。アプリは webtorrent を `dist/webtorrent.min.js` (ビルド済み) で import し、そのソースマップに ip 系は無く、browser フィールドも `load-ip-set: false`。ip-set が使うのは `cidrSubnet` と `toLong` だけで、問題の `isPublic` は使わない。`pnpm.auditConfig.ignoreGhsas` で除外し、理由は ci.yml のコメントに書いた。
- **dompurify 3.4.15 (low)**: monaco-editor 0.57.0 (最新) が npm の dompurify を 3.4.15 に固定している。上のとおり動くのは同梱のコピーで、IN_PLACE を使わないので当たらない。CI は high 以上を見る。

これで `pnpm audit --prod --audit-level high` は 0 件になったので、CI の pnpm audit の `continue-on-error` を外した (新しく入った脆弱性で落ちる)。

Monaco 0.56 から `exports` が `"./*": "./esm/vs/*.js"` になり、`monaco-editor/esm/vs/...` の書き方が解決しない (入れた直後、dev の依存の走査・vitest・本番ビルドが落ちた。共有の dev では約 7 分 Monaco が開けなかった):

- `lib/monacoLoader.ts` の worker の import を `monaco-editor/editor/editor.worker?worker` などに (指すファイルは同じ)。`editorTextNormalization.test.ts` と型の宣言も同じ。
- y-monaco 0.1.6 (最新) は `monaco-editor/esm/vs/editor/editor.api.js` を import するので、vite.config.ts で同じファイルへの別名を足した (Monaco の実体は 1 つのまま)。`tsconfig.app.json` の `paths` にも足した (無いと @monaco-editor/react と y-monaco の Monaco の型が黙って `any` になる)。

検証: vitest 115 ファイル 1,239 件 (Monaco の BOM と改行の規則を見る editorTextNormalization の 13 件も 0.57.0 で通る)、tsc 0、eslint 0 エラー / 207 警告 (前と同じ)、本番ビルド (リポジトリの外へ) が通る。ソースマップ付きのビルドで、どのチャンクにも ip・sass・chokidar・gl・tar・ws などが入っていないこと、Monaco の editor.api が 1 つだけであることを見た。dev の実画面 (/api は CDP で模擬) で、Monaco (.ts・.json。worker・入力・波線・y-monaco)・TOML・Excalidraw (nanoid の 2 つの版で id が作られる)・MusicXML・torrent・utaformatix の変換 (`crypto.randomUUID` の無い平文 HTTP で uuid v4) を前後で比べた。

既知のまま (今回の変更とは関係ない): dev で Monaco の JSON に「Could not create web worker(s)」が時々出る (0.55.1 でも出ていた)。torrent は平文 HTTP では `crypto.subtle` が無いので開けない。Excalidraw の mermaid のクラス図・ER 図の変換は「DOM Node ... not found」で失敗する (変更前は確かめていない)。

## 37: vitest の一時ディレクトリの漏れ

dev の `/tmp` (tmpfs) の `<乱数 21 文字>/{client,ssr}` は、`pnpm test` を 1 回回すごとに 1 つ増えていた (248 → 249)。vitest 5.0.0 の本体 (`Vitest`) の `_tmpDir` が消されない不具合で、プロジェクトごとの方 (`clearTmpDir`) だけが消えていた。5.0.3 で `Vitest._clearTmpDir()` が入ったので上げた。2 回回して 249 → 249。
溜まっている 249 個 (`/tmp` 全体で 533 MB) は残っている。消すのは自動モードの分類器が拒否したので、ユーザーの判断に残した。
