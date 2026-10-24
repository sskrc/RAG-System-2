# 読み上げのフロント (段 F2、2026-10-24)

方針: [chat-features-2026-10-22.md](../plan/open/chat-features-2026-10-22.md) の F と段 F2。
バックエンドの `POST /api/fs/ai/speech`・`GET /api/fs/ai/speech/engine` (段 F1) を呼ぶ。

## 入ったもの

| 何 | どこ |
| --- | --- |
| 文章を読む単位に分ける: コードの囲み・インラインのコード・アドレス・タグ・Markdown の印を除き、文の終わりと行の終わりで切る。短い文は次へつなぎ、長い文は読点で切る (1 つ 200 字まで、全体 20,000 字まで) | `lib/speech/speechText.ts` |
| 合成と、エンジンの声・クレジットの取得。サーバーの断りを `SpeechError` (busy・unavailable・voice・failed) にする | `lib/speech/speechApi.ts` |
| **`AudioPlayer` (アプリに 1 つ、`speechPlayer`)**: 1 回の読み上げは単位の並び。前の単位が鳴っている間に次を作り、**同時に作る単位は 1 つ** (サーバーは利用者ごとに 1 本)。新しい読み上げは今のを止めるので、2 つが同時に鳴らない。誰の読み上げか (`owner`) と失敗の理由 (`failure`・`failedOwner`) を持つ | `lib/speech/audioPlayer.ts` |
| ブラウザごと・利用者ごとの設定 (声・自動で読む)。1 つの外部ストアなので、入力欄・声の選択・各メッセージのボタンが同じものを見る | `lib/speech/speechSettings.ts` |
| `useSpeech`: エンジンの有無と声 (1 分に 1 回だけ聞く)・設定・プレイヤーの状態・`speak`/`stop`。声は「選んだもの → 画面の言語の最初の声 → 最初の声」の順 | `hooks/useSpeech.ts` |
| `SpeakButton`: 「読み上げ」と、読んでいる間の「止める」。エンジンが無い・読む文が無いときは何も出さない。失敗はボタンの横に理由を出す | `components/common/SpeakButton.tsx` |
| チャット: 答えごとの読み上げのボタン (`ChatMessage` に 1 行)、入力欄の「自動で読む」の切り替えと声の選択 (`ChatComposer` に 1 行)、答えが終わったら自動で読む `useAutoSpeak` (`AIChat` に 1 行) | `components/AIChat/` の `ComposerSpeechControls.tsx`・`useAutoSpeak.ts` |
| 音声プロジェクトのプレビュー (F3・F4): 1 文ずつと「すべて読み上げ」 | `Viewers/Audio/VoiceProjectPreview.tsx` |
| ルート `aiSpeech`・`aiSpeechEngine`、日本語と英語の文言 (`speech.*`・`preview.voiceProject.readAll`) | `lib/api/routes.ts`・`locales/*/translation.json` |
| 音声プロジェクトの表の `th`・`td` を、自分のクラスで終わる選択子にした (CSS Modules の番人) | `VoiceProjectPreview.module.css` |

## 判断

- **答えを自動で読むのは、流れてくるのを見た答えだけ。** 会話を開いたときに過去の答えを読み始めない。新しい答えが流れ始めたら、チャットの読み上げを止める。会話を替える・チャットのタブが消えるときも止める。
- **読む単位のあいだの先読みは 1 つだけ。** 次の単位は、今の単位の音を受け取ってから作り始める (今の単位が鳴っている間に作る)。サーバーの「利用者ごとに同時 1 本」に当たらない。
- **自動再生の制限:** 自動で読むのは、利用者が送信した後なので、ブラウザの再生の許可の内側にある。それでも断られたら `play()` の失敗として「読み上げに失敗しました」を出す。
- **速さは 1.0 の固定。** 画面の欄は声の選択だけ (方針のとおり)。`speak` の `speed` は `Reading.speed` で持っているので、欄を足すときはここに渡す。
- **クレジットの表示は入っていない。** 方針の F1 の行 (「クレジットの表示」) にあるもので、エンジンの答えの `about.credits` は `useSpeech().engine` にある。設定画面の「クレジット」に出すのは、設定の画面の作業 (W2) とあわせて別の段で行う。

## 試験

- `speech.test.ts` 10 件: 読む文の取り出し (コード・アドレス・印・閉じない囲み・切り方・上限)、プレイヤー (次を先に作る・同時に作るのは 1 つ・もう 1 つ頼むと前が止まる・止める・失敗の理由と次の読み上げで消えること・単位が無い)。
- `speechSettings.test.ts`: 声の選び方、設定が利用者ごとで、変えると通知すること。
- `tsc`、ESLint (`controlNames`・`modalDialogs`・`clickables` を含む `theme`・`locales`・`lib`・`AIChat`・`Viewers` の vitest) が通る (時間の試験が負荷で揺れるのは既知で、単独では通る)。
- **実画面と実機は未確認:** e2e の模擬には読み上げのエンジンが無く、ボタンが出ない場合しか撮っていない。エンジン (Kokoro) が動く dev で、答えのボタン・自動で読む・声の選択・プレビューの読み上げ (音が出る、2 つが同時に鳴らない、止められる) を見る必要がある。
