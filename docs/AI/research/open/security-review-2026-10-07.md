# セキュリティの精査 (2026-10-07)

main の 193d5f69 を、セキュリティの観点だけでもう一度読んだ。
前回の精査 ([security-review-2026-10-06.md](../done/security-review-2026-10-06.md)、SR-1〜SR-94) は今日すべて直し終えた。
今回は、その修正で入ったコード (602f33cb からの 116 コミット、約 2 万 3 千行) に抜け道が無いかを主に見た。
前回の修正の記録 ([security-review-fixes-2026-10-06.md](../../prs/security-review-fixes-2026-10-06.md)) に「気づいた別の問題」として残したものが、今も成り立つかも確かめた。

領域ごとに 9 本のエージェントが候補を探し、別の 9 本がコードを読み直して確かめた。
critical の SC-1 と、high の SC-2・SC-3・SC-4 は、手でもコードを読んだ。
どれも静的に読んだだけで、dev やブラウザで動かしては確かめていない。
候補は 84 件。同じ根の重複 3 件をまとめ、反証された 1 件を除いて、80 件が残った。

ID (`SC-n`) は振り直さない。直したら本文から消し、要約はコミットメッセージに残す (SR・PA と同じ規約)。
この文書は調査で、直し方は書いていない。

> 修正の方針と進捗は [security-review-fixes-2026-10-07.md](../../plan/open/security-review-fixes-2026-10-07.md)。未修正は 80 件。

## 件数

| severity | 件数 | 主なもの |
| --- | --- | --- |
| critical | 1 | SC-1 (.swf のプレビューが開いた人のセッションで API を読み書きする) |
| high | 4 | SC-4 (公開ページのパスワード画面のスクリプトにパスが入る)・SC-3 (共有の作成が他人のトークンを返す)・SC-2・SC-5 (未認証でメモリを使い切らせる) |
| medium | 20 | 変換器の分離の穴 (SC-12〜SC-18)、/tmp の固定名 (SC-21)、CSP が外れるパス (SC-23)、検索の件数の漏れ (SC-9・SC-22) |
| low | 55 | — |

出どころで分けると、次のとおり。

| 出どころ | 件数 | SC |
| --- | --- | --- |
| 新しく見つけたもの | 42 | 下の 2 つ以外 |
| 前回の SR の修正の範囲の外に残っていたもの (各項目の「既知」) | 28 | 2・6・9・21・25・26・27・28・30・34・36・38・39・41・43・48・50・52・53・54・55・57・59・60・61・63・65・66 |
| 前回の修正の記録の「気づいた別の問題」で、今も成り立つもの | 10 | 12・13・18・20・24・45・47・49・72・79 |

## まず読むもの

- **SC-1 (critical)**: .swf のプレビューは、Ruffle の player を iframe に入れずにアプリの文書へ置き、通信の設定を既定のまま自動で再生する。Ruffle の通信は同一オリジンの要求に Cookie を付けるので、細工した .swf を開いた人の権限で `/api/*` の応答を読み、外へ送れる。前回の SR-1 と同じく「開くだけ」で成り立つ。前回の精査ではベンダーのライブラリとして Ruffle の設定を読んでいなかった。
- **SC-4 (high)**: 公開ページのパスワード画面は、要求のパスを逃がさずにインラインのスクリプトの文字列に入れ、CSP を付けずに返す。ブラウザーがパスの `{ } < >` と空白を符号化するので、差し込めるのは `submit()` の中の式だけで、被害者がそのページの正しいパスワードを入れた後に動く。ページを作った人がパスワードを教えて開かせる形なら成り立つ。
- **SC-3 (high)**: ファイルの共有の作成は、同じ設定の既存の共有を作成者を問わずに返す。対象に書き込み権を持つ利用者が、作成者 (多くは所有者) の権限で動くトークンを受け取る。画面から普通に共有を作るだけで起きる。
- **SC-2・SC-5 (high)**: アーカイブの中身の取り出しと公開ページの配信は、1 要求ごとにファイルを丸ごとメモリに読み、同時実行の上限が無い。共有リンクや公開ページの URL を知っていれば、アカウントなしで root のバックエンド (FUSE・WebDAV ごと) を落とせる。
- 前回の修正の記録の「気づいた別の問題」は、下の表のとおり半分ほどが直っていた。

### 前回の「気づいた別の問題」の今

| 前回の記録 | 今 |
| --- | --- |
| photo_search の queries に上限が無い | 直っている (SR-86。分けた後の語を 8 件で切る) |
| `AUTHENTIK_LDAP_UID_START` が backend.env に書かれない | 直っている (書き込み先が `cb` になり、allow の行も消えた) |
| 同一サイトの別オリジンからの、Cookie 付きの状態変更 | SR-87 で auth_middleware に入った。残りは公開共有の multipart のアップロード (SC-41) と、無認証の構成の DNS リバインディング (SC-6) |
| `PUT files/:uuid` と editor/save が権限の前に本文を読む | 直っている (SR-88・SR-90) |
| 共同編集の `client_id` をクライアントが選ぶ | 直っている (SR-89)。awareness の中の Yjs の clientID は別に残る (SC-36) |
| SR-18・SR-91 の残り (`get_local_path` をパスで開き直す呼び手) | 直っている。呼び手は開いた File をジョブまで持つ |
| 索引ワーカーの子が rag-index のまま | 残る (SC-18) |
| 無認証の構成の FUSE のキャッシュ | 残る (SC-45) |
| 自動の顔クラスタが利用者をまたぐ | 残る (SC-20) |
| rag-ai の中の同じ uid (dump 可) | 残る (SC-47) |
| run_code のコンテナが落ちたとき残る | 残る (SC-49) |
| 変換器どうしが同じ uid | 残る (SC-12) |
| 変換器がネットワークに出られる | 残る (SC-13。Ollama 側の認証の無さは SC-24) |
| ai-worker の venv などをハッシュなしで入れる | 残る (SC-72) |
| dev の /opt/rag-system がホストのリポジトリ | 残る (SC-79) |
| ネイティブのプローブが環境を継ぐ・Qdrant のポートの取り合い・ほかのローカルの利用者が FUSE の `*` を読む・後で足したストレージが隠れない・データのマウントの付け直し・AI ノードの backend.env | 今回は確かめていない (「見ていない範囲」) |

## くり返し出た型

1. **アプリのオリジンで動くものの抜け** (前回の型 5 の続き。SC-1・SC-4・SC-23)。ファイルを返す経路の `guard_user_content` と、HTML のプレビューの opaque origin の枠は守られている。抜けたのは、アプリの文書の中で動くプレイヤー (Ruffle)、バックエンドが自分で組む HTML (公開ページのパスワード画面)、Caddy の CSP の matcher が書き換え前のパスを見ること、だった。
2. **1 要求の上限はあるが、同時実行の上限が無い** (前回の型 7 の続き。SC-2・SC-5・SC-7・SC-8・SC-10・SC-14・SC-17)。前回は要求ごとの量に上限を付けた (アーカイブの展開 256 MiB など)。ただ、丸ごとメモリに読む経路が並列に走れば、上限の数倍を確保させられる。一覧には同時 2 本の上限があるのに、取り出しには無い。
3. **前回の修正が 1 か所の入口にだけ掛かり、横の経路が残った** (28 件)。SR-48 はセッションの行を消すようにしたが、開いたままの WebSocket・SSE・WOPI のトークン・モバイルのログアウトは行を見ない (SC-26・SC-27・SC-30)。SR-6 の画像の判定は回答の本文だけで、ツールのトレースの画像には掛からない (SC-52)。SR-25 の読み取りの確認は、編集のカードの差分と task の委任を通らない (SC-57・SC-59)。SR-22・SR-53・SR-87 も同じ形。
4. **分けた uid の間に認証の無い口が残る** (SC-12・SC-13・SC-16・SC-18・SC-21・SC-24・SC-25・SC-47)。細工ファイルを解析するプロセスは rag-convert・rag-index・rag-ai に分かれた。ただ、変換器どうしは同じ uid で、ループバックの Ollama・whisper-server は認証なしで待ち、/tmp の固定名は先に作った者の物になる。どれも「パーサの任意コード実行」が前提で、多層防御の穴として medium にそろえた。
5. **確認待ちの外の外向きの経路** (前回の型 2 の続き。SC-19・SC-51・SC-54・SC-59)。MCP のツールは既定で確認待ちにならず、web_search は検索語を外へ送り、画像の説明の代わりの行は外部の API を選び得る。
6. **可視性で絞る前に数える・流す** (SC-9・SC-22・SC-39・SC-64・SC-20)。offset や上位 N 件を全利用者の行で決めてから絞るので、他人の非公開の物の件数が自分の結果の並びに出る。SSE も、写真に結び付かないイベントを全購読者と匿名の閲覧者に流す。

## 脅威モデルと severity

攻撃者の 7 種類と severity の基準は、前回 ([security-review-2026-10-06.md](../done/security-review-2026-10-06.md) の「脅威モデルと severity」) と同じにした。

- 管理者ができて当然のこと (設定で任意のパスや URL を指定する、fs バックエンドで任意のホストのパスをマウントする) は欠陥に数えない。アプリの管理者と OS の root の間は、守っている境界ではない。
- 「パーサ (ffmpeg・ImageMagick・Python のライブラリ・Ollama の画像のデコーダなど) に任意コード実行の脆弱性がある」ことが前提の件は medium にそろえた。
- 未認証でサービスを落とせるものは high にした (前回の SR-2・SR-3 と同じ)。共有リンクや公開ページの URL を知っているだけの人も、アカウントを持たないので未認証として扱った (SC-2・SC-5)。アカウントを持つ人が自分で作った共有を使うもの (細工した .db など) は、認証済みの利用者による DoS として medium にした (SC-7)。

## 進め方

9 の領域に 1 本ずつ finder を割り当てた: 認証・セッション、ファイル API、共有・公開ページ・WOPI、ストレージ・FUSE・WebDAV、変換器と run_code、AI チャット、写真と運用の API、フロント、構築と配置。
finder は前回の修正の差分 (`git diff 602f33cb..HEAD`) を起点に読み、候補を 1 件ずつ JSON に書き出した。見た範囲と、問題なしと判断した点も別に残した。

検証役は 9 本で、領域ごとにまとめて読み直した。
候補ごとに反証を試み、呼び出し元・ミドルウェア・Caddy の設定・systemd のユニットまで辿って、止める処理が無いかを探した。

| 判定 | 件数 |
| --- | --- |
| 主張どおり | 72 |
| 核心は正しく、細部が違う | 8 (SC-4・16・45・48・55・60・61・80。各項目の「検証 (候補との違いあり)」) |
| 同じ根の重複 (代表にまとめた) | 3 (SHARE-4 → SC-2、AUTH-1 → SC-26、DEPLOY-1 → SC-21) |
| 反証 | 1 (末尾の表) |

検証役が足した候補が 3 件ある。
finder が途中で止まった所 (下記) を検証役が読んで見つけたもの (SC-1・SC-7) と、finder が確かめ切れなかった点を検証役が詰めたもの (SC-21) である。

severity は 8 件で変えた。理由は各項目の「severity の見直し」に書いた。
SC-1 は検証役の high を、手で確かめたうえで critical に上げた。
SC-4 は finder の critical を、検証役が high に下げた (スクリプトはパスワードの入力の後にしか動かない)。

途中で 3 本の応答が安全分類器に止められた。

- **ファイル API の finder**: SQLite のプレビュー (`api/db.rs`) を読む途中で止まった。検証役が続きを読んで SC-7 を見つけた。
- **フロントの finder**: SwfPreview (Ruffle) の設定を読む途中で止まった。検証役が続きを読んで SC-1 を見つけた。
- **ストレージの finder**: 1 回止まった後、欠陥と根拠だけを書く形で続けた。

## critical

### SC-1 .swf のプレビューは Ruffle の player をアプリの DOM (同じオリジン) に置き、ネットワークの設定を既定 (allowNetworking: all) のまま SWF を自動再生するので、細工した SWF が開いた人のセッションで /api/* に同一オリジンの要求を出して応答を読み、外へ送れる

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/SwfPreview.tsx:40-45`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/SwfPreview.tsx:77-89`、`apps/frontend-web/src/components/FileExplorer/Viewers/Registry.tsx:258-268`、`apps/frontend-web/src/components/FileExplorer/Viewers/Common/fileUrls.ts:20-23`、`apps/frontend-web/public/libs/ruffle/ruffle.js`、`apps/backend-rs/src/api/util.rs:633-660`、`async-setup.sh:3813`

SwfPreview は window.RufflePlayer.config に publicPath・autoplay:'on'・unmuteOverlay だけを入れ、createPlayer() の要素をアプリの文書の中の div に append して load({url: buildContentUrl(...)}) する。iframe にも sandbox にも入れない。allowNetworking・openUrlMode・credentialAllowList は Ruffle の既定のまま (all・allow・[])。Ruffle の SWF の通信 (URLLoader・loadVariables・sendToURL・Loader) はページの realm の fetch で出るので、アプリのオリジンから、同一オリジンの要求には Cookie を付けて (fetch の既定 credentials 'same-origin') 出る。SWF 自身も /api/fs/files/<uuid> (同一オリジン) から読まれるので、Flash の規則でも同じドメインへの要求は許される側になる。

影響: 共有フォルダや共有リンクに細工した .swf を置くと、それをプレビューで開いた人の権限で、その人が読めるファイルの一覧・中身・チャットの履歴などの GET の応答を読み、置いた人のサーバーへ送れる。POST で済む変更系の API (Ruffle の URLRequest は GET/POST と Content-Type・一部のヘッダを付けられる) も開いた人として呼べる。開いた人が管理者なら管理者の API にも届く。DOM には触れず、アプリのオリジンでの JavaScript の実行ではないが、API に対しては XSS と同じ境界の越え方になる。

検証: finder が見られなかった範囲を検証役が読んで出した候補。ExternalInterface と javascript: への遷移は allowScriptAccess の既定 false で止まっていることを ruffle.js と wasm の文字列で確かめた (欠陥はそこではない)。欠陥は player が同一オリジンの文書にあり、通信の設定を絞っていないこと。Ruffle の fetch の credentials の既定は配布物の設定の表と Ruffle の説明からの判断で、実行して確かめてはいないので confidence は medium。SC-23 とは独立 (CSP があっても止まらない)。 / 手でも確かめた。SwfPreview.tsx は Ruffle の player を iframe に入れずアプリの文書に append し、config は publicPath・autoplay・unmuteOverlay だけ。配布物の ruffle.js (0.4.1、2026-07-19 のビルド) の既定は credentialAllowList:[]。Ruffle の上流 web/src/navigator.rs の fetch は、URL のオリジンが credential_allow_list に無ければ RequestCredentials::SameOrigin を付ける (2026-10-07 に GitHub の master で確かめた。配布物の版と同じかは確かめていない) ので、アプリのオリジンへの要求には rag_session の Cookie が付く。allow_networking の検査は navigate_to_url だけにあり、fetch には無い。

severity の見直し (high → critical): critical の基準 (任意の一般ユーザーが、他人のファイルの読み書きに届く) に当たる。前提は被害者が .swf をプレビューで開くことだけで (autoplay:'on' なので開いた時点で動く)、SR-1 (被害者が URL を開くだけで critical) と同じ重さ。JavaScript の実行ではないが、同一オリジンの API に Cookie 付きで要求して応答を読めるので、API に対しては XSS と同じ境界の越え方になる。

元の候補: WEB-SWF-1

## high

### SC-2 アーカイブの中身の取り出し (archive/extract) に同時実行の上限が無く、1 要求ごとに最大 256 MiB をメモリに展開するので、共有リンクの受け手や一般ユーザーが並列の要求でバックエンド全体 (Web・WebDAV・FUSE) をメモリ不足で落とせる

- 攻撃者: 共有リンクの受け手 / 一般ユーザー
- 場所: `apps/backend-rs/src/api/files.rs:4070`、`apps/backend-rs/src/api/files.rs:4103`、`apps/backend-rs/src/api/files.rs:2963`、`apps/backend-rs/src/api/files.rs:2972`、`apps/backend-rs/src/api/files.rs:666`、`apps/backend-rs/src/api/shares.rs:3934`
- 既知: SR-28 の修正の範囲の外に残っていた

get_archive_file_content は spawn_blocking の中で、zip は by_name の項目を、7z は該当の項目を、rar は header.read() で、それぞれ FS_ARCHIVE_EXTRACT_MAX_BYTES (既定 256 MiB) まで Vec に読み切ってから Body::from で返す。一覧 (list_archive_contents) には ARCHIVE_LIST_SLOTS (同時 2 本) があるが、取り出しには同時実行の上限も要求ごとの合計の上限も無い。zip は宣言の大きさが上限以下なら、実際の展開量が上限+1 に届くまで読む (read_to_end の倍々の確保で容量は最大で上限の約 2 倍)。

影響: 1 要求で最大 256 MiB (確保は最大約 512 MiB) が root のバックエンドのプロセスに載り、数十本の並列でメモリが尽きて OOM killer か確保失敗の abort でプロセスごと落ちる。Web API・WebDAV・FUSE (/mnt/rag)・SMB の裏が同時に止まる。共有リンクの受け手 (アカウント不要) と、見えるアーカイブを持つ一般ユーザーが起こせる。

検証: 主張どおり。ARCHIVE_LIST_SLOTS (同時 2) を取るのは list_archive_contents (1721) だけで、get_archive_file_content は check_visible の後に spawn_blocking の中で zip/7z は read_archive_entry_limited (take(limit+1).read_to_end、Vec::new から倍々)、rar は header.read() で項目全体を Vec にしてから Body::from で返す。ルート (mod.rs:463 と shares.rs:1750) に層は無く、ルータ全体の層は DefaultBodyLimit・CORS・webdav OPTIONS だけ。main.rs:747 は Runtime::new() なので blocking プールは既定の 512 本。deploy/・scripts/ に MemoryMax や Caddy の rate_limit も無い。SR-28 は一覧側だけ (prs 段 4 の表) で、取り出しは上限 256 MiB/項目だけ。共有の受け手 (アカウント不要だがリンクが要る) からも届くが、context の基準では『未認証の利用者』ではなく、認証済みと同等の DoS として medium のまま。 / severity は取りまとめで公開共有の経路に合わせて上げた。

severity の見直し (medium → high): 同じ関数に公開共有の経路 (shares.rs の get_public_share_archive_extract、SC-2 をまとめた) があり、アーカイブを含む共有リンクがあれば、アカウントの無い人が並列の要求で root のバックエンドを落とせる。SR-2・SR-3 と、同じ理由で上げた SC の公開ページの件 (SC-5) にそろえて high にした。

元の候補: FILES-1, SHARE-4

### SC-3 create_share の再利用の分岐が、同じ設定の既存の共有を作成者を問わずに返し、他人のトークンを書き込み権のある利用者に渡す

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/shares.rs:128-146`、`apps/backend-rs/src/api/shares.rs:214-221`、`apps/backend-rs/src/api/shares.rs:290-297`、`apps/frontend-web/src/components/FileExplorer/Sidebar/ShareSection.tsx:98-123`

create_share は list_shares_for_inode(ino) の各共有について、パスワード (平文の照合)・expires_at・allow_write・allow_photo_mode が一致すれば、その共有の token をそのまま返す。share.created_by == uid の条件が無い。アルバムの共有 (create_photo_album_share) の同じ分岐には created_by == uid がある。

影響: 対象に書き込み権を持つ利用者が、作成者 (多くは所有者) の権限で動く共有トークンを得る。公開ルートは作成者の uid で check_visible / check_writable するので、作成者だけが読める・書ける子孫 (書き込み権のある利用者には見えないサブフォルダなど) を読み、allow_write の共有なら作成者として書き込み・削除・改名できる。list_shares で伏せた意味が無くなる。

検証: 手でも確かめた。create_share の入口は inode.can_write(uid, _) だけで (第 2 引数は使われない)、既存の共有の再利用のループ (128-146) は password・expires_at・allow_write・allow_photo_mode の一致だけを見て share.created_by を見ずに share.token を返す。 / 反証を試みたが止める処理は無い。create_share の入口は sharing_enabled・uid・can_write だけで、ループは list_shares_for_inode の全共有を見て、パスワード (両方なし)・expires_at・allow_write・allow_photo_mode が一致すれば他人の token を返す。テスト share_token_disclosure_tests は list_shares と delete_share しか固定しておらず、create_share の再利用は試していない (empty_password_tests も作成者 1 人)。期限付きの共有も list_shares が expires_at を返すので秒単位で合わせられる。公開ルートは作成者の uid で動くので、作成者だけが見える子孫の読み取り、allow_write なら作成者としての書き込み・削除 (authorize_unlink も作成者) ができる。作成者が管理者なら check_visible が全部真になり、そのフォルダの下は全部見える。前提は『対象への書き込み権』と『同じ設定の他人の共有がある』で、既定の設定 (パスワード・期限なし) が一致しやすく、画面から普通に作るだけで起きる。high は妥当。

元の候補: SHARE-1

### SC-4 公開ページのパスワード入力画面が、要求のパスを逃がさずにインラインのスクリプトへ埋め込み、CSP なしでアプリのオリジンから返す

- 攻撃者: 未認証のインターネット利用者
- 場所: `apps/backend-rs/src/api/pages.rs:371-386`、`apps/backend-rs/src/api/pages.rs:637-720`、`async-setup.sh:3660`

serve_page はパスワード付きの公開ページで Cookie が無いと build_page_password_html(slug, orig.path(), ...) を 401 で返す。この HTML の <script> の中の JavaScript の文字列リテラル (window.location.href = '{return_path}') に、要求のパス (OriginalUri の path) をエスケープせずに format! で入れている。応答は Response::builder() で組み、guard_user_content も CSP も付けない。

影響: パスワード付きの公開ページの下を指す細工した URL を開き、そのページの正しいパスワードを入れた利用者のブラウザーで、アプリのオリジンのスクリプトとして任意の処理が動く (開いただけでは動かない。検証を参照)。攻撃者が自分で作ったページなら、パスワードを相手に教えて開かせられる。セッション Cookie は HttpOnly でも、同じオリジンからの API 呼び出しには付くので、その利用者の権限でファイルの読み書きや設定の変更ができる。

検証 (候補との違いあり): 手でも確かめた。serve_page は ensure_page_authorized が 401 を返すと build_page_password_html(slug, orig.path(), …) を Response::builder で返し、CSP を付けない。テンプレートの window.location.href = '{return_path}' は format! のそのままの差し込み。orig.path() はパーセント復号前の生のパスで、http 1.4.0 の PathAndQuery の許可表は 0x24..=0x3B を通すので単引用符 (0x27) は生のまま届く (ブラウザーもパスの単引用符を符号化しない)。Caddy の security_headers は nosniff・Referrer-Policy・X-Frame-Options・Permissions-Policy (・HSTS) だけで CSP を足さず、SPA の CSP は frontend_handle にしか付かない。公開ページの発行は allow_publishing の既定 true で、一般ユーザーが自分のファイルで作れる。 / 欠陥そのものは主張どおり: build_page_password_html は orig.path() (生のパス。百分率の復号もエスケープもなし) を script の中の単引用符の文字列に format! で入れ、401 の応答は Response::builder() で組まれ guard_user_content も CSP も付かない (published_file_builder は 200 の経路だけ)。バックエンドに CSP を足す層は無く (grep で CONTENT_SECURITY_POLICY は shares.rs の /share・system.rs の cool.html・files.rs の guard だけ)、Caddy の /pages の handle も CSP を付けない。単引用符は WHATWG のパスの符号化の集合に入らず、http クレートのパスの解析 (sub-delims) も Go の EscapedPath (validEncoded が ' ( ) を許す) も生のまま通すので、文字列から抜けられる。サービスワーカーは無い (フロントに登録なし)。slug は [A-Za-z0-9._-] と get_page の一致で縛られるが、注入はその後ろの段で足りる。一般ユーザーは自分のファイルにパスワード付きで発行できる (既定で発行は有効)。主張と違う点: 『細工した URL を開いたブラウザーで任意の処理が動く』は言い過ぎで、注入の位置が submit() の本体の中なので、動くのは被害者がそのページの正しいパスワードを入れて解錠したときだけ。そのときはアプリのオリジンで CSP なしに動くので、セッション Cookie 付きの同一オリジンの API 呼び出し (refuse_cross_site_change も同一オリジンなので通る) ができ、影響の大きさは主張どおり。既に Cookie を持つ人には 401 が出ないので当たらない。

severity の見直し (critical → high): 注入したコードは submit() の中 (try の中、if (!res.ok) return の後) でしか動かない。ブラウザーはパスの { } < > " ` 空白を百分率符号化するので関数の外にも script 要素の外にも出られず、被害者がその画面で正しいパスワードを送り verify が成功したときだけ動く。開いただけでは動かないので、利用者の操作 (パスワードの入力) を前提とする high とした。攻撃者が自分で作ったページならパスワードを相手に教えられるので、前提は現実的。

元の候補: SHARE-2

### SC-5 公開ページの配信がファイルを丸ごとメモリに読んでから返し、大きさの上限も同時実行の上限も無い

- 攻撃者: 未認証のインターネット利用者
- 場所: `apps/backend-rs/src/api/pages.rs:437-450`、`apps/backend-rs/src/api/pages.rs:518-529`

serve_page は index とファイルの本体を tokio::fs::read(path) で全部 Vec に読み、Body::from(bytes) で返す。大きさの検査・ストリーム化・Range 対応・同時に読む本数の制限が無い。

影響: 公開したフォルダに大きなファイル (動画やディスクイメージなど) が 1 つあれば、誰でもそれへの要求を並べて root の rag-backend のメモリを使い切らせられる (Web API・WebDAV・FUSE が同じプロセス)。前提は大きなファイルを含む公開ページがあることだけ。

検証: 主張どおり。serve_page は大きさを見ずにファイル全体を Vec に読み、Range もストリームも無い。バックエンドに ConcurrencyLimit・Timeout・load_shed の層は無く (grep で該当なし)、Caddy にも接続数や回数の制限は無い。パスワードの無い公開ページは誰でも引ける (パスワード付きは Cookie の後なので、知らない人は 401 で止まる)。fs バックエンドのプール外は get_read_path が None で 404 になるので、対象はプールの中のファイル。severity だけ上げた。

severity の見直し (medium → high): 公開ページの URL を知る未認証の人が、root の rag-backend (Web・WebDAV・FUSE) をメモリ不足で落とせる。基準の『未認証でサービスを落とせる』に当たる。前提 (大きめのファイルを含む公開ページ) は珍しくない: 数 MB の画像でも、応答を読まずに接続を開いたままにすれば Vec が送り終わるまで残るので本数で積める。

元の候補: SHARE-3

## medium

### SC-6 無認証モードでは Host を確かめないので、DNS リバインディングで別サイトのページが同一オリジンになり、SR-87 の検査を通って管理者として API を読み書きできる

- 攻撃者: 未認証のインターネット利用者 (無認証モードの運用者が攻撃者のページを開く)
- 場所: `apps/backend-rs/src/api/mod.rs:1571`、`apps/backend-rs/src/api/mod.rs:1599`、`apps/backend-rs/src/api/util.rs:600`、`apps/backend-rs/src/api/util.rs:627`、`apps/backend-rs/src/api/util.rs:642`、`async-setup.sh:3901`
- 既知: SR-87 の修正の範囲の外に残っていた

無認証モードの分岐 (mod.rs:1571〜) は資格を見ずに全要求を FS_NO_AUTH_UID (管理者) とし、守りは refuse_cross_site_change (SR-87) だけ。その判定の origin_is_this_site は Origin を要求自身の Host / X-Forwarded-Host と比べて一致すれば通すが、Host 自体がこのサイトの名前かは見ない (APP_PUBLIC_URL との一致は通す側の条件で、外れても断らない)。Caddy のサイトは `http://:${APP_SERVICE_PORT}` でどの Host でも受け、X-Forwarded-Host に要求の Host をそのまま入れる。GET は SR-87 の対象外。

影響: 無認証モードの運用者が攻撃者のページを開いている間に、そのページが運用者のブラウザ経由で全ファイルの読み出し (応答も読める)・アップロード・削除・設定の変更 (PATCH /config で auth の切り替えも) を管理者として行える。警告文が勧める FS_API_BIND_HOST=127.0.0.1 でも、ブラウザが 127.0.0.1 に届けば成り立つ。SR-87 で無認証の分岐に掛けた「どのサイトのページからも管理者として POST できる」の修正が、この経路では効かない。

