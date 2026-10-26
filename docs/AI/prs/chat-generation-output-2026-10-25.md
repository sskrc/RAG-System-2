# 生成の出力先を、呼び出しごとに選ぶ (2026-10-25)

方針: [chat-generation-output-2026-10-25.md](../plan/done/chat-generation-output-2026-10-25.md)。段 1〜6 が済み、段 7 (実機) は 2026-10-26 にユーザーが済んだものとした。

## 変えたもの

| 何 | どこ |
| --- | --- |
| `generate_image`・`generate_music` に `output` (`file` 既定・`chat`)。`chat` は `parent_path` の検査をせず、カードに「チャット欄」と、会話を消すと消える旨を出す。カードに session と assistant メッセージの id を入れて運ぶ (承認のクリックはターンの外で走る) | `ai_chat/generation.rs`・`schema.rs`・`tools.rs` |
| 出力先の型 `Destination::{Folder, Kept}`。`Kept` は名前の重なりを見ず、ジョブの出力を保存せずに残す (`save: false`) | `services/user_jobs/generation.rs` |
| `keep_in_chat`: 終わったジョブの出力を、assistant メッセージの添付 (画像は `image`、音は `document` + `audio/*`) として置く。1 ファイル 256 MiB まで。結果に添付の `id` を入れ、モデルが保存を頼まれたときに使えるようにする。`generated` を応答に入れる | `ai_chat/generation.rs` |
| 新ツール `save_chat_files` (`ids`・`parent_path`、確認待ち、`defer`)。添付を会話の持ち主として引き直し、`create_unique` + `Origin::Kept` で、空いた名前に**コピー**する (会話のものは残る) | `ai_chat/generation.rs`・`tool_spec.rs`・`operations.rs` |
| ツールの手引きに、いつ `chat`・`file` にするか、チャットのものは `save_chat_files` で保存することを書いた | `tool_spec.rs` |
| 画面: ツールのカードに音声のプレイヤー・画像を出す。同じ添付を、メッセージの添付カードから除く | `ToolTraceView.tsx`・`chatMessages.ts` |

## 判断

- **確認待ちは `chat` でも残す。** 入力した文が別の機械に送られ、GPU を使うのは同じ。
- **`code_sandbox_save` は載せ替えない。** あちらは `FS_CODE_SANDBOX_SAVE_ENABLED` に縛られ、同名を断る。こちらは縛らず、空いた名前にする。共通の関数にすると、2 つの規則が 1 つの引数の下で混ざる。
- **`save_chat_files` は自分の会話の添付だけ。** カードを作るときと、クリックのときの両方で `get_attachment(id, uid)` を引く。

## 検証

- `cargo test -p fs --lib ai_chat` 301 件が通った。新規 `music_kept_in_the_chat_is_saved_to_a_folder_when_asked` (ターンの無い呼び出しの断り・フォルダに何も書かない・添付の id と持ち主・2 回保存して 2 つ目が `_1`・会話の添付が残る・他の利用者と無い id と空の `ids` の断り)。
- `RAG_WRITE_GENERATED=1 cargo test -p fs --lib -- the_frontend_types` で `chatTools.generated.ts` を作り直した。
- `tsc --noEmit`・eslint・`AIChat` の vitest 182 件 (新規 1 件) が通った。
- `cargo clippy -p fs --all-targets -- -D warnings` は `services/subtitle_translate.rs` の `await_holding_lock` 1 件で止まる。**この変更の前からあるもので、触っていない。**

## 実機で確かめていないこと

- 本物のエンジンと dev の画面での通し (チャットに出す → 再生 → 「保存して」で保存)。
- 再読み込みのあと、`generated` が trace に残って画面に出ること (保存される trace の列の上限で切られないか)。切られるなら、添付カードの側で見せる形に戻す。
- 承認のクリックで実行したとき、ターンの外で置いた添付が、画面の今のメッセージにすぐ出るか (`operation_result` を画面が受けて出す想定)。
