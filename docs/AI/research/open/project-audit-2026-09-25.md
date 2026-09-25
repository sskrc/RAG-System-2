# プロジェクト全体の監査 (2026-09-25)

main (3013565) のコミット済みのコードを領域ごとに読み、見つけた不具合を**別のエージェントがコードを読み直して確かめた**。
ここに載せたのは確かめられたもの (confirmed) だけで、検証した候補 190 件のうち反証されたものは 0 件だった
(重複 4 組は 1 件にまとめ、既に記録済みだった 2 件は末尾に分けた)。critical はすべて、さらに手でもコードを読んで確かめた。
PA-38・PA-39・PA-152・PA-153 は、別エージェントの検証の代わりに手で確かめた。調べただけで、まだ何も直していない。

ID (`PA-n`) は振り直さない。直したら本文から消し、要約はコミットメッセージに残す (remaining.md と同じ規約)。

## 件数

| severity | 件数 | 主なもの |
| --- | --- | --- |
| critical | 7 | 保存型 XSS が 5 経路 (PA-1 〜 PA-4、電子書籍ビューア PA-153)、読めるだけで ROOT を公開ページにでき全ファイルが未認証で見える (PA-152)、run_code のサンドボックスからホストの任意ファイルを読める (PA-5) |
| high | 41 | 認可の抜け、書き込みの非原子性によるデータ消失、プロセスごと落ちる panic、ワーカーが手動修正や索引を上書きする |
| medium | 86 | 端のケースの誤動作、資源リーク、async 文脈での同期処理 |
| low | 51 | 小さな不具合 |
| CI | 2 | main の CI が 12 日間通っていない (CI-1)、cargo audit の脆弱性 5 件 (CI-2) |

severity の基準:

- **critical**: 認証なし / 他ユーザーから悪用できる穴 (認可迂回、他人のファイルの読み書き、RCE、他人のセッションを奪える保存型 XSS)、通常運用で起こる無言のデータ消失
- **high**: 前提条件つきのセキュリティ上の弱点、ありうる状況でのデータ破損・消失、サービスの停止・ハング・panic、主要機能が普通の使い方で壊れている
- **medium**: 端のケースの誤動作、資源リーク、目に見える性能問題、実害のある規約違反
- **low**: 小さな不具合、誤解を招く実装

## 傾向

個々の指摘より、同じ形の穴が複数の入口に繰り返し出ていることの方が重い。

- **能動的コンテンツ (HTML / SVG / XML) の配信が 1 か所に集まっていない。** `inline_content_guard_headers` (files.rs) を通る経路だけが `CSP: sandbox` で守られていて、
  アーカイブ内エントリの取り出し (PA-1)・公開ディレクトリの index.html (PA-3)・WebDAV の GET (PA-4) はそれを通らない。
  判定の関数そのものも `+xml` 系を見落とす (PA-2)。Caddy のグローバルヘッダに CSP は無いので、どれも素通りになる。
  フロントでも、電子書籍ビューア (PA-153) と Graphviz (PA-39) が信頼できない内容をアプリのオリジンで動かす。
- **認可は各ハンドラが手で呼ぶ規約で、Web の REST 側にある検査が別の入口に無い。** 写真の人物・人物グループ・類似グループ・イベント SSE、
  WebDAV の PROPPATCH、FUSE の removexattr と chown、再帰削除・再帰 ACL、AI チャットの ffmpeg 出力先・写真の人物解決がこの形をしている。
  「読めるなら許す」で通している操作もある: 公開ページの発行 (PA-152)、共有リンクの一覧 (他人のトークンが返る、PA-155)。
- **上書きが原子的でない。** `replace_file_contents` (PA-30) が既存 blob をその場で切り詰めて書き直し、WebDAV・WOPI・エディタの保存が全部ここを通る。
  上書きアップロード (PA-44)・WebDAV PUT (PA-45) も、新しい内容が揃う前に古い内容を消す。
- **ワーカーが「失敗」「SKIP」と「空の成功」を区別しない。** 顔の子タスクが失敗すると手動の顔修正ごと空で上書きする (PA-24)、
  AI 処理を切っている間のファイルを ok で固定して二度と索引しない (PA-36)、一時的な失敗を空の結果で成功扱いにする (PA-95)。
- **ハードリンクを考えていない経路が多い。** Web の削除 (PA-7)、写真資産の削除 (PA-26)。FUSE の unlink だけが nlink を見ている。

## 範囲

**監査した**:

- `apps/backend-rs` のほぼ全域 (api / ai_chat / stores / vfs / storage / workers / common の設定・外部接続)
- フロントのファイルエクスプローラー本体・プレビュー overlay・詳細パネル・モーダル
- フロントの文書 / メール / HTML 系ビューア (保存型 XSS の観点)
- フロントのコード系ビューア・Markdown・AI チャットの表示・共有ページ (XSS の観点)
- 構築スクリプト (async-setup.sh・Caddy・systemd) と運用スクリプト
- バックエンド全ルートの認可 (横断)
- Python ai-worker と Flutter モバイルアプリ
- バックエンド共通のメディア処理 (PE / EXIF / サムネ / 動画フレーム)

**監査していない** (次に見る候補):

- フロントのビューアのうち、音声・動画・EDA / CAD・3D / 地図 / 医用 (資源リークと巨大入力の観点)
- 写真 UI (`components/Photos/`)、AI チャット UI の状態管理 (SSE・会話切替)、アプリシェル・ショートカット・テーマ・設定 UI
- 横断観点: 非同期・並行性 (async 文脈の同期処理、ロック)、フロント ↔ バックエンドの API 契約、プロジェクト規約の違反、文書とコードのずれ

**対象外**: 別セッションが作業中の未コミットのビューア (EDF / FITS / NIfTI / Touchstone / 分子 / 配列 / pcap) と `Registry.tsx` の未コミット差分。
純粋なスタイル (clippy の style 系、`any`、長い行) と「テストが足りない」だけの指摘。

**静的検査とテスト** (2026-09-25 に実行):

| | 結果 |
| --- | --- |
| `cargo clippy --all-targets` | 警告 324 件。すべて style / complexity 系 (引数が多い、参照の取り方など) |
| `tsc -p tsconfig.app.json --noEmit` | コミット済みのコードはエラー 0 (未コミットの `molecule/mol.ts` に 2 件) |
| `eslint .` | エラー 1 件 (CI-1 の原因)、警告 242 件 (すべて `no-explicit-any`) |
| `vitest run` | 856 件中 854 件通過。落ちた 2 件 (translationKeys / viewerColors) は未コミットのビューアが原因 |
| ai-worker の unittest | 89 件通過 (1 件 skip) |
| `cargo test --lib` | CI の backend ジョブで通過 |

---

## CI と依存

### CI-1. main の CI が 2026-09-13 から一度も通っていない

最後に通ったのは 2026-09-13 09:51 の run 34750385140。いま落ちているのは次の 2 ジョブで、backend と settings registry は通っている。

