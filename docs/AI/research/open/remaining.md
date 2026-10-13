# 残課題

**この文書には未解決のものだけを置く。** 1 件直したらその節を削除し、要約はコミットメッセージに残す。
部分完了は見出しを `[~]` にして**残作業だけに本文を縮める**。`⏸` は理由付きの保留。
検証環境は `rag-system-dev` (`/mnt/rag`)。

## 番号の規約 (重要)

**番号は絶対に振り直さない。** コード中の 148 箇所 (2026-10-06) のコメントが `remaining.md <n>` を参照しており
(`grep -rn 'remaining\.md' apps scripts async-setup.sh`)、その多くは**既に解決して本文から消えた
項目**を指している。番号を再利用すると、それらのコメントが別の話を指すようになる。

番号は 2 つの名前空間に分かれている。

| 接頭辞 | 由来 | 例 |
| --- | --- | --- |
| 数字のみ | 個別監査 (VFS / AI・RAG / コード構造 / セキュリティ / フロントエンド) | `4`, `12`, `28` |
| `W-` 付き | 2026-09-12 の全体監査 | `W-1`, `W-3` |

## 索引

| 節 | 項目 |
| --- | --- |
| [VFS / ストレージ](#vfs--ストレージ) | [4](#-4-共有-writer-を長く握る書き込み) |
| [セキュリティ](#セキュリティ) | [38](#38-collabora-のクライアントがアプリと同じオリジンで動く) ・ [39](#39-バックエンド-root-のプロセスの中でアップロードされたファイルを解析するライブラリ) ・ [40](#40-ai-ワーカーはバックエンドのループバックの相手を確かめない-se-15-の残り) ・ [41](#41-埋め込みサーバーの-1270016900-はユニットが止まっている間に取れる-se-38-の残り) ・ [42](#42-4-回目の精査で見ていない範囲) ・ [43](#43-公開共有のハードリンクの名前が共有の外の名前を出しうる-se-2-の残り) ・ [44](#44-応答の読みと-redirect-の方針がai-サービス以外に残る-se-60-の残り) ・ [45](#45-root-を通す所と同じ-uid-で同居するサービスの残り-se-29-の残り) ・ [46](#46-精査の修正で残ったサーバー側の小さな欠陥) ・ [47](#47-精査の修正で残ったクライアント側の小さな欠陥) |
| [AI / RAG](#ai--rag) | [8](#-8-しきい値の調整余地-score_threshold) |
| [フロントエンド構造](#フロントエンド構造) | [28](#-28-巨大コンポーネントの残り-3-11) ・ [10](#---10-140-桁超の行が-1345-行-インラインスタイル由来) |
| [フロントエンド設計](#フロントエンド設計) | [33](#---33-ビューアの長い行-140-桁超-474-行) |


## 対象と規模 (2026-09-15 実測)

| | |
| --- | --- |
| `apps/backend-rs` | Rust 143 ファイル / 84,285 行 |
| `apps/frontend-web` | TS/TSX 94,805 行 |
| `apps/ai-worker` | Python 4,043 行 (うちテスト 1,166 行) |
| `async-setup.sh` | 3,801 行 / 設定 251 項目 |
| テスト | Rust 287 関数 / フロント 30 ファイル / CI あり ([ci.yml](../../../../.github/workflows/ci.yml)) |

---

## VFS / ストレージ

## [~] 4. 共有 writer を長く握る書き込み

SQLite の書き込み接続は `Database::writer()` の 1 本なので、誰かが長く握ると、メタデータを書くほかの要求がその分待つ。
`GET /system/stats` の `database` に、待ち (`writer_wait`)・握った時間 (`writer_hold`。取った行ごとの合計と最大を `longest_in_total` に上位 15)・背後のチェックポイント (`checkpoint`) が出る。

2026-10-06 に直したもの: チェックポイントを書き込みの外へ ([sqlite-writer-checkpoint-2026-10-06.md](../../prs/sqlite-writer-checkpoint-2026-10-06.md))、写真検索の全文インデックスの併合 ([sqlite-fts-merge-2026-10-06.md](../../prs/sqlite-fts-merge-2026-10-06.md))、unlink のブロブの削除と監査ログ ([fuse-removals-and-audit-batching-2026-10-06.md](../../prs/fuse-removals-and-audit-batching-2026-10-06.md))、FUSE の要求の並列化 ([fuse-concurrent-dispatch-2026-10-06.md](../../prs/fuse-concurrent-dispatch-2026-10-06.md))。方針は [sqlite-writer-holds-2026-10-06.md](../../plan/done/sqlite-writer-holds-2026-10-06.md) と [fuse-concurrent-dispatch-2026-10-06.md](../../plan/done/fuse-concurrent-dispatch-2026-10-06.md)。

直した後に、最初の試験でホストを落としたのと同じ静止画 2,247 枚を、749 枚、続けて 1,498 枚と取り込んだ (2026-10-06、空きメモリで止まる監視つき。発動せず、空きは 11.9 GB 以上)。その間、FUSE で 1 バイトのファイルの作成と削除を 300 回ずつ 15 秒ごとに行い、取り込みと関係の無いフォルダを 20 ms ごとに読んだ。作成と削除の EIO は 0。unlink の p99 は回ごとに最大 71 ms (最初の試験の詰まる前の 4 分で 90〜330 ms)、作成の最大は 504 ms。関係の無いフォルダの読み取りが 100 ms 以上止まったのは 62,049 回のうち 13 回 (最大 223 ms)。11 回は 2 段目の複製の最中、2 回は 1 段目の複製が終わった 33 秒後。2 段目の複製の後の 10 分には 1 回も無かった。

**残り**:

- **ディスクの待ち**: 混んだディスクでは、1 行の書き込み (inode の作成・削除、メディアのメタデータ、タスクの登録) が数百 ms 書き込み接続を握り、背後のチェックポイントも 1 回に最大 2.6 秒かかる。FUSE は並列にしたので、これで止まるのはメタデータを書く要求と、その間ディスクを待つ DB の読み取りだけになった (上の 13 回はこれと見ている)。中身のあるファイルを O_TRUNC で上書きした後の close も、ext4 が書き出しを始めるので混んだディスクでは遅い (変える側のスレッドだけを止める)。dev の保存先は ext4 で使用率 95%、ホストのデスクトップと同じディスクなので、本番のディスクで同じかは分からない。
- **顔のクラスタの照合がクラスタの数に比例する**: `apply_index_result` は、顔 1 つごとに有効なクラスタの埋め込みを全部読んで比べる (書き込み接続を握ったまま)。今のクラスタ 176 個で顔 1 つ 0.12 ms。1 万個なら顔 1 つ約 7 ms、20 人の集合写真で 140 ms ほどになる見込み。今は長い書き込みの上位に入らない ([sqlite-writer-holds-2026-10-06.md](../../plan/done/sqlite-writer-holds-2026-10-06.md) の 2 は「行わない」にした)。

---

## セキュリティ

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
- 精査自体の限界: 稼働中の環境と配備の設定 (前段のプロキシ・LXD・IdP)・Rust の実行・ブラウザ・上流のソフトウェア (Samba・coolwsd・yrs・sevenz-rust2 など) の実行時の挙動は、静的な読みの外にあった。直した 79 件の実機での確かめは、[security-review-fixes-2026-10-12.md](../../prs/security-review-fixes-2026-10-12.md) の各段の「次のセットアップで確かめること」に残した (下の「実機確認が残っている修正」から指す)。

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

---

## AI / RAG

## [~] 8. しきい値の調整余地 (score_threshold)

既定値の複製 (前半) は 2026-10-05 に片付けた: `bootstrap/setup.rs` は `AppConfig::default()` から読み、
TS の `types/config.ts` と async-setup.sh の設定表は `common/app_config.rs` のテストが突き合わせる。

**残り (実データと利用者の判定が要る)**:

- Qdrant に `score_threshold` が無く常に `limit` 件返る (`grep -rn score_threshold` が 0 件)。
  加点 ([`"filename" => 0.18` など](../../../../apps/backend-rs/src/ai_chat/rag_search.rs#L1103)) は
  手調整の定数で dense_score 0〜1 の中では大きい。閾値と軽量 cross-encoder リランカの検討余地。
  実データで効果を測らないと閾値は決められない。
- 2026-10-05: 判定済みのクエリ集 (どの文書が当たりか) は、利用者の文書と探す目的を知らないと作れないので、
  エージェントだけでは進めない ([research-open-backlog-remaining-2026-10-05.md](../../plan/done/research-open-backlog-remaining-2026-10-05.md) の「決めたこと」)。

---

## バックエンド構造

未解決は無い (最後の W-19 は 2026-10-06 に閉じた。古いロゴの `branding.__root_backup/` はユーザーが消した)。

---


## フロントエンド構造

## [~] 28. 巨大コンポーネントの残り (3-11)

**3,000 行超は 0 に戻った** (2026-10-05): `AIChat.tsx` は 2,875 行 (2026-09-14) → 4,092 行 (2026-10-05) と増えたが、
描画だけの部分 (ツールの記録・思考・todo・提示ファイル・添付・入力欄の添付) を `ToolTraceView.tsx`・`PresentedFiles.tsx`・
`MessageAttachments.tsx`・`ComposerAttachments.tsx` に出して 2,811 行にした。状態は親のまま
(状態の芯は監査の段 14 で `turnController.ts`・`useChatSessions.ts` に出ている)。

| ファイル | 行数 | useState | useRef |
| --- | --- | --- | --- |
| [`AIChat.tsx`](../../../../apps/frontend-web/src/components/AIChat/AIChat.tsx) | 2,811 | 22 | 20 |
| [`FileExplorer.tsx`](../../../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx) | 2,807 | 38 | 39 |
| [`PeopleWorkspace.tsx`](../../../../apps/frontend-web/src/components/Photos/PeopleWorkspace.tsx) | 2,560 | 25 | 3 |
| [`FullPreviewOverlay.tsx`](../../../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx) | 2,062 | 20 | 24 |
| [`PhotoExplorer.tsx`](../../../../apps/frontend-web/src/components/Photos/PhotoExplorer.tsx) | 1,988 | 33 | 13 |

(`AIChat.tsx` は 2026-10-05、ほかは 2026-09-29 の実測。`useState` / `useRef` は `grep -oE '\buseState[<(]'` で数えた実呼び出し数。
下の `PhotoExplorer.tsx` のクラスタ分けは 2026-09-13〜15 の数え方のまま。)

### `PhotoExplorer.tsx` に残るクラスタ (2026-09-13 に 44 useState / 14 useRef を全件分類)

ギャラリー拡大 (`utils/useGalleryZoom.ts`) と絞り込み (`PhotoFilterBar.tsx`) は切り出し済み。
残りを結合の少ない順に並べたもの:

| クラスタ | 状態 | 規模 | 他クラスタへの依存 |
| --- | --- | --- | --- |
| ライトボックス | `detail` / `previewAsset` / `previewItems` / `regeneratingPreviewIds` (+ 履歴 ref 3) | 約 370 行 | popstate 復元 effect が people / nav と深く絡む |
| 人物・顔 | `people` / `clusters` / `personAssets` / `activePersonId` / `activeClusterId` / `personNameDraft` / `personNameSaving` / `personMerge*` ほか (13) | 約 500 行 | nav / selection / lightbox / assets |
| 資産読み込み + ページング | `assets` / `assetTotalCount` / `loading` / `loadingMoreAssets` / `hasMoreAssets` (+ ref 5) | 約 140 行 | 絞り込みのペイロード生成と一体で、分けると往復が増える |
| SSE (`handlePhotoEvents`) | ref 2 | 約 175 行 | assets / people / lightbox / similar / filters / nav の**全部**。依存配列 15。切らない |
| 選択 | `photoSelectionMode` / `selectedPhotoIds` | — | ジェスチャ層は `usePhotoMultiSelect.ts` へ出してあり、残るのは store だけ |
| `error` | 1 本 | — | 書き込み 19 箇所の共通シンク。単独では切れない |

- **重複削除は切り出し済み** (2026-09-15、`utils/useDuplicateDelete.ts`)。1,949 行 / 34 useState →
  1,910 行 / 31。削除対象の決定と類似グループの刈り込みは純関数
  (`duplicateDeletionTargets` / `pruneDeletedFromGroups`) にしてテスト 7 件を付けてある。
- 次の 1 手は無い、というのが現状の判断。**人物・顔** (12 状態 / 約 500 行) は
  nav・ライトボックス・資産読み込みと相互に呼び合うので、「人物詳細を別ビューにする」
  再設計を伴わないと、切っても親子の往復が増えるだけになる。
  1,910 行 / 31 useState は「クラスタ分割で減らせる分は出し切った」水準と見ている
  (残る 31 の内訳: 人物・顔 12 / 資産とページング 5 / ライトボックス 4 / 選択 3 /
  絞り込みの親側 3 / タブとナビ 2 / `similarGroups` と `error` 2)。
- `FileExplorer.tsx` 側は塊を出し切ったので、次に切るなら
  プレビュー / アップロード / URL 履歴のいずれかを改めて分析してから。

## [-] ⏸ 10. 140 桁超の行が 1,345 行 (インラインスタイル由来)

> ⏸ 2026-09-13: 本文どおり「長さそのものを目的に着手しない」。33 の行長と同時に処理する。

`Dashboard.tsx` 103 行 / `VensimPreview.tsx` 91 行 / `UnifiedConfigForm.tsx` 89 行ほか
(2026-09-16 実測。`awk 'length>140'` を `src/**/*.ts(x)` に当てた総数 1,716)。
**2026-09-16 に 1,368 から増えた**のは寸法トークン化の代償で、
`'14px'` (6 文字) が `'var(--text-3)'` (15 文字) になったため
([frontend-style-plan-2026-09-15.md](../../plan/done/frontend-style-plan-2026-09-15.md) 段 6)。
つまりこれは独立した問題ではなく `style={{}}` **3,132 箇所**の見え方
(2026-09-19 実測。段 3 で画面幅の三項が消えて 1,390 → 1,345)。

**先に決着がついていること (蒸し返さない)**:

- **インラインスタイルの全面 CSS 化はやらないと決めてある** (2026-09-10 の第 2 巡、下の
  [フロントエンド設計](#フロントエンド設計) 節の「決着済みの判断」/ [[component-class-vocabulary]])。
  **2026-09-19 に範囲を 1 つ外した**: 画面幅で値が変わる宣言と `@media` の相手は CSS に置く
  (同節参照)。それ以外の静的インラインは移さない。
  `padding` の上書き約 50 箇所は 3 段階が drift したのではなく最初から場当たりで、
  段階を決めて当てるとボタン約 50 個を目視でしか検証できない。
  ビューア 28 個のアイコンボタンはダーク固定の段階移行と同時にやるべき。
  2026-09-12 の監査が同じ提案を再掲したが、判断は理由ごと有効と再確認した
- **共有クラス語彙の趣旨 (形 = コンポーネントの同一性) に当てはまる塊だけ**を処理する方針
- `flex: 1` のような **1 プロパティの繰り返しはクラス化しない**。
  ユーティリティクラス層の新設になり、現行の設計判断と別物になる
- **Prettier / `max-len` の導入も採らない**。どちらも未導入で (確認済み)、今から入れると
  フロント全体が再フォーマットされ `git blame` が潰れる

- 方向: ダーク固定の解除 (33) は 2026-09-16 に完了。残りはそこで触った範囲を追って片付ける。
  長さそのものを目的に着手しない。
- 決着済みの判断の内側で何ができるかは
  [frontend-style-plan-2026-09-15.md](../../plan/done/frontend-style-plan-2026-09-15.md) に段分けしてある。

---

## フロントエンド設計

**未実装のもの**と、**意図的に見送った判断とその理由** (再監査で蒸し返さないため)。

**到達点 (2026-09-19 実測)**: `pnpm lint` **0 error / 258 warning** (全て `no-explicit-any`、
baseline 55 ファイル内) ・ `pnpm test` **34 ファイル / 456 ケース全パス** (コンテナ内で実測) ・ 外部 CDN 実行時依存 0
(`src/` に `cdn.*` / `unpkg` / `esm.sh` の参照 0 件。EmulatorJS だけは 2026-09-13 まで実行時に
`cdn.emulatorjs.org` を読んでいた。`public/emulator.html` を vendoring 済みの
`public/emulatorjs/` に向け、ライブラリ自身が持つ CDN 経路 2 つも `fetch` /
`XMLHttpRequest.open` の差し替えで同ファイルから遮断した) ・
`/api/` リテラル / `axios` 直 import / 生 `fetch` 0 (ESLint で禁止) ・
未定義トークン参照 / 未定義 `className` / 潰れたホバー 0 (テストで固定) ・
`style={{` **3,132** 対 `className=` **1,626** ・ 3,000 行超のコンポーネントは 0 (上の 28。2026-09-29 に `AIChat.tsx` が 3,923 行で戻り、2026-10-05 に 2,811 行にした) ・
寸法はトークン 2 層 (段 + 役割) で、生の px は 0 (`dimensionScale.test.ts` が固定) ・
**画面幅で変わる塗りは class + `@media` の 1 機構** (`isMobile ? A : B` の `style` は 0、
`useIsMobile` の購読 8 は全部挙動) ・ `index.css` の `!important` は **0** (`important.test.ts` が固定) ・
**レイアウトが変わる条件は幅 2 (COMPACT 768 / WIDE 1024) + 高さ 1 (SHORT 480)**。
高さは「クロムを詰める」だけに使い、必ず `(max-width: 768px), (max-height: 480px)` の
1 条件として書く (2026-09-23 に追加。それまで幅 2 本だけで、横持ちの電話 844×390 には
どの幅規則も届かず、クロムが画面の 44〜51% を占めていた)。

**退行を止めている機構 (消さないこと)** — 新しい指摘を入れるときは、まずこの表のどれかで
機械的に捕まえられないかを見る (全ファイル 2026-09-14 に存在を確認):

| 機構 | 守っている不変条件 |
|---|---|
| `theme/__tests__/tokens.test.ts` | 全 `var(--x)` に書き手がいる / 両テーマが同じ集合を宣言 / 宣言した色は必ず参照される / **`:root` の非色トークン (役割・viewport・`--z-*`) も必ず参照される** (段は除外) / 二重宣言なし / `--z-*` に同値なし・宣言順が昇順 |
| `theme/__tests__/important.test.ts` | アプリの 3 スタイルシート (`index` / `viewers` / `widgets`) の `!important` は直前行に `/* important: 理由 */` が要る (今 0 件)。`markdown.css` は他人の Bootstrap クラスの打ち消し 64 個で、上限付きで除外 |
| `theme/__tests__/contrast.test.ts` | 文字と背景のトークン組み合わせのコントラスト (両テーマ、半透明は下地に合成して計算) |
| `theme/__tests__/styleConventions.test.ts` | インラインがクラスの `:hover` を潰していない / `className` に定義がある / **使い手のいない CSS ルールが無い** (逆向き) / **`@media` の宣言をインラインが潰していない** / **休息値が、それを絞り込む `@media` より後ろに無い** / **クラスが既に言っている値をインラインに書いていない** / **登録したクラス (`GUARDED_CLASSES` 10) の宣言を値ごとインラインで書き直していない** (opt-in。名前が部品・中身がユーティリティのクラスは判定不能なので登録制。宣言 3 つ未満は登録できない) / パーサ健全性 (JSX を TS のパーサで読む。正規表現版は「該当 0 件」と偽報告した。`style` 総数と `className` 併記数も下限で記録) |
| `theme/__tests__/dimensionScale.test.ts` | `font-size` / `border-radius` / `line-height` / `font-weight` / `gap` / `padding` / `margin` が**生の px ではなくトークン**で書かれている (`.tsx` と `.css` の両方、三項の分岐の中も) / index.css の宣言が階調 (字 10 12 14 16 20 24 32 / 角丸 0 4 8 12 16 24 / 余白 0 2 4 6 8 12 16 20 24 32 40 48 64 / 太さ 400 500 600 700 / 行間 1 1.2 1.5 1.7) とちょうど一致する / 役割トークン 8 つが両ブレークポイントで**段を指している** (生の値を指していない) / 段は 2px 以上離れている。例外は直前行に `off-scale: 理由` (今 4 箇所) |
| `theme/__tests__/breakpoints.test.ts` | レイアウトが変わる幅は 2 つ (`COMPACT` 768 / `WIDE` 1024) だけ、**高さは 1 つ (`SHORT` 480) だけで、必ず `COMPACT_CHROME` = `(max-width: 768px), (max-height: 480px)` の形で書かれている** (高さ単独の `@media` はクロム以外を巻き込むので不許可)。`@media` は custom property を読めないので数字は `breakpoints.ts` と index.css の 2 箇所に存在する — その一致を固定する / 役割トークンが COMPACT で切り替わる / アプリが所有しないフレーム (epub 本文など) は `off-scale: 理由` |
| `theme/__tests__/hoverFeedback.test.ts` | ホバーのフォールバックが在る / 触覚画面では効かない (`@media (hover: hover)`) / **既にホバーを持つクラスの除外リストがスタイルシートから再生成した集合と一致する** (漏れると二重掛け、余ると無反応) / 除外が `:where()` (詳細度 0) で書かれていて既存ルールを outrank しない / disabled は対象外 |
| `theme/__tests__/motionAndElevation.test.ts` | `transition` の秒数と曲線がトークン (`--duration-fast/base/slow` / `--ease-standard`)。`animation` の秒数と `linear` は対象外 (速さと等速は意思) / 中立色・単層・外向きの `box-shadow` が `--shadow-ambient/sm/md/lg`。色付きグロー・リング・inset・方向つきは対象外 / 影トークンが両テーマに宣言されている (手書きの影は `rgba(0,0,0,…)` でライトテーマに追従しない) |
| `theme/__tests__/focusVisible.test.ts` | `index.css` に要素セレクタの `:focus-visible` ルールが在る (消しても他に何も落ちないので) / インライン `outline: 'none'` は直前行に `// no-outline: 理由` が要る (理由付き 10 ファイルを明示列挙) |
| `locales/__tests__/translationKeys.test.ts` | 静的キーの en/ja 存在と両 catalog の一致 (現在 1,878 キー、差分 0) |
| `Viewers/__tests__/registry.test.ts` | 拡張子索引が旧来の線形走査と全既知拡張子で一致 (宣言漏れの検出) |
| `config/__tests__/externalServices.test.ts` | `FS_EXTERNAL_SERVICES` の正規化: `services` 無し (旧設定 / バックエンド既定) は全 on、明示 `false` だけ off、master off が常に勝つ。外部送信の宛先はこの 1 モジュールに集約 (設定画面の「外部送信が発生する機能」と `MediaInfoSheet` の OSM 埋め込みも同じスイッチ) |
| `Viewers/__tests__/iframeSandbox.test.ts` | 全 `<iframe>` に `sandbox` があるか、直前行に `no-sandbox:` の理由がある / 理由付き 5 ファイルを明示列挙 (PDF 3: Chrome は sandbox 属性のある frame で内蔵ビューアを起動しない — Chrome 139 で実測 / Collabora / scratch-gui) / 両方付きは不許可 |
| `utils/__tests__/fileExtensions.test.ts` | 拡張子表の重複・大文字混じり・ビューア間の競合一覧 (インラインスナップショット) |
| `preview-runtime/__tests__/reactEntry.test.ts` | 自己ホスト React エントリの re-export 列挙漏れ |
| `eslint.config.js` | `/api/` リテラル禁止 / `axios` 直 import 禁止 / 生 `fetch` 禁止 (`src/lib/api/**` のみ除外) / `react-hooks` 3 ルールと Unused eslint-disable は `error` / `react-refresh/only-export-components` は `error` (context は `<Name>Context.ts` + `<Name>Provider.tsx` に分ける) / `no-explicit-any` は `eslint.any-baseline.json` (55 ファイル) の**外**で `error` — 締めるときは baseline から消す、足すのは禁止 |

**決着済みの判断 (蒸し返さない)**:

- **`style={{}}` 3,540 箇所の全面 CSS 化と寸法トークン (`--radius-*` / `--font-size-*`) は採らない**。
  「インラインでは表現できない」機能的な理由がある部分 (ホバー・フォーカス・モーダル外枠) は
  片付いており、残りはレイアウト値で、CSS へ移す利得が小さいわりに全画面の再検証が要る。
  **トークンだけ先に足すのも採らない** — `--space-*` は 6 個宣言して 7 回しか使われず
  (全部ユーティリティクラス内、`--space-xl` / `--space-2xl` は 0 回。2026-09-14 実測)
  使われないトークンが増えるだけ。
  **2026-09-16 追記 — この判断はユーザーの指示で外した**。寸法の階調を入れ (段 5)、
  その階調をトークンにした (段 6)。2 層構造で、`--space-1..12` / `--text-1..7` /
  `--radius-0..5` が **段**、`--pad-section` / `--text-title` など 8 つが **役割**。
  役割だけが `@media (max-width: 768px)` で別の段を指す。
  当時の懸念 (使われないトークンが増える) は外れた — 参照は 5,700 箇所を超える。
  代わりに**行が長くなる**という別の代償が出た (上の 10)。
  ([frontend-style-plan-2026-09-15.md](../../plan/done/frontend-style-plan-2026-09-15.md) 段 5・6)。
  `NestedModalShell` 化で減ったのは 55 箇所、`.viewer-status` 集約で 9 箇所と「自然に減る分」は小さい。
  共有クラス語彙の趣旨 (形 = コンポーネントの同一性) に当てはまる塊だけを処理する (上の 10)。
  **2026-09-19 追記 — 範囲を 1 つ外した (ユーザーの指示: 変更の大きさを理由にした判断は外してよい)**。
  **画面幅で値が変わる宣言と、`@media` が上書きしようとしている宣言は CSS に置く**。
  応答は class + `@media (max-width: 768px)` (FileExplorer 系は 1024) の **1 機構**で、
  `isMobile ? A : B` を `style` に書かない (200 → 0)。`useIsMobile` は「何を描くか」を変える挙動だけ (購読 12 → 8)。
  `index.css` の `!important` 53 は全部インラインに勝つためのものだったので、休息値をクラスに置いて 0 にした。
  役割トークン 8 個は semantic alias として残すが、新しい応答をトークンで足さない。
  **2026-09-23 追記 — 「幅 2 本だけ」を 1 本ゆるめた (ユーザーの指示)**。
  高さ `SHORT: 480` を足した。理由は大きさではなく**届かないから**: 横持ちの電話は
  幅 844px なので COMPACT にも WIDE にも入らず、縦 390px の窓にデスクトップ相当の
  クロムが入る。幅の規則をいくら詰めても 1px も動かない。高さは
  `(max-width: 768px), (max-height: 480px)` の 1 条件としてだけ書き、
  「狭いから 1 列に畳む」類の規則には**使わない** (短い画面はたいてい横に広い)。
  JS 側は `useIsCompact()` が同じ条件を購読する
  ([mobile-density-2026-09-23.md](../../plan/done/mobile-density-2026-09-23.md))。
  それ以外の静的インライン (2,690) は**引き続き移さない** —— 理由は大きさではなく、異なり署名 1,501 に
  名前を付けると CSS の方が管理しにくくなり、トークン経由の静的インラインは「一箇所で変えられる」を既に満たすため
  ([style-responsive-single-mechanism-2026-09-19.md](../../plan/done/style-responsive-single-mechanism-2026-09-19.md))。
- **`ui-primary-action` / `ui-secondary-action` の `padding` 上書き約 50 箇所の一括吸収は採らない**。
  値は 23〜25 種に散っていて 3 段階が drift したのではなく最初から場当たり。sm/md/lg を当てるのは
  約 50 個のボタンを目視でしか検証できない変更。背景が状態を表す呼び出し側には
  `.ui-secondary-action` の `--action-bg` の継ぎ目がある ([[component-class-vocabulary]])。
- **`index.css` の自作ユーティリティ 17 クラスの存廃は上の判断に従う**。
  先に消すと移行先が無いままインラインが増える。使用 0 の 6 クラスは削除済み。
  **名前が段と食い違う 6 つ** (`.gap-2` = `--space-4` など Tailwind の段の名前) は 2026-09-19 に削除し、
  読み込み中の代替表示 10 箇所は `.ui-loading-note` に、残りはインラインにした。
- **z-index の局所値 (0〜130、`ExplorerToolbar` のドロップダウン 1000、`Sidebar` ユーザーメニュー
  1100、ドラッグゴースト 1200、モバイル詳細シート 2000) はトークン化しない**。同じ stacking
  context 内の前後関係でグローバルな層ではない。`#root` が `position: fixed` なのでアプリ全体が
  1 つの stacking context で、`document.body` へのポータル (ビューア / モーダル / `FileContextMenu`)
  は番号に関係なく常に上。ドロワー帯は `--z-floating-toolbar` 800 / `--z-drawer-backdrop` 900 /
  `--z-drawer` 950 (`--z-viewer` 1000 の下)。`.animate-fade` に `forwards` を戻さないこと —
  `to` の `translateY(0)` が残ると containing block になり fixed 子が箱に閉じ込められる
  ([[z-index-bands-and-containing-blocks]])。ESLint で数値 `zIndex` を一律禁止すると正当な用法まで巻き込む。
- **固定色のまま残すもの** (ユーザーコンテンツの上に乗るため、テーマに追従させてはいけない):
  `Dashboard/StorageTreemap.tsx` (彩度の高い矩形の上のラベル) / `Sidebar/SidebarPreview.tsx`
  (メディアサムネの上の再生アイコン) / `Photos/PhotoMap.tsx`・`MapAreaPicker.tsx` (地図タイルを
  filter で暗くした自己完結スキン) / `FileExplorer/utils/ocrRegions.ts` (スキャン画像の上の OCR
  領域配色) / `.file-grid-media-badge` / `.file-list-swipe-delete`。`--text-on-accent` と `--*-solid`
  は**両テーマで白文字が乗る前提**の値 (既存ユーザー = ダーク固定で使ってきた全員の見た目を
  変えずに light を足すため)。
- **実ブラウザでホバーを測るときは `CSS.forcePseudoState` を使わない** — `getComputedStyle` に
  反映されず、死んでいるホバーも生きているように見える。`Input.dispatchMouseEvent` で実際に
  ポインタを動かす。プローブは 1 つずつ表示 (`.modal-backdrop` がマウスを奪う)、隠す →
  `scrollIntoView` → 測るの順、実行ごとにランダムポート + 使い捨てプロファイル、テーマ切替後は
  500ms 待つ ([[video-player-gestures-and-cdp-harness]])。
- **フロントのコード分割は適切** — `React.lazy` / `lazy()` の呼び出しは **146 箇所**
  (2026-09-14 実測)。最大の `capstone.min` 5.1MB も遅延ロードされている。

## [-] ⏸ 33. ビューアの長い行 (140 桁超 474 行)

> ⏸ 2026-09-16: ダーク固定の解除は完了 (下記)。残っているのは行の長さだけで、
> 上の 10 と同じ「長さそのものを目的に着手しない」判断が効くので保留する。

`style={{ ... }}` が 1 行に詰まっていることが原因で、474 行が 140 桁を超える。
共有クラス語彙への移行でインラインの宣言は大幅に減ったが、残った行は長い。

**2026-09-16 に「ビューア 89 ファイルのダーク固定」は完了した。**
`data-theme="dark"` はアプリ内に 1 箇所も無く、ビューアもプレビューのクロームも
ユーザーのテーマに従う。色の分類 (クローム / on-media / コンテンツ) と
共有語彙は `apps/frontend-web/src/viewers.css` の冒頭に書いてある。
`src/theme/__tests__/viewerColors.test.ts` が、描画データのファイル以外に
生の色リテラルが入らないこと・2 つの文脈を混ぜていないことを機械検査する。

同時にやる残件として挙げていたもののうち:
- `#1e1e2e` 直書き 31 箇所 → **0**
- レンジスライダーの `outline: 'none'` 3 箇所 → thumb にリングを付けて**解消**
- 正方形アイコンボタン → ビューア 11 ファイルが `.ui-icon-button` 系を使用。
  `:disabled` と `.is-active` もクラス側に入った

---

## 実機確認が残っている修正

09-06 で修正したが動作を実機で見ていないもの。コードの問題ではなく**確認作業**。

- [ ] **5-8** WOPI ハンドラの共有 (`share_`) 経路 — パスワード付き共有を Collabora で開く / 長時間編集の保存
- [ ] **8-4** systemd ハードニング — 次回 `async-setup.sh` 実行後にサービス起動を確認
- [ ] **5-5** セッション Cookie の期限・世代 — デプロイ直後の全員再ログインを確認
- [ ] **ミラー同期** — 2 プール 1 グループの構成で FUSE 越しに `cp` し、両プールに同じ実体が
      できること / 片方を消しても読めること。ユニットテスト (`rebuild_worker`) は実ファイルで
      同期関数を確認済みだが、実マウントでのイベント発火は見ていない
- [ ] **SE-1〜SE-80 (2026-10-13)** 4 回目の精査の修正は、dev の rag-backend を再起動もデプロイもせず、`async-setup.sh` も流していないので、どれも実機では見ていない。確かめることは [security-review-fixes-2026-10-12.md](../../prs/security-review-fixes-2026-10-12.md) の各段の「次のセットアップで確かめること」にある (段 1 の sssd と nft と Caddyfile の `X-Rag-Proxy`、段 7 の Collabora の許可リスト、段 10 の共同編集と `vendor/yrs` を含むビルド、段 11 の `NETRON_CONTENT_SECURITY_POLICY` と Worker など)。
- 運用メモ: 新しい秘密 `FS_SHARE_COOKIE_SECRET` は次回セットアップで自動生成される。
  それまでは共有 / 公開ページのパスワード Cookie がバックエンド再起動で失効する (WARN ログで通知)。

---

## 仕様として確定した制限 (問題としては扱わない)

- 管理者が作った共有リンク・公開ページは、管理者の権限で動く (SE-23、2026-10-12 の所有者の判断)。範囲の中で他の利用者が非公開にした子孫が匿名の訪問者に届くことも、書き込み可の共有で消せることも、受け入れる ([security-review-2026-10-12.md](../done/security-review-2026-10-12.md))。
- `RENAME_EXCHANGE` / `RENAME_WHITEOUT` は `EINVAL`。
- `setlk(F_OFD_SETLKW)` はヘルパースレッドで待つ。待機中に呼び出し側が死んでも、ロックが
  空くまでスレッドは残る (取得後すぐ解放される)。
- FUSE 監査キュー (65536 件) が溢れた分はドロップして計数・警告する。
- FUSE 書き込み中のサイズは 1 秒間隔でしか inode 行に反映されない (getattr / lookup /
  flush / fsync / release では強制反映、書いた後に止まったハンドルは見回りが 0.5 秒ごとに書く)。
  Web の一覧表示だけ最大 1.5 秒ほど遅れる (PA-129)。
- ディレクトリ移動・同名移動では RAG を再インデックスしない (`rag_repath` で名前とパスだけ直す)。
- 文字起こしと動画フレームキャプションは blob 単位で RDB に持ち、保存時の (size, mtime) を
  指紋として付ける。再インデックスでは指紋が現在の inode と一致するときだけ再利用し、
  一致しなければ GPU 段をやり直す。size も mtime も変えない上書きは検出できない
  (rsync と同じ割り切り。FUSE 経由の書き込みは必ず mtime を更新する)。

### VFS の回帰確認 (dev、修正前は 100% 失敗 / 22 回目で EIO だったもの)

```bash
cd /mnt/rag && rm -rf _t && mkdir _t && cd _t && git init -q repo \
  && (cd repo && touch a && git add . && git -c user.email=t@t -c user.name=t commit -qm i) \
  && git clone -q /mnt/rag/_t/repo c1 && echo "clone OK"
python3 - <<'PY'
import os, time
lat = []; eio = 0
for i in range(300):
    p = f"f{i}"; open(p, "wb").write(b"x")
    t = time.perf_counter()
    try: os.unlink(p)
    except OSError: eio += 1; continue
    lat.append((time.perf_counter() - t) * 1000)
lat.sort(); print(f"eio={eio} p99={lat[int(len(lat)*0.99)-1]:.2f}ms")
PY
cd / && rm -rf /mnt/rag/_t
```

---

## 問題ではないと判断したもの

読んで確認したうえで、指摘しないもの。

- **ai-worker のブロッキング処理** — `asyncio.to_thread` で正しくオフロードされている。
- **`stores/db.rs` の writer 設計** — `BEGIN IMMEDIATE` 統一と `WRITER_BUSY_TIMEOUT` (500ms) の
  根拠がコメントで明示されていて、判断が追える。
- **スキーマ設計そのもの** — `dir_entries` 単一正・`inode_paths` / `inode_visibility` の
  マテリアライズは筋がよい。
- **`public/emulatorjs` 296MB など** — git 管理外で GitHub Releases 配布
  (`scripts/web-assets-dist.sh`)。意図どおり。
- **W-1 FUSE のメタデータ問い合わせ / W-24 FsEvent の受け手ごとの `get_inode`** (2026-10-05 に測って閉じた) —
  `get_inode` は 1 回 15.7 µs、`get_path` は 6.1 µs (release、10 万 inode の一時 DB で 2 万回の平均)。
  `FileCreated` 1 件で受け手 7 本が引き直しても約 0.12 ms で、各ワーカーの実作業 (サムネイル・索引) に比べて小さい。
  dev の FUSE の `lstat` は、属性の TTL (1 秒) が切れた後で 1 回 49〜79 µs、TTL の中で約 4 µs (自分で作って消した 500 ファイル)。
  inode のキャッシュで削れるのは切れた後の 3 分の 1 ほどで、書き込みの経路のどれかが無効化を漏らすと古い ACL を返す。
  カーネルのキャッシュの能動的な無効化で TTL を上げる案は、認証ありの構成では非公開の inode を TTL 0 で返す (PA-132) ので、
  効くのは公開のファイルと無認証の構成だけで、`inval_entry` のデッドロックの危険と釣り合わない。
  `git status` のような同じ木の繰り返しの `stat` が遅いという実害が出たら、そのときに測り直す。

---

## 着手順の提案

1. **[4] 長く握る書き込み** — `database.writer_hold` が取った行ごとの最大を出すようになったので、
   残りの 3 つ (FTS5・顔と CLIP の結果の反映・監査ログ) を 1 つずつ直し、同じ再インデックスで測り直せる。

CI は既にあるので ([ci.yml](../../../../.github/workflows/ci.yml))、上の作業はそのまま
`cargo test` / `pnpm test` / registry 検査に載る。
