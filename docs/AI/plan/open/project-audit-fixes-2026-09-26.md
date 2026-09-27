# 全体監査 (PA-n) の修正方針 (2026-09-26)

調査: [project-audit-2026-09-25.md](../../research/open/project-audit-2026-09-25.md) (2026-09-26 に全件を再検証済み)。
項目番号 (PA-n / CI-n) はそちらのもの。ここには**どう直すか・どの順で直すか**と進捗だけを書く。事実・再現・行番号は調査の側を見る。

**未着手。** 対象は 303 件 (critical 8 / high 56 / medium 134 / low 105) と CI の 2 件。

## 進め方

- 1 件直して検証が通ったら、その行を `- [x] ✅` にし、調査の文書からその項目を消す (要約はコミットメッセージに残す)。直していない行に ✅ を先に付けない。
- 段の中の並びは依存の順。各段の「順序」に書いた前後は崩さない。
- 共通部品は、その段の最初の項目で作り、残りの項目はそれを使う。個別に直して済ませない (繰り返す型を止めるのがこの計画の目的)。
- 文書 (調査からの削除・この進捗表・prs) は、それが説明する修正と同じコミットに入れる。prs は段ごとに 1 ファイル (`prs/project-audit-<段の slug>-YYYY-MM-DD.md`)。
- DDL の変更 (PA-63 の AUTOINCREMENT、PA-137 の FTS 列) は 0001_init.sql を直接書き換え、dev の DB は作り直す。移行は書かない。
- 作業ツリーは他のセッションと共有している。コミットは自分のパスだけを add する。

## 順番の理由

1. **CI (段 0)** を最初に戻す。2026-09-23 から lint で止まっていて、CI では vitest と tsc が一度も走っていない。以後の修正の確認を CI に任せられるようにする。
2. **認証なし・他ユーザーから使える穴 (段 1〜4)**。critical 7 件と、それと同じ根の high。サーバーの配信 → 認可 → サンドボックス → フロントの同一オリジン実行の順。
3. **無言で文書を壊すもの (段 5)**。共同編集の PA-186 (critical) と、同じ保存経路の high。
4. **認可の抜け (段 6・7)**、**上書き・削除でのデータ消失 (段 8)**、**ワーカーが手動修正や索引を消すもの (段 9)**。
5. **プロセスの停止・ハング (段 10)**、**子プロセスと一時ファイル (段 11)**、**ストレージのバックエンド (段 12)**。
6. 段 13〜20 は互いにほぼ独立なので、段 5 以降と並行してよい。その中でも high を先に直す。段をまたぐ組は次の 3 つ:
   - 段 8 の PA-11 と段 15 の PA-242 は同じ日に出す (両方直らないと、同名アップロードの上書きダイアログが出ない)。
   - 段 10 の PA-202 は段 12 の PA-72 の後。
   - 段 4 の PA-38 と段 17 の PA-189 は同じ effect を触るので同じ PR。

## 決めること (着手の前に)

推奨を先に書いた。異論が無ければ推奨で進める。

| 項目 | 選択肢 | 推奨 |
| --- | --- | --- |
| PA-16 の env の重ね方 | (a) backend.env には運用者が明示した値だけを書く / (b) Rust 側で空と既定値を重ねない | (a)。(b) だと、既定値と同じ値を明示して強制することができない |
| PA-4 の /dav の認証 | Cookie 認証をやめて Basic だけにする / ヘッダを付けるだけにする | やめる。先に Web UI が /dav を Cookie で使っていないかを確かめる |
| PA-34 の非 UTF-8 | 符号化を推定して同じ符号化で書き戻す / 共同編集を断って読み取り専用にする | まず断る (S)。推定と書き戻しは PA-186 の正規化の部品ができてから |
| PA-153・PA-193 | ライブラリへのパッチとサニタイズ / opaque origin の iframe に閉じ込める | パッチとサニタイズを先に。閉じ込めは PA-176 と同じ配信の作業が要るので後 |
| SPA の CSP (`script-src 'self'`) | 入れる / 入れない | 入れる (段 4 の任意の項目)。ただし個別の修正の代わりにはしない |
| 規模 L の 3 件 (PA-86・PA-194・PA-203) | この計画の中でやる / 別の plan に切り出す | 着手するときに別の plan に切り出し、ここには結果だけを書く |

## 検証

