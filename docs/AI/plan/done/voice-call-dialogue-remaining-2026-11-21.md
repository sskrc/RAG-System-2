# 通話の対話モード: 残り (2026-11-21)

> **2026-11-24 に done へ** (`open-docs-cleanup-2026-11-24.md`、利用者の指示「今の状態が正しい・必要なものだけ・利用者の操作が要るものだけ残す」): 7d は行わない (今の形が正しい)。7b・7c の残りは利用者の操作 (マイク・本物の haru-server) なので `user-actions-2026-11-24.md` の U8 へ。


元の方針 [voice-call-dialogue-2026-11-21.md](../done/voice-call-dialogue-2026-11-21.md) から、段 7 を分けた。済んだ部分の記録は [prs/voice-call-dialogue-2026-11-21.md](../../prs/voice-call-dialogue-2026-11-21.md)。

| # | 段 | 状態 |
| --- | --- | --- |
| 7a | AI-Router の Release (v0.7.0 の見込み。`dialogue` の呼び手の API を持つ版) を `ai-router-assets.manifest.json` に `assets-dist.py pin` で固定し、`vendor/` の `ai-router-crates` の実物で `Cargo.lock` を作り直す。取る側 (ここ) を先に替えてから AI-Router を入れ替える | ✅ 2026-11-21 `76d8ff26` (`ai-router-v0-7-0-adoption-2026-11-21.md`) |
| 7b | dev の通しの確認: AI-Router の `--mock` の haru-server (無音か 220 Hz) で、順番待ち → 読み込み → 通話 → 終了 → 会話に答えが残る。マイクの許可・24 kHz の AudioContext・echoCancellation の効き (Chrome と Firefox)・スマホ | ⬜ |
| 7c | 実際の haru-server (GPU の機械) との通し。無音 15 秒の `end` (idle)・長さの上限・他の人が使っているときの `busy` の言葉 | 一部: 2026-11-21 に demo の WebSocket から本物の haru-server (V100・声 toshisyun) と通話し、ready 1.1 秒・枠 45 に 46・文字「こんばんは ルティンです。」・会話に `row_id=dialogue` の答えが残る・会話を消せる、を確かめた (`voice-call-dialogue-e2e-2026-11-21.md`)。無音 15 秒・長さの上限・`busy` の言葉は ⬜ |
| 7d | 利用者の表示名を `other_name` に渡すか (J8)。必要なら表示名を引く道を作ってから | ⬜ |
