# ai-chat の方針の残りのうち、戻した先で要るもの (2026-11-20)

> **2026-11-24 に done へ** (`open-docs-cleanup-2026-11-24.md`、利用者の指示「今の状態が正しい・必要なものだけ・利用者の操作が要るものだけ残す」): LC-2 はコードで確かめた (ターンの道具の結果は `transcript_append` に入り、次のターンに渡る)。LC-3〜LC-8 は行わない (今の形が正しい。束の概念は無い)。LC-1・LC-9・LC-11 と `UI_KIT_ASSETS_TOKEN` は利用者の操作なので `user-actions-2026-11-24.md` の U6・U12・U13 へ。


元: [ai-chat-move-back-2026-11-20.md](ai-chat-move-back-2026-11-20.md) の判断 J15。ai-chat のリポジトリの `docs/AI/plan/open/` の 6 件と `research/open/` の 1 件を読み、戻した先 (このリポジトリ) で要るものだけを写した。ai-chat の側は、各文書の先頭に「行わない (廃止)」と書いて `done/` へ移した。

✅ は、直して検証が通ってから付ける (先書きしない)。コードの場所は戻した先のもの (`apps/backend-rs/src/ai_chat/turns/`・`apps/backend-rs/chat/harness/`・`apps/frontend-web/src/chat/`)。

## 進捗表

