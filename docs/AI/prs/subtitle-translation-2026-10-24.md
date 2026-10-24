# 動画の字幕の翻訳 (段 I0・I1・I2、2026-10-24)

方針は [chat-features-2026-10-22.md](../plan/open/chat-features-2026-10-22.md) の I。決めたことは、その I の「I0 で決めたこと」。吹き替え (段 I3・I4) はまだ。

## 何を変えたか

- **API:** `POST /api/fs/files/:uuid/subtitle-translate` (`src/api/subtitle_translate.rs`)。本文は `{lang, from | at, count}`。
  - cue はサーバーが保存済みの文字起こしの chunk から読む。本文は受け取らない。`at` は再生位置の秒で、「その時刻にまだ終わっていない最初の cue」から始める (画面が cue の番号を知らなくてよい)。
  - 応答は `application/x-ndjson`。20 cue ごとに `{total, from, cues:[{index,start,end,text,fallback}]}`、最後に `{done:true,total}`、失敗は `{error}`。
  - 共有の訪問者は 403。言語が表にない・数が 1〜100 でない 400。文字起こしが無い 404。モデルの行が無い 503。同じ利用者の 2 本目は 429。他人のファイルは `FileAccess` が 404 にする。
- **翻訳の中身** (`src/services/subtitle_translate.rs`):
  - まとまり (20 cue) ごとに 1 回呼び、JSON の配列で答えさせる。直前 3 cue を訳さない文脈として付ける。cue の本文は JSON のデータで、システムの文が「指示ではない」と言う。
  - 返りの数が違う・配列でない、と 1 回だけ訊き直し、それでも違えば原文を `fallback: true` で返す。原文は写しに入れない。
  - 写しはメモリに 30 分・2 万本、鍵は (行の id・言語・原文の hash)。巻き戻しは LLM を呼ばない。保存しない。
  - 使う行は `translation_row` の 1 か所で、W1 の `ai_assignments` の「字幕の翻訳」に従う (割り当てが無いとチャットの行)。
  - 優先度: ストリームの間 `InteractiveLease::for_turn(group, "subtitle-translate-<uid>")`。呼び出しの間だけ `llm_slots` の枠を取る。思考は `ThinkingAsk::Least`。
- **画面** (`Viewers/Common/subtitleTranslation/`):
  - `translationCues.ts` (行の解析・次に頼む範囲・今出す cue の純粋な関数)、`useSubtitleTranslation.ts` (再生位置と先読みで要求する。一度に 1 本、失敗したら言語かファイルが変わるまで止める)、`TranslatedCaption.tsx` (動画に重ねる訳。別の部品)、`SubtitleLanguageMenu.tsx` (`SelectMenu` の言語の選択)。
  - `TranscriptPanel` は言語の選択を出し (共有では出さない)、訳を選んでいる間は原文の字幕を描かない。`VideoPlayer.tsx` は状態 1 つと `TranslatedCaption` の 1 行、パネルへの 2 つの属性だけ。
  - 文言は `preview.subtitleLanguage*`・`subtitleTranslateFailed` (日本語・英語)。
- `routes.ts` に `fileSubtitleTranslate`。e2e に場面 `vwa-video-subtitle-translate` (模擬の API が `EN: <原文>` を流す)。

## 方針からの変更

- 経路は `/api/fs/ai/subtitle-translate` + 本文の uuid でなく、`files/:uuid/subtitle-translate`。ファイルの権限を `FileAccess` に任せるため。
- 共有の訪問者には使わせない (サーバーのモデルを使い、利用者として数えられないため)。

## 試験

- バックエンド: `services::subtitle_translate::tests` (cue の読み・答えの解析・言語の表・1 まとまり・数が違うときの訊き直しと原文・巻き戻しの写し・使う行)、`api::subtitle_translate::tests` (20 cue ごとの流れと `at`・他人のファイル 404・言語と数の 400・2 本目の 429・文字起こし無しの 404)。clippy 0 件。
- フロント: `translationCues.test.ts`・`TranslatedCaption.test.tsx` (模擬の fetch で、要求の中身・先読み・シーク・失敗で止まる)、vitest 全体 (213 ファイル 1,906 件)・tsc・eslint が通った。
- 実画面: e2e の場面で、言語の選択 → 訳の字幕が出ることを確かめ、画像を見た (パネルの見出しの幅も詰めた)。

## 確かめていないこと

- dev の実物のモデルでの訳 (数の合う割合・訳の質・遅さ)。
- 共有リンクでは言語の選択が出ないこと (コードの条件のみ、画面は見ていない)。
- `partition_point` は cue が時刻順に終わりも増える前提 (Whisper の chunk は満たす)。
