# チャットの答えの出典: 直し方 (2026-11-24)

調べたこと: `chat-answer-sources-2026-11-24.md` (research)。

答えの下に「出典」を出し、押すとそのファイルを開けるようにする。そのために、まず 11-01 から捨てられている
出典を答えまで届け直す。ページ・行・時刻の位置は索引に無いので、段 5 以降に分ける。最初の版は
「ファイルと、当たった箇所の抜粋」までにする。

## 進捗

| 段 | 中身 | 状態 |
| --- | --- | --- |
| 1 | 道具が出典の扱いを言えるようにし、`FsHost` の行で 10-18 の扱いを戻す | ✅ |
| 2 | 出典の行を、画面とモデルが読む分だけにする | ✅ |
| 3 | 画面: 出典をファイルごとにまとめて答えの下に描く | ✅ |
| 4 | dev で `search_rag` のターンを流し、DB の `sources` を確かめる | |
| 5 | 位置: `grep_files` の行番号を出典に入れる (9 で入れると決まったら) | |
| 6 | 位置: 索引のユニットにページ・行・時刻を持たせる (再インデックス) | |
| 7 | 位置: チャットからビューアを位置付きで開く | |
| 8 | `media_transcript`・`video_frames` の出典 (区間の時刻付き) | |
| 9 | `grep_files` を出典に入れるか決める (`read_file` は入れない: 11-24 に決まった) | |

## 段 1: 出典の扱いを道具の行で言う

- Harness の `Sources` (`Kept`・`AnswerOnly`・`Dropped`) を契約 (`chat/contract`) に移し、Harness はそれを使う。
  同じ意味の型を 2 つ置かない。
- `HostToolSpec` に `sources` を足す。既定は `Dropped` (送らない・JSON に出さない)。
- `ToolIndex` は、行の無い道具について `HostToolSpec.sources` を覚える (`with_tracked` と同じ所で)。
  `should_merge_sources`・`should_send_sources` はそれを見る。
- `FsHost` の行: `search_rag`・`open_original_file` を `Kept`。ほかは `Dropped` のまま。
- `photo_search` は 10-18 には `AnswerOnly` だったが、`Dropped` にする。理由: 写真は検索のカードが格子で描く。
  10-24 の写しでは 6 件の答えに 77 行の写真が付いていた。答えの出典の一覧は文章の根拠に使う。
- 試験: Harness で、行の無いアプリの道具が `Kept` を言うと `TurnEnd.sources` とイベントに出典が乗り、
  言わなければ乗らないこと。直す前に落ちるのを確かめる。
- カードの道 (読み取りを確かめる行): カードを実行した所 (`card_run`・組み込みの読み取りのカード) で、
  `Dropped` の道具の結果から出典を外す (`card_sources`)。実行の記録 `OperationRun::Executed` と
  `OperationFollowup` に出典を持たせ、続くターンの `ctx.sources` はそれから始める。試験は上の試験を
  カードの道でも回す (直す前は残す道具の出典が答えに入らないことを確かめた)。

## 段 2: 出典の行を小さくする

- `rag_search::as_app_file` で、`source_text`・`display_text`・`search_text` を外し、`summary` を 240 字に切る。
  モデルが読む投影 (`ai_visible_sources`) は、もともとこの 3 列を消し、`summary` を 240 字に切っている。
  だから、モデルに見えるものは変わらない。
- `source_key`・`uuid`・`id`・`path` は残す (重複の除き方と、共有の訪問者が開けるファイルの判定に要る)。
- 試験: 行に本文の列が無く、`summary` が 240 字以内。

## 段 3: 画面

- `Message.sources` を `SourceHit[]` にする。1 行がヒット 1 つ (`source_key` で重複を除く)。`id` の無い行は捨てる。
- 4 つの道 (イベント・`metadata`・保存した会話・カードの結果) を `sourceHitsOf`・`mergeSourceHits` に揃える。
- 答えの下、提示のファイルの後に「出典 N 件」を出す。閉じた形はファイル名の並び。開くと、ファイルごとに
  役 (本文・OCR・字幕など) と抜粋を出す。ファイル名を押すとビューア (`FilePreview`)、横のボタンで
  一覧の中の場所 (`showInApp`)。流れている間は出さない。
- 試験: まとめ方 (同じファイルの 2 つのヒットが 1 つのファイルの下に並ぶ・`id` の無い行は出ない)。

## 段 4: dev で確かめる

- dev にバックエンドと画面を入れ、`search_rag` を呼ぶ質問を 1 つ流す。
- `ai_chat_messages.sources` が NULL でなく、1 行あたり数百バイトであること。画面に出典が出て、押すと開くこと。

11-24 の進み:

- dev のバックエンドを `012e9f7b` の `fs` に入れ替え、カードの道を直した `2b377d5b` にもう一度入れ替えた (コンテナの中の release ビルド、`rag-backend.service` を再起動)。
  画面は Vite の dev サーバーが作業ツリーを読むので、そのまま入っている。
- 画面は e2e の場面 `ch-sources`・`ch-sources-open` (API は模擬) で、明・暗の両方を撮って確かめた。
  ここで、トグルにブラウザの既定のボタンの枠と地が残っていたのを直した (`quietAction` は色だけを決める)。
- 残り: dev で本物のターンを 1 つ流し、DB の `sources` を数える。dev はログインがあり、試験用の
  `e2e-admin` のパスワードはこの会話に無いので、利用者に質問を送ってもらう。

## 段 5〜9 (この段階では手を付けない)

- 5: `grep_files` の出典に行番号を入れる。結果の中 (`raw.matches[].line`) に既にある。
- 6: `chunk_text` が切った位置を返し、ユニットに `line_start`/`line_end`・PDF の `page`・文字起こしの
  `start`/`end` を入れる。索引の形が変わるので再インデックスが要る。
- 7: `ChatFilePreviewProps` に位置を足し、テキスト・PDF・動画のビューアをその位置で開く。
- 8: `media_transcript`・`video_frames` の結果に、区間の時刻付きの出典を入れ、行を `Kept` にする。
- 9: `grep_files` を出典に入れるか。`read_file` は入れない (下の「利用者の決め」)。

## 利用者の決め (11-24)

- **共有リンクで出典を出してよい。** 会話の共有 (`chat-share-link-2026-11-22.md`) は、`presented_files` と並べて
  `sources` のファイルも訪問者に開かせる。決めた 11-22 には出典がいつも空だったが、届くようになっても
  この形のままでよい。コードは変えない。
- **`read_file` は出典に入れない。** 編集の前の読み取りも `read_file` なので、編集しただけのファイルが
  出典に並ぶ。`FsHost` の行は `Dropped` のまま (いまの形)。
