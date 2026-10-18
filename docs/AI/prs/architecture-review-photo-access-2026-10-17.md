# 共有の写真の道・一覧・ダウンロードも、所有者と同じハンドラにした (段 H6b、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 H6 (AR-24 の残り)。前の段: `architecture-review-file-access-2026-10-17.md` (1 つのファイルの道)。

段 H6a のあとも、共有の訪問者の道には所有者と別のハンドラが残っていた。

- 写真のギャラリーの道 12 本 (search・summary・cameras・places・events・assets/:id・assets/by-file/:uuid・preview・high-quality・people・face-clusters・faces/:id/thumbnail・similarity/groups のうち共有で読めるもの)。共有の写真の範囲 (`SharePhotoScope`) で絞り、応答の型 (`Public*`) も、URL を作る関数も、共有の側に別にあった。
- 写真のプレビューを `?uuid=` で引く `/preview`。見えるかの判定を自前で書き直していた。
- ダウンロード。ZIP の作り方は共有していたが、受け口は所有者の `files/download_batch` (inode の id) と共有の `download` (uuid・path・アルバム) の 2 本だった。
- 共有のフォルダの一覧は、子の型に `PublicShareInfo` (共有そのものの情報) を使い、パスワード・期限・権限に作り物の値を詰めていた。

フロントも、写真の apiBase を `SharedView` が組み立てて `PhotoExplorer` に渡し、オーバーレイには `photoApiBase` を別に渡していた。ビューアへ `shareSubPath` を渡す道が 64 ファイルに残り、URL を作る所はもう読まず、キャッシュの鍵に混ざるだけだった。

## 変えたこと

- 写真: `api::photos::PhotoAccess` (抽出子) が、読む人と範囲を決める。
  - ルートに `:token` が無ければ所有者の側で、呼び手の可視性でライブラリ全体を読む。
  - あれば共有の訪問者で、開いていて解錠された共有の写真の範囲を、作者の可視性で読む。
  - ハンドラは「何を見せるか」(`catalog_scope`・`gate`・`sees`) と「どう名乗るか」(`asset_response`) を、これに聞く。共有では写真の `virtual_path` が共有の中のパスになり、URL は共有の根から作る。前の `share_path` は `virtual_path` と同じ値なので消した。
  - ギャラリーの一覧 (検索・場所・人・顔のクラスタ・似た写真・ストリーム) は、共有では写真モードが要る (`require_gallery`)。写真 1 枚の詳細とプレビューは、ファイルの共有からも読める。
  - 共有で写真を多く読むもの (場所・顔のクラスタ・似た写真) は、`PhotoAccess::heavy` で重い読み出しの門を通る。番人の試験は、写真のハンドラで `fill_page` を使うものが `.heavy(` を通ることを見る。
- `api::photo_routes(prefix, owner)`: ギャラリーの道を 1 か所に書き、`/api/fs` と `/api/v1/public/shares/:token` に載せる。所有者の側には人の命名 (POST people) を足す。アルバム・人の編集・顔の付け替えは、所有者の道だけにある。
- 共有のストリームは、同じ `stream_photo_events` から `shares::shared_gallery_events` に分かれる (共有と送り元ごとの本数の上限、共有が消えたら閉じる)。
- 写真のプレビューをファイルの道に入れた: `files/:uuid/preview` (`file_routes`)。共有のフォルダの一覧と、共有のページの OGP の画像は、これを名乗る。共有の `/preview?uuid=` と、そのハンドラを消した。
- ダウンロード: `api::download` の 2 本を `/api/fs` と共有の根に載せる (`download_routes`)。
  - `GET download?uuid=`: ファイルは添付で、フォルダは ZIP で、流しながら返す。共有では `?uuid=` 無しで共有そのもの (アルバムも) を返す。
  - `POST download { uuids }`: 選んだものを 1 つの ZIP にする。各項目は自分の名前で入る。アルバムの写真は、アルバムが並べる名前で入る。
  - 読む人は `file_access::Reader` (所有者か、共有の訪問者か) で、uuid を 1 つずつ `resolve` する。`FileAccess` の抽出子も、これの上に作り直した。
  - 消したもの: 所有者の `files/download_batch` (`DownloadBatchRequest`)、共有の `download` の 2 本のハンドラ、`paths` で選ぶ形、`collect_share_zip`・`build_zip_download_response`。
