# セキュリティの精査で残ったもの (38〜47) の残り (2026-10-19)

[security-leftovers-2026-10-13.md](../done/security-leftovers-2026-10-13.md) の残り。2026-10-19 に、済んだ部分を元の名前の文書に残して `done/` に移し、残りをこの文書に分けた。

**2026-10-26 に、この文書のうち方針 [open-research-priority-fixes-2026-10-26.md](../../plan/done/open-research-priority-fixes-2026-10-26.md) の段 2・5・7・8・9・11 で直したものを、元の名前のまま `done/` に残し、残り (38・42・47 と、39・45・46 の直していない分) を [security-leftovers-remaining-2026-10-26.md](../open/security-leftovers-remaining-2026-10-26.md) に分けた。**
直した内容は [prs/open-research-priority-fixes-2026-10-26.md](../../prs/open-research-priority-fixes-2026-10-26.md)。番号 (38〜47) は元のまま。

| 項目 | 直したこと |
| --- | --- |
| 39 | RAR の一覧と展開・SQLite のプレビュー・zip の zstd など Rust でない圧縮の項目・7z の一覧を、変換用の利用者の子 `rag_parse` に出した (段 9) |
| 41 | AI サービスと埋め込みサーバーのポートを、持ち主のユニットの待ち受けだけが受けるようにした (段 2) |
| 43 | 公開共有の名前・パス・uuid の要求を、共有の根の下の名前から取るようにした (段 7) |
| 44 | 外のサービスの応答の読みを `read_capped` に揃えた。pull とモデルの事実集めを、チャットの停止の下に置いた (段 5) |
| 45 | `rag_office_guard` の古い表を消す。coolwsd の `net.post_allow` の件数の検査 (段 2)。7z の一覧と zip の C の圧縮を子に出した (段 9) |
| 46 | キャッシュ指示・容量の下限の抜け道・本文の受信の時間・`q` の長さ・`edit_file_replace` の上限・frame-captions の検証・Qdrant の古い点・試験の揺れ (段 8・11) |

下の本文は、直す前に書いた事実と根拠である (直し方は書かない)。各項目の最後の「2026-10-26 に確かめたこと」は、直す前に調べ直して分かった事実を足したもの。

---

## 39. バックエンド (root) のプロセスの中で、アップロードされたファイルを解析するライブラリ

2026-10-07 に、バックエンドが起動する外部の変換器 (ffmpeg・ffprobe・ImageMagick・exiftool・heif-thumbnailer・JxrDecApp・rsvg-convert・realesrgan・yt-dlp) を、利用者 rag-convert・空の環境・記述子で渡す入力で動かすようにした (SR-44、[security-review-fixes-2026-10-06.md](../../prs/security-review-fixes-2026-10-06.md) の段 11)。
方針の「着手前に決めたこと」7 の範囲は外部のプログラムで、バックエンドのプロセスの中で動くライブラリは、今も root のまま、アップロードされた中身を解析する。
中でも C / C++ で書かれたものは、メモリの安全を言語が持たない。

- RAR の中身の一覧: `unrar` クレート (C++ の libunrar、`unrar_sys`)。`api/files.rs`
- SQLite のプレビュー: `rusqlite` (同梱の SQLite、C)。利用者の `.db` を読み取り専用・`immutable` で開く。`api/db.rs`
- zip の zstd 圧縮の項目: `zstd-sys` (C)。アーカイブの一覧と、OOXML・ODF の抽出

Rust で書かれたもの (7z の `sevenz-rust2`、`image` の各形式、`zip` のほかの圧縮、`delharc`・`cab`・`icns`、PE のアイコン) も同じプロセスで読む。メモリの安全は言語が持つが、論理の欠陥と資源の食い潰しは残る (量の上限は SR-28・SR-30・SR-31・SR-33 で付けた)。

**残り**: これらの解析を、変換器と同じく別の利用者の子プロセスに出す。一覧やプレビューの結果だけを返す小さな bin を同じ crate に作り、`common::converter` で起動する形が、今の部品で組める。

**2026-10-26 に確かめたこと**: `documents.rs` の zip の読みは索引ワーカー (利用者 rag-index) のプロセスで、root のバックエンドではない。root のバックエンドが zip の項目を展開するのは `common/archive.rs` の 1 か所 (`extract_archive_entry`) だけだった。7z の項目の展開 (`extract_sevenz_entry`) と yrs の復号は、Rust で書かれ作業量の予算があるので、子に出さず root のプロセスに残した。

## 41. 埋め込みサーバーの 127.0.0.1:6900 は、ユニットが止まっている間に取れる (SE-38 の残り)

