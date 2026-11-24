# チャットの答えの出典: いまの形 (2026-11-24)

利用者の依頼: 答えに、根拠にしたファイルとページ位置へのリンクを付ける (RAG の信頼性)。
最初は「データはもう持っていて、描くだけ」と見立てたが、誤りだった。**11-01 から、出典は答えに届いていない**。

この文書は事実だけを書く。直し方は `chat-answer-sources-2026-11-24.md` (plan) に書く。

## 1. dev の DB では出典が 1 件も残っていない

`/srv/rag-data/metadata/metadata.db` を読み取りで開いて数えた (11-24)。

- assistant の行 302 件のうち、`ai_chat_messages.sources` が NULL なのが 302 件。
- `search_rag`・`read_file`・`grep_files` を呼んだ行でも NULL。トレースに残った `tool_result` にも
  `sources` と `source_count` が無い。
- 10-24 の写し (`metadata-backup-20261024`) では 6 件の答えに出典があった。1 件の `sources` は中央値 9 KB、
  最大 40 KB。答えの本文は 6 件を合わせても 5 KB だった。役の内訳は `photo_search` 77・`caption` 8・
  `ocr` 6・`file_tool` 6・`text` 1。

## 2. 落ちる場所: Harness が道具の行を引けない

道具の結果の `sources` を答えのものにするか決めるのは Harness の 2 つの関数 (`chat/harness/src/loop_support.rs`)。

- `should_merge_sources`: `ToolIndex::spec(name)` の行の `sources` が `Dropped` でなければ、
  `ctx.sources` に足す (`agent_step.rs`)。`ctx.sources` は、ターンの終わりの `TurnEnd.sources` → `Metadata` →
  `ai_chat_messages.sources` になる。
- `should_send_sources`: 行が `Kept` のときだけ、道具のイベントに `sources` と `source_count` を残す。
  そうでなければ `event_result_for_user` が消す。トレースに `source_count` が無いのも、これが理由。

`ToolIndex::spec` が知っているのは、Harness 自身の表 (`Tool`) と、同じプロセスのアプリが
`HostToolSet::with_own` で渡す行 (`ToolSpec`) だけ。RAG-System で `with_own` に渡しているのは
メディアの道具 (`turns/media.rs` の `specs()`) だけで、それも全部 `Sources::Dropped`。

ファイルの道具 (`search_rag` ほか 17 個) は `FsHost` が `HostToolSpec` で出す。`HostToolSpec`
(`chat/contract/src/contract.rs`) には出典の扱いを言う欄が無い。そのため `spec(name)` は None になり、
上の 2 つの関数はどちらも false を返す。`HostToolOutcome::Done.sources` の説明には
「the answer's sources, if the tool says so」とあるが、道具がそれを言う手段が無い。

落ちたのは `43ba40b1` (11-01、B3b「ファイルのツール 17 個を呼び手 FsHost に載せ替え、表から行を外した」)。
それより前の表 (`737f2ec7`、10-18) での扱い:

| 道具 | 扱い |
| --- | --- |
| `search_rag`・`open_original_file`・`media_transcript`・`video_frames` | `Kept` |
| `photo_search` | `AnswerOnly` (自分のカードで写真を描くので、イベントには出さない) |
| ほか (`read_file`・`grep_files`・`inspect_file`・`list_files`・`search_files`・編集・web 検索) | `Dropped` |

`media_transcript`・`video_frames` はいまは `turns/media.rs` の道具で、結果に出典を入れていない (`sources: Vec::new()`)。

承認のカードを通る読み取り (`confirm_reads` の行。dev の読み取りはこれ) は、承認すると「続くターンで実行」になる
(`operation_result.deferred`)。続くターンでは Harness の `execute_host_operation` → `card_run` が道具を呼び、
`approved_outcome` (契約) がカードの結果に `sources` を**無条件に**入れる。そのあとの道は 2 つで、どちらも上とは別の所:

- 答え: 実行の記録 `OperationRun::Executed` は `context` と `images` しか持たず、`OperationFollowup` にも出典の欄が無い。
  続くターンの `ctx.sources` は空から始まるので、残すべき道具の出典も答えに残らない。
- 画面: カードの結果の `sources` は、道具の扱いを見ずに `useOperationApprovals` が答えに足す。行が直っても、
  `list_files` などの出典がカード経由でだけ画面に並ぶ (保存はされないので、読み直すと消える)。

(11-24 の最初の版では「同じ所で落ちる」と書いたが、試験で確かめると上のとおりだった。)

## 3. 出典の行の中身

`search_rag` の出典は `search::rag::build_source` の行に、`rag_search::as_app_file` が `name` と
`id` (inode の番号) を足したもの。`source_text`・`display_text`・`search_text` はそれぞれ 12,000 字まで、
`summary` は 1,000 字まで入る。ほかに、キャプション・OCR・文字起こしのプロバイダ・モデル・装置名が入る。

- モデルが読むのは `prompt.rs` の `ai_visible_sources` の投影。本文の 3 列は消し、`summary` は 240 字に切る。
  ターンの状態の `found_sources` は `filename`・`path`・`unit_index`・`unit_type`・`relevance` だけ。
- 画面と DB には行がそのまま行く。10-24 の行が大きかったのはこのため。
- `merge_unique_items` は `source_key` (無ければ `path`・`uuid`・`id`) で重複を除く。`source_key` は
  ユニットごとなので、1 つのファイルから複数のヒットが残る。
- `FsHost` のほかの道具の出典は `fs_helpers::build_file_source` の小さい行 (名前・パス・uuid・大きさ)。

## 4. 位置 (ページ・行・時刻) は索引に無い

- 文書は `chunk_text(text, 1800, 3)` で切る (`rag_index_worker/units.rs`)。ユニットに残るのは
  `unit_index` だけで、ページ・文字の位置・行は無い。PDF の抽出もページの区切りを残さない。
- 動画・音声の文字起こしは、整えた文章を同じく切る。ユニットには `chunk_index`・`chunk_count` だけ。
  文字起こし自体 (`core/src/transcription.rs`) には区間ごとの `start`・`end` がある。
- `grep_files` のヒットには行番号がある (`raw.matches[].line`) が、出典の行 (`build_file_source`) には入らない。
- ビューアを位置付きで開く口は、チャットの `ChatFilePreviewProps` に無い。

## 5. 画面

- `Message.sources` (`chat/chatTypes.ts`) は「残しているが描いていない」。描く部品は無い。
- 出典が入る道は 4 つ: 道具のイベント (`chatStreamEvents.ts`)、ターンの終わりの `metadata`、
  保存した会話の読み込み (`chatSessionsApi.ts`)、カードの結果 (`useOperationApprovals.ts`)。
  どれも `appFilesOf` → `mergeAppFiles` を通り、ファイルの `id` で重複を除く。1 つのファイルの
  2 つ目のヒットはここで消える。`id` の無い行 (ファイルが消えたヒット) は `appFileOf` が捨てる。
- 会話の共有 (`api/chat_shares.rs`、11-22) は、`presented_files` と並べて `sources` のファイルも
  訪問者に開かせる設計。出典が届くようになると、共有した会話の出典のファイルも訪問者が開ける。
