# GitHub Issue #2〜#13 の直し方 (2026-11-24)

調べたこと: `github-issues-2-13-triage-2026-11-24.md` (research)。判定の理由はそちらに書いた。
ここは直す順番と進み。1 件直して検証が通るごとに ✅ を付ける。

## 進捗

| # | Issue | 直すこと | 状態 |
| --- | --- | --- | --- |
| A1 | #2 | `attachment_headers`: 型を小文字にして `;` の前だけを取り、ラスタ画像・音声・動画の許可の表に当たり、`is_active_content_type` でないものだけ inline。返す Content-Type は正規化した値。`serve_attachment` の答えには常に `Content-Security-Policy: sandbox` | ✅ 試験 `xml_and_odd_types_from_the_client_are_never_inline`・`a_stored_svg_is_a_sandboxed_download_whatever_its_case` |
| A2 | #3 | `browser_navigate` を読んだ後は確認 (`AfterRead`)。カードに URL を出す。`changes()` を見ていた呼び手をカードの有無に揃える | ✅ `browser_host.rs` の `approval()`・`asks()`。試験 `fs_host` の facts |
| A3 | #3 | `browser_preview_html` の外への通信: 止められるなら止める。止められなければ `AfterRead` | ✅ 止めた。WISP の口の `BrowserNetwork` (利用者ごと)。プレビューで閉じ、`browser_navigate` だけが開ける。試験 `a_shut_network_closes_open_streams_and_refuses_new_ones` |
| A4 | #6 | `batch_move_files`・`create_upload_dirs` に件数の上限と `spawn_blocking`。画面は上限ごとに分けて送る | |
| A5 | #6 | 長く開く SSE (`stream_logs`・`stream_events`・`stream_summary_events`・`jobs::events`) に利用者ごとの本数の上限。`stream_logs` は毎秒の読みをやめ、監査の書き込みで起きる | |
| A6 | #5 | `public_socket_origin` の代わりの値を `is_valid_ws_origin` で検査。502 の本文は決まった文にし、詳細はログだけ | |
| A7 | #4 | Collabora の枠の `allow` を `autoplay` だけにする。`access_token` を form POST で渡す (WebSocket の URL に残るかを確かめてから決める) | |
| A8 | #7 | `v86.html` の `?url=` を `resolveRomUrl` と同じ規則で限る | |
| A9 | #7 | `DrawioPreview` で `evt.source` を確かめる | |
| A10 | #7 | `latexToHtml` の塊の印を入力に現れない文字にする | |
| A11 | #10 | `normalize_capture_date` を ASCII のときだけ切る。é の試験 | |
| A12 | #10 | `delete_file_points` の失敗を記録。写真の `queue.complete/fail` の失敗を記録 | |
| A13 | #10 | `add_album_items` の 2 回目の読みをやめる | |
| A14 | #10 | `fsops` の `compared` を古いものから刈る | |
| A15 | #10 | `McpLease::drop` の重い片付けを tokio の手から外す (ロックの不変条件を保ったまま) | |
| A16 | #11 | `DjvuPreview`: 失敗した `<script>` を外す・Viewer の `destroy()` | |
| A17 | #11 | `tsxPreviewDocument` の誤りの表示を `textContent` に | |
| A18 | #11 | モバイル: 同期のタイマーをログインしているときだけ。死んだ `isAdmin` を消す | |
| A19 | #11 | `git-update.sh`: パスを付けてコミット・追跡中のファイルは名前の規則で断らない・鍵の型を足す | |
| A20 | #11 | `80-commands.sh`: `--dev` の表示・`AI_CHAT_CODE_SANDBOX` の false→true を断る | |
| A21 | #11 | 古い記述: `10-settings.sh` の `w`・`l`・`sandbox-broker.toml` のパス・`dead-pub-scan.sh`・`emulator.html` の `web-assets-dist.sh` | |
| A22 | #9 | `load_toml_config.py`: `[env]` の名前の形・既知・生成・消した・予約の名前を断る | |
| A23 | #9 | compose の秘密を YAML の文字列として書く (`$` は `$$`) | |
| A24 | #9 | `lxc file push` に `--mode 0600`・`cmd_apply_config` の一時ファイルを必ず消す・LDAP の確かめを位置引数で | |
| A25 | #9 | CI: action を SHA で固定・dependabot・`python3 -I`・shellcheck-py にハッシュ | |
| A26 | #8 | `downloadToDirectory` は転送を追わない (`followRedirects: false`) | |
| A27 | #12 | Cargo の使われない依存 15 件 (harness の `ts` feature も)・`ModelKind::Bundle`・`host_tools.rs` の古い allow | |
| A28 | #12 | 画面: `admin.generated.ts`・`sessionTokens.generated.ts` を消す・`standaloneChatHost.ts` を試験の手伝いへ | |
| A29 | #12 | `rag-score-distribution*.py` を消し、文書のリンクを直す | |
| A30 | #12 | 追跡外の残骸を消す操作を user-actions に足す | |
| A31 | #13 | 大きいファイルの分割 (別の方針の文書に分けて段にする) | |

## 行わないもの (理由は research)

- #5 の XSS としての対処 (成り立たない。A6 の堅牢化だけ行う)
- #7 (2) Netron・v86・EmulatorJS を不透明なオリジンへ (Netron は CSP と修正で既に防がれている。
  v86・EmulatorJS は Cookie つきの同じオリジンの取得が要り、移すと動かなくなる)
- #8 (1) 平文の禁止 (LAN と Tailscale の IP の http が壊れる)・(3) 同じオリジンへの遷移の制限
  (Authentik の再ログインが壊れる)。`thirdPartyCookiesEnabled` は既定と同じ値
- #10 (3) 非同期の中の小さな `std::fs`・(5) uid と名前で有界の表・(7) 予定 (既に重複を防いでいる)
- #11 (2) の `</script>` (既にエスケープ済み)・(3) x3d の blob (枠と一緒に消える)・
  (7) 設定の表の検査で `chat/` を見ること (chat は env を読まない)
- #12 の `benchmarks/` (11-24 に今の形と決めた)・レビューのスクリプト 2 本 (U13 で使う)
