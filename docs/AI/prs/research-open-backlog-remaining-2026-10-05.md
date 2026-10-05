# research/open の残り — 修正 (2026-10-05)

計画: [research-open-backlog-remaining-2026-10-05.md](../plan/done/research-open-backlog-remaining-2026-10-05.md)。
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

## 段 H: SPA に `script-src` の CSP を付けた (spa-csp-2026-10-05.md)

本番の構成で、アプリのページ (共有の `/share` も) に `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'` を付けた。ファイルの中身から差し込まれたスクリプト (XSS) がアプリのオリジンで動かないようにする、個別の修正 (段 4) とは別の層。

調査 (spa-csp-blockers-2026-10-05.md) で、そのまま付けると壊れると分かっていたものを先に直した。直し方は計画の推奨から改めた (計画の「改めた直し方」)。

| 壊れるもの | 直し方 |
| --- | --- |
| `index.html` のテーマの初期化 (インライン) | `public/theme-init.js` にし、`<head>` で同期のスクリプトとして読む。`themeBootstrap.test.ts` は表をこのファイルから読み、index.html にインラインのスクリプトが無いことも見る |
| HTML の「スクリプトを実行」・TSX のプレビュー (`srcdoc` は親の CSP を受け継ぐ) | `public/preview-frame.html` を `src` で開き、文書を postMessage で渡す (`ScriptedPreviewFrame.tsx`)。そのページは自分を開いた親から、同じオリジンで送られた文書だけを受け取り、`document.write` でその文書になる。Caddy はこのページにだけ `sandbox allow-scripts allow-popups` を付ける (誰が開いても不透明なオリジン)。スクリプトを止めた表示は `srcdoc` のまま |
| X3D (`srcdoc` の中のインラインのスクリプト) | フレームを `public/x3d-frame.html` + `x3d-frame.js` のページにした。テクスチャを embed 済みのものに限る CSP (PA-231) はページの meta に書いた。舞台の色は読み込みのメッセージで渡す |
| EPUB のリンクの橋渡し (インライン) | `public/epub-bridge.js` にし、章の `srcdoc` から絶対 URL で読む |
| MIDI の音色 (外の配信元の `<script>`) | `fetch` してデータとして読む (`wafPreset.ts`)。配信元のスクリプトをアプリのオリジンで走らせること自体が無くなった |

- ヘッダは async-setup.sh の `SPA_CONTENT_SECURITY_POLICY` (Caddy の本番のフロントエンドの `handle`) と、バックエンドの `api/shares.rs` の同じ名前の定数 (`/share` のページ) の 2 か所。shares.rs のテストが、2 つの値の一致・Caddyfile で使っていること・script-src が `'self'` と `'wasm-unsafe-eval'` だけであることを見る。
- 外したもの: 別のアプリのページとその下 (`/v86.html`・`/lib/v86/*`・`/emulator.html`・`/emulatorjs/*`・`/libs/scratch/*`・`/netron/*`) と、自分の CSP を持つ `/preview-frame.html`。
- dev (Vite) では付けない (計画の決めたこと)。
- 同じ作業で、remaining.md の実機確認 7-1 (X3D の外部テクスチャ) も確かめた (下)。

検証:

- 単体: shares.rs のテスト 2 本 (上)、`wafPreset.test.ts` 5 本 (書き方の揺れ・`//` のコメントの中の引用符・プロトタイプに届く鍵を捨てる・壊れたものは null・1.5 MB の文字列)。音色の実際のファイル 8 つ (JCLive・FluidR3・SoundBlasterOld・GeneralUserGS・SBLive のドラム) を読んだ結果が、ファイルを実行した結果と同じだった。`themeBootstrap.test.ts` は 6 本。vitest 115 ファイル 1,239 件、tsc 0、eslint 0 エラー、`cargo clippy --all-targets -D warnings` 0 件。
- ブラウザ: 本番ビルドを、本番と同じヘッダで返して headless Chrome で開いた (/api は CDP で模擬、外への要求は止め、音色の配信元だけ手元の写しで答えた)。共有の dev のコンテナの中での配信は、17 の作業のときに分類器が拒否したので、ホストの 127.0.0.1 だけで返す使い捨てのサーバー (Caddyfile と同じ規則。CSP の値は async-setup.sh から読む) にした。Caddyfile の `handle` そのものは、コンテナの caddy 2.6.2 の `caddy adapt` で通ることを見た。

