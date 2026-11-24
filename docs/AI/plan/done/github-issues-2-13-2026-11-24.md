# GitHub Issue #2〜#13 の直し方 (2026-11-24)

調べたこと: `github-issues-2-13-triage-2026-11-24.md` (research)。判定の理由はそちらに書いた。
ここは直す順番と進み。1 件直して検証が通るごとに ✅ を付ける。

## 進捗

| # | Issue | 直すこと | 状態 |
| --- | --- | --- | --- |
| A1 | #2 | `attachment_headers`: 型を小文字にして `;` の前だけを取り、ラスタ画像・音声・動画の許可の表に当たり、`is_active_content_type` でないものだけ inline。返す Content-Type は正規化した値。`serve_attachment` の答えには常に `Content-Security-Policy: sandbox` | ✅ 試験 `xml_and_odd_types_from_the_client_are_never_inline`・`a_stored_svg_is_a_sandboxed_download_whatever_its_case` |
| A2 | #3 | `browser_navigate` を読んだ後は確認 (`AfterRead`)。カードに URL を出す。`changes()` を見ていた呼び手をカードの有無に揃える | ✅ `browser_host.rs` の `approval()`・`asks()`。試験 `fs_host` の facts |
| A3 | #3 | `browser_preview_html` の外への通信: 止められるなら止める。止められなければ `AfterRead` | ✅ 両方。WISP の口の `BrowserNetwork` (利用者ごと) でプレビューの間は止め、`browser_navigate` だけが開ける (ページはプレビューを空にしてから開く)。ただし封じは利用者ごとで、開け直す瞬間に古いページが残るので、持ち出しを止めるのは `AfterRead` のカード (完了の確認のときに見つけて足した)。試験 `a_shut_network_closes_open_streams_and_refuses_new_ones` |
| A4 | #6 | `batch_move_files`・`create_upload_dirs` に件数の上限と `spawn_blocking`。画面は上限ごとに分けて送る | ✅ 上限 1000 (`MAX_BATCH_MOVE_INOS`・`MAX_UPLOAD_DIR_PATHS`)。画面は `chunked` で分ける。試験 `a_batch_move_takes_only_so_many`・`an_unseen_folder_is_neither_used_nor_described`・`batchCopy.test.ts` |
| A5 | #6 | 長く開く SSE (`stream_logs`・`stream_events`・`stream_summary_events`・`jobs::events`) に利用者ごとの本数の上限。`stream_logs` は毎秒の読みをやめ、監査の書き込みで起きる | ✅ `open_counts::UserStreams` (種類ごと 32 本。1 つのタブがファイルの変化の流れを 2 本開くため。429 のあとは画面が間を空けてつなぎ直す)。`stream_logs` は監査の書き手の `audit_written` で起きる (最短 1 秒)。試験 `a_log_stream_waits_for_rows_and_one_user_holds_only_so_many`・SE-30 の試験を書き直した |
| A6 | #5 | `public_socket_origin` の代わりの値を `is_valid_ws_origin` で検査。502 の本文は決まった文にし、詳細はログだけ | ✅ `forwarded_host` は `is_valid_ws_origin` に通るものだけ。502 は「Collabora is not reachable」 |
| A7 | #4 | Collabora の枠の `allow` を `autoplay` だけにする。`access_token` を form POST で渡す (WebSocket の URL に残るかを確かめてから決める) | ✅ `allow="autoplay"`。form POST は行わない (下の「行わないもの」。dev の Collabora の `bundle.js` で、WebSocket の URL が `makeWsUrlWopiSrc("/cool/", doc + "?" + $.param(docParams))` で `docParams` に `access_token` を含むことを確かめた) |
| A8 | #7 | `v86.html` の `?url=` を `resolveRomUrl` と同じ規則で限る | ✅ `emulator-params.js` の `resolveContentUrl`。試験 `emulatorParams.test.ts` |
| A9 | #7 | `DrawioPreview` で `evt.source` を確かめる | ✅ `evt.source !== iframeRef.current?.contentWindow` |
| A10 | #7 | `latexToHtml` の塊の印を入力に現れない文字にする | ✅ 印は私用領域の `U+E000` で、入力から先に消す。印を含むアドレスは `#`。試験 `latexToHtml.test.ts` |
| A11 | #10 | `normalize_capture_date` を ASCII のときだけ切る。é の試験 | ✅ 試験 `a_capture_date_with_odd_characters_is_kept_not_cut` |
| A12 | #10 | `delete_file_points` の失敗を記録。写真の `queue.complete/fail` の失敗を記録 | ✅ `ingestion.rs` の 3 か所・`photo_index_worker.rs` の 7 か所・`stage_batch.rs` の 1 か所を `warn!` |
| A13 | #10 | `add_album_items` の 2 回目の読みをやめる | ✅ 1 回目の読みを `assets` に持ち、共有の検査はそれを見る |
| A14 | #10 | `fsops` の `compared` を古いものから刈る | ✅ 1024 件を超えたら `REMOTE_LISTING_FRESH` より古いものを刈る |
| A15 | #10 | `McpLease::drop` の重い片付けを tokio の手から外す (ロックの不変条件を保ったまま) | ✅ 終わりかけの名前を `ending()` に印し、ロックを放してから `end_server`。同じ名前の `take` だけが Condvar で待つ。待ちと片付けは多スレッドの実行時なら `block_in_place`。`drop` が戻るときに片付けが済んでいるのは前と同じ。root の試験 (`each_server_has_a_uid_and_a_home_of_its_own` ほか) はこの機械では飛ぶ |
| A16 | #11 | `DjvuPreview`: 失敗した `<script>` を外す・Viewer の `destroy()` | ✅ 型と試験 (tsc) |
| A17 | #11 | `tsxPreviewDocument` の誤りの表示を `textContent` に | ✅ `<pre>` の `textContent`。試験 `tsxPreviewDocument.test.ts` |
| A18 | #11 | モバイル: 同期のタイマーをログインしているときだけ。死んだ `isAdmin` を消す | ✅ `_rescheduleAutoSync` は `AuthStatus.ready` のときだけ。`isAdmin` を消した。`flutter analyze` 0 件 |
| A19 | #11 | `git-update.sh`: パスを付けてコミット・追跡中のファイルは名前の規則で断らない・鍵の型を足す | ✅ 試しのリポジトリで確かめた: 先にステージされた別のファイルは載らない・改名の古い側と削除が載る・追跡中の `.env` は通る・新しい `id_ed25519`・`.env` は断る |
| A20 | #11 | `80-commands.sh`: `--dev` の表示・`AI_CHAT_CODE_SANDBOX` の false→true を断る | ✅ `setting_value_in` で前後の値を比べる。一時ファイルは `die` の前に消す |
| A21 | #11 | 古い記述: `10-settings.sh` の `w`・`l`・`sandbox-broker.toml` のパス・`dead-pub-scan.sh`・`emulator.html` の `web-assets-dist.sh` | ✅ `check-settings-registry.sh` は OK (`LC_ALL=C`) |
| A22 | #9 | `load_toml_config.py`: `[env]` の名前の形・既知・生成・消した・予約の名前を断る | ✅ 試しの TOML で確かめた (`FOO;id;BAR`・`PATH`・`LD_PRELOAD`・表の名前・生成の名前を断り、`GOOD = "1 2"` は通る)。手元の 3 つの設定に `[env]` は無い |
| A23 | #9 | compose の秘密を YAML の文字列として書く (`$` は `$$`) | ✅ `yaml_str` (`"`・`\\` を逃がし `$` を `$$`)。改行は書く前に断る |
| A24 | #9 | `lxc file push` に `--mode 0600`・`cmd_apply_config` の一時ファイルを必ず消す・LDAP の確かめを位置引数で | ✅ `--mode 0600 --uid 0 --gid 0` (入れる台本は 0700)。shellcheck の SC2016 は理由付きで抑えた |
| A25 | #9 | CI: action を SHA で固定・`python3 -I`・shellcheck-py にハッシュ | ✅ 7 種の action を 40 桁の SHA に (タグは行末の注記)。shellcheck-py は wheel と sdist のハッシュで入れることを手元の venv で確かめた。dependabot は入れない (下の「行わないもの」) |
| A26 | #8 | `downloadToDirectory` は転送を追わない (`followRedirects: false`) | ✅ `flutter analyze` 0 件 |
| A27 | #12 | Cargo の使われない依存 15 件 (harness の `ts` feature も)・`ModelKind::Bundle`・`host_tools.rs` の古い allow | ✅ 15 件と harness の `ts` feature を消した。`ModelKind` は `kind`・`rows`・`up` の欄ごと消した (束の概念は無い)。`api.generated.ts` を作り直し、設定画面と翻訳の `purposes.bundle` も消した。`cargo check --workspace --all-targets` と clippy (`-D warnings`) が 0 件 |
| A28 | #12 | 画面: `admin.generated.ts`・`sessionTokens.generated.ts` を消す・`standaloneChatHost.ts` を試験の手伝いへ | ✅ `standaloneChatHost.ts` は `chat/testing/` へ。vitest の `src/chat`・`src/components/Config` 939 件が通る |
| A29 | #12 | `rag-score-distribution*.py` を消し、文書のリンクを直す | ✅ 文書の 3 か所は、消したことと残っているコミット (`33602f66`) を書いた。`check-doc-links.py` 0 件 |
| A30 | #12 | 追跡外の残骸を消す操作を user-actions に足す | ✅ `user-actions-2026-11-24.md` の U15 |
| A31 | #13 | 大きいファイルの分割 (別の方針の文書に分けて段にする) | ✅ `backend-large-file-split-2026-11-24.md` (plan/open) に段 S1〜S8 を書いた。分割そのものはそちらで進める |

