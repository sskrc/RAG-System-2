# 写真同期、索引の再照合、未使用コードの調査

2026-12-26、対象は `1b673129`。[前回の調査](code-quality-review-2026-12-24.md) 後のコードを確認した。実装は変更していない。未修正のセキュリティ上の懸念と再現の詳細は公開用の記録から除いた。

## 修正担当者向けの要点

- **模擬端末で確認済み**。同じサイズの編集後に再送されないことと、処理 0 件のキャンセルで最終同期日時が変わることを確認した。前者の手動送信については共通の判定をコードで確認した。再現試験は通常同期で行った。
- **処理量の根拠**。Web の判定式と RAG の SQL は部分計測を行った。同期履歴の書き出し件数と写真の SQL 回数はコードから算出した。
- **未使用候補**。5 メソッドの調査は [既存の Q7](../../plan/done/code-quality-review-remaining-2026-12-24.md) と重なる。前回の警告件数に単純加算できない。

## 端末の写真同期

`apps/mobile-app/` の既存の模擬端末・模擬サーバーを使い、次の挙動を一時テストで確認した。実端末の写真は使用していない。

- 初回同期後、写真の内容と更新時刻を変え、ID・作成時刻・バイト数を保った。2 回目の同期は送信 0、スキップ 1、失敗 0。サーバーには初回の内容だけが残った。整理では端末への削除要求はなかった。
  - `lib/services/sync_engine.dart:187–210,287–293,350–358` は通常の同期と手動送信で同じ判定を使う。`lib/services/sync_store.dart:182–204` はサーバー、ID、作成時刻、サイズを照合し、記録済みの更新時刻を見ない。`lib/services/cleanup_service.dart:282–286` は削除候補について更新時刻も照合する。
- 開始時からキャンセルを要求した。処理 0 件でキャンセルになり、空だった最終同期日時に値が入った。`lib/services/sync_engine.dart:301–304` はキャンセル判定の前に時刻を保存する。`lib/screens/sync_screen.dart:40–41` の表示名は「最終同期」。
- `README.md:120–121` では同名・同サイズの既存ファイルは同一とみなすと説明している。履歴でスキップせず既存ファイルと照合する場合、現行の `lib/services/sync_engine.dart:547–559` はバイト列も比較する。この分岐は履歴でスキップした場合には通らない。

## 処理量

| 箇所 | 確認した処理と条件 |
| --- | --- |
| `apps/mobile-app/lib/services/sync_store.dart:138,221–243` | 20 件記録するたびに全履歴を JSON 化し、一時ファイルに書いて置き換える。空から異なる 1 万件がすべて成功すると、書き出し 500 回、延べ 20 + 40 + … + 10,000 = 2,505,000 レコード。同期終了時に未保存分がなければ追加の書き出しはない。 |
| `apps/backend-rs/src/workers/photo_event_worker.rs:394–402,495` と `photo_reconcile.rs:81–88,95–124` | 写真一覧をメモリに取り込み、通常の既存写真ごとに分析記録とタスク状態を別々に取得する。`ready` ならタスク状態を使わず、分析を行わない設定では両方とも使わない。通常分岐 10 万件ならこの 2 種の SELECT だけで 20 万回。一覧の読み取りやファイルツリー走査は別。 |
| `apps/backend-rs/src/workers/rag_reconcile_worker.rs:39–44,195–205` | 初回と約 6 時間ごとに Qdrant の全ポイントから UUID を集める。削除キューへの追加上限は 1,000 件だが、判定後の上限なので、削除対象がなければ全 UUID について `storage/tree/paths.rs:24–35` の SQL を個別に実行する。 |
| `apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx:483` | 現在のフォルダーにドロップした各 ID を一覧の先頭から探索する。同じ 1 万件を全選択して戻すと比較回数は 50,005,000 回。 |

### 部分計測