- 共有のフォルダの一覧は `ShareEntry` (名前・種類・大きさ・時刻・uuid・プレビュー・MIME) にした。
- `share_scope::ScopedShare` は、確かめが済んだ証しと作者の uid (書き込みの `Actor::ShareVisitor` に使う) だけを持つ。作者の身元 (`AuthUid`) を作って所有者のハンドラを呼ぶ `owner()` と、訪問者のヘッダを写す欄は、使う所が無くなったので消した。番人の試験は、共有の道に関わる 4 つのファイル (shares・file_access・photos/access・download) のどこでも `AuthUid` の値が作られないことを見る。
- 共有の写真の写しのハンドラ 12 本、`Public*` の応答の型、`public_photo_asset_response`・`public_search_hit`・`public_similarity_group_response`・`ensure_photo_share_context`・`public_share_file_url`・`scope_photo_asset`・`scope_photo_face` を消した。
- フロント:
  - `PhotoExplorer` は `shareToken` だけを受け、道の根を `api.photosRoot(shareToken)` で決める。オーバーレイも同じ (`photoApiBase` を消した)。共有かどうかで残る判定 (人の編集・選択・アルバムと場所のタブ・プレビューの作り直し) は、訪問者に何をさせるかで、`PhotoExplorer` が `shareToken` から 1 回決める。
  - `shareSubPath` をビューア・レジストリ・オーバーレイ・共有の文脈から全部消した。
  - ダウンロードは `api.download(token?, uuid?)` の 1 つ。所有者の 1 項目のダウンロードも、ブラウザが流しながら保存する形になった (前はファイル以外を blob にしてメモリに持っていた)。
  - 契約の試験 (`apiRoutes.contract.test.ts`) は、`photo_routes`・`download_routes` の道と `api.download` の呼び出しも読む。

## 確かめたこと

- 試験:
  - 共有の写真の URL が共有の根のファイルの道・写真の道で、ルーターの道であること (ハンドラが答え、fallback の 404 にならない)。一覧のプレビューの URL も同じ。
  - 共有の検索は共有のフォルダの中だけを数える。名前の入った検索は所有者と同じ写真を返す。場所は共有の写真のものだけ。
  - 名前を失った共有の根はライブラリ全体に広がらない (ルーター越しの詳細とプレビュー)。
  - 共有のストリームは送り元ごとの上限で 429 になり、作者自身のギャラリーの枠を使わない。
  - 似た写真の一覧は、共有では重い読み出しの門で待つ。
  - 選んだものが上限を超えるダウンロードは、何も引く前に 413。
  全体の試験 (Rust 1515 件、フロント 1819 件)・clippy・tsc・eslint が通った。
- dev: フォルダ (写真 149 枚) を写真モード付きで共有して確かめた。
  - 所有者と共有で、ギャラリーの全部の道が 200。共有の写真の URL は共有の根のもので、`virtual_path` は共有の中のパス (`/IMG_….jpg`)。応答の URL (サムネイル・プレビュー) はどちらも 200。
  - 共有の summary は 149 枚。共有の外の写真の詳細は 404。共有の中の顔のサムネイルは 200、外の顔は 404。
  - 共有から人を名付けるのは 405。写真モード無しの共有では、検索・場所・ストリームが 403 で、写真 1 枚の詳細は 200。古い `photos/search-assets` は 404。
  - 一覧の `preview_url` は `files/<uuid>/preview` で 200 (所有者の側も 200)。共有の外のファイルは 404。古い `/preview?uuid=` は 404。ファイルの共有のページの og:image も、この道で 200。
  - ダウンロード: 所有者のファイルは添付、フォルダは ZIP (2 件)、選んだもの 3 件は ZIP。`uuid` 無しは 400、古い `download_batch` は 405。共有では、全体・中のファイル・サブフォルダ・選んだものが返り、共有の外は 404 (選んだものに混ぜても 404)。アルバムの共有は全体 (3 件) と選んだもの (1 件) が返った。
