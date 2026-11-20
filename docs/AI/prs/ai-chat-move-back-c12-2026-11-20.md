# ai-chat を戻す 段 C12: 文書 (2026-11-20)

方針: [ai-chat-move-back-2026-11-20.md](../plan/open/ai-chat-move-back-2026-11-20.md) の段 C12 と判断 J15。

## 変えたこと

- `CLAUDE.md` の「AI との境目」: RAG-System はモデルと GPU の順番待ちを持たず AI-Router に頼む。チャットのターンのループ・道具・MCP・外部 API の接続は中にある。取り込む資産は `ai-router-assets.manifest.json` (`v0.6.0`) だけ。インストーラは AI (モデル) を入れないが、`run_code` の仲立ち・gVisor・像と yt-dlp は入れる。
- `docs/AI_Chat.md`: 冒頭の節を「ターンのエンジンが持つもの」と「ターンの流れ」に書き直した (別のサーバー・短いトークン・`ai_chat_url`・トークンごとの方針・接続が切れたときの読み直しを外し、クレートと画面の置き場・状態の表・外部 API の接続・待ちの状態・会話ごとのファイルの照合を足した)。ほかの「チャットサーバー」「ai-chat」「`@sskrc/chat-ui`」の語もエンジンとソースの場所に直した。
- `docs/ai-features.md`: 冒頭・分担の表・「チャットサーバーへの接続」の節 (`AI_CHAT_URL` ほか) を消し、AI チャットの節を直した。`ai-chat-assets.manifest.json` へのリンクを外した。
- `docs/setup.md`: 「チャットサーバーにつなぐ」を「チャットとコードの実行」に替えた。設定の一覧・manifest の記述・`constants.json` の説明を直した。
- `docs/architecture.md`・`docs/assets-distribution.md`・`README.md`: ai-chat の行・図・`@sskrc/chat-*` の記述を外した。
- ai-chat の残り (J15): 6 件の plan を読み、戻した先で要るものを [ai-chat-leftovers-2026-11-20.md](../plan/open/ai-chat-leftovers-2026-11-20.md) (LC-1〜LC-11) にした。research の `generated-files-model-result-2026-11-16.md` は写して `research/open/` に置いた。ai-chat の側は、全部の先頭に「行わない」と書いて `plan/done/`・`research/done/` へ移し (コミット `1e2797b`)、push した。アーカイブ・Release・コンテナの撤去はしていない (C14)。

## 検証

- `scripts/check-doc-links.py`: ai-features.md の落ちは消えた。残る 4 件 (`lfm3-on-linux`・`fm-music-viewer-2026-11-14` の 3 つ) は FM 音源の文書で、この段のものではない。
- `scripts/check-settings-registry.sh`: (f) 文書の設定名は通る。(e) の `AI_CHAT_BROWSER` が `backend.env` に無いのは B1b の分 (`core/src/settings.rs`)。

## 残り

- `docs/chat-harness.md` を戻すかは LC-10。
- `docs/AI/README.md` の索引と、過去の `prs/` の記述は直していない (当時の記録なので)。