## 行わないもの (理由は research)

- #5 の XSS としての対処 (成り立たない。A6 の堅牢化だけ行う)
- #4 の `access_token` の form POST (Collabora の画面は、WebSocket の URL (`/cool/<WOPISrc?access_token=…>/ws`) と
  WOPI の呼び出しに自分でトークンを載せる。POST にしても URL に載る場所の 1 つが減るだけで、狙いの「URL に出さない」は
  成り立たない。トークンは 1 ファイル・8 時間・ログインのセッションに結ばれ、Caddy に access log は無い)
- #7 (2) Netron・v86・EmulatorJS を不透明なオリジンへ (Netron は CSP と修正で既に防がれている。
  v86・EmulatorJS は Cookie つきの同じオリジンの取得が要り、移すと動かなくなる)
- #8 (1) 平文の禁止 (LAN と Tailscale の IP の http が壊れる)・(3) 同じオリジンへの遷移の制限
  (Authentik の再ログインが壊れる)。`thirdPartyCookiesEnabled` は既定と同じ値
- #10 (3) 非同期の中の小さな `std::fs`・(5) uid と名前で有界の表・(7) 予定 (既に重複を防いでいる)
- #11 (2) の `</script>` (既にエスケープ済み)・(3) x3d の blob (枠と一緒に消える)・
  (7) 設定の表の検査で `chat/` を見ること (chat は env を読まない)
- #9 の dependabot (PR を自動で開く外向きの仕組みで、main に直接入れる運用と合わない。固定した SHA は手で上げる。
  `scripts/check-shell.sh` の fm-audio の指摘と `RAG_SYSTEM_MCP_UID_CLAIMS` の SC2034 はこの変更の前からある)
- #12 の `benchmarks/` (11-24 に今の形と決めた)・レビューのスクリプト 2 本 (U13 で使う)
