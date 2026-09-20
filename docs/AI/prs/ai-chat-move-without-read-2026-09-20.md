# AI チャットの move_file から read 強制を外す — 実装記録 (2026-09-20)

利用者向けの説明は `docs/AI_Chat.md` の「編集系 Tool 共通の安全機構」と `move_file` / `delete_file` の節。
調査・方針ファイルは無し (1 か所の分岐を外すだけの小修正で、この記録に事実と判断を両方書く)。

## 何が起きていたか

- `ai_chat/tools.rs` の `move_file` 分岐が、ディレクトリ以外の対象に `verify_read_before_destructive` を呼んでいた。
  これは「このセッションで `read_file` / `open_original_file` した記録が (uid, 正規化パス) にあるか」だけを見る検査で、
  `delete_file` と同じもの (安全層の設計は [[ai-edit-tool-safety]] / `docs/AI_Chat.md`)。
- `read_file` はテキストか、音声/動画なら**文字起こし結果**しか返せない。動画・画像・アーカイブなどは
  文字起こしが無ければ読めないので、モデルは「移動の前に read_file で … を読んでください」で止まり、
  ユーザーが「この動画を別フォルダへ」と頼んでも実行できなかった。
- 移動は内容を変えず、戻せる操作 (逆向きに移動すれば元に戻る)。削除・上書きと同じ強さの門を置く理由が薄い。

## 何を変えたか

- `ai_chat/tools.rs` `move_file`: `verify_read_before_destructive` の呼び出しを削除。`resolve_inode_by_path` による
  存在・権限の検査と、確認待ち (pending) 化はそのまま。**`delete_file` の read 強制は残す** (削除は戻せないため)。
- `ai_chat/safety.rs` `verify_read_before_destructive` の doc コメントを「delete 専用。move は意図して呼ばない」に直した。
- `docs/AI_Chat.md`: 「read 強制」の箇条書きに `delete_file` は要求する / `move_file` は要求しないと明記し、
  `move_file` の節に「制限」(read 不要・既定は確認待ち) を、`delete_file` の節に read 強制の行を足した
  (削除の read 強制はこれまで文書化されていなかった)。

`AI_EDIT_REQUIRE_READ` の意味は変わらない (編集 3 種 + 削除の門)。system prompt のフルアクセス時の注意書き
「削除・上書き・移動の前に read_file / inspect_file / list_files で対象を確かめ」は助言のままで、`inspect_file` /
`list_files` で足りるので触っていない。

## 変えなかったもの

- `delete_file` の read 強制。動画を削除させたいときも読めない問題は同じだが、削除は不可逆なので別判断にする。
  外すなら `inspect_file` 済みも「読んだ」扱いにする (メタデータで対象を確かめた証跡にする) 方が筋がよい。
- 確認待ち (ask モードでは必ず承認カード) と、フルアクセス時の即実行の仕組み。移動はどちらでも `approval.rs` の
  `settle_pending_result` を通る。

## 検証

- rag-system-dev コンテナで `cargo test --release --lib ai_chat::` を実行: 82 passed / 0 failed (safety.rs の read 追跡テスト含む)。
- `verify_read_before_destructive` の呼び出し元は `tools.rs` の `delete_file` 1 か所だけになったことを grep で確認。
- dev 実機 (rag-system-dev、release ビルド → `rag-backend.service` 再起動): 無認証なので `/api/fs/ai/chat` に
  `permission_mode=ask` で「/tile_224.jpeg を … へ移動してください」を POST し SSE を読んだ。モデル (gemma4:e4b) は
  一度も `read_file` せずに `move_file` を呼び、tool 結果は `pending_operation` (kind=move_file、承認カード) になった。
  修正前ならここが「移動/リネーム の前に read_file で /tile_224.jpeg を読んでください」のエラーだった。
  承認していないので実ファイルは動いていない (`/api/fs/files?path=/` で確認)。
