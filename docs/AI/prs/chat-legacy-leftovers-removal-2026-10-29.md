# AI チャットの互換・移行のコードを消した (2026-10-29)

調査 chat-legacy-leftovers-2026-10-29.md、方針 chat-legacy-leftovers-removal-2026-10-29.md。

## 変えたこと

### バックエンド

- `core/src/config.rs`: `drop_unknown_choices` を消した。行の思考の欄に知らない値があると、その行は
  「形が違う」として外れる (他の欄の型の誤りと同じ)。試験は `auto`・`ultra` を持つ行が外れることを確かめる。
  10-24 に行から消えた `chat_default`・`caption` を読む試験の入力も消した。
- `core/src/llm.rs`、`src/ai_chat/{agent_step,approval,ask_user,followup,provider,runtime,tool_spec}.rs`:
  試験の入力から知らない段 (`huge`) と `chat_default` を消した。
- `src/ai_chat/mcp.rs`: `AI_MCP_SERVERS_JSON` を読まない。`scripts/settings-registry-allow.txt` の行も消した。
- `src/ai_chat/mod.rs`・`attachments.rs`・`persistence.rs`: 添付の `dataUrl` を受けない。
- `src/ai_chat/persistence.rs`: 承認カードの記録でジョブの id を `job_id` だけから読む。
- `src/api/ai_chat.rs`: `POST /ai/chat/activity` は本文 `{model_id}` が必須。
- `apps/frontend-web/src/types/settings.generated.ts`: doc コメントが変わったので作り直した。

### フロント

- `chatMessages.ts`: `presentedFilesFromUploaded` は `path`・`uuid`・`filename` だけ、
  `resolvePresentedFileInode` は uuid だけで引く。`messageHasTimelineThinking` を消した。
- `ChatMessage.tsx`: 保存した思考のカードを条件なしで置く。
- `chatStreamEvents.ts`: ウェブ画像は `image_url`・`thumbnail_url`・`title`・`page_url` だけを読む。
- `useChatJobs.ts`: `chatJobId` は `job_id` だけ。
- `usePresentedThumbnails.ts`: inode の無いカードの理由を今のもの (サーバーが道を引けなかった) に。
- e2e `scenarios/chat.mjs`・`checks/chat.mjs`: 保存した会話の思考はメッセージの `thinking` に置き、
  畳んだ行の場面は呼び出しを 1 つ足して「ツールを 3 回使いました」にした。`ch-trace` は保存した思考を開く。

### セットアップ

- `setup/container/40-env-files.sh`・`95-units.sh`: 10-28 に無くなった「AI のトークン」の説明を今の形に。

## 残したもの

- `setup/container/90-loopback-guard.sh` の、rag-ai から AI ゲートウェイのポートを断る規則 (SD-47)。
  理由に書いた「rag-ai が AI のトークンを持つ」は 10-28 で無くなったが、防御の規則なので消すかは別に決める。
  `85-users-and-storage.sh` のその説明も古いまま。
- `api/mod.rs` の `SSSD_LDAP_SEARCH_BASE` の別名 (チャットの外)。

## 検証

plan の「検証」のとおり。dev の AI エンドポイントの行には今の値しか無く、L1 で外れる行は無い。
