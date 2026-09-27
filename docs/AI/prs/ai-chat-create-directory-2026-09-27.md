# AI チャットに create_directory を足す — 実装記録 (2026-09-27)

調査: [research/done/ai-chat-no-mkdir-tool-2026-09-27.md](../research/done/ai-chat-no-mkdir-tool-2026-09-27.md) /
方針: [plan/done/ai-chat-create-directory-2026-09-27.md](../plan/done/ai-chat-create-directory-2026-09-27.md) /
利用者向け: `docs/AI_Chat.md` の `create_directory` / `move_file` / `write_file` の節。

## 何を変えたか

### `create_directory` (新規ツール、確認待ち)

- `ai_chat/operations.rs`
  - `plan_create_directory`: パスを上から辿り、既にある一番深いフォルダと、その下に作る名前の列を返す
    (`mkdir -p`)。各名前は `validate_component_name`、途中の既存は `check_visible` とフォルダであること、
    作るものがあれば既存側の末端に `check_writable`。
  - `execute_create_directory`: 計画を引き直し、上から順に `metadata.create_directory` で作る。各段で
    書き込み権を見直す。所有者は `api::upload::resolve_owner`、ACL は `inherited_acl`、親の SGID で
    `0o2755`、可視性の伝播、`FsEvent::DirectoryCreated`。結果に `created` (作ったパスの列) と `context`。
  - `execute_edit_operation` / `execute_pending_operation` の分岐に `create_directory`。
- `ai_chat/tools.rs`: 提案。作るものが無ければ確認待ちにせず「既にフォルダとして存在します」の普通の結果。
  あれば `pending_operation("create_directory", …)`、summary と `preview.directories` に作るパスを全部並べる。
- `ai_chat/schema.rs` (定義)・`mod.rs` (`ToolKind::CreateDirectory`)・`runtime.rs` (detail は `target`)・
  `prompt.rs` (`DESTRUCTIVE` に追加、「フォルダは create_directory で作る。まだ無いフォルダへ
  move_file / write_file するときは先に作る」の 1 行)。
- 承認まわり (`approval.rs`)・承認エンドポイント・フロントのカードは種別を問わないので**変更なし**。
  `explore` サブエージェントは許可リストなので自動で外れる。

### `move_file`: 行き先を提案時に解決し、フォルダのつもりの行き先を名前にしない

- `resolve_move_destination` を新設し、提案 (`tools.rs`) と実行 (`execute_move_file`) の両方から呼ぶ。
  実行側にあった行き先の解決・名前検査・書き込み権・同名検査はここへ移した。
- 行き先が解決できないとき、末尾が `/`・`new_name` と併用・移動元の拡張子が消える名前、のどれかなら
  拒否して `create_directory` を案内する。拡張子付きの新しいパス (`/a/b.mp4`) は従来どおり「親 + 新しい名前」。
  既存ファイルを行き先にして `new_name` も付けた場合は、「destination にフォルダを」と拒否する
  (以前は行き先の親へ `new_name` で移っていた)。行き先の解決が `permission denied` ならそのエラーを返す。
- カードの summary を「`{target}` を `{移動後のフルパス}` へ移動します。」(同じフォルダ内なら「… にリネームします。」)
  にし、`preview.destination` にフルパスを入れた。

### `write_file`: 新規作成で保存先フォルダを提案時に確かめる

- 対象が無い (新規) とき、名前の検査・親の解決・フォルダであること・書き込み権を提案時に見る。
  親が無ければ「保存先フォルダ … がありません。先に create_directory で作成してください。」。
  実行時の検査はそのまま (承認までの間に変わりうるため)。

### テスト用の土台

- `api/test_support.rs`: `test_state_routed()` を追加 (SQLite ストアを本番と同じ `ObjectStorageBackend` +
  `RoutingMetadataStore` に載せた `ApiState`)。`SqliteMetadataStore` 単体は `create_directory` を実装しないため。
  既存の `test_state()` は中身を `state_over` に切り出しただけで挙動は同じ。

## 変えなかったもの

- 確認待ちにすること自体。フォルダ作成は壊さない操作だが、ask を選んだユーザーには書き込みを全部カードで
  見せる。「常に許可」かフルアクセスにすれば確認なしで走る。
- read 強制・バックアップ (何も上書き・削除しないので対象外)。監査ログは AI の他の書き込みと同じく付けていない
  (Web の mkdir は `Mkdir` を記録する)。
- yt-dlp / image_upscale / run_code の保存先に存在しないフォルダが来たときの扱い (今回は見ていない。
  yt-dlp には「ファイル名として扱い拡張子を補う」既存の回避がある)。
- Web の mkdir・アップロードの `create_dir_if_not_exists` (こちらは `FileCreated` を送る差が残っている)。

## 検証

- rag-system-dev で `cargo test --release --lib ai_chat::`: **106 passed / 0 failed**。新しい 5 件
  (`operations::create_directory_tests`):
  - 途中の段もまとめて作り、所有者と継承 ACL が付き、2 回目は何も作らない
  - 書けない親・途中のファイル・`..`・`/` を提案の段階で拒否する (既にあるだけなら書き込み権は要らない)
  - ツールは確認待ちを返し、承認前には作らず、既にあるときはカードを出さない
  - まだ無いフォルダへの move は 3 形 (末尾 `/`・拡張子が消える・`new_name` 併用) とも拒否、`/bob/renamed.mp4` は
    リネームのまま、フォルダを作った後は `/bob/2026/clip.mp4` へ。カードの summary と `preview.destination` に行き先。
    フォルダの改名 (`/bob/2027`) は従来どおり
  - `write_file` は無いフォルダ・書けないフォルダを提案で拒否し、正常な場合は確認待ちになる
- dev 実機 (release ビルド → `rag-backend.service` 再起動、無認証、`permission_mode=ask` で `/api/fs/ai/chat` に
  POST して SSE を読んだ。モデルは dev の既定行):
  - 「`/ai-mkdir-check/2026/旅行` というフォルダを作成して」→ `create_directory` を 1 回呼び、
    「フォルダを 3 個作成します: /ai-mkdir-check, /ai-mkdir-check/2026, /ai-mkdir-check/2026/旅行」の確認待ち。
  - 「/tile_224.jpeg を新しいフォルダ /ai-mkdir-check/ に移動して」→ まず `create_directory` の確認待ちで止まる。
  - 「move_file を使って /HarunanoVOcie.mid を destination=/ai-mkdir-check/ で移動して」→ `move_file` が
    「移動先フォルダ /ai-mkdir-check がありません。… create_directory で作成してください」で失敗し、モデルは
    続けて `create_directory` を呼んで確認待ちになった。修正前はここで移動カードが出て、承認すると
    `HarunanoVOcie.mid` がルートの `ai-mkdir-check` というファイルにリネームされていた。
  - どれも承認していないので、dev のファイルは作られても動いてもいない。承認後の実行は dev 実機では試しておらず、
    本番と同じ routing store 上の単体テストで確かめた。
