# コード品質の修正の残り

済んだ分: [code-quality-review](../done/code-quality-review-2026-12-24.md)。

| 進捗 | # | 内容 |
|---|---|---|
| ✅ | Q7 | `scripts/dead-pub-scan.sh` の指摘 35 行を、消すか `#[cfg(test)]` にして 0 件にし、CI は 1 件でも出たら落ちるようにした (2026-12-26、`project-review-fixes-2026-12-26.md`) |
| ✅ | Q8 | 公開と共有のダイアログの CSS は 1 つにした。`DevArtifactPreview` と `DevForensicPreview`、盤の 3 つは、部品 1 つに CSS 1 枚の規約に合わせて別々に置く (2026-12-26) |
| [ ] | Q9 | 明示的な `any` の残り 57 件。型の無いライブラリや形式を扱うビューア。型を書くか、理由を付けて許すかを決める |
| [ ] | Q12 | `types/api.generated.ts` のコメントが AI-Router の文書を指す。生成の元は AI-Router の crate なので、向こうのコメントを直した版を取り込む。検査は、生成したファイルを見ないようにした (2026-12-26) |
