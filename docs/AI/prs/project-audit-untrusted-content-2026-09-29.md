# 監査 段 4 の残り: HTML プレビューの埋め込み (PA-38・PA-189) (2026-09-29)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 4 と段 17 の PA-189 (同じ effect を触るので同じ PR)。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) の PA-38・PA-189 (直したので本文から消した)。段 4 の前半は [project-audit-untrusted-content-2026-09-28.md](project-audit-untrusted-content-2026-09-28.md)。

## 入ったもの

| 項目 | 何を変えたか | どこ |
| --- | --- | --- |
| PA-38 (high) | `resolve_relative_inode` は uid 1 つではなく `viewers` を受け、全員から各段が見えることを求める。`/files/:uuid/relative` は閲覧者と基準ファイルの所有者の 2 人を渡す。他人が共有のフォルダに置いた `report.html` の `../../private/secret.txt` は、作者が読めないので解決しない | `api/files.rs` |
| PA-38 | 共有の `/relative` は今までどおり作成者 1 人。結果は共有のルートに閉じていて、訪問者はそこを全部読める | `api/shares.rs` |
| PA-38 | HTML プレビューの srcDoc の先頭 (doctype があればその直後) に CSP の meta を差す。`connect-src 'none'`・`form-action 'none'`・img / media / font / style / script は `data:` と `blob:` だけ。スクリプトは動く (inline・eval・data:) | `utils/htmlPreviewSrcDoc.ts`、`Viewers/Code/TextEditor.tsx` |
| PA-189 (high) | 埋め込みはプレート / 分割のときだけ走る。編集の表示では 1 件も取らない | `Viewers/Code/TextEditor.tsx` |
| PA-189 | `fetchAsset` に残りの予算 (byte) を渡す。`readBodyUpTo` は `Content-Length` が予算を超えれば本体を読まずに断り、長さが無ければ読みながら超えたところで止める | `Viewers/Common/inlineHtmlAssets.ts` |
| PA-189 | 前の回は AbortController で止める。取得した資産は、そのファイルを開いている間、解決した URL で持っておく。1 文字打つたびに全部を取り直さない | `Viewers/Code/TextEditor.tsx` |

## 決めたこと

- **CSP の meta は `<head>` の中ではなく文書の先頭に置く。** メールのプレビュー (`buildMailSrcDoc`) は `<head>` の直後に差すが、あちらはスクリプトを消してから sandbox="" で描く。HTML プレビューはスクリプトが動くので、`<html><script>…</script><head>` と書かれた文書では、`<head>` の後ろの meta より先にスクリプトが走る。先頭に置けば、パーサは暗黙の `<head>` にそれを入れる。doctype より前に何かを置くと quirks モードになるので、先頭の doctype (前の空白とコメントも) の直後にする。
- **所有者の検査は、`/relative` を使う全部のビューア (3D のテクスチャ・Markdown の画像なども) に効く。** 作者が読めないファイルを参照している文書は、閲覧者に見えていても、その参照が出なくなる。スクリプトの無いビューアでは害が無かった参照だが、参照を「作者が読めたもの」に揃える方が単純で、正当な使い方 (自分の文書から自分のファイル・グループのフォルダの中) は変わらない。
- **資産のキャッシュはファイルを開いている間だけ。** 別の場所で変えた画像は、開き直すと新しくなる。ETag で確かめるのは、取り直しの回数を増やすのでやめた。

## 残したもの

- **PA-315 (low、新規)**: 閲覧者が自分で置いた HTML (他人からもらったものをアップロードした場合など) は、作者 = 閲覧者なので所有者の検査が効かない。CSP はネットワークへの要求を止めるが、フレーム自身の移動 (`location = …`、`<meta http-equiv="refresh">`) とクリックさせたポップアップの URL は止められない。スクリプトを含む文書で `..` の参照を埋め込まないか、スクリプトを既定で止めるかは、段 4 の項目として残した。
- PA-193 の残り (本文 API がユーザーの .js をスクリプトとして読める型で返す) と、SPA の `script-src 'self'` の CSP は、段 4 に残っている。今回の `fetchInlineAsset` は応答の型をそのまま data: URL に使う形のまま。

## 確認

