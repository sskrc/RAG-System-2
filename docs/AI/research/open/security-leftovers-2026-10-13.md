# セキュリティの精査で残ったもの (38〜47)

見送ると決めたもの・範囲の外に置いたもの・見ていない範囲・直した後に残った別の問題。

2026-10-13 に、常設の残課題表 remaining.md を廃止してこの文書に移した (本文は移しただけで、書き換えていない)。remaining.md の項目番号は、それまでのコードのコメントと過去の文書が指していた番号で、[docs/AI/README.md](../../README.md) の「remaining.md の廃止」に対応を書いた。

---

17 までは 2026-10-05 に閉じた (フロントの `pnpm audit --prod --audit-level high` は 0 件で、CI で失敗扱い)。
2026-10-06 の精査 (security-review-2026-10-06.md) は 2026-10-07 にすべて直した。ここには、その方針で見送ると決めたもの (38) と、範囲の外に置いたもの (39) を置く。
2026-10-12 の 4 回目の精査 ([security-review-2026-10-12.md](../done/security-review-2026-10-12.md)、SE-1〜SE-80) の修正は、SE-23 を除いて 2026-10-13 に全部入った。直しで残ったもの (SE-15・SE-38 の 40・41)、見ていない範囲 (42)、別の問題 (43〜47) は、ここに置く。
同じ日の 2 回目の精査 ([security-review-2026-10-07.md](../done/security-review-2026-10-07.md)、SC-1〜SC-80) は、その文書で扱う。
2026-10-10 の 3 回目の精査 ([security-review-2026-10-10.md](../done/security-review-2026-10-10.md)、SD-1〜SD-95) も、その文書で扱う。

## 38. Collabora のクライアントがアプリと同じオリジンで動く

Collabora の Web クライアント (`/browser/*`、cool.html) は、アプリと同じオリジンで配っている (単一エントリポイントの設計)。
フロントの iframe も sandbox なしで、セッションは `rag_session` の Cookie。
Collabora のクライアントに XSS の欠陥があれば、細工した文書を開いた人の Cookie 付きで、そのスクリプトがアプリの API を同じオリジンから呼べる。

2026-10-06 に、cool.html の中継で上流の CSP を残し、`frame-ancestors` だけを `'self'` に書き換えた (SR-14、[security-review-fixes-2026-10-06.md](../../prs/security-review-fixes-2026-10-06.md))。
それまでは上流の CSP を丸ごと落としていた。
今は `default-src 'none'` と `script-src 'self' 'unsafe-eval'` が効くので、注入されたスクリプトが外から読み込む経路と外へ送る経路は狭い。
ただし、同じオリジンの API は呼べる。

**残り**: Collabora を別のオリジン (別のホスト名かポート) で配り、アプリの Cookie が届かないようにする。
Caddy のサイト、coolwsd の `server_name` と WOPI の許可ホスト、cool.html の data-host、フロントの `collaboraUrl` が変わる。
構成の変更が大きいので、精査の修正では見送った (方針の「着手前に決めたこと」2)。

**関連 (2026-10-10、SD-46)**: ログアウト・強制ログアウトの後も、それより前に開いた Collabora の編集画面 (coolwsd の WebSocket) は切られない。
WOPI のトークンの寿命を短くする案は、dev の coolwsd 26.04.4.1 で確かめた結果、効かなかった (CheckFileInfo は開くときだけで、coolwsd は期限を強制せず、401 になった参加者の WebSocket も切らない)。
切るには `/cool` の WebSocket をバックエンド越しにして、セッションの終わりで切る必要がある。
上の「別のオリジンで配る」と同じく構成の変更が大きいので、精査の修正では行わなかった ([security-review-2026-10-10.md](../done/security-review-2026-10-10.md) の SD-46)。

## 39. バックエンド (root) のプロセスの中で、アップロードされたファイルを解析するライブラリ

