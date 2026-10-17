# チャットのモデルの切り替えが消えるのを直した (当座) (2026-10-16)

方針: [ai-liveness-polling-2026-10-16.md](../plan/done/ai-liveness-polling-2026-10-16.md) の段 1。
調査: [chat-model-switcher-missing-2026-10-16.md](../research/done/chat-model-switcher-missing-2026-10-16.md)。

## 何が変わったか

モデルの表の 1 行のサーバー (Bonsai2 @ P40) につながらないと、チャットのモデルの切り替えが消えていた。管理者への `/ai/status` は各サービスの調べを待ってから返し、つながらない行の調べは 2 秒で打ち切られる。フロントはこの呼び出しを同じ 2 秒で打ち切っていたので、応答はわずかに間に合わなかった。一覧が空になり、切り替えのメニューは描かれなかった。ダッシュボードも同じ時に打ち切り、動いている AI ワーカー・Qdrant・Ollama まで「停止」と出していた。

- `/ai/status` の待ちを 5 秒にし、チャットとダッシュボードは 1 つの定数 (`apps/frontend-web/src/services/aiStatus.ts` の `AI_STATUS_TIMEOUT_MS`) を使う。
- チャットは、読めなかったときに前に読めた一覧を捨てない (`useChatAgentSettings.ts`)。
- バックエンドのコメント (「ダッシュボードはこの呼び出しに 2 秒を与える」) を、いまの待ちに合わせた。

これは当座の直しである。応答しない行があると、メニューはページが出てから 2 秒後に出る。要求の中で調べるのをやめ、定期の調べの結果を読むようにするのは、同じ方針の段 2〜5 で行う。

## 番人とテスト

- `services/__tests__/aiStatus.test.ts`: `status_payload.rs` の打ち切り (いまは 2 秒) に 1 秒を足しても、`AI_STATUS_TIMEOUT_MS` を超えないこと。調べが並行であること (`tokio::join!`)。片方だけを変えると落ちる。
- `components/AIChat/__tests__/useChatAgentSettings.test.tsx`: 5 秒で待つこと。2 回目の読み込みが失敗しても、1 回目の行が残ること。

## 確認

dev の実画面で確かめた (P40 の行が止まったまま。GET だけを通し、WebSocket は止めた)。

- チャット: モデルのチップが出て、開くと 4 行 (gemma4:e4b @ gpu1・gemma4:e4b @ P40・Bonsai2 @ P40・Bonsai2 @ P40&GTX1070) が並ぶ。Escape でメニューが閉じ、焦点はチップへ戻る。見出しの副題は `ollama/gemma4:e4b`。
- 全画面のプレビューの Ctrl+L のチャット: 同じ 4 行が出て、Escape でメニューだけが閉じる。プレビューとチャットの面は開いたまま。
- ダッシュボード: 35 秒 (読み直し 2 回分) の間、`/ai/status` を一度も打ち切らなかった。
- 時間: 2 回目の読み込み (Vite の開発サーバーが温まったあと) で、ページは 1.2 秒、チップは 3.2 秒で出た。`/ai/status` は 2.01 秒かかっている。
