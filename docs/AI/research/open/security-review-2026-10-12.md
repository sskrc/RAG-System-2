# セキュリティの精査 (2026-10-12)

main の 15fb0d8b を、セキュリティの観点でもう一度読んだ。4 回目の精査になる。
前回の精査 ([security-review-2026-10-10.md](../done/security-review-2026-10-10.md)、SD-1〜SD-95) の修正は、SD-46 を除いて全部入っている。
今回は cloudflare/security-audit-skill の手順 (profile は standard) で進めた。網羅の単位を台帳に書き、単位ごとに探索役が候補を出し、別の検証役が確かめ、残った記録をさらに別の確認役が確かめ直す。
どれも静的な読みと、ネットワークの無いサンドボックスでの部分的な再現だけで、dev やブラウザでは動かしていない。

**この実行は一部未完了である。** 網羅の点検役は 6 回とも新しい範囲を挙げ、利用者の求めで 6 回目 (c6) の後に打ち切った。c6 が挙げた範囲は探索していない (「見ていない範囲」)。閉じる前の最後の点検も回していないので、網羅が尽くされたとは言えない。

ID (`SE-n`) は振り直さない。直したら本文から消し、要約はコミットメッセージに残す (SD・SC・SR・PA と同じ規約)。
この文書は調査で、直し方は書いていない。各記録の直し方の案と、確かめ方の全文は、実行の出力 (`~/security-audit-skill/RAG-System-2/run-1/` の REPORT.md・FINDINGS-DETAIL.md・NEEDS-VALIDATION.md・findings.json) にある。リポジトリの外なので、方針を立てるときはそこから引く。

> 修正の方針と進捗は [security-review-fixes-2026-10-12.md](../../plan/open/security-review-fixes-2026-10-12.md)。**SE-23 は行わない** (管理者の共有は管理者の権限で動くのが仕様。2026-10-12 の所有者の判断)。

## 件数

| 区分 | 件数 | 内容 |
| --- | --- | --- |
| critical | 0 | — |
| high | 0 | — |
| medium | 3 | 確定。人物の名前の可視性、書き込みの共有とハードリンク、チャットの Mermaid の外部画像 |
| low | 8 | 確定。共有とパスの漏れ、Samba の passdb、資材の参照、ビューアの解析 3 件 (EAGLE・KiCad・VCD) |
| 要確認 | 68 | needs_validation。深刻度は付けていない |

未修正は 79 件。ほかに、反証したもの 2 件と、検証できなかった候補 1 件がある (末尾の節)。

確定は、サンドボックスで判定の式・SQL・ビューアの解析関数を動かして、起きることを観測したものだけ。
手掛かり (needs_validation) は深刻度を付けていない。ソースでは欠陥と読めるが、決め手が手元の外 (Rust の実行・配備の設定・ブラウザ・上流の挙動) にあるもの。
ほかに、探索役と検証役の出力がどちらも安全判定で止まった候補が 1 件あり、検証していない (末尾の「検証できなかった候補」)。

## くり返し出た型

これまでの 3 回の精査 (SR・SC・SD) で直した箇所は、見た範囲ではおおむね保たれていた。今回見つかったものの多くは、それらの修正の「横の経路」である。同じ不変条件が別の入口・別の書き方の入力・別の配置では成り立っていない、という形をしている。確定した所見は 11 件 (medium 3・low 8) で、high と critical は無い。low のうち 3 件は、共有されたファイルを開いた閲覧者のタブを止めるビューアの解析 (VCD のビット幅、KiCad の銅箔層、EAGLE のシンボルの解決) である。ただし、needs_validation の手掛かりの上位には、配備の事実しだいで重くなるものがある。共通の型は次の 6 つ。

1. **名前を NSS に引き直して uid を決め、往復を確かめない。** OIDC のログイン (SE-12) と WebDAV の Basic ログイン (SE-13) が、IdP で証明した利用者ではなく、SSSD が名前から返す利用者の uid を使う。範囲の確認 (SR-8) だけでは、ディレクトリの中の別の利用者への食い違いを止めない。
2. **同じ機械の上のサービスの uid を、ループバックのポートで区別していない。** 無認証になれる構成では、どのサービスの uid からもバックエンドに管理者として届く (SE-14)。AI ワーカーは、バックエンドのポートで答えた相手の設定を全部採る (SE-15)。埋め込みサーバーは解析器と同じ uid で動き、止められて成り代わられうる (SE-38)。乗っ取られたパーサを前提にする脅威は、セットアップ自身が置いたものである。GPU のノードはセットアップが誰でも開ける形 (0666) で付けるので、GPU を使わない変換器も (SE-40)、stdio の MCP サーバーも (SE-41)、AI サービスと共有する GPU とドライバに届く。Collabora も、公開側の拒否表は Caddy が整えた後のパスにしか効かず (SE-52)、文書の中身が指す取得先とコンテナの出口は絞られていない (SE-53)。
3. **公開共有の境界がハードリンクと名前の無い inode で崩れる。** 削除・改名 (SE-2)・パスの表示 (SE-6)・写真の絞り込み (SE-5)・写真の範囲 (SE-24) が、inode を先に引き、その inode の別の名前や「名前が無い」状態を共有の中と取り違える。共有の外でも、FUSE・Web・WebDAV・AI チャットの削除と移動は、認可した ino ではなく名前で子を外す (SE-19)。認可と実行の間に名前が別の ino に替われば、確かめていないものを外す。同じ「確かめた後に変わる」型で、Web・WebDAV・AI チャットの丸ごと削除は、認可の後に配下へ入ったエントリを確かめずに消す (SE-20)。FUSE・SMB の rmdir は、空の確認の後に入ったエントリを外部キーの連鎖で名前ごと失わせ、次の起動でブロブまで消す (SE-21)。fs バックエンドの合成 uuid はバックエンドを区別しないので、uuid だけを鍵にする共同編集のセッションが、権限の違う別の fs バックエンドのファイルと結び付きうる (SE-22)。作成者が管理者なら、共有と公開ページの範囲の判定そのものが管理者の素通しで通り、他の利用者が非公開にした子孫まで匿名の訪問者に届く (SE-23。管理者に何を許すかは所有者の判断が要る)。同じ型で、管理者のフォルダ写真共有の SSE には、写真に紐づかない人物の変更が流れる (SE-37)。
4. **共有・公開ページ・ログイン済みの応答にキャッシュ指示が無い** (SE-25〜27)。前段にキャッシュする CDN を置かなければ表に出ないが、置いた瞬間に利用者をまたぐ。
5. **パーサと復号器が、入力の長さでなく宣言された件数で確保する。** 7z (SE-65・SE-66)・Yjs (SE-63)・AI 編集の照合 (SE-67) で、root のバックエンド全体 (Web・WebDAV・FUSE) の可用性に響く。Yjs の更新の統合 (SE-64) も、作業量の上限なしに共有の tokio ワーカーの上でセッションのロックを持ったまま走る。フォルダの深さも、移動とコピーではパス長の上限 (SD-12) を通らないので上限が無く、木を 1 段 1 フレームの再帰で辿る 5 つの関数がスタックを使い切れば、FUSE と SMB を含むプロセスごと落ち、起動時の写真の走査で落ち続けうる (SE-54)。写真の検索は検索語の長さに上限が無く、公開共有の匿名の訪問者からも、字幕の照合の手間を語の数に比例して増やせる (SE-55)。写真のインデックスは、AI サービスを落とす入力の試行回数を返してしまうので、SR-35 の上限が効かずに約 60 秒ごとに再配達される (SE-56)。空き容量の下限 (SC-40) はハンドラごとに書かれていて、チャットの音声・動画の受け取り (SE-58) と、サーバー側のコピー・変換・高解像度化・yt-dlp の出力 (SE-59) を通らない。公開フォルダ写真共有の SSE は、作成者本人のストリームの枠を使う (SE-57)。ブラウザのビューアでも、SD-31〜39 の予算が届いていない形が残る (SE-70〜73 と、確定した 3 件)。Netron は PA-193 の直しが 3 か所の innerHTML に届いていない (SE-47)。
6. **相手の本文の大きさに上限を掛ける不変条件 (SD-23・SD-28) が、AI の応答の読みの一部で成り立っていない。** common/http.rs は「AI ノードや LLM の送るものを読む所はすべて上限付きの部品を通す」と定めている。しかし root のバックエンドの非ストリームの読み (SE-60)・Ollama の pull の進捗ストリーム (SE-61)・索引ワーカーの OCR などの読み (SE-62) は、reqwest の bytes()/json()/text() か自前の行バッファのまま残る。新しく境界をまたぐのは、別ノードの AI ノードか、ノード間の平文 HTTP の途中にいる側に限られる。

どれも、修正の筋はソースの上で特定できている (実行の出力の各記録の修正案を参照)。

## 進め方

- 対象はリポジトリ全体。`git archive` で取り出した読み取り専用のスナップショットだけを読んだ。
- 網羅の単位は 90 (入口 × 境界 × 攻撃の型)。探索の波は 6 回で、探索役は延べ約 90、候補の検証役は約 100、記録の確認役は約 90、網羅の点検役は 9 (止まって出し直した分を含む)。
- 対象のコードを動かしたのは、ネットワークを切り、環境変数を空にし、書ける場所を tmpfs に限ったサンドボックス (bwrap + systemd-run + prlimit) の中だけ。Python と node (vitest) で、SQL・判定式・フロントエンドのパーサを動かした。稼働中の dev・LXD コンテナ・サービス・ソケットには触れていない。
- Rust のビルドとテストはしていない (cargo を承認しておらず、オフラインの lock も解けない)。ブラウザでの観測もしていない (サンドボックスにブラウザを足す変更は権限の判定で拒まれた)。
- 過去の精査の記録 (PA・SR・SC・SD・AR と remaining.md) は既知の項目として渡した。変わらず見つけ直したものは記録にしていない。
- 記録の確認役が中身を実質的に変える置き換えを出したときは、さらに別の確認役が再現し直してから採った。

## critical

無し。

## high

無し。

## medium

確定した所見。手元のサンドボックスで、判定の式や SQL・解析関数を動かして観測した。深刻度は配備の事実を仮定しない範囲で付けた。

### SE-1 顔クラスタの統合・付け替えで最後のクラスタを失った人物の名前と別名が、写真の権限の無い全利用者に見える

- 場所: `apps/backend-rs/src/api/photos/people.rs:7` → `apps/backend-rs/src/api/photos/people.rs:16`
- 届く主体: 利用者 1000 (2000 の写真への権限なし・管理者でない) が、2000 の顔の整理の後に人物の一覧を開くだけで、2000 の非公開の写真に付けられた人物の表示名と別名、その人物を含むグループの名前を読める。1000 は何も書かない。
- 根本原因: 人物の読み取りの規則が『cluster_ids が空 = 全員に見える』で、その前提 (作られたばかりの空の人物だけが空になる) をストアが守らない。クラスタのリンクを外す 3 つのストア操作 (merge_clusters の INSERT OR IGNORE + DELETE、assign_cluster_to_person と replace_person_clusters の DELETE ... person_id != ?) は、リンクを失った前の人物を削除も非公開化もしない。人物の公開範囲が、作成者 (photo_people.created_by) ではなく『いま付いているクラスタの本数』だけで決まるので、0 本に落ちた瞬間に全員へ開く。書き込み側 (person_writable, visibility.rs:481-489) はクラスタの無い人物を作成者と管理者に限っており、読み取り側だけがこの区別を持たない。
- 観測した結果: 前: uid 1000 の人物一覧は [(4, 'Shell Dummy', '[]')] だけ (はじめから空の人物)、グループは無し。
- 影響: 他人の非公開の写真に付けた人物の表示名・別名 (実名・続柄になりやすい) と、その人物を含むグループの名前・説明が、写真の権限の無い全利用者に出る。写真・顔画像・件数は出ない (people_as_seen_by が数え直す)。同じ種類の漏れ (PA-55) と同じ程度。人物を消す API が無いので、所有者が気付いても削除では閉じられない。

### SE-2 書き込みの共有からの削除・改名が、ハードリンクの共有の外の名前に働く

- 場所: `apps/backend-rs/src/api/shares.rs:2170` → `apps/backend-rs/src/api/files.rs:4032`
- 届く主体: 書き込み可の公開共有のリンクを持つ訪問者。共有の中で見える名前を path で指すだけで、共有の外の名前を知る必要は無い。
- 根本原因: share_scope::resolve_inode の (None, path) 分岐 (shares.rs:1482 → resolve_shared_inode) が確かめるのは、inode が共有の中の名前で届くことだけである。返す Inode の parent_id / name は SqliteMetadataStore::load_inodes が dir_entries から ORDER BY parent_ino, name LIMIT 1 で選んだ最初の名前で、walk が通った (親, 名前) ではない (metadata_store_sqlite.rs:360-363。webdav.rs:837 のコメントも「parent_id / name hold only the first」と書いている)。delete_public_share_path / rename_public_share_path はその inode の id だけを files::delete_file / files::rename_file に渡す。両者は get_inode を引き直し、inode.parent_id / inode.name に対して authorize_unlink と delete_name (unlink_child) / rename_entry を行う。そのため、共有の範囲を確かめた名前と実際に変える名前が別のものになる。
- 観測した結果: agents/v03/artifacts/share-hardlink-first-name-1.txt に記録した。
- 影響: 共有の受け手 (アカウント無し) が、共有の範囲を越えて作成者の共有していないフォルダの名前を消し、訪問者の決めた名前に変えられる。2 回目の削除では中身ごと消せる (例: 元の git リポジトリの objects が壊れる)。対象は共有の中にも名前を持つファイルに限られ、読み取りの範囲は広がらない。