2026-10-07 に、バックエンドが起動する外部の変換器 (ffmpeg・ffprobe・ImageMagick・exiftool・heif-thumbnailer・JxrDecApp・rsvg-convert・realesrgan・yt-dlp) を、利用者 rag-convert・空の環境・記述子で渡す入力で動かすようにした (SR-44、[security-review-fixes-2026-10-06.md](../../prs/security-review-fixes-2026-10-06.md) の段 11)。
方針の「着手前に決めたこと」7 の範囲は外部のプログラムで、バックエンドのプロセスの中で動くライブラリは、今も root のまま、アップロードされた中身を解析する。
中でも C / C++ で書かれたものは、メモリの安全を言語が持たない。

- RAR の中身の一覧: `unrar` クレート (C++ の libunrar、`unrar_sys`)。`api/files.rs`
- SQLite のプレビュー: `rusqlite` (同梱の SQLite、C)。利用者の `.db` を読み取り専用・`immutable` で開く。`api/db.rs`
- zip の zstd 圧縮の項目: `zstd-sys` (C)。アーカイブの一覧と、OOXML・ODF の抽出

Rust で書かれたもの (7z の `sevenz-rust2`、`image` の各形式、`zip` のほかの圧縮、`delharc`・`cab`・`icns`、PE のアイコン) も同じプロセスで読む。メモリの安全は言語が持つが、論理の欠陥と資源の食い潰しは残る (量の上限は SR-28・SR-30・SR-31・SR-33 で付けた)。

**残り**: これらの解析を、変換器と同じく別の利用者の子プロセスに出す。一覧やプレビューの結果だけを返す小さな bin を同じ crate に作り、`common::converter` で起動する形が、今の部品で組める。

## 40. AI ワーカーは、バックエンドのループバックの相手を確かめない (SE-15 の残り)

[security-review-2026-10-12.md](../done/security-review-2026-10-12.md) の SE-15 (AI ワーカーの `fetch_remote_config` が、バックエンドのループバックのポートで答えた相手の応答の全キーを型も見ずに設定へ重ねる) は、2026-10-13 に**採るキーを 5 つに絞る**ところまで直した (9f0430ab)。
モデルの場所・`trust_remote_code`・アイドルの時間は、応答では変わらなくなった。
方針の「着手前に決めること」2 の推奨は 2 段で、後ろの**相手がバックエンドであることを確かめる手段**は、まだ無い。

- バックエンドの再起動の隙にそのポートを取った別の uid は、今も 4 つの bool (OCR・顔検出・類似検出・意味検索の無効化) と `AI_OCR_DEVICE` の文字列 (`ocr_worker.py` で `YomitokuOcrProvider` に渡る) を決められる。
- AI ワーカーが AI トークンをそのポートへ送るので、相手にトークンが渡る。トークンが通るのは worker-config だけなので、被害は設定の取得に限られる。
- 索引ワーカー側には、同じ問いに `loopback_owner` (`/proc/net/tcp` で待ち受けの持ち主の uid を見る。SE-80) がある。AI ワーカーの Python 側には無い。

**残り**: 相手の確認を足す。`/proc/net/tcp` の持ち主の確認を Python に移すか、root 所有の Unix ソケット (か root 所有の秘密) でバックエンドと話す。トークンを渡す側 (AI ワーカーから rag-ai の 3000 へ) にも同じ確認が要る。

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

## 42. 4 回目の精査で見ていない範囲

[security-review-2026-10-12.md](../done/security-review-2026-10-12.md) (SE-1〜SE-80) の実行は、網羅の点検役が 6 回とも新しい範囲を挙げた後、利用者の求めで 6 回目 (c6) の後に打ち切った。閉じる前の最後の点検も回していないので、網羅が尽くされたとは言えない。見つかった 80 件のうち、行わないと決めた SE-23 を除く 79 件は直した。次の範囲は、まだ誰も読んでいない。

