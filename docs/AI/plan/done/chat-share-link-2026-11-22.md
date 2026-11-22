# AI チャットの URL と共有リンク (2026-11-22)

調べたこと: `chat-share-link-2026-11-22.md` (research)。

決めてもらったこと: 共有は **ログイン不要のリンク** (パスワードと期限)、共有先には **画面と同じ全部** を
読むだけで見せる。会話の中のファイルと、AI が会話に出した RAG-System のファイルも見せてよい。

## 方針

**会話の URL は `/chat/<会話の id>`。** 開けるのは持ち主だけ (いまの `get_session(id, uid)` のまま)。
持ち主でない人と、無い id は同じ答え (見つからない)。新しい会話を黙って作らない。

**共有は `shares` の 3 つ目の種類。** ファイル・アルバムの共有と同じ表・同じ `/share/<token>`・同じ鍵
(`LinkGate`)・同じ期限・同じ「全部の共有」の一覧に乗る。会話のための別の表・別の URL・別の鍵は作らない。
共有先のビューアは `ShareContext` に token を置くだけで、いまのファイル共有の道をそのまま使う。

- `shares.chat_session_id` (会話が消えれば共有も消える `ON DELETE CASCADE`)。3 つのうち 1 つだけ (CHECK)。
- `ShareTarget::Chat(String)`、`ShareNode::Chat`。
- 共有はいまの会話を見せる (写しを取らない)。後から増えたメッセージとファイルも見える。作る画面でそう言う。
- 読む権利は作った人 (= 会話の持ち主) のもの。会話の持ち主が作った人でなくなっていれば 404。

**共有先が読めるファイル。**

- 会話のファイル (添付・図・曲・シミュレーション・ブラウザの画面): 会話の持ち主として `get_attachment` と
  同じ探し方。共有の会話の中だけ。
- RAG-System のファイル: その会話のメッセージの `presented_files`・`sources`・trace の `uploaded` に
  `uuid` で出たものだけ。読むたびに持ち主に見えるか (`check_visible`) を確かめる。フォルダは
  メッセージの中の名前だけで、共有の道では開けない (通すと ZIP の取り出しが下を全部含む)。`/relative` (HTML の中の参照) は会話の共有では断る
  (出していないファイルに届くため)。
- ジョブの出力は出さない (読む人のジョブの一覧から引くもので、共有先には無い)。

**共有先の画面。** `SharedView` が共有の種類を見て、会話なら読むだけのスレッドを出す。
一覧・入力欄・通話・カードのボタン・編集は無い。描画は持ち主と同じ `ChatThreadView` と `ChatMessage`。
読むだけかどうかは文脈 (`ChatReadOnlyContext`) 1 つで、カードと編集のボタンがそれを見る。

**作る画面。** チャットは `ChatHost.ShareDialog` を受け、あればヘッダーに「共有」を出す (会話の一覧の行には出さない:
共有は開いている会話のことで、ヘッダーの 1 か所で足りる)。インスタンスが共有を止めている (`allow_sharing = false`) と出さない。
RAG-System の側は `AlbumShareModal` を汎用の `LinkShareModal` にして、アルバムと会話の両方が使う。

## 段

| 段 | 中身 | 状態 |
| --- | --- | --- |
| 1 | 表・`ShareTarget::Chat`・保存と読み出し・`ShareNode::Chat` の各所 (一覧・子・書き込みは断る) | ✅ |
| 2 | 会話の共有を作る・一覧する (`/api/fs/ai/chat/sessions/:session_id/shares`) と、全部の共有の一覧に会話を出す | ✅ |
| 3 | 公開の読み口: 会話 (`/chat`)・折り畳んだ部分 (`/chat/messages/:message_id/details`)・会話のファイル (`/chat/attachments/:attachment_id`)。info に `is_chat` | ✅ |
| 4 | RAG-System のファイル: 会話に出た uuid だけを通す・`/relative` を断る。試験 | ✅ |
| 5 | 画面: 共有の頁で会話を読むだけで出す (`ChatReadOnlyView`・`SharedChat` の transport と host・`ChatReadOnlyContext`) | ✅ |
| 6 | 画面: `/chat/<id>` で開く・選んだら URL を変える・戻る/進む・見つからないときの表示 | ✅ |
| 7 | 画面: 共有を作る (`ChatHost.ShareDialog`・`LinkShareModal`) | ✅ |
| 8 | 型の生成・lint・tsc・vitest・cargo test・画面の台本 (`e2e/checks/chatShare.mjs`) | ✅ |

dev・demo への入れ替えと、そこでの通し・利用者に決めてもらうこと (共有に要る権利・`sources` を含めるか) は
`chat-share-link-remaining-2026-11-22.md` に分けた。
