# 機能と使い勝手の横断調査

2026-12-24、8426352d。前回の [コード品質調査](../done/code-quality-review-2026-12-24.md) から、利用者が目的を達成できるか、誤操作を取り消せるか、失敗から戻れるかに焦点を移した。[改善案と確認条件](../../plan/done/feature-review-2026-12-24.md) は別紙。公開可能な観察だけを記載する。

## 範囲と判断の限界

Web は apps/frontend-web/src の router/tabs.ts で6タブと表示条件を確認。pages の独立表示、初期設定、モバイルの10画面、バックエンドの API 群と README・docs の機能分類も棚卸しした。以下のパスは特記がなければ Web の src から。重点箇所はコードを追跡したが、各画面を実機で操作した評価ではない。個別形式の描画精度、外部サービス接続、全権限の組み合わせ、長時間の性能、端末の削除は未検証。改善案に載せた機能がすべて未実装という意味ではない。

## 再現した挙動

- W01 contexts/FileUploadProvider.tsx:220–269。既存テストのモックを使った一時的な追加試験。小さなファイル2件の先頭を保留し、待機中の2件目をキャンセル。先頭完了後、2件目の送信が AbortError を返した場合、処理終了後も状態が completed / uploading となった。待機項目を再び uploading に更新した後、中断時には更新しない。実サーバーへの送信や書き込みは検証していない。
- W02 同じ試験環境で先頭が409のとき、skip と cancel はともに先頭が cancelled、後続が completed。各2回の POST 呼び出し。ConflictModal.tsx と日本語辞書では「スキップ」「中止」の別ボタン。Esc も中止と同じ。追加3ケース中、挙動を確認する2件成功、キャンセル状態を期待する1件失敗。既存4件は成功。一時テストは検証後に除去した。

## コードで確認した判断材料