検証: 結論は主張どおりだが、根拠の 1 点が違う。Caddy は X-Forwarded-Host を要求の Host にせず、バックエンドへの経路 (cool.html を除く) で APP_PUBLIC_URL のホスト:ポートに固定して書く (async-setup.sh:3739)。それでも検査は通る: (1) origin_is_this_site (util.rs:627) は X-Forwarded-Host と Host のどちらかと Origin が合えば通し、Caddy の reverse_proxy は Host を既定で書き換えずに渡すので、ブラウザが付けた Host (向け直したドメイン) と Origin が一致する。(2) それより先に、request_is_from_this_site (util.rs:641) は `Sec-Fetch-Site: same-origin` だけで通し、DNS の向け直しでページと API がブラウザから見て同一オリジンになればブラウザ自身がそう付ける。なので Host 側の照合を外しても塞がらず、Host の許可リストが要る。GET・HEAD は refuse_cross_site_change の対象外 (mod.rs:1444) で、無認証の分岐 (mod.rs:1571〜1606) は資格を見ずに FS_NO_AUTH_UID (is_operator で管理者) を付けるので、読み出しはそもそも検査が無い。Caddy のサイトは `http://:${APP_SERVICE_PORT}` (async-setup.sh:3901) でどの Host でも受け、バックエンドにも Host の許可リストは無い (grep で allowed_hosts 等なし。HOST を読むのは origin の照合と URL の組み立てだけ)。既定の待ち受け: LXD の proxy がホストの PUBLIC_BIND_ADDRESS (既定 100.89.33.65、Tailscale の CGNAT の範囲) の 28080 で受けてコンテナの Caddy へ渡し、バックエンドはコンテナ内の 127.0.0.1 (FS_API_BIND_HOST 既定) で待つ。無認証モードは既定ではない: settings_table の FS_AUTH_ENABLED の既定は true で、説明は「false は開発用」(async-setup.sh:226)。バックエンドは未設定なら無認証になる (PA-15 の仕様) が、セットアップは true を書く。dev は prs のとおり FS_AUTH_ENABLED=false で動いている。前提 (ブラウザの挙動): 運用者のブラウザが、公開のアドレスから読み込んだページから、DNS の向け直しで同じ名前のまま私的なアドレス (100.64.0.0/10・RFC1918・ループバック) へ要求を出せること。Chrome の Private/Local Network Access は公開→私的の要求を許可のプロンプトで止める設計で、効く版・範囲は静的には確かめていない。Firefox と Safari には同じ仕組みが無い (finder の未確認の点のとおり)。severity: 無認証モード (既定でない開発用の構成) と、運用者が攻撃者のページを開いていること、ブラウザの前提が要るので medium のまま。成り立てば影響は管理者としての全読み書き。SR-87 の不完全という分類は妥当 (SR-87 は無認証の分岐に掛けたが、同一オリジンに化ける経路は想定していない)。

元の候補: AUTH-6

### SC-7 SQLite のプレビューは値の長さとメモリに上限を掛けず、文字列のセルを丸ごと写して返すので、小さな細工した .db のプレビュー (共有リンクからも) で root のバックエンドに数 GB を確保させられる

- 攻撃者: 一般ユーザー / 細工したファイルを置く人 / 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/db.rs:51-63`、`apps/backend-rs/src/api/db.rs:74-103`、`apps/backend-rs/src/api/db.rs:121-126`、`apps/backend-rs/src/api/db.rs:162-216`、`apps/backend-rs/src/api/mod.rs:694-701`、`apps/backend-rs/src/api/shares.rs:3989-4012`、`apps/backend-rs/Cargo.toml:40`
- 関係: remaining.md 39 は C の解析器のメモリ安全とプロセスの外へ出す方針。ここは解析器の欠陥を前提にしない上限の設定の欠如

open_user_database_readonly は READ_ONLY・immutable・mode=ro で開くだけで、sqlite3_limit (SQLITE_LIMIT_LENGTH・SQLITE_LIMIT_COLUMN)・ヒープの上限・SQLITE_DBCONFIG_DEFENSIVE・trusted_schema=OFF のどれも設定しない (src 全体に set_limit・trusted_schema の呼び出しは無い)。read_table は表を確かめた後に SELECT * FROM <表> LIMIT 100 を走らせ、Text の値を String::from_utf8_lossy(t).into_owned() で丸ごと写して JSON にする (Blob は長さだけ)。行数は 100 で切るが、列数 (既定の上限 2000) と 1 値の長さ (既定の上限 1e9 バイト) と応答全体の大きさには上限が無い。同時実行の上限も無い (spawn_blocking を要求ごとに 1 本)。

影響: 細工した .db を置いた一般ユーザー (自分で開く、共有リンクを配る、他人が共有フォルダで開く) が、1 要求で SQLite の値・Rust の写し・JSON の直列化の 3 重に GB 単位の確保を root のバックエンドにさせられる。並列の要求で OOM になり、Web API・WebDAV・FUSE・SMB の裏が同時に止まる。解析器の脆弱性は前提にしない (SQLite の仕様どおりの動き)。

検証: db.rs の他の点は問題なし: check_visible の後に local_read で開いた記述子 (fs は /proc/<pid>/fd/N、object はプールのパス) を開き、見えない uuid は 404。表の名前は table_names に含まれるかを確かめてから二重引用で埋める。実行する SQL は固定の 2 文だけで、利用者の SQL・ATTACH・PRAGMA は受け付けない。load_extension() は SQLITE_ENABLE_LOAD_EXTENSION=1 で組み込まれているが、enable_load_extension を呼ぶ箇所が無いので SQL からは使えない。immutable なので -wal/-journal を読まず、ロックも書き込みもしない。2 つの文は並べ替えも一時表も要らないので、一時ファイルは作られない (作られても SQLite は O_EXCL で作ってすぐ消し、UMask=0077 の下で 0600)。fs バックエンドの FIFO で open_local が止まる件は SC-11 と同じ根 (resolve_visible_db_path も async fn の中で local_read を呼ぶ)。

元の候補: FILES-DB-1

### SC-8 共同編集のセッションは開くときだけ大きさ (FS_EDITOR_COLLAB_MAX_BYTES) を見て、その後の doc_update と保存の merge による文書の成長に上限が無いので、自分のファイルに書ける利用者がバックエンドのメモリを使い切れる

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/editor_collab.rs:350`、`apps/backend-rs/src/api/editor_collab.rs:606`、`apps/backend-rs/src/api/editor_collab.rs:650`、`apps/backend-rs/src/api/editor_collab.rs:515`、`apps/backend-rs/src/api/editor_collab.rs:1124`、`apps/backend-rs/src/api/editor_collab.rs:1203`

collab_max_bytes は load_text_content (開くとき・外の書き込みの取り込み) で inode.size を見るだけ。apply_doc_updates と merge_client_state は受けた Yjs の更新を検査なしに Y.Doc に適用し、適用後の文書の大きさ・セッションの合計・更新の頻度のどれも数えない。1 通は 16 MiB (EDITOR_WS_MAX_MESSAGE_BYTES) まで、通数の上限は無い。更新は broadcast にも積まれ (容量 512 件)、Sync の要求のたびに build_snapshot が文書全体を encode_state_as_update_v1 と base64 で 2 重に作る。

影響: 認証済みの一般ユーザー 1 人が、自分のファイルの共同編集の接続から 16 MiB の更新を続けて送る (と Sync を繰り返す) だけで、root のバックエンドのメモリが尽きて OOM で落ちる。Web API・WebDAV・FUSE・SMB の裏が同時に止まる。

検証: 主張どおり。collab_max_bytes を見るのは load_text_content (inode.size) だけ。apply_doc_updates は base64 を復号して Update::decode_v1 → apply_update するだけで、適用後の文書の大きさも通数も数えない。merge_client_state も同じ (保存の本文は 4×collab_max_bytes まで)。WebSocket は 1 通 16 MiB の上限だけで通数・頻度の上限は無く、Sync ごとに build_snapshot が encode_state_as_update_v1 と base64 で文書全体を 2 重に作る。加えて DocUpdate の base64 文字列は broadcast (容量 512) にそのまま積まれ、読まない受け手がいる間は保持されるので、1 セッションで最大 512×16 MiB まで溜まりうる。接続は自分のファイルへの write_denial が None なら通る。認証済みの一般ユーザーによる DoS なので medium のまま。

元の候補: FILES-3

### SC-9 POST media-metadata/search は offset を全利用者の行で数えてから可視性で絞るので、自分の 1 件を目印にすれば、名前 (フォルダ名を含む)・場所・カメラの一致する他人の非公開のメディアの件数を数えられる

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/media_meta.rs:597`、`apps/backend-rs/src/api/media_meta.rs:619`、`apps/backend-rs/src/stores/media_metadata.rs:719`、`apps/backend-rs/src/stores/media_metadata.rs:755`、`apps/backend-rs/src/stores/media_metadata.rs:783`、`apps/backend-rs/src/stores/media_metadata.rs:876`
- 既知: SR-21 の修正の範囲の外に残っていた

search_media_metadata は MediaMetadataQuery に利用者の offset をそのまま渡し、store の search は ACL の無い SQL の結果を offset+limit 行まで読んで offset 行を飛ばし、その後でハンドラが check_visible で絞る。offset と limit (要求の 4 倍、最大 320) は全利用者の行の単位で進む。q の語は dir_entries の全員の名前 (とその下のすべて)・place_label・full_address・postal_code・カメラ・レンズに LIKE で当たり、並びは captured_at の降順。

影響: 認証済みの一般ユーザーが、任意の語 (例: 他人のフォルダ名やファイル名の一部、住所、病院名、カメラ) に一致する他人の非公開の写真・動画・音声の件数を数えられる。SR-21 と同じ、見えない行の件数の漏れ。

検証: 主張どおり。ハンドラは limit を要求の 4 倍 (最大 320) にし、利用者の offset をそのまま MediaMetadataQuery に入れる。store の search は可視性の条件の無い SQL (dir_entries の全員の名前・named の再帰・place_label/full_address/postal_code/camera/lens の LIKE、captured_at 降順) を offset+limit 行まで集め、skip(offset) してから返す。check_visible はその後のハンドラの filter で、take(requested_limit) するだけ。したがって自分の見える 1 行が現れる offset から、それより前に並ぶ他人の行 (見えないものを含む) の数が分かる。dir_prefixes も resolve_directory で他人のフォルダのパスを解決する。ルートは build_router の media-metadata/search (POST) で層は無い。SR-21 (medium) が photos/assets と photos/search で直した形が、この経路に残っている。medium のまま。

元の候補: FILES-7

### SC-10 公開の写真共有の人物一覧と検索が、要求ごとに共有内の全写真の顔を 1 枚ずつ引く

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/shares.rs:2515-2590`、`apps/backend-rs/src/api/shares.rs:2870-2879`、`apps/backend-rs/src/api/shares.rs:3043-3061`

build_share_person_summaries は共有の範囲の全写真を list_assets_for_index_catalog_visible で読み、写真ごとに list_asset_faces を呼ぶ。search_public_photo_assets と list_public_photo_people は要求のたびにこれを作り直し、件数の上限もキャッシュも無い。検索はさらに埋め込みサーバー (1 スロット) を呼ぶ。

影響: 写真モードの共有リンクを持つ人が、要求をくり返してバックエンドの読み取りと埋め込みサーバーを占有し、ほかの利用者の写真画面・検索・索引を遅らせる。

検証: 主張どおり。どちらのルートも ensure_photo_share_context の後すぐに全写真ぶんの問い合わせを作り直し、キャッシュ・件数の上限・同時実行の上限・回数の制限は無い。検索はさらに埋め込みサーバー (1 スロット) を呼ぶ。severity は上のとおり medium に上げた。

severity の見直し (low → medium): build_share_person_summaries は async のハンドラから spawn_blocking なしで直接呼ばれ、範囲の写真ごとに同期の SQLite (reader、毎回 prepare) を tokio のワーカーの上で走らせる。リンクを持つだけの人が、範囲の大きい写真共有に少数の並列の要求を出すと、ワーカーが全部ふさがり Web API 全体が止まる。落ちはしないが、アカウント不要で全利用者に効くので low より重い。

元の候補: SHARE-8

### SC-11 fs バックエンドは FIFO を通常ファイルとして見せ、root が O_NONBLOCK なしで開くので、Web の非同期ハンドラと FUSE のスレッドが止まる

- 攻撃者: サーバー上のローカルの非特権ユーザー (fs バックエンドのホストのディレクトリに書ける人)
- 場所: `apps/backend-rs/src/storage/local_fs_backend.rs:262-270`、`apps/backend-rs/src/storage/local_fs_backend.rs:714-718`、`apps/backend-rs/src/storage/local_fs_backend.rs:734-747`、`apps/backend-rs/src/storage/local_fs_backend.rs:871-882`、`apps/backend-rs/src/storage/local_fs_backend.rs:146-170`、`apps/backend-rs/src/api/files.rs:1590`、`apps/backend-rs/src/api/webdav.rs:2045`、`apps/backend-rs/src/vfs/fuse.rs:9-18`

file_attr_to_kind はシンボリックリンクとディレクトリ以外をすべて FileKind::File にするので、ホストのディレクトリの FIFO (やデバイス) も通常ファイルとして一覧・stat される。open_local は open_beneath(path, O_RDONLY) で開いてから is_file を確かめ、StorageBackend::open は利用者の O_ACCMODE をそのまま、truncate は O_WRONLY で開く。どれも O_NONBLOCK を付けず、開く前に種類を確かめない (O_PATH で開いて fstat → 通常ファイルだけを /proc/self/fd 経由で開き直す、をしていない)。

影響: そのバックエンドを読める利用者 (や管理者) が FIFO の名前のファイルを開く・プレビューする・WebDAV で GET するたびに、バックエンドの非同期ワーカーか FUSE の読み取りスレッドが無期限に止まる。数回で Web API 全体か /mnt/rag 全体 (全利用者) が応答しなくなる。AI チャットの read_file も同じ口を通る。

検証: 主張どおり。file_attr_to_kind は symlink とディレクトリ以外を全部 File にする。get_inode は O_PATH で開いて fstat するだけなので FIFO も File として一覧・stat される (get_local_path は O_PATH で is_file/is_dir を見るので FIFO は None だが、読み手はそれを使わない)。fs のファイルはプールに無いので local_read は get_read_path が None になり open_local に落ち、open_local は open_beneath(path, O_RDONLY) を O_NONBLOCK なしで開いてから is_file を見る。StorageBackend::open は O_ACCMODE|O_APPEND|O_TRUNC|O_CREAT だけを通すので、呼び手が O_NONBLOCK を付けても落とされる。truncate は O_WRONLY。get_file_content_impl (files.rs:1590) と WebDAV の source_file は async fn の中で local_read を直接呼ぶ (spawn_blocking なし)。FUSE の open は読み取り専用なら reads のレーン (4 本) に載る。FIFO を置けるのは fs バックエンドのホストのディレクトリに書けるローカルの利用者 (FUSE の mknod は fs バックエンドで作れない)。前提が珍しい構成なので medium のまま。

元の候補: STORAGE-1

### SC-12 変換器はすべて同じ uid (rag-convert) で動き、実行後の子孫も残るため、乗っ取られた変換器が同時・後続の他人の変換の作業場所を読み書きできる

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー・変換器
- 場所: `apps/backend-rs/src/common/converter.rs:97`、`apps/backend-rs/src/common/converter.rs:204`、`apps/backend-rs/src/common/converter.rs:328`、`apps/backend-rs/src/common/process.rs:146`、`apps/backend-rs/src/common/process.rs:248`
- 既知: 前回の修正の記録 (security-review-fixes-2026-10-06.md) の「気づいた別の問題」に書かれていた。今のコードでも成り立つ

resolve() は全変換器に同じ Identity::Become{uid,gid} を返し、enter() は setresuid のあとに名前空間も dumpable の制御も入れない (exec で dumpable は 1 に戻る)。作業場所は rag-convert の 0700 で、名前は /proc/<pid>/cwd・environ(HOME) から同じ uid に見える。Workspace::open が確かめるのは『持ち主が rag-convert』だけで、どの変換器が書いたかは区別しない。時間切れの kill は直接の子だけで、子孫や setsid したプロセスはサービスの再起動まで残る。

影響: 細工したファイルで 1 つの変換器が乗っ取られると、その変換と同時か後に走る別の利用者の変換の入力の写しを読め、出力 (高解像度化の結果・キーフレーム・HEIC の PNG・yt-dlp の取得物) を差し替えて、他人のストレージや索引に入れさせられる。残した子孫は以後の変換を待ち受けられる。データディレクトリ・鍵・root には届かない。

検証: 今のコードで成り立つ。identity() は OnceLock でプロセスに 1 つの Identity::Become を返し、全変換器が同じ rag-convert の uid/gid になる。enter() は close_range・setgroups・setresgid・setresuid・NO_NEW_PRIVS だけで、unshare も新しいプロセスグループも無い (crate 全体の grep で unshare/setsid/process_group/killpg/CLONE_NEW は 0 件)。exec 後は real=effective=saved なので dumpable は 1 に戻り、同じ uid のプロセスから /proc/<pid>/cwd・environ(HOME) で他の変換器の作業場所の名前が分かる (rag-backend.service に ProtectProc は無く、あっても同じ uid には効かない)。作業場所は rag-convert の 0700 なので同じ uid は入れる。Workspace::open/read/copy_out は O_NOFOLLOW・通常のファイル・持ち主が identity.owner() であることだけを見るので、同じ uid が書き換えた出力 (output.png、realesrgan の出力、yt-dlp の取得物) はそのまま読み戻される。run は期限で child.kill() (直接の子の pid) だけ、run_blocking も child.kill()/wait() だけで、二重 fork した子孫はユニットの停止 (KillMode の既定 control-group) まで残る。ptrace と pidfd_getfd は yama の設定次第なので数えていない (/proc の cwd と作業場所の読み書きだけで成り立つ)。前提はパーサの任意コード実行なので medium のまま。

元の候補: CONVERT-1

### SC-13 変換器 (rag-convert) にネットワークの制限が無く、ループバックの認証の無いサービスと外部に直接届く

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー・変換器
- 場所: `apps/backend-rs/src/common/converter.rs:204`、`async-setup.sh:4290`、`async-setup.sh:2348`、`async-setup.sh:420`、`apps/backend-rs/src/common/egress_proxy.rs:1`
- 既知: 前回の修正の記録 (security-review-fixes-2026-10-06.md) の「気づいた別の問題」に書かれていた。今のコードでも成り立つ

enter() はネットワークの名前空間を分けず、rag-backend のユニットにも IPAddressDeny や rag-convert の uid に対するファイアウォールの規則が無い。egress_proxy は yt-dlp が自分で開く HTTP(S) の接続だけを検査し、変換器そのものの接続は止めない。

影響: 細工したファイルで乗っ取られた変換器が、ループバックの認証の無いサービス (モデルの削除・取得による DoS、Collabora の変換口) を使え、SC-12 で得た他人のデータを外へ送れる。

検証: 今のコードで成り立つ。enter() と confined_command() に unshare(CLONE_NEWNET) が無く (crate 全体の grep で unshare・CLONE_NEW は 0 件)、rag-backend.service は UMask と FUSE の前後処理だけで IPAddressDeny・PrivateNetwork・RestrictAddressFamilies を持たない (リポジトリ全体の grep で 0 件)。変換器は root の rag-backend の子として同じネットワークの名前空間にいる。ループバックには Ollama (OLLAMA_HOST 既定 127.0.0.1:11434、ユニットに鍵の設定なし) と Collabora (docker の 127.0.0.1:9980 公開、convert-to・adminws などは Caddy の CADDY_BLOCKED_PATHS でだけ塞ぎ、coolwsd は送信元で絞るだけで docker の転送を通ると private に見える) がある。バックエンドの内部 API は ensure_internal_request でトークンが要る。egress_proxy は yt-dlp に --proxy で渡すだけで、変換器の接続そのものは止めない。前提はパーサの任意コード実行なので medium のまま。

元の候補: CONVERT-2

### SC-14 変換器の標準出力・標準エラーを root のバックエンドが上限なしにメモリへ読むので、変換器の側からバックエンドのメモリを使い切らせられる

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー・変換器
- 場所: `apps/backend-rs/src/common/process.rs:123`、`apps/backend-rs/src/common/process.rs:229`、`apps/backend-rs/src/workers/image_upscale_worker.rs:1270`、`apps/backend-rs/src/common/thumbnail.rs:230`、`apps/backend-rs/src/api/photos/preview.rs:1410`、`apps/backend-rs/src/ai_chat/util.rs:401`

process::run と run_blocking は stdout・stderr を read_to_end で Vec に溜め、大きさの上限が無い。高解像度化の stderr も行を String に足し続ける。変換器の出力の大半 (ImageMagick・ffmpeg の image2pipe・rsvg-convert・exiftool の -o -) は標準出力で受け取る。

影響: 細工したファイルで乗っ取られた変換器 (あるいは巨大な画素数の画像を正しく描いた出力) が、root のバックエンドのメモリを使い切らせ、OOM でバックエンド (Web・WebDAV・FUSE・SMB の裏) を落とせる。

検証: 成り立つ。run は read_to_end を Vec::new() に、run_blocking_inner は drain のスレッドで read_to_end を Vec::new() に溜め、どちらも大きさの上限が無い。Converter の run 系 5 つは全部ここに渡すので、変換器の側に別の上限は無い。上限は時間だけ (サムネイル・プレビューは DECODER_LIMIT や SINGLE_FRAME_LIMIT=120 秒) で、その間は書き続けられる。高解像度化は stdout を lines() で、stderr を String に足し続け、840 行の本番の呼び出しには時間の上限も無い (1483 行の timeout はベンチマークだけ)。yt-dlp は command.output() で stdout を丸ごと抱え、時間の上限は無い (kill_on_drop のみ)。別の所での歯止めも探したが無い: rag-backend.service に MemoryMax・MemoryHigh・OOMScoreAdjust は無く、リポジトリに LXD の limits.memory も無い。正しく動く変換器の出力は ImageMagick の policy.xml (area 256MP・width/height 32KP) などで大きさが決まるので、上限なしに膨らむのは変換器が乗っ取られた場合 (パーサの任意コード実行が前提) で、medium のまま。影響はホスト全体のメモリ不足と、OOM killer による root のバックエンドの停止 (Restart=always で 5 秒後に戻る)。

元の候補: CONVERT-3

### SC-15 run_blocking の時間の上限は直接の子しか止めず、子孫がパイプを持つと呼び手が戻らない (soffice の索引で索引ワーカーが止まり続ける)

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/backend-rs/src/common/process.rs:244`、`apps/backend-rs/src/common/process.rs:263`、`apps/backend-rs/src/workers/rag_index_worker/documents.rs:253`、`apps/backend-rs/src/workers/rag_index_worker/documents.rs:312`、`apps/backend-rs/src/workers/rag_index_worker/ingestion.rs:885`

run_blocking_inner は期限で child.kill()・child.wait() をしたあと、stdout・stderr を読むスレッドを join で待つ。読むスレッドは EOF まで終わらないので、パイプを継いだ孫が生きている限り戻らない。kill はプロセスグループに掛けない。

影響: 取り込みの途中で固まる文書 (doc/ppt/xls など) を 1 つ置くと、索引ワーカーの実行スレッドが戻らず、文書の索引が再起動まで止まる。残った soffice.bin が CPU とプロファイルを持ち続け、後の文書の抽出も失敗する。認証済みの利用者による DoS。バックエンドの run_blocking (サムネイル・プレビュー) でも、子孫を作る変換器なら同じく slot ごと止まる。

検証: コードの部分は成り立つ。run_blocking_inner は期限で child.kill() (直接の子の pid への SIGKILL) と wait() のあと、stdout・stderr の drain スレッドを期限なしの join で待つ。drain は read_to_end なので、パイプの書き手を継いだ子孫が 1 つでも生きていれば EOF が来ず戻らない (子が正常に終わっても同じ)。contained() は環境を空にするだけで process_group も setsid も無く (crate 全体の grep で 0 件)、killpg もしない。async の run は timeout が読みも包むので戻る (このずれは run_blocking だけ)。呼び出しの経路: extract_document_text (doc/ppt/xls と is_document_extension の残り) → extract_with_soffice → run_extraction_command → run_blocking、その上は build_document_units → build_document_modality (async の中の同期呼び出し、spawn_blocking なし) → process_ingestion → coordinate_or_finalize で、これは main の runtime.block_on(run()) が直接回す主ループの中にある。なので止まるのは文書の索引だけでなく、主ループ全体 (index・delete・repath のキューの取り出しと段の割り振り)。プロセスは終わらないので Restart=always も効かず、WatchdogSec も無い。テスト (mod.rs:1290) は sleep の直接の子だけを見ていて、子孫は固定していない。soffice が起動スクリプト → oosplash → soffice.bin の形で、oosplash を止めても soffice.bin が stdout を持ったまま残るのは LibreOffice の側の仕組みで、リポジトリのコードからは確かめられない (呼び方は which("soffice") に --headless --convert-to を渡すだけで、-env:UserInstallation も無いことは確かめた)。前提は LibreOffice を固まらせる文書 (任意コード実行ではない) を一般ユーザーが置くことで、認証済みの利用者による DoS なので medium のまま。

元の候補: CONVERT-4

### SC-16 索引ワーカーと whisper サービスが起動する whisper-server は 127.0.0.1 の空きポートで認証なしに待ち受け、同じホストのどのプロセスからも操作できる

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `apps/backend-rs/src/workers/rag_index_worker/whisper.rs:290`、`apps/backend-rs/src/workers/rag_index_worker/whisper.rs:291`

whisper-server を --host 127.0.0.1 --port <空き> で起動し、鍵も UNIX ソケットも使わない。whisper.cpp の server は推論のほかにモデルの読み直しの口も持つ。

影響: ローカルの非特権の利用者や乗っ取られた変換器が、索引中の whisper-server にモデルの差し替えや不正な要求を送り、文字起こしを止める・結果を狂わせる (索引の汚染)。ほかの利用者の音声の結果は要求した側にしか返らないので、読み出しには直結しない。

検証 (候補との違いあり): 核心は成り立つ: whisper-server を -m・--host 127.0.0.1・--port <空き>・-l・-ml・-bs・-t (と -ng) だけで起動し、鍵も UNIX ソケットも無い。主張と違う点: start_server() を呼ぶのは whisper サービス (rag-whisper、rag-ai) の load と transcribe だけで、索引ワーカーは whisper.cpp の CLI (transcribe_media_file) か whisper サービスへの HTTP を使い、whisper-server を起動しない (コードは rag_index_worker/whisper.rs にあるが呼び手は whisper_service.rs)。whisper サービスの server は明示の unload まで常駐するので、待ち受けの時間は長い。届く範囲: rag-whisper のユニットは ai_unit_sandbox_lines (NoNewPrivileges・PrivateTmp・ProtectSystem=strict・ProtectProc=invisible・ReadWritePaths・TemporaryFileSystem) だけで、PrivateNetwork・IPAddressDeny・RestrictAddressFamilies が無い (リポジトリ全体で 0 件)。ProtectProc はユニットの中から見える /proc を絞るだけで、外の利用者からは whisper-server の /proc/<pid>/cmdline (--port の値) もループバックのポートも見える。加えて finder が書いていない点: pick_free_port は 127.0.0.1:0 に bind して番号だけ取り、すぐ閉じる。子が bind するまでの間に別のプロセスがその番号を取ると、子は bind に失敗するが、起動の確認 (331-352 行) は try_wait の直後に GET を送り、2xx か 4xx の応答なら誰の応答でも ready にする。以後の /inference (他の利用者の動画・音声から作った WAV) はその相手に送られ、返った JSON がそのまま文字起こしとして使われる。/load (パスを指定してモデルを読み直す口) が今の whisper.cpp の版にあるかは、版を固定したソースがリポジトリに無いので確かめていない。

severity の見直し (low → medium): finder の挙げた『正規の whisper-server を操作される』に加え、起動側が相手を確かめないので、同じホストのローカルの利用者が先にポートを取ると、他の利用者の音声 (WAV) を受け取り、偽の文字起こしを返せる。攻撃者 7 が利用者の境界を越えるが、ローカルのアカウントと起動の時の競争が要るので medium。

元の候補: CONVERT-5

### SC-17 変換器に rlimit も専用の cgroup も無く、rag-backend と同じ cgroup の上限 (タスク数・メモリ) と同じディスクを使い切れる

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー・変換器
- 場所: `apps/backend-rs/src/common/converter.rs:204`、`apps/backend-rs/src/common/converter.rs:59`、`async-setup.sh:4290`

enter() は setrlimit を呼ばない (RLIMIT_NPROC・RLIMIT_FSIZE・RLIMIT_AS・RLIMIT_CORE のどれも無い)。変換器は rag-backend.service の cgroup の中で動き、ユニットにも TasksMax・MemoryMax の明示が無い。作業場所 /var/lib/rag-convert は root のファイルシステムで、大きさの上限が無い (copy_in の 1 GiB は入れる側だけ)。

影響: 細工したファイルで乗っ取られた変換器が、プロセスを増やして cgroup のタスク数の上限に達し、root のバックエンドがスレッドを作れなくする (Web・FUSE・WebDAV が止まる)、あるいは作業場所でディスクを埋めて metadata.db の書き込みを失敗させる。

検証: 成り立つ。crate の setrlimit/RLIMIT_ は converter.rs:180 の getrlimit(NOFILE) だけで、enter() は RLIMIT_NPROC・FSIZE・AS・CORE のどれも付けない。リポジトリ全体の grep で TasksMax・MemoryMax・Limit*・Delegate・LXD の limits.memory/limits.processes は 0 件で、rag-backend.service はどれも持たない。変換器は rag-backend の子なので同じ cgroup に数えられる。上限はホストの既定 (systemd の DefaultTasksMax=15%、ユニットが継ぐ LimitNPROC) だけで、rag-convert の RLIMIT_NPROC は uid ごとの数なので、継いだ既定値が cgroup の TasksMax を上回れば、変換器の側で cgroup を埋めて root のバックエンドのスレッド作成を失敗させられる (数はホストの pid_max・threads-max 次第で、コードからは決まらない)。作業場所の土台は /var/lib/rag-convert 固定で大きさの上限が無い。RAG_DATA_DIR の既定は空 (LXD のストレージに置く) なので、既定の構成ではデータディレクトリ (metadata.db) と同じファイルシステムになる。copy_in の 1 GiB と Workspace::read/copy_out の cap は読み書きする側の上限で、変換器が書く量は縛らない。ImageMagick の policy.xml の resource (memory・disk など) は正しく動く magick への制限で、乗っ取られた変換器には効かない。前提はパーサの任意コード実行で、影響は DoS なので medium のまま。

元の候補: CONVERT-8

### SC-18 索引ワーカーの子 (pdftotext・soffice・ffmpeg・whisper.cpp) は今も rag-index のまま、書ける HOME (LibreOffice のプロファイル) と作業場所を共有するので、1 つの文書で乗っ取られると以後の他人の文書の抽出に残り続けられる

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/backend-rs/src/workers/rag_index_worker/child.rs:39`、`apps/backend-rs/src/workers/rag_index_worker/documents.rs:88`、`apps/backend-rs/src/workers/rag_index_worker/documents.rs:321`、`apps/backend-rs/src/common/process.rs:61`、`async-setup.sh:4319`
- 既知: 前回の修正の記録 (security-review-fixes-2026-10-06.md) の「気づいた別の問題」に書かれていた。今のコードでも成り立つ

