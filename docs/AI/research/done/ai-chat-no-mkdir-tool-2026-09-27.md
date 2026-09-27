# AI チャットにフォルダを作るツールが無い (2026-09-27)

依頼: 「AI に Dir を作成するツールがないという問題がある」。

調査だけ。方針は [plan/done/ai-chat-create-directory-2026-09-27.md](../../plan/done/ai-chat-create-directory-2026-09-27.md)、
修正は [prs/ai-chat-create-directory-2026-09-27.md](../../prs/ai-chat-create-directory-2026-09-27.md) に入った。

## 現状

- チャットのファイル操作ツールは `edit_file_replace` / `edit_file_lines` / `write_file` / `move_file` / `delete_file`
  の 5 本だけ (`ai_chat/schema.rs` `base_tool_definitions`)。フォルダを作るものは無い。
- Web 側にはフォルダ作成が 2 つある。どちらも AI からは呼べない。
  - `api/files.rs` `create_directory` (`POST .../directories`): 名前 1 つ・親は ino 指定・ACL 継承・`inherit_owner`・
    親の SGID があれば `0o2755`・可視性の伝播・`FsEvent::DirectoryCreated`・監査ログ。
  - `api/upload.rs` `create_dir_if_not_exists`: `mkdir -p` 型 (あれば再利用、無ければ作る)。所有者は
    `resolve_owner`、ACL は `inherited_acl`。ただし送るイベントは `FileCreated` (ディレクトリなのに)。
  - どちらも実体は `metadata.create_directory` (本番は `RoutingMetadataStore` → 各バックエンド)。
    テストで使う `SqliteMetadataStore` 単体は `create_directory` を実装しておらず、既定実装がエラーを返す。

## モデルがフォルダを作れないときに起きること

### move_file: まだ無いフォルダを行き先にすると、ファイルがそのフォルダ名にリネームされる

`ai_chat/operations.rs` `execute_move_file` は `destination` を次のように読む。

| `destination` | `new_name` | 結果 |
| --- | --- | --- |
| 既存のフォルダ | 無し / 有り | そのフォルダへ (名前はそのまま / `new_name`) |
| 解決できないパス `/動画/2026` | 無し | **`/動画` の下へ、名前 `2026` で移動** (拡張子も消える) |
| 同上、末尾に `/` を付けた `/動画/2026/` | 無し | 同じ。`normalize_virtual_path` が末尾の `/` を落とすので区別できない |
| 解決できないパス `/動画/2026` | 有り | **`2026` を黙って捨てて** `/動画/<new_name>` へ |

- 「フォルダを作ってそこへ移して」と頼まれたモデルは、作る手段が無いので `destination=/動画/2026/` のような
  まだ無いフォルダを直接渡す。それが通ると、動画が拡張子の無い `2026` というファイルになる。
- 行き先の検査は承認後 (`execute_move_file`) にしか無い。提案時 (`ai_chat/tools.rs` の `move_file` 分岐) は
  `target` が解決できるかだけを見る。
- 確認カードの summary は「`{target}` を移動/リネームします。」で、**行き先が出ない**。ユーザーは承認時に
  リネームになることに気付けない (フロントのカードは種別を問わない汎用表示で、`arguments` は描かない)。

### write_file: まだ無いフォルダの下へのファイル作成は、承認してから失敗する

- `ai_chat/tools.rs` の `write_file` 分岐は `target` が既存かどうかだけを見て、親フォルダの存在は見ない。
- 親の解決は承認後の `execute_edit_operation` (`write_file`) の中でだけ行われ、無ければ
  `path not found: /新しいフォルダ` で失敗する。ユーザーは失敗するカードを承認させられる。

### 既に観測されている例

`operations.rs` の yt-dlp 保存処理に「The model names a folder that does not exist yet
("/double_hana_minato_ne") as often as a file」というコメントがあり、`output_path` に存在しないフォルダ名が
来たときは「ファイル名として扱い、拡張子を補う」回避を持っている。モデルがまだ無いフォルダを指定するのは
想定上の話ではない。

## 足すときの前提 (仕組み側)

- 書き込み系のツールは `pending_operation` を返し、`ai_chat/approval.rs` `settle_pending_result` 1 か所で
  「確認待ち (ask) / フルアクセス / 常に許可」を分ける。種別を問わないので、新しい種別を足しても分岐は要らない。
  承認エンドポイント (`runtime.rs` `execute_operation`) もサーバー側に登録済みの操作を
  `execute_pending_operation` に渡すだけ。
- フロントの確認カード (`AIChat.tsx` `renderPendingOperation`) は `preview.summary` / `preview.warning` を
  描く汎用表示で、種別ごとの分岐は `delete_file` の警告だけ。
- `task` の `explore` サブエージェントは許可リスト (`subagent.rs` `EXPLORE_TOOLS`) なので、新しい書き込み系
  ツールは自動で外れる。`general` には入る。
- system prompt の `approval_instruction` (`prompt.rs`) が確認待ちになるツール名を列挙している (`DESTRUCTIVE`)。
- `tool_start` イベントの detail に出す引数は `runtime.rs` `common_tool_call_detail` の表。