SE-38 (rag-ai の別のユニットが、同じ uid のまま `llama-server` に SIGTERM を送って止める) は、2026-10-13 に `ai_unit_sandbox_lines` へ `PrivatePIDs=yes` を足して塞いだ (2573a293)。
rag-ai の 5 つのユニットは、互いを `/proc` で見られず、シグナルも届かない。

ただし、**待ち受けのポートそのものは塞がっていない**。`llama-server` が止まっている間 (起動の前・OOM の後・`RestartSec=5` の間) に、rag-ai の別のユニットが `127.0.0.1:6900` を bind でき、全利用者の文書のチャンクとチャットの検索語を受け取り、返すベクトルで索引を汚せる。
索引ワーカーの `BackendClient` には `loopback_owner` の確認があるが、埋め込みのポートには、それも whisper の `whisper.nft` のような保護も無い。

**残り**: 次のどれか。
- 埋め込みサーバーを Unix ソケット (ユニット専用のディレクトリ) で待ち受けさせる。
- 専用の利用者で動かす (`rag-ai` から切り離す)。
- `whisper.nft` と同じ cgroup 限定の nft の規則で、6900 へ繋げる利用者を絞る。

コードのコメントが指す SR-74 は、API キーの件の番号で、この残りの記録先ではない。この節を指す。

**2026-10-26 に確かめたこと**: rag-ai の利用者を共有するユニットは、埋め込みサーバー (6900) のほかに、whisper (8604)・yomitoku (8601)・face (8602)・clip (8603)・kokoro (8605)・separator (8606) で、どれも同じ穴を持っていた。待ち受けの持ち主を調べる規則は、どのポートにも無かった (whisper の `whisper.nft` は「誰が繋げるか」だけを縛る)。

## 43. 公開共有のハードリンクの名前が、共有の外の名前を出しうる (SE-2 の残り)

SE-2・SE-6・SE-5・SE-24 は、共有の外にもう 1 本の名前を持つファイルを、共有の中の名前で扱うように直した。`get_path_below` と (親, 名前) の束縛 (共有の根を下限にした歩き) である。同じ型で、次の出力が残っている。どれも [security-review-fixes-2026-10-12.md](../../prs/security-review-fixes-2026-10-12.md) の段 3・段 4 の「気づいた別の問題」に書いた。

- 公開共有のダウンロード名・選択 ZIP の項目名・`/metadata` の `name` は、path の枝でも `inode.name` (ハードリンクでは最初の名前) を使う。最初の名前が共有の外にあると、その名前が訪問者に見える。
- `share_relative_photo_path` は、資産のパスが共有の根の下に無いとき、絶対パスをそのまま応答の `virtual_path` と `share_path` に出す。
- uuid の要求は、最初の名前が共有の中にあるときしか通らない。外の名前が先のハードリンクは、uuid では削除も改名も解決もできない (404)。誤って断るだけで、漏れは無い。直すなら `get_path_below` で根の下の名前を選ぶ。
- `util::get_full_path` は「リンクの無い inode」を `/` で返す設計で、`ai_chat/grep_tool.rs` の `root_path`・`fs_helpers.rs` の `dir_path` など範囲の絞り込みに使う呼び手が、SE-24 と同じ型の欠陥でないかは点検していない。
- GoogleDrive・LocalFS のバックエンドは `get_path_below` の既定 (1 名) を使う。複数の名前を持たない構造なので問題は無いが、ハードリンクを持たせるなら override が要る。

**2026-10-26 に確かめたこと**: `util::get_full_path` は今は無い (名前だけが `shares.rs` のコメントに残る)。範囲の絞り込みに使う `grep_tool.rs` の `root_path` と `fs_helpers.rs` の `dir_path` は、`metadata.full_path(<フォルダの inode>)` で、フォルダはハードリンクを持てないので、名前は 1 つに決まる。呼び手は利用者本人のチャットのツールだけで、共有の訪問者は届かない。SE-24 と同じ型の欠陥は見つからなかった。ハードリンクの名前を出す所は、公開共有のダウンロード名・選択 ZIP・uuid の解決・写真の `virtual_path` の 4 つで、4 つとも直した。

## 44. 上限なしの応答の読みが、AI サービス以外に残る (SE-60 の残り)

redirect の方針と、自前の reqwest で AI サービスを呼ぶファイル、同じモデルの pull の重なりは済んだ (元の文書 [security-leftovers-2026-10-13.md](../done/security-leftovers-2026-10-13.md) の 44)。

