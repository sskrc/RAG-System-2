# AI チャットにフォルダ作成ツールを足す (2026-09-27)

調査: [ai-chat-no-mkdir-tool-2026-09-27.md](../../research/done/ai-chat-no-mkdir-tool-2026-09-27.md)

## 方針

- `create_directory` を**確認待ち操作**として足す。フォルダ作成は壊さない操作だが、ask モードを選んだ
  ユーザーには「書き込みは全部カードで確かめる」という約束をしているので、ほかの書き込み系と揃える。
  頻繁に使うなら「常に許可」かフルアクセスで確認を省ける (どちらも `settle_pending_result` がそのまま扱う)。
- `mkdir -p` 型にする。`/a/b/c` の途中が無ければまとめて作る。小さいモデルに「1 段ずつ作る」を
  させると、段の数だけ確認カードと往復が増える。何を作るかはカードに全部並べる。
- 既にフォルダがあれば確認待ちにせず「既にあります」を普通の結果で返す (カードを出さない)。途中や
  末端がファイルなら拒否する。
- 検査は**提案時と実行時の両方で同じ関数**を通す (`ensure_conversion_output_writable` と同じ考え)。
  失敗するカードをユーザーに承認させない。
- 実体は Web の mkdir と同じ `metadata.create_directory`。所有者・ACL・モードの規則も Web / アップロードと
  同じもの (`resolve_owner` / `inherited_acl` / SGID) を使う。イベントは `DirectoryCreated`。
  (PA-78 で `create_directory` がストア側で直れば、こちらもそのまま効く。)
- あわせて、フォルダが無いことに起因する 2 つの誤動作を直す。
  - `move_file`: 行き先を提案時に解決し、カードに行き先を出す。**フォルダのつもりに見える行き先**
    (末尾 `/`・`new_name` 併用・拡張子の消えるリネーム) が存在しなければ、推測せず拒否して
    `create_directory` を案内する。
  - `write_file`: 新規作成のとき、親フォルダを提案時に確かめる。無ければ `create_directory` を案内する。

## 段

| # | 内容 | 状態 |
| --- | --- | --- |
| 1 | `create_directory` ツール (計画関数・提案・実行・schema・prompt・detail) と単体テスト | ✅ |
| 2 | `move_file` の行き先を提案時に解決し、フォルダのつもりの行き先が無ければ拒否・カードに行き先を出す | ✅ |
| 3 | `write_file` の新規作成で親フォルダを提案時に確かめる | ✅ |
| 4 | `docs/AI_Chat.md` のツール表と各節 | ✅ |
| 5 | 検証: dev コンテナで `cargo test --lib ai_chat::`、dev 実機で「フォルダを作って移動」を SSE で確かめる | ✅ |

## 段 1 — `create_directory`

- `operations.rs`: `plan_create_directory(state, uid, path)` が「一番深い既存フォルダ」と「その下に作る名前の列」を
  返す。各名前は `validate_component_name`、既存の途中は `check_visible` とフォルダであること、作る場合は
  既存側の末端に `check_writable`。`execute_create_directory` は計画を引き直して上から順に作る
  (1 段作るごとに次の親の書き込み権も見る。アップロードの `create_dir_if_not_exists` と同じ)。
- `tools.rs`: 提案。作るものが無ければ普通の結果、あれば `pending_operation("create_directory", …)` で
  summary に作るパスを全部並べる。
- `schema.rs` / `mod.rs` (`ToolKind`) / `runtime.rs` (detail の引数) / `prompt.rs` (`DESTRUCTIVE` と使い方の 1 行)。
- テスト: 計画 (途中も作る・既存なら空・ファイルが途中にある・書けない親・`..`)、実行 (本物の
  `RoutingMetadataStore` の上で作れること・既存は再利用)。`test_support` に routing store 版の `ApiState` を足す。

## 段 2 — `move_file`

- `resolve_move_destination` を 1 つ作り、提案時 (`tools.rs`) と実行時 (`execute_move_file`) の両方から呼ぶ。
- 行き先が解決できないとき、次のどれかなら拒否する: 末尾が `/`、`new_name` が指定されている、
  移動元に拡張子があるのに行き先の名前に拡張子が無い。それ以外 (`/a/b.mp4` のような拡張子付きの
  新しい名前) は従来どおり「親フォルダ + 新しい名前」。
- summary を「`{target}` を `{行き先のフルパス}` へ移動します」にする。

## 段 3 — `write_file`

- 新規作成 (対象が無い) のとき、親を `resolve_inode_by_path` し、無ければ
  「保存先フォルダ … がありません。先に create_directory で作成してください」、フォルダでなければ拒否、
  書けなければ拒否。実行時の検査はそのまま残す (承認までの間に変わりうる)。
