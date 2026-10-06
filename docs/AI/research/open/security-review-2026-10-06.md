# セキュリティの精査 (2026-10-06)

main の 602f33cb を、セキュリティの観点だけに絞って読み直した。
前回の全体監査 ([project-audit-2026-09-25.md](../done/project-audit-2026-09-25.md)、PA-1〜PA-330) は今日すべて直し終えた。
今回は、その修正で入ったコードと、前回くり返し出た 5 つの型が再発していないかも見た。

領域ごとに 12 本のエージェントが候補を探し、別の 7 本がコードを読み直して確かめた。
critical の 1 件 (SR-1) と high の SR-2 は、手でもコードを読んで確かめた。
どれも静的に読んだだけで、dev やブラウザで動かしては確かめていない。
候補は 106 件。同じ根の重複 19 件をまとめ、反証された 2 件を除いて、85 件が残った。

> 修正の方針と進捗は [security-review-fixes-2026-10-06.md](../../plan/open/security-review-fixes-2026-10-06.md)。未修正は 85 件。

ID (`SR-n`) は振り直さない。直したら本文から消し、要約はコミットメッセージに残す (PA と同じ規約)。
この文書は調査で、直し方は書いていない。

## 件数

| severity | 件数 | 主なもの |
| --- | --- | --- |
| critical | 1 | 一般ユーザーが置いた ZIP の中のスクリプトを、エミュレータのページ経由で被害者のセッションのまま動かせる (SR-1) |
| high | 5 | 未認証で本文を 1 GiB 読ませてバックエンドを落とせる (SR-2・SR-3)、プロンプトインジェクションから承認なしにファイルの中身を外へ送れる (SR-4・SR-6)、変換を通して他人の動画・音声・画像を取り出せる (SR-5) |
| medium | 40 | 初回セットアップの乗っ取り、IdP のユーザー名で root に対応付く、rag-ai の分離が効いていない、人物の改名・統合が読めるだけで通る、上限の無いパーサ |
| low | 39 | 状態 API やログの見せすぎ、接続時にしか権限を見ない WebSocket・SSE、取得物の完全性の検証の抜け |

## まず読むもの

- **SR-1 (critical)**: `emulator.html` が `system` クエリを検査しない。EmulatorJS はその値でコアの URL を組むので、`../` で同じオリジンの任意の経路を「コア」として取らせられる。取った ZIP の中の `.js` は `blob:` のスクリプトとして実行される。このページは CSP の対象外なので、何にも止められない。被害者の操作は、URL を開くことだけ。
- **SR-2・SR-3 (high)**: WOPI の PutFile と共有へのアップロードが、トークンを確かめる前に本文を最大 1 GiB までメモリに読む。未認証の要求を並べるだけで、FUSE・SMB・WebDAV を抱えたバックエンドがメモリ不足で落ちる。前回の PA-13 (ルートごとの本文の上限) の取りこぼし。
- **SR-4・SR-6 (high)**: チャットの外向きの経路のうち、確認待ちを通らないものが 2 つ残っている。yt-dlp の情報取得と検索は、モデルが選んだ URL へそのまま要求を出す。回答のマークダウン画像は、外部の URL を自動で読み込む (SPA の CSP に `img-src` が無い)。読ませたファイルや Web ページの中の指示で、読んだ内容を URL に載せて外へ送れる。
- **SR-5 (high)**: ffmpeg と ffprobe が、入力の形式を中身から選ぶ。中身が `ffconcat version 1.0` で始まる自分のファイルを変換に掛けると、同じプールにある他人のブロブを uuid で読み込める。被害者のファイルの uuid が要るが、uuid は SR-34 の監査ログなどから漏れる。

## くり返し出た型

1. **認証の前に本文を読む** (SR-2・SR-3・SR-83)。axum の `Bytes` や multipart の `field.text()` は、ハンドラの本体が走る前に、ルートの上限まで本文を読む。前回は上限をルートごとに分けたが、ファイルの中身を受けるルートの上限 (1 GiB) が、未認証の入口にも付いたままだった。
2. **確認待ちを通らない外向きの経路** (SR-4・SR-6・SR-23・SR-26・SR-45・SR-66)。チャットの書き込みは確認待ちに集まった。ただ、外へ出る経路 (yt-dlp の事前取得、画像の自動読み込み、サブエージェントの委任先、MCP の「常に許可」) は確認待ちの外に残っている。プロンプトに書いた「外部送信に使うな」は制御にならない。
3. **rag-ai の分離 (PA-178) が守りになっていない** (SR-16・SR-37・SR-38・SR-42・SR-44)。細工ファイルを解析するプロセスを rag-ai に移した。しかし、その一部は backend.env を丸ごと環境に持つ。データディレクトリは 0755/0644 で誰でも読め、Caddy の管理 API も開いている。rag-ai のプロセスを 1 つ乗っ取れば、全利用者のファイルと管理者の権限に届く。
4. **「読めるなら許す」の再発** (前回の型 2。SR-15・SR-22・SR-57・SR-59)。人物の改名・統合が、その人物の写真を 1 枚見られるだけで通る。WebDAV の MOVE だけがスティッキービットを見ない。アルバムの共有は書き込み権を求めない。FUSE の link は元のファイルの権限を見ない。
5. **同一オリジンでの実行の抜け道** (前回の型 1 の変種。SR-1・SR-14・SR-39・SR-40)。ファイルを返す経路の `guard_user_content` は守られている。抜けたのは、CSP の対象から外したページ (エミュレータ・Collabora)、スクリプトとして配る公開ページの `.js`、フロントが作る `blob:` だった。
6. **ログと状態 API の見せすぎ** (SR-24・SR-34・SR-51・SR-63・SR-72)。索引ワーカーの監査ログが uid 1000 の行として書かれ、その一般ユーザーに全員のファイル名とパスが見える。MCP の設定 (args の接続文字列など) と AI のエンドポイントの URL は、全員に返る。
7. **上限の無い入力** (前回の型 4。SR-13・SR-19・SR-20・SR-27・SR-28・SR-30〜SR-33・SR-35・SR-36・SR-75)。XML の入れ子の深さ、zip の展開量、アーカイブの件数、xattr の個数、ログの limit、run_code の出力、キーフレームの枚数。

## 脅威モデルと severity

攻撃者は 7 種類に分けた。

- 未認証のインターネット利用者
- 一般ユーザー (他人のファイル・管理者権限・サーバーを狙う)
- 共有リンクの受け手 (パスワード付きを含む)
- 細工したファイルを置く人 (他人がそれを開く・サーバーがそれを処理する)
- プロンプトインジェクション (チャットが読むファイルや Web ページの中身が、承認なしの書き込み・削除・外部送信をさせる)
- 乗っ取られた AI ノード・AI ワーカー
- サーバー上のローカルの非特権ユーザー

管理者ができて当然のこと (設定で任意のパスや URL を指定する) は欠陥に数えない。
このシステムは、アプリの管理者と OS の root の間を境界として守っていない (SR に入れなかった MEDIA-8 の理由)。

- **critical**: 未認証か任意の一般ユーザーが、利用者の境界を越えられる (他人のファイルの読み書き、管理者への昇格、サーバーでの任意コード実行、他人が見るアプリのオリジンでのスクリプト実行)
- **high**: 現実的な前提つきで境界を越えられる (細工ファイル、共有の受け手の権限昇格、プロンプトインジェクションによる承認なしの書き込みや外部送信、AI ノードからの昇格、内部サービスへの SSRF)。未認証でサービスを落とせる
- **medium**: 珍しい構成が要る、影響が限られる (メタデータの漏れ、認証済みユーザーによる DoS、筋のある多層防御の穴)
- **low**: 堅牢化、多層防御、軽微な情報漏れ

**パーサの任意コード実行が前提の件は medium にそろえた** (SR-16・SR-37・SR-42・SR-44)。
これらは「ffmpeg・ImageMagick・Python のライブラリなどに、任意コード実行の脆弱性がある」ことを前提にしている。
検証役は「AI ワーカーからの昇格」として high を付けた。
しかし、前回の監査では同じ前提の PA-178 (root で解析していた) を low としている。
分けたはずの境界が効かない多層防御の穴として、4 件を medium にそろえた。
既知の脆弱性を持つ版を使っているかは、確かめていない (「見ていない範囲」)。

## 進め方

12 の領域に 1 本ずつ finder を割り当てた: 認証・セッション、ファイル API の認可、共有・公開ページ・WOPI、WebDAV・FUSE・ストレージ層、写真、AI チャット、run_code のサンドボックス、サーバー側のメディア処理、RAG の索引と検索の分離、フロントの XSS と CSP、構築・配置・秘密、外向きの通信と設定。
finder は見つけた候補を 1 件ずつ JSON で書き出し、見た範囲と問題なしと判断した点を別に残した。

検証役は 7 本で、領域ごとにまとめて読み直した。
候補ごとに反証を試み、呼び出し元・ミドルウェア・Caddy の設定・extractor まで辿って、止める処理が無いかを探した。

| 判定 | 件数 |
| --- | --- |
| 主張どおり | 80 |
| 核心は正しく、細部が違う | 5 (SR-44・SR-51・SR-74・SR-79・SR-84。各項目の「候補との違い」) |
| 同じ根の重複 (代表にまとめた) | 19 |
| 反証 | 2 (末尾の表) |

検証役が severity を変えたのは 11 件で、理由は各項目の「severity の見直し」に書いた。
そのうち 2 件と、検証役が変えなかった 2 件は、上の基準で medium にそろえた。

途中で 3 本の finder の応答が安全分類器に止められた。

- **サンドボックスの finder**: 隔離の設定を読み終えたところで止まった。残りの論点は手で確かめた (SR-27・SR-70)。
- **ファイル API の finder**: 経路ごとの認可の表を作り終えたところで止まった。再開して、記録していなかった候補を書き足させた。
- **写真の finder**: 派生画像の生成 (細工ファイルの観点) を見る前に止まった。同じ範囲は、メディア処理の finder が見ている。

## critical

### SR-1 /emulator.html の system クエリでパスを遡らせ、利用者が置いた ZIP の中の .js をアプリのオリジン (CSP 無し) で実行させられる

- 攻撃者: 一般ユーザー。前提: 被害者が細工した URL を開く (トップレベルの遷移。X-Frame-Options は関係しない)。攻撃者は ZIP を置けるアカウントか、アップロードを許した公開共有を 1 つ持つ。public/emulatorjs が配布されている (web-assets-dist.sh ensure 済みの通常の構成)
- 場所: `apps/frontend-web/public/emulator.html:77`、`apps/frontend-web/public/emulator.html:107`、`apps/frontend-web/public/emulator.html:118`、`apps/frontend-web/public/emulatorjs/data/loader.js:84`、`apps/frontend-web/public/emulatorjs/data/src/emulator.js:54`、`apps/frontend-web/public/emulatorjs/data/src/emulator.js:104`、`apps/frontend-web/public/emulatorjs/data/src/emulator.js:603`、`apps/frontend-web/public/emulatorjs/data/src/emulator.js:611`、`apps/frontend-web/public/emulatorjs/data/src/emulator.js:639`、`apps/frontend-web/public/emulatorjs/data/src/compression.js:7`、`apps/backend-rs/src/api/files.rs:1283`、`apps/backend-rs/src/api/pages.rs:485`、`apps/frontend-web/src/components/FileExplorer/Viewers/Common/EmulatorFrame.tsx:16`、`async-setup.sh:3582`

