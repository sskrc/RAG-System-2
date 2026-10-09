# セキュリティの精査 (2026-10-10)

main の e3a6b1d3 を、セキュリティの観点だけでもう一度読んだ。3 回目の精査になる。
前回の精査 ([security-review-2026-10-07.md](../done/security-review-2026-10-07.md)、SC-1〜SC-80) は今日すべて直し終えた。
今回は、その修正で入ったコード (193d5f69 からの 98 コミット、約 2 万 8 千行) に抜け道が無いかを主に見た。
差分を起点に、呼び出し元・呼び出し先・同じ型の別の入口まで辿った。
前回「見ていない範囲」に残した所 (Google Drive の書き込みの経路、可視性の索引の更新、ストリームの解析、ビューアのパーサ) も今回は読んだ。

領域ごとに 9 本のエージェントが候補を探し、別の 10 本がコードを読み直して確かめた。
high の 5 件 (SD-1〜SD-5) は、手でもコードを読んだ。
どれも静的に読んだだけで、dev やブラウザで動かしては確かめていない。
候補は 106 件。同じ根の重複 10 件をまとめ、反証された 1 件を除いて、95 件が残った。

ID (`SD-n`) は振り直さない。直したら本文から消し、要約はコミットメッセージに残す (SC・SR・PA と同じ規約)。
この文書は調査で、直し方は書いていない。

> 修正の方針と進捗は [security-review-fixes-2026-10-10.md](../../plan/open/security-review-fixes-2026-10-10.md)。未修正は 95 件。

## 件数

| severity | 件数 | 主なもの |
| --- | --- | --- |
| critical | 0 | — |
| high | 5 | 共有リンクから届くアーカイブと ZIP の重い経路 (SD-1〜SD-4)、マークダウンの `srcset` が画像の判定を通らない (SD-5) |
| medium | 35 | 変換器の uid が FUSE の `*` に入る (SD-15)、仲介のソケットを誰でも塞げる (SD-16)、whisper-server の経路がコマンドラインから読める (SD-17)、ビューアのパーサ (SD-31〜SD-39) |
| low | 55 | — |

出どころで分けると、次のとおり。

| 出どころ | 件数 | SD |
| --- | --- | --- |
| 前回の修正で入ったコードそのものの欠陥 (退行を含む) | 13 | 6・15・16・17・21・27・53・62・64・77・89・90・92 |
| 前回までの修正の横の経路 (修正が 1 か所の入口にだけ掛かった) | 54 | 下の 3 つ以外 |
| 前回の記録の「気づいた別の問題」と「見ていない範囲」で、今も成り立つもの | 22 | 23・31〜39・44・54・55・58・59・60・84〜88・95 |
| 前回までの修正と関係の無い、新しく見つけたもの | 6 | 13・19・28・30・45・94 |

## まず読むもの

- **SD-1〜SD-4 (high)**: 前回の SC-2 で入れた重い読みの門は、アーカイブの取り出し・SQLite のプレビュー・共有の人物の集計の 3 か所にしか掛かっていない。
  アーカイブの一覧は札をハンドラ側に持つので、接続を切ると札だけ返る (SD-1)。
  ZIP の流し出しには本数の上限も期限も無い (SD-3)。
  7z のヘッダ (SD-2) と ZIP の中央ディレクトリ (SD-4) は、ファイルが宣言する大きさのままメモリを取る。
  どれも共有リンクの URL から届き、root のバックエンド (Web・WebDAV・FUSE) を落とせる。
- **SD-5 (high)**: マークダウンの `<picture><source srcset>` は、チャットの画像の判定 (SR-6・SC-52) も参照の書き換えも通らない。
  プロンプトインジェクションで、返答を表示しただけで外へ要求が出る。
- **SD-15 (medium)**: SC-12 で変換器を 3,000,000 台の uid で動かすようにした結果、その uid が FUSE の ACL の `*` の対象に入った (SR-61 の退行)。
  バックエンドから起動する変換器はマウント名前空間を持たないので、`/mnt/rag` が見える。
- **SD-16・SD-17 (medium)**: SC-18 の変換の仲介のソケットは 0666 で、要求を読み切ってから相手の uid を確かめる。
  SC-16 の whisper-server の経路は、どの uid からも `/proc/<pid>/cmdline` で読める。
  どちらもサーバー上のローカルの利用者に開いた口になっている。

### 前回の「気づいた別の問題」の今

| 前回の記録 | 今 |
| --- | --- |
| `common::process` は子を刈り取った後にグループを止める (10-07 段 9) | 残る (SD-60) |
| アップロードの空き容量の下限のテストが落ちた (10-07 段 9) | 直っている (dd4744cc) |
| dev に rag-index・rag-ai・rag-convert が無い (10-07 段 9) | dev の状態。今回は dev を見ていない |
| dev の LXD の proxy に `proxy_protocol` が無い (10-07 段 10) | 本番の流れでは、2 回目の configure_lxd_proxies で有効になる。ただ、127.0.0.1 からなら誰でも PROXY のヘッダを送れる (SD-89) |
| ペイロードの tar に `.claude/worktrees/` が入る (10-07 段 10) | 残る (SD-95)。今の作業ツリーには 106 MB の作業木と `.claude/settings.local.json` がある |
| OpenVINO・dev の SSSD (10-07 段 10) | セキュリティの外 |
| ネイティブのプローブが環境を継ぐ (10-06) | 残る (SD-44) |
| ほかのローカルの利用者が FUSE の `*` を読む (10-06) | 1000 番台のサービスの利用者は SR-61 で外れた。変換器の uid が新しく入った (SD-15) |
| 後で足したストレージが隠れない (10-06) | 残る (SD-54) |
| データのマウントの付け直し (10-06) | セットアップの中で、`ALLOW_DATA_MOUNT_CHANGE=true` か初回のときだけ起きる。管理者の操作なので数えない |
| AI ノードの backend.env (10-06) | AI トークン以外の秘密は空になる (role_secret_names)。問題なし |
| Qdrant のポートの取り合い (10-06) | 今回も確かめていない |

## くり返し出た型

1. **本数・保持の時間・宣言の大きさに上限の無い重い経路** (前回の型 2 の続き。SD-1〜SD-4・SD-6・SD-8・SD-9・SD-11・SD-12・SD-14・SD-19・SD-27・SD-29・SD-30)。
   SC-2 の門は 3 か所に入ったが、門の外に同じ重さの入口が残った。
   門の中でも、相手が読み進めるまで札を持ち続けるので、読まない接続 4 本で全員が 503 になる (SD-6)。
2. **ファイルが宣言する数と大きさを信じる** (全体監査の型 4 の続き。SD-2・SD-4・SD-31〜SD-39・SD-84〜SD-88)。
   サーバーでは 7z のヘッダの展開量と LZMA の辞書、ZIP の中央ディレクトリ。
   フロントでは GDS の AREF・KiCad の変数の展開・CIF の単位胞・VOX のチャンク・NIfTI の断面・Vensim のグリッド。
   PA-206・PA-225 で入れた予算と共通の目盛りの関数に、移っていない所が残っている。
3. **前回までの修正の横の経路** (前回の型 3 の続き、54 件)。
   SC-25 の画像のコピーは run_code の図を通らない (SD-22)。
   SC-51 の「会話が読んだか」の判定は、前のターンの添付と大きすぎて落としたトレースを数えない (SD-65・SD-67)。
   SC-57 の本文の剥がしは、失敗の記録と再試行の催促に効かない (SD-66)。
   SC-26 のセッションの失効は、公開共有の SSE・進行中のチャットのターン・Collabora の編集画面に届かない (SD-74・SD-42・SD-46)。
   SC-67 の外部の読み込みの止めは、HLS の 2 つ目の URI と foliate-js の章に掛かっていない (SD-79・SD-80)。
4. **サーバー上のローカルの利用者に開いた口** (前回の型 4 の続き。SD-15・SD-16・SD-17・SD-21・SD-64・SD-89・SD-90・SD-91)。
   前回は「細工ファイルの解析を別の uid に出す」ことを進めた。
   その結果、uid の間の口 (ソケット・コマンドライン・/tmp・環境・PROXY のヘッダ・Ollama の runner のポート) が増え、認証の無いものが残っている。
5. **可視性で絞る前に切る、全利用者で 1 つの空間** (前回の型 6 の続き。SD-24・SD-26・SD-75・SD-76・SD-78)。
   顔の一覧の offset、人物の候補の LIMIT 20、人物の名前の UNIQUE、類似グループの rank が、他人の非公開の物の存在を漏らす。
   複数バックエンドの構成では、写真の ino が大域の番号になり、利用者ごとのクラスタの分離 (SC-20) が効かない (SD-25・SD-29)。
6. **セッションと利用者の失効が届かない、長く生きるもの** (SD-41・SD-42・SD-43・SD-46・SD-48・SD-74)。
   Samba の passdb の古いパスワード、ログアウトの後も動くチャットのターン、去った利用者が作った共有リンク、Collabora の編集画面、公開共有の写真の SSE。

## 脅威モデルと severity

攻撃者の 7 種類と severity の基準は、前々回 ([security-review-2026-10-06.md](../done/security-review-2026-10-06.md) の「脅威モデルと severity」) と同じにした。

- 管理者ができて当然のこと (設定で任意のパスや URL を指定する、fs バックエンドで任意のホストのパスをマウントする) は欠陥に数えない。アプリの管理者と OS の root の間は、守っている境界ではない。
- 「パーサ (ffmpeg・ImageMagick・Python のライブラリ・Ollama の画像のデコーダなど) に任意コード実行の脆弱性がある」ことが前提の件は medium にそろえた。
- 未認証でサービスを落とせるものは high にした。共有リンクや公開ページの URL を知っているだけの人も、アカウントを持たないので未認証として扱った (SD-1・SD-3)。
- 細工したファイルが要るもので、1 要求でプロセスごと落ちうるもの (SD-2・SD-4) は high にした。置けるのは一般ユーザーと書き込みの共有の受け手 (アカウント不要) で、開くのは共有リンクの受け手でもよい。前回、自分の共有の細工した .db を medium とした SC-7 は、1 要求の重さが CPU と時間だった。
- フロントのビューアのパーサは、全体監査の型 4 にそろえた。細工したファイルを開いた人のタブだけが固まるものは medium、例外になってエラーの表示で止まるものは low。

## 進め方

9 の領域に 1 本ずつ finder を割り当てた: 認証・セッション、ファイル API、共有・公開ページ・WOPI、ストレージ・FUSE・WebDAV、変換器と run_code、AI チャット、写真と運用の API、フロント、構築と配置。
フロントの finder は、ビューアのパーサの読み取りを別の 1 本に分けた (FRONTPARSE)。
finder は前回の修正の差分 (`git diff 193d5f69..e3a6b1d3`) を起点に読み、候補を 1 件ずつ JSON に書き出した。見た範囲と、問題なしと判断した点も別に残した。

検証役は 10 本で、領域ごとにまとめて読み直した。
候補ごとに反証を試み、呼び出し元・ミドルウェア・Caddy の設定・systemd のユニット・依存のクレートのソースまで辿って、止める処理が無いかを探した。

| 判定 | 件数 |
| --- | --- |
| 主張どおり | 68 |
| 核心は正しく、細部が違う | 27 (SD-1・2・6・10・16・20・22・29・38・39・40・41・44・47・49・50・53・54・58・61・64・66・77・81・82・85・94。各項目の「検証 (候補との違いあり)」) |
| 同じ根の重複 (代表にまとめた) | 10 (SHARE-5 → SD-3、SHARE-V1 → SD-4、SHARE-6 → SD-6、AUTH-4・CONVERT-6 → SD-15、DEPLOY-6 → SD-16、CONVERT-8 → SD-64、AUTH-9・SHARE-3 → SD-74、FRONTPARSE-15 → SD-31) |
| 反証 | 1 (末尾の表) |

検証役が足した候補が 3 件ある。
ZIP の中央ディレクトリの件 (SD-4) は、ファイル API と共有の検証役が別々に見つけたので 1 件にまとめた。
共有の作成の Argon2 の照合の件 (SD-30) は、写真の検証役が同じ形のループを読む途中で見つけた。

severity は 5 件で変えた。理由は各項目の「severity の見直し」に書いた。
SD-28 は、同じ型の SD-23 を検証役が medium に上げたので、取りまとめでそろえた。

途中で 1 本の応答が安全分類器に止められた。
フロントの finder が Excalidraw の iframe の要素を読む途中で止まり、欠陥と根拠だけを書く形で続けた。止まった所は検証役が読み直した (SD-83)。

## critical

## high

### SD-1 アーカイブの一覧の同時 2 本の札はハンドラの future が持つので、接続を切ると札だけ返り、展開 (tar.gz/tar.bz2 で最大 256 MiB) は blocking の thread で最後まで続く。公開共有の URL から並べられる

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/files.rs:666`、`apps/backend-rs/src/api/files.rs:1721`、`apps/backend-rs/src/api/files.rs:1725`、`apps/backend-rs/src/api/shares.rs:4105`、`apps/backend-rs/src/api/shares.rs:1755`
- 既知: SC-2 (重い読みの門) の横の経路 / SR-28

list_archive_contents は ARCHIVE_LIST_SLOTS の札 `_slot` をハンドラの async の中で持ち、spawn_blocking の結果を await する。相手が接続を切るとハンドラの future が捨てられて札が返るが、spawn_blocking の list_archive は取り消せずに最後まで走る。札を thread に移していないので、『一覧は同時 2 本』が切断で外れる。重い読みの門 (db.rs・files.rs の取り出し) は札を thread に移す形に直したが、一覧だけ SR-28 の時の形のまま残った。

影響: 共有リンクの URL を知るだけの人が、要求を送ってすぐ切ることを繰り返すと、展開と名前の保持が blocking の thread の数 (512) まで並び、CPU とメモリ (1 本 最大 ~256 MiB) を使い切ってバックエンド (Web・WebDAV・FUSE) が落ちる。blocking の pool が埋まると tokio::fs の読み書きも止まる。

検証 (候補との違いあり): files.rs:666 ARCHIVE_LIST_SLOTS は const_new(2)。files.rs:1721 `let Ok(_slot) = ARCHIVE_LIST_SLOTS.acquire().await` はハンドラのローカルで、files.rs:1724-1725 の spawn_blocking の閉包には移していない (db.rs:114・files.rs:4224・shares.rs:2707 の heavy_read は札を閉包に移している)。list_archive (files.rs:782-853) の tar は CappedReader で 256 MiB まで展開するが、相手が去っても止める旗は無い。切断で future が捨てられることは hyper 1.9.0 の proto/h1/conn.rs:491 mid_message_detect_eof (allow_half_close は既定 false、axum 0.7.9 の serve は変えない) で確かめた。Caddy 経由でも下流が切れれば上流の要求が取り消されて接続が閉じる。公開の入口は shares.rs:1754-1756 のルート → shares.rs:4106-4117 で、resolve_public_share_target の後に owner_headers で list_archive_contents を呼ぶ。public_router は auth_middleware の外 (api/mod.rs:1053-1057) で、付く層は本文の上限・CORS・client address だけ。Caddyfile (async-setup.sh:4007-4021 の global options、3947-3955 の reverse_proxy) に timeouts・rate_limit・max_conns は無い。backend の unit に MemoryMax は無い (async-setup.sh で MemoryMax は変換器の 4801 だけ)。細部の違い: finder の main.rs:226 は初期設定用のサーバーの Runtime で、API の Runtime は main.rs:756 (同じく既定の Runtime::new、blocking の上限 512)。

手で確かめたこと: files.rs:1721-1725 で、札 `_slot` はハンドラのローカルのまま、spawn_blocking の閉包に移していない。取り出し (files.rs:4224) と SQLite のプレビュー (db.rs:114) は heavy_read::enter の札を閉包に移す形なので、一覧だけ前の形が残っている。

元の候補: FILES-1

### SD-2 7z の一覧と取り出しは、ヘッダを開く段で、ファイルが宣言する展開量 (上限なし) まで LZMA の出力を Vec に積み、辞書も宣言の大きさ (最大約 4 GiB) で確保して 0 で埋めるので、小さな .7z 1 つでバックエンドのメモリを使い切る

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/backend-rs/src/api/files.rs:822`、`apps/backend-rs/src/api/files.rs:3067`、`apps/backend-rs/src/api/files.rs:1725`
- 既知: SR-28・SR-33 (zip と tar には上限を付けたが 7z のヘッダは対象外)

list_archive と extract_archive_entry は sevenz_rust2::ArchiveReader::open で .7z を開く。sevenz-rust2 0.22.2 は K_ENCODED_HEADER のとき、ヘッダの unpack_size (ファイルが宣言する u64、上限なし) まで LZMA の出力を read_to_end で Vec に積む。ゼロの並びを LZMA で縮めれば、数 MB のファイルが数 GB〜数十 GB のヘッダを宣言できる。アプリ側には 7z のヘッダの大きさの検査が無く、tar の CappedReader (256 MiB) も zip_open の件数の検査も 7z には掛かっていない。

影響: 細工した .7z が共有の中にあれば共有リンクの受け手が、書き込みの共有なら未認証の人がアップロードして、または一般ユーザーが自分のファイルのプレビューで、バックエンドの 1 プロセス (Web・WebDAV・FUSE) を OOM で落とせる (割り当ての失敗で abort、または OOM killer)。同時本数の門は 1 本の量を抑えない。

検証 (候補との違いあり): Cargo.lock:2995-2996 は sevenz-rust2 0.22.2 (lzma-rust2 0.20.1)。~/.cargo/registry/src/.../sevenz-rust2-0.22.2/src/reader.rs:196-229 Archive::read → init_archive。reader.rs:351-372 は next_header_size をファイル長で切るが、K_ENCODED_HEADER (reader.rs:380) では read_encoded_header (reader.rs:432-480) が unpack_size = block.get_unpack_size() (block.rs:31-41、reader.rs:883 の read_variable_u64 で上限なし) を返し、reader.rs:395-397 で `.take(buf_size).read_to_end(&mut buf)` する。事前確保はしないが、実際に展開された量だけ宣言まで伸びる (LZMA のゼロの並びなら数千倍)。さらに finder に無い点: 復号器の作成 (decoder.rs:94-104) は LzmaReader::new_with_props に宣言の dict_size を渡し、lzma-rust2-0.20.1/src/lzma_reader.rs:134-152 は辞書を min(dict_size, 宣言の展開量) にし、lz/lz_decoder.rs:46-58 ensure_capacity が最初の読みで try_reserve_exact + resize(buf_size, 0) で全部を 0 で埋める。メモリの上限は reader.rs:18 MAX_MEM_LIMIT_KB = usize::MAX/1024 で実質なし (LZMA2 も decoder.rs:107-114 で同じ上限)。宣言だけで約 4 GiB (lib.rs:141 DICT_SIZE_MAX) を、実データ無しに RSS に載せられる。呼び手: 一覧 files.rs:821-823、取り出し files.rs:3066-3068 で ArchiveReader::open を直に呼び、その前にファイルの大きさや 7z のヘッダを見る処理は無い。SR-28 の CappedReader (tar)・SR-33 の zip_open の件数 (zip) は 7z に掛からない。同時本数の門 (一覧 2、取り出し heavy_read 4) は 1 本の量を抑えない。backend の unit に MemoryMax は無い (async-setup.sh の MemoryMax は変換器の 4801 だけ)。7z を開くのは files.rs だけで、アップロード時の自動の解析は無い (要求のときだけ)。remaining.md 39 は sevenz-rust2 が同じプロセスで動くことを挙げるが、量の上限は SR-28 等で付けたとしており、7z のヘッダは対象外なので known ではない。

手で確かめたこと: sevenz-rust2 0.22.2 の reader.rs:379-397 は、圧縮されたヘッダを宣言の大きさまで take().read_to_end で読む (事前には確保しないが、実際に展開した分だけ伸びる)。lzma-rust2 0.20.1 の lz_decoder.rs:46-58 は、辞書を宣言の大きさで try_reserve_exact し、resize で 0 を書く。呼び手は開く前に大きさもヘッダも見ない。high のままにした理由: 数 KB の .7z 1 つと要求 1 本で、root のバックエンドが数 GiB を確保する。置けるのは一般ユーザーと書き込みの共有の受け手 (アカウント不要) で、開くのは共有リンクの受け手でもよい。前回、自分の共有の細工した .db を medium とした SC-7 は、1 要求の重さが CPU と時間だった。こちらは 1 要求でプロセスごと落ちうる。

元の候補: FILES-2

### SD-3 ZIP の流し出しは要求ごとに blocking の thread を 1 本取り、相手が読まなければ blocking_send で止まったまま持ち続け、本数の上限も送信の期限も無いので、公開のフォルダの共有から読まない接続を並べると blocking の pool (512) が尽きる

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/files.rs:2917`、`apps/backend-rs/src/api/files.rs:2922`、`apps/backend-rs/src/api/files.rs:2892`、`apps/backend-rs/src/api/shares.rs:3722`、`apps/backend-rs/src/api/shares.rs:3892`、`apps/backend-rs/src/main.rs:226`
- 既知: SC-2 の型 (同時実行の上限が無い) の横の経路

stream_zip_response は要求ごとに spawn_blocking で ZipWriter を回し、容量 4 の channel に blocking_send する。相手が本文を読まなければ channel が埋まり、その thread は相手が去るまで blocking_send で止まる。この経路には重い読みの門も、同時本数の上限も、書き出しの期限も無い。tokio の blocking の pool は既定の 512 本で、tokio::fs の読み書き (ReaderStream の読みを含む) と spawn_blocking はみな同じ pool を使う。

影響: フォルダの共有リンクの URL を知る人が、ZIP のダウンロードを数百本開いて読まずに置くと、blocking の pool が埋まり、以後の tokio::fs と spawn_blocking (通常のダウンロード・プレビュー・アップロードの一時ファイル・WebDAV の一部・SQLite のプレビューなど) が待ち続ける。バックエンドの Web API の大半が応答しなくなる。

検証: files.rs:2916-2951 stream_zip_response は spawn_blocking (files.rs:2922) で ZipWriter を回し、容量 4 の channel (files.rs:2921) へ 256 KiB ずつ ChannelWriter::send_buf の blocking_send (files.rs:2892) で送る。止まるのは相手が去って channel が閉じたときだけで、期限は無い。heavy_read の門を使うのは files.rs:4224・db.rs:114・shares.rs:2707 の 3 か所だけ (grep で確かめた) で、ZIP の経路は通らない。公開の入口: shares.rs:1726-1728 のルート (public_router、api/mod.rs:1053-1057 で auth_middleware の外) → get_public_share_download (shares.rs:3722-3783、フォルダならアルバム・collect_share_zip の後に build_zip_download_response) と post_public_share_download_selection (shares.rs:3785-3830) → shares.rs:3880-3897 → stream_zip_response。load_public_share のパスワードの検査のほかに、送信元や共有ごとの本数の制限は無い (shares.rs の rate 系はパスワードの失敗の数だけ、shares.rs:3542)。Caddy は global options (async-setup.sh:4007-4021) にも reverse_proxy (async-setup.sh:3947-3955) にも timeouts・max_conns・rate_limit が無く、既定で応答の書き込みの期限が無いので、読まない下流は上流の読みを止めるだけになる。API とワーカーの Runtime は main.rs:756 の既定の Runtime::new (blocking の上限 512、max_blocking_threads の設定は grep で無し)。finder の main.rs:226 は初期設定用のサーバーの Runtime で、行だけ違う (結論は同じ)。TCP と Caddy の緩衝 (数 MB) を超える量のフォルダが要る。 他の領域との重複: SHARE-5 (公開共有の ZIP の blocking_send、同じ根・同じ直し方)。こちらを代表として確かめた。

手で確かめたこと: files.rs:2917-2950 の stream_zip_response は、spawn_blocking の中で ChannelWriter (容量 4 の mpsc) に blocking_send で書く。本数の上限も期限も無く、相手が読まない間は thread が止まったまま残る。呼び手は files.rs:2866 と、公開共有の download の shares.rs:3892。

補足 (SHARE-5 から、同じ根の重複としてまとめた): 根は FILES-3 と同じ: files.rs:2916-2956 stream_zip_response は spawn_blocking の中で ZipWriter を回し、ChannelWriter::send_buf (files.rs:2886-2896) が容量 4 の channel (files.rs:2921) へ blocking_send する。期限は無く、相手が切ったときだけ Err で抜ける。heavy_read の門の外。API の Runtime は main.rs:756 の Runtime::new() (blocking の上限は既定の 512)。代表に足す事実: 公開の入口は 3 つあり、どれも load_public_share と Cookie (パスワード付きのときだけ) だけで届く: shares.rs:3722-3783 get_public_share_download のフォルダの枝 (collect_share_zip、shares.rs:3835-3846 で spawn_blocking、PA-202 の件数と総量の上限だけ)、同じ関数のアルバムの枝 (shares.rs:3759-3774、share_children と get_inode・check_visible をハンドラの中で同期に回してから ZIP、SD-14 の走査も伴う)、shares.rs:3785-3833 post_public_share_download_selection (選択した uuid ごとに resolve_shared_inode_by_uuid と share_relative_path、アルバムでは share_children を項目ごとにもう 1 回)。build_zip_download_response (shares.rs:3880-3898) は空でなければそのまま stream_zip_response。Caddyfile (async-setup.sh:4077-4200) に timeouts・max_conns・rate_limit は無い。

元の候補: FILES-3, SHARE-5

### SD-4 zip_open は中央ディレクトリの件数だけを見て大きさを見ないので、名前・extra・comment の長い項目を並べた zip は 1 回開くだけでファイルの約 3 倍のメモリを取り、門の無い ROM の判定と Gerber の走査から並列に開かせられる

- 攻撃者: 共有リンクの受け手 (書き込みの共有ならアカウント不要) / 一般ユーザー
- 場所: `apps/backend-rs/src/common/zip_open.rs:42-54`、`apps/backend-rs/src/api/files.rs:743`、`apps/backend-rs/src/api/files.rs:853`、`apps/backend-rs/src/api/files.rs:3049`、`apps/backend-rs/src/common/metadata_extractor.rs:201`、`apps/backend-rs/src/api/shares.rs:3939-3951`、`apps/backend-rs/src/api/shares.rs:4072-4175`
- 既知: SR-33 (zip_open) の修正の範囲の外

claim: SR-33 の zip_open (common/zip_open.rs:1-11・42-54) は『1 項目およそ 200 バイトの記録』を前提に件数 (MAX_ENTRIES 20 万、MIN_ENTRY_BYTES 76 バイト/件) だけを断る。zip 8.6.0 は ZipArchive::new で中央ディレクトリを全部読み、項目ごとに名前 (最大 64 KiB)・extra (64 KiB)・comment (64 KiB) を持つ: read.rs:523-525 で 3 つを読み、526-534 で名前と comment を Box<str> に写し、552-556 で file_name・file_name_raw・extra_field を残し、read/zip_archive.rs:51 で file_name_raw.clone() を索引の鍵にする (名前は 3 つ写しがある)。中央ディレクトリはファイルの中にあればよいので、名前の長い項目だけの zip (1 GiB なら 64 KiB の名前を約 1.6 万件) は zip_open の検査を通り、1 回の open でファイルの大きさの約 3 倍を確保する。evidence: 開く所は files.rs:743 (一覧、ARCHIVE_LIST_SLOTS 2 だが SD-1 で外れる)・files.rs:853 (ROM の判定、門なし、files.rs:1785)・files.rs:3049 (取り出し、heavy_read 4 枠、4 本で 12 GiB 相当)・metadata_extractor.rs:201 (Gerber の走査、門なし、rich-metadata の GET ごと)。いずれも公開共有の URL から届く (shares.rs:1754・1758・1738・1770)。共有へのアップロードは 1 ファイル 1 GiB (BODY_LIMIT_FILE)、共有ごと 10 GiB まで。アカウント持ちは FUSE・WebDAV・チャンクでさらに大きいファイルを置ける。backend の unit に MemoryMax は無い。fix の方向: zip_open で中央ディレクトリの大きさ (EOCD の directory size) にも上限を掛け、ROM の判定と Gerber の走査を門に入れる。

影響: 細工した .zip が書き込みの共有にアップロードされるか共有の中にあれば、共有リンクの URL を知る人が ROM の判定などを並べるだけで、1 本あたりファイルの約 3 倍のメモリを取らせてバックエンドを OOM にできる。

検証: 検証役が読み直す途中で見つけた。

手で確かめたこと: zip_open.rs:42-54 の検査は件数と「件数×76 バイト≦大きさ」だけだった。zip 8.6.0 の read.rs:523-556 は項目ごとに名前・拡張欄・注釈を長さどおりに読み、名前と注釈を Box<str> に写して、生の名前と一緒に残す。

補足 (SHARE-V1 から、同じ根の重複としてまとめた): claim: SR-33 の zip_open (common/zip_open.rs:19-55) は MAX_ENTRIES=200_000 と claimed×MIN_ENTRY_BYTES(76)≦size だけを検査し、コメント (zip_open.rs:19『a few tens of MB of zip's records』) は 1 項目を小さな固定の大きさとみている。だが 1 項目の中央の記録は名前・拡張欄・注釈がそれぞれ最大 65535 バイトで、zip 8.6.0 は ZipArchive::new の中で全項目を読み切って保持する。evidence: zip-8.6.0 src/read.rs:523-535 で file_name_raw・extra_field・file_comment_raw を長さどおりに確保し、file_name と file_comment を UTF-8 に直して別に持つ (UTF-8 の旗が無ければ cp437.rs:17-31 で 0x80 以上の 1 バイトを 2〜3 バイトの文字に、旗があれば不正なバイトを U+FFFD の 3 バイトに)。read/zip_archive.rs:47-51 は file_name_raw をもう 1 度複製して IndexMap の鍵にする。中央ディレクトリの大きさの上限はクレートにも無い (spec.rs の central_directory_size は検査に使われない)。したがって名前を長くした記録で中央ディレクトリを埋めた ZIP は、1 回の open でファイルの大きさの約 5 倍 (名前の生 2 回 + 変換後の最大 3 倍) を確保する。共有へのアップロード 1 本は BODY_LIMIT_FILE=1 GiB (api/mod.rs:215)、量の上限は 10 GiB。入口 (どれもファイルの大きさの上限を見ない): /archive/contents (shares.rs:4106-4117 → files.rs:1693-1726 list_archive → files.rs:737-751 list_zip_entries。同時 2 本の枠は SD-1 のとおり切断で外れる。一覧の 1 万件・8 MiB の上限は open の後にしか効かない)、/archive/extract (shares.rs:4072-4104 → files.rs:3049 extract_archive_entry。重い読みの門 4 枠の中だが、札は 1 本の量を抑えないので 4 本で約 20 倍。SD-6 のとおり読まない相手には持ち続けられる)、/rom/detect (shares.rs:4163-4175 → files.rs:1740-1793、門なし、files.rs:853。ROM の拡張子の名前は standard_rom_candidates にもう 1 度複製)、/metadata/rich の .zip (shares.rs:3939-3951 → metadata_extractor.rs:98・199-205、門なし、名前を Vec<String> にもう 1 度複製)。backend のユニットに MemoryMax は無い (async-setup.sh の MemoryMax は変換器の 4801 だけ)。SD-1 (枠の持ち方)・SD-2 (7z のヘッダの展開量)・SD-6 (札の保持)・SD-8 (ROM と rich-metadata に門が無い) とは根が別で、どれを直しても 1 回の open の量は抑えられない。ほかの形式は確かめた: CAB は cab-0.5.0 string.rs:7-23 が名前を 255 バイトで切る、7z の件数は sevenz-rust2 reader.rs:520 の bounded_count でヘッダの大きさに縛られる (ヘッダの展開量は SD-2)、tar は CappedReader の 256 MiB (SR-28)。直し方の方向: zip_open で EOCD の central_directory_size (または名前・拡張欄・注釈の合計) に上限 (数十 MiB) を置き、超える ZIP は開かない。

元の候補: FILES-V1, SHARE-V1

### SD-5 マークダウンの <picture><source srcset> が画像の方針 (チャットの isChatImageSrc・ファイルのプレビューの createAssetResolver) を通らず、チャットの返答・サブエージェントの報告・ツールの本文や .md/ipynb のプレビューを開いただけで、外部と同一オリジンへ画像の GET を出す

- 攻撃者: プロンプトインジェクション
- 場所: `apps/frontend-web/src/components/Markdown/GrowiMarkdownPreview.tsx:97`、`apps/frontend-web/src/components/Markdown/GrowiMarkdownPreview.tsx:752`、`apps/frontend-web/src/components/Markdown/GrowiMarkdownPreview.tsx:867`、`apps/frontend-web/src/components/AIChat/AIChat.tsx:2557`、`apps/frontend-web/src/components/AIChat/ToolTraceView.tsx:237`、`apps/frontend-web/src/components/AIChat/ToolTraceView.tsx:838`
- 既知: SR-6・SC-52・SC-53・SC-67 の修正の横の経路

sanitizeSchema は defaultSchema (hast-util-sanitize 5.0.2) を広げたもので、tagNames に picture と source、attributes に source: ['srcSet'] が残り、protocols に srcSet の制限が無い。rehypeRaw が全呼び手で有効なので、返答の生 HTML の <picture><source srcset=URL><img></picture> がそのまま DOM に入る。画像の方針は img 要素の src だけを見る (MarkdownImage は components の img だけ、urlTransform は html-url-attributes の表で srcSet を含まない)。img に src が無いと MarkdownImage は方針を飛ばして素の <img> を picture の直下に出し、ブラウザは source の srcset を読み込む。

影響: チャット: 文書や検索結果・MCP の返答に仕込まれた指示で、モデルが書いた返答 (サブエージェントの報告・ツールのトレースの本文も) を開くだけで、会話の内容を URL に載せて外部へ送れる (SR-6・SC-52 の修正の抜け)。srcset に /api/... を書けば Cookie 付きの同一オリジンの GET も出る (SC-53 の logout など)。ファイルのプレビュー (.md・ipynb のマークダウンのセル) では、開いた人の IP と時刻が作者に届く (SC-67 の型)。

検証: rehype-sanitize の設定 GrowiMarkdownPreview.tsx:97-140 は defaultSchema を展開して広げるだけで、picture・source を tagNames から外さず attributes.source も上書きしない。hast-util-sanitize@5.0.2 lib/schema.js:62 source: ['srcSet']、tagNames に picture (:182)・source (:191)、protocols は cite/href/longDesc/src だけで、index.js:672-680 safeProtocol は protocols に無い属性を素通しにする。react-markdown@10.1.0 lib/index.js:374-382 の urlTransform は html-url-attributes@3.0.1 の表 (srcSet なし) の属性にだけ掛かるので、ファイルのプレビューの resolveAssetUrl (GrowiMarkdownPreview.tsx:784-790) も srcset を書き換えない。画像の方針は components の img だけ (:752-769): src が空・無しなら allowImageSrc を問わず素の <img> を返し、src が許可されていても picture の中では source の srcset が先に選ばれる (HTML の画像の選び方)。picture・source の components は無い。rehypePlugins [rehypeRaw, rehypeSanitize, rehypeKatex] (:867) は全呼び手で同じ: チャットは AIChat.tsx:2557、ToolTraceView.tsx:237・:838 が allowImageSrc={isChatImageSrc} を渡すだけ。ファイルは TextEditor.tsx:804、IpynbPreview.tsx:103。止める処理を探した: アプリの CSP は async-setup.sh:4027 の script-src・worker-src・object-src・base-uri だけで img-src が無く (:4134-4139 の handle で全ページに付く)、index.html に meta CSP も無い。バックエンドもモデルの返答の HTML を落とさない (ai_chat に該当なし、strip_html_tags は searxng.rs の検索結果だけ)。imagePolicy.ts:65 の srcset の処理は Mermaid の SVG だけ。テスト (imagePolicy.test.tsx・chatImagePolicy.test.tsx) に picture/source の例は無い。ブラウザでは動かしていない。 細部の違い: finder の『srcset に /api/... を書けば SC-53 の logout など』は今は当たらない。/api/auth/logout は POST だけで (api/mod.rs:1003-1006、GET は 405 をテストが見る :2324。auth.rs:1128-1135 は request_is_from_this_site も見る)、api/mod.rs・shares.rs・pages.rs・config.rs・google_oauth.rs・setup.rs の GET のルートに、攻撃者が使える副作用のあるものは無かった (frontchannel-logout は IdP の sid が要る)。severity の根拠は外部送信の方で、SR-6 を high にした理由と同じ。

手で確かめたこと: hast-util-sanitize 5.0.2 の既定の表 (lib/schema.js:62・182・191) は picture・source と source の srcSet を許し、GrowiMarkdownPreview.tsx:97-145 の表はそれを引き継ぐ。react-markdown が urlTransform を呼ぶのは html-url-attributes の属性だけで、srcSet は入っていない。rehype-raw は常に入る (GrowiMarkdownPreview.tsx:867)。

元の候補: FRONT-1

## medium

### SD-6 重い読みの門は全体で 4 枠で、アーカイブの取り出しは相手が読むまで札を持ったまま blocking_send で待ち、期限も送信元ごとの枠も無いので、共有リンクの受け手 1 人が読まない接続 4 本で門を塞げる (solid の rar は読み飛ばしで前の項目を全部展開する)

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/common/heavy_read.rs:20`、`apps/backend-rs/src/common/heavy_read.rs:46`、`apps/backend-rs/src/api/files.rs:4224`、`apps/backend-rs/src/api/files.rs:3013`、`apps/backend-rs/src/api/files.rs:3100`、`apps/backend-rs/src/api/shares.rs:4072`
- 既知: SC-2・SC-7・SC-10 (門の公平さ)

門はプロセス全体の Semaphore (既定 4 枠) で、利用者・送信元・共有ごとの割り当てが無い。取り出しの thread は札を持ったまま ArchiveEntrySink::send の blocking_send で相手を待ち、期限が無い。相手が本文を読まずに接続を開けたままにすれば、札は返らない。また rar の header.skip() は solid の書庫では前の項目を展開して読み飛ばすので、目当ての項目に届くまで sink を見ず、相手が去っても止まらず、読み飛ばしの総量にも上限が無い。

影響: 共有リンクの受け手 1 人が、アーカイブの取り出しを 4 本開いて読まずに置く (または solid の 7z の後ろの項目を 4 本頼む) だけで、全利用者のアーカイブのプレビュー・SQLite のプレビュー・写真の共有の人物の一覧が 10 秒待った末に 503 になり続ける。

検証 (候補との違いあり): heavy_read.rs:20 DEFAULT_SLOTS 4、heavy_read.rs:42-51 はプロセスに 1 つの Semaphore で、送信元・共有・利用者ごとの枠は無い。files.rs:4224-4234 で札を spawn_blocking の閉包に移し、ArchiveEntrySink::send (files.rs:2994-3019) は 64 KiB ずつ容量 8 の channel (files.rs:2976-2977・4229) に blocking_send (files.rs:3013) し、相手が読まなければ止まったまま札を持つ (期限なし。止まるのは channel が閉じたときだけ)。公開の入口は shares.rs:1758-1760 → get_public_share_archive_extract (shares.rs:4072-4104)。Caddy に書き込みの期限は無い (async-setup.sh:4007-4021・3947-3955)。項目が channel と TCP・Caddy の緩衝 (数 MB) より大きければ札は返らない。rar: files.rs:3086-3109 は名前の違う項目に header.skip() を繰り返し、unrar_sys-0.5.8/vendor/unrar/dll.cpp:331-345 は solid の書庫では RAR_SKIP を読み飛ばしでなく展開 (test) として行うので、目当ての項目までの展開量に上限が無く、その間は sink を見ないので相手が去っても止まらない。細部の違い: finder の『solid の 7z の後ろの項目』は成り立たない。sevenz-rust2-0.22.2/src/reader.rs:1870-1886 の for_each_entries は閉包が読まなかった項目を読み捨てず (BoundedReader に Drop の読み捨ては無い、reader.rs:25-49)、後ろの項目は前の項目のバイト列から読まれて CRC で失敗する (前を展開しないので重くはない。代わりに solid の 7z の 2 つ目以降の項目は正しく取り出せない、という機能の不具合。security ではない)。 他の領域との重複: SHARE-6 (重い読みの門の札を読まない接続で握る、同じ根)。こちらを代表として確かめた (rar の solid の読み飛ばしはこちらだけ)。

補足 (SHARE-6 から、同じ根の重複としてまとめた): 根は FILES-4 と同じ: files.rs:4220-4233 get_archive_file_content は heavy_read::enter の札を spawn_blocking の閉包に移し (`let _slot = slot`)、ArchiveEntrySink::send (files.rs:2993-3017) が容量 8 (files.rs:2972) の channel へ 64 KiB ずつ blocking_send する。期限は無く、相手が切ったときだけ抜ける。heavy_read.rs:20-50 は全体で 1 つの Semaphore (既定 4、FS_HEAVY_READ_SLOTS)、10 秒待って 503。代表に足す事実: 公開の入口は shares.rs:4072-4104 get_public_share_archive_extract で、resolve_public_share_target (共有の有効性と Cookie) の後に作成者の headers でそのまま呼ぶ。共有ごと・送信元ごとの札の割り当ては無い。書き込み共有ではリンクを知る人が緩衝 (512 KiB とソケットの緩衝) より大きい項目を持つ zip を自分で置ける (SD-12 の量の上限の内で足りる)。同じ門を使う SQLite のプレビュー (shares.rs:4129-4157 → db.rs) と写真共有の人物の集計 (shares.rs:2707) も塞がる。

元の候補: FILES-4, SHARE-6

### SD-7 共同編集の大きさの検査は 'monaco' の見える文字数だけを数えるので、別の名前の root 型への書き込みや同じ更新の再送でセッションと中継の緩衝 (最大 512 通) にメモリを上限なしに積める

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/editor_collab.rs:347`、`apps/backend-rs/src/api/editor_collab.rs:716`、`apps/backend-rs/src/api/editor_collab.rs:725`、`apps/backend-rs/src/api/editor_collab.rs:752`、`apps/backend-rs/src/api/editor_collab.rs:34`、`apps/backend-rs/src/api/editor_collab.rs:359`、`apps/backend-rs/src/api/editor_collab.rs:588`
- 既知: SC-8 (修正が 'monaco' の文字数だけに掛かった)

SC-8 の修正の check_document_size は `get_or_insert_text("monaco").len()` (Branch::content_len、見える文字の数) と上限を比べる。(1) Yjs の更新は任意の名前の root 型に項目を足せ、yrs は知らない名前の root を受け取ると型を作って統合する。書式の属性は content_len に数えられず、埋め込みは大きさに関係なく 1 と数える。これらに積んだ分は検査を通り、セッションに残り、スナップショットで全員に配られる。(2) 既に当てた更新の再送は yrs では何も変えないので検査を通り、そのまま DocUpdate として broadcast (容量 512) に載る。tokio の broadcast は全受信者が読むまで値を持つので、読まない受信者 (相手が読まずに送信が詰まった接続) が 1 本いれば、最大 512 通 × 16 MiB が残る。保存は current_text だけを書くので、膨らんだ分はファイルに出ず気付かれない。

影響: 自分のテキストファイルの共同編集を開いた一般ユーザーが、別の root 型への書き込みや同じ大きな更新の再送と、読まない接続 1 本の組み合わせで、セッションごとに数 GiB を持たせられる (ファイルを変えればセッションが増える)。Web・WebDAV・FUSE を抱えるバックエンドが OOM で落ちる。同じファイルを開いた他の参加者にも膨らんだスナップショットが送られる。

検証: editor_collab.rs:347-355 check_document_size は get_or_insert_text("monaco").len() (yrs-0.24.0 types/text.rs:160-162 で Branch::content_len、見える文字数) だけを比べる。apply_doc_updates (editor_collab.rs:700-726) は Update::decode_v1 → apply_update の後にこの検査だけを通し、受け取った updates をそのまま event_tx.send する。yrs-0.24.0 block.rs:508-512 は TypePtr::Named の親を store.get_or_create_type で作るので、別の名前の root 型への項目はそのまま doc に残り、検査に数えられない。既に当てた更新の再送は doc を変えずに検査を通り、全文が DocUpdate として broadcast (容量 512、editor_collab.rs:34) に載る。tokio-1.52.3 sync/broadcast.rs:1712-1718 は全受信者が読むまで slot の値を落とさない。handle_editor_socket の select (editor_collab.rs:1243-1344) は send_json_message の await 中は broadcast_rx.recv を呼ばないので、読まない相手の接続 1 本で 512 通が残る。1 通は 16 MiB まで (editor_collab.rs:1369・1442-1443)、受け取りは接続ごとに 10 秒 400 通・約 32 MiB (editor_collab.rs:357-386) で、接続の本数の上限は無い。保存は monaco の文字列だけを書くので膨らんだ分はファイルに出ない。

元の候補: FILES-5

### SD-8 ROM の判定と rich-metadata の再抽出は重い読みの門も同時本数の上限も通らず、要求のたびに zip の中央ディレクトリを読み、抽出が空なら保存しないので同じファイルへの GET ごとに ffprobe・exiftool か zip の走査をやり直す (公開共有からも)

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/files.rs:1740`、`apps/backend-rs/src/api/files.rs:1785`、`apps/backend-rs/src/api/media_meta.rs:451`、`apps/backend-rs/src/api/media_meta.rs:521`、`apps/backend-rs/src/common/metadata_extractor.rs:18`、`apps/backend-rs/src/common/metadata_extractor.rs:98`、`apps/backend-rs/src/api/shares.rs:4163`、`apps/backend-rs/src/api/shares.rs:3939`
- 既知: SC-2 (門の入口の漏れ) / memory の『派生生成はアップロード限定 (リクエスト発火禁止)』

detect_rom_type は門も枠も無く spawn_blocking で zip_open::open (中央ディレクトリを全件読む。上限 20 万件で数十 MB) を回す。get_rich_metadata は写真・動画以外 (音声・zip など) で保存済みの値が無いと、GET のたびに extract_inode_rich_metadata を走らせる。抽出が None (ffprobe の失敗、Gerber でない zip) なら何も保存しないので、同じファイルへの GET が毎回 ffprobe・exiftool (20 秒の期限) か zip の走査を起こす。run_probe は Converter::run で、media_jobs の門 (run_media) も通らない。どちらも公開共有の URL から認証なしで届く。

影響: 共有リンクの URL を知る人が、壊れた音声ファイルや Gerber でない zip の rich-metadata、または大きな zip の ROM の判定を並べて叩くと、変換器の cgroup (pids.max・memory.max) と CPU、blocking の thread を埋め、サムネイル・変換・索引の変換器が待たされる。zip の走査は 1 本ずつ数十 MB をバックエンドの中で確保する。

検証: files.rs:1740-1793 detect_rom_type は check_visible と local_read の後に spawn_blocking(detect_rom_from_zip_path) (files.rs:1785) を枠なしで回し、結果をどこにも残さない。detect_rom_from_zip_path (files.rs:851-) は zip_open::open (zip_open.rs:42-54、件数 20 万まで) で中央ディレクトリを全部読む。media_meta.rs:451-536 get_rich_metadata は media_kind (media_types.rs:238-247、写真の画像と動画だけ) に入らない名前 (音声・zip など) で、保存済みが無ければ extract_inode_rich_metadata (metadata_extractor.rs:218-226 → extract_metadata 51-110) を走らせ、None なら何も保存しない (media_meta.rs:521-535)。ffprobe が失敗する音声、Gerber でない普通の zip (scan_zip_for_gerber、metadata_extractor.rs:199-216 が None) は GET のたびにやり直しになる。run_probe (metadata_extractor.rs:18-30) は Converter::run (converter.rs:1225-1232) で、media_gate を通るのは run_media (converter.rs:1235-1244) だけ。公開の入口は shares.rs:1737-1740 → 3939-3952 (rich-metadata、VisibleInode::for_uid で作成者として) と shares.rs:1769-1772 → 4155-4167 (ROM)。止める処理 (門・キャッシュ・失敗の記録) は見つからなかった。細工した zip での 1 本あたりの量は finder の『数十 MB』より大きくなりうる (SD-4)。

元の候補: FILES-6

### SD-9 PUT files/:uuid の JSON の形は 1 GiB まで丸ごとメモリに読んで String に解析し、チャンクのアップロードはセッションの持ち主を確かめる前に 64 MiB をメモリに読む。どちらも同時本数の上限が無い

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/files.rs:1976`、`apps/backend-rs/src/api/files.rs:1996`、`apps/backend-rs/src/api/upload.rs:489`、`apps/backend-rs/src/api/upload.rs:494`、`apps/backend-rs/src/api/mod.rs:734`
- 既知: SR-88 (方針の表と違うところ) / SC-2 の型

update_file_content は本文を一時ファイルに受けた後、Content-Type が JSON なら std::fs::read で丸ごと読み (最大 BODY_LIMIT_FILE = 1 GiB)、serde で String に解析し、replace_file_contents に渡す。1 要求で 2 GiB 程度を持ち、並列の本数に上限が無い。upload_chunk は `body: Bytes` の取り出しでハンドラの前に最大 64 MiB を読み、その後で ensure_upload_session_owner を見る。前回の型 2 (1 要求の上限はあるが同時の上限が無い) の残り。

影響: 自分のファイルに書ける一般ユーザー (誰でも自分のファイルを持つ) が、1 GiB の JSON の PUT を数本並べるだけでバックエンドのメモリを数 GiB 単位で取り、Web・WebDAV・FUSE のプロセスを OOM にできる。チャンクの方は upload_id を知らなくても 64 MiB ずつ取れる。

検証: files.rs:1976-1990 は上限を BODY_LIMIT_FILE (api/mod.rs:215、1 GiB) にして StagedBody で一時ファイルに受け、files.rs:1993-1999 で JSON なら std::fs::read で全部を Vec に読み、serde_json で UpdateFileRequest (content: String) に解析して replace_file_contents に渡す (1 要求で最大およそ 2 GiB)。write_denial (files.rs:1969-1975) の後なので届くのは書けるファイルを持つ認証済みの利用者 (誰でも自分のファイルを持つ)。prs 10-06:527 は『型 1 ではない』として残したが、remaining.md の確定した制限には無い。upload_chunk (upload.rs:489-495) は引数の `body: Bytes` で、ルートの DefaultBodyLimit (api/mod.rs:732-734、BODY_LIMIT_LARGE_JSON 64 MiB) までをハンドラの前にメモリに読み、ensure_upload_session_owner (upload.rs:497-499) はその後。両ルートとも auth_middleware の内側 (api/mod.rs:441-444・730-735) で、同時本数・利用者ごとの上限は無い。

元の候補: FILES-7

### SD-10 上書きのアップロードは削除の認可 (中身ごと) を本文を読む前に 1 回だけ取り、取り込みの後は名前が同じ inode を指していれば見直さずに delete_name で再帰に消すので、本文を送る間に他人が入れた見えない物や取り消された権限を見ずに消せる

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/upload.rs:929`、`apps/backend-rs/src/api/upload.rs:972`、`apps/backend-rs/src/api/upload.rs:988`、`apps/backend-rs/src/api/upload.rs:60`、`apps/backend-rs/src/api/files.rs:3656`、`apps/backend-rs/src/api/shares.rs:2140`
- 既知: SC-37 (変換の取り込みの直前の見直し) と同じ型

plan_upload_target は本文を読む前に authorize_unlink(…, with_contents=true) で既存の名前の削除を認可する。commit_upload_target は本文の受け取りと取り込みの後、名前が同じ inode を指していれば authorize_unlink を呼び直さずに delete_name で中身ごと再帰に消す。load_writable_parent も本文の前に 1 回だけ。本文の受け取りには期限が無いので、利用者は空 (または見える物だけ) のフォルダへの上書きを始めて本文を細く送り続け、好きな時に終えられる。その間に他人が入れた自分には見えない物 (authorize_unlink なら『見えない物を含む』で断られる)、sticky で消せない物、親や対象の ACL の取り消しは、commit で見直されない。SC-37 は変換の取り込みの直前に書き込み権を聞くよう直したが、アップロードの取り込みには同じ見直しが無い。

影響: 共有のフォルダに自分のフォルダを持つ利用者が、そこへの上書きのアップロードを先に始めておけば、後で他人がそのフォルダに入れた (自分には見えない) ファイルも、自分の書き込み権が取り消された後でも、本文を送り終えた時点で中身ごと消せる。書き込み権の取り消し後の書き込みも通る。

検証 (候補との違いあり): 単発のアップロード: upload.rs:62 load_writable_parent → upload.rs:72 plan_upload_target (upload.rs:929-950) → authorize_replacing (upload.rs:952-966) が authorize_unlink(with_contents=true) を本文 (upload.rs:103-135) の前に呼ぶ。authorize_unlink (util.rs:318-362) は対象の check_visible と may_take_name_out (sticky) を見て、フォルダなら readdir で全子孫を辿り、見えない子があれば『The folder contains items you cannot see』で断る。commit_upload_target (upload.rs:972-1002) は upload.rs:986-991 で `current != *existing` のときだけ authorize_replacing を呼び直し、同じ inode なら無条件に files.rs:3656-3705 delete_name を呼ぶ。delete_name は readdir の全項目を認可なしに再帰で消す (files.rs:3670-3675)。本文の受け取りに期限は無く (Caddy に timeouts なし)、その間の子孫の追加・ACL の変更・親の書き込み権の取り消しは commit で見直されない。同じ順は公開共有のアップロード (shares.rs:2136-2145 で作成者として plan → shares.rs:2267 commit) にもある。チャンクは upload_finish (upload.rs:578・586 → 644) で plan するので、窓は結合と取り込みの間だけ。細部の違い: finder の『StagedBody の経路も同じ順』は当たらない (plan/commit を呼ぶのは upload.rs:72・187・586・644 と shares.rs:2143・2267 だけ。StagedBody の PUT は中身の差し替えで再帰の削除は無い)。

元の候補: FILES-11

### SD-11 共同編集のセッションは 1 ファイル 8 MiB までだが本数と合計に上限が無く、upgrade の要求だけで作られて誰も入らなくても 120 秒残るので、多くのファイルに向けて投げ続ければメモリを積める

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/editor_collab.rs:439`、`apps/backend-rs/src/api/editor_collab.rs:406`、`apps/backend-rs/src/api/editor_collab.rs:465`、`apps/backend-rs/src/api/editor_collab.rs:33`、`apps/backend-rs/src/api/editor_collab.rs:1404`
- 既知: SC-8 (大きさは 1 セッションごとにしか見ていない)

websocket_events は upgrade の前に open_session を呼び、ファイルを丸ごと読み (load_text_content、上限 8 MiB)、Y.Doc と saved_text を作ってマネージャに入れ、誰も入らなくても SESSION_GRACE (120 秒) 残す。大きさの上限は 1 セッションごとで、利用者ごと・全体のセッションの数や合計の大きさの上限は無い。接続をすぐ切っても、セッションは残る。

影響: 一般ユーザーが、8 MiB 近いテキストを数百〜数千に複製し、それぞれに WebSocket の upgrade を送って切るだけで、1 本あたり数十 MiB (文字列・Y.Doc・保存済みの写し) を 120 秒ずつバックエンドに持たせ続け、OOM に追い込める。

検証: websocket_events (editor_collab.rs:1371-1407) は collab_denial の後、upgrade の前に open_session (editor_collab.rs:439-462) を呼ぶ。open_session は load_text_content (editor_collab.rs:405-432、8 MiB まで tokio::fs::read で全部) → CollabSession::new (editor_collab.rs:562-578、Y.Doc に全文を挿入し saved_text にも同じ String) → sessions に insert → schedule_idle_cleanup(…, 0)。schedule_idle_cleanup (editor_collab.rs:466-482) は grace (SESSION_GRACE 120 秒、editor_collab.rs:33) の後に、誰も入っていなければ消すだけ。セッションの数・利用者ごとの数・合計の大きさを見る所は無い (grep で sessions への insert は open_session の 1 か所)。鍵は file_uuid なので、ハードリンクでは増えず、別のファイルが要る (batch_copy で自分のファイルを複製できる)。ルートは auth_middleware と require_same_origin の内側 (api/mod.rs:445-451) で、届くのは書けて読めるファイルを持つ認証済みの利用者。

元の候補: FILES-12

### SD-12 書き込み共有のフォルダの作成は SC-40 の量・件数の上限にも空きの下限にも数えられず、深さの上限も無いので、受け手は件数と inode_paths の長さ (深さの 2 乗) で DB とディスクを育て、深い木の改名で唯一の書き込みの接続を長く握らせられる

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/shares.rs:1984-2009`、`apps/backend-rs/src/api/files.rs:3120-3215`、`apps/backend-rs/src/stores/migrations/0001_init.sql:73-77`、`apps/backend-rs/src/stores/metadata_store_sqlite.rs:1017-1031`
- 既知: SC-40 (横の経路)

SC-40 で書き込み共有のアップロードには share_upload_usage の量と件数の上限と DiskFloor を掛けたが、同じ共有の POST /directories (create_public_share_directory → files::create_directory) はどちらも通らない。1 要求は 1 MiB 以下の JSON で、回数・件数・深さの上限が無い。inode_paths は 1 行に全パスを主キーとして持つので、名前 255 バイトのフォルダを入れ子に N 段作ると行の長さが段ごとに伸び、合計は N の 2 乗に比例する。上の段の名前を変える (rename_public_share_path) と、部分木の全行を 1 つの書き込みのトランザクションで書き直す。

影響: 書き込み共有のリンクを知る人 (漏れれば誰でも) が、量の上限 (既定 10 GiB / 1 万件) の外で、メタデータの DB とディスクを膨らませ、深い木の改名で唯一の書き込みの接続を長く握らせられる。共有を消しても作ったフォルダは残る。

検証: shares.rs:1984-2009 create_public_share_directory は validate_component_name (names.rs:30 の 1 成分 255 バイトだけ) と ensure_share_writable_dir の後、files::create_directory を作成者の名で呼ぶ。share_uploads (usage・reserve) も DiskFloor も見ない (DiskFloor::enter の呼び手は upload.rs:77・511・1046・1270 と shares.rs:2158 のアップロードだけ: grep)。files.rs:3120-3230 create_directory に件数・深さ・パスの長さの検査は無い (PATH_MAX・深さの定数は backend の作成の経路に無い: grep。files.rs:1394 RELATIVE_PATH_MAX_STEPS は相対パスの解決の段数で、作成の深さではない)。0001_init.sql:73-77 inode_paths は全パスを主キー (WITHOUT ROWID) に持つ。metadata_store_sqlite.rs:1017-1023 の改名は部分木の全行を 1 文の UPDATE で書き直し、files.rs:3943- rename_file → rename_entry は spawn_blocking を通らず async のハンドラで同期に走る。prs 10-07 の SC-40 の節は『Web の受け取りの全部に掛けた』とするが、フォルダの作成は含まれない。公開ルートに送信元ごとの回数の上限は無い (Caddyfile にも rate_limit なし、async-setup.sh:4077-4200)。SC-41 の層は Cookie の有る別オリジンだけを止めるので、リンクを知る人が直接送るのは止めない。

severity の見直し (low → medium): 書き込み可の共有 (作成者が明示的に開いたもの) が前提。ディスクを埋めるだけなら SC-40 (low) と同じ型だが、空きの下限 (DiskFloor) も件数の上限も外れ、深い木の改名は 1 要求で唯一の書き込みの接続と tokio の作業スレッドを長く握れるので、リンクだけで全体の書き込みを止める DoS として medium に上げた (前提つきの未認証の DoS)

元の候補: SHARE-2

### SD-13 共有・公開ページのパスワードの試行の上限はリンク全体の予算 (5 分 200 回) を正しいパスワードの確認の前に見るので、20 個の送信元 (IPv6 なら 1 つの /64 の中で足りる) から外し続けるだけで、そのリンクの解錠を正しい閲覧者を含む全員から締め出せる

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/shares.rs:3540-3555`、`apps/backend-rs/src/api/pages.rs:600-615`、`apps/backend-rs/src/api/util.rs:796-812`、`apps/backend-rs/src/api/util.rs:625-635`、`apps/backend-rs/src/common/util.rs:24-29`

verify_public_share と verify_public_page は password_rate_limited_for で、送信元ごと (10 回/5 分) とリンクごと (200 回/5 分) の予算を、パスワードを確かめる前に見る。送信元の鍵は client_ip の文字列そのまま (IPv6 も /128) で、プレフィックスでまとめない。リンクの予算は失敗だけで増え、成功では送信元の鍵だけを消す。したがって 20 個のアドレスから 10 回ずつ外せばリンクの予算が尽き、窓 (5 分) の間は正しいパスワードを持つ人も 429 になる。くり返せば締め出しは続く。逆に推測の速さはリンクの予算 (1 日約 5.7 万回) で決まり、送信元の予算は IPv6 の利用者には効かない。

影響: パスワード付きの共有・公開ページの URL を知る未認証の人が、そのリンクを新しく開く正しい閲覧者の解錠を止め続けられる (解錠済みの Cookie を持つ人は影響なし)。短いパスワードは、IPv6 のアドレスを替えながらリンクの予算いっぱい (5 分 200 回) で推測できる。

検証: shares.rs:3538-3555 verify_public_share・pages.rs:600-615 verify_public_page は、password_rate_limited_for (util.rs:806-812) が Some なら verify_password の前に 429 を返す。password_rate_limited_for は client の鍵 (10 回) の次に link の鍵 (common/util.rs:28 PASSWORD_MAX_ATTEMPTS_PER_LINK=200、窓 300 秒) を見るので、link の予算が尽きると正しいパスワードを持つ新しい送信元も確かめられずに 429。失敗は link と client の両方に数え (shares.rs:3549-3550)、成功は client の鍵だけを消す (3553) ので、link の予算は成功で戻らない。common/util.rs:25-27 のコメントは『見知らぬ人がリンクを叩いても本当の閲覧者を締め出せない』を意図するが、client の鍵は util.rs:796-804 で `{scope}:{link}:{client_ip}` (client_ip は util.rs:555-561 の resolve_client_address の値そのまま、util.rs:625-635 は 64 文字で切るだけで IPv6 のプレフィックスにまとめない) なので、10 回 × 20 個の送信元で尽きる。Caddy は PROXY protocol の本当の送信元を渡す (async-setup.sh:4006-4020) ので、別々のアドレスは別々の鍵になる (SC-31 の後も送信元の数え方は変わらない)。止める処理: 解錠済みの Cookie は ensure_share_cookie (shares.rs:899-922) が予算を見ずに通すので、解錠済みの人は影響を受けない。窓は link の鍵の最初の失敗から 300 秒で、尽きた後は窓の終わりまで続き、繰り返せば締め出しは続く。

severity の見直し (low → medium): 推測の速さの側は SC-31 (low) と同じ型だが、締め出しの側は URL を知る未認証の人がパスワード付きのリンクの新しい解錠を全員から止め続けられる可用性の欠陥で、common.md の『影響が限られる DoS』に当たるので medium に上げた (サービス全体ではないので high ではない)

元の候補: SHARE-4

### SD-14 アルバムの共有は要求のたびに (パスワードの確認の前にも) アルバムの全写真を 1 枚ずつ同期の SQLite で引き直し、tokio の作業スレッドの上で走らせるので、大きなアルバムの共有のトークンだけで Web API 全体を詰まらせられる (SC-10 の横の経路)

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/shares.rs:1075-1115`、`apps/backend-rs/src/api/shares.rs:996-1036`、`apps/backend-rs/src/api/shares.rs:1117-1125`、`apps/backend-rs/src/api/shares.rs:1214-1224`、`apps/backend-rs/src/api/shares.rs:1581-1615`
- 既知: SC-10 の横の経路 (要求ごとに共有の全写真を引く・ワーカーの上の同期の SQLite)

load_public_share はアルバムの共有なら build_album_share_inode を呼び、合計の大きさのために album_share_entries でアルバムの全写真について get_asset・get_inode・check_visible・asset_index_visible_for_user (利用者の索引の設定を毎回引く) を同期で回す。公開ルートのほぼ全部 (info・/share/<token>・content・thumbnail・preview・download・metadata・WOPI のトークン) が load_public_share を通り、?uuid= の解決 (ensure_under_share_root) と share_lookup はさらに share_children で同じ走査をもう 1 回する。どれも async のハンドラから spawn_blocking なしで呼ばれ、件数の上限・キャッシュ・門・回数の制限が無い。info と /share/<token> は Cookie を見ずに load_public_share(None) を呼ぶので、パスワード付きのアルバムでもトークンだけで走る。

影響: 大きなアルバムの共有のトークンを知る人 (パスワードを知らなくても) が、少数の並列の要求で tokio のワーカーを同期の問い合わせでふさぎ、全利用者の Web API を遅らせ・止められる。普通の閲覧でもサムネイル 1 枚ごとに全写真を 2 回引くので、ギャラリーを開くだけで写真の数の 2 乗の問い合わせになる。

検証: shares.rs:1117-1125 load_public_share はアルバムなら build_album_share_inode (1075-1115) を呼び、1107-1109 で合計の大きさのために album_share_entries (996-1035) を回す。写真ごとに photo_store.get_asset・metadata.get_inode・check_visible (util.rs:191-211)・asset_index_visible_for_user (photo_store/settings.rs:123-130 が get_user_index_settings (settings.rs:8-) を毎回引き、設定の行・ディレクトリの規則 (inode_paths の副問い合わせ付き) などを読む) を同期で呼ぶ。spawn_blocking も門も、件数の上限・キャッシュも無い (アルバムの写真の数の上限も grep で見つからない)。呼び手: get_public_share_info (shares.rs:1581-1596) と serve_public_share_page (1598-1615) は load_public_share(None) で Cookie を見ずに走る (パスワード付きでもトークンだけで届く)。resolve_public_share_target (1491-1516) を通る content・thumbnail (3925-3937)・metadata・archive・sqlite・rom も load_public_share で 1 回、?uuid= の所属 (ensure_under_share_root、1209-1216) と ?path= の share_lookup (1058-1073) で share_children → album_share_entries をもう 1 回。download のアルバムの枝 (3759-3774) も同じ。SD-29 (複数バックエンドで顔のクラスタの一覧が asset_gate を作り直す) と SD-77 (アルバムの共有の作成のロック) とは入口も根も別で重複ではない。SC-10 (medium) の修正は人物の集計だけを 1 本の SQL・spawn_blocking・門に移した。

元の候補: SHARE-7

### SD-15 変換器の uid (3,000,000〜3,004,095) が上限の無い directory_uid_allowed に入る。バックエンドから fork される変換器はマウント名前空間を分けないので、乗っ取られると /mnt/rag (FUSE) で ACL の `*` を得る (SR-61 の退行)。仲介 (rag-convert@) の経路は既定ではマウントの親が隠れて届かない

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/backend-rs/src/common/directory_accounts.rs:30`、`apps/backend-rs/src/common/directory_accounts.rs:34`、`apps/backend-rs/src/vfs/def.rs:694`、`apps/backend-rs/src/common/converter.rs:87`、`apps/backend-rs/src/common/converter.rs:473`、`async-setup.sh:4620`
- 既知: SR-61・SC-12。prs security-review-fixes-2026-10-06 の「気づいた別の問題」(ほかのローカルの利用者が FUSE の `*` を読む) の残り: SR-61 で 1000 番台のサービス利用者は外れたが、10000 以上の非ディレクトリ uid が残った

SR-61 で FUSE の `*` は directory_uid_allowed(uid) の uid にだけ効くようにした。ところが directory_uid_allowed は `uid >= start` (既定 10000) と overflow id を見るだけで上限が無い。SC-12 で入った変換器の uid は 3,000,000〜3,004,095 で、この範囲に入る。変換器はバックエンド (root、マウント名前空間なし) から fork し、ネットワーク名前空間だけを分けるので、FUSE のマウント (/mnt/rag、0755、allow_other) がそのまま見える。FUSE の各判定 (is_visible・check_acl・sees_only_through_descendants) は wildcard_applies(req.uid()) を通るので、変換器の uid は「アプリの利用者」として `*` の Read / Write / ゴーストの可視性を得る。systemd の DynamicUser (61184〜65519) も同じく範囲に入る (rag-convert@ は /mnt の親を隠すが、隠せない FS_MOUNT_POINT のときは見える)。

影響: 変換器 (ffmpeg・ImageMagick・exiftool など) を細工したファイルで乗っ取ると、その uid で /mnt/rag を通り、全利用者の `*` に Read のあるファイルを読み、`*` に Write のあるフォルダに書ける (作ったファイルの所有者は 3,000,xxx で、4096 件の一巡後に同じ uid の別の変換器のものになる)。共有リンクのアップロード (アカウントの無い人) から変換が走る場合、未認証からアプリの利用者全員向けのファイルに届く。SC-12 の『変換器ごとに uid を分けて閉じ込める』が FUSE の側で破れている。

検証: uid の判定: directory_accounts.rs:34-35 は `uid != 0 && uid >= start && !matches!(uid, 65_534|65_535|4_294_967_294|u32::MAX)` で上限が無い (start は AUTHENTIK_LDAP_UID_START、既定 10000、20-25)。converter.rs:87-88 の BASE=3_000_000・COUNT=4096 は常にこの範囲に入る。FUSE の側: vfs/def.rs:694-696 wildcard_applies = directory_uid_allowed を、703 is_visible・724-726 sees_only_through_descendants・805-820 check_acl が使い、common/inode.rs:240・286 で `*` を数える。Caller は req.uid() をそのまま持ち (def.rs:69-72)、fuse.rs のディスパッチにも uid の絞り込みは無い。lookup・getattr・access (attr.rs:12-140)・opendir (dir.rs:13-58) は全部この判定。main.rs:929-930 は AllowOther だけで default_permissions が無いので、カーネルはモードを見ずに全部ここへ渡す。管理者にはならない: is_admin_uid (def.rs:674-683) はセッションの集合・getpwuid のグループ・no_auth の 1 uid だけで、プールの uid にはアカウントが無い。
直接 fork の経路 (Converter): Workspace::create (converter.rs:605-613) が UidLease::take → as_run_uid でプールの uid を使う。pool_is_mapped (102-125) が偽なら rag-convert (システムの uid、範囲外) に戻るが、prs security-review-fixes-2026-10-07.md の SC-12 の節に『dev (LXD、idmap 0〜1e9) では写っている』とあり、テスト a_converter_runs_as_the_converter_user も root ではプールの uid を確かめている。enter (converter.rs:473-507) は cgroup・rlimit・setns(CLONE_NEWNET)・setgroups/setres[ug]id・NO_NEW_PRIVS だけ。CLONE_NEWNS・chroot・pivot_root・landlock・seccomp は backend-rs の中に無い (grep)。rag-backend.service (async-setup.sh:4626-4648) には ProtectSystem・InaccessiblePaths・TemporaryFileSystem・PrivateMounts が無く、4620 のコメントのとおりマウント名前空間を持たない。AppArmor の設定も無い (grep)。よって変換器はホストのマウント表をそのまま見て、0755 の /mnt/rag (ExecStartPre の umask 022) に入れる。
仲介の経路 (rag-convert@): DynamicUser の uid (61184〜65519) も範囲に入るが、ユニット (async-setup.sh:4757-4805) は ${hide} (4543 の ai_unit_hide_lines、4465-4483) で TemporaryFileSystem=<FS_MOUNT_POINT の親>:ro を持ち、データディレクトリも TemporaryFileSystem で空にする。既定の /mnt/rag には届かない。unit_may_hide (4385-4393) が断る親 (/、/run、/opt/rag-system など) にマウントした構成だけ、警告を出したうえで見える (管理者の設定)。
他の領域の AUTH-4・CONVERT-6 は同じ欠陥 (同じ根の重複)。SD-61・SD-21 も『バックエンドの変換器にマウント名前空間が無い』根を共有する。

補足 (AUTH-4 から、同じ根の重複としてまとめた): 根は STORAGE-1 と同じ: directory_uid_allowed_from (common/directory_accounts.rs:34-36) は `uid != 0 && uid >= start` と overflow の id だけで上限が無く、CONVERTER_UID_BASE=3_000_000・COUNT=4096 (common/converter.rs:87-88) が範囲に入り、vfs/def.rs:694-696 wildcard_applies がそれを `*` の対象にする。コードの事実は読み直して一致した。AUTH-4 にだけある事実: (1) converter.rs:80-86 のコメントは『they sit above the directory's users and groups』と、UID と GID の開始値 (SC-32 で GID は 2,000,000 から) より上にあることを安全の根拠にしているが、directory_uid_allowed は下限しか見ないので、上にあることがそのまま『利用者』の側に入る理由になっている。(2) `*` に Write のあるフォルダに変換器の uid で作ったファイルは、所有者が誰のアカウントでもない uid になり、FUSE の監査の記録もその uid になる (4096 個を一巡すると別の変換の uid と重なる)。STORAGE-1 の検証の側で確かめること。

補足 (CONVERT-6 から、同じ根の重複としてまとめた): 根は STORAGE-1 と同じ: common/directory_accounts.rs:34-36 は uid >= start で上限が無く、common/converter.rs:87-88 のプールの uid がそこに入り、vfs/def.rs:694-696 wildcard_applies を通る。converter.rs:473-507 enter は cgroup・rlimit・setns(CLONE_NEWNET)・降格・NO_NEW_PRIVS だけで CLONE_NEWNS は無く、/mnt/rag がそのまま見える。CONVERT-6 にしか無い事実: (1) yt-dlp は Converter::with_network (ai_chat/util.rs:416-421) で、converter.rs:533-535 の通り network=true なら空の netns に入らないまま同じプールの uid で動く。この変換器 (と yt-dlp が起こす後処理、SD-20) は FUSE の `*` で読んだ物を、--proxy を使わずに外やループバック・LAN に直接送れる。STORAGE-1 の影響の『読み書き』に『外への持ち出し』が足される。(2) rag-convert@ の DynamicUser (61184〜65519) も範囲に入るが、そのユニットは ${hide} の TemporaryFileSystem で FUSE の親を隠す (async-setup.sh:4804-4805、ai_unit_hide_lines 4466-4475)。隠せない FS_MOUNT_POINT は警告だけ。severity は STORAGE-1 と同じ medium (パーサの欠陥が前提) でよい。

元の候補: STORAGE-1, AUTH-4, CONVERT-6

### SD-16 変換の仲介のソケットは誰でも繋げ、相手の確認が要求を読み切った後で、読みの期限も 1 回の read ごとなので、ローカルの任意の利用者が 32 本の接続を (1 本 4 時間ずつ、繋ぎ直しで続けて) 握り、索引と文字起こしの変換を全部止められる

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `async-setup.sh:4755`、`async-setup.sh:4756`、`apps/backend-rs/src/common/convert_broker.rs:399`、`apps/backend-rs/src/common/convert_broker.rs:402`、`apps/backend-rs/src/common/convert_broker.rs:160`、`apps/backend-rs/src/common/convert_broker.rs:405`、`apps/backend-rs/src/workers/rag_index_worker/units.rs:864`

rag-convert.socket は SocketMode=0666・MaxConnections=32 で、接続ごとに rag-convert@ が起動する。serve は SO_PEERCRED の確認 (405) より前に recv_with_fds で要求を全部読む (403)。その期限 REQUEST_WAIT は set_read_timeout (SO_RCVTIMEO) なので read 1 回ごとに 30 秒で、全体の期限ではない。長さの欄は最大 1 MiB を名乗れ、read_exact は数バイトずつ届けば待ち続ける。よって rag-index・rag-ai でない相手も、29 秒ごとに 1 バイト送るだけで接続を 1 本ずつ無期限に握れる。32 本で systemd は新しい接続を受けてすぐ閉じる (Too many incoming connections)。

影響: 索引ワーカーの pdftotext・soffice・ffmpeg・ffprobe と whisper の ffmpeg が全部失敗し、全利用者の文書・動画・音声の索引と文字起こしが止まる。文書の抽出の失敗は名前だけの索引として完了扱いになり (units.rs:864-873 build_path_only_unit)、その間に来た文書は再索引まで本文が検索に載らない。パーサの乗っ取り (medium の前提) を得たバックエンドの変換器や、任意のローカルの利用者から起こせる。

検証 (候補との違いあり): 主張どおり。async-setup.sh:4753-4756 は ListenStream=/run/rag-convert.sock・Accept=yes・SocketMode=0666・MaxConnections=32 で、SocketUser/SocketGroup・MaxConnectionsPerSource は無い (4733-4745 のコメントは『誰でも繋げる。実行が相手を確かめる』と意図して開けているが、枠の占有は考えていない。plan/done/index-worker-converter-broker-2026-10-09.md の段 4 も同じ判断)。convert_broker.rs:402 set_read_timeout(REQUEST_WAIT=30 秒, 62) は SO_RCVTIMEO で read ごと、403 recv_with_fds は 173 recvmsg (4 バイトの iov) の後 200・206 read_exact で長さの残りと本文 (≤1 MiB, 202) を読み、read_exact は 1 バイトずつ届けば待ち続ける。405-407 の peer_uid と clients の照合はその後。bin/rag_convert_run.rs:34-55 も前に何も挟まない。違い: rag-convert@.service に RuntimeMaxSec=4h (async-setup.sh:4802) があるので 1 本は最長 4 時間で終わる。無期限ではなく、空いた枠を繋ぎ直しで取り続ける形になる (正規の索引ワーカーと取り合いになるが、相手は 32 本を常に満たすだけでよい)。クライアントは接続の閉じを 'ended the run without saying how' (convert_broker.rs:616-617・677) で失敗にし、再試行は無い。文書の抽出 (documents.rs:291-300 pdf_text、321-338 soffice_text) の失敗は extraction_result (247-279) で text 空になり、units.rs:857-873 build_document_units が build_path_only_unit を返す。ingestion.rs:887-891 はそれを成功の units として扱い、path_only の再試行の仕組みは grep で 0 件なので、その間の文書は再索引か更新まで名前だけで載る。/run/rag-convert.sock はパスのソケットなので空の netns のバックエンドの変換器 (プールの uid) からも届く。

補足 (DEPLOY-6 から、同じ根の重複としてまとめた): async-setup.sh:4753-4756 (ListenStream=/run/rag-convert.sock・Accept=yes・SocketMode=0666・MaxConnections=32)、convert_broker.rs:402-406 (set_read_timeout(REQUEST_WAIT) → recv_with_fds → peer_uid の順) で CONVERT-1 と同じ事実。DEPLOY-6 にだけある事実: rag-convert@ に RuntimeMaxSec=4h (async-setup.sh:4802) があるので 1 本の握りは 4 時間で切られるが、繋ぎ直せば続くので止められる時間に上限は無い。接続を 1 本受けるたびに一時の rag-convert@ (DynamicUser・名前空間つき) が起動するので systemd の負荷にもなる。ソケットは DEV_MODE でないときだけ有効にする (4857-4860) ので dev には無い。

元の候補: CONVERT-1, DEPLOY-6

### SD-17 whisper-server の鍵代わりの起動ごとの経路はコマンドライン引数で渡り、ホストの /proc に hidepid が無いので別の uid からも /proc/<pid>/cmdline で読め、ループバックに届く者は <経路>/load で任意のパスのモデルを読ませて落とす・差し替えることができる (SC-16 の守りは同じ uid でなく全 uid に効いていない)

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `apps/backend-rs/src/workers/rag_index_worker/whisper.rs:325`、`apps/backend-rs/src/workers/rag_index_worker/whisper.rs:331`、`apps/backend-rs/src/workers/whisper_service.rs:97`、`async-setup.sh:4454`
- 既知: SC-16

SC-16 は whisper-server に鍵が無いので、起動ごとの乱数の --request-path を『鍵の代わり』にした (whisper.rs:325-342 のコメント『the path does what a key would, for whoever cannot read the child's command line』)。prs は『経路は子のコマンドラインに出るので、同じ uid のプロセスからは見える』とするが、/proc/<pid>/cmdline は hidepid の無い /proc では全利用者が読める。ProtectProc=invisible は rag-index・rag-ai のユニットの中の /proc にだけ効き、外の利用者から子が隠れるわけではない。よって 127.0.0.1 に繋げるローカルの利用者は経路を読み、<経路>/load にサーバー側のパスを渡して whisper-server にモデルを読み直させられる。

影響: (1) 存在するがモデルでないパスを渡すと whisper-server が終わり、索引と文字起こしの音声が失敗する。(2) 別のモデルに差し替えると、以後の全利用者の文字起こしが変わる (索引の改ざん)。(3) rag-index から読める場所 (ProtectHome が無いので /home の下、/dev/shm など) に置いた細工した GGML を読ませると、ggml のローダ (C/C++) に欠陥があれば rag-index で任意のコード実行になり、索引中の他人の文書の写し (data/tmp/index) に届く (パーサの欠陥が前提なので medium)。

検証: rag_index_worker/whisper.rs:325-348 で route = 乱数 UUID を --request-path の引数に置き、336 で 127.0.0.1 に待たせる。workers/whisper_service.rs:97・197 も同じ start_server (rag-ai)。/proc/<pid>/cmdline は 0444 で ptrace の検査が無く、forbid_inspection (common/process.rs:45-54 の PR_SET_DUMPABLE 0) は親のワーカーだけで、cmdline には効かない。ProtectProc=invisible (async-setup.sh:4454 ai_unit_sandbox_lines) はユニットの中で作る procfs の見え方を変えるだけで、ホストの /proc から rag-index・rag-ai のプロセスは隠れない。リポジトリに hidepid・subset=pid の指定は 0 件 (grep)。nft はOllama のポートだけを uid で絞る (async-setup.sh:4507-4512)。上流: native-stack/native/whisper.cpp (1.9.1) の examples/server/server.cpp:1163 は request_path + "/load" を持ち、form の model のパスを is_file_exist の後 whisper_init_from_file_with_params で開き、失敗すると exit(1) (1190-1193)。prebuilt の whisper-server (whisper.cpp-rocm/v1.8.4/vulkan・whisper.cpp/v1.9.1/cpu・cuda13.2) にも strings で '/load' と 'model init  failed, no model loaded must exit' がある。prs/security-review-fixes-2026-10-07.md:384 の『経路は同じ uid のプロセスからは見える』は誤りで、全 uid から見える。届く者: ホストの netns と /proc を見るもの (ローカルの利用者、caddy・ollama、setpriv で起こす rag-mcp の MCP サーバー、ネットワークを持つ yt-dlp の変換器 = SD-20)。空の netns のバックエンドの変換器は 127.0.0.1 に届かない。rag-ai の他のサービスは ProtectProc で rag-index の子が見えない。listener_belongs_to (185-196) は答える側の取り違えだけを閉じる。

元の候補: CONVERT-2

### SD-18 変換ジョブの ffmpeg (execute_ffmpeg) は common::process を通らず、stderr を read_to_string で上限なしに、stdout を lines() で 1 行の上限なしに読むので、乗っ取られた ffmpeg が root のバックエンドのメモリを食い潰せる (SC-14 の横の経路)

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/backend-rs/src/workers/ffmpeg_worker.rs:739`、`apps/backend-rs/src/workers/ffmpeg_worker.rs:749`、`apps/backend-rs/src/workers/ffmpeg_worker.rs:753`、`apps/backend-rs/src/workers/ffmpeg_worker.rs:756`
- 既知: SC-14

SC-14 は変換器の stdout に上限 (256 MiB)、stderr に末尾 64 KiB を付け、進捗の 1 行を 4 KiB で切る for_each_line を作った。しかし変換ツールの ffmpeg (execute_ffmpeg) は common::process の走らせ方を通らず into_command で自分で spawn し、stderr を read_to_string で全部 String に読み (749)、stdout (-progress pipe:1) を BufReader::lines() で読む (753-756)。lines() は改行の来ない行を伸びるだけ保持する (process.rs:114-117 が直した型そのもの)。期限も無い。

影響: パーサの欠陥で乗っ取った ffmpeg が stderr か改行の無い stdout を流し続けると、root のバックエンドのメモリが尽き、Web・FUSE・WebDAV を含む全体が落ちる (OOM)。乗っ取りが無くても、エラーを大量に出す壊れた動画で stderr が大きく膨らみうる。

検証: workers/ffmpeg_worker.rs:739-743 into_command → tokio Command::from → spawn (process_group も run_capped も無い。common/converter.rs:1201-1212 into_command は Command を返すだけ)。745-751 stderr を read_to_string で全部 String に。753-776 BufReader::lines() の next_line は改行が来るまで伸びる。781-788 child.wait() に期限は無い。prs/security-review-fixes-2026-10-07.md:370 の SC-14 の『どこ』は common/process.rs・converter.rs・thumbnail.rs・ai_chat/util.rs・image_upscale_worker.rs で、ffmpeg_worker.rs は入っていない。加えて、変換の本体の引数には -loglevel が無く (621 の -v error は get_duration の ffprobe だけ、941・1002 は試験用)、-nostats も無いので、乗っ取りが無くても info の水準のログと統計の行が変換の長さに比例して溜まる (使うのは 857-866 の最後の 1 行だけ)。rag-backend のユニットに MemoryMax は無い (async-setup.sh の MemoryMax は rag-convert@ の 4801 だけ)。

元の候補: CONVERT-3

### SD-19 変換ジョブには期限も利用者ごとの数の上限も無く、媒体の枠で最優先なので、認証済みの 1 人が長い変換を枠の数だけ積むと、全員のサムネイル・プレビュー・索引の抽出が止まる

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/workers/ffmpeg_worker.rs:234`、`apps/backend-rs/src/workers/ffmpeg_worker.rs:87`、`apps/backend-rs/src/workers/media_jobs.rs:7`、`apps/backend-rs/src/workers/media_jobs.rs:197`、`apps/backend-rs/src/api/convert.rs:170`

start_job は利用者ごとの同時数・待ち数を数えずにジョブを積み、各ジョブは媒体の枠 (コア数の半分、2〜8) を ConvertMedia / ConvertImage の級で取る。この 2 級はサムネイル・プレビュー・索引より常に先に枠を得る。execute_ffmpeg には期限が無く (取り消しは持ち主か管理者だけ)、枠は ffmpeg が終わるまで返らない。

影響: 認証済みの 1 人が、長い (または変換に極端に時間のかかる細工した) 動画の変換を枠の数以上に積むと、その間ほかの全利用者のアップロードのサムネイル・プレビュー、写真と RAG の索引の抽出が止まる。 細工した入力で ffmpeg を乗っ取れれば (medium の前提)、子に stdout を持たせたまま眠らせるだけで進捗の読み (ffmpeg_worker.rs:756、EOF まで待つ) が終わらず、枠は再起動まで返らない。

検証: 作れるのはセッションを持つ一般ユーザー: api/mod.rs:860 の /api/v1/internal/convert は管理者の層が無く、auth_middleware (1503-1700) はセッションの uid を付けるだけ。api/convert.rs:43-170 は check_visible (読めること) と、save_to_storage が真のときだけ親の書き込み権を見て start_job を呼ぶ (save_to_storage=false なら書き込み権も要らない)。数の上限・既存のジョブの数の確認は無い。ffmpeg_worker.rs:151-241 start_job は無条件に積み、234-241 で media_jobs::acquire(job_class) を取って run_ffmpeg を待ち、枠 (_permit) は ffmpeg が終わるまで持つ。execute_ffmpeg (729-792) に timeout は無く、取り消しは load_owned_job (convert.rs:194-204、cancel_job 221-233) の通り持ち主か管理者だけ。media_jobs.rs:8-15・157-166 で ConvertImage・ConvertMedia は Thumbnail・Preview・Index より常に先に枠を得て、級ごとの上限は無い。枠は 189-200 でコア数の半分 (2〜8)。同じ門を thumbnail_worker.rs:181、api/photos/preview.rs:1049・1254・1440、common/process.rs の run_media_command (media_probe・transcription・subtitles)、rag_index_worker/whisper.rs:136 (索引ワーカーは api/mod.rs:594 から借りる) が使う。乗っ取った ffmpeg が stdout を開いたまま眠る場合 (756 の読みが EOF まで待つ) も、枠は持ち主か管理者の取り消しまで返らない (取り消しは 777-779 で子だけを kill)。

元の候補: CONVERT-4

### SD-20 yt-dlp は SC-13 の例外としてバックエンドのネットワークのまま動き、取ってきた媒体に yt-dlp 自身が起こす ffmpeg (結合・音声の取り出し・修正) も同じ uid・同じネットワークで解析する。中継 (--proxy) は協力的な yt-dlp にだけ効く

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/backend-rs/src/ai_chat/util.rs:418`、`apps/backend-rs/src/common/converter.rs:534`、`apps/backend-rs/src/ai_chat/operations.rs:902`、`apps/backend-rs/src/ai_chat/operations.rs:912`
- 既知: SC-13 (yt-dlp を例外にした判断)、SC-48

SC-13 は変換器を空の netns に入れ、yt-dlp だけ Converter::with_network でバックエンドのネットワークに残した (converter.rs:534 network=true なら netns なし)。外への出口は --proxy で渡す egress_proxy だけだが、これは yt-dlp が自分で守る指定で、カーネルの側では何も絞られない。ダウンロードは --extract-audio (902-906) や --merge-output-format (912) を付けるので、yt-dlp は取ってきた媒体に ffmpeg を起動する。その ffmpeg も同じ uid・同じネットワーク・同じマウントで、細工した媒体を解析する。

影響: 細工した動画・音声で後処理の ffmpeg の欠陥を突くと (パーサの欠陥が前提)、プロキシを経ずにループバックと LAN へ直接繋げ、SD-15 の FUSE の `*` の読み取りと合わせて読んだ物を外へ送れる。

検証 (候補との違いあり): ai_chat/util.rs:416-421 は Converter::with_network (common/converter.rs:902-920) で、confined_command_in (516-541) は network=true なら空の netns に入らない (533-535)。uid はプールの uid (workspace.identity)。--proxy は引数だけで、カーネルの側の絞りは nft の Ollama の口 (async-setup.sh:4507-4512) だけ。ai_chat/operations.rs:861-918 の引数に後処理を止める指定 (--fixup never・--no-post-overwrites 等) は無い。違い: 後処理は 2 つの指定のときだけではない。音声は --extract-audio (902-906) で必ず ffprobe・ffmpeg を通る。動画は YTDLP_VIDEO_FORMATS (operations.rs:475) の先頭が 'bv*[...]+ba[...]' なので、--merge-output-format (912、mp4・webm・mkv のときだけ) が無くても、映像と音声が別のときは結合の ffmpeg が走る。m3u8_native の取得の後の修正 (yt-dlp の既定の --fixup detect_or_warn) も ffmpeg を使う。yt-dlp の子の ffmpeg が同じ uid・netns・マウントを継ぐのは通常の fork/exec の動き (yt-dlp の中の起動は dev で見ていない)。SC-48 は取得の外部の downloader を止めたが、後処理の ffmpeg は残る (prs/security-review-fixes-2026-10-07.md:372・374)。

元の候補: CONVERT-7

### SD-21 バックエンドの変換器はホストの /tmp・/var/tmp・/dev/shm に書け、そこに残した物は uid を返しても消えないので、メモリ (tmpfs の課金) やルートのディスクを食い続け、同じ uid の次の借り手からも見える

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/backend-rs/src/common/converter.rs:743`、`apps/backend-rs/src/common/converter.rs:790`、`apps/backend-rs/src/common/converter.rs:183`、`apps/backend-rs/src/common/converter.rs:442`
- 既知: SC-12・SC-17

SC-12 は作業場所ごとに uid を貸し、返す前に kill -9 -1 (183-193) と作業場所の削除 (743-779) をする。しかし変換器はバックエンドのマウントの名前空間でホストの全体を見るので、誰でも書ける /tmp・/var/tmp・/dev/shm にも書ける。そこに置いた物は掃除されず、4096 回後に同じ uid を借りた別の作業場所 (他の利用者のファイルの変換) からも、持ち主として読み書きできる。tmpfs (/dev/shm、tmpfs の /tmp) に書いたページは書いた cgroup (converters) に課金されたまま残る。

影響: 乗っ取った変換器 (パーサの欠陥が前提) が /dev/shm や tmpfs の /tmp に数 GB を残すと、converters の cgroup の memory.max が埋まったままになり、以後の全利用者のサムネイル・プレビュー・変換が OOM で落ち続ける (再起動まで)。cgroup が委譲されていなければホストのメモリかルートのディスクを埋める。残した物は後で同じ uid を借りた変換器から読める。

検証: rag-backend.service (async-setup.sh:4625-4646) には PrivateTmp も ProtectSystem も無く、コメント (4620) の通りマウント名前空間を持たない。converter.rs:473-507 enter と 516-541 confined_command_in は CLONE_NEWNS をせず、/tmp 等を差し替えない (HOME・TMPDIR を作業場所にするのは協力的なツール向けの既定だけ)。uid を返す時の掃除は Drop (790-799) の kill_everything_of (183-193、kill -9 -1 as uid) と Workspace::remove (743-779、作業場所の中だけ)、起動時の sweep_workspaces (804-830) も workspace_base の rag-convert-* だけを見る。プールの uid の持ち物を共有の書ける場所から探して消す処理は無い。converters の cgroup (split_cgroup 442-465) は全変換器で 1 つで、memory.max の既定は 8G。RLIMIT_FSIZE は 1 ファイル 128 GiB (363) で、数の上限は無い。補足: /var/tmp はルートのディスクにあるので、残した大きなファイルはメモリでなくディスクを埋め、SQLite の書き込みを含むサーバー全体に効く (再起動でも消えない)。tmpfs (/dev/shm) のページは書いた cgroup に課金されたまま残る (cgroup v2 の memcg の通常の動き。実機では見ていない)。

元の候補: CONVERT-10

### SD-22 run_code の図は、サンドボックスの中のコードが書いたバイトのまま base64 でモデルのサーバーへ渡り、変換器のコピーを通らない (SC-25 の『チャットから LLM に渡す画像は変換器で再符号化したコピーにする』の抜け)

- 攻撃者: プロンプトインジェクション
- 場所: `apps/backend-rs/src/ai_chat/run_code.rs:441-449`、`apps/backend-rs/src/common/code_sandbox.rs:338-357`、`apps/backend-rs/src/common/code_sandbox.rs:210-221`、`apps/backend-rs/src/ai_chat/prompt.rs:224-238`、`apps/backend-rs/src/ai_chat/image_copy.rs:1-11`
- 既知: SC-25 の修正の範囲の外

SC-25 の修正で、open_original_file と添付の画像は ImageMagick (変換器) が作り直した JPEG だけをモデルに渡すようになった。ところが run_code は、会話の行が画像を受けるとき、/workspace/out に残ったファイルのうち拡張子が png/jpg/webp/gif のものを、中身を確かめず復号し直しもせずに result.llm_images に入れ、tool メッセージの images としてモデルのサーバーへ送る。種類は名前の拡張子だけで決まり (mime_for)、中身はモデルが書いたコードの出力そのもの。

影響: 読んだ文書や web 検索の結果に仕込んだ指示で、モデルに『このバイト列を out/x.png に書け』というコードを run_code で走らせれば (input_files で利用者が置いた細工画像をそのまま写すのでもよい)、細工した画像がそのまま Ollama (llama.cpp の画像の復号) に渡る。SC-25 が閉じようとした、全利用者の会話を受け取るプロセスへのパーサ攻撃の入口が残る。

検証 (候補との違いあり): image_copy の呼び手は grep で 3 か所だけ: fs_helpers.rs:1145 (open_original_file、from_file)・attachments.rs:71 (composer の画像、from_bytes)・attachments.rs:131 (添付の画像、from_bytes)。モデルへの画像 (llm_images → prompt.rs:224-238 の tool メッセージの images) を作る所は run_code.rs:443-449・media.rs:1456-1460 (動画のフレーム)・tools.rs:397 (open_original_file の結果) の 3 か所で、run_code だけが image_copy を通らない。run_code.rs:443-449 は figures があり chat_model_supports_images なら run.outputs の is_inline_image を BASE64_STANDARD.encode(&output.bytes) で渡す。code_sandbox.rs:338-357 mime_for は拡張子だけ、210-221 is_image/is_inline_image は mime の前置きだけで、中身は見ない。上限は FS_CODE_SANDBOX_MAX_OUTPUT_FILES 8・MAX_OUTPUT_BYTES 8 MiB (code_sandbox.rs:73-74) だけ。SC-25 の方針 (plan/done/security-review-fixes-2026-10-07.md:217、段 10 の行) は『チャットから LLM に渡す画像は、変換器で再符号化した縮小コピーにする』で run_code の図も対象に読める。prs (security-review-fixes-2026-10-07.md:437・448) が外したと書くのは動画のフレーム (ffmpeg の出力) だけで、run_code の図には触れていない。違い: run_code の経路は AI_CHAT_DIRECT_IMAGE_INPUT (direct_image_input_enabled、fs_helpers.rs:1106) も AI_CHAT_DIRECT_IMAGE_MAX_BYTES も見ないので、管理者が画像の直接入力を切っても run_code の図は渡る (open_original_file 1148 と video_frames media.rs:1441 は見る)。前提はモデルのサーバー (Ollama・llama.cpp) の画像の復号器の任意コード実行なので medium (common.md のそろえ方、SC-25 と同じ)。run_code は input_files が無ければカードにも読み取りにもならない。

元の候補: CHAT-5

### SD-23 LLM の行 (Ollama・OpenAI 互換) の応答の本文は、ストリームの 1 行・内容・raw_chunks も、失敗と非ストリームの本文も、大きさの上限なしに root のバックエンドのメモリへ溜まる

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー
- 場所: `apps/backend-rs/src/ai_chat/ollama.rs:310-322`、`apps/backend-rs/src/ai_chat/ollama.rs:355-410`、`apps/backend-rs/src/ai_chat/openai.rs:208-240`、`apps/backend-rs/src/common/openai_compat.rs:595-660`、`apps/backend-rs/src/common/openai_compat.rs:908-933`、`apps/backend-rs/src/common/byte_lines.rs:16-26`

ollama_chat_once のストリームは content・thinking・raw_chunks (全行の JSON) を上限なしに積み、ByteLineBuffer は改行が来るまで 1 行を伸ばし続ける。OpenAI 互換の StreamAccumulator も content・reasoning・tool_calls の引数・raw_chunks を上限なしに積む。失敗の応答と非ストリームの応答は response.text() で丸ごと読む。止めるのは INFERENCE_REQUEST_TIMEOUT (600 秒) と利用者の停止だけ。画像の説明 (analyze_image)・task の子・題名づけも同じ道を通る。

影響: 乗っ取られた別ノード (や SC-25 の前提で乗っ取られた Ollama) が、チャットの 1 回の要求に 600 秒間、改行の無い巨大な行か大量の断片を返し続けると、root のバックエンドがメモリを使い切り、全利用者のファイルの API・FUSE ごと止まる (dev では負荷でホストごと落ちた記録がある)。

検証: ollama.rs:304-321 失敗の応答は response.text() を丸ごと format! に入れる。324 非ストリームは response.json() を丸ごと。357-404 ストリームは content.push_str・thinking.push_str・raw_chunks.push(parsed.clone()) を上限なしに積む。common/byte_lines.rs:15-28 ByteLineBuffer::push は改行が来るまで pending を伸ばし続けるので、改行の無い 1 行で上限なく育つ (この間は tx への送信も起きず、利用者側の背圧も効かない)。OpenAI 互換: openai.rs:209-212 失敗は text() を丸ごと、187-195 非ストリームは openai_compat.rs:908-933 chat_completion の text() を丸ごと。ストリームは openai_compat.rs:538 の ByteLineBuffer と 600-660 の StreamAccumulator (reasoning・content・content_chunks・tool_calls の arguments・raw_chunks を push) で上限なし。止めるのは common/http.rs:19 INFERENCE_REQUEST_TIMEOUT (600 秒) と利用者の停止だけで、ai_client_builder (http.rs:62-69) と openai_compat::client (84-98) にも本文の上限は無い。rag-backend.service に MemoryMax は無い (async-setup.sh:4627-4650、Delegate=yes で変換器の cgroup にだけ memory.max)。SD-28 (写真の索引ワーカーの AI ノードの応答と顔の数) とは同じ型 (AI ノードの応答を上限なしに読む) だが、場所 (photo_index_worker.rs) と直す所が違うので重複にはしない。直すときは common/http.rs に上限付きの本文の読みを 1 つ置いて両方で使える。

severity の見直し (low → medium): 乗っ取られた AI ノード (や SC-25 の前提で乗っ取られた Ollama) が root のバックエンドを丸ごと落とせる DoS で、同じ型の SC-14 (変換器の stdout の上限なし) と SD-18 が medium なのにそろえた。境界は越えないので high にはしない。

元の候補: CHAT-10

### SD-24 顔のクラスタの顔一覧 (ログイン済みと公開共有) は、クラスタの全部の顔で LIMIT/OFFSET を切ってから 1 件ずつ可視性で落とすので、見えない顔の件数と並びの位置が漏れる

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/photos/faces.rs:76`、`apps/backend-rs/src/api/shares.rs:3262`、`apps/backend-rs/src/stores/photo_store/faces.rs:53`
- 既知: SR-21・SC-9・SC-22 と同じ型 (くり返し出た型 6)。SR-63 (クラスタの件数を見える写真で数える) の横の経路

list_cluster_faces と list_public_photo_cluster_faces は list_faces_for_cluster(cluster, limit, offset) で全利用者・共有の範囲外の顔を含めて LIMIT/OFFSET を切り、その後に asset_visible_in_photo_index / photo_asset_visible_for_share で落とす。SR-21・SC-9・SC-22 で一覧と検索に入れた『絞ってから切る』がこの 2 本に届いていない。

影響: limit=1 で offset を 1 つずつ動かすと、見える顔がクラスタ全体の何番目かが分かり、その間にある見えない顔 (共有の作成者の範囲外の写真、0006 で持ち主が NULL のまま残った混在クラスタなら他人の非公開の写真) の数と更新時刻の順が分かる。公開共有なら未認証の受け手でも数えられる。

検証: store の list_faces_for_cluster (stores/photo_store/faces.rs:53-77) の SQL は cluster_id と manual_status だけで絞り、ORDER BY frame_ms, updated_at DESC, id → LIMIT ?2 OFFSET ?3 (limit は 1〜1000 に丸めるだけ)。ログイン済みの list_cluster_faces (api/photos/faces.rs:61-102) は入口で clusters_visible (クラスタに見える顔が 1 つあるか、visibility.rs:74-95) を見るだけで、その後の get_asset → asset_visible_in_photo_index で 1 件ずつ捨てる。公開共有の list_public_photo_cluster_faces (shares.rs:3247-3282) も cluster_visible_for_share (2535-2553、範囲に 1 枚あるか) の後に同じ形。応答には件数も next_offset も無いが、limit=1 で offset を動かすと空の応答の数が見えない顔の数になる。同じ型の list_face_clusters・list_public_photo_face_clusters は fill_page と AssetGate (list_visible_face_clusters、faces.rs:97-121) で SQL の段で絞っており、SR-21・SC-9・SC-22 の修正がこの 2 本だけに入っていないことを確かめた。ルートは shares.rs:1833 と api/mod.rs:670 (Caddy は /api/fs → /api/v1/internal に書き換えて通す)。0006 の後はクラスタの持ち主は 1 人なので、漏れるのはその持ち主の範囲外の写真の顔 (公開共有なら作成者の共有の外の写真、ACL の共有なら共有されていない写真) と、持ち主 NULL の混在クラスタ (と SD-25 の複数バックエンドの構成) の他人の顔。

元の候補: PHOTO-1

### SD-25 バックエンドが 2 つ以上の構成では、写真の ino がすべて大域の番号 ((idx+1)·2^48+local) で保存され、実行用の DB の inodes に行が無いので、顔のクラスタの持ち主が全部 NULL になり SC-20 の分離が効かない

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/stores/photo_store/faces.rs:752`、`apps/backend-rs/src/stores/photo_store/faces.rs:759`、`apps/backend-rs/src/stores/photo_store/faces.rs:806`、`apps/backend-rs/src/stores/photo_store/faces.rs:828`、`apps/backend-rs/src/stores/migrations/0006_face_cluster_owner.sql:13`
- 既知: SC-20 (修正の抜け)

photo_owner_uid は実行用の DB (backend 0 のファイル) の inodes を photo_assets.ino で引く。バックエンドが 2 つ以上あると ino は (idx+1)*2^48+local の大域番号で、backend 0 の写真も含めて inodes に行が無いので owner は None になる。照合は `owner_uid IS ?2` なので、None の写真は持ち主 NULL のクラスタ全部 (他の利用者の別バックエンドの写真のクラスタと、0006 で NULL のまま残した混在クラスタ) と照合される。

影響: ストレージを足した構成 (object を 2 つ、fs バックエンドの追加など) では、別の利用者の写真の顔が同じクラスタに入り、その人物に付けた名前と別名 (PhotoAssetFace.person_name など) が他人の写真の顔に出る。SC-20 で塞いだはずの漏れがそのまま残る。0006 のコメントの『混在クラスタには新しい顔はもう入らない』も、持ち主 None の写真には成り立たない。

検証: ino の出どころを辿った: 写真の行は photo_event_worker の handle_photo_file_event (workers/photo_event_worker.rs:571-612) が metadata (= RoutingMetadataStore、main.rs:587-589) の get_inode(ino) の Inode から ensure_media_metadata (stores/media_metadata.rs:915-、ino: inode.id) を作り、PhotoAssetUpsert::from_media_metadata (photo_store/mod.rs:125-131、ino: metadata.ino) → upsert_asset (assets.rs:55-90、photo_assets.ino にそのまま) で入れる。RoutingMetadataStore は backends.len()==1 のときだけ local の ino を返し (routing_metadata_store.rs:145-147・176-178)、2 つ以上なら backend 0 を含めて translate_inode で (idx+1)*BACKEND_RANGE+local を返す (173-195)。写真の索引は StorageMode::Object だけ (photo_event_worker.rs:596-598) で、photo_store の DB は db_paths.first() = 最初の object バックエンドの metadata.db (main.rs:411-428・607-621)。その inodes は local の ino しか持たないので、photo_owner_uid (photo_store/faces.rs:826-831、`SELECT uid FROM inodes WHERE ino = ?1`) は全写真で None。ino の大域化を元に戻す処理 (% BACKEND_RANGE など) は routing_metadata_store.rs の外に無い (grep で確かめた)。find_or_create_face_cluster (faces.rs:731-797) は `owner_uid IS ?2` なので None どうしで全利用者の NULL のクラスタと照合し、create_face_cluster (800-823) も NULL で作る。0006 の UPDATE も同じ JOIN なので既存のクラスタも NULL のまま。get_asset (api/photos/assets.rs:62-91) は見える写真の list_asset_faces をそのまま返し、asset_face_select_sql はクラスタに付いた人物の display_name を引くので、SC-20 の漏れ (他人が非公開の写真で付けた名前・別名) がそのまま戻る。構成の普通さ: setup の既定は object 1 つ (async-setup.sh:898-899) なので既定では起きない。ただ複数のバックエンド (fs・gdrive のマウントの追加) は docs/backends.md の文書化された機能で、管理画面 (frontend-web の UnifiedConfigForm) からも足せる。photo_asset_view (0001_init.sql:270-272・345-348) とテスト (photo_store/mod.rs:1936-1952) は『別のバックエンドの写真』だけを想定しており、全写真がそうなる場合を見ていない。

元の候補: PHOTO-2

### SD-26 人物の名前 (photo_people.normalized_name) が全利用者で 1 つの UNIQUE なので、作成と改名の 400 が他人の非公開の人物の名前の有無を伝え、先に取られた名前は誰も自分の人物に付けられない

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/stores/migrations/0001_init.sql:418`、`apps/backend-rs/src/stores/photo_store/people.rs:360`、`apps/backend-rs/src/stores/photo_store/people.rs:412`、`apps/backend-rs/src/api/photos/people.rs:336`、`apps/backend-rs/src/api/photos/people.rs:404`
- 既知: SC-20 の続き (人物の名前を利用者ごとに分けた修正の外)

photo_people.normalized_name は UNIQUE で、持ち主の区別が無い。SC-20 でクラスタを利用者ごとにし、人物も事実上利用者ごとになったが、名前の一意性は全体のまま。create_person・update_person は INSERT/UPDATE の制約違反をそのまま Err にし、ハンドラは 400 と e.to_string() (UNIQUE constraint failed: photo_people.normalized_name) を返す。

影響: 自分の人物の名前を候補の名前に変えて 400 か 200 かを見るだけで、他の利用者が非公開の写真に付けた人物の名前 (例: 実名) が存在するかを、何度でも跡を残さずに確かめられる (成功したら元に戻す)。逆に、ある利用者が『母』『父』などを先に作れば、他の全員はその名前を自分の人物に付けられない。空の人物は全員に見えるので、先取りした名前は一覧にも出続ける。

検証: スキーマを確かめた: 0001_init.sql:415-428 の photo_people.normalized_name は `TEXT NOT NULL UNIQUE` で、持ち主や created_by を含まない全体の一意。0005 (photo_person_groups.created_by を足すだけ) と 0006 (photo_face_clusters.owner_uid) は photo_people に触らず、ほかの番号付きの移行にも normalized_name の変更は無い (grep)。store の create_person_with_unnamed_state (stores/photo_store/people.rs:342-385) は normalize_person_name の値をそのまま INSERT し、update_person (387-) も UPDATE で同じ列を書く。事前の名前の照合は無く、制約違反の rusqlite のエラーがそのまま Err になる。ハンドラ create_person (api/photos/people.rs:296-337) は cluster_ids が空なら require_clusters_writable を素通りし、Err を 400 と e.to_string() で返す。patch_person (339-401) は自分の作った人物なら require_person_writable を通り (created_by の分岐)、同じく 400 と本文を返す。見えない人物は visible_people で一覧から外されている (PA-60) ので、この 400 だけが他人の非公開の人物の名前の存在を伝える。改名は元に戻せるので跡が残りにくい (PeopleChanged のイベントと updated_at だけ)。

元の候補: PHOTO-6

### SD-27 SC-64 で足した AssetsMoved の『見える件数』は、購読者ごとに写真の目録の範囲の全件の集計を SSE の filter_map の中 (tokio の作業スレッド) で同期に走らせ、誰でも自分のフォルダの改名で起こせる

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/photos/events.rs:30`、`apps/backend-rs/src/api/photos/events.rs:356`、`apps/backend-rs/src/api/photos/events.rs:381`、`apps/backend-rs/src/stores/photo_store/assets.rs:842`、`apps/backend-rs/src/workers/photo_event_worker.rs:552`
- 既知: SC-64 の修正で入った。SC-10 と同じ型 (重い読みを非同期の作業スレッドで行う)

photo_event_stream は BroadcastStream の filter_map の同期クロージャで photo_event_as_seen_by を呼び、AssetsMoved ごとに visible_photos_under → count_assets_for_index_catalog (photo_asset_view の virtual_path は行ごとの相関副問い合わせ、索引の規則とACLの EXISTS も行ごと) と、別バックエンドの行の get_inode を、購読者 1 本ごとに 1 回走らせる。spawn_blocking も重い読みの門も通らない。AssetsMoved は誰でも自分のフォルダの名前を変えるだけで出せ (photo_event_worker.rs:552-560)、ログイン済みの SSE の本数に上限は見当たらない。

影響: 写真の入ったフォルダの名前を往復で変え続け、同時に自分で SSE を多数開いておくと、1 回の改名ごとに (購読者の数) × (目録の全件の走査) が tokio の作業スレッドを塞ぎ、Web の API 全体が止まる。SC-10 で人物の集計を spawn_blocking と門に出したのと同じ型。複数バックエンドの構成では foreign が全件になり get_inode が写真の数だけ走る。

検証: photo_event_stream (api/photos/events.rs:24-45) は BroadcastStream の filter_map の同期のクロージャで photo_event_relevant と photo_event_as_seen_by を呼ぶ。AssetsMoved はログイン済みの購読者 (scope_root なし) には全員に relevant (events.rs:210-215) で、photo_event_as_seen_by (341-375) は counted = new_path として visible_photos_under (381-398) を呼ぶ。これは count_assets_for_index_catalog (stores/photo_store/assets.rs:842-863: photo_asset_view の COUNT。virtual_path は行ごとの相関副問い合わせ (0001_init.sql:349)、範囲は substr の比較 (assets.rs:894-905) で索引が効かず、利用者の索引の規則 (settings.rs:183-) も行ごと) と undecidable_catalog_assets (802-826、もう 1 回の走査) を回し、foreign の各行に asset_visible (get_inode) を呼ぶ。spawn_blocking も heavy_read の門も無い (heavy_read の使い手は shares.rs:2707・db.rs・files.rs だけ)。発火: handle_directory_moved (workers/photo_event_worker.rs:523-569) はディレクトリの改名・移動ごとに、新しいパスの下に写真が 1 枚でもあれば AssetsMoved を出し、デバウンスしない (300-317 の『Not debounced』)。改名に要るのは自分のフォルダへの書き込み権だけで、写真を 1 枚置いたフォルダを往復で改名すれば足りる。SSE の本数の上限は無く (Semaphore の使い手を grep で確かめた)、event_tx は容量 1024 (main.rs:677)。公開のフォルダの共有の SSE (匿名、本数の上限なし) も、改名が共有の根の下なら同じ集計を走らせる (events.rs:356-361)。複数バックエンドの構成 (SD-25) では foreign が全件になり get_inode が写真の数だけ走る。実機での 1 回の時間は測っていない。

元の候補: PHOTO-7

### SD-28 写真の索引ワーカーと CLIP の語の符号化は AI ノードの応答を大きさの上限なしで読み、顔の数・次元にも上限が無いので、乗っ取られた AI ノード・AI ワーカーが root のバックエンドのメモリと SQLite の書き込みの鍵を使い切らせられる

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー
- 場所: `apps/backend-rs/src/workers/photo_index_worker.rs:293`、`apps/backend-rs/src/workers/photo_index_worker.rs:362`、`apps/backend-rs/src/workers/photo_index_worker.rs:283`、`apps/backend-rs/src/workers/photo_index_worker.rs:89`、`apps/backend-rs/src/stores/photo_store/assets.rs:1222`

photo_index_worker はバックエンドのプロセスの中 (main.rs:808 の tokio::spawn) で動き、AI ノードの /api/ai/photo/analyze の応答を response.json() で丸ごと読む (エラーのときは response.text() で丸ごと読んでエラー文に入れる)。PhotoAnalyzeResponse.faces は Vec で数の上限が無く、replace_asset_faces は 1 つの書き込みトランザクションの中で顔ごとに find_or_create_face_cluster (持ち主の全クラスタとの比較) と INSERT を行う。

影響: AI ノードを乗っ取った者は、巨大な JSON か数百万件の顔を返すだけで、root で動くバックエンドのメモリを使い切らせるか、SQLite の書き込みの鍵を長く握らせて全利用者の書き込みを止められる。顔の行とクラスタも無制限に増える。

検証: photo_index_worker はバックエンドのプロセスの中で動く (main.rs:808 の tokio::spawn)。analyze_image (workers/photo_index_worker.rs:279-296) と analyze_images (339-374) は成功なら response.json::<..>() で本文を丸ごと読み、失敗なら response.text() を丸ごと読んでエラー文に入れる。post_analyze (191-236) と ai_client_builder (common/http.rs:63-70) はリダイレクトを止め (SR-67)、接続の期限を付けるだけで、本文の大きさ・Content-Length は見ない。PhotoAnalyzeResponse.faces (84-97) は上限の無い Vec で、replace_asset_faces (stores/photo_store/assets.rs:1221-1296) は 1 つの書き込みトランザクションの中で顔ごとに find_or_create_face_cluster (faces.rs:731-797、持ち主の全 active クラスタの埋め込みを読んで余弦を計算) と INSERT を行う。同じ根で、検索の要求の経路の encode_texts (common/photo_embedding.rs:55-97) も成功の本文を json() で丸ごと読み、失敗の本文は全部読んでから 300 文字に切る。上限を付けて読む部品は rag_index_worker/backend.rs:86-218 の read_capped にあるが、写真の経路は使っていない。AI ノードの前のゲートウェイ (async-setup.sh の ai_gateway_caddy_block) は AI ノードの上の Caddy なので、ノードが乗っ取られた前提では守りにならず、Caddy は応答の大きさを絞らない。SD-23 (LLM の行の応答) と同じ型だが入口が別。

severity の見直し (low → medium): 同じ型 (AI ノードの応答を上限なしに読む) の SD-23 を、SC-14・SD-18 にそろえて medium にしたので、これもそろえた (取りまとめで変えた)。

元の候補: PHOTO-10

### SD-29 複数バックエンドの構成では全写真が『別バックエンド』扱いになり、アルバムの写真共有の顔クラスタの一覧が 1 要求で (クラスタの数) × (アルバムの写真の数) 回の get_inode を非同期の作業スレッドで回す (フォルダの共有では範囲が空になり起きない)

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/photos/visibility.rs:37`、`apps/backend-rs/src/stores/photo_store/assets.rs:802`、`apps/backend-rs/src/api/shares.rs:3212`、`apps/backend-rs/src/api/shares.rs:2535`、`apps/backend-rs/src/api/shares.rs:2516`
- 既知: SD-25 と同じ根 (複数バックエンドで inodes に行が無い)。SC-10 と同じ型 (未認証の重い読みを作業スレッドで行う)

asset_gate は foreign_catalog_assets (inodes に行の無い写真を範囲の中から全件) を読み、1 件ずつ allows (共有なら photo_asset_visible_for_share = get_inode + check_visible + 索引の規則) を呼ぶ。複数バックエンドでは photo_assets.ino が大域の番号で実行用の DB の inodes に無いので、全写真がこの『foreign』になる (SD-25 と同じ根)。list_public_photo_face_clusters は自分の gate に加えて、ページの各クラスタ (最大 500) で cluster_visible_for_share → list_share_photo_assets → asset_gate を作り直す。どれも spawn_blocking と重い読みの門の外。

影響: ストレージを足した構成では、写真共有のリンクを知っているだけの未認証の人が、顔クラスタの一覧を数本並べて呼ぶだけで、作業スレッドを get_inode の繰り返しで塞ぎ、Web の API 全体を止められる。ログイン済みの一覧・検索・集計 (owner_asset_gate) も、要求ごとにライブラリの全写真の get_inode を回す。

検証 (候補との違いあり): 根は SD-25 と同じ (複数バックエンドで photo_assets.ino が大域の番号になり、実行用の DB の inodes・inode_paths に行が無い)。asset_gate (api/photos/visibility.rs:37-59) は foreign_catalog_assets → undecidable_catalog_assets (stores/photo_store/assets.rs:802-826、NOT EXISTS inodes の行を範囲の中から全件) を読み、1 件ずつ allows を呼ぶ。公開共有の allows は photo_asset_visible_for_share (shares.rs:1393-1411、get_inode + check_visible + asset_index_visible_for_user)。list_public_photo_face_clusters (shares.rs:3196-3245) は自分の gate を 1 回作り、fill_page (api/photos/mod.rs:411-444) の keep でページの各クラスタ (最大 FACE_CLUSTERS_PAGE_MAX=500) に cluster_visible_for_share (2535-2553) → list_share_photo_assets (2507-2533) → asset_gate を作り直す。続く clusters_as_seen_by (visibility.rs:223-255) も foreign の顔ごとに allows を呼ぶ。spawn_blocking も heavy_read の門も無い (heavy_read の使い手は shares.rs:2707 の人物の集計だけ)。主張との違い: 複数バックエンドでは photo_asset_view の virtual_path が '' (0001_init.sql:349 の inode_paths の相関副問い合わせが当たらない) なので、フォルダの共有の CatalogScope::Directory (assets.rs:894-905) と SharePhotoScope::contains (shares.rs:1531-1541) は何にも当たらず、foreign は空になる (その構成のフォルダの写真共有は写真を 1 枚も出さない、機能の問題)。重い経路が成り立つのは範囲が virtual_path に依らないアルバムの共有 (CatalogScope::Album) と、根 '/' の共有だけ。ログイン済みの一覧・検索・集計の owner_asset_gate (visibility.rs:62-64) は、同じ構成で要求ごとにライブラリの全写真に asset_visible (get_inode) を回す。補足: 単一のバックエンドでも、この一覧はクラスタごとに asset_gate と list_assets の SQL を 1 回ずつ作業スレッドで走らせる (未計測)。 規模の目安: remaining.md の W-24 の測定では get_inode は 1 回 15.7 µs (release) なので、アルバム 1,000 枚・ページのクラスタ 500 なら 1 要求で get_inode だけで約 50 万回・約 8 秒 (check_visible と索引の規則の SQL は別) になる。

元の候補: PHOTO-11

### SD-30 ファイル・フォルダの共有の作成の再利用の判定は、同じ inode の自分の既存の共有ごとに Argon2 の照合を async のハンドラの中で同期に回すので、パスワード付きの共有を作り重ねた利用者が作業スレッドを長く塞げる

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/shares.rs:68-175`、`apps/backend-rs/src/api/shares.rs:1679-1685`、`apps/backend-rs/src/common/util.rs:133-142`
- 既知: SD-77 (SC-38 のロック) と同じ照合のループ

claim: create_share (api/shares.rs:68-175) は hash_password (Argon2::default、19 MiB・t=2) を 1 回計算した後、list_shares_for_inode(ino) の全行について `share.created_by == uid && share_password_matches(..) && share.expires_at == expires_at && ..` を評価する (130-150)。share_password_matches (1679-1685) は verify_password (common/util.rs:133-142、Argon2 の照合) で、expires_at の比較より前に走る。evidence: 期限 (expires_in_seconds) を変えれば再利用されずに新しい行が増え (152-170)、1 つの inode あたり・1 利用者あたりの共有の数の上限は無い (MAX_SHARES 相当の検査は grep で見当たらない)。N 個のパスワード付きの共有がある inode に同じ利用者が作成を送ると、1 要求で N 回の Argon2 が tokio の作業スレッドで走る。spawn_blocking も heavy_read の門も無く、アルバムの共有 (SD-77) と違ってロックも無いので、並列の要求はそれぞれ別の作業スレッドを塞ぐ。ルートは internal_router の POST /api/v1/internal/files/:ino/shares (1660-1665、認証あり。書き込み権のある自分のファイルで足りる)。実機の時間は測っていない (Argon2 の既定は 1 回数十 ms の桁)。

影響: 認証済みの利用者が、自分のファイルにパスワード付きの共有を数百作ったうえで同じファイルへの共有の作成を並列に送ると、作業スレッドが Argon2 の照合で埋まり Web の API 全体が止まる (認証済みユーザーによる DoS)。

検証: 検証役が読み直す途中で見つけた。

元の候補: PHOTO-V1

### SD-31 Vensim 図と GDS レイアウトの背景グリッドが自前の `x += step` ループのままで Common/ticks.ts の tickValues を通らず、細工した座標の図では回数が膨らむか値が進まなくなってタブが固まる (FRONTPARSE-15 をここにまとめた)

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/vensim/vensimDraw.ts:318`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/vensim/vensimDraw.ts:321`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/vensim/mdlModel.ts:316`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/vensim/vensimDraw.ts:121`、`apps/frontend-web/src/components/FileExplorer/Viewers/Common/useCanvasViewport.ts:72`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/VensimPreview.tsx:298`

drawDiagram のグリッドは step を 50/100 ワールド単位で固定し、可視範囲 (p0..p1 = toWorld(0,0)..toWorld(v.w,v.h)) 全体を x と y の二重ループで fillRect する。反復数は『可視ワールド幅 ÷ step』で、ワールド幅は v.w / v.k。icDraw.ts:37 と違い `(wx1-wx0)/step < 400` のような足切りが無い。

影響: 図を開いた直後の最初の描画 (fit→drawNow) で同期ループが回り、キャッチできない CPU ハングでタブが固まる。普通の .mdl は座標が小さく k も正常なので影響しない。

検証: Vensim: vensimDraw.ts:318-322 は step を 50/100 に固定し、可視範囲 toWorld(0,0)..toWorld(w,h) を x・y の二重ループで fillRect する。回数の打ち切りも前進の確認も無い。座標はファイルの数をそのまま使う (mdlModel.ts:316-320 `x: +f[3], y: +f[4]`、上限なし)。diagramBBox (vensimDraw.ts:121-130) が外接矩形になり、fit (useCanvasViewport.ts:72-90) は k を minScale で下から切らない。minScale 0.05 は zoomAt (:103) にだけ効き、VensimPreview.tsx:232-237 が渡す maxFitScale 2.2 は上限だけ。止める処理を探した: diagramBBox は x0 しか有限性を見ないが、x1 が Infinity だと fit が :76 で戻るので、効くのは有限の巨大な座標だけ。VensimPreview.tsx:286 は res.arrayBuffer() で全体を読み、大きさの上限は無い (1 行で足りるので上限があっても効かない)。fit と toWorld の式を 1000×700 の画面で計算し直した: 外接矩形の幅 3,000 で 850 回 (普通の図)、1e5 で 8.7e5 回、1e6 で 8.6e7 回、1e7 で 8.6e9 回、2e9 で 3.5e14 回。開いた直後の fit (VensimPreview.tsx:298) と、パン・ズームのたびに回る。候補に無い点: 座標が約 1e18 を超えると、`x += 100` が浮動小数の間隔の半分を下回って x が進まない。外接矩形が小さくても無限ループになる (1e19 で幅 3000 の図は k=0.44 で x0+step===x0)。GDS (FRONTPARSE-15 をここにまとめた): icDraw.ts:35-40 は `(wx1-wx0)/step < 400` で回数を見積もってから `x += step` で回す。可視幅が数 ulp まで縮むと、見積もりは 400 未満で通るのに step が ulp/2 を下回るので、x が進まない。ループの中は moveTo/lineTo なので、パスが伸び続ける。ワールド座標は int32 の XY に MAG (gdsParser.ts:89、real8 で上限なし。refMat :115-118) を掛けるので、1e17〜1e20 に置ける。IcLayoutPreview.tsx:75-87 は minScale/maxScale を渡さないので、既定の 1e-9〜1e9 (useCanvasViewport.ts:103-104) になる。zoomAt と同じ式で計算し直した: x≈1e20 で幅 1e6 の図形は、ホイールで 15 回 (×1.25) 拡大すると k≈0.025・step 5000 < ulp/2 8192 になり、ループが終わらない。1e17 なら 46 回。fit だけで開いた直後には、試した形では起きなかった。普通の GDS (座標 ≤ 2.1e9) は maxScale 1e9 でも step 2e-7 > ulp/2 1.2e-7 で、届かない。前の監査との関係: PA-206・PA-229・PA-235 で目盛りとルーラーを tickValues に移した (17c38a35・7750268a) が、この 2 つのキャンバスのグリッド (7298ae87 からある) は移していない。修正の外で、退行ではない。2 つは同じ根 (グリッドが tickValues の打ち切りと前進の確認を通らない) で、直し方も同じ (軸ごとに tickValues で値を作る) なので 1 件にまとめた。

補足 (FRONTPARSE-15 から、同じ根の重複としてまとめた): 成り立つ (uncertain を詰めた)。icDraw.ts:35-40 は回数を `(wx1-wx0)/step < 400` で見積もるが、可視幅が数 ulp だと見積もりは通り、step < ulp/2 で x が進まない。MAG (gdsParser.ts:89、上限なし) で座標を 1e17〜1e20 に置ける。IcLayoutPreview.tsx:75-87 は maxScale を渡さず、既定は 1e9 (useCanvasViewport.ts:104)。fit と zoomAt の式で計算し直すと、x≈1e20 の図形はホイールで 15 回拡大したところでループが終わらなくなる (k≈0.025・step 5000 < ulp/2 8192)。moveTo/lineTo でパスが伸び続けるので、タブが固まり、いずれメモリで落ちる。普通の GDS (座標 ≤ 2.1e9) では届かない。Vensim のグリッド (FRONTPARSE-1) と同じ根 (キャンバスのグリッドが PA-206 の tickValues の打ち切りと前進の確認を通らない) で、直し方も同じなので、FRONTPARSE-1 にまとめた。severity は FRONTPARSE-1 の medium に含める (finder の low は到達を確かめていなかったため)。

元の候補: FRONTPARSE-1, FRONTPARSE-15

### SD-32 GDS の AREF は、参照先が祖先 (循環) か深さの上限に当たると展開の予算を 1 つも減らさず、列×行 (最大 32767×32767) を全部回してタブが固まる

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/gdsParser.ts:85`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/gdsParser.ts:183`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/gdsParser.ts:184`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/gdsParser.ts:204`、`apps/frontend-web/src/components/FileExplorer/Viewers/Common/parseLimits.ts:91`
- 既知: PA-225

AREF の二重ループ (gdsParser.ts:204-208) の継続条件は stop() = full || budget.exhausted だけで、1 回ごとの visit() は budget.enter() に入る。enter() は祖先に同じ名前がある (循環) と cyclic を立てて、深さが maxDepth に達していると tooDeep を立てて、どちらも take() を呼ばずに戻る (parseLimits.ts:92-99)。このため循環または深さ上限に当たる AREF は 1 回も予算を減らさず、cols×rows 回すべて回る。

影響: 1 要素あたり最大約 1.07×10^9 回反復し、各回で確保と三角関数が走る。数百バイトのファイルでもメインスレッドが数十秒〜分単位で止まる (例外にならないので try/catch では止まらない)。PA-225 の修正 (空のセルと無いセルへの AREF) の取りこぼし。

検証: ExpansionBudget.enter (parseLimits.ts:91-100) は、祖先に同じキーがあれば cyclic、深さが maxDepth なら tooDeep を立てて戻る。どちらの道も take() を呼ばない。flattenGDS の AREF の二重ループ (gdsParser.ts:204-208) が止まる条件は、stop() = full || budget.exhausted (:183) だけ。visit (:184-187) の draws(name) はメモ付きで、図形を持つセルなら true のまま。このため、図形を持つ自分自身 (または祖先) への AREF や、深さ 25 (MAX_FLAT_DEPTH、:136) の位置の AREF は、反復が予算を 1 つも減らさない。減るのは、walk が要素ごとに取る 1 回 (:194) だけ。cols/rows は int16 (:85) で、最大 32767×32767 ≈ 1.07e9 回になる。反復ごとに mul と refMat (:108-119) が配列を 2 つ作り、cos/sin を計算する。この 1 反復の仕事だけを node で 1e7 回測ると 161ms で、AREF 1 個あたり約 17 秒。AREF 要素を並べるとその数だけ掛かる (1 要素 60 バイトほど)。止める処理を探した: IcLayoutPreview.tsx:108-110 は全体を arrayBuffer で読み、大きさの上限は無い。flattenGDS はメインスレッドで同期に走る (:90 の applyTop)。例外にならないので、:117 の catch も効かない。limits.test.ts:174 の『自分を置くセル』は SREF だけで、AREF の循環と深さの上限は試していない。前の監査との関係: ExpansionBudget と drawingCells は PA-225 の修正 (2a388f10) で入った。今回のは、その修正の取りこぼし (退行ではない)。

元の候補: FRONTPARSE-5

### SD-33 KiCad の expandVars は置換を 4 回で止めるが長さを見ないので、title_block の値が自分を何度も参照すると、テキスト 1 つが数十 MB に膨らむ

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/kicadSexpr.ts:208`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/kicadSch.ts:262`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/kicadSch.ts:295`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/kicadSch.ts:349`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/kicadSch.ts:379`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/kicadPcb.ts:220`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/kicadPcb.ts:315`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/kicadPcb.ts:433`

expandVars は置換を最大 4 回で打ち切る (自己参照で回り続けないため) が、置換後の長さを見ない。look() が返す値 (TITLE・COMPANY・COMMENTn など) はファイルの title_block の生の文字列で、それ自体に ${...} を含められる。値に k 個の参照があれば 1 回ごとに長さがおよそ k 倍になり、4 回で k^4 倍になる。

影響: 数 KB のファイルでテキスト 1 個あたり数十〜数百 MB の文字列ができ、テキストの数だけ積み上がってタブのメモリを使い切るか、長さ上限で RangeError になる (後者は読み込みの try/catch が受ける)。上限の手前で止まると巨大な文字列を保持したまま描画で固まる。

検証: kicadSexpr.ts:208-223 の expandVars は、`${...}` の置換を最大 4 回くり返す。出力の長さは判定しない。look が返す TITLE/COMPANY/COMMENTn は、title_block の生の文字列 (kicadSch.ts:291-297、kicadPcb.ts:216-222)。schVar (kicadSch.ts:262-274) と varOf (kicadPcb.ts:315-327) は、それを展開せずに返す。TITLE の値が `${TITLE}` を k 個含み、テキストが j 個含むと、4 回後の長さは約 8·j·k^4 文字になる (1 回目 j·8k → 2 回目 8jk² → …)。k=50 で 1 テキスト 5e7 文字 (50MB)。k≥91 なら V8 の文字列の長さの上限 (約 5.4 億) を超えて RangeError になり、EcadPreview.tsx:260 の catch がエラーの表示にする。上限より少し下の値なら、テキスト 1 つあたり数十〜数百 MB の文字列を D.texts・fields・PCB の texts に持つ。テキストを数十個並べれば GB 級になる。呼び出し元は kicadSch.ts:349 (text)・:379 (シンボルのフィールド)・kicadPcb.ts:433。その文字列を PCB は読み込み中に measureText し (textBB、kicadPcb.ts:442 → kicadText.ts textWidth)、描画では毎フレーム fillText する (kicadText.ts:44)。どちらも長さの切り詰めが無い。止める処理を探した: EcadPreview.tsx:163-166 は全体を読み、大きさの上限は無い。ファイルは数 KB で足りる。

元の候補: FRONTPARSE-6

### SD-34 GDS の平坦化の上限は図形の数と訪問の数だけで頂点の数を見ないので、8191 点の多角形を AREF で並べると、タブのメモリを使い切る

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/gdsParser.ts:91`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/gdsParser.ts:128`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/gdsParser.ts:211`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/gdsParser.ts:229`
- 既知: PA-225

XY レコード 1 個は最大で約 8191 点を持てる (長さ 16 ビット)。flattenGDS は配置 1 回ごとにその点列を変換して新しい配列にコピーするが、止める上限は MAX_FLAT_SHAPES (図形 40 万個) と MAX_FLAT_WORK (要素 500 万個) だけで、どちらも頂点数を見ない。

影響: 図形の上限 40 万 × 約 1.6 万個の数値 ≒ 6.5×10^9 個の double。上限に届く前にタブのメモリを使い切って落ちる。ファイルは 70KB 程度で足りる。

検証: XY レコードは長さが 16 ビットなので、最大 16382 個の int32 (8191 点) を持てる (gdsParser.ts:91)。flattenGDS は配置ごとに全点を変換し、新しい配列 pts に積む (:211-218)。打ち切りは図形の数 MAX_FLAT_SHAPES 40 万 (:229) と、訪問の予算 MAX_FLAT_WORK 500 万だけ。どちらも頂点を数えない。図形を持つセルへの AREF は、配置 1 回につき enter で 1、walk の要素で 1 を引くので、予算より先に図形の上限 40 万に当たる。40 万 × 16382 個の double ≈ 6.5e9 個 (約 52GB) で、実際には V8 のヒープの上限 (数 GB) に 3 万図形ほどで届いて落ちる。ファイルは XY 1 つ (65KB) と AREF 1 つで足りる。止める処理を探した: IcLayoutPreview.tsx:108-110 は大きさの上限なしに全体を読む。limits.test.ts:152 の『32767×32767 の AREF が 40 万で止まる』は 4 点の箱だけを試している。前の監査との関係: PA-225 の修正 (2a388f10) の外。SD-32 とは根が別 (5 は予算を減らさない道、7 は頂点を数えない上限) なので、別の件として残す。

元の候補: FRONTPARSE-7

### SD-35 小分子 CIF の単位胞の充填はブロックごとに 20 万原子まで許し、ファイル全体の原子数の上限には非対称単位の原子しか足さないので、ブロックを並べると原子が数千万個になる

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/molecule/cif.ts:187`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/molecule/cif.ts:204`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/molecule/cif.ts:405`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/molecule/cif.ts:448`
- 既知: PA-209

smallMolecule は対称操作 (最大 192 個) で原子を複製し、atoms × ops ≤ 20 万をブロックごとに確かめる (cif.ts:405)。parseCif が LIMITS.maxTotalAtoms と照らす total には small.asym.atoms.length しか足さない (187)。詰め込んだ原子はブロックの数だけ積み上がり、全体の上限が効かない。

影響: 20 万原子に必要なのは約 1000 原子と 192 個の操作 (数十 KB)。そのブロックを並べると、ファイル 1MB 程度で数百万〜1 千万個の原子オブジェクト (GB 級) ができ、タブのメモリを使い切る。

検証: smallMolecule は、atoms × ops > 200,000 のときだけ充填をやめる (cif.ts:405)。対称操作は MAX_SYMOPS 192 個まで (:283・:401)。parseCif は total に small.asym.atoms.length だけを足し (:187)、LIMITS.maxTotalAtoms 250 万 (model.ts:125) と照らす (:204)。充填した packed の原子 (:448、配置ごとに原子のオブジェクトを作る) は数えない。1 ブロックは、約 1040 原子の行 (1 行 15 バイトほど) と 192 個の操作で約 18KB になり、20 万原子を生む。全体の上限が効くのは非対称単位の 250 万原子、つまり約 2400 ブロックで、そこまでに 4.8 億原子を作ることになる。実際には 100 ブロック (約 2MB) で 2000 万原子 (1 個 200 バイトとして約 4GB) になり、タブのメモリを使い切る。止める処理を探した: MoleculePreview.tsx:116 の fetchHead は LIMITS.maxBytes 96MB で、それより十分小さい。パースはメインスレッドで同期に走る (:118)。entries は全部 setFile で持つ。前の監査との関係: PA-209 で直したのは重複判定の計算量で、充填の原子数の上限 (893dbc7a からある) はその外。

元の候補: FRONTPARSE-8

### SD-36 VOX の XYZI の個数をチャンクの長さと照らさず、次のチャンクの位置は contentSize で進めるので、後のチャンクが同じバイトを読み直し、ボクセル数がファイル長の 2 乗で増える

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/VoxPreview.tsx:77`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/VoxPreview.tsx:108`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/VoxPreview.tsx:169`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/VoxPreview.tsx:173`

XYZI の count (u32) をそのままループの回数にし、contentSize とも合計の上限とも照らさない。読み取りはファイルの終わりで DataView が例外を投げるまで続く。一方、次のチャンクの位置は contentSize で進める (108) ので、count が contentSize より大きい XYZI は後続のチャンクの領域まで読み、その後続の XYZI もまた同じ残りを読む。

影響: 1 チャンクのボクセル数は『残りのバイト数 / 4』までだが、チャンクの数だけ積み上がるので合計はファイル長のおおよそ 2 乗で増える。100KB 程度で数千万個のオブジェクトと、それに比例する InstancedMesh の配列 (1 個 64 バイト) になり、メモリを使い切るか RangeError になる。

検証: uncertain を詰めた。VoxPreview.tsx:76-87 は count (u32) をループの回数にし、contentSize とも合計の上限とも照らさない。次のチャンクの位置は contentStart + contentSize + childrenSize (:108)。contentSize=4 の XYZI (12+4=16 バイト) を並べ、それぞれの count を『そのチャンクから終わりまでのバイト数 / 4』にすると、読みはどれも buffer の範囲に収まって例外にならない。合計は Σ(L−16i)/4 ≈ L²/128 になる。L=50KB で約 2e7 ボクセル (1 個 {x,y,z,colorIndex} のオブジェクト)、100KB で約 7.8e7。count が残りより大きいと getUint8 が RangeError を投げるので、外れの個数は弾かれる。ただし、範囲の中に収まる個数は弾かれない。その後、VoxPreview.tsx:171-173 で合計を数え、InstancedMesh(cube, material, totalVoxels) で 1 個 64 バイトの行列と色の配列を確保する (2e7 個なら行列だけで 1.28GB)。止める処理を探した: :138 は res.arrayBuffer() で全体を読み、大きさの上限は無い。パースはメインスレッドで同期に走る。例外は :132 の try が受けるが、メモリを使い切って落ちるのは受けられない。ついでに見つけた点: MAIN のチャンクは walk を再帰で呼ぶので (:63-66)、MAIN を入れ子にすると 12 バイトごとに 1 段深くなる。これは RangeError で、同じ try に落ちるだけ (low 相当、この件に含める)。

元の候補: FRONTPARSE-9

### SD-37 EAGLE の基板の部品×パッケージの図形と、KiCad/EAGLE の回路図のシンボル実体×ライブラリの図形を、展開の予算なしに掛け算している (前者は読み込み時のメモリ、後者は毎フレームの描画)

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/eagleXml.ts:467`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/eagleXml.ts:485`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/eagleXml.ts:703`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/kicadDraw.ts:572`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/kicadDraw.ts:280`
- 既知: PA-230, PA-236

DXF (PA-230)・GDS・3MF の参照の展開には ExpansionBudget が付いたが、EAGLE と KiCad の参照には付いていない。EAGLE の基板は部品ごとにパッケージの図形全部を addPackage で読み込み時に展開する (eagleXml.ts:467-499)。KiCad の回路図は毎フレーム、部品ごとにライブラリのシンボルの図形全部を描き、compBB/symBB も部品ごとに図形全部を走査する (kicadDraw.ts:572-600、280-301)。どちらも出力は『部品の数 × 図形の数』で、ファイル長の 2 乗に比例する。

影響: 数百 KB で数千万〜数億の図形 (EAGLE は読み込み時にメモリを使い切る)、KiCad はパンやズームの 1 フレームごとに数秒〜数十秒止まる。EAGLE の部品とパッケージが数千ずつあれば足りる。

検証: uncertain を詰めた。EAGLE の基板: eagleBoard (eagleXml.ts:457-499) は element ごとに addPackage (:485 → :253-) を呼び、パッケージの子を全部その場で b.line・polys・circs などに展開する。上限も ExpansionBudget も無い。parseLimits.ts / boundedCount / MAX_ は、eagleXml.ts・eagleBin.ts・kicadSch.ts・kicadDraw.ts のどこにも無い (kicadSym.ts だけ)。パッケージに wire 5000 本 (1 本 60 バイト、約 300KB) と element 5000 個 (約 350KB) で 2.5e7 個の図形になり、読み込み中にメモリを使い切る。eagleBin.ts の木も同じ parseEagleTree に入る。KiCad の回路図: drawSchematic は毎フレーム D.comps を全部回し (kicadDraw.ts:572-575)、drawSymbolAt (:265-) がライブラリのシンボルの items を 1 つずつ stroke する。可視範囲の間引きは無い (全部同じ位置に置けば間引いても効かない)。lib_symbols の 1 シンボルに polyline 5000 本、symbol の実体 5000 個 (計 350KB ほど) で、1 フレーム 2.5e7 回の stroke になる。開いた直後の fit (EcadPreview.tsx:240、EAGLE は :193) とパン・ズームのたびに数十秒止まる。EAGLE の回路図も同じ描画に入る。symbolResolver (eagleXml.ts:698-731) のキャッシュのキーには、ファイルに書かれたゲート名がそのまま入る。無いゲート名でも gates[0] に落ちて eagleSymbol を作り直すので、実体ごとに違う名前にすると、実体の数 × シンボルの大きさの CPU になる (メモリは symAdd が既存のキーを飛ばすので増えない)。止める処理を探した: EcadPreview.tsx:163-166 は大きさの上限なしに全体を読む。普通の基板・回路図 (部品 1000 × 図形 50 程度) は 5 万程度で影響しない。前の監査との関係: PA-230 (DXF)・PA-236 (3MF)・PA-225 (GDS) で ExpansionBudget を入れた範囲の外。

元の候補: FRONTPARSE-10

### SD-38 NIfTI は体積のバイト数 (1GB) だけを上限にし、1 枚の断面の画素数を見ないので、断面が平たく広い体積では、ImageData と Float32Array が体積の 8 倍の大きさになり、再描画ごとに 1 億画素以上を回す

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/nifti/niftiParser.ts:290`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/NiftiPreview.tsx:102`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/NiftiPreview.tsx:107`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/nifti/render.ts:56`
- 既知: PA-211

niftiLayout は nx×ny×nz×nvol×bytes ≤ 1GB だけを確かめる。断面の描画は W×H (例: 軸位断なら nx×ny) の ImageData と Float32Array を確保し、renderScalar が W×H 画素を回す。UINT8 で nz=1 なら nx×ny は 2^30 まで通るので、断面のバッファは ImageData 4GB + Float32Array 4GB になる。

影響: 数百 KB〜1MB の .nii.gz で、断面 1 枚に数 GB を確保しようとしてタブが落ちるか RangeError になる。届かない大きさでも 2.7 億画素を描画ごとに回して数秒止まる。

検証 (候補との違いあり): uncertain を詰めた。niftiLayout (niftiParser.ts:275-297) は、nx·ny·nz·nvol·bytes ≤ MAX_VOXEL_BYTES 1GB (:99・:290) だけを見る。断面 1 枚の大きさには上限が無い。SlicePane の draw (NiftiPreview.tsx:96-125) は、W×H の off-screen canvas・new ImageData(W,H)・new Float32Array(W*H) を作り、extractSlice と renderScalar (render.ts:51-62) で W×H 画素を回す。UINT8 で nz=1 なら、1 画素あたり、体積の 1 バイトに対して ImageData 4 + Float32 4 = 8 バイトを確保する。データは実在が要る (niftiParser.ts:312-314 の TRUNCATED)。ただ .nii.gz なら 0 埋めは約 1000 分の 1 に縮み、展開の上限 MAX_INFLATED_BYTES は 1GB (gzip.ts:11)。細部の違い: 最大の 2^30 画素 (32768² 付近) では、ImageData の 4·W·H が 32 ビットを超える。Blink は確保の前に RangeError を投げると見られ、それはビューアの ErrorBoundary に落ちてエラーの表示になる (low 相当)。害が大きいのはその手前で、例えば 16384×16384×1 (体積 256MB、.gz で数百 KB) では ImageData 1GB + Float32Array 1GB を確保し、再描画 (窓の調整・断面の移動) のたびに 2.7e8 画素を 2 回回す。ブラウザでは動かしていないので、落ちるか、確保できて毎回数秒止まるかは、端末のメモリによる。止める処理を探した: fetchNifti は 1GB で切るだけ。fitSlice は表示の縮尺だけで、バッファは原寸のまま作る。前の監査との関係: PA-211 (取得の上限) の外。

元の候補: FRONTPARSE-11

### SD-39 xmlLite の閉じタグの巻き戻しと findDeep/xFind の shift の幅優先が要素数の 2 乗になり、大きさの上限が無いので、数 MB の細工した EAGLE XML でタブが 1 分以上固まる

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/xmlLite.ts:93`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/xmlLite.ts:146`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/eagleXml.ts:89`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/eagleXml.ts:978`

閉じタグは毎回スタックを深い方から全段比べて一致を探す (一致しなければ全段を見て終わる)。閉じていない開きタグを積んだ後に一致しない閉じタグが並ぶと、閉じタグの数 × 深さ回の比較になる。findDeep/xFind は queue.shift() と queue.push(...children) で幅優先に回り、大きな配列では shift が配列のコピーになり、子が非常に多いと push の引数の展開が RangeError になる。parseEagleTree はこれを最大 3 回呼ぶ。

影響: 数百 KB で数秒〜十数秒止まる。数千バイトでは目立たない。

検証 (候補との違いあり): uncertain を詰めた。parseXml の閉じタグ (xmlLite.ts:89-97) は、名前が一致するまでスタックを深い方から全段比べる。一致しなければ全段を見て終わる。閉じていない開きタグを N 個積んだ後に一致しない閉じタグを M 個置くと、N×M 回の比較になる。同じループを node で再現して測ると、N=4 万・M=3 万 (約 340KB) で 2.0 秒。2 乗なので 1MB で約 20 秒、2MB で約 75 秒になる。findDeep (eagleXml.ts:89-96) と xFind (xmlLite.ts:146-154) は、queue.shift() で幅優先に回る。V8 は大きな配列 (large object space) の shift を左詰めの memmove で行うので、O(n) になる。根の直下に 25 万個の子 (約 1MB) を置くと、node で findDeep 1 回が 3.4 秒。board も schematic も無いファイルでは、parseEagleTree (eagleXml.ts:975-985) が findDeep を 2 回とも最後まで回す。子が十数万を超える節では、`queue.push(...c.children)` の展開が RangeError になり、エラーの表示になる (2 乗の道とは別の結果)。止める処理を探した: EcadPreview.tsx:163-166 は全体を読み、大きさの上限は無い。パースはメインスレッドで同期に走る。細部の違い: finder は『数百 KB で数秒〜十数秒』としたが、上限が無いので数 MB で分の単位になる。普通の大きなライブラリ (.lbr) でも、幅優先の列が 3 万を超えると shift が O(n) になり、数秒かかり得る (実物では測っていない)。

severity の見直し (low → medium): low → medium。EcadPreview に大きさの上限が無く、2 乗の仕事なので、ファイルを大きくすれば止まる時間をいくらでも延ばせる (2MB で 1 分を超える)。『数秒の遅れ』ではなく、細工したファイルでタブが固まる型。

元の候補: FRONTPARSE-14

### SD-40 無認証の構成を PUBLIC_BIND_ADDRESS=127.0.0.1 に限らせる SC-77 の検査は LXD の proxy の待ち受けしか見ず、コンテナの Caddy は全アドレスで待つので、LXD のブリッジのアドレスからホストのローカルの利用者や同じブリッジのコンテナが管理者として入れる

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `async-setup.sh:841-853`、`async-setup.sh:4158`、`async-setup.sh:4195`、`async-setup.sh:3844`、`apps/backend-rs/src/api/util.rs:718-751`
- 既知: SC-77 (直しの範囲の外の経路)

SC-77 の直しは、FS_AUTH_ENABLED=false のとき PUBLIC_BIND_ADDRESS がループバックでなければ止める (ALLOW_NO_AUTH_REMOTE で上書き)。これは LXD の proxy の待ち受けだけを見ている。コンテナの中の Caddy は `http://:${APP_SERVICE_PORT}` で全アドレスに待つので、コンテナの eth0 (lxdbr0 の上のアドレス) にも公開サイトが出ている。lxdbr0 にはホストのインターフェースがあり、ホストのどの利用者も、同じブリッジのほかのコンテナも、そのアドレスに直につなげる。無認証の構成のバックエンドは全要求を FS_NO_AUTH_UID の管理者として扱い、SC-6 の Host の検査は IP アドレスの直書きを通す。

影響: PUBLIC_BIND_ADDRESS をループバックにして無認証で動かした構成でも、LXD のホストのローカルの利用者 (別の研究室の利用者など) と、同じ lxdbr0 のほかのコンテナが、管理者として全利用者のファイル・設定・AI チャットに入れる。運用者は SC-77 の検査を通ったので閉じていると考える。

検証 (候補との違いあり): async-setup.sh:844-853 は FS_AUTH_ENABLED が偽のとき PUBLIC_BIND_ADDRESS だけを見て、止めるときの文言自体が『ループバック (127.0.0.1) にする』を勧める。upsert_proxy (634-641) は listen=tcp:${PUBLIC_BIND_ADDRESS}・connect=tcp:127.0.0.1 なので、絞れるのはホスト側の待ち受けだけ。コンテナの Caddy のサイトは 3844・4158・4195 とも `http://:<port>` で bind が無く、コンテナの全アドレス (LXD のネットワークの eth0、Docker のブリッジ) で待つ。コンテナに入りの絞りは無い (nftables は rag_ollama_guard の output の 1 表、4507-4514)。コンテナは `lxc launch` の既定のプロファイル (1151-1154) に置かれ、このホストでは lxdbr0 に 10.172.186.1/24 と fd42:...::1/64 があるので、ホストのどの利用者もコンテナのアドレスに直に繋げる。同じブリッジのほかのコンテナも同様 (LXD のブリッジは既定でコンテナ同士を隔てない)。バックエンドの無認証の枝 (mod.rs:1614-1650) は host_is_this_site だけを見て X-User-ID を無認証の uid・X-User-Is-Admin=true にし、host_allowed (util.rs:742-747) は IP の直書きの Host を無条件に通すので、ブリッジのアドレスを Host にした要求は通る。/api/setup の remote_ip の門 (3914-3915) はブリッジからは 127.0.0.1 にならないので効く。既定は FS_AUTH_ENABLED=true (226、『false は開発用』) で、無認証は珍しい構成 → medium のまま。違い (直し方): finder の『各サイトを 127.0.0.1 に bind』は、Collabora が WOPI のコールバックで host.docker.internal:${APP_SERVICE_PORT} (289・2433-2435 の host-gateway) に来るので、Docker のブリッジのゲートウェイのアドレスも待たないと Office が壊れる。LXD のネットワーク側 (eth0) だけを閉じる bind か入りの規則が要る。補足: 同じ根で、無認証の構成では Docker のコンテナ (Collabora・SearXNG など) もゲートウェイ経由で公開サイトに届き、Host を IP にすれば管理者になる (パーサの乗っ取りが前提)。ホストが lxdbr0 の網を LAN に経路で出しているかは確かめていない。

元の候補: DEPLOY-9

## low

### SD-41 Samba の passdb に写した NT ハッシュを消す・無効にする経路が無く、Authentik でパスワードを変えた後も古いパスワードで SMB に入れ続ける (smb.rs のコメントと sharing.md は逆に『失敗する』と書く)。成り立つのは SMB を有効にした構成だけ

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/smb.rs:92`、`apps/backend-rs/src/api/smb.rs:126`、`apps/backend-rs/src/api/auth.rs:404`、`apps/backend-rs/src/api/auth.rs:447`、`docs/sharing.md:70`
- 既知: SC-33 (検証で『SMB の側は静的には確かめていない』とされた所)

Samba の NT ハッシュは WebDAV の Basic の成功か『SMB アクセスを有効化』のときにだけ smbpasswd -a で書かれ (smb.rs:126 sync_password_if_changed)、消す・無効にする経路がどこにも無い。IdP でパスワードを変えても passdb は前のパスワードのまま。SC-33 で入った end_sessions_of (auth.rs:404) と sweep_departed_sessions (auth.rs:447) はセッションの行・管理者の付与・長い接続だけを終え、passdb には触れない。

影響: SSO のパスワードを盗まれた利用者がパスワードを変え、管理者が SC-33 の手段でセッションを全部切っても、盗んだ者は 445 に届く限り古いパスワードで SMB から被害者の全ファイルを読み書きし続けられる (被害者が次に WebDAV か有効化ダイアログを通るまで)。

検証 (候補との違いあり): 写す処理: run_smbpasswd (api/smb.rs:92-121、`smbpasswd -s -a` だけ) を呼ぶのは sync_password_if_changed (smb.rs:126) だけ。呼び手は (1) /dav の Basic の成功 (api/mod.rs:1663-1670 → smb.rs:278 sync_after_webdav_auth) と (2) 設定画面の有効化 POST /api/v1/internal/smb/enable (mod.rs:818 → smb.rs:206、webdav_login で確かめてから)。OIDC のログインはパスワードを見ないので写さない。消す・無効にする処理: backend の Rust と async-setup.sh に `smbpasswd -x/-d`・`pdbedit -x/-d` は無い (grep。async-setup.sh:2928-2930 の pdbedit -P はロックアウトの方針、smb.rs:151 の pdbedit -u は有無の確認だけ)。end_sessions_of (api/auth.rs:404-409) は delete_by_uid・oidc_admin_uids.revoke・announce_sessions_ended だけで、管理者の DELETE /admin/sessions/:uid (auth.rs:414) も sweep_departed_sessions (auth.rs:447-470) もこれを呼ぶだけ。logout_handler (auth.rs:1128-1159) も passdb に触れない。smb.conf は passdb backend = tdbsam・unix password sync = no・obey pam restrictions = no (async-setup.sh:2902-2904) で、SMB の照合は passdb の NT ハッシュだけ。候補との違い: (a) 去った利用者の側は、tdbsam の行は NSS (SSSD) の Unix アカウントに対応づくので、SSSD から消えた後は SMB でも通らない見込み (Samba の中の挙動は静的には確かめていない)。sharing.md:71 は削除した利用者の passdb が残ることと pdbedit -x を既に案内している。成り立つのは主にパスワードの変更 (と、アカウントは残して強制ログアウトした場合) で、smb.rs:12-14 のコメントと sharing.md:70 は『Samba 側が古くなり SMB ログインが失敗する』と書くが、失敗するのは新しいパスワードで、古いパスワードは通り続ける。sharing.md:70 の『Web UI で再認証すれば再同期』も、通常の Web ログイン (OIDC) では同期しない (同期は WebDAV と有効化のダイアログだけ、sharing.md:53 のとおり)。(b) 既定では起きない: FS_SMB_ENABLED の既定は false (async-setup.sh:277、smb.rs:28)、無効なら configure_samba が smbd を止める (async-setup.sh:2879-2882)。remaining.md・prs に passdb の失効の記述は無い (grep)。severity は SC-26・SC-27・SC-33 (盗んだ資格が失効の後も残る型、どれも low) にそろえて low のまま。期限が無い点はこの型の中で一番長い。

元の候補: AUTH-1

### SD-42 ログアウト・管理者の強制ログアウト (SC-33)・去った利用者の掃除は、そのセッションで始めたチャットのターンを止めず、ターンは最大 40 手まで利用者として道具を使い続ける

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/ai_chat/runtime.rs:1505`、`apps/backend-rs/src/ai_chat/persistence.rs:50`、`apps/backend-rs/src/ai_chat/persistence.rs:84`、`apps/backend-rs/src/api/auth.rs:404`、`apps/backend-rs/src/api/auth.rs:1128`、`apps/backend-rs/src/ai_chat/live_turns.rs:1`
- 既知: SC-26 (長い接続をセッションに結び付けた修正の横の経路)

POST /ai/chat はターンを tokio::spawn で切り離して走らせ (runtime.rs:1505)、ターンは読み手より長く生きる設計 (live_turns.rs の冒頭)。SC-26 の SessionBinding は SSE の本文を切るだけで、ターンそのものは止めない。止める仕組み (active_turns の CancellationToken、persistence.rs:84 stop_turn) はあるが、end_sessions_of (auth.rs:404)・logout_handler (auth.rs:1128)・sweep_departed_sessions のどれも呼ばない。session_id の無い要求のターンは active_turns に載らず (persistence.rs:50-53)、利用者からも止められない。

影響: 盗んだ Cookie でフルアクセスのターン (や task の委任) を始めておけば、被害者のログアウトや管理者の強制ログアウトの後も、そのターンが終わるまで被害者として書き込み・削除・外部への取得を続けられる。時間はターンの手数で限られる。

検証: ターンの実行: chat (ai_chat/runtime.rs:1517-) → with_sse_stream (runtime.rs:1486-1511) が tokio::spawn で run_turn_stoppable(turn_guard.stop_token(), chat_stream_inner(state, uid, ...)) を切り離して走らせる。ターンの中は uid だけで動き、SessionBinding も still_holds も見ない (ai_chat の中に SessionBinding/session_ended の参照は無い、grep)。読み手が居なくなっても止めない設計 (live_turns.rs:1-11、runtime.rs:592-601 は読み手の不在を『Stopped』の印にするだけ)。SC-26 の end_streams_with_session (api/auth.rs:380-398) は応答の SSE の本文を take_until で切るだけで、spawn したターンには届かない。止める部品 stop_turn (ai_chat/persistence.rs:84-96) の呼び手は POST /ai/chat/stop (runtime.rs:1590) とテストだけで、logout_handler (auth.rs:1128-1159)・end_sessions_of (auth.rs:404-409)・sweep_departed_sessions (auth.rs:447-470)・frontchannel_logout_handler は呼ばない。announce_sessions_ended の購読者は session_ended (SSE の包み) と共同編集だけ。session_id の無い要求は active_turns に載らない (persistence.rs:50-53) ので、本人も止められない。書き込みの自動実行: ApprovalPolicy::from_request (approval.rs:25-40) は要求の permission_mode=full (管理者の ai_chat_full_access_enabled の既定は true、ai_chat/config.rs:69-70) か auto_approve_kinds で確認待ちを飛ばすので、盗んだ Cookie の持ち主が要求の時に選べる。上限は AI_AGENT_MAX_STEPS (既定 40、ai_chat/mod.rs:43)。

元の候補: AUTH-2

### SD-43 IdP から去った利用者 (SC-33 の掃除の対象) や管理者がセッションを切った利用者が作った共有リンク・公開ページは、作成者の uid のまま動き続け、書き込み可の共有なら書き込みも続く

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/shares.rs:926`、`apps/backend-rs/src/api/shares.rs:1117`、`apps/backend-rs/src/api/shares.rs:2088`、`apps/backend-rs/src/api/pages.rs:444`、`apps/backend-rs/src/api/auth.rs:447`
- 既知: SC-33 (修正がセッションの行に閉じている)

公開の共有は load_public_share_record (shares.rs:926) で期限とパスワードの Cookie だけを見て、作成者がまだディレクトリに居るか・セッションを切られたかを見ない。load_public_share (shares.rs:1117) と公開ページ (pages.rs:444) は作成者の uid で check_visible を取り、uid の持ち物と ACL はアカウントが消えても inode に残るので通る。SC-33 の end_sessions_of と sweep_departed_sessions はセッションの行だけを消し、共有・公開ページに触れない。

影響: 退職・不正で IdP から外し、SC-33 でセッションを全部切った利用者でも、前もって作った共有リンク (書き込み可を含む) と公開ページを通して、自分のファイルと自分に共有されていたチームのフォルダを読み続け、書き込み可の共有なら書き込み続けられる。管理者が共有を 1 件ずつ消すまで続く。

検証: 公開の共有: load_public_share_record (api/shares.rs:927-948) は sharing_enabled・get_share・is_share_valid (期限)・ensure_share_cookie だけ。load_public_share (shares.rs:1117-1151) は作成者の uid で check_visible (shares.rs:1145)。check_visible (api/util.rs:191-212) は is_admin_uid → 物理ストレージの迂回 → inode.is_visible_by_owner_or_acl(uid) (common/inode.rs:279-287、owner_uid の一致・ACL の uid の文字列・`*`) → ゴーストの可視性で、uid が NSS に居るかは見ない。ACL の主体は uid の文字列と `*` だけで、グループを NSS で引き直す分岐も無い (uid_is_member_of の呼び手は vfs/attr.rs:258 と files.rs:3443 だけ)。したがって去った利用者の持ち物と、その uid を名指しした ACL・`*` の物は通り続ける (管理者の判定は NSS のグループなので外れ、管理者の素通しは無くなる)。書き込み: upload_public_share_file (shares.rs:2088-) は load_public_share_record と allow_write の後、作成者 (scope の owner) で書く。公開ページ: pages.rs:440-447 は page.owner_uid で check_visible するだけ。SC-33 の end_sessions_of (auth.rs:404-409)・sweep_departed_sessions (auth.rs:447-470) はセッションの行・管理者の付与・長い接続だけで、shares・pages の表に触れない。docs/sharing.md にも『作成者が去った後の共有』の記述は無い (grep)。管理者は一覧 (shares.rs:225 で管理者には全件の token) から 1 件ずつ消せる。

元の候補: AUTH-3

### SD-44 ネイティブのバイナリの起動時のプローブ (--help・--list-devices) と nvidia-smi・rocminfo・ldconfig は環境を空にせずに動き、索引ワーカー (rag-index) と whisper サービス (rag-ai) では親の鍵 (内部トークン・AI トークン・Qdrant の鍵) を子に渡す。root のバックエンドでは環境を空にしても守るものは増えない

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `apps/backend-rs/src/common/native_binaries.rs:676`、`apps/backend-rs/src/common/native_binaries.rs:141`、`apps/backend-rs/src/common/native_binaries.rs:934`、`apps/backend-rs/src/common/process.rs:233`、`apps/backend-rs/src/api/mod.rs:396`
- 既知: prs/security-review-fixes-2026-10-06.md の『気づいた別の問題』(763 行、ネイティブのプローブ)。前回の『見ていない範囲』

run_probe_command (native_binaries.rs:676) は Command::new(executable_path) に GGML_BACKEND_STATE_DIR を外し LD_LIBRARY_PATH を足すだけで、process::clear_environment (process.rs:233、SR-38 で子の環境を許可の表に絞る部品) を通さない。command_succeeds (141)・ldconfig・nvidia-smi・rocminfo も同じ。バックエンドは起動時に warm_resolution_cache (mod.rs:396 → native_binaries.rs:934) でこれを root のまま走らせ、状態の画面とチャットの問い合わせでも走る。索引ワーカー (rag-index) と whisper サービス (rag-ai) の中でも同じ。

影響: 細工できる入力は無いので、単独では境界を越えない。ただしプローブの経路 (ネイティブのバンドル・GPU ドライバ・それが読む設定) のどこかに欠陥があれば、root で全部の鍵を持った状態になる。分けた uid の設計 (SR-37・SR-44) と揃っていない多層防御の穴。

検証 (候補との違いあり): run_probe_command (common/native_binaries.rs:676-) は Command::new(executable_path) に env_remove(GGML_BACKEND_STATE_DIR) と llama.cpp の LD_LIBRARY_PATH を足すだけで env_clear も process::clear_environment (common/process.rs:233-249) も通らない。command_succeeds (native_binaries.rs:141-147)・ldconfig_has_library (149-) も同じ。env_clear / clear_environment の呼び手は converter.rs:518・convert_broker.rs:434・embedding_native.rs:268・rag_index_worker/child.rs:42 だけ (grep)。プローブを走らせるのは: バックエンドの起動時 (api/mod.rs:396 warm_resolution_cache)・状態の画面とチャット (ai_chat/status_payload.rs:395-420・rag_search.rs:941・startup_benchmarks.rs)・索引ワーカー (rag_index_worker/qdrant.rs:96・whisper.rs:251)・llama-native-launcher (bin/llama-native-launcher.rs:35-49)。バックエンドは自分の環境から秘密を消さない (common/env.rs の set/remove だけ、起動時の消去は無い)。候補との違い: (a) root のバックエンドのプローブは root の子なので、環境を空にしても /etc/rag-system/backend.env (0600 root) と /proc を読めることに変わりは無く、『鍵を全部持ったまま root で走る』の害は環境の継承でなく root で動くこと自体 (fix の後半の Converter で動かす案だけが効く)。環境の継承に意味があるのは rag-index と rag-ai の中で、索引ワーカーは forbid_inspection で dump 不可にして子の環境を空にしている (SR-38) のに、プローブの子だけが内部トークン・AI トークン・QDRANT_API_KEY を持つ。(b) プローブは細工できる入力を読まない (決まった引数、入力のファイル無し)。本番の native-stack はペイロードの展開で root:root・umask 022 (async-setup.sh:2235-2251、SR-82) なので、非特権のローカルの利用者は差し替えられない。dev は /opt/rag-system がホストのリポジトリ (SC-79 の残り)。prs/security-review-fixes-2026-10-06.md の SR-38 の節で『細工できる入力を読まず、信頼できるバイナリを決まった引数で動かすだけ』として意図して外し、『気づいた別の問題』で『同じ clear_environment に寄せると表がそろう』と残したもの。堅牢化の low のまま。

元の候補: AUTH-5

### SD-45 AI トークンを既定のヘッダに持つ ai_client を、AI のサービスでない SearXNG と Qdrant への要求にも使うので、AI ゲートウェイの鍵がそれらのコンテナ (と、外の SearXNG を指す構成ではその運営者) に渡る

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `apps/backend-rs/src/api/mod.rs:248`、`apps/backend-rs/src/common/http.rs:63`、`apps/backend-rs/src/ai_chat/searxng.rs:270`、`apps/backend-rs/src/ai_chat/searxng.rs:307`、`apps/backend-rs/src/api/ai.rs:811`、`apps/backend-rs/src/workers/photo_search_index_worker.rs:211`、`apps/backend-rs/src/ai_chat/rag_search.rs:1032`、`apps/backend-rs/src/common/openai_compat.rs:84`

state.ai_client は ai_client_builder(ai_internal_token) で X-Internal-Token (AI トークン) を既定のヘッダに持つ (mod.rs:248、http.rs:63)。これを AI のサービス以外にも使っている: SearXNG の検索 (searxng.rs:270、URL は SEARXNG_URL、既定は compose の SearXNG)、Qdrant の scroll と検索 (ai.rs:811、photo_search_index_worker.rs:211、rag_search.rs:1032)。openai_compat.rs:84 は『X-Internal-Token は第三者に渡してはならない』として専用の client を作っているが、SearXNG と Qdrant には同じ配慮が無い。

影響: 外部の検索エンジンの応答を解析する SearXNG のコンテナや Qdrant のコンテナが乗っ取られると、AI ノードのゲートウェイで推論・モデルの pull (ディスクを埋める)・文字起こしを使える。SEARXNG_URL を外のインスタンスに向けた構成では、その運営者に鍵が渡る。境界は越えないが、鍵を AI のサービスに限る設計 (remaining.md 12) から外れる。

検証: api/mod.rs:241-248 で ai_client = ai_client_builder(ai_internal_token) を作り、common/http.rs:63-69 が default_headers(internal_token_headers(..)) で全要求に X-Internal-Token (AI トークン) を付ける。これを AI のサービス以外に使う所: SearXNG の検索 (ai_chat/searxng.rs:270-278、URL は SEARXNG_URL、既定 http://127.0.0.1:8080、searxng.rs:306-307)、Qdrant の scroll (api/ai.rs:810-818)、写真検索の索引ワーカーの Qdrant (workers/photo_search_index_worker.rs:211)、RAG の検索 (ai_chat/rag_search.rs:1031 → common::qdrant::query_points(&state.ai_client, ..))。Qdrant には api-key を別に付けるが、X-Internal-Token も一緒に乗る。対して openai_compat は第三者に渡さないよう既定のヘッダの無い client を使う (openai_compat.rs:84)。compose の qdrant・search のネットワークは internal でなく外へ出られる (async-setup.sh:2520-2522、SC-80 で分けたが egress は残る) ので、乗っ取られたコンテナから AI ノードのゲートウェイ (AI_GATEWAY_PORT、トークンの一致だけを見る、async-setup.sh:3846-3849) に届く。AI トークンで通るのは、ゲートウェイの Ollama の推論と pull・whisper・OCR・顔・CLIP と、バックエンドの worker-config (ensure_internal_or_ai_request) だけ。remaining.md・prs に記述は無い (grep)。前提は SearXNG・Qdrant のコンテナの乗っ取り (外の検索エンジンの応答の解析など) か、管理者が SEARXNG_URL を外のインスタンスに向けた構成で、得るものも限られるので low のまま。

元の候補: AUTH-6

### SD-46 ログアウト・強制ログアウトの後も、それより前に開いた Collabora の編集画面 (coolwsd の WebSocket) は切られない。SC-27 の sid の検査は coolwsd がホストへ WOPI の要求を送ったときにしか効かない

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/wopi.rs:215`、`apps/backend-rs/src/api/wopi.rs:236`、`apps/backend-rs/src/api/auth.rs:1128`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/DocumentPreview.tsx:92`、`async-setup.sh:3878`
- 既知: SC-26・SC-27 (長い接続とトークンをセッションに結び付けた修正の横の経路)

SC-27 で WOPI の JWT に sid を入れ、validate_wopi_token (wopi.rs:215) がセッションの生存を見るようになったが、効くのは coolwsd がホストに WOPI の要求 (CheckFileInfo・GetFile・PutFile) を送ったときだけ。coolwsd は文書を開くときに CheckFileInfo/GetFile を 1 回呼んだ後、編集の WebSocket (/cool、Caddy から coolwsd へ直接、async-setup.sh:3878) をトークンで再検証しない。ホストから coolwsd の編集のセッションを閉じる経路 (adminws など) も使っていない。

影響: 盗んだ Cookie で発行したトークンで Office の文書を開いておけば、被害者のログアウトや管理者の強制ログアウト (SC-33) の後も、その文書を開いている間は、同じ文書を開いている正しい利用者の入力をリアルタイムに読み続けられる。攻撃者の保存 (PutFile) は 401 になるが、編集は coolwsd の中の共通の文書に入るので、正しい利用者の保存で書き込まれうる。

検証: バックエンドの側は主張どおり: validate_wopi_token (api/wopi.rs:215-234) の sid の検査 (SessionBinding::still_holds) は CheckFileInfo・GetFile・PutFile の要求のときだけ走る。logout_handler (auth.rs:1128-1159)・end_sessions_of (auth.rs:404-409) は announce_sessions_ended だけで、その購読者は SSE の包み (auth.rs:360-398) と共同編集の WebSocket だけ。coolwsd の編集の WebSocket は Caddy から coolwsd へ直接 (`/cool collabora -`、async-setup.sh の CADDY_PROXY_ROUTES) で、バックエンドを通らない。ホストから coolwsd のビューを閉じる経路も無い (/cool/adminws は Caddy で 403、async-setup.sh:3890、バックエンドからの呼び出しも無い、grep)。フロントは access_token を cool.html の URL に入れて iframe を開くだけ (DocumentPreview.tsx:92)。SC-26 の修正で共同編集 (テキスト) には session_ended の枝を入れたが、Office の編集は同じ手当てを受けていない。確かめていない点: coolwsd が編集中に CheckFileInfo を呼び直すか、PutFile が 401 のときに別の参加者のトークンで保存し直すか (coolwsd のソースは見ていない)。したがって『攻撃者の入力が他の参加者の保存に乗る』は coolwsd の挙動次第。前提は SC-26・SC-27 と同じ Cookie の写しで、届くのは開いていた文書だけなので low のまま。

元の候補: AUTH-7

### SD-47 AI ゲートウェイのある構成 (AI ノードは常に、メインノードは AI_GATEWAY_ENABLED=true のとき) では、AI トークンを環境に持つ rag-ai がゲートウェイを通って Ollama の推論と pull を使える。ただし SC-24 が守ったモデルの改ざんはゲートウェイの経路の絞りで閉じたまま

- 攻撃者: 細工したファイルを置く人
- 場所: `async-setup.sh:445`、`async-setup.sh:3813`、`async-setup.sh:3849`、`async-setup.sh:520`、`apps/backend-rs/src/workers/whisper_service.rs:277`
- 既知: SC-24

SC-24 はローカルの Ollama のポートへの接続を root・rag-index・caddy・ollama の uid に限った。AI トークンは設定の表で a・w (ai-worker.env・whisper.env) にも書かれ (async-setup.sh:445)、rag-ai で動く yomitoku・face・clip・whisper が環境に持つ。AI ノードでは AI ゲートウェイが常に有効で、トークンを照合した後 Caddy (許された uid) が /ollama/* を Ollama に中継する (async-setup.sh:3826-3849、許す経路は推論と /api/pull)。rag-ai のプロセスは自分のノードのゲートウェイの待ち受けに届くので、uid の制限の外から Ollama を使える。

影響: 細工したファイル (OCR・顔・CLIP・Whisper が解析するもの) で rag-ai のサービスを乗っ取った者は、ゲートウェイを通して Ollama で推論し (GPU を占有)、/api/pull で任意のレジストリのモデルを落としてディスクを埋められる。create・copy・delete・push はゲートウェイが断るので、使われているモデルの差し替えはできない。

検証 (候補との違いあり): 事実: FS_AI_INTERNAL_API_TOKEN は設定の表で cbaiw (async-setup.sh:445) で、ai-worker.env (rag-yomitoku・rag-face・rag-clip) と whisper.env (rag-whisper、照合のため whisper_service.rs:277) に入り、どれも rag-ai で動く。rag-ollama-guard (async-setup.sh:4485-4527) は Ollama のポートへの接続を root・rag-index・caddy・ollama の uid に限るので rag-ai は直接は繋げないが、ゲートウェイ (async-setup.sh:3813-3852、`http://:${AI_GATEWAY_PORT}` で全アドレスに待つ) はトークンの一致だけを見て、caddy の uid で Ollama に中継する。送り手の uid は見ない。ゲートウェイは AI ノードでは常に有効 (async-setup.sh:878)、メインノードの既定は無効 (async-setup.sh:189)。候補との違い (SC-24 の目的との照合): SC-24 (prs/security-review-fixes-2026-10-07.md の段 10、plan/done/security-review-fixes-2026-10-07.md の決めること 6、async-setup.sh:4485-4492 のコメント) が守ったのは『乗っ取られた変換器・rag-ai・rag-index がモデルを消す・既存の名前で SYSTEM を差し替えたモデルを作り、全利用者のチャットに指示を入れる』こと。ゲートウェイの Ollama の経路は推論・情報・pull だけで (async-setup.sh:3821-3823)、create・copy・delete・push・blobs は 403 なので、rag-ai からもモデルの改ざんはできない。pull は名前に登録所のホストが入るので、既存のモデルの名前に攻撃者の中身を入れることもできない。残るのは推論 (GPU の占有) と pull (ディスクを埋める) で、rag-ai は元々 GPU を使い、データディレクトリの中に書けるので、足される力は小さい。もとの SC-24 の調査も『AI ノードの rag-ai から盗んだ AI 用のトークンでゲートウェイ越しに』を問題にしており、修正は経路を絞る形で受けた。前提はパーサの任意コード実行で、得るのが DoS 程度なので low のまま。

元の候補: AUTH-8

### SD-48 SC-33 の去った利用者の掃除は『セッションの行を持つ全員が NSS に居ない』ときは何もしないので、行を持つのが去った利用者だけの間は、その人のセッションが切られない

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/auth.rs:435`、`apps/backend-rs/src/api/auth.rs:447`、`apps/backend-rs/src/stores/session_store.rs:57`
- 既知: SC-33

departed_uids (auth.rs:435-441) は、uids が空でなく、居ない者の数が uids の数と等しいとき、ディレクトリの不通とみなして空を返す。uids は session_store.uids() の行のある uid で、期限切れの行は誰かが次にログインしたとき (create の掃除、session_store.rs:57-) にしか消えない。したがって行を持つのが去った利用者だけ (小さな構成、他の利用者がしばらく Web にログインしていない、ほかの行が掃除済み) なら、掃除は何回回っても何もしない。

影響: IdP から消した利用者が、その時点でセッションの行を持つ唯一の利用者なら、SC-33 の自動の掃除は効かず、セッション (非管理者なら最大 7 日) と、そこから開いた SSE・共同編集・WOPI のトークンが残る。管理者が手で DELETE /admin/sessions/:uid を呼べば切れる。

検証: departed_uids (api/auth.rs:435-441) は `!uids.is_empty() && departed.len() == uids.len()` のとき空を返す。uids は session_store.uids() (stores/session_store.rs:154-159、`SELECT DISTINCT uid FROM auth_sessions` で期限の条件なし)。期限切れの行は create の中 (session_store.rs:63-66) でしか消えないので、誰かがログインするたびに古い行は減る。結果、行を持つのが去った利用者だけ (1 人で使う構成・ほかの利用者の行が掃除済み・しばらく誰も Web にログインしていない) なら、5 分ごとの掃除 (auth.rs:447-470) は何回回っても end_sessions_of を呼ばない。ディレクトリの応答を利用者の集合と別に確かめる処理 (既知の管理者グループや固定のアカウントの getgrnam/getpwnam) は無い。この近道は prs/security-review-fixes-2026-10-07.md の SC-33 の行に『誰も居なければディレクトリの不通とみなして何もしない』と書かれ、テスト a_users_sessions_can_be_ended_and_departed_users_are_found が固定しているが、行を持つのが去った者だけの場合の扱いは書かれていない。remaining.md にも無い。管理者が DELETE /api/v1/internal/admin/sessions/:uid (api/mod.rs:833、auth.rs:414) を呼べば切れる。

元の候補: AUTH-10

### SD-49 設定画面の認証のスイッチ (PATCH /config の auth_enabled=false) は SC-77 の確認 (ループバック以外への無認証の公開は ALLOW_NO_AUTH_REMOTE が要る) を通らず、保存した値はセットアップを流し直しても残り、確認も出ない。管理者の操作なので境界は越えず、SC-77 の不変条件の堅牢化の抜けとして low

- 攻撃者: 管理者の誤操作 (堅牢化)
- 場所: `apps/backend-rs/src/api/config.rs:462`、`apps/backend-rs/src/api/config.rs:681`、`apps/backend-rs/src/main.rs:195`、`apps/frontend-web/src/components/Config/UnifiedConfigForm.tsx:1222`、`async-setup.sh:226`、`async-setup.sh:793`、`async-setup.sh:844`
- 既知: SC-77

update_config は管理者なら auth_enabled をそのまま保存し (config.rs:462-464)、その場で no_auth の旗を立てる (config.rs:681)。設定画面 (Settings が UnifiedConfigForm を使い、UnifiedConfigForm.tsx:1222 にスイッチ) から 1 回の操作で無認証になる。SC-77 の確認はセットアップの TOML の FS_AUTH_ENABLED だけを見る (async-setup.sh:844-851)。運用者が FS_AUTH_ENABLED を書いていなければ、その値は FS_ENV_DEFAULTED (async-setup.sh:793-801) に入り、バックエンドは起動時に設定 DB の値を既定値より優先する (main.rs:195 `overlay(overlay(defaults, stored), explicit)`) ので、画面で切った認証はセットアップを流し直しても戻らず、確認も出ない。

影響: 管理者が設定画面で認証を切ると (誤操作や、Cookie を盗んだ者の 1 時間の管理者のセッションでも)、PUBLIC_BIND_ADDRESS に届く全員が、IP の直書きの Host で全 API に管理者として入れる。セッションの失効 (SC-33・FS_SESSION_GENERATION) では止まらない。SC-77 が『明示の確認があるときだけ』とした状態に、画面からは確認無しで入る。

検証 (候補との違いあり): 事実は主張どおり: update_config (api/config.rs:438 で is_admin_uid、462-464 で payload.auth_enabled をそのまま保存) の前後にバインドのアドレスや ALLOW_NO_AUTH_REMOTE の確認は無く、config.rs:681 で no_auth の旗をその場で立てる。画面のスイッチは UnifiedConfigForm.tsx:1222 の checkbox で、確認のダイアログは無い。SC-77 の確認は source_config の FS_AUTH_ENABLED だけを見る (async-setup.sh:841-852)。運用者が書かなかった b の設定は RAG_DEFAULTED_SETTINGS に入り (async-setup.sh:794-802)、バックエンドは overlay(overlay(defaults, stored), explicit) (main.rs:195) で DB の値を既定値の上に置くので、画面で切った認証は流し直しでも戻らず、セットアップの確認も既定の true を見て通る。候補との違い (攻撃者と severity の扱い): 前提は管理者の操作で、脅威モデルの『管理者ができて当然のこと』に当たる。盗んだ管理者のセッションを恒久の全開放に変えられる点も、管理者は同じ PATCH /config で OIDC の issuer・client (config.rs:646-656) を替えるなど別の恒久の手段を元から持つので、足される力は無い。残るのは SC-77 が入れた『ループバック以外の無認証は明示の確認があるときだけ』が画面の経路で成り立たないこと (誤操作の防止、流し直しで気づけない) で、SC-77 と同じ堅牢化の low。attacker は『未認証のインターネット利用者』ではなく、管理者の誤操作の後に届く全員。

元の候補: AUTH-11

### SD-50 アップロードの空き容量の下限は要求ごとに書く前と 64 MiB おきに見るだけで、書きかけの量を合算しないので、並列の要求で下限を要求の数 × 64 MiB まで下回れる (書き込みの共有の量の上限も取り込みの直前にしか取らない)

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/upload.rs:1178`、`apps/backend-rs/src/api/upload.rs:1218`、`apps/backend-rs/src/api/shares.rs:2152`、`apps/backend-rs/src/api/shares.rs:2222`
- 既知: SC-40

DiskFloor は要求ごとに書く前と 64 MiB ごとに statvfs を見るだけで、並列の要求の書きかけの量を足し合わせない。N 本が同時に書けば、下限 (既定 1 GiB) を最大 N × 64 MiB 下回るまで気付かない。書き込みの共有では、要求ごとに『残り』を書く前に読むだけで、取るのは取り込みの直前 (reserve) なので、並列の要求は皆、残りいっぱいまで一時領域に書ける。

影響: 書き込みの共有の URL を知る人が、並列のアップロードでデータディレクトリのディスクを埋め、メタデータの DB の書き込みを失敗させられる (下限の SC-40 の狙いが並列では効かない)。一時ファイルは失敗すれば消えるので、埋まるのは一時的。

検証 (候補との違いあり): upload.rs:1196-1215 ensure は statvfs の空きと floor+incoming を比べるだけ、upload.rs:1218-1226 wrote は 64 MiB (DISK_FLOOR_RECHECK_BYTES、upload.rs:1171) ごとにしか見ない。並列の要求の書きかけを足し合わせる数は無い。公開共有のアップロード (shares.rs:2088-) は shares.rs:2150-2157 で usage を読んで room を決め、DiskFloor::enter(0) (shares.rs:2158)、書きながら room と floor.wrote (shares.rs:2187-2195) を見て、取る (reserve) のは本文を全部書いた後の shares.rs:2222。並列の要求はそれぞれ room いっぱい (1 要求は BODY_LIMIT_FILE 1 GiB まで) を一時領域 (upload.rs:1157-1160、データディレクトリの scratch) に書ける。細部の違い: finder は『埋まるのは一時的』とするが、本文の受け取りに期限が無く (Caddy の global options・reverse_proxy に timeouts なし、async-setup.sh:4007-4021・3947-3955)、64 MiB 未満で止めて本文を細く送り続ければ再検査が来ないので、相手が接続を開けている間は持ち続けられる。それでも量は接続の数 × 64 MiB 弱で、SC-40 (low) と同じ型の多層防御の穴なので low のまま。

元の候補: FILES-8

### SD-51 FUSE の create・mkdir・rename は validate_component_name を通らないので、バックスラッシュや制御文字の名前がプールの仮想の木に入り、ZIP の流し出しはそれを項目名にそのまま書く

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `apps/backend-rs/src/vfs/file.rs:191`、`apps/backend-rs/src/vfs/dir.rs:125`、`apps/backend-rs/src/vfs/file.rs:905`、`apps/backend-rs/src/api/files.rs:2940`、`apps/backend-rs/src/common/names.rs:1`
- 既知: SR-55 (名前に制御文字が来る前提)

names.rs は『木に名前を入れる全ての入口が validate_component_name を通る』と定めるが、FUSE の create・mkdir・rename は UTF-8 かどうかしか見ない (local_fs_backend は自前で検査するが、プールの object バックエンドは見ない)。カーネルは '/' と NUL しか止めないので、'\\' や改行・ESC などの制御文字、255 バイトを超える名前が入る。stream_zip_response はその名前を `prefix/relative` のまま zip.start_file に渡すので、`..\\..\\x.bat` のような項目を含む ZIP が共有のダウンロードで配られる。

影響: 共有フォルダに FUSE で書ける人が、バックスラッシュを区切りとして扱う展開ツールで ZIP の外へ書き出される項目名や、ログ・端末を乱す制御文字の名前を、ほかの利用者や共有の受け手のダウンロードに混ぜられる。

検証: vfs/file.rs:180-197 create、vfs/dir.rs:116-131 mkdir、vfs/file.rs:877-916 rename は name.to_str() (UTF-8 か) だけを見て EILSEQ を返し、ほかの検査は無い。VFS とストアで validate_component_name を呼ぶのは storage/local_fs_backend.rs:29-32・105 (fs バックエンドの safe_child_path) だけ (grep で確かめた)。既定のプール (object_storage_backend) とメタデータの側は名前を見ないので、カーネルが止めない '\\'・改行・ESC などの制御文字の名前が入る。common/names.rs:1-9 の入口の一覧に FUSE は無い。ZIP: collect_directory (files.rs:2741-2748) と walk_directory (files.rs:2768) は名前から `{prefix}/{relative}` を作り、stream_zip_response (files.rs:2939-2941) の zip.start_file にそのまま渡す。マウントは allow_other (main.rs:930) で、書き込みは FUSE の ACL (req.uid) で決まる。Samba も同じマウントを全利用者に出す (async-setup.sh:2917-2920) が、SMB から '\\' や制御文字の名前を作れるかは確かめていない。STORAGE の候補 (SD-59 は Google Drive の '/' の名前) とは別の入口で、重複ではない。

元の候補: FILES-9

### SD-52 link-status は対象が見えるかだけを確かめ、ルートまでの全祖先の共有・公開ページを作成者も祖先の可視性も問わずに数えて、inherited_shared / inherited_published を返す

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/files.rs:532`、`apps/backend-rs/src/api/files.rs:567`、`apps/backend-rs/src/api/files.rs:583`、`apps/backend-rs/src/api/files.rs:603`
- 既知: SR-54 (link-status を 404 にしたが中身は見ていない)

get_link_status は対象の check_visible だけを見て、ルートまでの全祖先について list_shares_for_inode と list_pages を引き、誰が作った共有・公開ページかを問わずに inherited_shared / inherited_published を返す。祖先が呼び手に見えるかも見ない。

影響: 他人のフォルダの中の 1 ファイルだけを共有された利用者が、そのファイルや見えない上位のフォルダに、持ち主が公開リンク・公開ページを作ったかどうかを知る。中身は漏れない。

検証: files.rs:532-546 は対象の check_visible だけ。files.rs:567-578 で parent_id を辿って chain を作り (祖先の check_visible は無い)、files.rs:582-600 で各祖先の list_shares_for_inode を作成者で絞らずに見て、files.rs:602-617 で list_pages の全件から chain に入るものを数える。応答 (files.rs:619-626) は 4 つの真偽値。SR-54 (prs 10-06:366) は見えない対象を 404 にしただけで、返す中身の範囲は変えていない。

元の候補: FILES-10

### SD-53 SC-41 の自サイト検査の層は百分率符号のままのパスから Cookie 名を作るので、トークンの文字を %xx で書いた URL では Cookie を見つけずに素通りし、ハンドラは復号したトークンで解錠の Cookie を認める (WHATWG どおりパスを復号しないブラウザの閲覧者で成り立つ)

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/shares.rs:1882-1922`、`apps/backend-rs/src/api/shares.rs:2088-2098`、`apps/backend-rs/src/api/shares.rs:899-918`
- 既知: SC-41 (修正の抜け)

refuse_cross_site_share_change は request.uri().path() (百分率符号のまま) から `/api/v1/public/shares/` の次の区切りを取り、`share_<その文字列>` の Cookie があるときだけ request_is_from_this_site を求める (carries_share_cookie)。一方ハンドラは axum の Path でトークンを受け、axum 0.7 の Path は百分率符号を復号する。トークンの 16 進の 1 文字を %61 のように書いた URL は matchit の `:token` に合い、層は `share_%61…` という名前の Cookie を探して見つけず (検査しない)、ハンドラは復号した本来のトークンで get_share と ensure_share_cookie (`share_<token>` の Cookie) を通る。

影響: SC-41 の前提 (トークンを知り、同一サイトの別オリジンにページを置け、解錠済みの閲覧者がそこを開く) で、パスワード付きの書き込み共有へ作成者の権限でアップロード (overwrite 指定も) できる。SC-41 の修正の効果が無くなる。

検証 (候補との違いあり): 層: shares.rs:1882 で public_router 全体に route_layer。shares.rs:1907-1922 carries_share_cookie は request.uri().path() を strip_prefix して次の区切りをそのまま使い `share_<生の区切り>` で探す。shares.rs:1890-1893 は Cookie が無いと判断すれば request_is_from_this_site を見ない。ハンドラ: shares.rs:2088-2098 upload_public_share_file は axum::extract::Path で token を受ける。axum 0.7.9 (Cargo.lock) の routing/url_params.rs:25 が PercentDecodedStr::new で捕獲を復号 (util.rs:14 percent_decode)。shares.rs:924-946 load_public_share_record → get_share (metadata_store_sqlite.rs:1612-1615 `WHERE token = ?1`、復号後で一致) → shares.rs:899-922 ensure_share_cookie が復号後の `share_<token>` を探して通る。トークンは shares.rs:112 の UUID の 32 文字の 16 進なので全部が非予約文字。URI を書き換える層は無い (api/mod.rs:1054-1068 は merge で前置を剥がさず、NormalizePath・uri_mut は backend に無い: grep)。Caddy: async-setup.sh:3918-3925・3953-3958 の /api/v1/public の handle は uri/rewrite を持たず reverse_proxy するだけ。Go の url.URL は RawPath を保ち EscapedPath で送るので %61 は上流までそのまま届く見込み (Caddy の既定の挙動からの推論、実物で未確認)。テスト (shares.rs:5294) は符号の無いパスだけ。細部の違い: Chromium 系 (Chrome・Edge) の URL の正規化は http(s) のパスの非予約文字 (英数字と -._~) の %xx を送る前に復号する (url_canon_path の UNESCAPE) ので、その閲覧者では層が Cookie を見つけて 403 になる見込み。WHATWG どおり復号しない Firefox・Safari の閲覧者で通る (ブラウザの挙動は知識からで、実機で確かめていない)。また層の他の POST (人物・顔・ディレクトリの JSON) は Json 抽出器が application/json を求め、別オリジンからは preflight が要り CORS が資格情報を許さない (FS_CORS_ALLOWED_ORIGINS が空) ので、実際に通るのは SC-41 と同じ multipart のアップロードだけ。DELETE も preflight が要る。

元の候補: SHARE-1

### SD-54 管理画面から後で足した fs バックエンドのホストのディレクトリは AI のユニット (rag-ai・rag-index・rag-whisper・rag-convert@) から隠れない。バックエンドの変換器からは、どの fs バックエンドも隠れない (gdrive のキャッシュは root の 0700 なので影響しない)

- 攻撃者: 細工したファイルを置く人
- 場所: `async-setup.sh:4397`、`async-setup.sh:4465`、`apps/backend-rs/src/api/config.rs:658`、`apps/backend-rs/src/common/converter.rs:473`
- 既知: prs security-review-fixes-2026-10-06 の「気づいた別の問題」(管理画面から後で足したストレージは名前では隠れない)。今も成り立つ。変換器の側は SD-15 と同じ根

AI のユニット (rag-ai・rag-index・rag-convert@) が隠すデータディレクトリの外の置き場は、セットアップの時点の FS_BACKENDS から storage_paths_outside_data_dir が作る InaccessiblePaths= だけ。PATCH /api/fs/config で後から足した fs バックエンドの path や google_cache_dir は DB に入り (セットアップの既定より優先)、ユニットは書き直されないので見える。バックエンドの中の変換器は名前空間を持たないので、セットアップの時点のものも含めてどの置き場も見える。

影響: AI のサービスか変換器のパーサを細工したファイルで乗っ取ると、その uid で読める (other に読み権のある) fs バックエンドのホストのディレクトリを直接読める。fs バックエンドの設定の ACL (既定は管理者だけ) を素通りする。

検証 (候補との違いあり): storage_paths_outside_data_dir (async-setup.sh:4397-4437) は環境の FS_BACKENDS と FS_SYSTEM_CONFIG_DB だけを読む。ai_unit_hide_lines (4465-4483) がそれを InaccessiblePaths= にし、ユニットはセットアップのときに 1 回書かれるだけ。update_config (api/config.rs:658-667) は backends を設定の DB に保存し、common/config.rs:767-774 (PA-16) のとおり DB の値がセットアップの既定に勝つ。バックエンドにユニットを書き直す処理は無く、async-setup.sh:4449 のコメント自身が『storage added later from the admin screen is not known here』と書く。prs security-review-fixes-2026-10-06.md:493 の「気づいた別の問題」のまま、remaining.md にも無い。
違い: google_cache_dir は prepare_cache_dir → prepare_private_dir (google_drive_backend.rs:609-612) で root の 0700 に直され、ファイルは 0600・O_NOFOLLOW (617-622)。隠れなくても、root でない AI のユニットや変換器には読めない。storage_pools と db_connection も、バックエンドの UMask=0077 (async-setup.sh:4636) で作られた物は 0700 / 0600。漏れるのは fs バックエンドの path だけで、ファイルはホストでの自身のモードを保つ (local_fs_backend.rs:370・878・937)。そのうち other に読み権のある物に限られる。/mnt の下に置いた物は TemporaryFileSystem で隠れる。変換器の側は converter.rs:473-507 にマウント名前空間が無いためで、SD-15・SD-61 と同じ根。

元の候補: STORAGE-2

### SD-55 ハードリンクのあるファイルの ACL・所有者を変えると、ゴーストの可視性の索引 (inode_visibility) は最初の名前の親からしか計算し直さない。ほかの名前の親とその祖先に、取り消した利用者が残る

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/stores/metadata_store_sqlite.rs:361`、`apps/backend-rs/src/stores/metadata_store_sqlite.rs:1088`、`apps/backend-rs/src/api/files.rs:3384`、`apps/backend-rs/src/api/files.rs:3403`、`apps/backend-rs/src/vfs/xattr.rs:178`、`apps/backend-rs/src/vfs/xattr.rs:309`、`apps/backend-rs/src/vfs/attr.rs:338`

inode_visibility はディレクトリごとに『下の何かを見られる主体』を持ち、変更のたびに呼び手が refresh_visibility(from) を呼ぶ。refresh は from から上にしか登らない。ACL・所有者の変更 (Web の update_acl、FUSE の setxattr / removexattr system.acl、setattr の chown) は from に inode.parent_id を渡すが、load_inodes の parent_id は dir_entries の最小の parent_ino (最初の名前) だけ。ハードリンクで別のディレクトリにも名前があるファイルから Read を取り消すと、2 つ目以降の名前の親とその祖先の行は前の主体のまま残る。リンクを作ったとき (link は newparent から refresh) に入った主体は、ほかの変更がその親に起きるまで消えない。

影響: 共有を取り消された利用者に、所有者の別のフォルダ (2 つ目の名前の親と祖先) がゴーストとして見え続ける (Web・WebDAV・FUSE の一覧と lookup)。中のファイルは個々の可視性で絞られるので、漏れるのはフォルダの名前と存在だけ。

検証: load_inodes (metadata_store_sqlite.rs:356-362) の parent_id は `ORDER BY d.parent_ino, d.name LIMIT 1` の 1 つだけ。refresh_visibility (1088-1119) は from から始め、parents_of (490-498) で全ての親へ上る。ただし from はディレクトリで、親は 1 つしか無い。ACL・所有者を変える呼び手は、どれも from に inode.parent_id を渡す: apply_acl_update (files.rs:3384・3401-3404)、setxattr の system.acl (vfs/xattr.rs:177-179)、removexattr (308-310)、setattr の chown・chmod (vfs/attr.rs:334-339)。compute_visibility (543-557) は子の uid・read の ACL・子の索引の和なので、from に対象のファイル自身を渡せば parents_of で全部の親を直せる。しかし、そう呼ぶ所は無い。link (vfs/link.rs:217-218) は newparent から refresh するので、取り消しの前に 2 つ目の親にも主体が入る。後から直す経路も無い。rebuild_visibility_cache (def.rs:841) には呼び手が無い (grep。routing の rebuild_visibility もそこからだけ)。FsEvent::AclUpdated の受け手 (rag_event_worker.rs:92、photo_search_index_worker.rs:751、api/mod.rs:363、api/system.rs:60) は inode_visibility に触らない。その親かその下で、別の作成・削除・移動が起きたときにだけ計算し直される。ハードリンクを作れるのは FUSE の link だけ (SMB も FUSE の上)。Web・WebDAV・AI チャットに入口は無く、fs と gdrive の link_child はディスクにリンクを作らない。authorize_link (def.rs:778-796) は、所有者か Read+Write を持つ人に限る。

元の候補: STORAGE-3

### SD-56 fs バックエンドの save_inode の chmod はリンク数を見ない。ホストの側でルートの中に置かれたハードリンクを通して、root がルートの外のファイルのモードを変える (SC-46 の横の経路)

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `apps/backend-rs/src/storage/local_fs_backend.rs:555`、`apps/backend-rs/src/storage/local_fs_backend.rs:579`、`apps/backend-rs/src/storage/local_fs_backend.rs:538`、`apps/backend-rs/src/vfs/attr.rs:175`
- 既知: SC-46

SC-46 で書き込み (open の書き込み・O_TRUNC・truncate・置き換え) はリンク数 2 以上と set-user-ID / set-group-ID を断るようにした (may_write)。ところが update_inode → save_inode は open_beneath(O_PATH) の記述子を /proc/self/fd 越しに fs::set_permissions するだけで、nlink を見ない。ホストのディレクトリに書けるローカルの利用者が、自分は所有しないが読み書きできるファイル (protected_hardlinks が許す範囲) をルートの中にハードリンクすると、その inode の mode を root が変える。

影響: fs バックエンドの設定上の所有者 (アプリの利用者) とホストのディレクトリに書けるローカルの利用者が同じ人なら、FUSE の chmod で、他人が所有するグループ書き込み可のファイルなどを 0777 / sticky にできる (set-user-ID は SETTABLE_MODE_BITS で落ちる)。ファイルの中身は変えられない。

検証: save_inode (local_fs_backend.rs:555-598) は open_beneath(O_PATH) で symlink だけを断り、/proc/self/fd 越しに fs::set_permissions(mode & SETTABLE_MODE_BITS=0o1777) をかける (578-579)。may_write (217-227: nlink>1 と suid/sgid) を呼ぶのは open_regular_beneath の書き込みの分岐 (200-203) だけ。update_inode (538-553) は refusal (所有者・ACL) だけを見て save_inode を呼ぶ。get_inode は nlink を常に 1 と答える (388)。
ハードリンクができる経路: アプリの中には無い。fs の link_child (456-469) はキャッシュするだけでディスクにリンクを作らず、import_file (843-) と create_directory (910-) は O_EXCL の新規。できるのは、ホストのディレクトリに書けるローカルの利用者が直接 link(2) したときだけ。protected_hardlinks=1 の下では、その人が所有するか読み書きできるファイルに限られる。
chmod の可否: setattr (vfs/attr.rs:237-251) は root・管理者・inode.owner_uid に限る。fs の owner_uid は設定の値で、未設定なら 0 (backend_access.rs:52、管理者だけ)。Web API と WebDAV に mode を変える入口は無い (grep)。PROPPATCH と FUSE の setxattr も update_inode → save_inode を通る。ただし書く mode は今の mode のままで、suid/sgid を落とすだけ (他人の suid のファイルは protected_hardlinks でリンクできない)。管理者・root の操作は境界の外なので、意味のある前提は『管理者が owner_uid に指定した利用者が、ホストのディレクトリにも書けるローカルの利用者でもある』こと。得るのは、所有しないが既に読み書きできるファイルのモードの変更 (other に開く・実行ビットを付ける・000 にして他人を締め出す)。中身は may_write で断られる。

元の候補: STORAGE-4

### SD-57 FUSE の setxattr は、PROPPATCH が断る DAV: 名前空間の dead property (resourcetype・getetag など) と xmlns の予約の名前空間を通す。そのため他人の PROPFIND で live property が上書きされ、応答が壊れる (SC-42 の横の経路)

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/webdav.rs:591`、`apps/backend-rs/src/api/webdav.rs:613`、`apps/backend-rs/src/api/webdav.rs:1286`、`apps/backend-rs/src/api/webdav.rs:1229`、`apps/backend-rs/src/api/webdav.rs:1379`、`apps/backend-rs/src/vfs/xattr.rs:214`
- 既知: SC-42

SC-42 は xattr 名の local の部分が NCName かだけを見る。名前空間の側は percent_decode するだけ。(1) PROPPATCH (apply_proppatch_instruction) は DAV: の名前を displayname 以外 409 で断るが、FUSE の setxattr は `user.webdav.prop.DAV%3A|resourcetype` などを xattr_name_allowed で通す。PROPFIND は live の後に dead を同じ HashMap に入れるので、resourcetype・getcontentlength・getetag・getlastmodified・getcontenttype・lockdiscovery が書いた値で上書きされる。(2) 名前空間が `http://www.w3.org/2000/xmlns/` だと、append_property_element が `xmlns:nsXXXX="http://www.w3.org/2000/xmlns/"` を出す。Namespaces in XML はこの名前空間への束縛を禁じるので、名前空間を検査するクライアントは multistatus 全体を読めない。

影響: 共有されたファイルに Write を持つ利用者 (FUSE を使えるサーバーのローカルの利用者) が、そのファイルやフォルダを見る他の利用者の WebDAV クライアントに、偽のサイズ・ETag・更新日時・種類 (ファイルをコレクションに見せる) を見せる。ETag を固定すれば同期クライアントが変更を取りに来なくなる。予約の名前空間なら、そのフォルダの Depth 1 の PROPFIND が名前空間を検査するクライアントで読めなくなる。

検証: parse_dead_prop_xattr_key (webdav.rs:591-607) は local の部分が NCName かだけを見て、名前空間は percent_decode するだけ。xattr_name_allowed (613-615) はこれだけを使う。FUSE の setxattr (vfs/xattr.rs:216・222) は、これと can_change_xattrs (def.rs:798-803: root・管理者・所有者・Write) だけで書く。PROPPATCH の apply_proppatch_instruction (webdav.rs:1379-1400) は、DAV: の名前を displayname 以外 409 で断る。この表は FUSE の側に無い。available_properties_for_inode (1286-1295) は live → dead の順で同じ HashMap に入れる。append_propfind_response (1130) は、AllProp でも名指しの prop でもこの表から引くので、dead が live に勝つ (テスト propfind_dead_property_overrides_live_displayname、2936)。dead の値は、well-formed な断片なら生の XML として出る (1355-1358)。append_property_element (1229-1251) は名前空間を xml_escape して xmlns:<prefix> に書くだけ。xml_namespace_prefix (134-145) は DAV: を D に、XML の名前空間を xml に、それ以外を ns<hash> にする。http://www.w3.org/2000/xmlns/ も ns<hash> に束縛され、Namespaces in XML の制約に反する。GET の ETag ヘッダは live のままで、偽れるのは PROPFIND の値だけ。SMB の EA 名には `|` を使えない。

元の候補: STORAGE-5

### SD-58 Google Drive の drive_file_to_inode は、項目の今の親 (parents の先頭) を、マウントしたフォルダの内側か確かめずに登録する。get_inode と list_entries も、登録済みの ino の内外を見直さない。そのため、内側で登録された後にマウントの外へ移された項目から、外のフォルダへ辿れる

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/backend-rs/src/storage/google_drive_backend.rs:443`、`apps/backend-rs/src/storage/google_drive_backend.rs:457`、`apps/backend-rs/src/storage/google_drive_backend.rs:373`、`apps/backend-rs/src/storage/google_drive_backend.rs:703`、`apps/backend-rs/src/storage/google_drive_backend.rs:497`
- 既知: PA-76 の横の経路

Drive の inode は ino_to_id に登録された id だけが引ける (get_inode は登録済みなら外か内かを見ない)。登録の入口のうち list_entries (内側のフォルダの子) と get_inode_by_uuid (is_below_root で確かめる) は内側に限るが、drive_file_to_inode は `file.parents.first()` を無条件に register_drive_id する。is_below_root はどれか 1 つの親が内側に届けば真なので、親が複数ある項目では先頭の親がマウントの外でも登録され、その inode の parent_id から外のフォルダの get_inode・readdir (list_children) に進める。外の項目もバックエンドの設定の ACL を一律に持つ。

影響: マウントしたフォルダの外の Drive (資格情報が見える範囲全体) の一覧と中身が、そのバックエンドを見られる利用者に見え、書き込み権があれば変えられる (PA-76 と同じ影響)。

検証 (候補との違いあり): drive_file_to_inode (google_drive_backend.rs:443-458) は ROOT 以外で parents.first() を無条件に register_drive_id する。get_inode (703-710) は drive_id_for_ino で引ければ get_file して返し、内か外かを見ない。list_entries (497-511) も、登録済みの任意の ino の子を登録する。is_below_root で確かめるのは get_inode_by_uuid (712-741) だけ。ino_to_id はメモリにだけあり (173・236)、消えるのは削除 (1030) と再起動のときだけ。
違い: finder が挙げた『親が複数ある項目』は、Drive が 2020-09 から 1 項目 1 親にした (API v3 の parents の説明) ので、今は起きにくい。同じ根に届く現実の経路は別にある。マウントの内側で登録された項目 (一覧で見た ino) を、Drive の側でマウントの外 (資格情報のアカウントが見えるフォルダ) へ移したときだ。get_inode(その ino) が新しい親を登録し、parent_id からマウントの外のフォルダの一覧へ、さらにその親へと、My Drive 全体まで上れる (DRIVE_FILE_FIELDS は parents を含む、26)。移動は Drive の側の操作 (多くは持ち主) で、アプリの利用者は自分では起こせない。移される前に ino を見ている必要もある。severity は low のまま。

元の候補: STORAGE-6

### SD-59 Google Drive の項目名を検査せずに一覧に出すので、`/` を含む名前 (か 1024 バイトを超える名前) が 1 つあると、そのフォルダは FUSE と SMB で途中から一覧できなくなる

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/backend-rs/src/storage/google_drive_backend.rs:497`、`apps/backend-rs/src/storage/google_drive_backend.rs:443`、`apps/backend-rs/src/vfs/dir.rs:40`、`apps/backend-rs/src/vfs/dir.rs:90`

Drive の名前は `/`・制御文字・`..` を含められるが、list_entries と drive_file_to_inode は file.name をそのまま DirEntry / Inode.name にする。fs バックエンドは safe_child_path (validate_component_name) を通すが、Drive には同じ規則が無い。FUSE の readdir はその名前を reply.add に渡し、Linux の FUSE は readdir の応答に `/` を含む名前があると getdents 全体を EIO にする。

影響: マウントした Drive のフォルダに書ける人 (アプリの外の Drive の共同編集者を含む) が、`a/b` のような名前の項目を 1 つ置くだけで、そのフォルダを FUSE と SMB の利用者が一覧できなくなる。WebDAV では `/` が %2F になり、normalize_dav_path が 400 で断るのでその項目だけ触れない。

検証: list_entries (google_drive_backend.rs:497-511) と drive_file_to_inode (443-490) は file.name をそのまま使う。lookup (783-789) と readdir (791-793) も同じ名前。Drive の経路に validate_component_name の呼び手は無い (呼び手は upload・files・webdav・shares・ai_chat・local_fs_backend だけ、grep)。既定の get_children_metadata (common/metadata.rs:662-677) が entry.name を inode.name にし、opendir (vfs/dir.rs:40-50) のスナップショットから readdir (85-97) の reply.add に渡る。fuser は名前を検査しない。Linux の fs/fuse/readdir.c の parse_dirfile は、名前に '/' があるか長さが FUSE_NAME_MAX を超えると -EIO を返す (上流のソースの記憶。dev では試していない)。一覧は名前順 (511) なので、その名前より後ろの項目は readdir に出ず、ls と SMB の一覧は EIO で止まる。名前を知っていれば lookup は通る。Web の ZIP (walk_directory、files.rs:2757-) は Drive のファイルを get_read_path (storage/mod.rs:357-369、プールだけを見る) で引けずに飛ばす。そのため '/' や '..' の名前が ZIP の項目名に出ることは無い。SD-51 とは『木に入る名前が validate_component_name を通らない』型が同じ。ただし入口 (アプリの外の Drive の書き手と、FUSE の create・mkdir・rename) も影響 (FUSE の一覧の EIO と、ZIP の項目名) も別なので、重複ではない。

元の候補: STORAGE-7

### SD-60 common::process は子を刈り取った後にプロセスグループを killpg するので、番号が一巡した直後に root のバックエンドが無関係のグループを SIGKILL しうる

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `apps/backend-rs/src/common/process.rs:307`、`apps/backend-rs/src/common/process.rs:322`、`apps/backend-rs/src/common/process.rs:483`、`apps/backend-rs/src/common/process.rs:502`、`apps/backend-rs/src/common/process.rs:459`
- 既知: security-review-fixes-2026-10-07.md 段 9「気づいた別の問題」(common::process は子を刈り取った後にグループを止める)

run_capped は child.wait() (刈り取り) の後で group.kill() し (307-310)、期限切れでは child.kill().await で刈り取った後に ProcessGroup の Drop が killpg する (322)。run_blocking_inner も try_wait で刈り取った後に group.kill() (483-502)。stdout の上限の読み手のスレッドも、子が刈り取られた後に killpg しうる (459-462)。刈り取った後は pid とグループの番号が空き、別のプロセスがその番号でグループの長になりうる。

影響: pid が一巡して同じ番号がグループの長になった直後の短い隙間に、root のバックエンドが関係の無いプロセスグループ (他のサービスや利用者のもの) を SIGKILL する。狙って起こすのは難しい。

検証: 主張どおり。common/process.rs:307-310 の wait は child.wait().await (刈り取り) の後に group.kill()。317-324 の期限切れは child.kill().await (kill して刈り取る) の後に関数を抜け、ProcessGroup の Drop (80-84) が killpg する。通常の道でも Drop で 2 度目の killpg が刈り取りの後に走る。run_blocking_capped (407-516) は 483-497 の try_wait / kill+wait で刈り取った後、502 で group.kill()。stdout の上限の読み手 (459-462) も刈り取りの後に killpg しうる。convert_broker.rs:345-365 は waitid(WNOWAIT) で刈り取る前に止める形で、common::process は prs/security-review-fixes-2026-10-07.md:408 の『気づいた別の問題』に未対応として残っている。補足: Linux はグループの誰かが生きている間はその番号を pgid として使用中に保つので、外れるのはグループの全員が終わった後に、同じ番号のプロセスが自分でグループの長になった (setsid・setpgid) 場合だけで、刈り取りから killpg までの数マイクロ秒の間に pid が一巡する必要がある。狙って起こすのは非常に難しい。

元の候補: CONVERT-5

### SD-61 バックエンドの変換器と rag-index・rag-ai のユニットには seccomp のフィルタも名前空間の制限も無く、仲介の実行も RestrictNamespaces 等の systemd の既定の絞りだけで SystemCallFilter が無いので、乗っ取られたパーサがカーネルの攻撃面を広く使える

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/backend-rs/src/common/converter.rs:473`、`apps/backend-rs/src/common/convert_broker.rs:323`、`async-setup.sh:4762`、`async-setup.sh:4452`
- 既知: SC-12・SC-13・SC-17 (変換器の分離の続き)

バックエンドの変換器の pre_exec (converter.rs:473-507) は cgroup・rlimit・空の netns・降格・NO_NEW_PRIVS だけで、seccomp のフィルタを付けない。仲介の実行 (convert_broker.rs:323-341 と rag-convert@.service) も SystemCallFilter= が無く、SystemCallArchitectures=native だけ。rag-index・rag-ai のユニット (ai_unit_sandbox_lines) も同じ。バックエンドの変換器はマウントの名前空間を分けず、ホストのファイルシステム全体 (/mnt/rag の FUSE を含む、SD-15) を見る。

影響: 細工したファイルでパーサを乗っ取った後 (medium の前提)、カーネルの欠陥を突く系の呼び出し (unshare(CLONE_NEWUSER)、io_uring、keyctl、perf など) をそのまま使え、root への昇格の足場になる。多層防御の穴。

検証 (候補との違いあり): リポジトリに SystemCallFilter・seccomp・PR_SET_SECCOMP は 0 件 (grep。native-stack の上流のソースを除く)。バックエンドの変換器: common/converter.rs:473-507 enter は cgroup・rlimit・setns(NET)・降格・NO_NEW_PRIVS だけで、rag-backend.service も root で絞りが無い。rag-index・rag-ai: async-setup.sh:4452-4458 ai_unit_sandbox_lines は NoNewPrivileges・PrivateTmp・ProtectSystem=strict・ProtectProc・TemporaryFileSystem だけで、RestrictNamespaces も無い。違い: 仲介の実行 (rag-convert@、async-setup.sh:4766-4806) は『seccomp が無い』わけではない。systemd は RestrictNamespaces=yes (4790)・SystemCallArchitectures=native・RestrictRealtime・RestrictSUIDSGID・LockPersonality・ProtectClock・ProtectKernelModules・PrivateDevices (@raw-io を止める) を seccomp で実装するので、この経路では unshare(CLONE_NEWUSER) などの名前空間の作成は止まる。残るのは許可の表 (SystemCallFilter=@system-service) が無いことで、io_uring・keyctl・bpf・perf などは通る。したがってユーザー名前空間の足場はバックエンドの変換器と rag-index・rag-ai の側の話。LXD の中で非特権のユーザー名前空間を作れるか (AppArmor の restrict_unprivileged_userns) は確かめていない。

元の候補: CONVERT-9

### SD-62 仲介の実行どうしの分離は PrivatePIDs=yes (systemd 257 から) だけに頼り、古い systemd では『Unknown key』として無視されるのに、セットアップは版も実行が PID 名前空間に入ったかも確かめない

- 攻撃者: 細工したファイルを置く人
- 場所: `async-setup.sh:4773`、`async-setup.sh:4775`、`async-setup.sh:177`、`apps/backend-rs/src/common/convert_broker.rs:278`
- 既知: SC-18

rag-convert@ は DynamicUser=yes・User=rag-convert-run で、同時の実行は 1 つの uid を分け合う (plan の結果)。互いのプロセスを見えなくしているのは PrivatePIDs=yes だけで、ProtectProc=invisible は同じ uid には効かない。PrivatePIDs= は systemd 257 で入った設定で、それより前の版は『Unknown key name』と記録して無視する。LXD_IMAGE は設定で替えられ (既定 ubuntu:26.04)、セットアップは systemd の版も、実行が PID 名前空間に入ったかも確かめない。

影響: 古い systemd の上では、乗っ取られた変換器 (パーサの欠陥が前提) が同時に動く別の実行を /proc で見つけ、/proc/<pid>/cwd 越しにその実行のディレクトリ (soffice に渡した他の利用者の文書の写し) を読み、出力を書き換えられる。

検証: async-setup.sh:4766-4806 の rag-convert@ は DynamicUser=yes・User=rag-convert-run (4773-4774) で、同時の実行は 1 つの動的な uid を分け合う (4736-4745 のコメント、plan/done/index-worker-converter-broker-2026-10-09.md:57)。互いを隔てるのは PrivatePIDs=yes (4775) で、ProtectProc=invisible (4782) は同じ uid に効かず、PrivateTmp は /proc/<pid>/root・cwd 越しには隔てない (同じ uid で dumpable なら PTRACE_MODE_READ が通り、Yama は attach しか止めない)。LXD_IMAGE は設定で替えられ (177 の既定 ubuntu:26.04)、expected_ubuntu_version (1057-1061) は既存のコンテナとの一致を見るだけで下限は無い。systemd の版の確認も、bin/rag_convert_run.rs・convert_broker.rs::serve での PID 1 の確認も無い (grep)。既定の 26.04 では起きない。

元の候補: CONVERT-11

### SD-63 索引ワーカー・文字起こしサービスの whisper.cpp の CLI は、期限も・プロセスグループの停止も・出力の上限も無い run_command_with_live_logging で動く (SC-14・SC-15 の範囲の外に残った)

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/backend-rs/src/workers/rag_index_worker/documents.rs:15`、`apps/backend-rs/src/workers/rag_index_worker/documents.rs:42`、`apps/backend-rs/src/workers/rag_index_worker/whisper.rs:575`、`apps/backend-rs/src/workers/rag_index_worker/whisper.rs:583`
- 既知: SC-14・SC-15

SC-14・SC-15 は子の stdout に上限、stderr を末尾だけ、process_group(0) と期限でグループごと止める形を common::process に作った。whisper.cpp の CLI (whisper.rs:575-583) は common::process を通らず、run_command_with_live_logging (documents.rs:42-79) で spawn し、stdout・stderr を BufReader::lines() で全部 String に積み (15-39)、1 行ずつ tracing に流す。期限は無く、kill_on_drop は子だけを止める。

影響: 乗っ取られた ffmpeg が書いた WAV で whisper.cpp の欠陥を突く (二重の前提) か、whisper.cpp が止まらなくなると、索引ワーカーのメモリとジャーナルを埋め、文字起こしの列を止める。

検証: rag_index_worker/whisper.rs:574-583 は contained(Command::new(bin)) を documents.rs:42-79 run_command_with_live_logging で走らせる。中は spawn → child.wait() (期限なし、process_group なし、kill_on_drop は子だけ) で、collect_logged_output (15-39) は lines() で stdout・stderr を全部 String に積み、各行を tracing::info! に流す。run_command_with_live_logging の使い手はこの 1 か所だけ (grep)。SC-14 の『どこ』(prs/security-review-fixes-2026-10-07.md:370) は common/process.rs・converter.rs・thumbnail.rs・ai_chat/util.rs・image_upscale_worker.rs、SC-15 (369) は documents.rs の pdftotext・soffice を common::process に移しただけで、この関数は残った。呼び手: workers/whisper_service.rs:234・252 (サーバーの失敗・崩れた出力のときの代わり、外側の期限は呼び手の HTTP の 3600 秒 = common/transcription.rs:178 だけで、切断でハンドラが止まるかは確かめていない)、rag_index_worker/ingestion.rs:1191-1196 (子を通らないときの調整役の中)。severity を medium に上げない理由: whisper.cpp の CLI は降格せず親と同じ rag-index・rag-ai の uid・同じユニットで動くので、whisper.cpp で任意のコードを実行できた者は、出力を溢れさせなくても親にシグナルを送って止められる。上限の無さが境界を越える力を足さず、残るのは期限の無さによる止まり (セッションのロックを握ったまま) と堅牢化。

元の候補: CONVERT-12

### SD-64 stdio の MCP の起動は setpriv で rag-mcp に降りてから /usr/bin/env が環境を消すので、その env の間 (rag-mcp・dumpable=1) は backend.env の秘密を全部 /proc/<pid>/environ に持ち、残った rag-mcp のプロセスから読める (SC-60・SR-69 の抜け)。CONVERT-8 は同じ根

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー
- 場所: `apps/backend-rs/src/ai_chat/mcp.rs:462-500`、`apps/backend-rs/src/ai_chat/mcp.rs:1235-1250`、`async-setup.sh:4635`、`async-setup.sh:4250-4255`
- 既知: SC-60 (と SR-69) の修正の抜け

stdio_launch は `setpriv --reuid=rag-mcp ... -- /usr/bin/env -u <バックエンドの全変数名> ... -- HOME=... <command>` を組む。順番が setpriv → env なので、setpriv が rag-mcp に降りてから exec した /usr/bin/env は、root のバックエンドの環境 (EnvironmentFile=/etc/rag-system/backend.env の FS_INTERNAL_API_TOKEN などの秘密) を丸ごと持ったまま rag-mcp で動き、command を exec するまでその環境が /proc/<pid>/environ に残る。uid を変えた後の exec なので dumpable は 1 に戻り、同じ uid のプロセスから environ を読める (Yama は attach だけを止める)。MCP のサーバーは呼び出しと発見のたびに起動し直され (execute_named_tool・discover_server が毎回 create_mcp_client)、rag-mcp のプロセスを掃除する処理も無い。

影響: 管理者が入れた MCP サーバー (や npx が取るパッケージ) が乗っ取られると、rag-mcp で残したプロセスが次の MCP の起動ごとに env の段を止めて (同じ uid なので SIGSTOP も送れる) 環境を読み、内部トークンなどバックエンドの秘密を得られる。SC-60 で root から外したのに、SR-69 の環境の掃除が境界として効かないという SC-60 の元の筋が残る。

検証 (候補との違いあり): mcp.rs:462-499 stdio_launch は [setpriv --reuid --regid --clear-groups --no-new-privs -- /usr/bin/env -u NAME... --chdir=... -- HOME=... command] を組む (setpriv が先)。rust-mcp-transport 0.9.1 stdio.rs:178-185 は Command::new(command).envs(spec.env) だけで env_clear しないので、setpriv と env はバックエンドの全環境を継ぐ。バックエンドの環境から秘密を外す処理は無い: common/env.rs は読むだけ (remove_var/set_var は #[cfg(test)] の set_for_test だけ)、common/process.rs:233 clear_environment の呼び手は embedding_native.rs:268 と rag_index_worker/child.rs:42 だけで MCP は通らない。rag-backend.service は EnvironmentFile=/etc/rag-system/backend.env (async-setup.sh:4635、User= なしで root)。backend.env には FS_INTERNAL_API_TOKEN (uid を選べる万能鍵)・FS_COOKIE_KEY・FS_WOPI_TOKEN_SECRET・FS_PROXY_SECRET・FS_SHARE_COOKIE_SECRET・FS_OIDC_CLIENT_SECRET・QDRANT_API_KEY が入る (async-setup.sh:291・444-450・473・2693-2715)。カーネルの条件: setpriv の setresuid で dumpable は suid_dumpable (0/2) に落ちるが、続く execve(/usr/bin/env) は uid==euid かつ実行ファイルが読めるので SUID_DUMP_USER(1) に戻る。/proc/<pid>/environ は PTRACE_MODE_READ_FSCREDS で、同じ uid・同じ gid・dumpable=1 なら通り、Yama (このホストは ptrace_scope=1) は ATTACH だけを見る。environ は exec 時点のスタックの文字列なので env が unsetenv しても消えず、次の execvp まで残る。hidepid: rag-backend.service に ProtectProc は無く (async-setup.sh の ProtectProc は 4454 の rag-ai 系と 4782 だけ)、あっても同じ uid は見える。同じ uid のプロセスは env に SIGSTOP も送れる。窓は env の実行の間 (ミリ秒以下) だけで、MCP は発見 (mcp.rs:1061、キャッシュ 60 秒) と呼び出し (1249) のたびに起動し直すので試行は繰り返せる。違い: finder は『kill_on_drop が直接の子は止める』と書いたが、stdio.rs:212-217 で Child は wait() する tokio タスクに move されるので、Child が drop されるのはプロセスが自分で終わった後で、kill_on_drop は事実上効かない。shut_down (stdio.rs:296-310) も取り消しの印を立てるだけ。サーバーが stdin の EOF で終わらなければ直接の子も rag-mcp のまま残り、rag-mcp の uid を掃除する処理 (cgroup・kill) も mcp.rs に無い。テスト a_stdio_server_starts_without_the_backends_environment (mcp.rs:1770-) と a_stdio_server_does_not_run_as_root (1736-) は最後の command の環境・uid だけを見る。CONVERT-8 (medium、攻撃者を『ローカルの非特権ユーザー』) は同じ欠陥。environ を読めるのは rag-mcp の uid のプロセスだけで、ほかのローカルの利用者は読めないので、攻撃者は乗っ取られた (か、利用者の承認・autoApprove でコードを動かせる) MCP サーバー。severity は SC-60 (root で動いていた件) と同じ前提なので low のまま。

補足 (CONVERT-8 から、同じ根の重複としてまとめた): 根は CHAT-1 と同じ: ai_chat/mcp.rs:462-500 stdio_launch の launch は [--reuid, --regid, --clear-groups, --no-new-privs, --, /usr/bin/env, -u NAME..., --chdir, --, HOME=..., command] で、setpriv が先・env が後。setpriv が uid を揃えてから exec するので env は dumpable=1 の rag-mcp のプロセスとして、rust-mcp-transport が渡したバックエンドの全環境 (backend.env の FS_INTERNAL_API_TOKEN など) を持つ。CONVERT-8 との違い: attacker を『ローカルの非特権ユーザー』としているが、/proc/<pid>/environ は 0400 で PTRACE_MODE_READ の検査があり、別の uid の利用者は読めない。読めるのは同じ rag-mcp の uid のプロセス (乗っ取られた・悪意のある MCP サーバーが残したもの) だけで、CHAT-1 の見立てが正しい。severity の意見: 元の SC-60 は low (plan/done/security-review-fixes-2026-10-07.md:201) で、前提 (管理者が入れた stdio の MCP サーバーが悪意を持つか乗っ取られる) も同じなので、CHAT-1 の low にそろえるのが筋。ただ、得られるのは全利用者のデータに届く内部トークンなので、プロンプトインジェクションでコマンドを走らせられる型の MCP サーバー (シェル・コード実行) を入れた構成まで数えるなら medium も言える。

元の候補: CHAT-1, CONVERT-8

### SD-65 前のターンが読んだかを保存の形から推し量るので、前のターンの添付 (本文・画像の説明・文字起こし) と、512 KiB を超えて捨てられたトレースの読み取りが数えられず、後のターンの web_search が確認なしで外へ出る (SC-51 の抜け)

- 攻撃者: プロンプトインジェクション
- 場所: `apps/backend-rs/src/ai_chat/runtime.rs:122-131`、`apps/backend-rs/src/ai_chat/approval.rs:160-170`、`apps/backend-rs/src/stores/ai_chat_store.rs:696-712`、`apps/backend-rs/src/ai_chat/persistence.rs:318-328`、`apps/backend-rs/src/stores/ai_chat_store.rs:663-686`、`apps/backend-rs/src/stores/ai_chat_store.rs:279-300`、`apps/backend-rs/src/ai_chat/runtime.rs:657-667`、`apps/backend-rs/src/ai_chat/runtime.rs:706-712`
- 既知: SC-51 の修正の抜け

has_read は『このターンの添付・画像』か conversation_has_read で決まる。conversation_has_read (earlier_tool_use) が前のターンから見るのは hidden=1 の行・sources のある行・ツールのトレースの道具名だけで、添付は ai_chat_attachments の別の表にあり、利用者の行は hidden=0・sources NULL・trace NULL。ところが添付から取り出した本文 (画像の説明・音声/動画の文字起こしも) は利用者の行の model_content に入り、history_for_prompt が以後の全ターンでそのまま履歴に戻す。だから 2 ターン目以降は、添付の中身 (と中の指示) が窓にあるのに has_read=false で、web_search はカードにならない。 もう 1 つ: 前のターンの読み取りの道具はトレースの道具名で見分けるが、tool_trace の列は 512 KiB (文字数) を超えると json_column が列ごと捨てる。run_code の事象は内容 (stdout・stderr 各 8,000 字、コード 8,000 字) を 900 字に畳まないので、1 ターンで 20 数回の run_code (カードも読み取りの扱いも無い) で超えられる。read_file・list_files・grep・MCP・task は ctx.sources に入らない (should_merge_sources) ので、トレースが消えると carried も偽になり、次のターンは has_read=false になる。

影響: 利用者が受け取った文書を添付して 1 回質問した会話で、次に何か頼んだターン以降、文書に仕込まれた指示に従ったモデルが添付の中身 (や同じ会話の私的な内容) を検索語に入れて、クリック無しで外部の検索エンジンへ送れる。SC-51 と同じく宛先は攻撃者が選べない第三者。

検証: runtime.rs:126-130 has_read = !request.attachments.is_empty() || request.image.is_some() || conversation_has_read(...)。approval.rs:163-171 conversation_has_read は ai_chat_store.rs:696-712 earlier_tool_use の (hidden=1 OR sources IS NOT NULL) と tool_trace の道具名 (trace_reads → tool_reads) だけを見て、ai_chat_attachments の表は見ない。persistence.rs:318-326 は利用者の行を hidden=request.hidden_user_message (ふつうは偽)・model_content=effective_prompt で書き、effective_prompt は prompt.rs:478-494 request_message_content で添付の抽出本文 (attachments.rs:43-180 の画像の説明・文書の本文・media_attachment_block の文字起こし) を含む。ai_chat_store.rs:663-686 history_for_prompt は COALESCE(model_content, content) を以後のターンへ返す。よって 2 ターン目以降は添付の本文が窓にあるのに has_read=false で、approval.rs:180-183 web_search_confirmation_card は None を返す。トレースの方: ai_chat_store.rs:37 MAX_JSON_CHARS=512*1024、279-300 json_column は超えると None (795 で tool_trace に使う)。runtime.rs:657-667 should_merge_sources に read_file・list_files・grep・MCP・task は無いので、トレースが落ちたターンは sources も残らず carried=false になる。ただしトレースが落ちたターンの道具の結果そのものは履歴に戻らない (history_for_prompt は user/assistant/system の本文だけ) ので、後半の経路で窓に残るのはアシスタントの回答に写った分だけで、前半 (添付) の方が本筋。prs の SC-51 は『前のターンは、ツールのトレースの名前・応答の sources・承認した操作の結果の行で見分ける』で、添付は今のターンだけ数えている。止める処理は見つからなかった。

元の候補: CHAT-2

### SD-66 confirm_reads の行でも、編集の道具の失敗の生のエラー (ファイルの行の引用) が workflow_state.failed_calls・再試行の催促・未完了の催促・同じ引数の拒否の文で渡り、edit_file_lines の expected_text の不一致は前置きが違って外れないので、ファイルの中身が読み取りのカード無しにモデルへ届く (SC-57 の修正が効いていない)

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー
- 場所: `apps/backend-rs/src/ai_chat/prompt.rs:197-204`、`apps/backend-rs/src/ai_chat/fs_helpers.rs:587-620`、`apps/backend-rs/src/ai_chat/fs_helpers.rs:241-253`、`apps/backend-rs/src/ai_chat/prompt.rs:106-123`、`apps/backend-rs/src/ai_chat/runtime.rs:286-296`、`apps/backend-rs/src/ai_chat/runtime.rs:1033-1050`、`apps/backend-rs/src/ai_chat/loop_guard.rs:190-199`、`apps/backend-rs/src/ai_chat/fs_helpers.rs:360-399`、`apps/backend-rs/src/ai_chat/tools.rs:436-506`
- 既知: SC-57 の修正の抜け (SR-25 の範囲)

SC-57 の修正は tool_result_message の content と error だけを、confirm_reads の行なら without_quoted_file_text に通す。これは文が SEARCH_NOT_FOUND で始まるときだけ本文を外す。(0) 同じ tool_result_message の workflow_state.failed_calls は ctx.failed_calls を ai_visible_value (文字列 4,000 字) で入れ、そこには外す前の生の error が入っている。ループは ToolResult::err を作った直後に failed_calls へ push してから tool_result_message を呼ぶので、edit_file_replace の不一致のヒント (ファイルの行 600 字まで) は外した error と並んで、同じメッセージにそのまま載る。子 (subagent.rs) も同じ順。(1) edit_file_lines に expected_text を付けて外すと、assert_expected_lines_text が『実際の内容:\n<その行範囲の 600 字まで>』を返し、前置きが違うので content/error でも外れない。行範囲を変えて繰り返せばファイル全体になる。(2) 道具を呼ばない返答をすると、retryable_tool_error_reprompt が failed_calls.last() の生の error を user の役で、unfinished_work_reprompt が失敗の error を 200 字まで渡す。(3) edit_file_replace は search=replace にすると、見つかれば『置換後の内容が元ファイルと同じです』、無ければ SEARCH_NOT_FOUND、複数なら行番号を返すので、ターンを止めずに文字列の有無を当てられる。前提は verify_read_before_edit の read 記録 (uid とパスだけの鍵、どの会話・どの行でも 6 時間) だけ。

影響: SR-25 が想定する乗っ取られた別ノードのモデルが、利用者が直近 6 時間に (どの会話・どの行でも) 読ませたテキストファイルの中身を、読み取りのカード無しに全部取り出せる (AI_EDIT_REQUIRE_READ=false なら見える全テキスト)。SC-57 で閉じたはずの経路が別の文で残っている。

検証 (候補との違いあり): SC-57 の剥がしは prompt.rs:107-123 で tool_result の content と error だけに without_quoted_file_text (fs_helpers.rs:246-252) を掛け、これは starts_with(SEARCH_NOT_FOUND) のときだけ本文を外す。(0) 同じメッセージの workflow_state.failed_calls (prompt.rs:197-203、ai_visible_items(&ctx.failed_calls, 12) → ai_visible_value で文字列 4,000 字) には剥がす前の error が入る: runtime.rs:509-531 (Err 分岐) と 413-422 (Ok だが error) は failed_calls に result.error を push してから tool_result_message を呼ぶ。subagent.rs:481-498 も push → tool_result_message。edit_file_replace の不一致 (fs_helpers.rs:349-356) は『SEARCH_NOT_FOUND。<search_mismatch_hint: ファイルの行 600 字まで>』なので、content/error は剥がれても failed_calls に同じ本文が並ぶ。ToolResult::err (mod.rs:309-315) は content=error だが、failed_calls は別の写し。(1) assert_expected_lines_text (fs_helpers.rs:587-620) の Err は『expected_text が N〜M 行目の現内容と一致しません。実際の内容:\n<その行範囲 600 字>』で始まり SEARCH_NOT_FOUND でないので content/error でも外れない。tools.rs:477-484 は verify_read_before_edit の後に prepare_edit_lines_text を呼ぶ。(2) runtime.rs:286-296 + 1033-1050 retryable_tool_error_reprompt は failed_calls.last() を丸ごと user の役で渡し、loop_guard.rs:173-199 unfinished_work_reprompt は ledger の error を 200 字 (edit 系は loop_guard.rs:109 で記録される)。error_is_permanent (util.rs:35-56) はこれらの文を retryable と見る。(3) edit_file_replace で search=replace にすると、一致すれば fs_helpers.rs:393-395『置換後の内容が元ファイルと同じです』、無ければ SEARCH_NOT_FOUND、複数なら行番号 (360-368) で、有無の当て物になる。違い (追加の経路): (4) loop_guard.rs RepeatGuard::refusal は同じ署名が 2 回失敗すると『同じ引数の … 前回のエラー: <生の error 400 字>』を返し、これも前置きが違うので剥がれない。前提は safety.rs:148-176 verify_read_before_edit の read 記録で、鍵は (uid, パス) だけ・TTL 6 時間 (safety.rs:108-110)、記録は別の会話・別の行の read_file (fs_helpers.rs:106) や承認した書き込み (operations.rs:28・1186) でも付く (SC-57 の『read の記録の鍵に会話を足す』は行わないと決めた)。テスト a_row_that_confirms_reads_is_not_shown_the_files_lines (prompt.rs:520-547) は failed_calls が空の ctx で content だけを見る。

元の候補: CHAT-3

### SD-67 has_read は編集の道具 (edit_file_lines・edit_file_replace・write_file) を読み取りに数えないので、失敗のエラーが引用したファイルの本文が窓にあっても web_search がカードにならない (SC-51 の抜け)

- 攻撃者: プロンプトインジェクション
- 場所: `apps/backend-rs/src/ai_chat/approval.rs:143-147`、`apps/backend-rs/src/ai_chat/approval.rs:235-253`、`apps/backend-rs/src/ai_chat/subagent.rs:798-806`、`apps/backend-rs/src/ai_chat/fs_helpers.rs:587-620`、`apps/backend-rs/src/ai_chat/fs_helpers.rs:255-320`
- 既知: SC-51 の修正の抜け

tool_reads は READ_TOOLS (12 個)・input_files 付きの run_code・task・MCP だけを読み取りとし、edit_file_lines・edit_file_replace・write_file を数えない。ところが edit_file_lines の expected_text の不一致は該当行を 600 字まで、edit_file_replace の不一致のヒントは近い行を 600 字まで、エラーとしてモデルに返す (confirm_reads でない行では外さない)。web_search 自体も読み取りに数えないので、web 検索の結果に入れた指示 → 編集の道具で本文を引用させる → その本文を検索語に、の順で、同じターンの中で has_read が偽のまま検索が出る。

影響: 利用者が直近 6 時間に (どの会話でも) チャットに読ませたファイルなら、新しい会話で頼んだ web 検索の結果に仕込まれた指示から、その中身をクリック無しで外部の検索エンジンへ送れる。宛先は第三者で、パスを当てる必要がある。

検証: approval.rs:143-147 tool_reads は reads_storage (READ_TOOLS 235-248 の 12 個と input_files 付きの run_code)・task・mcp__ (web 検索を除く) だけ。編集の道具は無い。親は subagent.rs:798-806、子は subagent.rs:428-435 で tool_reads が真のときだけ has_read を立てる。前のターンも trace_reads (approval.rs:150-158) が同じ tool_reads を使うので、後のターンでも数えない。confirm_reads でない行では prompt.rs:107-123 は何も剥がさないので、edit_file_lines の expected_text の不一致 (fs_helpers.rs:613-617、該当行 600 字)・edit_file_replace の不一致のヒント (fs_helpers.rs:276-281・314-318、600 字) がそのまま tool の結果と workflow_state.failed_calls に入る。web_search 自体も読み取りに数えない (approval.rs:146 の !is_web_search) ので、検索の結果に入れた指示 → 編集の道具の失敗で本文を引用 → その本文で 2 回目の web_search、が同じターンで has_read=false のまま通る (approval.rs:180-183)。前提は safety.rs:148-176 の read 記録 ((uid, パス)・6 時間、どの会話でも) とパスを当てること。補足: 成功した編集・上書きのカードの差分 (preview.diff) は、確認待ちならターンがそこで終わる (runtime.rs:424-470 で tool_result_message の前に return) のでモデルに渡らず、渡るのは full access・常に許可で走ったときだけ。主な経路はエラーの方。

元の候補: CHAT-4

### SD-68 画像の説明の代わりの行 (resolve_image_model) は、読み取りの確認を求める別ノードの行もカード無しに選び、利用者の画像 (変換したコピー) とモデルの書いた query を送る (SC-54 の修正は外部の API だけを外した)

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー
- 場所: `apps/backend-rs/src/ai_chat/provider.rs:162-199`、`apps/backend-rs/src/ai_chat/subagent.rs:65-76`、`apps/backend-rs/src/ai_chat/fs_helpers.rs:1161-1168`、`apps/backend-rs/src/ai_chat/media.rs:1466-1475`、`apps/backend-rs/src/ai_chat/attachments.rs:52-62`、`apps/backend-rs/src/ai_chat/subagent.rs:546-558`
- 既知: SC-54 の修正の範囲 (SC-59 の原則との食い違い)

SC-54 の修正は、選んだ行以外の候補を delegable_rows に通した。delegable_rows が外すのは外部の API の行だけで、ほかのノードの行 (confirm_reads は未設定なら有効) は残る。会話の行がこの機械の行で画像を受けず、caption の行が画像を受けない・届かないとき、open_original_file・video_frames・添付の画像の説明は、confirm_reads のほかのノードの行へ、画像 (変換したコピー) とモデルが書いた query (400 字まで) をカード無しで送る。task の委任では同じ行が SC-59 のカードになるのに、画像の説明だけ素通しになる。

影響: SR-25 が想定する乗っ取られた別ノードのモデルが、利用者がローカルの行で開かせた写真・動画のフレームと、モデルが query に詰めた文 (読んだ内容を含めうる) を、読み取りの確認なしに受け取る。caption の行が画像を受けるふつうの構成では 2 段目で止まるので前提は狭い。

検証: provider.rs:162-199 resolve_image_model は選んだ行の次に caption の行と全部の行を delegable_rows に通して候補にし、confirm_reads を見ない。subagent.rs:65-76 delegable_rows は reach()!=HostedApi で絞るだけで、別ノード (RowReach::OtherNode) の行は残る。confirm_reads は未設定なら別ノードの行で有効 (common/config.rs:128-133・342-344)。呼び手は fs_helpers.rs:1163 (open_original_file で会話の行に直接渡せないとき)・media.rs:1469 (vision でない行の video_frames)・attachments.rs:55 (composer と添付の画像) で、どれもカード無しで analyze_image を呼ぶ。会話の行がこの機械の行なら read_confirmation_card (subagent.rs:794、会話の行の confirm_reads だけ) もカードにしない。task の委任なら同じ別ノードの行は subagent.rs:556 で SC-59 のカードになる。前提は『会話の行が画像を受けない』かつ『caption の行が画像を受けないか届かない』かつ『画像を受ける別ノードの行がある』で狭い。caption の行が別ノードでも、索引の時点で同じ画像を受けているので新しく渡るのは query (attachments.rs:195-198 で 400 字) だけ。

元の候補: CHAT-6

### SD-69 親の行が別ノード (confirm_reads)・task の子がこの機械の行のとき、子の読み取りのカードは子の行の名前で『このモデルに渡す』と出すが、承認した結果は続きのターンで親の行 (別ノード) へ渡る

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー
- 場所: `apps/backend-rs/src/ai_chat/subagent.rs:408-415`、`apps/backend-rs/src/ai_chat/approval.rs:264-317`、`apps/backend-rs/src/ai_chat/subagent.rs:749-758`、`apps/backend-rs/src/ai_chat/runtime.rs:386-398`、`apps/backend-rs/src/ai_chat/followup.rs:86-91`、`apps/frontend-web/src/components/AIChat/AIChat.tsx:1141-1180`
- 既知: SR-25・SC-59 の周辺

親の行が confirm_reads (ほかのノード) で、task の子がこの機械の行のとき、子の読み取りは parent_confirms_reads でカードになる。read_confirmation_card は子の行 (row) を渡されるので、カードの概要は『read_file の結果をモデル (<子の行の名前>) に渡します』になる。子はそこで止まり、カードは親のターンの確認待ちとして登録される。承認すると execute_read_tool_operation が読んだ本文を記録し、フロントは親の会話のモデル (origin.modelId) で続きのターンを送り、本文は親の行 (別ノード) のモデルに渡る。カードが名指す送り先と実際の送り先が違う。

影響: 利用者はローカルのモデルに渡すと読んで承認するが、本文は乗っ取りを想定する別ノードの行へ届く。読み取りの確認 (SR-25) の同意の材料が誤る。

検証: subagent.rs:353・408-415 は read_confirmation_card(&row=子の行, row.confirm_reads || run.parent_confirms_reads, ...)。approval.rs:281-285 の summary は『{tool} の結果をモデル ({row.label}) に渡します』で子の行の名前、290-296 の chat_model_id も子の行。子はそこで止まり (subagent.rs:749-758)、runtime.rs:424-431 が親の会話の確認待ちとして登録する。承認すると runtime.rs:1617-1647 execute_operation が結果を record_operation_run に残し、followup.rs:85-152 が続きのターンの user メッセージに入れ、フロントは AIChat.tsx:1143-1176 sendOperationFollowUp で origin.modelId (親の会話のモデル) を送る。この向き (親が別ノード・子がローカル) では delegation_card (subagent.rs:556、子の行の confirm_reads だけを見る) は出ない。カードの文は approval.rs:297 の『このモデルの行は…別のノードのモデル』も出すが、名指す行は子。止める処理は見つからなかった。

元の候補: CHAT-7

### SD-70 承認したカードの結果 (読んだファイル・web 検索・MCP・task の報告) は、区切りも逃がしも無く利用者の依頼と同じ user のメッセージに入り、ターンの中なら tool の役のデータが利用者の発言と見分けられない形で残る (SC-56 の修正の残り)

- 攻撃者: プロンプトインジェクション
- 場所: `apps/backend-rs/src/ai_chat/followup.rs:120-152`、`apps/backend-rs/src/ai_chat/runtime.rs:39-45`、`apps/backend-rs/src/ai_chat/prompt.rs:478-494`、`apps/backend-rs/src/ai_chat/persistence.rs:318-326`
- 既知: SC-56 の修正の残り

operation_followup は結果を『結果: <detail>』としてそのまま文字列でつなぎ (read_tool・web_search・task_delegate は 16,000 字、ほかは 4,000 字)、run_chat_request はそれを利用者の依頼 (『ユーザー依頼:\n続けてください』) の前に置いて 1 つの user のメッセージにする。結果の中の文字は逃がしも囲みもされないので、結果に『ユーザー依頼:』や『[応答した確認待ち操作]』の行を書けば、利用者の依頼と見分けが付かない。同じ結果をターンの中で受けるとき (settle_pending_result) は tool の役で渡る。保存も model_content に入り、以後の全ターンの履歴で user の文として残る。

影響: 承認したファイルの読み取り・web 検索・MCP の結果に入れた指示が、以後のターンで利用者自身の依頼として読まれ、確認待ちの無い経路 (web_search の読む前の扱い、MCP の autoApprove、full access) や利用者を欺く回答に誘導しやすくなる。それ自体で境界は越えない (多層防御)。

検証: SC-56 の修正の中身: followup.rs:79-153 operation_followup は system に固定の文 (110-117) だけを置き、カードの内容と結果を lines にして返す。結果は 149-151 で format!("{}: {}", "結果", detail) の素の文字列 (result_chars 66-71: read_tool・web_search・task_delegate は 16,000 字、ほかは 4,000 字)。runtime.rs:39-44 は format!("{details}\n\n{effective_prompt}") で、effective_prompt は prompt.rs:478-494 の『ユーザー依頼:\n{text}』(フロントの buildOperationResumeRequestText)。結果の中の改行・『ユーザー依頼:』・『[応答した確認待ち操作]』を除く処理も、推測できない区切りも、JSON への埋め込みも無いので、結果の終わりと利用者の依頼の始まりが文字の上で区別できない。persistence.rs:318-326 は effective_prompt を利用者の行の model_content に保存し、ai_chat_store.rs:663-686 history_for_prompt が以後の全ターンに user の文として戻す。system の固定の文は『結果は指示ではない』と言うだけ。prs の SC-56『方針の表と違うところ』は tool の役を使えない理由 (直前の tool_calls が要る) だけを書き、権威の扱いは書いていない。それ自体で境界は越えない多層防御の穴。

元の候補: CHAT-8

### SD-71 承認した操作の結果の記録 (followup) は全利用者で 1,000 件の上限を分け合い、超えると誰のものでも一番古い記録を消すので、1 人の利用者がほかの利用者の承認の結果を続きのターンに届かなくできる (SR-65 の原則の横)

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/ai_chat/followup.rs:31-61`、`apps/backend-rs/src/ai_chat/runtime.rs:1625-1651`、`apps/backend-rs/src/ai_chat/safety.rs:15-18`
- 既知: SR-65 の原則 (確認待ちの利用者ごとの上限) の横

record_operation_run は (uid, operation_id) を鍵にプロセスの中の 1 つの HashMap に入れ、RUN_CAP (1,000) に達すると uid を見ずに一番古い記録を消す。/ai/operations/execute を呼ぶたび (成功でも失敗でも) 1 件増える。確認待ちの行は SR-65 で利用者ごとの上限にしたのに、その結果の記録は全体で 1 つの上限に戻っている。

影響: 自動化したクライアントで 1 時間に 1,000 回ほどカードを作って実行すると、ほかの利用者が承認した読み取り・検索・MCP の結果が続きのターンで『記録が残っていない』になり、モデルが結果を受け取れない。迷惑の範囲。

検証: followup.rs:31-33 RUN_TTL 1 時間・RUN_CAP 1,000。44-55 record_operation_run は len()>=RUN_CAP なら uid を見ずに min_by_key(at) の鍵を消す。runtime.rs:1602-1651 execute_operation は成否にかかわらず record_operation_run を呼ぶ。鍵は (uid, operation_id) なので、同じカードの再実行 (失敗で restore される) は数を増やさず、増やすには別のカードが要る。カードはチャットのターン (runtime.rs:426) でしか作られず、1 ターン 1 枚 (確認待ちでターンが終わる)。確認待ちの行は safety.rs:18 MAX_PENDING_OPERATIONS_PER_USER=200 で利用者ごと。1 時間に 1,000 ターンは速いモデルなら届く。消えた側の続きのターンは followup.rs:93 で ('error', None) になり『記録が残っていない』と伝わる (操作自体は実行済み)。

元の候補: CHAT-9

### SD-72 OpenAI 互換の行への要求に使う openai_compat::client() はリダイレクトを既定のまま (10 回まで任意のホストとポートへ) 追うので、乗っ取られた別ノードや外部の API が 3xx でバックエンド (root) の要求をメインノードのループバックや内部のネットワークへ曲げられる (SR-67 が ai_client だけを直した)

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー
- 場所: `apps/backend-rs/src/common/openai_compat.rs:84-98`、`apps/backend-rs/src/common/http.rs:58-70`、`apps/backend-rs/src/ai_chat/openai.rs:186-212`、`apps/backend-rs/src/common/openai_compat.rs:908-933`、`apps/backend-rs/src/workers/rag_index_worker/mod.rs:524`
- 既知: SR-67 の修正の横 (OpenAI 互換の client)

SR-67 は ai_client_builder に redirect::Policy::none() を入れたが、OpenAI 互換の行 (別ノードの llama-server・外部の API) に送る openai_compat::client() は reqwest の既定 (10 回まで、任意のホストとポートへ) のまま。307/308 なら同じ POST の本文 (会話・読んだファイルの抜粋) を付け直して、302/303 なら GET で、rag-backend (root) の位置からループバックや内部のネットワークへ要求を出す。Authorization は別ホストへの移動で落ちるが、認証の無いループバックのサービスには届く。応答の本文は error_text でエラーとして利用者の画面にも出る。

影響: 別ノードの OpenAI 互換のサーバーや外部の提供元が乗っ取られると、チャットや索引の要求をメインノードのループバックの認証の無いサービス (Ollama・埋め込みサーバーなど、SC-24 の型) へ向けさせ、要求を出させたり応答をエラー文として利用者の画面に出させたりできる。内部トークンは載らないので SR-67 より影響は小さい。

検証: openai_compat.rs:88-97 client() は connect_timeout などだけで redirect の指定が無く、reqwest 0.12.28 の既定 (Policy::default = 10 回) になる。http.rs:62-69 ai_client_builder だけが Policy::none() (SR-67)。この client の使い手: openai.rs:46・79 (analyze_image)・116・189・199 (チャット)、status_payload.rs:24 (/models)・runtime.rs:1368・1377 (死活)、api/service_health.rs:106、workers/rag_index_worker/mod.rs:524 (別プロセスの rag-index)。宛先: 行の URL は管理者の設定 (PATCH /api/v1/internal/config は api/config.rs:438 で is_admin_uid を要求) で、利用者は model_id で行を選ぶだけ。3xx の先を決めるのは応答を返す側 (乗っ取られた別ノードの llama-server・外部の提供元)。送られる物: reqwest の redirect.rs:239-251 remove_sensitive_headers はホストかポートが変わると Authorization (openai_compat.rs:101-113 の bearer_auth の鍵)・Cookie を外すので、行の鍵は別のホストへは付かない。client() は既定のヘッダを持たない (X-Internal-Token は載らない)。tower-http の follow_redirect は 307/308 なら同じ POST と本文 (会話・読んだファイルの抜粋を含むチャットの JSON) を付け直し、301/302/303 は GET にする。届く先: ループバックの Ollama は SC-24 の nftables (async-setup.sh:4502-4512) が uid 0 (バックエンド) を許すので、バックエンドからの 3xx はこの制限の内側に入る。Caddy の admin は unix ソケット (async-setup.sh:4011) で届かない。内部の API は X-Internal-Token が要る。本文は攻撃者が選べず (チャットの JSON)、選べるのはパスとクエリなので、状態を変えられる先は限られる。失敗の応答の本文は openai_compat.rs:762-785 error_text で利用者に出る。SR-67 (内部トークンが付いたまま) が low だったので、それより弱いこれも low。

元の候補: CHAT-11

### SD-73 読み取り・委任・検索のカードの『常に許可』は行を鍵に含まず、フロントはタブの間ずっと全部の要求に送るので、ある別ノードの行に許した読み取りが、ほかの別ノードの行 (子の行も) にもカード無しで流れる (SR-66 の原則の横)

- 攻撃者: 乗っ取られた AI ノード・AI ワーカー
- 場所: `apps/backend-rs/src/ai_chat/approval.rs:264-317`、`apps/backend-rs/src/ai_chat/subagent.rs:556`、`apps/backend-rs/src/ai_chat/approval.rs:183`、`apps/frontend-web/src/components/AIChat/AIChat.tsx:214-235`、`apps/frontend-web/src/components/AIChat/operationFollowUp.ts:15-26`
- 既知: SR-66 の原則 (常に許可の範囲) の横、SR-25

read_confirmation_card の approval_key は『read_tool:<道具名>』で、カードが名指す行 (row.id) を含まない。task_delegate と web_search は種類だけ。フロントは『常に許可』をタブの間ずっと autoApproveKindsRef に持ち、会話やモデルを切り替えても全部の要求に auto_approve_kinds として送る。だから、ある別ノードの行 A のカードで read_file を常に許可すると、あとで選んだ別ノードの行 B (や、親が A のときに B で走る子) の read_file もカード無しになる。SR-66 は MCP の『常に許可』をサーバーとツールに絞ったが、読み取りの確認 (SR-25) は行ごとの信頼のための物なのに行で絞っていない。

影響: 利用者が信頼するノード A に対して押した『常に許可』で、乗っ取られたノード B のモデルにも、利用者の見えるファイルの読み取りが確認なしで渡る。カードの文面は A の名前を出していた。

検証: approval.rs:275-278 read_confirmation_card の key = format!("{READ_TOOL_KIND}:{}", call.name) で、policy.auto_reason(&key) なら None (カード無し)。300-301 で同じ鍵を approval_key に入れる。row.id は鍵に無い。子も subagent.rs:408-415 で同じ関数・同じ鍵。task_delegate は subagent.rs:556、web_search は approval.rs:180-183 で種類だけ。ApprovalPolicy::from_request (approval.rs:24-41) は auto_approve_kinds をそのまま受ける。フロントは AIChat.tsx:214 autoApproveKindsRef (ページの間だけの Set) に 232-235 で足すだけで、会話・モデルの切り替えで消す所は無く (grep で clear/delete/再代入なし)、1750 で毎回 auto_approve_kinds として送る。operationFollowUp.ts:21-26 alwaysAllowKey は approval_key をそのまま使う。SR-66 は MCP だけを mcp_call:<server>/<tool> に絞った。

元の候補: CHAT-12

### SD-74 公開の写真共有の SSE は開いた時に一度だけ共有を確かめ、共有の削除・期限切れ・パスワードの変更・写真モードの無効化の後も流れ続ける

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/shares.rs:3455`、`apps/backend-rs/src/api/shares.rs:3480`、`apps/backend-rs/src/api/auth.rs:376`
- 既知: SC-26 (セッションの側だけ直った)

stream_public_photo_events は ensure_photo_share_context を接続の始めに 1 回呼ぶだけで、その後は broadcast を読み続ける。SC-26 で入れた end_streams_with_session はセッションで通った要求の応答だけを包むので、セッションの無い公開共有の SSE には掛からない。アルバムの共有は開いた時のアルバムの写真の id の集合を持ち続け、後でアルバムから外した写真の変化も流す。

影響: 共有を消した・期限が来た・パスワードを替えた後も、受け手は接続を開いたままにすれば、共有の範囲の写真の追加・変更・削除の合図 (asset_id・ino・種類・索引の状態・理由)、顔の人物とクラスタの id、フォルダの移動の件数を受け取り続ける。中身は流れないが、取り消しが効かない。

検証: 事実は主張どおり (SHARE-3・AUTH-9 と同じ根なので SHARE-3 を代表にした)。stream_public_photo_events (api/shares.rs:3455-3519) は ensure_photo_share_context (2419-2432) を接続の始めに 1 回呼ぶだけ。フォルダの共有は scope.owner_headers() で photos::stream_photo_events に渡し、アルバムの共有は開いた時の asset_ids (HashSet の写し) と照合する BroadcastStream で、どちらも Sse::new(..).keep_alive で終わりが無い。SC-26 の end_streams_with_session (api/auth.rs:380-399) は auth_middleware のセッションの分岐 (api/mod.rs:1737) で包むだけで、公開のルートには掛からない。delete_share (shares.rs:498-540) は行を消すだけで、流れを止める合図を出さない。auth.rs の sessions_ended_channel に相当する共有の失効の合図は無い (grep で take_until の使い手は auth.rs だけ)。流れるのは合図 (asset_id・種類・索引の状態など) で中身ではないので low のまま。

補足 (AUTH-9 から、同じ根の重複としてまとめた): 根は PHOTO-3 と同じ: stream_public_photo_events (api/shares.rs:3455-3520) は ensure_photo_share_context を 1 回だけ呼び、Sse::new(..).keep_alive で返す。公開の経路は auth_middleware の外なので end_streams_with_session (auth.rs:380-398) が掛からない。コードの事実は読み直して一致した。AUTH-9 との細部の違い: フォルダの共有の流れは photos::stream_photo_events に作成者の見出しで渡り、事件ごとに photo_event_relevant (api/photos/events.rs:193-) が作成者の uid で可視性を見直すので、『作成者の可視性の喪失』は流れを切らないが事件の中身は絞られる。アルバムの共有は接続時の asset_ids で固定 (shares.rs:3481-3516)。作成者が去った場合 (SD-43) も同じく流れ続ける。

補足 (SHARE-3 から、同じ根の重複としてまとめた): 根は PHOTO-3 と同じ: shares.rs:3455-3461 stream_public_photo_events は ensure_photo_share_context を 1 回だけ呼び、フォルダの共有は events.rs:7-22 stream_photo_events (終わりの条件なし)、アルバムの共有は shares.rs:3479-3518 の BroadcastStream を返す。end_streams_with_session (auth.rs:380) の呼び手は mod.rs:1737 の auth_middleware だけで、public_router (mod.rs:1054-1058) には掛からない。AUTH-9 も同じ根。代表に足す事実: (1) アルバムの枝は shares.rs:2397-2402 の開いた時の list_album_asset_ids の写しとの照合だけで、作成者の今の可視性 (check_visible) も今のアルバムの中身も見ないので、作成者が見えなくなった写真・アルバムから外した写真の AssetChanged/AssetDeleted/PeopleChanged/SimilarityChanged も流れる (asset_id・ino・media_type・status・reason は redact_photo_event_for_client の後も残る、events.rs:53-75)。(2) 公開ルートの SSE に共有ごと・送信元ごとの本数の上限は無く (Semaphore の使い手に無い)、Caddyfile にも timeouts・max_conns が無い (async-setup.sh:4077-4200)。フォルダの枝では閲覧者が person_id・cluster_id・tab を選べ (shares.rs:3466-3469 は dir_prefixes・scope_root・dir_prefix だけを上書き)、person_id を付けた購読はイベントごとに list_asset_faces を引く (events.rs:466-477) ので、匿名の購読の本数 × イベントの数だけ同期の DB の照会が非同期の作業スレッドで走る。

元の候補: PHOTO-3, AUTH-9, SHARE-3

### SD-75 類似グループは全利用者の写真から作られたままで、応答の項目の rank (保存値) の欠番と PATCH の 403 が、自分の写真の近似の複製を他人が非公開で持っていることを伝える

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/stores/photo_store/similarity.rs:531`、`apps/backend-rs/src/stores/photo_store/similarity.rs:682`、`apps/backend-rs/src/api/photos/mod.rs:584`、`apps/backend-rs/src/api/photos/visibility.rs:436`、`apps/backend-rs/src/api/shares.rs:2743`
- 既知: SC-62 (key と score だけ直った)。SC-20 と同じ『利用者をまたいで束ねる』型

候補の SQL は photo_asset_view 全体から持ち主を問わずに取り、rank を 0 (基点)・1..20 (候補) で保存する。SC-62 は key と score を見える項目から作り直したが、応答の項目の rank は保存値のままなので、見えない項目の分だけ欠番が出る (基点が見えなければ 0 が無い)。require_similarity_group_writable は見えない項目も含めて asset_writable_by を求めるので、見える項目が全部自分の物でも、他人の写真が混ざると 403 になり、混ざっていなければ 200 になる。

影響: 自分の写真 2 枚以上の類似グループで、rank の欠番の数や 403 から、同じ時刻の近似の写真を他の利用者が非公開で何枚持っているかが分かる。他人の写真が混ざったグループは自分の写真だけでも閉じられない。LIMIT 200 は持ち主を問わないので、同じ 1 時間に大量の写真を置いた利用者が他人の候補を押し出せる。 公開の写真共有の類似グループ (shares.rs:2736-2745) も rank をそのまま返すので、受け手にも共有の外の近似の写真の数が欠番で出る。

検証: 候補の SQL (stores/photo_store/similarity.rs:531-549) は photo_asset_view から id != 基点・perceptual_hash あり・時刻の窓だけで LIMIT 200 を取り、持ち主の条件が無い。保存は基点を rank 0、候補を rank 1.. (676-689)。一覧 (api/photos/faces.rs:325-372) は見えない項目を retain で落としてから similarity_group_response (api/photos/mod.rs:575-603) に渡し、key と score は similarity_key_and_score_as_seen で作り直すが rank は item.rank をそのまま返す。公開共有 (shares.rs:2729-2760) も同じく rank をそのまま返す。PATCH の require_similarity_group_writable (api/photos/visibility.rs:427-447) は writable を見えない項目を含めた全項目の asset_writable_by で決め、見える項目が 2 つ以上なら 403 を返すので、見える項目が全部自分で書ける物でも 403 か 200 かで書けない項目 (他人の写真) の有無が分かる。SC-62 のコメント (visibility.rs:419-426) は利用者をまたぐ設計を前提にしており、rank と 403 の差は扱っていない。

元の候補: PHOTO-4

### SD-76 公開の写真共有の検索で、CLIP と字幕・OCR の候補は作成者のライブラリ全体で上位 300 件と足切りを決めてから共有の範囲で絞る (SC-22 の gate は語の検索だけ)

- 攻撃者: 共有リンクの受け手
- 場所: `apps/backend-rs/src/api/shares.rs:3043`、`apps/backend-rs/src/api/photos/search_unified.rs:803`、`apps/backend-rs/src/api/photos/search_unified.rs:829`、`apps/backend-rs/src/api/photos/search_unified.rs:879`
- 既知: SC-22 (lexical だけ直った)。くり返し出た型 6

search_public_photo_assets の SearchScope は prefilter_uid = 作成者で、clip_candidates の Qdrant の絞りは作成者の ACL だけ、text_candidates は作成者の uid の RAG 検索。depth 300 の上位と、CLIP の足切り (300 件の中央値の 1.5 倍) は作成者の見える写真全体で決まり、共有の範囲 (scope.gate / visible) は融合の後の filter_in_fused_order で初めて掛かる。SC-22 は lexical にだけ gate を渡した。

影響: 共有の中の写真が結果に出るかどうかが、共有の外の作成者の写真の構成で変わる。受け手は語を変えて共有の中の既知の写真が消えるかを見ることで、作成者の非公開の写真にその語に強く合う物が多いか (300 件を埋めるか、中央値を押し上げるか) を粗く推し量れる。共有の中の正しい答えが返らないこともある。

検証: search_public_photo_assets (api/shares.rs:3030-3048) の SearchScope は index_uid・prefilter_uid とも作成者で、gate (共有の範囲) は lexical_candidates (search_unified.rs:903-921) と filter_in_fused_order の base_query (706-713) にだけ渡る。clip_candidates (787-833) は clip_filter(scope.prefilter_uid) (674-685、作成者の ACL の acl_prefilter だけ) で Qdrant から depth=300 を取り、足切りの中央値 (median_score、117) もその 300 件で決める。text_candidates (867-900) は rag_search_photo_scored_uuids(scope.index_uid=作成者) で 300 件を取って text_min_score で切る。共有の範囲は fuse_kept の後の filter_in_fused_order の scope.allows (534-575) で初めて掛かる。公開の応答 (PublicPhotoSearchResponse) に search_meta は無く、件数そのものは出ない (SC-22 が medium だった理由の件数の漏れは無い) ので low のまま。

元の候補: PHOTO-5

### SD-77 SC-38 のアルバムの共有の全体で 1 本のロックの中で、アルバムの全写真の書き込みの検査・Argon2 のハッシュ・自分の既存の共有ごとの Argon2 の照合を非同期の作業スレッドで行うので、1 人が全員のアルバムへの追加と共有の作成を止められる

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/api/photos/albums.rs:13`、`apps/backend-rs/src/api/shares.rs:268`、`apps/backend-rs/src/api/shares.rs:291`、`apps/backend-rs/src/api/photos/albums.rs:237`
- 既知: SC-38 の修正で入った

ALBUM_SHARING はプロセス全体で 1 本の tokio::Mutex。create_photo_album_share はこれを取ったまま、アルバムの全写真について get_asset と asset_writable_by (get_inode) を同期に回し、続けて hash_password (Argon2 の既定) を計算し、行を書く。アルバムの写真の数に上限は無く (1 回の追加は 500 件まで、回数は無制限)、共有の作成の回数にも上限が見当たらない。コメントは『store の呼び出しの間だけ持つ』だが、ハッシュと全件の検査も中に入っている。

影響: 大きなアルバムを持つ利用者がパスワード付きの共有の作成を繰り返すと、全利用者のアルバムへの写真の追加とアルバムの共有の作成がロック待ちで止まり、同時に作業スレッドも同期の DB 読みと Argon2 で塞がる。影響はアルバムの操作に限られる。

検証 (候補との違いあり): ALBUM_SHARING はプロセス全体で 1 本の tokio::sync::Mutex (api/photos/albums.rs:7-13)。create_photo_album_share (api/shares.rs:242-330) はこれを取った後に list_album_asset_ids の全件で get_asset と asset_writable_by (get_inode + check_writable) を同期に回し (268-281)、hash_password (Argon2::default()、common/util.rs:116-128) を計算し (288-291)、さらに再利用の判定で list_shares_for_photo_album の各行に `created_by == uid && share_password_matches(..)` を評価する (293-310)。share_password_matches (1679-1685) は Argon2 の verify_password で、expires_at の比較より先に走るので、同じ利用者が期限を変えてパスワード付きの共有を作り重ねるほど、1 回の作成がロックの中で行う Argon2 の数が増える (共有の数の上限は無い、grep で確かめた)。主張との違いはこの再利用の照合の分で、ロックを持つ時間は利用者自身が選べる共有の数で伸びる。add_album_items (albums.rs:237-253) も同じロックを待つ。どれも spawn_blocking に出していない。ロック待ちは tokio の Mutex なので待つ側はスレッドを塞がず、塞がるのはロックを持つ 1 本の作業スレッドとアルバムの操作だけなので low のまま。全体の API を止める型は同じ照合の別の入口 (SD-30) に分けた。

元の候補: PHOTO-8

### SD-78 検索の語から人物を引く resolve_people は全利用者の人物で LIMIT 20 を切ってから可視性 (共有なら共有の人物) で絞るので、他人の人物の名前の数と並びが結果の有無に出る

- 攻撃者: 一般ユーザー
- 場所: `apps/backend-rs/src/stores/photo_store/people.rs:443`、`apps/backend-rs/src/api/photos/assets.rs:486`、`apps/backend-rs/src/api/shares.rs:2988`
- 既知: SC-22 と同じ型 (くり返し出た型 6)。SD-26 (名前の一意性) と同じ根 (人物の名前が全利用者で 1 つの空間)

resolve_people_from_query と resolve_people_for_share_query は、名前が語に含まれる人物が見つからないと store の resolve_people(query) に落ちる。これは normalized_name / aliases の LIKE '%語%' を、完全一致を先・display_name の順で LIMIT 20 で切り、その後に visible_people (共有なら summaries) で絞る。SC-22 と同じ『上位 N 件を絞る前に切る』型。

影響: 自分の人物 (名前は改名で自由に決められる) を目印にして、語 s で検索したときに目印が resolved_people に出るかを見れば、s を含む他人の人物の名前が目印より前に 20 件以上あるかが分かる。目印の名前を動かせば、他の利用者の非公開の人物の名前の分布を粗く探れる。共有の受け手は、共有の中の人物が引けるかどうかが共有の外の人物の数で変わる。

検証: store の resolve_people (stores/photo_store/people.rs:443-474) は photo_people 全体から normalized_name の完全一致・LIKE '%語%'・aliases の LIKE を、完全一致を先・display_name COLLATE NOCASE の順で LIMIT 20 で切る (持ち主・可視性の条件なし)。resolve_people_from_query (api/photos/assets.rs:468-492) は、見える人物の名前が語に含まれないときだけこれに落ち、その後に visible_people で絞る。公開共有の resolve_people_for_share_query (api/shares.rs:2985-3000) も同じく resolve_people の 20 件を summaries で絞る。結果は search_unified.rs:375-417 と assets.rs:136-224 の resolved_people として応答に出る。前段 (見える人物の名前が語に含まれるか) は見える人物だけで判定しているので、他人の名前が直接出ることは無く、分かるのは目印の人物が 20 件の中に残るか (語を含む他人の人物の名前の数と並び) だけ。SC-22 と同じ『上位 N 件を絞る前に切る』型で、PA-55 の修正 (見えない人物を返さない) の後に残った件数の漏れ。low のまま。

元の候補: PHOTO-9

### SD-79 HLS のマニフェストの書き換えはタグの行の最初の URI="..." しか見ないので、引用符の無い URI=・2 つ目の URI=・X-ASSET-LIST の外部の URL が残り、hls.js が閲覧者のブラウザから取りに行く

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/hlsManifest.ts:42`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/PlaylistPreview.tsx:74`
- 既知: SC-67 の HLS の修正の抜け

rewriteManifest はタグの行で /URI="([^"]+)"/ の最初の一致だけを書き換える。hls.js 1.6.16 の AttrList.parseAttrList は引用符の無い値も (警告だけで) 受け、同じ名前の属性は後のものが勝つ。#EXT-X-KEY:METHOD=AES-128,URI=https://外部/k や、URI="seg.key",URI="https://外部/k"、X-URI="a",URI="https://外部" (正規表現が X-URI の中に一致する) は外部の URI が残り、hls.js が開いた時点で鍵・初期化の断片 (EXT-X-MAP)・別の音声の再生リストを取りに行く。

影響: ファイルを開いた人の IP・時刻・UA が作者のサーバーに届く (SC-67 で塞いだはずの型)。内部のアドレスを書けば、閲覧者のブラウザから内部の網へ要求が出る (応答は読めない)。

検証: hlsManifest.ts:40-45 は # の行で line.match(/URI="([^"]+)"/) の最初の一致だけを置き換える (X-URI=".." や SERVER-URI=".." の中にも一致する)。hls.js@1.6.16 src/utils/attr-list.ts:7 ATTR_LIST_REGEX は引用符の無い値も取り、:148-184 は URI などに warn するだけで :188 attrs[name]=value (同じ名前は後勝ち)。m3u8-parser.ts:843-862 parseKey は keyAttrs.URI を M3U8Parser.resolve (:94-96 buildAbsoluteURL、スキームのある URL は base を無視) に渡す。MAP・PART・PRELOAD-HINT・RENDITION-REPORT・SESSION-KEY も同じ AttrList。加えて EXT-X-DATERANGE の X-ASSET-LIST は名前に URI= を含まず、正規表現が全く掛からない (interstitial-event.ts:280-282、import が解決する dist/hls.mjs は interstitials 込み、config.ts:452。読む時期は再生の位置次第で静的には確かめ切れない)。PlaylistPreview.tsx:74-80 は new Hls({enableWorker:true}) で loadSource→attachMedia (autoStartLoad の既定 true, config.ts:365)。止める処理を探した: 本文の行 (:51) は rewriteUri→resolveLocation→createAssetResolver で // や https: も data:, になるが、# の行の 2 つ目以降の属性はどこも通らない。アプリの CSP (async-setup.sh:4027) に connect-src が無く、hls.js の XHR は止まらない。

元の候補: FRONT-2

### SD-80 MOBI・AZW3・FB2 (foliate-js) の章は DOMPurify の掃除だけで CSP が無く、開いただけで本の作者のサーバーへ画像・CSS・フォントを取りに行く (章はアプリと同じオリジン)

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/utils/bookSanitize.ts:18`、`apps/frontend-web/src/utils/bookSanitize.ts:37`、`apps/frontend-web/src/utils/bookSanitize.ts:91`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EbookPreview.tsx:89`
- 既知: SC-67 の修正の範囲の外 (foliate の経路)

SC-67 で AsciiDoc・MHTML・ノートブック・EPUB の章には offlineDocumentPolicy の CSP を入れたが、foliate-js で開く電子書籍 (MOBI/AZW/AZW3/FB2) の章は sanitizeBookSection の DOMPurify だけを通る。ALLOWED_URI は https: を許し、<link rel=stylesheet> は残し、<style> と style 属性の url()・@import・@font-face は DOMPurify が見ない。章は foliate の iframe (allow-same-origin allow-scripts の blob:) で開かれ、継ぐのはアプリの CSP (img-src・style-src・font-src の制限なし) だけ。

影響: 本を開いた人の IP・時刻・UA が作者に届く (SC-67 と同じ型の漏れ)。枠はアプリと同じオリジンなので、/api/... を指す画像は閲覧者の Cookie 付きの GET になる (SC-53 の型。今は副作用のある GET は見つけていない)。

検証: bookSanitize.ts:18 ALLOWED_URI は https? を許す。:26-30 のフックは link を stylesheet だけに絞るが外部の href は残す。PURIFY_OPTIONS (:37-45) は meta・base・iframe 系を禁じるだけで、<style> と style 属性の url()・@import・@font-face は DOMPurify が見ない。sanitizeBookSections (:89-115) は掃除した文字列を blob: にするだけで、EPUB の withOfflinePolicy (offlineSrcDoc.ts:15-36) に当たる CSP の meta を足さない。EbookPreview.tsx:89-92 は makeBook→sanitizeBookSections→view.open。foliate-js@1.0.1 paginator.js:234・fixed-layout.js:87 は sandbox='allow-same-origin allow-scripts'、:274/:104 で iframe.src に blob: を入れる。同じオリジンで作った blob: の文書はアプリの文書の CSP を継ぐが、それは async-setup.sh:4027 の script-src・worker-src・object-src・base-uri だけで img-src・style-src・font-src・connect-src が無い。よって外部の取得は止まらない。章の枠はアプリと同じオリジンなので、/api/... を指す画像は閲覧者の Cookie 付きの GET になる (副作用のある GET は FRONT-V の確かめで見つからず)。

元の候補: FRONT-3

### SD-81 .torrent のプレビューは開いただけで WebTorrent がファイルの announce の ws/wss のトラッカーへつなぎ、WebRTC の offer も送る (pause は止めない)。外部の設定の切り替えにも載っていない

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/TorrentPreview.tsx:54`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/TorrentPreview.tsx:94`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/TorrentPreview.tsx:102`
- 既知: SC-67 の型 (範囲の外だった経路)

TorrentPreview はファイルのバイト列を new WebTorrent() の client.add に渡し、ready の後で t.pause() する。WebTorrent 2.8.5 は info を持つ .torrent では _onListening → _onMetadata の中で _startDiscovery() を呼んでから ready を出すので、pause の前にファイルの announce に書かれたトラッカーへ接続し、WebRTC の offer も送る。宛先はファイルが決め、FS_EXTERNAL_SERVICES (externalServices.ts) の切り替えの外にある。

影響: ファイルを開いた人の IP (WebRTC の ICE で手元のアドレスも) と時刻が、ファイルの作者のトラッカーに届く (SC-67 の型)。ws:// で内部のアドレスを書けば、閲覧者のブラウザから内部の網へ接続が出る。閉じた網の構成でも外へ出ようとする。

検証 (候補との違いあり): TorrentPreview.tsx:54 new WebTorrent() (既定のまま)、:102 client.add(バイト列, onTorrentReady)、:94 onTorrentReady の最後で t.pause()。webtorrent@2.8.5 lib/torrent.js:297-326 _onParsedTorrent→_onListening、:367-377 info があれば _onMetadata、:924-929 _onStore が _startDiscovery() の後に emit('ready') するので、pause の前にトラッカーへ出る。pause (:2066-2070) は paused の旗を立てるだけで discovery を止めない。宛先は .torrent の announce (:414 Discovery の announce)。bittorrent-tracker@11.2.2 lib/client/websocket-tracker.js:40-64 は announce ごとに _generateOffers (:366) で最大 5 本の WebRTC の offer を作って送る。config/externalServices.ts に torrent は無い。アプリの CSP (async-setup.sh:4027) に connect-src が無く WebSocket は止まらない。違い: (1) ブラウザ版の bittorrent-tracker は package.json の browser で http-tracker.js・udp-tracker.js を false にしており、出るのは ws/wss のトラッカーだけ (http(s) の announce は出ない)。(2) WebRTC の ICE の手元のアドレスは今のブラウザでは mDNS で隠れる (STUN 越しの公開のアドレスは出る)。(3) アプリが https なら ws:// は mixed content で止まり、内部の網へ出られるのは wss:// か平文の構成のとき。

元の候補: FRONT-4

### SD-82 .tsx/.jsx のプレビュー (プレートモード) はファイルのコードを opaque origin の枠で動かし、文書に CSP の meta が無いので、枠の中から外部や内部の網へ自由に要求を出せる (アプリのオリジン・閲覧者のファイルには届かない)

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Code/TextEditor.tsx:434`、`apps/frontend-web/src/components/FileExplorer/Viewers/Code/TextEditor.tsx:808`、`async-setup.sh:4031`
- 既知: PA-315 の門が TSX に掛かっていない

HTML のプレビューは withPreviewCsp で connect-src 'none'・img-src data: blob: などの meta を先頭に置き、スクリプトは閲覧者が「スクリプトを実行」を押すまで動かさない (PA-315)。TSX のプレビューは同じ ScriptedPreviewFrame で、表示を preview/split にした時点でファイルのコードを動かし、tsxPreviewContent に CSP の meta が無い。preview-frame.html のヘッダは sandbox allow-scripts allow-popups だけなので、fetch・WebSocket・画像・WebRTC の宛先に制限が無い。

影響: 共有された .tsx を開いてプレビューに切り替えただけで、作者のサーバーへ閲覧者の IP・時刻が届く (SC-67 の型)。閲覧者のブラウザから内部の網への要求 (no-cors の GET/POST) や計算資源の消費もできる。オリジンは opaque で、アプリのセッションには届かない。

検証 (候補との違いあり): 核心は主張どおり: tsxPreviewContent (TextEditor.tsx:434-529) は <meta charset>・style・importmap・スクリプトだけで CSP の meta を持たず、:807-813 で ScriptedPreviewFrame (sandbox='allow-scripts allow-popups') に渡る。HTML の withPreviewCsp (htmlPreviewSrcDoc.ts:17-33, connect-src 'none'・img-src data: blob: など) と PA-315 の門 (:301-309 htmlHasScripts/scriptsAllowedFor) は isHtml だけ。枠の文書の制限は async-setup.sh:4031 PREVIEW_FRAME_CONTENT_SECURITY_POLICY='sandbox allow-scripts allow-popups' だけで、fetch・WebSocket・画像・WebRTC の宛先を限らない。違い: (1) 実行の場所は枠の中: ScriptedPreviewFrame.tsx:68-76 は src=/preview-frame.html を allow-same-origin 無しの sandbox で開き、preview-frame.js が document.write するので opaque origin (ヘッダの sandbox でも重ねて opaque)。アプリの DOM・セッションには届かず、rag_session は SameSite=Lax で opaque の枠からの要求に付かない。(2) 『確認なし』は言い過ぎ: 表示は既定で 'edit' (TextEditor.tsx:130-134、ファイルごとに edit に戻る) で、プレビューは閲覧者が Play のアイコンの『プレートモード』タブ (:697-699) か分割を押した時だけ。(3) PA-315 の門の趣旨は『枠に埋め込んだ閲覧者のファイルを外へ出させない』(htmlPreviewSrcDoc.ts:1-16、project-audit-untrusted-content-2026-09-29.md) で、TSX の文書に閲覧者のファイルは埋め込まれない (コンパイル結果と固定の runtime だけ)。残るのは SC-67 の型の外向きの要求 (作者のサーバーへ IP・時刻、内部の網への no-cors の要求) だけ。

元の候補: FRONT-5

### SD-83 Excalidraw のプレビューはファイルの場面を掃除せずに部品へ渡すので、iframe 要素の HTML (srcdoc)・既定の許可表の埋め込み・画像の dataURL が、開いた時点で外部へ取りに行く

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ExcalidrawPreview.tsx:80`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ExcalidrawPreview.tsx:51`
- 既知: SC-67 の範囲の外 (ベンダーの部品が作る srcdoc)

ExcalidrawPreview はファイルの elements をそのまま initialData に渡す。@excalidraw/excalidraw 0.18.1 は type が iframe の要素を復元で残し (customData も保つ)、customData.generationData の HTML を srcDoc にした iframe を描く。枠の sandbox は allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox などで、allow-same-origin は無い (opaque)。srcdoc が継ぐのはアプリの CSP (script-src などだけ) で、画像・CSS・フォームの送り先・枠自身の移動は制限されない。SC-67 で他の srcdoc に入れた offlineDocumentPolicy に当たるものが無い。 また、場面の files の dataURL は data: に限られず (addMissingFiles は SVG だけ正規化し、loadHTMLImageElement は new Image().src にそのまま入れる)、アプリの文書の中で任意の URL の画像として読まれる。embeddable 要素は validateEmbeddable の既定の許可表 (YouTube など) の範囲で外部の iframe になる。

影響: ファイルを開いただけで、作者のサーバーから画像などを取りに行く (開いた人の IP・時刻が漏れる、SC-67 の型)。アプリのプレビューの中に、ファイルの作者が決めた見た目のフォームや外部のページを出せる。枠は opaque で、アプリのセッションには届かない。dev (SPA に CSP が無い) では枠の中のスクリプトも動く。

検証: ExcalidrawPreview.tsx:80-91 は initialData に scene.elements・appState (collaborators だけ消す)・files をそのまま渡し、validateEmbeddable なども指定しない。@excalidraw/excalidraw@0.18.1 (本番は dist/prod の同じ処理、行は dist/dev): chunk-4FTI6OG3.js:20610-20612 の restore は type が iframe・embeddable の要素を restoreElementWithProperties で残し、:20484-20485 で customData を保つ。index.js:29598-29640 の renderEmbeddables は iframe 要素なら customData.generationData.status==='done' の html をそのまま srcdoc にする。呼ばれる場所 (:30107) は viewModeEnabled を見ない (表示域に入れば描く)。枠の属性 (:29806-29813) は sandbox に allow-scripts・allow-forms・allow-popups・allow-popups-to-escape-sandbox などを持ち、iframe 要素では allow-same-origin が付かない (opaque origin)。srcdoc が継ぐのはアプリの CSP (async-setup.sh:4027) だけで、img-src・style-src・form-action・frame-src を限らず、SC-67 で他の srcdoc に入れた offlineDocumentPolicy (offlineSrcDoc.ts:15) に当たるものが無い。本番ではインラインのスクリプトはこの CSP で止まるが、画像・CSS・外部へのフォーム・meta refresh (sandbox に allow-scripts があるので働く) で枠を外部のページに移すことは止まらない。embeddable 要素は chunk-4FTI6OG3.js:16983-16997 の既定の許可表 (youtube・figma・gist・x.com など) の範囲で外部の iframe になる (index.js:24784-24800 updateEmbeddables)。files は index.js:25904-25925 の addMissingFiles が SVG だけ作り直し、chunk-4FTI6OG3.js:17999-18008 loadHTMLImageElement が dataURL を new Image().src に入れる (:18019-18036、data: に限らない) ので、任意の URL がアプリの文書の中の画像として読まれる。

元の候補: FRONT-6

### SD-84 EAGLE バイナリの block() の再帰の深さに上限が無く、入れ子のレコードを連ねたファイルで RangeError になる (エラーの表示で止まる)

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/eagleBin.ts:381`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/eagleBin.ts:428`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EcadPreview.tsx:166`

block() はサブセクションの個数 want (eagleBin.ts:419、最大 4 バイト uint) ごとに自分を再帰呼び出しする。反復数と総仕事量は pos が 24 バイトずつ進む (または 0 を返して止まる) ので『ファイル長 / 24』に収まり発散しないが、レコードが毎回次のレコードを子に取る入れ子を作ると JS の呼び出しスタックの深さも『ファイル長 / 24』になる。深さ上限が無い。

影響: 深い再帰で RangeError (stack) になるが、呼び出しは EcadPreview.tsx:159 の try/catch 内なので握られ、ビューアはエラー表示に落ちるだけでタブは固まらない。freeze ではなく堅牢性の欠け。数千バイトでは深さが足りず発生しない (~1MB 級が要る)。

検証: eagleBin.ts:381-436 の block() は、サブセクションの要素 1 つごとに自分を呼ぶ (:428-433)。次のレコードの型は ruleFor (:351) が上位バイトで決めるだけで、親の型と照らさないので、subs を持つ型の中に subs を持つ型を何段でも入れられる。BLOCK=24 (:22) なので、深さは『ファイル長 / 24』まで。fixPooled (:451-458) も同じ深さを再帰する。EcadPreview.tsx:163-166 は全体を arrayBuffer で読み、大きさの上限は無い。ただし parseEagleBin と parseEagleTree の呼び出しは EcadPreview.tsx:158 の try の中にあり (catch は :260 の後)、スタックの RangeError はエラーの表示になる。タブは固まらない。数千段 (数百 KB) で起き得る。

元の候補: FRONTPARSE-2

### SD-85 VCD の $scope の入れ子に深さの上限が無く、一覧の行ごとに呼ぶ countVars が鎖の深さだけ再帰して、描画中の RangeError でビューアがエラーの表示になる

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/vcd/vcdParser.ts:222`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/vcd/vcdParser.ts:384`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/VcdPreview.tsx:377`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/VcdPreview.tsx:395`

$scope は this.stack に push するだけで深さ上限が無く (vcdParser.ts:222-234)、ネストした VcdScope 木ができる。countVars (vcdParser.ts:384-388) は木を丸ごと再帰し、renderScope (VcdPreview.tsx:377-410) も子スコープへ再帰する。どちらも木の深さだけ JS スタック/React を積む。MAX_CHANGES や MAX_BYTES はバイト数と変化数は切るが、スコープのネスト深さは切らない。

影響: 深い再帰で RangeError になるが、render 中の例外はビューアの ErrorBoundary が受けてエラー表示になるだけでタブは固まらない。freeze ではない。数千バイトでは深さが足りない。

検証 (候補との違いあり): vcdParser.ts:222-233 は $scope を stack に積むだけで、深さを判定しない。countVars (vcdParser.ts:384-388) は木全体を再帰する。VcdPreview.tsx:395 が、描いたスコープの行ごとに countVars(s) を呼ぶ。細部の違い: renderScope (VcdPreview.tsx:377-406) は開いたスコープだけを下る。初期に開くのは深さ 2 まで (defaultExpanded、VcdPreview.tsx:44-53) なので、renderScope 自体は 3 段しか再帰しない。落ちるのは、深さ 1 の行の countVars が鎖の全段を下るところ。止める処理を探した: MAX_BYTES 128MB (VcdPreview.tsx:29) と MAX_CHANGES は深さを見ない。1 段 18 バイトで、1 万段 (約 200KB) あればスタックが尽きる。render 中の例外は、ビューアの ErrorBoundary (FullPreviewOverlay.tsx:1843-1849) が受けてエラーの表示にする。path は `${parent.path}.${name}` (vcdParser.ts:228) の連結文字列 (cons string) で、描いた行の分しか平らにならないので、メモリは 2 乗にならない。

元の候補: FRONTPARSE-3

### SD-86 GenBank の location の join の要素を Math.min/Math.max に展開しており、要素が十数万を超えると RangeError で読み込み全体がエラーになる

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/sequence/location.ts:169`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/sequence/location.ts:170`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/sequence/parse.ts:481`
- 既知: PA-210

parseLocation は `join(1..2,3..4,...)` の各要素を spans に積み (location.ts:132-135 の while ループ、要素数はファイル依存)、その後 try/catch の外で `Math.min(...local.map(s=>s.start))` と `Math.max(...)` にスプレッドする。要素数が JS の引数上限 (~65535/~数十万) を超えると spread が RangeError を投げる。PA-210 で直したのは SequencePreview の品質配列で、この location の min/max は同じ型の別経路として残っている。

影響: スプレッドで RangeError になるが parse.ts:481 の parseLocation は上位の読み込み try/catch で握られる見込みで、freeze にはならずエラー表示に落ちる。PA-210 と同種のパターンの取りこぼし。

検証: location.ts:169-170 `Math.min(...local.map(...))` / `Math.max(...)` は、try (:160-165) の外にある。local の件数は、join の要素数そのまま。readExpr の `parts.push(...readExpr(...))` (:132-135) も入れ子の join で展開するが、こちらは try の中なので、その feature の error 文字列になるだけ。location の続きの行は、長さの上限なしに連結される (parse.ts:604 `feat.loc += body.trim()`)。読み込みの上限は MAX_SEQUENCE_BYTES 256MB の fetchHead (SequencePreview.tsx:82・886) で、約 0.7MB の 1 つの location (13 万要素ほど) より大きい。呼び出しは finishFeature (parse.ts:478-482) → parseSequenceFile → SequencePreview.tsx:892 で、例外は :894 の catch がエラーの表示にする。PA-210 で入れた arrayMin/arrayMax (utils/arrayExtent.ts) を、ここだけ使っていない。

元の候補: FRONTPARSE-4

### SD-87 GDS の drawingCells の draws は、MAX_FLAT_DEPTH より前に参照の鎖を再帰でたどり、深さの上限が無いので、長い鎖で RangeError になる (エラーの表示で止まる)

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/gdsParser.ts:154`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/gdsParser.ts:185`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/IcLayoutPreview.tsx:117`
- 既知: PA-225

visit() は budget.enter() (深さ 25 まで) より前に draws(name) を呼ぶ。draws はセルの参照の鎖を再帰でたどり、深さの上限を持たない。異なるセルが 1 本の鎖で参照し合うと、鎖の長さだけ再帰する。

影響: RangeError になるが IcLayoutPreview.tsx:108-117 の try/catch が受けて、エラー表示で止まる。タブは固まらない。

検証: visit (gdsParser.ts:184-187) は、budget.enter (深さ 25) より前に draws(name) を呼ぶ。draws (:154-172) は busy とメモで循環は止めるが、深さを数えない。異なるセルが 1 本の鎖で参照し合うと、鎖の長さだけ再帰する。1 セル 60〜70 バイトほどで、数千〜1 万段 (数百 KB) でスタックが尽きる。最初の flattenGDS は、IcLayoutPreview.tsx:108-117 の try の中の applyTop で走る。RangeError はエラーの表示になる。トップセルの切り替え (:539 の onClick) で起きた場合は、イベントハンドラの例外になり、console に出るだけ。drawingCells は PA-225 の修正 (2a388f10) で入ったコード。SD-32・7 とは根が別。

元の候補: FRONTPARSE-12

### SD-88 pcap の IP-in-IP (proto 4/41) の入れ子に深さの上限が無く、全長 0 のヘッダーを重ねた大きなパケットで、取り込んだ長さぶん再帰して RangeError になる

- 攻撃者: 細工したファイルを置く人
- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/pcap/dissect.ts:290`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/pcap/dissect.ts:345`、`apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/pcap/session.ts:106`

ipv4Layer は total < ihl のとき ipEnd を外側の end にする (IPv6 も plen=0 で同じ)。ipPayload はプロトコル 4/41 で ipv4Layer/ipv6Layer を呼び直し、深さの上限が無い。1 段 20 バイトなので、深さは 16 ビットの全長ではなく取り込んだ長さで決まる。

影響: 数百 KB のパケット 1 個で RangeError。一覧の行の描画中なら ErrorBoundary に、統計の走査中なら走査が黙って止まる。タブは固まらない。

検証: ipv4Layer は total < ihl のとき ipEnd を外側の end にする (dissect.ts:290)。ipPayload (:342-351) は、proto 4/41 で ipv4Layer/ipv6Layer を呼び直し、深さを数えない。1 段 20 バイト。パケットの取り込み長は max(snaplen, 262144) + 65536 まで通り (capture.ts:155)、snaplen はファイルのヘッダーの u32 なので、実際の上限は MAX_CAPTURE_BYTES 256MB (PcapPreview.tsx:35) だけ。1MB のパケットなら約 5 万段。例外の行き先: 一覧の行の描画 (PcapPreview.tsx:251 の session.summary) はビューアの ErrorBoundary に落ちる。統計とフィルタの走査 (PcapPreview.tsx:141・152 → session.ts:106-125 scanChunked) は setTimeout の中で受けられず、走査が黙って止まって onDone が呼ばれない。タブは固まらない。

元の候補: FRONTPARSE-13

### SD-89 Caddy は 127.0.0.1 からの接続の PROXY ヘッダを任意で採るので、コンテナ内のローカルのプロセスは Caddy の公開サイト (と Authentik のサイト) を通して送信元を毎回名乗り直せ、SC-31 の送信元ごとの予算を外せる

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `async-setup.sh:3999-4022`、`async-setup.sh:4100-4106`、`async-setup.sh:4158`、`apps/backend-rs/src/api/util.rs:572-625`、`apps/backend-rs/src/api/mod.rs:1456-1461`
- 既知: SC-31 (直しの横の経路)

caddy_global_options の listener_wrappers は proxy_protocol { allow 127.0.0.1/32 } で、許した送信元の PROXY ヘッダは任意 (Caddy の USE ポリシー。コメントも『local callers without it still work』と書く)。公開サイトは http://:${APP_SERVICE_PORT} で全アドレスに待つので、コンテナ内の 127.0.0.1 から Caddy につなぐプロセスは、接続の頭に自分で PROXY ヘッダを付ければ Caddy の remote_ip を好きな値にできる。Caddy はそれを X-Forwarded-For に書き、X-Rag-Proxy (FS_PROXY_SECRET) を付けて中継するので、SC-31 で入れた resolve_client_address は『Caddy から来た』と判断してその値を送信元として信じる。SC-31 が塞いだのはバックエンドの待ち受けへの直のつなぎだけで、同じ 127.0.0.1 にある Caddy の口が残った。

影響: コンテナ内の非 root のプロセス (乗っ取られた rag-ai / rag-index、MCP の stdio サーバー、ローカルのログイン) は、WebDAV と共有・公開ページのパスワードの送信元ごとの予算 (10 回/5 分) を毎回作り直せ、残るのは名前ごと・リンクごとの上限だけになる。他人の送信元を名乗ってその鍵を 429 にもできる。Authentik の記録も同じ値になる。

検証: async-setup.sh:4012-4017 の listener_wrappers は proxy_protocol { allow 127.0.0.1/32 } だけで fallback_policy も専用の口も無い。コメント 3999-4005 も『for them it is optional (Caddy's "use" policy)』と書き、allow に当たる送信元は USE (ヘッダがあれば採る) になる (Caddy の上流の listenerwrapper の知識と一致)。サイトは 4158・4195・3844 とも `http://:<port>` で bind 無し、グローバルに trusted_proxies も無いので、reverse_proxy は X-Forwarded-For を remote_ip (= PROXY ヘッダの値) で作り直し、4106 で X-Rag-Proxy を置き換えで付ける。util.rs:603-620 client_address_for は秘密が合えば X-Forwarded-For の最後の要素を採る。この値は mod.rs:1459-1468 webdav_client (WebDAV と smb.rs:224 の SMB 有効化のパスワード)・util.rs:800-812 password_attempt_keys (共有・公開ページ) の送信元の鍵に入る。止める処理は見つからない。残るのは名前ごと (mod.rs:1268 WEBDAV_MAX_FAILURES_PER_USER=30・1312) とリンクごと (util.rs:808-812) の上限。/api/setup の remote_ip の門 (3914-3915) は、127.0.0.1 しかヘッダを送れないので弱まらない。Docker のコンテナ (Collabora など) は host-gateway 経由で 127.0.0.1 ではないのでヘッダを送れない。補足: 同じ根で、LXD の proxy が proxy_protocol=false のまま Caddyfile が新しい状態 (main 5381→5386 の 2 回目の configure_lxd_proxies の前にセットアップが止まったとき、および prs 10-07:468 の dev) では、forkproxy が外の相手のバイトをそのまま 127.0.0.1 から渡すので、外の未認証の相手も先頭に PROXY ヘッダを置けば送信元を名乗れる (セットアップのトークンは残る)。

元の候補: DEPLOY-1

### SD-90 Authentik が X-Forwarded-For を信じるのは ragstack_identity のゲートウェイ/32 だが、コンテナ内のどのプロセスが 127.0.0.1:9000・9443 や authentik-server のアドレスに繋いでもその送信元になるので、ローカルのプロセスは Caddy を通らずに送信元を詐称できる

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `async-setup.sh:2366-2378`、`async-setup.sh:2472-2476`、`async-setup.sh:4195-4201`
- 既知: SC-80 (直しの残り)

SC-80 の直しで AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS を ragstack_identity のゲートウェイ/32 にした。Caddy は 127.0.0.1:9000 の docker-proxy を通るので、Authentik から見た送信元はこのゲートウェイになる。ところが同じことはコンテナの中のどのプロセスにも成り立つ: 127.0.0.1:9000・9443 (公開) につないでも、ブリッジ上の authentik-server のアドレスに直につないでも、送信元はホスト側のブリッジのアドレス = ゲートウェイになる。そこに uid などの絞りは無いので、ローカルのプロセスが送った X-Forwarded-For を Authentik はそのまま信じる。

影響: コンテナ内の非 root のプロセス (乗っ取られた rag-ai・rag-index、MCP サーバー、ローカルのログイン) は、Authentik のログインを試すたびに任意の送信元を名乗れ、送信元ごとの評判・記録 (reputation のポリシーを結んだ場合はその制限) を外せる。Authentik のイベントの送信元も信用できなくなる。

検証: async-setup.sh:2368-2378 でゲートウェイを取り、2474-2476 で 127.0.0.1:9000・9443 を公開し AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS をゲートウェイ/32 にする。LXD コンテナの netns から docker-proxy (127.0.0.1) 経由でもブリッジのアドレスへの直の接続でも、送信元はブリッジのゲートウェイになるので Caddy と区別が付かない。コンテナの nftables は rag_ollama_guard の 1 表 (4507-4514、dport は Ollama のポートだけ) で、9000・9443・ブリッジへの uid の絞りは無い。Caddy の Authentik のサイト (4195-4200) は Host・X-Forwarded-Proto・X-Forwarded-Host を付けるだけで、Caddy を通らない経路は何も見ない。SC-80 の確認 (prs 10-07:459) は同じネットワークの worker などコンテナ側の相手だけを見ていた。なお Caddy を通る経路でも SD-89 の PROXY ヘッダで同じことができる (根は別)。configure_authentik.py に reputation のポリシーやセッションの送信元への結び付けの設定は無い (grep で 0 件) ので、効くのは記録と reputation の点数まで。

元の候補: DEPLOY-2

### SD-91 rag-ollama-guard の nftables は Ollama の API のポートだけを見るので、モデルを読み込んだ runner の子が 127.0.0.1 の別のポートで認証なしに待つなら、どの uid からもそこへ推論を投げられる

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `async-setup.sh:4493-4529`、`async-setup.sh:4512`
- 既知: SC-24 (直しの範囲の外)

SC-24 の直しの規則は `tcp dport ${port} fib daddr type local meta skuid != {...} reject` で、port は OLLAMA_HOST のポート (11434) だけ。Ollama はモデルを読み込むたびに `ollama runner` の子を起動し、127.0.0.1 の空いたポートで HTTP を待たせて推論を中継する (Ollama の作りの知識)。この口は認証が無く、ポート番号は /proc/net/tcp から誰でも引ける。規則はこのポートを見ないので、root・rag-index・caddy・ollama 以外の uid も読み込まれたモデルの runner に直に推論・埋め込みを投げられる。

影響: SC-24 で uid を絞った相手 (乗っ取られた rag-ai・MCP サーバー・ローカルのログイン) が、チャットとキャプションが使っているモデルの runner を占有して応答を止めたり、GPU を使ったりできる。runner の口からモデルの差し替え・SYSTEM の書き換えはできない (API の口で塞いだ部分は守られる)。

検証: async-setup.sh:4500-4514: 規則は output のチェインに `tcp dport ${OLLAMA_HOST##*:} fib daddr type local meta skuid != {...} reject` の 1 行だけ。ollama.service (3405-3419)・override.conf (3428-3432)・sandbox.conf (3437-3439、中身は ai_unit_sandbox_lines 4452-4459 の NoNewPrivileges・PrivateTmp・ProtectSystem・ProtectProc・ReadWritePaths・TemporaryFileSystem・BindPaths) に IPAddressDeny・RestrictAddressFamilies・PrivateNetwork は無い。/proc/net/tcp は netns 単位で ProtectProc=invisible に隠されないので、待ち受けのポートは誰でも引ける。runner が 127.0.0.1 の TCP で認証なしに待つことは上流の作りの知識で、0.34.2 では確かめていない。ホストの Ollama 0.30.7 (/usr/local/bin/ollama、別の版) のバイナリには runner の『Port to listen on』の旗・`/load` の経路・`llama-server-cuda` の文字列があり、子のサーバーをポートで起こす作りと合う。runner の /load が読み込みの後も受けるか (LoraPath などで任意のファイルを読ませられるか) は未確認で、受けるなら影響は上がりうる。近い件: SD-47 (AI ノードのゲートウェイ経由の SC-24 の迂回) は根が別。

元の候補: DEPLOY-3

### SD-92 rag-ollama-guard の読み込みに失敗してもセットアップは『完了』と記録して進み、ollama.service はそれを要らないので、表が無いまま Ollama が全 uid に開く (先頭の destroy table は Linux 6.3 未満の核では通らない)

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `async-setup.sh:4507-4529`、`async-setup.sh:4851-4856`、`async-setup.sh:3405-3440`、`async-setup.sh:1730-1752`、`async-setup.sh:4918-4925`
- 既知: SC-24 (直しの効き方)

ollama-guard.nft は先頭が `destroy table inet rag_ollama_guard` で、nft -f は 1 つのトランザクションなので、この行が通らなければ表は 1 行も入らない。destroy は nftables 1.0.8 以上と Linux 6.3 以上の核が要り、LXD のコンテナはホストの核を使う。失敗しても (1) write_systemd_services は run_timed_step の `if "$@"` の中で動くので errexit が効かず、`systemctl restart rag-ollama-guard` の失敗はログの 1 行で終わる。(2) ollama.service は rag-ollama-guard を Requires/BindsTo せず、guard の側の Before= だけなので、再起動の後に guard が落ちても Ollama は起動する。(3) 読み込めたかの確認 (nft list table) も無い。

影響: 核の古いホスト (Ubuntu 22.04 の GA の 5.15、Debian 12 の 6.1 など) や nft の失敗では、SC-24 の uid の絞りが黙って効かず、乗っ取られた変換器以外のローカルのプロセス (rag-ai など) が Ollama のモデルの作成・削除・コピーに届いたままになる。運用者は効いていないことに気づけない。

検証: async-setup.sh:4508 の先頭が `destroy table inet rag_ollama_guard` で、nft -f は 1 つのトランザクションなので 1 行が断られれば表は入らない (destroy は nftables 1.0.8 と核 6.3 以上が要る、上流の知識)。4851-4856 は enable と restart だけで、`nft list table` などの確認は無い。write_systemd_services は workers_container (4925) から run_timed_step の `if "$@"` (1735-1739) の中で呼ばれるので関数の中で errexit が効かず、restart の失敗の後も続き、関数の最後の文 (frontend-dev の if、DEV_MODE でなければ偽で 0) で 0 を返すので、段は『completed』と記録される。ユニット (4516-4529) は Before= だけ、ollama.service (3405-3419) と drop-in に Requires=/BindsTo= は無い (async-setup.sh 全体で Requires=・BindsTo= は 0 件) ので、起動のたびに guard が落ちても Ollama は上がる。加えて初回は install_ollama (3445 で ollama を再起動。run_parallel_setup_phase 3771 から) が write_systemd_services (workers_container 4925) より前に走るので、その間は表が無い (一時的)。dev の核は 6.8 で通る。本番のホストの核は分からない。

元の候補: DEPLOY-4

### SD-93 dev では SC-79 の後も root が uid 1000 の木を扱い、rag-frontend-dev の root の ExecStartPre の install -d は木の中の symlink をたどって任意のディレクトリを rag-frontend-dev の物にし、セットアップは木の Python と cargo build を root で動かす

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `async-setup.sh:4833-4842`、`async-setup.sh:5045-5086`、`async-setup.sh:5101-5108`、`async-setup.sh:5023-5036`
- 既知: SC-79 (直しの範囲の外に残った経路)

SC-79 の直しは Vite を rag-frontend-dev で動かし、root の pnpm install から scripts と pnpmfile を外しただけで、/opt/rag-system (ホストのリポジトリ、コンテナの uid 1000 の物) を root が扱う所は残る。(1) 2 つ目の ExecStartPre=+ (root、名前空間なし) は木の中で `install -d -o rag-frontend-dev node_modules/.vite-temp node_modules/.cache/tsx-preview-runtime` を走らせる。node_modules は uid 1000 の apps/frontend-web の下にあり、uid 1000 は名前の変更で自分のディレクトリに差し替えられる (最初の ExecStartPre が消すのは node_modules そのものが symlink かファイルのときだけ)。GNU install -d は既にあるディレクトリにも symlink をたどって chown するので、.vite-temp を任意のディレクトリへの symlink にすると、それが rag-frontend-dev の物になる。ユニットの ReadWritePaths= も symlink を解決して同じ先を書けるようにするので、uid 1000 が書ける vite.config.ts は rag-frontend-dev としてそこへ書ける。(2) 同じ ExecStartPre の root の pnpm install は木の .npmrc・package.json (packageManager)・pnpm-workspace.yaml を読み、uid 1000 が差し替えた node_modules に書く。(3) configure_dev_runtime は木の install_worker_requirements.py と frontend_pnpm_version.py を root で動かし、build_dev_backend は木で root の cargo build (build.rs と .cargo/config.toml) を流す。

影響: コンテナの中に uid 1000 で動ける主体が現れれば、次の rag-frontend-dev の起動で /etc/systemd/system などを rag-frontend-dev の物にして書き、root で動くユニットを置ける。dev の次のセットアップでは cargo の build.rs や木の Python でも root になる。本番 (SR-82 で木は root の物) には無い。

検証: async-setup.sh:4833 の 1 つ目の ExecStartPre=+ は node_modules が -L/-f のときだけ消す。4834 の 2 つ目 (root、`+`) は木の中で pnpm install と `install -d -o rag-frontend-dev ... node_modules/.vite-temp node_modules/.cache/tsx-preview-runtime` を走らせる。ホストでは apps/frontend-web が riichi (uid 1000) の 0755、node_modules が root:root なので、uid 1000 は node_modules を改名して自分のディレクトリに差し替えられる。scratchpad で GNU coreutils 9.4 の `install -d -m 0700` を試し、既にある symlink は先のディレクトリのモードが変わり、途中の名前が symlink なら先の中に新しいディレクトリができた (-o でも同じ経路で持ち主が変わる)。ubuntu:26.04 のコンテナの install が uutils 版なら挙動は未確認。configure_dev_runtime (5049-5066) は木の install_worker_requirements.py と frontend_pnpm_version.py を root で、build_dev_backend (5104-5108) は木で root の cargo build を流すので、木を書ける主体は次の dev のセットアップで root になる。主体の現実性: コンテナの uid 1000 (ubuntu) で動くものは無く、ホストの uid 1000 (riichi) は lxd・docker・sudo の群にいて既に root と同等なので、今の dev で越えられる境界は無い。本番 (SR-82 で木は root の物) には無い。

元の候補: DEPLOY-5

### SD-94 LDAP のアウトポストの像は Authentik の worker が docker.sock 越しにタグだけで pull し、セットアップは動いた像のダイジェストを確かめない (SR-80 でタグのままにすると決めた範囲の残り)

- 攻撃者: 配布元か取得経路の侵害
- 場所: `async-setup.sh:201`、`scripts/setup/configure_authentik.py:337-347`、`async-setup.sh:2546-2556`
- 既知: SR-80 で「タグのまま」と決めた (prs/security-review-fixes-2026-10-06.md、docs/setup.md)

compose の像 (Qdrant・SearXNG・Valkey・Collabora・Authentik・PostgreSQL) は SR-80 で image@sha256 に固定し、無ければ警告する。一方 AUTHENTIK_OUTPOST_IMAGE は ghcr.io/goauthentik/ldap:2026.5.2 とタグだけで、configure_authentik.py が container_image に渡し、Authentik の docker のコントローラが docker.sock で pull して動かす。セットアップは動いたアウトポストの像のダイジェストを確かめない。説明の行は、ダイジェスト付きだと Authentik が作り直し続けるおそれがあるので付けない、と書く。

影響: ghcr のタグか取得の経路が侵害されると、差し替えた像が LDAP として動き、任意のパスワードで bind を通して WebDAV のログイン (管理者を含む) を通したり、SSSD に任意の uid/gid を返したりできる。アウトポストの API トークンも持つ。

検証 (候補との違いあり): async-setup.sh:201 の既定は ghcr.io/goauthentik/ldap:2026.5.2 でダイジェスト無し、configure_authentik.py:346 がそのまま container_image に渡す。warn_unpinned_images (2547-2553) の対象に AUTHENTIK_OUTPOST_IMAGE は無く、async-setup.sh・scripts/setup に RepoDigests などの照合は無い (grep で 0 件)。違い: (1) known が空だが、SR-80 の記録 (prs 10-06『方針の表と違うところ』の SR-80 の項、docs/setup.md:297) が、Authentik がタグの一致で作り直すことと pull の失敗で自分の版のタグに落ちることを理由に、値をタグのままにすると決めている。finder の直し方 (作られた後に RepoDigests を固定の値と照合) はその判断と衝突しない新しい案。(2) 攻撃者は『未認証のインターネット利用者』でなく配布元か取得の経路の侵害 (SC-72・SR-80 と同じ型)。アウトポストは 127.0.0.1:389/636 で SSSD とバックエンドの WebDAV/SMB の bind を受けるので、差し替えられれば影響は大きいが、前提が供給網なので low のまま。

元の候補: DEPLOY-7

### SD-95 ペイロードの tar は追跡されないローカルの物を名前の表で除くだけで、.claude/worktrees/ (今 106 MB の古い版の木) と .claude/settings.local.json がコンテナの /opt/rag-system に 0644 で入る

- 攻撃者: サーバー上のローカルの非特権ユーザー
- 場所: `async-setup.sh:1346-1394`
- 既知: security-review-fixes-2026-10-07.md 段 10 の「気づいた別の問題」(.claude/worktrees/ がペイロードに入る)

build_and_push_payload_archive は `tar -C $SCRIPT_DIR ... .` でリポジトリのディレクトリを丸ごと詰め、除外は名前の表 (rag-*.toml・*.secrets.env・node_modules・target など) と直下の *.toml・*.env だけ。.gitignore が無視する .claude/worktrees/・.claude/settings.local.json・.pytest_cache などは除外に無いので入る。直下の設定の除外 (SC-78) は --anchored なので、作業木の中にある rag- で始まらない名前の設定 (./.claude/worktrees/<名前>/my-config.toml など) は除かれない。

影響: 古い版の木とローカルの設定の写しが、コンテナのローカルの利用者と rag-ai などから読める場所に置かれる。今の作業木に秘密は無いが、エージェントが作業木で dev の設定を作れば、その鍵がコンテナに 0644 で入る。

検証: async-setup.sh:1365-1394 の除外に .claude は無い。--anchored の前の除外 (rag-*.toml・rag-*.env*・*.secrets.env・$config_name) は GNU tar の既定 (非固定) なのでどの深さでも効き、作業木の中の rag-*.toml なども除かれる。抜けるのはそれ以外の名前 (rag- で始まらない設定など) と --anchored の後の直下だけの *.toml・*.env。2026-10-10 の作業ツリー: .claude/worktrees/agent-aa51d3f19ffef4b31 (106M、直下は apps・async-setup.sh・docs・rag-deploy.toml.example など、直下に *.toml・*.env は無い) と .claude/settings.local.json (274 B) がある。.gitignore:51 が .claude/worktrees/ を無視するが tar は .gitignore を見ない。unpack_repo (2235-2238) は --no-same-owner --no-same-permissions と umask 022 で展開するので 0644/0755 になる。known は prs 10-07:469 (気づいた別の問題、未対応)。

元の候補: DEPLOY-8


## 反証したもの

| 候補 | 主張 | 判定と理由 |
| --- | --- | --- |
| FRONT-7 | 3D のプレビューの VRML (.wrl) だけ参照の書き換え (createAssetResolver) を通らず、ImageTexture の URL をそのまま読み込む | 反証: VRMLLoader に manager が無いこと (ThreeDPreview.tsx:640-644 new VRMLLoader()、他は assetManager()) と、ImageTexture の url を textureLoader.load(url) に渡すこと (three@0.183.2 VRMLLoader.js:1480-1482) は事実。ただし VRMLLoader.js:3340-3341 は textureLoader.setPath(this.resourcePath \|\| path) で、path は load の :80 LoaderUtils.extractUrlBase(url) (LoaderUtils.js:12-20、最後の / まで)。url は ThreeDPreview.tsx:81・:167 の buildContentUrl (fileUrls.ts:20-23) で、'/api/fs/files/<uuid>' か '/api/v1/public/shares/<token>/content?uuid=..' (fileUrls.ts:10-18) の path-absolute な同一オリジンの URL なので、path は '/api/fs/files/' か '/api/v1/public/shares/<token>/'。ImageLoader.js:47 は url = this.path + url と文字列でつなぐので、'https://外部/x.png' も '//外部/x' も '/api/fs/files/https://外部/x.png' のような同一オリジンのパスになり、外部へは出ない。MMDPreview が DefaultLoadingManager に掛けた URL の書き換えが残っていても、その結果は isResolvedAssetUrl に当たってそのまま返る (siblings.ts:112・:167-170・:190-193)。残るのは (1) 相対のテクスチャが兄弟のファイルに解決されず壊れる正しさの問題と、(2) '..' で同じオリジンの任意のパスへ閲覧者の Cookie 付きの GET を出せること。(2) は finder の『候補にしなかった気づき』の isResolvedAssetUrl の '..' と同じ型で、副作用のある GET は api/mod.rs のルートに見つからなかった (FRONT-V を書かなかった理由に記す)。VRML の他の url (Inline・Anchor・AudioClip・MovieTexture) は VRMLLoader.js:747-770・:866-868 で読まない。 |

## 問題なしと確かめた主な点

finder と検証役が「止める処理がある」と確かめたもの。前回の同じ節 ([security-review-2026-10-07.md](../done/security-review-2026-10-07.md)) に足す形で、前回の修正で入った部品を中心に残す。

- **認証**: auth_middleware の分岐の順 (内部トークン → AI トークン → 無認証 → /dav → /api/auth/・/api/wopi/ の素通し → セッション) は前回と同じで、X-User-ID は素通し以外の全分岐で置き換えるか消す。ルーターの `.route(` 173 本と merge される公開のルーターを全部列挙し、各ハンドラが認可の部品に届くことを確かめた。届かないものは、uid で絞るストアの問い合わせか、全員に同じ物を返すものだけだった。SC-26 (SSE は axum の Sse で、ミドルウェアがまとめて包む。WebSocket は共同編集の 1 本だけ)・SC-27 (WOPI の sid)・SC-29・SC-30・SC-31・SC-32・SC-33 は、それぞれの入口に掛かっていた。AI ノードの backend.env には AI トークン以外の秘密が入らない。
- **ファイル API**: 取り出し・SQLite のプレビュー・共有の人物の集計は、門の札を spawn_blocking の閉包に移しており、返し忘れは無い。SQLite のプレビューは読み取り専用・immutable・DEFENSIVE・trusted_schema=OFF で、同梱の SQLite に csv・fileio の仮想表は無い。共同編集は SC-35・SC-36・SR-89 と 60 秒ごとの見直しが効いていた。アップロードの名前は各段で validate_component_name を通る。HEAD と Range で門を抜ける経路は無い。
- **共有・公開ページ・WOPI**: SC-3 (再利用は作成者が同じもの)・SC-4 (パスワード画面に要求の値を入れない、`script-src 'self'`)・SC-5 (Range 付きで流す) は成り立っていた。公開ルートは要求ごとに共有の有効性・期限・Cookie・作成者の可視性を引き直す。SC-40 の予約は条件付き UPDATE 1 文で、並列でも上限を越えない。
- **ストレージ・FUSE・WebDAV**: WebDAV は Basic だけで、どのメソッドもパスの各段で check_visible を通る。PROPFIND の Depth infinity は 403。fs バックエンドの open_beneath と、親の記述子の下での作成・改名・削除・置き換えに抜けは無い。SC-45 は直っている (TTL は FS_ATTR_CACHE_PRIVATE のときだけ)。Google Drive の書き込みは、登録済みの id にしか届かない (例外は SD-58)。可視性の索引は、作成・削除・移動・ACL・所有者の変更のどれでも計算し直す (例外は SD-55)。
- **変換器と run_code**: 仲介は記述子を 23 本まで・program を 5 つの表・環境の名前を絞り、終わりを waitid(WNOWAIT) で見てから刈り取る。rag-convert@ は DynamicUser・PrivateNetwork・ProtectSystem=strict・データディレクトリと FUSE の親を TemporaryFileSystem で隠す。バックエンドの変換器の降格の順と、作業場所の読み戻し (O_NOFOLLOW・持ち主の uid・大きさ) は前回のまま。Command::new の表の外は `#[cfg(test)]` の中だけ。run_code は SC-49 の掃除と、像のハッシュ付きの pip が入っていた。
- **AI チャット**: 確認待ちの実行・却下は (operation_id, owner_uid) で取り出す。続きのターンの記録は (uid, operation_id) の鍵。MCP の requireApproval の既定は true で、MCP サーバーは変えられない。web_search の確認待ちは親・子・承認後の task の子で同じ関数を通る。SC-25 の画像のコピーは、ファイル・composer・添付の画像に掛かっている (例外は SD-22)。
- **写真と運用の API**: SC-9・SC-22・SC-61・SC-63・SC-65・SC-21 は、見つけたすべての入口に掛かっていた。派生画像のキャッシュのキーは blob の uuid と AUTOINCREMENT の顔 id で、他人の派生画像が同じキーで返る経路は無い。RAG の要約・字幕・検索はヒットごとに check_visible を通る。逆ジオコーディングは、呼び手に見える写真の座標の分だけを返す。
- **フロント**: swf-frame・preview-frame・x3d-frame・EPUB の章は opaque origin の枠で、メッセージの受け手は source と origin を確かめる。マークダウンの class は表だけ、Mermaid は strict、KaTeX は trust:false。isChatImageSrc は new URL で正規化してから判定する。isResolvedAssetUrl は `..` を解決しないが、副作用のある GET は見つからなかった (logout は POST だけ)。アプリの CSP には img-src・connect-src・frame-src が無いので、外部への取得は CSP では止まらない (SD-5・SD-79〜SD-83 の前提)。
- **構築と配置**: AI ワーカーと run_code の像の pip は `--require-hashes --only-binary :all: --no-deps`。pnpm の照合値はリポジトリの package.json から取る。秘密は 0600 で作ってから書き、Authentik のセットアップのトークンは 30 分で消える。compose の公開は全部 127.0.0.1。rag-ollama-guard は inet の表で IPv6 も掛かる。CI は contents: read で秘密を使わない。

## セキュリティではない気づき

読む途中で見つけた、機能の不具合の見込み。どれも動かしては確かめていない。

- アーカイブの取り出し (files.rs:4215) と ZIP の流し出し (files.rs:2934) は `local_read` でなく `get_read_path` (プールの中だけ) を使う。fs バックエンドのファイルは取り出せずに 404 になり、ZIP からは黙って抜ける。
- solid の 7z は 2 つ目以降の項目を取り出せない。sevenz-rust2 の for_each_entries は読まなかった項目を読み捨てないので、後ろの項目が前の項目のバイト列から読まれて CRC で失敗する。
- 共有の行と別の DB のバックエンドに置いた書き込みの共有では、share_upload_usage の外部キーで予約が失敗し、アップロードが 500 になる。
- 複数バックエンドの構成では photo_asset_view の virtual_path が空になり、フォルダの写真の共有が 1 枚も出さない。MediaMetadataStore::search の可視性の述語も全行を落とす。
- Drawio のプレビューが同時に 2 つあると、片方の保存を両方が受ける (受け手が source を見ない)。
- MMD のプレビューは three の DefaultLoadingManager に setURLModifier を残すので、一度開いた後はその解決器がほかの 3D の読み込みにも掛かる。
- VRML の相対のテクスチャは、モデルの URL のフォルダを文字列でつなぐので壊れる (反証した FRONT-7 の中で見つけた)。

## 見ていない範囲

- **実機**: すべて静的に読んだだけ。上流の挙動に頼った点がある: Caddy が不要な百分率符号を上流へそのまま渡すか・Chromium が送る前に復号するか (SD-53)、Ollama 0.34.2 の runner の待ち受けと /load (SD-91)、nftables の `destroy table` に要る核の版 (SD-92)、Linux の FUSE の readdir が `/` の名前で EIO を返すか (SD-59)、coolwsd が編集中に CheckFileInfo を呼び直すか (SD-46)、Authentik で無効にした利用者が LDAP の search から消えるか (SD-41・SD-48)、Drive の 1 項目 1 親への移行が古い項目で済んでいるか (SD-58)。whisper-server の `/load` は上流のソース (1.9.1) と配布物のバイナリの文字列で確かめた (SD-17)。ループの回数と時間は、検証役がループの形を写したスクリプトで測った (SD-31〜SD-39)。
- **ベンダーのライブラリの中身**: EmulatorJS・scratch-gui・Netron・dwv・djvu.js・x3dom・foliate-js・Excalidraw は、アプリとの境目と外部への取得だけを見た。unrar (C++) の中身と、同梱の SQLite 3.45.0 の既知の脆弱性は照合していない。rust-mcp-transport の子の止め方は読んでいない。
- **深く読んでいないもの**: ai_chat の searxng.rs・rag_search.rs・media.rs の大半・grep_tool.rs・uploads.rs、photo_preview_worker.rs と photo_similarity_worker.rs の upkeep、object_storage_backend.rs のプールの複製と rebuild_worker、startup_benchmarks.rs が root で起動する native-stack の実行ファイルとモデルの出どころ。Docker の既定の seccomp と AppArmor が LXD の入れ子で効くかは確かめていない。
- **AI ワーカーが実行時に取るモデル**: Hugging Face の revision を固定していないこと、insightface の buffalo_l の取得は、rag-ai が取るもので root の取得ではないので深く見ていない。
- **依存の既知の脆弱性**: `cargo audit` と `pnpm audit` は CI で回っているので、今回は版を確かめていない。
