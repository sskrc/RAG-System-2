# チャットの通信の差し込み口 `ChatTransport` (段 F3、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/open/ai-router-2026-11-01.md) の F3。F1 ([chat-host-2026-11-01.md](chat-host-2026-11-01.md))・F2 ([chat-styles-in-component-2026-11-01.md](chat-styles-in-component-2026-11-01.md)) の続き。

## 何が問題だったか

`components/AIChat/` は、サーバーの URL をアプリの道 (`lib/api` の `routes`・`apiUrl`・`apiClient`・`apiFetch`) で直接組んで呼んでいた。会話の一覧と操作・ターンの開始と流れ・つなぎ直し・停止・カードの実行・添付・録音・好み・状態・音声。`lib/api` を読むファイルは 15 あった。

チャットをほかのアプリ (AI-Router の画面、自前のサーバーを持つアプリ) に組み込むには、チャットが「どの URL を叩くか」を知らない形にしておく必要がある。

## 変えたもの

| 何 | どこ |
| --- | --- |
| `ChatTransport` の型と文脈 (`ChatTransportContext`・`useChatTransport`)。会話の一覧と操作 (`listSessions`・`createSession`・`fetchSession`・`fetchMessageDetails`・`patchSession`・`deleteSession`・`searchSessions`・`truncateSession`)、ターン (`startTurn`・`followTurn`・`stopTurn`・`reportActivity`)、カードの実行 (`executeOperation`)、添付とファイル (`attachmentUrl`・`fileUrl`・`readUrl`・`saveAttachment`・`deleteCameraWords`・`uploadMedia`・`uploadStatus`・`transcribe`・`fileRecord`)、好みと状態 (`getPreferences`・`setCustomInstructions`・`fetchStatus`)、音声 (`speech`)。メソッドと値だけで、フックと `this` は使わない | `AIChat/chatTransport.ts` |
| 失敗の形 `ChatTransportError` (`status`・`code`・`detail`・`canceled`) と、チャットが失敗を読む関数 (`chatErrorStatus`・`chatErrorMessage`・`isChatAbort`)。前は `ApiError` を `lib/api` から読んでいた | 同上 |
| RAG-System の実装 `ragChatTransport`。今の `routes` の道とアプリの client をそのまま使い、`ApiError` を `ChatTransportError` に直して投げる。`RagSystemChat` が `ChatHost` と並べて文脈に置く | `RagSystemChat/ragChatTransport.ts`・`RagSystemChat.tsx` |
| `chatSessionsApi.ts` から通信を抜いた。会話の行の形 (`ChatSessionSummary` ほか) と、それを画面の `Message` にする `hydrateStoredMessage(s)`・`restoreAbridgedTrace`・失敗の判別 (`isTurnInProgress`・`isChatBusy`) は残し、通信が要る `stopChatTurn`・`waitForTurnToEnd`・`fetchUserMessageSeq`・`fetchAttachmentText`・`fetchAttachmentDataUrl` は transport を最初の引数に受ける | `AIChat/chatSessionsApi.ts` |
| URL を作っていた純関数は、URL の作り方を引数で受ける。`hydrateStoredMessages(…, attachmentUrl)`・`sentAttachments(…, attachmentUrl)`・`serverFileId(…, attachmentUrl)`・`jobOutputAttachments(…, fileUrl)`・`resolvePresentedFileInode(transport, uuid)` | `chatAttachments.ts`・`chatMessages.ts` |
| 「チャットが自分で描く絵」の判定 `isChatImageSrc` は、チャットの添付の道を `attachmentUrl('_')` から知る。判定と `attachmentUrl` を 1 つにしたものが `ChatPictures` (`chatPictures(attachmentUrl)`・`useChatPictures()`)。Markdown の `allowImageSrc` に渡す `mayLoad` は、transport が同じ間は同じ関数 (メモ化された描画を壊さない)。`drawnSearchImages`・`isPlainLine`・`foldRuns` が `ChatPictures` を受ける | `chatImagePolicy.ts`・`traceTimeline.ts` |
| 音声: `useSpeech(source = ragSpeech)`。`SpeechSource` は「エンジンに聞く関数」と「鳴らす player 1 つ」。RAG-System の `ragSpeech` は今までの `fetchSpeechEngine` と共有の `speechPlayer` で、チャットの外の読み上げ (吹き替えなど) と同時に鳴らない決まりは変わらない。チャットは `transport.speech` を渡し、止めるのも `transport.speech.player` | `hooks/useSpeech.ts`・`useVoiceConversation.ts` |
| 使う側を transport 経由にした (`useChatThread`・`useChatSessions`・`useChatComposer`・`useChatAgentSettings`・`useOperationApprovals`・`useVoiceInput`・`useVoiceConversation`・`useSimulationHtml`・`useChatFilePreview`・`ChatSessionList`・`ChatInstructionsDialog`・`ChatScoreDialog`・`AttachmentActions`・`ToolTraceView`・`ChatMessage`・`AIChat`)。ターンの本文は `chatRequestBody` (JSON 文字列) をやめ、型のある `ChatTurnRequest` を渡して、JSON にするのは transport | |
| 番人 `chatHostBoundary.test.ts` に足した: `components/AIChat/` の中 (試験を含む) が `lib/api`・`lib/speech/speechApi` を import しない。`axios` を import しない。`fetch`・`XMLHttpRequest`・`EventSource`・`WebSocket`・`navigator.sendBeacon` を呼ばない・作らない (AST で見る。コメントや文字列の中は数えない) | `src/__tests__/` |
| 試験の道具: `fakeChatTransport` (呼べば拒む。URL は RAG-System と同じ形)。`WithChatHost` が host と並べて transport も渡す。通信の形 (URL・メソッド・ヘッダ・本文・失敗の読み替え・204 は `idle`) は `ragChatTransport.test.ts` に移した | `AIChat/__tests__/`・`RagSystemChat/__tests__/` |