emulator.html は system クエリを許可リスト無しで EJS_core に入れ、EmulatorJS の getCore は未知の値をそのまま返し、downloadGameCore は dataPath + 'cores/' + 値 + '-legacy-wasm.data' を XHR するので、'../' と '#' で同じオリジンの任意のパスの中身をコアとして取らせられる。応答の先頭が PK\x03\x04 (zip)・7z・rar の署名なら compression.js が展開し、名前が .js の項目を initGameCore が blob: の <script> で実行する。emulator.html と /emulatorjs/* は Caddy の @app_page から外れていて CSP が無く、ページ内にも meta CSP が無いので、一般ユーザーが置いた ZIP の中の .js が被害者のセッションのままアプリのオリジンで動く (被害者の操作は URL を開くことだけで、外部のサイトからのトップレベルの遷移でもよい)。

検証: 取得先として使える同じオリジンの経路 (公開共有の content は get_file_content_impl で 200・Content-Type application/zip・nosniff・Content-Disposition 無し、/pages/<slug> も未認証で生のバイト) を読んだ。XHR の arraybuffer の読み込みは Content-Type・nosniff・Content-Disposition・応答の CSP に左右されず、展開は先頭の署名だけで決まる (compression.js isCompressed)。アプリの EmulatorFrame は固定の表からしか system を渡さないが、emulator.html を直接開かれると関係が無い。止める処理は見つからなかった。

元の候補: FRONT-2

## high

### SR-2 WOPI の PutFile は access_token を確かめる前に最大 1 GiB の本文をメモリに読み込み、未認証で何本も送ってバックエンドを OOM にできる

- 攻撃者: 未認証。前提: /api/wopi が公開サイトから届くこと (既定の CADDY_PROXY_ROUTES)。攻撃者がメモリを使い切るだけのデータ量 (数 GB〜数十 GB) を送れること。
- 場所: `apps/backend-rs/src/api/mod.rs:951`、`apps/backend-rs/src/api/mod.rs:1437`、`apps/backend-rs/src/api/wopi.rs:443`、`apps/backend-rs/src/api/wopi.rs:448`、`async-setup.sh:3409`

POST /api/wopi/files/:uuid/contents は DefaultBodyLimit::max(BODY_LIMIT_FILE = 1 GiB) で、auth_middleware は /api/wopi/ を本文に触れずに素通しし、put_file の最後の引数 body: Bytes が本文を全部メモリに集めてから、share_ の判定と validate_wopi_token が走る。Caddy の "/api/wopi backend -" にも request_body の上限が無いので、未認証で 1 本最大 1 GiB をバックエンドのヒープに積め、並列に送ると FUSE/SMB/WebDAV を同じプロセスで持つバックエンドが OOM で落ちる。共有の識別子 (share_) は読み取り専用で 403 になるが、その判定も本文を読んだ後。SHARE-1 をまとめた。

検証: build_router で WOPI のルートが auth_middleware の層の内側だが middleware が /api/wopi/ で next.run するだけであること、ルートの本文上限、mod.rs の request_bodies_are_limited_by_route のテストが /api/wopi を見ていないこと、Caddy の行に上限が無いことを確かめた。要求の時間の上限 (TimeoutLayer) も無い。未認証でサービスを落とせるので high のまま。

元の候補: AUTH-11, SHARE-1

### SR-3 共有へのアップロードで、トークンを確かめる前に multipart のテキスト欄 (path / parent_uuid / overwrite) を上限 1 GiB まで丸ごとメモリに読む

- 攻撃者: 未認証。前提: 既定の構成。共有機能が有効 (allow_sharing 既定 true。ただし sharing_enabled の判定も file 欄まで来ないと走らない)
- 場所: `apps/backend-rs/src/api/shares.rs:1688`、`apps/backend-rs/src/api/shares.rs:2022`、`apps/backend-rs/src/api/shares.rs:2051`、`apps/backend-rs/src/api/mod.rs:993`、`async-setup.sh:3451`

upload_public_share_file は multipart の path / parent_uuid / overwrite 欄を field.text() で丸ごとメモリに読み、共有の存在・期限・パスワード・allow_write の確認 (ensure_share_writable_dir) は file 欄に着いてから初めて走る。ルートの DefaultBodyLimit は 1 GiB (ルート側の層が public_router の 1MB より内側で勝つ) で、multer 3.1 の既定 SizeLimit は欄ごとの上限が無く、Caddy もこのパスだけ 1MB の上限から外しているので、未認証・実在しないトークンでも 1 本あたり約 1 GiB (text() は bytes を集めた後に String へ複製するので一時的に約 2 倍) を確保させられ、数本の並列でバックエンド (FUSE/WebDAV ごと) を OOM で落とせる。

検証: axum 0.7.9 の Multipart (with_limited_body のみ) と multer 3.1.0 の SizeLimit::default・Field::text の実装、mod.rs の層の順、Caddy の @public_small、タイムアウト・同時接続数の制限層 (無い) を確かめた。認証付きの upload.rs:31-39 も同じ形 (認証済みユーザーによる DoS で別件)。

元の候補: SHARE-2

### SR-4 yt_dlp_info / yt_dlp_search と yt_dlp_download のカード作成が、承認なしでモデルが選んだ URL へ外部リクエストを出す (データを URL に載せて送れる)

- 攻撃者: プロンプトインジェクション。前提: 攻撃者が、被害者がチャットに読ませる文書か Web の結果に指示を書けること。サーバーから外部へ出られること (yt-dlp を使う構成なら通常そう)。
- 場所: `apps/backend-rs/src/ai_chat/tools.rs:701`、`apps/backend-rs/src/ai_chat/tools.rs:1906`、`apps/backend-rs/src/ai_chat/tools.rs:2047`、`apps/backend-rs/src/ai_chat/tools.rs:2123`、`apps/backend-rs/src/ai_chat/schema.rs:231`、`apps/backend-rs/src/ai_chat/approval.rs:66`、`apps/backend-rs/src/ai_chat/prompt.rs:270`、`apps/backend-rs/src/ai_chat/fs_helpers.rs:668`

dispatch_tool の yt_dlp_info と yt_dlp_search は pending_operation を作らずに yt-dlp を起動し、yt_dlp_download / yt_dlp_download_search も確認カードを作る前に yt_dlp_fetch_info (tools.rs:2047) で同じ宛先へ取りに行く。settle_pending_result は pending_operation を持つ結果しか止めないので、ask モードでもモデルが選んだ公開 URL (クエリ文字列に読んだファイルの中身を載せたもの) への GET が承認なしに出る。validate_public_http_url は宛先 IP とポートを見る SSRF 対策で、公開ホストへの送信は止めない。yt-dlp の 4 ツールは base_tool_definitions に無条件で入り、設定で外す手段も無い。OUT-11 の足した事実: 設計文書 chat-agent-upgrade-2026-09-20.md は web_fetch を『SSRF と exfiltration の設計が別に要る』として入れなかったのに、同じ働きのツールが承認なしで残っている。prompt.rs:270-271 に『ファイル本文の文字列を yt_dlp_info の URL に埋め込むな』という指示はあるが、モデルへの指示で制御ではない。

検証: approval.rs の settle_pending_result・runtime.rs:368 の呼び出し・schema.rs の公開条件 (yt-dlp は条件なし)・prompt.rs の指示・validate_public_http_url の中身を読み、承認や宛先の許可リストで止める処理が無いことを確かめた。

元の候補: CHAT-2, OUT-11

### SR-5 ffmpeg/ffprobe に利用者のブロブをそのまま渡し、入力の形式も protocol_whitelist も指定していない (中身で demuxer が選ばれ、同じプールの隣のブロブを参照できる)

- 攻撃者: 一般ユーザー・細工ファイル。前提: 攻撃者が書き込めるフォルダを持つ (T2)。対象ファイルの file_uuid を知っている (過去に共有されていた・アクセスを外された後も uuid はブロブに 1:1 で残る、など)。使っている ffmpeg のビルドがその demuxer を含む (通常のビルドは含む)
- 場所: `apps/backend-rs/src/api/convert.rs:58`、`apps/backend-rs/src/api/convert.rs:68`、`apps/backend-rs/src/workers/ffmpeg_worker.rs:595`、`apps/backend-rs/src/workers/thumbnail_worker.rs:158`、`apps/backend-rs/src/api/files.rs:1872`、`apps/backend-rs/src/api/files.rs:390`、`apps/backend-rs/src/common/subtitles.rs:96`、`apps/backend-rs/src/common/media_probe.rs:125`、`apps/backend-rs/src/storage/mod.rs:328`、`apps/backend-rs/src/storage/mod.rs:397`、`async-setup.sh:1805`

変換 (convert.rs → ffmpeg_worker build_ffmpeg_command)・サムネイル (thumbnail_worker → files.rs video_poster_frame)・字幕抽出・ffprobe・写真の派生物・チャットのメディア処理は、プールのブロブ <pool>/<file_uuid> (拡張子なし・全ブロブが同じディレクトリ) をそのまま `-i` に渡し、入力側の -f も format_whitelist も無い。apt の ffmpeg 6.1.1 (async-setup.sh 1805、ホストで concat demuxer の存在と safe の既定 true を確認) は中身が `ffconcat version 1.0` で始まる入力を concat demuxer として自動判定し、safe=1 でも英数字・ハイフン・ピリオドだけの相対名 (uuid、thumbnails/<uuid>.webp) は許され、ブロブのディレクトリ基準で解決される。file プロトコルの既定 whitelist (file,crypto,data) を子が引き継ぐので file での参照は通る。結果、他人のメディア (動画・音声・画像・内容で判定される字幕) の file_uuid を知る一般ユーザーは、自分のフォルダに置いた .mp4 等を /api/fs/convert に掛けて、その全編を自分の所有の変換結果として受け取れる (サムネイル・字幕・索引・チャットの経路でも一部が出る)。

検証: HLS は segment の allowed_extensions で拡張子の無いブロブを開けず、http 等は file の既定 whitelist で拒まれるので SSRF は無いこと、concat の safe_filename が uuid 形の名前と '/' 区切りを通し '.' 始まりと '..' だけを拒むこと、convert の出力は呼び手の書き込める元フォルダに呼び手の所有で登録されることを確かめた。成り立つ条件は、被害者の file_uuid (乱数 122 ビット) を知っていること (過去の共有・RAG-1 の uid 1000 の監査ログ等)、両方のブロブが同じプールのディレクトリにあること (単一プールの既定構成、または同じミラーのグループ)、変換が有効 (既定 true) なこと。

元の候補: MEDIA-1

### SR-6 AI チャットの応答のマークダウン画像が外部 URL を自動で読み込み、プロンプトインジェクションで会話やファイルの中身を承認なしに外へ送れる

- 攻撃者: プロンプトインジェクション。前提: 被害者がチャットで攻撃者の書いたファイル・検索結果を読ませる。LLM がインジェクションに従う (モデル依存だが既知の現実的な攻撃筋)
- 場所: `apps/frontend-web/src/components/AIChat/AIChat.tsx:2621`、`apps/frontend-web/src/components/AIChat/ToolTraceView.tsx:235`、`apps/frontend-web/src/components/AIChat/ToolTraceView.tsx:799`、`apps/frontend-web/src/components/Markdown/GrowiMarkdownPreview.tsx:113`、`apps/frontend-web/src/components/Markdown/GrowiMarkdownPreview.tsx:696`、`apps/frontend-web/src/components/Markdown/GrowiMarkdownPreview.tsx:720`、`apps/frontend-web/src/components/Markdown/GrowiMarkdownPreview.tsx:800`、`apps/frontend-web/src/components/common/ZoomableImage.tsx:31`、`async-setup.sh:3517`

チャットの回答本文 (AIChat.tsx:2621 の msg.content、ToolTraceView の途中の回答 235 とサブエージェントの報告 799) は GrowiMarkdownPreview で描かれ、urlTransform は resolveAssetUrl が無いので defaultUrlTransform だけ (https: を通す)、rehype-sanitize の img も defaultSchema の src (http/https) のまま、ZoomableMarkdownImage→ZoomableImage は <img src> をそのまま置く。raw HTML の <img src=https://…> も rehype-raw→sanitize を通る。SPA の CSP に img-src が無く、バックエンドの ai_chat にも回答のマークダウン画像や外部 URL を落とす処理が無いので、プロンプトインジェクション (read_file・search_rag・open_original_file・web_search で読んだ攻撃者の文) に従ってモデルが会話や読んだファイルの中身をクエリに載せた画像を書くと、確認待ちを経ずクリックも無しに外部へ GET が飛ぶ (CHAT-1 をまとめた)。

検証: GrowiMarkdownPreview の urlTransform・sanitizeSchema・components の img 差し替え、ZoomableImage、Caddy の SPA_CONTENT_SECURITY_POLICY と index.html (meta CSP 無し) を読み、ai_chat 側に回答本文のフィルタが無いことを grep で確かめた。止める処理は見つからなかった。

元の候補: FRONT-1, CHAT-1

## medium

### SR-7 初回セットアップの /api/setup が無認証のまま Caddy で公開され、先に送った人が認証の有無・バックエンドのパスを決められる

- 攻撃者: 未認証。前提: バックエンドがセットアップモードで起動していて、Caddy が公開サイトを出していること。async-setup.sh は通常すべての値を env に書くのでセットアップモードは稀だが、gdrive バックエンドを足した直後 (refresh token をウィザードで取る想定) や OIDC の値が欠けた場合に起きる。運用者がウィザードを完了するまでの競争。
- 場所: `apps/backend-rs/src/bootstrap/setup.rs:135`、`apps/backend-rs/src/bootstrap/setup.rs:193`、`apps/backend-rs/src/main.rs:213`、`apps/backend-rs/src/main.rs:240`、`apps/backend-rs/src/main.rs:346`、`apps/backend-rs/src/main.rs:509`、`async-setup.sh:3407`

設定が不完全 (auth 有効で OIDC の値が空、gdrive の refresh token 無しなど) で起動すると、start_setup_server が FS_API_PORT で待ち、Caddy の "/api/setup backend -" がそれを公開サイトから無条件に中継する。handle_setup は認証・ワンタイムトークン・送信元の検査無しに最初の POST を oneshot で渡し、main.rs が auth_enabled・OIDC の issuer・backends (fs の任意パス) をそのまま設定にして保存・起動する。先に送った未認証の者が認証無効 (全要求が管理者) や root で動くバックエンドでのホストの / の公開を選べる。

検証: setup.rs のルーター全体に認証層が無いこと、Caddy の caddy_proxy_handle が /api/setup に forward_auth も送信元の制限も付けないこと、main.rs の setup_required の条件と payload の適用 (mount_point の絶対パスと / の重複以外に検査が無い) を確かめた。async-setup.sh は通常すべての値を env に書くので (FS_BACKENDS の既定・OIDC の値)、成立は不完全な構成のときの競争に限られ、medium のまま。

元の候補: AUTH-1

### SR-8 OIDC / WebDAV のログインが IdP のユーザー名をそのままホストのアカウント名として引き、root (uid 0) やシステムアカウントにも対応付ける

- 攻撃者: 一般ユーザー。前提: IdP でユーザーが自分のユーザー名を変えられる設定 (Authentik の『Allow users to change username』)、自己登録 (enrollment) フロー、ソシャルログインの自動作成などで、利用者が任意のユーザー名を取れること。Authentik の新しい版の既定では利用者はユーザー名を変えられないので、既定構成のままなら成立しない。
- 場所: `apps/backend-rs/src/api/auth.rs:711`、`apps/backend-rs/src/api/auth.rs:722`、`apps/backend-rs/src/api/mod.rs:1225`、`apps/backend-rs/src/api/mod.rs:102`、`async-setup.sh:2411`、`scripts/setup/configure_authentik.py:198`

OIDC の callback (auth.rs:722) は preferred_username を、WebDAV (mod.rs:1225) は LDAP の bind に通った cn を、そのまま users::get_user_by_name でホストの NSS から引き、uid の範囲 (0・システムアカウント・LDAP の AUTHENTIK_LDAP_UID_START 未満) を拒まない。WebDAV は LDAP の uidNumber より先にローカルの名前を見るので、sssd の filter_users=root は効かず /etc/passwd の root (uid 0) が返り、is_admin_uid は uid 0 を無条件に管理者とする。Authentik でローカルアカウントと同名のユーザー名を利用者が取れる構成なら、その uid (root なら管理者) に入れる。

検証: configure_authentik.py は sub_mode=user_username で自己登録やユーザー名の変更を有効にしていないこと、nsswitch と sssd の filter_users=root が files の root を落とさないこと、uid 0 を拒む処理が auth.rs・mod.rs・is_admin_uid のどこにも無いことを確かめた。既定の Authentik では利用者がユーザー名を選べないので、珍しい構成が要る medium のまま。VFS-10 (WebDAV 側の同じ根) をまとめた。

元の候補: AUTH-2, VFS-10

### SR-9 WebDAV の Basic 認証に試行回数の制限が無く、インターネットから SSO のパスワードを総当たりできる

- 攻撃者: 未認証。前提: /dav が公開サイトから届くこと (既定の CADDY_PROXY_ROUTES に入っている)。Authentik 側に評判 (reputation) ポリシー等の総当たり対策を別に入れていないこと (configure_authentik.py は入れていない)。MFA を LDAP の bind フローで必須にしている利用者には効かない。
- 場所: `apps/backend-rs/src/api/mod.rs:1403`、`apps/backend-rs/src/api/mod.rs:1183`、`apps/backend-rs/src/api/mod.rs:1214`、`apps/backend-rs/src/api/util.rs:552`、`async-setup.sh:3411`、`scripts/setup/configure_authentik.py:285`

auth_middleware の /dav 分岐は Basic の資格情報を受けるたびに spawn_blocking で authenticate_webdav_with_authentik を呼び、キャッシュは成功した組だけを持つので、失敗した試行は毎回 Authentik の LDAP outpost への simple_bind になる。送信元・利用者名ごとの失敗回数の制限も遅延も無く (共有・公開ページのパスワードにある password_rate_limited_for / note_failed_password は WebDAV から呼ばれない)、Caddy の /dav も reverse_proxy だけなので、未認証のまま公開サイトから SSO のパスワードをオンラインで総当たり・スプレーできる。当たればその利用者のファイルを全部読み書きでき、SMB 有効時は smbpasswd にも同期される。大量の失敗は blocking プール (LdapConn::new はタイムアウト無し) と LDAP outpost も占有する。

検証: build_router と Cargo.toml に governor・ConcurrencyLimit などの制限層が無いこと、password_rate_limited_for の呼び出しが pages.rs と shares.rs だけであること、configure_authentik.py が LDAP の bind フローに評判ポリシーを結び付けていないことを確かめた。mfa_support=false のときに MFA を持つ利用者がパスワードだけで bind できるかは Authentik の動作次第で、静的には確かめていない。VFS-2 をまとめた。

元の候補: AUTH-3, VFS-2

### SR-10 平文 HTTP の既定構成ではセッション Cookie に Secure も __Host- も無く、同じホストの別ポートで待つローカル利用者に送られる

- 攻撃者: サーバーのローカル利用者。前提: 平文 HTTP で公開していること (既定)。攻撃者がサーバー (Tailscale の IP を持つホスト) にログインでき、そのアドレスで待ち受けられること。https で Secure が付く構成では、攻撃者がそのホスト名の正しい証明書を持たない限り成立しない。
- 場所: `apps/backend-rs/src/api/auth.rs:279`、`apps/backend-rs/src/api/auth.rs:769`、`async-setup.sh:2314`、`async-setup.sh:166`

既定の APP_PUBLIC_URL は平文 HTTP (http://100.89.33.65:28080) で、write_backend_env が FS_COOKIE_SECURE=false を書くため、rag_session は Secure も __Host- も無い Domain 無しの Cookie になる。Cookie はポートで分けられず、IP のホストでは別ポートも同一サイトなので、同じアドレスの空きポートで待つホスト上の非特権利用者には、リンクのほか <img> のような副リソースの要求でも SameSite=Lax の Cookie が届き、そのままセッションに使える (逆向きに Cookie を差し替えることもできる)。サーバー側にセッションを端末やポートに結び付ける仕組みは無い。

検証: cookie_secure() が env_opt_out(FS_COOKIE_SECURE) だけを見ること、セッションの発行 (auth.rs:769) とログアウトの Cookie の属性、async-setup.sh の既定値と FS_COOKIE_SECURE の導出、decode_session_value が uid・世代・期限しか見ないことを確かめた。T7 がホストにログインできる前提と被害者の操作が要るので medium のまま。

元の候補: AUTH-4

### SR-11 無認証の cool.html 中継が app_ws_origin の値で data-host を任意のホストに書き換え、アプリのオリジンで動く Collabora のクライアントを攻撃者のサーバーにつなげさせる

- 攻撃者: 未認証。前提: Collabora を有効にしていること (既定の CADDY_PROXY_ROUTES に /browser/dist/cool.html がある)。利用者がリンクを開くこと。XSS まで進むかは Collabora のクライアントの実装次第で、静的には確かめていない。
- 場所: `apps/backend-rs/src/api/system.rs:478`、`apps/backend-rs/src/api/system.rs:510`、`apps/backend-rs/src/api/system.rs:276`、`apps/backend-rs/src/api/system.rs:432`、`apps/backend-rs/src/api/mod.rs:962`

/browser/dist/cool.html は auth_middleware の外で、build_upstream_query は app_ws_origin を is_valid_ws_origin (ws:// か wss:// の後の文字種だけ) に通して data-host の値にし、要求の Host / X-Forwarded-Host と同じかを見ない。リンクの app_ws_origin を外部のホストにすると、アプリのオリジンで返る Collabora のクライアントが攻撃者の WebSocket サーバーにつながり、文書・ダイアログ・入力欄を攻撃者が出せる。応答の CSP は frame-ancestors だけなので、Collabora のクライアントにサーバーの内容を HTML として入れる箇所があればアプリのオリジンでのスクリプト実行になる。

検証: is_valid_ws_origin の文字種の制限で属性の外への注入はできないこと、data-host の書き換えは public_socket_origin をそのまま入れること、ルートが auth_middleware の層の外にあること、フロント (DocumentPreview.tsx:91) が自ホストしか渡さないことを確かめた。XSS まで進むかは Collabora のクライアント次第で静的には確かめられないので、確実なのはアプリの URL での偽装までとして medium のまま。

元の候補: AUTH-5

### SR-12 /files/:uuid/relative の「作者からも見えること」(PA-38) が、所有者と書き手が違うファイルで外れる

- 攻撃者: 一般ユーザー・細工ファイル。前提: B が A 所有の HTML ファイルへの書き込み権を持つ (共有フォルダに Write ACL、または inherit_owner のフォルダ)。A が非公開ファイルの相対パスを B が推測できる位置に置いている。A がプレビューで『スクリプトを実行』を押す
- 場所: `apps/backend-rs/src/api/files.rs:1138`、`apps/backend-rs/src/api/files.rs:1167`、`apps/backend-rs/src/api/files.rs:1672`、`apps/backend-rs/src/api/upload.rs:954`、`apps/frontend-web/src/components/FileExplorer/Viewers/Code/TextEditor.tsx:308`

get_file_relative_content は PA-38 の 2 人目の主体として基準ファイルの owner_uid を使い、owner_uid == 閲覧者なら viewers = [閲覧者] だけで resolve_relative_inode を回す。書き手は記録されず、update_file_content (PUT files/:uuid)・WebDAV・SMB の上書きは所有者を変えず、inherit_owner のフォルダへのアップロードは親の所有者のファイルになるので、A 所有の HTML を書き換えられる B が ../ の参照で A の非公開ファイルを埋め込ませられる。A が警告の「スクリプトを実行」を押すと、B のスクリプトがフレームの移動で中身を外へ出せる。

検証: resolve_relative_inode が viewers の全員に各段の可視を求めること、update_file_content が check_writable の後に所有者を変えずに置き換えること、resolve_owner の inherit_owner の分岐、フロントの PA-315 のスクリプト停止 (押したときだけ allow-scripts) を確かめた。残る防御は利用者のクリックだけで、PA-315 (作者=閲覧者) と同じ形が別人の書き手で起きる。書き込み権と被害者のクリックが要るので medium のまま。

元の候補: FILEAPI-1

### SR-13 GET /logs の limit に上限が無く、監査ログ全件をメモリに読む

- 攻撃者: 一般ユーザー。前提: 認証済みであること。監査ログが多いほど効く (FUSE の audit_level が高い構成)
- 場所: `apps/backend-rs/src/api/logs.rs:19`、`apps/backend-rs/src/api/logs.rs:46`、`apps/backend-rs/src/api/logs.rs:52`、`apps/backend-rs/src/stores/metadata_store_sqlite.rs:1423`、`apps/backend-rs/src/stores/metadata_store_sqlite.rs:1432`、`apps/backend-rs/src/stores/db.rs:450`

GET /api/fs/logs (/api/v1/internal/logs) の LogQuery.limit は usize で上限が無く、get_audit_logs は LIMIT ?1 に limit as i64 を入れる (usize::MAX は -1 で SQLite では無制限)。一般ユーザーでも呼べ、全利用者の監査行 (既定 365 日分) を Vec に読み込んでから自分の行に retain するので、1 要求で監査ログの量に比例したメモリと CPU を使わせられる。読み取りは async ハンドラの中の同期処理で、tokio のワーカーと読み取りの接続 (プールは 2〜8 本) を読み終わるまで握るので、並列に送ると FUSE を含むメタデータの読み取り全体が詰まるか OOM になる。OUT-3 をまとめた。

検証: audit_uid_filter が管理者かどうかを絞り込みにしか使わないこと、stream_logs は 200 件固定だが get_logs には上限が無いこと、Database::reader のプールの大きさと、全部取れなければ待つ作りを確かめた。認証済みユーザーによる DoS なので medium のまま。

元の候補: FILEAPI-3, OUT-3

### SR-14 Collabora のクライアント (/browser, cool.html) がアプリと同じオリジンで動き、上流の CSP も外している

- 攻撃者: 細工ファイル。前提: Collabora を使う構成。Collabora クライアント側の XSS 欠陥が必要
- 場所: `apps/backend-rs/src/api/system.rs:425`、`apps/backend-rs/src/api/system.rs:579`、`async-setup.sh:3413`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/DocumentPreview.tsx:160`

Collabora の Web クライアント (/browser/*、cool.html) はアプリと同じオリジンで配信され、cool.html の上流 CSP は should_skip_response_header で落として frame-ancestors 'self' だけに置き換えている。フロントの iframe も sandbox なし (no-sandbox の理由付き) で、セッションは rag_session Cookie なので、細工文書で Collabora クライアントの XSS を踏めば、そのスクリプトが閲覧者の Cookie 付きでアプリの API を同一オリジンで呼べる。単独では悪用できず Collabora 側の欠陥が前提の多層防御の穴。

検証: system.rs の CSP 置き換え、Caddy の /browser・/hosting・/cool の転送 (Cookie は上流へ送らないがブラウザからの同一オリジン fetch には付く)、DocumentPreview の iframe (sandbox なし、collaboraUrl=window.location.origin)、docs/AI と remaining.md にオリジン共有を受け入れた判断の記録が無いことを確かめた。Collabora クライアントは過去に XSS の CVE があり、筋はもっともらしいので medium のまま。

元の候補: SHARE-4

### SR-15 WebDAV MOVE が移動元の親のスティッキービットを見ず、共有フォルダ (1777 相当) で他人のファイルを移動・改名でき、移動後に削除までできる

- 攻撃者: 一般ユーザー。前提: スティッキービット付きで複数人に Write がある共有フォルダがあること (chmod は FUSE/SMB から所有者が付けられる)。B が WebDAV の資格情報を持つこと。
- 場所: `apps/backend-rs/src/api/webdav.rs:1797`、`apps/backend-rs/src/api/util.rs:242`、`apps/backend-rs/src/api/util.rs:273`、`apps/backend-rs/src/api/files.rs:3500`、`apps/backend-rs/src/api/files.rs:3579`、`apps/backend-rs/src/vfs/file.rs:932`、`apps/backend-rs/src/ai_chat/operations.rs:369`、`apps/backend-rs/src/api/upload.rs:944`

WebDAV の MOVE (handle_copy_move) は移動元について check_writable(移動元の親) と check_writable(移動元) しか見ず、スティッキーの判定 (may_take_name_out) と可視性を含む authorize_unlink を呼ばない。FUSE の rename (vfs/file.rs:932)・Web の rename と一括移動 (files.rs:3500/3579)・AI チャットの move (operations.rs:369) はどれも authorize_unlink を通すので、WebDAV だけがスティッキー (1777) の共有フォルダから他人の名前を持ち出し・改名できる。ACL は作成時に親から写される (inherited_acl) ので、inherit=true で B に Write がある共有フォルダでは A のファイルにも B の Write が付いて条件を満たし、移した先は B のフォルダなので続く DELETE も通る。

検証: handle_copy_move と move_inode_to_destination、authorize_unlink / may_take_name_out、FUSE・Web・AI チャットの rename / move の経路、inherited_acl を読み、MOVE を絞る middleware や Caddy の処理が無いことを確かめた。B が移動元に Write を持つ前提なので中身の上書きは元々できるが、スティッキーが守る名前 (削除・持ち出し) は越えられるため medium のままとした。

元の候補: VFS-1

### SR-16 ストレージプール・メタデータ DB・設定 DB が誰でも読める権限で作られ、PA-178 で分けた rag-ai (細工ファイルを解析するプロセス) から全利用者のファイル本体と共有トークンを直接読める

- 攻撃者: AI ノード・AI ワーカー。前提: rag-ai で動くプロセスのどれかで任意コード実行 (細工ファイルを置けばワーカーが自動で処理する)。既定の FS_BACKENDS (object、/srv/rag-data/files) の構成。
- 場所: `async-setup.sh:2054`、`async-setup.sh:3772`、`async-setup.sh:3811`、`async-setup.sh:3845`、`async-setup.sh:3870`、`apps/backend-rs/src/api/upload.rs:89`、`apps/backend-rs/src/storage/durable.rs:23`、`apps/backend-rs/src/storage/durable.rs:33`、`apps/backend-rs/src/storage/durable.rs:87`、`apps/backend-rs/src/stores/config_store.rs:21`、`apps/backend-rs/src/stores/config_store.rs:339`、`apps/backend-rs/src/stores/migrations/0001_init.sql:134`

prepare_data_dirs は mkdir -p だけで files・metadata・system・qdrant を 0755 で作り、rag-backend.service (root) に UMask= が無いので、アップロードの一時ファイル (upload.rs:89 の File::create、tmp/uploads) は 0644 になり、ブロブはそれを rename (durable_move) か fs::copy (モードを写す) で置くので 0644、metadata.db・system_config.db も SQLite の既定の 0644 になる。backend-rs にこれを絞る umask/set_permissions は無く、rag-ai のユニットは ProtectSystem=full と ReadWritePaths=-データディレクトリだけで InaccessiblePaths などで隠していない。このため rag-ai のどのプロセスを乗っ取っても (T6)、ACL と無関係に全利用者のブロブ、名前・持ち主・ACL、平文の共有トークン (shares.token。allow_write の共有なら書き込みも)、system_config.db の oidc_client_secret・ai_endpoints の api_key・backends (Google Drive の資格情報) を読める (INFRA-2・OUT-2)。コンテナ内の他の非特権のサービス利用者 (ollama・caddy) も同じで、RAG_DATA_DIR をホストにマウントした構成ではホストの利用者にも及ぶ (INFRA-3)。RAG-10 を直してもこちらは残る。finder の dev での実測 (-rw-r--r-- root など) は測り方が分からず静的には確かめられないが、コードからは同じ結論になる。

severity の見直し: high→medium (全体の基準をそろえた): 前提は、パーサ (ffmpeg・ImageMagick・Python のライブラリなど) に任意コード実行の脆弱性があること。検証役は「AI ワーカーからの昇格」として high を付けたが、前回の監査では同じ前提の PA-178 (root で解析していた) を low としている。分けたはずの境界が効かない多層防御の穴として、同じ前提の 4 件 (元の候補 RAG-10・VFS-3・INFRA-4・INFRA-10) を medium にそろえた。

検証: prepare_data_dirs、rag-backend と rag-ai の各ユニットの指定、ブロブ・一時ファイル・SQLite の作成箇所 (durable_copy/durable_move/replace_all_with/File::create/Connection::open) と backend-rs 全体の set_permissions/umask/from_mode を見た。set_permissions は local_fs_backend と durable の権限の写し・code_sandbox だけで、データの作成を絞る処理は無かった。

元の候補: VFS-3, INFRA-2, OUT-2

### SR-17 fs バックエンド (LocalFSBackend) は ACL を持たず、全エントリを所有者 uid 1000・ACL `*` に Read/Write/Delete として返す (ACL の変更は黙って捨てる)

- 攻撃者: 一般ユーザー。前提: 管理者が fs バックエンドを設定していること (既定の構成は object のみ)。複数の利用者がいること。
- 場所: `apps/backend-rs/src/storage/local_fs_backend.rs:196`、`apps/backend-rs/src/storage/local_fs_backend.rs:215`、`apps/backend-rs/src/storage/local_fs_backend.rs:324`、`apps/backend-rs/src/storage/local_fs_backend.rs:337`、`apps/backend-rs/src/main.rs:509`、`apps/backend-rs/src/storage/google_drive_backend.rs:139`、`apps/backend-rs/src/storage/google_drive_backend.rs:150`、`apps/backend-rs/src/storage/google_drive_backend.rs:241`、`apps/backend-rs/src/bootstrap/google_oauth.rs:19`、`apps/frontend-web/src/types/config.ts:11`、`apps/frontend-web/src/components/Config/UnifiedConfigForm.tsx:206`、`apps/backend-rs/src/api/util.rs:181`、`docs/backends.md:47`

ObjectStorage 以外のバックエンドはエントリごとの ACL を持たず、全エントリに全員向けの ACL を合成して返す。fs (LocalFSBackend::get_inode) は所有者 1000:1000・mode 0755・ACL `*` に Read/Write/Delete を固定で付け、設定でも変えられない。update_acl や setxattr(system.acl) の変更は、既定の update_inode から呼ばれる save_inode が捨てて成功を返す。gdrive (OUT-7 をまとめた) は DriveAccess::from_config が google_acl 未設定のとき `*` に Read/Write/Delete/Execute を付ける。設定画面 (types/config.ts の BackendConfig・UnifiedConfigForm.tsx) には google_acl / google_owner_* の欄が無く、既定のルートは root (マイドライブ全体、OAuth の範囲は drive 全体) なので、画面から足すと管理者の Drive が全利用者に読み書き削除で開く。check_visible / check_writable / FUSE の check_acl は inode の ACL をそのまま見るので、どちらのバックエンドの下でも Web・WebDAV・FUSE/SMB の全利用者に利用者の境界が無い (FUSE は allow_other なのでローカルアカウントにも効く、VFS-9)。fs では所有者扱いの uid 1000 と管理者が chmod でき、save_inode は root で実ファイルに set_permissions(mode & 0o7777) するので特殊ビットも実ファイルに付く (symlink も辿る、VFS-5)。意図について: gdrive の全許可の既定は PA-76 で互換のために残すと決めて docs/backends.md:47 に書いてある (意図された既定だが fail open)。fs は docs/backends.md に『既存ディレクトリをそのまま公開』『共有を使いたいとき向け』とあるだけで、全員に書き込み・削除を許すとはどこにも書かれていない。物理ストレージの ACL 迂回を既定オフ (fail closed) にした api/util.rs:181 の方針とも食い違うので、意図した設計とは読めない。

検証: LocalFSBackend の get_inode / save_inode と MetadataStore の既定の update_inode、RoutingMetadataStore::get_inode (バックエンドの ACL をそのまま通し、マウント点の ACL を被せる処理は無い)、check_visible / check_writable、update_acl の経路、DriveAccess::from_config、フロントの BackendConfig 型と設定画面、docs/backends.md と project-audit-storage-backends-2026-09-30.md (PA-76) を読んだ。どちらも管理者が既定外のバックエンドを足す構成が前提なので medium。

元の候補: VFS-4, OUT-7

### SR-18 fs バックエンドが最後の名前の symlink を辿るので、そのディレクトリに symlink を置ける者がいると root のバックエンド経由でホストの任意のファイルを読み書きできる

- 攻撃者: サーバーのローカル利用者。前提: fs バックエンドが設定されていて、そのディレクトリにバックエンド以外の誰か (ホストのユーザー、別のサービス、ホスト側のバインドマウント) が symlink を作れること。
- 場所: `apps/backend-rs/src/storage/local_fs_backend.rs:87`、`apps/backend-rs/src/storage/local_fs_backend.rs:152`、`apps/backend-rs/src/storage/local_fs_backend.rs:173`、`apps/backend-rs/src/storage/local_fs_backend.rs:224`、`apps/backend-rs/src/storage/local_fs_backend.rs:250`、`apps/backend-rs/src/storage/local_fs_backend.rs:337`、`apps/backend-rs/src/storage/local_fs_backend.rs:544`、`apps/backend-rs/src/storage/durable.rs:129`、`apps/backend-rs/src/api/files.rs:1216`、`async-setup.sh:3772`

fs バックエンドは名前の最後の要素の symlink を辿る。lookup は safe_child_path で親だけを canonicalize して exists() で判定し、get_inode は fs::metadata (辿る) なので symlink は File / Directory として返る。open は O_NOFOLLOW 無しで、root で動くバックエンドが先を開く。ACL は `*` に Read/Write (VFS-4) なので、そのディレクトリに symlink を置ける者 (T7・別サービス) がいれば、アプリの利用者として、また FUSE (allow_other) 経由でローカルアカウント自身が、root でしか読めないファイルを読み、O_TRUNC で書き換えられる。読んだ限りでは、ディレクトリを指す symlink も止まらない。readdir は symlink を含むパス (root/link/child) をそのまま ino_to_path に登録し、uuid / ino で引く Web API (files.rs:1216 の get_local_path) はそれを開く (止まるのは FUSE の lookup だけ)。save_inode の set_permissions も symlink を辿るので、所有者扱いの uid 1000 か管理者の chmod が先のファイルの mode を root で変える。

検証: safe_child_path・lookup・readdir・get_inode・file_attr_to_kind・open・truncate・save_inode・durable::replace_user_file_with、Web の get_file_content_impl を読んだ。replace_user_file の rename は symlink 自体を置き換えるので安全だが、nlink>1 の分岐と FUSE の open (O_TRUNC) は先に書く。rag-backend.service に User= が無く root で動くこと、FUSE / Web / WebDAV からこのバックエンドに symlink を作る経路が無い (next_inode が Err) ことも確かめた。

元の候補: VFS-5

### SR-19 WebDAV の PROPFIND/PROPPATCH 本文の XML を入れ子の深さの上限なしに再帰で解析し、深く入れ子にした 1 MiB の本文でバックエンドのプロセスごとスタックあふれで落ちる

- 攻撃者: 一般ユーザー。前提: WebDAV の有効な資格情報 (一般利用者で足りる)。
- 場所: `apps/backend-rs/src/api/webdav.rs:409`、`apps/backend-rs/src/api/webdav.rs:479`、`apps/backend-rs/src/api/webdav.rs:583`、`apps/backend-rs/src/api/webdav.rs:1268`、`apps/backend-rs/src/api/webdav.rs:166`、`apps/backend-rs/src/main.rs:728`、`apps/backend-rs/src/vfs/xattr.rs:147`、`~/.cargo/registry/src/*/roxmltree-0.21.1/src/tokenizer.rs:584`

WebDAV の PROPFIND / PROPPATCH 本文 (上限 1 MiB) は、roxmltree 0.21.1 の Document::parse に既定のオプションで渡される。roxmltree の字句解析は parse_element → parse_content → parse_element と要素 1 段ごとに再帰し、要素の深さに上限が無い (上限は実体参照の 10 段だけで、nodes_limit は u32::MAX)。そのため、要素を数十万段重ねた本文で tokio のワーカースレッド (Runtime::new の既定 2 MiB) のスタックがあふれ、プロセスが abort する (catch_unwind では捕まらない)。API・FUSE・SMB がまとめて止まり、再起動のたびに同じ要求で繰り返せる。PROPFIND は /dav/ のルートが `*` に Read を持つので、WebDAV にログインできる誰でも届く。加えて、dead property の値は PROPFIND のたびに is_well_formed_fragment で解析され、FUSE の setxattr は 64 KiB までの任意の値を通す。深い入れ子の値を自分のファイルに付けておけば、親フォルダを PROPFIND した利用者の要求で落ちる持続型になりうる (64 KiB で約 2 万段。スタックに届くかはフレームの大きさしだいで、未確認)。

検証: ~/.cargo/registry の roxmltree-0.21.1 tokenizer.rs 584-690 で相互再帰と深さの検査が無いことを確かめた。webdav.rs では、本文が認証の後に既定のオプションで解析されることを読んだ。main.rs の runtime は Runtime::new でスタックの大きさの指定が無い。認証済みユーザーによる DoS なので medium のまま。

元の候補: VFS-6

### SR-20 FUSE の setxattr は inode あたりの xattr の個数に上限が無く、setfattr で大量の user.webdav.prop.* を付けると、その親フォルダを PROPFIND した被害者がすべてを読み込んで直列化する (WebDAV 側の 64 個上限を迂回)

- 攻撃者: 一般ユーザー。前提: B が FUSE/SMB で書けるファイルと、被害者がそのフォルダを WebDAV で一覧すること。
- 場所: `apps/backend-rs/src/vfs/xattr.rs:147`、`apps/backend-rs/src/vfs/xattr.rs:178`、`apps/backend-rs/src/api/webdav.rs:1246`、`apps/backend-rs/src/api/webdav.rs:1277`、`apps/backend-rs/src/stores/metadata_store_sqlite.rs:440`、`apps/backend-rs/src/api/system.rs:31`

FUSE の setxattr は名前 255 バイトと値 64 KiB しか確かめず、inode あたりの個数にも合計の大きさにも上限が無い (WebDAV の PROPPATCH は 64 個で止める)。SQLite の load_inodes は get_inode のたびにその inode の xattr を全部メモリに読むので、自分のファイルに大量の xattr を付けると、合計の大きさぶんの割り当てが繰り返される。FUSE の lookup / getattr、Web の一覧、PROPFIND (dead_properties_for_inode が全部を is_well_formed_fragment で解析して直列化) のたびに起きる。さらに setxattr ごとに AttributesChanged が流れ、SSE の購読者 (開いているブラウザのタブ) ごとに fs_event_for_viewer が get_inode を呼ぶ。そのため被害者の操作が無くても、攻撃者の書き込みだけで (タブ数 × xattr の合計) の割り当てが起きる。

severity の見直し: low→medium: 被害者の PROPFIND は要らない。setxattr のたびに SSE の購読者ごとに get_inode が走り、FUSE と Web の普通の操作でも全 xattr が読み込まれて増幅される。上限はディスクだけなので、認証済みユーザーによるメモリと CPU の DoS (プロセスの OOM まで) に届く。

検証: xattr.rs の setxattr (can_change_xattrs と長さの検査だけ)、webdav.rs の DEAD_PROP_MAX_PER_RESOURCE と dead_properties_for_inode、metadata_store_sqlite.rs:440 の xattr の一括読み込み、system.rs の fs_event_for_viewer (購読者ごとの get_inode) を読んだ。

元の候補: VFS-11

### SR-21 写真の一覧・検索の next_offset が見えない写真の行も数えるので、任意の絞り込み (パス・住所・GPS 範囲・日付・人物 id) に合う他人の非公開の写真の件数を数えられる

- 攻撃者: 一般ユーザー。前提: 写真エクスプローラが有効 (既定)。他の利用者が写真を置いている。攻撃者は認証済みの一般ユーザー
- 場所: `apps/backend-rs/src/api/photos/assets.rs:181`、`apps/backend-rs/src/api/photos/assets.rs:194`、`apps/backend-rs/src/api/photos/assets.rs:206`、`apps/backend-rs/src/api/photos/search_unified.rs:388`、`apps/backend-rs/src/api/photos/search_unified.rs:682`、`apps/backend-rs/src/api/photos/search_unified.rs:722`、`apps/backend-rs/src/stores/photo_store/assets.rs:438`、`apps/backend-rs/src/stores/photo_store/assets.rs:529`、`apps/backend-rs/src/stores/photo_store/assets.rs:567`、`apps/backend-rs/src/api/shares.rs:2886`

search_assets (POST /photos/assets) と search_unified の paged_sql_search (query 空のとき) は、ACL を付けない list_assets (付くのは index_uid の索引規則だけ、既定は全部含む) で絞り込みに一致した全利用者の行を読み、見えない行を Rust 側で捨てるが、next_offset には読んだ行数をそのまま足して返す。見える一致が無ければ next_offset = 他人の非公開の写真を含む一致件数 (1 要求 10,000 まで、offset を進めて続けられる) になり、q (filename/virtual_path/full_address/postal_code の LIKE)・places (同じ列の LIKE)・gps_bounds・日付・person_ids/cluster_ids を変えて件数の神託でパス・住所・撮影地点・日時・人物の有無を読み出せる。PHOTO-2 の事実: 写真モードのフォルダ共有の公開検索 (search_public_photo_assets) は同じ run_page に入り、base_query は payload の dir_prefixes/places/gps_bounds/person_ids をそのまま使って共有のルートに SQL で閉じ込めない (album_query_scope はフォルダ共有で None、CatalogScope::Directory は使っていない) ので、リンクを持つ未認証の受け手でも作成者以外を含む全ライブラリの件数を読める。

検証: list_assets の SQL (append_user_index_filter は拡張子・フォルダの索引規則だけで ACL なし)、q/places の LIKE 列、search_assets と paged_sql_search の next_offset の足し方、ルート (/api/v1/internal/photos/assets・/photos/search、Caddy の /api/fs 書き換え以外に加工なし)、共有側の SearchScope と base_query を確かめた。この数え方を受け入れた判断の記録は docs/AI に無い (PA-59 は fill_page を同じ方式にした記録のみ)。

元の候補: PHOTO-1, PHOTO-2

### SR-22 人物・顔クラスタ・顔の変更 (改名・統合・クラスタ統合・顔の除外) が「その人物の写真を 1 枚見られる」だけで通り、自分の写真を 1 枚上げて自動クラスタに入れれば他人の人物を改名・統合・消去できる

- 攻撃者: 一般ユーザー。前提: 顔検出が有効。攻撃者が対象の人物の顔写真を 1 枚持っている (または対象の写真を 1 枚読める)。クラスタの無い人物ならそれも不要
- 場所: `apps/backend-rs/src/api/photos/people.rs:312`、`apps/backend-rs/src/api/photos/people.rs:377`、`apps/backend-rs/src/api/photos/faces.rs:144`、`apps/backend-rs/src/api/photos/faces.rs:205`、`apps/backend-rs/src/api/photos/faces.rs:232`、`apps/backend-rs/src/api/photos/visibility.rs:107`、`apps/backend-rs/src/stores/photo_store/faces.rs:690`、`apps/backend-rs/src/stores/photo_store/people.rs:439`、`apps/backend-rs/src/stores/migrations/0001_init.sql:390`

人物・クラスタは全利用者共通 (photo_people に所有者の列が無い) で、patch_person / merge_person は require_person_visible、merge_face_clusters は clusters_visible、move_face / face_status_action は face_visible だけを見る。いずれも『その写真が 1 枚見える』で通り、写真の Write も人物の作成者も見ないので、読み取りだけで共有された写真 1 枚か、find_or_create_face_cluster が全利用者のクラスタと cos≥0.55 で照合して自分の上げた写真を他人のクラスタに入れることで、他人の人物の改名、空の人物への統合 (merge_people は source の全クラスタを target に移して source を DELETE)、他人の写真の顔の除外・移動ができる。クラスタの無い人物は誰にでも見えるので写真なしで改名・統合できる。ファイルは変わらず、他人の写真の人物のメタデータの改ざん。

検証: PA-22 の記録 (『両方に写る人物は改名できる』は意図どおり、見えない人物への統合は 404) を読み、自動クラスタで『両方に写る』状態を作れる点・読み取り共有で変更できる点・統合で見えないクラスタごと移る点は記録に無いことを確かめた。find_or_create_face_cluster が利用者を区別しないこと、people_with_visible_assets が見える写真の顔 1 つで真になることも確かめた。

元の候補: PHOTO-4

### SR-23 yt-dlp の宛先検査が小文字の http:// / https:// で始まる値にしか掛からず、大文字のスキームなどでは非公開 IP とポートの制限を通らずに yt-dlp へ渡る

- 攻撃者: プロンプトインジェクション。前提: T5 の指示をモデルが実行すること。内部サービスが 127.0.0.1 などで待っていること。yt-dlp の汎用抽出器が大文字スキームを URL として扱うことは実機で確かめていない。
- 場所: `apps/backend-rs/src/ai_chat/fs_helpers.rs:628`、`apps/backend-rs/src/ai_chat/fs_helpers.rs:668`、`apps/backend-rs/src/ai_chat/tools.rs:1910`、`apps/backend-rs/src/ai_chat/tools.rs:2131`、`apps/backend-rs/src/ai_chat/util.rs:72`、`apps/backend-rs/src/ai_chat/operations.rs:822`

is_http_url_like は小文字の http:// / https:// の前方一致だけで判定し、それ以外の値は先頭が '-' でなければ validate_public_http_url (非公開 IP と 80/443 以外の拒否) を通らずに yt-dlp へ渡る。yt-dlp 側 (手元の 2025.05.22 で確認) は urlparse でスキームを小文字にするので HTTP://127.0.0.1:6333/ は URL として取りに行き、さらに汎用抽出器は '//host:port/' を http: 付きに、スキーム無しの '127.0.0.1:6333/x' を『http で試す』として書き直すので、大文字に限らずスキーム無しの形でも検査を素通りする。info / search / 承認後の execute_yt_dlp_operation の 3 経路とも同じ判定で、結果はループバックのサービスへのブラインドの GET (download を承認させればメディアとして解釈できた応答が保存される)。加えて、fs_helpers.rs のコメントは『リダイレクトで IP 検査は破れるがポート制限が残る』としているが、yt-dlp はリダイレクト先のポートも検査せずに辿るので、公開ホストからの 3xx でもポート制限ごと外れる (ポート制限が効くのは DNS rebinding だけ)。

検証: yt_dlp_fetch_info・yt_dlp_search_impl・build_ytdlp_search_source・execute_yt_dlp_operation の分岐と、ローカルの yt-dlp の generic.py の _real_extract・networking の Request.url / normalize_url を読み、大文字スキームとスキーム無しの値が実際の HTTP 要求になることを確かめた。内部サービスへの GET の副作用は限られる (ブラインド) ので medium のまま。

元の候補: CHAT-3

### SR-24 MCP のサーバー定義 (command / args / url / env) が、キー名だけの伏せ字で一般ユーザー全員に返る (GET /ai/status とチャットの metadata)

- 攻撃者: 一般ユーザー。前提: 管理者が MCP サーバーを設定し、その定義の args / url / パターン外の env 名に資格情報を書いていること。
- 場所: `apps/backend-rs/src/ai_chat/mcp.rs:246`、`apps/backend-rs/src/ai_chat/mcp.rs:575`、`apps/backend-rs/src/ai_chat/mcp.rs:593`、`apps/backend-rs/src/ai_chat/mcp.rs:670`、`apps/backend-rs/src/ai_chat/status_payload.rs:541`、`apps/backend-rs/src/ai_chat/runtime.rs:1441`、`apps/backend-rs/src/ai_chat/runtime.rs:548`、`apps/backend-rs/src/ai_chat/runtime.rs:625`、`apps/backend-rs/src/api/mod.rs:890`

McpHost::status は McpServerSpec::to_value (command・args・env・url・headers を全部含む) を redacted_config に通して返し、redacted_config はオブジェクトのキー名が secret/token/password/api_key/authorization などを含むときだけ値を伏せる。args の配列要素、url の userinfo やクエリ、OPENAI_KEY・DATABASE_URL のようにパターンに当たらない env 名の値はそのまま出る。この status は管理者の検査の無い GET /api/v1/internal/ai/status (ハンドラは uid も見ない) の mcp 欄と、毎ターンの SSE の metadata.raw_outputs.mcp の両方で一般ユーザーに返る。OUT-12 の足した事実: headers も to_value に入る (Authorization / X-Api-Key はキー名で伏せられる)。

severity の見直し: low→medium: 漏れるのはメタデータではなく外部サービスの資格情報そのもの (参照実装の postgres の MCP サーバーは接続文字列を args で受け取る) で、認証済みの全ユーザーに渡る。MCP を設定していること自体が珍しい構成なので high にはしない。

検証: api/mod.rs のルート登録と auth_middleware に ai/status の管理者限定が無いこと、runtime.rs の raw_outputs が metadata イベントでそのまま送られること、is_secret_key の語の一覧を確かめた。

元の候補: CHAT-4, OUT-12

### SR-25 チャットのモデルを置いた AI ノードが乗っ取られると、チャット中の利用者 (管理者なら全ストレージ) のファイルを、読み取り系ツールの呼び出しで承認なしに吸い出せる

- 攻撃者: AI ノード・AI ワーカー。前提: チャットのモデル行が別ホストの AI ノードにあり、そのノードが乗っ取られていること。被害者がそのモデル行でチャットを送ること。
- 場所: `apps/backend-rs/src/ai_chat/runtime.rs:315`、`apps/backend-rs/src/ai_chat/runtime.rs:340`、`apps/backend-rs/src/ai_chat/subagent.rs:595`、`apps/backend-rs/src/ai_chat/tools.rs:213`、`apps/backend-rs/src/api/util.rs:190`

run_chat_request はモデルの応答の tool_calls をそのまま dispatch_parent_tool→dispatch_tool に渡し、read_file / grep_files / search_files / list_files / search_rag は確認待ちを作らずに利用者の uid で走り、結果は次の要求の messages として同じチャットのバックエンドへ送られる。チャットのモデル行が別ノード (RAG_NODE_ROLE=ai の Ollama) にあり、そのノードが乗っ取られると、利用者が何を聞いても任意の読み取り系の呼び出しを返して、その利用者が見えるファイル (check_visible は管理者に常に真なので管理者なら全ストレージ) を承認なしに吸い出せる。FS_AI_INTERNAL_API_TOKEN を許可リスト 1 本に絞った分離 (progress-2026-09-15.md の 12) の範囲を、チャットしている利用者の権限の分だけ越える。読み取り系に確認を要さないのは設計どおりで、モデルを置くホストをモデルと同じだけ信頼する前提が文書に書かれていないのが弱さ。なお、そのノードが OCR・CLIP・Whisper などを兼ねていれば、インデックスの時点で全ユーザーのファイルの一部はもともとそのノードに渡っている。

検証: ApprovalPolicy と settle_pending_result が pending_operation の無い結果を素通しすること、読み取り系ツールが ToolResult::ok を返すこと、check_visible の管理者分岐、トークン分離の文書を確かめた。T6 の前提 (別ノードにチャットのモデル行・そのノードの侵害) が重いので medium のまま。

元の候補: CHAT-7

### SR-26 MCP の確認カードに呼び出しの引数が出ず、利用者は何を送るのか見ないまま承認する

- 攻撃者: プロンプトインジェクション。前提: 管理者が requireApproval=true の MCP ツールを設定していること。
- 場所: `apps/backend-rs/src/ai_chat/mcp.rs:925`、`apps/backend-rs/src/ai_chat/mcp.rs:946`、`apps/frontend-web/src/components/AIChat/ToolTraceView.tsx:159`、`apps/frontend-web/src/components/AIChat/ToolTraceView.tsx:259`、`apps/frontend-web/src/components/AIChat/ToolTraceView.tsx:410`、`apps/backend-rs/src/ai_chat/runtime.rs:920`

McpHost::call_tool の確認待ちは preview.summary『MCP <server> の <tool> を実行します。』・warning・target.path だけを持ち、tool_arguments は表示用の欄に入らず、renderPendingOperation も previewSummary・diff・warning・target.path しか描かない。引数を出す唯一の場所だった tool_start の行 (detail は ai_visible_arguments で 240 文字/500 文字に切り、token などのキーを落としたもの) は、同じ call_id の tool_result (確認待ちの結果もこの型) が来ると settledCallIds で非表示になる (ToolTraceView.tsx:259) ので、カードを押す時点では引数がどこにも見えない。プロンプトインジェクションで、読んだファイルの中身を引数に入れた送信系の MCP ツールを呼ばせると、利用者は何を送るか見ないまま承認する。

severity の見直し: low→medium: カードが出た時点で引数の表示はどこにも残らない (下記) ので、requireApproval の MCP ツールでは確認待ちが唯一の制御なのに同意の材料が無い。MCP を設定した構成が要るので high にはしない。

検証: mcp.rs の pending の中身、ToolResult::pending が type=tool_result で同じ call_id になること (tools.rs:1008-1011 で call.id に戻す)、ToolTraceView の settledCallIds による tool_start の非表示とカードの描画項目を確かめた。

元の候補: CHAT-11

### SR-27 run_code の標準出力・標準エラーを全部バックエンドのメモリに溜め、作業ディレクトリの bind mount に大きさの上限が無く、同時実行数の上限も無い

- 攻撃者: 一般ユーザー・プロンプトインジェクション。前提: FS_CODE_SANDBOX_ENABLED=true
- 場所: `apps/backend-rs/src/common/code_sandbox.rs:245`、`apps/backend-rs/src/common/code_sandbox.rs:315`、`apps/backend-rs/src/common/code_sandbox.rs:328`、`apps/backend-rs/src/common/code_sandbox.rs:350`、`apps/backend-rs/src/ai_chat/tools.rs:225`

run_python は child.wait_with_output() で stdout/stderr を終了かタイムアウト (既定 30 秒、上限 600 秒) まで全部バックエンドのメモリに溜め、clamp_stream で 8,000 文字に切るのは読み終えた後。コンテナの --memory はコンテナ側にしか効かないので、出力を書き続けるコードはバックエンドのプロセスに GB 単位のメモリを持たせられる。作業ディレクトリはホストの /tmp (バックエンドの unit に PrivateTmp は無い) の bind mount で、--tmpfs の 64MB 上限や --read-only の外なので、ディスクの空きまで書ける (collect_outputs の上限は読み戻すときだけ)。run_code 自体は確認待ちにならず (保存だけが確認待ち)、同時実行を絞るセマフォも run_code.rs・code_sandbox.rs に無いので、複数の会話・session_id 無しの要求・サブエージェントの並列 (最大 4) で掛け算になる。

検証: run_python の docker 引数・出力の読み方・作業ディレクトリの場所、rag-backend.service に PrivateTmp が無いこと、run_code が実行の前に確認待ちを作らないこと、セマフォが無いこと (grep) を確かめた。既定は無効 (code_sandbox_enabled の既定 false) で、有効な構成での認証済みユーザーの DoS なので medium のまま。

元の候補: SANDBOX-2

### SR-28 アーカイブの中身一覧 (tar.gz / tar.bz2 / tar / lzh / cab) にエントリ数・展開量・時間の上限が無く、公開共有からも呼べる

- 攻撃者: 一般ユーザー・共有リンクの受け手。前提: 対象のアーカイブを置ける (自分のフォルダ、または書き込み可の共有)。公開共有経由なら共有リンク
- 場所: `apps/backend-rs/src/api/files.rs:1320`、`apps/backend-rs/src/api/files.rs:1356`、`apps/backend-rs/src/api/files.rs:1430`、`apps/backend-rs/src/api/files.rs:1465`、`apps/backend-rs/src/api/shares.rs:3903`、`apps/backend-rs/src/api/shares.rs:1736`

list_archive_contents は .tar.gz/.tgz/.tar.bz2/.tbz2/.bz2 を GzDecoder/BzDecoder で最後まで展開しながら全エントリを Vec<ArchiveEntry> に積み、1 つの JSON で返す。エントリ数・展開量・時間のどれにも上限が無く、spawn_blocking なので要求を切っても止まらない。tar はエントリごとに 512 バイトのヘッダしか要らず (GNU の長い名前なら名前ごと保持)、deflate の約 1000 倍・bzip2 ではそれよりはるかに高い展開率で、小さなファイルからバックエンドのメモリと CPU を使い切れる。公開共有の /archive/contents も同じ関数を共有の作成者の名義で呼ぶ。

検証: zip・lzh・rar・cab・7z の一覧はヘッダ/中央ディレクトリを読むだけでファイルサイズに比例し (7z は sevenz-rust2 の bounded_count)、展開に比例するのは tar 系だけであること、api/mod.rs に TimeoutLayer が無いこと、公開共有の経路が resolve_public_share_target の後に同じ関数へ渡ることを確かめた。認証済みの利用者 (または書き込み可の公開共有の受け手) による DoS なので medium のまま。

元の候補: MEDIA-2

### SR-29 アップロードされた .eps/.ps を、サンドボックスなしの root のバックエンドが ImageMagick 経由で Ghostscript に自動で通す

- 攻撃者: 一般ユーザー・細工ファイル。前提: ImageMagick と Ghostscript が入っている構成。悪用するには、使っている Ghostscript の版に既知か未知の SAFER 回避かメモリ破壊があること
- 場所: `async-setup.sh:1834`、`async-setup.sh:1805`、`async-setup.sh:3772`、`apps/backend-rs/src/common/imagemagick.rs:73`、`apps/backend-rs/src/common/imagemagick.rs:82`、`apps/backend-rs/src/common/media_types.rs:6`、`apps/backend-rs/src/api/files.rs:1844`

セットアップの policy.xml はコーダを既定で切ったうえで EPS,EPI,EPSF,PS の読み込みを明示的に許し、imagemagick::input は .eps/.ps に eps:/ps: を付けて渡すので、置かれた .eps は FileCreated のサムネイル (および写真のプレビュー) で ImageMagick の ps デリゲート経由の Ghostscript (-dSAFER) に自動で解釈される。デリゲートの policy は URL 系しか止めず、rag-backend.service には User= もハードニング行も無い (root・サンドボックスなし)。Ghostscript に SAFER の回避かメモリ破壊があれば、ファイルを置くだけでサーバー上で root としてコードが動く。

検証: ホストに ghostscript 10.02.1 (Ubuntu の更新版) と imagemagick が入っており apt の imagemagick が ghostscript を引くこと、delegate の policy が URL,HTTP,HTTPS,FTP だけであること、eps が PHOTO_IMAGE_EXTENSIONS とサムネイルの ImageMagick の分岐にあることを確かめた。悪用には使っている Ghostscript の版に未修正の欠陥が要るので、現時点では多層防御の穴として medium のまま。

元の候補: MEDIA-3

### SR-30 docx/pptx/xlsx/odt のテキスト抽出が ZIP のエントリを上限なしでメモリに展開する (zip 爆弾で索引の worker が落ちる)

- 攻撃者: 一般ユーザー・細工ファイル。前提: RAG の索引が有効。ファイルを置けること (自分のフォルダ、または書き込み可の共有)
- 場所: `apps/backend-rs/src/workers/rag_index_worker/documents.rs:138`、`apps/backend-rs/src/workers/rag_index_worker/documents.rs:174`、`apps/backend-rs/src/workers/rag_index_worker/ingestion.rs:881`、`apps/backend-rs/src/workers/rag_index_worker/units.rs:103`、`apps/backend-rs/src/workers/rag_index_worker/backend.rs:141`、`apps/backend-rs/Cargo.toml:63`、`async-setup.sh:3792`

索引ワーカーの extract_zip_xml_text (docx/pptx/xlsx/odt/ods/odp) は、選んだエントリ (最大 160 個) を `std::io::copy(&mut entry, &mut Vec)` で上限なしに展開し、さらに roxmltree で木を作る。zip 8.6.0 の Deflated/Bzip2/Zstd/Xz の解凍器は宣言された展開後サイズで出力を切らず (compression.rs の Decompressor::new)、Cargo.toml は bzip2/zstd/xz/lzma を有効にしているので、小さな文書 1 個で数十 GB を展開させられる。加えて、文書と画像の原本は get_bytes (サイズ上限なし、180 秒のタイムアウトのみ) で丸ごとメモリに読まれ、文書・画像の索引の前にサイズの足切りも無い (上限はテキストの MAX_TEXT_INDEX_BYTES だけ)。rag-index-worker.service に MemoryMax は無く、ホストのメモリ不足でバックエンドなどほかのプロセスも巻き込みうる (RAG-4 の指摘を含む)。

検証: zip crate の make_reader/Decompressor が Deflated・Bzip2・Zstd・Xz で uncompressed_size を見ないこと (LZMA と legacy だけが使う)、ingestion/units/mod の各経路に inode のサイズでの足切りが無いこと、ユニットに MemoryMax が無いことを確かめた。索引ワーカーは root ではなく AI ユーザーで動き、認証済みの利用者 (または書き込み可の公開共有の受け手) による DoS なので medium のまま。

元の候補: MEDIA-4, RAG-4

### SR-31 サムネイルと顔の切り抜きが、普通の画像の拡張子のファイルをサイズを見ずに丸ごとバックエンドのメモリへ読む

- 攻撃者: 一般ユーザー・細工ファイル。前提: ファイルを置けること。大きなファイルを置けるだけのクォータ (クォータの有無は担当外で未確認)
- 場所: `apps/backend-rs/src/api/files.rs:2022`、`apps/backend-rs/src/workers/thumbnail_worker.rs:139`、`apps/backend-rs/src/workers/thumbnail_worker.rs:181`、`apps/backend-rs/src/api/photos/preview.rs:1515`、`apps/backend-rs/src/workers/thumbnail_worker.rs:348`

generate_thumbnail_data の最後の分岐 (jpg/png/gif/webp/bmp など ImageMagick を通らない画像) は `std::fs::read` でブロブ全体をバックエンド (root、Web/WebDAV/FUSE を 1 プロセスで持つ) のメモリへ読み、generate_for_inode も inode.size を見ない。image crate の 512MiB の上限はこの後なので効かない。顔の切り抜き (preview.rs) も同じ形。クォータは無く、チャンクアップロード・SMB・WebDAV で数 GB のファイルを置けるので、空きメモリ程度の大きさの .png を置くと確保は overcommit で通り、読み込みで OOM killer がバックエンドを落としうる。落ちると否定マーカーもカーソルも残らないので、起動 120 秒後の reconcile pass で同じファイルを読み直す。

検証: 並列数は MAX_THUMBNAIL_WORKERS=20 ではなく、読む前に取る media-job のスロット (2〜8) で決まること、RAM+swap を超える 1 回の確保は std::fs::read の try_with_capacity でエラー (None) になり abort しないので、落ちるのは空きメモリ前後の大きさのときであることを確かめた。認証済みの利用者による DoS なので medium のまま。

元の候補: MEDIA-5

### SR-32 動画のキーフレーム抽出が、ファイル内のキーフレーム数だけ JPEG を RAM の /tmp に書き出す (間引きは書き出した後)

- 攻撃者: 一般ユーザー・細工ファイル。前提: 写真/動画の索引が有効。common/scratch.rs のコメントでは、セットアップが作るコンテナの /tmp は RAM 上の tmpfs (同じ理由でほかの一時ファイルは PA-103 で $RAG_DATA_DIR/tmp へ移したが、この経路は std::env::temp_dir() のまま)
- 場所: `apps/backend-rs/src/workers/photo_index_worker.rs:1104`、`apps/backend-rs/src/workers/photo_index_worker.rs:1108`、`apps/backend-rs/src/workers/photo_index_worker.rs:1162`、`apps/backend-rs/src/workers/photo_index_worker.rs:958`、`apps/backend-rs/src/common/scratch.rs:61`

extract_keyframes_in_one_pass は ScratchPath::directory_in(std::env::temp_dir(), ...) に select=key の全キーフレームを f_%06d.jpg (scale=256:-2 で小さなフレームは拡大) として書き、thin_by_rate による間引きは書き終えた後。枚数・合計サイズの上限は無く、時間の上限 30 分だけで、showinfo の全フレーム分の stderr もバックエンドのメモリに溜まる。PA-103 で他の作業ファイルは $RAG_DATA_DIR/tmp (work_dir) へ移したが、この経路は temp_dir のままで、rag-backend.service には PrivateTmp も TMPDIR も無いので、全フレームが intra の小さな長尺動画を置くとホストの /tmp (セットアップのコンテナでは RAM 上の tmpfs) を埋められる。

検証: backend.env と async-setup.sh に TMPDIR の設定が無く、ユニットに PrivateTmp が無いこと、ScratchPath の Drop で処理後に消えるので埋まるのは処理中 (最大 30 分、または ENOSPC で失敗するまで) であること、Index クラスの media-job スロットを取って動くことを確かめた。一時的な、認証済みの利用者による資源枯渇なので medium のまま。

元の候補: MEDIA-6

### SR-33 大きな ZIP の中央ディレクトリの件数で zip crate が先に確保する量がファイルサイズの数倍になり、確保に失敗するとバックエンドごと abort する

- 攻撃者: 一般ユーザー・共有リンクの受け手・細工ファイル。前提: 数 GB のファイルを置けること (チャンクアップロード・SMB/WebDAV)。ホストの RAM + swap が確保量より小さいこと (overcommit_memory=0 の既定では、1 回の確保が RAM + swap を超えると失敗する)
- 場所: `apps/backend-rs/src/api/files.rs:648`、`apps/backend-rs/src/common/metadata_extractor.rs:194`、`apps/backend-rs/src/workers/thumbnail_worker.rs:85`、`apps/backend-rs/src/workers/thumbnail_worker.rs:162`、`apps/backend-rs/src/api/shares.rs:3903`

zip 8.6.0 の read_central_header は、EOCD64 の件数が中央ディレクトリの開始位置以下なら Vec::with_capacity(number_of_files) で ZipFileData (フィールドから見て 1 件 200 バイト強) を先に確保し、spec.rs の整合性の検査は「件数 x 46 + 開始位置 <= EOCD64 の位置」だけなので、ファイルサイズのおよそ 5 倍の確保を許す。バックエンドはサイズを見ずに ZipArchive::new を呼ぶ (サムネイルの worker の refresh_zip_metadata → scan_zip_for_gerber、アーカイブの一覧、公開共有の /archive/contents)。確保に失敗すると Rust は abort するので、数 GB の .zip を置くと root のバックエンド (Web/WebDAV/FUSE) がプロセスごと落ち、起動後の reconcile pass が同じファイルで落ち直しうる。

検証: 確保したメモリは触られず、最初の中央ヘッダの署名の検査で失敗して解放されるので、落ちるのは確保そのものが拒まれるとき (overcommit_memory=0 で RAM+swap を超える、または 2) だけ。このホストは vm.overcommit_memory=1 なので確保は通り、ここでは落ちない。クォータは無く大きなファイルを置けることは確かめた。認証済みの利用者による DoS で構成に依存するので medium のまま。

元の候補: MEDIA-9

### SR-34 索引ワーカーの監査ログが全部 uid 1000 の行として書かれ、uid 1000 の一般ユーザーに全利用者のファイル名・フルパス・uuid が見える

- 攻撃者: 一般ユーザー。前提: Web にログインできる管理者でない利用者の uid が 1000 であること (NSS で引いた名前がホストの最初のローカルユーザーと同じ、または AUTHENTIK_LDAP_UID_START を 1000 以下にした構成)。AI 処理が有効。
- 場所: `apps/backend-rs/src/workers/rag_index_worker/backend.rs:790`、`apps/backend-rs/src/workers/rag_index_worker/backend.rs:28`、`apps/backend-rs/src/workers/rag_index_worker/backend.rs:599`、`apps/backend-rs/src/api/logs.rs:30`、`apps/backend-rs/src/api/logs.rs:46`、`apps/backend-rs/src/api/logs.rs:90`、`apps/backend-rs/src/api/logs.rs:119`、`apps/backend-rs/src/workers/ffmpeg_worker.rs:835`、`apps/backend-rs/src/api/mod.rs:763`

索引ワーカーの log_index_event は、どの利用者のファイルでも `backend.post_log(1000, ...)` で監査ログを書き、detail には build_index_log_detail が uuid・ファイル名・仮想のフルパス・task_id・エラー文を入れる。受け側の post_log は渡された uid をそのまま行の所有者にし、GET /api/fs/logs と /logs/events は管理者でなければ `entry.uid == uid` だけで絞るので、管理者でない uid 1000 の利用者には全利用者の索引対象のファイル名・パス・uuid が継続的に見える。変換の失敗 (ffmpeg_worker.rs) も uid 1000 固定で、変換元のブロブのパス (uuid を含む) と ffmpeg のエラー文を書く (OUT-13 の指摘)。漏れた uuid は MEDIA-1 の前提 (他人の file_uuid を知ること) を満たす。

検証: post_log が ensure_internal_request (全権トークン) の後に req.uid をそのまま使うこと、get_logs/stream_logs の絞り込みが uid の一致だけで可視性を見ないこと、/api/v1/internal/logs が一般ユーザーの GET を通すこと、is_admin_uid に uid 1000 を特別扱いする分岐が無いことを確かめた。uid 1000 の一般ユーザーがいる構成 (NSS でホストの最初のユーザー名と同じ名前、UID の開始値を下げた LDAP) が要る (async-setup.sh の既定 AUTHENTIK_LDAP_UID_START=10000 の Authentik 構成では普通いない) ので medium のまま。

元の候補: RAG-1, OUT-13

### SR-35 タスクキューの worker-reset と claim が試行回数を見ないので、ワーカーを落とすタスクが毎回の再起動で取り直され、索引キュー全体が止まる

- 攻撃者: 一般ユーザー・細工ファイル。前提: ワーカーを落とせる入力 (RAG-4 など) を置けること。
- 場所: `apps/backend-rs/src/stores/task_queue_store.rs:1037`、`apps/backend-rs/src/stores/task_queue_store.rs:327`、`apps/backend-rs/src/stores/task_queue_store.rs:245`、`apps/backend-rs/src/stores/task_queue_store.rs:572`、`apps/backend-rs/src/workers/rag_index_worker/mod.rs:850`、`apps/backend-rs/src/workers/rag_index_worker/mod.rs:65`

reset_worker は claimed_by = 自分 の running を attempts に関係なく pending に戻し、claim_in_tx は attempts を増やすだけで上限を見ずに古い順に取る。attempts >= DEFAULT_MAX_ATTEMPTS (5) で failed にするのは、claim が空のときのリース切れの掃除と fail() だけで、プロセスが死ぬ経路はどちらにも来ない (起動時の worker-reset が先に running を消す)。索引ワーカーを落とす入力 (MEDIA-4 の zip 爆弾など) を 1 つ置くと、systemd の 5 秒ごとの再起動のたびに同じタスク (と同じバッチのタスク) を取り直して落ち続け、全員の索引と repath が進まない。

検証: worker の id の既定が固定の rag-index-worker で、run() が起動時に必ず tasks/worker-reset を呼ぶこと、claim_up_to の上限判定が status='running' かつリース切れの行にしか掛からないこと、fail() は worker が生きて報告したときだけ呼ばれることを確かめた。単独では欠陥を起こせず落とす入力が要るが、それは認証済みの利用者が置けるので medium のまま。

元の候補: RAG-5

### SR-36 rag_repath タスクは毎回ランダムな id で積まれて重ならないので、大きなフォルダの ACL 変更や改名を繰り返すと 1 回ごとに最大 2 万件のタスク・書き込みトランザクション・埋め込みが積み上がる

- 攻撃者: 一般ユーザー。前提: 索引済みのファイルが多いフォルダを持つ認証済みの利用者。
- 場所: `apps/backend-rs/src/workers/rag_event_worker.rs:198`、`apps/backend-rs/src/workers/rag_event_worker.rs:228`、`apps/backend-rs/src/workers/rag_event_worker.rs:334`、`apps/backend-rs/src/workers/rag_event_worker.rs:18`、`apps/backend-rs/src/stores/task_queue_store.rs:94`、`apps/backend-rs/src/workers/rag_index_worker/mod.rs:925`、`apps/backend-rs/src/workers/rag_index_worker/mod.rs:651`

handle_acl_change はディレクトリの ACL 変更で部分木の最大 REPATH_SUBTREE_LIMIT (20,000) 件に rag_repath を積み、enqueue_rag_repath_task は id を毎回 Uuid::new_v4 にするので、id でしか重ねない enqueue_with_outcome では同じファイルの repath が変更の回数分そのまま積まれる (rag_index は rag_index:<uuid> で重ねている)。1 件ごとに共有の書き込み接続でのトランザクション、Qdrant の set_payload、metadata ユニットの再埋め込み (単一スロットの埋め込みサーバ)、監査ログの書き込みが走り、索引ワーカーは repath を空になるまで処理してから index に進むので、ACL の付け外しや改名を繰り返すだけで全員の索引を長時間止められる。

severity の見直し: low→medium: 索引ワーカーは各周回で repath のキューを空になるまで処理してから index のキューに進む (mod.rs 925-946) ので、重ならない repath を積み続けると全員の新しいファイルの索引が止まる。1 回の ACL 変更で最大 2 万件を積める安い引き金で、認証済みの利用者による DoS にあたる

検証: enqueue_with_outcome が `SELECT status FROM task_queue WHERE id = ?1` だけで重複を判定すること、rag_event_worker に ACL 変更のレート制限や合流が無いこと、索引ワーカーの repath のループが Ok(None) まで続くことを確かめた。データの漏れは無い。

元の候補: RAG-7

### SR-37 Python の AI サービス (yomitoku/face/clip) と、全権の FS_INTERNAL_API_TOKEN を環境に持つ索引ワーカー・whisper・埋め込みサーバが同じ rag-ai ユーザーで動くので、AI サービスを乗っ取ると /proc/<pid>/environ から全権トークンを読んで管理者になれる

- 攻撃者: AI ノード・AI ワーカー・細工ファイル。前提: メインノード (RAG_NODE_ROLE=full) で AI サービスを動かしている構成。AI サービス側でコード実行を得ること (T6 の前提)。
- 場所: `async-setup.sh:3760`、`async-setup.sh:3762`、`async-setup.sh:3800`、`async-setup.sh:3802`、`async-setup.sh:3831`、`async-setup.sh:3833`、`async-setup.sh:3860`、`async-setup.sh:3862`、`async-setup.sh:2308`、`async-setup.sh:431`、`async-setup.sh:436`、`apps/backend-rs/src/workers/rag_index_worker/backend.rs:101`、`apps/backend-rs/src/workers/rag_index_worker/mod.rs:816`、`apps/backend-rs/src/workers/whisper_service.rs:277`、`apps/backend-rs/src/api/util.rs:400`、`apps/backend-rs/src/api/auth.rs:116`

rag-llama-embedding・rag-index-worker・rag-whisper の 3 ユニットは User=rag-ai のまま EnvironmentFile=/etc/rag-system/backend.env を読み、write_backend_env は b 列の全設定 (FS_INTERNAL_API_TOKEN・FS_COOKIE_KEY・FS_WOPI_TOKEN_SECRET・FS_SHARE_COOKIE_SECRET・QDRANT_API_KEY・OPENAI_API_KEY) と FS_OIDC_CLIENT_SECRET を書くので、これらがプロセスの環境に入る (backend.env の 0600 は systemd が root で読むので効かない。PA-178 の確認はファイルが読めないことだけを見ていた)。rag-yomitoku/face/clip も同じ uid rag-ai で、どのユニットにも PrivatePIDs= が無く /proc の hidepid も無いので、どの rag-ai プロセスを乗っ取っても索引ワーカーなどの /proc/<pid>/environ (同じ uid の PTRACE_MODE_READ。Yama は attach だけを制限) から全権トークンを読み、ループバックから X-Internal-Token と X-User-ID: 0 を送れば internal_caller_check を通って管理者として全ファイルを読み書きできる。同じ環境の FS_COOKIE_KEY と FS_SESSION_GENERATION で v2:0:admin の rag_session を偽造すれば外からも管理者で入れる (AUTH-6)。whisper が使うのは AI トークンだけ (whisper_service.rs:277)、埋め込みサーバーはどの鍵も使わない (INFRA-1・AUTH-6) が、索引ワーカーは設計上全権トークンを持つ (backend.rs:101 で X-User-ID: 0 固定) ので、env ファイルを絞るだけでは AI サービスと同じ uid の索引ワーカーから読める穴が残る。rag-llama-embedding には NoNewPrivileges も ProtectSystem も無い。子の soffice/pdftotext/ffmpeg への継承 (OUT-1 の主経路) は RAG-11 に分けた。

severity の見直し: high→medium (全体の基準をそろえた): 前提は、パーサ (ffmpeg・ImageMagick・Python のライブラリなど) に任意コード実行の脆弱性があること。検証役は「AI ワーカーからの昇格」として high を付けたが、前回の監査では同じ前提の PA-178 (root で解析していた) を low としている。分けたはずの境界が効かない多層防御の穴として、同じ前提の 4 件 (元の候補 RAG-10・VFS-3・INFRA-4・INFRA-10) を medium にそろえた。

検証: 3 ユニットの EnvironmentFile と ai_user_lines、write_backend_env の書く変数、設定表の列 (FS_INTERNAL_API_TOKEN は cb で ai-worker.env に入らない) を見た。ProtectProc/PrivatePIDs/hidepid/PR_SET_DUMPABLE は async-setup.sh と backend-rs・ai-worker で 0 件、internal_caller_check はループバックで X-Forwarded-* が無ければ通し、Cookie は FS_COOKIE_KEY で暗号化した v2:uid:role:issued_at:generation の形で、止める処理は見つからなかった。

元の候補: RAG-10, AUTH-6, INFRA-1, OUT-1

### SR-38 索引ワーカーが信頼できないファイルに対して起動する pdftotext・soffice・ffmpeg・ffprobe・whisper-cli が、全権の FS_INTERNAL_API_TOKEN と QDRANT_API_KEY を環境ごと引き継ぐ

- 攻撃者: 細工ファイル。前提: pdftotext / soffice / ffmpeg のいずれかにコード実行の欠陥があること (既知の CVE を含む)。AI 処理が有効。
- 場所: `apps/backend-rs/src/workers/rag_index_worker/documents.rs:232`、`apps/backend-rs/src/workers/rag_index_worker/video.rs:8`、`apps/backend-rs/src/workers/rag_index_worker/video.rs:113`、`apps/backend-rs/src/workers/rag_index_worker/whisper.rs:155`、`apps/backend-rs/src/workers/rag_index_worker/whisper.rs:293`、`apps/backend-rs/src/workers/rag_index_worker/whisper.rs:523`、`async-setup.sh:3802`

索引ワーカーが信頼できないファイルに対して起動する pdftotext・soffice (documents.rs:232 の run_extraction_command)、ffprobe/ffmpeg (video.rs)、ffmpeg・whisper-server/whisper-cli (whisper.rs) はどれも env_clear/env_remove をせず (足すのは GGML_BACKEND_STATE_DIR だけ)、索引ワーカーの環境 (backend.env 由来の FS_INTERNAL_API_TOKEN・QDRANT_API_KEY・FS_COOKIE_KEY など) をそのまま継ぐので、パーサの中でコードを動かせれば getenv だけで全権トークンを得てループバックから管理者として入れる。RAG-10 との関係: 子は親と同じ uid rag-ai なので、子の環境を空にしても /proc/<親の pid>/environ から同じ値を読める。この件の修正 (env_clear) だけでは閉じず、RAG-10 の修正 (解析の子を索引ワーカーと別の uid か名前空間で動かす) と組み合わせて初めて効く。

検証: rag_index_worker 配下と common/process.rs の Command 生成をすべて見て、env_clear/env_remove が無いこと (backend-rs 全体で env_remove は native_binaries.rs:687 のプローブ 1 か所だけ)、run_blocking が環境に触らないことを確かめた。

元の候補: RAG-11

### SR-39 公開ページ (/pages) が利用者の .js を text/javascript で同じオリジンから返すので、SPA の CSP の script-src 'self' / worker-src 'self' を越える部品になる

- 攻撃者: 一般ユーザー。前提: 公開ページが有効 (既定)。悪用には別の HTML 注入が要る (単独では XSS にならない)
- 場所: `apps/backend-rs/src/api/pages.rs:27`、`apps/backend-rs/src/api/pages.rs:483`、`apps/backend-rs/src/api/pages.rs:139`、`apps/backend-rs/src/api/files.rs:236`、`apps/backend-rs/src/api/files.rs:249`、`apps/backend-rs/src/common/media_types.rs:214`、`async-setup.sh:3412`、`async-setup.sh:3517`

/pages/<slug> は content_type_for_name (mime_guess で .js/.mjs は JavaScript の型) をそのまま Content-Type にし、guard_user_content_with は nosniff を付けるだけで .js には sandbox CSP も付けない (is_active_content_type は HTML/XML だけ)。served_content_type による text/plain 化 (PA-193) は公開ページだけ意図的に外していて、/pages は Caddy の同じサイトに載るので、自分のファイルへの書き込み権だけで公開できる一般ユーザーの .js が、SPA の CSP の script-src 'self' / worker-src 'self' を通る同じオリジンのスクリプトになる。単独では XSS にならないが、FRONT-5 (メールの添付の blob: 文書は作った側の CSP を受け継ぎ、外部の絶対 URL の <script src> だけ通る) と組めばアプリのオリジンでスクリプトが動く (SHARE-3 をまとめた)。

検証: pages.rs の published_file_builder と 3 か所の呼び出し、guard_user_content_with、served_content_type のコメント、Caddy の CADDY_PROXY_ROUTES の /pages と SPA_CONTENT_SECURITY_POLICY を読んだ。応答に付く CSP は読み込んだ側の文書での実行を止めないので、止める処理は無い。publish_page は check_writable と allow_publishing (既定 true) だけを見る。

元の候補: FRONT-3, SHARE-3

### SR-40 .eml の添付を、メールが名乗る MIME 型のまま同じオリジンの blob: URL にしてリンクにしているので、新しいタブで開くと HTML / SVG の添付がアプリのオリジンの文書になる

- 攻撃者: 細工ファイル。前提: 被害者が添付を通常のクリックではなく新しいタブで開く。スクリプトを動かすには FRONT-3 (公開ページ) も要る
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EmailPreview.tsx:119`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EmailPreview.tsx:270`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/MsgPreview.tsx:71`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/GzipPreview.tsx:68`

EmailPreview は .eml の添付を、メールが名乗る attachment.mimeType のまま Blob にして blob: URL を作り、<a href download> に入れている。download 属性は通常のクリックだけをダウンロードにするので、右クリックの「新しいタブで開く」などで開くと text/html や image/svg+xml の添付がアプリのオリジンの文書になり (サーバーの本文 API が付ける sandbox CSP は blob: で失われる)、偽のログイン画面などを見せられる。blob: 文書は作った側の CSP を受け継ぐのでインラインのスクリプトは止まるが、FRONT-3 の /pages/<slug> を絶対 URL の <script src> で読めば動く。同じ型の小さな例として、GzipPreview は .svg.gz を image/svg+xml の blob: で <img> に出していて、「画像を新しいタブで開く」で同じことになる。

検証: EmailPreview の attachmentUrls の作り方とリンク、MsgPreview が octet-stream に固定していること、ほかの new Blob で型を変数で渡す箇所 (GzipPreview・bookSanitize・chatSessionsApi・previewZoomMath) を grep で見た。bookSanitize は DOMPurify 済みの章を sandbox の iframe に出すだけで、この型ではない。

元の候補: FRONT-5

### SR-41 RAG_DATA_DIR (ホストのデータディレクトリ) の権限をセットアップが絞らず、shift=true のマウントで中身が host root の 0644/0755 になるため、ホストの一般ユーザーが全利用者のファイル・metadata.db・Qdrant のデータを読める (dev では 0777 で入れ替えもできる)

- 攻撃者: サーバーのローカル利用者。前提: RAG_DATA_DIR を設定した構成 (既定は空で LXD のストレージに置くので該当しない。dev とテンプレートの例は設定している)。ホストに他のログインユーザーがいること。
- 場所: `async-setup.sh:1191`、`async-setup.sh:1207`、`async-setup.sh:820`、`rag-deploy.toml.example:21`

configure_lxd_data_mount は RAG_DATA_DIR を実行者の umask で mkdir -p し、disk デバイスを shift=true (失敗すれば shift なし) で足すだけで、ホスト側のモードや持ち主を確かめも絞りもしない。中身はコンテナの root が VFS-3 のとおり 0644/0755 で書くので、ホストでは root (shift なしなら 1000000) の持ち物として他のログインユーザーから全利用者のブロブ・metadata.db・system_config.db・Qdrant のデータを読める。親が他人に書けると (finder は dev で 0777 と書くが測り方は静的には確かめられない。shift なしで動かすときは運用者が広く開けがち) 同じ親の中の rename で metadata/ などを差し替えることもできる。VFS-3 と根は近い (作るときのモード) が、ホスト側のディレクトリの検査という別の直しが要るので別の件にした。INFRA-5 はこの 0777 の構成を前提にする。

検証: configure_lxd_data_mount 全体を読み、chmod/chown が無いこと (chown は失敗時のメッセージの中だけ)、RAG_DATA_DIR の既定は空 (LXD のストレージ) でテンプレートの値はコメントの例であることを確かめた。

元の候補: INFRA-3

### SR-42 Caddy の管理 API (localhost:2019) が既定のまま開いており、コンテナ内の root 以外のプロセス (rag-ai・ollama など) が公開サイトの設定を丸ごと差し替えられる

- 攻撃者: サーバーのローカル利用者。前提: 既定の構成。コンテナ内で root 以外の任意コード実行が要る (パーサの脆弱性など)。
- 場所: `async-setup.sh:3497`、`async-setup.sh:3537`、`async-setup.sh:3388`、`async-setup.sh:3649`

caddy_global_options が書くグローバル設定は servers の listener_wrappers だけで admin の指定が無く (async-setup.sh に 2019・admin の指定は 0 件)、Caddy は既定で認証の無い管理 API を localhost:2019 に開く (Host が localhost なら通り、ローカルのクライアントは満たせる)。コンテナ内の root 以外のプロセス (rag-ai の 6 ユニット、ollama など) から POST /load で公開サイトの設定を差し替えられ、全利用者の要求とセッション・WebDAV のパスワードの横取り、アプリのオリジンでのスクリプト配信、X-Internal-Token を剥がす header_up や /api/v1/internal の遮断の解除ができる。GET /config/ ではゲートウェイ有効時に Caddyfile へ直書きした FS_AI_INTERNAL_API_TOKEN も読める。RAG-10 を直して秘密を環境から外してもこの経路は残る。

severity の見直し: high→medium (全体の基準をそろえた): 前提は、パーサ (ffmpeg・ImageMagick・Python のライブラリなど) に任意コード実行の脆弱性があること。検証役は「AI ワーカーからの昇格」として high を付けたが、前回の監査では同じ前提の PA-178 (root で解析していた) を low としている。分けたはずの境界が効かない多層防御の穴として、同じ前提の 4 件 (元の候補 RAG-10・VFS-3・INFRA-4・INFRA-10) を medium にそろえた。

検証: caddy_global_options と write_caddyfile に admin の行が無いこと、セットアップが systemctl reload caddy を使うこと、ゲートウェイの節が FS_AI_INTERNAL_API_TOKEN を Caddyfile に書くことを確かめた。管理 API が既定で localhost:2019 に開くことは Caddy の仕様による (実機では確かめていない)。

元の候補: INFRA-4

### SR-43 バックエンド (コンテナの root) が実行する realesrgan-ncnn-vulkan をデータディレクトリの中 (tools/) に置いているため、RAG_DATA_DIR の親が他人に書けると (dev で実測 0777)、ホストの一般ユーザーが tools/ を差し替えてコンテナの root でコードを動かせる

- 攻撃者: サーバーのローカル利用者。前提: RAG_DATA_DIR を使い、その親ディレクトリがホストの他の利用者に書ける構成 (dev のホストの今の状態)。既定の 0755 で作られた場合は、作った運用者本人しか書けないので該当しない。
- 場所: `async-setup.sh:308`、`async-setup.sh:2611`、`async-setup.sh:2618`、`async-setup.sh:1191`、`apps/backend-rs/src/workers/image_upscale_worker.rs:195`

AI_IMAGE_UPSCALE_BINARY の既定はデータディレクトリの中の tools/realesrgan-ncnn-vulkan/realesrgan-ncnn-vulkan で、image_upscale_worker は rag-backend (root) の中から env の値をそのまま実行する。install_realesrgan_native は実行可能なバイナリとモデルが既にあれば取得も sha256 の照合も飛ばすので、置かれている物を確かめない。コンテナ内では tools/ は root の 0755 で rag-ai からは書けないが、RAG_DATA_DIR をホストにマウントしてその親が他人に書ける構成 (INFRA-3。セットアップは検査しない) では、ホストの非特権ユーザーが tools/ を差し替え、高解像度化の依頼でコンテナの root としてコードを動かせる。

検証: install_realesrgan_native の早期 return と sha256 照合の位置、build_runtime_config が AI_IMAGE_UPSCALE_BINARY をそのまま使うこと、rag-backend に User= が無いことを確かめた。0777 の実測は静的には確かめられない。

元の候補: INFRA-5

### SR-44 rag-backend (コンテナの root、サンドボックス無し) がアップロードされたファイルを ffmpeg / ffprobe / ImageMagick / heif-thumbnailer / rsvg-convert / exiftool / 7z に root のまま渡す (アップロードだけで自動で走る)

- 攻撃者: 細工ファイル。前提: 既定の構成。変換器のどれかの任意コード実行 (既知 CVE を含む) が要る。
- 場所: `async-setup.sh:3772`、`async-setup.sh:3781`、`apps/backend-rs/src/common/thumbnail.rs:152`、`apps/backend-rs/src/common/thumbnail.rs:220`、`apps/backend-rs/src/common/imagemagick.rs:25`、`apps/backend-rs/src/common/exif_orientation.rs:98`、`apps/backend-rs/src/api/files.rs:2034`、`apps/backend-rs/src/workers/ffmpeg_worker.rs`

rag-backend.service (root) には User= もサンドボックスの指定 (NoNewPrivileges・ProtectSystem・CapabilityBoundingSet・SystemCallFilter) も無く、バックエンドの中からアップロード由来のファイルを ffmpeg/ffprobe (派生生成)、ImageMagick (PA-154 でコーダは絞った)、heif-thumbnailer、rsvg-convert、exiftool に root のまま渡す。backend-rs に uid の切り替え・pre_exec・bwrap・seccomp・landlock は 1 か所も無い (grep 0 件)。派生生成はアップロードで自動に走るので、変換器 1 つの任意コード実行がそのままコンテナの root (全データ・backend.env の全秘密・docker) になる。PA-178 は AI サービスだけを rag-ai に移し、バックエンドの子の変換器は扱っていない。

候補との違い: 7z は外部コマンドとしてはテスト (files.rs:3876/3894) でしか動かさない。7z は sevenz-rust2、RAR は unrar クレート (C++ の libunrar) でバックエンドのプロセスの中で読み、こちらも root で同じ類。exiftool は in-memory の EXIF 読み取りで読めなかった回転可能な拡張子のときの予備経路 (files.rs:2034)。

severity の見直し: high→medium (全体の基準をそろえた): 前提は、パーサ (ffmpeg・ImageMagick・Python のライブラリなど) に任意コード実行の脆弱性があること。検証役は「AI ワーカーからの昇格」として high を付けたが、前回の監査では同じ前提の PA-178 (root で解析していた) を low としている。分けたはずの境界が効かない多層防御の穴として、同じ前提の 4 件 (元の候補 RAG-10・VFS-3・INFRA-4・INFRA-10) を medium にそろえた。

検証: rag-backend.service の全行、各変換器の Command 生成、backend-rs 全体の uid/gid 切り替えとサンドボックスの手段の有無、7z/exiftool の呼び出し元を確かめた。

元の候補: INFRA-10

### SR-45 チャットの task (サブエージェント) が、利用者が選んだローカルの行ではなく、既定で『別グループの行』= ホスト型 API の行へ委任し、子が読んだファイルの中身を外部プロバイダへ送る

- 攻撃者: プロンプトインジェクション・一般ユーザー。前提: エンドポイント表に LLM 行が 2 本以上あり、そのうち 1 本がホスト型 API (別グループ)。
- 場所: `apps/backend-rs/src/ai_chat/subagent.rs:53`、`apps/backend-rs/src/ai_chat/subagent.rs:57`、`apps/backend-rs/src/ai_chat/subagent.rs:144`、`apps/backend-rs/src/ai_chat/subagent.rs:166`、`apps/backend-rs/src/common/openai_compat.rs:63`

subagents_available は LLM 行が 2 本以上かだけを見て task を公開し、pick_subagent_row は model_id が無いと『親の id でも親のグループでもない行』を先に選ぶので、ローカルの Ollama 行 (gpu1) とホスト型 API の行 (別グループ) が並ぶ構成では、利用者がローカルの行を選んでいても子はホスト型 API で回り、read_file・grep・search_rag の結果 (利用者のファイルの中身) がその API へ送られる。委任先の選択は確認待ちにならず、モデルの判断やプロンプトインジェクションで model_id にクラウドの行を名指しさせることもできる (行の id と label はツールの説明に並ぶ)。ツールの説明に『別 GPU / 別 API』とあり、別の API への委任は意図された設計だが、利用者の行の選択を覆すことと外部送信の扱いはどこにも書かれていない。インデックスの caption は looks_remote で外部 API への送信を警告しているのに、委任の選択では使っていない。

検証: subagent.rs の公開条件・行の選び方・model_id の名指し、設計文書 chat-agent-upgrade-2026-09-20.md の段 6、looks_remote の使われ方を確かめた。送り先は管理者が登録したプロバイダで攻撃者が直接読めるわけではないので high にはしない。

元の候補: OUT-4

### SR-46 Google Drive のキャッシュの既定の置き場所が共有の /tmp の予測できる名前 (/tmp/rag-system-gdrive-<名前>) で、ローカルの利用者が先に作っておけば Drive の全ファイルを読め、中身の差し替えもできる

- 攻撃者: サーバーのローカル利用者。前提: Drive のバックエンドを google_cache_dir 無しで設定している。コンテナ内にシェルを持つ非特権の利用者がいる。
- 場所: `apps/backend-rs/src/storage/google_drive_backend.rs:210`、`apps/backend-rs/src/storage/google_drive_backend.rs:225`、`apps/backend-rs/src/storage/google_drive_backend.rs:566`、`apps/backend-rs/src/storage/google_drive_backend.rs:906`、`apps/backend-rs/src/storage/google_drive_backend.rs:920`、`apps/backend-rs/src/storage/google_drive_backend.rs:1036`、`apps/backend-rs/src/storage/google_drive_backend.rs:1386`、`async-setup.sh:3772`

google_cache_dir が空のとき Drive のキャッシュは /tmp/rag-system-gdrive-<名前> になり、fs::create_dir_all は既存のディレクトリの持ち主・mode・symlink を確かめない。rag-backend.service は root で動き PrivateTmp が無いので、/tmp はコンテナ全体で共有される。先に作っておかなくても、ディレクトリは umask 022 で 0755、download の File::create は 0644 になるので、開かれた Drive のファイルの写しはローカルの全アカウントが読める。先にディレクトリを作っておけば (Drive のバックエンドを足す前か、再起動で /tmp が空になってからバックエンドが作るまで)、写しと .version を差し替えて、ほかの利用者に偽の中身を返せる (cached_copy は版の文字列しか見ない)。さらに <drive_id> の名前で symlink を置くと、open の O_TRUNC 分岐 (File::create)・OpenOptions::open・truncate がそれを root として辿るので、root の権限で任意のファイルを切り詰め・書き換え・読み出しできる。gdrive の既定の ACL は `*` に全部 (VFS-4)、FUSE は allow_other (VFS-9) なので、ローカルの攻撃者は自分で /mnt/rag から開いて引き金を引ける。

severity の見直し: low→medium: 先に作っておかなくても、キャッシュはローカルの全アカウントが読める (0755 / 0644)。先に作っておけば、symlink を置いて root として任意のファイルを読み書きできる (ローカルの権限昇格)。gdrive のバックエンドを cache_dir 無しで使う構成と、コンテナ内の非特権ユーザーが要るので high にはしない。

検証: google_drive_backend.rs の with_endpoints (cache_dir の決め方と create_dir_all)、cached_copy・read_version・write_version・open・truncate・download_file を読んだ。async-setup.sh の rag-backend.service に User= と PrivateTmp= が無いこと (AI 系のユニットには PrivateTmp がある) も確かめた。

元の候補: OUT-6

## low

### SR-47 auth_middleware が設定 DB の空 (Ok(None)) を認証無効と読み、起動時の保存失敗を WARN で流すので、FS_AUTH_ENABLED=true でも全要求が管理者になりうる

- 攻撃者: 未認証。前提: 設定 DB が空の状態で起動し、最初の保存が失敗すること。一度でも保存できていれば古い行が残るので起きない。
- 場所: `apps/backend-rs/src/api/mod.rs:1282`、`apps/backend-rs/src/main.rs:388`、`apps/backend-rs/src/stores/config_store.rs:100`

auth_middleware は config_store.load() の Ok(None) (設定の表が空) を auth_enabled=false と読み、要求ごとに no_auth::set_auth_disabled(true) を出す。main.rs は起動時の config_store.save の失敗を warn で流して起動を続けるので、表が空のまま保存に失敗すると、env が FS_AUTH_ENABLED=true でも全要求が無認証の運用者 (管理者) として通り、FUSE/SMB の判定も同じになる。読み込みエラーは閉じる側に倒しているのに、空の表だけ開く側に倒れている。

検証: save は 1 つのトランザクションなので途中まで書かれて auth_enabled だけが欠けることは無いこと、ConfigStore::new が CREATE TABLE と DELETE を先に実行するので読み取り専用の DB や作成時のディスク満杯は起動前に panic で止まることを確かめた。成立するのは new の後から save までの間に書けなくなる (ディスク満杯・外部のロックが 5 秒を超える) ときに限られ、low のまま。

元の候補: AUTH-7

### SR-48 ログアウトしてもセッション Cookie はサーバー側で失効せず、フロントチャネルログアウトは管理者の付与も消さない

- 攻撃者: 一般ユーザー。前提: セッション Cookie の写しが攻撃者の手にあること (AUTH-4 の経路、端末の共有、ログなど)。
- 場所: `apps/backend-rs/src/api/auth.rs:175`、`apps/backend-rs/src/api/auth.rs:788`、`apps/backend-rs/src/api/auth.rs:811`、`apps/backend-rs/src/api/mod.rs:1451`

セッションは PrivateCookieJar に uid・役割・発行時刻・世代を入れるだけのステートレスな Cookie で、decode_session_value は形式・世代・期限しか見ない。logout_handler はブラウザの Cookie を消して oidc_admin_uids.revoke するだけなので、漏れた写しは一般 7 日・管理者 1 時間まで使え、管理者の写しは次の要求で auth_middleware が付与を復活させる。frontchannel_logout_handler は Cookie を消すだけで付与を取り消さない。

検証: auth.rs の発行・検証・ログアウト、mod.rs の middleware が有効な管理者 Cookie で set_oidc_admin_uid を呼び直すことを確かめた。フロントチャネルを対象外にしたのは PA-14 の判断 (project-audit-read-is-not-enough-2026-09-27.md: IdP の iframe には Lax の Cookie が付かない) だが、既定の同じ IP の別ポート構成では同一サイトなので Cookie は届く。Cookie の写しが要る前提で low のまま。

元の候補: AUTH-8

### SR-49 共同編集の WebSocket が Origin を検査せず、同一サイトの別オリジン (同じホストの別ポートなど) から Cookie 付きで乗っ取れる

- 攻撃者: サーバーのローカル利用者。前提: アプリと同一サイトのオリジンで攻撃者がスクリプトを動かせること (平文 HTTP で IP 公開の既定構成なら、同じ IP の別ポート。Authentik など同居サービスの XSS を含む)。
- 場所: `apps/backend-rs/src/api/editor_collab.rs:971`、`apps/backend-rs/src/api/editor_collab.rs:989`、`apps/backend-rs/src/api/mod.rs:402`

共同編集の WebSocket (websocket_events) は X-User-ID で check_writable を見るだけで、Origin を要求のホストと突き合わせずに upgrade する。WebSocket には CORS が掛からず、同一サイト (同じ IP の別ポート、兄弟サブドメイン、同居する Authentik など) からは SameSite=Lax の rag_session が付くので、そのオリジンで動くスクリプトが被害者の書けるテキストファイルの全文を読み、Yjs の更新で書き換えられる。

検証: build_router の CorsLayer は通常の要求の応答にしか効かず WebSocket の Origin を見ないこと、axum の WebSocketUpgrade も Origin を検査しないこと、editor_collab.rs に Origin の比較が無いことを確かめた。別サイトからは Cookie が付かず、平文 HTTP の既定構成で同じ IP の別ポートを使える者は AUTH-4 で Cookie そのものを取れるので、上乗せは HTTPS の兄弟オリジンの場合に限られ、low のまま。

元の候補: AUTH-9

### SR-50 DELETE /fs/files/:ino は名前の無い inode (parent_id = 0) を認可なしで消す

- 攻撃者: 一般ユーザー。前提: 他人の、開いたまま unlink されたファイル (orphan) がその時点で存在すること。窓は持ち主のハンドルが閉じるまで
- 場所: `apps/backend-rs/src/api/files.rs:3112`、`apps/backend-rs/src/api/files.rs:3129`、`apps/backend-rs/src/api/files.rs:3145`、`apps/backend-rs/src/api/files.rs:3168`、`apps/backend-rs/src/vfs/def.rs:411`、`apps/backend-rs/src/common/inode.rs:77`

delete_file は parent_id != 0 のときだけ authorize_unlink を通し、parent_id == 0 で ROOT_INODE でない inode は可視・所有者・管理者のどれも見ずに delete_and_announce へ進み、remove_inode_data で行とブロブを消す。parent_id はディレクトリのエントリから導く値で、FUSE/SMB で開いたまま最後の名前を消された inode (PA-69 の orphan、remove_unnamed_inode が最後の release まで残す) は 0 になるので、認証済みの誰でも連番の inode 番号を総当たりして他人の使用中のファイルの中身を消せ、200 の応答で orphan の番号も分かる。

検証: get_inode の parent_id が dir_entries からの導出で、リンクの無い inode では 0 になること (common/inode.rs のコメント)、remove_unnamed_inode が開いたハンドルのある間は行を残すこと、ルートの delete_file の前に認可の層が無いことを確かめた。他人の開いたまま消されたファイルが要る短い窓で、影響はそのファイルの破壊に限られるので low のまま。

元の候補: FILEAPI-2

### SR-51 管理画面用の system/stats・services・office-status・disk-usage に管理者の検査が無い

- 攻撃者: 一般ユーザー。前提: 認証済みであること
- 場所: `apps/backend-rs/src/api/system.rs:192`、`apps/backend-rs/src/api/system.rs:232`、`apps/backend-rs/src/api/service_health.rs:317`、`apps/backend-rs/src/api/service_health.rs:186`、`apps/backend-rs/src/ai_chat/runtime.rs:1441`、`apps/backend-rs/src/ai_chat/provider.rs:230`、`apps/backend-rs/src/api/mod.rs:771`

system/stats (ストレージプールのパス・マウントポイント・DB の書き込み統計・OS・稼働時間)、system/office-status (FS_COLLABORA_INTERNAL_URL)、system/services (全サービスの URL と reqwest のエラー文) はどれも State だけを取り、ルートにも管理者の層が無いので、認証済みの一般ユーザー全員が読める。ai/status もチャットのモデル選択のため一般ユーザーに要るが、LLM 行の url・group や OCR ワーカーの base_url まで返す。内部の IP・ポート・構成 (URL の userinfo に資格情報を書いた構成ではその資格情報) が漏れる。OUT-5 をまとめた。

候補との違い: disk-usage は calculate_usage_recursive が check_visible で利用者ごとに絞り、キャッシュも uid ごとなので漏れではない。ai/status は AIChat.tsx が一般ユーザーにも使うので、管理者限定にするのでなく url などの内部の値を落とすのが正しい。

検証: build_router の該当ルートに管理者の層が無いこと、各ハンドラが uid を見ないこと、ServiceHealth が url と err.to_string() を入れること、chat_models_json が row.url を入れ api_key は返さないことを確かめた。メタデータの漏れなので low のまま。

元の候補: FILEAPI-4, OUT-5

### SR-52 共同編集の WebSocket は接続時にしか権限を確かめず、取り消し後も読み書きが続く

- 攻撃者: 一般ユーザー。前提: 利用者がいったん正当に書き込み権を持っていたこと
- 場所: `apps/backend-rs/src/api/editor_collab.rs:989`、`apps/backend-rs/src/api/editor_collab.rs:870`、`apps/backend-rs/src/api/editor_collab.rs:510`、`apps/backend-rs/src/api/editor_collab.rs:1056`

共同編集の WebSocket は upgrade の前に一度だけ check_writable を見て、handle_editor_socket・apply_doc_updates は uid を持たず、AclUpdated などの FsEvent を受けて接続を見直す処理も無い (editor_collab.rs は FsEvent を購読していない)。ACL を外された利用者も、接続を切るまで変更を受け取り、DocUpdate を送り続けられ、その編集はほかの書き手の保存 (save_document は保存した人の権限だけを見る) でディスクに書かれる。

検証: editor_collab.rs の check_writable の呼び出しが upgrade の前 (989) と save_document (1056) だけであること、FsEvent の購読が無く送信 (1122) しかしないことを確かめた。いったん正当に権限を持っていた利用者に限られるので low のまま。

元の候補: FILEAPI-5

### SR-53 子孫からだけ見えるフォルダのメタデータに、ACL の中身と xattr がそのまま出る

- 攻撃者: 一般ユーザー。前提: 子孫からの可視 (ghost traversal) が成り立っていること
- 場所: `apps/backend-rs/src/api/files.rs:171`、`apps/backend-rs/src/api/files.rs:56`、`apps/backend-rs/src/api/files.rs:1003`、`apps/backend-rs/src/api/util.rs:206`、`apps/backend-rs/src/common/inode.rs:84`、`apps/backend-rs/src/common/inode.rs:100`

check_visible はディレクトリを is_visible_via_descendants (子孫に見えるものがある) でも可視にし、get_metadata・一覧は metadata_response で Inode を丸ごと flatten して返す。Inode の acl と xattrs にシリアライズ時の除外が無く、子孫から見えるだけで Read を持たない他人のフォルダでも、ACL のエントリ (ほかに誰が権限を持つか) と xattr (WebDAV のプロパティ・SMB クライアントの属性) が読める。inode_for_response の再帰サイズも uid で絞らないので、見えない中身を含むフォルダの合計サイズも出る。

検証: get_metadata が check_visible だけで metadata_response を返すこと、InodeMetadataResponse が #[serde(flatten)] で Inode を出すこと、Inode の acl・xattrs に skip が無いことを確かめた。メタデータの軽い漏れなので low のまま。

元の候補: FILEAPI-6

### SR-54 見えない inode に 404 と 403 を返す経路が混在し、存在が分かる

- 攻撃者: 一般ユーザー。前提: 認証済みであること。inode 番号は連番
- 場所: `apps/backend-rs/src/api/files.rs:535`、`apps/backend-rs/src/api/files.rs:1711`、`apps/backend-rs/src/api/files.rs:2074`、`apps/backend-rs/src/api/files.rs:2280`、`apps/backend-rs/src/api/files.rs:3740`

link-status (inode 番号) と thumbnail・archive の取り出しは、見えない inode に 403 を、無い inode に 404 を返す。PUT files/:uuid と rotate は check_visible の前に check_writable を見て、見えないものにも 403 を返す。get_metadata などの 404 に揃えた方針と違い、見えないファイルの存在を確かめられる。

検証: 各行の分岐を開いて確かめた。uuid の経路はオブジェクトストアでは v4 の乱数 (object_storage_backend.rs) なので推測できず、実際に効くのは連番の inode 番号を取る link-status と、uuid が数字になる物理ストレージの経路。存在の漏れだけなので low のまま。

元の候補: FILEAPI-7

### SR-55 変換結果のダウンロードが Content-Disposition をファイル名からそのまま組み、作れないと panic する

- 攻撃者: 一般ユーザー。前提: 変換元の名前に制御文字か引用符が入ること
- 場所: `apps/backend-rs/src/api/convert.rs:133`、`apps/backend-rs/src/api/convert.rs:292`、`apps/backend-rs/src/api/convert.rs:293`、`apps/backend-rs/src/common/names.rs:35`

download_job_result は output_filename (変換元の inode 名の stem + 拡張子) をそのまま attachment; filename="…" に入れ、HeaderValue::from_str(..).unwrap() で組む。Web の名前検査 (validate_component_name) は制御文字を拒むが FUSE/SMB で作った名前には掛からないので、制御文字を含む名前のファイルを変換するとそのハンドラが panic して応答が切れ、二重引用符は Web から作った名前でも filename を途中で切る。

検証: output_filename の出所 (convert.rs:133 の source_stem)、validate_component_name の呼び出し元に vfs (FUSE) が無いこと、Cargo.toml が panic=abort でなく CatchPanic も無いので panic はその接続のタスクだけで済むことを確かめた。改行は from_str を通らないので別ヘッダの注入はできない。影響は変換した本人の 1 要求で low のまま。

元の候補: FILEAPI-8

### SR-56 共同編集の awareness はクライアントの名乗りをそのまま中継し、サーバーが本人を刻まない

- 攻撃者: 一般ユーザー。前提: 同じファイルの書き込み権
- 場所: `apps/backend-rs/src/api/editor_collab.rs:576`、`apps/backend-rs/src/api/editor_collab.rs:989`、`apps/frontend-web/src/components/FileExplorer/Viewers/Code/CollaborativeMonacoEditor.tsx:328`

record_awareness_update は awareness の更新を base64 で復号して空でないかだけ確かめ、そのまま保存して全員に中継する。フロントは相手の user.name をそのまま名前札に使うので、同じファイルの書き込み権を持つ参加者は別人の名前を名乗れる (なりすまし表示)。候補の impact にある「CSS への差し込みはフロントで既に防いでいる」は正しくなく、名前のエスケープには FRONT-6 の穴がある。

検証: record_awareness_update の中身と、join の権限検査 (check_writable)、フロントの名前の取り出しを確かめた。

元の候補: FILEAPI-9

### SR-57 写真アルバムの共有は書き込み権を求めず、読めるだけの写真を公開リンクにできる (ファイルの共有・公開ページとの不一致)

- 攻撃者: 一般ユーザー。前提: 写真機能と共有が有効 (どちらも既定 true)
- 場所: `apps/backend-rs/src/api/shares.rs:98`、`apps/backend-rs/src/api/shares.rs:238`、`apps/backend-rs/src/api/photos/albums.rs:223`、`apps/backend-rs/src/api/shares.rs:994`、`apps/backend-rs/src/api/pages.rs:135`

ファイル・フォルダの共有 (create_share の can_write) と公開ページ (check_writable) は対象への書き込み権を要求するが、create_photo_album_share はアルバムの所有 (get_album(album_id, uid)) だけを見て、add_album_items も asset_visible_in_photo_index (ファイルでは所有者か ACL で見える=読める) だけで追加を許す。配信時は album_share_entries が check_visible(asset_inode, created_by) で絞るので、読めるだけの他人の写真を未認証の公開リンクに載せられる。読める人は複製して再配布もできるので境界を越える読み取りではなく、方針の不一致 (多層防御)。

検証: create_share・pages.rs の書き込み権の確認、create_photo_album_share と add_album_items、配信側の album_share_entries / build_album_share_inode の check_visible を読み、ファイルの check_visible は is_visible_by_owner_or_acl (読み取りに相当) であること、アルバムの共有について書き込み権を不要とした判断の記録が docs/AI に無いことを確かめた。

元の候補: SHARE-5

### SR-58 共有の uuid 解決が、フォルダ共有でも毎回共有ルートの全件 readdir をする (未認証の要求 1 本あたりの負荷が大きい)

- 攻撃者: 共有リンクの受け手。前提: 共有リンクを知っていること (未認証で可)
- 場所: `apps/backend-rs/src/api/shares.rs:1179`、`apps/backend-rs/src/api/shares.rs:1012`、`apps/backend-rs/src/api/shares.rs:2468`

ensure_under_share_root はアルバム用の『一覧に含まれるか』の分岐を album_share_id(root) を見ずに先に実行し、フォルダ共有でも share_children → metadata.readdir(root) で共有ルートの子を全件読んでから、本来の親の連鎖の確認に進む。?uuid= 付きの公開要求 1 本ごとに子の数に比例する読み取りが走り、顔サムネイルの解決 (resolve_public_photo_face_thumbnail_id) も要求ごとにクラスタ 500 件・顔 1000 件をなめうる。共有リンクを持つ者による負荷の増幅で、停止には至らない。

検証: share_children がアルバムでなければ readdir を返すこと、ensure_under_share_root の分岐に album 判定が無いこと、公開共有の経路にパスワード試行以外のレート制限が無いことを確かめた。

元の候補: SHARE-6

### SR-59 FUSE の link が新しい親の Write しか見ず、読めるだけの他人のファイルにハードリンクを張れる (カーネルの protected_hardlinks も default_permissions が無いので効かない)。WebDAV の DELETE/MOVE はハードリンクの最初の名前を操作する

- 攻撃者: 一般ユーザー。前提: B が FUSE か SMB で接続でき、対象のファイルを読めて、自分が書けるフォルダがあること。
- 場所: `apps/backend-rs/src/vfs/link.rs:148`、`apps/backend-rs/src/vfs/def.rs:593`、`apps/backend-rs/src/main.rs:878`、`apps/backend-rs/src/api/files.rs:3168`、`apps/backend-rs/src/api/webdav.rs:1718`、`apps/backend-rs/src/util.rs:54`

FUSE の link (vfs/link.rs:148) は新しい親の Write しか見ず、元の inode の可視性・所有者・Write を確かめない。マウントは DefaultPermissions 無しで perm を 0o777 で返すので、カーネルの protected_hardlinks が求める MAY_READ|MAY_WRITE も FUSE の permission で通る。B は読めるだけの A のファイルに自分のフォルダから名前を付けられる。A が自分の名前を消しても (delete_name は nlink>1 なら名前だけ外す) inode は B の下に残り、A からは辿れなくなる。開いたままの fd があれば、/proc/self/fd 経由の linkat で、見えなくなった後にも名前を付け直せる。WebDAV の DELETE / MOVE は inode.parent_id / name (最初の名前) を操作するが、権限もその親で確かめるので境界は越えない (正しさの不具合)。

検証: link.rs の link 全体、main.rs のマウントオプション、def.rs の file_attr を読んだ。util.rs の ttl_for では、非公開の inode は TTL 0 なので通常の lookup で可視性が確かめられることを見た。files.rs の delete_name (nlink の扱い) と、SQLite の parent_id が最初のリンクになること (first link wins のテスト) も確かめた。

元の候補: VFS-7

### SR-60 FUSE の getxattr / listxattr が可視性を確かめず、ACL を外された後も開いたままの fd や cwd から現在の ACL (共有相手の uid) と xattr を読める

- 攻撃者: 一般ユーザー。前提: 失う前に inode を開いておくこと (TTL 0 なので新しい lookup では届かない)。
- 場所: `apps/backend-rs/src/vfs/xattr.rs:9`、`apps/backend-rs/src/vfs/xattr.rs:182`、`apps/backend-rs/src/vfs/attr.rs:84`、`apps/backend-rs/src/api/files.rs:1003`

FUSE の getxattr と listxattr は、get_inode の後に is_visible を呼ばずに system.acl (共有相手の uid 一覧) と全 xattr の名前・値を返す。getattr・access・Web の get_metadata は可視性を確かめるので、ACL を外された後も開いたままの fd や cwd からだけ、見えないはずの inode のメタデータが読める (非公開の inode は TTL 0 なので、新しい lookup では届かない)。中身は open が check_acl で断るので読めない。

検証: xattr.rs の getxattr / listxattr / setxattr / removexattr、attr.rs の getattr / access、ttl_for を読んだ。Web の metadata 応答は、見えている inode なら全体 (acl と xattrs を含む) を返すので、見えている inode の ACL が読めること自体は Web と同じ。差は可視性を失った後だけ。

元の候補: VFS-8

### SR-61 FUSE マウントは allow_other でルートを 0777 に見せるため、ACL の `*` (アプリの全利用者のつもり) がホストのローカルアカウント全部 (サービス用ユーザーを含む) に効く

- 攻撃者: サーバーのローカル利用者。前提: ホストに、アプリの利用者以外のローカルアカウントで動くプロセスがあること。
- 場所: `apps/backend-rs/src/main.rs:878`、`apps/backend-rs/src/vfs/def.rs:593`、`apps/backend-rs/src/common/inode.rs:181`、`apps/backend-rs/src/common/inode.rs:221`、`apps/backend-rs/src/stores/metadata_store_sqlite.rs:287`、`async-setup.sh:3808`

FUSE は AllowOther で DefaultPermissions 無し、perm は常に 0o777 なので、カーネルは何も絞らない。権限は lookup / open などで、uid ごとに ACL を引いて決まるだけになる。Inode::check_acl と is_visible_by_owner_or_acl は `*` を uid を問わず許すので、アプリの利用者のつもりの `*` が、コンテナ内のアプリ外のローカルアカウントにも効く (rag-ai で動く AI 系ユニット、ollama などのサービス用ユーザー)。AI 系ユニットの hardening (ProtectSystem=full・PrivateTmp) は /mnt/rag を隠さない。全員に公開したファイルを読め、`*` に Write のあるフォルダに書けるので、細工ファイルを解析するプロセスが乗っ取られたときの足場になる。

検証: main.rs のマウントオプション、def.rs の file_attr、inode.rs の check_acl / is_visible_by_owner_or_acl、SQLite のルートの ACL (`*` に Read+Execute) を読んだ。async-setup.sh の AI 系ユニットに InaccessiblePaths が無いことも確かめた。SMB は smbd が tdbsam の利用者だけを通すので対象外。remaining.md と PA-132 の文書にも、ローカルアカウントを意図して許すという記述は無い。

元の候補: VFS-9

### SR-62 写真の SSE が AssetDeleted を可視性を見ずに全員へ流し、dir_prefix の一致で他人のフォルダに写真があったか (いつ消えたか) を判定できる

- 攻撃者: 一般ユーザー。前提: 他の利用者が写真を消す時に攻撃者が SSE を開いている
- 場所: `apps/backend-rs/src/api/photos/events.rs:189`、`apps/backend-rs/src/api/photos/events.rs:194`、`apps/backend-rs/src/api/photos/events.rs:215`、`apps/backend-rs/src/api/photos/events.rs:276`、`apps/backend-rs/src/workers/photo_event_worker.rs:669`、`apps/backend-rs/src/api/photos/assets.rs:403`

photo_event_relevant の AssetDeleted 分岐は photo_basic_event_matches (media_type とクライアントが渡す dir_prefix の一致だけ) で通し、AssetChanged と違って asset_visible_in_photo_index を見ない。redact_photo_event_for_client はパスと uuid を消すが、届いたこと自体で『指定したフォルダの下に写真があり今消えた』ことと asset_id/ino/media_type が一般ユーザーに分かり、dir_prefix を変えれば他人のフォルダ名の推測を確かめられる (dir_prefix 無しなら全員の削除が届く)。PeopleChanged (person_ids/cluster_ids) と SimilarityChanged も可視性を見ずに全員へ流れる。

検証: PhotoEventsQuery の scope_root が serde(skip) でクライアントから設定できないこと、AssetDeleted を出す箇所 (photo_event_worker と再スキャン) が可視性の情報を載せないこと、SSE のハンドラに uid 以外の絞り込みが無いことを確かめた。

元の候補: PHOTO-3

### SR-63 人物と顔クラスタの一覧が、見える人物でも全利用者分の写真数・顔の数・隠れたクラスタの id と key・代表写真の id をそのまま返し、自分の写真を上げれば他人が付けた名前と枚数を引ける

- 攻撃者: 一般ユーザー。前提: 顔検出が有効。人物が複数の利用者の写真にまたがる (共有の人物は PA-22 で意図どおりとされている)
- 場所: `apps/backend-rs/src/api/photos/people.rs:16`、`apps/backend-rs/src/api/photos/visibility.rs:113`、`apps/backend-rs/src/api/photos/faces.rs:20`、`apps/backend-rs/src/stores/photo_store/people.rs:1021`、`apps/backend-rs/src/stores/photo_store/mod.rs:279`

visible_people と list_face_clusters は人物・クラスタを残すか落とすかだけを決め、残した PhotoPerson / PhotoFaceCluster の asset_count・face_count・cluster_ids・cluster_keys・representative_face_id/asset_id・person_name は load_person などが全利用者の写真から数えた値のまま返す。自動クラスタ (PHOTO-4 と同じ入口) で他人の人物が見えるようになれば、他人が付けた名前・別名と、他人の非公開の写真にその人が何枚写るか、隠れたクラスタの id が分かる。写真そのものは取れない。

検証: load_person の COUNT が可視性を見ないこと、visible_people / list_face_clusters が値を直さないこと、patch/merge の応答も同じ構造体であることを確かめた。PA-22 は共有の人物を見せること自体を意図どおりとしたが、件数・隠れたクラスタの扱いの記録は無い。

元の候補: PHOTO-5

### SR-64 ライブのターンの中継表と 1 会話 1 ターンの錠が、会話の持ち主を確かめる前に session_id だけで登録される

- 攻撃者: 一般ユーザー。前提: 他人の会話の id (UUIDv4) を知っていること。通常の API では他人の id は見えないので、ログや画面の共有などからの漏れが前提。
- 場所: `apps/backend-rs/src/ai_chat/runtime.rs:1360`、`apps/backend-rs/src/ai_chat/runtime.rs:1402`、`apps/backend-rs/src/ai_chat/persistence.rs:50`、`apps/backend-rs/src/ai_chat/persistence.rs:280`、`apps/backend-rs/src/ai_chat/live_turns.rs:44`、`apps/backend-rs/src/ai_chat/live_turns.rs:121`

chat は SessionTurnGuard::acquire (active_turns を session_id だけで引く) と with_sse_stream の relay_turn (live_turns に session_id で上書き登録) を、begin_turn の get_session(session_id, uid) による持ち主の確認より前に行う。begin_turn が None でもループは記録なしで走り続けるので、他人の会話 id を知る一般ユーザーは、その会話を 409 で塞ぎ続けられ、持ち主が follow_turn (持ち主の確認は通る) で読みに来ると自分のターンのイベントを持ち主の画面に流せる。持ち主のターンが走っている間は acquire が先に 409 を返すので、走行中のターンの横取りはできない。確認カードは攻撃者の uid で登録されるので、持ち主が押しても実行されない。

検証: acquire・relay_turn・follow_turn・begin_turn の順序と、begin_turn が None のときに run_chat_request が止まらないこと、走行中は acquire が先に弾くことを確かめた。会話 id は UUIDv4 で通常の API からは他人のものが見えないので low のまま。

元の候補: CHAT-5

### SR-65 確認待ちの操作の上限 1000 件が全ユーザー共通で、1 人が大量に作ると他人の確認待ちが古い順に消える

- 攻撃者: 一般ユーザー。前提: 認証済みユーザーで、チャットのモデルが使えること。
- 場所: `apps/backend-rs/src/stores/ai_chat_store.rs:968`、`apps/backend-rs/src/stores/ai_chat_store.rs:984`、`apps/backend-rs/src/ai_chat/safety.rs:15`

put_pending_operation は確認待ちの件数を owner_uid を問わず全体で数え、MAX_PENDING_OPERATIONS (1000) を超えた分を created_at の古い順に、持ち主に関係なく消す。1 人のユーザーが確認待ちになるツールを呼ばせるターンを繰り返す (session_id 無しの要求は錠を取らないので並行もできる) と、他人の未処理のカードが消え、押すと『存在しないか期限切れ』になる。

検証: 件数と削除の SQL に owner_uid の条件が無いこと、上限の定数と TTL (既定 6 時間) を確かめた。1 件ごとにモデルの呼び出しが要り、消えてもやり直せるので low のまま。

元の候補: CHAT-6

### SR-66 MCP の確認カードの『常に許可』が kind=mcp_call 単位なので、1 つの MCP ツールを許すと全サーバーの全 MCP ツールが確認なしで走る

- 攻撃者: プロンプトインジェクション。前提: MCP サーバーを requireApproval=true で複数のツールとともに設定していること。利用者が一度『常に許可』を押していること。
- 場所: `apps/backend-rs/src/ai_chat/mcp.rs:925`、`apps/backend-rs/src/ai_chat/mcp.rs:934`、`apps/backend-rs/src/ai_chat/approval.rs:43`、`apps/frontend-web/src/components/AIChat/ToolTraceView.tsx:516`、`apps/frontend-web/src/components/AIChat/AIChat.tsx:236`

McpHost::call_tool は requireApproval のどの MCP ツール (リソース・プロンプトの読み出しも含む) にも同じ kind "mcp_call" の確認待ちを作り、ApprovalPolicy::auto_reason は kind の文字列一致だけで判定する。カードの『常に許可』は operation.kind をそのページの auto_approve_kinds に足すので、読むだけの MCP ツールで一度押すと、以後プロンプトインジェクションで呼ばせた別サーバーの書き込み・送信系の MCP ツールも確認なしで走る。組み込みのツールは kind がツールごと (write_file / delete_file …) なので、粒度の粗さは MCP だけ。

検証: call_tool の pending の kind、resource / prompt のツールも同じ call_tool を通ること、フロントの allowKindAlways が kind をそのまま入れること、ヒント文 (『この種類の操作を』) を確かめた。許可はページを開いている間だけで、requireApproval の MCP を複数設定した構成が要るので low のまま。

元の候補: CHAT-8

### SR-67 ai_client が既定のリダイレクト追従のまま X-Internal-Token を付けるので、乗っ取られた AI ノードがチャットの要求をメインノードのループバックのサービスへ曲げられる

- 攻撃者: AI ノード・AI ワーカー。前提: チャットのモデル行が別ホストの AI ノードにあり、そのノードが乗っ取られていること。メインノードのループバックに認証の無いサービスがあること。
- 場所: `apps/backend-rs/src/common/http.rs:56`、`apps/backend-rs/src/api/mod.rs:240`、`apps/backend-rs/src/ai_chat/ollama.rs:304`、`apps/backend-rs/src/workers/photo_index_worker.rs:176`、`apps/backend-rs/src/workers/rag_index_worker/mod.rs:833`

ai_client_builder は X-Internal-Token (AI 用トークン) を既定ヘッダに載せるだけで redirect の方針を指定せず、reqwest 0.12.28 の既定 (Policy::limited(10)、別ホスト・別ポートも辿る) のまま使われる。別ホストへ移るときに外すのは Authorization / Cookie などだけなので、X-Internal-Token は残り、307/308 では複製できる本文 (チャットや埋め込みの JSON) もそのまま再送される。乗っ取られた AI ノードは、メインのバックエンド・索引ワーカーからの要求に 3xx を返して、メインノードのループバックだけで待つサービス (AI 用トークンで通る whisper_service / ai-worker、認証の無いローカルの Ollama や埋め込みサーバー) へ要求を曲げられ、チャットでは非 2xx の本文が『ollama chat failed: HTTP …: <本文>』として会話に入る。OUT-10 の足した事実: チャットの ai_client だけでなく photo_index_worker と rag_index_worker のクライアントも同じ builder を使う。メソッドと本文は元の要求に縛られ (303/302 なら本文なしの GET)、multipart の写真はストリームなので 307 では再送されない。

検証: common/http.rs と 3 か所の build、リポジトリ内で redirect を設定しているのが api/auth.rs の OIDC クライアントだけであること、reqwest 0.12.28 の redirect.rs (既定の方針・remove_sensitive_headers・clone_body) を読んだ。届く先は方法と本文が固定のブラインドに近い要求で、T6 の前提が要るので low のまま。

元の候補: CHAT-9, OUT-10

### SR-68 POST /ai/chat/activity を一般ユーザーが回し続けると、全ユーザーのバッチ処理 (インデックス・キャプション・文字起こし) が止まり続ける

- 攻撃者: 一般ユーザー。前提: 認証済みユーザーであること。AI_CHAT_GPU_PRIORITY が既定 (on) であること。
- 場所: `apps/backend-rs/src/ai_chat/runtime.rs:1162`、`apps/backend-rs/src/stores/task_queue_store.rs:767`、`apps/backend-rs/src/stores/task_queue_store.rs:817`

chat_activity は uid も回数も見ずに、本文の model_id から選んだグループの priority:<group> に固定の holder "ai-chat-typing" で 15 秒のリースを張り直す。バッチのワーカーは優先の主張がある間は次の項目の境目で止まるので、一般ユーザーが 10 秒ごとに送り続けると、そのグループの全ユーザーの取り込み後の処理 (RAG インデックス・キャプション/OCR・文字起こし) が止まり続ける。チャットを対話優先にするのは設計どおり (チャットを送り続けても同じ効果) で、欠けているのは主張の長さの上限 (飢餓の防止) と利用者ごとの制限。

検証: chat_activity のハンドラ、set_group_priority の SQL、ワーカー側に飢餓防止の仕組みが無いこと (grep) を確かめた。認証済みユーザーによる処理の遅延で、データは失われないので low のまま。

元の候補: CHAT-10

### SR-69 stdio の MCP サーバーがバックエンドの環境変数 (FS_INTERNAL_API_TOKEN などの秘密) を全部引き継いで起動される

- 攻撃者: プロンプトインジェクション。前提: 管理者が stdio の MCP サーバーを設定していること (既定は {} で無し)。
- 場所: `apps/backend-rs/src/ai_chat/mcp.rs:323`、`~/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/rust-mcp-transport-0.9.1/src/stdio.rs:178`、`async-setup.sh:3762`

create_mcp_client は stdio の MCP サーバーを StdioTransport::create_with_server_launch で起動し、spec.env は追加分として渡すだけで、rust-mcp-transport 0.9.1 は Command::new(..).envs(..) で env_clear しない。バックエンドは systemd の EnvironmentFile=/etc/rag-system/backend.env で FS_INTERNAL_API_TOKEN (任意の X-User-ID を選べる全権トークン)・FS_AI_INTERNAL_API_TOKEN・Cookie 鍵・OIDC の秘密などを環境に持つので、MCP の子プロセスはそれを全部引き継ぐ。第三者のパッケージの MCP サーバーの侵害や、環境を返すツール・シェル相当のツールをモデル経由で呼ばれたときに、全権トークンが漏れる。run_code のサンドボックスは HOME と MPLCONFIGDIR しか渡さないのと対照的。

検証: create_mcp_client の引数、rust-mcp-transport の stdio.rs の spawn (リポジトリ外の crate も grep で env_clear が無いこと)、async-setup.sh の EnvironmentFile を確かめた。MCP は既定で無効 ({}) で、管理者が選んだサーバーの侵害が前提なので low のまま。

元の候補: CHAT-12

### SR-70 run_code の作業ディレクトリが共有の /tmp に 0755 の親と 0777 の作業ディレクトリで作られ、ローカルの利用者が入力 (他人のファイルの写し) を読み、実行前のコードや成果物を差し替えられる

- 攻撃者: サーバーのローカル利用者。前提: サーバー (LXD コンテナ) にアプリ利用者以外のローカルユーザーがログインできる構成。FS_CODE_SANDBOX_ENABLED=true
- 場所: `apps/backend-rs/src/common/code_sandbox.rs:246`、`apps/backend-rs/src/common/code_sandbox.rs:250`、`apps/backend-rs/src/common/code_sandbox.rs:254`、`apps/backend-rs/src/common/code_sandbox.rs:271`、`apps/backend-rs/src/common/code_sandbox.rs:464`、`async-setup.sh:3772`、`async-setup.sh:225`

run_python は作業ディレクトリを std::env::temp_dir() (rag-backend は PrivateTmp も TMPDIR も無いのでコンテナの /tmp) に rag-code-<uuid> として create_dir_all の既定の 0755 で作り、workspace を sticky 無しの 0777 にして、コードと input_files (呼び出した利用者にしか見えないファイルの写し) を 0644 で書く。コメントは private per-run directory と言うが、親は他人に読める。同じ /tmp を見るコンテナ内の非特権のプロセスは、実行中に入力を読み、docker run の前に __main__.py や成果物を差し替えられる (成果物の読み取りは O_NOFOLLOW なので symlink で root に読ませることはできない)。

severity の見直し: medium→low: run_code は既定で無効、コンテナにログインの入口は無く、rag-ai の 6 ユニットは PrivateTmp=yes で /tmp を共有しないので、届くのは ollama など PrivateTmp の無い他のサービス利用者を乗っ取った場合に限られるため

検証: code_sandbox.rs の作成の順と権限、成果物の読み取り (read_regular_file_capped の O_NOFOLLOW)、rag-ai ユニットの PrivateTmp=yes、rag-backend に PrivateTmp が無いこと、FS_CODE_SANDBOX_ENABLED の既定 false を確かめた。

元の候補: SANDBOX-1

### SR-71 写真のプレビュー変換・顔の切り抜き・フレームレートの probe・exiftool が時間の上限なしで動き、共有の media-job スロットを握り続けられる (PA-159/PA-249 の型の取りこぼし)

- 攻撃者: 一般ユーザー・細工ファイル。前提: 写真の派生物の生成が有効。ファイルを置けること
- 場所: `apps/backend-rs/src/api/photos/preview.rs:1206`、`apps/backend-rs/src/api/photos/preview.rs:1245`、`apps/backend-rs/src/api/photos/preview.rs:1399`、`apps/backend-rs/src/api/photos/preview.rs:548`、`apps/backend-rs/src/api/photos/preview.rs:1459`、`apps/backend-rs/src/api/photos/preview.rs:1504`、`apps/backend-rs/src/common/exif_orientation.rs:98`、`apps/backend-rs/src/workers/rag_index_worker/video.rs:8`、`apps/backend-rs/src/workers/rag_index_worker/video.rs:113`、`apps/backend-rs/src/workers/media_jobs.rs:33`

写真の動画プレビュー変換 (preview.rs の run_command で libvpx-vp9/av1_nvenc の全編エンコード)、probe_video_frame_rate の ffprobe、顔の切り抜きの ffmpeg、exif_orientation の exiftool、索引ワーカーの video.rs の ffprobe/ffmpeg は、common/process.rs の時間の上限付きの実行を使わず `.output()` で終わるまで待つ。多くは全クラス共有の media-job スロット (最大 8、クラスごとの予約なし) を取った後で動くので、極端に長い (フレーム数の多い) 動画を数本置くと、その間はサムネイル・変換・索引のフレーム抽出が全員分待たされる。

検証: media_jobs.rs のゲートが 1 つでクラスは優先度だけ (予約なし) であること、PA-159/PA-249 で他の呼び出しは run_blocking/run_media_command に移ったがここは残っていることを確かめた。入力は通常のファイルで ffmpeg/ffprobe は有限の時間で終わり、プロセスも落ちず、長い動画を正当に置いても同じ待ちが起きるので、堅牢化として low のまま。

元の候補: MEDIA-7

### SR-72 公開共有の /ai/summary と /ai/transcript が、作成者の絶対パス・ACL の uid 一覧・所有者 uid を未認証の受け手に返す (PA-177 の取りこぼし)

- 攻撃者: 共有リンクの受け手。前提: AI 処理が有効で、共有されたファイルが索引済み (字幕は文字起こし済み)。公開リンクを持っていること。
- 場所: `apps/backend-rs/src/api/shares.rs:3840`、`apps/backend-rs/src/api/shares.rs:3857`、`apps/backend-rs/src/api/ai.rs:697`、`apps/backend-rs/src/api/ai.rs:861`、`apps/backend-rs/src/api/ai.rs:1103`、`apps/backend-rs/src/workers/rag_index_worker/ingestion.rs:388`、`apps/backend-rs/src/workers/rag_index_worker/mod.rs:622`

公開共有の /ai/summary と /ai/transcript は範囲を確かめた後、内部用の summary_response / transcript_response をそのまま返す。resolve_current_projection が get_full_path で作った絶対パスがトップと units[].path に入り、summary の units[].payload には Qdrant の payload がそのまま入るので、索引時 (ingestion.rs) と repath が書く owner_uid・acl_principals (Read を持つ uid の一覧) も届く。PA-177 で /metadata から外した『共有ルートより上の作成者のフォルダ名・ACL』が、未認証のリンクの受け手にこの 2 本から漏れる。

severity の見直し: medium→low: 同じ情報 (共有ルートより上の作成者の絶対パス・ACL) を /metadata から出していた PA-177 は low と判定されている。受け手は共有されたファイルの中身をそもそも読め、追加で漏れるのは作成者自身の上位のフォルダ名と数値の uid なので、基準の『軽微な情報漏れ』に当たる。

検証: get_public_share_metadata が PublicInodeMetadata に絞っていること、直後の 2 本が内部の応答をそのまま返すこと、build_summary_unit の payload.clone()、索引時の payload に owner_uid・acl_principals が入ること、フロントが公開の /ai/transcript を使っていること、Caddy に応答を加工する処理が無いことを確かめた。

元の候補: RAG-2

### SR-73 要約の SSE (files/:uuid/summary/events) は接続時に 1 回だけ可視性を見るので、権限を外された後も新しい本文の要約が届き続ける

- 攻撃者: 一般ユーザー。前提: 権限を外される前から SSE を張り続けていること。Caddy・バックエンドに SSE の寿命の上限が無い (見つからなかった)。
- 場所: `apps/backend-rs/src/api/system.rs:85`、`apps/backend-rs/src/api/system.rs:96`、`apps/backend-rs/src/workers/rag_index_worker/ingestion.rs:510`

stream_summary_events は接続の最初に ensure_file_visible を 1 回呼ぶだけで、その後の filter_map は file_uuid の一致しか見ない。同じファイルの stream_events は fs_event_for_viewer で事件ごとに可視性を見直すが、要約の流れは見直さないので、権限を外された後も接続を保った利用者に、外された後に書かれた本文の completed イベント (各ユニットの要約をつないだもの、要約が無ければ本文の先頭 500 字、を 1000 字に切ったもの) や索引のエラーが届く。

検証: ingestion.rs の completed イベントが trim_for_payload(final_summary, 1000) を運ぶこと、SSE に寿命の上限やセッションの再確認が無いことを確かめた。権限を外される前から接続を張り続けている必要があり、漏れるのは要約の先頭に限られるので low のまま。

元の候補: RAG-3

### SR-74 埋め込みサーバ (127.0.0.1:6900) は認証が無く、Qdrant を含めて固定のループバックのポートの相手を確かめないので、ローカル利用者がポートを先に取ると全利用者の索引の本文・検索語・Qdrant の API キーを受け取れる

- 攻撃者: サーバーのローカル利用者。前提: バックエンドと同じネットワーク名前空間にシェルを持つローカル利用者がいる構成 (LXD コンテナに閉じて他の利用者がログインできないなら成り立たない)。ポートを取るには起動時か再起動の隙を突く必要がある (認証が無いことによる占有の DoS は常時)。
- 場所: `async-setup.sh:3763`、`async-setup.sh:2151`、`async-setup.sh:319`、`apps/backend-rs/src/common/qdrant.rs:66`、`apps/backend-rs/src/common/embedding_native.rs:353`

埋め込みサーバー (llama-server、127.0.0.1:6900) の起動行に --api-key が無く、Qdrant (127.0.0.1:6333 の公開ポート) も含めてクライアントは相手を確かめずに本文や api-key を送る。ループバックで先にポートを取ったローカルのプロセスは索引の本文・検索語・QDRANT_API_KEY を受け取れ、認証の無い 1 スロットを占有して検索と索引を止めることもできる。

候補との違い: 候補の「同じホストの非特権ユーザー」は成り立たない。バックエンドは LXD コンテナの中で自分のネットワーク名前空間を持ち、ホストの利用者はその 127.0.0.1 に bind できない。コンテナ内に既定でいる非特権の主体はサービス利用者だけで (ログインの入口を作るコードは無い)、そのうち rag-ai は埋め込みサーバーそのものを動かし、QDRANT_API_KEY も環境に持つ (RAG-10) ので、この経路で新しく得るものは無い。残るのは ollama など他のサービス利用者が乗っ取られて再起動の隙にポートを取る場合と、ローカルからの占有。

severity の見直し: medium→low: 前提がコンテナ内の rag-ai 以外の非特権のコード実行と起動時の競合で、rag-ai からは RAG-10 で同じもの (QDRANT_API_KEY) がすでに取れ、埋め込みサーバーも rag-ai 自身が動かしているため

検証: rag-llama-embedding の ExecStart、compose の qdrant の ports、qdrant.rs が毎回 api-key を付けることを確かめた。コンテナで作る非特権の利用者は rag-ai だけで、ssh などを入れるコードは無い。

元の候補: RAG-6

### SR-75 search_rag の queries の件数に上限が無く、1 回のツール呼び出しで件数分の埋め込み・Qdrant 検索 (最大 600 点 x 変種)・人物の全件読み込みが走る

- 攻撃者: 一般ユーザー・プロンプトインジェクション。前提: チャットを使える認証済みの利用者 (または読ませたファイルによるプロンプトインジェクション)。
- 場所: `apps/backend-rs/src/ai_chat/rag_search.rs:21`、`apps/backend-rs/src/ai_chat/rag_search.rs:28`、`apps/backend-rs/src/ai_chat/rag_search.rs:42`、`apps/backend-rs/src/ai_chat/rag_search.rs:594`、`apps/backend-rs/src/ai_chat/fs_helpers.rs:1698`

rag_search_impl は parse_string_list (配列を全部返す) の結果を dedupe するだけで queries の件数を切らず、query ごとに expand_photo_people_query (人物の一覧の読み込み) を呼び、search_units_boolean が query ごとに search_units (埋め込みの変種・Qdrant の検索・候補の可視性の解決) を直列に回す。top_k は clamp(1,10) で切っているが件数は無制限なので、1 回のツール呼び出しで単一スロットの埋め込みサーバと Qdrant を長く占有できる。

検証: ツールの実行に時間の上限が無いこと (ai_chat に該当の timeout が無い)、可視性の絞り込みは件数に関係なく効いていてデータは漏れないことを確かめた。件数はモデルの出力長で事実上上限があり、検索の遅延にとどまるので low のまま。

元の候補: RAG-8

### SR-76 上書きで消した本文が、再索引が成功するまで (AI 処理を切っている間や再索引が失敗し続けると無期限に) 索引に残り、後から権限を得た利用者・公開リンクの受け手に検索と要約で見える

- 攻撃者: 一般ユーザー・共有リンクの受け手。前提: 上書きの後、再索引が済む前 (GPU の待ち行列が長い・AI 処理が無効・新しい本文の索引が失敗) に権限を渡すこと。
- 場所: `apps/backend-rs/src/workers/rag_event_worker.rs:74`、`apps/backend-rs/src/workers/rag_index_worker/qdrant.rs:376`、`apps/backend-rs/src/ai_chat/rag_search.rs:1213`、`apps/backend-rs/src/ai_chat/rag_search.rs:1257`、`apps/backend-rs/src/api/ai.rs:932`

上書きの後、古い本文のチャンクは再索引が成功するまで Qdrant に残る。replace_points_for_uuid は upsert の成功後にだけ古い点を消し (PA-37 の意図)、AI 処理が無効の間は rag_event_worker が FileCreated/FileModified を捨てる (削除と違って古い点を消さない)。search_rag の resolve_current_projection と要約は今の inode の可視性だけを見て、索引時の指紋 (size/mtime) と今の inode を比べないので、所有者が消した記述が、上書きの後に権限を得た利用者や公開リンクの受け手に検索結果の本文・要約として渡りうる。

検証: search_rag と要約の経路が ai_processing_enabled で止まらないこと、build_source が payload の source_text をそのまま (12000 字まで) 返すこと、失敗が続いて failed になったタスクの後も古い点が消えないことを確かめた。上書きから再索引までの窓 (または AI 処理の無効・索引の失敗) と、その間の権限の付与が要るので low のまま。

元の候補: RAG-9

### SR-77 メールのプレビューの CSP の meta は最初の <head の後ろに差すので、<head> より前に置いた外部の画像 (トラッキングピクセル) は止まらない

- 攻撃者: 細工ファイル。前提: 被害者が細工したメールファイルをプレビューする
- 場所: `apps/frontend-web/src/utils/mailSrcDoc.ts:33`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EmailPreview.tsx:150`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/MsgPreview.tsx:126`、`apps/frontend-web/src/utils/htmlPreviewSrcDoc.ts:39`、`async-setup.sh:3517`

buildMailSrcDoc は CSP の meta を本文中で最初に /<head[\s>]/ に当たった所の直後に差すので、<head> より前に <img>/<link> を置いた本文や、コメント・属性値の中に先に '<head ' を書いた本文では、meta より前の要素が先に読み込まれるか、meta が body 側に入って無視される (meta の CSP は head の中でしか効かない)。srcdoc が受け継ぐ親の SPA の CSP には img-src / style-src が無いので、.eml / .msg のプレビューで外部の画像やスタイルシートの取得 (開封の通知・IP・時刻) が止まらない。iframe は sandbox="" なのでスクリプトは動かない。

検証: mailSrcDoc.ts の挿入位置、呼び出し 2 か所 (EmailPreview・MsgPreview) の iframe の sandbox と srcDoc、htmlPreviewSrcDoc.ts のコメントが同じ弱さを明記していること、SPA の CSP に img-src が無いことを確かめた。

元の候補: FRONT-4

### SR-78 共同編集の相手の名前を <style> の content 文字列に入れるときの escapeCssContent が改ページ (U+000C) を残すので、アプリ全体に任意の CSS を差し込める (PA-222 の名前側の抜け)

- 攻撃者: 一般ユーザー。前提: 攻撃者が被害者と同じファイルに書き込み権を持ち、被害者がそのファイルを共同編集のエディタで開く
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Code/CollaborativeMonacoEditor.tsx:143`、`apps/frontend-web/src/components/FileExplorer/Viewers/Code/CollaborativeMonacoEditor.tsx:328`、`apps/frontend-web/src/components/FileExplorer/Viewers/Code/CollaborativeMonacoEditor.tsx:349`、`apps/frontend-web/src/components/FileExplorer/Viewers/Code/CollaborativeMonacoEditor.tsx:373`、`apps/backend-rs/src/api/editor_collab.rs:576`、`apps/backend-rs/src/api/editor_collab.rs:989`