- Rust: `rag-system-dev` で `cargo test --lib`、release ビルド、サービス再起動。直した穴ごとに回帰テストを 1 本足す (認可は「別のユーザーで 403/404」、配信は「応答ヘッダに CSP sandbox」、ワーカーは「失敗の結果で既存のデータが残る」)。
- フロント: eslint・tsc はホスト、vitest はコンテナ。画面は、共有の dev に書き込まずに /api/* を CDP で模擬して確かめる。パーサの上限は、細工したファイルを vitest に入れる。
- 共有の dev にはリクエストで書き込まない。書き込みの要る確認 (公開ページの発行・共有の作成など) は、単体テストか使い捨ての dev でやる。
- 構築スクリプト: 使い捨ての LXD コンテナで、新規セットアップと再セットアップの 2 回を通す。
- モバイル: flutter test と、実機 (Android / iOS) で同期と自動削除を 1 回ずつ。

## 進捗

| 段 | 内容 | 件数 | 状態 |
| --- | --- | --- | --- |
| 0 | CI を通す | 2 | ✅ 2026-09-27 |
| 1 | 能動的コンテンツの配信を 1 か所にまとめる | 5 | ✅ 2026-09-27 |
| 2 | 「読めるなら許す」をやめる (公開ページ・共有・名前の漏えい) | 12 | ✅ 2026-09-27 |
| 3 | run_code と AI の操作の境界 | 4 | ✅ 2026-09-27 |
| 4 | 信頼できない内容をアプリのオリジンで動かさない (フロント) | 9 | ⬜ |
| 5 | 共同編集・保存で文書を壊さない | 12 | ⬜ |
| 6 | ファイル操作の認可を 1 か所にまとめる | 9 | ⬜ |
| 7 | 写真の人物・グループの認可 | 11 | ⬜ |
| 8 | 上書きと削除でデータを失わない | 14 | ⬜ |
| 9 | ワーカーの失敗・SKIP を空の成功にしない | 22 | ⬜ |
| 10 | プロセスを止めない (panic・DoS・async 文脈の同期処理・設定) | 22 | ⬜ |
| 11 | 子プロセスと一時ファイルの後始末 | 16 | ⬜ |
| 12 | ストレージのバックエンド (gdrive・ミラー・複数バックエンド・VFS) | 12 | ⬜ |
| 13 | 写真の検索と索引 (バックエンド) | 16 | ⬜ |
| 14 | AI チャット | 14 | ⬜ |
| 15 | フロントの共通の約束 (API クライアント・ジョブ表示・設定画面・キー) | 31 | ⬜ |
| 16 | 写真 UI | 11 | ⬜ |
| 17 | ビューア | 49 | ⬜ |
| 18 | 構築スクリプトと公開面 | 19 | ⬜ |
| 19 | モバイルアプリ | 9 | ⬜ |
| 20 | 利用者向け文書 | 6 | ⬜ |
| 21 | 記録 — research と plan を done へ | — | ⬜ |

各行の括弧は (severity・規模)。規模は S = 1 か所・数十行、M = 数か所・テスト込み、L = 設計の変更。

---

## 段 0. CI を通す

- [x] ✅ **CI-1** OverlayScrollbar.tsx:116 の `measure()` を effect の本体から外す (react-hooks の lint の直し方 3 型のどれか。初回の計測は ResizeObserver の最初のコールバックか rAF に任せる)。直すと CI で vitest と `tsc -b` が 09-23 以来はじめて走るので、そこで落ちたものもこの段で直す。 **→ 2026-09-27**: OverlayScrollbar の effect 本体の measure() を消した (初回は ResizeObserver の最初の通知が測る)。コンテナで pnpm lint (error 0)・pnpm test (866 件)・tsc -b が通った
- [x] ✅ **CI-2** `cargo update -p rustls` で 0.23.45 以上にする。ldap3 を 0.12 系にして `tls-rustls-ring` 機能に切り替え、rustls 0.21 / rustls-webpki 0.101 / ring 0.16 を依存から消す。LDAP の接続部の API の差分を直し、dev で SSSD 経由の認証を 1 回通す。audit.toml の除外は増やさない。 **→ 2026-09-27**: ldap3 を 0.12.1 (tls-rustls-ring) にして rustls 0.21 / rustls-webpki 0.101 / ring 0.16 を依存から消し、rustls を 0.23.45 にした。cargo audit は脆弱性 0 (警告 8)、cargo check --bins と cargo test --lib (471 件) が通った。ldap3 を使うのは WebDAV の Basic 認証だけで、呼んでいる API は 0.12 でも同じ

## 段 1. 能動的コンテンツの配信を 1 か所にまとめる

根: `inline_content_guard_headers` を通る経路だけが CSP sandbox で守られていて、判定も +xml を見落とす。

**共通部品**: files.rs に `guarded_inline_response(content_type, body)` を作り、nosniff・CSP sandbox・(必要なら) Content-Disposition をまとめて付ける。ユーザーのバイト列をインラインで返す経路は、すべてこれを通す。公開ページは PUBLISHED_PAGE_CSP を渡す版を使う。

**順序**: 判定の PA-2 を先に。残りは判定を使う側。

- [x] ✅ **PA-2** (critical・S) `is_active_content_type` を「text/html・text/xml・application/xml・application/xhtml+xml・image/svg+xml、またはサブタイプが +xml で終わるもの」に広げる。単体テストに rss / atom / rdf / x3d / dae を足す。 **→ 2026-09-27**: 判定を「text/html・text/xml・application/xml、またはサブタイプが +xml で終わるもの」にした (files.rs の is_active_content_type)。rss / atom / rdf / x3d / collada を含む表のテスト
- [x] ✅ **PA-1** (critical・S) アーカイブ内エントリの抽出応答 (get_archive_file_content) を共通部品に通す。公開共有の /archive/extract も同じ関数なので一緒に直る。 **→ 2026-09-27**: 共通部品 guard_user_content (files.rs) を作り、アーカイブ内エントリの抽出応答に通した。get_file_content_impl の 2 か所も同じ部品に寄せ、inline_content_guard_headers は消した
- [x] ✅ **PA-3** (critical・S) serve_page の index 経路 (index.html / htm / xhtml) とディレクトリ一覧の HTML にも nosniff と PUBLISHED_PAGE_CSP を付ける。単一ファイル経路と応答の組み立てを 1 関数にする。 **→ 2026-09-27**: pages.rs に published_file_builder を作り、index 経路・ディレクトリ一覧・単一ファイルの 3 つの 200 を全部これにした (nosniff + PUBLISHED_PAGE_CSP)
- [x] ✅ **PA-4** (critical・S) WebDAV の handle_get (GET・HEAD・Range) を共通部品に通す。/dav の Cookie 認証をやめる (「決めること」)。 **→ 2026-09-27**: WebDAV の common_file_builder が Content-Type と guard を持つようにし、GET / HEAD / Range の 4 経路が必ず通るようにした。/dav はセッション Cookie を受けず Basic だけにした (フロントは /dav の URL を表示するだけで Cookie では使っていない)。Cookie 付きの /dav が 401 + WWW-Authenticate になるミドルウェアのテスト
- [x] ✅ **PA-29** (high・S) Google Drive OAuth コールバックの popup_response で、JSON の `<` `>` `&` と U+2028 / U+2029 を `<` などに置き換えてから `<script>` に埋める (common に `json_for_script_tag`)。error_description は長さを切る。 **→ 2026-09-27**: common/util.rs に json_for_script_tag (< > & と U+2028/2029 を \uXXXX に) を作り popup_response で使った。error は 300 文字で切る。dev で </script> 入りの error_description を送り、エスケープされて返ることを確かめた

## 段 2. 「読めるなら許す」をやめる

根: `check_visible` はゴースト可視 (子孫に見えるものがあるディレクトリも見える) を含むのに、発行・トークンの開示・書き込み・名前の開示の判定に使われている。

**共通部品** (api/util.rs):

- `check_visible_direct(state, inode, uid)` — ゴーストを含まない可視。
- `can_manage(state, inode, uid)` — 所有者か、ACL の Write / Admin か、管理者。

**順序**: PA-152 → PA-155 → PA-51 (PA-51 は PA-152 で作り直す解錠の上に載る)。SSE の PA-21 と PA-23 は一緒に。

- [x] ✅ **PA-152** (critical・M) publish_page を `can_manage` に限る。serve_page は各段で発行者 (page.owner_uid) の `check_visible_direct` を確かめ、ディレクトリ一覧も同じ条件で絞る (shares の share_scope と同じ形)。同じ slug の再発行は元の所有者か管理者だけ。list_pages は自分のページだけ (管理者は全件)。 **→ 2026-09-27**: 発行は check_writable (共有リンクの作成と同じ権利)。同じ slug の再発行は元の所有者か管理者だけ (他人は 409)。serve_page は根・各段・index・一覧を発行者の check_visible で確かめ、発行者が見えなくなったページは 404。list_pages は自分のページだけ (管理者は全件)。can_manage は作らず check_writable で足りた。テスト 4 本
- [x] ✅ **PA-155** (high・S) list_shares / list_all_shares は、created_by が自分の行 (管理者は全行) にだけ token を返す。他人の共有は token を伏せた要約にする。delete_share の条件とも揃える。ShareSection は token の無い行を表示できるようにする。 **→ 2026-09-27**: token は作成者と管理者にだけ返し、他人の共有は token を null にして、取り消し用の不透明な handle (common/util.rs の share_handle、解錠 Cookie とは別の HMAC) を返す。delete_share は token か handle を受ける (権限は従来どおり作成者・管理者・書き込み権)。list_all_shares (ダッシュボード) は自分の共有だけ。ShareSection は handle で削除し、token の無い行はリンクを出さず「他のユーザーのリンク」と表示。テスト 2 本
- [x] ✅ **PA-51** (medium・S) `sign_access_token(token, binding)` に束縛する値 (password_hash か発行ごとの乱数) を足し、公開ページと共有の両方で使う。Cookie に Max-Age を付ける。 **→ 2026-09-27**: sign_access_token / verify_access_token に binding (保存しているパスワードのハッシュ) を足し、公開ページと共有の両方で使う。パスワードを変えると古い解錠 Cookie は通らない (テストを足した)。Max-Age はセッション Cookie と同じく付けていない (ブラウザを閉じるまで)
- [x] ✅ **PA-177** (low・S) 公開共有の /metadata と写真 API に公開用の応答型 (名前・大きさ・mtime・種別・共有ルートからの相対パス) を作り、絶対パス・ACL・xattr・ino を出さない。 **→ 2026-09-27**: 公開共有の /metadata は PublicInodeMetadata (名前・大きさ・mtime・uuid・MIME) だけを返す (フロントは使っていない経路)。公開ギャラリーの virtual_path は共有内の相対パスに書き換える (絞り込みで使うので欄は残す)。テスト 2 本
- [x] ✅ **PA-9** (high・S) PROPPATCH で `check_writable` を要求する (ゴースト可視だけのディレクトリは拒否)。名前 255B・値 64KiB・プロパティ数の上限を FUSE と揃え、serialize_xml_node の xmlns の二重宣言を直す。 **→ 2026-09-27**: PROPPATCH に check_writable を要求し、名前 255B・値 64KiB・1 資源 64 個の上限を入れた。serialize_xml_node は同じ要素で同じ prefix を二度宣言しない。検証中に、子を持つ要素の開始タグが > で閉じられず、入れ子の値が壊れて保存されていた不具合も見つけて直した (テストで往復を確かめる)
- [x] ✅ **PA-113** (low・S) PROPFIND で xattr の dead property を出すとき、整形式の XML でなければテキストとしてエスケープする (PA-9 と同じ場所)。 **→ 2026-09-27**: PROPFIND は dead property の値が整形式の断片 (fragment で包んで roxmltree が通る) のときだけ生 XML で出し、それ以外はテキストとしてエスケープする。テスト 1 本
- [x] ✅ **PA-160** (medium・S) ディスク使用量のツリーでは、見えない子をノードにしない (「その他 (権限なし)」の件数に畳む)。 **→ 2026-09-27**: ディスク使用量のツリーで見えない子はノードごと落とす (名前の無い denied を返して親が捨てる)。テスト 1 本
- [x] ✅ **PA-161** (medium・M) ファイル変更の SSE は、Created / Renamed では子そのものの可視性を見る。Deleted は親が直接見える (`check_visible_direct`) ときだけ名前を付け、それ以外は名前を伏せた「親が変わった」通知にする。 **→ 2026-09-27**: fs_event_visible を fs_event_for_viewer にした。作成・改名は子そのものが見えるときだけ、削除は親が見えるときに名前と uuid を空にして流す (フロントは parent_ino で再取得するだけで名前を使っていない)。check_visible_direct は要らなかった。テスト 1 本
- [x] ✅ **PA-21** (high・S) 公開共有の写真 SSE で、閲覧者が付けた dir_prefixes を捨てる。サーバーが決めた範囲は別のフィールド (forced_root) で持ち、AND 条件として必ず先に判定する。 **→ 2026-09-27**: PhotoEventsQuery にクライアントが指定できない scope_root (#[serde(skip)]) を足し、公開共有の SSE は閲覧者の dir_prefixes を捨てて scope_root を入れる。photo_basic_event_matches はこれを AND で先に判定する。テスト 1 本
- [x] ✅ **PA-23** (high・M) 写真 SSE に出す直前に、クライアント向けの形 (asset_id・ino・種別だけ) に変換してパスと uuid を落とす (events.rs に `redact_for_client`)。AssetsMoved は移動先の親が購読者に見えるときだけ、共有では共有ルートの配下のときだけ通す。 **→ 2026-09-27**: SSE に出す直前に redact_photo_event_for_client で virtual_path・file_uuid・old_path・new_path を空にする (ディレクトリ共有もアルバム共有も)。フロントは id と種別しか使っていない。ログイン済みの購読者への削除・移動は id だけになったので届けたまま。scope_root 付きの購読者には自分の範囲内の移動だけ。テスト 2 本
- [x] ✅ **PA-14** (high・M) OIDC 由来の管理者の集合を「uid → 期限」の表にし、期限切れは無視して掃除する。ログアウトとフロントチャネルログアウトで外す。SMB / FUSE / WebDAV でも、剥奪が admin セッションの寿命 (既定 1 時間) で効くようにする。 **→ 2026-09-27**: common/admin_grants.rs の OidcAdminGrants (uid → 期限) に置き換えた。期限はその admin セッションが切れる時刻 (issued_at + FS_ADMIN_SESSION_MAX_AGE_SECONDS)。ログアウトで取り消す。API と FUSE が同じ表を読むので SMB / FUSE / WebDAV でも同じ時刻で外れる。フロントチャネルログアウトは Cookie が届かないので対象外。テスト 2 本
- [x] ✅ **PA-114** (low・S) 初回セットアップの /api/setup/defaults は秘密の値を返さず、「設定済み」だけを返す。handle_setup は空なら env の値を使う。 **→ 2026-09-27**: defaults は oidc_client_secret を空にして oidc_client_secret_configured を返し、backends から Google の client secret と refresh token を落とす。セットアップの送信で空欄なら既存 (env) の値を残す。フロントの検証と placeholder を合わせた

## 段 3. run_code と AI の操作の境界

**共通部品**: ai_chat/fs_helpers.rs に `read_capped(path, cap)` (先に大きさを見て、読み込みも cap+1 で打ち切る)。

- [x] ✅ **PA-5** (critical・S) collect_outputs は `entry.file_type()` (リンクを辿らない) で通常ファイルだけを候補にし、`O_NOFOLLOW` で開いて fstat の長さで上限を判定する。シンボリックリンクと通常でないファイルは捨てた数に数える。symlink を置いた work_dir の回帰テストを足す。 **→ 2026-09-27**: collect_outputs は DirEntry::file_type() (リンクを辿らない) で通常ファイルだけを候補にし、read_regular_file_capped が O_NOFOLLOW|O_NONBLOCK で開いて fstat で通常ファイルかと大きさを確かめ、cap+1 で読み止める。symlink・FIFO・上限超えの単体テストと、実際のサンドボックスで /etc/hostname へのリンクが集まらないことを確かめるテストを足した
- [x] ✅ **PA-52** (high・S) 入力ファイルは読む前に inode.size を残りの予算と比べ、読み込みも `read_capped` にする。 **→ 2026-09-27**: ai_chat/fs_helpers.rs に read_capped (開いたハンドルの長さで先に断り、読み込みも cap+1 まで) を作り、collect_inputs は inode.size を残り予算と比べてから read_capped で読む
- [x] ✅ **PA-54** (medium・S) open_original_file の画像は、上限を超えたら原本を読まず、解析用の縮小画像を使う (または `read_capped` で断る)。 **→ 2026-09-27**: open_original_file の画像は read_capped で読み、64 MiB (か AI_CHAT_DIRECT_IMAGE_MAX_BYTES の大きい方) を超えるものは読まずに断る (縮小コピーを指定するよう案内)。縮小画像を作る部品は既存に無く、全部読まずに作れないので断る形にした
- [x] ✅ **PA-17** (high・S) AI の ffmpeg 変換は、出力先 (変換元の親) に `check_writable` を要求する。確認カードを出す前の準備段でも同じ確認をする。 **→ 2026-09-27**: ensure_conversion_output_writable (変換元の親に check_writable) を作り、確認カードを出す前 (tools.rs) と実行時 (operations.rs) の両方で呼ぶ。テスト 1 本

AI チャットの削除で親を確かめていない件は、段 6 の PA-8 で直す。

## 段 4. 信頼できない内容をアプリのオリジンで動かさない

根: `allow-scripts allow-same-origin` の同一オリジン iframe と、サニタイズしない DOM への挿入。

**共通部品**:

- DOMPurify を依存に足す。
- svgSanitize.ts に、DOM 要素をその場で掃除する `sanitizeSvgElement` を足す。
- ベンダリングした Netron へのパッチをファイルで持ち (scripts 側)、再ベンダリングで当て直せるようにする。
- メール本文用の `buildMailSrcDoc` (srcDoc の先頭に CSP の meta を差す)。

- [x] ✅ **PA-153** (critical・M) foliate の本を自前で makeBook() して各 section.load() を包み、返った文書を DOMPurify (script / iframe / object / embed / on* / javascript: を除く) にかけて blob: を作り直す。 **→ 2026-09-27**: utils/bookSanitize.ts: EbookPreview は makeBook() で本を作り、sanitizeBookSections で各 section.load() を包んでから view.open(book) する。包んだ load は foliate の blob: の文書を取り、DOMParser で解析して DOMPurify を IN_PLACE でかけ (script・on*・javascript:・iframe/object/embed/base/meta を除き、link は stylesheet だけ、blob: の URL は残す)、新しい blob: を返す。DOMPurify の WHOLE_DOCUMENT は XHTML を <body> の中に入れ直してしまうので使わない。dompurify と jsdom (テスト用) を依存に足した。jsdom でのテスト 3 本。実ブラウザでの確認はしていない
- [x] ✅ **PA-39** (high・S) GraphvizPreview は appendChild の前に `sanitizeSvgElement` を通す (javascript: の href を落とす)。 **→ 2026-09-27**: svgSanitize.ts に sanitizeSvgElement (要素をその場で掃除、根も対象) を足し、GraphvizPreview は appendChild の前に通す。sanitizeSvgMarkup と同じ走査を共有。jsdom のテスト 3 本
- [x] ✅ **PA-193** (high・M) (1) Netron の view.js で、モデル由来の文字列を innerHTML に入れる箇所を textContent にするパッチを当てる。(2) 本文 API が .js / .mjs をインラインで返すときは text/plain にし、アップロードした JS で `'self'` の CSP を抜ける手をアプリ全体で塞ぐ (段 1 の共通部品で扱う)。 **→ 2026-09-27**: ベンダリングした Netron の view.js で、モデル由来の文字列が入る innerHTML (パン屑・graph/function/object の名前・type・description・_bold/_code/_info・ノード名・量子化・エラー文) を view.escape か textContent にし、markdown レンダラの raw HTML トークンと http(s)/mailto/相対以外のリンク・画像を無害化した。差分は scripts/patches/netron-hardening.patch (再ベンダリング後に git apply)。本文 API の配信の型を変える案は、HTML プレビューとの兼ね合いを別に確かめるため後に回した (下の残り)
- [x] ✅ **PA-234** (medium・S) 同じパッチで Netron の consent() と age() を無効にし、index.html の CSP に connect-src 'self' を足す。 **→ 2026-09-27**: 同じパッチで browser.js の age / consent / telemetry を即 return にし、index.html の CSP に connect-src 'self' blob: data:・object-src 'none'・base-uri 'self' を足した
- [ ] (PA-193 の残り) 本文 API がユーザーの .js / .mjs をスクリプトとして読める型で返す点を見直す。HTML プレビューの埋め込み (fetchInlineAsset は応答の型をそのまま data: URL に使う) と PA-38・PA-189 の作業の中で、互換を確かめてから決める。
- [ ] **PA-38** (high・M) /relative の解決に「基準ファイルの所有者 (共有なら共有の作成者) からも見えること」を 2 人目の主体として課す。srcDoc の先頭に connect-src 'none' などの CSP meta を差す。段 17 の PA-189 と同じ PR。
- [x] ✅ **PA-222** (medium・S) 共同編集の相手の色は awareness の値を使わず、相手の id から手元で作る。 **→ 2026-09-27**: 共同編集の相手の色を、hsl(...) か hex の形だけ通す safeRemoteColor にした (それ以外は colorFromId で id から作る)。<style> への CSS 注入を止めた
- [x] ✅ **PA-175** (medium・S) EmailPreview と MsgPreview で `buildMailSrcDoc` を使い、既定では外部の画像やスタイルを読まない (「外部画像を表示」で img-src に https: を足す)。cid: は添付の blob: に置き換える。 **→ 2026-09-27**: utils/mailSrcDoc.ts の buildMailSrcDoc: srcDoc 先頭に CSP meta (default-src none・img/media は data: blob: のみ・style は unsafe-inline+data:・font は data:) を差し込む。EmailPreview と MsgPreview の両方で使う。外部画像・トラッキングピクセル・リモート CSS/フォントを既定で止める。allowRemote で img/media に https: を足せる (今は未使用)。テスト 3 本
- [x] ✅ **PA-185** (low・S) 添付の URL はメールが変わったときだけ作り、変わったら前の分を revoke する (PA-175 と同じファイル)。 **→ 2026-09-27**: EmailPreview の添付 URL を useMemo で email ごとに 1 回作り、変わるとき・アンマウントで revoke する (描画のたびに作らない)。MsgPreview は effect 内で作るので元から問題なし
- [x] ✅ **PA-231** (medium・S) createAssetResolver で、自オリジン以外の http(s):// と // を素通しせず遮断する。X3D の srcdoc にも CSP を足す。 **→ 2026-09-27**: createAssetResolver は normalizeAssetReference が弾いた参照のうち data:/blob:/解決済み URL だけ通し、外部 (http(s)/`//`/file:) は data:, にして遮断する。X3dPreview の srcdoc に CSP を足し (script/style は自オリジン、img/media/connect は blob:/data: のみ)、外部テクスチャの取得を止めた。テストを更新
- [ ] (任意) SPA の応答に `script-src 'self'` の CSP を付ける。上の XSS を弱める長期の対策。foliate の blob: と Netron の srcdoc は CSP だけでは塞げないので、個別の修正の代わりにはならない。

## 段 5. 共同編集・保存で文書を壊さない

**共通部品**:

- サーバーでの本文の正規化 (editor_collab.rs): 符号化の判定 (encoding_rs)、BOM の除去、改行を Monaco と同じ「多数派 1 種」に揃える。元の書式 (BOM・改行・符号化) はセッションに持ち、save_document で書き戻す。
- セッションのエポック: snapshot に載せ、クライアントは違うエポックの snapshot をマージしない。
- 保存の約束: onSave は「保存できた本文」を返し、overlay はそれで dirty を判定する。

**順序**: PA-186 → PA-34 (正規化が前提) → PA-33 (エポック) → PA-217 (エポックが無いまま手元の差分を送ると PA-33 を自分で起こす) → PA-40・PA-190 (保存の約束の上) → PA-79 (3-way マージは正規化した文字列が前提)。

- [ ] **PA-186** (critical・M) 正規化をセッションの作成時に入れる。sync_disk_content の比較も正規化した文字列で行う。クライアントには、bind のときに model.getValue() と Y.Text が食い違ったら bind を拒否して読み取り専用に落とす番兵を足す。BOM 付き・改行混在の回帰テスト (y-monaco を node で動かす) を足す。
- [ ] **PA-34** (high・M) 非 UTF-8 の扱い (「決めること」)。
- [ ] **PA-33** (high・M) エポックを入れる。違うエポックの snapshot を受けたら、手元の未保存の差分だけを退避して載せ直すか、読み直しを促す。
- [ ] **PA-217** (medium・M) save() は、未送信の更新があるかソケットが開いていなければ、手元の差分を保存の要求に載せる (サーバーは適用してから書く) か、保存を断る。応答の本文と手元が違えば dirty のままにする。
- [ ] **PA-40** (high・S) 「保存して閉じる」は保存の成否を見て、失敗なら閉じない。保存中はボタンを無効にする。
- [ ] **PA-190** (high・M) .xml を拡張子だけで MusicXML に回さない (中身で score-partwise / score-timewise を見る)。MusicXmlViewer の CODE タブに、readOnly (共有) と dirty・保存の配線を足す。
- [ ] **PA-79** (medium・M) 外部の書き込みの取り込みを、saved_text を共通の祖先にした 3-way マージにする。重なる部分は disk 側を採って通知する。
- [ ] **PA-107** (medium・S) 前後送りで要求の世代を持ち、古い応答を捨てる。CollaborativeMonacoEditor は model.setValue の間の onChange を無視し、プログラムからの反映を下書きとして扱わない (調査の補足にある仕組み)。
- [ ] **PA-212** (medium・S) MIDI の引き継ぎに fileId を持たせ、今のファイルと一致するときだけ渡す。
- [ ] **PA-82** (medium・S) 共同編集は大きさの上限 (設定表に 1 行) を超えたら断り、フロントは従来の保存に落とす。snapshot の直列化の clone を減らす。
- [ ] **PA-133** (low・S) 接続数の加算を WebSocket のアップグレードの後に移す (PA-82 と同じ関数)。
- [ ] **PA-81** (medium・M) 共有の WOPI トークンに対象の file_uuid をクレームで持たせ、識別子を `share_<token>_<file_uuid>` にする。

WOPI の更新競合 (PA-80) は、PA-30 と同じ PutFile の経路なので段 8 で直す。

## 段 6. ファイル操作の認可を 1 か所にまとめる

**共通部品**:

- `authorize_unlink(state, parent, target, uid)` — 名前を外す操作の認可。親の Write、sticky bit (親か対象の所有者か管理者)、対象が見えること、ディレクトリなら配下の各ディレクトリの Write (と sticky) を、消す前に全部確かめる。
- `can_change_acl` / `can_change_owner` — FUSE と Web で共有する。

入口 (全部これを使う): delete_file、create_directory と upload の overwrite、WebDAV の DELETE と MOVE、rename_file、batch_move、AI チャットの削除、FUSE の unlink / rmdir / rename。

- [ ] **PA-8** (high・M) `authorize_unlink` を作り、上の入口に入れる。AI チャットの execute_delete_file も親を確かめる (調査の補足)。
- [ ] **PA-42** (medium・S) rename_file と batch_move_files (移動元の親) も `authorize_unlink` を通す。rename は対象ではなく親の Write を要求する。
- [ ] **PA-67** (medium・S) ディレクトリでは ACL の Read を Execute とみなす (Inode::check_acl に 1 条件)。FUSE の名前を外す系も `authorize_unlink` を使う。
- [ ] **PA-132** (low・S) ユーザーによって可視性が分かれる inode は、entry / attr の TTL を 0 で返す。
- [ ] **PA-6** (high・M) 再帰 ACL での所有者の書き換えは、値が実際に変わるときだけにし、配下へ広げるのは明示フラグがあるときだけにする。非管理者の再帰は、配下ごとに `can_change_acl` を確かめる。フロントは所有者欄が変わったときだけ owner を送る。
- [ ] **PA-27** (high・S) removexattr("system.acl") で `can_change_acl` を呼ぶ。user.* などの set / remove は所有者か Write を要求する。
- [ ] **PA-68** (medium・S) FUSE の chown で uid を変えられるのは root と管理者だけにし、所有者には gid の変更だけを (所属を確かめて) 許す。判定は `can_change_owner`。
- [ ] **PA-130** (low・S) 所有者には mode に関係なくエントリと属性を見せ、中身の読み取りだけを mode / ACL で判定する。
- [ ] **PA-48** (medium・S) WebDAV の PUT / MKCOL / MOVE / COPY で作る名前に validate_component_name を通す。

## 段 7. 写真の人物・グループの認可

**共通部品**:

- store に `person_ids_with_visible_assets(visibility, index_uid, ids)` と `cluster_ids_with_visible_assets(...)`。既にある `append_asset_visibility_filter` を使い、EXISTS 1 本で判定する (foreign バックエンドの分だけ Rust で補う)。
- visibility.rs に `require_person_visible` / `require_person_group_visible` / `require_similarity_group_visible` / `require_asset_writable`。Result<_, Response> を返し、ハンドラの先頭で呼ぶ。
- ai_chat/rag_search.rs の複製 (photo_person_has_visible_assets) も上に置き換える。

**順序**: PA-58 → PA-18・PA-55 → 各ハンドラ → PA-59。

- [ ] **PA-58** (medium・M) 上の SQL の判定を作り、visibility.rs の 2 関数と ai_chat の複製を置き換える (先頭 24 件で判定するのをやめる)。
- [ ] **PA-18** (high・M) AI の photo_people と photo_search の人物の解決を、見える人物の中だけで行う。
- [ ] **PA-55** (medium・S) 写真検索の resolve_people_from_query も、見える人物の中だけで照合する (LIKE のフォールバックも)。
- [ ] **PA-22** (high・S) patch_person の先頭で `require_person_visible`、primary_cluster_id にも clusters_visible。
- [ ] **PA-56** (medium・S) assign_cluster_to_person で、payload.person_id に `require_person_visible`。
- [ ] **PA-57** (medium・S) patch_similarity_group は、更新の前に `require_similarity_group_visible` (1 件だけ読む関数を新設)。
- [ ] **PA-60** (medium・S) patch_person_group とメンバーの移動の先頭で `require_person_group_visible`。list_person_groups も、見える人物のいないグループを返さない (調査の補足)。
- [ ] **PA-59** (medium・M) list_face_clusters は LIMIT の前に SQL で可視性を絞り、has_more / next_offset を返す。list_similarity_groups も同じ形にする (調査の補足)。フロントは続きを読む。
- [ ] **PA-204** (medium・S) プレビューの再生成と再索引は `require_asset_writable` (書き込み権か所有者か管理者)。
- [ ] **PA-25** (high・M) 類似グループの一覧 (GET) から prune / backfill を外して photo_similarity_worker に移し、GET は reader で SELECT だけにする。PATCH の後の読み直しも 1 件だけ読む関数にする。
- [ ] **PA-122** (low・S) 空の人物グループの削除は、今回の操作でメンバーが減ったグループだけにする。

## 段 8. 上書きと削除でデータを失わない

**共通部品**:

- `durable_copy` / `durable_write` — コピーの後にファイルと親ディレクトリを fsync する。
- blob の copy-on-write 置き換え — 新しい blob (新しい uuid) に書いて fsync し、inode の file_uuid・size・mtime の差し替えを 1 トランザクションでコミットしてから、古い blob を消す。ハードリンクは inode を共有するので、全部の名前に効く。
- `remove_name_and_maybe_inode` — 名前 (parent, name) を外し、nlink を読み直して 0 になった inode だけを消す。開いているハンドルがあれば、最後の release まで遅らせる。
- `create_linked_inode` — save_inode と link_child を 1 トランザクションで行う。

**順序**: 置き換えの部品 (PA-77 → PA-30) → それを使う入口 (PA-45・PA-44・PA-80) → 削除の部品 (PA-7 → PA-26・PA-69) → rename と MOVE の順序 (PA-66・PA-10・PA-111・PA-112) → **最後に PA-11**。PA-11 を先に直すと Web の上書きが実際に動き出し、ハードリンクを考えない削除 (PA-7) と先に消す上書き (PA-44) の経路に入ってしまう。段 6 の `authorize_unlink` を先に入れておく。

- [ ] **PA-77** (medium・S) import_file を `durable_copy` にする。
- [ ] **PA-30** (high・M) replace_file_contents を copy-on-write の置き換えにする。trait の既定 (fs・gdrive) は隣に一時ファイルを書いて rename する。
- [ ] **PA-45** (medium・M) WebDAV PUT の上書きは PA-30 で直る。回帰テストで確かめる。
- [ ] **PA-44** (medium・M) upload_file・upload_finish・公開共有のアップロードの上書きを、「取り込み終えてから blob を差し替える」順にする (PA-30 の部品)。
- [ ] **PA-80** (medium・S) WOPI の CheckFileInfo に LastModifiedTime を返し、PutFile で X-COOL-WOPI-Timestamp が合わなければ 409 (COOLStatusCode 1010) を返す。成功時は新しい LastModifiedTime を返す (返さないと 2 回目からの保存が必ず 409 になる)。
- [ ] **PA-78** (medium・S) import_file・create_directory・VFS の create / mknod / symlink を `create_linked_inode` にする。起動時に dir_entries を持たない inode を掃除する (PA-69 と共用)。
- [ ] **PA-7** (high・M) delete_recursive を `remove_name_and_maybe_inode` の組み合わせに作り直す。
- [ ] **PA-26** (high・S) photo_event_worker は FileDeleted{file_uuid: None} を削除ではなく Upsert にする。Delete の前に、inode がまだ生きていないかも確かめる。
- [ ] **PA-69** (medium・M) 最後の名前が消えても開いているハンドルがあれば、データの削除を最後の release まで遅らせる (VirtualFS に orphan の集合を持つ)。
- [ ] **PA-66** (medium・S) rename の最初 (宛先を消す前) に、2 つの ino が同じバックエンドかを確かめ、違えば EXDEV を返す。Web の移動と WebDAV MOVE も同じ事前判定。
- [ ] **PA-10** (high・M) WebDAV の MOVE / COPY で、上書き対象が Source の祖先か同じなら拒否する。上書きは「移動・複製を先に成功させてから古い宛先を消す」順にする。
- [ ] **PA-111** (low・S) WebDAV の COPY は見えない子を飛ばし、失敗したら作った分を巻き戻す (PA-10 と同じ部品)。
- [ ] **PA-112** (low・S) REST と WebDAV の削除の後処理 (unlink・可視性の再計算・イベント・監査) を 1 関数にまとめる。
- [ ] **PA-11** (high・S) Web のアップロードで、overwrite と path を file より前に append する (FormData の組み立てを `buildUploadForm` 1 つに)。サーバーは file より後に来た制御フィールドをエラーにする。段 15 の PA-242 と同じ日に出す。

## 段 9. ワーカーの失敗・SKIP を空の成功にしない

**共通部品**:

- 子タスクの結果の型で、成功 / SKIP (機能が無効・対象外) / 一時的な失敗を区別する。Phase 2 は成功した段だけを適用する。
- ack の status (ok / skipped / partial) を rag_index_state に記録し、list_rag_stale_inos が ok 以外も拾うようにする。**indexed=None で complete しても、record_rag_index_state は今の指紋で ok を刻む**ので、「指紋を渡さない」だけでは直らない。
- 設定を実行時に読む: 起動時の bool を渡すのをやめ、config_store (か watch チャンネル) をイベントごと・パスごとに読む。

**順序**:

- PA-85 を最初に。今は子の失敗で親が永久に waiting になるので、他の「失敗を失敗として返す」修正が親を止めてしまう。
- PA-24 と PA-61・PA-62・PA-63・PA-121 は、同じ apply_index_result を触るので一緒に。
- PA-36・PA-71・PA-140 は同時に。イベント経路が起動時の bool のままだと、無効の間も enqueue し続ける。
- PA-35 → PA-97 → PA-93 → PA-138。PA-93 の Phase 1 の SKIP を PA-35 より先に入れると、PA-35 が誤って刻んだ ok がそのまま Phase 1 の SKIP を起こし、悪くなる。
- PA-37 は PA-91 と同時か先に。上限を入れても、大きな PDF では PA-37 に当たる。

- [ ] **PA-85** (medium・S) リース切れの回収では、親のある子を complete_child にエラーの結果で流し、親の無いものだけ failed にする。子が 1 件も残っていない waiting の親を pending に戻す掃除を足す。
- [ ] **PA-24** (high・M) PhotoIndexResult の faces と clip を Option にし、Some の段だけを適用する。skipped / error の結果は status と last_error だけを更新する。ai-worker の顔検出 OFF は、空の成功ではなく skip で返す。顔検出を OFF にして再索引しても顔が残る回帰テストを足す (調査の補足)。
- [ ] **PA-61** (medium・M) 手動の顔修正の付け直しを、配列の添字ではなく、埋め込みのコサイン類似度での 1 対 1 の対応にする。
- [ ] **PA-62** (medium・S) Phase 2 待ちの親に再投入が来たら、task_results を消して Phase 1 からやり直す。子の結果に、解析した時点の size / mtime / file_uuid を入れる。
- [ ] **PA-63** (medium・S) 再索引のたびに、その資産の顔の切り抜きのディレクトリを消してから作り直す。photo_asset_faces を AUTOINCREMENT にする (0001_init.sql)。
- [ ] **PA-121** (low・S) 資産の削除をトランザクションにし、関係するクラスタを再計算する。切り抜きも消す。
- [ ] **PA-170** (medium・M) OCR の例外では、Python 側が 500 (か明示の error) を返し、Rust 側は transcription を POST せずに fail(requeue) する。
- [ ] **PA-95** (medium・M) 子の結果に「一時的な失敗」の印を持たせ、1 つでもあれば finalize を fail(requeue) か status=partial にする。
- [ ] **PA-94** (medium・S) Phase 2 から whisper を実行する分岐を消し、whisper の子の失敗は「文字起こし無し + 警告」で finalize する。
- [ ] **PA-36** (high・S) AI 処理が無効のときの SKIP は complete せず、遅延を付けて release する (または status=skipped で記録し、reconcile が拾う)。
- [ ] **PA-71** (medium・M) rag_event_worker・reconcile・ApiState が ai_processing_enabled を実行時に読む。reconcile は無効でも return せずに待つ。
- [ ] **PA-140** (low・S) whisper を無効にしたら、キュー済みの whisper の子は {"disabled": true} で完了する。
- [ ] **PA-35** (high・M) Phase 1 で取った (size, mtime_ns) を子と親の payload に載せ、ack と RDB への保存 (post_transcription など) にその値を使う。live の値と違えば ok を刻まず、子を出し直す。
- [ ] **PA-97** (medium・S) failed になった親の task_results を、fail()・復活・prune_failed でも消す。指紋が live と違う結果は捨てる。
- [ ] **PA-93** (medium・M) Phase 1 で鮮度の SKIP をする。ollama と yomitoku の子でも、保存済みのキャプション・OCR を再利用できるか見る (whisper の子と同じ形)。
- [ ] **PA-138** (medium・S) 拡張子が変わる rename では force を立てる (rag_index_state に拡張子を持たせる案もある)。
- [ ] **PA-37** (high・S) Qdrant への upsert を 256 点程度に分けて送る。先に全部を消さず、新しい点を upsert してから、今回の id の集合に無い点だけを消す。
- [ ] **PA-91** (medium・S) テキストの索引に、大きさとチャンク数の上限を入れる。超えた分は切り、truncated を記録する。
- [ ] **PA-92** (medium・M) whisper の子で、ダウンロードの直後に字幕を先に試す。whisper が off でも、動画なら字幕だけは読む。
- [ ] **PA-257** (low・S) 空ファイルの完了イベントにも summary を入れる。push_summary_event は 2xx 以外を warn に出す。
- [ ] **PA-143** (medium・S) メディアメタデータのデバウンスに最大の待ち時間を入れる (または inode ごとのデバウンスにする)。
- [ ] **PA-169** (medium・S) fp32 を指定されたらモデルを捨てて読み直し、fp32 に落ちたことを覚えておく。

## 段 10. プロセスを止めない

**共通部品**:

- async 文脈から重い同期処理を外に出す helper (`import_file_blocking` など。spawn_blocking に包む)。
- common に Range の解析 `parse_byte_range(header, size)`。webdav.rs の parse_range が suffix 指定と逆順を正しく扱えているので、それを移す。
- ユーザー由来の SQLite を時間予算つきで開く helper (spawn_blocking と progress_handler)。

**順序**: panic を止める S の修正 (PA-28・PA-131) を最初に。PA-16 の方針を PA-15 より先に決める (逆にすると、backend.env に自動で書かれる既定値と衝突する)。PA-13 はルートごとの上限 (PA-46) と同時に入れる (全体の上限だけを先に下げると WebDAV の PUT が壊れる)。PA-202 は段 12 の PA-72 の後。

- [ ] **PA-28** (high・M) create / mknod の unwrap を EIO に替える (VirtualFS 全体の unwrap も洗う)。LocalFS に作成の経路を持たせる本対応は後でよい。
- [ ] **PA-131** (low・S) mknod の通常ファイルにも inline_pattern を入れる。
- [ ] **PA-12** (high・S) SQLite のプレビューを helper に通す (2 秒で中断)。テーブル名は sqlite_master の type='table' と照合する。
- [ ] **PA-13** (high・M) 全体の本文の上限を小さく (1〜16 MiB) し、大きい本文が要るルートだけ上げる。公開ルーターは小さい上限にする。Caddy にも request_body max_size を入れる。
- [ ] **PA-46** (medium・M) WebDAV の PUT を別のハンドラにし、本文をストリームで一時ファイルへ書く。同じ FS なら rename で取り込む。
- [ ] **PA-32** (high・M) gdrive の初期化に失敗しても exit せず、同じ位置にオフラインのスタブを入れる (位置を詰めると、他のバックエンドの大域 ino がずれる)。
- [ ] **PA-253** (low・S) API サーバーが起動に失敗したら (スレッドの panic も) プロセスを終了し、systemd の再起動に任せる。
- [ ] **PA-16** (high・M) env の重ね方を 1 つに決めて入れる (「決めること」)。UI の保存値を env が上書きしたときは WARN を出す。
- [ ] **PA-15** (high・M) 真偽値をすべて common/env.rs の厳格な解析に通し、FS_AUTH_ENABLED が解釈できなければ起動を止める。async-setup.sh の cb の行にも検証を入れる。
- [ ] **PA-115** (low・S) AI エンドポイントの表は行ごとに読み、型の違う行だけを WARN 付きで捨てる。
- [ ] **PA-84** (medium・S) queue_status の読み取りを reader に移し、2 秒ごとの結果は watch チャンネルで配る。
- [ ] **PA-87** (medium・M) MediaMetadataStore::search の q と dir_prefix を SQL に寄せ、OFFSET をキーセットに替え、spawn_blocking に出す。
- [ ] **PA-47** (medium・S) PROPFIND の Depth: infinity を 403 (propfind-finite-depth) で拒否し、走査は spawn_blocking に出す。
- [ ] **PA-43** (medium・S) batch-copy を spawn_blocking に出す。
- [ ] **PA-201** (medium・S) アップロード系の 4 入口 (と WebDAV の COPY・AI チャット) の import_file を同じ helper に通す。同じ FS なら rename で取り込む。
- [ ] **PA-202** (medium・M) ZIP の収集を spawn_blocking に移し、list_descendant_files と一括の可視性照合にする。件数と総量の上限を付ける。
- [ ] **PA-102** (medium・S) 画像アップスケールのデコード・リサイズ・保存を spawn_blocking に出す。magick は段 11 のランナーに。
- [ ] **PA-116** (low・S) ネイティブバイナリの解決結果を OnceLock でキャッシュし、起動時に温めておく。
- [ ] **PA-49** (medium・S) return_to を URL として解釈し、同じオリジンの path + query + fragment だけを残す。制御文字とバックスラッシュを弾く。Redirect の前に HeaderValue で検査し、失敗なら "/" にする。
- [ ] **PA-50** (medium・S) SSE の受信をバイト列のまま行で区切ってから UTF-8 にする (common に `ByteLineBuffer`。ollama.rs でも使う)。
- [ ] **PA-110** (low・S) files.rs の Range の解析を `parse_byte_range` に替える。
- [ ] **PA-120** (low・S) 写真のプレビュー・AI チャット・system.rs の Range の解析も同じ関数に替える。

## 段 11. 子プロセスと一時ファイルの後始末

**共通部品**:

- `run_media_command(cmd, timeout, class)` (async) — kill_on_drop(true) と timeout を付け、media_jobs の permit を子の wait が終わるまで持つ。ゲートはトレイトで受け取る形にしておく (PA-203 で実装を差し替える)。
- blocking 版 — rag worker の run_extraction_command (documents.rs) を common に上げる。
- `ScratchPath` (Drop で消すガード) — 今は同じ役目の型が 4 つある (code_sandbox の TempRoot、media.rs の ScratchFile、photo_index_worker の ScratchDirectory、rag_index_worker の TempWorkspace)。これに寄せる。
- 作業ディレクトリ `work_dir(kind)` = RAG_DATA_DIR/tmp/<kind>。`std::env::temp_dir()` の直使用を置き換える。

**順序**: ランナーとガードを先に作る。PA-203 (L) は最後 (ランナーがゲートのトレイトを受け取る形になっていれば、実装の差し替えだけで済む)。

- [ ] **PA-99** (medium・S) ffmpeg の変換をランナーに通す。キャンセルでは子を kill して wait してから枠を返し、出力も消す。
- [ ] **PA-139** (low・S) 字幕抽出の ffmpeg / ffprobe をランナーに通す (Index のゲート)。
- [ ] **PA-249** (low・S) media_probe.rs の ffprobe とフレーム抽出をランナーに通す (permit は子が終わるまで)。
- [ ] **PA-254** (low・S) 写真索引の顔検出用の動画フレーム抽出をランナーに通す (Index のゲートと timeout)。
- [ ] **PA-159** (medium・M) thumbnail.rs の ImageMagick を blocking 版のランナーに通す。`-limit time` と `-limit memory` も付ける (段 18 の PA-154 と一緒に)。
- [ ] **PA-263** (low・S) (1) env.rs の検査に var_os を足す。(2) 出力名に validate_component_name を通す。(3) decode_with_imagemagick をランナーに通す。(4) コメントの文書のパスを、ファイル名だけに直す。
- [ ] **PA-104** (medium・S) whisper サービスが受け取ったメディアを `ScratchPath` に置く。子プロセスに kill_on_drop を付ける。
- [ ] **PA-96** (medium・S) download_to_temp を `ScratchPath` で返す。全体の timeout を無通信時間の timeout に替え、Content-Length で空きを先に確かめる。
- [ ] **PA-103** (medium・M) 変換出力・アップスケール・whisper の置き場を `work_dir(kind)` に移し、起動時に掃除する。
- [ ] **PA-53** (medium・S) yt-dlp の出力先と write_file の一時ファイルを `ScratchPath` にする。
- [ ] **PA-199** (medium・S) チャット用アップロードの仮置きを、1 時間ごとに全 uid で掃除する。受信中の .part も `ScratchPath` にする。
- [ ] **PA-252** (low・S) 確認待ち操作の実行本体を tokio::spawn に出す (要求が切れても最後まで走り、失敗時の戻しも通る)。yt-dlp に kill_on_drop を付ける。
- [ ] **PA-251** (low・S) ChatGpuPriorityGuard に Drop を付ける。
- [ ] **PA-141** (low・S) whisper.cpp の CLI のログを 1 ファイルに追記し、大きさで切る。
- [ ] **PA-134** (low・S) メディア派生物の upsert は、生きた inode が無ければ行を作らない。孤児は起動時に掃除する。
- [ ] **PA-203** (medium・L) media_jobs のゲートをプロセス間で共有する (バックエンドの内部 API に acquire / release / heartbeat を足し、queue_slots と同じ lease 方式にする)。

## 段 12. ストレージのバックエンド

**順序**: PA-76 (high) は独立していて最初に直せる。gdrive の PA-73・PA-74・PA-75 は、キャッシュの鮮度判定 1 つで一緒に直す。ミラーは段 8 で書き込みの経路を変えた後 (PA-31 → PA-100 → PA-98)。PA-86 (L) は最後。

- [ ] **PA-76** (high・M) gdrive の get_inode_by_uuid は、parents を root_folder_id まで辿り、配下でなければ None を返す (`root` の別名も)。全許可の既定の ACL を設定で変えられるようにする。
- [ ] **PA-73** (medium・M) キャッシュに Drive の modifiedTime と size を記録し、open のときに違えば取り直す。
- [ ] **PA-74** (medium・M) get_local_path は鮮度が合えば取り直さない。書き込み中のハンドルがあれば、キャッシュを差し替えない。アップロードは自分の fd から送る。
- [ ] **PA-75** (medium・S) truncate の前に、キャッシュが無い (または古い) なら取ってから set_len する。
- [ ] **PA-31** (high・M) ミラーの同期元を、mtime ではなく「最後に書いたプール」の記録で決める。truncate は書き込み先のプールだけにする。
- [ ] **PA-100** (medium・S) API の書き込みは、書いた時点で同期済みと記録し、イベント側の再コピーを省く (同じ記録を使う)。
- [ ] **PA-98** (medium・M) プールごとに識別ファイルを置き、それが無いプール (マウントされていない) をオフラインとして書き込み先から外す。
- [ ] **PA-72** (medium・M) RoutingMetadataStore の list_* で、引数をローカルに、戻り値を大域に変換する。複数バックエンドのテストを足す。
- [ ] **PA-70** (medium・S) FUSE の flush から sync_all を外す (耐久性は fsync と段 8 の PA-77 で担保する)。
- [ ] **PA-128** (low・S) インラインのまま開いた読み取りハンドルは、実体化されたら実ファイルを開き直して読む。
- [ ] **PA-129** (low・S) 開いたままのハンドルの大きさを、周期タイマで行に書く (または、文書の記述を「FUSE の stat か close まで」に直す)。
- [ ] **PA-86** (medium・L) MetadataStore に列ごとの更新 (set_content_meta / set_acl / set_mode / set_owner / set_xattr / set_times) を足し、update_content_metadata・replace_file_contents・apply_acl_update・xattr 系から移す。save_inode は新規作成の専用にしていく (呼び出しは 66 か所)。

## 段 13. 写真の検索と索引 (バックエンド)

- [ ] **PA-19** (high・S) AI の photo_search で検索語が空なら、SQL の経路 (paged_sql_search) を使う。
- [ ] **PA-20** (high・S) SearchPhotosRequest に person_id_groups を足し、人物の AND 条件を通す (PA-19 と同じ変更)。
- [ ] **PA-88** (medium・S) テキストの retriever の足切りを take_while から filter にする (または best_score の順に並べ直す)。
- [ ] **PA-89** (medium・S) 写真検索の RAG への問い合わせの候補数を有界にし、payload を必要なフィールドだけに絞る。
- [ ] **PA-64** (medium・M) イベントバスの Lagged を受けたら、差分スキャンを 1 回走らせる (rag_event_worker・thumbnail_worker と共通の部品にする)。期限切れの処理で受信を止めない。
- [ ] **PA-101** (medium・S) サムネイルワーカーが Renamed も見る。拡張子で判定する他のワーカーも確かめる。
- [ ] **PA-142** (low・S) サムネイルの回収のカーソルを DB に保存する。
- [ ] **PA-144** (low・S) サムネイルは生成してから rename で差し替える (先に消さない)。
- [ ] **PA-65** (medium・M) AclUpdated / AttributesChanged を受けたら、Qdrant の可視性の payload だけを書き換えるジョブを足す。
- [ ] **PA-127** (low・S) モデルが同じなら CLIP のベクトルを送り直さない。送り直すときは、先に公開済みの印を戻す。
- [ ] **PA-125** (low・S) asset_id の無い PeopleChanged では、クラスタと人物から資産を引いて字句索引を作り直す。
- [ ] **PA-126** (low・S) パスの接頭辞での資産の列挙をページングにする。
- [ ] **PA-124** (low・S) GLOB をやめて substr の比較にする。
- [ ] **PA-123** (low・S) LIKE に ESCAPE '\' を付ける (media_metadata.rs の like_pattern も寄せる)。
- [ ] **PA-137** (low・S) 写真の FTS に漢字 1 文字の列を足す (0001_init.sql)。
- [ ] **PA-256** (low・S) 共有ギャラリーの検索の応答に match_frame_ms を足す。

## 段 14. AI チャット

**共通部品**:

- 1 ターン分の状態 (会話 ID・AbortController・世代) を 1 つの ref にまとめた「ターンコントローラ」。
- 中断の判定 `isAbortLike(err)` (ApiError の kind='canceled' も含む。段 15 と共用)。
- 行の分け方を 1 関数にまとめ、read_file の番号付け・grep・edit_file_lines・text_diff で共有する。

**順序**: PA-284 → PA-195 → PA-194 (L。バックエンドの停止 API が要る)。

- [ ] **PA-284** (low・S) handleSend の catch を `isAbortLike` にする。
- [ ] **PA-195** (high・M) 承認カードの実行は、クリックした時点の会話 ID と世代を控え、await の後に違っていたら画面を触らない。trace は添字ではなく id で探す。handleSend は activeSessionIdRef を黙って書き換えない。
- [ ] **PA-194** (high・L) バックエンドの active_turns を「会話 ID → CancellationToken」の表にし、停止の API (所有者を検査する) を足す。フロントは停止・生成中の編集・アンマウントでこれを呼ぶ。409 を区別して専用の文言を出し、送った文と添付を入力欄に戻す。
- [ ] **PA-246** (medium・S) テキスト添付付きの質問の編集で、本文を truncate より先に取り直す (失敗なら truncated=true)。
- [ ] **PA-287** (low・S) 追跡していない変換ジョブは、Pending ではなく最終状態を描く (段 15 の PA-196・PA-245 と同じ片付け方の上で直す)。
- [ ] **PA-198** (medium・S) read_file / open_original_file は、拡張子ではなく probe の結果 (音声・動画のストリームがあるか) で音声・動画と決める。
- [ ] **PA-200** (medium・M) 長いファイルの区間ごとの文字起こしをキャッシュし、区間を固定の境界に揃える。
- [ ] **PA-250** (low・S) 長さが取れないときは、抽出の段に -t max_seconds を付ける。
- [ ] **PA-117** (low・S) 編集の曖昧一致で、SEARCH と REPLACE が改行で終わるときに空行が増えるのを直す。
- [ ] **PA-118** (low・S) 単独の CR を改行として数えない (行の分け方を 1 関数にする)。
- [ ] **PA-119** (low・S) write_file の content を trim しない。最終行を置き換えるときに末尾の改行を保つ。差分に末尾の改行の違いを出す。
- [ ] **PA-90** (medium・S) 起動時のベンチの待機を、部品ごとにする。
- [ ] **PA-135** (low・S) OCR と顔のベンチの接続先を DB のエンドポイントの表から決め、URL を署名に入れる。
- [ ] **PA-136** (low・S) 失敗を含むベンチの結果は保存しない (再利用しない)。

## 段 15. フロントの共通の約束

**共通部品**:

- `errorStatus(e)` / `errorMessage(e)` / `isAbortLike(e)` と、`.response` の参照を禁じる ESLint のルール (no-restricted-syntax)。ステータスで分岐する 4 か所 (FileUploadProvider.tsx:186・configService.ts:66・SharedView.tsx:275 / 296) と、`e.response?.data` をメッセージに使う 13 か所を一度に置き換える。
- `isImeComposing(e)` (nativeEvent.isComposing か keyCode 229)。
- `copyTextToClipboard` だけを使う (navigator.clipboard の直呼びを lint で禁止する)。
- `useReconnectingEventSource` (LogViewer の再接続の実装を共通にする)。

**順序**: API クライアントの束 (PA-242 ほか) → ジョブの表示 (PA-196・PA-245・PA-285) → 設定画面 (PA-197・PA-106 の後に PA-244)。PA-293 (1 行) を早めに入れると、他のキー系の修正の確認が楽になる。PA-242 は段 8 の PA-11 と同じ日に出す。

- [ ] **PA-242** (high・S) 409 の判定を `errorStatus(err) === 409` に、取り消しの判定を `isAbortLike` にする (upload と delete の両方)。
- [ ] **PA-286** (low・S) checkSetupStatus を ApiError の status / kind で分ける。
- [ ] **PA-288** (low・S) SharedView の 401 の分岐を直し、表示には e.message を使う。
- [ ] **PA-258** (low・S) 共有リンクのアップロードをファイルごとに catch し、最後に 1 回だけ通知する。
- [ ] **PA-196** (high・M) 転送ウィジェットで失敗の数を数え、1 件でもあれば警告色の見出しにして、自動では消さない (各 Provider に成功分だけを消す clearSucceeded を足す)。
- [ ] **PA-245** (medium・S) 変換ジョブのポーリングで 404 / 403 を終わり (Failed) として扱い、network / server の失敗では間隔を延ばす。
- [ ] **PA-285** (low・S) ConversionProvider に cancelAllJobs を足し、「すべてキャンセル」から呼ぶ。
- [ ] **PA-197** (high・M) 設定画面は、管理者のときだけ GET /config を呼ぶ。非管理者には個人設定の節を描く。
- [ ] **PA-106** (medium・S) tasks/pending の呼び出しを消す (結果が使われていない)。失敗の種類によって一時停止を分ける。
- [ ] **PA-244** (medium・S) SMB 有効化の誤パスワードを 400 と error:'invalid_credentials' にする。資格情報を確かめる呼び出しは skipAuthRedirect で外せるようにする。
- [ ] **PA-293** (low・S) ShortcutProvider の dispatch の先頭で、`isImeComposing` なら return する。
- [ ] **PA-282** (low・S) Enter で確定する入力 (アルバム名・人物名・グループ名と AI チャットの入力欄) に `isImeComposing` を入れる。アルバムの二重作成も止める。
- [ ] **PA-262** (low・S) プレビューの中のポップオーバーを開いている間は ShortcutModalScope を描く。SelectMenu の Escape も同じ仕組みに揃える (調査の補足)。
- [ ] **PA-261** (low・S) ComicViewer の window のリスナーをやめ、shortcuts の registry に登録する。
- [ ] **PA-41** (high・M) MoveToModal を、children API で開いたときに子を取る木に作り替える。GET /files (list_files) は他で使われていないので消す。
- [ ] **PA-105** (medium・S) フォルダの行・タイルへのドロップは、内部のドラッグのときだけ止める。OS からのファイルは、そのフォルダへのアップロードにする (FileList と FileGrid を共通のフックにする)。
- [ ] **PA-108** (medium・S) `<ShareSection key={selectedFile.id}>` にし、古い応答を捨てる。
- [ ] **PA-146** (low・S) URL からの復元に世代を持たせる。
- [ ] **PA-109** (medium・M) ズーム中のホイールとタッチを passive:false で addEventListener する (useGalleryZoom.ts と同じ形)。
- [ ] **PA-243** (medium・S) 静かな再読込では途中経過で setFiles せず、終わってから 1 回だけ置き換える。
- [ ] **PA-145** (low・S) 空のパスワードは保存しない (写真アルバムの共有と揃える)。
- [ ] **PA-147** (low・S) ConfirmDialog に、onConfirm の Promise が解決するまでの busy の状態を足す。
- [ ] **PA-259** (low・S) slug を [A-Za-z0-9._-] に絞る。フロントの URL の組み立てを 1 つの builder にし、encodeURIComponent する。
- [ ] **PA-260** (low・S) コピーの 4 か所を copyTextToClipboard に置き換え、失敗したら失敗と出す。
- [ ] **PA-289** (low・S) ショートカット一覧の ←/→ の誤った行を消す (根本は SHORTCUT_DEFINITIONS から生成する)。
- [ ] **PA-290** (low・S) ダッシュボードのタスク SSE を `useReconnectingEventSource` にする。
- [ ] **PA-291** (low・S) 外部サービスの設定は、入力中は trim せず、保存のときに 1 回だけ trim する。
- [ ] **PA-148** (low・S) 回転を始めた時点の向きを固定しておき、サーバーが反映したら手元の回転を足さない。
- [ ] **PA-149** (low・S) 回転の isRotating のガードを rotateBy に移す。サーバー側も uuid ごとに直列にする。
- [ ] **PA-150** (low・S) 2 本目の rich metadata の取得 effect を消す。
- [ ] **PA-151** (low・S) どこにも繋がっていない rAF のループを消す。

## 段 16. 写真 UI

**共通部品**: `usePagedPhotoQuery` (要求の世代・next_offset・has_more を持ち、0 件のページは上限付きで続けて取り、読み込み済みの件数ぶんを取り直せる)。IME を考慮したデバウンスのフック (段 15 の `isImeComposing` を使う)。

**順序**: フックを先に作り、PA-238・PA-240・PA-277・PA-281 → PA-278 → PA-239 → PA-241。

- [ ] **PA-238** (medium・M) 人物・クラスタの詳細を `usePagedPhotoQuery` にし、無限スクロールを付ける。
- [ ] **PA-240** (medium・S) has_more の間は「写真がありません」を出さず、0 件のページでも続けて取る。センチネルは要求の回数で張り直す。
- [ ] **PA-277** (low・S) 人物・クラスタの写真の取得で、古い応答を捨てる (フックの世代)。
- [ ] **PA-281** (low・S) アルバム詳細のページングをフックにする (削除した分のずれ・古い応答・重複)。
- [ ] **PA-278** (low・S) handlePhotoEvents を useEffectEvent にし、EventSource の依存を apiBasePath と photoEventQuery だけにする。
- [ ] **PA-239** (medium・M) SSE での再取得は、読み込み済みの件数ぶんを取り直し、スクロールの位置を保つ。
- [ ] **PA-241** (medium・M) 検索欄をデバウンスし、変換中は反映しない。前の要求を AbortController で止める。
- [ ] **PA-279** (low・M) 人物エントリの履歴に、開く前のタブを持たせる。戻ったらそのタブに戻す。
- [ ] **PA-280** (low・S) 場所の選択が同じなら、取り直さない。
- [ ] **PA-283** (low・S) 人物グループのフォルダを、履歴から開いた状態で描き直す。
- [ ] **PA-255** (low・S) 共有ギャラリーでは、人物グループの UI と再生成のボタンを出さない。

## 段 17. ビューア

**共通部品** (Viewers/Common か utils に置く):

- `boundedCount(value, available, hardMax)` — ファイルに書かれた数を、実際の語数と上限の小さい方に切る。
- 目盛りと浮動小数のループ — `niceTicks` をインデックス方式にし、回数の上限と前進の確認を付ける。
- 展開の予算 — 訪問数の上限と祖先のスタック。GDS・DXF・3MF・Gerber の SR で使う。
- `arrayMax` / `arrayMin` — スプレッドで Math.max に渡さない。同じ型の HarPreview・VectorPlotPreview・FitsPreview・SequencePreview・MusicXmlPlaybackService も置き換える。
- `fetchHead(url, maxBytes)` と、Range で読む AsyncBuffer (lib/rangeBuffer.ts)。
- `disposeThreeScene(scene, renderer, controls)` — テクスチャ・geometry・material の解放と forceContextLoss まで。ThreeD・Vox・VectorPlot・GCode・MMD・Cad を置き換える。
- `useOwnedAudioContext` — AudioContext を作って close し、init を取り消せる。
- 外部のパーサに渡す前の事前検証 — 3DS のチャンクの木、Gerber の %SR の積。

**順序**: high の 5 件 (PA-192・PA-191・PA-188・PA-189・PA-221) を先に。PA-236 は展開の予算と同時か後 (visited を祖先のスタックに変えるだけだと、2 分岐 × 30 段で 2^30 回の展開の穴が開く)。PA-274 で `disposeThreeScene` を作ってから PA-232・PA-272。PA-267 は PA-221 とテスト用のファイルを共有する。

high:

- [ ] **PA-192** (high・S) project() で緯度を ±85.05112878 に丸める。タイルのループに、有限かの確認と枚数の上限を入れる。
- [ ] **PA-191** (high・M) G-code のレイヤーを「押出しを伴う移動で Z が変わったとき」に切る (;LAYER: のコメントがあれば優先)。描画は 1 本の BufferGeometry と setDrawRange にする。
- [ ] **PA-188** (high・S) Parquet は、Range で読む AsyncBuffer を hyparquet に渡す。
- [ ] **PA-189** (high・M) HTML の埋め込みはプレビュー / 分割のときだけ走らせ、取得の前に予算を判定する。前の取得を止め、結果を URL でキャッシュする (段 4 の PA-38 と同じ PR)。
- [ ] **PA-221** (high・M) PSD のクリッピングを直下の非クリッピングに付け、ベースとクリッピング群を別のキャンバスで合成してから重ねる。
- [ ] **PA-267** (low・S) XCF で、UI から表示にしたレイヤーも描く。

件数・ループの上限:

- [ ] **PA-187** (medium・S) PDB の CONECT を、表示するモデルの分だけ解決する (SDF と同じ load 方式)。CONECT の行をモデルごとに振り分ける (二重に数えるのも直る)。
- [ ] **PA-205** (medium・S) FITS の strideFor を閉じた式にし、軸の大きさを上限で弾く。
- [ ] **PA-206** (medium・S) Touchstone の niceTicks を共通の目盛りにする。
- [ ] **PA-229** (medium・S) Vensim の niceTicks を共通の目盛りにする。
- [ ] **PA-235** (medium・S) VCD の 3 つのループを回数のループにする。
- [ ] **PA-207** (medium・S) Touchstone の [Number of Ports] を 64 で弾き、Grow の初期容量を抑える。
- [ ] **PA-208** (medium・S) 分子の結合推定に比較回数の予算を入れる。
- [ ] **PA-209** (medium・S) CIF の対称操作を 192 で打ち切り、重複の判定を丸めた座標のキーにする。
- [ ] **PA-210** (medium・S) FASTQ の品質タブを arrayMax にする。
- [ ] **PA-213** (medium・S) MIDI の曲の長さを arrayMax にする (またはループの中で数える)。
- [ ] **PA-211** (medium・M) pcap・FASTQ・NIfTI・EDF・Touchstone・分子を fetchHead にする。NIfTI の gzip はストリームで展開し、上限で止める。
- [ ] **PA-214** (medium・S) VocaloidPreview を useOwnedAudioContext にし、合成のキューを世代で止める。
- [ ] **PA-215** (medium・S) 歌声合成のノートの長さに上限を入れる。
- [ ] **PA-216** (medium・S) MusicXML の duration と deltaTime を VLQ の上限で切る。notes.push(...) のスプレッドもループにする。
- [ ] **PA-218** (medium・S) バイナリ plist のオフセットの表と参照の大きさをファイルと照合し、循環と生成するノード数に上限を入れる。
- [ ] **PA-219** (medium・S) Netpbm と XBM の描画を、canvas がマウントされてからの effect に移す。
- [ ] **PA-220** (medium・S) XPM の色数と高さを行数で頭打ちにする。
- [ ] **PA-223** (medium・S) KiCad 旧形式の P / B の点数を boundedCount にする。
- [ ] **PA-224** (medium・S) KiCad シンボルのユニット数を、実在するユニットと上限 256 に合わせる。
- [ ] **PA-226** (medium・S) xschem の P 行の頂点数を boundedCount にする。
- [ ] **PA-225** (medium・S) GDS の平坦化に展開の予算を入れる。図形を持たないセルへの参照は先に飛ばす。
- [ ] **PA-230** (medium・S) DXF の INSERT に、深さ・展開数・祖先のスタックを入れる。
- [ ] **PA-236** (medium・S) 3MF の visited を祖先のスタックにし、展開の予算と objectid ごとのメモ化を入れる。
- [ ] **PA-227** (medium・S) Gerber の %SR の積を渡す前に数え、上限を超えるレイヤーは除いて警告する。
- [ ] **PA-237** (medium・S) 3DS のチャンクの木を、TDSLoader に渡す前に検証する。
- [ ] **PA-228** (medium・S) Vensim の runSim に経過時間の見張りを入れる。

資源とその他:

- [ ] **PA-274** (low・M) `disposeThreeScene` を作り、ThreeDPreview・Vox・VectorPlot を置き換える。
- [ ] **PA-232** (medium・S) MMD の resize のリスナーを外し、音声を止め、disposeThreeScene を使う。
- [ ] **PA-272** (low・S) CadPreview の rAF を止め、disposeThreeScene を使う (StepPreview に任せることも考える)。
- [ ] **PA-233** (medium・S) OBJ は、取得済みの本文を loader.parse に渡す。
- [ ] **PA-176** (medium・S) /libs/tsx-preview/* にだけ Access-Control-Allow-Origin: * を付ける (Caddy と vite に 1 行ずつ)。
- [ ] **PA-247** (medium・S) TSX の sucrase に imports の変換を足し、require の shim を置く (PA-176 と両方を直さないと動かない)。
- [ ] **PA-264** (low・S) pcapng のブロックの最小長を確かめ、例外ならそこまでで打ち切る。
- [ ] **PA-265** (low・S) 音声の可視化と歌声のピアノロールは、再生中と変化の直後だけ描く。
- [ ] **PA-266** (low・S) WorldSynth の読み込みを 1 本の Promise にし、ポーリングをやめる。失敗を表示する。
- [ ] **PA-268** (low・S) LaTeX の数式の区間を退避してから \\ を置き換える。
- [ ] **PA-269** (low・S) CSV と推定するのは plaintext のときだけ、しかも複数行で列の数が揃うときだけにする。
- [ ] **PA-270** (low・S) .meta は中身で振り分け、Unity の YAML はテキストに回す (Registry のテストを 1 件足す)。
- [ ] **PA-271** (low・M) 64bit PE の逆アセンブルで、上位 32bit を分けておき、表示と分岐先に足す。
- [ ] **PA-273** (low・S) xschem の参照シンボルを元のパスで解決する。
- [ ] **PA-275** (low・S) UI ツリーの子に depth+1 を渡す。
- [ ] **PA-276** (low・S) Gaussian cube の作り物の表示を消す (本対応はスライスの表示)。
- [ ] **PA-292** (low・S) MIDI のポリフォニー分割で元の EOT を外し、メタイベントでランニングステータスを更新しない。

## 段 18. 構築スクリプトと公開面

**共通部品**:

- 設定表の列の誤りを直してから、docs/settings-reference.toml を作り直す (`./async-setup.sh settings --toml`)。再発を防ぐため、Rust / Python の env 名と文書に出てくる env 名を、設定表の書き込み先と突き合わせる検査スクリプトを CI に置く (PA-248・PA-295・PA-299 の型を止める)。
- 秘密の扱いを 1 つにする: ノードの役割を見て生成し、ホストのサイドカーに加えてコンテナ側にも 0600 で保存し、ホストに無ければ読み戻す。
- Caddy のバックエンド行きの経路を 1 つの配列からループで作り、vite.config.ts の表と突き合わせる。

**順序**: PA-168 は PA-178 より先か同じ PR (ユニットの ExecStart のパスが変わる)。PA-162 と PA-294 は同じコミット。PA-164 を直しても Caddy からバックエンドへのピアは loopback のままなので、Collabora の遮断 (PA-156) は別に要る。

- [ ] **PA-154** (high・M) ImageMagick の policy.xml を硬くする (コーダは既定で none にし、使う形式だけを許す。TEXT / MSL / MVG / EPHEMERAL / URL / @* は none。資源の上限も付ける)。呼び出し側はコーダを明示する (heic: / svg:)。
- [ ] **PA-156** (high・M) Collabora の domain を WOPI のホストだけに絞る。Caddy で /cool/convert-to・extract・adminws・/browser/dist/admin を 403 にし、残る /browser・/cool は forward_auth でアプリのセッションを要求する。
- [ ] **PA-297** (low・S) QDRANT_API_KEY を秘密として生成し、compose の qdrant に渡す (PA-156 の内部への到達の対策にもなる)。
- [ ] **PA-164** (medium・M) LXD proxy に proxy_protocol=true を、Caddy に listener_wrappers { proxy_protocol } を足し、実際のクライアント IP を受ける。internal_caller_check の前提を見直す。
- [ ] **PA-163** (medium・S) Caddy に /api/google-drive* を足す (経路の配列化で)。
- [ ] **PA-168** (medium・M) ビルドの成果物と状態 (cargo の target・venv・dist) を /opt/rag-system の外に出し、展開はステージングにしてから入れ替える。
- [ ] **PA-178** (low・M) AI サービスの 3 種・whisper・埋め込みサーバー・index worker を、専用のユーザーで動かす (User= と StateDirectory)。
- [ ] **PA-165** (medium・S) env ファイルの書き出しを、systemd と bash のどちらでも同じ意味になる quote の関数に通す。
- [ ] **PA-162** (medium・S) AI ノードでは FS_INTERNAL_API_TOKEN を生成も保存もしない。既に書かれたものは警告して空にする。
- [ ] **PA-294** (low・S) rag-deploy.toml.example の AI ノードの手順を FS_AI_INTERNAL_API_TOKEN に直す。
- [ ] **PA-166** (high・M) 生成した秘密をコンテナ側にも保存し、読み戻せるようにする。完了メッセージを「秘密のファイルは保管が必要」に直す。.env から .toml に切り替えても秘密を引き継ぐ。
- [ ] **PA-167** (medium・S) 既存のデータのマウントを外したり差し替えたりするのは、明示のフラグがあるときだけにする。rag-deploy.toml と .env が両方あれば止める。
- [ ] **PA-179** (low・S) tar の除外に rag-*.toml と *.secrets.env を足し、compose と settings.yml を 0600 にする。git で管理されている SearXNG の secret_key を外し、作り直す。
- [ ] **PA-180** (low・S) native-stack-dist.sh の fetch は一時ディレクトリに展開してから差し替え、完了のマーカーでスキップを判定する。
- [ ] **PA-181** (low・S) realesrgan の zip の sha256 を固定値で検証する。
- [ ] **PA-296** (low・S) 設定ファイルの無い新しいクローンでは、TOML のテンプレートのコピーに進む (--dev も)。
- [ ] **PA-248** (medium・S) INTERNAL_BACKEND_API_URL の既定を FS_API_PORT から組み立て、書き込み先に b を足す。Rust と ai-worker の既定も同じにする。
- [ ] **PA-295** (low・S) 5 つの設定の書き込み先を直し、上の検査スクリプトを置く。
- [ ] **PA-302** (low・S) FS_OIDC_ADMIN_ROLES の既定を $OIDC_ADMIN_GROUP にする。

## 段 19. モバイルアプリ

根は 3 つ (同期の記録・セッションの Cookie・一時ファイル)。同期の記録の形式が変わるので、PA-157・PA-173・PA-174 は 1 つの変更で直す。

- [ ] **PA-157** (high・M) 同期済みの記録を「サーバーの識別子・inode・size・日時」を持つ検証済みの記録に変え、同期の skip と自動削除の候補の両方がこれを使うようにする。409 のときは既存のファイルと大きさを比べ、違えば改名して送る。記録の保存は一時ファイルと rename で行う。
- [ ] **PA-173** (medium・M) 同期先と記録をサーバーの識別子に紐づけ、接続先が変わったら同期先を未設定に戻す。
- [ ] **PA-174** (medium・M) 記録を (assetId, size, 作成日時) で照合する。sync_state.json をバックアップの対象から外す。
- [ ] **PA-158** (high・S) ApiClient のインターセプタは、送り先の origin がサーバーと同じときだけ Cookie を付ける。WebView のダウンロードは origin を比べ、外部のものは外部のブラウザに渡す。
- [ ] **PA-171** (medium・S) WebView に入れる Cookie に HttpOnly・Secure・SameSite=Lax を付ける。
- [ ] **PA-183** (low・S) セッションを flutter_secure_storage に移し、Android の自動バックアップから外す (setup.sh のマニフェストの生成も)。
- [ ] **PA-172** (medium・S) iOS では、originFile で得たコピーを使い終わったら消す。自動削除のサイズの計り方も別の方法に替える。
- [ ] **PA-184** (low・S) iOS の space モードで、「最近削除した項目」に残る分を空き容量の計算に足す (または、iOS では age モードだけにする)。
- [ ] **PA-182** (low・S) isAuthError を 401 だけにし、403 は「同期先に書き込み権限が無い」として止める。サーバーの 500 も 403 に揃える。

## 段 20. 利用者向け文書

1 つの文書の PR でまとめて直す。PA-294・PA-297 は段 18 で直す。

- [ ] **PA-298** (low・S) ai-features.md の「複数エンドポイント」を、エンドポイントの表とグループの説明に書き換える。
- [ ] **PA-299** (low・S) AI_Chat.md から、実装に無い設定を消す (段 18 の検査スクリプトの対象にも入れる)。
- [ ] **PA-300** (low・S) setup.md の systemd ユニットの表を、実際のユニットに合わせる。
- [ ] **PA-301** (low・S) sharing.md / frontend-preview.md から tsx の公開を消す。
- [ ] **PA-303** (low・S) 使われていない雛形 (sssd.conf・bootstrap.yaml) と、その参照を消す。reqcert を生成する側と揃える。
- [ ] **PA-304** (low・M) architecture.md / ai-features.md / frontend-preview.md の数値と名前を洗い直す (再検証でも抜き取りしか見ていないので、書き直すときに全部を実装と突き合わせる)。

## 段 21. 記録

- [ ] 各段の prs を書く (段ごとに 1 ファイル)。
- [ ] 調査の本文が空になったら research/done/ へ移す。進捗表が全部 ✅ になったら、この文書を plan/done/ へ移す。移すときは、文書の中の相対リンクを貼り直す。
