# Web 画面の処理量と重複、既存の安全性テスト

2026-12-24 に Web 画面と Rust API の一部を抽出して確認した。実運用の遅延は測定していない。

## 処理量

以下のパスは apps/frontend-web/src からの相対パス。

- components/FileExplorer/utils/useExplorerSelection.ts:291 はアップロード結果の各 ID の初出位置を先頭から探す。全件異なる場合、1 万件で 50,005,000 回比較する。
- components/common/SelectMenu.tsx:101,131,211 は候補ごとに選択配列を線形探索する。候補数と選択数が共に増えると比較回数は最大で両者の積に比例する。
- chat/traceTimeline.ts:181 はツール名ごとの先頭を毎回 findIndex で探す。名前がすべて異なる場合は二次時間。同じ名前が多い場合は比較が早く終わる。

## 重複

chat/ui/useEventCallback.ts と hooks/useEventCallback.ts は SHA-256 が一致した。モジュールの独立性を保つための複製かは未確認。

## 検証範囲

- Vitest で Sanitize、sanitizeSchema、mermaidRenderIsolation に該当する 6 ファイルの 67 件が成功。
- Git の追跡ファイルに *.secrets.env はなかった。履歴や任意のファイル内にある秘密情報は検査対象外。
- Rust API のファイル名変更・移動の権限と共有ページの CSP に関する 4 件が成功。残り 1,784 件は実行対象外。

## 追加調査（8426352d）

Git 追跡 6,486 ファイルを棚卸し。うち Rust 723、TypeScript 1,719、TSX 649、Dart 38、Python 45、シェル 60。件数はファイル単位の精読数を意味しない。依存関係の監査で得た未対応の指摘は公開用の記録から除いた。

### SQLite の問い合わせ計画

SQLite 3.46.1 のメモリ DB に apps/backend-rs/src/stores/schema/metadata.sql を適用した。空の DB で一覧の投影を SELECT * に簡略化し、LIMIT 50 OFFSET 0 で EXPLAIN QUERY PLAN を比較した。

- stores/ai_chat_store/sessions.rs の list_sessions は owner_uid 等値、pinned DESC, updated_at DESC, id DESC の順。idx_ai_chat_sessions_owner の末尾は id 昇順で、LAST TERM OF ORDER BY に一時 B-tree が出る。同じ列で末尾だけ DESC にした索引を検証用 DB に追加すると消えた。同じ pinned と更新時刻の行が少なければ実時間への影響は小さい可能性がある。
- stores/photo_store/assets.rs の list_assets で photo_asset_view に追加条件がない場合、COALESCE(captured_at, modified_at, 0) DESC, id DESC の整列に一時 B-tree が出る。権限や絞り込み条件による計画の違い、大規模データでの時間・メモリは未測定。

### 重複候補と依存

- 空行、行頭の // コメント、行ごとの前後空白を除き、12 行以上で比較した。chat/ui/speech と lib/speech の speechText.ts が 69 行一致。pickVoice の試験、PublishModal と ShareModal の CSS、DevArtifactPreview と DevForensicPreview の CSS、ChessBoard・GoBoard・ShogiBoard の CSS も各組で一致。別々に変更する必要の有無は判定していない。
- Web の本番依存で単純な参照検索から漏れた 4 件のうち Typst の 2 件は lockfile の peer 依存、残る 2 件は utaformatix-core の配布物に参照がある。未使用とは断定できない。
- モバイルの手動アップロード画面では自動スクロールのタイマーを dispose で停止し、同期サービスでは登録したリスナーを解除していた。長時間動作のメモリ計測は行っていない。

### 検査結果

- Flutter analyze で指摘なし、Flutter test 71 件成功。Web の tsconfig.app.json は noUnusedLocals、noUnusedParameters を追加して型検査成功。
- 追跡対象のシェル 60 本と結合後のコンテナ用スクリプトで bash -n を実施。Collabora 設定チェック成功。
- check-doc-links.py は 1,073 文書中にリンク切れ 21 箇所を検出。check-code-doc-refs.py はリポジトリ内に存在しない文書への参照 4 箇所を報告。外部プロジェクト側だけにある文書かどうかは未確認。
- Web は 478 ファイル、4,079 件中 4,075 件が初回成功。Bash 起動拒否 3 件とタイムアウト 1 件を含む 2 ファイルは通常権限・1 ワーカー・既定タイムアウトで全 12 件成功。ESLint src はエラー 0、明示的な any の警告 103 件。
- check-settings-registry.sh は同じ 4 変数について表への登録と env への出力の両方で不一致を報告した。該当箇所は design/import/tests.rs、design/view.rs と view_page.rs のテスト内。通常の配備に設定が不足しているとは判断できない。
- Rust の core/src/converter.rs の skipped は標準エラー出力への記録だけを行う。例として ai_chat/view_page.rs のブラウザを必要とする試験には、条件が揃わなければこの関数を呼び早期 return するものがある。テストランナーの成功件数は、実際に外部プログラムを通した試験数と一致しない。
- scripts/dead-pub-scan.sh は cargo build の出力を整形するパイプラインの末尾に || true がある。ビルドが非ゼロ終了し、抽出対象の行が出ない場合も findings が空になり、成功表示に進む構造。今回その失敗を観測したという意味ではない。
- scripts/dead-pub-scan.sh は警告を 37 行報告。複数のメソッドをまとめた行とテスト専用の項目を含む。stores/photo_store/search.rs:133 の embedding_model_for と stores/system_store.rs:518 の delete_system_param は docs を除いた git grep でも定義以外の名前の出現なし。一方、stores/ai_chat_store/cards.rs:177 の message_holding_card は同ストアの tests.rs に呼び出しが 3 箇所ある。
- scripts/tests は初回 427 件中 12 件スキップ、別途キャッシュ書き込み制限で準備エラー 2 組。該当 2 組を再実行して 12 件成功。スキップした項目には比較用ツールのないものを含む。
- Rust は fs と残りのワークスペースで計 2,538 件。初回失敗 246 件を通常権限で再試行し、245 件成功。通算で成功 2,534、失敗 1、ignore 3。残った core/src/logging.rs:132 の規約試験は単独でも再現した。期待値との差は src/ai_chat/design/import/tests.rs:304 の println! 1 件。設定レジストリ検査で報告された 4 変数のうち 2 件も同じ deck_import_dump で使う。
- Rust 1.93.0 の cargo clippy --workspace --all-targets --no-deps --locked --keep-going -- -D warnings は chat/harness/src/design_page.rs:645 のテスト用 FakeImports に対して type_complexity で失敗。
- 実環境への配備、実機・実サービスとの通し試験、全経路の権限確認、全履歴の精査、負荷試験、長時間のメモリ計測は対象外。ShellCheck は環境に無く未実施。依存関係の指摘と適用範囲は手元で別途確認する必要がある。
