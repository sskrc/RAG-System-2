# セキュリティの精査で残ったもの (38〜47) の残り (2026-10-31)

[security-leftovers-remaining-2026-10-26.md](../done/security-leftovers-remaining-2026-10-26.md) の残り。2026-10-31 に、方針 [security-leftovers-fixes-2026-10-30.md](../../plan/open/security-leftovers-fixes-2026-10-30.md) の 39 (残りのパーサを `rag_parse` に出す) と、46 の 7z の差し替えを直し、その分を元の名前の文書に残して `done/` に移し、直していない分をここに分けた ([prs/parsers-to-rag-parse-2026-10-31.md](../../prs/parsers-to-rag-parse-2026-10-31.md))。番号 (38〜47) は元のまま (39・40・41・43・44 は無い)。

見送ると決めたもの・範囲の外に置いたもの・見ていない範囲・直した後に残った別の問題。直したら本文から消し、要約はコミットメッセージと prs に残す。

---

## 38. Collabora のクライアントがアプリと同じオリジンで動く

> **行わない (2026-10-27、運用者の判断)。** 同じオリジンで動くことは、問題ないものとして受け入れる。別のオリジンで配る方針 (段 10) は [open-research-priority-fixes-remaining-2026-10-26.md](../../plan/done/open-research-priority-fixes-remaining-2026-10-26.md) で閉じた。下の SD-46 も、行わないと決めたときのままにする。下の本文は判断の材料として残す。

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

**2026-10-26 の状態**: 方針の段 10 として着手を決めかけたが、運用者が「今回は見送る」とした。別のホスト名にするか別のポートにするかを、運用者が決めるまで進めない。
決めるときの事実: Cookie は**ポートを区別しない** (ホスト名だけで届く先が決まる)。同じホストの別ポートへ移しても、`rag_session` は Collabora のオリジンにも届く。SameSite=Lax は「同じサイト (ホスト名が同じ)」の別オリジンからの要求を止めないので、別ポートでは XSS の足場を切る目的を半分しか果たさない。別のホスト名なら、DNS と証明書が要る (dev は IP なので、hosts か名前を引ける名前が要る)。

## 42. 4 回目の精査で見ていない範囲

[security-review-2026-10-12.md](../done/security-review-2026-10-12.md) (SE-1〜SE-80) の実行は、網羅の点検役が 6 回とも新しい範囲を挙げた後、利用者の求めで 6 回目 (c6) の後に打ち切った。閉じる前の最後の点検も回していないので、網羅が尽くされたとは言えない。

**2026-10-31 の状態**: 挙げられていた範囲は、読んで直した ([security-unreviewed-42a-2026-10-31.md](../../prs/security-unreviewed-42a-2026-10-31.md)・[42b](../../prs/security-unreviewed-42b-2026-10-31.md)・[42c](../../prs/security-unreviewed-42c-2026-10-31.md)・[42d](../../prs/security-unreviewed-42d-2026-10-31.md))。

- 動画のキーフレームの 1 回の送信: 欠陥があった。AI サービスへの画像の送信を 32 枚・32 MiB の要求に切り、キーフレームを 1,200 枚に絞った (42a)。
- 可視性の再計算が書き込み接続を占める時間: 変更ごとの再計算は欠陥なし。起動後の全体の再構築が 1 つの transaction で接続を持っていたので、200 フォルダずつに分けた (42a)。
- アップロードの後の派生物と容量: 空き容量の下限を通っていなかった。HEIC の PNG・プレビュー・サムネイルを通した。共有の割り当ては利用者のバイトの数え方で、派生物は対象でない (意図どおり) (42a)。
- 同じオリジンで配る外部のスクリプト: Ruffle (opaque origin の sandbox) と EmulatorJS (設定の入口が固定) は欠陥なし。Scratch の GUI は、プロジェクトが名指した拡張を CSP のない同じオリジンの Worker が読み込む欠陥があり、同梱の拡張だけに絞った (42b)。Collabora のクライアントは 38 のとおり。
- DXF と 3MF の展開の予算: 点と三角形を数えていなかった。数えるようにした (42c)。
- 3D ビューアの `Object.prototype` を読む側: 分子ビューアの表と USDZ の assets が、`constructor` などにも答えていた。プロトタイプのない表にした。ほかの 3D ビューアの自前のコードに同じ形は見つからなかった。three の各ローダーの内側は読んでいない (42c)。
- fit-file-parser が書いた値を読む所: worker の中は同じファイルの領域で境界でない。ページ側が `in` と分割代入でプロトタイプを読んでいたので、自分の項目だけを読む形にした (42c)。
- WebDAV の Basic の名前の食い違い: uid の食い違いは SE-13 が断っていた。残っていた、ディレクトリが畳んだ綴りでの通過を、bind した項目の `cn` との一致で断った (42d)。実機で `cn` が返ることの確認が残る (prs の「次のセットアップで確かめること」)。

**残ること**:

- 精査自体の限界: 稼働中の環境と配備の設定 (前段のプロキシ・LXD・IdP)・Rust の実行・ブラウザ・上流のソフトウェア (Samba・coolwsd・yrs・sevenz-rust2 など) の実行時の挙動は、静的な読みの外にあった。直した 79 件の実機での確かめは、[security-review-fixes-2026-10-12.md](../../prs/security-review-fixes-2026-10-12.md) の各段の「次のセットアップで確かめること」に残した ([device-verification-pending-2026-10-13.md](../done/device-verification-pending-2026-10-13.md) から指す)。
- 42 の読みで見送ったもの: 3MF の zip の展開後の大きさと 1 つの `.model` の頂点・三角形の総数、FIT の `sessions` を JSON にして出す大きさ、three の各ローダー内側 (42c)。顔のクロップとストーリーボードの書き込みは、空き容量の下限に通していない (42a)。
- 閉じる前の最後の点検は回していない。

## 45. root を通す所と、同じ uid で同居するサービスの残り (SE-29 の残り)

**済 (2026-10-31)**: 3 件とも片づいた。45a は直した ([fuse-root-from-other-processes-2026-10-31.md](../../prs/fuse-root-from-other-processes-2026-10-31.md))。45b・45c は読んで欠陥なしと分かり、番人の試験を足した (根拠は [方針](../../plan/open/security-leftovers-fixes-2026-10-30.md) の 45b・45c の行)。以下は着手前の事実の記録。この文書は 39・42・46・47 が別のセッションで続いているので、まだ `done/` と `-remaining` に分けていない。全部が済んだとき (または 45 の外が残るとき) に CLAUDE.md の分け方で分ける。

- FUSE は uid 0 を、持ち主・ACL の判定なしで通す (`attr.rs`・`def.rs`・`inode.rs`)。SE-29 は smb.conf で smbd が root で時刻と DOS 属性を書き直す経路を止めただけなので、将来 smbd に別の root の再試行が増えると同じ穴が戻る。代案は、uid 0 を通す範囲をバックエンド自身の要求だけに絞ること。
- 同じ uid のサービスが互いの `/proc` を見られない状態 (SE-38 の `PrivatePIDs=yes`) は、rag-ai の 5 つのユニットに限る。ほかに同じ uid を共有する組があるかは調べていない。
- coolwsd は WOPI ホスト (アプリ自身、`host.docker.internal:28080`) を外部データの取得先に暗黙に加える (SE-53)。アプリが認証なしで返す GET があれば、文書の中身から読みうる。

## 46. 精査の修正で残った、サーバー側の小さな欠陥 (残り)

どれも [security-review-fixes-2026-10-12.md](../../prs/security-review-fixes-2026-10-12.md) の該当する段の「気づいた別の問題」に詳細がある。