相手のカーソルの名前は awareness の user.name をそのまま escapeCssContent に通して document.head の <style> の content 文字列に入れるが、escapeCssContent が処理するのは \ と " と LF / CR だけで、CSS の前処理で改行として扱われる改ページ (U+000C) が残る。そこで文字列が終わるので、同じファイルの書き込み権を持つ参加者が、そのファイルを開いている間のアプリ全体に任意の CSS を効かせられる (UI の偽装や、CSP に img-src が無いことによる属性値の外部送信。スクリプトは動かない)。色は PA-222 で許可リストにしたが名前は同じ <style> に入るのに許可リストが無い。根は FILEAPI-9 (サーバーが名乗りを検証せずに中継する) と同じ流れだが、こちらはフロントのエスケープの穴で、直し方が違う。

検証: escapeCssContent の置換の集合、名前が content に入る位置と textContent での差し込み、バックエンドの record_awareness_update が base64 の復号と空でないかしか見ないこと、join が check_writable を求めることを確かめた。

元の候補: FRONT-6

### SR-79 アプリの DOM に差し込む SVG (Graphviz/Gerber) の URL サニタイズが https: を通すので、細工した .dot / .gv の外部参照 (SVG の <image> など) が自動で読み込まれ会話/閲覧の痕跡が漏れる