SE-60〜62 で、AI サービス・Ollama・Whisper・埋め込みサーバーの応答の読みは `common/http.rs` の `read_capped` と ByteLineBuffer に揃え、直読みの禁止はテストで見張るようにした。AI サービスでない所は対象外にしたので、上限なしの読みが残る。

- SearXNG (`ai_chat/searxng.rs`)・Collabora の HTML の中継 (`api/collabora.rs`)・Nominatim (`api/photos/places.rs`)・Google の OAuth (`api/google_oauth.rs`)。2026-10-19 に数え直した。元の一覧の `api/pages.rs` には上限なしの読みが無く、`workers/media_jobs.rs` の `LeaseGrant` は `common::arbiter` に移った (その読みは確かめていない)。
- `BackendClient::download_to_temp` は、`Content-Length` の無い (chunked の) 応答では空き容量の事前検査が効かず、idle タイムアウトの間は書き続けられる。
- Ollama の pull はチャットの停止 (`until_turn_stopped`) を見ない。`LlmClient::chat` は、モデルの事実を集める段 (無いモデルの pull を含む) と、消えたモデルの取り直しを、停止を見る前に待つ。

**2026-10-26 に確かめたこと**: 上の一覧のほかに、`core/src/arbiter/media.rs` の `LeaseGrant` の読み (バックエンド自身の門の応答) も上限なしの `.json()` だった。`api/pages.rs` に上限なしの読みは無い。全部の reqwest の応答の直読みを禁じる番人を、AI サービスだけでなく全部のファイルに広げた (`core/src/http.rs`)。

## 45. root を通す所と、同じ uid で同居するサービスの残り (SE-29 の残り)

- FUSE は uid 0 を、持ち主・ACL の判定なしで通す (`attr.rs`・`def.rs`・`inode.rs`)。SE-29 は smb.conf で smbd が root で時刻と DOS 属性を書き直す経路を止めただけなので、将来 smbd に別の root の再試行が増えると同じ穴が戻る。代案は、uid 0 を通す範囲をバックエンド自身の要求だけに絞ること。
- 同じ uid のサービスが互いの `/proc` を見られない状態 (SE-38 の `PrivatePIDs=yes`) は、rag-ai の 5 つのユニットに限る。ほかに同じ uid を共有する組があるかは調べていない。
- coolwsd は WOPI ホスト (アプリ自身、`host.docker.internal:28080`) を外部データの取得先に暗黙に加える (SE-53)。アプリが認証なしで返す GET があれば、文書の中身から読みうる。
- `COLLABORA_IMAGE` を上げて coolwsd の既定の `net.post_allow` の件数が 8 を超えると、9 件目以降は開く (SE-52・SE-53)。`async-setup.sh` のコメントと architecture.md に「版を上げたら件数を確かめる」と書いただけで、機械の検査は無い。
- `write_loopback_guard` の `static.nft` の組み立ては、古い版が置いた `rag_office_guard` 表を消さない。office のネットワークが無くなった配備では表が残りうる。
- 7z・zip の解析と yrs の復号は root のバックエンドの中のままで、上限と作業量の予算で抑えた (SE-63〜66)。別の uid の子プロセスへ出す案は 39 に合流する。

## 46. 精査の修正で残った、サーバー側の小さな欠陥

どれも [security-review-fixes-2026-10-12.md](../../prs/security-review-fixes-2026-10-12.md) の該当する段の「気づいた別の問題」に詳細がある。

