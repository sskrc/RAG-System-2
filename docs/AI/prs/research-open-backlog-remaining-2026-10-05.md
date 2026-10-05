# research/open の残り — 修正 (2026-10-05)

計画: [research-open-backlog-remaining-2026-10-05.md](../plan/open/research-open-backlog-remaining-2026-10-05.md)。
項目ごとに、直したら下に足していく。

## 文書: 計画を分け、直し方を改めた

09-29 の計画 (段 A〜G) のうち、済んだ段 A と段 B の 4 件を `plan/done/research-open-backlog-2026-09-29.md` に残し、残りを `plan/open/research-open-backlog-remaining-2026-10-05.md` に分けた。
残りは今のコードと照らし合わせ、合理的でない・スマートでない直し方を改めた (W-26・W-22・8・W-4・28・W-1・W-24・SPA の CSP。理由は計画の「決めたこと」)。

## W-27: 暗号化された ZIP は一覧ごと失敗する

ZIP の一覧 (`archive/list`) と ROM の判定は、エントリごとに `by_index` を呼んでいた。`by_index` は暗号化されたエントリで `Password required to decrypt file` を返すので、1 つでも暗号化されたエントリがあると、一覧も判定も全体がエラーになっていた。

- 一覧は `list_zip_entries` (`api/files.rs`) にまとめ、`by_index_raw` で中央ディレクトリから名前・大きさ・日時を読む。暗号化されたエントリには `encrypted: true` を付ける (ほかのエントリと、ZIP 以外の形式では出さない)。アーカイブのビューアは、その行に鍵のアイコンと「パスワードで暗号化されています (開けません)」を出す。
- ROM の判定も `by_index_raw` で読む。暗号化された ROM は、エミュレータに渡す候補にしない (エミュレータは ZIP を自分で開き、パスワードを渡す手段が無い)。
- 取り出し (`archive/extract`) は、暗号化されたエントリで 500 の代わりに 422「Archive entry is encrypted; opening it needs a password」を返す。
- 同じ形の箇所が 2 つあった: Gerber の ZIP の判定 (`metadata_extractor.rs`) と、Office 文書のテキスト抽出の部品名 (`rag_index_worker/documents.rs`)。どちらも `by_index(i).ok()` で暗号化された部品を黙って飛ばしていたので、名前は `file_names()` で読むようにした (読めない部品は、読むときに警告になる)。

検証:

- `cargo test --lib`: 足したもの 3 件 (ZipCrypto のエントリを含む ZIP で、一覧に 2 件とも出て暗号化の印は片方だけ・JSON にも片方だけ / `by_name` が `PASSWORD_REQUIRED` を返す (取り出しの 422 はこの形を見る) / 暗号化された `game.gba` だけの ZIP は ROM と判定しない)。`rom_detection_tests` と `documents` の 8 件が通る。`cargo clippy --all-targets -D warnings` は 0 件。
- フロント: tsc・eslint 0 件、翻訳キーのテストが通る。

## W-21: 閉じた

clippy は 09-29 に 0 件にしてあり、残りの `unwrap()` の数は監査の PA-28 (要求の経路にある unwrap を洗う) に任せていた。PA-28 は 09-29〜30 に済んだので、remaining.md から消した。