| 確かめたこと | 結果 |
| --- | --- |
| アプリの読み込み・テーマ | 違反なし。`theme-init.js` が読まれ、light を覚えた状態では `readystatechange` (interactive) の時点で `data-theme` が light |
| HTML の「スクリプトを実行」 | 止めた表示は `srcdoc` + `allow-popups`。押すと `/preview-frame.html` (`allow-scripts allow-popups`) に替わり、文書の中のスクリプトが動いた。フレームの `self.origin` は `null`。違反は、文書自身の CSP (`connect-src 'none'`) が `example.com` への fetch を止めたものだけ (意図どおり) |
| TSX のプレビュー | `/preview-frame.html` の中で React のコンポーネントが描かれた (不透明なオリジン)。違反なし |
| X3D (と 7-1) | `/x3d-frame.html` でシーンが描かれた。同じフォルダのテクスチャは相対パスの API で読まれ、`http://example.com/ext.png` への要求は 0 件。違反なし |
| EPUB のリンク | 橋渡しの `epub-bridge.js` が `'self'` から読まれ、リンクで次の章の `#sec` へ移った (`srcdoc` が 2 章になり、スクロールした)。違反なし |
| MIDI の音色 | `fetch` で読み、ピアノとドラム 2 つの全部のゾーンが復号された。`<script>` は 0 個。再生で Tone.js の `blob:` のワーカーが動いた。違反なし |
| Monaco (.ts) | editor・ts・html の各ワーカー (と `blob:` のワーカー) が動いた。違反なし |
| Markdown (mermaid)・Excalidraw・MusicXML・PNG・SVG・PDF | 違反なし |
| `.ai` (`blob:` の PDF の iframe、調査の 9) | CSP があっても無くても、中は同じ `<embed type="application/pdf">`。違反なし → `object-src 'none'` のままでよい |
| Ruffle (.swf)・chiptune3 (.mod) | Ruffle の JS と wasm、chiptune3 の AudioWorklet が読まれた。違反なし |
| `/share` のページ | CSP 付きで、共有した HTML のプレビューと「スクリプトを実行」が動いた。違反は上の HTML と同じ意図どおりの 1 件だけ |
| 別のアプリのページ | `/v86.html` などにはヘッダが付かない |

- djvu・ammo (MMD)・dwv は、見本のファイルを作れないので開いていない。コードを読んで、eval と `new Function` が無いことだけを見た (Ruffle の `new Function` は Flash の ExternalInterface のときだけで、止まる方が安全)。
- 確かめていないこと: EPUB の橋渡しは、インラインだったときは章の文字と同時に動いたが、ファイルにしたので、文字が出てからスクリプトが読み込まれるまで (2 章目からはキャッシュから) の短い間は、本の中のリンクを押しても何も起きない理屈になる。もう 1 回押せば動く。実際に起きるかは見ていない。なお、検証の途中で EPUB のリンクが「動かない」ように見えた回があったが、親の側では `srcdoc` が 2 章に替わっていて、CSP の有無にかかわらず、フレームが作り直されたのを検証用のスクリプトが追えていなかっただけだった。

## 35 の一部: 共有リンクでの 11 ビューアと `.ipynb` (と、見つけた PSD の不具合)

本番ビルドを CSP 付きで返す段 H と同じ使い捨てのサーバーで、`/share/<トークン>` のフォルダの共有を開き (共有の API は CDP で模擬)、「ファイル」タブから 1 つずつ開いた。見本のファイルは ImageMagick などで作った (XCF は手で書いた v0 の非圧縮)。

| 形式 | 結果 |
| --- | --- |
| psd (8 ビット)・xcf・xbm・xpm・ppm・tga | 共有の `content?uuid=` から読んで canvas / img に描いた (XCF はレイヤーの欄も出た) |
| torrent | 名前・ハッシュ・大きさ・ファイルの一覧 (127.0.0.1 は安全なコンテキストなので `crypto.subtle` がある) |
| url・font・ipynb | リンク先の表示・フォントの見本・ノートブック (Markdown・コード・出力) |
| dds・sqlite | 共有の `thumbnail` と `sqlite/tables` に正しく問い合わせた。どちらもサーバー側で作るもので、模擬では答えていないので、絵と表は見ていない |

どれも CSP の違反は無かった。

途中で見つけた不具合: ImageMagick が書いた 16 ビットの PSD を開くと「編集用コンテンツの読み込みに失敗しました」とだけ出た。ag-psd (30.1.0) は RLE で圧縮された 16 ビットの画像データを読めない (`Invalid bit depth (16)`)。サーバーは ImageMagick で PSD のサムネイルを作れるので、`PsdPreview.tsx` は、ファイルが届いたのに読めなかったときは、サーバーが描いた画像 (DDS のビューアと同じ `thumbnail`) を出し、「ブラウザでは読めない形式なので、サーバーで 1 枚に描いた画像を出している。レイヤーは表示できない」と出すようにした (要求そのものが失敗したときは今までどおりのエラー)。注意の帯は `viewers.css` の `.vw-notice-bar` (HTML のプレビューの注意と同じ見た目)。dev の実画面で、同じ 16 ビットの PSD で注意と画像が出ることを確かめた (サムネイルは模擬)。tsc・eslint・テーマと翻訳のテスト 13 ファイル 138 件が通る。