- **キャッシュ指示** (段 5): 期限 (`expires_at`) だけがある共有は `private, no-cache` のままで、期限後に前段へ残った写しが返りうる。`verify_public_page` の `Set-Cookie` 付きの応答は `no-store` を明示していない。
- **強制ログアウトと SMB** (段 1): IdP でパスワードを変えただけで強制ログアウトをしないとき、WebDAV のキャッシュと SMB の有効化は最長 60 秒、古いパスワードで通る。`pdbedit -x -u` の終了コードは本番の Samba 4.19.5 で未確認。強制ログアウトの `forget_user` は非同期で、完了を確かめる手段が無い。
- **容量** (段 3・10): 本文の受信に時間の上限が無い (SE-35 の後も、持っている塊の中の本文は書き続けられる)。空き容量の下限は「最後の余白」を守るだけで、チャットの送信と変換・高解像度化の出力に、利用者ごとの件数・総量・同時数の上限が無い。yt-dlp の `Workspace` と Google Drive の `import_file` には下限が無い。`file_staged_upload` の `move_file` の copy への落ち先は `DiskFloor` を通らない。
- **共同編集** (段 10): `work_limit` は走査の歩数だけを数え、`conflicting_items.clear()` の時間とブロックの分割の作業量は数えていない。歩数を使い切ると、その文書は閉じたセッションとして残り、書き込み権のある 1 人が、自分が開けるファイルの共同編集を落とせる。yrs の `read_string` は `from_utf8_unchecked`、`Range<u32>::decode` は `clock + len` を検査なしで足す (上流への報告は所有者が行う)。`vendor/yrs` は registry の写しなので、`cargo audit` は yrs を path 依存として見る。
- **7z** (段 10): 前検査と crate の読みの間にファイルを差し替えられると前検査をすり抜ける (SD-2 から続く作りの限界)。`Any::decode` の入れ子の深さにも上限が無い (確認役の指摘で見つかり、調査・方針に項目が無い)。
- **AI チャット** (段 8): 承認した操作の実行の束縛 (SE-31) は `task_delegate` の子のループにだけ効き、yt-dlp・ファイル編集・MCP 呼び出しなどは実行の途中でセッションが終わっても最後まで走る。`WEB_SEARCH_KIND` や `mcp_call` など行を名指ししないカードの結果は、続きのターンの行へ渡る (SE-33)。変換の停止スイッチの見直し (SE-78) は呼び手ごとに持つ形のまま。`edit_file_replace` のブロック数・完全一致の走査・置換後の全体の大きさには上限が無い (SE-67)。`POST /files/<uuid>/metadata/frame-captions` は単位の中身 (`unit_type`・metadata のキー) を検証しない (AR-26)。
- **索引** (段 8): Qdrant に残っている付け替え済みの点 (payload の `uuid` が運び役と違うもの) は、再インデックスでは消えない (SE-16)。
- **写真** (段 4): クラスタが 0 本になった人物を消す手段が無い (SE-1)。`GET /assets` の q に長さの上限が無い。公開の `list_public_photo_assets` と owner の `list_similarity_groups` は、重い読みの門の外にある。lexical 索引の BM25 の順位に、隠れたフォルダ名の影響が残る (SE-5。当否は漏れない)。PhotoExplorer の SSE の再接続は、429 で失敗した購読を作り直さない。
- **GPU と変換器** (段 6): dev の realesrgan-ncnn-vulkan は CPU の指定 (`-g -1`) に `invalid gpu device` と答えるので、`AI_IMAGE_UPSCALE` の CPU 指定は動かない (この精査より前からの欠陥)。私有の `/dev` に `/dev/pts` は入れていないので、pty を使う MCP サーバーは動かない。`AI_EDIT_BACKUP_DIR` の先が symlink の場合は `create_dir_all` が辿る。
- **試験の揺れ**: 全件を流したときだけ落ち、単独では通るものが 2 つある。原因は特定していない。全件のテストを流すときに出たら、この件として扱う。
  - `ai_chat::mcp::stdio_env_tests::a_stdio_server_does_not_run_as_root`: 段 6 と段 8 の実装役の実行で、それぞれ 1 度だけ fd 3 を見て落ちた (200 回近く単独で流して再現せず)。2026-10-16〜19 の設計の監査の作業でも、全件の実行で 3 度落ちた。他の試験が並んで開いた記述子が、子に渡ったとみている。
  - `common::hwaccel` の `the_probe_reaches_the_gpu_a_converter_without_one_does_not`: SE-59 の実装役の絞り込みで 1 度、2026-10-16〜19 の全件の実行で 4 度、`the probe does not reach the GPU` (`hwaccel.rs:119`) で落ちた。
  - photo_ をまとめて流したときだけ落ちた `a_page_of_a_clusters_faces_counts_only_the_faces_the_gate_shows` は、その試験がもう無い (2026-10-19 に確かめた)。
  - `benchmarks/mod.rs` (旧 `startup_benchmarks.rs`) の `se60_tests` の `sample_file` は、`/tmp` に 1 バイトのファイルを残す。

**2026-10-26 に確かめたこと**:
- 「`GET /assets` の q」: その経路は今は無い。長さの上限が無かった `q` は `GET /photos/cameras` のものだった (上限は検索語と同じ 512 文字にした)。
- 「Google Drive の `import_file`」: 取り込みは Drive へ上げるだけで、ローカルのディスクへは何も書かない (上げる元の一時ファイルは、アップロードの受信のときに下限を通っている)。下限を足す所は無かった。
- 「試験の揺れ」: `hwaccel` の試験の原因は、変換用の uid の割り当て表がプロセスごとで、同じホストの別のプロセス (他のセッションの試験) が同じ uid を借り、その片付け (`kill -9 -1`) が相手の変換器を SIGKILL で止めることだった。12 プロセスを並べると 75% で再現した。