- **frontend**: `pnpm lint` が [OverlayScrollbar.tsx:116](../../../../apps/frontend-web/src/components/common/OverlayScrollbar.tsx#L116) の
  `react-hooks/set-state-in-effect` (error) で落ちる。090d220 (2026-09-23) で入った。lint がジョブの最初の段なので、
  **それ以降 CI では `pnpm test` と `tsc -b` が一度も走っていない**。
- **audit**: `cargo audit` が脆弱性 5 件 (CI-2) で落ちる。遅くとも 2026-09-22 から。

### CI-2. cargo audit の脆弱性 5 件

| crate | 版 | 勧告 | 入ってくる経路 |
| --- | --- | --- | --- |
| rustls | 0.23.40 | RUSTSEC-2026-0285: TLS 1.3 のハンドシェイクメッセージを暗号化レベルの境界を越えて受け入れる (5.3) | reqwest → hyper-rustls / tokio-rustls |
| rustls-webpki | 0.101.7 | RUSTSEC-2026-0098 / 0099: 名前制約を誤って受け入れる。RUSTSEC-2026-0104: CRL の解析で panic する | ldap3 0.11.5 → rustls 0.21.12 |
| ring | 0.16.20 | RUSTSEC-2025-0009: overflow check が有効だと AES の関数が panic する | ldap3 0.11.5 |

rustls 0.23 系は semver 互換の範囲に 0.23.45 が出ている。ldap3 は 0.12.1 が出ていて、`tls-rustls-ring` 機能で rustls 0.23 系を使う。
このほか警告 (CI は落とさない) として、unmaintained が ring 0.16 / rustls-pemfile / smallstr / users、unsound が anyhow / event-listener / fuser / users、
yanked が aes 0.9.0 / spin 0.9.8。`apps/backend-rs/.cargo/audit.toml` の除外は rsa と users の 2 件だけ。

---

## critical (7 件)

### PA-1. アーカイブ内エントリの抽出応答に CSP sandbox が付かず、公開共有経由で保存型 XSS になる

場所: [files.rs:3295](../../../../apps/backend-rs/src/api/files.rs#L3295)

get_archive_file_content は、アーカイブ内エントリの名前から決めた Content-Type (text/html や image/svg+xml など) をそのまま付けて本文をインラインで返している。一方、通常のファイル本文の経路 (get_file_content_impl) は inline_content_guard_headers を通し、能動的なコンテンツには `Content-Security-Policy: sandbox` を付けている。この抽出経路だけがその処理を通っていない。Caddy は nosniff を全体に付けるが、CSP は付けないので防げない。この関数は認証の要らない公開共有ルート `/api/v1/public/shares/:token/archive/extract` (shares.rs の get_public_share_archive_extract) からも、共有を作った人の権限で呼ばれる。

**起きること**: 一般ユーザー A が evil.html (中身は `<script>fetch('/api/fs/...')</script>`) を入れた zip をアップロードし、パスワードなしの公開共有リンクを作る。管理者に `https://<app>/api/v1/public/shares/<token>/archive/extract?entry=evil.html` を踏ませると、アプリと同じオリジンで text/html として描画されてスクリプトが動く。ログイン中の管理者の Cookie 付きで /api/fs/* を叩けるため、全ファイルの読み取りや ACL 変更などを管理者として実行できる。

### PA-2. is_active_content_type が +xml 系の型 (rss/atom など) を見落とし、本文配信や共有で保存型 XSS になる

場所: [files.rs:204](../../../../apps/backend-rs/src/api/files.rs#L204)

`CSP: sandbox` を付けるかどうかは is_active_content_type が決める。ところがこの関数は完全一致の 5 種類 (svg+xml / text/html / xhtml+xml / text/xml / application/xml) しか見ていない。WHATWG の定義ではサブタイプが `+xml` で終わる型はすべて XML MIME type で、Chrome も application/rss+xml と application/atom+xml を XML 文書として描画する。そのため XHTML 名前空間の `<script>` が実行される (Firefox は +xml 全般が対象)。media_types の表は `.rss` を application/rss+xml、`.atom` を application/atom+xml、`.rdf` を application/rdf+xml、`.x3d` を model/x3d+xml に対応させている。これらは nosniff だけが付いてインライン配信される。get_file_content_impl (通常の本文、公開共有の /content) と、同じ関数で判定する pages.rs の公開ページがすべて該当する。

**起きること**: 攻撃者が `<html xmlns="http://www.w3.org/1999/xhtml"><script>/* /api/fs を操作 */</script></html>` という中身の feed.rss をアップロードし、公開共有リンクを作る。被害者 (ログイン中の管理者など) が `/api/v1/public/shares/<token>/content` を開くと、`Content-Type: application/rss+xml` (CSP なし) で XML 文書として描画され、アプリのオリジンでスクリプトが動いて被害者のセッションを乗っ取られる。

### PA-3. 公開ディレクトリの index.html がサンドボックス CSP なしで自オリジン配信される (同一オリジンでの任意 JS 実行)

場所: [pages.rs:348](../../../../apps/backend-rs/src/api/pages.rs#L348)

serve_page には HTML を配信する経路が 2 つある。単一ファイル経路 (424-447 行) は「公開 HTML はアプリ自オリジン上の信頼できないユーザーコンテンツ」であることを理由に、アクティブコンテンツに対して X-Content-Type-Options: nosniff と Content-Security-Policy: sandbox allow-scripts ... (PUBLISHED_PAGE_CSP) を明示的に付け、allow-same-origin を与えないことで不透明オリジンにしてクッキー読取・信任付き同一オリジン API 呼び出しを封じている。ところがディレクトリ公開のインデックス配信経路 (339-360 行) は index.html / index.htm / index.xhtml を読んで CONTENT_TYPE だけを付けて返し、サンドボックス CSP も nosniff も一切付けていない。さらに 326-333 行のリダイレクトで /pages/<slug> を /pages/<slug>/ に飛ばすため、閲覧者はこの無防備な経路 (トレイリングスラッシュ形) に誘導される。同じ index.html でも /pages/<slug>/index.html と明示すると単一ファイル経路に入り CSP が付くのに、/pages/<slug>/ ではサンドボックスが外れる、という取りこぼしになっている。公開機能は allow_publishing (既定 true) でゲートされ、読取権さえあれば任意の認証ユーザーが publish_page でディレクトリを公開できる。攻撃者は悪意ある index.html を含むディレクトリを公開し、その /pages/<slug>/ リンクを被害者に踏ませればよい。

**起きること**: 攻撃者(通常の認証ユーザー)が <script> で fetch('/api/fs/...', {credentials:'same-origin'}) を行う index.html を入れたディレクトリを /api/v1/internal/pages で公開し、/pages/<slug>/ のリンクを別の認証ユーザー(被害者)に送る。被害者がリンクを開くと、バックエンドはサンドボックス CSP なしで index.html を自オリジンに配信する。スクリプトはアプリ本体と同一オリジンで動くため、被害者の rag_session クッキー(HttpOnly のため直接読めないが同一オリジン fetch には自動付与される)を伴って /api/fs/* (Caddy が /api/v1/internal/* に書換えて転送) を叩け、被害者として本人のファイルの読取・改変・削除、データ持ち出しができる。加えて同一オリジンの localStorage(SPA が保持するドラフト等)も読める。単一ファイル経路のサンドボックスはまさにこれを防ぐために存在しており、ディレクトリインデックス経路だけがその防御を素通りしている。

### PA-4. WebDAV の GET がユーザーの HTML/SVG をアプリと同じオリジンで sandbox なしに返す (保存型 XSS)

場所: [webdav.rs:1252](../../../../apps/backend-rs/src/api/webdav.rs#L1252)

handle_get は content_type_for_name の結果 (text/html、image/svg+xml、application/xhtml+xml など) をそのまま Content-Type にして本文を返す。REST 側 (files.rs の inline_content_guard_headers) が付けている `Content-Security-Policy: sandbox` も `X-Content-Type-Options: nosniff` も Content-Disposition も付けていない。/dav は Caddy でアプリと同じ APP_SERVICE_PORT に出ており (async-setup.sh の handle /dav*)、auth_middleware は /dav で Basic 認証がないときセッションクッキー rag_session (Path=/、SameSite=Lax) で認証を通す。files.rs のコメントが名指しで防いでいる「共有ファイルが閲覧者全員への stored XSS になる」経路が、WebDAV では開いたまま。

**起きること**: 一般ユーザー A が自分のフォルダに evil.html (または script 入りの evil.svg) を置き、update_acl で `*` (または被害者 B) に Read を付ける。ゴースト走査で祖先も B から見えるようになる。そのうえで B に https://<app>/dav/home/A/evil.html を踏ませる (外部サイトからのトップレベル遷移でも Lax クッキーは送られる)。auth_middleware は B の uid を載せ、check_visible は通り、text/html が sandbox なしで返る。A のスクリプトはアプリのオリジンで動き、B のクッキー付きで /api/fs/* を叩ける。B のファイルを読む・消す・共有設定を変えることができ、B が管理者なら管理 API も使える。

### PA-5. run_code サンドボックスが残したシンボリックリンクを収集時に root で辿り、ホスト任意ファイルを読み出せる

場所: [code_sandbox.rs:389](../../../../apps/backend-rs/src/common/code_sandbox.rs#L389)

run_code の実行ディレクトリ (work_dir) は 0o777 で作られ (set_world_writable, 254行)、`--volume {work_dir}:/workspace` として **読み書き可能** でコンテナにマウントされる (313行、:ro なし)。コンテナは `--read-only` でルート FS は読み取り専用だが、この bind mount だけは書ける。実行終了後、collect_outputs はこのディレクトリをホスト側 (バックエンドは root で稼働) で走査し、`path.is_file()` (389行)・`path.metadata()` (412行)・`std::fs::read(&path)` (417行) で残ったファイルを読み戻して添付として返す。この3つはいずれもシンボリックリンクを **辿る** API で、symlink_metadata / O_NOFOLLOW / canonicalize によるガードは一切ない (grep で0件)。したがってコンテナ内で `os.symlink('/etc/rag-system/backend.env', 'x.txt')` のようにリンクを1本作るだけで、収集時にホストの実ファイルが root 権限で読まれ、その中身が会話添付として攻撃者 (=run_code を使えるチャット利用者) に返る。安全境界の要である『storage そのものは見えない』(20-21行のドックコメント) と PR の『緩める口は用意していない』が破れる。

**起きること**: code_sandbox_enabled が有効なインスタンスで、任意の認証済みユーザーがチャットから run_code に `import os; os.symlink('/etc/rag-system/backend.env','out.txt')` を実行させる → 収集フェーズで work_dir/out.txt が /etc/rag-system/backend.env を指すため std::fs::read が root でホストの backend.env を読む → FS_INTERNAL_API_TOKEN (uid を選べる万能鍵)・cookie 署名鍵・OIDC secret 等が out.txt 添付として返る。同様に SQLite DB や TLS 秘密鍵など root が読めるホスト上の任意ファイル (他ユーザー全員のデータを含む) を読み出せる。8MB 超は捨てられるが (413行) 秘密ファイルはいずれも小さい。

**補足**: run_code は既定で無効。管理画面で有効にした時点で一般ユーザー全員が使える。rag-backend.service に User= が無く、収集処理は root で動く。

### PA-152. 公開ページの発行が「読めるだけ」で通り、配信側は配下を無検査で辿るため、一般ユーザーが ROOT を発行して全ユーザーのファイルを認証なしで読める

場所: [pages.rs:103](../../../../apps/backend-rs/src/api/pages.rs#L103)

publish_page (POST /api/v1/internal/pages、ブラウザからは /api/fs/pages) は対象 inode に check_visible しか要求しない。check_visible はゴースト可視 (子孫に見えるものがあるディレクトリは見える) を含むため、ROOT_INODE=1 は自分のファイルを 1 つでも持つ全ユーザーに可視で、他人のホームなど『自分の共有先を含むだけのディレクトリ』も可視になる。一方 serve_page (GET /pages/*path、auth_middleware の外で認証なし) は、ディレクトリ発行なら残りのパスを state.metadata.lookup で辿るだけで各段に可視性検査が一切なく (312 行)、index.html の配信・ディレクトリ一覧 (365 行 get_children_metadata を無フィルタで全件) もそのまま返す。発行者 (page.owner_uid) が今もその inode を見られるかも確認しない。共有リンク (create_share) が Inode::can_write を要求し、配信側が share_scope で created_by の可視性を各段で検査しているのと比べて、公開ページだけ認可が丸ごと抜けている。さらに 109 行の衝突判定は『同じ slug で別 inode』しか拒まず、upsert_page は INSERT OR REPLACE なので、同じ slug・同じ inode で再発行すると他人のページの owner_uid・password_hash・expires_at を差し替えられる (パスワード除去と、元の所有者の unpublish 不能化)。list_pages (227 行) も認証ユーザーなら全員の slug を無条件に返す。

**起きること**: 一般ユーザー B (管理者ではない) が POST /api/fs/pages {"slug":"x","inode_id":1} を送る → ROOT はゴースト可視なので 200。以後だれでも (未ログインでも) GET /pages/x/ で ROOT のディレクトリ一覧 (全ユーザーのトップフォルダ名) が見え、GET /pages/x/alice/private/tax.pdf のように辿れば他ユーザーの非公開ファイルの中身をそのまま取得できる。ROOT でなくても、A が /A/proj だけを B に共有していれば /A はゴースト可視なので、B は /A を発行して A の全ファイルを公開できる。また A がパスワード付きで発行したページ (slug=doc, inode=X) を X を読める B が {slug:doc, inode_id:X, password:null} で再発行すると、パスワードが外れ owner が B になり、A は 403 で取り下げられない。

**補足**: 発行 (publish_page) は読めるだけで通り、配信 (serve_page) は認証なしで配下を無検査に辿る。同じ slug・同じ inode で再発行すると INSERT OR REPLACE で他人のページの owner とパスワードも差し替えられる。

### PA-153. MOBI / AZW / AZW3 / FB2 のプレビュー (foliate-js) で本文のスクリプトがアプリと同じオリジンで動く (保存型 XSS、共有リンク経由でも可)

場所: [EbookPreview.tsx:78](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EbookPreview.tsx#L78)

EbookPreview はアップロードされたファイルをそのまま foliate-js の <foliate-view> に open() させている。foliate-js 1.0.1 は各セクションの HTML を DOMParser → XMLSerializer で再直列化するだけ (script も on* も除去しない) で、アプリのオリジンで URL.createObjectURL した blob: URL を sandbox="allow-same-origin allow-scripts" の iframe に読み込む。blob: は作成元オリジンを継承し、allow-same-origin と allow-scripts の併用で sandbox は無効化されるので、本文中の <script> や <img onerror> はアプリと同一オリジンで実行され、parent の DOM と Cookie 付き /api 呼び出しに到達できる。foliate-js README 自身が『CSP で self 以外のスクリプトを止めない限り使ってはいけない』と明記しているが、SPA の応答 (Caddy の header ブロック) に CSP は一切無い。makeBook() は拡張子ではなく中身の先頭バイトで形式を判定するので、中身が EPUB の ZIP を .mobi/.azw3 として置いても foliate の EPUB ローダー (こちらも script 除去なし) に回る。ローカルの CDP ハーネス (foliate-js を同一オリジンで読ませ、中身が EPUB の .azw3 を open) で再現し、本文の <script> が parent.location.origin と parent.document.cookie (=rag_session) を読み取れることを確認した。

**起きること**: 攻撃者が <script>fetch('/api/...',{credentials:'include'})…</script> を含む .mobi/.fb2 (または中身が EPUB の .azw3) を共有フォルダに置く、あるいは公開共有リンクで配る。被害者 (管理者を含むログイン済みユーザー) がプレビューを開いた瞬間に、被害者のセッションで任意 API (全ファイルの読み書き・削除・共有作成・設定変更) を実行される。SharedView も FullPreviewOverlay → Registry 経由で同じ EbookPreview を使うため、同一オリジン上の共有ページを開かせるだけで成立する。

**補足**: rag_session は HttpOnly なので document.cookie では読めない。ただ同一オリジンの fetch には Cookie が自動で付くので、被害者として任意の API を叩ける。foliate-js の README 自身が「self 以外の script を CSP で止めない限り使うな」と書いている。


## high (41 件)

### PA-6. 再帰 ACL 更新が owner_uid/gid を配下すべてに適用し、所有者の変更チェックはルートとしか比べない

場所: [files.rs:2544](../../../../apps/backend-rs/src/api/files.rs#L2544)

update_acl の「所有者の変更は管理者だけ」というチェックは、payload.owner_uid を対象のルート inode の owner_uid とだけ比べている。ところが apply_acl_update は recursive=true のとき、同じ owner_uid/owner_gid を配下の全 inode に上書きする。(1) フロントの AclEditor は管理者の場合、所有者欄を変えていなくても毎回 owner_uid と owner_gid (= ルートの現在の所有者) を送る。そのため管理者が再帰で ACL を変えると、配下の他ユーザーのファイルの所有者が全部ルートの所有者に書き換わる。元の所有者は記録されずに消える。(2) 管理者でないディレクトリ所有者 (または ACL の Admin 権限を持つ人) も、自分の uid (= ルートの所有者と同じ) を owner_uid に指定すればチェックを通る。これで配下にある他人のファイルの所有権を奪える。entries だけを指定しても、他人のファイルに自分への Read を付けられる。

**起きること**: (1) 管理者が /projects (所有者 root) に「ユーザー X に Read」を再帰で付ける。フロントは owner_uid=0 を送るので、配下にあるユーザー A・B のファイルが全部 uid 0 の所有になり、ACL も {X: Read} に置き換わる。A と B は自分のファイルが見えなくなる。(2) ユーザー A が所有するディレクトリに B が私用ファイルを置いている。A が `PUT /api/fs/files/<dir>/acl {entries:{}, inherit:false, recursive:true, owner_uid:<A>}` を送ると、B のファイルの所有者が A になり、B は見られなくなる。

### PA-7. Web からの削除がハードリンクを考慮せず、別名のファイル本体と dir_entry まで消える

場所: [files.rs:2735](../../../../apps/backend-rs/src/api/files.rs#L2735)

delete_recursive は nlink を見ずに remove_inode_data(ino) を呼ぶ。ObjectStorageBackend::remove_inode_data は、物理 blob を消したうえで inodes 行を DELETE する。dir_entries は child_ino 側も ON DELETE CASCADE なので、FUSE の link(2) で作った別名 (別ディレクトリにあってもよい) も本体ごと消える。FUSE の unlink は `other_links_remain = inode.nlink > 1` で名前だけを外しているのに、API 側にはこの分岐が無い。delete_file のほか、create_directory の overwrite、アップロードの上書き (upload.rs:781)、WebDAV の DELETE (webdav.rs:1563) も同じ関数を通る。

**起きること**: FUSE 上で `git clone /mnt/rag/repo /mnt/rag/clone` を実行する (ローカル clone は .git/objects をハードリンクする)。その後 Web UI で repo フォルダを削除すると、共有されているオブジェクトの blob と inode が削除され、clone 側のオブジェクトも黙って消えて clone が壊れる。ファイル単体でも、`ln a/f b/f` のあと Web で a/f を消すと b/f が消える。

### PA-8. ディレクトリの再帰削除で配下の権限を確認せず、他ユーザーの非公開フォルダを消せる

場所: [files.rs:2661](../../../../apps/backend-rs/src/api/files.rs#L2661) / [files.rs:2639](../../../../apps/backend-rs/src/api/files.rs#L2639)

delete_file が確認するのは「親ディレクトリに書き込めるか」だけで、対象が見えるかどうか (check_visible) も確認しない。delete_recursive は、配下のサブディレクトリへの書き込み権限、sticky bit、配下のファイルの所有者をいずれも確認せずに全部を消す。FUSE では rmdir は空のディレクトリにしか効かず、中身を unlink するにはサブディレクトリごとに Write/Execute が要る。sticky bit も判定している。API はこれらを迂回できる。inode 番号は連番なので、見えないディレクトリも番号を順に試せば指定できる。create_directory の overwrite=true (files.rs:2334-2337) も同じ抜け道になる。

**起きること**: 管理者が /shared に `*: [Read, Write]` を付けている (inherit=false)。ユーザー A が /shared/A-private を作ると ACL は空で A 専用になり、B からは見えない。B が `DELETE /api/fs/fs/files/<A-private の ino>` を送ると、親の /shared に書き込めるのでチェックを通り、A の非公開ファイルが全部完全に削除される (ゴミ箱は無い)。FUSE で同じ操作をすると EACCES で拒否される。

(同じ問題を [files.rs:2639](../../../../apps/backend-rs/src/api/files.rs#L2639) の側からも確認した: Web / WebDAV の削除が親ディレクトリの sticky bit を見ず、共用置き場 (1777 相当) で他人のファイルを消せる (FUSE/SMB では EACCES))

### PA-9. PROPPATCH が書き込み権限を確認せず、読めるだけのユーザーが他人の inode を書き換えられる

場所: [webdav.rs:820](../../../../apps/backend-rs/src/api/webdav.rs#L820)

handle_proppatch は resolve_existing (各段で check_visible = 読み取りかゴースト走査) を通ったあと、check_writable を一度も呼ばずに staged inode の xattrs を書き換え、save_inode で inode 全体を保存する。値の大きさにも上限がない (本文の上限は 1 GiB)。FUSE の setxattr には 255 バイト / 64 KiB の上限があるのに、こちらにはない。

**起きること**: B が読み取りだけ共有されている A のファイル (またはゴースト走査で見えるだけの A のディレクトリ) に PROPPATCH を送る。(1) DAV:displayname の dead property を書き、A の WebDAV クライアントに出る表示名を偽装できる。(2) 数百 MB の値を入れると、DB の xattrs が膨れる。get_inode のたびにそれが読み込まれ、そのフォルダの allprop PROPFIND 応答にも毎回載るので、A の WebDAV 一覧が実質的に止まる。(3) 子要素と属性が同じ名前空間を使う値を入れると、serialize_xml_node が同じ要素に xmlns:nsXXX を二重に宣言し、壊れた XML になる。そのディレクトリの PROPFIND 応答は全員にとって不正な XML になる。いずれも ctime が更新され、AttributesChanged イベントも出る。

### PA-10. MOVE/COPY で Destination が Source の祖先だと、上書き削除で Source ごとツリー全体が消える

場所: [webdav.rs:1708](../../../../apps/backend-rs/src/api/webdav.rs#L1708)

handle_copy_move の重なり判定は「ディレクトリの Source の配下に Destination の親がある」ケース (is_descendant_or_same(source, dest_parent)) しか見ていない。逆向き、つまり上書き対象が Source を含むケースを見ていない。Overwrite の既定は T で、既存の宛先を delete_recursive (物理 blob まで消すハード削除) してから rename_entry / copy_inode_to_destination を呼ぶ。上書き対象が Source の祖先だと Source も一緒に消え、続く移動は必ず失敗する。上書き削除を移動の成否より先にやる非原子的な順序も、同じ箇所の問題。

**起きること**: /home/alice/Photos/Photos (zip 展開でできた入れ子) を平らにしようとして、クライアントから `MOVE /dav/home/alice/Photos/Photos` を `Destination: /dav/home/alice/Photos` で送る (Overwrite ヘッダなし = T、またはクライアントの「置き換える」)。dest_parent=/home/alice、existing=外側の Photos。重なりチェックは通り、delete_recursive(外側の Photos) が内側の Photos を含む全ファイルを消す。そのあと rename_entry が `'Photos' not found in directory ...` で 500 を返し、両方のツリーが無言で消える。COPY でも同じで、copy_inode_to_destination が Source not found で 404 になる。

### PA-11. Web の通常アップロードは overwrite を file の後ろに送るため、「上書き」が常に効かない

場所: [upload.rs:34](../../../../apps/backend-rs/src/api/upload.rs#L34)

upload_file は multipart を先頭から 1 つずつ読み、`file` フィールドに来た時点でその場で delete_existing_if_needed と取り込みを行って return する。`overwrite` は file より前に来た場合しか反映されない。一方 Web フロントの 2 つの呼び出し元は、どちらも `file` を append したあとに `overwrite` を append している。そのためサーバーから見ると overwrite は常に false になる。mobile-app は順序を意識して先に送っている (「サーバー仕様: parent_id フィールドは file より前に必要」) が、Web 側は直っていない。

**起きること**: Web で 100 MB 以下の同名ファイルをアップロードすると 409 になり、競合ダイアログで「上書き」を選ぶ。attemptUpload(true) は overwrite=true を file の後ろに付けて再送するが、サーバーは overwrite=false のまま delete_existing_if_needed を呼んで再び 409 を返し、ジョブは error で終わる。「新規ファイル作成」で既存名を選んだ場合 (useFileOperations の confirmCreateItem(true)) も同じ 409 で、競合ダイアログが何度でも出直して先に進めない。

**補足**: 100 MB 以下のアップロードと新規作成で、「上書き」を選んでも必ず 409 になる。

### PA-12. SQLite プレビューで再帰 CTE のビューを読ませると tokio ワーカーが永久に止まる (共有リンクからも可)

場所: [db.rs:143](../../../../apps/backend-rs/src/api/db.rs#L143)

get_table_data は async ハンドラの中で rusqlite を同期のまま実行しており、spawn_blocking もタイムアウトも progress handler / interrupt もない。テーブル名はリクエストで自由に指定でき、list_tables が返す type='table' の名前だけに限っていないため、ビュー名も渡せる。止まらない再帰 CTE を持つビューを入れたファイルを読ませると `SELECT * FROM "v" LIMIT 100` は 1 行も返さずに回り続け、tokio のワーカースレッドを 1 本ずっと占有する。クライアントが切断しても同期ループは止まらない。

**起きること**: 一般ユーザーが `CREATE VIEW v AS WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT x FROM c WHERE x < 0` を入れた .sqlite をアップロードし、`GET /api/fs/files/<uuid>/sqlite/tables/v/content` を CPU コア数ぶん叩く。ランタイムは `Runtime::new()` なのでワーカー数はコア数と同じ。全ワーカーが埋まって API 全体が止まり、全ユーザーが影響を受けてプロセスを再起動するまで戻らない。共有リンクを 1 本作っておけば、`/api/v1/public/shares/<token>/sqlite/tables/v/content` (shares.rs:1696 → db::get_table_data) を未認証で何度でも叩ける。スクラッチパッドの Python sqlite3 で同じビューを immutable=1&mode=ro で開くと、5 秒でタイムアウト (exit 124) し終わらないことを確かめた。

**補足**: 無限に続く再帰 CTE を scratchpad の SQLite で再現した (3 秒のタイムアウトで打ち切り)。

### PA-13. 全ルートに 1GiB の DefaultBodyLimit があり、未認証の公開エンドポイントでもボディを最大 1GiB までメモリに溜め込む

場所: [mod.rs:891](../../../../apps/backend-rs/src/api/mod.rs#L891)

`.layer(DefaultBodyLimit::max(1024 * 1024 * 1024))` は公開ルーター (shares / pages / config / cool.html プロキシ) を merge した後に掛かっているので、未認証ルートの Json / Bytes 抽出にも 1GiB が適用される。axum の Json は Content-Type を見た後、ボディ全体を Bytes に集めてからハンドラ本体を走らせる。そのため、sharing_enabled や共有トークンの確認より前に最大 1GiB (連結コピーで一時的に約 2 倍) を確保してしまう。Caddy 側にも request_body の上限はない。

**起きること**: 未認証の攻撃者が `POST /api/v1/public/shares/xxx/verify` に `Content-Type: application/json` で 1GiB 近いボディを送る。トークンは実在しなくてよく、共有機能が無効でもよい。同時に数本送れば、バックエンドはリクエストごとに約 1〜2GiB を確保して OOM になる。FUSE も同じプロセスにあるので、マウントごと落ちる。`/browser/dist/cool.html` (system.rs:258 の `body: Bytes`、認証の外) なら Content-Type も要らず、しかも試行ごとに `body.to_vec()` でさらに複製される。

**補足**: Caddy にもボディの上限が無い。verify_public_share は共有機能が有効かを確かめる前に JSON 本体を全部読む。

### PA-14. OIDC 由来の管理者集合が期限切れやログアウトで外れず、権限を剥奪された管理者が SMB/FUSE/WebDAV で管理者のまま残る

場所: [mod.rs:1345](../../../../apps/backend-rs/src/api/mod.rs#L1345)

oidc_admin_uids はプロセス全体の集合で、FUSE (VirtualFS::is_admin_uid) と共有している。書き換えるのは OIDC コールバックと、有効なセッション Cookie が届いたときのミドルウェアの 2 箇所だけで、管理者セッションの期限切れやログアウトでは uid が外れない。auth.rs のコメントは、admin セッションを 1 時間で切ることで IdP での剥奪を 1 時間以内に反映させる (remaining.md 14) としているが、その保証が効くのは Web の Cookie 経路だけ。Cookie を持たない SMB/FUSE/WebDAV は、集合に残った uid を無期限に管理者として扱う。NSS グループの判定は 60 秒で剥奪を拾うが、OR で結んでいるので効かない。

**起きること**: 管理者 A が一度 Web にログインし、oidc_admin_uids に A の uid が入る。運営が Authentik で A を rag-admins から外す。1 時間後に A の admin Cookie は失効するが、A は Web に再ログインせず、SMB マウントや WebDAV (Basic 認証) だけを使い続ける。VirtualFS::is_admin_uid と ApiState::is_admin_uid はどちらも集合を見て true を返すので、A はバックエンドを再起動するまで全ユーザーのファイルを読み書きできる。logout_handler も集合から外さない。

### PA-15. FS_AUTH_ENABLED が "true"/"false" 以外 ("1"/"yes"/"True") だと無言で認証が外れ、全リクエストが管理者になる

場所: [config.rs:635](../../../../apps/backend-rs/src/common/config.rs#L635)

Config::load_from_env は FS_AUTH_ENABLED を `s.parse::<bool>()` で読む。Rust の bool の FromStr は小文字の "true"/"false" しか受け付けないので、それ以外の値は None になる。一方 auth_middleware (api/mod.rs:1186) と main (main.rs:357) は `auth_enabled.unwrap_or(false)` なので、None は「無認証モード」と同じ扱いになる。無認証モードでは全リクエストが FS_NO_AUTH_UID に割り当てられ、その uid は管理者扱い。よくある書き間違いで、認証が開く側に倒れる。env.rs が env_opt_in / env_opt_out を用意したのは、まさにこの「タイプミスがスイッチを黙って反転させる」問題を防ぐためだが、一番重いスイッチがその仕組みを通っていない。async-setup.sh の設定表 (214 行) にも、TOML ローダーにも値の検証はない。TOML の真偽値リテラルは "true" に正規化されるが、文字列はそのまま通る。

**起きること**: 新規デプロイで運用者が rag-deploy.env に `FS_AUTH_ENABLED=1`、または TOML に `FS_AUTH_ENABLED = "yes"` と書く。auth_enabled は None になり、is_config_complete も OIDC の確認を飛ばして通る。config_store には auth_enabled キーが保存されない。auth_middleware は毎リクエスト no-auth 分岐に入り、X-User-ID=1000 / 管理者として全 API と WebDAV を未認証で開放する。起動時に WARN が 1 回出るだけ。

**補足**: 既存 DB に true が入っていれば再デプロイでは保たれる。効くのは新規インストールか、DB に false が入っている場合。

### PA-16. 生成された backend.env の空値・既定値が、起動のたびに管理画面の設定を上書きする (外部サービス無効化が戻る)

場所: [config.rs:837](../../../../apps/backend-rs/src/common/config.rs#L837)

`Config::load_from_env` は文字列設定の多くを `std::env::var(..).ok()` のまま読むので、空文字の環境変数も `Some("")` になる (例: 717 行 `external_services`)。`Config::overlay` は null 以外をすべて「env が勝つ」値として DB に重ね (837-841 行、空文字の例外は mount_point だけ)、main.rs:350 がその結果を設定 DB に保存する。一方 async-setup.sh の `write_backend_env` は、表に `b` が付いた設定を既定値込みで全部 backend.env に書く。`FS_EXTERNAL_SERVICES|cb||` は `FS_EXTERNAL_SERVICES=''` として出力される。このため、管理画面で保存した `external_services` は再起動のたびに空文字で消える。空文字をフロントは既定値 (enabled: true) として扱う。同じ理由で `FS_ALLOW_PUBLISHING=true` / `FS_ALLOW_SHARING=true` / `FS_AI_CHAT_FULL_ACCESS_ENABLED=true` など既定値が書かれる真偽値も、管理画面で false にしても再起動で true に戻る。W-25 の修正は「env を書いた人の意図だけを重ねる」前提だったが、env は既定値付きで自動生成されるので、この前提が成り立っていない。

**起きること**: 閉域網やプライバシーのために、管理者が管理画面で外部サービスを {"enabled":false} にする (または公開リンクを無効にする)。その後バックエンドを再起動 (デプロイやホスト再起動) する → `FS_EXTERNAL_SERVICES=''` が overlay で DB 値を上書きして保存され、`/public/config/shell` が "" を返す → normalizeExternalServices が DEFAULT (enabled: true) にする → PlantUML のソース・draw.io の XML・写真の座標が再び plantuml.com / embed.diagrams.net / OSM へ送られる。管理者には何も通知されない。公開リンクの許可も同じ経路で黙って有効に戻る。

### PA-17. AI の ffmpeg_convert が出力先ディレクトリの書き込み権を確認しない

場所: [operations.rs:264](../../../../apps/backend-rs/src/ai_chat/operations.rs#L264) / [ffmpeg_worker.rs:435](../../../../apps/backend-rs/src/workers/ffmpeg_worker.rs#L435)

AI チャット経由の ffmpeg 変換は、変換元ファイルが見えるかどうかしか確認していない。変換結果は変換元の親ディレクトリ (inode.parent_id) に save_to_storage=true で保存されるのに、その親ディレクトリに書き込めるかを確認していない。Web の変換 API (api/convert.rs) は保存前に check_writable(parent) を呼んでいる。保存処理 (ffmpeg_worker::register_to_vfs) の側にも権限チェックは無い。

**起きること**: alice は /bob/video.mp4 を読めるが /bob には書き込めない (bob が読み取り ACL だけを付けた、または "*": Read の共有フォルダ)。alice がチャットで「/bob/video.mp4 を webm に変換して」と頼み、承認する。するとバックエンドが /bob/video_<uuid>.webm を作る。alice は書き込み権の無い他人のディレクトリにファイルを作れ、変換を繰り返せば容量も埋められる。

(同じ問題を [ffmpeg_worker.rs:435](../../../../apps/backend-rs/src/workers/ffmpeg_worker.rs#L435) の側からも確認した: AI チャットの ffmpeg 変換で、書き込み権限のないディレクトリにファイルを作れる)

**補足**: 新しいファイルを作れるだけで、既存ファイルの上書きはできない。Web の /convert とアップスケールは書き込み権限を確かめている。

### PA-18. 写真の人物名一覧が他ユーザーの分まで AI に出る (photo_people / photo_search の人物解決)

場所: [tools.rs:1740](../../../../apps/backend-rs/src/ai_chat/tools.rs#L1740)

photo_people_impl と resolve_photo_people (photo_search の people 引数) は、state.photo_store.list_people() の全件を見える範囲で絞らずに使っている。表示名・別名・写真数・顔数・representative_face_id・cluster_keys が結果本文と raw.meta.resolved_people に入る。Web の GET /photos/people は person_has_visible_assets(state, person, uid) で、見える写真に写っている人物だけに絞っている。つまり人物は利用者ごとに見える範囲が決まる前提で、このツールはその絞り込みを飛ばしている。

**起きること**: bob が自分の非公開写真の顔クラスタに「田中花子」と名前を付けている。alice がチャットで photo_search(people=["田"]) を呼ばせると、部分一致で他人の人物まで解決される。写真自体は見える範囲で除かれるが、「解決した人物: 田中花子」と raw.resolved_people (顔 ID・クラスタキー・件数を含む) が alice に返る。1 文字ずつ試せば他ユーザーが付けた人物名を列挙できる。photo_people はスキーマに載っていないが、dispatch_tool は名前だけで実行するので、モデルがこの名前で呼べば全件一覧 (最大 80 件) が出る。

### PA-19. 検索語なしの photo_search (人物・場所・カメラ・日付だけ) が常に 0 件になる

場所: [tools.rs:1517](../../../../apps/backend-rs/src/ai_chat/tools.rs#L1517)

unified_photo_records は query_terms が空のとき ranked_assets(state, &scope, &build(None)) を呼ぶ。ranked_assets は 3 つの検索器 (CLIP / キャプション・OCR / 語彙) の候補を融合したものにだけ SQL フィルタを掛ける作りで、クエリが空のときの SQL 経路を持たない。空クエリだと CLIP は ai-worker が 400 を返して失敗し、語彙検索は fts_match_query が None で空を返すので、候補が無く結果は 0 件になる。ギャラリー側の run_page は、クエリが空なら paged_sql_search (SQL 経路) に委譲している。プロンプトは「人物名は people に、query には画像内容だけを入れる」と指示しているため、「佐藤さんの写真」は必ずこの経路を通る。

**起きること**: ユーザーが「佐藤さんの写真を見せて」「2024年に千葉で撮った写真」と頼み、モデルが指示どおり photo_search(people=[佐藤]) や photo_search(places=[千葉県], date_from=...) を呼ぶ。条件に合う写真が何千枚あっても「件数: 0」が返り、AI は該当なしと答える。

### PA-20. photo_search の people_match=all で人物フィルタそのものが消える (検証で medium → high)

場所: [tools.rs:1508](../../../../apps/backend-rs/src/ai_chat/tools.rs#L1508)

resolve_photo_people は match_all のとき person_id_groups にグループを積み、person_ids を clear() する。ところが unified_photo_records は SearchPhotosRequest に person_ids (空) を渡すだけで person_id_groups を渡さない。search_unified::base_query も person_id_groups を Vec::new() に固定する。その結果、人物の AND 条件を指定すると人物条件が丸ごと無視される。プロンプトの模範例 (people=[佐藤,鈴木], people_match=all) や「佐藤and鈴木」から推定される AND 指定がこれに当たる。

**起きること**: 「佐藤と鈴木が船の前でピースしている写真」でモデルが photo_search(people=[佐藤,鈴木], people_match=all, queries=[船の前]) を呼ぶと、人物で絞られずに「船の前」に近い写真全般が返る。AI はそれを佐藤と鈴木の写真として提示する (検索語も無ければ前項のとおり 0 件)。

### PA-21. 公開共有の写真 SSE で dir_prefixes を渡すと共有範囲外のイベントまで受信できる

場所: [events.rs:256](../../../../apps/backend-rs/src/api/photos/events.rs#L256)

photo_event_dir_prefixes はサーバーが決めた dir_prefix と、クライアントが送った dir_prefixes をまとめて 1 つの OR 集合にする。photo_basic_event_matches はその中に "/" が 1 つでもあれば無条件で true を返す。公開共有 (ディレクトリ共有) の SSE 経路 stream_public_photo_events (shares.rs:3160-3175) は query.dir_prefix を共有ディレクトリで上書きするだけで、匿名の閲覧者が付けた query.dir_prefixes を消さずに stream_photo_events へ渡している。そのため閲覧者は共有範囲の絞り込みを好きなだけ広げられる。

**起きること**: 写真モード付きのディレクトリ共有リンクを持つ匿名の閲覧者が GET /api/v1/public/shares/<token>/photos/events?dir_prefixes=/ に接続する。(1) AssetChanged は、共有作成者に見えるアセットすべてについて届く (共有ディレクトリ外も含む。可視性判定は作成者の uid で photo_asset_event_matches が行う)。作成者が管理者ならシステム全体になる。起動時スキャン・インデックス・プレビュー完成・回転のたびに virtual_path / file_uuid / asset_id が流れる。(2) AssetDeleted は可視性を見ないので、システム全体の写真削除のパスが届く。中身は取れないが、共有外のファイル名・フォルダ構成が匿名の相手に漏れる。

**補足**: 匿名の閲覧者でも ?dir_prefixes=/ を付けるだけで届く。

### PA-22. patch_person が対象人物の可視性を確認せず、他人の人物の閲覧・改名・クラスタ剥奪ができる

場所: [people.rs:317](../../../../apps/backend-rs/src/api/photos/people.rs#L317)

PATCH /photos/people/:id は、payload.cluster_ids に clusters_visible をかけるだけで、path の person_id がこのユーザーに見えるかを一切確認しない。merge_person は person_has_visible_assets で source と target の両方を確認しているのに、ここは呼び忘れている。さらに primary_cluster_id は検査なしで replace_person_clusters に渡る。そこで `DELETE FROM photo_person_clusters WHERE cluster_id = ? AND person_id != ?` が走るので、見えないクラスタでも他人物から奪える。レスポンスは対象人物の PhotoPerson 全体 (display_name / aliases / cluster_ids / cluster_keys / asset_count) を返す。

**起きること**: 認証済みユーザー A が PATCH /api/v1/internal/photos/people/1..N に `{}` を送ると、B の非公開写真にしか写っていない人物の名前と別名を ID 総当たりで全件取得できる (updated_at も書き換わる)。`{"display_name":"x"}` で B の人物を改名できる。`{"cluster_ids":[]}` なら clusters_visible が空配列で true になり、主クラスタ以外の紐付けを全部外せる。自分の人物に `{"primary_cluster_id":X,"cluster_ids":[]}` を送ると、B の人物からクラスタ X を奪える。

### PA-23. 削除・移動の写真イベントが可視性を見ずに全購読者へ配信され、他人のパスが漏れる

場所: [events.rs:130](../../../../apps/backend-rs/src/api/photos/events.rs#L130)

photo_event_relevant は AssetsMoved を無条件で true にしている。AssetDeleted は media_type / dir_prefix の一致しか見ず、asset の可視性を確かめない。AssetsMoved は old_path / new_path を、AssetDeleted は virtual_path / file_uuid を持つ。通常の写真画面 (PhotoExplorer.tsx:975-983) は dir_prefix を付けずに購読するので、ログイン中の全ユーザーにシステム全体の削除イベントが届く。AssetsMoved は公開共有の SSE (ディレクトリ共有は本関数経由、アルバム共有は shares.rs:3196) でも true なので、匿名の閲覧者にも届く。

**起きること**: ユーザー B が自分の非公開フォルダ /home/b/病院/ の写真を消すと、写真タブを開いている全ユーザーの SSE に AssetDeleted{virtual_path:"/home/b/病院/xxx.jpg"} が届く。B が写真入りのフォルダ /home/b/旧名 を /home/b/新名 に改名すると、任意の公開共有リンクで SSE をつないでいる匿名の閲覧者にも AssetsMoved{old_path,new_path} が届く。接続したまま待つだけで、他人のディレクトリ名やファイル名を集められる。

### PA-24. 索引結果の適用が、その段の結果が無いときも顔 (手動修正ごと) と画像ベクトル・pHash を消す

場所: [assets.rs:342](../../../../apps/backend-rs/src/stores/photo_store/assets.rs#L342) / [photo_index_worker.rs:1323](../../../../apps/backend-rs/src/workers/photo_index_worker.rs#L1323)

apply_index_result は、結果に顔データがあるかどうかを見ずに、毎回 `DELETE FROM photo_asset_faces WHERE asset_id = ?1` を実行してから result.faces を入れ直す。手動修正 (moved / confirmed / not_a_face / ignored) は、消す直前の行から load_manual_face_overrides で読んでおき、新しい顔に付け直す仕組み。result.faces が空だと付け直す先が無いので、手動修正はここで二度と戻らない形で消える。画像ベクトルも同じで、image_embedding = ?2 と perceptual_hash = ?3 を無条件に上書きする (L444-472)。frame_embeddings だけは is_empty() で守られている。PhotoIndexResult.faces は #[serde(default)] Vec なので、「顔検出を走らせて 0 件だった」と「顔検出が失敗した・走っていない」を区別できない。

**起きること**: 複数の顔が写った写真で、ユーザーが顔 B を人物「Bob」へ移し、背景のポスターを not_a_face にしてあるとする。この写真が再索引される (回転・編集・SMB 上書きで FileModified が出るたびに queue_photo_index が走る)。そこで face 子タスクが最大リトライまで失敗し (insightface / ORT のロード失敗、GPU OOM、タイムアウト、動画なら全フレーム失敗)、clip 子タスクは成功したとする。photo_index_worker.rs:1280-1330 では any_success=true になり、faces は空のまま、status は ready で apply される。結果として、この写真の顔行と手動修正はすべて削除され、Bob の写真数からも消える。status は ready なので再キューもされない。逆に clip だけが失敗すると、計算済みだった image_embedding と perceptual_hash が NULL で上書きされる。画像検索と類似判定から外れ、unpublished_clip_inos は embedding NOT NULL を条件にしているので自動では戻らない。

(同じ問題を [photo_index_worker.rs:1323](../../../../apps/backend-rs/src/workers/photo_index_worker.rs#L1323) の側からも確認した: 子タスクの最終失敗やスキップが、既存の顔・手動割り当て・埋め込み・pHash を空で上書きする)

### PA-25. 類似グループ一覧 (GET) が writer を握ったまま、毎回数百回の全表走査を伴うバックフィルを実行する

場所: [similarity.rs:39](../../../../apps/backend-rs/src/stores/photo_store/similarity.rs#L39)

list_similarity_groups は、status が pending (または未指定) のとき、self.writer() を握ったまま prune_invalid_pending_similarity_groups と backfill_missing_pending_similarity_groups を実行する。トランザクションは張らない。バックフィルは、ライブラリ内の pending グループ数が limit に届かない限り (重複がそれほど多くないライブラリでは普通の状態)、直近の最大 limit*12 件 (上限 1000 件) の資産について毎回 refresh_similarity_for_asset を呼ぶ。refresh_similarity_for_asset の候補クエリは COALESCE(captured_at, modified_at) BETWEEN の条件で photo_asset_view を引くが、使える索引が無く、photo_assets を全表走査する (EXPLAIN QUERY PLAN は SCAN a)。しかも perceptual_hash 列は image_embedding BLOB より後ろにあるので、各行でオーバーフローページまで読む。グループが作れない資産は何度でも再試行され、結果が収束しないので、呼ぶたびに同じ量の仕事が繰り返される。API ハンドラ (api/photos/faces.rs:282、api/shares.rs:3013) は spawn_blocking を使わず、同期で呼んでいる。

**起きること**: 写真 2 万枚で、pending グループが 80 件未満のライブラリを想定する。Photo Explorer を開くと GET /photos/similarity/groups?status=pending&limit=80 が飛ぶ。資産削除や similarity_changed のイベントでも再取得される。そのたびに最大 960 件分の全表走査が走る。合成 DB (2 万行、512 次元の埋め込み付き) で候補クエリ 1 回を測ると約 27ms だったので、1 リクエストあたり約 26 秒、共有 writer の Mutex を握り続ける計算になる。db.rs のコメントにあるとおり、FUSE のメタデータ書き込みも同じ writer を使うので、その間マウント全体の create / unlink / write が止まる。tokio のワーカースレッドも 1 本塞がる。写真モードが有効な公開共有リンクを持つ未認証の閲覧者も、同じ処理を繰り返し起動できる。なお remaining.md の着手順 1 には「読み取りハンドラが writer を取る問題は片付いた」とあるが、この経路は残っている。

**補足**: 合成 DB では 1 回約 26 ms の全表走査が 960〜1,000 回で、1 リクエストあたり約 25 秒 writer を塞いだ。FUSE と同じ DB なので、その間マウント全体の書き込みが止まる。公開共有から匿名で起動できる。

### PA-26. ハードリンクの片方を消すと、残っているファイルの写真資産 (アルバム所属・顔の手動割り当て) が削除される

場所: [photo_event_worker.rs:259](../../../../apps/backend-rs/src/workers/photo_event_worker.rs#L259)

VFS は、他のリンクが残る unlink (および上書き rename) でも FileDeleted{ino, file_uuid: None} を送る。file_uuid=None は「中身はまだ存在する」という合図で、rag_event_worker と thumbnail_worker は file_uuid が Some のときだけ掃除する。ところが photo_event_worker はこの値を見ずに、FileDeleted を一律 Delete(ino) にする。photo_assets は ino がキーなので、残っているリンクと共有している資産行がそのまま DELETE され、photo_asset_faces・photo_album_items・photo_similarity_items がカスケードで消える。AssetDeleted を受けた photo_search_index_worker は FTS 行と Qdrant の点も消す。資産が再作成されるのは次回起動時のスキャンで、そのときには新規扱いになり、アルバム所属や手動の顔作業は戻らない。

**起きること**: FUSE マウント上で `ln 2024/a.jpg album/a.jpg` → `rm 2024/a.jpg` とする。あるいは rsync --link-dest の世代バックアップで古い世代ディレクトリを消す。unlink は other_links_remain=true なので inode を残したまま FileDeleted(file_uuid=None) を送り、photo_event_worker が delete_assets_by_ino を実行する。album/a.jpg は存在しているのに Photo Explorer から消え、アルバムから外れ、人物の手動割り当ても失われる。

### PA-27. removexattr("system.acl") に権限チェックが無く、見えるだけのユーザーが他人の ACL (ルート含む) を消去できる

場所: [xattr.rs:202](../../../../apps/backend-rs/src/vfs/xattr.rs#L202)

setxattr("system.acl") は「管理者 / 所有者 / ACL の Admin 権限」を確認してから ACL を書き換えるが、removexattr("system.acl") は req.uid() を一切見ずに inode.acl を Acl::default() に置き換えて保存する。Web API の update_acl (api/files.rs) も同じ 3 条件を要求しており、FUSE の removexattr だけが認可を呼び忘れている。カーネルの xattr_permission は system.* 名前空間を制限せず、DefaultPermissions なしの FUSE では inode_permission も素通しなので、lookup できる (=見える) ユーザーなら誰でもこの経路に到達する。同様に非 ACL の setxattr / removexattr (user.* など、WebDAV の dead property を含む) も書き込み権限を確認していない。

**起きること**: マウントにアクセスできるローカルユーザー bob (AllowOther なので全 uid が到達可能) が、alice から Read だけ共有されたディレクトリに対して `setfattr -x system.acl /mnt/rag/alice/shared` を実行 → alice の共有 ACL (全員分) と inherit フラグが消え、共有先全員がアクセスを失い、以後の新規ファイルも継承しなくなる。`setfattr -x system.acl /mnt/rag` ならルートの "*": [Read, Execute] が消え、自分のファイルを持たないユーザーはルートにすら入れなくなる。祖先ディレクトリのように子孫経由で見えているだけのディレクトリの ACL も同じように消せる。

**補足**: Samba は user.* 属性しか通さないので SMB からは届かない。ホストのローカルアカウントが要る。マウントは DefaultPermissions なし・AllowOther ありなので、カーネル側でも止まらない。

### PA-28. create / mknod が get_inode(...).unwrap().unwrap() を呼ぶため、fs バックエンドでは FUSE/SMB でファイルを作るたびにプロセス全体が panic で落ちる

場所: [file.rs:277](../../../../apps/backend-rs/src/vfs/file.rs#L277) / [local_fs_backend.rs:374](../../../../apps/backend-rs/src/storage/local_fs_backend.rs#L374)

create() と mknod() は、保存と link の直後に `self.metadata.get_inode(ino).unwrap().unwrap()` で inode を読み直す。LocalFSBackend (backend_type "fs") では next_inode() が常に 0 を返し、save_inode / link_child は実ファイルを作らない。そのため get_inode は Ok(None) を返し、2 つ目の unwrap で panic する。fuser の Session::run には catch_unwind が無く、mount2 はメインスレッドで動いているので、panic はそのままプロセスを終了させる (API サーバーのスレッドも道連れ)。設定画面の「バックエンド追加」の既定値は `backend_type: 'fs'` である (UnifiedConfigForm.tsx:204)。gdrive バックエンドでも、ここで get_inode がネットワークエラーを返すと同じ panic になる。

**起きること**: 設定 UI で既定の fs バックエンド (/mnt/data を /data にマウント) を追加して再起動する。SMB かローカルで `touch /mnt/rag/data/a.txt` を実行 → FUSE create → LocalFS の get_inode(0) が None → `called Option::unwrap() on a None value` で main スレッドが panic → バックエンド全体 (Web API、SMB 経由の全セッション、進行中のアップロード) が落ちる。systemd の Restart=always で再起動しても、次に誰かがファイルを作れば再び落ちる。

(同じ問題を [local_fs_backend.rs:374](../../../../apps/backend-rs/src/storage/local_fs_backend.rs#L374) の側からも確認した: fs (LocalFS) バックエンド配下に FUSE/SMB でファイルを作ると unwrap で panic してプロセスごと落ちる)

**補足**: fs (LocalFS) バックエンドを使う構成だけ。fs は設定画面でバックエンドを追加するときの既定の種類。mknod も同じ。

### PA-29. Google Drive OAuth コールバックに反射型 XSS (error パラメータが <script> 内に無エスケープで入る)

場所: [google_oauth.rs:362](../../../../apps/backend-rs/src/bootstrap/google_oauth.rs#L362)

oauth_callback は認証なしの公開ルートで、クエリの error / error_description をそのまま popup_response の error に入れる。popup_response は serde_json::to_string の結果を `<script> const payload = {};` にそのまま埋め込む。serde_json は `<` `>` `/` をエスケープしないので、値に `</script>` を含めると script 要素がそこで閉じ、続く任意の HTML/JS がアプリと同じオリジンで実行される。

**起きること**: 攻撃者が `/api/google-drive/oauth/callback?error=x&error_description=%3C/script%3E%3Cscript%3Efetch('/api/fs/...',{credentials:'include'})...%3C/script%3E` を被害者に踏ませる → Google 由来のエラーページとして HTML が返る → 注入スクリプトがアプリのオリジンで動き、被害者のクッキー付きで /api/fs/* を叩ける (ファイルの読み書き・共有作成、被害者が管理者なら設定変更)。稼働中の dev では Caddy → Vite の '/api/google-drive' プロキシ経由でバックエンドに届く。バックエンドには CSP も無い。

**補足**: dev では Caddy → Vite のプロキシ経由で外から届く。本番の Caddyfile には /api/google-drive の振り分けが無いので本番からは届かない (その代わり本番では gdrive の OAuth 自体が動かない)。

### PA-30. replace_file_contents が既存 blob をその場で切り詰めて書き直す (tmp→rename も fsync も無し)

場所: [object_storage_backend.rs:511](../../../../apps/backend-rs/src/storage/object_storage_backend.rs#L511)

WebDAV PUT での上書き・エディタ保存 (PUT /files/{uuid}/content)・WOPI PutFile (Collabora の保存)・editor_collab・AI 編集は、どれも ObjectStorageBackend::replace_file_contents を通る。この関数は既存の blob パスに対して fs::write (O_TRUNC で開いてから write_all) を直接呼び、一時ファイル + rename もしていないし、fsync もしない。書き込みの途中で失敗すると元の内容はもう切り詰め済みで、壊れた blob が残る。メタデータ (size) は古いまま。trait の既定実装 (backend.rs:34-40、fs / gdrive が使う) も O_TRUNC で開いてその場に書く同じ作り。

**起きること**: ディスク残量が少ない状態で、大きい文書を WebDAV/Office から上書き保存する → fs::write が途中で ENOSPC になる → 元ファイルは切り詰められて途中まで書かれた状態になり、500 が返るだけで元データは失われる。プロセスの kill や停電で書き込みが止まったときも同じ。ミラー構成では、壊れた paths[0] の mtime が健全なミラーより新しくなるので、rebuild_worker の定期スイープ (len が違い mtime 差が 2 秒超) がそれを正として健全なミラーの上にコピーし、両方とも壊れる。書き込み中に並行して読んだ人には、切り詰め途中の内容が見える。

### PA-31. ミラー構成で FUSE の書き込み→ftruncate をすると、書いた内容が古いミラーで上書きされる

場所: [object_storage_backend.rs:591](../../../../apps/backend-rs/src/storage/object_storage_backend.rs#L591)

FUSE/SMB からの書き込みは open() が返す paths[0] の 1 プールにしか入らず、他のミラーへのコピーは release 時の FileModified で行われる。ところが setattr(size) → VirtualFS::truncate → ObjectStorageBackend::truncate は、存在する全ミラーに set_len を順に掛ける。まだ同期されていないミラー B は古い内容のまま切り詰められ、しかも A の後に処理されるので mtime が A より新しくなる。release 後の同期 (force=true) は mtime が最新のミラーを正とするため、B の『古い内容を切り詰めたもの』が A (ユーザーが書いた新しい内容) の上にコピーされる。

**起きること**: 同じ group に 2 プールがあり、ミラー済みの 100 バイトのファイルがある。SMB/FUSE クライアントが Python の `f=open(p,'r+'); f.seek(0); f.write(new60); f.truncate()` (よくある in-place 書き換え) を実行する → A には new60 が書かれ、set_len(60) の時刻は t1。B は旧内容の先頭 60 バイトになり時刻は t2>t1 → close で FileModified → sync_mirrors(force) が B を source に選ぶ。長さが同じで A.mtime < B.mtime なので A を上書き → 書いた内容が無言で消える。タイムスタンプの粒度で t1==t2 になった場合は、内容が食い違ったまま修復されない。起動時のベンチマークでプール順が入れ替わると、次からは古い B が読まれる。

**補足**: 2 プール以上のミラー構成だけ。

### PA-32. gdrive バックエンドの初期化失敗 (Drive に届かない・refresh token 失効) でサービス全体が起動しない

場所: [google_drive_backend.rs:133](../../../../apps/backend-rs/src/storage/google_drive_backend.rs#L133)

GoogleDriveBackend::from_config は、起動時にトークンを更新して root フォルダを files.get で取得し、失敗すると Err を返す。main.rs はその Err を受けると std::process::exit(1) する。補助的なマウント 1 つのネットワーク障害や認可切れで、ファイルサーバー・写真・FUSE を含むシステム全体が起動しなくなる。

**起きること**: gdrive バックエンドを設定済みで、OAuth クライアントが Google 側で『テスト』公開ステータスのまま (refresh token が 7 日で失効する)、あるいは起動時にネットワークや DNS がまだ上がっていない → access_token() の更新が失敗 → from_config が Err → exit(1)。systemd が再起動しても毎回落ち、NAS 全体が使えなくなる。

**補足**: gdrive バックエンドを設定した構成だけ。原因が永続的だと Restart=always と組み合わさって 5 秒ごとの再起動ループになる。

### PA-33. バックエンド再起動や猶予切れの後に再接続すると、共同編集中の文書が二重になる

場所: [editor_collab.rs:266](../../../../apps/backend-rs/src/api/editor_collab.rs#L266)

セッションが消えた後に作り直すとき、CollabSession::new は Doc::new() (client ID はランダム) にディスクの内容を新しく挿入する。一方クライアント (collabSession.ts) はエディタを開いている間 Y.Doc を持ち続ける。再接続すると handleSnapshot がサーバーの全状態を無条件に Y.applyUpdate でマージし、さらに state vector の差分として旧 doc のアイテムを全部サーバーへ送り返す。旧セッションと新セッションのアイテムは client ID が違う別系統なので、CRDT からは『同じ位置への独立した 2 つの挿入』に見える。その結果、本文が丸ごと 2 回つながる。サーバーの doc も二重になって他の参加者にも配られ、保存すると二重の内容がディスクに書かれる。snapshot にはセッションを識別するもの (エポック) が無いので、クライアントは作り直されたことに気付けない。

**起きること**: テキストファイルをエディタで開いたまま backend を再起動する (デプロイ時の service 再起動など) → クライアントが自動で再接続 → サーバーがディスクから新しいセッションを作る → マージで "hello world\n" が "hello world\nhello world\n" になる。そのまま Ctrl+S するとファイルが二重の内容で上書きされる。WebSocket が SESSION_GRACE (120 秒) より長く切れてから再接続した場合も同じ。yjs で再現した (サーバー doc を 2 回作る → クライアントがマージ → 差分を返送 → クライアントもサーバーも本文が 2 倍)。

### PA-34. Shift_JIS などの非 UTF-8 テキストを共同編集で保存すると、非 ASCII 文字がすべて U+FFFD になり元に戻せない

場所: [editor_collab.rs:157](../../../../apps/backend-rs/src/api/editor_collab.rs#L157)

load_text_content がテキストかどうかを判定するのは is_text_content だけで、これは先頭 1KB に NUL が無いかしか見ない。通ったものは String::from_utf8_lossy で変換される。Shift_JIS / EUC-JP / CP1252 のファイルは NUL を含まないので判定を通り、不正なバイト列を U+FFFD に置き換えた文字列が、セッションの内容と saved_text の両方になる。save_document はこのライブ内容を as_bytes() のまま replace_file_contents に渡すので、元のバイト列は失われる。書き込みできるテキストファイルは TextEditor が常に共同編集の経路を使う (useCollaborativeEditor = fileUuid && !readOnly)。さらに FileExplorer の handleSave は dirty を確認せずに saveCollabDocument を呼ぶ。

**起きること**: Shift_JIS の CSV や、日本語コメント入りの古いソースを開く → 1 行直して (あるいは何も変えずに) Ctrl+S → 日本語の部分が EF BF BD の並んだ UTF-8 で上書きされ、復元できない (Python でも元のバイト列に戻らないことを確認した)。

### PA-35. 子タスク経由の索引で指紋を Phase 2 開始時に取るため、書き込み途中の内容が「最新」と刻まれ、rerun で作り直した正しい結果を SKIP が捨てる

場所: [ingestion.rs:89](../../../../apps/backend-rs/src/workers/rag_index_worker/ingestion.rs#L89)

画像・音声・動画は、Phase 1 で子タスク (ollama / yomitoku / whisper) が先にファイルを読みます。ところが complete_task に添える (size, mtime_ns) は、Phase 2 の process_ingestion 冒頭で resolve_virtual_metadata を呼んだ時点の値です。つまり「バイトを読んだ時刻」と「指紋を取った時刻」がずれています。そのずれの間に書き込みが終わると、古い (または途中までの) 内容から作った文字起こし・キャプション・フレームキャプションが、新しい内容の指紋で rag_index_state=ok と刻まれます。RDB 側も post_transcription / post_frame_captions / post_image_caption がその時点の inode 指紋で保存します。書き込みの FileModified で rerun=1 が立つので、complete() は行を pending に戻し、Phase 1 が子タスクを出し直して正しい内容で GPU 段をもう一度回します。しかし Phase 2 の `already_current && !force` が真になって SKIP し、正しい結果を捨てます。

**起きること**: SMB/FUSE で 100MB の MP3 (または MKV/WebM) をコピーする。create 時の FileCreated で待機中のワーカーがすぐ claim し、whisper 子タスクが途中までのファイルを文字起こしする (数十秒〜数分)。その間にコピーが終わり、release の FileModified で rerun=1 が立つ。子タスク完了後の Phase 2 は完成後の size/mtime を読むので、途中までの文字起こしが完成版の指紋付きで Qdrant と media_transcriptions に入り ok と記録される。rerun で whisper がファイル全体を文字起こしし直しても Phase 2 で SKIP され、索引は冒頭の一部だけのまま固定される。RDB の文字起こしも fresh 扱いなので、以後の再索引でも再利用され直らない。

### PA-36. ai_processing_enabled=false の SKIP を完了扱いにするため、無効中に来たファイルが rag_index_state=ok で固定され、再度有効にしても索引されない

場所: [ingestion.rs:129](../../../../apps/backend-rs/src/workers/rag_index_worker/ingestion.rs#L129)

AI 処理が無効のとき、process_ingestion は何も索引しないまま true を返します。メインループはこれを complete_task(indexed=Some(size,mtime)) として ack し、バックエンドは rag_index_state に status=ok と現在の指紋を記録します。reconcile の抽出クエリ (list_rag_stale_inos) は指紋が一致する行を status に関係なく「最新」として飛ばすので、後で AI 処理を有効に戻してもこれらのファイルは二度とキューに入りません。しかも rag_event_worker と rag_reconcile_worker は起動時の ai_processing_enabled をスナップショットで持ちます (main.rs:650)。一方このワーカーは 30 秒ごとに設定を取り直します。そのため、UI で無効にしてもイベント経路は enqueue を続け、ワーカーがそれを全部「ok」で捌いてしまいます。

**起きること**: GPU を空けるために管理画面で AI 処理を一時的にオフにする。その間にアップロード・更新したファイルと、オフにした時点でキューに溜まっていた rag_index はすべて SKIP され、ok と記録される。オンに戻しても reconcile は指紋一致で飛ばし、イベントも来ないため、これらのファイルは内容が書き換わるまで検索に一切出てこない。

### PA-37. Qdrant への upsert を全ポイント 1 リクエストで送り、しかも先に全削除するため、1,000〜1,700 ユニットを超えるファイルは恒常的に失敗し既存ベクトルも失う

場所: [qdrant.rs:241](../../../../apps/backend-rs/src/workers/rag_index_worker/qdrant.rs#L241)

finalize_units は delete_by_uuid で既存ポイントを全部消してから、upsert_points に全ポイントを 1 本の JSON で渡します。1 ポイントの大きさは、1024 次元の f64 ベクトルが約 13KB、payload の source_text / display_text / search_text (各 1800 字まで) と summary で 6〜18KB です。Qdrant の既定のリクエスト上限は 32MB (async-setup.sh の compose は上書きしていない) なので、ASCII で約 1,700、日本語で約 1,000 ユニットを超えると必ず 413/400 で拒否されると見積もられます。ファイルサイズでいうと、およそ 2.5MB の ASCII テキスト、または 700 ページ程度の PDF です。拒否された時点で旧ベクトルは既に消えており、fail → 再試行でも毎回全チャンクを埋め込み直して同じ所で落ちます。5 回で failed になると、reconcile は指紋一致で飛ばすので戻りません。

**起きること**: 3MB のアプリログ (.log) や CSV、大きな PDF を置く。約 2,000 チャンクを埋め込んだ後、upsert が Qdrant に 32MB 超で拒否される。直前の delete_by_uuid で旧ベクトルは消えている。再試行 4 回ぶん同じ埋め込みを繰り返して failed になり、以前は小さくて検索できていたファイルも検索から消える。

### PA-154. サムネイル生成が利用者アップロードのバイトを ImageMagick に内容判定で渡し、コーダ無制限ポリシー + root 実行のため ImageTragick 系のローカルファイル読み出しが成立する

場所: [thumbnail.rs:187](../../../../apps/backend-rs/src/common/thumbnail.rs#L187)

write_heic_primary_png のフォールバックは `convert {source}[0] -auto-orient [-thumbnail WxH>] png:-` を利用者がアップロードしたファイルに対して実行する (run_imagemagick, thumbnail.rs:46/187/193)。source は拡張子ではなく ImageMagick の内容マジックでコーダが選ばれる。async-setup.sh:1566 は imagemagick を apt で入れるだけで policy.xml を硬化しておらず、rag-system-dev コンテナの ImageMagick 7 の実効ポリシー (<policymap>) には coder / module の制限が一切無い (URL/HTTP/HTTPS デリゲートと @ 間接読みだけが none)。さらにバックエンドはコンテナ内で uid 0 (root) で動いている。この 3 つが重なるため、.heic 拡張子だが中身が SVG/MVG などの内容を持つファイルをアップロードすると、heif-thumbnailer が失敗した後の ImageMagick フォールバックがそれを SVG/MVG として解釈し、コーダ経由で root が読めるローカルファイル (例: rag-dev.secrets.env, SSSD 資格情報, 内部トークン, /etc/shadow) を生成サムネイル/プレビューに描き込ませられる。サムネイルはアップロード時に thumbnail_worker が自動生成し、その後リクエスタに配信される。

**起きること**: 認証済み利用者が、拡張子は .heic/.heif だが中身は ImageMagick が SVG/MVG として内容判定するファイルをアップロードする → thumbnail_worker が generate_thumbnail_data → decode_heic_primary_png → write_heic_primary_png を呼ぶ → heif-thumbnailer は非 HEIF なので失敗 → ImageMagick フォールバックが内容判定でファイルを描画 → 埋め込まれたローカルファイル参照が root 権限で読まれ、生成されたサムネイルに描き込まれて配信される (ローカルファイル漏洩)。同じ根 (硬化されていない ImageMagick ポリシー + root + 利用者内容の convert 投入) は files.rs の SVG/RAW サムネイル経路 (run_thumbnail_imagemagick, api/files.rs:341/1747) にも及ぶ。

**補足**: コンテナで、.heic の名前の SVG が内容判定で内蔵の MSVG に渡ること、バックエンドが root で動くことを確かめた。テキストの秘密を読み出すところまでは実証できていない (このコンテナの policy が `@*` と URL デリゲートを塞いでおり、MSL は内容判定で届かない)。硬化されていない面が残っている、という指摘。

### PA-155. 共有リンク一覧が「読めるだけ」のユーザーに他人の共有トークンを返し、書き込み可能な共有を経由して読み取り専用の相手が作成者として書き込み・削除できる

場所: [shares.rs:201](../../../../apps/backend-rs/src/api/shares.rs#L201)

list_shares (GET /api/v1/internal/files/:ino/shares) は対象 inode に Inode::can_read があれば、created_by を見ずにその inode の全共有の token を返す (201 行)。list_all_shares (GET /api/v1/internal/shares) も inode 共有については can_read だけで他人の token を返す (415 行。アルバム共有だけは created_by で絞っている)。公開共有の各エンドポイントは token (パスワードなしなら token だけ) で『共有の作成者 (created_by) の権限』として動くため、token を得た人は自分の権限ではなく作成者の権限を持つ。作成には can_write が要るのに、token の取得は can_read で足りるという非対称があり、(1) allow_write=true の共有なら upload / directories / files DELETE / files/rename が作成者として実行でき、読み取り専用 ACL の相手が書き込み・削除できる。(2) 読み取り専用の共有でも、作成者には見えるが閲覧者には見えない配下 (継承なし ACL のサブフォルダ等) を /content や /download で読める。フロントの ShareSection は選択中のファイルについてこの一覧を常に取得・表示するので、特別な操作なしに読み手の画面に token が出る。

**起きること**: A が自分の /A/team に B へ Read だけを付与し (ACL {B: [Read]})、外部の協力者向けにパスワードなしの書き込み可能共有を作る。B がサイドバーで /A/team を選ぶと GET /api/fs/files/<ino>/shares が 200 で token を返す (または GET /api/fs/shares)。B は DELETE /api/v1/public/shares/<token>/files?path=報告書.docx や POST .../upload (overwrite=true) を送り、A の権限で A のファイルを削除・上書きできる。読み取り専用共有の場合も、B に ACL がない /A/team/人事 を /api/v1/public/shares/<token>/content?path=人事 で一覧・取得できる。

**補足**: フロントの ShareSection は選択中のファイルについてこの一覧を毎回取得して表示するので、普通の操作で相手の画面にトークンが出る。

### PA-156. Collabora が認証なしで公開され、しかも任意の WOPI ホストを信頼するので、外部の誰でも Collabora を踏み台に内部へ HTTP 要求を出させ、Office エンジンを無断で使える (検証で medium → high)

場所: [async-setup.sh:1817](../../../../async-setup.sh#L1817)

compose の collabora は `domain: '.*'` で全 WOPI ホストを許可している。コメントの根拠は「Collabora is only reachable via loopback and every WOPI request is validated by the backend (JWT)」。ところが Caddy のアプリサイトは /browser*・/hosting*・/cool* を認証なしで 127.0.0.1:9980 にそのまま中継している (3125-3145)。JWT で守られるのは、自分のバックエンドが WOPI ホストになる文書だけ。Collabora が WOPISrc に書かれた任意のホストへ CheckFileInfo / GetFile を取りに行くこと自体は止まらない。Collabora は compose の既定ネットワーク上にいて、Qdrant (qdrant:6333、QDRANT_API_KEY は既定で空)・valkey・authentik-postgresql・searxng と、host.docker.internal 経由で LXD コンテナの 0.0.0.0 待受 (Caddy の各ポート、LDAP outpost の 389/636) に届く。加えて、LXD proxy のせいで全リクエストが X-Forwarded-For: 127.0.0.1 になり、`domain` の正規表現が Host ヘッダにも一致する。このため、送信元 IP で縛る /cool/convert-to などの REST 変換 API も外部から通る可能性が高い。

**起きること**: 未ログインの第三者がアプリのポートに `wss://<app>/cool/<URL エンコードした http://任意ホスト/wopi/files/x>/ws?...` で接続すると、Collabora は docker ネットワーク内からそのホストへ GET を送る。自分の WOPI サーバーを指せば、このインスタンスで任意の文書を開いて編集させられ (LibreOffice のパーサを外部入力に晒す、CPU とメモリを消費させる)、内部ホストを指せばブラインド SSRF になる。CheckFileInfo が返す FileUrl に内部 URL を入れると、GetFile の取得先を内部 (例: Qdrant の GET API) に向けられ、応答を文書として描画させて読み出せる可能性もある。

**補足**: dev で、ログインなしの `curl -F data=@t.txt .../cool/convert-to/pdf` が 200 と PDF を返すことを確かめた。WOPISrc を任意のホストに向けた場合の内部への要求 (docker ネットワーク内の Qdrant は API キーなし) は、設定 (domain: '.*') から推定したもので実行はしていない。

### PA-157. サーバーの 409 (同名ファイルあり) を中身を確かめずに「同期済み」と記録するため、別の写真が一度もアップロードされないまま、自動削除で端末から消える

場所: [sync_engine.dart:308](../../../../apps/mobile-app/lib/services/sync_engine.dart#L308)

_syncOne は ApiException.isConflict (HTTP 409) を受けると、アップロードせずに store.markSynced(asset.id, '(既存)') で同期済みにする。サーバーの 409 は api/upload.rs の delete_existing_if_needed が「同じ親に同じ名前がある」ことだけで返すもので、サイズもハッシュも比べていない。同期先の相対パスは『撮影年/月/端末上のファイル名』なので、同じ月に同じ名前の別の写真があれば、後から来た写真は中身が違っても同期済み扱いになる。CleanupService は store.contains(asset.id) だけを「アップロード済み」の根拠に削除候補を作る (cleanup_service.dart 63 行) ので、この写真はサーバーに一度も送られないまま、自動削除 (age / space) の対象になる。CleanupService のコメントと有効化ダイアログは『未同期・同期失敗の写真は決して削除しない』と約束しているが、409 の経路がその前提を破っている。同期結果の表示でも『スキップ』に数えられるだけで、既に同期済みのものと区別できない。

**起きること**: (1) 家族 2 台の iPhone が同じ同期先フォルダを使う。端末ごとに独立した IMG_xxxx の連番が同じ月に重なると (例: A の IMG_4210.HEIC と B の IMG_4210.HEIC が両方 2026/09)、後から同期した端末の写真は 409 で同期済みと記録され、アップロードされない。(2) Android でブラウザや SNS から保存した画像は 'image.jpg' 'download.jpg' 'unnamed.jpg' のような元の名前のまま MediaStore に入るため、同じ月の 2 枚目以降が同じ理由で送られない。どちらも自動削除を有効にしていれば、保持期間の経過後や空き容量不足時に、OS の確認ダイアログ (件数しか出ない) を経て端末から削除され、サーバーにも端末にも残らない。同期履歴のリセット・sync_state.json の破損 (flush は非アトミックな writeAsString) の後は全件がこの名前だけの判定を通るため、被害がまとめて出る。

### PA-158. ギャラリー WebView のダウンロードを Dio で取り直すとき、任意のホストへ rag_session Cookie を付けて送る (セッション漏えい)

場所: [server_web_screen.dart:77](../../../../apps/mobile-app/lib/screens/server_web_screen.dart#L77)

ServerWebScreen は useOnDownloadStart: true で WebView のダウンロード要求を横取りし、request.url をそのまま api.downloadToDirectory(url: ...) に渡す。ApiClient の Dio にはすべてのリクエストへ無条件に `Cookie: rag_session=...` を付けるインターセプタがあり (api_client.dart 43-51 行)、downloadUri は絶対 URL をそのまま叩くので、ダウンロード先がサーバー以外のホストでもセッション Cookie が送られる。URL のホストをサーバー URL と比べる処理はどこにも無い。WebView には shouldOverrideUrlLoading などの遷移制限も無く、Web UI 内の外部リンク (AI チャットの引用リンク、Markdown プレビュー、共有文書内のリンク等) をタップすると同じ WebView で外部ページへ遷移する。遷移先が PDF (Android WebView は表示できずダウンロード扱い) や Content-Disposition: attachment の応答なら onDownloadStartRequest が発火する。サーバーが発行する rag_session は HttpOnly / Secure で JS からもサーバー外へも出ない前提だが、この経路では平文のまま第三者に渡る。セッションは既定 7 日有効。

**起きること**: 攻撃者が共有フォルダの Markdown / HTML、ファイル名、あるいは AI チャットが拾う Web ページに https://attacker.example/report.pdf のようなリンクを置く。被害者がアプリのギャラリータブ (Web UI) でそれをタップすると、Android WebView は PDF を表示できないためダウンロード要求になり、アプリが Dio で attacker.example へ `Cookie: rag_session=<暗号化セッション>` 付きの GET を送る。攻撃者はその値をそのまま自分のブラウザに設定し、サーバーが到達可能であれば被害者として全ファイルを読み書きできる。攻撃者でなくても、ダウンロードリンクを踏んだだけで外部サイトのアクセスログにセッションが残る。

### PA-38. HTML プレビューのアセット埋め込みが、閲覧者の権限で .. を含む相対パスのファイルを取得し、スクリプトの動く sandbox に埋め込む

場所: [TextEditor.tsx:239](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/TextEditor.tsx#L239)

TextEditor の HTML 面(.html/.htm/.mhtml)は、ファイル本文中の img/script/link/object/source/video/audio と <style>・style="" の url() 参照を inlineHtmlAssets が集め、fetchInlineAsset が閲覧者自身のセッション(apiFetchOptional(url,{credentials:'include'}))でその参照先を取得し、data: URL として srcDoc に埋め込む。参照の正規化 normalizeAssetReference は先頭の '..' を残す(siblings.ts のコメント『a leading .. is kept』)ので、参照は基準ファイルのフォルダから上位・別フォルダへ辿れる。認証時の解決先 buildRelativeAssetUrl→api.fileRelative→/api/fs/files/:uuid/relative?path=.. のバックエンド resolve_relative_inode(files.rs:801)も '..' を許し、段ごとに『閲覧者から見えるか(check_visible(uid=閲覧者))』だけを確認する。つまり HTML ファイルの作者は、閲覧者が VFS 内で読めるファイルなら何でも参照として書ける。埋め込み先の iframe は sandbox="allow-scripts allow-popups"(TextEditor.tsx:694)で、opaque origin でもスクリプトは動き、DOM 上の data: URL(=閲覧者のファイルの中身の base64)を読んで fetch(no-cors)/new Image()/window.open で外部へ送れる。アプリ全体に CSP は無い(async-setup.sh の Caddy header ブロックは nosniff/Referrer-Policy/X-Frame-Options/Permissions-Policy のみ)ので送信は止まらない。sandbox が守るのは Cookie と同一オリジン API だけで、親が代理で取得した中身はそのまま作者スクリプトに渡っている。埋め込み方式そのものは意図した設計(viewer-relative-asset-resolution-2026-09-21)だが、作者≠閲覧者(共有・アップロード)のとき『閲覧者の他フォルダのファイルを参照して持ち出せる』点は記録されていない。共有(SharedView)経由では ensure_under_share_root で共有ルートに封じ込められるため範囲は共有内に限られるが、認証済みユーザーがファイルエクスプローラで開く経路では VFS 全体の可視ファイルに及ぶ。

**起きること**: 攻撃者が被害者も閲覧できる共有フォルダに report.html を置く。中で ../ を重ねた相対参照(例: link rel=stylesheet や img/script src)で被害者の別フォルダにある機密ファイルを指し、同じ HTML 内の <script> で document 内の img/link/script 要素の src/href(=埋め込まれた data: URL)を集めて攻撃者サーバへ POST する。被害者がこの .html をエクスプローラでプレビュー(プレート/分割)すると、親が被害者の権限で機密ファイルを取得し data: 化して埋め込み、iframe 内のスクリプトがそれを送信する。1回で最大200件・20MB(inlineHtmlAssets の既定上限)。共同編集中なら攻撃者が被害者が開いている文書に参照を書き足すと 400ms 後に再取得される。

### PA-39. Graphviz のプレビューが viz-js の SVG をサニタイズせずにアプリの DOM に挿入し、javascript: のリンクがアプリのオリジンで動く

場所: [GraphvizPreview.tsx:34](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/GraphvizPreview.tsx#L34)

GraphvizPreview は viz.renderSVGElement(value) の結果(DOMParser で image/svg+xml として解析した SVG 要素)を container.appendChild でアプリ本体のドキュメントにそのまま挿入する。svgSanitize は通していない。Graphviz はノードの URL 属性を <a xlink:href="..."> に変換し、javascript: スキームをそのまま属性値として出力する(実際に viz-js 3.28.0 で renderString した SVG に xlink:href="javascript:..." が残ることを確認)。これがアプリ本体の DOM に入るため、閲覧者がそのノード(通常のクリック可能なリンクに見える)をクリックすると javascript: がアプリのオリジンで実行され、認証済み閲覧者なら Cookie/セッションを持つ文脈でのアカウント乗っ取りに至る。GraphvizPreview は TextEditor が .dot/.gv に対して呼び、TextEditor は shareToken 付きで SharedView からも使われる(FullPreviewOverlay 経由)ので共有リンクからも到達する。id 等への属性インジェクションは Graphviz が引用符を &quot; にエスケープするため塞がっているが、URL→xlink:href の javascript: は素通りする。

**起きること**: 攻撃者が .dot/.gv ファイルに、ラベルが無害そうなノードへ URL="javascript:..."(セッション Cookie や CSRF トークンを外部送信、または内部 API を叩く)を設定して共有フォルダに置く/共有リンクを送る。被害者がプレビューを開き、そのノード(リンクとして描画される)をクリックすると、コードがアプリのオリジンで動く。

### PA-40. 「保存して閉じる」は保存に失敗してもプレビューを閉じ、未保存の編集を捨てる

場所: [FullPreviewOverlay.tsx:721](../../../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx#L721)

handleSaveAndClose は saveCurrentContent() の戻り値 (成否) を見ずに、必ず setIsCloseModalOpen(false) と onClose() を呼ぶ。saveCurrentContent は onSave が false を返したとき、またはカスタム保存 (Scratch の registerSaveHandler) が false を返したときに false を返す設計なのに、その結果が捨てられている。さらに CloseConfirmModal の「保存して閉じる」ボタンには保存中の disabled が無い。保存中に 2 回押すと保存が 2 回走り、onClose も 2 回呼ばれる。

**起きること**: エクスプローラでテキストを編集し、× か Esc で閉じようとする → 確認ダイアログで「保存して閉じる」を押す → PUT files/{uuid} が失敗する (ネットワーク断・403 読み取り専用・5xx・容量不足)。FileExplorer.handleSave は alert('explorer.saveFailed') を出して false を返すが、直後にオーバーレイが閉じ、編集内容は画面から消える。テキストは共同編集セッションがサーバー側で 120 秒だけ残るので、その間に開き直せば戻せるが、過ぎれば失われる。Scratch (customSaveRef) はその猶予も無く、即座に失われる。

**補足**: ネットワーク断では Y の更新もサーバーに届いていないので、120 秒の共同編集セッションからも戻せない。Scratch は alert も出さずに消える。

### PA-41. 移動先モーダルに出るのは全 inode のうち先頭 100 件の中のディレクトリだけ

場所: [MoveToModal.tsx:24](../../../../apps/frontend-web/src/components/FileExplorer/Modals/MoveToModal.tsx#L24)

MoveToModal は GET /files (files::list_files) の結果からディレクトリを取り出して木を作る。ところが list_files は `state.metadata.list_inodes(100, 0)` を呼び、これは `SELECT ino FROM inodes ORDER BY ino LIMIT 100` なので、種類を問わず ino の小さい順に 100 件しか返さない。そのうえでフロントがディレクトリに絞るため、ファイルが 100 個を超えた時点で、後から作ったフォルダは移動先の候補に一切出てこない。ページングも、別の一覧 API も無い。

**起きること**: 写真などで inode が数百以上ある通常の運用環境で、サイドバーかモバイルツールバーの「移動」を押す → 最近作ったフォルダ (ino が 100 より大きいもの) が木に無いので選べない。親フォルダが 100 件の外にあれば、子のフォルダも木に繋がらず消える。モバイルでは、このモーダルが主な移動手段になる。


## medium (86 件)

### PA-42. 移動・リネームが元の親ディレクトリの書き込み権限と sticky bit を確認しない

場所: [files.rs:3060](../../../../apps/backend-rs/src/api/files.rs#L3060)

batch_move_files が確認するのは「移動先の親に書き込めるか」と「対象自体に書き込めるか」だけで、移動元の親ディレクトリに書き込めるかは見ていない。rename_file も対象自体の check_writable だけで、親ディレクトリは見ていない。

### PA-43. batch-copy がファイル本体の複製を async ハンドラ上で同期実行し、tokio ワーカーを長時間ふさぐ

場所: [files.rs:3147](../../../../apps/backend-rs/src/api/files.rs#L3147)

batch_copy_files は async fn だが、copy_inode_recursive を spawn_blocking に出さず直接呼んでいる。その先の ObjectStorageBackend::import_file は、std::fs::copy で本体を複製し、ミラーがあればもう一度 fs::copy する。

### PA-44. 上書きアップロードは新しい内容を取り込む前に既存エントリをハード削除する (非原子的)

場所: [upload.rs:557](../../../../apps/backend-rs/src/api/upload.rs#L557)

upload_finish は delete_existing_if_needed (delete_recursive で物理 blob まで削除) を combine_chunks と import_file より先に呼ぶ。結合か取り込みが失敗すると元のファイルはもう存在せず、一時ディレクトリも cleanup_temp_dir で消えるので、新旧どちらも残らない。

### PA-45. WebDAV PUT での既存ファイル上書きがその場で切り詰めて書く (非原子的)

場所: [webdav.rs:1338](../../../../apps/backend-rs/src/api/webdav.rs#L1338)

既存ファイルへの PUT は replace_file_contents を呼ぶ。ObjectStorageBackend 版は既存 blob のパス (ミラー全部) に fs::write をそのまま行い、中身を切り詰めてから書く。

### PA-46. WebDAV はリクエスト本文を全部メモリに載せ、1 GiB を超える PUT は受け付けられない

場所: [webdav.rs:577](../../../../apps/backend-rs/src/api/webdav.rs#L577)

webdav::handle は全メソッドで `body: Bytes` を抽出するので、PUT の本文は最大 1 GiB (DefaultBodyLimit) までまとめてヒープに載る。新規作成ではそれを一時ファイルに書き、さらに import_file が複製するので、ディスクにもメモリにも倍以上の負荷がかかる。

### PA-47. PROPFIND の Depth: infinity (ヘッダ省略時の既定) で木全体を同期的に辿り、応答全体を 1 つの文字列に組み立てる

場所: [webdav.rs:774](../../../../apps/backend-rs/src/api/webdav.rs#L774)

Depth ヘッダがないと Infinity 扱いになり、明示の infinity も拒否しない。collect_propfind_entries は見えるツリー全体を async ハンドラ上で同期的に再帰し、子ごとに check_visible (ディレクトリならゴースト判定の SQL) を呼ぶ。

### PA-48. WebDAV が作る名前は validate_component_name を通っていない (規約違反) (検証で low → medium)

場所: [webdav.rs:648](../../../../apps/backend-rs/src/api/webdav.rs#L648)

common/names.rs は「uploads, mkdir, rename, writable public shares, AI tools, WebDAV は必ず validate_component_name を通す」と明記している。しかし WebDAV の PUT / MKCOL / MOVE / COPY は normalize_dav_path の「.」「..」「/」「NUL」チェックしか通さない。

**補足**: Linux の FUSE は 1,024 バイトを超える名前で readdir が EIO になるので、そのフォルダ全体を FUSE / SMB で一覧できなくなる (実機では未確認)。

### PA-49. ログイン後の return_to がタブ文字でオープンリダイレクトになり、非 ASCII ならコールバックが panic する

場所: [auth.rs:229](../../../../apps/backend-rs/src/api/auth.rs#L229)

sanitize_return_to は `//`、`/\`、CR/LF を弾くが、タブ (U+0009) を弾かない。WHATWG URL パーサは URL 中の ASCII タブと改行を取り除くので、`/<TAB>/evil.example` はブラウザ上で `//evil.example` (スキーム相対) になり、外部サイトへ遷移する。

### PA-50. SSE のバイト列をチャンクごとに from_utf8_lossy するため、マルチバイト文字が境界で化ける

場所: [openai_compat.rs:557](../../../../apps/backend-rs/src/common/openai_compat.rs#L557)

`StreamAccumulator::push` は `bytes_stream()` のチャンクを 1 つずつ `String::from_utf8_lossy` で文字列にしてからバッファに足している。HTTP/2 の DATA フレーム・TCP セグメント・複数イベントの合体などで、チャンク境界が UTF-8 の文字の途中に来ることがある。

### PA-51. パスワード保護ページの解錠 Cookie が slug だけに束縛され、パスワードを変えても失効しない

場所: [util.rs:158](../../../../apps/backend-rs/src/common/util.rs#L158)

`sign_access_token(token)` は `HMAC(secret, token)` だけを返す。公開ページ (pages.rs) ではここに利用者が決める固定の slug を渡しており、`ensure_page_authorized` も `verify_access_token(slug, value)` しか確かめていない。

### PA-52. run_code の入力ファイルをサイズ上限チェック前に全量メモリ読みしバックエンドを OOM させられる

場所: [run_code.rs:46](../../../../apps/backend-rs/src/ai_chat/run_code.rs#L46)

collect_inputs は input_files の各対象について `fs::read(&path).await` で **ファイル全体を先にメモリへ読み込んでから** (46行)、その後 total に加算して max_input_bytes (既定 32MB) と比較する (49-55行)。1ファイルあたりの事前サイズ確認が無いため、単一の巨大ファイル (例: 数十 GB の動画) を1つ指定するだけで、上限判定に到達する前に Vec<u8> への巨大アロケーションが走る。

### PA-53. yt-dlp のダウンロード実体 (と write_file の一時ファイル) を /tmp から消さない

場所: [operations.rs:519](../../../../apps/backend-rs/src/ai_chat/operations.rs#L519)

execute_yt_dlp_operation は temp_dir()/rag_ytdlp/<uuid>/ にダウンロードし、import_file でストレージへ取り込む。しかし import_file はコピー (fs::copy) で元を残す実装で、output_root を削除する処理が成功時にも失敗時にも無い。

### PA-54. open_original_file が画像を上限なしで全部メモリに読む

場所: [fs_helpers.rs:1073](../../../../apps/backend-rs/src/ai_chat/fs_helpers.rs#L1073)

read 系ツールには、巨大ファイルでメモリを使い切らないよう read_tool_max_file_bytes (16MB) の上限があり、コメントでもその意図を説明している。ところが analyze_original_file の画像分岐 (tif/tiff/heic/png…) は fs::read(&path) で全体を読む。

### PA-55. 写真検索の resolved_people が可視性を見ずに他人の人物名・別名を返す

場所: [search_unified.rs:262](../../../../apps/backend-rs/src/api/photos/search_unified.rs#L262)

POST /photos/search (run_page) と POST /photos/assets (search_assets) は resolve_people_from_query の結果をそのまま resolved_people として返す。この関数は全人物を名前で照合し、当たらなければ photo_store.resolve_people の部分一致 LIKE '%q%' (最大 20 件) にフォールバックする。

### PA-56. assign_cluster_to_person が割当先人物の可視性を確認せず、任意の人物情報を返す

場所: [faces.rs:91](../../../../apps/backend-rs/src/api/photos/faces.rs#L91)

POST /photos/face-clusters/:id/person は path のクラスタに clusters_visible をかけるが、payload.person_id がこのユーザーに見えるかは確認しない。自分に見えるクラスタが 1 つあれば、任意の person_id にそれを付け替えられる。

### PA-57. patch_similarity_group が更新してから可視性を確認するので、見えない類似グループの状態を誰でも変えられる

場所: [faces.rs:327](../../../../apps/backend-rs/src/api/photos/faces.rs#L327)

PATCH /photos/similarity/groups/:id は update_similarity_group_status で DB を書き換え、SimilarityChanged を配信した後に、はじめて items を可視性で絞って空なら 404 を返す。書き込みの前に認可を確認していない。

### PA-58. クラスタ/人物の可視性判定が先頭 24 件しか見ず、自分の写真がある人物・クラスタが見えなくなる

場所: [visibility.rs:85](../../../../apps/backend-rs/src/api/photos/visibility.rs#L85)

cluster_has_visible_assets と person_has_visible_assets は list_assets を limit 24 で呼び、その 24 件 (撮影日時の新しい順) のどれかが ACL で見えるかだけを判定する。list_assets の SQL は ACL を持たない (index_uid の索引ルールだけ)。

### PA-59. 顔クラスタ一覧が LIMIT の後で ACL を絞り、次ページの手段も無い

場所: [faces.rs:18](../../../../apps/backend-rs/src/api/photos/faces.rs#L18)

list_face_clusters は SQL で face_count 降順に LIMIT/OFFSET を切ってから、Rust 側で cluster_has_visible_assets を使って絞る。レスポンスは配列だけで、has_more も next_offset も無い。

### PA-60. 人物グループの更新・メンバー移動が対象グループの可視性を確認しない (検証で low → medium)

場所: [people.rs:180](../../../../apps/backend-rs/src/api/photos/people.rs#L180)

delete_person_group は「グループ内の人物が見えなければ、そのグループは存在しない扱い」という規則で group_members_visible を確認している。一方 patch_person_group は payload.members がある場合に新メンバーだけを確認し、members が無ければ何も確認しない。

### PA-61. 手動の顔修正を検出器の出力順 (配列の添字) で付け直すため、回転などの再索引後に別の顔へ付いてしまう

場所: [assets.rs:366](../../../../apps/backend-rs/src/stores/photo_store/assets.rs#L366)

apply_index_result は、再索引の前後で手動修正を引き継ぐとき detector_face_id だけで照合する。ai-worker が付ける detector_face_id は `insightface:{frame_ms}:{index}` で、index は face_app.get() が返した配列の添字 (スコア順) にすぎない。

### PA-62. Phase 2 待ちの親に再投入が来ると AlreadyPending に畳まれ、古い子結果が新しい payload で適用されて再解析が失われる

場所: [photo_index_worker.rs:1280](../../../../apps/backend-rs/src/workers/photo_index_worker.rs#L1280)

最後の子が完了すると、親は waiting から pending に戻る (Phase 2 待ち)。この間に同じファイルの再投入 (FileModified / 回転 / 改名 / 再索引) が来ると、enqueue_with_outcome は pending 行を AlreadyPending として payload だけ差し替え、rerun は立てない。

### PA-63. 顔クロップは face.id キーで「あればスキップ」かつ誰も消さないため、再索引後に古い切り抜きが残る / 漏れる

場所: [photo_index_worker.rs:712](../../../../apps/backend-rs/src/workers/photo_index_worker.rs#L712)

apply_index_result は再索引のたびに資産の顔行を全部 DELETE して入れ直す。photo_asset_faces.id は AUTOINCREMENT の無い INTEGER PRIMARY KEY なので、消した行が表の最大 id だった場合 (直前に索引された資産)、新しい顔に同じ id が再利用される。

### PA-64. 大量取り込みでイベントバスが溢れると FileCreated が捨てられ、写真資産は次回起動まで作られない

場所: [photo_event_worker.rs:72](../../../../apps/backend-rs/src/workers/photo_event_worker.rs#L72)

処理側は select! の期限ブランチの中で、期限切れの ino を 1 件ずつ直列に処理する (ensure_media_metadata が exiftool / ffprobe を 1 ファイルごとに起動する)。取り込み中は media_metadata_event_worker の全体デバウンスが延び続けて先に処理しないので、exiftool の実行は事実上このワーカーが担う。

### PA-65. ACL・所有者を変えても写真ベクトルの可視性 payload が更新されず、共有された相手の意味検索に出ない

場所: [photo_search_index_worker.rs:359](../../../../apps/backend-rs/src/workers/photo_search_index_worker.rs#L359)

publish_vector は公開した時点の inode から owner_uid / acl_principals を計算して Qdrant の payload に書く。clip_candidates は非管理者に対し、この payload で acl_prefilter をかけてから検索する。

### PA-66. rename が既存の宛先を先に消してから rename_entry を呼ぶため、別バックエンドへの上書き移動で宛先が消え、元は移動されない (EXDEV ではなく EIO) (検証で high → medium)

場所: [file.rs:997](../../../../apps/backend-rs/src/vfs/file.rs#L997)

VirtualFS::rename は、宛先名が既にあると unlink_child + remove_inode_data (実体の blob を物理削除) + remove_inode で宛先を消し、その後で rename_entry を呼ぶ。RoutingMetadataStore::rename_entry は、移動元と移動先のバックエンドが違うと必ず Err ("Moving between storage backends is not supported") を返す。

**補足**: 複数バックエンド構成だけ。失われるのは上書きしようとしていた宛先で、元のファイルは残る。

### PA-67. FUSE だけが親ディレクトリの Execute を要求するため、Read+Write を共有されたユーザーは SMB/FUSE で削除・改名・mkdir ができない (create はできる)

場所: [file.rs:760](../../../../apps/backend-rs/src/vfs/file.rs#L760)

unlink / rename / mkdir / rmdir は、親ディレクトリに Write と Execute の両方を要求する。一方 create / mknod / symlink / link は Write しか見ない。

### PA-68. 所有者が FUSE の chown で任意の uid にファイルを譲渡できる (Web API は所有者変更を管理者に限定している)

場所: [attr.rs:243](../../../../apps/backend-rs/src/vfs/attr.rs#L243)

setattr の uid/gid 変更は「root・所有者・管理者」なら通る。そのため所有者は chown で任意の uid / gid に所有権を移せる。

### PA-69. 開いているファイルを unlink / rename で上書きすると、その後の write と fstat が ENOENT になる (POSIX の「unlink 済みでも開いていれば使える」が壊れる)

場所: [file.rs:808](../../../../apps/backend-rs/src/vfs/file.rs#L808)

unlink と rename の宛先置き換えは、最後の名前が消えた時点で、開いているハンドルの有無を見ずに remove_inode_data (物理 blob の削除) と remove_inode を実行する。backend の fd は Linux 上では生きているので、データはその fd に書かれる。

### PA-70. close(2) のたびに flush が fsync (sync_all) を実行し、小さなファイルの大量コピーや読み取りが遅くなる

場所: [file.rs:634](../../../../apps/backend-rs/src/vfs/file.rs#L634)

FUSE の flush は fd を close するたびに (読み取り専用ハンドルでも、dup した fd でも) 送られる。本来は fsync の要求ではないが、実装は毎回 opened.file.sync_all() (= fsync) を呼ぶ。

### PA-71. AI 処理の ON/OFF が起動時の値で RAG イベントワーカーと reconcile に固定され、設定画面で ON にしても再起動するまでインデックスされない

場所: [main.rs:650](../../../../apps/backend-rs/src/main.rs#L650)

main.rs は `config.ai_processing_enabled.unwrap_or(false)` を 1 回だけ評価し、その bool を start_rag_event_worker、start_rag_reconcile_worker、ServerDeps に値で渡す。reconcile ワーカーは false なら起動直後に return して二度と動かない。

### PA-72. 複数バックエンド構成で list_* 系が ino を変換せず、サムネ補完と RAG 再照合が無言で止まる

場所: [routing_metadata_store.rs:796](../../../../apps/backend-rs/src/storage/routing_metadata_store.rs#L796)

RoutingMetadataStore は、バックエンドが 2 つ以上になると backend 0 の inode を (idx+1)*BACKEND_RANGE + local という大域 ino で公開する。ところが list_file_inos_after / list_rag_stale_inos は backends[0] の返すローカル ino をそのまま返し、list_descendant_files は大域 ino をローカルに変換せずに渡す。

### PA-73. gdrive: FUSE の open がローカルキャッシュを鮮度確認なしで使い続け、Drive 側の更新を読めず上書きで消す

場所: [google_drive_backend.rs:563](../../../../apps/backend-rs/src/storage/google_drive_backend.rs#L563)

open() は、キャッシュファイルが存在すれば Drive の modifiedTime やサイズと照合せずにそのまま使う。キャッシュ置き場は temp_dir 配下の固定ディレクトリで、プロセスをまたいで残る。

### PA-74. gdrive: API の読み出しが毎回全量を再ダウンロードしてキャッシュを rename で差し替え、書き込み中の FUSE ハンドルの内容を捨てる

場所: [google_drive_backend.rs:526](../../../../apps/backend-rs/src/storage/google_drive_backend.rs#L526)

get_local_path は呼ばれるたびに download_to_cache を実行し、ダウンロードした一時ファイルを rename でキャッシュパスに上書きする。GoogleDriveFile は fd とは別にパスを持ち、アップロードは fd ではなく self.path を開き直して送る。

### PA-75. gdrive: 未キャッシュのファイルを truncate(2) すると 0 埋めの内容が Drive にアップロードされる

場所: [google_drive_backend.rs:692](../../../../apps/backend-rs/src/storage/google_drive_backend.rs#L692)

GoogleDriveBackend::truncate は、キャッシュが無ければ空ファイルを create してから set_len(size) し、それをそのまま Drive にアップロードする。元の内容をダウンロードしないので、size > 0 の truncate では Drive 上の内容が NUL バイト列に置き換わる。

### PA-76. gdrive: get_inode_by_uuid が root フォルダ外の任意の Drive ファイル ID を全員に読み書き・削除可能な inode として返す

場所: [google_drive_backend.rs:334](../../../../apps/backend-rs/src/storage/google_drive_backend.rs#L334)

RoutingMetadataStore::get_inode_by_uuid は SQLite で見つからない uuid を全バックエンドに順に問い合わせる。gdrive の実装は受け取った文字列で files.get を呼び、成功すればそのまま登録して、ACL `*`: Read/Write/Delete/Execute の inode を返す。

### PA-77. import_file が blob を fsync しないままメタデータをコミットする (呼び出し側の temp の fsync が無駄になる)

場所: [object_storage_backend.rs:443](../../../../apps/backend-rs/src/storage/object_storage_backend.rs#L443)

アップロードハンドラは受信した temp ファイルに sync_all してから import_file を呼ぶ。しかし import_file は fs::copy でプール上に新しい blob を作ったあと、fsync もディレクトリの fsync もせずに save_inode / link_child で SQLite にコミットし、ハンドラは直後に temp を消す。

### PA-78. import_file で同名の並行インポートが競合すると inode 行と blob が孤児として残る

場所: [object_storage_backend.rs:481](../../../../apps/backend-rs/src/storage/object_storage_backend.rs#L481)

import_file は lookup で重複を確認してから、ファイル全体のコピーと save_inode を経て最後に link_child する。この間に同名のインポートが先に link すると、link_child は 'already exists' で失敗する。

### PA-79. 外部からの書き込みを取り込むとき、共同編集の未保存の変更が巻き戻る (マージされていない)

場所: [editor_collab.rs:448](../../../../apps/backend-rs/src/api/editor_collab.rs#L448)

sync_disk_content は共通祖先にあたる saved_text を持っているのに使わない。current から disk への 1 区間のスプライスで、ライブの doc をディスクの内容に置き換えているだけである。

### PA-80. WOPI に更新競合の検出が無く、Collabora の保存が他の経路からの変更を黙って上書きする

場所: [wopi.rs:392](../../../../apps/backend-rs/src/api/wopi.rs#L392)

CheckFileInfo は LastModifiedTime を返さない。PutFile は X-COOL-WOPI-Timestamp (旧名 X-LOOL-WOPI-Timestamp) を見ずに、無条件で replace_file_contents を呼ぶ。

### PA-81. フォルダ共有の中にある Office 文書を Collabora で開けない

場所: [wopi.rs:254](../../../../apps/backend-rs/src/api/wopi.rs#L254)

共有に対する WOPI の識別子は share_<token> だけで、共有の中のどのファイルかを表せない。resolve_target は verify_and_get_inode_uuid(state, share_token, None, None) を query_path=None で呼ぶので、常に共有のルートに解決される。

### PA-82. 共同編集セッションはファイル全体をサイズ上限なしでメモリに載せ、スナップショットのたびに数倍に膨らむ

場所: [editor_collab.rs:149](../../../../apps/backend-rs/src/api/editor_collab.rs#L149)

load_text_content は tokio::fs::read でファイル全体を読み、Vec・String・yrs の doc・saved_text に複製する。build_snapshot は接続ごとに全状態をエンコードし、base64 にし、snapshot_json で serde_json::Value に clone し、さらに to_string する。

### PA-83. run_code を 1 ターンで 2 回以上呼ぶと、2 回目以降の成果物 (図など) が UNIQUE 制約違反で黙って捨てられる

場所: [ai_chat_store.rs:778](../../../../apps/backend-rs/src/stores/ai_chat_store.rs#L778)

ai_chat_attachments には UNIQUE (message_id, position) が付いている (0001_init.sql:693)。一方 run_code の成果物は、1 ターンで共有するアシスタント行 (TurnRecord.assistant_message_id) にぶら下げて保存しており、position は呼び出しごとに run.outputs の enumerate で 0 から振り直している (run_code.rs:195-203)。

### PA-84. queue_status が writer 接続でキュー全表を走査し、ダッシュボードの SSE が 2 秒ごとに共有 writer (FUSE 書き込み) を止める

場所: [task_queue_store.rs:744](../../../../apps/backend-rs/src/stores/task_queue_store.rs#L744)

queue_status() は冒頭で self.writer() を取り、そのまま GROUP BY queue の全表集計・pending 全行への ROW_NUMBER ウィンドウ・running/failed の抽出を行っている。writer が要るのは末尾の `DELETE FROM queue_slots WHERE expires_at < ?` だけで、読み取りは reader プールで足りる。

### PA-85. リース切れの回収経路が子タスクを直接 failed にするため、親が waiting のまま永久に残り、そのファイルは二度とインデックスされない

場所: [task_queue_store.rs:221](../../../../apps/backend-rs/src/stores/task_queue_store.rs#L221)

fail() には「リトライを使い切った子タスクを failed にすると親が永久に待つので、エラーを結果として complete_child する」という保護がある (481-495)。ところが claim_up_to の、リース切れを回収する分岐 (空キューのときだけ走る) は、attempts >= 5 の running 行を parent_id の有無に関係なく `status='failed'` にする。

### PA-86. save_inode が読み取りと別トランザクションで全列を上書きするため、並行する更新が消える (ACL 取り消しの巻き戻し・サイズの逆戻り)

場所: [metadata_store_sqlite.rs:458](../../../../apps/backend-rs/src/stores/metadata_store_sqlite.rs#L458)

MetadataStore の inode 更新手段は save_inode(完全な Inode) だけで、mode/uid/size/mtime/ACL/xattr をすべて渡された値で上書きする (ACL と xattr は現行行との差分で書くが、目標値は呼び出し側が持っている古いコピー)。呼び出し側は reader プールで get_inode → 書き換え → save_inode という読み取り→書き込みをしており、その間に他の書き手がコミットした変更は黙って上書きされる。

### PA-87. MediaMetadataStore::search は OFFSET 付きの全件ソートを繰り返す O(N²) ループで、認証済みユーザー 1 人が tokio ワーカーを数分止められる

場所: [media_metadata.rs:642](../../../../apps/backend-rs/src/stores/media_metadata.rs#L642)

search() は q (ファイル名・パス等の部分一致) と dir_prefixes を SQL ではなく Rust 側で判定する。そのため、目標件数が集まるまで search_candidates を LIMIT batch OFFSET raw_offset で繰り返し呼ぶ。

### PA-88. 写真検索のテキスト retriever: 並べ替えのキーと足切りに使うスコアが違うため、閾値未満の 1 件でそれ以降が全部捨てられる

場所: [rag_search.rs:183](../../../../apps/backend-rs/src/ai_chat/rag_search.rs#L183)

rag_search_photo_scored_uuids は doc コメントで「best first」と言いつつ、(uuid, best_score) を group_sources_by_file の並び順のまま返している。この並びは group_rank_key、つまり best_relevance (dense×unit_weight + lexical×0.35 + match_reason 加点 + variant 加点) で決まる。

### PA-89. 写真検索 1 回ごとに RAG コレクションへ limit=5000・ペイロード付きの問い合わせが飛ぶ

場所: [rag_search.rs:1293](../../../../apps/backend-rs/src/ai_chat/rag_search.rs#L1293)

boolean 経路の candidate_limit は「写真エクスプローラの top_k 320 で何千件も引かないように」600 で頭打ちにしてある (boolean_candidate_limit)。ところが写真検索が実際に通る単一クエリ経路は build_query_profile の `search_top_k.max(top_k) * 10` のままになっている。

### PA-90. OCR ベンチと顔ベンチの待機条件が両方のモデルの準備完了を要求している

場所: [startup_benchmarks.rs:827](../../../../apps/backend-rs/src/ai_chat/startup_benchmarks.rs#L827)

OCR ベンチも顔ベンチも同じ wait_for_ai_worker_ready → ai_worker_payload_is_ready を使っている。この関数は ocr.status=="ready"・loaded と、face.provider!="disabled"・loaded の両方がそろわないと ready と見なさない。

### PA-91. テキスト系の索引にサイズ・チャンク数の上限がなく、巨大なログや CSV でコーディネータのループが何時間も止まる

場所: [ingestion.rs:797](../../../../apps/backend-rs/src/workers/rag_index_worker/ingestion.rs#L797)

build_text_modality は `files/{uuid}` を丸ごとメモリに読み、全文をチャンクに切ります。embed_texts は 16 件ずつ順番に埋め込みます (1 チャンク約 0.15 秒)。

### PA-92. 字幕トラックからの文字起こしが通常の経路では一度も動かない

場所: [ingestion.rs:1070](../../../../apps/backend-rs/src/workers/rag_index_worker/ingestion.rs#L1070)

subtitles.rs と prs の記録では「字幕があれば whisper を回さず、whisper が off でも字幕は読む」ことになっています。しかし transcription_from_subtitles が呼ばれるのは、precomputed_transcription が None で、かつ downloaded_path がある場合だけです。

### PA-93. Phase 1 が鮮度判定と再利用判定をせずに子タスクを出すため、内容が変わっていないファイルでもキャプション・OCR・whisper を全部回し、結果は Phase 2 で捨てる

場所: [mod.rs:222](../../../../apps/backend-rs/src/workers/rag_index_worker/mod.rs#L222)

「索引済みで size/mtime が一致するなら SKIP」という判定 (efficiency-fixes 段 1) と、RDB に保存済みの文字起こし・キャプション・フレームキャプションの再利用 (remaining.md 5) は、Phase 2 か inline 経路にしかありません。coordinate_or_finalize の Phase 1 は、拡張子・メディア種別だけで ollama / yomitoku / whisper の子タスクを必ず出します。

### PA-94. whisper 子タスクが失敗すると、Phase 2 がスロットもタイムアウトも無しに whisper-cli をコーディネータ内で実行する

場所: [ingestion.rs:1150](../../../../apps/backend-rs/src/workers/rag_index_worker/ingestion.rs#L1150)

coordinate_or_finalize の説明では、Phase 2 は「常駐の埋め込みサーバーだけで済む」はずです。ところが whisper 子タスクがエラー結果 (`{"error": ...}`) を返すと、precomputed.transcription が None になります。

### PA-95. アイテム単位の一時的な失敗を空の結果のまま成功扱いにし、rag_index_state=ok で固定するので再試行されない

場所: [ollama.rs:818](../../../../apps/backend-rs/src/workers/rag_index_worker/ollama.rs#L818)

サービスが到達不能なときは「空結果で完了させると再インデックスまで直らない」ので release する、という方針がコメントにあります (scheduler.rs:362-364, ollama.rs:722, whisper.rs:922)。しかし個々のアイテムの失敗は同じ扱いになっていません。

### PA-96. download_to_temp が失敗時に書きかけの一時ファイルを消さず、300 秒の全体タイムアウトのせいで大きな動画では毎回漏れる

場所: [backend.rs:181](../../../../apps/backend-rs/src/workers/rag_index_worker/backend.rs#L181)

download_to_temp は temp_dir に rag-index-<uuid>.<ext> を作ってから、ボディをストリームで書き込みます。途中でチャンクの受信エラーや write_all の失敗 (ENOSPC など) が起きると、`?` で早期 return するだけでファイルを消しません。

### PA-97. failed になった親タスクの task_results が残り、復活や同じ id での再投入のときに古い子タスク結果で finalize する

場所: [mod.rs:203](../../../../apps/backend-rs/src/workers/rag_index_worker/mod.rs#L203)

coordinate_or_finalize は task_results に行があるかどうかだけで Phase 2 と判断します。ところが task_results を消すのは complete() と spawn_children() だけです。

### PA-98. ミラー同期が、マウントされていないプールへ全 blob をコピーしてルート FS を埋める (検証で high → medium)

場所: [rebuild_worker.rs:229](../../../../apps/backend-rs/src/workers/rebuild_worker.rs#L229)

sync_mirrors は『存在しないコピー』を stale とみなし、create_dir_all(parent) してから fs::copy する。get_mirrors_for_uuid は、プールが実際に使える状態かを見ずにグループ内の全プールのパスを返す。

**補足**: ミラー構成は手で組む必要があり既定では無効。さらにディスク障害とマウントされないままの起動が重なったときだけ。

### PA-99. 変換ジョブをキャンセルしても ffmpeg が止まらず、ゲートの枠だけが空く

場所: [ffmpeg_worker.rs:259](../../../../apps/backend-rs/src/workers/ffmpeg_worker.rs#L259)

cancel_job は JoinHandle::abort() を呼ぶだけ。execute_ffmpeg は kill_on_drop を付けずに子プロセスを spawn しているので、タスクが drop されても ffmpeg は動き続ける。

### PA-100. API で書き込むたびに、ミラー同期が全ミラーを丸ごとコピーし直す (その間の FUSE 書き込みが消えうる)

場所: [rebuild_worker.rs:216](../../../../apps/backend-rs/src/workers/rebuild_worker.rs#L216)

import_file は paths[0] に書いてから他のミラーへ fs::copy するため、後に書いたミラーほど mtime が数 ms 新しい。replace_file_contents も各プールへ順に fs::write する。

### PA-101. サムネイルワーカーが Renamed を無視するため、一時名で書いてから rename するファイルにサムネが付かない

場所: [thumbnail_worker.rs:265](../../../../apps/backend-rs/src/workers/thumbnail_worker.rs#L265)

start_thumbnail_worker が見るのは FileCreated / FileModified / FileDeleted だけ。書き込み完了時点の名前が一時名 (rsync の .name.XXXXXX、ブラウザの .crdownload / .part、Syncthing や rclone の .tmp / .partial など) だと拡張子が非対応なので、generate_for_inode はキャッシュを消して Ok(false) で戻る (ネガティブマーカーも書かない)。

### PA-102. 画像高解像度化が、巨大な画像のデコード・リサイズ・PNG 保存を async のワーカースレッド上で同期実行している

場所: [image_upscale_worker.rs:905](../../../../apps/backend-rs/src/workers/image_upscale_worker.rs#L905)

run_job は tokio::spawn のタスクの中で、次の処理をすべて spawn_blocking なしで行っている: load_input_image (image crate でのデコード。失敗すると std::process::Command で magick を同期起動)、to_rgba8/to_rgb8、PNG 保存、アップスケール結果の image::open、Lanczos3 でのリサイズ、2 回目の PNG 保存。

### PA-103. 変換出力・アップスケールの作業ファイル・whisper の受信メディアを tmpfs の /tmp に置いている

場所: [ffmpeg_worker.rs:125](../../../../apps/backend-rs/src/workers/ffmpeg_worker.rs#L125)

ffmpeg 変換の出力 (ffmpeg_worker.rs:125)、画像アップスケールのジョブディレクトリ (image_upscale_worker.rs:482)、whisper サービスが受け取ったメディア (whisper_service.rs:156) は、どれも std::env::temp_dir() に置かれる。セットアップが作る ubuntu:26.04 コンテナでは /tmp が tmpfs (dev で findmnt すると tmpfs size=16G) で、rag-backend には TMPDIR も PrivateTmp も無い。

### PA-104. whisper サービスは、要求が途中で切れると受け取った一時ファイルを消さない

場所: [whisper_service.rs:254](../../../../apps/backend-rs/src/workers/whisper_service.rs#L254)

transcribe は media_path を作ったあと、セッションロックを待ち、文字起こし (最大 1 時間) を終えてから remove_file する。hyper は HTTP/1 でクライアントの切断を検知するとハンドラの future を drop する (half_close の既定は false) ので、ロック待ちや文字起こしの最中にクライアントが切れると remove_file まで到達しない。

### PA-159. thumbnail.rs の ImageMagick 呼び出しにタイムアウト・kill が無く、media_jobs の優先度スロットを無期限に占有しうる

場所: [thumbnail.rs:46](../../../../apps/backend-rs/src/common/thumbnail.rs#L46)

run_imagemagick (thumbnail.rs:46) と run_imagemagick_with_input (thumbnail.rs:66) は Command::output()/wait_with_output() を使い、タイムアウトも kill_on_drop も持たない。これらは media_jobs::acquire で確保したスロットの下 (spawn_blocking) で実行される (api/photos/preview.rs の HEIC 高品質、workers 経由の generate_thumbnail_data)。

### PA-160. ディスク使用量ツリーが、見えないファイル・フォルダの名前を "denied" ノードとして返す

場所: [system.rs:715](../../../../apps/backend-rs/src/api/system.rs#L715)

GET /api/v1/internal/system/disk-usage (calculate_usage_recursive) は ROOT から readdir で全エントリを辿り、check_visible に落ちた子について `UsageNode::leaf(inode.name.clone(), "denied", 0)` を返す。名前を伏せていないので、見えるディレクトリ (ゴースト可視を含む。

### PA-161. ファイル変更イベントの SSE が、親ディレクトリが (ゴーストでも) 見えるだけで、見えないファイルの作成・削除・改名の名前を配信する

場所: [system.rs:35](../../../../apps/backend-rs/src/api/system.rs#L35)

GET /api/v1/internal/fs/events (stream_events) の fs_event_visible は FileCreated / FileDeleted / DirectoryCreated / DirectoryDeleted を visible(parent_ino) だけで、Renamed を visible(old_parent) || visible(new_parent) だけで通す。イベントには name (Renamed は old_name / new_name) が入っており、対象の子そのものが見えるかは見ていない。

### PA-162. AI ノードで async-setup.sh を 2 回目に実行すると必ず停止する (初回に自動生成した FS_INTERNAL_API_TOKEN を secrets に書き、次回の禁止検査に自分で当たる)

場所: [async-setup.sh:708](../../../../async-setup.sh#L708)

source_config は RAG_NODE_ROLE=ai のとき「FS_INTERNAL_API_TOKEN が入っていたら die」を検査した直後 (708-710) に apply_setting_defaults (714) を呼ぶ。settings_table で FS_INTERNAL_API_TOKEN は `!secret:36` なので、空のままだと rand_b64 で生成される。

### PA-163. 本番 Caddy に /api/google-drive の経路が無く、Google Drive の OAuth 接続が 405 で失敗する (dev は Vite 経由なので気づかない)

場所: [async-setup.sh:3045](../../../../async-setup.sh#L3045)

バックエンドは POST /api/google-drive/oauth/start と GET /api/google-drive/oauth/callback を持つ (bootstrap/google_oauth.rs:68-82。api/mod.rs:771 と 886 で本番ルーターにも merge)。

### PA-164. LXD proxy デバイスを経由すると全クライアントの送信元が 127.0.0.1 になり、パスワード付き共有の「クライアント別」試行上限が全員で共通になる (1 人で全閲覧者を締め出せる)

場所: [async-setup.sh:579](../../../../async-setup.sh#L579)

公開ポートは upsert_proxy が `proxy listen=tcp:<PUBLIC_BIND_ADDRESS>:<port> connect=tcp:127.0.0.1:<port>` で作る (579-581、3457-3458)。nat=true も proxy_protocol=true も付けていない既定モードでは、LXD の forkproxy がコンテナ内から 127.0.0.1 に接続し直すため、Caddy から見たピアは常に 127.0.0.1 になる。

### PA-165. backend.env / ai-worker.env を bash の ${var@Q} で書いているが、systemd の EnvironmentFile は $'…' や '\'' の連結を解釈しないため、改行や ' を含む設定値が壊れてサービスに渡る

場所: [async-setup.sh:1925](../../../../async-setup.sh#L1925)

write_backend_env (1924-1926) と write_ai_env (1948-1950) は `printf '%s=%s\n' "$name" "${!name@Q}"` で env ファイルを作る。これを読むのは rag-backend / rag-index-worker / rag-whisper / rag-llama-embedding / rag-yomitoku / rag-face / rag-clip の EnvironmentFile=。

**補足**: systemd 255 の EnvironmentFile の解析で値が壊れることを再現した。

### PA-166. 完了メッセージは「インストーラのディレクトリは消してよい」と案内するが、自動生成した秘密の保存先はそのディレクトリだけ。再セットアップで秘密が作り直され、Authentik が既存の PostgreSQL に接続できなくなる

場所: [async-setup.sh:3770](../../../../async-setup.sh#L3770)

print_summary (3767-3787) は本番構成で「Deployment files were pushed into LXD; no host directory was mounted. The cloned installer directory can be removed after deployment.」と出す。しかし persist_generated_secrets は、AUTHENTIK_PG_PASS / AUTHENTIK_SECRET_KEY / AUTHENTIK_BOOTSTRAP_TOKEN / FS_COOKIE_KEY / FS_INTERNAL_API_TOKEN などをホスト側の <設定名>.secrets.env (.env 形式なら設定ファイル本体) にしか書かない。

### PA-167. 設定から RAG_DATA_DIR が消えると、確認なしでホストのデータマウントを外し、空のデータディレクトリで全サービスを作り直す (rag-deploy.env で運用中に rag-deploy.toml を置くと起きる)

場所: [async-setup.sh:982](../../../../async-setup.sh#L982)

configure_lxd_data_mount は RAG_DATA_DIR が空だと、既存の rag-data ディスクデバイスを「Removing host data mount; data will be kept inside LXD」のログ 1 行だけで外す (982-987)。以後コンテナの RAG_CONTAINER_DATA_DIR は空のマウントポイントになり、prepare_data_dirs がそこへ新しい files / metadata / identity/postgresql などを作る。

### PA-168. 本番の再セットアップは /opt/rag-system を丸ごと消してから展開するので、フロントのビルドの skip と ai-worker venv のマーカーが一度も効かない。毎回フルビルドになり、その間フロントは 404、サービスは実体を失う

場所: [async-setup.sh:1710](../../../../async-setup.sh#L1710)

unpack_repo は `rm -rf /opt/rag-system` のあと tar を展開する (1710-1712)。アーカイブからは dist と target が除外されている (1064-1065)。

### PA-169. fp16 推論失敗時の fp32 再試行がモデルを読み直さず、同じ fp16 モデルでもう一度失敗する (フォールバックが機能しない)

場所: [face_worker.py:656](../../../../apps/ai-worker/face_worker.py#L656)

encode_images / encode_texts は推論中の例外が is_cuda_fp16_fallback_error に当たると self._load_embedding_model(force_fp32=True) を呼んでから precision_retry_done = True で再試行する。しかし _load_embedding_model の先頭は `if self.embedding_model is not None and signature == self.embedding_signature: return` で、force_fp32 を見ていない。

### PA-170. OCR の例外 (推論中の CUDA OOM・モデル読み込み失敗を含む) を HTTP 200・provider="yomitoku"・空テキストで返すため、バックエンドが保存済みの OCR 結果を空で上書きする

場所: [ocr_worker.py:352](../../../../apps/ai-worker/ocr_worker.py#L352)

YomitokuOcrProvider.analyze は _load() の失敗も analyzer 呼び出しの例外もすべて `except Exception as e: return OcrResult(provider=self.provider_id, warnings=[str(e)])` で握りつぶし、main.py の post_ocr はそれを 200 で返す。provider が 'yomitoku' のままなので、呼び出し側は『文字が無かった』と『OCR が失敗した』を区別できない。

### PA-171. ギャラリータブがセッション Cookie を HttpOnly / Secure なしで WebView に注入し直すため、Web UI 上の JS から rag_session が読める

場所: [server_web_screen.dart:45](../../../../apps/mobile-app/lib/screens/server_web_screen.dart#L45)

ServerWebScreen._prepare は保存済みのセッション値を CookieManager.setCookie(url, name: 'rag_session', value, path: '/') で WebView に入れる。isHttpOnly / isSecure を渡していないので、flutter_inappwebview は属性なしの Cookie を作る (Android 実装は isHttpOnly == true のときだけ '; HttpOnly' を付ける)。

### PA-172. iOS で originFile が作る写真・動画の一時コピーを一度も消さないため、同期した量だけアプリの tmp が膨らみ、初回同期で端末の空き容量を食い潰す

場所: [sync_engine.dart:333](../../../../apps/mobile-app/lib/services/sync_engine.dart#L333)

_uploadAsset は asset.originFile でファイルを得てアップロードする。photo_manager の README (Cache mechanism) にあるとおり、iOS には元ファイルを直接読む API が無く、originFile などの I/O getter はアセットのコピーをアプリのコンテナ (NSTemporaryDirectory 配下) に書き出す (Android 10 も同様)。

### PA-173. 接続先サーバーを変えても (またはサーバー DB を作り直しても) 旧サーバーの同期先 inode 番号と同期履歴をそのまま使う

場所: [app_state.dart:93](../../../../apps/mobile-app/lib/state/app_state.dart#L93)

AppState.connect / completeLogin は serverUrl と Cookie だけを差し替え、destinationIno / destinationPath (SharedPreferences) と sync_state.json (SyncStore) には触れない。SyncConfig.fromPrefs は destinationIno を無条件に読むので、新しいサーバーでは『旧サーバーでの inode 番号』をそのまま parent_id として送る。

### PA-174. 同期済みの判定が端末ローカルの asset ID だけで、Android の MediaStore ID は端末ごとの小さい連番のため、バックアップから復元した新端末では未同期の写真を同期済みと誤認して削除しうる

場所: [sync_store.dart:52](../../../../apps/mobile-app/lib/services/sync_store.dart#L52)

SyncStore は assetId (photo_manager の AssetEntity.id。Android では MediaStore の _id を文字列にしたもの) だけを鍵に『同期済み』を記録し、サイズ・更新日時・ハッシュなど中身の手掛かりを持たない。

### PA-175. メール系ビューア (.eml / .msg) の HTML 本文でリモート画像 (トラッキングピクセル) が無条件に読み込まれる

場所: [EmailPreview.tsx:297](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EmailPreview.tsx#L297)

EmailPreview と MsgPreview は HTML 本文を sandbox="" (allow-scripts なし=スクリプト無効) の iframe に srcDoc で描画するため XSS にはならないが、本文中の <img src="http://…"> / <link> / 背景画像などの外部リソースは何のガードもなく読み込まれる。メール本文の資源は一切インライン化・遮断されない (EmailPreview は inline 処理を全くせず、MsgPreview も同様)。

### PA-176. TSX / JSX プレビューのランタイムを opaque origin の iframe から CORS なしで import するため、本番の Caddy 配信では必ず失敗する

場所: [tsxPreviewRuntime.ts:13](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/tsxPreviewRuntime.ts#L13)

TSX プレビューは sandbox="allow-scripts allow-popups"(allow-same-origin 無し)の srcDoc iframe で動き(TextEditor.tsx:730-736)、importmap で /libs/tsx-preview/react.js 等を type=module で import する。opaque origin(origin=null)からの module script 取得は必ず CORS モードになり、応答に Access-Control-Allow-Origin が無いと失敗する。

**補足**: dev (Vite 7) も Origin: null に CORS を返さないので、dev でも動かない。headless Chrome で、dev の URL からの import が失敗し、ACAO を付けたローカルサーバーからなら成功することを確かめた。

### PA-105. OS からのファイルをフォルダ行/タイルに落とすとアップロードが無言で消え、ドロップ用オーバーレイが残り続ける

場所: [FileList.tsx:388](../../../../apps/frontend-web/src/components/FileExplorer/Components/FileList.tsx#L388)

フォルダ行 (FileList) とフォルダタイル (FileGrid) の onDrop は、ドラッグの種類を見ずに `target.kind === 'Directory'` だけで `e.stopPropagation()` を呼ぶ。そのあとは `getData('application/json')` しか読まない。

### PA-106. 非管理者は未インデックスのファイルを 1 つ選んだだけで、以降のセッション中ずっと AI 要約欄が消える

場所: [useSidebarFileDetails.ts:235](../../../../apps/frontend-web/src/components/FileExplorer/utils/useSidebarFileDetails.ts#L235)

fetchAiSummary は、要約もインデックスも無いファイル (要約文がプレースホルダで units が空) の場合に `tasks/pending` を GET する。このエンドポイントはバックエンドで管理者専用 (非管理者には 403) で、その例外が try 全体の catch に落ちる。

### PA-107. プレビューの前後送りで、古いファイル内容の取得結果が新しいファイルの editContent を上書きする (最悪は共同編集ドキュメントに他ファイルの内容が入る)

場所: [FileExplorer.tsx:1530](../../../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx#L1530)

openFullPreviewWithContent は `files/{uuid}` や `archive/list` を await したあと、無条件に setEditContent / setArchiveEntries / setPreviewLoading(false) を呼ぶ。応答がどのファイル宛てかを確かめていない。

### PA-108. サイドバーの共有リンク一覧が、ファイル切替時に前のファイルの一覧 (古い応答) のまま表示される

場所: [ShareSection.tsx:58](../../../../apps/frontend-web/src/components/FileExplorer/Sidebar/ShareSection.tsx#L58)

ShareSection は file.id が変わると fetchShares を呼ぶが、応答がどの file 宛てかを確かめずに setShares する。読込中も `loading && shares.length === 0` のときしか隠さないため、前のファイルの共有一覧 (コピー・削除ボタン付き) がそのまま表示される。

### PA-109. ズーム中の画像パンで preventDefault が効かず、外側のページまでスクロールする (検証で high → medium)

場所: [ZoomablePreviewImage.tsx:940](../../../../apps/frontend-web/src/components/FileExplorer/ZoomablePreviewImage.tsx#L940)

ホイールとタッチによるパン・ピンチは、React の onWheelCapture / onTouchStart / onTouchMove の中で event.preventDefault() を呼んで既定のスクロールを止める前提になっている。しかし React 19 (react-dom 19.2.4) はルートに touchstart・touchmove・wheel を passive: true で登録するので、ここでの preventDefault は無視される。


## low (51 件)

| ID | 場所 | 内容 |
| --- | --- | --- |
| PA-110 | [files.rs:976](../../../../apps/backend-rs/src/api/files.rs#L976) | Range 解析が suffix 指定と逆順の範囲を誤って扱う |
| PA-111 | [webdav.rs:1974](../../../../apps/backend-rs/src/api/webdav.rs#L1974) | COPY が途中で失敗すると部分コピーが残る (検証で medium → low) — 指摘のうち「FUSE/SMB で作った空ファイルは GET も 404」はほぼ誤り (書き込みフラグで作ると blob がすぐ実体化する)。部分コピーの問題は本当で、ゴースト可視でしか見えないフォルダをコピーすると隠れた子で失敗する。 |
| PA-112 | [webdav.rs:1570](../../../../apps/backend-rs/src/api/webdav.rs#L1570) | WebDAV の DELETE がゴースト可視性を再計算しない (REST の削除は再計算する) |
| PA-113 | [webdav.rs:1189](../../../../apps/backend-rs/src/api/webdav.rs#L1189) | xattr の dead property をエスケープも検証もせず生 XML として PROPFIND に出す — /mnt/rag に届くシェルを持つ人だけ。SMB の拡張属性名には \| を使えないので SMB からはできない。 |
| PA-114 | [setup.rs:428](../../../../apps/backend-rs/src/bootstrap/setup.rs#L428) | 初回セットアップ中の GET /api/setup/defaults が OIDC クライアントシークレットとバックエンドの資格情報を未認証で返す |
| PA-115 | [config.rs:166](../../../../apps/backend-rs/src/common/config.rs#L166) | AI エンドポイント表は 1 行でも型が違うと全行が黙って捨てられ、既定の表に置き換わる |
| PA-116 | [native_binaries.rs:530](../../../../apps/backend-rs/src/common/native_binaries.rs#L530) | ネイティブバイナリの解決が、リクエストのたびに async 文脈でサブプロセスと初回プローブを同期実行する |
| PA-117 | [edit_match.rs:281](../../../../apps/backend-rs/src/ai_chat/edit_match.rs#L281) | 編集の曖昧一致で、SEARCH/REPLACE がどちらも改行で終わると空行が 1 行増える (検証で medium → low) |
| PA-118 | [fs_helpers.rs:476](../../../../apps/backend-rs/src/ai_chat/fs_helpers.rs#L476) | edit_file_lines が単独の CR を改行として数え、read_file / grep_files と行番号がずれる |
| PA-119 | [tools.rs:525](../../../../apps/backend-rs/src/ai_chat/tools.rs#L525) | 末尾の改行が黙って消え、承認カードの差分にも出ない (write_file の trim と最終行の置換) |
| PA-120 | [preview.rs:449](../../../../apps/backend-rs/src/api/photos/preview.rs#L449) | プレビュー配信の Range 解析が suffix 形式 (bytes=-N) を先頭 N+1 バイトと取り違える |
| PA-121 | [assets.rs:13](../../../../apps/backend-rs/src/stores/photo_store/assets.rs#L13) | 資産削除で顔クラスタを再計算しないため、代表顔 ID が削除済みの顔を指したまま残り、人物アイコンが 404 になる (検証で medium → low) |
| PA-122 | [people.rs:811](../../../../apps/backend-rs/src/stores/photo_store/people.rs#L811) | 排他メンバー保存・割当解除のたびに、無関係の空の人物グループまで全部削除される (検証で medium → low) — 指摘にある UI 経路 (RelationshipsView) はどこからも描画されていない。起こるのは API を直接叩いた場合だけ。 |
| PA-123 | [sql.rs:95](../../../../apps/backend-rs/src/stores/photo_store/sql.rs#L95) | LIKE の特殊文字をバックスラッシュでエスケープしているのに ESCAPE 句が無く、'_' や '%' を含む検索語が一切当たらない |
| PA-124 | [search.rs:419](../../../../apps/backend-rs/src/stores/photo_store/search.rs#L419) | 移動後の再索引対象を GLOB で探すため、'[' '*' '?' を含むフォルダ名では全件漏れ、語彙索引が古いパスのまま残る |
| PA-125 | [photo_search_index_worker.rs:374](../../../../apps/backend-rs/src/workers/photo_search_index_worker.rs#L374) | 人物の命名・改名・統合が字句索引に反映されない (asset_id=None の PeopleChanged を無視) |
| PA-126 | [photo_search_index_worker.rs:385](../../../../apps/backend-rs/src/workers/photo_search_index_worker.rs#L385) | フォルダ移動時の字句文書の更新が先頭 2000 件で打ち切られる |
| PA-127 | [photo_search_index_worker.rs:217](../../../../apps/backend-rs/src/workers/photo_search_index_worker.rs#L217) | AssetChanged のたびに Qdrant の全点を消して入れ直し、失敗しても公開済みフラグを戻さない |
| PA-128 | [file.rs:431](../../../../apps/backend-rs/src/vfs/file.rs#L431) | インライン状態で開いた読み取りハンドルは、別ハンドルが実体化して書き込んだ後もゼロを返し続ける |
| PA-129 | [file.rs:542](../../../../apps/backend-rs/src/vfs/file.rs#L542) | 書き込み後にハンドルを開いたまま止まると、サイズは close まで inode 行に反映されない (記録の「最大 1 秒遅れ」は不正確) — remaining.md の「仕様として確定した制限」は最大 1 秒遅れと書いているが、ハンドルを開いたまま止まると close まで反映されない。 |
| PA-130 | [inode.rs:166](../../../../apps/backend-rs/src/common/inode.rs#L166) | 所有者が chmod u-r (例: chmod 000) すると自分のファイルが FUSE でも Web でも見えなくなり、戻すことも消すこともできない |
| PA-131 | [file.rs:111](../../../../apps/backend-rs/src/vfs/file.rs#L111) | mknod で作った通常ファイルは blob もインラインパターンも持たず、どう open しても ENOENT |
| PA-132 | [attr.rs:69](../../../../apps/backend-rs/src/vfs/attr.rs#L69) | カーネルの dentry / 属性キャッシュは全ユーザー共有なので、lookup・getattr の可視性チェックは TTL の間迂回される |
| PA-133 | [editor_collab.rs:754](../../../../apps/backend-rs/src/api/editor_collab.rs#L754) | WebSocket のアップグレード前に接続を数えるので、ハンドシェイクの途中で切れるとセッションが解放されずに残る |
| PA-134 | [media_metadata.rs:164](../../../../apps/backend-rs/src/stores/media_metadata.rs#L164) | メディア派生物の upsert が削除済みファイルの blob 行を作り直し、孤児の EXIF・文字起こし・キャプションが永久に残る |
| PA-135 | [startup_benchmarks.rs:369](../../../../apps/backend-rs/src/ai_chat/startup_benchmarks.rs#L369) | OCR / 顔ベンチの接続先を DB のエンドポイント表ではなく環境変数から実行時に解決している。署名にも URL が入らない — 実害 (接続先が管理画面の表ではなく env から決まる) は本当。ただし「std::env::var の規約違反」は言い過ぎで、common/env.rs の検査テストは config.rs を許可リストに入れている。 |
| PA-136 | [startup_benchmarks.rs:1765](../../../../apps/backend-rs/src/ai_chat/startup_benchmarks.rs#L1765) | 一時的に失敗したベンチ結果が「complete」として保存され、再起動をまたいで 7 日間再利用される |
| PA-137 | [text_tokens.rs:98](../../../../apps/backend-rs/src/common/text_tokens.rs#L98) | 写真の語彙索引 (FTS) は漢字 1 文字のクエリ (犬・猫・海など) で文中の出現に一致しない |
| PA-138 | [ingestion.rs:113](../../../../apps/backend-rs/src/workers/rag_index_worker/ingestion.rs#L113) | 拡張子が変わる rename を再索引に回しても、内容が同じなので SKIP され、Qdrant の名前・パス・名前入りユニットが更新されない |
| PA-139 | [subtitles.rs:95](../../../../apps/backend-rs/src/workers/rag_index_worker/subtitles.rs#L95) | 字幕抽出の ffmpeg/ffprobe が media_jobs のゲートを通らず、タイムアウトしても子プロセスを止めない |
| PA-140 | [whisper.rs:923](../../../../apps/backend-rs/src/workers/rag_index_worker/whisper.rs#L923) | whisper を無効にしても、キュー済みの whisper 子タスクはダウンロードと文字起こしを続ける |
| PA-141 | [whisper.rs:28](../../../../apps/backend-rs/src/workers/rag_index_worker/whisper.rs#L28) | whisper.cpp の CLI 実行ログが 1 回 1 ファイルで無制限に溜まる |
| PA-142 | [thumbnail_worker.rs:323](../../../../apps/backend-rs/src/workers/thumbnail_worker.rs#L323) | サムネイル回収パスのカーソルが再起動で 0 に戻るため、大きなツリーでは新しいファイルまで届かない (検証で medium → low) |
| PA-143 | [media_metadata_event_worker.rs:80](../../../../apps/backend-rs/src/workers/media_metadata_event_worker.rs#L80) | メディアメタデータのデバウンスに上限が無く、イベントが 2 秒未満の間隔で続く限り 1 件も処理されない |
| PA-144 | [thumbnail_worker.rs:145](../../../../apps/backend-rs/src/workers/thumbnail_worker.rs#L145) | 更新イベントで既存のサムネイルを生成前に消すため、ゲート待ちの間は一覧から消える |
| PA-177 | [shares.rs:3704](../../../../apps/backend-rs/src/api/shares.rs#L3704) | 公開共有の /metadata と写真 API が、共有範囲より上の祖先を含む絶対パスと ACL・xattr を未認証の閲覧者に返す |
| PA-178 | [async-setup.sh:3276](../../../../async-setup.sh#L3276) | AI サービス (yomitoku / face / clip)・whisper・埋め込みサーバー・index worker のユニットに User= が無く、信頼できないファイルを解析するプロセスがすべてコンテナの root で動く |
| PA-179 | [async-setup.sh:1776](../../../../async-setup.sh#L1776) | 秘密がコンテナ内の誰でも読めるファイルや展開済みアーカイブに残る (compose の Authentik ブートストラップトークン、tar に紛れる rag-deploy.toml / *.secrets.env) — 確認の途中で、deploy/support-services/searxng/core-config/settings.yml に本物の secret_key が入ったまま git 管理されていることも見つかった。本番はセットアップ時にこのファイルを上書きするので影響は小さい。 |
| PA-180 | [native-stack-dist.sh:355](../../../../scripts/native-stack-dist.sh#L355) | native-stack-dist.sh fetch は展開先を消してからその場で展開し、ディレクトリがあれば中身を見ずにスキップするので、初回の展開が途中で失敗すると壊れたバイナリ群が直らない |
| PA-181 | [async-setup.sh:2201](../../../../async-setup.sh#L2201) | realesrgan-ncnn-vulkan の zip をハッシュ検証せずに取得し、中のバイナリをバックエンド (root) から実行している |
| PA-182 | [sync_engine.dart:312](../../../../apps/mobile-app/lib/services/sync_engine.dart#L312) | 書き込み権限の 403 をセッション切れとして扱い、同期のたびにログイン画面へ戻す (大きいファイルで同期先が書けないとき) |
| PA-183 | [app_state.dart:150](../../../../apps/mobile-app/lib/state/app_state.dart#L150) | セッション Cookie を SharedPreferences に平文で保存し、Android の自動バックアップ (allowBackup 既定 true) にもそのまま含まれる |
| PA-184 | [cleanup_service.dart:84](../../../../apps/mobile-app/lib/services/cleanup_service.dart#L84) | iOS の space モード自動削除は削除した写真が『最近削除した項目』に 30 日残って空き容量が戻らないため、同期のたびに次の古い写真を削除し続ける |
| PA-185 | [EmailPreview.tsx:271](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EmailPreview.tsx#L271) | EmailPreview の添付リンクが描画のたびに Blob URL を作り直し、解放しないままリークする |
| PA-145 | [ShareSection.tsx:92](../../../../apps/frontend-web/src/components/FileExplorer/Sidebar/ShareSection.tsx#L92) | パスワード保護をオンにして空欄のまま作ると、鍵マーク付きなのに誰でも開ける共有ができる — パスワード欄の placeholder は「空で無効化」と案内しているので穴ではない。食い違うのは鍵マークとパスワード画面の表示。 |
| PA-146 | [FileExplorer.tsx:1581](../../../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx#L1581) | 連続した戻る操作 (または戻る直後のクリック移動) で、古い URL 復元が新しい表示フォルダを上書きする |
| PA-147 | [FileDetailsSidebar.tsx:759](../../../../apps/frontend-web/src/components/FileExplorer/FileDetailsSidebar.tsx#L759) | 公開ページ削除の確認ダイアログを連打すると、成功後に失敗 alert が出る (非管理者) — 起こるのは非管理者のときだけ (管理者の経路は 404 を返さない)。 |
| PA-148 | [MediaInfoSheet.tsx:1296](../../../../apps/frontend-web/src/components/FileExplorer/MediaInfoSheet.tsx#L1296) | 回転後に写真詳細が SSE で更新されると、情報欄の「向き」に回転が二重に足される |
| PA-149 | [ZoomablePreviewImage.tsx:287](../../../../apps/frontend-web/src/components/FileExplorer/ZoomablePreviewImage.tsx#L287) | ピンチ・ジェスチャーでの回転は isRotating のガードを通らず、回転要求が重なる |
| PA-150 | [FullPreviewOverlay.tsx:793](../../../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx#L793) | 同じ rich metadata の取得 effect が 2 本あり、プレビューのたびに同一リクエストを 2 回出す |
| PA-151 | [FullPreviewOverlay.tsx:515](../../../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx#L515) | どの要素にも繋がっていない rAF ループが、プレビュー表示中ずっと毎フレーム回る |
---

## 既知だったもの (本文には載せていない)

- 顔検出を切ると動画が photo_index に積まれず、動画ベクトルと pHash が作られない — [video-search-2026-09-20.md](video-search-2026-09-20.md) に記録済み
- 人物名を含む写真検索クエリの展開で、元のクエリだけの検索が無くなる — [image-search-architecture-2026-09-20.md](image-search-architecture-2026-09-20.md) に記録済み