- 攻撃者: 細工ファイル。前提: 被害者が細工した Graphviz ファイルをプレビューする。viz-js が外部参照を SVG のリソース要素として出力すること (confidence low)
- 場所: `apps/frontend-web/src/utils/svgSanitize.ts:23`、`apps/frontend-web/src/utils/svgSanitize.ts:85`、`apps/frontend-web/src/components/FileExplorer/Viewers/Code/GraphvizPreview.tsx:32`、`apps/frontend-web/node_modules/@viz-js/viz/src/wrapper.js:135`、`async-setup.sh:3517`

svgSanitize の SAFE_URL は https?:// を通し、<image> などのリソース要素も禁止の集合に無いので、アプリの文書に直接入れる SVG に外部 URL の参照が残れば、CSP に img-src が無いぶん自動で取得される (多層防御の穴)。ただし候補が挙げた入口 (.dot / .gv のノードの image 属性) は、@viz-js/viz が WASM の仮想 FS に画像を置くのが呼び手の images オプション経由だけで、GraphvizPreview はそれを渡さないので、Graphviz は画像を開けずに <image> を出さないと見られる。URL / href 属性は <a> になりクリックでしか動かず、stylesheet 属性の処理命令は返る svg 要素の外にあって持ち込まれない。Gerber 側の入力は形状だけで URL を運ばない。