- **強制ログアウトと SMB** (段 1): **済 (2026-10-31、46a)**: SMB の有効化はその場で確かめたサインインを求め、強制ログアウトは SMB の行の削除を待つ ([prs](../../prs/smb-enable-fresh-login-2026-10-31.md))。以下は着手前の事実。本番の Samba 4.19.5 での `pdbedit -x` の終了コードは root が要り未確認 (行の有無で決めるので影響しない)。IdP でパスワードを変えただけで強制ログアウトをしないとき、WebDAV のキャッシュと SMB の有効化は最長 60 秒、古いパスワードで通る。`pdbedit -x -u` の終了コードは本番の Samba 4.19.5 で未確認。強制ログアウトの `forget_user` は非同期で、完了を確かめる手段が無い。
- **容量** (段 3・10): **済 (2026-10-31、46b)**: チャットの録音の同時数と待ちの数、チャットのファイルの利用者ごとの総量、リクエストの添付の数と大きさ、ジョブの出力のダウンロード用の保持の総量に上限を付けた ([prs](../../prs/per-user-limits-2026-10-31.md))。残り: AI のツールが会話に作るファイル (`run_code` の図・生成物) は、作る側では総量を測らない (次の添付と録音の送信で数えられ、断られる)。変換・高解像度化・生成の出力は、保存先のフォルダに入る分には利用者の総量の仕組みが無い (空き容量の下限だけ)。以下は着手前の事実。空き容量の下限は「最後の余白」を守るだけで、チャットの送信と変換・高解像度化の出力に、利用者ごとの件数・総量・同時数の上限が無い。
- **共同編集** (段 10): **済 (2026-10-31、46c)**: 分割と `clear()` の作業量も歩数から引き、使えなくなった文書はセッションを外し、yrs の `read_string` と `Range<u32>::decode` に検査を足した ([prs](../../prs/collab-work-limit-yrs-checks-2026-10-31.md))。上流への報告は所有者が行う。以下は着手前の事実。`work_limit` は走査の歩数だけを数え、`conflicting_items.clear()` の時間とブロックの分割の作業量は数えていない。歩数を使い切ると、その文書は閉じたセッションとして残り、書き込み権のある 1 人が、自分が開けるファイルの共同編集を落とせる。yrs の `read_string` は `from_utf8_unchecked`、`Range<u32>::decode` は `clock + len` を検査なしで足す (上流への報告は所有者が行う)。`vendor/yrs` は registry の写しなので、`cargo audit` は yrs を path 依存として見る。
- **共同編集の `Any::decode`** (段 10): **欠陥なし (2026-10-31、46c)**: `MAX_ANY_DEPTH` (128) は SE-63 の df17599c で入っていた (試験 `a_value_nested_without_end_is_refused_not_recursed`)。以下は誤った記述。入れ子の深さに上限が無い (確認役の指摘で見つかり、調査・方針に項目が無い)。yrs の中にあるので、46 の共同編集の行 (46c) で直す。
- **AI チャット** (段 8): 承認した操作の実行の束縛 (SE-31) は `task_delegate` の子のループにだけ効き、yt-dlp・ファイル編集・MCP 呼び出しなどは実行の途中でセッションが終わっても最後まで走る。`WEB_SEARCH_KIND` や `mcp_call` など行を名指ししないカードの結果は、続きのターンの行へ渡る (SE-33)。変換の停止スイッチの見直し (SE-78) は呼び手ごとに持つ形のまま。
- **写真** (段 4): **済 (2026-10-31、46d)**: 空の人物の削除 API と画面、持ち主側を含む重い読みの門、共有の語の検索の順位を訪問者に見える文書だけで付ける形にした。SSE の再接続は AR-91 で済み ([prs](../../prs/photo-person-delete-gate-lexical-2026-10-31.md))。以下は着手前の事実。クラスタが 0 本になった人物を消す手段が無い (SE-1)。公開の `list_public_photo_assets` と owner の `list_similarity_groups` は、重い読みの門の外にある。lexical 索引の BM25 の順位に、隠れたフォルダ名の影響が残る (SE-5。当否は漏れない)。PhotoExplorer の SSE の再接続は、429 で失敗した購読を作り直さない。
- **GPU と変換器** (段 6): **済 (2026-10-31、46e)**: CPU 指定は lavapipe で動くようにし、私有の `/dev` に pts を足し、`AI_EDIT_BACKUP_DIR` の symlink を断った ([prs](../../prs/converter-gaps-cpu-pty-backup-link-2026-10-31.md))。以下は着手前の事実。dev の realesrgan-ncnn-vulkan は CPU の指定 (`-g -1`) に `invalid gpu device` と答えるので、`AI_IMAGE_UPSCALE` の CPU 指定は動かない (この精査より前からの欠陥)。私有の `/dev` に `/dev/pts` は入れていないので、pty を使う MCP サーバーは動かない。`AI_EDIT_BACKUP_DIR` の先が symlink の場合は `create_dir_all` が辿る。
- **試験の揺れ**: 全件を流したときだけ落ちる試験は、今は無い。2026-10-26 に原因を特定して直した。全件を流して新しい揺れが出たら、この件として扱う。

## 47. 精査の修正で残った、クライアント側の小さな欠陥

どれも [security-review-fixes-2026-10-12.md](../../prs/security-review-fixes-2026-10-12.md) の段 11・段 12 の「気づいた別の問題」に詳細がある。

- **モバイルの自動削除** (SE-50): 行わないと決めた (2026-10-31、[security-leftovers-fixes-2026-10-30.md](../../plan/open/security-leftovers-fixes-2026-10-30.md) の 47a)。サーバーは内容のハッシュを持たず、足すには全部の書き込みの経路でハッシュを持ち続けるか、整理のたびに全写真を読み直す必要がある。残る根は 2 つ: 月のフォルダに書ける別の主体が、初回同期の前に同名・同サイズのファイルを置くと、その時点の mtime・ctime が基準になる。同期後にサーバー側で改名・移動した写真は、自動削除の対象から外れ続ける (記録を作り直す手段は同期履歴の消去だけで、消すと前の根が戻る)。
- **3D・fit** (SE-45・SE-46): three を上げたときの見直し。`FBXLoader` の二段書き込み (FBX は Worker に移せず、ローダーに渡す前の予約名の事前検査 `fbxReservedNames.ts` にした)、`usdParse.ts` (`USDLoader.parse` の読む側の写しなので古くなる)、`USDComposer` (外へ出る道が増えていないか。`usdImport.ts` の `composeUsd` のコメントに書いた)。USDZ の外のテクスチャは 47b で止めた。
- **ビューアの負荷** (段 12): **済 (2026-10-31、[viewer-load-limits-2026-10-31.md](../../prs/viewer-load-limits-2026-10-31.md))**。以下は着手前の事実の記録。ブラウザでの実測は未実施のまま。 EAGLE の回路図の予算はファイル全体で共有され、シート 1 で尽きると後のシートにも一部のみ描画の印が付く (安全側)。KiCad PCB のフットプリントの polygon・poly の点は、SE-70 の予算 (`MAX_PACKAGE_SHAPES`) の外にある。VoxPreview は遠い並びで three の `Box3` とカメラ中心の精度が荒れうる。XYZI チャンクの数の上限は無い。GenBank の `readExpr` は operator ごとに `c.s.slice(c.i)` で残りを切る (V8 では安い)。location の継続行の連結と feature の数にも上限が無い。VcdPreview の値の列は、読み込んだ変数の数だけ全行を書式化する。ブラウザの主スレッドでの実測は、vitest (node) だけで、実機では未実施。