### SE-3 AI チャットの Mermaid 図は、画像の方針 (isChatImageSrc) より先に mermaid 自身が外部の画像を読み込ませる

- 場所: `apps/frontend-web/src/components/AIChat/AIChat.tsx:2564` → `apps/frontend-web/src/components/Markdown/GrowiMarkdownPreview.tsx:416`
- 届く主体: 被害者のファイルにもセッションにも触れられない第三者。被害者のチャットが読む検索結果・MCP の応答・文書に、図を書かせる指示を置ける。得たいのは、被害者の会話と、モデルが被害者の権限で読んだファイルの中身。
- 根本原因: MermaidDiagram (GrowiMarkdownPreview.tsx:387-445) は、信頼できない図の本文を、アプリ自身の document と window で動く mermaid.render() に渡す (:416)。画像の方針は、render の戻り値 result.svg に掛ける withoutDisallowedSvgResources (GrowiMarkdownPreview.tsx:422、imagePolicy.ts:48) にしか無い。mermaid がレイアウト中に行う new Image().src への代入と、document.body の作業用の SVG への <image href> の追加は、その前に起きる。つまり方針は、取得を起こす操作より後ろに置かれている。SC-67 の修正は「Mermaid の SVG がアプリの DOM に入る」ことだけを穴と見ており、描画中の取得を見ていない。
- 観測した結果: isChatImageSrc("https://dummy.invalid/p.png?q=marker-v26") = false。
- 影響: 被害者のクリックも確認待ちも通らずに、会話やモデルが被害者の権限で読んだファイルの中身が、URL に載る分だけ第三者のサーバーへ出る。開き直すたびに繰り返される。書き込みや権限の取得は伴わない。SR-6 で塞いだのと同じ流出で、その修正を Mermaid の経路で迂回する。

## low

確定した所見。手元のサンドボックスで、判定の式や SQL・解析関数を動かして観測した。深刻度は配備の事実を仮定しない範囲で付けた。

### SE-4 直接見えるフォルダの大きさが、呼び手に見えない子孫ファイルの合計を含んで返る

- 場所: `apps/backend-rs/src/api/files.rs:1988` → `apps/backend-rs/src/stores/metadata_store_sqlite.rs:1586`
- 届く主体: フォルダ /F を ACL の Read で共有された一般利用者 (ダミー uid 1002)。/F の一覧には見える子しか出ないが、/F (と既定のルート) の size から、見えないファイルの総量とその増減を差し引きで知る。所有者はダミー uid 1001、無関係な利用者はダミー uid 1003。
- 根本原因: inode_for_viewer (files.rs:98-106) は seen_only_through_descendants (util.rs:219-227) が偽、つまり呼び手が管理者・所有者・ACL (uid か '*') の Read で直接見えるときに inode_for_response をそのまま返す。inode_for_response (files.rs:82-91) は needs_recursive_size (オブジェクトストレージのディレクトリ、files.rs:109-113) なら size を recursive_sizes の値で置き換え、recursive_sizes (files.rs:129-168) は uid を受け取らず ino だけを鍵にした全利用者共通のキャッシュを経て metadata.get_recursive_sizes を呼ぶ。get_recursive_sizes の SQL (metadata_store_sqlite.rs:1586-1597) は dir_entries の再帰 CTE で全子孫を集め kind != 1 の inodes.size を合計するだけで、所有者・acls・'*' の可視の条件を持たない。ルーティングストア (routing_metadata_store.rs:1097-) もそのまま下のストアへ委ねる。
- 観測した結果: R2: /F の部分木合計 1005、ルートの合計 8005。
- 影響: 漏れるのは見えないファイルの合計の大きさとその増減の時刻 (集計値) で、名前・件数・中身は漏れない。

### SE-5 公開共有の写真の絞り込み (q・place・dir_prefix・語の検索) が共有より上のフォルダ名に当たり、応答で隠している絶対パスを当否で知られる

- 場所: `apps/backend-rs/src/api/shares.rs:2945` → `apps/backend-rs/src/api/shares.rs:3003`
- 届く主体: 共有のリンクだけを持つ匿名の訪問者。訪問者に見えるのは共有の名前 (trip) と共有内の相対パス (/beach.jpg) だけで、作成者の上のフォルダ (/alice/secret-project) は見えない前提。
- 根本原因: 公開共有の写真のルートは、絶対パスを隠す処理を応答の書き換え (public_photo_asset_response / share_relative_photo_path) だけで行い、訪問者の入力を受ける q・place・dir_prefix(es)・語の照合は所有者用の list_assets / search_fts をそのまま使う。照合の対象が絶対の photo_asset_view.virtual_path (inode_paths の MIN(path)) と、親フォルダ 2 段の名前を含む FTS 文書なので、出力から消した情報が入力側の当否として残る。
- 観測した結果: 訪問者に返る virtual_path は '/beach.jpg'。
- 影響: 漏れるのは共有より上 (アルバムでは各写真) のフォルダのパス名 (アカウント名・案件名など) だけで、ファイルの中身や範囲外の写真そのものは返らない

### SE-6 ハードリンクされたファイルを公開共有で開くと、AI レポートの path と選択 ZIP の項目名に共有外のフォルダの絶対パスが出る

- 場所: `apps/backend-rs/src/api/shares.rs:4487` → `apps/backend-rs/src/api/ai.rs:1313`
- 届く主体: 公開共有のリンクを渡された匿名の訪問者。共有の外のフォルダ構成を知る立場にない
- 根本原因: share_relative_path は、訪問者がたどった名前でもなく、共有ルートの下にある名前でもなく、get_full_path (inode_paths の `ORDER BY path LIMIT 1`) で inode のパスを 1 本だけ引く。それが共有ルートの接頭辞に合わないとき、エラーにせず絶対パスを返す (shares.rs:4323)。共有の包含判定は別の基準で行う。path 指定なら lookup、uuid 指定なら load_inodes の `ORDER BY d.parent_ino, d.name LIMIT 1` で選んだ親である。そのためハードリンクでは、共有内と判定した名前と表示に使うパスが別の名前を指す。
- 観測した結果: control: share_relative_path -> 'report.pdf', report path '/report.pdf' / owner link (/alice/a-archive, ino 4 > 3): inode_paths ['/alice/a-archive/report.pdf', '/alice/shared/report.pdf'], parent_id 3, get_path /alice/a-archive/report.pdf, ?path=report.pdf -> ino 5, ensure_under_share_root True, share_relative_path -> 'alice/a-archive/report.pdf', report path '/alice/a-archive/report.pdf', inode.…
- 影響: 漏れるのは共有外のフォルダ名とファイル名 (他のユーザーがリンクを作った場合はその人のフォルダ名) だけで、中身は漏れない。SR-72 で隠すと決めた情報の範囲にとどまる

### SE-7 Samba の passdb の掃除 (SD-41) は pdbedit が名前から引き直した uid 列で行を選ぶため、IdP から去った利用者の行 (uid 列が 4294967295) はどの経路でも消えず、古い NT ハッシュが残り続ける

- 場所: `apps/backend-rs/src/api/mod.rs:1685` → `apps/backend-rs/src/api/smb.rs:438`
- 届く主体: 去る前のパスワード (盗まれたものを含む) を知っている者。管理者は IdP でアカウントを無効化 (または削除) し、掃除と強制ログアウトで passdb の行も消えたと考え、後で戻すか同じ名前で作り直す。
- 根本原因: passdb の行を `pdbedit -L -w` の uid 列で選んでいるが、uid 列は保存された値ではなく pdbedit が名前から NSS で引き直した値で、去った利用者 (NSS が名前を引けない) では常に 4294967295 になる。purge は directory_uid_allowed で uid を絞ってから departed を求め (smb.rs:459-464)、entries_to_remove も同じ判定で先に絞る (smb.rs:364)。directory_uid_allowed_from は u32::MAX を外す (directory_accounts.rs:62)。forget_uid は uid の一致を求める (smb.rs:438)。結果として、『去った』を判定できるのは名前が引けて uid が引けない行だけで、そういう行は通常は存在しない。単体テスト (smb.rs:537) は作り物の uid (10_004) の行で『去った』を確かめ、実物の passdb のテスト (smb.rs:565) は NSS に居る利用者だけを使うので、実際の出力の形 (4294967295) を確かめていない。
- 観測した結果: 状態 A (名前が引ける): 'sbx:1000:...:[U ]:LCT-6ACB713E:'、forget_uid(1000) は ['sbx'] を選び、purge は LCT+31 日で『30 日』の枝で選ぶ。
- 影響: 去る前のパスワード (盗まれたものを含む) で、戻った (または同じ名前で作り直した別の) アカウントとして SMB に入れる。期間は LCT から 30 日までで既知の残り (SD-41 の 30 日) と同じ上限だが、SD-41 が約束した『去った・強制ログアウトで消す』は効かない。去っている間の SMB は smbd が名前を引けないので通らない。

### SE-8 base の無い createAssetResolver が正規化前の参照をそのまま返し、gzip 内 Markdown のプレビューで生 HTML の <img> が別オリジンの画像を取得する

- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/GzipPreview.tsx:77` → `apps/frontend-web/src/components/FileExplorer/Viewers/Common/siblings.ts:183`
- 届く主体: 閲覧者が開く .md.gz の作成者として、プレビューの参照解決が別オリジンを返すかを、resolver 関数と実際の Markdown パイプライン (rehypeRaw + sanitizeSchema + urlTransform) の描画だけで確かめた。ネットワークへの取得は行っていない
- 根本原因: siblings.ts:183 の `if (!baseFileUuid) return requested;` が、正規化した結果 (relative) ではなく生の参照を返す。外部 URL を止める判定 (siblings.ts:110-111 と isUsableAsIs) は、\ を / に直す前 (siblings.ts:114) の生の文字列に対して行い、'//' 始まりしか見ない。そのため '/\host' や '\\host' は正規化で 'host/...' という相対パスになり (siblings.ts:114, 123)、null にならない。base があれば buildRelativeAssetUrl が同一オリジンの API URL にするが (fileUrls.ts:35-49)、base が無いと、ブラウザには別ホストに見える元の形のまま呼び出し元に返る。
- 観測した結果: base 無し: '/\other.test/a.png' と '\\other.test\a.png' が入力のまま返り、host は other.test。
- 影響: 起きるのは作成者が決めた URL への画像の GET だけで、閲覧者のデータや共有トークンは乗らない (Referer はオリジンだけ)。閲覧の事実・IP・UA が漏れ、閉じたネットワークの外向きを塞ぐ方針 (siblings.ts:162-165) を破る

### SE-9 EAGLE 回路図の読み込みで、symbolResolver が (deviceset・device・gate) の鍵ごとに同じ symbol の図形を作り直して保持し、記憶に無い鍵ごとに devicesets・gates・device の connects を頭から走査する。どれにも上限が無く、主スレッドの時間と保持するメモリがファイルの大きさの 2 乗で伸びる

- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EdaSchematicPreview.tsx:48` → `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/eagleXml.ts:734`
- 届く主体: 共有フォルダに書ける利用者、または公開共有リンクを渡せる利用者が置いた回路図を、別の利用者が SPA のプレビューで開く場面。検証はブラウザを使わず、同じ解析関数を node で動かして測った。
- 根本原因: symbolResolver は、devicesets・gates・symbols・devices の名前の索引も、device の connects をゲート名で引く索引も持たず、記憶に無い鍵ごとに子の配列を全部ふるい分けて線形に探す。さらに、新しい鍵ごとに symbol の図形の完全な写しを作って保持する。どれにも ExpansionBudget などの予算が無い。鍵の数・名前の数・connects の数・symbol の大きさはどれもファイルが決めるので、読み込みの時間とメモリは (鍵の数 × 名前の数)、(鍵の数 × connects の数)、(鍵の数 × symbol の点の数) になる。
- 観測した結果: 元のコード (agents/f77/artifacts/eagle-resolver-f77-1.txt と、独立に作り直した agents/f77b/artifacts/eagle-orig-f77b-1.txt): 形 A は 33 KB → 鍵 300・点 90,000・保持 2.5 MB・33 ms、66 KB → 360,000 点・6.9〜7.1 MB・57〜100 ms、132 KB → 1,440,000 点・30.1〜30.2 MB・205〜229 ms、266〜270 KB → 5,760,000 点・133.4〜133.5 MB・819〜855 ms。
- 影響: 影響は開いた閲覧者のタブ 1 つの主スレッドとメモリに限られる (2.1 MB で約 20 秒占有、266 KB で 133 MB を保持し、ファイルが 2 倍になると約 4 倍)。サーバーや他の利用者のデータには及ばない。タブを閉じれば戻る。

