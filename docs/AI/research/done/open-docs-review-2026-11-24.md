# open の調査と方針の見直し (2026-11-24)

> **2026-11-24 に done へ** (`open-docs-cleanup-2026-11-24.md`、利用者の指示「今の状態が正しい・必要なものだけ・利用者の操作が要るものだけ残す」): この調査から出た直しは `open-docs-cleanup-2026-11-24.md` で済んだか、行わないと決めた。


利用者の問い: `docs/AI` の research と plan を見て、行った方が良いことはあるか。
`research/open` 11 件・`plan/open` 15 件を読み、主な主張をコードと git で確かめた。事実だけを書く (直し方は書かない)。
「確かめた」はコード・git・`gh` で見たもの、「文書から」は文書の文だけによるもの。

## 1. 安全に関わるもの

- **SE-33 の置き換えに答えが無い。** `prs/ai-chat-move-back-c8-2026-11-20.md` の「SE-33 の置き換え (親が判断してほしい点)」:
  束の中の行を呼び手が名指せなくなり、「カードの結果はクリックで名指した行だけが受け取る」保証を、
  「ターンが名指すモデル (束も 1 つ) をカードの行とする」に替えた。束に公開 API の行があれば `external` が付く。
  open の文書のどれにも、この判断の答えも追う行も無い (確かめた: `SE-33` を含む open の文書は
  `security-leftovers-remaining-2026-10-31.md` だけで、その 71 行目は 10-30 に直った古い話)。
- **`ai_chat_http_allow_hosts` (RAG-System の設定) に検査が無い。** `allow_hosts_problem` (`*.com`・`*` を断る) は
  `chat/harness/src/http_request.rs:220` にあるが、どこからも呼ばれていない (確かめた)。設定は `core/src/settings.rs:632`。
  `host_is_allowed` は `*.com` を「すべての .com」として扱うので、管理者がそう書くと、ファイルを読んだ後の
  `http_request` の GET がカード無しで任意の .com へ出る。`ai-router-security-fixes-remaining-2026-11-02.md` の 検査-1。
- **空き容量の下限を通らない派生物。** `derivative_room` を呼ぶのは HEIC・プレビュー・サムネイルだけで
  (`photo_derivatives.rs:574,774`・`thumbnail_worker.rs:179`)、顔のサムネイル (`:959`) とストーリーボードは通らない
  (確かめた。書き込み先までは追っていない)。`security-leftovers-remaining-2026-10-31.md` の 42。
- **AI の道具・変換・高解像度化・生成が作るファイルに、利用者ごとの総量の上限が無い** (同じ文書の 46b、文書から)。
- **MCP の stdio の子の uid・ネットワーク・家が共有** (`ai-router-security-review-remaining-2026-11-02.md`、文書から)。
- **依存の監査 (`cargo audit`・`pnpm audit --prod`) を流していない** (同じ文書の 関門-1。CI は課金で止まっている)。

## 2. いまここで直せるもの (安全以外)

- LC-2 (`ai-chat-leftovers-2026-11-20.md`): 前のターンの `role: tool` の結果が次のターンに入るか。チャットを戻したので
  このリポジトリのコードだけで確かめられる。LC-3 (`chat:<id>` を本文で URL に置き換える) は LC-1 の結果待ち。
- AR-107 (`architecture-review-leftovers-remaining-2026-11-15.md`): `scripts/dead-pub-scan.sh` の 17 件 (10-30 の数。流し直しが要る)。
- FM の F12(b): サーバーは `mpk`・`mbm`・`opx` を曲の行として持つが (`core/src/media_types.rs:332,354,375`)、
  画面は止めている (`fmEngines.ts:64-76`)。

## 3. 古くなった記述・置き場の違い

- リンク切れ 3 件 (`scripts/check-doc-links.py`): `docs/AI_Chat.md:9`・`docs/chat-harness.md:5` が
  `plan/open/ai-chat-move-back-2026-11-20.md` を、`fm-pmd-pcm-gaps-2026-11-15.md:3` が
  `plan/open/fm-music-viewer-2026-11-14.md` を指す。どちらも `plan/done/` にある。
