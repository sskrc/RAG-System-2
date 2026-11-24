# GitHub Issue #2〜#13 の裏取り (2026-11-24)

> 11-24: ここから出た修正は全部入った (`github-issues-2-13-2026-11-24.md`、prs)。#13 の分割は
> `backend-large-file-split-2026-11-24.md` (plan) に移して、そこで進める。

11-24 に自動の監査から 12 件の Issue (#2〜#13) が起票された。直す前に、各主張がいまのコードで成り立つかを
読んで確かめた (ビルドも実行もしない、読むだけ)。ここには事実と判定だけを書く。直し方と順番は
`github-issues-2-13-2026-11-24.md` (plan)。

判定の語: **正しい** (書かれたとおり)・**一部** (一部だけ正しい、または前提が違う)・**誤り**。
「直さない」とするのは、主張が誤り・既に防がれている・直すと製品が悪くなる・意図した設計、のどれかのときだけ。
手間の大きさは理由にしない。

## まとめ

| Issue | 主張 | 判定 | 直すか |
| --- | --- | --- | --- |
| #2 | チャットの添付の Stored XSS | 正しい (重大) | 直す |
| #3 | browser_navigate / preview_html に読んだ後の確認が無い | 正しい | 直す |
| #4 | WOPI のトークンが URL に・iframe の allow | 一部 (影響は小さい) | allow は直す。POST は下記 |
| #5 | X-Forwarded-Host の未検査・502 の本文 | XSS は誤り・漏れは正しい (小) | 両方を固める |
| #6 | SSE の本数・一括操作の件数に上限が無い | 一部 | 一括操作と `stream_logs` を直す |
| #7 | ビューアの 4 点 | 一部 | (1)(3)(4) を直す。(2) は直さない |
| #8 | モバイルの通信 | ほとんど意図どおり | (2) だけ固める |
| #9 | セットアップと CI | 正しいが境界ではない | 直す (安い堅牢化) |
| #10 | バックエンドの 7 点 | 1 だけ本物のバグ | 1・4・6 と一部を直す |
| #11 | 画面・モバイル・スクリプトの 7 点 | 一部 | (3)(7 の走査) 以外を直す |
| #12 | 使われないもの | ほぼ正しい | 消せるものを消す。benchmarks などは残す |
| #13 | 大きいファイルの分割 | 数字は正しい | 段に分けて行う |

## #2 チャットの添付の Stored XSS — 正しい

- 添付の mime は、利用者が送った値がそのまま保存される (`ai_chat/persistence.rs` の `record_attachments`、
  `ai_chat/uploads.rs` の multipart の `content_type`)。サーバーのファイルを添える道だけは
  `sniff_server_file_mime` が中身から決める。
- `api/ai_chat.rs` の `attachment_headers` は `mime.starts_with("image/") && !mime.contains("svg")` と
  `audio/`・`video/` を inline にし、**保存した文字列をそのまま Content-Type に返す**。
  - 大文字の `image/SVG+xml` が通る (MIME の型は大文字小文字を区別しない)。
  - `image/x+xml`・`audio/x+xml` は XML の文書として開かれ、XHTML の `<script>` が走る
    (`api/files.rs` の `is_active_content_type` の説明と同じ理屈)。
- `serve_attachment` は `Content-Security-Policy: sandbox` を付けない (`guard_user_content` を通らない)。
  Caddy の全体の見出しにも `/api` 向けの CSP は無い。
- 公開の会話の共有 (`api/chat_shares.rs` の `public_chat_attachment`) が同じ `serve_attachment` を呼ぶ。
  ログインした利用者が仕込んだ添付を、リンクを開いた別の人がアプリと同じオリジンで実行する。

## #3 ブラウザの道具の確認 — 正しい

- `ai_chat/browser_host.rs` の `changes()` は Click・Type だけで、ほかの道具は `HostApproval::None`。
- 外への道 `browser_wisp.rs` は私的なアドレスと 80/443 以外の口を止めるだけで、公開のホストには行ける。
- 同じ通り道の `http_request` (許可のホスト以外)・`web_search`・yt-dlp の検索は、読んだ後は `AfterRead` で
  カードを出す。navigate はモデルが選んだ URL への GET なので、ここだけ穴になっている。
- `browser_preview_html` は `data:text/html,` でモデルの HTML を Gecko で開き、通信は WISP を通る。
  道具の説明自身が「外部通信は遮断されません」と書いている。デザインの手引き (`design/mod.rs`) は
  「外のファイルは読めません」と言うが、止めているのはデザインの枠 (CSP) で、プレビューは止めていない。

## #4 WOPI — 一部

- `DocumentPreview.tsx` で `access_token` が cool.html の URL に載るのは正しい。ただしトークンは 1 ファイル
  に結ばれ、8 時間で切れ、ログインのセッションと一緒に消える (`api/wopi.rs`)。Caddy に access log は無く、
  バックエンドはパスだけを記録し、Referrer-Policy は `strict-origin-when-cross-origin`。
- WOPI の作りでは、Collabora 自身が GetFile/PutFile と WebSocket の URL に `access_token` を載せる。
  form POST にしても、URL に載る場所の 1 つが減るだけ。(WebSocket の URL は確かめが要る)
- `allow="autoplay; camera; microphone; display-capture"` は最初のコミットからあり、理由が無い。
  同じオリジンの枠なので実際の権限は変わらないが、要らない宣言。

## #5 Collabora の X-Forwarded-Host — XSS は誤り・漏れは小さく正しい

- `api/collabora.rs` の `forwarded_host` は検査せず、`public_socket_origin` の代わりの値が `data-host` に
  そのまま入る。これはコードとしては正しい。
- ただし悪用はできない: Caddy (≥2.7、`trusted_proxies` 無し) は利用者の X-Forwarded-Host を捨てて Host から
  付け直す。Go は `"`・`<`・空白を含む Host を 400 で断る。バックエンドは 127.0.0.1 で、ループバックの番人が
  caddy と索引の利用者しか通さない。ブラウザに任意の Host を送らせる手も無い。
- 502 の本文に `http://127.0.0.1:9980` と reqwest の誤りが出るのは正しい。出るのは公開の `setup/constants.json`
  にある口だけだが、認証の無い答えに内部の誤りを出す理由は無い。

## #6 SSE と一括操作 — 一部

- `OpenCounts` は写真 (`photos/events.rs`、利用者ごと 16 本) と共有にだけある。
- `stream_logs` (`api/logs.rs`): 正しい。ログインした誰でも開け、**接続ごとに毎秒** FUSE と共有の SQLite の
  読み手を使う。接続数に比例して重くなるのはこれだけ。
- `stream_events`・`stream_summary_events` (`api/system.rs`): 一部。放送で待つので待機は只。
- `jobs::events`: 誤り (メモリの放送)。`get_children_stream`: 誤り (`end` で終わる有限の流れ)。
- `batch_move_files` (`api/files.rs`)・`create_upload_dirs` (`api/upload.rs`): 正しい。件数の上限が無く、
  同期の DB と rename を非同期の手の上で回す。本文の上限は 16 MiB。画面 (`useFileOperations.ts`・
  `FileUploadProvider.tsx`) は全部を 1 回で送っている。
- 利用者ごとの要求の速さの上限はどこにも無い。SSE の上限は増幅を抑えるだけ。

## #7 ビューア — 一部

1. `public/v86.html` の `?url=`: 正しい (影響は小)。`emulator-params.js` の `resolveRomUrl` は同じオリジンと
   `/api/fs/files/`・`/api/v1/public/shares/` に限るが、v86.html は限らない。外の円盤を CORS 付きで渡せば、
   こちらのドメインの上で任意の x86 の客が起動する (JS ではない、ネットワークの中継も無い)。
2. 同じオリジンの枠の `allow-scripts allow-same-origin`: 砂場が効かないのは正しい。
   - Netron は既に防がれている: `NETRON_CONTENT_SECURITY_POLICY` (Caddy と meta) が `script-src 'self'`・
     `connect-src 'self' blob: data:`・`frame-src 'none'`。`netron-hardening.patch` がモデルの文字列を
     `innerHTML` から外している (`netronSinks.test.ts`)。利用者の `.js` は `text/plain`+`nosniff` で返る。
   - v86・EmulatorJS は、Cookie つきの同じオリジンの Range 取得が要る。不透明なオリジンにすると読めなくなる。
3. `latexToHtml.ts`: `//evil` は `https://evil` (既に許している) と同じなので誤り。`@@HTML_BLOCK_n@@` を
   `\href` に入れると属性の中に塊が展開されるのは正しいが、塊の雛形が自分の `">` で閉じ、利用者の文字は
   全部エスケープ済みなので、壊れた HTML になるだけで処理器は入らない。出力は DOMPurify を通らず
   `innerHTML` に入る (`LatexPreview.tsx`)。
4. `DrawioPreview.tsx`: 正しい。`evt.origin` だけを見て `evt.source` を見ない。既定の編集器は diagrams.net。
   同じ画面に draw.io の枠が 2 つあると、片方の autosave が別のファイルを上書きしうる。

## #8 モバイル — ほとんど意図どおり

1. 平文の許可: 正しいが意図どおり。既定の `APP_PUBLIC_URL` が `http://<IP>:<口>` で、画面の例も LAN と
   Tailscale の IP。Android の `network_security_config` は IP の範囲を書けず、iOS の `NSAllowsLocalNetworking`
   は `*.ts.net` などの名前を通さない。止めると今の使い方が壊れる。
2. ダウンロードの転送: ほぼ誤り。Cookie は Dio の interceptor が最初の要求にだけ付け、dart:io は別のホストへの
   転送で Cookie を落とす。サーバーはファイルの取得で転送しない。
3. WebView: `thirdPartyCookiesEnabled: true` はプラグインの既定と同じで、セッションの Cookie は host-only・
   HttpOnly・SameSite=Lax。同じオリジンに限る `shouldOverrideUrlLoading` は、別の口の Authentik への
   再ログインを壊す。

## #9 セットアップと CI — 正しいが攻撃の境界ではない

1. TOML の `[env]` の名前: 正しい。`load_toml_config.py` の `[env]` の枝は、名前の形も、消した名前・生成する名前・
   既知の名前の検査も通らずに `continue` する。書くのは運用者自身 (0600) なので注入の境界ではないが、
   `PATH` や生成する名前を上書きでき、形の悪い名前は後の `${!name@Q}` を壊す。
2. compose の秘密: 一部。自動で作る値は `rand_b64` で記号を含まないが、運用者が値を置ける行 (`c`・`cbi`)
   なので `$`・`:`・`#` を含む値で compose が壊れる。
3. `/root/rag-dev.env` の権限と一時ファイル: 一部。`lxc file push` に `--mode` が無い。
   `cmd_apply_config` は途中の `die` で `$new`・`$old` (0600) を残す。
4. `/tmp` のリンクは人が見るための目印だけで無害。`50-identity.sh` の `bash -c "…${ldap_host}…"` は
   運用者の値だが、位置引数で渡すのが正しい形。
5. CI: 正しい。サードパーティの action がタグで、秘密を持つ段の前に走る。`pip install shellcheck-py` に
   ハッシュが無い。135・136 行だけ `python3 -I` が無い (ほかの行には付いている)。

## #10 バックエンド — 1 だけ本物のバグ

1. `media_metadata.rs` の `normalize_capture_date`: 正しい。4 と 7 の `:` で保証されるのは 4・5・7・8 の
   境目だけで、10・11・19 は多バイト文字の中に落ちうる (`"2024:01:0é 12:34:56"`)。入力はアップロードされた
   写真や動画の EXIF・ffprobe。`media-metadata`・`photo-events` の worker が panic して再起動を繰り返す。
2. `McpLease::drop` (`chat/base/src/mcp_confine.rs`): 正しい。全体の std の Mutex を持ったまま cgroup を
   殺し、`sweep_uid` で fork し、`remove_dir` を最大 2 秒待つ。tokio の手の上で走る。ロックを持つのは
   「同じ名前の次の `take` が uid をまだ使用中と見ない」ため (意図した不変条件)。root で stdio の MCP の
   最後のリースが終わるときだけ。
3. 非同期の中の `std::fs`: 正しいが全部 stat・一時ファイルの削除・40 バイトの書き込みで、大きな読みは無い。
4. 握りつぶし: 一部。`delete_file_points` は自分で記録しない。`ingestion.rs` の 3 か所のうち、空になった
   ファイルの削除 (275 行付近) は 6 時間ごとの掃除まで古いベクトルが残る。写真の `queue.complete/fail` は
   失敗すればリースが切れて再実行される (重複はするが失われない)。
5. 育つ HashMap: ほぼ誤り。`turns`・`user_turns` は利用者 (uid) ごと、MCP の `slots` は名前ごとで有界。
   `fsops` の `compared` (inode → 時刻) だけは刈られず、見た外部のフォルダの数だけ育つ。
6. 重複の読み: 正しい。`add_album_items` が同じ資産を 2 回読む (上限 500)。`place_options` は facet ごとに 1 回。
7. 予定の手動実行: 誤り。`run_schedule` が `SessionTurnGuard::acquire_within` を取り、2 つ目は「busy」で
   飛ばす。`update_schedule` が全体の無効を見ないのは、全体の無効が「一時停止」として働くための形。

## #11 画面・モバイル・スクリプト — 一部

1. `DjvuPreview.tsx`: 正しい。失敗した `<script>` が `data-loaded` 無しで残り、次の試みが永久に待つ。
   破棄は `innerHTML=''` だけで、同梱の Viewer の `destroy()` を呼ばない。
2. `tsxPreviewDocument.ts`: `</script>` は誤り (`tsxPreviewModule.ts` がエスケープ済み)。`e.stack` の
   `innerHTML` は正しいが、不透明なオリジンの枠の中で、ファイル自身の JS を走らせる設計なので表示の乱れだけ。
3. `x3d-frame.js` の blob: 誤り。ファイルごとに枠を作り直し、`x3d:ready` は 1 回だけ。枠と一緒に消える。
4. モバイルの `logout()`: `isAdmin` は読む所が無い (死んでいる)。`serverIdentity` は次のログインで入れ替わる。
   同期のタイマーがログアウト後も回るのは正しい (Cookie 無しで毎回失敗する)。
5. `git-update.sh`: 正しい。`git commit` にパスが無く、他人のステージも乗る (作業ツリーは共有)。
   追跡中の `deploy/content-security-policies.env` を `*.env` の規則が断る。`id_ed25519*`・`*.p12`・`*.pfx` が無い。
6. `80-commands.sh`: 正しい。`DEV_MODE=false` も空でないので `${DEV_MODE:+ --dev}` が常に `--dev` を出す。
   `AI_CHAT_CODE_SANDBOX` を false→true にした `apply-config` は、仲立ちのプログラム・gVisor・像を入れずに
   設定だけ書く (true→false は `99-main.sh` が意図して扱う)。
7. 古い記述: `check-settings-registry.sh` が `chat/` を見ないのは誤り (chat のクレートは env を読まないことを
   自分の番人の試験で守っている)。`10-settings.sh` の `w`・`l`、`sandbox-broker.toml` の古いパス、
   `dead-pub-scan.sh` の `gpu_probe.py` は正しい (説明だけ)。

## #12 使われないもの — ほぼ正しい

- Cargo の依存 15 件: 全部正しい (名前で src と build.rs を探して 0 件)。harness の `ts-rs` を外すなら
  `ts` feature の行も直す。`ModelKind::Bundle`: 正しい (`Serialize` だけで作る所が無い)。
  `host_tools.rs` の `allow(dead_code)` と「Nothing builds a set yet」: 正しい。
- `admin.generated.ts`・`sessionTokens.generated.ts`: 正しい (生成元の ai-chat-server は無い)。
  `chat/contract/src/guards.rs` が `chat/types` の `.ts` を 25 より多く数える番人がある (消すと 26)。
- `standaloneChatHost.ts`: 一部。試験の手伝い `chat/testing/fakeChatHost.ts` が使う。消さずに移す。
- `rag-score-distribution*.py`: 一部。「参照 0 件」は誤りで、`rag-score-threshold-2026-10-13.md` などが
  リンクしている。
- `benchmarks/`: 11-24 に「今の形のまま」と決めた (`cleanup-and-dev-redeploy-leftovers-2026-11-15.md` の C3)。
  `docs/architecture.md` がリンクしている。残す。
- `drop-review-item.py`・`mark-review-fixed.py`: 安全の点検 3 回 (SC・SD・SE) で使い、最終の再点検 (U13) が
  残っている。残す。
- 追跡外の残骸 (`apps/ai-worker/`・`apps/e2e-kit/`・`apps/ai-types/`・`native-stack/`・`.web-assets-dist/`・
  `searxng/core-config/`・`__pycache__`): どれも git に無い。`.web-assets-dist/` は消した
  `web-assets-dist.sh` の残り (`assets-dist.py` が書くのは `.assets-dist/`)。`public/emulator.html` に
  `web-assets-dist.sh` の古い案内が残っている。

## #13 大きいファイル — 数字は正しい

行数と関数の長さは全部一致した。`shares.rs` の約 4,250 行は試験。分け方の前例は `large-file-splitting-recipe`
(ファイルをフォルダにし、型は `mod.rs`、各片は `use super::*`)。ファイル名を名指す試験がある:
`chat/harness/src/guards.rs` (`mcp.rs`)・`src/common/disk_floor.rs` (`src/api/shares.rs`)・`src/lib.rs`
(`editor_collab.rs`・`files.rs`)・`shares.rs` 自身。継ぎ目がはっきりしているのは `shares.rs` (処理の群と試験)・
`fs_host::run_tool` (`FileTool` の `match`)・`mcp.rs` (起動・設定・結果の文字)・`search/rag.rs` (普通と論理式)。