| ID | 根拠 | 観察と利用時の意味 |
|---|---|---|
| W03 | contexts/FileUploadProvider.tsx:60–101, 220–269, 286–310 | 競合情報は1枠で個別 Promise を解決。処理の重複時に先の判断が残る可能性。削除待ち判定では React 更新関数から外の変数を書き換え、その直後に読む。状態更新の時機に依存する。 |
| W04 | 同:104–155、components/JobMonitoringWidget.tsx:106–143 | 10 MiB単位で各片を等分して進捗計算。101 MiBの100 MiB終了時は約91%で、バイト比は約99%。確定リクエスト前に100%になり得る。進捗更新ごとに全ジョブを map し、展開時は全行を描画。長い失敗理由は省略と title。 |
| W05 | components/FileExplorer/Sidebar/{ShareSection,PublishSection}.tsx:54–74 | 一覧取得失敗時は console に記録して空配列にする。両者とも未作成との区別がつかない。共有側には古い応答を捨てる番号があり、公開側の fetchEntries には見当たらない。 |
| W06 | pages/SharedView.tsx:456–473 | 共有先で複数削除すると1件ずつ待ち、失敗分を改行で連結して alert に表示。 |
| W07 | chat/ChatSessionList.tsx:88–113、ChatScheduleDialog.tsx:110–125 | 履歴検索は入力中断を制御しているが、通信失敗を空のヒットとして保存する。定期実行のモデル一覧失敗は既定と保存値で継続する。 |
| W08 | components/Photos/utils/useDuplicateDelete.ts:112–134 | 全削除要求を Promise.all で開始。最初の失敗で catch に進み、成功時の表示除去と再読込を通らない。他の要求が完了する前に操作可能になり得る。イベント経由の最終的な反映は未検証。 |
| W09 | components/Photos/utils/usePhotoPeople.ts:19–44 | 人物と未分類の顔をまとめて待ち、顔は300件ずつ全ページ取得。削除・走査完了等でも再取得。重複した reload 間の完了順を区別していない。 |
| W10 | components/LogViewer/LogViewer.tsx:62–145、apps/backend-rs/src/api/logs.rs、stores/system_store.rs | 初回50件、手動追加100件、配信200件、画面保持200件。新着を降順で上限まで取り最大IDへ進むので、一度に上限を超えると表示に抜けが出得る。配信のエラーオブジェクトは配列判定で戻る。保存データの消失を意味しない。 |
| W11 | components/Dashboard/Dashboard.tsx:208–355,735 | 状態15秒、共有と公開30秒、容量120秒の独立した定期取得。容量は待機上限も120秒。失敗例はキューごとに先頭3件。AI・サービス取得失敗では値を null にする。 |
| W12 | components/Settings/useNetworkSpeed.ts:43–73、Settings.tsx:600 | 応答ヘッダー到着時に5秒タイマーを解除し、その後に本文を待つ。失敗時は回線の推定値へ戻る。再計測中はボタン無効。 |
| W13 | components/BackendOffline.tsx:41、Config/UnifiedConfigForm.tsx:165–179 | オフライン表示は固定の502を含む。アイコン変更は独立して即時送信し、失敗は console のみ。 |
| W14 | components/FileExplorer/Components/ExplorerSearchRow.tsx:47–54、Photos/AlbumsView.tsx:443 | 検索欄は placeholder を使い、要素に明示的ラベルなし。アルバム削除はブラウザ confirm。ライブラリ内の独自確認画面と挙動が異なる。 |
| W15 | components/FileExplorer/Viewers/ArchiveViewer.tsx:86–131 | 個別展開は中断制御と容量エラー表示あり。離脱時の Object URL 解放を状態更新関数内で行う。アンマウント時に確実に実行されるか未計測。 |
| W16 | components/FileExplorer/Preview/PreviewTextEditor.tsx、chat/AnswerSources.tsx、components/Design/DesignWorkspace.tsx | 不完全なテキストを読み取り専用にする。回答の出典には抜粋と位置を表示しプレビューを開ける。デザインは実行単位のエラーを保持。既存の機能を生かして評価できる。 |
| M01 | apps/mobile-app/lib/screens/device_album_picker_screen.dart、folder_picker_screen.dart | アルバム件数を順番に取得。権限要求から戻った拒否分岐に mounted の確認がない。サーバー側フォルダ選択は取得時の階層と応答時の階層を照合しない。 |
| M02 | apps/mobile-app/lib/services/sync_store.dart:138–156、screens/sync_screen.dart | 状態ファイルが読めないと空から再確認する。同期画面は前回日時、処理数、失敗一覧とキャンセルを持つ。 |
| M03 | apps/mobile-app/lib/services/cleanup_service.dart:145–165、screens/cleanup_settings_screen.dart | 端末整理は既定で無効。確認文あり。写真を200件ずつ読み、候補全件を収集して並べ替える。大規模ライブラリのピークメモリは未測定。 |
| D01 | README.md「主な機能」、CLAUDE.md「AI との境目」 | README は独立したチャットサーバーが会話を動かすように読める。現在のターン実行は本体内で、外部の AI-Router はモデル処理を担う。 |

## 横断集計

- Git追跡下の Web src で __tests__ と .test. を除く521 TSXをTypeScript構文木で確認。開始・終了タグのある button は977箇所、alert と window.alert の直接呼び出しは16箇所。これは支援技術での合否判定ではない。
- 日英辞書の末端キーは本体7,433組、チャット620組で各集合が一致。翻訳の自然さ、画面に直書きされた語、読み上げ順は別途評価が必要。
- FileExplorer/Viewers 以下の主要6ディレクトリでテストを除く TSX を再帰集計。Audio 21、Video 5、Code 22、Image 13、Specialized 242、Common 9。うち .arrayBuffer() の直接記述は順に2、0、1、4、37、0ファイル。Specialized の19ファイルに URL.createObjectURL。ファイル数と対応形式数は異なる。読み込み上限や解放処理は共通関数にもあり、記述だけで過剰消費とは判定できない。
- W17 components/FileExplorer/Modals/ConversionModal.tsx:113–130 は開始要求を順番に送信し、拒否で設定を保持する。途中で拒否された後も次の開始操作は先頭から。file_uuid がない行は continue。サーバーでの二重登録の有無は未確認。
- M04 apps/mobile-app/lib/services/background_sync.dart:83–100 はバックグラウンド間隔を最低15分に切り上げ、従量制でない回線を条件にする。iOS の実行時刻は OS に依存する旨がコメントにある。