| 番号 | 内容 (ai-chat の何から) | 先に要る | 状態 |
| --- | --- | --- | --- |
| LC-1 | **失敗した会話の確認と実機での見直し** (G0)。`ai_chat_messages.tool_trace` と、モデルへ送った `messages` を 1〜2 本取り、[generated-files-model-result-2026-11-16.md](../../research/done/generated-files-model-result-2026-11-16.md) の見立て (結果の文・画像が見えない・途中の失敗・`chat:<id>` を見失う) のどれに当たったかを調査に追記する。実機で曲と画像を作らせて、繰り返しが減ったかを見る | dev (C13) | ☐ |
| LC-2 | **前のターンの道具の結果 (`role: tool`) が次のターンの `messages` に入るか** (G7)。いまは同じプロセスで、各ターンの `transcript_append` を `transcript` に保存して足す作りなので、コードで確かめるだけで足りるはず。入っていなければ直す | なし | ☐ |
| LC-3 | **本文の `![](chat:<id>)`・`[名前](chat:<id>)` を添付の URL に置き換える** (G8)。`id` は英数・`-`・`_` だけ、置き換えたあとの URL は `isChatImageSrc` を通るものだけ (SC-52・SC-53。読み込みの方針は広げない)。サニタイズより前の段で行い、`chat:` のままの `href`・`src` は今までどおり落とす。会話の URL は C5 で `/ai/chat/sessions/:session_id/attachments/:id` になったので、会話 id を取る `attachmentUrl` を使う。LC-1 で `chat:<id>` を本文に書いて困る会話が見つからなければ、行わないと決めて `done/` へ | LC-1 | ☐ |
| LC-4 | **動画・音楽・3D の待ちの間、同じトークンの他の会話も待たされる** (NB-1)。AI-Router はジョブを待ちの間も `concurrency` に数える (`429 too_many_running`) ので、呼び出しの場所 (`places`) をジョブが終わるまで持つ。直すなら、長いジョブだけ別に数える。C8 で `services/router_jobs.rs` に 1 本化したので、その作りで同じことが起きるかを見てから決める。確認のカードの `caution` に「作る間、同じトークンの他の会話も待たされることがあります」と書く手当ては済み | なし (設計の判断が先) | ☐ |
| LC-5 | **`create_job` の応答待ちの最中に停止が来ると、AI-Router 側のジョブが消されない小さい窓** (NB-7)。ジョブは AI-Router の期限で消えるが、その間 GPU を使う。LC-4 と同じ作りなので一緒に見る。AI-Router v0.6.0 の「ジョブは 1 本の要求の中で流す」で、窓が残っているかを確かめる | LC-4 | ☐ |
| LC-6 | **`speak` の声の探し方と文字数の上限** (NB-3・NB-4)。モデルは声の id を知らない (`/v1/engines` の `tts.voices` を読んでいない。VOICEVOX と COEIROINK で 100 件超)。声の一覧を道具の説明か引数に出すか、選択の画面を足す。`text` の上限は今 1,000 字、AI-Router は 4,096 字まで受ける (ai-features.md の読み上げの上限と合わせるか決める) | なし (出し方の判断が先) | ☐ |
| LC-7 | **3D の出力 (glb・obj) を会話の中で回して見る** (NB-5)。いまは `Document` + `mime` のファイルのカード。ファイルのプレビューにある 3D のビューアを、チャットの中で使えるかを見る | なし | ☐ |
| LC-8 | **`generate_3d` の `mc_resolution` と動画の `frames` の上限** (NB-8)。文書の 320 で固定で、行の `max_mc_resolution` がそれより小さいと AI-Router が `invalid_params` で断る。承認の前に AI-Router に何も頼まない方針との兼ね合い | なし | ☐ |
| LC-9 | **チャットの画面の、他の環境での確認** (UL-1〜3・9)。iOS・タッチ (ページのスクロールのロック・キーボードでのドロワーの高さ・ダブルタップ)、Firefox・Safari (`focusout` の `document.hasFocus()` の順序は Chrome 139 でだけ確認・`scrollbar-gutter`)、dev での実画面。ai-chat の `examples/` の比較の道具は戻していないので、全面比較はしない | 実機・ブラウザ・dev (C13) | ☐ |
| LC-10 | **ai-chat の `docs/chat-harness.md` を戻すか決める** (HD-1・HD-2)。ループ・MCP・`http_request`・エージェントの道具・`tool_search` の説明で、書いてある数字や名前をコードと突き合わせていない (移したときの子の報告)。戻すなら `docs/` に置き、節ごとにコード (`apps/backend-rs/chat/harness/`) と確かめる。戻さないなら、AI_Chat.md の「ターンのエンジンが持つもの」に要点だけ足して、行わないと決める。ai-chat のリポジトリはアーカイブされるので、決める前に写しを取る | なし | ✅ (prs/ai-chat-move-back-c11-2026-11-20.md の 7。`chat-harness.md` を `docs/` に写し、設定名・パス・ブラウザ・MCP を今の形に直した。数字の突き合わせは文書の冒頭に書いた分だけ。`chat-protocol.md`・`setup.md`・`chat-ui-theming.md` は写さない) |
| LC-11 | **(2026-11-21 追記: 観点 VC-1 の前提だった「RAG-System のインストーラが家・取り合いの置き場・nft の規則をまだ作らない」は C11b で解消した (ai-chat-move-back-c11b-2026-11-21.md)。網のある変換器 (yt-dlp) の `/run` の覆いも同じ C11b で戻した。dev での実機の確認は残る)** 安全の最終再点検 (V1) で、チャットの側から見る観点** (VC-1・VC-3・VC-4)。V1 は利用者が頼むまで自動で起こさない。観点は次のとおり。VC-1: MCP の閉じ込め (stdio のサーバーごとの uid・家の持ち主・ネットワーク・seccomp・rlimit・cgroup と、落ちたあとの残りの掃除)。**HTTP・SSE の MCP は、MCP のライブラリのクライアントが `reqwest::Client::new()` (環境の proxy を読み、リダイレクトを追う) で呼ぶ**。RAG-System の `common::http::Clients` の規約に合わせて、これを直すかを含める。VC-3: 確認のカードの経路 (見せる引数と動く引数が同じ整形後の値か・「常に許可」の鍵 `<道具>:<scope>` が広がらないか・MCP の結果が `confirm_reads` の行でも読み取りのカードにならないか)。VC-4: 承認なしに GPU を動かせないこと (`generate_video` は承認の前に AI-Router へ何も頼まない。ほかのジョブの道具も承認・同時実行の枠を経ること。LC-5 の窓) | 利用者の指示 | ☐ |

## 持ってこなかったもの

| ai-chat の項目 | 理由 |
| --- | --- |
| NB-2 (`chat-sdk-ts` の `reconnect` が約 8 秒で諦める) | SDK を戻さない (J1)。画面の再接続は backend が出来事を覚えていて最初から流す |
| NB-6 (`ChatMedia::job` に保存前の検査の口) | C8 で `lend`・`run_job`・`fetch` を `services/router_jobs.rs` の 1 つにまとめた |
| UL-4・UL-5 (`examples/baseline`・`check:example`)・UL-8 (Python SDK) | 戻していない |
| UL-6・UL-7 (`hashed-locks.py check`・`shellcheck`) | RAG-System の CI が流す (`check-shell.sh`) |
| VC-2 (`ai-chat-client` の上限) | クライアントが無くなった (J1) |
| `yue2-music-backends-2026-10-29.md` | RAG-System の同名の plan の写しの写し。生きた方針はこちらにある |
| 実エンジン (別の機械の VOICEVOX・TripoSR ほか) を見て直す作業 | 2026-11-15 に利用者の指示で計画から削除済み。必要になったとき、利用者が改めて指示する |

## 利用者にしかできないこと

- GitHub の秘密 `UI_KIT_ASSETS_TOKEN` を消す (どのリポジトリも参照しなくなった)。
