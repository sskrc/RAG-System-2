# コード品質の修正の残り

済んだ分: [code-quality-review](../done/code-quality-review-2026-12-24.md)。

| 進捗 | # | 内容 |
|---|---|---|
| [ ] | Q7 | `scripts/dead-pub-scan.sh` の指摘 35 行 (1 行に複数の名前がある)。試験だけが使うものと、どこからも使われないものが混ざる。1 件ずつ呼び手を見て、消すか `#[cfg(test)]` にする。0 件になったら CI の `\|\| [ $? -eq 1 ]` を外す |
| [ ] | Q8 | 一致する CSS (PublishModal と ShareModal、DevArtifactPreview と DevForensicPreview、盤の 3 つ) を 1 つにするか、別々のままにするかを決める |
| [ ] | Q9 | 明示的な `any` の残り 57 件。型の無いライブラリや形式を扱うビューア。型を書くか、理由を付けて許すかを決める |
| [ ] | Q12 | `types/api.generated.ts` のコメントが AI-Router の文書を指す。生成の元は AI-Router の crate なので、向こうのコメントを直した版を取り込む。検査はそれまで 1 件を報告する |
