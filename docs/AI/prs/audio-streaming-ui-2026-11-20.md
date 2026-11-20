# 音声のストリーミング 段 C10 (2026-11-20)

方針: [ai-chat-move-back-2026-11-20.md](../plan/open/ai-chat-move-back-2026-11-20.md) の判断 J13 と段 C10。AI-Router 側: `audio-streaming-client-2026-11-20.md` (client の `speech_stream`・`transcribe_stream`)。前の段: [wait-status-display-2026-11-20.md](wait-status-display-2026-11-20.md)。

## 読み上げ (サーバー → 画面へ、届いた順に鳴らす)

- `services::speech::Speech::speak_stream` (旧 `speak`)。AI-Router の `POST /v1/audio/speech` に `stream: true` を付けて受け、**WAV の頭 (`data` の始まり) が見えるまで貯め**、見えたら 16 bit PCM の WAV かを確かめてから流し始める。そのため、断り (本文・速さ・声・AI-Router の断り・WAV でない音) は、これまでと同じ状態 (HTTP の status) のまま、音の前に返る。音が出始めたあとの切れは、本文が途中で切れた形になる。
- 1 回だけの引き返し: `tts-wrapper` の wrapper が `/tts/stream` を持たないと、`stream:true` の要求だけが `502` になる (tts-wrapper.md)。その `502` のときだけ、`stream` なしでもう 1 回頼み、1 片で返す。ほかのエンジン (kokoro など) は終わってから 1 つの塊で届くので、そのまま 1 片。
- 音の片 (AI-Router のネットワークの片) は **届いたらすぐ流す** (次の片を待って 1 片ためておく作りは、文の終わりの音が次の文の頭まで遅れて、語の途中に隙間が出るのでやめた)。利用者ごとの同時 1 本は、AI-Router の音が終わるまで持ち、**本文が終わる (送り手を落とす) 前に放す** (画面は、この片の本文が終わった瞬間に次の片を頼むので、放すのが遅いと 429)。切断 (`tx.closed()`) でも放す。合計は `SPEECH_MAX_BYTES` で数え、超えたら切る。
- `POST /api/fs/ai/speech` は `Body::from_stream` で返す (`Cache-Control: no-store`・`X-Accel-Buffering: no`)。Caddy の `encode` は既定で `audio/wav` を圧縮しない (対象は text/* ほか) ので、貯めない。
- WAV の頭を見る `wav::head` は、どう切れて届いても (1 バイトずつでも) 頭を見つけ、長さが `0xFFFFFFFF` でも通す。

画面 (`apps/frontend-web/src/lib/speech/`、実際に鳴るのはこの複製。`chat/ui/speech/` のは別の移植の残りで、`unsupportedTransport` 用):

- `wavStream.ts`: 純粋な WAV の読み手。頭を見つけ、半端な 1 バイトや 1 フレームの途中を次の片へ持ち越し、実際の長さがあればそこで止める (後ろの chunk は音ではない)。16 bit PCM の 1〜2 チャンネル以外は断る。
- `pcmStream.ts`: 読み手 + Web Audio。`AudioBufferSourceNode` を共有の時計 (`next`) の上に隙間なく並べる (開発環境は平文 HTTP で secure context でないので、AudioWorklet は使えない)。最初の音は 0.15 秒たまってから、あとは 0.1 秒ごと。`ready()` は読み上げを頼んだクリックの中で同期に呼び、`AudioContext` を `resume` し、**時計を 0 に戻す** (音を丸ごと返すエンジンは、止めた読み上げが数十秒先まで予約していることがあり、次の読み上げがその後ろに並んでしまう。試験あり)。
- `audioPlayer.ts`: 片ごとの先読みは保った。ストリームのときは、**次の片の要求は、この片のバイトが全部届いたとき** (鳴り終わったときではない)。`PlayerDeps.stream` が無い・`ready()` が偽 (Web Audio が無い) ときは、これまでどおり Blob にして `Audio` で鳴らす。
- `ragSpeech.ts` は `openSpeechStream` (`apiFetch` の POST。断りは `SpeechError`) をつなぐ。

## 声の入力 (部分結果を入力欄に)

- `ai_chat::voice::transcribe_stream` (旧 `transcribe_voice`)。録音は **16 kHz モノの PCM WAV** に切る (旧は FLAC。AI-Router が窓ごとに聞くのは 16 kHz モノの PCM WAV だけで、15 秒以上のとき。FLAC では全部が終わりにまとめて来る)。**15 秒より短い録音は、これまでどおり終わりに 1 つの `Delta`** (声の入力は 60 秒まで)。コア側は `extract_audio_wav_for_transcription` を足した。
- 録音の WAV の頭: ffmpeg の出力は fd (通常のファイル) で、`fd:` は seek できるので、頭の長さの欄は実際の長さが入る (`pipe:` だと `0xFFFFFFFF`。手元の ffmpeg で両方を見た)。AI-Router の窓ごとの聞き取りは頭で WAV と見分けるので、そのまま通る。
- 断りは最初の出来事の前に status で返す (制限・AI-Router の断りは最初の 1 件の `Err` として引く)。そのあと、1 利用者 1 録音のロックは文字が終わるまで持つ (タスクがロックを持つ)。
- `POST /api/fs/ai/chat/transcribe` は server-sent events: `delta` `{text}`・`done` `{text, language}`・`error` `{message}` (`X-Accel-Buffering: no`)。チャットのターンの SSE と同じ道具 (axum `Sse`) で、画面は `Accept: text/event-stream` を付ける (Caddy の `@not_sse` が圧縮を外す)。
- 画面: `chat/voiceStream.ts` (SSE の読み手。どう切れても、CRLF でも、1 バイトずつでも) と `ChatTransport.transcribe(recording, filename, signal, onWords)`。`useVoiceInput` は聞こえた分を足していき (`appendHeard`: 日本語は空白なし)、`onHeard` で入力欄に出す。入力欄 (`useChatComposer`) は `heard` を別に持ち、打った文字の後ろに見せる。**全部が来たら置き換え、失敗・中止では取り戻す。入力欄を打ち始めたら、その時点で見えている分も打った文字になる** (二重に足さない)。会話モードの声 (`useVoiceConversation`) は `done` だけを使う。

## 同じコミットに入った C9 の取りこぼし

- `withoutWait` (`chatStreamEvents.ts`): 言葉が来たら待ちの段を消す (`inference` が来なかった待ちのラベルが残らない)。
- 高解像度化のジョブ: 成果物を全部 1 つのパスに写していたのを、先頭 (`head.index == 0`) だけにした。
- `media_transcript` の ffmpeg の上限を保持者の空きから外した (作業場所は切り出しの置き場だけ。空きが 0 の保持者でも文字起こしできる)。
- e2e (`checks/chat.mjs`) の camera-words の模擬 URL を会話つきに。

## 変えなかったこと (理由)

- チャットの道具 `speak` (`ai_chat/turns/speak.rs`、結果はファイル) は `speech()` のまま。結果がファイルなので、途中の音を聞く人がいない (ディスクへ流しても、メモリが減るだけで、聞こえ始めは早くならない)。ストリームの WAV は長さの欄が `0xFFFFFFFF` で `checked_wav` が断り、保存する前に欄を直す必要も出るので、J13 の外とした。
- 索引の文字起こし (`rag_index_worker/whisper.rs`) は、方針どおり今のまま。

## 試験

- fs: `services::speech` (`a_reading_is_handed_on_in_the_pieces_it_is_made_in`・`an_engine_with_no_stream_is_read_whole_once`・`a_sound_that_is_not_a_wav_is_refused_and_one_that_breaks_off_ends_in_an_error`・`the_user_is_let_go_before_the_last_piece_is_handed_on`、`wav::head` の「どう切れても」)・`ai_chat::voice::the_words_are_handed_on_as_they_are_heard` (偽の AI-Router が SSE を窓ごとに返す。WAV で送ったこと・stream で頼んだこと・切れたときの言葉・あとでもう一度録音できること)。偽の AI-Router は ai-router の `audio_api.rs` の枠 (`event: transcript.text.delta` ほか) と、`tts-wrapper` の `0xFFFFFFFF` の頭と奇数長の片を真似た。
- vitest: `wavStream.test.ts` (1 バイトずつ・頭が割れる・半端なサンプル・実際の長さ・後ろの chunk・奇数 chunk・断り)・`pcmStream.test.ts` (偽の `AudioContext` で、時計の上の並び・隙間なし・足りるまで鳴らさない・次の片が前の片の続き・壊れた音・切れた音・止め)・`speech.test.ts` (ストリームの先読みの順・止め・失敗・Web Audio が無いときの引き返し)・`voiceStream.test.ts`・`composerDictation.test.tsx`・`voiceRecording.test.ts`。tsc・eslint は通る。

## 見られないこと

- **実機の VOICEVOX (`tts-wrapper`)**: dev に行が無い。偽の wrapper (`tts-wrapper` の取り決めどおり) でだけ。
- Web Audio の実音・ブラウザでの隙間: jsdom には `AudioContext` が無く、偽の文脈で見た (時計の並び・隙間の無さ・止め)。実機での聞こえ方は、親が dev に載せたあとに 1 回聞いてほしい。
- Whisper の窓ごとの逐次 (15 秒以上の録音): 偽の AI-Router が窓ごとに返すので、道は見たが、窓を切る側 (AI-Router の worker) は ai-router の prs にあるとおり模擬でしか見ていない。
