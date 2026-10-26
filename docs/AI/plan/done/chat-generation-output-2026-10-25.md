# 画像・音楽の生成の出力先を、呼び出しごとに選ぶ (2026-10-25)

元: [chat-generate-image-music-2026-10-23.md](../../prs/chat-generate-image-music-2026-10-23.md)、
[chat-generation-waits-2026-10-25.md](../../prs/chat-generation-waits-2026-10-25.md)。

## 頼まれたこと

チャットの `generate_image`・`generate_music` の結果を、次の 2 通りで受け取りたい (動画は対象外。生成の系統は image-gen と music-gen のまま)。

- **ファイルに保存** — 今の動き。フォルダに入り、`present_files` で見せる。
- **チャット欄のまま** — フォルダに書かず、会話の中で再生・表示する。**あとで利用者が頼めば、ファイルに保存できる。**

選ぶのは呼び出しごと。

## 今のコード

- 生成は `services::user_jobs::generation::start_generation` が、行を決め、`FileOps::create_unique` でフォルダに入れる。フォルダが無いと始まらない。
- カードの前に `output_folder` が保存先を検査する (見えない・書けないなら断る)。
- 会話の添付は `ai_chat_attachments` (kind は `image`・`text`・`document`、実体は `storage.ai_chat_attachment_paths`)。`run_code` の図がこれを使い、`code_sandbox_save` が添付からフォルダへコピーする (確認待ち、`FS_CODE_SANDBOX_SAVE_ENABLED` が要る)。
- 音声の添付は kind=`document` + mime で持てる (ユーザーのアップロードが同じ形)。

## 方針

1. **引数 `output`** を両ツールに足す。`"file"` (既定、今の動き) と `"chat"`。
   - `chat` では `parent_path` を読まず、`output_folder` の検査もしない。確認待ちのカードは**残す** (入力した文が別の機械に送られ、GPU を使うのは同じ)。カードの文は「保存先」を「チャット欄」にする。
2. **生成の行き先を型にする。** `GenerationRequest` に `Destination::{Folder(ino), Chat}` を持たせる。`Chat` は、ジョブの出力を `FileOps` でなく**添付ストア**に置く。
   - 出力の検査 (`output_check`)・上限・ジョブの進み具合は、どちらも同じ道を通る。
   - 音声は kind=`document` + `audio/*`、画像は kind=`image`。
3. **添付を付ける先のメッセージ。** 承認が押された時点の、その呼び出しを持つ assistant のメッセージに `append_attachment` する (`run_code` の図と同じ道)。**どの id で付けられるかを最初に確かめる** (承認が後から来ても、同じメッセージに付くこと)。
4. **結果のことば。** 呼び出しの結果に、添付の id と名前を入れ、「チャット欄に出した。保存するには `save_chat_files` を使う」と書く (モデルが、あとの指示で id を使えるように)。`present_files` は使わない。
5. **あとから保存する新ツール `save_chat_files`** (添付の id の配列・`parent_path`)。確認待ち、`Outbound` でなく書き込みの確認。
   - 中身は `execute_code_sandbox_save` の「添付 → フォルダのコピー」を共通の関数に取り出して使う。`code_sandbox_save` もその関数に載せ替える。
   - **`FS_CODE_SANDBOX_SAVE_ENABLED` に縛らない。** 生成物の保存はコード実行の設定とは別。ただし、自分の会話の添付だけを引く (`get_attachment(id, uid)`)。
   - 同名があれば `plan_create` が断る。生成の名前は `name_stem` で決まるので、既存と重なるときは `(2)` から空いた名前にする (`create_unique` と同じ規則)。
6. **画面。** assistant の添付のうち、`audio/*` はプレイヤー、画像はそのまま表示する。`attachmentsToShow` と `ChatMessage.tsx` の描き分けを足す。「保存」ボタンは**今は付けない** (利用者の指示 = チャットで頼む、で足りる。要るなら別の段)。
7. **ツールの手引き** (`tool_spec.rs` の `guide`) を直す。いつ `chat`、いつ `file` を選ぶか (「聴かせて・見せて」だけなら `chat`、「保存して・フォルダに」なら `file`)、チャットに出したものは `save_chat_files` で保存できること。

## 決めてから行うこと

- **チャット欄だけの上限。** (決めた: 1 ファイル 256 MiB。全部をメモリに読んで置くので、超えたら「output を省いてフォルダに保存」と断る。ディスクの床は添付の書き込みの側が見る。)
- **会話を消したら添付も消える** (カスケード)。保存し忘れた生成物は戻らない。カードの文にそう書く。

## 進み具合

| 段 | 内容 | 状態 |
| --- | --- | --- |
| 1 | 承認のとき、assistant のメッセージを特定できるか確かめる (3 の前提) | ✅ 承認のクリックはターンの外で走るので、カードを作るとき `TurnRecord` の session と assistant メッセージの id を引数に入れて運ぶ |
| 2 | `Destination` と、添付への出力 (バックエンド) | ✅ `Destination::{Folder, Kept}`。`Kept` はジョブの出力を残し、`keep_in_chat` が添付に置く |
| 3 | `output` 引数・カード・結果のことば | ✅ |
| 4 | `save_chat_files` を足す | ✅ `code_sandbox_save` は載せ替えていない (あれは `FS_CODE_SANDBOX_SAVE_ENABLED` と同名の拒否で縛られ、こちらは空いた名前にするので、共通化すると両方の規則が混ざる) |
| 5 | 画面: 音声のプレイヤー・画像の表示 | ✅ ツールのカードに出し、同じ添付を `attachmentsToShow` から除く |
| 6 | 手引きの更新、試験 (chat 出力・あとから保存・同名・他人の添付の拒否) | ✅ |
| 7 | 実機: 本物のエンジンで 1 曲、チャットに出す → 保存を頼む | ✅ 2026-10-26 にユーザーが済んだものとした |