### SE-10 KiCad 基板の銅箔層の一覧に上限が無く、`*.Cu` の展開で図形ごとに (層数)^2 の重複除去と層数倍の格納が主スレッドで走る

- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EcadPreview.tsx:164` → `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/kicadPcb.ts:199`
- 届く主体: 共有フォルダか公開共有に置かれた .kicad_pcb を、他の利用者がプレビューで開く。解析は主スレッドで同期的に走るので、その間タブは応答しない。
- 根本原因: kicadPcb.ts の parsePCB が、ファイルの宣言する銅箔層の数に上限を設けずに P.cu を作る (:244)。expandLayers はその一覧を図形ごとに展開し、配列の indexOf で重複を除く (:191, :199)。このため、ファイルが決める層数が図形ごとの 2 乗の仕事と層数倍の格納に直接なる。
- 観測した結果: parsePCB の時間は、98.6 KB のダミー (銅箔層 4000、`*.Cu` の線 80 本) で 1129.7 ms、格納 320,000。
- 影響: 影響は開いた閲覧者のタブの主スレッドが一時的に止まることに限られる。サーバーや他のタブへの影響、データの読み書きは無い。タブを閉じれば戻る。ただし、ファイルが残る限り開くたびに再び起きる。98.6 KB で約 1.1 秒、時間は図形数に線形、層数に 2 乗以上で伸びる (node での測定)。

### SE-11 VCD の `$var` のビット幅に上限が無い。値のラベルを書式化するたびに、幅に比例した文字列とループが主スレッドで走る

- 場所: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/VcdPreview.tsx:93` → `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/vcd/vcdFormat.ts:66`
- 届く主体: 共有フォルダや公開共有に .vcd を置ける利用者。閲覧者のタブの主スレッドを、表示のたびに長く止める
- 根本原因: ファイルが宣言するビット幅を検査せずに保持し、表示用の文字列の長さとループ回数にそのまま使っている。書式化の結果を表示に必要な長さで切っていない (表示できるのは画面幅ぶんの文字だけ)。
- 観測した結果: parseVcd の width は宣言どおり (10 万、100 万、400 万)。
- 影響: 影響は開いた人のタブの主スレッドに限られる。1 KB のファイルで 1 フレームの JS が約 1.1 秒かかり、幅と表示区間の数に比例して増える。タブを閉じれば戻り、サーバーや他人のデータには及ばない。同じ族の SD-85 も low とされている

## 要確認

深刻度は付けていない。ソースの上では欠陥と読めるが、決め手が手元の外 (Rust の実行・配備の設定・ブラウザ・上流の挙動) にあるもの。優先度の高い順に並べた。
確かめ方の全文は実行の出力の `NEEDS-VALIDATION.md` (同じ順の N 番号) にある。

### SE-12 OIDC ログインの名前→uid の対応が sssd の「名前@ドメイン」の分解を通り、別の利用者 (管理者を含む) の uid でセッションが発行されうる

- 領域: 認証・身元
- 経路: `apps/backend-rs/src/api/auth.rs:963` → `apps/backend-rs/src/api/mod.rs:125`
- 根: host_uid_for_login (apps/backend-rs/src/api/auth.rs:549-569) が、NSS の名前解決の結果を利用者の一意の識別子として扱い、返ってきた pw_name と要求した名前の完全一致を確かめない。
- 決め手 (手元で確かめられなかったこと):
  - Authentik で管理者でない者が '<相手の名前>@<SSSD_DOMAIN>' という username を持てるか (System の設定の利用者によるユーザー名の変更、ブランドの登録フロー、外部ソースからの username の写し、RBAC で委任された利用者の作成・変更) は、リポジトリから見えない。
  - コンテナ (LXD_IMAGE=ubuntu:26.04) の sssd が、use_fully_qualified_names = False・re_expression 未設定の ldap ドメインで getpwnam('<name>@authentik') に <name> の passwd を返すことは、ホストの sssd 2.9.4 の man page の既定からの推論であり、稼働中の NSS では確かめていない。
  - Rust の実行 (cargo build/test) はこの実行で承認されておらず、host_uid_for_login と authenticate_with_ldap を実際の NSS に対して呼べない

### SE-13 WebDAV Basic ログインと SMB パスワード同期が、LDAP bind で証明した利用者と、NSS (SSSD) と smbpasswd が名前から解決するアカウントを突き合わせていない

- 領域: 認証・身元
- 経路: `apps/backend-rs/src/api/mod.rs:1678` → `apps/backend-rs/src/api/smb.rs:97`
- 根: ログインの結果を、bind で証明した directory の項目 (その uidNumber、または bind した接続での自分自身の検索の結果) に結び付けていない。
- 決め手 (手元で確かめられなかったこと):
  - Authentik 2026.5.2 の配備で、下位の directory 利用者が、bind の cn として通る値を `<別の利用者の名前>@<SSSD_DOMAIN>` の形にできるかはリポジトリから分からない。
  - LDAP アウトポストの direct bind が cn の値を default-authentication-flow の識別ステージに渡したとき、どの利用者を特定するか (user_fields に email を含むか、case_insensitive_matching、同じ値に複数が一致したときの選び方) は Authentik の版と設定に依存し、ソースからは見えない
  - 配備されるコンテナの sssd が、use_fully_qualified_names = False で re_expression 未設定のとき、getpwnam("<x>@<SSSD_DOMAIN>") や大文字小文字・前後の空白の違う名前に対してどの項目を返すかは、実際の sssd で確かめる必要がある (手元のホストの sssd 2.9.4 の sssd.conf(5) は既定の re_expression を `^((?P<name>.+)@(?P<domain>[^@]*)|(?P<name>[^@]+))$` と書くが、配備側の版と挙動は観測していない)
  - smbpasswd -a <名前> が、NSS で別の pw_name に解決される名前を受けたとき、tdbsam のどの名前の項目を作る・書き換えるか (既存の項目があるときに失敗するか) は Samba の版に依存し、ソースからは決まらない

### SE-14 無認証になれる構成で、ループバックのガードもバックエンドの無認証の分岐も、同じコンテナのサービスの uid (rag-ai・ollama・rag-mcp など) からの 127.0.0.1:3000 と Caddy のアプリの口への接続を区別せず、管理者として通す