候補との違い: 候補は細工した Graphviz ファイルを開くだけで外部の画像が読み込まれるとしたが、viz-js の作り (images オプションが無いと画像のファイルが存在しない) から、その入口は成り立たない見込み。残るのはサニタイザが外部 URL を通すという堅牢化の指摘だけ。静的に読んだだけで実行は確かめていない。

検証: svgSanitize の禁止要素と URL 属性の判定、呼び手 2 か所 (GraphvizPreview は renderSVGElement の結果をそのまま appendChild、GerberViewer は gerber-to-svg の出力)、viz-js の wrapper.js の createImageFiles (images オプションのときだけ仮想 FS に画像を作る) と型定義の説明を読んだ。

元の候補: FRONT-7

### SR-80 root で実行するものの取得に完全性の検証が無い: Ollama と rustup の curl | sh、署名鍵の指紋を見ない Docker / apt-fast のリポジトリ、:latest の Docker イメージ、毎日 PyPI から版を固定せずに上げる yt-dlp (root のバックエンドが実行)

- 攻撃者: 未認証。前提: 上流の配布元の侵害 (またはそれに準じる経路の乗っ取り) が要る。
- 場所: `async-setup.sh:2967`、`async-setup.sh:2969`、`async-setup.sh:1972`、`async-setup.sh:1726`、`async-setup.sh:1942`、`async-setup.sh:196`、`async-setup.sh:197`、`async-setup.sh:381`、`async-setup.sh:2267`、`async-setup.sh:1875`、`async-setup.sh:1888`

