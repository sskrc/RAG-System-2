# 呼び手の身元をヘッダでなく Principal で渡すようにした (段 H1、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 H1 (AR-25)。

これまで、認証のミドルウェアは呼び手の uid を、要求のヘッダ `X-User-ID` に書き込んでいた。ハンドラはそれを 4 通りの読み方で読み戻した:

- `extract_uid` (欠ければ NOBODY_UID)
- `try_extract_uid` (欠ければ 401)
- 抽出子 `AuthUid`
- 抽出子 `VisibleInode`

内部トークンは、持ち主が `X-User-ID` で好きな uid を選べた。公開の共有は、所有者の uid をヘッダに書いて内部のハンドラを呼んでいた。`X-User-Is-Admin` も書いていたが、誰も読んでいなかった。SMB の 2 つのハンドラは、ヘッダを自前で読んでいた。

## 変えたこと

- `api::principal::Principal { User(uid), Worker, AiNode }`: ミドルウェアは、これを 1 つ要求の extensions に入れるだけにした。どのヘッダにも書かず、ヘッダを剥がすこともしない。
  - セッション・WebDAV のログイン・無認証の運用者: `User`
  - 内部トークン: `Worker`。uid 0 として振る舞い、ヘッダで uid を選べない
  - AI ノードのトークン: `AiNode`。身元は無い
- 抽出子 `AuthUid` (`api::principal`) が、Principal から uid を出す。無いとき (ミドルウェアの外、AI ノード) は 401。`extract_uid`・`try_extract_uid` と、util にあった NOBODY_UID の再公開は消した。`require_admin` も Principal を読む。
- 約 90 のハンドラを `AuthUid` で受けるようにした。ヘッダをほかの用途 (Range・Content-Length・クライアントの住所など) に使うハンドラは、ヘッダも受ける。uid をヘッダから読んでいた補助の関数 (ファイルが見えるか・変換のジョブの持ち主・SQLite のパス・監査の絞り込み・WebDAV の各メソッド・SMB) は、`uid` を引数で受ける。
- 公開の共有から所有者として内部のハンドラを呼ぶ所は、`ScopedShare::owner()` が出す `(AuthUid, 転送するヘッダ)` を渡す。転送するヘッダは訪問者の `Range` だけ。`PublicShareTarget` も `owner`・`forwarded` を持つ。番人 `owner_impersonation_only_comes_from_a_scope_check` は、share_scope の外の本番のコードで `AuthUid(..)` が値として作られないことを確かめる。
- 番人 `principal::tests::no_identity_travels_in_a_header`: 本番のコードに `"X-User-ID"`・`"X-User-Is-Admin"`・`"X-Role"` の文字列があれば落ちる。
- ヘッダを送る側も直した:
  - RAG のインデックスのワーカーは `X-User-ID: 0` を送らない。
  - ai-worker の `backend_headers` は、トークンだけを付ける (使われていなかった `user_id`・`admin` の引数は消した)。
  - Caddy は `X-User-ID`・`X-User-Is-Admin` を剥がさない (意味が無くなった)。`X-Internal-Token` は今までどおり剥がす。
- docs/setup.md と docs/architecture.md の「内部トークンは `X-User-ID` を選べる」を、「管理者 (uid 0) として通る」に直した。

ルーターの層の分け方 (公開のルーターがミドルウェアの外にあること、`/api/auth/` などの前方一致の素通し) は段 H2 で直す。調査の AR-25 には、その部分だけを残した。

## 確かめたこと

- 試験:
  - 内部トークンでヘッダに 10001 と書いても、user/info は uid 0
  - AI ノードのトークンは、許された 1 本の外では 403
  - 本番のコードに身元のヘッダの文字列が無い
  - 共有の所有者の身元は share_scope の中でだけ作る
  ほかのハンドラの試験は、`AuthUid` を渡す形に書き換えた。全体の試験 1513 件と clippy が通った。
- dev:
  - 無認証の運用者の user/info は uid 1000。`X-User-ID: 4242` を付けても 1000
  - 一覧・管理者のルート・SMB の状態・アップロード・読み出し・削除が通った
  - 公開の共有の中身が所有者の身元で読めた
  - バックエンドのポートに内部トークンと `X-User-ID: 1000` で問うと、uid 0 (root) が返った
  - AI ノードのトークンは user/info で 403、worker-config で 200
  - アップロードしたファイルを、インデックスのワーカーが内部トークンで処理した