- 領域: 同じ機械の上の分離
- 経路: `apps/backend-rs/src/api/mod.rs:415` → `apps/backend-rs/src/api/mod.rs:1657`
- 根: 無認証の構成では『バックエンドかアプリの口に届く者 = 管理者』なのに、ループバックのガードはアプリの口への入りを eth0 で落とすだけで、同じ netns のサービスの uid からの接続をバックエンドの 3000 にもアプリの 28080 にも掛けていない。
- 決め手 (手元で確かめられなかったこと):
  - Rust の auth_middleware はこの実行では動かせない (cargo のビルドは承認外) ので、資格情報も X-Rag-Proxy も無いループバックの要求が無認証の管理者になることはソースで読んだだけで、観測していない。
  - 実機で認証が切られているか (auth_enabled が false で保存されているか。
  - 前提の『サービスの uid でコードが動く』(細工ファイルによるパーサの任意コード実行、MCP サーバーの中身、dev の依存パッケージのビルドスクリプト) はこの件では示していない (これまでの精査の基準では、パーサの任意コード実行が前提の件は medium)

### SE-15 AI ワーカーは、バックエンドのポートで答えた相手に AI トークンを渡し、応答の全キーを設定に採る。env だけで決めるはずのモデルの場所と trust_remote_code まで差し替わる

- 領域: 同じ機械の上の分離
- 経路: `apps/ai-worker/ai_worker_common.py:234` → `apps/ai-worker/face_worker.py:549`
- 根: ai_worker_common.fetch_remote_config (ai_worker_common.py:221-244) が、認証していないループバックの TCP ポートの応答を制御面として信じ、キーも型も絞らずに REMOTE_CONFIG に重ねる (241 行)。
- 決め手 (手元で確かめられなかったこと):
  - AI ユニット (rag-ai) より低い信頼の uid が、コンテナのネットワーク名前空間でコードを動かせるかは配備ごとの事実で、ソースからは決まらない。
  - バックエンドのポートが空いている間 (起動の bind 前・再起動・停止・クラッシュ) に AI ワーカーの取得 (起動時・/api/ai/load・TTL 切れの後の要求) が重なるかは未観測。
  - trust_remote_code が真のときに、応答が指したモデルの場所の Python が rag-clip の中で実際に読み込まれるところは transformers・torch 入りの venv が要り、このサンドボックス (stdlib のみ) では確かめられない。
  - rag-clip から読めて別の uid が書ける場所 (ai_unit_sandbox_lines は /dev/shm を私有にせず ProtectHome も付けない) があるか、または rag-clip が Hub へ出られるかは配備の事実。

### SE-16 frame-captions の POST で保存した単位の metadata が RAG の点のペイロードの uuid・acl_principals を上書きし、書き手でない利用者の文が、書けない他人のファイルの出典として読者のチャット文脈に入る

- 領域: ファイルの権限
- 経路: `apps/backend-rs/src/api/media_meta.rs:354` → `apps/backend-rs/src/ai_chat/rag_search.rs:537`
- 根: 原因は 3 か所ある。
- 決め手 (手元で確かめられなかったこと):
  - 決定的な 3 つの挙動はソースから一意に読めるが、どれも Rust の対象コードの実行が要る: 予約キーを含む metadata の Vec<IndexUnit> への serde デシリアライズ、finalize_units の Map::insert による身元キーの上書き、score_dense_hits が点 id と食い違うペイロードの uuid を受け入れること。
  - 持続性 (運び役の削除後も点が残ること) は、Qdrant の payload フィルタと has_id の挙動に依存する。

### SE-17 共有への匿名アップロード (書き手 NOBODY_UID) の相対参照が、共有の外にある '*' (全員) の読めるファイルへ解ける

- 領域: ファイルの権限
- 経路: `apps/backend-rs/src/api/shares.rs:2247` → `apps/frontend-web/src/components/FileExplorer/Viewers/Code/TextEditor.tsx:273`
- 根: NOBODY_UID を「誰でもない」主体として相対参照の 2 人目の viewer に入れているが、API の check_visible (util.rs:191-209) は Inode::is_visible_by_owner_or_acl (= is_visible_by_owner_or_acl_as(uid, true)、inode.rs:273-286) と is_visible_via_descendants (principal IN (?2, '*')、metadata_store_sqlite.rs:1102-1107) を使い、'*' を uid を問わず効かせる。
- 決め手 (手元で確かめられなかったこと):
  - この実行では cargo build/test が承認されていないので、Rust のハンドラ get_file_relative_content を実際の MetadataStore で走らせていない。
  - 持ち出しの最後の段 (読み手がプレビューのスクリプトの実行を許したあと、埋め込まれた data: URL の中身をポップアップや遷移でフレームの外へ出すこと、PA-315) はブラウザの挙動で、ここでは動かしていない。
  - 運用で '*' (全員) の Read を使っているか、allow_write の共有リンクの対象フォルダ (や訪問者が作るサブフォルダ) が '*' から見えるか (自身か子孫に '*' の Read) は、デプロイのデータで決まりソースからは分からない。

### SE-18 FUSE / SMB の書き込みモードの open が、書かなくても「内容の最後の書き手」を置き換え、SR-12 の相対参照の作者制限が外れる

- 領域: ファイルの権限
- 経路: `apps/backend-rs/src/vfs/fuse.rs:256` → `apps/backend-rs/src/api/files.rs:1699`
- 根: 記録の契機が「内容を書いた」ではなく「書けるように開いた」になっている。
- 決め手 (手元で確かめられなかったこと):
  - Rust を実行できない (cargo のビルドは不承認で、オフラインのロックも解決できない。
  - 書かずに書き込みモードで開く操作が実際にどれだけ起きるかは、カーネル・クライアント・アプリの振る舞いで決まり、ソースだけでは決まらない。
  - 中身が外へ出るのはブラウザ側の事実で、ここでは実行していない。

### SE-19 FUSE の unlink / rename / rmdir と Web・WebDAV・AI チャットの削除・移動が、認可した ino ではなく名前で子を外し、事前に読んだ nlink で inode を番号ごと消す

- 領域: ファイルの権限
- 経路: `apps/backend-rs/src/vfs/fuse.rs:392` → `apps/backend-rs/src/stores/metadata_store_sqlite.rs:963`
- 根: 認可 (lookup → get_inode → authorize_unlink、nlink の読み取り、rmdir の空チェック) と作用 (unlink_child / rename_entry / remove_inode) が別々のトランザクションに分かれている。
- 決め手 (手元で確かめられなかったこと):
  - Rust の並行スケジュールを決定的に再現できない。
  - 別の利用者のデータに届くための名前の付け替えは、ソース上は同じ主体だけで用意できる (移動の認可は with_contents=false で、対象が見えることと親の条件だけを見て中身を見ない。
  - 窓の位置と、それを伸ばす要因 (削除対象の中身の数に比例する authorize_unlink の走査、delete_name の子ごとの書き込みトランザクション、書き込み接続の待ち) はソースで分かる。

### SE-20 再帰削除は認可時の配下スナップショットだけを確かめ、delete_name の走査が認可の後に配下へ入ったエントリを権限確認なしに消す

- 領域: ファイルの権限
- 経路: `apps/backend-rs/src/api/files.rs:3953` → `apps/backend-rs/src/api/files.rs:4091`
- 根: 削除の認可 (api/util.rs:318-361 の配下の一回きりの走査) と削除の実行 (api/files.rs:4065-4110 の再帰。
- 決め手 (手元で確かめられなかったこと):
  - cargo でのビルド・テストがこの実行では承認されておらず (オフラインのロックも解決できない)、authorize_unlink(with_contents=true) の後に rename_entry を挟んで files::delete_name を呼ぶ決定的な Rust テストを実行できていない。

### SE-21 FUSE/SMB の rmdir は空の確認と inodes 行の削除を別々のトランザクションで行う。その間に Web/WebDAV/AI チャットから入ったエントリは ON DELETE CASCADE で名前を失い、次の起動でブロブごと消える

- 領域: ファイルの権限
- 経路: `apps/backend-rs/src/vfs/fuse.rs:205` → `apps/backend-rs/src/main.rs:612`
- 根: rmdir (と delete_name のディレクトリ段) は「D は空である」という前提を、reader 接続の読み取りで確かめるだけで済ませている。
- 決め手 (手元で確かめられなかったこと):
  - 対象の Rust コード (SqliteMetadataStore / RoutingMetadataStore の readdir、rename_entry・create_linked_inode、unlink_child、remove_inode_data) をこの順序で実行する cargo test は走らせていない (この実行では cargo 不可)。
  - 実稼働での窓の幅 (dir.rs:294 の readdir から remove_inode のコミットまで) と、FUSE/SMB の rmdir と Web/WebDAV/AI の書き込みが実際に重なる頻度は観測していない (稼働中のサービスには触れない)
  - fs バックエンドで、確認後にディスク上の D に入った中身が local_fs_backend.rs:269 の remove_dir_all でその場で消えることは、ソースの読みだけで実行していない

### SE-22 fs バックエンドの合成 uuid がバックエンドを区別しないため、uuid の文字列だけをキーにする共同編集セッションの本文が、別の fs バックエンドのファイルしか読めない利用者に渡りうる

- 領域: ファイルの権限
- 経路: `apps/backend-rs/src/api/editor_collab.rs:1593` → `apps/backend-rs/src/api/editor_collab.rs:1455`
- 根: LocalFSBackend::path_to_ino / ino_to_url_uuid (local_fs_backend.rs 63-78) が、ファイルの識別子を、バックエンド番号を含まない 48 ビットの切り詰めた鍵なしハッシュで作る。
- 決め手 (手元で確かめられなかったこと):
  - この実行では Rust を動かせない (cargo のビルドは承認されておらず、サンドボックスでは rustc も使えない)。
  - 配備の設定 (FS_BACKENDS) は、ソースからは分からない。
  - 異なる 2 つの絶対パスが同じ 48 ビット値になることは、データの状態についての前提である。

### SE-23 [行わない] 管理者が作った共有リンク・公開ページは作成者の管理者の素通しで評価され、範囲の中にある他の利用者の非公開の子孫を匿名の訪問者に読ませ、書き込み可なら消させる

- **行わない** (2026-10-12、所有者の判断): 管理者の共有は管理者の権限で動くのが仕様である。範囲の中で、他の利用者が非公開にした子孫が匿名の訪問者に届くことも含めて受け入れる。
- 領域: 公開共有・キャッシュ
- 経路: `apps/backend-rs/src/api/shares.rs:3982` → `apps/backend-rs/src/api/files.rs:1718`
- 根: 共有・公開ページの範囲の判定 (shares.rs の load_public_share・resolve_shared_inode・ensure_under_share_root・ensure_share_writable_dir、pages.rs の serve_page) と、ScopedShare が X-User-ID=作成者で呼ぶ内部ハンドラ (files.rs の get_file_content_impl・delete_file・rename_file、upload.rs の authorize_replacing) が、対話用の汎用の評価関数 check_visible / check_writable / may_take_name_out に作成者の uid を渡している。
- 決め手 (手元で確かめられなかったこと):
  - この実行では cargo test が承認されておらず、サンドボックスの rustc でも crate を組めない。
  - ソースは「共有・公開ページは作成者の権限で動く」と明記する (shares.rs:126・1449、pages.rs:445、docs/sharing.md:32) が、作成者が管理者のときに管理者の素通しまで匿名の訪問者に渡すかは書いていない。

### SE-24 名前を失った共有の根で、公開共有の写真の範囲が「/」になり作成者の見える写真全体に広がる

- 領域: 公開共有・キャッシュ
- 経路: `apps/backend-rs/src/api/shares.rs:3301` → `apps/backend-rs/src/api/shares.rs:3318`
- 根: share_photo_scope_for_inode が『パスが無い』と『根 "/"』を区別せず、get_full_path の "/" (get_path の Ok(None) の代わり) と Err のときの "/{name}" を範囲としてそのまま使う。
- 決め手 (手元で確かめられなかったこと):
  - この実行では rustc/cargo が使えない (オフラインの lock が解決できず、ビルドは承認されていない)。
  - 共有したファイルが FUSE/Samba のハンドルが開いたまま削除・置き換えられる状態が実運用でどれだけ起き、orphan や fuse-removals の待ち行列にどれだけの時間残るかはデプロイの使われ方次第で、ソースからは決まらない (状態が生じること自体は def.rs:439 と def.rs:1247 のテストで決まる)

### SE-25 パスワード付き共有の応答 (info・/share の HTML・content・download・wopi-token など) に Cache-Control が無く Vary にも Cookie が入らないため、URL だけをキーにする前段の共有キャッシュがあると、解錠した訪問者の応答がパスワードを知らない訪問者に返りうる

- 領域: 公開共有・キャッシュ
- 経路: `async-setup.sh:4007` → `apps/backend-rs/src/api/files.rs:1795`
- 根: share_<token> Cookie で可否と中身が決まる応答を組み立てる箇所が、Cache-Control: private (または no-store) を付けず、Vary にも Cookie を入れない。
- 決め手 (手元で確かめられなかったこと):
  - TLS 前段のプロキシや CDN が応答を保存するか、どのキーと規則で保存するか (拡張子での既定キャッシュ、/api/v1/public/* や /share/* を保存する規則、リクエストの Cookie を見ずに保存する設定) は、リポジトリにも生成物にも無い。
  - この実行では cargo build / cargo test が承認されておらず、rustc も使えない。

### SE-26 ログイン済みの API 応答 (ファイル本文・WOPI トークンなど) に Cache-Control: private / no-store が無く、/api/fs/files/:uuid/:filename は末尾を無視するので、前段に共有キャッシュがあると利用者の私的な応答が URL だけをキーに保存されうる

- 領域: 公開共有・キャッシュ
- 経路: `async-setup.sh:4043` → `apps/backend-rs/src/api/files.rs:1795`
- 根: auth_middleware は、セッションの uid を X-User-ID に載せて next.run の応答をそのまま返す (mod.rs:1750-1753、end_streams_with_session は SSE 以外を素通しにする)。
- 決め手 (手元で確かめられなかったこと):
  - TLS を終端する前段のプロキシや CDN にキャッシュがあるか、その規則 (拡張子での既定キャッシュ、/api/* の保存、Cookie 付きの要求を保存するか、Origin 系の Vary を尊重するか・Vary 付きの応答を保存しないか) はリポジトリの外。
  - 相手が対象ファイルの uuid を知っていることが前提。
  - cargo build / cargo test がこの実行では承認されていないため、build_router を通した実際の応答ヘッダ (Cache-Control が無いこと、CorsLayer の Vary の値) は実測していない。

### SE-27 パスワード付き・期限付きの公開ページのファイル応答にキャッシュ指示が無く、前段の共有キャッシュがパスワード無しの訪問者に返しうる

- 領域: 公開共有・キャッシュ
- 経路: `apps/backend-rs/src/api/pages.rs:125` → `apps/backend-rs/src/api/pages.rs:30`
- 根: 認可の判断は、要求の Cookie (page_<slug>)・現在時刻 (expires_at)・公開と所有者の状態・fetch metadata に依存する。
- 決め手 (手元で確かめられなかったこと):
  - 前段の TLS 終端の性質は配備の事実で、ソースからは決まらない。

### SE-28 強制ログアウトで消した SMB のパスワード (SD-41) を、WebDAV の認証キャッシュ (既定 60 秒) が古いパスワードで書き戻す

- 領域: 認証・身元
- 経路: `apps/backend-rs/src/api/mod.rs:1678` → `apps/backend-rs/src/api/smb.rs:138`
- 根: SD-41 で行を消す側 (forget_user → Passdb::remove) と、書き戻す側 (WebDAV の成功 → sync_password_if_changed) の前提がずれている。
- 決め手 (手元で確かめられなかったこと):
  - Rust のハンドラと 2 つのプロセス内キャッシュ (webdav_auth_cache・sync_cache) の組み合わせは、この実行では cargo のビルドが承認されておらず (オフラインの lock も解決できない) 走らせられない。
  - 本番は root で smbpasswd -s -a を走らせるが、サンドボックスは uid 1000 で smbpasswd -a が断られた。
  - 影響は構成と時間の条件に依存し、ローカルでは観測できない: FS_SMB_ENABLED=true (既定は false)・FS_WEBDAV_AUTH_CACHE_SECONDS>0 (既定 60)・認証が有効 (無認証の dev では /dav の分岐に来ない)・AUTHENTIK_LDAP_BIND_MODE が既定の direct (cached では Authentik の側で古い bind が残りうるので、別の問題になる)・IdP でのパスワードの変更の後の強制ログアウトが、攻撃者のクライアントの最後の LDAP 照合から TTL 以内・forget_user の pdbedit…

### SE-29 SMB で読めるだけ・見えるだけの利用者が、smbd の root での再試行 (dos filetimes / store dos attributes) を通して、他人のファイルとフォルダーの時刻と DOS 属性 (user.DOSATTRIB) を FUSE の持ち主判定の外で書き換えられるおそれ

- 領域: ファイルの権限
- 経路: `async-setup.sh:3047` → `apps/backend-rs/src/vfs/attr.rs:324`
- 根: 2 つの権限モデルの食い違いが原因である。
- 決め手 (手元で確かめられなかったこと):
  - 決め手は Samba 本体の実行時の挙動で、このリポジトリにもスナップショットにも無い。
  - カーネル側の前提も実行していない。
  - 配備の Samba は、版を固定しない ubuntu:26.04 の apt パッケージである (async-setup.sh:2026)。
  - SMB は任意の機能で、FS_SMB_ENABLED の既定は false (async-setup.sh:3008)。

### SE-30 無認証モードで開いた監査ログ・タスクキューの SSE が、設定画面で認証を有効にした後も管理者の範囲のまま流れ続ける

- 領域: 認証・身元
- 経路: `apps/backend-rs/src/api/mod.rs:1630` → `apps/backend-rs/src/api/logs.rs:104`
- 根: auth_middleware の無認証分岐 (apps/backend-rs/src/api/mod.rs:1630-1672) が next.run(req) の応答をそのまま返し、SSE を認証状態に結び付ける end_streams_with_session (apps/backend-rs/src/api/auth.rs:376-399) はセッション分岐 (mod.rs:1748-1753) にしか掛かっていない。
- 決め手 (手元で確かめられなかったこと):
  - この監査では cargo のビルドとテストが承認されておらず、サンドボックスでは rustc も使えない。
  - この欠陥が現れるのは、無認証で動いている構成を再起動せずに設定画面から認証ありへ切り替えたときだけである。

### SE-31 承認した task の委任の実行 (POST /api/fs/ai/operations/execute) はセッションにも停止の旗にも結ばれず、ログアウト・強制ログアウト・去った利用者の掃除の後も子のエージェントの LLM と道具のループが利用者の uid で続き、報告をその要求の JSON の応答に返す (SD-42 の別の入口)

- 領域: AI チャット
- 経路: `apps/backend-rs/src/api/mod.rs:964` → `apps/backend-rs/src/ai_chat/subagent.rs:445`
- 根: SD-42 の止め方 (bind_turn_to_session・run_turn_bound・SessionTurnGuard による active_turns への登録) はチャットの要求の入口 (with_sse_stream) にだけ掛けられ、同じ子のエージェントのループを回す別の入口である承認した task_delegate の実行 (execute_operation → execute_pending_operation → execute_task_delegate_operation) が、セッションの結び付けも停止の旗も通らない。
- 決め手 (手元で確かめられなかったこと):
  - cargo のビルドとテストはこの実行で承認されておらず、オフラインの lock も解決できない。
  - 配備でセッションの終了後に読み取りまで続くかは LLM の行の設定に依る: 委任できる行が 2 本以上あり、カードの task の少なくとも 1 本が confirm_reads の行、別の task が confirm_reads でない行で、会話の行が confirm_reads でないこと。

### SE-32 MCP 呼び出しのカードは承認した (サーバー, ツール) に結び付かず、実行時に公開名 exposed_name を引き直すため、別のサーバーの同名ツールがカードの引数のまま動き得る

- 領域: AI チャット
- 経路: `apps/backend-rs/src/ai_chat/tools.rs:1042` → `apps/backend-rs/src/ai_chat/mcp.rs:1493`
- 根: 承認時の実行器 (McpHost::execute_operation → execute_mcp_call) が、カードに固定した target.server/target.tool と approval_key ではなく、可変な名前表 (exposed_name → McpToolMapping) を引き直して実行し、両者を照合しない。
- 決め手 (手元で確かめられなかったこと):
  - Rust ツールチェインが使えない: sbx-run 内の rustc は rustup のシムだけで「rustup could not choose a version of rustc to run」で止まり (agents/f01/artifacts/rustc-probe-f01.txt)、cargo のビルドは承認されていない。
  - std の HashMap/HashSet が load_config のたびに RandomState の鍵を替え、2 サーバーの反復順 (と allow_tools の並び、つまり config_signature) が同じプロセス内で変わることは Rust の実行時の事実で、ここでは観測していない。
  - 実害には、safe_name_with_fallback の後で同じ識別子になるサーバー名が 2 つ以上あり、同名のツールを持つか、両方が resources/prompts を出す設定が要る。

### SE-33 確認待ちの読み取り・委任のカードを承認した結果が、カードが名指しした行ではなく、続きのターンの request.model_id の行のモデルに渡る

- 領域: AI チャット
- 経路: `apps/backend-rs/src/ai_chat/runtime.rs:1544` → `apps/backend-rs/src/ai_chat/runtime.rs:197`
- 根: 承認したカードの受け手の行 (READ_TOOL_KIND の arguments.chat_model_id、TASK_DELEGATE_KIND の arguments.parent_model_id) が、結果を読む続きのターンの行に結び付いていない。
- 決め手 (手元で確かめられなかったこと):
  - 本 run では cargo のビルドとテストが承認されていない (オフラインのロックが解決できない)。
  - 実画面 (SPA と backend) で 2 つの流れを観測していない。

### SE-34 run_code の入力ファイルを別名キー (inputs / files) で渡すと、読み取りの確認カード (SR-25) が出ず、会話の has_read も立たない (SC-51 の検索カードも出ない)

- 領域: AI チャット
- 経路: `apps/backend-rs/src/ai_chat/ollama.rs:452` → `apps/backend-rs/src/ai_chat/runtime.rs:492`
- 根: モデルの引数をスキーマで正規化・検証せずにハンドラへ渡しており、ハンドラが受け付ける入力ファイルの別名キーの集合 (run_code.rs:414 と runtime.rs:777 の ["input_files", "inputs", "files"]) と、セキュリティ上の分類 reads_storage が見るキー (approval.rs:274 の input_files だけ) を別々に手で書いていて、食い違っている
- 決め手 (手元で確かめられなかったこと):
  - この実行環境では rustc が使えず cargo のビルドも承認されていない (オフラインでロックを解決できない) ため、reads_storage・tool_reads・dispatch_parent_tool を実際に動かして、別名キーの run_code でカードが作られず has_read も立たないことを観測できない。
  - 端から端までの結果 (ファイル本文が confirm_reads の行のモデルに届く、または後続の web_search がカード無しで送られる) は、run_code の Docker サンドボックスと confirm_reads の行を持つ実機構成が要り、ローカルでは観測できない

### SE-35 書き込みの共有へのアップロードは、本文の受信中に共有が削除・期限切れ・作成者の離脱・範囲の外への移動を受けても、本文の後に共有を確かめ直さず取り込む (上書きなら既存のファイルを置き換える)

- 領域: 公開共有・キャッシュ
- 経路: `apps/backend-rs/src/api/shares.rs:2247` → `apps/backend-rs/src/api/shares.rs:2412`
- 根: 共有の取り消し (行の削除・期限・共有機能の無効化・作成者の離脱) と範囲の判定 (load_public_share_record と share_scope::resolve_inode) が、本文の受信の前 (shares.rs:2257, 2292) の 1 回だけに置かれている。
- 決め手 (手元で確かめられなかったこと):
  - 決め手のハンドラの振る舞い (本文の途中で共有を消す・期限を過ぎさせる・作成者を去らせる・フォルダを範囲の外へ移した後に、201 が返りファイルができる / 上書きなら置き換わる) は Rust のハンドラを動かさないと観測できない。
  - 1 本の要求を取り消しの後までどれだけ長く開いておけるかは、前段の TLS 終端のプロキシ (と LXD の proxy device) が本文の読み取りに時間の上限を掛けるかに依る配置の事実で、ソースからは決まらない (バックエンドと生成される Caddy には上限が無い)。

### SE-36 公開共有の相対参照 (uuid+path) の解決が共有ルートの外まで歩き、歩行中のエラーの種類 (400/404) と外へ出て戻る経路の成功 (200) から、共有の外にある名前の有無と種類が分かる

- 領域: 公開共有・キャッシュ
- 経路: `apps/backend-rs/src/api/shares.rs:3982` → `apps/backend-rs/src/api/shares.rs:3996`
- 根: resolve_shared_relative (apps/backend-rs/src/api/shares.rs:1368-1400) は、共有ルートを下限にせずに resolve_relative_inode を呼び (1395)、歩行中のエラーを 1397 の `?` でそのまま返す。
- 決め手 (手元で確かめられなかったこと):
  - 決め手は Rust の実行結果だが、この回のサンドボックスの /usr/bin/rustc は既定のツールチェーンが無い rustup のプロキシで使えず、cargo build/test も承認されていない。
  - 代わりに resolve_relative_inode・ensure_under_share_root (フォルダ分岐)・resolve_shared_relative を行ごとに Python へ写し、スナップショットの該当行が一致することを確かめたうえで、seed_tree の固定データで実行した (agents/v06/artifacts/v06-share-relative-model.txt)。

### SE-37 作成者が管理者のフォルダの写真共有の SSE に、写真に紐づかない人物の変更 (SR-94) が全ライブラリの id 付きで匿名の購読者へ流れる

- 領域: 公開共有・キャッシュ
- 経路: `apps/backend-rs/src/api/shares.rs:3867` → `apps/backend-rs/src/api/photos/events.rs:97`
- 根: photo_event_relevant の、asset_id が None の PeopleChanged を共有の購読者から外す腕 (events.rs:324-334) が、scope_root の条件を `!state.is_admin_uid(uid) &&` の内側に置いている。
- 決め手 (手元で確かめられなかったこと):
  - この実行では cargo のビルドとテストが承認されておらず、サンドボックスの rustc も使えないので、photo_event_relevant(uid=管理者, scope_root あり, PeopleChanged{asset_id: None}) が true を返し、photo_event_as_seen_by と redact_photo_event_for_client を経て id が残ることを実行して観測していない (match の腕とガードの順序からのソースの追跡だけ。

### SE-38 埋め込みサーバー (rag-llama-embedding) が、利用者のファイルを解析する AI サービスと同じ rag-ai で PID の分離なしに動き、乗っ取られた解析器が止めて 127.0.0.1:6900 に成り代われる

- 領域: 同じ機械の上の分離
- 経路: `apps/ai-worker/main.py:498` → `apps/backend-rs/src/common/embedding_native.rs:297`
- 根: async-setup.sh の write_systemd_services が、全利用者の文書の本文とチャットの検索語を受け取る埋め込みサーバー (rag-llama-embedding) と、細工ファイルを解析する AI サービスに同じ ai_user_lines (User=rag-ai) を与え、ai_unit_sandbox_lines に PID の分離 (PrivatePIDs=yes) が無い。
- 決め手 (手元で確かめられなかったこと):
  - rag-ai のユニットのどれか (PIL・OpenCV・onnxruntime・torch・yomitoku・whisper.cpp) が細工ファイルで任意コード実行に至ることが前提で、これはソースからは示せない (セットアップ自身の脅威モデル async-setup.sh:4816-4817 と SD-61 は想定している)。
  - systemd 257 以上が描いたユニット (ユニットごとのマウント名前空間と ProtectProc=invisible の /proc、SystemCallFilter=@system-service、RestrictNamespaces=yes) のもとで、rag-face.service の中のプロセスが rag-llama-embedding.service の主プロセスにシグナルを送り、RestartSec=5 より先に 127.0.0.1:6900 を取れることは観測していない。
  - 本物の llama-server (b10087) が落ちたあとの再起動の失敗の仕方 (EADDRINUSE で終わり、Restart=always で 5 秒ごとに起動し直し続けるか) と、そのときにバックエンドと索引ワーカーが成り代わった相手の応答を採り続けることは、実機のバイナリでしか確かめられない。

### SE-39 バックエンドが起動する変換器は IPC 名前空間をバックエンド (コンテナ) と共有し、SysV/POSIX IPC と /run/lock・/dev/mqueue に置いた物がワークスペースの破棄と uid の返却を越えて残る (SD-21 の兄弟)

- 領域: 同じ機械の上の分離
- 経路: `apps/backend-rs/src/api/upload.rs:14` → `apps/backend-rs/src/common/converter.rs:846`
- 根: MountPlan::enter (converter_sandbox.rs:281-326) は unshare(CLONE_NEWNS) だけを行い (289 行)、CLONE_NEWIPC を足していない。
- 決め手 (手元で確かめられなかったこと):
  - cargo build/test はこの実行で承認されておらず、rustc も使えない。
  - 配備コンテナの kernel.shm_rmid_forced・kernel.shmmni/shmall・fs.mqueue.queues_max の値、/run/lock・/dev/mqueue のマウントと権限 (1777 か)、他の 1777 ディレクトリの有無は、ソースから見えない配備の事実
  - 共有メモリの残りが以降の変換器を cgroup の上限で失敗させるかは、rag-backend の Delegate=yes が効いて converters cgroup があるか、swap と memory.swap.max (shmem を swap に追い出せるか)、カーネルの memcg 課金と offline memcg の扱いで決まる。
  - 前提として、変換器 (ffmpeg・ImageMagick・libheif など) を細工したファイルで乗っ取り、コードを実行する必要がある (SD-21・SC-12 と同じ脅威の前提)。

### SE-40 バックエンドが自分で起動する変換器は、GPU を使わないもの (ffprobe・exiftool・ImageMagick・yt-dlp など) でも、コンテナの /dev と mode=0666 で付けた GPU ノードをそのまま開ける (同じ変換器を動かす仲介側の rag-convert@ は PrivateDevices=yes)

- 領域: 同じ機械の上の分離
- 経路: `apps/backend-rs/src/api/upload.rs:166` → `async-setup.sh:568`
- 根: converter_sandbox.rs の NEEDED (57-74 行) に "/dev" がある (69 行)。
- 決め手 (手元で確かめられなかったこと):
  - ドライバの挙動。
  - ドライバの欠陥。
  - 配備先の GPU。
  - 実行時の確認。

### SE-41 stdio MCP サーバーは setpriv で rag-mcp に降りるだけで /dev を私有にせず、セットアップが 0666 で付けた GPU ノードを開ける権限が残る

- 領域: 同じ機械の上の分離
- 経路: `apps/backend-rs/src/ai_chat/tools.rs:1043` → `async-setup.sh:568`
- 根: mcp.rs の stdio_launch_taking_out (474-506 行、setpriv の引数は 488-499 行) は uid・gid・補助グループと NO_NEW_PRIVS を替えるだけで、/dev を私有にしない (マウント名前空間・PrivateDevices・デバイスの許可表のどれも無い)。
- 決め手 (手元で確かめられなかったこと):
  - 配備したコンテナで rag-mcp (補助グループなし) から GPU ノード (/dev/dri/*・CDI の /dev/nvidia*) の権限が実際にあるかは、LXD の版と CDI の扱い次第で、ソースからは確定しない。
  - GPU に届いたときに他の利用者のデータやホストの権限に届くか (別のコンテキストの VRAM の残りの消去、配備したドライバの版に非特権から届く欠陥) は、ソースの外の事実
  - 配備先で stdio の MCP サーバーが設定されているか (AI_MCP_CONFIG_JSON / AI_MCP_CONFIG_PATH。

### SE-42 AI 編集・削除のバックアップの置き場が、object プールの無い構成では /tmp の決まった名前になり、root が持ち主も symlink も確かめずにそこへ書き込み・追記・削除する (SR-46・SC-21 と同じ根本原因の、直っていない箇所)

- 領域: 同じ機械の上の分離
- 経路: `apps/backend-rs/src/ai_chat/runtime.rs:1630` → `apps/backend-rs/src/ai_chat/safety.rs:282`
- 根: edit_backup_root の最後の分岐が、決まった名前の temp_dir を返す (safety.rs:243)。
- 決め手 (手元で確かめられなかったこと):
  - この監査の sandbox では rustc も cargo も使えない (cargo のビルドは承認されていない)。
  - 影響の有無は運用の事実で決まる。
  - /tmp を共有する root 以外の uid が実際に動いているかは、配備を見ないと分からない。

### SE-43 RAG 索引ワーカーの OCR 用クライアント (BackendClient) がリダイレクトを辿り、AI トークンと X-User-ID: 0 を付けた要求を、AI サービスの応答が指す宛先へ送る (SR-67 の修正の抜け)

- 領域: 同じ機械の上の分離
- 経路: `apps/backend-rs/src/workers/rag_index_worker/scheduler.rs:591` → `apps/backend-rs/src/workers/rag_index_worker/backend.rs:300`
- 根: apps/backend-rs/src/workers/rag_index_worker/backend.rs:104-108 の reqwest::Client::builder() が redirect(Policy::none()) を持たず、reqwest 0.12.28 の既定 (Policy::limited(10)、別ホストでも独自ヘッダを保持) のままになっている。
- 決め手 (手元で確かめられなかったこと):
  - この実行では Rust をビルドも実行もできない (sandbox の rustc は使えず、cargo のビルドは承認されていない)。
  - 影響の範囲は配備の事実で決まる。

### SE-44 電子書籍の XHTML 章でルート要素より前の xml-stylesheet (XSLT) 処理命令が bookSanitize を素通りし、掃除済みの章が DOMPurify を通らない XSLT の結果に差し替わり得る

- 領域: フロントエンド
- 経路: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EbookPreview.tsx:70` → `apps/frontend-web/node_modules/foliate-js/paginator.js:274`
- 根: sanitizeBookSection は DOMPurify を doc.documentElement にだけ IN_PLACE で掛ける (apps/frontend-web/src/utils/bookSanitize.ts:95)。
- 決め手 (手元で確かめられなかったこと):
  - 承認済みのサンドボックスにはブラウザエンジンが無い (ホストの /usr/bin/chromium-browser と /usr/bin/firefox は snap の起動スクリプト、google-chrome は未マウントの /opt/google/chrome。
  - XSLT の結果文書がどの CSP を持つかが未観測 (継承したアプリの CSP、何も無い、のどちらか。
  - XSL の取得そのものが通るかが未観測。

### SE-45 GeoMapPreview の .fit プレビューが fit-file-parser 3.1.3 をメインスレッドで動かし、ファイル由来のキーで Array.prototype に書き込める (影響はタブの可用性までしか示されていない)

- 領域: フロントエンド
- 経路: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/GeoMapPreview.tsx:833` → `apps/frontend-web/node_modules/fit-file-parser/dist/binary.js:405`
- 根: untrusted なファイルを解析する fit-file-parser@3.1.3 を SPA と同じ JavaScript realm (メインスレッド) で動かしている。
- 決め手 (手元で確かめられなかったこと):
  - 検証役は再現していない。
  - 示されている観測は 2 つだけ: node のハーネスで Array.prototype に own キーが増えたこと、そしてハーネス自身の配列メソッド呼び出しが throw したこと。

### SE-46 3D ビューアの FBX と USD(A) の解析が、ファイルの選んだ名前で SPA の Object.prototype に書き込む

- 領域: フロントエンド
- 経路: `apps/frontend-web/src/components/FileExplorer/Viewers/Registry.tsx:695` → `apps/frontend-web/node_modules/three/examples/jsm/loaders/FBXLoader.js:3304`
- 根: 原因は 2 つのパーサの書き込みにある。
- 決め手 (手元で確かめられなかったこと):
  - Object.prototype に書かれた継承プロパティを読んで、認可・リクエスト・遷移・描画を変える、セキュリティ上意味のある消費箇所 (gadget) が確定していない。
  - 観測はサンドボックスの node (ローダー単体を ThreeDPreview と同じ呼び出し形で動かしたもの) で行った。

### SE-47 ベンダリングした Netron で、モデルのファイルの文字列が 3 か所の innerHTML にマークアップとして入る (PA-193 の直しの漏れ)

- 領域: フロントエンド
- 経路: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/NetronPreview.tsx:41` → `apps/frontend-web/public/netron/view.js:2869`
- 根: PA-193 のパッチが sink を 1 つずつ直したため、同じ innerHTML への書き込みのうち TextView の 'code' / 'bold' の書式、TensorView の tensor.toString()、DocumentationSidebar._append (名前・型の欄) が漏れた。
- 決め手 (手元で確かめられなかったこと):
  - 検証のサンドボックスに実ブラウザが無い。
  - 入ったマークアップが作る子の枠は sandbox の許可 (allow-scripts allow-same-origin) を引き継いで、アプリと同じオリジンの文書になる。

### SE-48 foliate の XHTML の章で、オフラインの CSP meta が文書順の先頭にならない (SD-80 の横の経路)

- 領域: フロントエンド
- 経路: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EbookPreview.tsx:91` → `apps/frontend-web/src/utils/bookSanitize.ts:80`
- 根: withPolicyInXhtml (bookSanitize.ts:64-81) は、meta を最初の head の先頭に入れれば文書の最初になると仮定している。
- 決め手 (手元で確かめられなかったこと):
  - 承認された sandbox の中にブラウザが無い。
  - (B) の画像は、HTML の仕様では取得を安定状態 (マイクロタスク) まで待たせる。
  - 実物の AZW3 (KF8 の骨格に処理命令を持つもの) と、拡張子を mobi・azw3 にした EPUB を、foliate-js の実際の読み込み経路で開いたことはない。

### SE-49 ファイル一覧とパンくずの drop が、application/json を持つどのドラッグも内部の行ドラッグとみなし、中身の inode 番号を確認無しに一括移動する

- 領域: フロントエンド
- 経路: `apps/frontend-web/src/components/FileExplorer/utils/useFolderDropTargets.ts:107` → `apps/backend-rs/src/api/files.rs:4479`
- 根: isInternalDrag (droppedFiles.ts:11) が、どこで始まったドラッグかを区別しない型名 application/json の有無だけで内部ドラッグと決め、readDraggedInos (useFolderDropTargets.ts:22-31) と Breadcrumbs の handleDrop (Breadcrumbs.tsx:50-72) が DataTransfer の中身を移動対象の inode 一覧としてそのまま信用する。
- 決め手 (手元で確かめられなかったこと):
  - 別ウィンドウで開いた別オリジン (別サイト) のページの dragstart で setData('application/json', …) した中身が、このアプリのウィンドウの drop で types に現れ getData で読めるか。
  - 同じタブ内の不透明オリジンの枠 (ScriptedPreviewFrame の /preview-frame.html や SwfPreview など、sandbox に allow-same-origin を持たない枠) で始まったドラッグが親文書の一覧の drop に届き application/json を読めるか (Chromium のフレーム間ドラッグの制限、Firefox のクロスドメイン子フレームからのドロップの制限) も未確認。

### SE-50 モバイルの自動削除は「記録した inode が同じ大きさのファイル」であることだけで端末の写真を消す — 同期先のファイルに書ける別の利用者が同じ大きさの別の中身に差し替えると、端末の原本まで消える

- 領域: モバイル
- 経路: `apps/backend-rs/src/api/webdav.rs:1524` → `apps/mobile-app/lib/services/cleanup_service.dart:216`
- 根: 端末の写真がサーバーにあることを、内容や更新の印ではなく (名前, 大きさ) と (inode, 大きさ) だけで確かめている。
- 決め手 (手元で確かめられなかったこと):
  - Dart の判定を実行で観測できない。
  - WebDAV PUT が同じ ino・同じ file_uuid のまま中身を置き換え、size だけが同じ値で残ることは Rust の実行でしか観測できない。
  - photo_manager 3.11.0 の deleteWithIds が各 Android 版で完全削除かゴミ箱か、どの版で確認ダイアログが出るか、iOS の「最近削除した項目」での保持期間は、端末とパッケージングの事実で、ここでは観測できない
  - 実際の運用で、同期先が別の利用者にもファイルの Read と Write を与える共有フォルダ (inherit の ACL・`*` の Read と Write・inherit_owner で別の利用者が持ち主) になっているかは、配備のデータに依存する

### SE-51 公開サイトの Caddy が /cool/get-thumbnail をアプリの認証なしで Collabora へ中継する (PA-156 の拒否リストの抜け)

- 領域: 同じ機械の上の分離
- 経路: `async-setup.sh:4014` → `async-setup.sh:2493`
- 根: Collabora への中継が『/cool* を全部通し、既知の危険な名前だけを断る』拒否リスト (CADDY_BLOCKED_PATHS) になっている。
- 決め手 (手元で確かめられなかったこと):
  - 固定の像 COLLABORA_IMAGE (coolwsd 26.04.4.1.1) のソースもバイナリもリポジトリと手元に無く、オフラインでは取れない。
  - 通る相手が観測できない。

### SE-52 生成 Caddyfile の Collabora 拒否表は Caddy が正規化した後のパスにだけ効き、coolwsd には生の要求パスが渡る。読み方が食い違う入力で REST・管理の入口に届くかは coolwsd 次第 (PA-156 の拒否リスト方式)

- 領域: 同じ機械の上の分離
- 経路: `async-setup.sh:4014` → `async-setup.sh:4069`
- 根: 境界 (Caddy) は、正規化した後のパスに対する literal な前方一致の拒否リストで coolwsd の危険な入口を塞ぐ。
- 決め手 (手元で確かめられなかったこと):
  - coolwsd 26.04.4.1.1 のソースもバイナリもスナップショットとサンドボックスに無い。
  - Caddy のマッチャが字句的に整理することはオーナーの観測 (prs/project-audit-setup-2026-09-30.md:135) で分かっている。
  - 中継された要求を coolwsd が処理するかは、coolwsd 自身の送信元の検査で決まる。
  - 管理の入口 (adminws・getMetrics・admin の画面) については別の制御の効き方が確かめられない。

### SE-53 Collabora の compose 定義が、文書の中身による外部データ取得の宛先もコンテナの出口も絞っていない

- 領域: 同じ機械の上の分離
- 経路: `apps/backend-rs/src/api/wopi.rs:236` → `async-setup.sh:2486`
- 根: collabora サービスの環境 (async-setup.sh:2504-2506) が、文書の中身によってエンジンが出す取得の宛先を絞る coolwsd の設定 (net 節の外部データ許可リスト、暗黙に加わる REST 送信元許可) を持たず、イメージの既定値に任せている。
- 決め手 (手元で確かめられなかったこと):
  - coolwsd 26.04.4.1.1 (ダイジェスト固定) の net 節の外部データ許可リストの既定値と、REST の送信元許可や WOPI ホスト (alias_groups) が暗黙に許可へ加わるかは、イメージがスナップショットに無く確かめられない。
  - この版のエンジンが、編集中に書き足した外部データ参照、あるいは読み込み時の外部データ参照を、確認なしで取得して応答を利用者に見える形で文書に取り込むかは実行時の挙動である。
  - 配備先で office ブリッジから届く待ち受け (LXD コンテナのループバック以外のアドレス、LXD ホスト、同じ LXD ブリッジのほかのコンテナ、LAN の機器) と、Docker の FORWARD/NAT の実際の規則は所有者の観察が要る。

### SE-54 移動・コピーでパス長の上限 (SD-12) が外れ、利用者が深さを選べるフォルダ木を root のバックエンドが 1 段 1 フレームの再帰で辿る。スタックがあふれればプロセスごと落ち、起動時の写真スキャンで再び落ちうる

- 領域: 可用性
- 経路: `apps/backend-rs/src/api/upload.rs:250` → `apps/backend-rs/src/api/photos/assets.rs:541`
- 根: フォルダ木を辿る calculate_usage_recursive (api/system.rs:795)、collect_media_inodes (api/photos/assets.rs:506)、delete_name (api/files.rs:4065)、copy_inode_recursive (api/files.rs:4222)、copy_inode_to_destination (api/webdav.rs:2169) は、どれも 1 段ごとに 1 フレームを使う再帰で、深さの上限を持たない。
- 決め手 (手元で確かめられなかったこと):
  - この監査の砂箱では Rust を動かせない。
  - 配備の設定は見ないと確定しない。

### SE-55 写真検索のクエリ長に上限がなく、文字起こしのモーメント照合が (クエリのトークン数 × チャンク数 × 動画数) に比例して共有 CPU を使う

- 領域: 可用性
- 経路: `apps/backend-rs/src/api/photos/search_unified.rs:311` → `apps/backend-rs/src/common/transcription.rs:134`
- 根: 検索入口 (api/photos/search_unified.rs の run_page_with_debug。
- 決め手 (手元で確かめられなかったこと):
  - Rust の実時間が未観測。
  - 共有環境への実害が未観測。
  - 匿名の共有訪問者の経路での到達性が source から決まらない。
  - 外部 TLS フロントプロキシの本文上限がリポジトリの外にある。

### SE-56 写真インデックスの face/CLIP 子タスクは、解析が失敗した直後に AI サービスが接続を拒むと、失敗したタスク自身の attempt も返す。そのため、サービスのプロセスを終わらせる入力が DEFAULT_MAX_ATTEMPTS で退避されない (SR-35 の上限が別経路で効かない)

- 領域: 可用性
- 経路: `apps/backend-rs/src/workers/photo_event_worker.rs:132` → `apps/backend-rs/src/stores/task_queue_store.rs:672`
- 根: photo_index_worker.rs:2250-2263 の到達不能の分岐が release_photo_tasks(&batch[prepared_task.batch_index..]) を呼び、その範囲は解析が失敗したタスク自身から始まる。
- 決め手 (手元で確かめられなかったこと):
  - rag-face / rag-clip のプロセスを終わらせる入力 (Pillow・pillow-heif・insightface・onnxruntime・torch・transformers でのネイティブのクラッシュや abort、カーネルの OOM kill、GIL を握ったままの停止) が実在するかは、サードパーティの実行時の挙動で決まり、ソースからは確かめられない。
  - この実行では cargo のビルドとテストが承認されていない。
  - face / clip の接続先を AI ノードのゲートウェイ (Caddy) 越しにした配備では、止まった上流に対しても HTTP 応答 (502 など) が返る。

### SE-57 公開フォルダ写真共有の SSE が作成者本人の写真 SSE 枠 (1 人 16 本) を消費し、共有の閲覧者が作成者のギャラリーと同じ作成者の他の共有のライブ更新を 429 にできる

- 領域: 可用性
- 経路: `apps/backend-rs/src/api/shares.rs:3867` → `apps/backend-rs/src/api/photos/events.rs:20`
- 根: SD-27 の利用者ごとの PhotoStreamSlot (events.rs:20, 37) と SD-74 の共有ごと・送信元ごとの PublicStreamSlot (shares.rs:3672-3673, 3874) が別々に置かれ、公開フォルダ共有の枝が後者を取った上で、前者を内部で取る stream_photo_events を作成者の owner_headers でそのまま呼ぶ (shares.rs:3883-3884)。
- 決め手 (手元で確かめられなかったこと):
  - この実行では Rust のコードを動かせない (rustc にクレートが無く、cargo build/test は承認外でオフラインのロック解決もできない)。
  - 429 を受けた EventSource が作り直されず作成者のギャラリーが黙ってライブ更新を失うことはブラウザの実装に依存し (HTML の仕様では 200 以外の応答は再接続せずに接続を失敗させる)、ソースからは確定できない。
  - 前段の TLS プロキシや配備した Caddy が、送信元ごとの同時接続数や長い SSE の寿命を制限しているかはソースからは見えない (async-setup.sh の Caddy 設定とバックエンドには見当たらない)。

### SE-58 チャットの音声・動画アップロード (POST /api/fs/ai/chat/uploads) が、空き容量の下限 DiskFloor (SC-40/SD-50) を通らずにデータディスクへ書く

- 領域: 可用性
- 経路: `apps/backend-rs/src/api/mod.rs:957` → `apps/backend-rs/src/ai_chat/uploads.rs:275`
- 根: DiskFloor は共通の書き込み層ではなく、受け取りのハンドラが個別に enter/wrote を呼ぶ方式である (api/upload.rs:76, 535, 1134, 1376、api/shares.rs:2145, 2319)。
- 決め手 (手元で確かめられなかったこと):
  - この実行では Rust のビルドとテスト (cargo) が承認されておらず、rustc も使えない。
  - 下限が守る metadata.db と、チャットの書き先のプールが同じファイルシステムにあるかは、配置で決まる。

### SE-59 サーバー側で作るファイル (一括コピー・WebDAV COPY・メディア変換・高解像度化・yt-dlp) が、空き容量の下限 DiskFloor を見ずにデータディスクへ書く

- 領域: 可用性
- 経路: `apps/backend-rs/src/api/mod.rs:762` → `apps/backend-rs/src/storage/object_storage_backend.rs:671`
- 根: DiskFloor (api/upload.rs:1270-1333) が、受け取りのハンドラ 6 か所に個別に書かれている。
- 決め手 (手元で確かめられなかったこと):
  - この実行では cargo のビルドとテストが承認されていない。
  - 一括コピーと WebDAV COPY が実際にディスクを使うかは、データディスクのファイルシステムで決まる。
  - 下限が守る metadata.db と、プール・$RAG_DATA_DIR/tmp が同じファイルシステムにあるかは、配置で決まる。
  - FS_SMB_ENABLED=true の配置では、認証済みの利用者は、決めた範囲 (PR の 101 行) どおり SMB で下限を越えて書ける。

### SE-60 root のバックエンドが Ollama・AI ワーカー・Whisper・埋め込みサーバーの非ストリームの応答を reqwest の json()/text()/bytes() で丸ごと読み、common/http.rs の read_capped を通らない (SD-23・SD-28 の直し漏れ)

- 領域: 可用性
- 経路: `apps/backend-rs/src/ai_chat/attachments.rs:216` → `apps/backend-rs/src/ai_chat/attachments.rs:225`
- 根: AI サービスの応答本文の読みが呼び出し元ごとに書かれている。
- 決め手 (手元で確かめられなかったこと):
  - この実行では cargo build/test が承認されておらず、rustc も crate 無しでしか使えない。
  - 攻撃者の位置が配置に依る: AI サービス (Ollama・AI ワーカー・Whisper・埋め込みサーバー) が別ノード (RAG_NODE_ROLE=ai) にあってノード間が平文 HTTP か、同じコンテナの中のローカルのサービスか。
  - 期限までに溜まる量 (帯域 × 期限)、serde_json::Value への膨らみの倍率、バックエンドの実効のメモリ上限 (LXD の limits.memory、ホストの空き) は、リポジトリの外で実測が要る

### SE-61 Ollama の pull の進捗ストリーム (model_pull.rs) は 1 行にも全体にも上限が無く、root のバックエンドが改行の来ない行を際限なく溜める (SD-23 の直し漏れ)

- 領域: 可用性
- 経路: `apps/backend-rs/src/ai_chat/ollama.rs:166` → `apps/backend-rs/src/ai_chat/model_pull.rs:151`
- 根: pull_model_streaming が bytes_stream を自前の Vec<u8> で行に切り、SD-23 の共通部品 (common/byte_lines.rs の ByteLineBuffer の 1 行の上限、common/http.rs の AI_STREAM_LINE_MAX_BYTES) を使っていない。
- 決め手 (手元で確かめられなかったこと):
  - この実行では cargo build/test が承認されておらず rustc も使えない。
  - 共有の影響を決める配置の事実がリポジトリの外にある。

### SE-62 rag-index ワーカーが AI サービス (OCR の AI ワーカー・Ollama の show/pull/キャプション・Whisper・埋め込み) の応答を上限なしで全部メモリに読む。OCR の BackendClient::post_multipart_value / post_json_value は response.bytes() のまま

- 領域: 可用性
- 経路: `apps/backend-rs/src/workers/rag_index_worker/ocr.rs:80` → `apps/backend-rs/src/workers/rag_index_worker/backend.rs:357`
- 根: rag-index ワーカーが AI サービスの応答を読む所は、BackendClient の汎用の POST (post_json_value・post_multipart_value)、ワーカー専用の Ollama の関数、共有の transcription・gpu_group・embedding_native に分かれている。
- 決め手 (手元で確かめられなかったこと):
  - この実行では cargo build/test が承認されておらず、rustc も使えない。
  - 新しく境界をまたぐのは、別ノードの AI ノードか、ノード間の平文 HTTP の途中から。

### SE-63 共同編集の Yjs 更新の復号で、削除集合の範囲の件数を残りの長さで抑えずに確保するため、確保が断られるホストでは root バックエンドのプロセスごと abort しうる

- 領域: 可用性
- 経路: `apps/backend-rs/src/api/editor_collab.rs:1593` → `apps/backend-rs/src/api/editor_collab.rs:898`
- 根: yrs 0.24.0 の IdRange::decode (id_set.rs:274) は、相手が選んだ u32 の件数で Vec::with_capacity を呼ぶ。
- 決め手 (手元で確かめられなかったこと):
  - この実行では rustc と cargo が使えない (cargo build/test が承認されておらず、オフラインの lock も解決できない)。
  - abort するかどうかは、リポジトリの外にある配備先の事実で決まる。
  - この監査を動かしたホストは vm.overcommit_memory=1、MemTotal+SwapTotal は約 33.3 GiB だった。

### SE-64 共同編集の Yjs 更新の統合が、作業量の上限も時間の予算もなく、共有の tokio ワーカー上でセッションのロックを持ったまま同期実行される

- 領域: 可用性
- 経路: `apps/backend-rs/src/api/editor_collab.rs:1593` → `apps/backend-rs/src/api/editor_collab.rs:900`
- 根: editor_collab.rs の apply_doc_updates (890-902) と merge_client_state (933-948) は、クライアントが選んだ CRDT 構造を yrs の apply_update で統合する。
- 決め手 (手元で確かめられなかったこと):
  - Rust の実行 (cargo build / test) がこの実行では承認されておらず、rustc も使えない。
  - 依存の欠けた構造体 (Store の pending) が、state_bytes の見積もりと再計測に入るか、以後の更新のたびに統合し直されるかは、実行しないと確かめられない
  - 配備先のコア数 (= tokio のワーカー数) と、リポジトリの Caddy より外側の前段プロキシ (TLS を終端するもの) に WebSocket メッセージや POST 本文の別の上限があるかは、リポジトリの外にある。

### SE-65 7z の一覧・取り出しで、header が宣言するファイル数ぶんの ArchiveEntry (1 件 96 B) を件数の上限なしに確保し、32 MiB の header から約 3 GiB を root のバックエンドで使う

- 領域: 可用性
- 経路: `apps/backend-rs/src/api/shares.rs:1906` → `apps/backend-rs/src/common/sevenz_open.rs:59`
- 根: sevenz_open が抑えるのは header のバイト数と coder のメモリだけ。
- 決め手 (手元で確かめられなかったこと):
  - このランでは Rust を動かせない (rustc・cargo を使えない)。
  - この確保が共有の影響 (バックエンドの abort か OOM kill による Web・WebDAV・FUSE の停止) になるかは、実機の rag-backend.service の cgroup のメモリ上限、LXD コンテナの limits.memory、ホストの空きメモリ、vm.overcommit_memory で決まる。

### SE-66 7z の encoded header の事前検査が、coder の unpack size を crate と別の添字で読むため、LZMA 辞書の上限 (SD-2) の判定が crate の実際の確保と食い違う

- 領域: 可用性
- 経路: `apps/backend-rs/src/api/files.rs:1831` → `apps/backend-rs/src/common/sevenz_open.rs:59`
- 根: check_headers は crate の解釈を自前で写しているが、coder ごとの unpack size の添字の決め方だけが crate (Block::get_unpack_size_at_index: coder の番号をそのまま添字にする) と違う (Folder::out_size_of_coder: 前の coder の出力ストリームの通し番号)。
- 決め手 (手元で確かめられなかったこと):
  - この実行では rustc/cargo が使えない (crate を含むビルドはオフラインのロックが解決できず、承認もされていない) ため、事前検査を通り、かつ crate が鎖に乗った LZMA coder に事前検査より大きい unpack size を渡して辞書の確保まで進む folder が実際にあるかを、crate を通して観測できていない。
  - 確保が成功したときに実メモリをどれだけ消費するか (resize の 0 埋めで committed になる量)、try_reserve_exact が失敗してエラーで終わるか、OOM killer に至るかは、配備先のメモリ量・MemoryMax・vm.overcommit_memory と heavy_read のスロット数に依存し、ここでは観測できない。

### SE-67 edit_file_replace の SEARCH 照合 (edit_match::locate) は file_lines × search_lines に比例する同期 CPU 処理で、spawn_blocking も時間予算も積の上限もなく、共有 tokio ランタイムのワーカーを占有しうる

- 領域: 可用性
- 経路: `apps/backend-rs/src/ai_chat/tools.rs:451` → `apps/backend-rs/src/ai_chat/edit_match.rs:196`
- 根: edit_match::locate の strategy 2〜5 は、windows() でファイルの全開始位置を走査する。
- 決め手 (手元で確かめられなかったこと):
  - このランでは cargo と rustc が使えないため、最適化した Rust の locate が上記の作業量 (strategy 2 だけで約 1.05e9 行、近傍ミスではさらに約 2e9 行の比較と約 1e9 回の確保、anchor では約 1.43e10 セル) に何秒かかるかを測れない。
  - SEARCH はモデルが出すツール引数なので、届く N は配備されたチャットモデルの最大出力長で決まり、ソースからは決まらない。
  - 共有への影響の大きさは配備の事実に依存する。

### SE-68 重い読みの門の「共有ごとの上限」(SD-6) は、経路の生のパスの段を鍵にするので、百分率符号で書き分けた同じ共有のトークンが別の共有として数えられる

- 領域: 可用性
- 経路: `apps/backend-rs/src/api/shares.rs:1910` → `apps/backend-rs/src/common/heavy_read.rs:146`
- 根: heavy_read::share_token_of がリクエストの生のパスの段をそのまま共有の鍵 (Requester.share) にし、ハンドラが共有を引くのに使う「復号した、DB の share.token と同じ値」と正規化がそろっていない。
- 決め手 (手元で確かめられなかったこと):
  - Rust を実行できない: この実行では rustc が使えず cargo のビルドも承認されていないので、axum 0.7.9 の上での端から端まで (生のパスで '%30' を含む段が `:token` の経路に当たり、route_layer の share_requester_scope が生の uri().path() から門の鍵を取り、ハンドラの Path<String> は復号した値で同じ共有を引く) を実際に動かした結果は得ていない。
  - 本番の Caddy (async-setup.sh の caddy_proxy_handle が作る handle /api/v1/public*) と、その前にある TLS の前段が、不要な百分率符号 ('%30' など) をパスに残したままバックエンドへ渡すかは配置の事実で、ソースからは決まらない (Caddy の実行ファイルはこの環境に無い。

### SE-69 公開共有の類似グループ一覧 (list_public_photo_similarity_groups) だけが、SD-29 で兄弟の公開写真走査ルートに課した重い読みの門と作業スレッドへの退避を通らず、同期 SQLite の走査を async ワーカー上で同時実行数の上限なしに行う

- 領域: 可用性
- 経路: `apps/backend-rs/src/api/shares.rs:2016` → `apps/backend-rs/src/api/shares.rs:1500`
- 根: list_public_photo_similarity_groups (apps/backend-rs/src/api/shares.rs:3496) が share_heavy_read (shares.rs:2721) を使わず、asset_gate と fill_page を async の文脈で直接呼ぶ。
- 決め手 (手元で確かめられなかったこと):
  - この run では cargo のビルドと実行が承認されていない (オフラインのロックが解決できず、rustc はクレート無しでしか使えない)。
  - 影響の大きさはデータの状態で決まる。
  - リポジトリの生成する Caddy の設定に要求数の制限は無い。

### SE-70 SD-37 の上限は図形の個数を数え、1 つの多角形・polyline が持つ点の数を数えない (EAGLE 基板のパッケージ予算と、回路図の 1 フレームの上限)

- 領域: ビューアの負荷
- 経路: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EcadPreview.tsx:164` → `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/kicadDraw.ts:164`
- 根: 予算の単位が「図形 1 個 = 1」になっている。
- 決め手 (手元で確かめられなかったこと):
  - ブラウザの主スレッドでの影響は観測していない。

### SE-71 xmlLite の属性の正規表現は、`=` の続かない長い名前文字の並びで開始位置ごとに後戻りし、1 つのタグの属性の長さの 2 乗で回る

- 領域: ビューアの負荷
- 経路: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EdaSchematicPreview.tsx:48` → `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/ic/xmlLite.ts:137`
- 根: readAttrs の正規表現は名前の並びの途中の位置からも照合を始める。
- 決め手 (手元で確かめられなかったこと):
  - ブラウザ (Chromium などの V8) でのタブの主スレッドの止まる時間は観測していない。

### SE-72 VOX の SIZE チャンクとモデルの数に上限が無く、VoxPreview の GridHelper の分割数がファイルで決まる

- 領域: ビューアの負荷
- 経路: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/VoxPreview.tsx:41` → `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/VoxPreview.tsx:117`
- 根: ファイルが書くモデルの大きさ (SIZE の uint32) とモデルの並びから出る外接箱の辺を、表示用のグリッドの分割数にそのまま流している。
- 決め手 (手元で確かめられなかったこと):
  - ブラウザのタブでの停止・クラッシュは観測していない。

### SE-73 GenBank の location の解析は入れ子の深さに上限が無く、各段が下の span を全部写すので、仕事が (深さ × span の数) になる

- 領域: ビューアの負荷
- 経路: `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/SequencePreview.tsx:886` → `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/sequence/location.ts:146`
- 根: readExpr (location.ts:123) は入れ子の深さを受け取らず数えない。
- 決め手 (手元で確かめられなかったこと):
  - ブラウザの主スレッドでの所要時間と、ブラウザの JS スタック上限は観測していない (この環境にブラウザが無い)。

### SE-74 パスワード試行の予算 (共有・公開ページの SD-13、WebDAV の SR-9) は記録済みの失敗だけで判定し、照合中の試行を数えないため、同時に届いた試行は予算を超えて全部照合される

- 領域: 認証・身元
- 経路: `apps/backend-rs/src/api/shares.rs:3916` → `apps/backend-rs/src/common/util.rs:309`
- 根: common/util.rs の予算ヘルパーが「判定 (password_rate_limited_with と pace_password_attempt が記録済みの count を読むだけ)」と「記録 (note_failed_password が count を増やす)」を別々の呼び出しに分けており、呼び出し側 (api/util.rs の check_link_password、api/mod.rs の webdav_login_with) がその間に await (Argon2 の枠待ちと spawn_blocking) や外部照合 (LDAP bind) を挟む。
- 決め手 (手元で確かめられなかったこと):
  - この実行では cargo のビルドと試験が許可されておらず、rustc も sbx-run の中で使えないため、tokio の上で check_link_password と webdav_login_with に同時の試行を流したときに、判定を通って照合される件数が予算を超えることを観測していない。
  - 1 窓あたり予算を超える照合の件数は、送信元の 10 件目・リンクの 20 件目の失敗が記録されるまでにハンドラへ届く要求の数で決まり、ホストの CPU 数 (Argon2 の枠 2〜8)、その機械での Argon2 1 回の時間、前段の TLS プロキシと Caddy の接続処理というデプロイ上の事実に依存する。
  - WebDAV の変種の実害は、Authentik の LDAP outpost の bind 応答時間と、IdP 側に評判・回数制限のポリシーがあるかどうか (デプロイ上の事実) に依存する。

### SE-75 WebDAV の PROPFIND 応答に XML で許されない文字や予約の処理命令がそのまま入り、そのフォルダの一覧が適合する XML パーサで読めなくなる

- 領域: ファイルの権限
- 経路: `apps/backend-rs/src/api/webdav.rs:1585` → `apps/backend-rs/src/api/webdav.rs:1281`
- 根: webdav.rs は multistatus を文字列連結で組み、出力を整形式に保つ責任を xml_escape と is_well_formed_fragment (roxmltree の解析の成否) に任せている。
- 決め手 (手元で確かめられなかったこと):
  - サーバー側の出力は実行で確かめていない。
  - 変種 (2) は依存の roxmltree 0.21.1 の挙動に依る。
  - 実在の WebDAV クライアント (Windows のミニリダイレクタ/MSXML・macOS Finder・davfs2/neon・rclone/Go の encoding/xml) が一覧を失敗にするかは確かめていない。

### SE-76 web_search の成功結果が SEARXNG_URL をモデルと、承認したカードの応答で一般ユーザーに返す (SR-24・SC-50 で管理者だけにした内部アドレス)

- 領域: AI チャット
- 経路: `apps/backend-rs/src/api/mod.rs:965` → `apps/backend-rs/src/ai_chat/runtime.rs:1694`
- 根: searxng_summary が search_url (SEARXNG_URL に "/search" を足しただけの値、searxng.rs:251・308。
- 決め手 (手元で確かめられなかったこと):
  - サンドボックスの rustc は rustup のシムで、既定のツールチェーンが無い (agents/v19/artifacts/rustc-probe.txt: "rustup could not choose a version of rustc to run")。
  - 漏れの重さは配備の SEARXNG_URL の値で決まる。

### SE-77 共有の作成・一覧 (/files/:ino/shares) が、見えない inode に 403、無い inode に 404 を返し、連番の inode 番号のどれが存在するかを教える (SR-54 の取り残し)

- 領域: ファイルの権限
- 経路: `apps/backend-rs/src/api/shares.rs:1762` → `apps/backend-rs/src/api/shares.rs:101`
- 根: apps/backend-rs/src/api/shares.rs の create_share (86-102 行) と list_shares (195-211 行) は、inode が無いことと権限が足りないことを別の状態コードで返し、その前に check_visible (apps/backend-rs/src/api/util.rs:191) を問わない。
- 決め手 (手元で確かめられなかったこと):
  - この実行では rustc を使えず、cargo のビルドとテストも承認されていない (オフラインで crate を解決できない)。

### SE-78 チャットの ffmpeg_convert のカードは承認時に media_conversion_enabled を見直さない。管理者が変換を止めた後でも、止める前のカードを承認すれば変換が走る (SR-4 の方針が ffmpeg に入っていない)

- 領域: AI チャット
- 経路: `apps/backend-rs/src/api/mod.rs:964` → `apps/backend-rs/src/ai_chat/operations.rs:566`
- 根: 機能の停止スイッチ media_conversion_enabled の確認が、カード作成時の dispatch_tool (tools.rs:768) にしか無い。
- 決め手 (手元で確かめられなかったこと):
  - この run では cargo でのビルドもテストも実行できない (オフラインのロックが解決できず、rustc もクレート無しでしか使えない)。

### SE-79 AI チャットの create_directory が SD-12 のパス長の上限 (4096 バイト) を通らない

- 領域: AI チャット
- 経路: `apps/backend-rs/src/ai_chat/tools.rs:650` → `apps/backend-rs/src/ai_chat/operations.rs:316`
- 根: パス長の上限が、各 API ハンドラが個別に呼ぶ ensure_new_folder_fits として実装されていて、MetadataStore::create_directory (RoutingMetadataStore → ObjectStorageBackend → SqliteMetadataStore の link_child_in) にも、AI チャットの plan_create_directory / execute_create_directory にも入っていない。
- 決め手 (手元で確かめられなかったこと):
  - この監査では rustc が使えず cargo のビルドも承認されていないので、execute_create_directory が 4096 バイトを超えるパスのフォルダを作ることを手元で観測できていない (ソースの上では検査が無いことは確かめた)
  - 実際にこの経路を通すには、モデルが 4096 バイトを超える絶対パスを 1 つの tool 引数として出す必要がある。
  - 深さの 2 乗で増えることの実害 (行の大きさ・改名の書き直しの時間) は SD-12 の評価を前提にしていて、手元では測っていない

## 反証したもの

- フォルダの共有が根にだけ Write を問い、作成者に見える子孫を配るのは、書き残された設計どおり (欠陥ではない) — 挙動の記述はソースのとおり。
- 変換器の uid プールがユーザー名前空間に写っていないと共有の rag-convert に戻る件は、SC-12 の修正で持ち主が決めて記録した縮退で、変わっていない — コードの経路と行番号は正しい。

## 検証できなかった候補

- `rag-index-worker-sends-full-internal-token-to-unauthenticated-loopback-listener` — 索引ワーカーが全権の内部トークンを、相手を確かめずにバックエンドのループバックのポートへ送る、という手掛かり (h49r)。探索役 (h49) と検証役 (v52) の出力が安全判定で 2 回止まったので、検証できていない。所見でも手掛かりでもなく、台帳の未解決の候補として残す。同じ型の確かめられた手掛かりは SE-14・SE-15・SE-38 にある。

## 見ていない範囲

- 網羅の点検役 c6 が挙げ、利用者の求めで探索しなかった範囲 (5 つ)。動画のキーフレームを 1 回の AI 解析にまとめて送る大きさ、可視性の再計算が SQLite の 1 本の書き手を占める時間、アプリと同じオリジンで配る外部のスクリプト (EmulatorJS・Ruffle・Scratch の GUI・Collabora のクライアント) が DOM から設定を読む道具にならないか、アップロード後に作る派生物 (HEIC の PNG・プレビュー・サムネイルなど) が容量の下限や共有の割り当てに数えられているか、DXF と 3MF の展開の予算が点や三角形の数を数えているか。
- c6 が根拠不足として開き直した単位: 3D ビューアが Object.prototype に書いた値を読んで害になる箇所の捜索 (SE-46 の決め手)。
- 結論を出さずに閉じた単位 2 つ: WebDAV の Basic ログインで、LDAP が確かめた名前と uid を決める NSS の名前が同じアカウントを指すか (SSSD と Authentik の名前の正規化がソースの外)。ブラウザで動く第三者のパーサのうち、fit-file-parser が書いた値を読む箇所 (SE-45 の決め手)。
- 稼働中の環境と配備の設定 (前段のプロキシ・LXD・IdP)、Rust の実行、ブラウザ、上流のソフトウェア (Samba・coolwsd・yrs・sevenz-rust2 など) の実行時の挙動。上流は、手元の cargo レジストリにある同じ版のソースを読んだ範囲に限る。

