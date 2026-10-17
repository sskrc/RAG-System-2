# 公開のリンクの錠前を LinkGate 1 つにし、HTML のエスケープとパーセントエンコードを 1 つずつにした (段 H3、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 H3 (AR-30)。

共有と公開ページは、合言葉の錠前を別々に持っていた:

- 解錠の Cookie の名前・署名・確かめ方
- 解錠の処理 (Cookie を持っていれば数えない・合言葉の照合・401 と 429・Set-Cookie の属性)

合言葉の照合と試行の回数 (`check_link_password`) だけは 1 つだった。

HTML のエスケープは 4 つあった: shares・pages の `escape_html`、pages のディレクトリ一覧のクロージャ (`'` を逃がさない)、WebDAV の XML。パーセントエンコードは、同じ文字集合の実装が 3 つあった (util・WebDAV の 2 つ)。

## 変えたこと

- `api::link_gate::LinkGate { scope: Share|Page, id, password_hash }`:
  - `unlocked`: 合言葉が無いか、解錠の Cookie を持つか
  - `require_unlocked`: そうでなければ 401
  - `unlock`: Cookie を持っていなければ合言葉を試行の予算つきで確かめ、200 と Set-Cookie。誤りは 401、予算切れは 429
  共有は `share_gate`、公開ページは `page_gate` から使う。`check_link_password`・`password_attempt_keys`・`LinkPasswordCheck` は util から link_gate に移した (外からは呼ばない)。
- HTML のエスケープは `api::util::escape_html` の 1 つにした。共有の OGP のページ、公開ページの合言葉の画面、ディレクトリの一覧が使う。ディレクトリの一覧も `'` を逃がすようになった。WebDAV の XML のエスケープは別に残した。XML 1.0 が持てない文字を置き換えるという、XML の規則があるため。
- パーセントエンコードは `api::util::percent_encode_component` の 1 つにした。WebDAV の 2 つの写しを消した。
- 番人 `link_gate::guard_tests::markup_is_escaped_and_urls_encoded_in_one_place`: util と WebDAV の外の本番のコードで `&amp;` を書くエスケープ、util の外で 16 進の表を持つと落ちる。

Cookie の名前 (`share_<token>`・`page_<slug>`)、値、属性、答えの形は変えていない。

## 確かめたこと

- 試験: 合言葉の予算の試験 (IPv6 の /64 を 1 人と数える・当てられているリンクでも正しい合言葉で開く・1 人の予算・同時の試行・途中で切れた試行) を link_gate に移した。共有の Cookie の試験 (新しい合言葉は古い Cookie を通さない・合言葉の無い共有は Cookie を求めない) と、番人も通った。全体の試験 1514 件と clippy が通った。
- dev:
  - 合言葉付きの共有: 中身は 401。誤りは 401。正しい合言葉で 200 と `share_<token>` の Cookie (HttpOnly・SameSite=Lax・Path=/)。Cookie で中身が読めた
  - 合言葉付きの公開ページ: 401 (合言葉の画面)。誤りは 401。正しい合言葉で `page_h3-page` の Cookie。Cookie で中身が読めた
  - 共有の Cookie では、公開ページは開かない (401)