- 動画のキーフレームを、1 回の AI 解析にまとめて送るときの大きさ。
- 可視性の再計算が、SQLite の書き込み接続 (`Database::writer()` の 1 本) を占める時間 (4 と同じ型)。
- アプリと同じオリジンで配る外部のスクリプト (EmulatorJS・Ruffle・Scratch の GUI・Collabora のクライアント) が、DOM から設定を読む道具にならないか。38 と同じ根。
- アップロードの後に作る派生物 (HEIC の PNG・プレビュー・サムネイルなど) が、容量の下限と共有の割り当てに数えられているか。
- DXF と 3MF の展開の予算が、点や三角形の数を数えているか。
- 3D ビューアが `Object.prototype` に書かれた値を読んで害になる箇所の捜索。SE-46 は書く側 (USD(A) は Worker に移し、FBX は予約名の事前検査) を塞いだだけで、読む側の捜索は根拠不足のまま開き直した単位である。
- 結論を出さずに閉じた 2 つ: WebDAV の Basic ログインで、LDAP が確かめた名前と uid を決める NSS の名前が同じアカウントを指すか (SSSD と Authentik の名前の正規化がソースの外にある)。ブラウザで動く第三者のパーサのうち、fit-file-parser が書いた値を読む箇所。
- 精査自体の限界: 稼働中の環境と配備の設定 (前段のプロキシ・LXD・IdP)・Rust の実行・ブラウザ・上流のソフトウェア (Samba・coolwsd・yrs・sevenz-rust2 など) の実行時の挙動は、静的な読みの外にあった。直した 79 件の実機での確かめは、[security-review-fixes-2026-10-12.md](../../prs/security-review-fixes-2026-10-12.md) の各段の「次のセットアップで確かめること」に残した ([device-verification-pending-2026-10-13.md](device-verification-pending-2026-10-13.md) から指す)。

## 43. 公開共有のハードリンクの名前が、共有の外の名前を出しうる (SE-2 の残り)

SE-2・SE-6・SE-5・SE-24 は、共有の外にもう 1 本の名前を持つファイルを、共有の中の名前で扱うように直した。`get_path_below` と (親, 名前) の束縛 (共有の根を下限にした歩き) である。同じ型で、次の出力が残っている。どれも [security-review-fixes-2026-10-12.md](../../prs/security-review-fixes-2026-10-12.md) の段 3・段 4 の「気づいた別の問題」に書いた。

- 公開共有のダウンロード名・選択 ZIP の項目名・`/metadata` の `name` は、path の枝でも `inode.name` (ハードリンクでは最初の名前) を使う。最初の名前が共有の外にあると、その名前が訪問者に見える。
- `share_relative_photo_path` は、資産のパスが共有の根の下に無いとき、絶対パスをそのまま応答の `virtual_path` と `share_path` に出す。
- uuid の要求は、最初の名前が共有の中にあるときしか通らない。外の名前が先のハードリンクは、uuid では削除も改名も解決もできない (404)。誤って断るだけで、漏れは無い。直すなら `get_path_below` で根の下の名前を選ぶ。
- `util::get_full_path` は「リンクの無い inode」を `/` で返す設計で、`ai_chat/grep_tool.rs` の `root_path`・`fs_helpers.rs` の `dir_path` など範囲の絞り込みに使う呼び手が、SE-24 と同じ型の欠陥でないかは点検していない。
- GoogleDrive・LocalFS のバックエンドは `get_path_below` の既定 (1 名) を使う。複数の名前を持たない構造なので問題は無いが、ハードリンクを持たせるなら override が要る。

## 44. 応答の読みと redirect の方針が、AI サービス以外に残る (SE-60 の残り)

SE-60〜62 で、AI サービス・Ollama・Whisper・埋め込みサーバーの応答の読みは `common/http.rs` の `read_capped` と ByteLineBuffer に揃え、直読みの禁止はテストで見張るようにした。AI サービスでない所は対象外にしたので、上限なしの読みが残る。