install_ollama は ollama.com/install.sh を、install_rust は sh.rustup.rs を検証せずに sh に流し (OLLAMA_VERSION は既定で空)、Docker の apt 鍵は取った物をそのまま信頼し、apt-fast の鍵は keyserver から指紋を指定して HTTPS で取るが返った鍵の指紋を照合しない。Qdrant・Collabora・SearXNG のイメージは latest で write_support_compose の後に毎回 docker compose pull し、yt-dlp は毎日 04:00 のタイマー (User= 無しの root。ProtectSystem=strict で書けるのは venv だけ) が版もハッシュも固定せずに上げ、その yt-dlp をバックエンド (root) が実行する。上流の配布元が侵害されるとそのままコンテナの root になるが、どれも公式の配布元から HTTPS で取っている。

検証: 各取得箇所を読んだ。候補の「TLS の外の経路 (鍵サーバー)」は当たらない (鍵サーバーも https で取る) が、指紋を照合しない点は事実。native-stack・web-assets・realesrgan・Caddy の鍵は sha256 か指紋で照合している。

元の候補: INFRA-6

### SR-81 native-stack / web-assets の取得で、gh が無いとき GITHUB_TOKEN を curl の -H 'Authorization: Bearer …' としてコマンドラインに載せるため、ダウンロードの間 (9.6GB 級で長い) ホストの他のユーザーから ps / /proc/<pid>/cmdline で読める

