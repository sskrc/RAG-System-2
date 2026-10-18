# ファイルを変える入口を FileOps の 1 つにした (段 S1〜S6、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 S1〜S6。
調査: [architecture-review-2026-10-10.md](../research/done/architecture-review-2026-10-10.md)。AR-13・AR-16・AR-19 は本文から消し、AR-10・AR-14 は残りだけに書き換えた。

木とファイルの中身を変える入口は、Web・共有の訪問者・WebDAV・WOPI・共同編集・AI チャット・run_code・変換・高解像度化・FUSE の 10 系統あった。それぞれが認可・ストアの書き込み・イベント・書いた人の記録・監査・可視性の直しを自分で並べ、入口を足すたびに何かが欠けていた。FUSE と画像の回転を除く全部が `fsops::FileOps` を通るようになった。

## 変えたこと

| 段 | AR | コミット | 何をしたか |
| --- | --- | --- | --- |
| S1 | 14 | 8c8e7b4f | `fsops` (FileOps・Policy・Actor/OpCtx/Source・NewChild・Effects) と、管理者の判定を 1 つにした `AdminResolver`。番人のテスト `the_tree_changes_only_through_file_ops` |
| S2 | 16 | 8c8e7b4f | inode_visibility を、木を変えるストアの書き込みと同じトランザクションで直す。呼び手の約 30 か所の直しを消し、起動時に確かめて作り直す |
| S3 | 13 | 8c8e7b4f | フォルダの作成を `mkdir`・`mkdir_p` に。アップロードの途中のフォルダは DirectoryCreated |
| S4 | 19・11 | cc7a5d7c | 本文の受け取りを `staging::Staged` の 1 つのループに。`plan_create`・`commit_create`・`plan_replace`・`replace_contents` |
| S5 | 10・14 | 5b07e0a8・d14309eb | AI チャット・run_code・変換・高解像度化・共同編集の保存を FileOps に。監査の行を全部の入口で同じ形 (source・action・authority_uid・actor_uid・ino・full_path) に |
| S6 | 13 | 92959733 | コピー・移動・名前の変更・削除を `copy`・`rename`・`delete` に。WebDAV の上書きは `set_aside`・`drop_set_aside`・`restore` |

## 判断したこと

- **段 S2 を段 S3〜S6 より先にした。** 可視性をストアの書き込みの中で直せば、入口を移す前に呼び手の直し (約 30 か所) を全部消せる。後に回すと、移す入口ごとに直しを運び、移さない入口 (FUSE) のためにも残すことになる。起動時の検査は dev で 4 フォルダのずれを見つけて作り直した。古い直し方が漏らしていた分である。
- **番人は「まだ移していない入口の表」を持つ。** ストアの書き込みの関数を呼ぶこと、ファイルのイベントを組み立てること (パターンは除く) を、fsops・storage・stores の外で断る。移していない入口は段の名前と並べて表に載せ、移したのに表に残っていても落ちる。今の表は画像の回転 (段 S9) と FUSE (段 S12) だけ。ブラウザへのイベントの流れが削除の名前を伏せるために作り直す 1 か所は、理由を付けて外した。
- **書いた人は Actor が決める。** 共有の訪問者は NOBODY を記録する。記録しないと所有者 (共有の作成者) に戻り、`/relative` がその権利で解けるからである。共同編集の保存は `Actor::Collaboration { saver, author }` で、権利は保存した人、書いた人はセッションが決めた author。コピーは元の書いた人を引き継ぐ。
- **出どころ (Origin) は Spent と Kept の 2 つ。** 受け取った本文・ジョブの出力・ダウンロードはストアが動かせれば動かし、チャットの添付と高解像度化の出力 (ダウンロードにも使う) は写す。
- **ジョブの出力は次の空きの名前に入る (`create_unique`)。** 変換は `stem_1.ext` を自分で探していて、高解像度化は名前が埋まっていると失敗していた。
- **WebDAV の上書きの退避は FileOps の中に置いた。** 隠し名への退避はイベントを出さない (元の名前に戻るか、消える)。外に置くと、イベントを出さずに木を変える所が fsops の外にできる。
- **監査の行の action は操作だけにした。** 出どころは source の列に書く。共有の訪問者の行は actor が無く、リンクは detail に書く。ワーカーの `POST /internal/logs` は uid を受け取らない (内部トークンで好きな uid の行を作れた)。
- **rich metadata は中身を書くたびに作り直す。** 置き換えの多く (WebDAV・WOPI・PUT) は古い中身の説明を残していた。テキストの保存のように抽出するものが無ければ何も走らない。抽出をパイプラインに移すのは段 H12 で、そのときは FileOps の 1 か所を直す。