- Qdrant の応答 (`common/qdrant.rs` の 6 か所・`workers/rag_index_worker/qdrant.rs` の 7 か所・`api/ai.rs` の scroll) は reqwest の `json()`・`text()` のまま。同じ型だが、同じノードの保存先なので脅威は弱い。
- SearXNG・Collabora の HTML の中継 (`api/system.rs`)・Nominatim (`api/photos/places.rs`)・`api/pages.rs`・`bootstrap/google_oauth.rs`・`workers/media_jobs.rs` の `LeaseGrant`。
- `BackendClient::download_to_temp` は、`Content-Length` の無い (chunked の) 応答では空き容量の事前検査が効かず、idle タイムアウトの間は書き続けられる。
- redirect の方針 (`redirect(Policy::none())`) は rag_index_worker の `BackendClient` (SE-43) にだけ入れた。`workers/media_jobs.rs` の内部 API のクライアント・`common/embedding_native.rs` の埋め込みクライアント・`workers/rag_index_worker/whisper.rs` の起動待ちにも、方針が無い。
- 直読み禁止のテストは、`AI_SERVICE_FILES` と `BOUNDED_READ_FILES` に載るファイルだけを走査する。`ai_client` を使わず自前の reqwest で AI サービスを呼ぶファイルは、一覧に足さない限り走査の外にある。
- Ollama の pull はチャットの停止 (`until_turn_stopped`) を見ず、同じモデルの pull が重なりうる (`PullRegistration::start` は登録を上書きするだけ)。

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
- **試験の揺れ**: `ai_chat::mcp::stdio_env_tests::a_stdio_server_does_not_run_as_root` (段 6 と段 8 の実装役の実行で、それぞれ 1 度だけ fd 3 を見て落ちた。200 回近く単独で流して再現せず)・`common::hwaccel` の `the_probe_reaches_the_gpu...` (SE-59 の実装役の絞り込みで 1 度失敗、単独では通る)・photo_ をまとめて流したときだけ落ちた `a_page_of_a_clusters_faces_counts_only_the_faces_the_gate_shows` は、原因を特定していない。全件のテストを流すときに出たら、この件として扱う (この作業では、全件のテストは所有者の指示で省いた)。`startup_benchmarks.rs` の `se60_tests` の `sample_file` は `/tmp` に 1 バイトのファイルを残す。

## 47. 精査の修正で残った、クライアント側の小さな欠陥

どれも [security-review-fixes-2026-10-12.md](../../prs/security-review-fixes-2026-10-12.md) の段 11・段 12 の「気づいた別の問題」に詳細がある。

- **モバイルの自動削除** (SE-50): 記録の側の根が残る。月のフォルダに書ける別の主体が、初回同期の前に同名・同サイズのファイルを置くと、その時点の mtime・ctime が基準になる。サーバーに内容のハッシュが無い限り見分けられない。同期後にサーバー側で改名・移動した写真は、自動削除の対象から外れ続ける (安全側)。
- **3D・fit** (SE-45・SE-46): FBX は Worker に移せず、ローダーに渡す前の予約名の事前検査にした。three を上げたら `FBXLoader` の二段書き込みを見直す。`usdParse.ts` は `USDLoader.parse` の読む側の写しなので、three を上げると古くなる。`USDComposer` は USDZ 内に無い外部のテクスチャ参照をそのまま取りに行く。
- **Netron・電子書籍** (SE-44・SE-47・SE-48): DocumentationSidebar の `entry.title` は `innerHTML` に入るので、モデル由来の文字列を渡す呼び手を足すと SE-47 と同じ形になる。`files.rs` の `guard_user_content_with` は `Sec-Fetch-Dest: xslt` の同一オリジン取得を拒まない (多層防御の提案)。接頭辞付きの根の XHTML の章では `sanitizeBookSection` が例外になり、本の表示が壊れる (前からの挙動)。
- **Mermaid** (SE-3): 枠から返った SVG にアプリ側の追加の無害化は入れていない。同じオリジンの相対パスの画像を使う図は、エラー表示になった (振る舞いの変更)。
- **ドラッグ** (SE-49): dragend が届かないと、記録は次の dragstart・drop 後・blur まで残る (その間も、番号が記録と一致する drop しか通らない)。
- **ビューアの負荷** (段 12): EAGLE の回路図の予算はファイル全体で共有され、シート 1 で尽きると後のシートにも一部のみ描画の印が付く (安全側)。KiCad PCB のフットプリントの polygon・poly の点は、SE-70 の予算 (`MAX_PACKAGE_SHAPES`) の外にある。VoxPreview は遠い並びで three の `Box3` とカメラ中心の精度が荒れうる。XYZI チャンクの数の上限は無い。GenBank の `readExpr` は operator ごとに `c.s.slice(c.i)` で残りを切る (V8 では安い)。location の継続行の連結と feature の数にも上限が無い。VcdPreview の値の列は、読み込んだ変数の数だけ全行を書式化する。ブラウザの主スレッドでの実測は、vitest (node) だけで、実機では未実施。