- 攻撃者: サーバーのローカル利用者。前提: gh が使えず GITHUB_TOKEN/GH_TOKEN を設定した取得 (private リポジトリ)。ホストに他のログインユーザーがいること (hidepid の無い /proc)。
- 場所: `scripts/native-stack-dist.sh:299`、`scripts/native-stack-dist.sh:306`、`scripts/web-assets-dist.sh:185`、`scripts/web-assets-dist.sh:192`

native-stack-dist.sh と web-assets-dist.sh の download_asset は、gh が無いか未ログインのとき GITHUB_TOKEN/GH_TOKEN を curl の -H 'Authorization: Bearer ...' としてコマンドラインに渡す (curl_fetch も引数をそのまま渡す) ので、取得の間 (資産は数 GB) 同じホストの他の利用者から /proc/<pid>/cmdline で読める。curl が自分で消すのは -u などの値だけで -H は消さない。

検証: 両スクリプトの download_asset と curl_fetch を読んだ。ホストの /proc に hidepid があるかは環境次第で静的には確かめられない。

元の候補: INFRA-7

### SR-82 コンテナの /opt/rag-system (root がビルド・実行するコードと docker-compose.yml の置き場) が、root が tar を展開する既定の --same-owner でホストの uid 1000 のまま作られ、コンテナの uid 1000 (ubuntu) が書ける

