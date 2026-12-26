# 通話の対話モードの通し (2026-11-21)

方針: `voice-call-dialogue-remaining-2026-11-21.md` の 7a・7c。AI-Router の側は `dialogue-haru-2026-11-21.md`。

## したこと

- RAG-System `76d8ff26` (対話モード + AI-Router v0.7.0 の固定) を dev と demo に載せた。demo のインストーラは 1 回目に画面のビルドの途中で `lxc exec` の接続が切れて (close 1006) 止まり、2 回目で通った。
- そのあとで example-ai-router を v0.7.0 の木で入れ直し、`apply-config` でトークンの方針を当て直した (app のトークンに `dialogue`)。
- `haru-server` の行を足した: `http://192.0.2.14:8999`・グループ `V100` (同じ機械の V100 の行と VRAM の順番を共にするため)・`max_parallel` 1・`max_session_seconds` 1800。haru-server は利用者が GPU の機械で起動したもの (声 `toshisyun`)。

## 確かめたこと

- demo の `/api/fs/ai/status` が `dialogue: true`。
- Node の WebSocket で demo の `/api/fs/ai/chat/sessions/:sid/dialogue` に `start` を送り、300 Hz の音 12 枠と無音 33 枠を実時間で送って `end` で切った: `ready` まで 1.13 秒・モデルの枠 46 (枠 0 + 45、どれも 6,400 バイト)・文字「こんばんは ルティンです。」。会話には `row_id = dialogue` の答えとして残り、`DELETE` で会話を消せた。
- haru-server へ直に (AI-Router を通さず) つないだときも、`ready` 0.93 秒・実時間に遅れずに枠が返った。

## 確かめていないこと

- 本物のブラウザのマイク (許可・24 kHz の AudioContext・エコーの消え方・Firefox・スマホ)。dev は平文 HTTP なので、Chrome の「Insecure origins treated as secure」が要る。
- 無音 15 秒の `end` (idle)・長さの上限・ほかの人が使っているときの `busy` の言葉。
- demo は公開・無認証なので、誰でも V100 の Haru と話せる状態になった (利用者に確認する)。
