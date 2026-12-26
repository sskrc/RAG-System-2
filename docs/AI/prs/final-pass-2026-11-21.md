# 仕上げの確認 (2026-11-21)

ai-chat を RAG-System に戻した C1〜C13b のあと、対象を絞った試験しか流していなかったので、全体を 1 回確かめた。方針は ai-chat-move-back-2026-11-20.md。

## 直したもの

| 何 | どこ |
| --- | --- |
| ログインしていない構成 (無認証のオペレーター) では、`browser_*` の 7 つの道具をモデルに出さない。WISP の口がそこでは閉じていて (browser-b1a-2026-11-20.md)、出せば必ず失敗するため。呼ばれた場合 (出したあとに構成が変わった場合) も、道具の中で「ログインしていない構成では使えません」と返す。試験 `the_browser_tools_are_not_offered_without_a_sign_in` | `apps/backend-rs/src/ai_chat/fs_host.rs`・`browser_host.rs` |
| `chatHostPieces.test.tsx` が落ちていた。C5 で `saveAttachment` に会話の id (3 つ目の引数) を足したのに、試験の期待が 2 引数のままだった | `apps/frontend-web/src/chat/__tests__/chatHostPieces.test.tsx` |
| `check-settings-registry.sh` (f) が落ちていた。`docs/chat-harness.md` が、コードにもう無い `AI_YTDLP_ALLOW_PRIVATE_URLS` を案内していた。文を「この検査を飛ばす設定はありません」に | `docs/chat-harness.md` |

## 確かめた結果

- `cargo test --workspace --lib -j2`: 全部通った (fs 1,519 ほか、落ちなし)。
- 画面 (dev のコンテナ): `tsc -p tsconfig.app.json --noEmit` 0 件。`vitest run src/chat` は 872 本中 871 が通り、残り 1 本 (上の `chatHostPieces`) を直して通した。
- `check-settings-registry.sh`: LC_ALL=C で全部 OK (環境の locale では `comm` が並びの警告を出す。検査の結果は変わらない)。
- `check-doc-links.py`: 4 件の切れ。どれも前からのもの (README の lfm3 の文書・FM の 3 文書が `plan/open/fm-music-viewer-2026-11-14.md` を指す。その文書は 3b89e883 で done へ移り、リンクが追いついていない)。今回は触っていない。

## dev で確かめた音声 (利用者の指示 1.5)

- 読み上げ: example-ai-router の読み上げの行は **kokoro** (と COEIROINK の声)。VOICEVOX も `/tts/stream` を持つ tts-wrapper も無い。`POST /api/fs/ai/speech` は最初のバイトと全体がほぼ同じ (63 字 0.214 秒/0.216 秒、480 字 0.66 秒/0.70 秒) で、流れてはいない (1 片で返る道に落ちている)。ストリーミングは dev では見られない。
- 声の入力: 16 kHz モノの WAV (約 30 秒) を `POST /api/fs/ai/chat/transcribe` に送ると、`done` より前に `delta` が 5 回来た (最初は whisper の読み込みで 26 秒、あとは 0.9〜1.5 秒の間)。窓ごとの逐次は動いている。

## FM の束 (dev と demo)

`engines.json` は束の中に無い (束の目録は `/libs/fm-audio/bundle.json`)。dev は ymfm-probe・pmd・fmp・kss・mdx・syx・muc・gme の 8 つを配る。**vgm と furnace は無い** (`apps/fm-audio/engines.json` には行がある。Release が無く、束はまだそれを含まない)。demo は `/libs/fm-audio/` 自体が無く (`/var/lib/rag-system/frontend/current/libs` に fm-audio が無い。要求は SPA の HTML に落ちる)、FM の形式はどれも鳴らない。vgm・furnace・demo の束は FM の Release (fm-music-viewer-remaining-2026-11-15.md) が出てからになる。

## 未確認

- 実ブラウザでの端から端までの通し (本物の fs と gecko.js と claim/answer)。認証ありの fs を手元で立て、localhost の安全なコンテキストから 1 回通す作業は、重いので行っていない。dev・demo は無認証・平文 HTTP で WISP が使えず、通せない (browser-b1b-2026-11-20.md の「未」のまま)。

## 文書の整理

research を done へ: RAG-System は ai-chat-move-back-inventory・chat-file-isolation-and-media-tools・firefox-wasm-client-browser・firefox-wasm-spike (出てきた修正は C1〜C13b と B0〜B1b で全部入った。ai-chat-move-back の方針は C14 (利用者への知らせ) が残るので open のまま)。AI-Router は ai-router-file-holding・streaming-audio-and-wait-status・admin-ui-usability (plan と prs は済み)。