## 段の途中で見つけて直したこと

- アップロードの途中のフォルダは FileCreated で知らされ、ファイルのワーカー 5 本が無い blob を探していた (AR-13)。
- 並行のアップロードが同じフォルダを作ると、後の要求が 500 になった。`mkdir_p` は相手の作ったフォルダに入る。
- yt-dlp の overwrite は、取り込みが埋まった名前を断るので効かなかった。中身の置き換えになる。
- run_code の保存は書いた人を記録していなかった。
- Web のコピーは拡張属性を落とし、上のフォルダの可視性を直していなかった。途中で失敗した写しも残していた。
- 変換の失敗の監査の行は、サーバーの blob のパスを名乗っていた。gid は 1000 の直書きだった。
- WOPI の PutFile は、見えないファイルに 403 を返していた (SR-54 では 404)。
- `check-code-doc-refs.py` が、docstring の例に消した番号を書いていて落ちていた (自分は追跡外のうちに試していた)。

## dev で確かめたこと

- S1〜S3: 入れ替えた最初の起動で 4 フォルダの可視性のずれを見つけて作り直し、2 回目は何も言わない。Web の mkdir (2 回目は 409)・path 付きのアップロード・`upload/dirs`・WebDAV の MKCOL (201・405・親が無ければ 409)。イベントは directory_created だけ。
- S4: multipart の新規 201・上書きなし 409・上書き 200 で ino と uuid がそのまま。分割アップロードは path 付きで 201、欠けたチャンクは 400 で一時ディレクトリも残らない。WebDAV の PUT は 201・上書き 204・フォルダには 409。PUT /files の生と JSON・WOPI の PutFile で中身が変わる。書き込みを許した共有へのアップロードと上書きで、書いた人が NOBODY。
- S5: mp3 を wav に 2 回変換して `f4-probe.wav` と `f4-probe_1.wav`、png を 2 回高解像度化して 2 つ。スキーマが変わったので DB を作り直した (audit_logs 以外の行を全部写した。旧ファイルは `/srv/rag-data/metadata/metadata.db.bak-s5-2026-10-17`)。ログ画面 (ヘッドレス Chrome) に web/CREATE・index/COMPLETE などが全体のパスで並ぶ。
- S6: Web の一括コピー 2 回で「s6-src」「s6-src copy」(中身も)、自分の中へのコピーは skipped。名前の変更・移動・フォルダの削除。WebDAV の COPY 201・Overwrite: F で 412・T で 204、MOVE 201、自分の中への MOVE 403、DELETE 204。隠し名は残らない。

- AI チャット (dev のモデル、全権の許可): フォルダの作成と write_file、読んでからの編集、移動、ファイルとフォルダの削除がどれも通り、監査は chat の mkdir・create・replace・rename・delete で全体のパス。
- 書き込みを許した共有の訪問者: フォルダの作成 201・名前の変更 200・削除 200。監査は source が share、actor_uid が無く、detail にリンク。

## 確かめていないこと

- AI チャットの yt-dlp の取り込みと run_code の保存は、単体テストだけで dev のモデルに呼ばせていない。

## 後に回したこと

- FUSE の名前の操作と書き込みは段 S12 で FileOps を通す。今は監査の行が全体のパスの代わりに名前か `ino:N` を書き、新しいフォルダは常に ACL を下に渡す (AR-14 の残り)。
- 画像の回転は段 S9 (`replace` で書く) で FileOps を通す。
- ACL の変更と WebDAV の PROPPATCH は監査の行を書かない (AR-10 の残り)。
