# ファイルの中身の応答を serve_ranged 1 つにした (段 H5、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 H5 (AR-29)。

ファイルの中身を返す経路が 5 つあり、それぞれが 200・206・416 を組み立てていた: ダウンロード・WebDAV の GET・公開ページ・写真のプレビュー・チャットの添付。Range の解釈 (`common::http::parse_byte_range`) は共通だった。HEAD を扱うのは WebDAV だけ、ETag と 304 は写真のプレビューと WebDAV だけだった。ダウンロードのコメントは「same ETag」と書いていたが、ETag を付けていなかった。

## 変えたこと

- `api::serve::serve_ranged(file, request, head_only, base)`: 開いたファイルを、次の形で答える。
  - Range が 1 つなら 206、ファイルの外なら 416、ほかは 200
  - ETag は、開いたファイルの更新時刻と大きさから作る。`base` が自分の ETag を持っていれば、それを使う (WebDAV の inode の版)
  - 範囲の無い要求の `If-None-Match` が ETag と同じなら 304
  - HEAD は同じヘッダで本文なし
  呼び手の `base` (Content-Type・キャッシュの規則・利用者の中身の守り) の上に、状態・長さ・`Accept-Ranges`・ETag を置く。ETag と `Accept-Ranges` は足さずに置き換える。WebDAV の `base` はどちらも持っているので、足すと 2 つになっていた。dev で見つけて直した。
- 5 つの経路は、どれも `serve_ranged` を呼ぶ:
  - `files::get_file_content_impl`
  - `webdav::handle_get` (フォルダの HEAD だけは自分で答える)
  - `pages::published_file_response`
  - `photos::preview::serve_preview_file`
  - `ai_chat::get_attachment`
  写真のプレビューの別名 (`resolve_preview_range`・`PreviewRange`) と、それを試すだけの写しの試験は消した。
- ダウンロード・公開ページ・添付にも、ETag と 304 が付くようになった。
- 番人 `serve::guard_tests::ranges_are_answered_by_serve_ranged`: serve.rs の外の本番のコードで、部分の `Content-Range` を書くか `PARTIAL_CONTENT` を使うと落ちる。速さの試験 (`system::get_speed_test`) だけは、ファイルでなくメモリで作るバイトなので外した。

## 確かめたこと

- 試験: 全体・一部・ファイルの外・HEAD・304、範囲のある要求は ETag に関わらず 206、ETag と Accept-Ranges が 1 つずつ。全体の試験 1515 件と clippy が通った。
- dev:
  - ダウンロード: 200 (ETag 付き)・`bytes=2-4` は 206 で `234`・`bytes=50-` は 416 (`bytes */10`)・ETag の `If-None-Match` は 304
  - WebDAV: `bytes=-3` は 206 で `789`。HEAD は 200 で Content-Length 10、ETag と Accept-Ranges は 1 つずつ
  - 公開ページ: `bytes=0-1` は 206
  - 写真のプレビュー: 206、ETag の 304
