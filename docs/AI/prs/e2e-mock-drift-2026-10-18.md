# 画面の比較の模擬を、変わった API に合わせた (2026-10-18)

段 W9 の画面の比較で、6 場面が前の版でも今の版でも落ちていた (`ph-person`・`ph-place-detail`・`ph-empty`・`ex-ai-index`・`ex-preview-info`・`ex-preview-face-menu`)。アプリは退行しておらず、模擬 (`e2e/scenarios/*.mjs`) が、前に入った API の変更に追いついていなかった。

## ずれていたものと直したこと

- **人物のページと場所** (`photos.mjs` の `makeRoutes`): 人物・顔のまとまり・場所の写真は `POST /photos/assets` でなく `POST /photos/search` の `person_groups`・`cluster_ids`・`place_labels` で引く (MediaFilter の変更)。模擬はそれを見ずに時系列の 12 枚を返していたので、続きの読み込みが出なかった。`/search` がこれらに答えるようにし、もう呼ばれない `/photos/assets` の分岐を消した。
- **写真が空のとき** (`photos.mjs`): API の失敗は `{ error: コード, message }` で、帯は `message` を出す。模擬は `{ error: 'database is locked' }` を返していた。
- **AI のインデックスの一覧** (`explorer.mjs`): `unit_type`・`search_role` はコードで、名前はフロントの一覧が付ける (`*_label` は無くなった)。模擬のコードをインデクサの書くもの (`image_caption`・`image_ocr`・`metadata`) にし、選ぶ文字を「1. 画像キャプション」にした。
- **プレビューの情報と顔のメニュー** (`explorer.mjs`): 情報の欄は `counted` の顔だけを出す。模擬の顔に `counted: true` を足した。

この直しで、`ph-cluster` (まとまりの 2 枚)・`ph-search-menus` (後ろの結果が 6 枚)・`ex-sidebar-photo` (新しいコード) の撮るものも変わった。

## 確かめたこと

- 6 場面とも ERROR なしで撮れ、画像はそれぞれの台本の説明どおりだった。
- 写真の台本 9 件 (`makeRoutes` を使う) が通った。
- 場所の模擬は、バックエンドがもう送らない `display_label`・`labels` を残している (フロントは任意の項目として読む。場面は「東京駅」で選ぶので影響しない)。