contained() は環境を空にするだけで利用者を替えず、HOME と XDG_ を残す (child_keeps_variable)。soffice には -env:UserInstallation を渡さないので、プロファイルは rag-index の HOME (/var/lib/rag-index、ReadWritePaths) に置かれ、実行をまたいで残る。文書の写しは data/tmp/index の rag-index の持ち物で、子の stdout のパイプも rag-index が作ったもの。親の索引ワーカーは dump 不可 (SR-38) だが、子どうし・後の子は守られない。

影響: 細工した文書で抽出の子が乗っ取られると、HOME のプロファイルや残した子孫を通じて、再起動の後も含め、後から索引される他の利用者の文書を読み、その抽出結果を書き換えて (検索の索引を汚す) 他人の検索結果に混ぜられる。全権のトークンには届かない。

検証: 今のコードで成り立つ。contained() は clear_environment を呼ぶだけで利用者を替えず、process.rs の表は HOME・USER・LOGNAME・TMPDIR と XDG_ の接頭辞を残す。索引ワーカーの ffmpeg は Converter を通るが、rag-index は root でないので resolve() が Identity::Keep を返し rag-index のまま。rag-index は --home-dir /var/lib/rag-index の system user で、ユニットは User=rag-index・ReadWritePaths=/var/lib/rag-index と data/tmp/index・BindPaths で、HOME は再起動をまたいで残る (PrivateTmp で消えるのは /tmp だけ)。soffice の引数は --headless --convert-to txt:Text --outdir <作業場所> <入力> だけで -env:UserInstallation が無いので、プロファイルは HOME の下に置かれ全実行で共有される。文書の写しと抽出の出力は temp_workspace (data/tmp/index/<prefix>-<uuid>) に rag-index の持ち物として置かれ、ワーカーは出力を名前で読む (extract_with_soffice の expected_names と read_dir)。親の索引ワーカーは forbid_inspection で dump 不可 (SR-38) だが、子どうし・後の子は同じ uid で dump 可なので、残った子孫やプロファイルの書き換えから後の文書の写しを読み、出力を差し替えられる。子孫は process_group も killpg も無いので期限でも残る (SC-15)。前提はパーサの任意コード実行なので medium のまま。

元の候補: CONVERT-10

### SC-19 MCP のツールは既定で確認待ちにならず、モデルが決めた引数をそのまま外部の MCP サーバーへ送る

- 攻撃者: プロンプトインジェクション
- 場所: `apps/backend-rs/src/ai_chat/mcp.rs:240-244`、`apps/backend-rs/src/ai_chat/mcp.rs:1080-1098`、`apps/backend-rs/src/ai_chat/mcp.rs:1432-1484`、`apps/backend-rs/src/ai_chat/tools.rs:1025-1031`

McpServerSpec::from_value の require_approval は requireApproval が無ければ false (unwrap_or(false))。call_tool は mapping.require_approval が false なら execute_named_tool を即座に呼ぶ。resource_tools / prompt_tools のメタツール (read_resource の uri、get_prompt の arguments) も同じ既定を継ぐ。

影響: 管理者が MCP サーバー (メール・チャット・チケット・HTTP 取得など) を requireApproval 無しで足すと、読んだファイルや Web の中身に書かれた指示で、モデルが読んだ内容を引数に入れて外部へ送る・外部の状態を変える呼び出しが、利用者のクリック無しに走る。ask モードでも止まらない。

検証: コードは主張どおり。require_approval は requireApproval が無ければ false (mcp.rs:240-244)、call_tool は false なら execute_named_tool を即実行 (1087-1097)、resource/prompt のメタツールも同じフラグを継ぐ。READ_TOOLS (approval.rs:137-151) に mcp__ は無く confirm_reads の行でもカードにならない。general の子は MCP のツールを全部受け取る (subagent.rs:224-226)。登録できるのは管理者だけ: 定義の出所は AI_MCP_CONFIG_JSON / AI_MCP_CONFIG_PATH の env (mcp.rs:820-839) だけで、backend.env (0600 root) に setup が書く (async-setup.sh:386 の既定は {})。Web の設定画面からは変えられない。前回の扱い: plan の『着手前に決めたこと』にも prs の段 3 の『方針の表と違うところ』にも MCP の既定の承認の判断は無い。SR-26・SR-66 は『requireApproval=true で設定していること』を前提に置き、既定値そのものは検討していない (意図的に範囲外にした記録は無く、抜け)。AI_Chat.md は requireApproval=true の挙動と『信頼できる MCP サーバーだけを設定』とだけ書き、既定が確認なしであることも、例示の定義 (requireApproval 無し) がそのまま確認なしになることも書いていない。severity: 既定の構成 ({}) では経路が無く、管理者が送信系のツールを持つ MCP サーバーを requireApproval 無しで足した構成が要る。その構成ではプロンプトインジェクションで承認なしの外部送信 (high の型) になるので、珍しい構成として medium のまま (SR-26 と同じ理屈)。

元の候補: CHAT-1

### SC-20 自動の顔クラスタが利用者をまたぐため、他人が付けた人物名と別名が、自分の写真の顔・人物一覧・検索に出る

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/stores/photo_store/faces.rs:703`、`apps/backend-rs/src/stores/photo_store/faces.rs:721`、`apps/backend-rs/src/stores/photo_store/assets.rs:1138`、`apps/backend-rs/src/stores/photo_store/faces.rs:447`、`apps/backend-rs/src/api/photos/visibility.rs:133`、`apps/backend-rs/src/api/photos/assets.rs:76`
- 既知: 前回の修正の記録 (security-review-fixes-2026-10-06.md) の「気づいた別の問題」に書かれていた。今のコードでも成り立つ

find_or_create_face_cluster は status='active' の全クラスタ (全利用者の写真の顔) と埋め込みを比べ、閾値 0.55 を超えれば既存のクラスタに入れる。所有者で絞る条件が無い。人物 (photo_people) は利用者を持たず、そのクラスタに付いた名前・別名は、クラスタに顔が 1 つでも見える利用者に、そのまま見える。

影響: 利用者 B が自分の非公開の写真で付けた人物名と別名を、同じ人の顔を写した写真を 1 枚上げた利用者 A が読める (顔から名前を引く照会になる)。B の人物の存在と命名は B の非公開の写真から来たメタデータで、利用者の境界を越えて漏れる。

検証: find_or_create_face_cluster の照合 SQL は status と embedding_model だけで全利用者のクラスタを引き、cosine 0.55 以上なら既存のクラスタに入れる (所有者の条件なし)。get_asset は見える写真の list_asset_faces をそのまま返し、asset_face_select_sql は顔ごとにクラスタに付いた人物の person_id と display_name を引く。visible_people / person_has_visible_assets はクラスタに見える顔が 1 つあれば人物を出し、people_as_seen_by は cluster_ids・件数・代表だけを絞って display_name と aliases は触らない。group_listed_for もメンバーが 1 人見えればグループ名を出すので、相手の人物グループの名前も同じ経路で出る。SR-63 のテスト (a_shared_person_is_counted_over_the_photos_the_viewer_sees) は両方の写真に写る人物を両者に見せることを前提にしており、件数を絞る判断はしたが名前を絞る判断の記録は無い。prs の『自動クラスタが利用者をまたぐ』は同じ根で、書き換えの面だけを書いている。

元の候補: OPS-1

### SC-21 写真のプレビューの代わりの置き場 (/tmp/rag_photo_previews・/tmp/rag_photo_heic_high_quality) は名前が決まっていて、既にあるディレクトリの持ち主と種類を確かめずに使う。そのうえ書き込みの一部と配信が symlink を辿るので、先にディレクトリを作ったローカルの利用者が、root による任意のファイルの切り詰め・上書きと、root で読んだファイルの配信を起こせる

- 攻撃者: サーバー上のローカルの非特権ユーザー。読み出しの経路は、その写真を見られるアプリの利用者か共有の受け手と組み合わさるときだけ
- 場所: `apps/backend-rs/src/api/photos/preview.rs:328-352`、`apps/backend-rs/src/api/photos/preview.rs:362-374`、`apps/backend-rs/src/storage/mod.rs:386-424`、`apps/backend-rs/src/storage/local_fs_backend.rs:705-709`、`apps/backend-rs/src/storage/google_drive_backend.rs:912-915`、`apps/backend-rs/src/api/photos/preview.rs:1211`、`apps/backend-rs/src/api/photos/preview.rs:1222`、`apps/backend-rs/src/common/converter.rs:754-766`、`apps/backend-rs/src/api/photos/preview.rs:1279`、`apps/backend-rs/src/api/photos/preview.rs:1292`、`apps/backend-rs/src/api/photos/preview.rs:1307`、`apps/backend-rs/src/api/photos/preview.rs:1362`、`apps/backend-rs/src/api/photos/preview.rs:1144-1152`、`apps/backend-rs/src/api/photos/preview.rs:139-151`、`apps/backend-rs/src/api/photos/preview.rs:441`、`apps/backend-rs/src/api/photos/preview.rs:484`、`apps/backend-rs/src/api/photos/preview.rs:507`、`apps/backend-rs/src/api/photos/preview.rs:189-195`、`apps/backend-rs/src/api/photos/preview.rs:832-849`、`apps/backend-rs/src/workers/photo_preview_worker.rs:540-553`、`apps/backend-rs/src/api/shares.rs:2977-2994`、`apps/backend-rs/src/api/shares.rs:3578`、`apps/backend-rs/src/common/scratch.rs:59-66`、`async-setup.sh:272-273`、`async-setup.sh:4278-4303`
- 既知: SR-16 の修正の範囲の外に残っていた。ユニットのコメントは『/tmp のプレビューのキャッシュも root だけのもの』としているが、ディレクトリが先にある場合を見ていない

(1) 置き場: get_photo_preview_paths / get_photo_heic_high_quality_paths は blob がオンラインのプールにあるときだけプールの下を返し、無いとき (fs バックエンドと Google Drive の写真。読む元は metadata.get_local_path) は fallback_photo_*_base_dir、つまり環境の表 (async-setup.sh:272-273) が既定で入れる /tmp/rag_photo_previews と /tmp/rag_photo_heic_high_quality に落ちる。(2) 作り方: generate_photo_preview_file と ensure_cached_photo_heic_high_quality は std::fs::create_dir_all だけで、既にあるディレクトリの持ち主・モード・symlink でないことを見ない。バックエンドはこのディレクトリを起動時にも構築でも作らず、最初の生成のときに初めて作る。clear_photo_preview_cache / clear_photo_heic_high_quality_cache は remove_dir_all で消すので、キャッシュを捨てるたびにまた無くなる。(3) 書き方: 一時ファイルは create_output (create_new + O_NOFOLLOW + 0600) で作るが、HEIC・JXR・SVG の分岐は、デコードの後で std::fs::write(&temp_path, webp) とパスで開き直す (O_CREAT|O_TRUNC、symlink を辿る)。HEIC の印 (<uuid>.webp.heic-primary-v1) は名前が決まっていて、tokio::fs::write(&marker, b"") で symlink を辿って書く。(4) 配り方: cached_photo_preview_path は path.exists() だけを見て、serve_preview_file は tokio::fs::metadata と File::open でパスを開く (symlink を辿る。持ち主も見ない)。high-quality も同じ。公開共有のプレビューも preview_asset を通る。(5) rag-backend のユニットは root・UMask=0077 で、PrivateTmp が無い (FUSE のマウントを皆に見せるため、名前空間を作らないとユニットのコメントにある)。

影響: fs バックエンドか Google Drive の写真がある構成で、ローカルの非特権ユーザーが: (a) HEIC の写真のプレビューが作り直されるときに、root に任意のファイルを 0 バイトに切り詰めさせる (印のパス)。HEIC・JXR・SVG では、競争に勝てば WebP のバイト列で上書きさせる (中身は選べない。完全性と可用性の侵害で、そのまま root のコード実行にはならない)。(b) 生成済みのプレビューを任意のファイルへの symlink に差し替えて、その写真のプレビューを見る人 (自分がアプリの利用者か共有の受け手なら自分) に、root で読んだ中身を配らせる。/etc/rag-system/backend.env の秘密やメタデータ DB も含む。(c) 他人の写真のプレビューを、自分の選んだ画像に差し替える。プールだけの構成では代わりの置き場は使われず、影響は無い。

検証: 検証役が自分で見つけて確かめたもの (finder の『次に見るべき点』)。コードの事実は全部読んで確かめた。構成の前提 (fs か Drive のバックエンドに写真がある) は、取り込みの経路 (get_local_path を持つバックエンドは local_fs と google_drive、object_storage は委譲) から確かめた。他の固定の /tmp の名前も見た: scratch の rag-system-work は RAG_DATA_DIR があれば使わず、ai_chat の rag_ai_edit_backups はプールが 1 つも無いときだけ使う。どちらも本番の構成では当たらない。

元の候補: OPS-TMP-1, DEPLOY-1

### SC-22 写真検索の語彙の候補は全利用者の写真から上位 300 件を取ってから可視性で絞るため、他人の写真の件数と順位が自分の結果の有無と並びに出る

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/photos/search_unified.rs:466`、`apps/backend-rs/src/api/photos/search_unified.rs:903`、`apps/backend-rs/src/stores/photo_store/search.rs:497`

lexical_candidates は scope を受け取らず、search_fts は photo_search_fts を MATCH して bm25 順に LIMIT 300 (CANDIDATES_PER_RETRIEVER) を返す。CLIP と caption/OCR の検索は uid の ACL で事前に絞る (clip_filter の acl_prefilter、rag_search_photo_scored_uuids) のに、語彙の索引だけは全利用者の写真 (ファイル名・パスの末尾・キャプション・OCR・人物名の文書) で上位を切り、その後 fuse_kept の順位付けと filter_in_fused_order の可視性で絞る。

影響: 呼び手は、自分で置いた写真が語彙の検索で出るか・何位かを見て、ある語を含む他人の写真が多いか (300 件を超えるか) を推し量れる (弱いメタデータの照会)。また他人の写真が多い構成では、自分の写真が名前や OCR の語で見つからなくなる。

検証: lexical_candidates は scope を取らず、search_fts は photo_search_fts を MATCH して bm25 順に LIMIT 300 を返す (コメントに『No visibility filter: the caller intersects』とある)。順位は fuse_kept が見えない候補を含めた位置で作り、filter_in_fused_order で後から絞るので、finder の主張どおり順位と取りこぼしに他人の写真が効く。加えて search_meta.retrievers の lexical は絞る前の件数で、ログイン済みの全利用者に返る (debug=1 の管理者に限るのは debug 欄だけ)。clip と text の件数は uid の ACL で事前に絞った後の数。公開共有の検索 (shares.rs:2916) は search_meta を返さないので、共有の受け手には出ない。

severity の見直し (low → medium): 順位からの推測だけでなく、語彙の候補の件数そのものが応答に出ている。unwrap_retriever が search_meta.retrievers.lexical に kept.len() (全利用者の一致件数、上限 300) を入れ、search_photos の応答 (UnifiedSearchResponse.search_meta) が一般ユーザーにそのまま返す。文書には OCR の文字・動画の書き起こし・キャプション・人物名・ファイル名が入るので、選んだ語を含む他人の写真・動画の件数を直接引ける。SR-21 (next_offset が見えない行を数える、medium) と同じ型。

元の候補: OPS-5

### SC-23 Caddy の @app_page は書き換え前のパスで CSP を外す先を決めるので、/emulatorjs/・/netron/・/libs/scratch/・/lib/v86/ の下の存在しないパスを開くと、try_files の /index.html (アプリ全体) が CSP 無しで配られ、SPA の CSP を URL だけで外せる

- 攻撃者: 細工したファイルを置く人
- 場所: `async-setup.sh:3874`、`async-setup.sh:3878`、`async-setup.sh:3879`、`async-setup.sh:3881`、`apps/frontend-web/src/PrivateAppShell.tsx:30`、`apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx:224`、`apps/backend-rs/src/api/shares.rs:4906`