- 攻撃者: サーバーのローカル利用者。前提: コンテナ内で uid 1000 として動くコードが要る (既定では無い)。
- 場所: `async-setup.sh:1257`、`async-setup.sh:2041`、`async-setup.sh:2045`、`async-setup.sh:2092`、`async-setup.sh:2144`

build_and_push_payload_archive の tar に --owner=0/--numeric-owner が無く、unpack_repo はコンテナの root で tar -xzf (GNU tar は root のとき既定で持ち主を復元) するだけで --no-same-owner も展開後の chown も無いので、/opt/rag-system 以下 (アーカイブの「.」の項目で /opt/rag-system 自体も) はホストの運用者の uid (1000 など) の持ち物になる。その uid のコンテナ内のプロセスは、rag-ai が実行する apps/ai-worker/main.py、次のセットアップで root がビルドするソース、deploy/support-services (中の 0600 の compose を消して差し替えられる) を書き換えて root へ上がれる。既定ではその uid で動くプロセスは無いので多層防御の穴。

検証: tar の全呼び出しと chown の全箇所 (rag-ai の HOME とデータの 3 ディレクトリだけ) を見た。コンテナに uid 1000 の利用者がいるかはイメージ次第で静的には確かめられないが、持ち主の uid はそれに関係なく残る。

元の候補: INFRA-8

### SR-83 AI サービスの /api/ai/photo/encode-text は、トークンを確かめる前に FastAPI が JSON 本文を全部読んで解析する (uvicorn に本文の上限も無い) ため、AI_WORKER_HOST=0.0.0.0 の直結構成では未認証で巨大な本文を送ってメモリを使い切らせられる

- 攻撃者: 未認証。前提: AI_WORKER_HOST を 0.0.0.0 などにしてサービスのポートを直接ネットワークに出す構成 (ゲートウェイ経由・既定の 127.0.0.1 では、ゲートウェイがトークンを先に見るので届かない)。
- 場所: `apps/ai-worker/main.py:554`、`apps/ai-worker/main.py:556`、`apps/ai-worker/main.py:565`、`apps/ai-worker/main.py:730`、`async-setup.sh:281`、`rag-deploy.toml.example:58`

post_photo_encode_text は本文を PhotoEncodeTextRequest のモデル引数で受けるので、FastAPI はハンドラ 1 行目の require_internal_token より前に本文全体を読んで JSON と Python のオブジェクトを作る。uvicorn.run に本文の上限は無く、http ミドルウェアは要求を数えるだけ。ほかの口 (ocr・photo/analyze) は Request で受けてトークンを先に確かめる。AI_WORKER_HOST=0.0.0.0 でポートを直接出す旧来の直結構成 (テンプレートに例がある) では、未認証で巨大な本文を送ってプロセスをメモリ不足にできる。

検証: main.py の 4 つの POST の口の受け方、ミドルウェア、uvicorn.run の引数を読んだ。既定は 127.0.0.1 で、ゲートウェイ経由なら Caddy が先にトークンを見る。

元の候補: INFRA-9

### SR-84 root のバックエンドが起動する ggml (whisper の起動時ベンチマーク・埋め込みの CLI 予備経路) が、rag-ai の書けるディレクトリ /run/rag-system/native-backends/{llama,whisper} へ <backend>.selected を書き、symlink を辿って root で任意のファイルを切り詰めて上書きする

- 攻撃者: AI ノード・AI ワーカー。前提: rag-ai のプロセスで任意コード実行ができること (OUT-1 と同じ前提)。ネイティブのバンドルが async-setup.sh のパッチ入りの ggml であること。
- 場所: `async-setup.sh:3684`、`async-setup.sh:2726`、`apps/backend-rs/src/ai_chat/startup_benchmarks.rs:1583`、`apps/backend-rs/src/common/embedding_native.rs:261`、`apps/backend-rs/src/common/backend_runtime.rs:49`、`apps/backend-rs/src/ai_chat/status_payload.rs:363`

tmpfiles.d で /run/rag-system/native-backends/{llama,whisper} が rag-ai の持ち物になり、root のバックエンドが whisper のベンチマークと埋め込みの CLI の予備経路で GGML_BACKEND_STATE_DIR をそこへ向けて子を起動する、までは候補のとおり。root のバックエンドは同じディレクトリの <backend>.selected と launcher の記録を fs::read_to_string (symlink を辿る、FIFO でも開く) で読み、.selected の中身の最後のパス要素を状態の表示 (status_payload) のラベルにするので、rag-ai が symlink や FIFO を置けば root だけが読めるファイルの断片が表示に出る、あるいは読み手が止まる。

候補との違い: <backend>.selected を書くのは async-setup.sh の patch_native_backend_sources が入れる ggml のパッチだけで、この関数はリポジトリのどこからも呼ばれていない (定義だけ)。手元の native-stack/prebuilt-binaries (llama.cpp b10087・whisper.cpp v1.9.1 などの上流のビルド) の全ファイルに GGML_BACKEND_STATE_DIR もパッチのログの文字列も無く、今の配布物の ggml はこの変数を読まないので、root が rag-ai のディレクトリに書いて任意のファイルを切り詰めることは起きない。

severity の見直し: medium→low: 候補の書き込み (root の ggml が symlink を辿って切り詰める) は今の配布物では起きず、残るのは root が rag-ai の書けるディレクトリのファイルを symlink を辿って読む点だけのため

検証: patch_native_backend_sources の呼び出し元を git grep (定義だけ)、prebuilt の全ファイルを文字列で検索、.selected を書く Rust のコードが無いこと (write_launcher_selection は rag-ai の launcher だけ) を確かめた。GitHub Releases の配布物そのものは取っていないので、手元の木と同じであることは静的には確かめられない。

元の候補: OUT-8

### SR-85 全利用者の写真の GPS 座標 (小数 6 桁以上の精度) が、設定で止める手段なしに公開の nominatim.openstreetmap.org へ送られる

- 攻撃者: 一般ユーザー。前提: 既定の設定 (写真の機能が有効) で、GPS 付きの写真がある。
- 場所: `apps/backend-rs/src/api/photos/places.rs:7`、`apps/backend-rs/src/api/photos/places.rs:575`、`apps/backend-rs/src/api/photos/places.rs:615`、`apps/backend-rs/src/api/photos/places.rs:695`、`apps/backend-rs/src/stores/photo_store/places.rs:9`、`apps/backend-rs/src/common/config.rs:508`

spawn_place_geocode_backfill は起動 30 秒後から 30 分ごとに、利用者を問わない全写真の GPS 座標のうちキャッシュに無いものを拾い、reverse_geocode_metadata が lat/lon を f64 の全桁 (キャッシュの鍵は 6 桁だが送るのは丸めない値) で定数の https://nominatim.openstreetmap.org/reverse へ送る。宛先も有効・無効も設定に無く、止まるのは写真の機能全体 (photo_explorer_enabled) を切ったときだけ。閉じたネットワーク向けの外部送信のスイッチ FS_EXTERNAL_SERVICES (enabled:false で『どのビューアも外へ出ない』、地図タイルは『写真の座標を送る機能』として個別に切れる) はフロントだけに効き、バックエンドのこの送信は対象外。失敗した座標はキャッシュされないので、遮断されても 30 分ごとに全件を送り直す。

検証: places.rs の定数・backfill のループの条件・送信の引数、設定の表と FS_EXTERNAL_SERVICES の参照先 (バックエンドは保存するだけ) を確かめた。攻撃者が得をする筋ではなく、自前ホストの想定を越える第三者への位置の送信 (プライバシー) なので low のまま。

元の候補: OUT-9

## 反証したもの

| 候補 | 主張 | 判定と理由 |
| --- | --- | --- |
| AUTH-10 | 共有用の WOPI トークンが共有のパスワードに結び付いておらず、パスワードを変えても発行済みのトークンで最大 8 時間読める | 反証: shares.rs の全ルート (internal_router・public_router)・create_share と create_photo_album_share の再利用の分岐・stores に password_hash を UPDATE する箇所が無いことを grep で確かめた。 |
| MEDIA-8 | 変換 API の「直接パス」で、アプリの管理者が root の ffmpeg に任意の入力 (ホストのパス・URL) を渡せる | 反証: convert.rs の分岐が is_admin_uid だけで守られ一般ユーザーは 403 になること、update_config が backends をそのまま保存し main.rs の "fs" がパスを制限しないこと、管理者が OIDC/NSS からしか生まれないことを確かめた。 |

## 問題なしと確かめた主な点

finder と検証役が「止める処理がある」と確かめたもの。次に同じ所を見る人が、読み直さずに済むように残す。

- **認証**: セッション Cookie は PrivateCookieJar (AES-GCM、Cookie 名を AAD) で、期限・世代・未来の発行時刻も見る。OIDC は state の定数時間比較・nonce・PKCE (S256)・署名と issuer/aud の検証があり、ロールも同じ検証を通した型付きクレームから読む。`return_to` は同一オリジンのパスだけを残す。内部トークンは定数時間で比べ、プロキシ経由と公開アドレスからは拒む。AI トークンは許可リストの 1 経路だけ。X-User-Is-Admin を読むハンドラは無い。CORS は許可リストが無ければ ACAO を返さない。Cookie は SameSite=Lax で、別サイトからの POST と WebSocket には付かない。
- **ファイル API**: `build_router` の全経路の認可を表にして確かめた。`:ino` / `:uuid` を取るハンドラは check_visible / check_writable / authorize_unlink を通る。ワーカー専用の経路は ensure_internal_request を通る。アップロードの名前と相対パスは各段で validate_component_name を通り、upload_id は manifest の uid と照合する。ZIP は見えないファイルを含めない。db.rs は読み取り専用・immutable で、時間の上限がある。test_support.rs は `#[cfg(test)]`。
- **共有・公開ページ・WOPI**: トークンは UUID v4 (122 bit)。一覧は作成者と管理者にだけトークンを返す。パスは `.`/`..` を拒み、uuid の指定は親を辿って共有の内側かを確かめる。書き込みは毎回 allow_write と作成者の check_writable を見る。パスワードは Argon2id で、Cookie は HMAC(トークン, パスワードのハッシュ)。検証前の情報は伏せる。配信は guard_user_content (nosniff と、HTML/XML への sandbox の CSP)。WOPI の JWT は識別子に束縛し、共有用は書き込めない。公開ページの発行には対象への書き込み権が要る。
- **WebDAV・FUSE**: unlink・rename・delete の権限は authorize_unlink 1 か所で、FUSE・Web API・チャットは食い違わない (WebDAV の MOVE の移動元だけが例外で SR-15)。Destination は別ホストを無視し、パーセント復号の後に `..` を弾く。PROPFIND の Depth: infinity は 403。roxmltree は DTD を拒むので XXE と実体展開は起きない。LOCK は実装していない。PUT はディスクにストリームしてから原子的に差し替える。VFS の symlink はメタデータだけで、サーバーは辿らない (fs バックエンドだけが例外で SR-18)。SMB はゲスト不可・SMB3・NTLMv2 だけ。
- **写真**: asset・face・cluster・person・album の id を取るハンドラは、読む前・変える前に可視性を判定する。可視性は毎回 inode から読むので、ACL の変更や移動の後に古い値が残らない。地図と場所の一覧は可視性で絞った行からだけ作る。`debug=1` は管理者だけ。索引の設定は利用者ごと。
- **AI チャット**: 会話・メッセージ・添付・確認待ちは owner_uid で絞る。確認待ちはサーバーが uuid を振り、実行するのは登録済みの内容だけで、1 トランザクションの DELETE で二重に実行しない。ツールはチャットの利用者の uid と ACL で動く。書き込みは確認待ちになり、実行のときに権限を取り直す。edit と上書きは SHA-256 で、承認と実行の間の差し替えを検出する。「フルアクセス」と「常に許可」はモデルからは変えられない。yt-dlp は `--` の後に置き、`-` で始まる値を拒む。
- **run_code**: `docker run --rm` に `--network none`・`--read-only`・`--user 65534:65534`・`--cap-drop ALL`・no-new-privileges・pids/memory/cpus の上限。環境変数は HOME と MPLCONFIGDIR だけ。成果物の取り込みは symlink や FIFO を飛ばし (O_NOFOLLOW のうえ、開いたハンドルで確かめ直す)、確保の前に大きさを見る。ストレージへの書き戻しは既定で無効で、有効にしても必ず確認待ち。
- **メディア処理**: ImageMagick への入力は必ず `coder:` を前置する。policy.xml は coder を既定で全部 none にし、TEXT・MSL・MVG・URL・@file などを止める (EPS/PS だけ許していて SR-29)。SVG は rsvg-convert に標準入力で渡す。外部コマンドに渡すパスはプールの uuid か乱数の名前で、利用者のファイル名は入らない。一時ファイルは UUID v4 の名前。pe_icon と exif_orientation の自前パーサには件数と範囲の検査がある。サーバー側でアーカイブを VFS へ展開する機能は無い。
- **RAG**: 検索は Qdrant の事前フィルタの後、全ヒットを今の inode の check_visible で絞ってから、本文・スニペット・パスを LLM と応答に入れる。Qdrant のフィルタに利用者の入力は入らない。タスクキューの書き込み系は全部 ensure_internal_request で、SQL は全部パラメータ。ワーカーは payload の uuid だけを使い、パスはバックエンドから引き直す。Qdrant は 127.0.0.1 で API キー必須。
- **フロント**: 「スクリプトを実行」のプレビューは、allow-same-origin の無い sandbox の preview-frame.html で動く。メール・MHTML・Asciidoc・Ipynb・EPUB は、スクリプトの動かない sandbox。mermaid は strict、KaTeX は trust:false、マークダウンの href は javascript:/data: を落とす。rehype-sanitize は style と svg を許さない。postMessage は origin を確かめる。Netron は独自の CSP で、モデルを解析するだけ。
- **構築・秘密**: 生成する秘密のファイル (backend.env・ai-worker.env・sssd.conf・compose など) は 0600 root。秘密をプロセスの引数に載せない (例外は SR-81)。git の履歴に、今使っている秘密は無い。Qdrant・SearXNG・Collabora・Authentik は 127.0.0.1 で待つ。Caddy は内部ヘッダを剥がし、`/api/v1/internal` と `/api/ai` を 404、Collabora の管理と変換の口を 403 にする。native-stack・web-assets・モデルは manifest の sha256 で照合する。CI は pull_request_target を使わず、secrets も使わない。モバイルのセッションは Keychain / Keystore に置き、バックアップから外している。
- **外向きの通信**: OpenAI 互換の行への送信は、既定ヘッダの無い専用クライアントを通り、内部トークンは付かない。bearer は reqwest が別ホストへのリダイレクトで剥がす。設定の取得と変更は管理者だけ。一般ユーザーが URL を決められる外向きの経路は yt-dlp だけ。Drive の q パラメータは引用符を逃がす。TLS の検証を外すのは、Collabora の内部リンクの opt-in だけ。ブランディングは管理者だけが置け、PNG/ICO に描き直す。

## 依存パッケージ

- **CI**: 602f33cb で cargo audit と `pnpm audit --prod --audit-level high` が通っている。cargo audit の除外は 2 件で、どちらも修正版が無く、理由が `apps/backend-rs/.cargo/audit.toml` にある。
- **手元の `pnpm audit --prod`**: pnpm の集計は high 1・low 4 で、勧告は high 1 つと low 3 つ (DOMPurify 2・KaTeX 1) だった。
  - high の 1 件 (GHSA-2p57-rm9w-gvfp、ip) は、CI で理由付きで除外しているもの。webtorrent の Node 側からしか届かない。
  - low の 2 件は DOMPurify の IN_PLACE の不具合 (GHSA-p98j-92pf-mc4p、GHSA-6688-9rhm-gjv2)。アプリのコードで IN_PLACE を使うのは電子書籍のサニタイザ (`utils/bookSanitize.ts`) だけで、これは修正版の 3.4.16 を読む。脆弱な 3.4.15 は Monaco の内部だけにある。
  - low の 1 件は KaTeX (GHSA-238p-pmpm-9mq7)。別にプロトタイプ汚染があることが前提。

## 見ていない範囲

- **実行**: どれも静的に読んだだけで、dev・ブラウザ・ffmpeg でファイルを処理させては確かめていない。SR-1 と SR-5 は、仕組みを手と検証役が読んで確かめたもので、実証はしていない。
- **ネイティブのツールの版の既知の脆弱性**: ffmpeg・Ghostscript・libheif・poppler・LibreOffice・exiftool・ImageMagick の、使っている版の CVE は調べていない。「パーサの任意コード実行が前提」の件 (SR-16・SR-29・SR-37・SR-42・SR-44) の重さは、ここで変わる。
- **ベンダーのライブラリ**: x3dom・dwv・ruffle・foliate-js・Excalidraw・pcb-stackup・viz-js などの本体は読んでいない。EmulatorJS は必要な関数だけ読んだ。
- **Collabora のクライアント**: サーバーから来た内容をどう描画するか。SR-11 が XSS まで進むかは、ここで決まる。
- **Authentik の実際の設定**: 評判ポリシー、ユーザー名の変更可否、登録の流れ。SR-8・SR-9 の成り立つ条件に関係する。
- **写真の検索の内部**: photo_store の search.rs・similarity.rs の中身。
- **リリースの配布物**: GitHub Releases の配布物そのもの (SR-84 は手元の木で確かめた)。
