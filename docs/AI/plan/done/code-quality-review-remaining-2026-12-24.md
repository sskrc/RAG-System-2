# コード品質の修正の残り

済んだ分: [code-quality-review](code-quality-review-2026-12-24.md)。

| 進捗 | # | 内容 |
|---|---|---|
| ✅ | Q7 | `scripts/dead-pub-scan.sh` の指摘 35 行を、消すか `#[cfg(test)]` にして 0 件にし、CI は 1 件でも出たら落ちるようにした (2026-12-26、`project-review-fixes-2026-12-26.md`) |
| ✅ | Q8 | 公開と共有のダイアログの CSS は 1 つにした。`DevArtifactPreview` と `DevForensicPreview`、盤の 3 つは、部品 1 つに CSS 1 枚の規約に合わせて別々に置く (2026-12-26) |
| ✅ | Q9 | 明示的な `any` の残りを、使う分だけの型に替え、例外の一覧を消した (2026-12-26、`sync-index-fixes-2026-12-26.md`) |
| ✅ | Q12 | 直さない。`types/api.generated.ts` のコメントが指す文書は AI-Router に実在し、互いの文書名で指す規約どおり (2026-12-26) |
