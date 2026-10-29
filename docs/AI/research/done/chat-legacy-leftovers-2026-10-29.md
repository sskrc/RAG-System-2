# AI チャットに残った互換・移行のコード (2026-10-29)

10-21〜10-29 の AI チャットの変更 (思考の段・行ごとの鍵・用途の割り当て・承認の記録・
生成物の添付・ask_user ほか) のあとに、前の版のデータや要求を受けるためだけのコードが
残っていないかを調べた。方針は「移行・後方互換のコードは書かない。dev のデータは壊してよい」。

範囲はバックエンドの `ai_chat/`・`api/ai_chat*`・`api/ai_backends.rs`・チャットのストア、
`core/` の LLM まわり (`llm.rs`・`thinking.rs`・`ai_backends.rs`・`config.rs`・互換層)、
セットアップの AI の部分、フロントの `components/AIChat/` と e2e のチャットの場面。

## 前の版のためだけにあったもの

| # | 場所 | 何をしていたか | 前の版のためだけと言える根拠 |
| --- | --- | --- | --- |
| L1 | `core/src/config.rs` `drop_unknown_choices` | 行の `thinking`・`thinking_level`・`thinking_wire`・`thinking_levels` に知らない値があると、その欄だけ捨てて行は残す | 今の画面は `auto`・`default` を欄の削除にして送る。知らない値が来るのは 10-24 に段を 6 つにして「既定」を消す前に保存した行だけ |
| L2 | `config.rs` の試験と `ai_chat/` の試験の入力 | 行に `"chat_default": true`・`"caption": true` を書いている | 行のこの旗は 10-24 (W1) に `AiEndpoint` から消え、読むときに黙って捨てられる。`config.rs` の試験はそれを確かめていた |
| L3 | `ai_chat/mcp.rs` | `AI_MCP_SERVERS_JSON` を `AI_MCP_CONFIG_JSON` の別名として読む | 設定の表が `AI_MCP_CONFIG_JSON` を必ず書くので届かない (`scripts/settings-registry-allow.txt` 自身がそう書いていた) |
| L4 | `ai_chat/mod.rs` `ChatAttachment.data_url` (`dataUrl`) | 添付の中身を `data` と `dataUrl` のどちらでも受ける | 画面 (`attachmentPayloads`) は `data` だけを送る。他に送る者は無い。最初のコミットからの古い要求の形 |
| L5 | `api/ai_chat.rs` `chat_activity` | 本文の無い要求も受ける | 本文は 09-20 に `model_id` が増えたときに省けるようにした。今の画面は必ず `{model_id}` を送る |
| L6 | `ai_chat/persistence.rs` `record_card_outcome`、`useChatJobs.ts` `chatJobId` | ジョブの id を `job_id` が無ければ `id` から読む | ジョブを作るのは `chat_job` だけで、`job_id` しか書かない |
| L7 | `chatMessages.ts` `presentedFilesFromUploaded` | `path`・`uuid`・`filename` が無ければ `virtual_path`・`file_uuid`・`name` を読む | `uploaded` を作る 3 か所 (`run_code`・`generation`・`build_presented_file`) は新しい名前だけ |
| L8 | `chatMessages.ts` `resolvePresentedFileInode` | uuid で引けず数字だけなら inode 番号として引き直す | 呼ぶ側は必ず uuid を渡す。カードの `uuid` に inode 番号を入れていた頃の名残 |
| L9 | `chatStreamEvents.ts` `searchImageOf` | ウェブ画像を `img_src`・`thumbnail`・`label`・`url` でも読む | サーバー (`searxng.rs`・`mcp.rs`) がどのエンジンの結果も `image_url`・`thumbnail_url`・`title`・`page_url` に直して送る |
| L10 | `ChatMessage.tsx` の `messageHasTimelineThinking` | 保存した思考のカードを、トレースに思考の項目があれば出さない | 10-23 (chat-history-light) からサーバーは思考をトレースに書かない。両方を持つのはそれより前の行だけ |
| L11 | e2e `scenarios/chat.mjs` の `traceConversation` | 保存した会話のトレースに `type: 'thinking'` の項目を置く | 同上。今のサーバーが返さない形を模擬していた |
| L12 | コメント (`usePresentedThumbnails.ts`・`setup/container/40-env-files.sh`・`95-units.sh`) | 「inode を持つ前に保存したカード」「AI のトークン」 | トークンは 10-28 に廃止した。inode の無いカードは今は「サーバーが引けなかった道」 |

## 互換に見えるが今の形のもの

- 承認カードの結果の読み分け (`meta.operation_result` → 上の `operation_result` → 答えそのもの)。
  download の答えは上と `meta` の両方に `operation_result` を持ち、MCP は `meta` だけ。今の形が揃っていない。
- `AiEndpoint::api_key_to_send` の `OPENAI_API_KEY`・`ANTHROPIC_API_KEY`: env だけで組む構成の今の機能 (10-28)。
- ツールの引数の別名 (`photo_search` の古い絞り込み名・`pick_path` など): モデルの書き間違いを受けるもの。
- 外のサーバーが思考の指定を断ったときの再送: 相手のための縮退。
- `settings_store.rs` の試験で `ai_services_declined` を `None` にする手順: 後から入れたサービスが
  既定の行を得る今の筋 (`AI_INSTALLED_SERVICES`) と同じ形。

## 互換ではないが、理由が古くなったもの

- `setup/container/90-loopback-guard.sh` の、rag-ai から AI ゲートウェイのポートへの接続を断る規則と
  `85-users-and-storage.sh` のその説明 (SD-47)。「rag-ai が AI のトークンを持つので Ollama に届く」が理由だったが、
  10-28 から rag-ai は鍵を持たず、ゲートウェイは誰にでも `AI_GATEWAY_API_KEYS` を求める。
  防御の規則なので今回は消していない。

## 範囲の外で見つけたもの

- `api/mod.rs` の `SSSD_LDAP_SEARCH_BASE` (`AUTHENTIK_LDAP_BASE_DN` の別名)。チャットではないので今回は触っていない。

修正は chat-legacy-leftovers-removal-2026-10-29.md (plan) と prs の同名の文書。