## 判断

- **文脈 1 つ (`ChatHost`) に混ぜず、別の `ChatTransport` にした。** host は画面の部品 (ファイルのビューア・場所の選択) とアプリの状態で、transport はサーバーとの会話。チャットを AI-Router の画面に置くときは、host を持たず transport だけ差し替える形もあり得る。
- **失敗はチャットの型で読む。** `ApiError` を `lib/api` から読ませると、`lib/api` の import が残る。transport の側で 1 回だけ直す (`chatTransportError`)。`ApiError` 以外 (中断の `AbortError` や不意の例外) はそのまま通す。`isChatAbort` は両方を中断と読む。
- **URL は transport の値 (`attachmentUrl`・`fileUrl`)、中身を読むのは `readUrl`。** `ChatAttachment.previewUrl` は `<img src>` や `<a href>` にそのまま入る文字列で、チャットの外へは出ない (job の出力は `fileUrl`、会話の添付は `attachmentUrl`)。スコアのダイアログと、編集で添付を取り戻す所は `readUrl` で読む。
- **`stopTurn` は拒むだけにし、「404 は止めるものが無かっただけ」の読みはチャットの `stopChatTurn` に残した。** 前と同じ挙動 (404 以外は `console.warn`)。
- **音声の player は transport に持たせた。** チャットだけの player を作ると、チャットの読み上げと吹き替えが同時に鳴る。`SpeechSource` は `useSpeech` の引数にもなるので、チャットの外の使い手は何も変わらない。
- 画面の文言と見た目は変えていない。

## 試験

- `tsc -p tsconfig.app.json --noEmit`: 0 件。ESLint (`AIChat`・`RagSystemChat`・`hooks/useSpeech.ts`・番人・`Markdown/__tests__`): 0 件。
- vitest 全件: 2,243 件のうち 3 件が落ちる。`styleConventions.test.ts` の `Photos/PersonDetailView.tsx:243,254,262` (前から。範囲外) と、負荷の下で時間切れになる `mermaidFrame`・`netronSinks` (単独で流すと通る)。
- 新規・直した試験: `chatHostBoundary` に 2 件 (`lib/api`・`axios`・`fetch` を使わない、リクエストを見つける試験)、`ragChatTransport.test.ts` 7 件 (道・ヘッダ・本文・`idle`・失敗の読み替え・中断)、`chatSessionsApi.test.ts` (`stopChatTurn`・`waitForTurnToEnd`・判別を transport の形に)。`useChatAgentSettings`・`ChatInstructionsDialog`・`SimulationCard` は、`lib/api` やモジュールの mock をやめ、`fakeChatTransport` を渡す形にした。`Markdown/__tests__` の 2 つは `chatPictures(ragChatTransport.attachmentUrl)` を使う。
- 画面の前後比較: 下の「画面」。

## 画面

前は着手時の HEAD (e42b1be8)、後は作業ツリーを `e2e/build.sh` で作り、チャットの場面 19 件 (`ch-*`、スマホの幅 6 件を含む) を暗い・明るいで撮って (38 組) `compare.mjs` で比べた。

- 要素の数は 38 組とも同じ。差は `ch-embedded`・`ch-embedded-drawer`・`ch-question-mobile` の 6 組の `ui-oscroll-thumb` (オーバーレイのスクロールバーの位置、0.4px 以内) だけで、F1・F2 でも同じ揺れが出た。ほかの 32 組は差 0。
- 振る舞いの台本 `checks.mjs … chat` は、全部通る。ただし全件の 1 回目に `give-back` (行が 4 になった) と `model-menu-escape-in-preview` (プレビューが開かなかった) が落ちた。どちらも、後の版だけを単独で流すと通り (`give-back` は 2 回とも行 2、`model-menu-escape-in-preview` も)、前の版でも同じ 2 つが単独で通る。全件を続けて流したときの揺れで、変更の差ではない (F2 の報告では `give-back` は着手時の HEAD でも落ちていた)。`checks/preview.mjs` の `text-saves-from-chat`・`chat-preview-back` も通る。

## 範囲外で気づいたこと

- `useJobRows` が `services/UserJobService` から `isActiveState` (1 行の判定) を import している。そのファイルは `lib/api` で通信する関数も持つので、`AIChat/` が `services/` を読む形は残っている。番人には入れていない (`isActiveState` を型の側へ移す小さな直しで済むが、F3 の範囲の外)。
- `styleConventions.test.ts` の `PersonDetailView` の 3 か所 (F1・F2 の報告と同じ)。e2e の `give-back` (F2 の報告と同じ)。

## 次に

- F4 (汎用のカード)・F5 (束をモデルのメニューに) は、この `ChatTransport` の上で進められる。F6 (パッケージ) では、`ChatHost`・`ChatTransport`・`chatTheme` を入口の props にする。
