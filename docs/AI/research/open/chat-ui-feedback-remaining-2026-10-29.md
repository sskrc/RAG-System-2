# チャットの使い勝手の指摘の残り (2026-10-29)

[chat-ui-feedback-2026-10-29.md](../done/chat-ui-feedback-2026-10-29.md) (research) から、直していない 2 つを分けた。この文書は事実だけを書く。1 の直し方の案は [chat-ui-feedback-remaining-2026-10-29.md](../../plan/open/chat-ui-feedback-remaining-2026-10-29.md) (plan) の「未確定」。

## 1. 周りの AI が作ったものと、チャットに上げたものを 1 つにまとめる案

今の形:

| もの | 置き場所 | モデルが知る形 | 後で道具に渡せるか |
| --- | --- | --- | --- |
| 利用者の添付 | 利用者の行の `ai_chat_attachments` (`<pool>/ai-chat-attachments/<会話>/<id>`) | その回の本文に名前と中身 (画像は変換した写し)。id は伝えない (`prompt.rs` の `request_message_content`) | 渡せない。id を知らないので `save_chat_files` も使えない |
| 生成 (`output=chat`) | assistant の行の添付 | 結果の文に名前と id | `save_chat_files` でフォルダに写せる (カード)。高解像度化・変換・分離には渡せない |
| run_code の図・シミュレーション・動画の静止画 | assistant の行の添付 | 結果に id | 同上 |
| フォルダに保存する生成・分離・高解像度化・変換 | 本 FS | パス | 渡せる |

- 媒体を扱う道具 (`image_upscale`・`ffmpeg_convert`・`separate_audio`・`media_transcript`・`video_frames`・`read_file`) は、どれも本 FS のパスを受ける。チャットの添付は入力にならない。
- 画面の添付には、ダウンロードのボタンがある (10-29 に足した)。フォルダに保存するボタンは無い。
- Web 検索のサムネイル (10-29 から) も、ターンの assistant の行の添付として置く (`search-thumbnail-<n>.webp`)。まとめるときは、会話のファイルから外す必要がある。

## 2. 最下部で送ると、答えを追いかけないことがある (検証の途中で見つけた)

10-30 に直した: [chat-follow-bottom-2026-10-30.md](../../prs/chat-follow-bottom-2026-10-30.md)。以下は直す前の事実。

- e2e の台本 `long-opens-and-follows-at-the-bottom` (`e2e/checks/chat.mjs`) は、10-29 の HEAD のビルドでも 22 回中 20 回落ちた (この機械の負荷の下)。落ち方は 2 つ: 50 件の会話を開いて 8 秒で最下部に着かない (`openedAtBottom: false`)、最下部から送ると答えを追いかけない (`followed: false`)。
- 後者のスクロールの記録 (HEAD): 送る前 `scrollTop 2497 / scrollHeight 3160`、送った直後の `scroll` が `2323 / 3899`、次が `3236 / 4495` で、そのあと `scroll` が来ず、最下部から 596px 上で止まる。
- `useStickToBottom.ts` の `onScroll` は、`scrollTop` が前より小さく、`scrollHeight` が縮んでいなければ「読み手が上へ戻した」として追従をやめる。送った直後は、新しい 2 行で `scrollHeight` が増える一方、画面の外の行 (`content-visibility`) が高さを譲って `scrollTop` が下がるので、読み手が触っていないのに追従が外れる。