frontend_handle は try_files {path} /index.html と、@app_page (not path /preview-frame.html /v86.html /lib/v86/* /emulator.html /emulatorjs/* /libs/scratch/* /netron/* /assets/stepImport.worker-*) に対する header を同じ handle に置く。Caddyfile の既定の順では header が try_files (rewrite) より先に走り、header の matcher は書き換え前のパスで評価される。そのため、除外したディレクトリの下の存在しないパスへの要求は、CSP を付けられないまま /index.html に書き換えられ、アプリ全体が CSP 無しで配られる。/assets/stepImport.worker-<存在しない名前> では index.html に STEP の worker の CSP ('unsafe-eval' 付き) が付く。index.html には meta の CSP も無い。

影響: 単独ではスクリプトは動かない。ただ、SPA の CSP (spa-csp-2026-10-05.md) はアプリの DOM への HTML の差し込みをスクリプトの実行にしないための最後の層で、被害者にこのパスと ?file= のリンクを開かせるだけで外せる。メールや HTML のプレビューの srcdoc・foliate の blob: の章 (allow-same-origin allow-scripts) が受け継ぐ CSP も消えるので、Mermaid・DOMPurify・svgSanitize (SC-69) などの掃除のどれか 1 つの抜けが、そのままアプリのオリジンでの XSS (他人のファイルの読み書き) になる。

検証: 本番の frontend_handle は 1 つの handle に root・header @app_page・header /preview-frame.html・header /assets/stepImport.worker-*・try_files {path} /index.html・file_server を置く。Caddyfile の handle の中の指令は既定の順 (文書化された directive order: root → header → … → rewrite・uri・try_files → … → file_server) に並べ替えられ、各指令の matcher はその route に処理が届いた時点で評価される。header は try_files (内部では file matcher + rewrite) より先なので、@app_page・/assets/stepImport.worker-* の判定は書き換え前のパスで行われる。非 defer の header はその場で応答のヘッダに書き込むので、後の rewrite は判定を変えない。結果: /emulatorjs/・/lib/v86/・/libs/scratch/・/netron/ の下の存在しないパスは CSP 無しで、/assets/stepImport.worker-<存在しない名前> は STEP の worker の CSP ('unsafe-eval' 付き、worker-src 無し) で、どちらも /index.html (アプリ全体) が返る。index.html はスクリプトを絶対パス (/theme-init.js・/assets/…) で読み、meta の CSP を持たない。SPA は未知の先頭セグメントをエクスプローラーに落とし (PrivateAppShell.tsx:32-35)、?file= でプレビューを開き、以後のタブ移動は pushState なので最初の文書 (CSP 無し) のまま。shares.rs のテストは値の一致と文字列の出現しか見ない。dev の Vite 構成は本番と別で、ここには関係しない (CSP がそもそも無い)。止める処理は見つからなかった。単独ではスクリプトは動かず、DOM への差し込みかサニタイザの抜けがもう 1 つ要るので critical/high ではないが、リンク 1 本で SPA の CSP (spa-csp-2026-10-05.md の最後の層) と、それを受け継ぐ srcdoc・blob: の章の CSP をまとめて外せるので、筋のある多層防御の穴として medium のまま。

元の候補: WEB-7

### SC-24 Ollama (と SearXNG) が認証なしで 127.0.0.1 に待ち、細工したファイルを解析するプロセス (rag-convert・rag-ai) からも管理の API まで届く

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー・変換器
- 場所: `async-setup.sh:420`、`async-setup.sh:3208-3236`、`async-setup.sh:4167-4175`、`async-setup.sh:4288-4307`、`async-setup.sh:2326-2331`、`async-setup.sh:3630-3641`
- 既知: 前回の修正の記録 (security-review-fixes-2026-10-06.md) の「気づいた別の問題」に書かれていた。今のコードでも成り立つ

ollama.service は OLLAMA_HOST=127.0.0.1:11434 で待つが、Ollama は自分では認証しない (docs/setup.md もそう書く)。SearXNG も 127.0.0.1:8080 で認証なし。rag-ai / rag-index のユニット (ai_unit_sandbox_lines) にも rag-backend にも IPAddressDeny=・RestrictAddressFamilies= が無く、バックエンドが起動する変換器 (rag-convert) もバックエンドのネットワークをそのまま持つ。AI ゲートウェイは FS_AI_INTERNAL_API_TOKEN さえあれば /ollama/* を丸ごと (pull・create・delete・copy を含めて) 中継する。

影響: 細工したファイルで変換器か AI サービスを乗っ取れば、Ollama のモデルを消す・取り替える (同じ名前で TEMPLATE / SYSTEM を書き換えたモデルを作る) ことができ、全利用者のチャットとキャプションに攻撃者の指示が入る (モデルの段のプロンプトインジェクション)。AI ノードを使う構成では、メインノードの rag-ai から盗んだ AI 用のトークンで、ゲートウェイ越しに AI ノードの Ollama も同じく書き換えられる。SearXNG は外向きの検索の踏み台になる。

検証: コードの事実は主張どおり。ollama.service と override.conf は OLLAMA_HOST・OLLAMA_MODELS・OLLAMA_NO_CLOUD だけで、前に認証を置かない (Ollama が自分で鍵を持たないのは外の知識)。ai_unit_sandbox_lines にネットワークの指定は無い (リポジトリ全体で IPAddressDeny・RestrictAddressFamilies・PrivateNetwork は 0 件)。AI ゲートウェイ (AI ノードでは常に有効、847。メインノードでは AI_GATEWAY_ENABLED で任意) は PUBLIC_BIND_ADDRESS の AI_GATEWAY_PORT に公開され (4545-4546)、route の中で /healthz の後に X-Internal-Token の完全一致 (rand_b64 なので * の前方・後方一致は起きない) を見て、通った要求を handle_path /ollama/* で丸ごと中継する。経路の絞りは無く、/api/delete・/api/create・/api/copy・/api/push も通る。トークンを持つのは表の cbaiw (445): メインノードの backend・index-worker・ai-worker・whisper の env。SC-13 との切り分け: 変換器から 127.0.0.1:11434 に届く部分は SC-13 と同じ根。この候補で別に残るのは (1) サービスの側に認証が無いので、細工したファイルを扱う rag-index・rag-ai (どちらもバックエンドの内部 API などのためにループバックが要る) からも管理の API に届くこと、(2) ゲートウェイがトークンさえあれば管理の経路まで中継するので、メインノードの rag-index / rag-ai が乗っ取られると AI ノードの Ollama のモデルを消す・別名で取り込んで既存の名前に copy する・create で SYSTEM を差し替える、までできること。前提はパーサの任意コード実行なので medium のまま。finder の直し方の注意: rag-ai / rag-index は 127.0.0.1 のバックエンド・Qdrant・埋め込みに繋ぐので IPAddressDeny / IPAddressAllow (アドレス単位) では 11434 だけを塞げない。また backend と index worker は /api/pull を使う (model_pull.rs:109、ollama.rs:107) ので、ゲートウェイの許可一覧から pull を外すと AI ノードでの自動 pull が壊れる。SearXNG は 127.0.0.1 の公開で認証なしだが、届く者は外に直接も出られる (SC-13) ので、足す影響は小さい。

元の候補: DEPLOY-3

### SC-25 Ollama は利用者がアップロードした画像をそのまま解析するのに、ユニットに rag-ai と同じ分離が無い

- 攻撃者: 細工したファイルを置く人
- 場所: `async-setup.sh:3208-3236`、`async-setup.sh:4066-4083`、`apps/backend-rs/src/ai_chat/fs_helpers.rs:1112-1133`
- 既知: SR-16 の修正の範囲の外に残っていた

ollama.service は User=ollama と PATH だけで、NoNewPrivileges・PrivateTmp・ProtectSystem・ProtectProc・ReadWritePaths のどれも無い (rag-ai / rag-index のユニットには ai_unit_sandbox_lines で付けている)。データディレクトリの一番上の ACL は ollama にだけ x を与える。チャットの read 系の道具は、画像ファイルの元のバイト (AI_CHAT_DIRECT_IMAGE_MAX_BYTES、既定 20 MiB まで) を base64 のまま LLM へ添付するので、Ollama (llama.cpp の画像の復号) が利用者のファイルを直接解析する。

影響: 細工した画像を置き、誰かのチャット (かプロンプトインジェクションで動くチャット) にそれを読ませて Ollama の復号の欠陥を突けば、ollama の uid で動ける。Ollama は全利用者のチャットの本文とファイルの抜粋を受け取るので、ほかの利用者の会話を読み、応答を書き換えられる。モデルの置き場に書けるのでモデルの差し替えも残せ、共有の /tmp (SC-21) を足場にバックエンドの root へも進める。

検証: Ollama のユニットはこのリポジトリが書く (SR-80 で install.sh をやめ、install_ollama が /etc/systemd/system/ollama.service と override.conf を自分で書く、3207-3236)。中身は User=ollama・PATH と、OLLAMA_HOST・OLLAMA_MODELS・OLLAMA_NO_CLOUD だけで、ai_unit_sandbox_lines (NoNewPrivileges・PrivateTmp・ProtectSystem=strict・ProtectProc=invisible・ReadWritePaths) を使っていない。SR-16 の記録 (prs:442) も rag-ai と rag-index のユニットだけを扱い、ollama は ACL の x を残す対象としてしか出てこない。チャットが Ollama に送るもの: analyze_original_file は画像の拡張子なら read_capped の元のバイト (既定 20 MiB まで) を縮小も再符号化もせずに base64 で llm_images に入れ、直接添付しないときも analyze_image_with_ollama が元のバイトを images に入れる。よって利用者が置いた画像のバイト列を Ollama が復号する。ollama の uid が乗っ取られたときに分離が無いことで足されるのは、root のバックエンドと /tmp を共有すること (SC-21 の足場になる)・ProtectSystem が無く他人の書けない所以外へも書けること・ほかのプロセスの /proc が見えること。データディレクトリは一番上が ollama に x だけで、files/・metadata/ などは root の 0700 (2228-2229) なので、利用者のファイルそのものには届かない。チャットの本文を読む・応答を変えるのは Ollama の役目そのものなので、分離を足しても防げない (影響の主張のうちこの部分は分離の欠如の結果ではない)。前提は Ollama の画像の復号器の任意コード実行 (この版のモデルが Go の image で復号するか llama.cpp の C の復号器を通るかは確かめていない) なので medium のまま。

元の候補: DEPLOY-7

## low

### SC-26 ログアウト・フロントチャネルログアウト・期限切れでセッションの行が消えても、開いたままの共同編集の WebSocket と SSE は動き続ける

- 攻撃者: 一般ユーザー (他人のセッション Cookie の写しを持つ者。SR-48 と同じ前提)
- 場所: `apps/backend-rs/src/api/mod.rs:1652`、`apps/backend-rs/src/api/editor_collab.rs:1036`、`apps/backend-rs/src/api/editor_collab.rs:1205`、`apps/backend-rs/src/api/system.rs:68`、`apps/backend-rs/src/api/photos/events.rs:7`、`apps/backend-rs/src/api/auth.rs:941`、`apps/backend-rs/src/api/auth.rs:978`
- 既知: SR-48 の修正の範囲の外に残っていた

セッションの行の検査 (auth::resolve_session) は auth_middleware が要求の始まりに 1 回するだけで、長く開く接続 (共同編集の WebSocket と、終わりの無い SSE: fs/events・photos/events・files/:uuid/summary/events・logs/events) はその後セッションを引き直さない。共同編集の 60 秒ごとの見直し (still_writable) も uid の ACL だけを見て、セッションの行が残っているかは見ない。ログアウトの側にも、その uid やセッションの接続を閉じる仕組みが無い。

影響: 盗まれた Cookie をログアウト (SR-48 の修正) で失効させても、それ以前に開かれた接続は残り、被害者が書けるテキストファイルの読み書き (共同編集) と、被害者に見えるファイルの作成・変更・名前の事件の受信が、接続が切れるまで続く。SR-48 の「ログアウトで全部の写しが止まる」が長い接続には効かない。

検証: 主張どおり。resolve_session (auth.rs:272) を呼ぶのは auth_middleware (mod.rs:1652) の要求の始まり 1 回だけ。共同編集は 60 秒ごと (ACCESS_RECHECK_INTERVAL) に still_writable を見るが、中身は check_writable(inode, uid) で、セッションの行は見ない。fs/events・photos/events・summary/events は事件ごとに可視性 (と is_admin_uid) を見直すが、これも uid の権限だけ。logs/events と tasks/events は何も見直さない。logout_handler と frontchannel_logout_handler は行の削除と oidc_admin_uids.revoke だけで、event_tx や編集セッションに閉じる合図を流さない (revoke で管理者の素通しは次の事件から外れるが、利用者自身の権限で見える・書けるものは続く)。SSE には寿命の上限が無く (Sse::new(..).keep_alive のみ、バックエンドに TimeoutLayer なし、Caddy の reverse_proxy にも stream_timeout なし)、攻撃者が自分のクライアントで張る限り切れない。SR-48 の範囲との関係: 元の SR-48 (調査の本文) は「Cookie がサーバー側で失効しない」だけを挙げ、修正 (8463ec0c) もセッションの Cookie の引き直しに閉じている。長い接続を範囲外にした記述は prs にも plan にも無いので、意図した除外ではなく抜け。前提は SR-48 と同じ (Cookie の写し) に加えて、ログアウトより前に接続を張っておくこと。SC-26 (管理者の流れ 2 本が管理者かどうかを接続時に 1 回だけ決める) は同じ根 (長く開く接続が接続時の認可の写しを持ち続ける) なので、ここにまとめた。

元の候補: AUTH-2, AUTH-1

### SC-27 セッションから発行した WOPI のアクセストークンがセッションに結び付かず、ログアウトで行を消しても 8 時間そのファイルを読み書きできる

- 攻撃者: 一般ユーザー (他人のセッション Cookie の写しを持つ者。SR-48 と同じ前提)
- 場所: `apps/backend-rs/src/api/wopi.rs:39`、`apps/backend-rs/src/api/wopi.rs:154`、`apps/backend-rs/src/api/wopi.rs:201`、`apps/backend-rs/src/api/wopi.rs:215`、`apps/backend-rs/src/api/mod.rs:1644`、`apps/backend-rs/src/api/auth.rs:941`
- 既知: SR-48 の修正の範囲の外に残っていた

issue_wopi_token は JWT (HS256) に sub=uid・uuid・exp (既定 8 時間) だけを入れ、発行したセッションの id を持たない。/api/wopi/* は auth_middleware の認証を通らず (mod.rs:1644)、validate_wopi_token は署名と exp と uuid だけで uid を返す。ログアウト (行の削除) も FS_SESSION_GENERATION の変更も、発行済みの WOPI トークンを止めない。

影響: 盗んだ Cookie で、被害者に見えるファイルごとに WOPI トークンを先に発行しておけば、被害者がログアウトして Cookie を失効させた後も、最大 8 時間 (FS_WOPI_TOKEN_TTL_SECONDS) そのファイルを被害者として読み (GetFile)・書き換え (PutFile) られる。SR-48 の「ログアウトで全部の写しが止まる」が WOPI には届かない。

検証: 主張どおり。issue_token の claims は {sub, uuid, exp} だけで、発行したセッションを指すものが無い。/api/wopi/* は auth_middleware で素通し (mod.rs:1644) で、validate_wopi_token は署名・exp・uuid の一致を見て sub を uid にするだけ。CheckFileInfo/GetFile は check_visible、PutFile は check_writable をその uid で見るので、利用者の権限の範囲に限られる。/api/wopi は Caddy で公開の経路に入っている (async-setup.sh:3651 の上限の行) ので、トークンはどこからでも使える。ログアウト (auth.rs:941) は行の削除と付与の revoke だけで、WOPI の失効表や世代は無い。TTL は FS_WOPI_TOKEN_TTL_SECONDS (既定 8 時間、wopi.rs:123)。SR-48 との関係: 元の SR-48 は Cookie のセッションの失効だけを挙げ、修正も Cookie の行に閉じている。WOPI のトークンを範囲外にした記述は prs・plan に無く、抜け。SC-26 (長い接続) とは「セッションから派生した資格がログアウトより長生きする」点で近いが、派生物が署名付きの持参トークンで、直す場所 (トークンの claims と WOPI の検証) が別なので分けた。前提は SR-48 と同じ (Cookie の写し) で、被害者に見えるファイルに限られるので low のまま。

元の候補: AUTH-3

### SC-28 WebDAV の送信元ごとの失敗の予算が、どの利用者名の成功でも消えるので、アカウントを 1 つ持つ者は自分の資格で数を戻しながら全員にパスワードを試せる

- 攻撃者: 一般ユーザー (自分のアカウントを持つ者)
- 場所: `apps/backend-rs/src/api/mod.rs:1267`、`apps/backend-rs/src/api/mod.rs:1287`、`apps/backend-rs/src/api/mod.rs:1250`、`apps/backend-rs/src/api/smb.rs:228`
- 既知: SR-9 の修正の範囲の外に残っていた

webdav_login_with は成功したとき clear_password_attempts(&client_key) で送信元の失敗の数を消す。消す条件は「この送信元からの何らかの成功」で、失敗した利用者名との関係を見ない。成功はキャッシュ (authenticate_webdav_with_authentik) からでも数えるので、LDAP に行かずに何度でも起こせる。smb::enable (自分のパスワードの確認) も同じ関数を通り、同じ送信元の数を消す。

影響: 送信元ごとの予算 (10 回/5 分、SR-9) は、1 人の推測者が多数の利用者名にパスワードを撒く (スプレー) 速さを抑えるためのものだが、自分の正しい資格を 9 回ごとに挟めば効かない。推測の速さは名前ごとの予算だけで決まり、利用者 N 人に対して 5 分に 30×N 回まで、SSO のパスワードをオンラインで試せる。

検証: コードの事実は主張どおり。webdav_login_with は成功 (Ok) のとき clear_password_attempts(&client_key) で `webdav-client:{client}` を消し、鍵に利用者名を含まない。成功はキャッシュ (authenticate_webdav_with_authentik、既定 60 秒) からも返るので LDAP に行かない。smb::enable も同じ関数を client_ip の値で通り、同じ名前空間の送信元の数を消す。テスト (mod.rs:2473) は「成功で送信元の数が消える (名前の数は消えない)」を固定しており、prs の SR-9 の行にも「成功は送信元の数を消す」とあるので、消すこと自体は意図した設計 (NAT の後ろの正しい利用者のため)。抜けているのは「別の利用者名の成功でも消える」点の考慮。影響の評価: 送信元の予算は複数のアドレスを持つ推測者にはもともと効かず、コードのコメント (mod.rs:1243-1246) も分散した推測の上限は名前ごとの 30 回/5 分だとしている。この候補で変わるのは、1 つのアドレスとアカウント 1 つで、名前ごとの上限いっぱいまで撒けるようになる点だけ。前提に一般ユーザーのアカウントが要るので low のまま。SR-9 の不完全という分類は妥当。

元の候補: AUTH-4

### SC-29 ログアウトが GET で、どのサイトのページからのトップレベルの遷移でも利用者をアプリと IdP の両方からログアウトさせられる (ログアウト CSRF)

- 攻撃者: 未認証のインターネット利用者 (利用者にリンクを開かせる)
- 場所: `apps/backend-rs/src/api/mod.rs:983`、`apps/backend-rs/src/api/mod.rs:1644`、`apps/backend-rs/src/api/auth.rs:941`、`apps/frontend-web/src/components/UserProvider.tsx:18`

/api/auth/logout は get(auth::logout_handler) で、auth_middleware は /api/auth/ を素通しにする (refuse_cross_site_change は GET を見ない)。logout_handler は Origin・Sec-Fetch-Site・CSRF トークンを見ずに、セッションの行を消し、管理者の付与を revoke し、Cookie の id_token を id_token_hint にして IdP の end_session へリダイレクトする。

影響: 別サイトのページやメールのリンク 1 つで、利用者のアプリのセッションが消え、id_token_hint 付きで IdP のセッションも終わる (Authentik の invalidation フローの設定次第)。書きかけの共同編集や実行中のチャットが中断される。権限の境界は越えない迷惑行為。

検証: 主張どおり。/api/auth/logout は get(auth::logout_handler) で、auth_middleware は /api/auth/ を素通しにし (mod.rs:1644)、refuse_cross_site_change は GET を見ない。logout_handler は Origin・Sec-Fetch-Site を見ずに行を消し、付与を revoke し、id_token_hint 付きで IdP の end_session へリダイレクトする。SameSite=Lax の Cookie は別サイトからのトップレベルの GET の遷移に付くので、別サイトのページの遷移 1 回でアプリのセッションが終わる。フロントは window.location.href での遷移なので GET である必要は無い。prs・remaining.md に既知の記載は無い。補足 (fix に関わる): /api/auth/frontchannel-logout も GET で、届いた Cookie の行を消す (auth.rs:984-988)。同じくトップレベルの遷移なら Lax の Cookie が付くので、logout を POST にしてもこちらの経路でアプリのセッションは別サイトから終わらせられる (IdP のセッションは終わらない)。フロントチャネルは仕様上 GET で、Cookie で消すのは SR-48 で sid が来ない IdP への備えとして意図したもの。権限の境界は越えない迷惑行為なので low のまま。

元の候補: AUTH-5

### SC-30 モバイルアプリのログアウトは端末の保存だけを消し、サーバーのセッションの行も WebView に注入した Cookie も残す

- 攻撃者: 一般ユーザー (ログアウト後の端末や WebView の Cookie の保存領域に触れられる者)
- 場所: `apps/mobile-app/lib/state/app_state.dart:182`、`apps/mobile-app/lib/screens/server_web_screen.dart:50`、`apps/mobile-app/lib/screens/webview_login_screen.dart:27`、`apps/backend-rs/src/api/auth.rs:941`
- 既知: SR-48 の修正の範囲の外に残っていた

AppState.logout は _sessionCookie を捨てて SessionStore.write(null) するだけで、/api/auth/logout を呼ばない。ギャラリーのタブ (server_web_screen.dart:50) が CookieManager.setCookie で WebView に入れたセッション Cookie も消さない (deleteCookie は次のログインの直前、webview_login_screen.dart:27 にしか無い)。

影響: 利用者がアプリでログアウトしても、そのセッションはサーバーで有効なまま残り、WebView の Cookie の保存領域 (アプリのデータの中) に値が残る。端末を手放す・共有する前のログアウトが、セッションを終わらせない。SR-48 のサーバー側の失効がモバイルの経路に届いていない。 ログインの WebView と同じ Cookie の保存領域に IdP (Authentik) のセッションの Cookie も残るので、ログアウトの後に誰かが「ログイン」を押すと、パスワード無しで同じ利用者として入り直せる (IdP のセッションが生きている間。Authentik の Cookie がブラウザのセッション限りなら、アプリのプロセスが続く間)。

検証: 主張どおり。AppState.logout は _sessionCookie・api・username を捨てて SessionStore.write(null) するだけで、サーバーの /api/auth/logout を呼ばない (lib 以下に auth/logout の文字列が無い)。設定画面のログアウト (settings_screen.dart:261) もこれを呼ぶだけ。ギャラリーのタブが CookieManager.setCookie で注入したセッションの Cookie は消さず、deleteCookie はログイン画面の初期化 (webview_login_screen.dart:29) で、セッションの Cookie の名前だけを対象にしている。IdP (Authentik) の Cookie を消す呼び出し (deleteAllCookies 等) はどこにも無い。サーバーの行は既定 7 日か、利用者ごとの 32 件の上限まで残る。SR-48 の範囲との関係: SR-48 の修正はサーバー側 (8463ec0c) だけで、同じ段の SR-10 ではモバイルの Cookie の名前を直しているのに、ログアウトの呼び出しは足していない。範囲外にした記述は prs に無く、抜け (SR-48 の前はサーバーのログアウトが何も失効させなかったので、アプリが呼ばなくても差が無かった。SR-48 で意味ができた後に追従していない)。前提は端末 (アプリのデータ) に触れられることなので low のまま。

元の候補: AUTH-7

### SC-31 client_ip は Caddy を通らない要求の X-Forwarded-For / X-Real-IP もそのまま信じるので、バックエンドの待ち受けに直接つなげるローカル利用者は送信元ごとの予算を毎回作り直せる

- 攻撃者: サーバー上のローカルの非特権ユーザー (コンテナの中の rag-index・rag-ai・rag-convert を乗っ取った者を含む)
- 場所: `apps/backend-rs/src/api/util.rs:561`、`apps/backend-rs/src/api/util.rs:570`、`apps/backend-rs/src/api/mod.rs:1417`、`apps/backend-rs/src/api/util.rs:704`、`apps/backend-rs/src/api/smb.rs:224`

client_ip は X-Forwarded-For の最後の要素、無ければ X-Real-IP を、TCP の相手が誰かを見ずに使う。webdav_client も X-Forwarded-For があれば ConnectInfo より優先する。Caddy を通る要求なら最後の要素は Caddy が付けたものだが、127.0.0.1 のバックエンドの待ち受け (FS_API_BIND_HOST 既定) に直接つなぐ要求では、どの要素も送り手が決められる。

影響: ローカル利用者は要求ごとに X-Forwarded-For を変えて、WebDAV の送信元ごとの予算 (10 回/5 分) と、共有・公開ページのパスワードの送信元ごとの予算 (10 回/5 分) を外せる。残る上限は利用者名ごと (30 回/5 分) とリンクごと (200 回/5 分) だけになる。逆に他人の送信元の鍵を名乗って、その送信元を 429 にもできる。

検証: 主張どおり。client_ip_from は X-Forwarded-For の最後の要素、無ければ X-Real-IP を、TCP の相手を見ずに返す。webdav_client はそれが unknown のときだけ ConnectInfo を使う。password_attempt_keys (共有・公開ページのパスワード) と webdav_login の送信元の鍵、smb::enable の鍵はこの値。Caddy を通る要求では最後の要素は Caddy が付けたものなので remaining.md 15 (92fdfbbe) の修正は効くが、バックエンドの待ち受け (コンテナ内の 127.0.0.1:FS_API_PORT、FS_API_BIND_HOST 既定) に直接つなぐ要求では、どの値も送り手が決める。Caddy もローカルの直接の呼び手も相手は 127.0.0.1 なので、相手のアドレスでは区別できない。直接つなげるのはコンテナ内のプロセス (rag-index・rag-ai・ollama・rag-convert。変換器がネットワークに出られる点は prs の既知の別の問題) で、ホストの利用者はコンテナのループバックに届かない。internal_caller_check は X-Forwarded-* の有無を見るが、それは内部トークンの経路だけで、レートの鍵には関係しない。残る上限は名前ごと (30 回/5 分) とリンクごと (200 回/5 分) で、他人の送信元の鍵を名乗って 429 にさせる点は、名前ごとの予算で誰でも 5 分止められる (SR-9 の受け入れ済みの判断) のと同程度。攻撃者は乗っ取られたサービスの利用者に限られ、得るのはオンラインの推測の速さだけなので low のまま。分類は remaining.md 15 の修正の不完全 (直接の接続の経路) に当たる。

元の候補: AUTH-8

### SC-32 NSS の管理者グループ判定が利用者の主グループを無条件に所属とみなし、セットアップは LDAP の UID と GID の開始値を同じ 10000 にするので、主グループの番号が管理者グループと重なった利用者は管理者になる

- 攻撃者: 一般ユーザー (Authentik の利用者の番号が管理者グループの番号と重なる者)
- 場所: `apps/backend-rs/src/common/admin_groups.rs:62`、`apps/backend-rs/src/common/admin_groups.rs:90`、`apps/backend-rs/src/api/mod.rs:114`、`async-setup.sh:216`、`async-setup.sh:217`、`scripts/setup/configure_authentik.py:281`

GroupAdminResolver::lookup は get_user_groups(name, primary_gid) が返した各グループの名前を FS_OIDC_ADMIN_ROLES と比べ、confirm_membership で確かめるが、confirm_membership は `gid == primary_gid` なら所属を確かめずに true を返す。セットアップは Authentik の LDAP の uid_start_number と gid_start_number をどちらも 10000 にする (AUTHENTIK_LDAP_UID_START / GID_START の既定)。Authentik の LDAP は利用者の gidNumber を uidNumber (開始値 + 利用者の番号) にし、グループの gidNumber を開始値 + グループの番号にするので、2 つの範囲が重なる。

影響: 利用者の主グループの番号が RAG-Admin (既定の管理者グループ) の gidNumber と一致すると、その利用者は IdP のグループに入っていないのに、全プロトコルで管理者 (全員のファイルの読み書き・設定の変更) になる。グループの番号の作り方次第で、利用者の番号が大きい (1 万を超える) 構成でしか起きない見込みなので low。

検証: コードと設定の事実は主張どおり。GroupAdminResolver::lookup は get_user_groups(name, primary_gid) (getgrouplist は主グループを必ず含む) の各 gid を getgrgid で名前に引き、FS_OIDC_ADMIN_ROLES と一致すれば confirm_membership に渡す。confirm_membership は gid == primary_gid なら member の照合をせずに true (admin_groups.rs:90)。is_admin_uid (mod.rs:114) と VFS (vfs/def.rs:682) の両方がこれを引くので Web・WebDAV・FUSE・SMB に効く。セットアップは AUTHENTIK_LDAP_UID_START と AUTHENTIK_LDAP_GID_START をどちらも既定 10000 にして LDAP プロバイダに渡す (configure_authentik.py:281-282)。管理者グループ RAG-Admin (async-setup.sh:210) は configure_authentik.py:219-225 で name と is_superuser だけを付けて作り、gidNumber の属性は与えないので、その番号は Authentik が gid_start_number (10000) に自分の算出した値を足して決める。SSSD は ldap_id_mapping=False で利用者の gidNumber をそのまま主グループにし、グループは ou=groups だけを探す (async-setup.sh:2653-2666)。リポジトリから言えない前提: Authentik が利用者の gidNumber を uidNumber と同じ (10000 + 利用者の番号) にすること、グループの gidNumber を 10000 + (グループの UUID から作る番号) にすること、その番号の範囲。重なれば、getgrgid(利用者の主グループ) が ou=groups の RAG-Admin を返し、近道で管理者になる。重なるかは利用者の番号とグループの番号の偶然で決まり、利用者が選べる値ではない (アカウントを大量に作れる登録の流れはセットアップに無い)。なお近道を外すだけでは足りない: 重なった利用者は OS の上でも主グループとしてその gid を持つので、グループの ACL (files.rs:3321 の所有者の変更、vfs/attr.rs:258 の chown) や SMB/FUSE の要求の gid でも、そのグループの一員として扱われる。根は番号の範囲の重なりで、confirm_membership の近道はそれを管理者の判定に通す経路。成り立つ前提が外部の番号の振り方に依り、意図して起こせないので low のまま。

元の候補: AUTH-9

### SC-33 IdP でアカウントを無効化・削除しても Web のセッションは最大 7 日そのまま通り、管理者が特定の利用者のセッションだけを切る手段も無い

- 攻撃者: 一般ユーザー (IdP で無効化・削除された元の利用者)
- 場所: `apps/backend-rs/src/api/auth.rs:272`、`apps/backend-rs/src/api/auth.rs:311`、`apps/backend-rs/src/api/auth.rs:175`、`apps/backend-rs/src/api/mod.rs:1652`、`apps/backend-rs/src/stores/session_store.rs:111`、`apps/backend-rs/src/stores/session_store.rs:127`

resolve_session / claims_from_row は行の有無・世代・発行からの経過だけを見て、その uid がまだディレクトリ (NSS/LDAP) や IdP に有効なアカウントとして居るかを確かめない。行を消す経路は本人のログアウト・フロントチャネルログアウト (sid)・次のログインの掃除だけで、uid を指定して行を消す関数 (store にも API にも) が無い。全員を切る FS_SESSION_GENERATION は再起動が要る。

影響: 退職や不正で IdP のアカウントを止めても、その人のブラウザやモバイルアプリのセッションは最大 7 日 (FS_SESSION_MAX_AGE_SECONDS) 自分のファイルと共有されたファイルを読み書きでき、共有リンクの発行・チャットも使える。管理者は全員をログアウトさせる (世代を変えて再起動) 以外に止められない。

検証: 主張どおり。resolve_session / claims_from_row は行の有無・世代・発行からの経過 (非管理者 7 日、管理者 1 時間) だけを見て、uid がまだディレクトリ (NSS/LDAP) や IdP に居るかを確かめない。session_store の公開の関数は new・create・get・delete(id_hash)・delete_by_oidc_sid だけで、uid を指定して消す関数も管理者の API も無い (呼び出しは auth.rs の 3 か所と main.rs)。全員を切る手段は FS_SESSION_GENERATION の変更と再起動だけ (mod.rs:1658 のコメントのとおり)。既知との関係: remaining.md 14 (bf14b648) は IdP での管理者の役割の剥奪を、管理者のセッションだけ 1 時間にして反映する形で直し、「一般ユーザーは従来どおり 7 日」と明記して受け入れている。ただしそれは役割の変更の話で、アカウントの無効化・削除を 7 日残すことや、特定の利用者を切る手段が無いことは、どの文書にも判断として書かれていない。WebDAV は毎回の LDAP の bind (成功のキャッシュ 60 秒) なので無効化が効く点も主張どおり。SMB の側 (Samba の passdb に同期済みのパスワードと、SSSD が無効化した利用者を引けるか) は静的には確かめていない。前提が「IdP で止められた元の利用者」で、届くのはその人自身と共有されたファイルなので low のまま。SC-26 (長い接続がセッションの行を見ない) とは根が別 (こちらは行を消す契機と手段が無い) だが、uid ごとに行を消す関数を足すなら、SC-26 の修正 (長い接続が行を引き直す) と組で効く。

元の候補: AUTH-10

### SC-34 fs/upload/dirs は既にある同名のフォルダを可視性を見ずに使い回し、そのフォルダの inode (所有者・ACL・xattr・URL の uuid・時刻) を丸ごと返すので、書ける共有フォルダの中の他人の見えないフォルダのメタデータが読める

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/upload.rs:234`、`apps/backend-rs/src/api/upload.rs:272`、`apps/backend-rs/src/api/upload.rs:709`
- 既知: SR-53 の修正の範囲の外に残っていた

create_dir_if_not_exists は親の書き込み権 (load_writable_parent) だけを見て、lookup で見つかった既存の子がディレクトリならその ino をそのまま返す。子の check_visible は無い。create_upload_dirs は path の最初の段の ino を top にして、state.metadata.get_inode(top) の Inode をそのまま (inode_for_viewer も通さず) 応答に入れる。

影響: 全員が書ける共有フォルダ (ACL * に Write) などで、他人の非公開のフォルダの名前を当てれば (mkdir の 409 でも存在は分かる)、その ACL (誰と共有しているか)・xattr (WebDAV の dead property、FUSE で付けた user.* の値)・所有者・URL の uuid・時刻を読める。SR-53・SR-54 が閉じた見えないものの記述の漏れが、別の経路で残っている。

検証: 主張どおり。create_dir_if_not_exists は load_writable_parent (親の書き込み権) の後に lookup し、既存の子がディレクトリなら check_visible なしに ino を返す。create_upload_dirs は最初の段の ino を top にし、state.metadata.get_inode(top) を clone してそのまま 201 の本文に入れる (inode_for_viewer も inode_for_response も通らない)。Inode は Serialize で acl・xattrs・owner_uid/gid・file_uuid・各時刻を全部出す。path が 1 段なら次の load_writable_parent が走らないので成功で返る。名前の存在自体は create_directory の 409 (files.rs:3050) でも分かる。SR-53 (low) と同じ情報の別経路なので low のまま。

元の候補: FILES-2

### SC-35 共同編集の接続と保存は書き込み権 (write_denial) だけを求め、読み取り権の無い Write だけの利用者 (投函箱) にもファイルの全文 (スナップショット・saved の通知・保存の応答) を返す

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/editor_collab.rs:1220`、`apps/backend-rs/src/api/editor_collab.rs:515`、`apps/backend-rs/src/api/editor_collab.rs:1324`、`apps/backend-rs/src/api/editor_collab.rs:1426`、`apps/backend-rs/src/api/editor_collab.rs:1036`

websocket_events と save_document は write_denial が None (check_writable が真) なら通す。check_writable は ACL の Write だけで真になり、Read は求めない (util.rs:267 のとおり Write だけの投函箱を意図して認める)。接続した直後の snapshot は Y.Doc 全体 (= ファイルの本文) を返し、保存の応答は {"content": 全文}、ほかの人の保存は Saved { content } で全員に流れる。still_writable の見直しも Write だけを見る。

影響: ACL で Write だけを与えられた利用者 (投函箱の運用、inherit で Write だけが付いたファイル) が、そのファイルの uuid を知っていれば本文を読める。uuid は v4 で一覧にも出ないので、実際に届くのは自分が入れたファイルをほかの人が書き直した場合などに限られる。

検証: 主張どおり。check_writable は所有者の書き込みビットか ACL の Write (uid か *) だけで真になり Read を求めない (write_denial のコメントが Write だけの投函箱を明示)。websocket_events と save_document は write_denial が None なら通り、check_visible は無い。接続直後に build_snapshot の文書全体が送られ、保存の応答は {"content": 全文}、Saved { content } は全参加者に流れる。still_writable の見直しも check_writable だけ。uuid は見えないファイルの一覧に出ないが、inherit_owner の投函箱に自分で入れたファイル (アップロードの応答に file_uuid がある) なら分かるので、届く範囲は限られる。low のまま。

元の候補: FILES-4

### SC-36 awareness の更新の中の Yjs の clientID は接続に結び付いておらず、参加者が他人の clientID の状態を null や自分の名前で上書きでき、自分の切断で他人のカーソルを消す除去も流れる

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/editor_collab.rs:912`、`apps/backend-rs/src/api/editor_collab.rs:686`、`apps/backend-rs/src/api/editor_collab.rs:960`、`apps/backend-rs/src/api/editor_collab.rs:574`
- 既知: SR-89 の修正の範囲の外に残っていた

stamp_awareness は各状態の user.name・user.uid を接続の利用者に書き換えるが、状態の鍵である client (Yjs の clientID) と clock はクライアントの値のまま通し、null の状態 (除去) もそのまま通す。1 通に 64 状態まで入る。record_awareness_update は接続の client_id ごとに最後の更新を保存し、disconnect_client はその更新に入っていたすべての client に対する除去 (craft_awareness_removal) を全員に流す。SR-89 で接続の client_id は uid に結び付いたが、awareness の中の clientID は結び付いていない。

影響: 書き込み権のある参加者が、ほかの参加者のカーソルと名前札を消したり、自分の名前のまま他人のカーソルの位置に置き換えたりできる。本文や権限には届かず、表示の欺きに限られる。

検証: 主張どおり。stamp_awareness は各状態の user を接続の name/uid に置き換えるが、client (Yjs の clientID) と clock は受けた値のまま書き戻し、null の状態もそのまま通す。接続の client_id (SR-89 で uid に結び付いた文字列) と awareness の中の clientID の照合は無い。disconnect_client は保存していた最後の更新に含まれる全 client について clock+1 の null を全員に流す。名前はサーバーが刻むので他人の名前は名乗れず、本文・権限には届かない (表示の欺き・カーソルの消去だけ)。SR-56 (low) と同程度で low のまま。

元の候補: FILES-5

### SC-37 変換の出力は要求の時に見た出力先の書き込み権を完了時に見直さずに取り込み、ジョブの状態と監査ログには原本のプールのパス・作業場所のパスが利用者に見える形で残る

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/convert.rs:146`、`apps/backend-rs/src/workers/ffmpeg_worker.rs:369`、`apps/backend-rs/src/workers/ffmpeg_worker.rs:142`、`apps/backend-rs/src/workers/ffmpeg_worker.rs:190`、`apps/backend-rs/src/api/convert.rs:216`

convert_media は親の write_denial を要求の時にだけ見る。register_to_vfs (ジョブの完了時) は親が有るか・ディレクトリかだけを見て、owner_uid の書き込み権を見直さずに import_file する。ConversionJob の source (原本のプールのパスか /proc/<pid>/fd/N) と target (データディレクトリの作業場所のパス) は get_job_status でそのまま JSON に入り、START の監査ログの path にも source が入る (SR-13 で本人の行は本人に見える)。

影響: 書き込み権を外された利用者のジョブが、外された後のフォルダにファイルを 1 つ置ける (名前はぶつからない名前に変わる)。ジョブの状態と自分の監査ログから、ストレージプールの絶対パスと blob の uuid、データディレクトリの位置が分かる (SR-51 がダッシュボードで伏せたもの)。

検証: 主張どおり。convert_media は要求の時に出力先 (元の親) の write_denial を 1 回見るだけ。register_to_vfs は親が有るか・ディレクトリかを見て、名前をずらして import_file するだけで、owner_uid の check_writable/write_denial を見直さない (media_jobs の待ちと ffmpeg の実行の後なので、長いと数時間後)。ConversionJob の source は LocalRead::path() (object はプールの絶対パス、fs は /proc/<pid>/fd/N)、target は $RAG_DATA_DIR/tmp/conversions/<job>_<名前>) で、get_job_status は Json(json!(job)) で全欄を返す (所有者か管理者だけ)。START の監査ログの path も source。漏れるのはデータディレクトリの位置と自分が読めるファイルの blob の名前 (object では file_uuid と同じで、メタデータで既に見える) くらい。どちらも low のまま。

元の候補: FILES-6

### SC-38 アルバムの共有の作成と写真の追加が別々に確かめて書くので、同時に送ると書き込み権の無い写真が共有中のアルバムに入る

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/shares.rs:262-274`、`apps/backend-rs/src/api/shares.rs:309-322`、`apps/backend-rs/src/api/photos/albums.rs:229-247`
- 既知: SR-57 の修正の範囲の外に残っていた

create_photo_album_share は今のアルバムの写真を列挙して asset_writable_by を確かめてから共有を作る。add_album_items は list_shares_for_photo_album で『共有中か』を見て、共有中でなければ書き込み権を見ずに追加する。2 つは同じトランザクションにもロックにも入っていない。

影響: 読み取りしか許されていない他人の写真を、自分のアルバムの公開リンクに載せられる (SR-57 が閉じた『読めるなら公開できる』の抜け道)。影響は、その利用者が読める写真に限られる。

検証: 主張どおり。検査 (共有の有無の読み取り) と挿入、列挙と共有の作成は、それぞれ別の文で、同じ書き込みトランザクションにもロックにも入っていない。どちらのハンドラも検査と書き込みの間に await は無いが、tokio のマルチスレッドの実行で 2 つの要求は並行に走るので、窓は狭いが閉じていない。アルバムの写真を足す経路は add_album_items だけ。配信は作成者の check_visible だけで、書き込み権は見直さない。読めるだけの写真は利用者がダウンロードして自分の写真として共有し直せるので、境界としての重みは小さく low が妥当。

元の候補: SHARE-5

### SC-39 公開共有の写真の SSE が、共有の外の写真の人物・類似グループの変更と、全体のスキャンの件数を流す

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/photos/events.rs:193-280`、`apps/backend-rs/src/api/shares.rs:3346-3369`
- 既知: SR-62 の修正の範囲の外に残っていた

フォルダの共有の SSE は作成者の uid と scope_root で photo_event_relevant を通すが、PeopleChanged / SimilarityChanged に asset_id があるときは photo_still_seen_by (作成者が見えるか) だけを見て、scope_root を見ない。アルバムの共有の SSE は SimilarityChanged の asset_id が無いものと、ScanCompleted・AssetsMoved・DerivativesInvalidated を全部通す。

影響: 匿名の閲覧者が、作成者の共有の外の写真で起きた顔・人物・類似グループの変更の時刻と id、ほかの利用者の操作も含む全体のスキャンや移動の件数を知る。名前やパスは出ない。

検証: 主張どおり。フォルダの共有の購読は scope.owner_headers() で作成者の uid になり、photo_still_seen_by は作成者が見えるかだけを見るので、共有の外で作成者に見える写真の顔・類似の変更が、asset_id を落として person_ids・cluster_ids・group_id 付きで流れる。finder はアルバムの側だけ挙げたが、asset_id の無い SimilarityChanged はフォルダの共有にも流れる (最後の腕)。ScanCompleted は件数 4 つ、DerivativesInvalidated と AssetsMoved (アルバム) は件数と reason だけ。名前・パスは出ない。SR-62・SR-94 が閉じた範囲の取りこぼし。

元の候補: SHARE-6

### SC-40 書き込みを許した共有には、受け手が置ける量・件数の上限が無い

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/shares.rs:2024-2188`、`apps/backend-rs/src/api/shares.rs:1700-1705`

upload_public_share_file は 1 要求あたり BODY_LIMIT_FILE (1 GiB) まで受け取り、一時ファイルに書いてから取り込む。共有ごと・作成者ごとの合計の容量、件数、時間あたりの回数の上限はどこにも無い (リポジトリに quota の仕組みが無い。grep で google_drive_backend.rs の外に該当なし)。

影響: リンクを受け取った人 (リンクが漏れれば誰でも) が要求をくり返して、データディレクトリの空きを使い切れる。同じディスクに SQLite のメタデータや一時ファイルがあれば、全体の書き込みが止まる。

検証: 主張どおり。共有ごと・作成者ごとの量や件数、回数の上限は無く、空き容量の下限で断る処理も取り込みの経路に無い (free_bytes は索引ワーカーのダウンロードだけが使う)。ただし認証済みの利用者にも quota の概念は無く、書き込みを許したのは作成者の判断なので、公開の経路に固有の穴としては堅牢化の範囲。low は妥当。

元の候補: SHARE-7

### SC-41 パスワード付きの書き込み共有へのアップロードは、共有の Cookie だけで通り、同一サイトの別オリジンからの要求を断らない

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/shares.rs:2024-2037`、`apps/backend-rs/src/api/shares.rs:892-918`、`apps/backend-rs/src/api/mod.rs:1436-1457`
- 既知: SR-87 の修正の範囲の外に残っていた

公開共有の書き込み (upload・directories・files の DELETE・rename) は、パスワードの証明に share_<token> の Cookie (SameSite=Lax) を使う。SR-87 で入った『Cookie で認証した変更系の要求は自サイトのページからだけ』の検査 (refuse_cross_site_change) は auth_middleware の中にあり、公開ルートはその外にある。公開ルートの側に Origin / Sec-Fetch-Site の検査が無い。

影響: 共有のトークンは知っているがパスワードを知らない人が、同一サイトの別オリジンにページを置ければ、そのパスワード付きの書き込み共有を解錠済みの閲覧者を経由して、作成者の権限でファイルを置ける (上書きの指定も届く)。前提が多く、影響は書き込み共有の中に限られる。

検証: SR-87 (c0cb84fa) は auth_middleware のセッション Cookie と無認証モードの分岐に request_is_from_this_site を掛けたもので、prs の 285 行の『同一サイトの別オリジンからの Cookie 付きの変更』のうち、公開共有のパスワード Cookie で認証する経路は残っている。公開ルートに Origin / Sec-Fetch-Site の検査は無い (request_is_from_this_site の呼び手は 1 か所)。Json の 2 つは Content-Type が単純でないので事前確認で、DELETE もメソッドで止まり、CORS は既定で許すオリジンが無いので通らない。残るのは multipart の upload だけで、overwrite の指定も届く (上書きは作成者の authorize_unlink)。前提は、トークンを知り、同一サイトの別オリジンにページを置け、解錠済みの閲覧者がそこを開くこと。影響は書き込み共有の中だけ。low は妥当。known は『SR-87 の不完全 (prs の気づいた別の問題の残り)』。

元の候補: SHARE-9

### SC-42 FUSE・SMB で置いた user.webdav.prop.* の名前の部分が、PROPFIND の応答に要素名としてエスケープなしで出る

- 攻撃者: 一般ユーザー (共有フォルダのファイルに Write を持つ人、または自分のファイルを共有フォルダに置く人)
- 場所: `apps/backend-rs/src/api/webdav.rs:564-578`、`apps/backend-rs/src/api/webdav.rs:1182-1236`、`apps/backend-rs/src/api/webdav.rs:152-161`、`apps/backend-rs/src/api/webdav.rs:1296-1317`、`apps/backend-rs/src/vfs/xattr.rs:204-223`

parse_dead_prop_xattr_key は xattr の名前 `user.webdav.prop.<ns>|<local>` の local をパーセント復号しただけで返し、qname_to_xml_name・append_property_element はそれを `<` の直後と閉じタグにそのまま書く。値 (SR-19 で is_well_formed_fragment を通す) と名前空間 (xml_escape) は守られているが、名前は XML の Name として確かめもエスケープもしない。

影響: そのファイルを見られる他の利用者の WebDAV クライアントが受け取る multistatus に、任意のマークアップが入る。フォルダの一覧の XML を壊して一覧できなくする、偽の <D:response> (存在しない href や別の名前) を一覧に混ぜる、ができる。応答は application/xml でブラウザが PROPFIND を発行することはないので、スクリプト実行には至らない。

検証: 主張どおり。parse_dead_prop_xattr_key は `user.webdav.prop.` の後を `|` で割り、名前空間と local をパーセント復号しただけで返す (文字の検査なし)。qname_to_xml_name は local をそのまま返し、append_property_element は `<`・閉じタグに local_name をエスケープなしで書く (名前空間は xml_escape、値は is_well_formed_fragment を通る)。FUSE の setxattr は名前の長さ・値の大きさ・接頭辞 (user./system./security./trusted.)・can_change_xattrs (所有者か Write)・xattr_fits だけを見て、user.webdav.prop.* の名前の形は見ない。PROPPATCH 経由は roxmltree のタグ名なので正しい名前になる。応答は WebDAV クライアントが読む multistatus で、スクリプトの実行には届かない。low のまま。

元の候補: STORAGE-2

### SC-43 WebDAV の PROPFIND と COPY は、子孫からだけ見えるフォルダの dead property (xattr) をそのまま出し・写す

- 攻撃者: 一般ユーザー (他人の非公開フォルダの下の 1 ファイルだけを共有された人)
- 場所: `apps/backend-rs/src/api/webdav.rs:1076-1157`、`apps/backend-rs/src/api/webdav.rs:1239-1248`、`apps/backend-rs/src/api/webdav.rs:1296-1317`、`apps/backend-rs/src/api/webdav.rs:2124-2130`、`apps/backend-rs/src/api/webdav.rs:2172-2180`、`apps/backend-rs/src/api/util.rs:219-226`
- 既知: SR-53 の修正の範囲の外に残っていた

Web の inode_for_viewer (SR-53) と FUSE の xattr_view (SR-60) は、子孫からだけ見えるフォルダの xattr を空にして返す。WebDAV の append_propfind_response は seen_only_through_descendants を見ずに available_properties_for_inode (dead property = user.webdav.prop.* の xattr を全部) を出す。COPY の copy_inode_to_destination も、source の user.webdav.prop.* をそのまま写しの xattrs に入れる。

影響: 他人の非公開フォルダの WebDAV のプロパティ (クライアントが置くコメント・タグ・独自属性など) が、その下の 1 ファイルを共有されただけの利用者に読める。Web と FUSE では SR-53・SR-60 で塞いだ同じ情報。ACL や他のファイルの名前は出ない。

検証: 主張どおり。seen_only_through_descendants の呼び手は api/files.rs:99 (inode_for_viewer) と vfs/xattr.rs:39 (sees_only_through_descendants) だけで、webdav.rs には無い。collect_propfind_entries は check_visible (子孫経由を含む) で入れ、append_propfind_response は uid を受け取らずに available_properties_for_inode (dead property = user.webdav.prop.* の xattr 全部) を allprop・propname・prop で出す。copy_inode_to_destination も check_visible の後に source の user.webdav.prop.* を写しの xattrs に入れ、写しは呼び手の持ち物になる。Web の batch-copy (files.rs の copy_inode_recursive) は xattr を写さないので、漏れるのは WebDAV の経路だけ。SR-53/SR-60 (low) と同じ情報なので low のまま。

元の候補: STORAGE-3

### SC-44 gdrive の get_inode_by_uuid は、要求の uuid を検査せずに Drive API の URL パスへ埋め、未知の uuid ごとに Google へ問い合わせる (共有リンクの受け手からも届く)

- 攻撃者: 共有リンクの受け手 (と一般ユーザー)
- 場所: `apps/backend-rs/src/storage/google_drive_backend.rs:693-712`、`apps/backend-rs/src/storage/google_drive_backend.rs:1200-1219`、`apps/backend-rs/src/storage/google_drive_backend.rs:338-361`、`apps/backend-rs/src/storage/google_drive_backend.rs:1112-1119`、`apps/backend-rs/src/storage/routing_metadata_store.rs:646-660`、`apps/backend-rs/src/api/shares.rs:1235-1249`

RoutingMetadataStore::get_inode_by_uuid は、ほかのバックエンドが答えない uuid をすべて gdrive に回す。gdrive は文字列をそのまま format!("{}/files/{}", api, file_id) で URL に入れて files.get を呼ぶ。形 (Drive の id は [A-Za-z0-9_-]) を確かめないので、`/`・`..`・`?`・`#` を含む値で www.googleapis.com の別のパスやクエリへバックエンドの bearer トークン付きの GET が出る。外れの id でも 1 回、マウントの外の実在の id なら is_below_root が最大 64 回 (MAX_ANCESTOR_LOOKUPS) の files.get を直列に呼び、その間 block_in_place で tokio のワーカーを占める。

影響: 共有リンクを 1 つ持つだけで、無効な uuid の要求を繰り返して Drive の API 割り当て (利用者ごとの毎分の上限) を使い切らせ、Drive のバックエンドを全利用者に対して使えなくできる。外の id を当てると 1 要求で最大 64 往復になり、バックエンドのワーカーも占める。トークンの送り先は同じ googleapis.com で、OAuth のスコープの外には届かない。

検証: 主張どおり。RoutingMetadataStore::get_inode_by_uuid は全バックエンドに順に聞くので、object と fs が答えない uuid は gdrive に届く。gdrive の get_inode_by_uuid は root_id があれば uuid をそのまま client.get_file に渡し、get_file は format!("{}/files/{}", api, file_id) で URL を組んで bearer 付きで GET する (形の検査なし、reqwest の URL 解析で `..`・`?`・`#` が効く)。マウントの外の実在の id なら walk_up_to_root が最大 MAX_ANCESTOR_LOOKUPS (64) 回 files.get を直列に呼び、否定の結果はキャッシュしない。公開共有の resolve_shared_inode_by_uuid は ?uuid= を get_inode_by_uuid に渡してから ensure_under_share_root を見る。応答は DriveFile として解析でき is_below_root を通らなければ捨てるので、他の API の応答が呼び手に返ることはない。gdrive バックエンドを設定した構成だけに効き、影響は Drive の割り当ての消費と待ちなので low のまま。

元の候補: STORAGE-4

### SC-45 無認証の構成では FUSE の dentry と属性を全部 1 秒キャッシュさせ、運用者以外のローカルのアカウントにも可視性の判定を通らない stat が通る

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `apps/backend-rs/src/util.rs:59-70`、`apps/backend-rs/src/vfs/attr.rs:49-73`、`apps/backend-rs/src/vfs/attr.rs:86-89`
- 既知: 前回の修正の記録 (security-review-fixes-2026-10-06.md) の「気づいた別の問題」に書かれていた。今のコードでも成り立つ

ttl_for は kernel_may_cache(auth_disabled, cache_private) が真なら inode に関係なく ttl() (既定 1 秒) を返す。無認証の構成では auth_disabled が真なので、ACL で運用者だけに見えるものも含めて全 inode の dentry と属性をカーネルにキャッシュさせる。マウントは allow_other で default_permissions を付けないので、キャッシュから答えた lookup・getattr は is_visible を通らない。

影響: 運用者がある名前を引いた直後の約 1 秒間、ほかのローカルのアカウントもその名前で stat でき、大きさ・時刻・所有者が分かる。open と一覧は FUSE に届くので断られ、中身は読めない。

検証 (候補との違いあり): コードの事実は主張どおり。ttl_for は kernel_may_cache(auth_disabled, cache_private) が真なら inode に関係なく ttl() を返し、無認証の構成では全 inode の dentry と属性を 1 秒キャッシュさせる。lookup・getattr はキャッシュから答えると is_visible を通らない。prs の段 8 の「気づいた別の問題」の 1 つ目と同じで、今も変わっていない。ただし影響は主張より小さい: 同じ無認証の構成では、auth_middleware (api/mod.rs:1571-1590) が資格情報なしの HTTP 要求をすべて FS_NO_AUTH_UID・X-User-Is-Admin: true として通す。GET は refuse_cross_site_change にも掛からない。運用者以外のローカルのアカウントも、127.0.0.1 を含む API の口に届けば、全ファイルを管理者として読める。この構成では FUSE で運用者だけに見えるものは守られた境界ではないので、1 秒の stat の漏れが足すものは無い。FUSE と Web の判定をそろえる意味での堅牢化として low のまま。

元の候補: STORAGE-5

### SC-46 fs バックエンドはハードリンクを区別せず root で読み書きし、リンク数 2 以上の置き換えはその場で書くので set-user-ID も残る (カーネルの protected_hardlinks に依存)

- 攻撃者: サーバー上のローカルの非特権ユーザー (fs バックエンドのホストのディレクトリに書ける人)
- 場所: `apps/backend-rs/src/storage/local_fs_backend.rs:146-170`、`apps/backend-rs/src/storage/local_fs_backend.rs:734-747`、`apps/backend-rs/src/storage/durable.rs:128-146`

open_beneath は途中と最後の symlink を拒むが、開いたファイルの st_nlink や所有者は見ない。SR-18 の守りは名前の解決だけで、ルートの外の inode を指すハードリンクは中のファイルと同じに root で読み書きされる。replace_user_file_with は nlink > 1 のとき O_TRUNC でその場に書き、StorageBackend::open 経由の FUSE の書き込みも root のまま書く。root は CAP_FSETID を持つので、書き込みで set-user-ID / set-group-ID が外れない (chmod の SETTABLE_MODE_BITS は新しく付けるのを止めるだけ)。

影響: 既定の sysctl では、ローカルの利用者が既に読み書きできるファイルにしか届かないので境界は越えない。protected_hardlinks を 0 にした構成や、管理者がマウントしたディレクトリに元から他所へのハードリンクがある構成では、バックエンドを使える利用者が root の権限でルートの外のファイルを読み書きでき、set-user-ID のファイルの中身を変えても印が残る。

検証: 主張どおり。open_beneath は各段を O_NOFOLLOW で開くだけで、開いた後に st_nlink も所有者も見ない (open_local は is_file だけ)。replace_user_file_with は nlink > 1 なら O_TRUNC|O_NOFOLLOW でその場に書いて sync するだけで fchown を通らないので、root の書き込みでは set-user-ID/set-group-ID が残る (置き換えの分岐は set_permissions の後の fchown でカーネルが落とす)。FUSE の書き込みも StorageBackend::open の root の記述子で書く。ハードリンクをルートの外へ張れるかは fs.protected_hardlinks (既定 1: 所有するか読み書きできるファイルだけ) で決まり、アプリ側に止める処理は無い。既定ではローカルの利用者が既に読み書きできるファイルにしか届かず境界を越えないので low のまま。

元の候補: STORAGE-6

### SC-47 whisper サービス (rag-ai) は dump 可のままで、同じ uid で動く子 (ffmpeg・whisper.cpp) から環境の AI トークンを読める

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー・変換器
- 場所: `apps/backend-rs/src/bin/whisper_service.rs:1`、`apps/backend-rs/src/workers/whisper_service.rs:268`、`apps/backend-rs/src/workers/rag_index_worker/child.rs:47`
- 既知: 前回の修正の記録 (security-review-fixes-2026-10-06.md) の「気づいた別の問題」に書かれていた。今のコードでも成り立つ

索引ワーカーは起動直後に forbid_inspection (PR_SET_DUMPABLE=0) を呼ぶが、whisper サービスの main は呼ばない。whisper サービスの ffmpeg は root でないので Converter が利用者を替えず (Identity::Keep)、whisper.cpp も contained で rag-ai のまま動く。

影響: 細工した音声・動画で乗っ取られた ffmpeg や whisper.cpp が、/proc から whisper サービスと Python の AI サービスの環境の AI トークンを読める。AI トークンは worker-config だけに通る鍵で、全権のトークンではない。

検証: 今のコードで成り立つ。crate 全体で PR_SET_DUMPABLE を呼ぶのは bin/rag_index_worker.rs の forbid_inspection だけで、bin/whisper_service.rs の main は logging と runtime だけ。whisper サービスは rag-ai (EnvironmentFile=/etc/rag-system/whisper.env) で動き、ai_internal_api_token_from_env() でプロセスの環境の AI トークンを使う。whisper サービスの ffmpeg は Converter を通るが、root でないので resolve() が Identity::Keep を返し rag-ai のまま、whisper.cpp も contained() (環境を空にするだけ) で rag-ai のまま。dump 可の同じ uid のプロセスの /proc/<pid>/environ は yama に関係なく読める。Python の AI サービス (ai-worker) にも prctl は無い。AI トークンで届く backend の口は ensure_internal_or_ai_request の worker-config だけで、返すのは機能のスイッチ 5 つ (鍵は含まない)。パーサの任意コード実行が前提で、取れるのが限られた鍵なので low のまま。

元の候補: CONVERT-6

### SC-48 yt-dlp の中継 (egress_proxy) は HTTP(S) の接続しか覆わず、取得先のページが示す HTTP 以外のプロトコルの形式は ffmpeg などが中継を通らずに直接つなぐ

- 攻撃者: プロンプトインジェクション
- 場所: `apps/backend-rs/src/ai_chat/util.rs:392`、`apps/backend-rs/src/ai_chat/operations.rs:880`、`apps/backend-rs/src/common/egress_proxy.rs:1`、`apps/backend-rs/src/common/converter.rs:204`
- 既知: SR-23 の修正の範囲の外に残っていた

中継は yt-dlp に --proxy を渡すだけで、プロトコルを絞る形式の指定 (-f の [protocol^=http] など) や --downloader の制限が無い。yt-dlp がページの情報から選んだ形式が rtmp・rtsp などなら、外部の downloader (ffmpeg など) がその宛先へ直接 TCP でつなぎ、HTTP の中継の検査を通らない。変換器にネットワークの制限が無い (SC-13) ので、宛先がループバックや私設のアドレスでも止まらない。

影響: 利用者が承認した公開ページの取得から、内部のアドレス・任意ポートへの非 HTTP の接続が出る (応答の読めないブラインドの接続に限られる)。SR-23 の中継が保証する範囲が文書より狭い。

検証 (候補との違いあり): コードから言える範囲: 中継は run_ytdlp_in が yt-dlp に --proxy http://127.0.0.1:<port> を足すだけで、環境変数 (HTTP_PROXY など) は渡さず、ネットワークの名前空間も無い (SC-13)。中継は CONNECT と絶対形式の平文 HTTP だけを 80/443 の公開アドレスへ通す。ダウンロードの引数は -f 'bestvideo*+bestaudio/best' (音声は 'bestaudio/best') で protocol の条件が無く、--downloader / --external-downloader / --downloader-args / --hls-prefer-native の指定も無い (crate 全体の grep で 0 件。--ignore-config はテストの中だけ)。最初の URL は check_public_http_url_shape と validate_public_http_url で公開の http(s) に限られるが、形式の URL はページの内容が決める。なので『中継が覆うのは yt-dlp の HTTP(S) の層と、HTTP_PROXY を見る下位のプログラムの http/tls だけ』という核心は成り立ち、util.rs の注記『redirects and the ffmpeg yt-dlp starts included』は保証の範囲を言い過ぎている。主張と違う点: rtmp・rtmpe・rtsp・mms の形式の既定の downloader は ffmpeg ではなく rtmpdump と mpv/mplayer で、セットアップはどれも入れない (apt の一覧は ffmpeg・libreoffice など、yt-dlp は pip の専用 venv)。入っていなければ yt-dlp はその形式を失敗にし、つながない。残る経路は yt-dlp が非 HTTP の URL を ffmpeg (FFmpegFD) に渡す場合 (live の HLS/DASH・m3u8 の非 native・rtmp_ffmpeg) で、ffmpeg は HTTP_PROXY を http/tls にしか使わない。どの場合に FFmpegFD が選ばれるかは yt-dlp (2026.8.19 に固定) の中の判断で、リポジトリのコードからは確かめられない。前提 (確認待ちの承認・ページの内容・yt-dlp の内部の経路) が重なり、届いても応答の読めない接続に限られるので low のまま。

元の候補: CONVERT-7

### SC-49 run_code のコンテナは、バックエンドが落ちたときや docker rm が 30 秒で終わらないときに数えられないまま残り、起動時の掃除も無い

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/common/code_sandbox.rs:640`、`apps/backend-rs/src/common/code_sandbox.rs:756`、`apps/backend-rs/src/common/code_sandbox.rs:766`、`apps/backend-rs/src/main.rs:750`
- 既知: 前回の修正の記録 (security-review-fixes-2026-10-06.md) の「気づいた別の問題」に書かれていた。今のコードでも成り立つ

stop_container は docker rm --force を 30 秒で諦めて警告だけを出し、run_python はそのあと drop(running) で SandboxSlot を返す。バックエンドの起動時は converter::sweep_workspaces は呼ぶが、rag-code-* のコンテナの削除と /tmp/rag-code-*/workspace の tmpfs の取り外しはしない。

影響: docker デーモンが重い時やバックエンドが落ちた時 (SC-14・SC-17 で変換器から落とせる) に、時間の上限の無いコンテナと tmpfs が残り、同時実行の上限 (SandboxGate) の外でメモリと CPU を使い続ける。

検証: 今のコードで成り立つ。stop_container は client を kill した後 docker rm --force を 30 秒の timeout で待ち、失敗も時間切れも tracing::warn だけ。run_python の時間切れの経路は running.stop() で child を取り出してから drop(running) するので、Drop は child が None で早く戻り、slot (SandboxSlot) はフィールドとしてそのまま落ちて返る。コンテナが消えたかは確かめない。バックエンドが落ちた場合、docker run の client が死んでもコンテナは動き続け (--rm は終了時の削除だけ)、作業場所の tmpfs (rag-code-<id>) も残る。main.rs の起動処理は sweep_stale_derivative_temp_files と converter::sweep_workspaces だけで、crate 全体に rag-code-* のコンテナを消す処理も、/tmp/rag-code-* のマウントを外す処理も無い (grep の rag-code はコンテナ名・作業場所の作成・テストだけ)。コンテナには --label も付かない。残ったコンテナは --memory・--cpus・--pids-limit の内側だが時間の上限は無く、SandboxGate の数の外になる。一般ユーザーが docker rm の失敗やバックエンドの停止を起こす直接の手段は見つからないので low のまま。

元の候補: CONVERT-9

### SC-50 MCP・SearXNG・LLM の接続エラーは要求先の URL ごと一般ユーザーの画面とトレースに出る (状態 API だけ伏せた)

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/ai_chat/mcp.rs:1173-1186`、`apps/backend-rs/src/ai_chat/searxng.rs:278`、`apps/backend-rs/src/ai_chat/openai.rs:208`、`apps/backend-rs/src/ai_chat/runtime.rs:482-509`、`apps/backend-rs/src/ai_chat/mcp.rs:779-784`
- 既知: SR-24 の修正の範囲の外に残っていた

execute_named_tool は create_mcp_client / start / request_tool_call の失敗を e.to_string() のまま返し、searxng_search_payload は `SearXNG request failed: {reqwest error}`、openai.rs は `openai-compatible chat request failed for {model}: {reqwest error}` を返す。reqwest の Display は ` for url (<URL>)` を付ける (userinfo は extract_authority で外れるが、パスとクエリは残る)。without_urls で伏せるのは status_value (状態 API) だけ。

影響: MCP サーバーの URL のパスやクエリに入れた鍵 (ホスト型 MCP の秘密の URL など)、SearXNG と AI ノード・LLM エンドポイントの内部アドレスが、接続の失敗やタイムアウトのたびに一般ユーザーに見える。SR-24・SR-51 で管理者だけに絞った情報の別経路。

検証: 主張どおり。execute_named_tool は start / request_tool_call の失敗を e.to_string() で返し (mcp.rs:1176・1187)、searxng は `SearXNG request failed: {error}`、openai.rs は `... failed for {model}: {error}`。reqwest 0.12.28 の Display は末尾に ` for url ({url})` を付け (error.rs:266-269、without_url を呼ぶ箇所は crate に無い)、rust-mcp-transport の HTTP 系のエラーも `{0}` で reqwest のエラーを包む。without_urls は status_value (mcp.rs:750) にしか使われていない。ツールの Err は ToolResult::err → into_event で SSE と ctx.tool_trace (保存される) とモデルへ、チャットの失敗は `(エラー: {error})` の token で流れ、どちらも呼び手が管理者かを見ない。userinfo は reqwest の extract_authority で URL から外れるので、漏れるのはホスト・ポート・パス・クエリ。SR-24 (MCP の URL)・SR-51 (LLM 行の url) で一般ユーザーから伏せた値の別経路なので『SR-24 の不完全』の分類は妥当。漏れるのは管理者が設定した宛先のメタデータで、秘密の URL を使う MCP の構成でだけ資格に当たる。low のまま。

元の候補: CHAT-2

### SC-51 web_search は確認待ちを通らず、モデルが組んだ検索語を SearXNG 経由で外部の検索エンジンへ送る

- 攻撃者: プロンプトインジェクション
- 場所: `apps/backend-rs/src/ai_chat/tools.rs:1022-1024`、`apps/backend-rs/src/ai_chat/searxng.rs:52-80`、`apps/backend-rs/src/ai_chat/searxng.rs:240-262`、`apps/backend-rs/src/ai_chat/subagent.rs:216-231`

dispatch_tool の `"web_search" | "mcp__searxng__web_search"` は searxng_web_search を即座に呼び、query (512 文字まで) をそのまま q に入れて SearXNG に送る。カードも ApprovalPolicy も無い。images カテゴリで 2 回目の検索も自動で送る。外部送信を止めているのはシステムプロンプトの『取得した文字列を外部検索の語句にそのまま使わないでください』だけ。

影響: チャットが読んだファイルの中身 (指示に従ったモデルが検索語に入れたもの) が、利用者のクリック無しに第三者の検索事業者へ送られる。受け手は攻撃者が選べる宛先ではないので、攻撃者への持ち出しにはなりにくいが、私的なデータの第三者への送信は止まらない。

検証: コードは主張どおり (行番号は今の木で tools.rs:1006-1008)。dispatch_tool は web_search をカードも ApprovalPolicy も通さず searxng_web_search に渡し、query をそのまま q に入れる。SearXNG の settings.yml は use_default_settings: true で、上流の既定のエンジンへ中継する。explore の子も受け取る。止めているのはプロンプトの一文だけ。前回の扱い: plan の『着手前に決めたこと』・prs の段 3 の『方針の表と違うところ』・chat-agent-upgrade-2026-09-20.md・AI_Chat.md のどこにも『web_search は確認待ちにしない』という判断の記録は無い。前回の調査は web_search を SR-6 で『攻撃者の文を読む経路』として挙げただけで、外向きの経路としては検討しておらず、『問題なしと確かめた主な点』の『一般ユーザーが URL を決められる外向きの経路は yt-dlp だけ』も URL の話。意図的な受け入れではなく抜け。severity: 宛先は既定のエンジン (攻撃者が選べない第三者) で、攻撃者へ直接は届かない (攻撃者に届く形は SC-52 の画像の読み込みと組んだとき)。私的な内容が第三者へ出る多層防御の穴として low のまま。

元の候補: CHAT-3

### SC-52 ツールのトレースの画像 (web_search と MCP の結果) は外部の URL のまま自動で読み込まれる (SR-6 の画像の判定が掛かっていない)

- 攻撃者: プロンプトインジェクション
- 場所: `apps/frontend-web/src/components/AIChat/ToolTraceView.tsx:690-735`、`apps/backend-rs/src/ai_chat/mcp.rs:83-153`、`apps/backend-rs/src/ai_chat/mcp.rs:1219`、`apps/backend-rs/src/ai_chat/runtime.rs:665-683`
- 既知: SR-6 の修正の範囲の外に残っていた

renderSearchImages は trace.images の thumbnail_url / image_url を `<img src>` にそのまま入れ、読み込みに失敗すると image_url で再度読む。isLocalImageSrc を通さない。backend は mcp_visible_images で MCP の structuredContent の images[].image_url / thumbnail_url をそのまま拾い、event_result_for_user は MCP と web_search の結果だけ images を消さずに画面へ送る。

影響: MCP のツールが引数を URL に入れて返す形 (画像生成・URL 取得など) なら、モデルが選んだ URL がクリック無しに利用者のブラウザから読まれる。web_search では URL は検索結果の側が決めるが、検索語はモデルが決め (SC-51 で確認なし)、images カテゴリの結果の img_src は元のサイトの URL なので、攻撃者が値ごとに用意して索引させたページが『その語で検索されたか』を、利用者のブラウザが攻撃者のサーバーへ画像を取りに行くことで知らせる (値の種類が少ない秘密に限る)。ほかは利用者の IP と閲覧の時刻が結果のサイトへ漏れる程度。

検証: 主張どおり。renderSearchImages は trace.images の thumbnail_url / image_url を <img src> にそのまま入れ、onError で image_url に差し替える。isLocalImageSrc は import されているが、この格子には掛かっていない (使うのは 237 と 833 の GrowiMarkdownPreview だけ)。バックエンドの mcp_visible_images と searxng の画像の組み立ては文字列を切るだけで、スキームもオリジンも見ない。web_search は images カテゴリが無いと 2 回目の検索を自動で出す (searxng.rs:126-140) ので、普通の web 検索でも最大 12 枚の外部の画像を利用者のブラウザが取りに行く。トレースは保存されるので会話を開き直すたびに読む。前回の扱い: prs の SR-6 は『チャットの 3 か所 (回答・途中の回答・サブエージェントの報告)』に加えて PlantUML・Mermaid に広げたことは記録しているが、ツールのトレースの画像の格子を範囲外にした判断の記録は無い (plan の SR-6 の行も『チャットの回答の画像』)。意図的な除外ではなく抜け。SC-53 とは根が別: こちらは格子に画像の判定が掛かっていないこと、SC-53 は判定そのものが同一オリジンの /api/ を通すこと。直し方も別 (SC-52 を直しても SC-53 は残り、逆も同じ) なので dup にしない。severity: 外部の画像の宛先はモデルではなく検索結果か MCP サーバーが決め、攻撃者が選んだ宛先に読んだ内容を載せるには MCP の構成 (引数を URL に返すツール) か、検索結果に自分の画像を載せる迂遠な前提が要る。web_search だけでは利用者の IP と時刻が結果のサイトへ漏れる程度。low のまま。

元の候補: CHAT-4

### SC-53 チャットの回答の同一オリジンの画像は Cookie 付きの GET になり、/api/auth/logout を書けば会話を開くたびにログアウトさせられる

- 攻撃者: プロンプトインジェクション
- 場所: `apps/frontend-web/src/components/Markdown/imagePolicy.ts:21-31`、`apps/frontend-web/src/components/Markdown/GrowiMarkdownPreview.tsx:749-768`、`apps/backend-rs/src/api/mod.rs:983-985`、`apps/backend-rs/src/api/auth.rs:941-964`
- 既知: SR-6 の修正の範囲の外に残っていた

isLocalImageSrc は相対パスを含む同一オリジンの URL を全部許す。チャットの回答の `![](/api/auth/logout)` は `<img src>` になり、ブラウザは Cookie 付きで GET を送る。logout_handler は GET でセッションの行を消し (end_session)、管理者の付与も取り消し、Cookie を消す。

影響: 読んだ文書の指示で、利用者がその会話を開くたびに、そのブラウザのセッションが切れる (行を消すので同じ Cookie のタブも全部切れ、OIDC のログアウトへも飛ぶ)。持ち出しには使えず、迷惑の範囲。

検証: 主張どおり。isLocalImageSrc は相対パスを含め url.origin === origin なら全部許す。MarkdownImage は許された src をそのまま img / ZoomableImage にする。/api/auth/logout は get(auth::logout_handler) で、Origin や Sec-Fetch-* を見ずに end_session で行を消し、管理者の付与を取り消し、Cookie を消して OIDC のログアウトへ 307。同一オリジンの img は Lax の Cookie を付ける。状態を変える GET は logout と frontchannel-logout だけ (api/mod.rs の get( を grep した)。ToolTraceView の格子 (SC-52) に相対 URL が来ても同じことが起きる。SC-52 とは根が別 (判定の範囲 vs 判定の掛け忘れ) なので dup にしない。前回の扱い: SR-6 は『同じオリジン・data:・blob: は描く』を意図した設計として決めている (run_code の図などのため) が、同一オリジンの /api/ の GET の副作用は検討していない。logout の GET はトップレベルの遷移の CSRF としても元から成り立つが、チャットではクリック無しで、会話を開くたびに起きる。影響はログアウトだけで、読み出しや書き込みには使えない。low のまま。

元の候補: CHAT-5

### SC-54 画像の説明の代わりの行 (resolve_image_model) は外部の API の行も選び、会話のモデルでない提供元へファイルの画像とモデルが書いた文を送る

- 攻撃者: プロンプトインジェクション
- 場所: `apps/backend-rs/src/ai_chat/provider.rs:155-198`、`apps/backend-rs/src/ai_chat/provider.rs:200-216`、`apps/backend-rs/src/ai_chat/fs_helpers.rs:1121-1140`、`apps/backend-rs/src/ai_chat/media.rs:1466-1490`、`apps/backend-rs/src/ai_chat/attachments.rs:54-75`
- 既知: SR-45 の修正の範囲の外に残っていた

会話のモデルが画像を受けないとき、resolve_image_model は選んだ行 → caption の行 → 『それ以外の全部の行』の順に、画像を受ける最初の行を返す。3 段目は RowReach を見ないので、会話に選んでいない外部の API の行 (名前で画像対応と判定される gpt-4o など) も選ばれる。analyze_image はその行へ画像のバイト列と、モデルが渡した query (open_original_file) や context (video_frames の query) を含む文を送る。

影響: 利用者がローカルの行を選んで話していても、読んだ文書の指示で open_original_file / video_frames を呼ばせると、利用者の写真や動画のフレームと、モデルが query に詰めた文 (読んだ内容を含められる) が、利用者が選んでいない外部の API や確認を求める設定の別ノードへ確認なしに送られる。

検証: コードは主張どおり。resolve_image_model は 選んだ行 → caption_models → chat_models の残り全部 の順に、model_supports_images が真の最初の行を返し、RowReach も delegable_rows も confirm_reads も見ない (reach() の呼び手は delegable_rows と schema.rs だけ)。OpenAI 互換の行は props が取れなければ model_name_suggests_vision (名前) で判定する。open_original_file は直接添付できない (会話の行が画像を受けない・大きすぎる) とき、video_frames は vision でないとき、添付画像は常にこの関数で行を選び、analyze_image が画像のバイト列と query (OpenAI 互換では 400 文字まで) をその行へ送る。外部の行が使われる条件: (1) 会話の行が画像を受けない、(2) caption の行が無いか、どれも画像を受けない・その時点で届かない (Ollama の /api/show の失敗も偽になるので、caption のサーバーが落ちている間は 3 段目に進む)、(3) 名前か props で視覚対応と判定される外部の API の行がある。前回の扱い: SR-45 の『利用者が明示する = 会話のモデルにその行を選ぶ』という原則 (prs の段 3) は task の委任先だけに実装され、画像の説明の行は plan にも prs にも出てこない。意図的な除外ではなく抜け。confirm_reads の面: 画像の行がほかのノードの行でも会話の行がこの機械ならカードは出ないが、caption の行ならそのノードは索引の時点で同じ画像を受け取っているので、新しく渡るのは query の文だけ。

severity の見直し (medium → low): 外部の行に落ちるのは、会話の行が画像を受けず、かつ caption の行 (索引の画像の説明に管理者が選んだ視覚モデル) がどれも画像を受けない・届かないときだけ。caption の行がある普通の構成では 2 段目で止まる。送り先は管理者が登録した提供元で攻撃者は読めない (SR-45 が high にしなかった理由と同じ) うえ、SR-45 (行が 2 本あれば既定で起きた) より前提が狭いので medium から下げた。

元の候補: CHAT-6

### SC-55 チャットのパスの解決は見えないファイルに permission denied、無いものに path not found を返し、他人のファイル名の有無を確かめられる

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/ai_chat/fs_helpers.rs:931-967`、`apps/backend-rs/src/ai_chat/tools.rs:504-512`、`apps/backend-rs/src/ai_chat/operations.rs:1091-1100`
- 既知: SR-54 の修正の範囲の外に残っていた

resolve_inode_by_path は lookup で名前が見つかった inode が check_visible を通らないと `permission denied: <path>`、見つからないと `path not found: <path>` を返す。どのツール (read_file・inspect_file・list_files・move_file・write_file など) もこのエラーをそのままモデルと画面に返す。

影響: 一般ユーザーが、読めない他人のフォルダの中に、ある名前のファイル・フォルダがあるかを 1 回ずつ確かめられる (名前の推測による存在の漏れ)。中身や一覧は漏れない。

検証 (候補との違いあり): 文言を分けていることは主張どおり (fs_helpers.rs:955-962、operations.rs:255-257 の mkdir の経路も同じ)。ただし辿り方は 1 段ずつで、見えない段に当たった時点で permission denied を返して止まる。だから、見えないフォルダの中の名前は、あってもなくても同じ permission denied になり、確かめられない。分かるのは『見えているディレクトリ (ゴーストトラバーサルで子孫から見えているものを含む) の直下に、見えない名前があるか』だけ。主張の『読めない他人のフォルダの中に』は、そのフォルダが子孫の共有などで見えている場合に限って成り立つ。比較: FUSE の lookup は見えない子に ENOENT を返して隠している (vfs/attr.rs:66-80) ので、チャットだけが食い違う。SR-54 の範囲は Web API の inode / uuid の経路で、チャットのパスの解決は plan にも prs にも出てこない (意図的な除外の記録は無い)。write_file は error.contains("permission denied") で既存を見分けて Err にしている (tools.rs:513) ので、文言をそろえるときは別に持つ必要がある (finder の fix のとおり)。low のまま。

元の候補: CHAT-7

### SC-56 承認したカードの結果 (読んだファイル・yt-dlp・MCP の返した文) は system の役のメッセージとして会話に残り、以後のターンで system の指示として渡る

- 攻撃者: プロンプトインジェクション
- 場所: `apps/frontend-web/src/components/AIChat/operationFollowUp.ts:65-110`、`apps/frontend-web/src/components/AIChat/AIChat.tsx:1157-1190`、`apps/backend-rs/src/ai_chat/persistence.rs:301-317`、`apps/backend-rs/src/ai_chat/persistence.rs:580-610`

カードの承認後、フロントは buildOperationFollowUpText で『結果: <detail>』(read_tool は 16,000 文字、ほかは 4,000 文字) を含む文を作り、system_followup として送る。begin_turn はそれを MessageRole::System で保存し、load_history は保存した役のまま {"role":"system"} として毎ターンのプロンプトに入れる。

影響: 外部やファイルの文に埋め込まれた指示が、承認の後は system の権威で会話に残り続け、以後の各ターンでモデルが従いやすくなる。確認待ちの無い経路 (SC-19 の MCP・SC-51 の web_search) への誘導が効きやすくなる。それ自体で境界は越えない (多層防御の穴)。

検証: 主張どおり。承認の後、フロントは result.context を『結果: {detail}』(read_tool は 16,000 文字、ほかは 4,000 文字) に入れた文を system_followup として送り、begin_turn は MessageRole::System・hidden で保存し、load_history は保存した役のまま {"role":"system"} で毎ターン入れる。同じ結果をターン内で通す settle_pending_result (approval.rs:92-111) は tool の結果の content に入れるので、クリックの経路だけが system に上がる。プロンプト (prompt.rs:270) は取得した本文を『信頼できないデータ』とするが、system の役の文はその対象と読まれにくい。前回の扱い: 『次のターンで結果を system メッセージとして伝える』は chat-agent-upgrade-2026-09-20.md に書かれた既存の設計で、SR-4 (700→4,000 文字)・SR-25 (16,000 文字) はこの経路で渡す量を意識して増やしたが、役の扱いはどこでも検討していない (意図的に受け入れた記録は無い)。system_followup は利用者のクライアントが書く欄なので、利用者自身が任意の system 文を入れられること自体は境界ではない (自分の会話)。それ自体で境界を越えないので low のまま。

元の候補: CHAT-8

### SC-57 読み取りの確認 (confirm_reads) の行でも、編集のツールのカードの差分とヒントでファイルの今の中身がカード無しにモデルへ渡る

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー・変換器
- 場所: `apps/backend-rs/src/ai_chat/approval.rs:139-160`、`apps/backend-rs/src/ai_chat/tools.rs:461-492`、`apps/backend-rs/src/ai_chat/fs_helpers.rs:389-400`、`apps/backend-rs/src/ai_chat/fs_helpers.rs:330-345`、`apps/backend-rs/src/ai_chat/safety.rs:117-184`、`apps/backend-rs/src/ai_chat/prompt.rs:140-145`
- 既知: SR-25 の修正の範囲の外に残っていた

READ_TOOLS は検索と読み取りの 12 個だけで、edit_file_lines・edit_file_replace・write_file (overwrite) は read_confirmation_card の対象外。edit_file_lines は start_line/end_line だけで作れ、カードの preview.diff (unified_diff、160 行まで) に置き換える前の行がそのまま入る。edit_file_replace の不一致のエラーは search_mismatch_hint で近い箇所の本文を返す。tool_result_message は pending_operation を ai_visible_value (文字列 4,000 字まで) でモデルに見せる。

影響: SR-25 が想定する乗っ取られた別ノードのモデルが、利用者が直近 6 時間に (どの会話でも) 読ませたテキストファイルの中身を、読み取りの確認なしに繰り返し取り出せる。範囲は read 記録のあるファイルに限られる。

検証: 主張どおり。READ_TOOLS は 12 個で編集系を含まず、edit_file_lines・edit_file_replace・write_file (overwrite) は read_confirmation_card を通らない。どれも set_pending_diff で unified_diff (前後 3 行、160 行まで) を preview.diff に入れ、tool_result_message は pending_operation を ai_visible_value (文字列 4,000 字、diff のキーは伏せない) でモデルに見せる。edit_file_replace の不一致のヒントも本文を最大 600 字返す (verify の後なので同じ前提)。唯一の前提の verify_read_before_edit は (uid, 正規化パス) → sha256 のプロセス全体の表 (TTL 既定 6 時間) で、会話にも行にも結び付かない。記録は read_file の実行 (fs_helpers.rs:106、read_tool のカードの承認後も同じ) と AI の書き込みの後に付く。前回の扱い: prs の SR-25 は『ファイルを読む・探す 12 のツールと input_files 付きの run_code』をカードにしたと書き、編集系の差分を範囲外にした判断の記録は無い (抜け)。制約: confirm_reads の行のモデルは list_files・search_files もカードなので、パスは会話の履歴か推測で知る必要がある (SC-55 の文言の差と、無いパスの path not found で当てられる)。読めるのは同じ利用者が直近 6 時間にどこかの会話で読ませた (か AI が書いた) テキストだけ (AI_EDIT_REQUIRE_READ=false なら見える全テキスト)。前提 (別ノードの乗っ取り) と範囲が狭いので low のまま。

元の候補: CHAT-9

### SC-58 ffmpeg_convert のカードは最初の 1 件だけを出し、承認すると件数に上限の無い sources を全部変換して書き込む

- 攻撃者: プロンプトインジェクション
- 場所: `apps/backend-rs/src/ai_chat/tools.rs:740-804`、`apps/backend-rs/src/ai_chat/operations.rs:465-563`、`apps/frontend-web/src/components/AIChat/ToolTraceView.tsx:488-510`

dispatch_tool の ffmpeg_convert は source / sources / files を件数の上限なしに集め、全部を pending_args.sources に入れるが、カードの summary と target は `sources.first()` だけ (`ffmpeg 変換を開始します: <1 件目>`)。preview.arguments も無いので、画面のカードは残りの件数も path も出さない。execute_ffmpeg_operation は sources の全部について変換のジョブを起こし、それぞれ元と同じフォルダへ新しいファイルを書く。

影響: 読んだ文書の指示で、利用者が『1 件の変換』と見て承認したカードが、利用者の書けるフォルダ全体の動画や音声を何百件も変換し、出力ファイルを書き散らす (ディスクと変換キューの消費)。上書きや削除は起きない。

検証: 主張どおり (行番号は今の木で tools.rs:751-810)。dispatch は source / sources / files を件数の上限なしに集めて pending_args.sources に全部入れるが、target と summary は sources.first() だけ。カードの描画 (renderPendingOperation) は summary・diff・arguments (このカードには無い)・warning・target.path だけで、件数も 2 件目以降も出ない。execute_ffmpeg_operation は sort・dedup した全部について ensure_conversion_output_writable の後に start_job を起こし、元と同じフォルダへ新しい名前で書く。start_job にも件数や利用者ごとの上限は無い。書き込めるのは利用者が書けるフォルダだけで、上書き・削除は無い (変換 API で利用者自身ができることの範囲)。前回の扱い: plan の SR-4 は yt-dlp だけ、PA-321 は yt_dlp_download を 1 件に絞った件で、ffmpeg_convert の複数件を受け入れた記録は無い。同意の材料が欠ける (カードが範囲を偽る) ことと、ディスクと変換キューの消費。low のまま。

元の候補: CHAT-10

### SC-59 task の委任は、読み取りの確認を求める別ノードの行へ、親が読んだ内容を詰めた prompt をカード無しで送れる

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー・変換器
- 場所: `apps/backend-rs/src/ai_chat/subagent.rs:65-76`、`apps/backend-rs/src/ai_chat/subagent.rs:528-570`、`apps/backend-rs/src/ai_chat/subagent.rs:337-345`、`apps/backend-rs/src/ai_chat/approval.rs:155-205`
- 既知: SR-25 の修正の範囲の外に残っていた

delegable_rows は外部の API の行だけを外し、別ノードの行 (confirm_reads が既定で有効) へは自由に委任させる。run_task_tool はカードを作らず、spec.prompt (親のモデルが書いた任意の文、長さの上限なし) を子の行へ user のメッセージとして送る。read_confirmation_card が掛かるのは子が呼ぶ読むツールだけで、親がこの機械の行なら親の読み取りにもカードは出ない。

影響: SR-25 が乗っ取りを想定する別ノードのモデルに、利用者がローカルの行で読ませたファイルの中身が、委任の prompt として確認なしに渡る。読んだ文書に『調査を task に任せ、本文を添えよ』と書けば起こせる。

検証: 主張どおり。delegable_rows は外部の API の行だけを外し、ほかのノードの行 (confirm_reads は未設定なら有効、config.rs:344) は残す。pick_subagent_row は model_id が無ければ親と別グループの行を先に選ぶ。run_task_tool はカードを作らず、spec.prompt (長さの上限なし、件数は 4 件まで) を子の行へ user のメッセージとして送る (subagent.rs:339-345)。カードが掛かるのは子が呼ぶ読むツールだけ。前回の扱い: prs の SR-25 の『方針の表と違うところ』は『親が確認の要る行なら子も確かめる』(親→子の向き) だけを決めており、親がこの機械の行で子がほかのノードの行という逆向きの委任の prompt は検討していない。意図的な除外の記録は無く抜け。プロンプトインジェクションが無くても、親が委任の prompt に読んだ本文を書けば (要約の分担などで普通に起きる) そのノードに届く。届くのは親が prompt に書いた分だけで、子が自分で読むものはカードになる。前提 (別ノードの乗っ取り) と量が限られるので low のまま。

元の候補: CHAT-11

### SC-60 stdio の MCP サーバーはバックエンドと同じ root で動くので、環境を外しても (SR-69) /proc の environ や backend.env から秘密を読め、モデルの引数も root の権限で処理される

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー・変換器
- 場所: `apps/backend-rs/src/ai_chat/mcp.rs:323-345`、`apps/backend-rs/src/ai_chat/mcp.rs:389-419`
- 既知: SR-69 の修正の範囲の外に残っていた

create_mcp_client の stdio 分岐は StdioTransport::create_with_server_launch で `/usr/bin/env -u ... -- <command> <args>` を起動するだけで、uid・gid・名前空間を変えない。rag-backend は root で動くので、MCP サーバーとその子 (npx が取ってくるパッケージを含む) は root のまま。

影響: 管理者が入れた MCP サーバー (や npx で毎回取る依存) が乗っ取られている・欠陥を持つとき、内部トークンと全部の秘密、データディレクトリ、ホストの全体に届く。SR-69 の環境の掃除は境界として効いていない。

検証 (候補との違いあり): コードの事実は主張どおり。stdio の MCP は `/usr/bin/env -u ... -- <command>` を StdioTransport で起動するだけで uid・gid・名前空間を変えず、rag-backend.service に User= は無い (root、UMask=0077 だけ)。バックエンドは PR_SET_DUMPABLE を落としていない (forbid_inspection は索引ワーカーだけ) ので、root の子は /proc/<backend>/environ も backend.env も読める。主張と違う点: (1) root のまま動かすことは意図的な判断として記録がある。prs の SR-44 の『対象外にしたもの』に『ai_chat/mcp.rs: 管理者が設定した stdio の MCP サーバー。環境は SR-69 で空にした』とある。(2) 登録できるのは backend.env (0600 root) か AI_MCP_CONFIG_PATH のファイルを書ける者、つまりホストの root だけで、Web の設定画面からは変えられない。管理者が選んだプログラムを root で動かすこと自体は『アプリの管理者 → root は境界でない』に当たる。(3) SR-69 の掃除は、元の調査が挙げた 2 つの筋のうち『環境を返すツールをモデル経由で呼ばれる』には効いている (サーバーの環境に秘密が無い)。なお MCP の子は rust-mcp-transport の中で Command::new されるので、converter.rs の every_program_the_crate_starts_is_accounted_for の表 (この crate の中の Command::new だけを見る) には載らず、除外の記録は prs の文だけ。効かないのはもう 1 つの『第三者のパッケージの MCP サーバーの侵害』(悪意のあるコードが root で動く) だけ。だから『境界として効いていない』は言い過ぎで、正しくは『SR-69 が自分で挙げた筋の片方を閉じておらず、SR-44 の除外の理由がその片方に頼っている』。モデルの引数を root で処理する面は、MCP サーバー自身のパス検査などの欠陥が前提 (パーサの欠陥と同じ型)。前提が重く、MCP は既定で無い ({}) ので SR-69 と同じ low のまま。

元の候補: CHAT-12

### SC-61 人物グループの変更・削除は見えるだけで通り、外す・移す操作は呼び手が変えられないグループからも人を抜いて空になったグループを消す

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/photos/people.rs:139`、`apps/backend-rs/src/api/photos/people.rs:102`、`apps/backend-rs/src/api/photos/people.rs:171`、`apps/backend-rs/src/api/photos/people.rs:228`、`apps/backend-rs/src/api/photos/visibility.rs:285`、`apps/backend-rs/src/api/photos/visibility.rs:333`、`apps/backend-rs/src/stores/photo_store/people.rs:772`、`apps/backend-rs/src/stores/photo_store/people.rs:834`、`apps/backend-rs/src/stores/photo_store/people.rs:690`
- 既知: SR-22 の修正の範囲の外に残っていた

人物グループ (photo_person_groups) は持ち主を持たず、変更の判定は require_person_group_visible / group_members_visible (メンバー全員が見える) だけで、SR-22 で人物・クラスタ・顔に入れた書き込みの判定 (person_writable 等) が無い。unassign_people_from_person_groups と move_people_to_person_group (exclusive の作成・更新も) は、指定した人物を『全グループ』から外し (people.rs:792-806, 851-866)、空になったグループと親を delete_emptied_person_groups で消す。対象の人物が見えることしか確かめず、外される側のグループが呼び手に見えるか・変えられるかは見ない。parent_group_ids (create/patch) は存在と循環だけを見て、親のグループが見えるかを確かめない。

影響: 写真を読むだけの共有を受けた利用者が、その写真の人物を含む他人のグループの名前を変え・消し、見えないメンバーのいるグループからも人を抜いて空にして消せる (他人の整理の改ざん)。見えないグループの id が親・子として一覧に出る。

検証 (候補との違いあり): 成り立つ部分: グループの変更・削除の判定は require_person_group_visible (メンバー全員が見える、空なら誰でも) だけで、SR-22 の person_writable に当たる書き込みの判定が無い。unassign / move (と exclusive の作成・更新) は person_id の全 membership を DELETE するので、呼び手に見えないメンバーを含む他人のグループからも、見える人物を外せる。クラスタの無い人物は全員に見える (visibility.rs:133) ので、その人物は誰でも全グループから外せる。replace_person_group_parents は存在と循環だけを見て、見えないグループを親にでき (存在の有無はエラー文で分かる)、list_person_groups は parent_group_ids / child_group_ids を絞らずに返す。違う部分: 『見えないメンバーのいるグループを空にして消せる』は成り立たない。delete_emptied_person_groups (people.rs:881-922) はメンバーも子も無くなったグループだけを消すので、見えないメンバーが残るグループは消えない。消えるのは、呼び手が外した (見える) 人物だけだったグループと、メンバーの無い親だけで、どちらも delete_person_group の規則 (メンバー全員が見える・空なら誰でも) でも消せるもの。

元の候補: OPS-2

### SC-62 類似グループの状態の変更は 1 枚見えるだけで通り、他人の非公開の写真と組んだグループの存在・group_key・score を返す

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/photos/faces.rs:371`、`apps/backend-rs/src/api/photos/visibility.rs:355`、`apps/backend-rs/src/stores/photo_store/similarity.rs:181`、`apps/backend-rs/src/stores/photo_store/similarity.rs:532`、`apps/backend-rs/src/stores/photo_store/similarity.rs:654`

類似グループは全利用者の写真から作られる (refresh_similarity_for_asset の候補の SQL は時刻の窓と phash だけで、所有者で絞らない)。patch_similarity_group は require_similarity_group_visible (見える項目が 1 つ以上) だけで共有のグループの status を書き換える。一覧 (list_visible_similarity_groups) が求める『見える項目が 2 つ以上』より緩い。応答は項目を見えるものに絞るが、group_key ("similar_<基点の asset id>_<phash の先頭>")・score (最も近い候補との類似度)・reason はグループのまま返す。

影響: 自分の写真が他人の非公開の写真の近似重複としてグループになっていることが、グループ id を PATCH で引くと 200/404 で分かる (他人がその写真を持つかの照会)。グループの状態 (accepted・dismissed) を持ち主に断りなく変えられる。

検証: 候補の SELECT は photo_asset_view を id・phash・時刻の窓だけで引き、所有者・可視性の条件が無いので、グループは利用者をまたぐ。patch_similarity_group は require_similarity_group_visible (見える項目が 1 つ以上) だけで update_similarity_group_status を呼び、書き込み権の判定は無い。一覧は見える項目 2 つ以上 (similarity.rs:88-93) を求めるので、PATCH の方が緩い。similarity_group_response は items と representative_asset_id を見えるものに絞るが、group_key (基点の asset id と phash の先頭)・score・reason・status はそのまま返す。グループ id は連番。既存のテスト a_hidden_similarity_group_is_not_changed は全部見えないグループしか見ていない。

元の候補: OPS-3

### SC-63 顔の移動先のクラスタは見えるだけで足り、他人のクラスタに書けない顔を入れてその利用者をクラスタの統合・割り当てから締め出せる

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/photos/faces.rs:164`、`apps/backend-rs/src/api/photos/visibility.rs:390`、`apps/backend-rs/src/stores/photo_store/faces.rs:165`
- 既知: SR-22 の修正の範囲の外に残っていた

move_face は移す顔の写真への書き込み (require_face_writable) を求めるが、移動先 target_cluster_id は clusters_visible (見える顔が 1 つ) しか見ない。merge_face_clusters と assign_cluster_to_person は移動先にも require_clusters_writable を求めており、move_face だけが SR-22 の規則から外れている。

影響: 読むだけの共有を受けた利用者が、共有元の利用者のクラスタに自分の顔を 1 つ入れて、そのクラスタの統合・人物への割り当て・作成者でない人物の改名を共有元から奪える。管理者の見る代表と件数も書き換わる。

検証: move_face は移す顔に require_face_writable を求めるが、移動先は clusters_visible だけ。store の move_face_to_cluster は ensure_cluster_exists だけで manual_cluster_id を書く。merge_face_clusters は移動先を含めて require_clusters_writable、assign (people.rs:274・335) も同じで、move_face だけが外れている。移動先のクラスタは呼び手の (相手が書けない) 写真を含むことになり、clusters_writable は全写真への書き込みを求めるので、相手 (管理者でも人物の作成者でもない) はそのクラスタの統合・割り当て・人物の改名で 403 になり、相手からは呼び手の顔を外せない (require_face_writable)。補足: 同じ締め出しは、同じ人の写真を上げるだけで自動クラスタ (SC-20 と prs の『自動クラスタが利用者をまたぐ』) でも起きる。この候補で増えるのは、顔の類似に関係なく、見えるクラスタを狙って起こせる点。

元の候補: OPS-4

### SC-64 写真の SSE は、他人のフォルダの移動 (AssetsMoved の件数) と起動時の全件の走査の件数を、全購読者とアルバムの共有の匿名の閲覧者に流す

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/photos/events.rs:198`、`apps/backend-rs/src/api/photos/events.rs:83`、`apps/backend-rs/src/api/shares.rs:3366`、`apps/backend-rs/src/workers/photo_event_worker.rs:552`、`apps/backend-rs/src/api/photos/assets.rs:426`

photo_event_relevant は ScanCompleted と DerivativesInvalidated を常に true にし、AssetsMoved は scope_root の無い (ログイン済みの) 購読者には常に true にする。redact_photo_event_for_client はパスを消すが count は残す。アルバムの共有の SSE (stream_public_photo_events) は ScanCompleted・AssetsMoved・DerivativesInvalidated を全部 relevant にしている。AssetsMoved の count は count_assets_under_path (呼び手の可視性で絞らない全件) で、ScanCompleted の scanned/indexed は全利用者のメディアの数。

影響: 一般ユーザーは、他人がいつ何件の写真のあるフォルダを移したか・名前を変えたかを実時間で知る。アルバムの共有リンクを持つ匿名の閲覧者も、サーバーの写真の総数と、どの利用者のものでもフォルダの移動の件数を受け取る (軽微なメタデータの漏れ)。

検証: photo_event_relevant は ScanCompleted と DerivativesInvalidated を常に true、AssetsMoved は scope_root が None (ログイン済みの購読者。scope_root は serde(skip) でクライアントは付けられない) なら常に true。redact_photo_event_for_client は AssetsMoved の old/new path を空にするが count は残す。count は count_assets_under_path (inode_paths の接頭辞で全件を数え、可視性の条件なし)。アルバムの共有の SSE (shares.rs:3366-3368) は 3 種とも relevant。補足: フォルダの共有の SSE (scope_root あり) も ScanCompleted と DerivativesInvalidated は通るので、匿名の閲覧者は件数 (scanned・indexed・queued・skipped・count) を受け取る。AssetsMoved はフォルダの共有では共有の下に絞られる。

元の候補: OPS-6

### SC-65 写真の last_error と derivative_error に AI ノードへの要求の失敗文 (URL を含む) と変換器の stderr が入り、写真を見られる一般ユーザーに返る

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/workers/photo_index_worker.rs:191`、`apps/backend-rs/src/workers/photo_index_worker.rs:1378`、`apps/backend-rs/src/workers/photo_index_worker.rs:1543`、`apps/backend-rs/src/stores/photo_store/assets.rs:404`、`apps/backend-rs/src/workers/photo_preview_worker.rs:210`、`apps/backend-rs/src/api/photos/preview.rs:1385`、`apps/backend-rs/src/stores/photo_store/assets.rs:1076`、`apps/ai-worker/main.py:549`
- 既知: SR-51 の修正の範囲の外に残っていた

写真の解析の失敗は、reqwest のエラー文 ("error sending request for url (http://<AI ノード>:<port>/api/ai/photo/analyze)" の形で URL を含む)・AI ワーカーの 500 の detail (Python の例外の str)・HTTP の本文をそのまま child result の error にし、combine_child_results が result.error にまとめ、apply_index_result が photo_assets.last_error に保存する。プレビューの失敗は "ffmpeg failed: <stderr>" を derivative_error に保存する。PhotoAsset はこの 2 列を serde でそのまま出す (ASSET_SELECT_COLUMNS に入っている)。

影響: 写真を 1 枚見られる一般ユーザー (読むだけの共有の受け手を含む) が、AI ノードの内部アドレスとポート、AI ワーカーの例外文 (ファイルパスやモデルの場所を含みうる)、変換器のエラー出力を読める (内部の情報の漏れ)。

検証: 経路を確かめた: post_analyze / analyze_image の Err は reqwest の Error の to_string() (reqwest 0.12 の Display は要求の URL を含み、without_url はこの経路で呼ばれていない) か『HTTP <status>: <本文>』。analyze_inputs_individually が要素の error にし、face/clip_child_result が Err にし、task_queue.fail が回数切れで子の結果 {"error": ...} にする。combine_child_results は errors を result.error にまとめ、apply_index_result の UPDATE が last_error に入れる。ai-worker は例外の str(e) を 500 の detail で返す。接続そのものが落ちたときは photo_service_reachable が偽になり release されるので、URL 入りの文が残るのは主に到達できるのに要求が失敗・時間切れになったとき。プレビューは run_ffmpeg の stderr を derivative_error に入れる (SR-44 で入力は記述子になったので、出るのは出力の一時パスなどサーバー内の情報)。PhotoAsset は Serialize でこの 2 列を持ち、PhotoAssetResponse が flatten で返す。補足: 公開共有の応答 (PublicPhotoAssetResponse も PhotoAsset を flatten し、public_photo_asset_response は virtual_path だけ書き換える) にも 2 列が出るので、共有リンクを持つ匿名の閲覧者にも届く。

元の候補: OPS-7

### SC-66 メールと HTML のプレビューの CSP の meta を置く位置を正規表現のコメントの読み方で決めるため、HTML の空コメント (<!-->・<!--->) や --!> の後ろに書いた要素が meta より先に解釈され、meta が body に入って無効になる

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/utils/htmlPreviewSrcDoc.ts:37`、`apps/frontend-web/src/utils/htmlPreviewSrcDoc.ts:50`、`apps/frontend-web/src/utils/mailSrcDoc.ts:39`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EmailPreview.tsx:298`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/MsgPreview.tsx:200`、`apps/frontend-web/src/components/FileExplorer/Viewers/Code/TextEditor.tsx:776`、`async-setup.sh:3813`
- 既知: SR-77 の修正の範囲の外に残っていた

withLeadingMeta は LEADING_DOCTYPE (/^(?:\s|<!--[\s\S]*?-->)*<!doctype[^>]*>/i) が当たれば、その doctype の直後に CSP の meta を差す。正規表現はコメントを『<!-- から最初の --> まで』と読むが、HTML のトークナイザは <!--> と <!---> をその場で閉じた空コメントとし、--!> でもコメントを閉じる。そのため『先頭のコメントに見える部分』の中に書いた要素 (img・link など) は、ブラウザでは meta より前の本物の要素として解釈され、その時点で head が閉じて body が始まる。後から来る meta は body に入り、CSP の meta は head の中でしか効かないので無視される。

影響: 細工した .eml・.msg・.mbox・.html をプレビューしただけで、本文に書いた外部の画像・スタイルシート・フォントが読み込まれ、開封の事実・時刻・閲覧者の IP が相手に届く (SR-77 が塞いだはずの開封通知)。スクリプトはどちらの sandbox でも動かない。「スクリプトを実行」の後の preview-frame でも meta の connect-src 'none' が外れる。

検証: LEADING_DOCTYPE は先頭のコメントを『<!-- から最初の --> まで』と読む。HTML のトークナイザは <!--> と <!---> をその場で閉じ、--!> でも閉じるので、正規表現が 1 つのコメントと見た範囲の中の要素が先に本物の要素として解かれ (before head で img などが来ると head を暗黙に開いてすぐ閉じ body に入る)、doctype の直後に差した meta は body の中になる。HTML の仕様では http-equiv=Content-Security-Policy の meta は head の子でなければ無視される。mailSrcDoc.test.ts の SR-77 の 3 本はこの閉じ方を扱っていない。meta が効かないときに何が起きるか: (a) .eml/.msg は sandbox="" (スクリプト不可)、srcdoc が受け継ぐ SPA の CSP (async-setup.sh:3813) は script-src・worker-src・object-src・base-uri だけなので、外部の画像・スタイルシート・フォントが読まれ、開封・時刻・IP が置いた人に届く (SR-77 が塞いだはずのもの)。(b) HTML のスクリプト無しの表示は sandbox="allow-popups" の srcDoc で、同じく外部の取得だけ。(c) 『スクリプトを実行』の後は preview-frame.html (ヘッダの CSP は sandbox allow-scripts allow-popups だけ) に document.write されるので、meta の connect-src 'none' が外れ、作者のスクリプトが fetch で外へ送れる。ただし埋め込むファイルはサーバーが『最後に書いた人も読めるか』を確かめていて (TextEditor.tsx:301-305 のコメントと PA-315 の通り、もともとフレームの遷移やポップアップでは持ち出せる前提)、作者が読めないものは中に入らないので、増える被害は閲覧者のメタデータだけ。どの経路でもアプリのオリジンでスクリプトは動かない。SR-77 と同じ low。

元の候補: WEB-1

### SC-67 AsciiDoc・MHTML・ノートブックの HTML 出力・EPUB の章・HLS のプレイリスト・ファイルのプレビューの Mermaid 図は、ファイルに書いた外部の URL を開いただけで読み込む (マークダウンの画像とメールだけが止めている)

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Code/AsciidocPreview.tsx:81`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/MhtmlPreview.tsx:215`、`apps/frontend-web/src/components/FileExplorer/Viewers/Code/IpynbPreview.tsx:174`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EpubPreview.tsx:376`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EpubPreview.tsx:196`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EpubPreview.tsx:427`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/PlaylistPreview.tsx:61`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/PlaylistPreview.tsx:122`、`apps/frontend-web/src/components/Markdown/GrowiMarkdownPreview.tsx:472`、`apps/frontend-web/src/components/FileExplorer/Viewers/Code/TextEditor.tsx:838`、`apps/frontend-web/src/components/FileExplorer/Viewers/Common/siblings.ts:160`、`async-setup.sh:3813`

ファイルのプレビューで外部への自動の取得を止める仕組みが形式ごとにばらばらで、次の経路には何も無い。(1) AsciidocPreview は asciidoctor の出力 (image:: の https の URL はそのまま <img src>) を CSP の meta の無い srcDoc に入れる。(2) MhtmlPreview は本文の HTML を CSP の meta 無しで srcDoc に入れる (パーツに無い外部参照はそのまま)。(3) IpynbPreview の SafeHtmlOutput は text/html の出力を CSP の meta 無しで srcDoc に入れる。(4) EpubPreview は isExternalUrl の src・<link rel=stylesheet>・CSS の url() を書き換えずに残す (isExternalUrl で return)。(5) PlaylistPreview の rewriteManifest は scheme:// で始まる URI (セグメント・入れ子のプレイリスト・#EXT-X-KEY の URI) を書き換えずに残し、hls.js は loadSource の直後 (autoStartLoad の既定) にそれを取りに行く。(6) マークダウンと .mmd のプレビューの Mermaid は、allowImageSrc を渡さないので withoutDisallowedSvgResources を通らず、`A@{ img: ... }` や style の url() の外部 URL が残る。マークダウンの画像は urlTransform → createAssetResolver が外部の URL を data:, にし (siblings.ts:160 のコメント『off-origin fetch a preview must not make on the user's behalf』)、メールと HTML のプレビューは CSP の meta で止めているのと食い違う。

影響: 細工した .adoc・.mht・.ipynb・.epub・.m3u8・.md/.mmd を共有フォルダに置くと、それを開いた他人の IP・開いた時刻・開いた事実 (と UA) が置いた人のサーバーに届く (トラッキングピクセル)。閉じたネットワークの構成でも外へ出る要求が発生する。スクリプトの実行や本文の持ち出しは無い。

検証: 6 経路とも主張どおり。(1) Asciidoc の srcDoc は固定の head に CSP の meta が無く sandbox=""。(2) MHTML はパーツに無い参照を残し、script と on* を消すだけで meta 無し、sandbox=""。(3) ノートブックの text/html の出力は meta 無しで sandbox="allow-same-origin"。(4) EPUB は isExternalUrl の url()・stylesheet の link・src/poster/href を残す (EpubPreview.tsx:196・:376・:427)。(5) HLS の rewriteManifest は外部の URI をそのまま返し、hls.js はアプリの文書の中で loadSource 直後に入れ子のプレイリストと断片を取りに行く (再生の操作は要らない)。(6) ファイルのプレビューの Mermaid は allowImageSrc を渡さないので withoutDisallowedSvgResources を通らない (GrowiMarkdownPreview.tsx:472 の分岐、TextEditor.tsx:838 の呼び出し)。どの srcdoc も受け継ぐのは SPA の CSP だけで、img-src・style-src・font-src・connect-src・default-src が無い。sandbox は画像やスタイルシートの取得を止めない。siblings.ts:157-166 のコメントが言う『プレビューは利用者に代わって外へ取りに行かない』方針と食い違う。影響は開いた人の IP・時刻・開いた事実と UA が置いた人に届くことだけで、スクリプトの実行や本文の持ち出しは無いので low のまま。既知の文書 (remaining.md・prs の『気づいた別の問題』) には無い。

元の候補: WEB-2

### SC-68 EPUB の章の掃除が meta (refresh)・base・frameset/frame を残し、章の iframe が allow-scripts の sandbox なので、章を開くとビューアの枠が外部のページに遷移し、そのページのスクリプトがアプリの画面の中で動く

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EpubPreview.tsx:351`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EpubPreview.tsx:370`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EpubPreview.tsx:767`

sanitizeDocument は script・iframe・object・embed と on* / srcdoc の属性だけを消す。<meta http-equiv="refresh">・<base>・<frameset>/<frame> は残る。章の iframe は sandbox="allow-scripts allow-popups" (epub-bridge.js を動かすため) で、HTML の仕様では allow-scripts があると sandboxed automatic features の旗が外れ、meta の refresh が効く。SPA の CSP (srcdoc が受け継ぐ) には遷移を止める指示が無い。

影響: 細工した .epub を開いた他人のビューアの枠に、置いた人のサーバーのページが (スクリプト付きで) 表示される。アプリの画面の中に偽のログイン画面などを出せ、開いた事実と IP も届く。アプリのオリジンでのスクリプトの実行ではない。

検証: sanitizeDocument は script・iframe・object・embed と on*・srcdoc だけを消し、meta (http-equiv=refresh)・base・frameset/frame は残る (foliate 側の bookSanitize.ts:43 は meta・base・frame・frameset を禁止しているのと食い違う)。章の iframe は sandbox="allow-scripts allow-popups" (epub-bridge.js を動かすため)。HTML の仕様では sandboxed automatic features の旗は allow-scripts で外れるので、meta の refresh (宣言的リフレッシュ) は効き、枠が外部のページに遷移する。frameset/frame でも外部のページを枠の中に入れられる。枠の外に出られるか: sandbox に allow-top-navigation・allow-top-navigation-by-user-activation・allow-same-origin・allow-popups-to-escape-sandbox・allow-forms が無いので、遷移先も同じ sandbox の旗を持ち、opaque origin のまま、トップの画面は動かせず、ポップアップも sandbox を引き継ぐ (開くには利用者の操作が要る)。javascript: への refresh は仕様で無視される。SPA の CSP には frame-src・child-src・default-src が無いので遷移先は絞られない。親の message の受け手 (:581-596) は source が章の枠のときに章の切り替えだけをするので、遷移先から送られても章が変わるだけ。よって影響は、ビューアの枠の中に置いた人のサーバーのページ (スクリプト付き) が出ること (枠の中の偽の入力画面、開封と IP の通知) に限られ、アプリのオリジンや Cookie には届かない。finder の low のまま。

元の候補: WEB-3

### SC-69 svgSanitize は要素だけを歩き、XML として解いて XML で書き出した文字列を HTML として差し込むので、処理命令と CDATA が HTML では別の要素に読み替わる余地が残る (今の呼び手の出力には現れない、多層防御)

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/utils/svgSanitize.ts:71`、`apps/frontend-web/src/utils/svgSanitize.ts:79`、`apps/frontend-web/src/utils/svgSanitize.ts:95`、`apps/frontend-web/src/utils/svgSanitize.ts:105`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/GerberViewer.tsx:461`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/GerberViewer.tsx:479`

sanitizeSvgMarkup は image/svg+xml で解き、TreeWalker を SHOW_ELEMENT で回して要素と属性だけを掃除し、root.innerHTML (XML の直列化) を返す。呼び手はそれを dangerouslySetInnerHTML で HTML の文書に入れる。XML の処理命令 (<?x ... ?>、データに '>' を含められる) と CDATA 区間は掃除の対象外で、そのまま書き出される。HTML のトークナイザは '<?' を '>' までの偽のコメントとして読むので、処理命令のデータの '>' より後ろは HTML の要素として解釈される (SVG の中でも img などは HTML に抜ける)。また属性名は小文字の文字列で比べるので、XLink の名前空間に別の接頭辞を付けた href (例 x:href) は URL 属性として見ない (sanitizeSvgElement で DOM のまま差し込む経路では有効な参照になる)。

影響: 今は無し。呼び手が増えるか、レンダラが処理命令・CDATA・任意の属性名をファイルから写すようになると、アプリの DOM への HTML の差し込み (本番では CSP でスクリプトは止まるが、外部の取得・フォーム・偽の画面は出せる。CSP の無い dev では XSS) になる。

検証: コードの事実は主張どおり。scrubSvgTree は SHOW_ELEMENT で要素と属性だけを歩き、処理命令・CDATA・コメントのノードは残る。sanitizeSvgMarkup は XML の直列化 (root.innerHTML) を返し、GerberViewer はそれを <svg>/<g> の dangerouslySetInnerHTML (SVG を文脈とする HTML の断片の解析) に入れる。HTML のトークナイザは '<?' を最初の '>' までの偽のコメントとして読み、foreign content の中でも img などは HTML の要素として抜けるので、データに '>' を含む処理命令が出力に現れれば HTML の差し込みになる。属性名は attr.name.toLowerCase() と 'href'/'xlink:href'/'src' の比較なので、XLink の名前空間に別の接頭辞を付けた属性は URL として見ない (sanitizeSvgElement で DOM のまま入れる経路でだけ意味を持つ)。ただし今の呼び手では成り立たない: GerberViewer に入るのは gerber-to-svg / pcb-stackup が組み立てた幾何の文字列 (ファイルの文字列を処理命令・CDATA・属性名として写さない) で、GraphvizPreview の viz.renderSVGElement は Graphviz が決めた属性名と、それが宣言した xlink の接頭辞しか出さない (DOT の値は属性値に入るだけ)。Graphviz の要素は DOM のまま appendChild するので、処理命令やコメントが残っても再解析されない。本番では SPA の CSP がインラインのハンドラを止める (ただし SC-23 で外せる)。将来の呼び手のための多層防御として low のまま。

元の候補: WEB-4

### SC-70 チャットの「フルアクセス」とモデルの行の選択を、利用者で分けないブラウザの localStorage に置き、ログアウトでも消さないので、同じブラウザで次にログインした人のチャットが前の人の選んだ確認なしのモード・外部の API の行で始まる

- 攻撃者: プロンプトインジェクション
- 場所: `apps/frontend-web/src/components/AIChat/AIChat.tsx:172`、`apps/frontend-web/src/components/AIChat/AIChat.tsx:204`、`apps/frontend-web/src/components/AIChat/AIChat.tsx:1770`、`apps/frontend-web/src/components/UserProvider.tsx:44`、`apps/backend-rs/src/api/auth.rs:941`

AIChat は permission_mode ('full' | 'ask') を localStorage の 'aiChat.permissionMode' から初期化し、そのまま毎回の要求の permission_mode として送る。既定のモデルの行も 'aiChat.modelId' から取る。どちらのキーも uid を含まず、ログアウト (UserProvider の logout は /api/auth/logout への遷移だけ、logout_handler は Cookie を消すだけで Clear-Site-Data を付けない) でも消えない。

影響: 家族や共用の PC で、ある人がフルアクセスか外部の API の行を選ぶと、同じブラウザで後からログインした別の人の新しい会話もその設定で始まる。本人が選んでいないのに、プロンプトインジェクションによる書き込み・削除が確認待ちを通らず、読んだファイルの中身が外部の API に送られる (SR-45 の『利用者が明示する』の前提が崩れる)。秘密 (トークン) はブラウザの保存領域に置いていない。

検証: 主張どおり。'aiChat.permissionMode' と 'aiChat.modelId' は uid を含まないキーで localStorage に置かれ、初期値としてそのまま要求の permission_mode / model_id になる。ログアウトはフロントが /api/auth/logout へ遷移するだけで、logout_handler はセッションの行と Cookie を消すが Clear-Site-Data を返さず、フロントにも利用者が替わったときに戻す処理は無い。サーバーは ApprovalPolicy::from_request で要求の permission_mode をそのまま使う (管理者が ai_chat_full_access_enabled を切っていれば ask)。和らげる点: 入力欄のチップと枠 (is-full、ShieldAlert と『フルアクセス』の文言) で今の状態は常に見えている。auto_approve_kinds は ref だけで保存されない。モデルの行の一覧は誰でも同じなので、残るのは本人の同意の問題だけ。前提が同じブラウザのプロファイルを複数の利用者が使い、さらにプロンプトインジェクションが要るので low のまま。

元の候補: WEB-5

### SC-71 マークダウンの class の許可リストの modal(?:-.+)? がアプリ自身のダイアログの class (modal-backdrop・modal-content--fixed、z-index 9999/10000 の position: fixed) を通すので、マークダウンのファイルやチャットの回答がアプリの画面全体を覆う偽のダイアログを描ける

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/Markdown/GrowiMarkdownPreview.tsx:95`、`apps/frontend-web/src/components/Markdown/GrowiMarkdownPreview.tsx:113`、`apps/frontend-web/src/index.css:2683`、`apps/frontend-web/src/index.css:2750`、`apps/frontend-web/src/index.css:160`

sanitizeSchema は全要素の className を bootstrapClassNamePattern で絞るが、その中の modal(?:-.+)? (ほかに text(?:-.+)?・overflow(?:-.+)?・flex(?:-.+)?) はアプリの index.css が持つ全体の class にも当たる。.modal-backdrop は position: fixed; inset: 0; z-index: 9999 で背景をぼかし、.modal-content--fixed は position: fixed で中央・z-index 10000。マークダウンの raw HTML (rehype-raw) でこれらの class を付けた div は、アプリのダイアログと同じ見た目で画面の最前面に出る。

影響: 細工したマークダウン (共有フォルダのファイル)、またはプロンプトインジェクションでモデルに書かせた回答が、アプリの画面全体を覆う「セッションが切れました」のような偽のダイアログと外部へのリンクを、アプリのオリジンの画面の上に出せる (フィッシング・確認待ちのカードの上を覆う UI の偽装)。スクリプトの実行や API の呼び出しは無い。

検証: bootstrapClassNamePattern は modal(?:-.+)?・position(?:-.+)?・z-.+・d(?:-.+)?・text(?:-.+)?・overflow(?:-.+)?・flex(?:-.+)? などを含み、className は全要素に許される。markdown.css にはこれらの Bootstrap 風の class の定義が無く、当たるのはアプリの index.css の全体の class。index.css の規則に正規表現を当てると、position: fixed を持つ規則で通るのは modal-backdrop (inset:0・z-index 9999・背景のぼかし)・modal-content・modal-content--fixed (中央・z-index 10000)。ファイルのプレビューでは祖先の .full-preview-overlay (index.css:2347) が backdrop-filter を持つので fixed の基準はこの枠になるが、枠自体が画面全体を覆う fixed なので、結果は画面全体を覆う偽のダイアログになる。style 属性と form は通らず、button は送信先が無い。スクリプトや API の呼び出しは無く、出せるのは文字・リンク・画像の UI の偽装 (チャットでは確認待ちのカードの上を覆う) だけなので low のまま。

元の候補: WEB-6

### SC-72 root で入れる ai-worker の venv・pnpm・run_code の像の pip が、ハッシュも sdist の禁止も無く、一部は版も固定せずに取る

- 攻撃者: 未認証のインターネット利用者 (配布元・インデックスを乗っ取った者)
- 場所: `async-setup.sh:2859-2864`、`async-setup.sh:4619-4624`、`async-setup.sh:2136`、`async-setup.sh:4630`、`apps/ai-worker/install_worker_requirements.py:41-52`、`apps/ai-worker/install_worker_requirements.py:404-477`、`apps/ai-worker/requirements.lock:5-8`、`deploy/code-sandbox/Dockerfile:19-23`
- 既知: 前回の修正の記録 (security-review-fixes-2026-10-06.md) の「気づいた別の問題」に書かれていた。今のコードでも成り立つ

install_ai_worker と dev の configure_dev_runtime は root で `pip install --upgrade pip wheel setuptools` (版なし) を流し、install_worker_requirements.py は torch・onnxruntime を --index-url (download.pytorch.org / Azure Artifacts の onnxruntime-cuda-12。後者は PyPI を中継する) から、残りを requirements.txt と requirements.lock (-c の制約のみ) で入れる。どれも --require-hashes も --only-binary も無い。lock は『ここに無い新規パッケージは自由に解決』で推移的な依存の一部は版も固定されない。NVIDIA_RUNTIME_BUMPS は `--upgrade nvidia-cuda-runtime-cu12>=12.9,<13` などで常に最新を取る。pnpm は `npm install -g pnpm@<版>` (整合性の固定なし)。run_code の像の pip も版だけ。yt-dlp (SR-80 で --require-hashes --only-binary) と同じ扱いになっていない。

影響: 配布元 (PyPI・pytorch のインデックス・Azure のフィード・npm) か、そこへの経路の一つが侵害されると、コンテナの root でコードが動き、全利用者のデータと全部の秘密に届く。版を固定しない部分は、侵害が起きた後のセットアップでそのまま入る。

検証: 今のコードで成り立つ。本番 (2861) と dev (4621) の両方で root が `pip install --upgrade pip wheel setuptools` を版もハッシュも無しに流し、install_worker_requirements.py の run_pip の 4 か所 (torch・残り・onnxruntime・NVIDIA の引き上げ) はどれも --require-hashes・--only-binary を付けない。requirements*.txt と requirements.lock の sha256 は 0 件で、lock は -c の制約だけ (lock の先頭の注記どおり、無い新規パッケージは自由に解決)。NVIDIA_RUNTIME_BUMPS は範囲指定の --upgrade。pnpm は `npm install -g pnpm@<版>` で整合性の固定が無い。run_code の像は版だけ。インストーラは /root/rag-dev.env を set -a で読んだ環境 (1714-1716) で動くので、sdist のビルドはその環境を継ぐ。prs の段の「気づいた別の問題」(security-review-fixes-2026-10-06.md:349) に同じ観察があり、SR-80 の表の外として残っている。前提は配布元か経路の侵害で、利用者の境界を越える攻撃者の手の届く範囲ではないので low のまま。

元の候補: DEPLOY-2

### SC-73 Authentik の LDAP アウトポストが docker_map_ports でコンテナの全アドレスの 389/636 に公開され、ループバックの外から平文の bind を受ける

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `scripts/setup/configure_authentik.py:317-324`、`async-setup.sh:2622-2636`、`async-setup.sh:436`、`async-setup.sh:827-830`

アウトポストの設定に docker_map_ports: True を入れ、待ち受けるアドレスを決めていない。Authentik の docker のコントローラは、この設定でアウトポストのコンテナの 3389/6636 を docker のホスト (LXD コンテナ) の 389/636 に、アドレスを指定せずに (全アドレスで) 公開する。compose の他のサービス (Qdrant・SearXNG・Collabora・Authentik) は 127.0.0.1 に絞っているのに、ここだけ絞られていない。

影響: ホストの利用者・同じブリッジのコンテナ・compose のコンテナ (Collabora など、細工した文書を解析するもの) が、Caddy と PROXY protocol の送信元の記録を通らずに、利用者のパスワードを LDAP の bind で試せる。平文の 389 なので、ブリッジ上を流れる bind のパスワードも暗号化されない。

検証: リポジトリから言えること: アウトポストの設定は docker_map_ports: True・docker_network: ragstack_default で、待ち受けのアドレスを決める項目は無い。セットアップは /etc/docker/daemon.json の "ip" (公開の既定アドレス) を書かず (grep 0 件)、compose の他のサービスは全部 127.0.0.1: を付けて公開している (2316・2331・2346・2398-2399)。SSSD (2622-2631 は 127.0.0.1:389 を待つ) とバックエンドは SSSD_LDAP_URI の既定 ldap://127.0.0.1:389 を使い、source_config は平文の ldap:// をループバックに限る (827-830)。LXD の proxy は app・auth・AI ゲートウェイ・445 だけ (4538-4557) で 389/636 は外に出さない。前提 (外の知識): Authentik の docker のコントローラは docker_map_ports のとき host 側のポートをアドレス無しで渡し、docker の既定で全アドレス (0.0.0.0) に公開される。これが正しければ、LXD コンテナのブリッジのアドレスの 389/636 が、ホストの利用者と同じブリッジのコンテナから届く。dev で ss -lnt は見ていない (読むだけの規則)。主張との違い: 『ブリッジ上を流れる bind のパスワードが暗号化されない』は、正規の利用者 (SSSD・バックエンド) がループバックで繋ぐので、攻撃者自身の通信の話にしかならない。compose のコンテナは ragstack_default の上でアウトポストのコンテナの 3389 に直に届くので、公開の有無で変わらない (SC-80 の範囲)。残る影響は、ホストのローカルの利用者・ほかの LXD コンテナが Caddy の送信元の記録を通らずにパスワードを試せること。low のまま。

元の候補: DEPLOY-4

### SC-74 sssd.conf (LDAP の bind のパスワード入り) を書いてから 0600 にしている

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `async-setup.sh:2637-2684`

configure_sssd は `cat >/etc/sssd/sssd.conf <<EOF` で ldap_default_authtok (AUTHENTIK_LDAP_BIND_PASSWORD) を含む本文を書き、その後で chmod 0600 する。ファイルが無い最初のセットアップでは、root の umask 022 で 0644 として作られ、書き終えて chmod するまで他人が読める。env ファイル (write_env_file の mktemp)・SearXNG の設定・compose (install -m 0600 /dev/null の後に書く) は SR-37 / PA-179 で「0600 で作ってから書く」に直したが、ここだけ前の形が残る。

影響: 最初のセットアップの数ミリ秒の間に、コンテナのローカルの利用者が bind のパスワードを読める可能性がある。このアカウントは search_full_directory を持つので、LDAP から全利用者・グループの一覧を引ける。

検証: 今のコードで成り立つ。configure_sssd は `cat >/etc/sssd/sssd.conf <<EOF` で ldap_default_authtok を含む本文を書いてから 2684 で chmod 0600 する。コンテナのスクリプトに全体の umask の指定は無く (umask は 2177-2197 の unpack_repo で 022 にして戻すだけ)、root の既定の 022 なので、ファイルが無い初回は 0644 で作られる。2 回目以降は既存の 0600 のファイルを切り詰めて書くのでモードは保たれる。/etc/sssd のモードはパッケージ次第 (Debian/Ubuntu の sssd-common は 0711 と記憶しているが、この木からは確かめられない。0711 でも名前を知っていれば開ける)。窓は初回のセットアップの書き込みから chmod までの間だけで、その時点でコンテナの中に root 以外の足場を持つ者が要るので low のまま。

元の候補: DEPLOY-5

### SC-75 SMB (445) は送信元を渡さない LXD proxy の先にあり、smbd には全員が 127.0.0.1 に見え、失敗の回数の上限も無い

- 攻撃者: 未認証のインターネット利用者
- 場所: `async-setup.sh:4553-4557`、`async-setup.sh:626-633`、`async-setup.sh:2705-2735`、`apps/backend-rs/src/api/smb.rs:92-151`

FS_SMB_ENABLED=true のとき、upsert_proxy rag_smb は proxy_protocol=false (connect=tcp:127.0.0.1:445) で 445 を PUBLIC_BIND_ADDRESS に公開する。smb.conf には hosts allow も無く、tdbsam のアカウントのロックアウト (pdbedit -P "bad lockout attempt") も設定しない。SMB の NT ハッシュは利用者の Authentik のパスワードそのものから作られる (WebDAV の Basic 認証と設定画面で smbpasswd に同期)。

影響: SMB を有効にした構成では、445 に届く者が利用者のパスワード (= Authentik のパスワード) を、回数の上限も送信元ごとの制限も無く試せる。当たれば SMB だけでなく Web・OIDC にもログインできる。送信元が全部 127.0.0.1 なので、運用者も止められない。

検証: 今のコードで成り立つ。upsert_proxy の第 6 引数の既定は false で、rag_smb だけそれを渡さない (4555) ので、LXD の proxy はコンテナの中から 127.0.0.1:445 に繋ぎ、smbd から見える送信元は全部 127.0.0.1。smb.conf (2705-2734) に hosts allow も無く、tdbsam のロックアウトを入れる処理はリポジトリに無い (lockout の grep 0 件。Samba の既定の bad lockout attempt は 0 = 無制限、という前提は外の知識)。api/smb.rs は Authentik で確かめた平文のパスワードを smbpasswd -s -a に標準入力で渡して同期するので、SMB の資格は Authentik のパスワードそのもの。補足: PUBLIC_BIND_ADDRESS の既定は 100.89.33.65 (Tailscale の範囲、179) なので、既定ではインターネットではなくその網の参加者に届く。FS_SMB_ENABLED も既定 false。公開のアドレスに出したときだけ未認証のインターネットから試せる。low のまま。

元の候補: DEPLOY-6

### SC-76 Authentik の bootstrap トークン (akadmin の期限の無い API トークン) が、セットアップの後も公開の Authentik の API で使えるまま残る

- 攻撃者: 未認証のインターネット利用者 (秘密の写しを手に入れた者)
- 場所: `async-setup.sh:439`、`async-setup.sh:2398`、`async-setup.sh:2421`、`async-setup.sh:3935-3941`、`scripts/setup/configure_authentik.py:15-17`

AUTHENTIK_BOOTSTRAP_TOKEN は configure_authentik.py が Authentik を構成するためだけに使うが、compose の authentik-server / worker の環境に毎回渡し、Authentik はこれを akadmin (スーパーユーザー) の API トークンとして持つ (Authentik の bootstrap の既定では期限なし)。セットアップの後に失効・回転させる処理は無い。Authentik のサイト (AUTHENTIK_SERVICE_PORT) は /api/v3 を含めて丸ごと公開する。

影響: 秘密の写しのどれか (ホストの secrets.env のバックアップ、データディレクトリのバックアップの setup-secrets.env など) が漏れると、インターネットから Authentik の管理 API を全権で使え、任意の利用者を作って RAG-Admin に入れ、アプリの管理者としてログインできる。管理者のパスワードを変えても、このトークンは生き続ける。

検証: リポジトリから言えること: configure_authentik.py は AUTHENTIK_BOOTSTRAP_TOKEN を Bearer に使うだけで、終わっても失効・回転させない (token の grep は 16-17 の 2 行と OIDC の項目だけ)。compose は authentik-server と worker の environment に毎回渡し (2398・2421)、写しはデータディレクトリの system/setup-secrets.env (0600 root、2240-2253) とホストの secrets.env にある。Caddy の Authentik のブロックは経路を絞らずに 127.0.0.1:9000 へ中継する (3935-3941)。前提 (外の知識): Authentik はこの値で akadmin の API 用トークンを期限なしで作る。毎起動で bootstrap が当て直されるかどうか (失効させても戻るか) は版次第で、この木からは決められない。影響の幅: 同じ写しには AUTHENTIK_BOOTSTRAP_PASSWORD (akadmin のパスワード) と FS_INTERNAL_API_TOKEN も入っているので、写しが漏れた時点で別の経路でも全権に届く。このトークンが足すのは『セットアップの後に akadmin のパスワードを変えても API の全権が残る』ことだけ。/api/v3 はフローの実行 (/api/v3/flows/executor/) にも使うので経路ごと塞ぐことはできない。low のまま。

元の候補: DEPLOY-8

### SC-77 無認証の構成 (FS_AUTH_ENABLED=false) を、セットアップは公開のアドレスのまま黙って通し、バックエンドの警告は効かない対処 (FS_API_BIND_HOST=127.0.0.1) を案内する

- 攻撃者: 未認証のインターネット利用者
- 場所: `async-setup.sh:226`、`async-setup.sh:817-822`、`async-setup.sh:4527-4544`、`apps/backend-rs/src/api/mod.rs:1570-1583`

source_config は FS_AUTH_ENABLED が真偽値かだけを見て、false のときも PUBLIC_BIND_ADDRESS:APP_SERVICE_PORT の LXD proxy・Caddy・WebDAV・SMB をそのまま公開する。警告も出さない (print_summary にも無い)。バックエンドは無認証を一度だけ警告するが、文面は『意図しないなら auth_enabled=true か FS_API_BIND_HOST=127.0.0.1』で、このセットアップでは FS_API_BIND_HOST は既定で 127.0.0.1 であり、外からは Caddy (127.0.0.1 から中継) を通って届くので、後者は何も絞らない。

影響: 開発用のつもりで false にしたまま (dev の構成のように) 公開のアドレスに出すと、そのポートに届く全員が管理者として全利用者のファイル・設定・AI チャットの全権を持つ。運用者が警告を読んで FS_API_BIND_HOST を直しても閉じない。

検証: 今のコードで成り立つ。source_config は FS_AUTH_ENABLED の値の形だけを見て (819-821)、false でも rag_app の LXD proxy を PUBLIC_BIND_ADDRESS に作り (4542)、セットアップのどこにも無認証の警告は無い (auth の grep は表と 819-821 だけ)。バックエンドの警告文 (mod.rs:1581) は FS_API_BIND_HOST=127.0.0.1 を対処に挙げるが、表の既定がすでに 127.0.0.1 (222) で、外からの要求は Caddy がループバックから中継するので何も絞らない。無認証のときは全要求が FS_NO_AUTH_UID と X-User-Is-Admin: true になる (1585-1594)。dev の設定の生成 (637-668) は FS_AUTH_ENABLED を書かず、既定は true。false にするのは運用者の選択で、既定の PUBLIC_BIND_ADDRESS は Tailscale の範囲 (100.89.33.65) なので、欠陥として残るのは『公開のアドレスでも止めも警告もしない』ことと『効かない対処を案内する警告』で、堅牢化の low。

元の候補: DEPLOY-9

### SC-78 文書が案内する任意の名前の設定ファイル (my-config.toml など) は .gitignore にも git-update.sh の拒否にも掛からず、使っていない別の設定はコンテナへのペイロードにも入る

- 攻撃者: 未認証のインターネット利用者 (リポジトリを読める者)
- 場所: `.gitignore:12-17`、`git-update.sh:47-53`、`async-setup.sh:1329-1355`、`docs/setup.md:16-17`

.gitignore が無視するのは rag-deploy.env / rag-dev.env / rag-dev.env.bak / rag-deploy.toml / rag-dev.toml と *.secrets.env だけ。docs/setup.md は `./async-setup.sh --dev my-config.toml` と任意の名前を案内する。git-update.sh の拒否は *.secrets.env・*.pem・*.key・id_rsa*・*.env で、*.toml を見ない。build_and_push_payload_archive の除外は rag-*.toml・rag-*.env*・*.secrets.env と今使う設定の名前だけなので、同じディレクトリにある別の名前の設定 (本番用と dev 用を分けた場合など) は /opt/rag-system に 0644 (umask 022) で展開される。

影響: rag-deploy / rag-dev 以外の名前の設定を使うと、git-update.sh --include-untracked で API の鍵や AI 用のトークンがコミット・push されうる。別の名前の設定が同じディレクトリにあれば、その秘密がコンテナの /opt/rag-system に誰でも読める形で置かれ、rag-ai や変換器から読める。

検証: 今のコードで成り立つ。.gitignore は rag-deploy.env・rag-dev.env・rag-dev.env.bak・rag-deploy.toml・rag-dev.toml と *.secrets.env だけ (rag-*.toml の一般形も無い)。docs/setup.md:17 は `--dev my-config.toml` と任意の名前を案内する。git-update.sh の拒否は *.secrets.env・*.pem・*.key・id_rsa* と example 等を除く *.env だけで *.toml を見ず、--include-untracked では git ls-files --others --exclude-standard の全部を対象にする。ペイロードの tar の除外は rag-*.toml・rag-*.env*・*.secrets.env と今の設定の名前 (と同名の secrets) だけなので、rag- で始まらない別の設定は本番の /opt/rag-system に入り、unpack_repo の umask 022 と --no-same-permissions で 0644 になる。rag-deploy.toml.example は AI ノードの FS_AI_INTERNAL_API_TOKEN と行の api_key・OPENAI_API_KEY を設定ファイルに手で書く例を示すので、設定ファイルに秘密が入るのは想定どおり。前提は運用者が既定以外の名前の設定を作ることと、--include-untracked で流すこと (または 2 つの設定を同じディレクトリに置くこと) なので low のまま。

元の候補: DEPLOY-10

### SC-79 dev の構成では /opt/rag-system がホストのリポジトリ (コンテナの uid 1000 の物) で、root と rag-ai がそこからコードを読み、ビルドし、実行する

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `async-setup.sh:4581-4594`、`async-setup.sh:4596-4646`、`async-setup.sh:4649-4657`、`async-setup.sh:4226-4232`、`async-setup.sh:4392-4407`
- 既知: 前回の修正の記録 (security-review-fixes-2026-10-06.md) の「気づいた別の問題」に書かれていた。今のコードでも成り立つ

mount_dev_source はホストの DEV_SOURCE_DIR を shift=true で /opt/rag-system に結び付けるので、中のファイルはコンテナの uid 1000 (ubuntu) の持ち物に見える (SR-82 が本番で直した形と同じ)。その木を、root が configure_dev_runtime (pip の install_worker_requirements.py・frontend_pnpm_version.py)・build_dev_backend (cargo build、build.rs と依存のビルドが root で動く)・rag-frontend-dev.service (root の pnpm install / pnpm dev) で読み・実行し、rag-ai のユニットは /opt/rag-system/apps/ai-worker/main.py を動かす。

影響: コンテナの中で uid 1000 として動けるもの (将来 uid 1000 を割り当てた利用者やサービス、または ubuntu のログイン) が現れれば、次の dev のビルドと再起動で root と rag-ai のコードを差し替えられる。稼働している構成が dev だけなので、本番の SR-82 の修正がこの環境では効いていない。

検証: 今のコードで成り立つ。mount_dev_source は DEV_SOURCE_DIR を shift=true (失敗すれば shift なし) で /opt/rag-system に重ね、main の流れ (4925-4937) では unpack_repo (SR-82 で root の持ち物にした木) の後にこのマウントが戻る。dev の rag-ai は /opt/rag-system/apps/ai-worker/main.py を動かし (4229)、rag-frontend-dev.service は User= が無く root で pnpm install と pnpm dev を /opt/rag-system/apps/frontend-web で動かす (4392-4407)。configure_dev_runtime も root でマウントの中の install_worker_requirements.py と frontend_pnpm_version.py を動かす。prs の段の記録 (security-review-fixes-2026-10-06.md:350) に同じ観察があり、『dev がソースを書き換える前提なので触っていない』として残っている。コンテナの uid 1000 (ubuntu) で動くものは今は無く、ホストの uid 1000 はリポジトリの持ち主の運用者自身なので、今の構成で書き換えられる主体はいない。low のまま。

元の候補: DEPLOY-11

### SC-80 compose の全サービスが 1 つの既定ネットワークにいて、文書を解析する Collabora から認証の無い Valkey・SearXNG と、送信元を詐称できる Authentik の直の口に届く

- 攻撃者: 細工したファイルを置く人
- 場所: `async-setup.sh:2311-2428`、`scripts/setup/configure_authentik.py:321`

docker-compose.yml は networks を書かないので、qdrant・searxng-core・valkey・collabora・authentik-postgresql・authentik-server・authentik-worker (と Authentik が ragstack_default に作る LDAP アウトポスト) が同じ ragstack_default にいる。Valkey は認証なし、SearXNG も認証なし。Authentik の server は compose の中から 9000 で直に届き、Authentik の既定の trusted_proxy_cidrs (127/8・10/8・172.16/12・192.168/16) に docker のネットワークが入るので、X-Forwarded-For をそのまま信じる。

影響: 細工した文書で Collabora を乗っ取ると (パーサの欠陥が前提)、Authentik に任意の送信元を名乗ってログインを試し (評判や送信元ごとの制限を避ける)、Valkey の SearXNG のキャッシュを書き換えて AI チャットの検索結果に指示を混ぜられる。LDAP の bind も試せる (SC-73)。

検証 (候補との違いあり): コードの事実は主張どおり: compose (2310-2428) にどのサービスにも networks: が無く、-p ragstack (2451-2452) なので qdrant・searxng-core・valkey・collabora・authentik-postgresql・authentik-server・authentik-worker が ragstack_default に並ぶ。アウトポストも docker_network: ragstack_default (configure_authentik.py:321)。valkey は command に requirepass が無く、SearXNG は container 内で 0.0.0.0 に待つ (2300)。AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS の指定は無い (grep 0 件)。Qdrant だけは PA-297 で鍵を付けた。主張と違う所: (1) Valkey の書き換えで『AI チャットの検索結果に指示を混ぜる』は根拠が弱い。この設定は limiter: false (2304) で、SearXNG が Valkey を使うのは主に limiter とボット検出 (外の知識) で、検索結果を Valkey に貯める作りかはこの木からは言えない。しかも検索結果は誰でも書ける Web の中身で、もともと信頼しない入力なので、混ぜられる指示は増えない。(2) Authentik の直の口で送信元を詐称できるのは、Authentik の既定の trusted_proxy_cidrs に docker の 172.16/12 が入る、という外の知識が前提。残る影響は、Collabora (パーサの任意コード実行が前提) から Authentik の送信元ごとの記録・評判を避けてパスワードを試すことと、LDAP のアウトポストに直に bind を試すこと (SC-73 と同じ口) で、Collabora の乗っ取りそのものより先の境界は越えない。パーサの任意コード実行が前提だが、足されるのは網の分け方の多層防御だけなので low のまま。

元の候補: DEPLOY-12


## 反証したもの

| 候補 | 主張 | 判定と理由 |
| --- | --- | --- |
| CHAT-13 | 要約と字幕の API は、持ち主でなく ACL で見えるだけの利用者にも、索引の時点の path・indexed_path と owner_uid・acl_principals をそのまま返す | 反証: Owner の分岐で payload を伏せないことは事実だが、主張の漏れは今のコードでは起きない。(1) 索引の時点のパスは payload に無い: ingestion.rs は『payload は filename 中心で、今のパスは表示の時点に引く』として path も indexed_path も書かない (348-356)。indexed_path を書くコードは crate にも ai-worker にも無く、ai.rs:956 は無ければ payload.path に落ちる。payload.path を書くのは rag_repath (mod.rs:629-638) だけで、その時点の今のパスを書く。名前の変更・移動・ディレクトリの移動は rag_event_worker が rag_repath にする (40-56、160-212) ので、finder の『Renamed は既知の未対応』は古い (remaining.md の『rag_repath で名前とパスだけ直す』)。古いパスが残るのは、2 万件を超えるディレクトリの移動で打ち切った残りと、repath がキューにある間だけ。transcript の報告は Qdrant の payload を使わず、path は resolve_current_projection の今のパス (1196)。(2) owner_uid と acl_principals は、同じ閲覧者が /metadata から元々受け取れる: check_visible を通ったファイルには inode_for_viewer が inode_for_response をそのまま返し、owner_uid と acl を伏せない (伏せるのは子孫からだけ見えるディレクトリ、SR-53)。ファイルはゴーストトラバーサルの対象にならない。SR-72 で伏せたのは、それを元々受け取れない公開共有の受け手の場合で、Owner の分岐を広げる理由にはならない。 |

## 問題なしと確かめた主な点

finder と検証役が「止める処理がある」と確かめたもの。前回の同じ節 ([security-review-2026-10-06.md](../done/security-review-2026-10-06.md)) に足す形で、今回の修正で入った部品を中心に残す。

- **認証**: auth_middleware の分岐の順 (内部トークン → AI トークン → 無認証 → /dav → /api/auth/・/api/wopi/ の素通し → セッション) と、素通しの接頭辞の下にあるルートが login・callback・logout・frontchannel-logout と WOPI の 2 本だけであること。X-User-Is-Admin と X-Role を読むハンドラは無い。SR-8 (directory_uid_allowed)・SR-9 (送信元と名前の予算、LDAP の 5 秒のタイムアウト)・SR-47 (表が空なら認証あり)・SR-48 (`v3:` の Cookie、表には SHA-256 だけ、読むたびに世代と寿命を判定)・SR-49 / SR-87 (WebSocket の Origin、GET 以外の request_is_from_this_site) は成り立っていた。セットアップの API はルートの層で X-Setup-Token を定数時間で比べてから本文を読み、完了後の本体には /api/setup のルートが無い。
- **ファイル API**: `:uuid` / `:ino` を取るハンドラは、読む前・変える前に check_visible / write_denial / authorize_unlink / can_change_acl を通る。移動は行き先の書き込み権と移動元の authorize_unlink の両方を見る。共同編集は upgrade の前に Origin と write_denial、60 秒ごとに書き込み権を見直す。SQLite のプレビューは check_visible の後に開いた記述子を読み取り専用・immutable で開き、固定の 2 文しか実行せず、ATTACH と拡張の読み込みは無い (上限の欠如は SC-7)。
- **共有・公開ページ・WOPI**: 公開ルートは要求ごとに共有の有効性・期限・Cookie・作成者の可視性と範囲を引き直すので、共有の後の移動・削除・ACL の変更に追従する。WOPI の JWT は識別子に束縛され、共有用は書き込めない。Collabora は WOPI のホストを固定し、convert-to・admin などは Caddy で 403。共有の配信は JS の型を text/plain に落とす (SR-39 の型は共有の経路では成り立たない)。SR-14・SR-39・SR-40 の抜け道は見つからなかった。
- **ストレージ・FUSE・WebDAV**: fs バックエンドのパスの解決は open_beneath (途中を O_PATH|O_NOFOLLOW で 1 段ずつ) で、作成・改名・削除・置き換えも親の記述子の下で行い、途中の symlink で外へ出ない。`get_local_path` をパスで開き直す読み手は無くなった (local_read.rs のソース検査のテストが強制)。FUSE のマウントは fuser の既定で nosuid・nodev。trusted.*・security.* の xattr はカーネルが FUSE に届く前に止める。認証のある構成では属性のキャッシュは 0 (SR-92)。S3 互換の対象ストレージはコードに無い (object バックエンドはローカルのプール)。
- **変換器と run_code**: Converter の降格は setgroups → setresgid → setresuid → root に戻れないことの確認 → NO_NEW_PRIVS。記述子は close_range で閉じてから渡す物だけ残す。環境は空にして許可の表だけ。作業場所の読み戻しは O_NOFOLLOW・通常のファイル・持ち主の uid・大きさの上限。`Command::new` の表のテストと実コードは一致していた (表の外は `#[cfg(test)]` の中だけ。ただし MCP の子は別の crate の中で起動するので表に載らない、SC-60)。ffmpeg の入力は全部 `-protocol_whitelist fd -fd N -i fd:` と形式の許可表。ImageMagick は `<coder>:fd:N` と policy.xml の既定 none。egress_proxy は全アドレスを確かめてから確かめたアドレスへ接続し、ポートは 80/443 だけ。
- **AI チャット**: 確認待ちの実行はストアの行を owner_uid 付きで取り出して消す。「常に許可」と「フルアクセス」は要求の欄でモデルからは変えられない。書くツールは全部カード。operation_id はサーバーの UUID v4。会話・添付・ライブのターンは uid で絞る。共有の作成・ACL・設定を変えるツールは無い。ツールの結果からは token・secret・password・cookie・api_key を含むキーを落とす。
- **写真と運用の API**: 可視性の SQL は check_visible の非ディレクトリの分岐と一致する。asset・face・cluster の変更系は SR-22 の書き込みの判定を通る (例外は SC-61・SC-63)。監査ログは一般ユーザーに自分の行だけ、タスクキューの書き込み系は内部トークンだけ、設定の GET/PATCH は管理者だけ。ai-worker は全エンドポイントで本文を読む前に hmac.compare_digest で内部トークンを確かめ、パスや URL を受け取る口が無い。
- **フロント**: SR-1 のエミュレータは system を固定の表に、rom を同一オリジンの 2 つの API に絞っている。postMessage の受け手は source と origin を確かめる。マークダウンは rehype-sanitize (style と svg なし)・KaTeX trust:false・Mermaid strict。HTML のプレビューのスクリプトは opaque origin の preview-frame.html でだけ動く。localStorage にトークンや秘密は無い (設定だけは SC-70)。
- **構築と配置**: 取得物は鍵の指紋か固定の sha256 で照合する (apt の鍵・rustup・Ollama・realesrgan・yt-dlp・native-stack・web-assets・compose の像のダイジェスト。例外は SC-72)。秘密は openssl rand か /dev/urandom で 36〜64 バイト、0600 で作ってから書く (例外は SC-74)。コマンドラインに秘密を載せない。バックエンド・AI サービス・whisper・埋め込み・Ollama は 127.0.0.1 で待つ。Caddy は内部のヘッダを剥がし、内部の経路を 404 にする。CI は contents: read で、秘密を使わない。モバイルは TLS の検証を外していない。

## 見ていない範囲

- **実機**: すべて静的に読んだだけ。SC-1 の Ruffle の credentials の既定は上流のソース (GitHub の master) で確かめたが、配布物の版 (0.4.1) で動かしてはいない。SC-6 は Chrome の Local Network Access がどこまで止めるか、SC-32 は Authentik の gidNumber の振り方、SC-73・SC-76・SC-80 は Authentik の既定の挙動に依る (各項目の検証に前提として書いた)。
- **ベンダーのライブラリの中身**: EmulatorJS・foliate-js・x3dom・dwv・Netron・scratch-gui・Collabora のクライアントは、アプリとの境目 (渡す値・枠の sandbox・CSP) だけを見た。Ruffle は設定と通信の credentials だけを見た。
- **前回の「気づいた別の問題」のうち確かめていないもの**: 上の表の最後の行。
- **深く読んでいないもの**: google_drive_backend.rs の書き込みの経路、metadata_store_sqlite.rs の可視性の索引の更新の全経路、places.rs の逆ジオコーディングの後半、ai_chat の startup_benchmarks.rs・edit_match.rs・loop_guard.rs、ストリームの解析 (ollama.rs・openai.rs)、DICOM・DjVu・3D・ECAD などのビューアのパーサの中身 (外部の URL を createAssetResolver で止めることだけを確かめた)。
- **依存の既知の脆弱性**: `cargo audit` と `pnpm audit` は CI で回っているので、今回は版を確かめていない。
