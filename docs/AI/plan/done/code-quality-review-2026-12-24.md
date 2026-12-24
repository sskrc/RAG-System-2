# コード品質の修正

元の調査: [code-quality-review](../../research/open/code-quality-review-2026-12-24.md)。機能の候補は [feature-review](feature-review-2026-12-24.md) (残りは [feature-review-remaining](../open/feature-review-remaining-2026-12-24.md))。

| 進捗 | # | 内容 |
|---|---|---|
| ✅ | Q1 | 本番依存の更新 (Web・Rust)。除外は足さない |
| ✅ | Q2 | ログの規約の試験 (`deck_import_dump` の `println!`) |
| ✅ | Q3 | Clippy `type_complexity` (`design_page.rs` の `FakeImports`) |
| ✅ | Q4 | 設定の表の検査が試験だけの 4 変数を報告する |
| ✅ | Q5 | `dead-pub-scan.sh` がビルドの失敗を「指摘なし」と読み得る |
| ✅ | Q6 | 外部ツールが無くて飛ばした Rust の試験を数えられるようにする |
| ✅ | Q7 | 調査が名指しした、使われない `pub` 2 件を消した。ほかは [残り](../open/code-quality-review-remaining-2026-12-24.md) |
| ✅ | Q8 | `useEventCallback`・`speechText` を 1 つにした。CSS は [残り](../open/code-quality-review-remaining-2026-12-24.md) |
| ✅ | Q9 | 103 → 57。ほかは [残り](../open/code-quality-review-remaining-2026-12-24.md) |
| ✅ | Q10 | Issue #43 の反復の探索 3 か所 |
| ✅ | Q11 | チャットと写真の一覧の索引 |
| ✅ | Q12 | リンク 21 と参照 3 を直した。参照 1 は [残り](../open/code-quality-review-remaining-2026-12-24.md) |

記録: [code-quality-review](../../prs/code-quality-review-2026-12-24.md)。Q11 はチャットの索引を変えないと決めた (理由は記録)。