- `ai-router-remaining-2026-11-02.md`: D2 は済み。残る行の多くは、消えたディレクトリ (`router/`・`harness/`・`chat-ui`)・
  コードで決着したこと (MCP の `readOnlyHint`・`Kind::Carried`・`transcript_append`)・別のリポジトリの仕事。生きているのは
  C3・C5 の実機の確認と、「バイナリのファイルは読んでから消す検査に通らない (断りすぎ)」だけ (確かめた)。
- `cleanup-and-dev-redeploy-leftovers-2026-11-15.md`: dev は 11-24 に HEAD (`c6d67621`) を載せた。D1〜D3 の「まだ載せていない」は
  古い (D1 の「アイドルのあとの最初の索引」の確認は残る)。`vendor/ai-chat-packages` の項は ai-chat の廃止 (11-20) で不要。
  `docs/native-stack-distribution.md` はもう無く、リンク切れの検査にも出ない。
- `chat-share-link-remaining-2026-11-22.md`: 「`sources` を含めるか」は 11-24 に利用者が「出してよい」と決めた。
- `chat-features-remaining-2026-10-24.md`: T5・G3・H4 は済み、判断待ちも全部決まった。残る Z は「束ごとに実機を確かめる」決まりで、段ではない。
- `ai-chat-dev-s4-findings-remaining-2026-11-14.md`: 1 (承認したカードで本文が捨てられる) は契約の `approved_outcome` で直った
  (`chat-product-split-fx2-2026-11-14.md`)。4 (画像を読めない行で `video_frames`) は、読めない行には画像を送らず文で伝える形に
  なった (`agent_step.rs` の `turn_shows_pictures`)。「ai-chat の側に送るもの」は、送り先が無くなった (チャットはここにある)。
- `security-leftovers-remaining-2026-10-31.md`: 57 行目が「45 が済んだら分ける」と言い、45 は済んだ。71 行目 (SE-31/33/78) は
  `chat-stop-and-follow-2026-10-30.md` で直った。
- `generated-files-model-result-2026-11-16.md`: 事実 1・4 と `files_note` は直った (`turns/media.rs:598-610`・`turns/run.rs:353`)。
  残りは LC-1〜3 が追う。
- `yue2-music-backends-2026-10-29.md` と `yue2-capabilities-2026-10-29.md`: B1〜B10 は済み。B0・B11 は実エンジンの仕事で、
  `music-duration-cap-remaining-2026-11-22.md` の 4・5 と重なる。文中のファイル (`deploy/ai-services.json` ほか) はもう無い。
- `fm-music-viewer-remaining-2026-11-15.md`: Release の行 (`fm-audio-20261122` は親が上げる) は済んでいる
  (`gh release view` で 11-20 に公開・manifest が固定、確かめた)。

## 4. 利用者の判断が要るもの

- SE-33 の置き換え (1 の最初)。
- 会話の共有に、ファイルの書き込みの権利を要るか (`chat-share-link-remaining-2026-11-22.md` の 3)。
- `GrowiMarkdownPreview` の `variant` を消すか・`benchmarks/` の使っていない見本を消すか (`cleanup-and-dev-redeploy` の C2・C3)。
- 長い生成の間、同じトークンの他の会話も待たされる (LC-4・LC-5)。読み上げの声の選び方と上限 (LC-6)。
- テストからだけ使う `pub` と将来の用意 (`drive.rs` の `quota` ほか) を消すか (AR-107-a)。
- バイナリのファイルを「読んでから消す」検査に通すか (いまは断る)。
- FM の M3・M5・M9。

## 5. 実機・外部が要るもの

- dev の実画面・本物のモデル: 出典 (`chat-answer-sources-remaining-2026-11-24.md`)・会話の共有の通し・問いのカード (R1・R2)・
  音声の通話 (7b〜7d)・デザインのコメントと版・印刷 (`chat-design-memory-schedule` の Z)・C3・C5・LC-1・LC-9。
- AI-Router と YuE2-V100 (`music-duration-cap-remaining` の 3〜5)。
- GitHub の秘密: `AI_ROUTER_ASSETS_TOKEN` を置く (CI)・`UI_KIT_ASSETS_TOKEN` を消す。
- FM 音源の耳での確認・仕様の文書の無い形式。