- Web は Node.js 22.22.1 で実装から抽出したフィルター式を実行。同じ連番 ID を同順で用意し、9 回の中央値は 1,000 件で 0.28 ms、5,000 件で 6.86 ms、1 万件で 25.59 ms。比較用に ID の Set を毎回構築して判定した場合は順に 0.09、0.44、0.78 ms。残った ID はいずれも 0 件。ブラウザー描画や通信は含まない。
- RAG は `stores/schema/metadata.sql` を適用した SQLite メモリ DB に 10 万件分の名前を用意した。Python から既存 UUID で実装の SQL を繰り返し、3 回の中央値は 1 万件で 16 ms、10 万件で 144 ms。両表とも索引を利用した。Qdrant からの取得、Rust 側の接続取得、実ディスクの時間は含まない。

## 呼び出しが見当たらない Rust メソッド

追跡対象の `apps/backend-rs/` の Rust ファイル 723 本から公開関数名を抽出し、識別子が 1 回しか現れない候補を追跡コード全体でも検索した。外部の利用者や生成コードを含めた未使用の証明ではない。

| `apps/backend-rs/src/` 以下 | メソッド | 条件 |
| --- | --- | --- |
| `ai_chat/turns/config.rs:39` | `upload_idle` | 通常ビルド。対応する秒数の読み出しもここだけ |
| `ai_chat/turns/live.rs:144` | `waiting_calls` | 通常ビルド |
| `storage/mod.rs:94` | `get_pools` | 通常ビルド |
| `ai_chat/turns/files.rs:1083,1154` | `newest_now`、`recounted` | いずれもテスト用に限定済み |

Web の単純な import 集計で参照元が見つからなかった 8 ファイルは、起動用 1、動的 import 3、Vite の alias 4 だった。

## 検証の範囲

- 既存テストは重複を除いて Rust 296 件、Web 130 件、Flutter 87 件が成功。Rust は認証、権限、ファイル、共有、WebDAV、写真、RAG などを抽出。Web は CSP、サニタイズ、プレビューの隔離などを抽出。Flutter は既存の全テストを実行。上記の一時テスト 2 件は別集計で、確認後に削除した。
- 初回のローカルソケット作成と Bash 起動の拒否は、該当テストを通常権限で再実行して確認した。Rust の監査データは 2026-12-24 更新分。pnpm はリポジトリ指定の 10.30.1 で本番依存を検査した。どちらも除外設定がある。Git 追跡中の `*.secrets.env` は 0 件。
- Rust と Web の全テスト、Git 履歴の秘密情報検査、実サービス・実端末での通し試験、実運用の負荷測定は行っていない。

### 既存テストの再実行

以下はリポジトリ直下から実行する。Rust は調査時に分けて実行したフィルターをまとめた。模擬サーバーがローカルソケットを使用し、Web の一部は Bash を起動する。

```bash
(cd apps/backend-rs && ../../scripts/cargo-test-report.sh -p fs --lib --locked --offline -j 3 -- \
  api::middleware:: api::principal:: fsops::policy:: api::files:: api::shares:: common::admin_groups:: \
  api::auth:: api::webdav_login:: api::password_limits:: api::link_gate:: api::webdav:: api::util:: \
  common::acl:: api::chat_shares:: api::wopi:: services::sessions:: workers::photo_reconcile:: \
  workers::photo_event_worker:: workers::rag_reconcile_worker:: workers::rag_index_state:: \
  search::rag::index_freshness_tests:: --test-threads=3)
(cd apps/frontend-web && corepack pnpm exec vitest run --configLoader runner --no-cache --maxWorkers=3 \
  Sanitize mermaidRenderIsolation SrcDoc simulationFrame svgResourcePolicy imagePolicy caddyFrontendPolicy)
(cd apps/mobile-app && flutter test --no-pub --concurrency=2 --reporter=expanded)
```

モバイルの一時テストでは `test/original_protection_test.dart` の `FakeServer`、`test/support/fake_photos.dart` の `FakePhotos` を使った。前者のアップロード応答は実際の送信内容を読まず、テスト側の `sent` に設定した値を使う。編集後の確認では送信件数とサーバーの保持内容、整理時の削除要求を別々に観測した。