- `cargo test --lib` 572 件 (1 件 ignored)。足したテスト: 作者 (2000) が読めない閲覧者 (1000) のファイルは `[1000, 2000]` では 404、両方が読めるファイルは解決する (`a_reference_resolves_only_to_what_its_author_can_read_too`)。`clippy --all-targets -D warnings` 0 件。
- vitest 66 ファイル / 956 件、tsc・eslint のエラー 0。足したテスト: CSP の位置 (`<head>` より前のスクリプトより先・doctype の直後)・中身 (`connect-src 'none'`、https: が無い) の 4 件、予算を渡すこと、`readBodyUpTo` (宣言された長さで 1 回も読まずに断る・長さが無くても途中で止める・収まれば型ごと返す) の 4 件。
- dev の実画面 (/api/* を CDP で全部模擬し、WebSocket は繋がない偽物に替えた。共有の dev には何も送っていない): `page.html` (同じフォルダの `logo.png` を `<img>` で参照し、`fetch` と `new Image()` で外へ出ようとするスクリプト付き) をエクスプローラで開いた。

| 段階 | `/relative` の取得 | フレームの中 |
| --- | --- | --- |
| 開いた直後 (編集の表示) | 0 回 | — |
| プレートに切り替え | 1 回 | `logo.png` は `data:image/png` で出る。`fetch` は失敗し、`connect-src` と `img-src` の違反が 1 件ずつ |
| 分割にして 1 行目に書き足す | 1 回のまま (キャッシュ) | 書き足した本文で描き直され、同じ結果 |

## PA-193 の残り: 本文の API がユーザーの .js / .mjs をスクリプトの型で返す

本文の API はユーザーのファイルを拡張子の型で返すので、`.js` / `.mjs` は `text/javascript` だった。アプリのオリジンのページなら `<script src>` でユーザーのスクリプトを読み込んで走らせられ、将来 `script-src 'self'` の CSP を入れても、ユーザーがアップロードしたファイルが「自分のオリジンのスクリプト」として通ってしまう。段 4 で「HTML プレビューの埋め込みとの互換を確かめてから決める」とした項目。

| 何を変えたか | どこ |
| --- | --- |
| アプリのオリジンの本文の経路 (ファイルの本文の全体と Range・アーカイブの中のファイル・WebDAV の GET) は、スクリプトの型 (`text/javascript`・`application/javascript` など) を `text/plain; charset=utf-8` で返す (`served_content_type`)。`nosniff` は前から付いているので、ブラウザはこれをスクリプトとして走らせない。公開ページ (`/pages`、自分の sandbox の方針で配る) は今までどおりスクリプトの型で返す | `api/files.rs`、`api/webdav.rs` |
| HTML プレビューの埋め込みは、`.js` / `.mjs` / `.cjs` の参照を、返った型に関係なく `data:text/javascript` で埋める (`withDataUrlType`)。module のスクリプトは JavaScript の型でないと走らない | `Viewers/Common/inlineHtmlAssets.ts` |

### 確認

- `cargo test --lib` 742 件 (足したもの 1 件: スクリプトの 3 つの型と `.mjs` の型が text/plain になり、ほかの型はそのまま、`nosniff` が付く)。clippy 0 件。
- vitest `inlineHtmlAssets.test.ts` 21 件 (足したもの 1 件: text/plain で返った `app.mjs` が `data:text/javascript` で埋まり、画像はそのまま)。eslint・tsc 0 件。

## PA-315 (low): 閲覧者が自分で置いた HTML は、閲覧者のファイルを埋め込んだうえでスクリプトで外へ出せる

HTML のプレビューは、文書の参照するファイルを `data:` URL にして srcDoc に埋め込む。閲覧者が自分で置いた HTML (他人から受け取ったものをアップロードした場合など) なら、作者 = 閲覧者なので PA-38 の「作者からも見えるものだけ」は効かず、`../` の参照で閲覧者のファイルが埋まる。srcDoc の CSP はネットワークを閉じるが、フレーム自身の移動 (`location`・`meta refresh`) やクリックさせたポップアップの URL にファイルの中身を載せて外へ出すことは止められなかった。

| 何を変えたか | どこ |
| --- | --- |
| 計画の 2 つの案のうち「スクリプトを既定で止める」。文書にスクリプト (`<script>`・`on…=`・`javascript:`) があれば、プレビューのフレームは `allow-scripts` 無しの sandbox で描き、上に「このページのスクリプトは止めています」と「スクリプトを実行」を出す。押したときだけ、そのファイルの間 `allow-scripts` で描き直す (sandbox はフレームを作り直さないと変わらないので key を替える)。スクリプトが無ければページは埋め込んだものを読めず、外へ出せない | `Viewers/Code/TextEditor.tsx`、`viewers.css`、`locales/{ja,en}/translation.json` |

もう 1 つの案 (`..` で基準のフォルダの外に出る参照を埋め込まない) は、スクリプトが動く間の同じフォルダのファイルを守れないので採らなかった。

### 確認

- 実画面 (dev の Vite のフロントを headless Chrome で開き、`/api/*` は全部 CDP で模擬。GET 以外は送らない): スクリプトと画像の参照を持つ `page.html` をプレートで開くと、フレームの sandbox は `allow-popups` だけで、注意と「スクリプトを実行」が出て、参照は埋め込まれている。押すと sandbox は `allow-scripts allow-popups` になり、注意は消える。
- eslint・tsc 0 件、vitest の見た目の約束 (`src/theme`・`src/styles`) 134 件。
