# チャットのファイルの分離 段 C5 (2026-11-20)

方針: [ai-chat-move-back-2026-11-20.md](../plan/open/ai-chat-move-back-2026-11-20.md) の判断 J7 と段 C5 。調査: [chat-file-isolation-and-media-tools-2026-11-20.md](../research/open/chat-file-isolation-and-media-tools-2026-11-20.md)。

チャットのファイルは「会話」に属する。ファイルを引く入口は、持ち主 (uid) と会話 id の**両方**を照合する。別の会話の id・別の利用者の id・もともと無い id は、どれも同じ「見つからない」で答える (存在を教えない)。

## 塞いだ経路

調査の経路は、ファイルの置き場が 2 つあった (エンジンの `ai_chat_engine_files` と、会話の添付 `ai_chat_attachments` + pool)。両方を会話で絞った。

| 経路 | 直し |
| --- | --- |
| A 毎ターンの「前のファイル」の一覧 | `TurnFiles::earlier_note` はこの会話のファイルだけ (`Files::newest_in`) |
| B 道具が開くとき | `TurnFiles::find`・`input`・`read_input`・`path_of`・`give` 前の `run::start` の `input.files` は `Files::get_in`・`read_in` (持ち主 + `conversation_id`)。`find` はこれまで「持ち主のどのファイルでも、返す会話は今のターン」で照合をすり抜けていた。いまは別の会話の行は無いものとして答える |
| C 「見つからない」の答え | `TurnFiles::candidates` はこの会話のファイルだけ。RAG 側の `resolve_chat_file` の別の会話向けの文 (「この会話のファイルではありません」) は出なくなり、「見つかりません」になる (存在を言わない) |
| D `GET` の取得口 | URL を `/api/fs/ai/chat/sessions/:session_id/attachments/:attachment_id` にした (保存も同じ下)。`AiChatStore::get_attachment`・`find_attachment` は会話 id が条件 (好みの並べ替えだったのをやめた)。行が無いときの代わりの枝 (エンジンの `file_...`) も `fetch_server_file` が会話つきで `file_content` を引く。画面の `attachmentUrl`・`attachmentPreviewUrl`・`saveAttachment` と `lib/api/routes.ts` の 2 行が会話 id を取る |
| E `save_to_folder` | 会話 id を取る (`POST …/sessions/:session_id/attachments/:id/save`)。モデルの `save_chat_files` のカードも計画に `session_id` を持ち、クリックのときに同じ会話で引く |

ほかに:

- `PoolChatFiles::find`・`find_in(None, …)` は何も見つけない (「全部の会話から探す」入口を無くした)。会話の外の呼び出し (`Engine::line` に会話名が空) は、呼び出しごとに別の会話名 (`unscoped-<uuid>`) を持つ。空の名前が、全員共有の入れ物にならない。
- エンジンの `Files` の持ち主だけで引く版 (`get`・`get_now`・`read`・`list`・`newest_now`・`delete`) は `#[cfg(test)]` にした。本番のコードは会話つきの版だけを使える。
- 録音の状態 (`upload_status`) は、まだ送っていない録音 (staged) だけを見る。送った後は会話の外から添付の行を引かない。
- 変えなかった: `DELETE …/camera-words` (持ち主の添付 id で、会話は見ない。モデルの出す id ではなく、画面が自分の会話の図に対して呼ぶ)。run_code の作業ディレクトリは調査どおり漏れない。

## 試験 (4 本 + 1 本)

| 試験 | 道 | 見ること |
| --- | --- | --- |
| `ports::tests::a_file_is_not_found_by_the_tools_of_another_conversation` | 道具 × 同じ利用者の別の会話 | id・前のファイルの一覧・見つからないときの候補・ポート・書き込みの 5 つの入口で見つからない。もともと無い id と同じ答え |
| `ports::tests::a_file_is_not_found_by_the_tools_of_another_user` | 道具 × 別の利用者 (同じ会話名) | 同上 |
| `api::ai_chat::isolation_tests::a_file_is_not_read_through_another_conversation_of_the_same_user` | HTTP × 別の会話 | 添付の行とエンジンのファイルの両方が、自分の会話では 200、別の会話・会話なし・無い会話では 404。保存も断る |
| `api::ai_chat::isolation_tests::a_file_is_not_read_by_another_user` | HTTP × 別の利用者 | 別の利用者が持ち主の会話 id を言っても、自分の会話 id を言っても 404 |
| `chat_files::tests::the_door_refuses_another_user_another_conversation_and_no_conversation` (直した) | RAG の道具の入口 | 別の会話の答えが、無い id と同じ文になる |

画面: `attachmentUrls.ts` (会話 id の文脈 `ChatSessionIdContext` と `useAttachmentUrls`)。`AIChatCore` が表示中の会話 id を渡し、添付・図・ブラウザの画像・シミュレーション・「フォルダに保存」はそこから URL を作る。tsc・eslint・vitest (`src/chat`・`RagSystemChat`・`lib/api`)。

## 残り

- 調査の 4 章 (yt-dlp と ffmpeg の呼び出し箇所) は C6 が使うので、調査は `research/open/` に置いたまま (A〜E の修正は全部入った)。
- 実機 (dev) での確認は行っていない (試験はプロセスの中)。
- `camera-words` を会話つきにするかは、必要になったら。