## CI: backend のテストに ffmpeg と exiftool を入れ、async-trait を上げる

作業の途中で GitHub Actions を見ると、backend のジョブが今日の午前から (このセッションより前のコミットから) 落ち続けていた。`cargo test --lib` の 5 件 (チャットのメディアの 2 件・写真の回転・字幕の付いた動画・変換の取り消し) が、見本の音声・動画を作る `ffmpeg` を起動できず `NotFound` で落ちていた (dev のコンテナには入っているので、手元では通っていた)。ランナーには ffmpeg が無いので、backend のジョブで `apt-get install ffmpeg` してからテストを回すようにした。テストを ffmpeg が無いときに飛ばす形 (7z のテストと同じ) にしなかったのは、CI でこれらが黙って見られなくなるため。

ffmpeg を入れた後の実行では、残りは写真の回転のテスト 1 件だけになった (766 件が通り 1 件が失敗)。回転は EXIF の向きを `exiftool` で書くので、ランナーに exiftool が無いと 3 回とも 500 になる (ffmpeg が入る前は、その手前の見本作りで止まっていた)。同じ手順で `libimage-exiftool-perl` も入れる。

テストが通ると、その次の `cargo clippy` が落ちた。ランナーの stable が Rust 1.99 になり、clippy の `double_must_use` が `async_trait` の生成したコード (`MediaGate` と `PhotoVectorIndex` の 2 つのトレイト) に出る (手元の 1.98 では出ない)。async-trait 0.1.92 がまさにこれを直している ("Resolve double_must_use clippy lint in generated code") ので、`#[allow]` を足さずに `cargo update -p async-trait --precise 0.1.92` にした (syn 3 が増える。ロックファイルの残りの差分は、syn が 2 つになったための版の書き分け)。

## 35 の一部: z-index の修正をモバイル幅で確かめた (と、詳細シートの角)

dev の実画面を headless Chrome で、390×844・DPR 3・タッチで開いた (/api は CDP で模擬。写真の一覧は `POST /api/fs/photos/search` でしか取らないので、それだけはブラウザの中で模擬の 24 件を返した。サーバーには送っていない)。修正のコミットは `32a5f196` (remaining.md の `eb8d514` はこのリポジトリに無いハッシュだった)。

| 確かめたこと | 結果 |
| --- | --- |
| 写真ビュー: 選択ツールバーを出したままドロワーを開く | ツールバー (z 800・fixed) はスクリム (z 900) の下に沈む。`elementsFromPoint` でスクリムが上 |
| エクスプローラ: モバイルの詳細シート | シート (z 2000・fixed) は 0,0,390,844。下のツールバー (z 800) の位置もシートに当たる。`.animate-fade` は transform none で、containing block を作る祖先は無い |
| ドラッグゴースト | 外側の transform は指の座標と一致 (z 1200・pointer-events none)。選択ツールバーの上でも、重なる点はゴーストに当たる。touchCancel で消える |

詳細シートだけ、四隅ちょうどの点がシートではなく `main.app-main` に当たった。シートに `.glass` の角丸 `var(--radius-4)` (16px) と 1px の枠が残っていて、画面の縁を枠が回り、四隅で下のページの余白が透けていた (同じくモバイルで画面の端に付く `.sidebar-drawer` は `border-radius: 0` にしている)。`.sidebar-info.mobile-full-sidebar` で角丸と枠を外した。直した後、ダーク・ライトとも四隅から 1px の点までシートに当たる。テーマのテスト 13 ファイル 139 件が通る。


CI は 03fa9676 で 4 つのジョブとも通った (この日の朝からはじめて)。

## 35 の残り: react-hooks の修正 (24f5fc96) を実際に動かした (と、途中で見つけた 4 件)

24f5fc96 の 37 ファイルを全部、ブラウザで開いて確かめた。remaining.md に書いてあったコミット `06de005` は無いハッシュで、37 ファイルは正しかった。`PrivateAppShell`・`LogViewer`・`Settings`・`SetupWizard`・`SharedView`・`XpmPreview`・`MidiDAWPlayer`・`FileExplorer`・`FileDetailsSidebar` の 9 ファイルは、この日のほかの確認の途中で開いた。残りの 28 ファイルは、本番ビルドを本番と同じヘッダ (CSP 付き) で 127.0.0.1 から返し、/api を CDP で全部模擬して開いた。サンプル (STEP・DjVu・Gerber・PMX・xschem・Unity・ONNX・UST/VSQX・MusicXML など) は手で作った。直した振る舞いを 1 つずつ動かした。例えば:

- ファイルを替えたときに状態が最初のコミットで戻ること: オーディオの表示、STEP・3D・MMD のシーン、xschem の生テキストの表示
- 開き直したときに初期値に戻ること: 変換・Utaformatix・移動のダイアログ、日付の選択
- 1 回の操作で取得や作り直しが 2 回起きないこと: 音量・物理演算・レイヤーの切り替え、ポーリングの間隔
- 遅れて届いたデータで表示が替わること: 写真の詳細、リッチメタデータ、顔のサムネイル

**24f5fc96 が起こした不具合は 0 件。** 別の不具合が 4 件見つかったので直した (計画の E-1〜E-4)。

| | 見つけたこと | 直したこと | 確かめたこと |
| --- | --- | --- | --- |
| E-1 | STEP (`.stp` `.step`) が本番の CSP の下で開けない。occt-import-js の embind の糊が `new Function` を使う。段 H の CSP で入った退行で、CSP の確認では STEP を開いていなかった | STEP の読み込みを専用の worker (`stepImport.worker.ts`) に移した。Caddy はその worker のスクリプト (`/assets/stepImport.worker-*`) にだけ、`'unsafe-eval'` を足した CSP (`STEP_WORKER_CONTENT_SECURITY_POLICY`) を付け、ページの CSP からは外す。worker にはそのスクリプトの応答の CSP が効く (ページの CSP ではない) ことを Chrome で先に確かめた。メッシュは型付き配列で、コピーせずに渡す。worker は最後のファイルから 1 分で終わり、CAD カーネルの wasm のヒープを返す | 本番ビルドで cone (1,012 頂点・1,318 面) と cube (24・12) が CSP 無しのときと同じに描かれる。壊れたファイルはエラーになる。CSP の違反と例外は 0。worker は使用中 1 本、65 秒の後に 0 本、次のファイルで 1 本。`caddy adapt` で規則が読めること。`stepImportWorker.test.ts` で、worker の名前・Caddy の規則・足すのが `'unsafe-eval'` だけであることを結んだ |
| E-2 | 詳細の「その他のオプション」→「Utaformatix で変換」だけが、メニューを閉じずにダイアログを開いていた (閉じた後もメニューが残る) | ほかの項目と同じく、メニューを閉じてから開く | 閉じた後にメニューの行が無い。開き直すと既定の `.vsqx` に戻る |
| E-3 | MMD の `initAmmo` は、`window.Ammo` があれば済んだとみなしていた。この Emscripten の作りでは、工場関数を呼んだ時点で全局がモジュールになり、バインディングのクラスも揃う。だが、wasm が届いて初期化されるまでは使えない。その間に次のモデルを開くと、物理演算の初期化が失敗する (スクリプトはあるが初期化前の状態を作ると「not a constructor」になった)。スクリプトの読み込み中なら 2 本目のスクリプトを足していた | `loadAmmo`: モジュールに 1 つの Promise にした (`DjvuPreview` の `loadDjvu` と同じ形) | ammo の wasm を 4 秒止めている間に次のモデルへ移ると、wasm が届いた後に物理演算 ON で描かれた。スクリプトは 1 本、例外は 0 |
| E-4 | `GerberViewer`・`DxfPreview`・`GeoMapPreview` は React の `onWheel` の中で `preventDefault()` を呼んでいた。React はホイールを passive で付けるので効かず、1 回ごとに「Unable to preventDefault inside passive event listener」が出ていた | `NiftiPreview` などと同じく、`useEffectEvent` と要素への `{ passive: false }` のリスナーにした (要素が後から出る Gerber・Dxf・GeoMap は、出たときに付け直す) | 3 つともホイールで表示が変わり、警告は 0 |

確かめて、不具合ではないと分かったもの:

- **MMD の最初の 1 回の「Failed to fetch」** 確認の台本で、ページで最初に開いた MMD のモデルの取得が `net::ERR_ABORTED` (レンダラが取り消し) で失敗した。CDP の横取りを外しても、`AbortSignal.any` を外しても起きる。Ammo を先に初期化しておくと起きない。原因は台本の Chrome の `--use-angle=swiftshader` (CPU の GL) だった。Ammo の wasm の初期化の直後に WebGL の準備が 2.4 秒かかり、その後の取得が取り消される。同じ台本でも、実 GPU (RTX 2060 の Vulkan) と SwiftShader の Vulkan では 3 回とも起きない。アプリは直さない
- **壊れた DjVu** DjVu.js の `loadDocument` は失敗すると解決しない。そのため、こちらの「読み込み中」の表示は DOM に残る。ただし画面には DjVu.js 自身のエラーの窓 ("DjVu file is corrupted") が上に出て、読み込み中の表示は見えない。利用者に見える振る舞いは正しいので直さない
