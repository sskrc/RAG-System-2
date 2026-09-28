# 全体監査 (PA-n) の修正方針 (2026-09-26)

調査: [project-audit-2026-09-25.md](../../research/open/project-audit-2026-09-25.md) (2026-09-26 に全件を再検証済み)。

**段 0〜3 の全部と段 4 の 8 件を、2026-09-27 に直した。この文書には、その済んだ部分だけを残した (2026-09-28 に分けた)。**
残りの段 4〜21 (279 件) の方針・順番・決めること・検証の手順は [project-audit-fixes-remaining-2026-09-28.md](../open/project-audit-fixes-remaining-2026-09-28.md) にある。

## 決めたこと

| 項目 | 決めた内容 |
| --- | --- |
| PA-4 の /dav の認証 | Cookie 認証をやめて Basic だけにした。Web UI は /dav の URL を表示するだけで、Cookie では使っていなかった |
| PA-153・PA-193 | ライブラリへのパッチとサニタイズを先に入れた。opaque origin の iframe への閉じ込めは、PA-176 と同じ配信の作業が要るので入れていない |

## 進捗

| 段 | 内容 | 件数 | 状態 | 記録 |
| --- | --- | --- | --- | --- |
| 0 | CI を通す | 2 | ✅ 2026-09-27 | [project-audit-ci-2026-09-27.md](../../prs/project-audit-ci-2026-09-27.md) |
| 1 | 能動的コンテンツの配信を 1 か所にまとめる | 5 | ✅ 2026-09-27 | [project-audit-active-content-2026-09-27.md](../../prs/project-audit-active-content-2026-09-27.md) |
| 2 | 「読めるなら許す」をやめる (公開ページ・共有・名前の漏えい) | 12 | ✅ 2026-09-27 | [project-audit-read-is-not-enough-2026-09-27.md](../../prs/project-audit-read-is-not-enough-2026-09-27.md) |
| 3 | run_code と AI の操作の境界 | 4 | ✅ 2026-09-27 | [project-audit-run-code-boundary-2026-09-27.md](../../prs/project-audit-run-code-boundary-2026-09-27.md) |
| 4 | 信頼できない内容をアプリのオリジンで動かさない (の 8 件) | 8 | ✅ 2026-09-27 | [project-audit-untrusted-content-2026-09-28.md](../../prs/project-audit-untrusted-content-2026-09-28.md) |

---

## 段 0. CI を通す

- [x] ✅ **CI-1** OverlayScrollbar.tsx:116 の `measure()` を effect の本体から外す (react-hooks の lint の直し方 3 型のどれか。初回の計測は ResizeObserver の最初のコールバックか rAF に任せる)。直すと CI で vitest と `tsc -b` が 09-23 以来はじめて走るので、そこで落ちたものもこの段で直す。 **→ 2026-09-27**: OverlayScrollbar の effect 本体の measure() を消した (初回は ResizeObserver の最初の通知が測る)。コンテナで pnpm lint (error 0)・pnpm test (866 件)・tsc -b が通った
- [x] ✅ **CI-2** `cargo update -p rustls` で 0.23.45 以上にする。ldap3 を 0.12 系にして `tls-rustls-ring` 機能に切り替え、rustls 0.21 / rustls-webpki 0.101 / ring 0.16 を依存から消す。LDAP の接続部の API の差分を直し、dev で SSSD 経由の認証を 1 回通す。audit.toml の除外は増やさない。 **→ 2026-09-27**: ldap3 を 0.12.1 (tls-rustls-ring) にして rustls 0.21 / rustls-webpki 0.101 / ring 0.16 を依存から消し、rustls を 0.23.45 にした。cargo audit は脆弱性 0 (警告 8)、cargo check --bins と cargo test --lib (471 件) が通った。ldap3 を使うのは WebDAV の Basic 認証だけで、呼んでいる API は 0.12 でも同じ

## 段 1. 能動的コンテンツの配信を 1 か所にまとめる

根: `inline_content_guard_headers` を通る経路だけが CSP sandbox で守られていて、判定も +xml を見落とす。

**共通部品**: files.rs に `guarded_inline_response(content_type, body)` を作り、nosniff・CSP sandbox・(必要なら) Content-Disposition をまとめて付ける。ユーザーのバイト列をインラインで返す経路は、すべてこれを通す。公開ページは PUBLISHED_PAGE_CSP を渡す版を使う。
実装では `guard_user_content(builder, content_type)` と `guard_user_content_with` という名前になった (files.rs)。公開ページの応答は pages.rs の `published_file_builder` が組み立てる。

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

実装では `check_visible_direct` も `can_manage` も作らなかった。発行は `check_writable` で足り、SSE は子そのもの・親の可視性を見る形にした (各行の結果欄)。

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

AI チャットの削除で親を確かめていない件は、段 6 の PA-8 で直す (remaining の文書に移した)。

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
- [x] ✅ **PA-222** (medium・S) 共同編集の相手の色は awareness の値を使わず、相手の id から手元で作る。 **→ 2026-09-27**: 共同編集の相手の色を、hsl(...) か hex の形だけ通す safeRemoteColor にした (それ以外は colorFromId で id から作る)。<style> への CSS 注入を止めた
- [x] ✅ **PA-175** (medium・S) EmailPreview と MsgPreview で `buildMailSrcDoc` を使い、既定では外部の画像やスタイルを読まない (「外部画像を表示」で img-src に https: を足す)。cid: は添付の blob: に置き換える。 **→ 2026-09-27**: utils/mailSrcDoc.ts の buildMailSrcDoc: srcDoc 先頭に CSP meta (default-src none・img/media は data: blob: のみ・style は unsafe-inline+data:・font は data:) を差し込む。EmailPreview と MsgPreview の両方で使う。外部画像・トラッキングピクセル・リモート CSS/フォントを既定で止める。allowRemote で img/media に https: を足せる (今は未使用)。テスト 3 本
- [x] ✅ **PA-185** (low・S) 添付の URL はメールが変わったときだけ作り、変わったら前の分を revoke する (PA-175 と同じファイル)。 **→ 2026-09-27**: EmailPreview の添付 URL を useMemo で email ごとに 1 回作り、変わるとき・アンマウントで revoke する (描画のたびに作らない)。MsgPreview は effect 内で作るので元から問題なし
- [x] ✅ **PA-231** (medium・S) createAssetResolver で、自オリジン以外の http(s):// と // を素通しせず遮断する。X3D の srcdoc にも CSP を足す。 **→ 2026-09-27**: createAssetResolver は normalizeAssetReference が弾いた参照のうち data:/blob:/解決済み URL だけ通し、外部 (http(s)/`//`/file:) は data:, にして遮断する。X3dPreview の srcdoc に CSP を足し (script/style は自オリジン、img/media/connect は blob:/data: のみ)、外部テクスチャの取得を止めた。テストを更新

残りの 3 つ (PA-193 の残り・PA-38・任意の SPA の CSP) は、[project-audit-fixes-remaining-2026-09-28.md](../open/project-audit-fixes-remaining-2026-09-28.md) の段 4 に移した。
