# Sonnet 5.5 のセッションに渡すプロンプト (2026-10-30)

10-30 に書いた方針を、Sonnet 5.5 のセッションで 1 本ずつ実装するためのプロンプト。
対象の方針は [chat-stop-and-follow-2026-10-30.md](chat-stop-and-follow-2026-10-30.md) (済み)・[chat-ui-feedback-remaining-2026-10-29.md](chat-ui-feedback-remaining-2026-10-29.md) (U6、済み)・[chat-features-remaining-2026-10-24.md](../open/chat-features-remaining-2026-10-24.md) (H4)・[frontend-state-owners-2026-10-30.md](frontend-state-owners-2026-10-30.md)・[architecture-review-leftovers-2026-10-30.md](../open/architecture-review-leftovers-2026-10-30.md)・[security-leftovers-fixes-2026-10-30.md](../open/security-leftovers-fixes-2026-10-30.md)。

## 使い方

- 1 回のセッションに、「共通の前提」のブロックと、「タスク」のブロックを 1 つ、続けて貼る。
- 作業ツリーは他のセッションと共有している。同時に流すのは、フロントが主の 1 本と、バックエンドが主の 1 本までにする。同じファイルを触るものを同時に流すと、互いの書きかけでビルドが落ちる。例: 1 と 4 を同時に流し、終わったら 2 と 5。
- セッションが途中で切れたら、同じ 2 つのブロックに「方針の進捗表と `git log` を見て、済んだ行の続きから始めて」を足して貼り直す。
- 進み具合は、各方針の進捗表で見る。この文書は、下の表の全部の行が済んだので `done/` に移した (10-31)。

## 順番

| # | タスク | 主に触る所 | 先に済んでいる必要がある # | 状態 |
| --- | --- | --- | --- | --- |
| 1 | チャットの停止と最下部の追従 | バックエンドのチャット・追従のフック | なし | 済 (10-30) |
| 2 | 会話のファイル (U6) | チャット (前後とも) | 1 | 済 (10-30) |
| 3 | カメラの文 (H4) | チャット (前後とも) | 2 | 済 (10-31) |
| 4 | 状態の持ち主: 画像・動画 (S2・S3) | 画像・動画のプレビュー | なし | 済 (10-30) |
| 5 | 状態の持ち主: ECAD・MIDI・地図 (S6・S1・S5) | ビューア 3 つ | なし | 済 (10-30) |
| 6 | 状態の持ち主: 共有のページ・ダッシュボード (S7・AR-84・S4) | 共有のページ・ダッシュボード | なし | 済 (10-30) |
| 7 | 設計の監査: 中継の表・共有のページ・CI (AR-27・28・107) | セットアップ・vite.config・CI | なし | 済 (10-30。AR-107 の pub の死蔵 17 件は別の判断待ちで、方針に残る) |
| 8 | 設計の監査: AI ワーカーの設定・約束事 (AR-37・105) | Python の AI ワーカー・rag-core | なし | 済 (10-31) |
| 9 | 設計の監査: プレビューの機能・形式の表 (AR-80・81・82・86) | FullPreviewOverlay・形式の表 | 4 | 済 (10-31) |
| 10 | セキュリティ: パーサを rag_parse へ (39) | バックエンドの書庫・画像 | なし | 済 (10-31) |
| 11 | セキュリティ: root と同じ uid (45) | FUSE・systemd・Collabora | なし | 済 (10-31) |
| 12 | セキュリティ: SMB・変換器 (46a・46e) | SMB・変換器・MCP | なし | 済 (10-31) |
| 13 | セキュリティ: 共同編集・写真 (46c・46d) | 共同編集・写真 | なし | 済 (10-31) |
| 14 | セキュリティ: 利用者ごとの上限 (46b) | 容量の上限 | 2 | 済 (10-31) |
| 15 | セキュリティ: クライアントの小さな欠陥 (47a〜e) | クライアント | なし | 済 (10-31) |
| 16 | セキュリティ: ビューアの負荷 (47f) | ECAD・Vox・GenBank・VCD | 5 | 済 (10-31) |
| 17 | セキュリティ: 未精査の範囲 (42) | 各所 | 9・10・15・16 | 済 (10-31) |
| 18 | 設計の監査: 大きさを測る土台 (AR-89) | ビューア全体 | 4・5・6・16・17 | 済 (10-31) |
| 19 | 設計の監査: 要らない export (AR-116) | フロント全体 | ほか全部 | 済 (10-31) |

## 検証していない書きかけ

10-30 の最初の試みが、利用者の上限で途中で止まった。そのときの差分が 2 つ、手元の一時ファイルにある (再起動で消える)。タスク 1 と 8 のプロンプトが、参考として指している。無ければ無視してよい。

## 共通の前提

`````markdown
# 共通の前提

あなたは `/home/riichi/Desktop/RAG-System-2` で作業する。このあとに続く「タスク」に書いた方針 (plan) を実装する。

## 最初に読むもの

- リポジトリ直下の `CLAUDE.md` (作業記録の規約。自動で読み込まれている)。
- 記憶の索引 `/home/riichi/.claude/projects/-home-riichi-Desktop-RAG-System-2/memory/MEMORY.md` と、タスクに挙げた記憶のファイル。
- タスクの方針と元の調査。調査の行番号は古いので、コードを読み直してから直す。

## 作業ツリーの決まり (他のセッションと共有している)

- `git stash`・`checkout`・`reset`・`clean`・`add -A`・`commit -a`・`git mv` は使わない。ファイルの移動は普通の `mv` で行う。
- 着手前とコミットの直前に `git status --short` を見る。自分が触っていない `M`・`??` はそのまま残す。
- コミットは、自分のパスだけを `git add <path>` で明示する。
- 1 項目を直して検証が通るごとに、方針の進捗表に ✅ を付ける。コード・文書と同じコミットに入れ、main に commit → push する (main への直接の push は恒久の許可がある)。
- ✅ は検証が通ってから付ける。先に書かない。表の欄には、確かめ方を短く書く (ほかの行と同じ形)。
- コミットのメッセージは日本語で、`git log` と同じ形にする。件名は `fix(chat): …` のように書き、本文に何を・なぜ・どう確かめたかを書く。末尾の行は `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`。
- 終わったら `docs/AI/prs/<slug>-YYYY-MM-DD.md` (日付は書き始めた日) に、何を変えたか・なぜ・どう確かめたか・何が残ったかを書く。調子は最近の `docs/AI/prs/` の文書に合わせる (短い文の平易な日本語)。挙動が変わったら、利用者向けの `docs/` も直す。
- コードのコメントから文書を指すときは、ファイル名だけを書く。
- 方針の全部の行が ✅ になったら、方針を `done/` に移す。元の調査も、出た修正が全部入ったら `done/` に移す。一部だけ済んだら、CLAUDE.md の分け方 (`-remaining`) に従う。移したら、リンクと `docs/AI/README.md` の一覧を直す。

## 設計の決まり

- 移行と後方互換のコードは書かない (スキーマは `apps/backend-rs/src/stores/schema/metadata.sql` の 1 本)。
- 実装の手間や差分の大きさではなく、出来上がりの質で選ぶ。
- 周りのコードの書き方・名前・コメントの量に合わせる。
- 画面の文言は、`apps/frontend-web/src/locales/ja/translation.json` と `en` の両方に書く。
- 既存の番人の試験 (guard test) は規約を表している。弱めずに通す。
- 方針が具体的な理由で間違っていたら、方針の文に理由を書いてから、良い方を行う。
- 分からないこと・決めきれないことは、推測で進めずに止めて聞く。
- 範囲を広げない。タスクの外の不具合に気づいたら、直さずに報告する。

## 検証のコマンド

- フロント (`apps/frontend-web`):
  - 型: `node_modules/.bin/tsc -p tsconfig.app.json --noEmit`
  - lint: `node_modules/.bin/eslint <files>`
  - 試験: `node_modules/.bin/vitest run --configLoader runner <paths>`
  - ホストで `pnpm` と `tsc -b` は使わない (node_modules の持ち主が別)。
- 画面の台本と比較: `apps/frontend-web/e2e/README.md` と記憶 `frontend-e2e-harness.md`。
  - 前の版は `e2e/build.sh <着手時の HEAD> <out>`、直した版は `e2e/build.sh WORKTREE <out>` で作る。
  - 撮った PNG と dist は、終わったら消す。
- バックエンド (`apps/backend-rs`。workspace は fs=`src/` と rag-core=`core/`):
  - 試験: `cargo test -p fs --lib <filter>`・`cargo test -p rag-core --lib <filter>`
  - clippy: `cargo clippy --workspace --all-targets -- -D warnings`
  - ホストの clippy 1.93 は、触っていない 3 か所 (`core/src/openai_compat.rs`・`core/src/scratch.rs`・`src/vfs/link.rs`) に古い指摘を出す。これは無視してよい。
  - このホストで前から落ちる試験が 3 つある: `child::a_child_cannot_read_the_workers_environment`・`pdftotext_and_soffice`・`rag_index_worker` の `/proc/<pid>/environ`。
- ディスクの空きは約 40GB しかない。
  - ビルドの前に `df -h /` を見て、15G を切っていたら止めて報告する。
  - 重いコマンド (cargo・全体の tsc・vitest の全件・e2e) を同時に何本も流さない。
  - `free -g` の available が 4G を切っていたら待つ。
- 作業ツリーは共有なので、他のセッションの書きかけでビルドが落ちることがある。自分が触っていないファイルの誤りなら、少し待ってから流し直す。

## dev への反映 (バックエンドを変えたとき)

- push の後、dev (`rag-system-dev`) の release を作り直し、`rag-backend` と `rag-index-worker` を入れ直す。手順は記憶 `dev-env-drift-on-deploy.md` にある。
  - 他のセッションの書きかけがあるときは、`git archive HEAD` → clean-src でビルドする。
  - スキーマが変わっていないかを先に見る。
- 画面 (Vite) は作業ツリーからそのまま反映される。dev の DB やファイルに試験のデータを書かない。

## セキュリティに関わる文書の書き方

コメント・文書・コミットのメッセージには、欠陥とその根拠 (ファイル・関数) と直し方を書く。攻撃の手順は書かない。

## 最後に返すもの

- 直した行と、それぞれの確かめ方 (コマンドと結果)
- コミットの一覧
- 残したこと・決めきれなかったこと・気づいた範囲外の不具合
`````

## タスク 1: チャットの停止と最下部の追従

`````markdown
# タスク: チャットの停止と、最下部の追従 (CS1・CS2・CF1)

- 方針: `docs/AI/plan/open/chat-stop-and-follow-2026-10-30.md` (この方針の行を全部行う)
- 元の調査:
  - `docs/AI/research/open/chat-generation-blocking-and-display-remaining-2026-10-29.md`
  - `docs/AI/research/open/chat-ui-feedback-remaining-2026-10-29.md` の 2
  - `docs/AI/research/open/security-leftovers-remaining-2026-10-26.md` の 46「AI チャット」と、`docs/AI/prs/security-review-fixes-2026-10-12.md` の段 8 の「気づいた別の問題」(SE-31・SE-33・SE-78 の詳細)
- 読む記憶: `chat-agent-permissions-and-subagents.md`・`ai-edit-tool-safety.md`・`chat-code-sandbox.md`・`media-job-gate-and-derivatives.md`・`frontend-e2e-harness.md`・`explorer-chat-hook-structure.md`・`react-compiler-hook-order.md`

## 順番

### 1. CS1 (バックエンド、`apps/backend-rs/src/ai_chat/`)

- 生成の `wait_for_job` (`generation.rs`) と同じ形にする。承認した操作の実行を、停止 (`until_turn_stopped`) と競わせる。止まったら子のプロセスをグループごと止め、途中のファイルを残さない。最初は yt-dlp (`operations.rs` の `execute_yt_dlp_operation`)。
- フルアクセスで自動で実行したカード (`approval.rs` の `settle_pending_result`) も、`agent_step.rs` の「ツールの呼び出しと停止を競わせる `select!`」の中で待つ。停止でサーバーのターンが終わり、その後に送ったメッセージが返されないこと。
- カードの「実行」(`run_operation`) は、操作の id で取り消しの口を登録し、停止で止まるようにする。
- 試験:
  - 止めないと終わらない子 (スタブ) が、停止で殺される。
  - id で取り消せる。
  - 自動の実行が、ターンの停止で止まる。

### 2. CS2 (バックエンド)

- SE-31 の束縛 (実行の途中でセッションが終わったら止める) を、`task_delegate` の子だけでなく、yt-dlp・ファイルの編集・MCP の呼び出しにも掛ける。CS1 の取り消しの口を使う。
- SE-33 と SE-78 は、元の記述とコードを読んで直す。読んで問題でないと分かったら、方針の行にその理由を書いて ✅ にする。
- 確かめ方: `cargo test -p fs --lib ai_chat` と clippy。

### 3. CF1 (フロント)

- `useStickToBottom.ts`: 追従を外すのは、読み手の操作 (ホイール・タッチ・キー・スクロールバーのドラッグ) で上へ動いたときだけにする。画面の外の行 (`content-visibility`) が高さを譲って `scrollTop` が下がっても、追従を外さない。
- 50 件の会話を開いて最下部に着かない落ち方 (`openedAtBottom: false`) も、同じ根かを確かめる。関係があれば一緒に直す。
- 確かめ方:
  - e2e の台本 `long-opens-and-follows-at-the-bottom` (`e2e/checks/chat.mjs`) を、前の版 (着手時の HEAD) と直した版で交互に 15 回以上ずつ流す。落ちた回数を、落ち方 (`openedAtBottom` と `followed`) ごとに比べる。10-29 の HEAD は 22 回中 20 回落ちた。
  - 判定の部分を関数に切り出せるなら、vitest の試験を足す。
  - チャットの台本を 1 回全部流し、ほかが落ちないことを確かめる。

## 参考 (検証していない書きかけ)

前の試みが途中で止まったときの差分が `/tmp/claude-1000/-home-riichi-Desktop-RAG-System-2/c7b7d590-10bb-4c86-ba4b-d9489a8a7b17/scratchpad/partial/CS-chat-stop.patch` にある。読んで参考にしてよいが、正しいとは限らない。そのまま当てない。

## 終わったら

- prs を 2 つ書く: `chat-operation-stop-YYYY-MM-DD.md` (CS1・CS2) と `chat-follow-bottom-YYYY-MM-DD.md` (CF1)。
- 方針の全行が ✅ になったら、方針を `done/` に移す。
- 調査 `chat-generation-blocking-and-display-remaining-2026-10-29.md` を `done/` に移す。
- 調査 `chat-ui-feedback-remaining-2026-10-29.md` は動かさない (1 の「会話のファイル」が別のタスクで残る)。
- 方針 `security-leftovers-fixes-2026-10-30.md` の冒頭の注記に、46「AI チャット」がここで済んだことを書く。
- バックエンドを変えたので、dev の release を作り直す。
`````

## タスク 2: 会話のファイル (U6)

`````markdown
# タスク: 会話のファイルを 1 つにまとめる (U6。ユーザーが決めた案 (A))

- 方針: `docs/AI/plan/open/chat-ui-feedback-remaining-2026-10-29.md` の「決まった形」
- 事実: `docs/AI/research/open/chat-ui-feedback-remaining-2026-10-29.md` の 1
- 読む記憶: `chat-agent-permissions-and-subagents.md`・`chat-media-tools.md`・`chat-code-sandbox.md`・`ai-edit-tool-safety.md`・`architecture-review-2026-10.md` (ツールは `ai_chat::tool_spec` の表、失敗は `ToolError`)・`llm-provider-openai-compat.md`・`api-route-table-and-generated-types.md`・`control-names-convention.md`・`dev-app-isolated-cdp-check.md`

## まず方針の行を分ける

進捗表の U6 の行を、次の 4 行に分ける。分けた方針だけを先にコミットしてから始める。

- **U6a**: モデルが、会話のファイル (利用者の添付と AI が作ったもの) を id 付きで知る。
  - 利用者の添付にも id を付けて伝える (`prompt.rs` の `request_message_content`)。
  - 新しい道具 `list_chat_files` (名前・種類・id・大きさ・誰が作ったか) を足す。
  - Web 検索のサムネイル (`search-thumbnail-<n>.webp`) は会話のファイルに入れない。
- **U6b**: `chat:<id>` を読む口を 1 か所に作り、読む側の道具が全部それを使う。
  - 道具: `read_file`・`inspect_file`・`image_upscale`・`ffmpeg_convert`・`separate_audio`・`media_transcript`・`video_frames`・`run_code` の入力。
  - 入力が会話のファイルで、保存先を言われなければ、出力も会話のファイルにする。
- **U6c**: 画面。
  - 会話の各ファイルに「フォルダに保存」を付ける。フォルダは `components/common/PathPickerModal.tsx` で選ぶ。
  - `save_chat_files` が利用者の添付も受けるようにする。
- **U6d**: 文書。`docs/ai-features.md` と prs。

## 気をつけること

- `chat:<id>` の口は、持ち主と会話を確かめ、読むだけにする。ほかの会話・ほかの利用者の id は断る。
- Anthropic の思考の署名: ターンの途中で前のメッセージを書き換えない (記憶 `llm-provider-openai-compat.md`)。ファイルの一覧をどこに入れるかに気をつける。
- 新しい道具は `tool_spec` の表に 1 行で足す。生成した型 (`chatTools.generated.ts`) も作り直す。
- アイコンだけのボタンには `aria-label` と `title` を付ける (記憶 `control-names-convention.md`)。

## 確かめ方

- バックエンドの試験 (道具ごと):
  - `chat:<id>` で読める。
  - 他人の id と、別の会話の id を断る。
  - 出力が会話のファイルになる。
- `cargo test -p fs --lib ai_chat` と clippy。
- tsc・eslint・vitest。
- 「フォルダに保存」は、API を模擬した e2e か CDP で確かめる。

## 終わったら

- prs `chat-files-YYYY-MM-DD.md` を書き、`docs/ai-features.md` を直す。
- 方針の行が全部 ✅ になったら、方針を `done/` に移す。
- 調査 `chat-ui-feedback-remaining-2026-10-29.md` は、2 (追従、方針 `chat-stop-and-follow` の CF1) も済んでいれば `done/` に移す。
- dev の release を作り直す。
`````

## タスク 3: カメラの文 (H4)

`````markdown
# タスク: カメラの「見えたものの文」を吹き出しに出し、消せるようにする (H4。ユーザーが決めた案 (c))

- 方針: `docs/AI/plan/open/chat-features-remaining-2026-10-24.md` の段 H4 と、「未確定」の 4
- 前の決定: `docs/AI/prs/chat-media-input-2026-10-24.md` の「決めたこと (H2)」
- 読む記憶: `chat-agent-permissions-and-subagents.md`・`llm-provider-openai-compat.md`・`control-names-convention.md`・`css-modules-architecture.md`・`explorer-chat-hook-structure.md`・`dev-app-isolated-cdp-check.md`

## 今の形

カメラの「見えたものの文」(1 枚 600 字まで) は、そのターンの `model_content` として履歴に残る。利用者には見えない。

## 作るもの

- 履歴には残す (次のターンも、さっきカメラに見えていたものを知っている)。
- 利用者のメッセージの吹き出しに、目立たない形で出す (例: 畳んだ「カメラに見えたもの」)。
- 利用者が消せるようにする。消したら、保存した履歴からも、後のターンでモデルに送るものからも無くす。
- サーバー (持ち主を確かめる API と保存)、画面、両方の訳、`docs/ai-features.md` まで通す。
- Anthropic の思考の署名があるので、消すのはターンの間だけにする。ターンの途中で前のメッセージを書き換えない (記憶 `llm-provider-openai-compat.md`)。

## 確かめ方

- バックエンドの試験:
  - 消すと、次の要求のメッセージに入らない。
  - 他の利用者は消せない。
- vitest・tsc・eslint。
- API を模擬した e2e か CDP で、畳んだ欄が出ることと、消せることを確かめる。

## 終わったら

- H4 を ✅ にする。prs `chat-camera-text-YYYY-MM-DD.md` を書く。
- 方針 `chat-features-remaining` は段 Z (実機の確認) が残るので、`done/` には移さない。
- dev の release を作り直す。
`````

## タスク 4: 状態の持ち主: 画像・動画 (S2・S3)

`````markdown
# タスク: フロントの大きいファイルの、状態の持ち主を 1 つにする (S2・S3)

- 方針: `docs/AI/plan/open/frontend-state-owners-2026-10-30.md`。このセッションで行うのは **S2・S3** の行だけ。冒頭の「直し方の決まり」に従う。
- 元の調査: `docs/AI/research/open/frontend-large-files-2026-10-18.md` の該当する節。行番号は 10-18 のもので、ずれている。ファイルを全部読み直してから直す。
- 読む記憶: `react-hooks-lint-conventions.md`・`react-compiler-hook-order.md`・`css-modules-architecture.md`・`viewer-share-url-conventions.md`・`frontend-e2e-harness.md`。加えて、下の行ごとの記憶。

## 行ごとの注意

- **S2 `ZoomablePreviewImage.tsx`** (調査の 2)。読む記憶: `photo-rotation-architecture.md`・`pan-zoom-and-lightbox.md`・`touch-multiselect-gestures.md`。
  - 回転と「収める」の順は、コードの順からの推測で、画面では確かめられていない。回転の場面で、前の版と比べて確かめる。
- **S3 `VideoPlayer.tsx`** (調査の 3)。読む記憶: `video-player-gestures-and-cdp-harness.md`・`shortcut-dispatch-architecture.md`。
  - 10-18 から後に、吹き替え・字幕の翻訳・ストーリーボードが入って大きく変わった。全部読み直す。
  - 呼び手のいない props は、`grep` で呼び手が無いことを確かめてから消す。

## 守ること

- 見た目と挙動は変えない。変えてよいのは、調査が食い違いとして挙げた所 (古い答えが一覧を上書きする、など) を直す所だけ。変えた所は、prs にそれぞれ書く。
- 新しい `eslint-disable` を足さない。
- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。

## 確かめ方 (行ごと)

- tsc、触ったファイルの eslint、関係する vitest。
- e2e の画面の比較: そのビューア・画面が出る場面を `node e2e/screens.mjs --list` で探す。前の版と直した版の `compare.mjs` が TOTAL 0 になること。差が出たら、全部を説明できること。
- 関係する e2e の台本 (`e2e/checks/*.mjs`)。

## 終わったら

- 行ごとに prs `frontend-state-<名前>-YYYY-MM-DD.md` を書く (S7 は `shared-view-state-and-ops-YYYY-MM-DD.md`)。
- S1〜S7 が全部 ✅ になったら、方針と調査 `frontend-large-files-2026-10-18.md` を `done/` に移す。まだ残る行があれば動かさない。
`````

## タスク 5: 状態の持ち主: ECAD・MIDI・地図 (S6・S1・S5)

`````markdown
# タスク: フロントの大きいファイルの、状態の持ち主を 1 つにする (S6・S1・S5)

- 方針: `docs/AI/plan/open/frontend-state-owners-2026-10-30.md`。このセッションで行うのは **S6・S1・S5** の行だけ。冒頭の「直し方の決まり」に従う。
- 元の調査: `docs/AI/research/open/frontend-large-files-2026-10-18.md` の該当する節。行番号は 10-18 のもので、ずれている。ファイルを全部読み直してから直す。
- 読む記憶: `react-hooks-lint-conventions.md`・`react-compiler-hook-order.md`・`css-modules-architecture.md`・`viewer-share-url-conventions.md`・`frontend-e2e-harness.md`。加えて、下の行ごとの記憶。

## 行ごとの注意

- **S6 `EcadPreview.tsx`** (調査の 6)。読む記憶: `ic-vensim-previews.md`・`kicad-format-version-drift.md`・`eagle-binary-format.md`。
  - `fit` の前の `viewRef.current.touched = false` は、`useCanvasViewport` の `fit` に持たせる。XschemPreview・VcdPreview・FitsPreview・IcLayoutPreview など、同じ書き方の呼び手を全部直す。
- **S1 `MidiDAWPlayer.tsx`** (調査の 1)。読む記憶: `midi-player-timing-harness.md` (時計は PlaybackAnchor の 1 つ・`Tone.now()` 禁止・ズームは applyView の 1 か所)。
  - 再生の状態は、操作の集まり (始める・止める・一時停止・位置・速さ) の 1 つにまとめる。曲の終わりと停止は、一時停止の手順を呼ぶ。
  - できれば、記憶にある CDP の時間の検証で、音と絵のずれが変わらないことを見る。
- **S5 `GeoMapPreview.tsx`** (調査の 5)。
  - `view` が無いときは、描画の中で「全体を収める」を出すだけにする。自動で収める effect と、それを守る 2 つの ref を消す。

## 守ること

- 見た目と挙動は変えない。変えてよいのは、調査が食い違いとして挙げた所 (古い答えが一覧を上書きする、など) を直す所だけ。変えた所は、prs にそれぞれ書く。
- 新しい `eslint-disable` を足さない。
- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。

## 確かめ方 (行ごと)

- tsc、触ったファイルの eslint、関係する vitest。
- e2e の画面の比較: そのビューア・画面が出る場面を `node e2e/screens.mjs --list` で探す。前の版と直した版の `compare.mjs` が TOTAL 0 になること。差が出たら、全部を説明できること。
- 関係する e2e の台本 (`e2e/checks/*.mjs`)。

## 終わったら

- 行ごとに prs `frontend-state-<名前>-YYYY-MM-DD.md` を書く (S7 は `shared-view-state-and-ops-YYYY-MM-DD.md`)。
- S1〜S7 が全部 ✅ になったら、方針と調査 `frontend-large-files-2026-10-18.md` を `done/` に移す。まだ残る行があれば動かさない。
`````

## タスク 6: 状態の持ち主: 共有のページ・ダッシュボード (S7・AR-84・S4)

`````markdown
# タスク: フロントの大きいファイルの、状態の持ち主を 1 つにする (S7 (と AR-84)・S4)

- 方針: `docs/AI/plan/open/frontend-state-owners-2026-10-30.md`。このセッションで行うのは **S7 (と AR-84)・S4** の行だけ。冒頭の「直し方の決まり」に従う。
- 元の調査: `docs/AI/research/open/frontend-large-files-2026-10-18.md` の該当する節。行番号は 10-18 のもので、ずれている。ファイルを全部読み直してから直す。
- 読む記憶: `react-hooks-lint-conventions.md`・`react-compiler-hook-order.md`・`css-modules-architecture.md`・`viewer-share-url-conventions.md`・`frontend-e2e-harness.md`。加えて、下の行ごとの記憶。

## 行ごとの注意

- **S7 `SharedView.tsx`** (調査の 7)。方針 `architecture-review-leftovers-2026-10-30.md` の **AR-84** も、同じセッションで行い、両方の行を ✅ にする。読む記憶: `touch-multiselect-gestures.md`・`explorer-chat-hook-structure.md`・`api-route-table-and-generated-types.md`・`frontend-router.md`。
  - パスワードを入れ直しても、今のフォルダに留まる。古い答えは捨てる。どちらも e2e の台本に足す。
  - 名前の変更・削除・新規フォルダ・ドラッグ&ドロップ・選択分の ZIP・タッチの複数選択とスワイプを、エクスプローラと同じフック・部品にする。共有のための権限と API の経路 (`lib/api/routes.ts`) はそのまま。
  - 共有の台本 (`shared-view-rules`・`shared-upload` ほか) を、前と後で流す。
- **S4 `Dashboard.tsx`** (調査の 4)。読む記憶: `registry-driven-service-monitoring.md`。
  - 生きているかを、SSE と 15 秒の読み込みが互いに上書きしないようにする。表示と誤りの文が食い違わないこと。

## 守ること

- 見た目と挙動は変えない。変えてよいのは、調査が食い違いとして挙げた所 (古い答えが一覧を上書きする、など) を直す所だけ。変えた所は、prs にそれぞれ書く。
- 新しい `eslint-disable` を足さない。
- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。

## 確かめ方 (行ごと)

- tsc、触ったファイルの eslint、関係する vitest。
- e2e の画面の比較: そのビューア・画面が出る場面を `node e2e/screens.mjs --list` で探す。前の版と直した版の `compare.mjs` が TOTAL 0 になること。差が出たら、全部を説明できること。
- 関係する e2e の台本 (`e2e/checks/*.mjs`)。

## 終わったら

- 行ごとに prs `frontend-state-<名前>-YYYY-MM-DD.md` を書く (S7 は `shared-view-state-and-ops-YYYY-MM-DD.md`)。
- S1〜S7 が全部 ✅ になったら、方針と調査 `frontend-large-files-2026-10-18.md` を `done/` に移す。まだ残る行があれば動かさない。
`````

## タスク 7: 設計の監査: 中継の表・共有のページ・CI (AR-27・28・107)

`````markdown
# タスク: 設計の監査の残りを直す (AR-27・AR-28・AR-107)

- 方針: `docs/AI/plan/open/architecture-review-leftovers-2026-10-30.md`。このセッションで行うのは **AR-27・AR-28・AR-107** の行だけ。AR-8 と AR-110 は「行わない」で済んでいる。AR-84 は方針 `frontend-state-owners-2026-10-30.md` の S7 で行う。
- 元の調査: `docs/AI/research/open/architecture-review-remaining-2026-10-26.md` の同じ ID の節。各節の「過去の決定」も読む。
- 読む記憶: `architecture-review-2026-10.md` と、下の行ごとの記憶。

## 行ごとの注意

- **AR-27**: Caddy の中継の表 (セットアップの `CADDY_PROXY_ROUTES`) と、Vite の `server.proxy` (`apps/frontend-web/vite.config.ts`) を、1 つの表から作る。読む記憶: `setup-structure-and-entries.md` (セットアップは `async-setup.sh` と `setup/`、共有の値は `setup/constants.json`、`apply-config`/`render`)。
  - Vite の既定のバックエンドのポートを、`FS_API_PORT` に従わせる。
  - `scripts/check-proxy-routes.sh` は、要らなくなるなら消す。残すなら、本文の上限・ヘッダの剥がし・ブロックするパスも比べる。CI の段も合わせる。
  - render で作る Caddyfile を前後で diff し、意図しない差が無いこと。
- **AR-28**: dev の `/share` は Vite のままにする。共有のページの HTML (OGP の meta と CSP のヘッダ) を、バックエンドの試験が確かめているかを見る。無ければ足す。あれば「✅ 行わない」と理由を書く。
- **AR-107**: `.github/workflows/ci.yml` に vite build の段を足す。ベンダリングの資産を `scripts/assets-dist.py ensure` で取ってから組む (記憶 `native-stack-distribution.md`・`scratch-editor-preview.md`)。`scripts/dead-pub-scan.sh` も CI で回す。
  - ci.yml の冒頭のコメントを直す。
  - Actions は課金の理由で今は動かない。足した段のコマンドを、手元で 1 回ずつ流して確かめる。

## 守ること

- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。
- 新しい形の約束を作ったら、その約束が崩れたときに落ちる番人の試験を足す (この監査の段は、どれもそうしてきた)。

## 終わったら

- 行ごとに prs を書く。名前は、方針の行に合う slug にする。
- 方針の全行が ✅ になったら、方針と調査 `architecture-review-remaining-2026-10-26.md` を `done/` に移す。まだ残る行があれば動かさない。
`````

## タスク 8: 設計の監査: AI ワーカーの設定・約束事 (AR-37・105)

`````markdown
# タスク: 設計の監査の残りを直す (AR-37・AR-105)

- 方針: `docs/AI/plan/open/architecture-review-leftovers-2026-10-30.md`。このセッションで行うのは **AR-37・AR-105** の行だけ。AR-8 と AR-110 は「行わない」で済んでいる。AR-84 は方針 `frontend-state-owners-2026-10-30.md` の S7 で行う。
- 元の調査: `docs/AI/research/open/architecture-review-remaining-2026-10-26.md` の同じ ID の節。各節の「過去の決定」も読む。
- 読む記憶: `architecture-review-2026-10.md` と、下の行ごとの記憶。

## 行ごとの注意

- **AR-37**: AI ワーカー (`apps/ai-worker`) の `os.getenv(名前, 既定)` のうち、設定の表 (`core/src/settings.rs`) と同じ名前を読むもの (`PHOTO_IMAGE_EMBEDDING_MODEL` など。`ai_worker_common.py` の `DEFAULT_REMOTE_CONFIG`・`face_worker.py`) の既定を、表の 1 か所から取る。
  - 読む記憶: `config-registry-and-toml.md`・`ai-node-gateway.md`・`hashed-dependency-locks.md`。前の方針の段 C7 (`docs/AI/plan/done/architecture-review-2026-10-16.md`) で、AI ノードの設定はバックエンドが持つ形になっている。今の渡し方に合わせる。
  - Python に表の名前の既定が戻ったら落ちる、番人の試験を足す。
  - 検証していない前の書きかけ: `/tmp/claude-1000/-home-riichi-Desktop-RAG-System-2/c7b7d590-10bb-4c86-ba4b-d9489a8a7b17/scratchpad/partial/AR37-ai-worker-settings.patch`。参考にだけ使い、そのまま当てない。
- **AR-105**: `/api/ai/status`・load・unload の約束事は、Python (`apps/ai-worker/main.py`) と Rust (rag-core の `whisper_service`) の 2 つにある。実装は 2 つのままにする。両方の試験が、同じ取り決めの例 (JSON 1 つ。`docs/ai-service-protocols.md` から指す) で確かめるようにする。
- Python の試験: 重い依存が要るものは、ホストでは流れない。dev のコンテナに `lxc file push -r` で `/root/<自分の名前の dir>` へ写し、コンテナの ai-worker の venv の python で流してから、写しを消す。入っているサービスと venv には触らない。

## 守ること

- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。
- 新しい形の約束を作ったら、その約束が崩れたときに落ちる番人の試験を足す (この監査の段は、どれもそうしてきた)。

## 終わったら

- 行ごとに prs を書く。名前は、方針の行に合う slug にする。
- 方針の全行が ✅ になったら、方針と調査 `architecture-review-remaining-2026-10-26.md` を `done/` に移す。まだ残る行があれば動かさない。
`````

## タスク 9: 設計の監査: プレビューの機能・形式の表 (AR-80・81・82・86)

`````markdown
# タスク: 設計の監査の残りを直す (AR-80・81 → AR-82・86)

- 方針: `docs/AI/plan/open/architecture-review-leftovers-2026-10-30.md`。このセッションで行うのは **AR-80・81 → AR-82・86** の行だけ。AR-8 と AR-110 は「行わない」で済んでいる。AR-84 は方針 `frontend-state-owners-2026-10-30.md` の S7 で行う。
- 元の調査: `docs/AI/research/open/architecture-review-remaining-2026-10-26.md` の同じ ID の節。各節の「過去の決定」も読む。
- 読む記憶: `architecture-review-2026-10.md` と、下の行ごとの記憶。

## 行ごとの注意

- 方針 `frontend-state-owners-2026-10-30.md` の S2・S3 (画像と動画) が済んでから始める。同じ `FullPreviewOverlay.tsx` を触るため。
- **AR-80・81**: プレビューでできることを、開いた呼び手の props でなく、ファイルと利用者の権限で決める。持つのはオーバーレイ (か登録表のビューア)。読む記憶: `preview-extension-conflicts.md`・`viewer-share-url-conventions.md`。
  - テキストの保存は、どこから開いても、書ける利用者なら保存できる。保存は `usePreviewText` の `registerSaveHandler` の 1 本のまま。
  - 「エミュレータで開く」(`forceEmulatorActive`) は、ファイルと選んだ開き方で決める。
  - ほかに呼び手ごとに渡す props を洗う。ファイルで決まるものは、オーバーレイの中に移す。
  - チャット (か写真) から開いたテキストを編集して保存できる、e2e の台本を足す。
- **AR-82・86**: 形式の知識の残り (Monaco の言語・動画の MIME の表と `'video-native'` の一覧・`FullPreviewOverlay.tsx` と `FileDetailsSidebar.tsx` の名指しの特例・`FileGrid.tsx` と `FileList.tsx` のサムネイルの判定) を、`FILE_KIND_EXTENSIONS` の行の属性か、登録表の行に移す。読む記憶: `gerber-viewer-architecture.md`。
  - zip の中身で形式を決める 4 つの経路 (コミック・埋め込みのプレビュー・Gerber・ROM) を、1 つの判定にまとめる。
  - 表に足した形式に、要る属性が欠けていたら落ちる試験を足す。
  - 触ったビューアの e2e の画面が、前の版と差 0 になること。

## 守ること

- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。
- 新しい形の約束を作ったら、その約束が崩れたときに落ちる番人の試験を足す (この監査の段は、どれもそうしてきた)。

## 終わったら

- 行ごとに prs を書く。名前は、方針の行に合う slug にする。
- 方針の全行が ✅ になったら、方針と調査 `architecture-review-remaining-2026-10-26.md` を `done/` に移す。まだ残る行があれば動かさない。
`````

## タスク 10: セキュリティ: パーサを rag_parse へ (39)

`````markdown
# タスク: セキュリティの精査の残りを直す (39)

- 方針: `docs/AI/plan/open/security-leftovers-fixes-2026-10-30.md`。このセッションで行うのは **39** の行だけ。
- 元の調査: `docs/AI/research/open/security-leftovers-remaining-2026-10-26.md` の同じ番号。詳しい事実は、`docs/AI/prs/security-review-fixes-2026-10-12.md` の該当する段の「気づいた別の問題」にある。
- 読む記憶: `security-audit-2026-09.md` と、下の行ごとの記憶。

## 行ごとの注意

- 残りのパーサを、変換用の利用者の子 `rag_parse` に出す: 7z の項目の展開 (`sevenz-rust2`、`extract_sevenz_entry`)・`delharc`・`cab`・`icns`・PE のアイコン・利用者のファイルを読む `image` のデコード。
- 10-26 の段 9 (`docs/AI/prs/open-research-priority-fixes-2026-10-26.md`) と同じ形にする。読む記憶: `parser-helper-and-converter-uids.md` (作業場所の写しで渡す。`/proc/self/fd` は namespace の中で見えない)。
- 量の上限は保つ。誤りの形も前と同じにする。バックエンドの中で読む経路は消す。
- 写しを読むので、7z の前検査と読みの間の差し替え (46「7z」) も無くなる。それを確かめて、行に書く。
- yrs は外に出さない。理由を行に書く。
- 確かめ方: 形式ごとの cargo の試験と、サンプルのファイルで `rag_parse` を実際に動かす。

## 守ること

- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。
- 欠陥ごとに、直す前のコードで落ち、直した後に通る試験を足す。試験で再現できないもの (systemd・Samba の版など) は、何で確かめたかを行に書く。
- 読んで欠陥でないと分かったものは、根拠 (ファイル・関数) を行に書いて「✅ 欠陥なし」にする。
- 文書とコミットには、欠陥・根拠・直し方を書く。攻撃の手順は書かない。

## 終わったら

- 行ごとに prs を書く (欠陥なしで、コードを変えなかった行は不要)。
- 方針の全行が ✅ になったら、方針を `done/` に移す。
- 調査 `security-leftovers-remaining-2026-10-26.md` は、次の形に分ける (CLAUDE.md の分け方):
  - 済んだ部分は、元の名前のまま `done/` に置く。
  - 残る部分は、新しい `-remaining` に分ける。精査そのものの限界 (42 の最後の項目) は必ず残る。
- バックエンドを変えたら、dev の release を作り直す。
`````

## タスク 11: セキュリティ: root と同じ uid (45)

`````markdown
# タスク: セキュリティの精査の残りを直す (45a・45b・45c)

- 方針: `docs/AI/plan/open/security-leftovers-fixes-2026-10-30.md`。このセッションで行うのは **45a・45b・45c** の行だけ。
- 元の調査: `docs/AI/research/open/security-leftovers-remaining-2026-10-31.md` の同じ番号。詳しい事実は、`docs/AI/prs/security-review-fixes-2026-10-12.md` の該当する段の「気づいた別の問題」にある。
- 読む記憶: `security-audit-2026-09.md` と、下の行ごとの記憶。

## 行ごとの注意

- **45a**: FUSE が uid 0 を、持ち主・ACL の判定なしで通す所 (`attr.rs`・`def.rs`・`inode.rs`) を、バックエンド自身の要求だけに絞る。smbd など別の root は、利用者として判定する。
  - SE-29 の smb.conf の経緯を読み、Samba が動き続けることを確かめる。
  - 読む記憶: `vfs-fsevent-sqlite-writer.md`・`admin-privilege-origins.md`。
- **45b**: `setup/` と `deploy/` の systemd のユニットから、同じ uid を共有して互いの `/proc` を見られる組を洗い、`PrivatePIDs=yes` (か同じ効果) を付ける。
  - 記憶 `setup-structure-and-entries.md` の注意: PrivatePIDs のユニットの本体は PID 1 になり、ハンドラの無い SIGTERM を捨てる。
- **45c**: coolwsd は、WOPI ホスト (アプリ自身) を外部データの取得先に暗黙に加える (SE-53)。アプリが認証なしで返す GET を洗い、文書から読めて害になるものを塞ぐ (か、coolwsd の外部データを絞る)。読む記憶: `office-collabora-architecture.md`。
- 確かめ方: 試験、セットアップの render の diff、`systemd-analyze verify` が使えるなら使う。

## 守ること

- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。
- 欠陥ごとに、直す前のコードで落ち、直した後に通る試験を足す。試験で再現できないもの (systemd・Samba の版など) は、何で確かめたかを行に書く。
- 読んで欠陥でないと分かったものは、根拠 (ファイル・関数) を行に書いて「✅ 欠陥なし」にする。
- 文書とコミットには、欠陥・根拠・直し方を書く。攻撃の手順は書かない。

## 終わったら

- 行ごとに prs を書く (欠陥なしで、コードを変えなかった行は不要)。
- 方針の全行が ✅ になったら、方針を `done/` に移す。
- 調査 `security-leftovers-remaining-2026-10-31.md` は、次の形に分ける (CLAUDE.md の分け方):
  - 済んだ部分は、元の名前のまま `done/` に置く。
  - 残る部分は、新しい `-remaining` に分ける。精査そのものの限界 (42 の最後の項目) は必ず残る。
- バックエンドを変えたら、dev の release を作り直す。
`````

## タスク 12: セキュリティ: SMB・変換器 (46a・46e)

`````markdown
# タスク: セキュリティの精査の残りを直す (46a・46e)

- 方針: `docs/AI/plan/open/security-leftovers-fixes-2026-10-30.md`。このセッションで行うのは **46a・46e** の行だけ。
- 元の調査: `docs/AI/research/open/security-leftovers-remaining-2026-10-31.md` の同じ番号。詳しい事実は、`docs/AI/prs/security-review-fixes-2026-10-12.md` の該当する段の「気づいた別の問題」にある。
- 読む記憶: `security-audit-2026-09.md` と、下の行ごとの記憶。

## 行ごとの注意

- **46a**:
  - SMB の有効化と passdb への書き込みに、その場で確かめたサインイン (`webdav_login_verified`) を求める。
  - 強制ログアウトの `forget_user` の完了を、呼び手が待てるようにする。
  - `pdbedit -x -u <NSS に無い名前>` の終了コードを、使える Samba (dev のコンテナを読むだけ) で確かめる。`Passdb::remove` は、どちらの結果でも行が残らない形にする。
- **46e**:
  - realesrgan-ncnn-vulkan は CPU の指定 (`-g -1`) を `invalid gpu device` で断る。CPU で本当に動く道を作るか、設定で CPU を選べないようにする (理由を書く)。読む記憶: `pascal-gpu-vulkan-fallback.md`・`ffmpeg-vaapi-container-gap.md`。
  - MCP のサーバーに渡す私有の `/dev` に `/dev/pts` を入れ、pty を使うサーバーが動くようにする。ほかの出入りは広げない。読む記憶: `chat-code-sandbox.md`。
  - `AI_EDIT_BACKUP_DIR` の先 (かその途中) が symlink なら断る。読む記憶: `ai-edit-tool-safety.md`。

## 守ること

- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。
- 欠陥ごとに、直す前のコードで落ち、直した後に通る試験を足す。試験で再現できないもの (systemd・Samba の版など) は、何で確かめたかを行に書く。
- 読んで欠陥でないと分かったものは、根拠 (ファイル・関数) を行に書いて「✅ 欠陥なし」にする。
- 文書とコミットには、欠陥・根拠・直し方を書く。攻撃の手順は書かない。

## 終わったら

- 行ごとに prs を書く (欠陥なしで、コードを変えなかった行は不要)。
- 方針の全行が ✅ になったら、方針を `done/` に移す。
- 調査 `security-leftovers-remaining-2026-10-31.md` は、次の形に分ける (CLAUDE.md の分け方):
  - 済んだ部分は、元の名前のまま `done/` に置く。
  - 残る部分は、新しい `-remaining` に分ける。精査そのものの限界 (42 の最後の項目) は必ず残る。
- バックエンドを変えたら、dev の release を作り直す。
`````

## タスク 13: セキュリティ: 共同編集・写真 (46c・46d)

`````markdown
# タスク: セキュリティの精査の残りを直す (46c・46d)

- 方針: `docs/AI/plan/open/security-leftovers-fixes-2026-10-30.md`。このセッションで行うのは **46c・46d** の行だけ。
- 元の調査: `docs/AI/research/open/security-leftovers-remaining-2026-10-31.md` の同じ番号。詳しい事実は、`docs/AI/prs/security-review-fixes-2026-10-12.md` の該当する段の「気づいた別の問題」にある。
- 読む記憶: `security-audit-2026-09.md` と、下の行ごとの記憶。

## 行ごとの注意

- **46c**: 読む記憶: `collab-editing-lineage.md`。
  - `work_limit` に、`conflicting_items.clear()` とブロックの分割の作業量も数える。
  - 使い切った文書が、閉じたセッションとして残らないようにする。書き込み権のある 1 人が、共同編集を落とせない形にする。
  - `vendor/yrs` (registry の写しを path 依存で使っている) に次の検査と上限を入れる。vendor の変更は小さくし、印を付ける。上流への報告は所有者が行うと prs に書く。
    - `read_string` の `from_utf8_unchecked` を、検査付きにする。
    - `Range<u32>::decode` の `clock + len` を、検査付きの足し算にする。
    - `Any::decode` に入れ子の深さの上限を付ける。
- **46d**: 読む記憶: `photo-search-architecture.md`・`architecture-review-2026-10.md` (`photo_search_dirty`・`photo_cluster_exemplars`)・`control-names-convention.md`。
  - クラスタが 0 本になった人物を消せるようにする (SE-1)。API と画面の両方で、持ち主を確かめる。
  - `list_public_photo_assets` と `list_similarity_groups` を、重い読みの門に入れる。
  - lexical 索引 (FTS5) の文書から、隠れたフォルダの名前を外す (SE-5)。
  - PhotoExplorer の SSE が 429 で失敗した購読を作り直す。

## 守ること

- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。
- 欠陥ごとに、直す前のコードで落ち、直した後に通る試験を足す。試験で再現できないもの (systemd・Samba の版など) は、何で確かめたかを行に書く。
- 読んで欠陥でないと分かったものは、根拠 (ファイル・関数) を行に書いて「✅ 欠陥なし」にする。
- 文書とコミットには、欠陥・根拠・直し方を書く。攻撃の手順は書かない。

## 終わったら

- 行ごとに prs を書く (欠陥なしで、コードを変えなかった行は不要)。
- 方針の全行が ✅ になったら、方針を `done/` に移す。
- 調査 `security-leftovers-remaining-2026-10-31.md` は、次の形に分ける (CLAUDE.md の分け方):
  - 済んだ部分は、元の名前のまま `done/` に置く。
  - 残る部分は、新しい `-remaining` に分ける。精査そのものの限界 (42 の最後の項目) は必ず残る。
- バックエンドを変えたら、dev の release を作り直す。
`````

## タスク 14: セキュリティ: 利用者ごとの上限 (46b)

`````markdown
# タスク: セキュリティの精査の残りを直す (46b)

- 方針: `docs/AI/plan/open/security-leftovers-fixes-2026-10-30.md`。このセッションで行うのは **46b** の行だけ。
- 元の調査: `docs/AI/research/open/security-leftovers-remaining-2026-10-31.md` の同じ番号。詳しい事実は、`docs/AI/prs/security-review-fixes-2026-10-12.md` の該当する段の「気づいた別の問題」にある。
- 読む記憶: `security-audit-2026-09.md` と、下の行ごとの記憶。

## 行ごとの注意

- 方針 `chat-ui-feedback-remaining` の U6 (会話のファイル) が済んでから行う。添付の形が変わるため。今のコードを読む。
- 空き容量の下限は「最後の余白」を守るだけで、利用者ごとの上限が無い。チャットの送信 (添付) と、変換・高解像度化・生成の出力に、利用者ごとの同時数と、量・数の上限を付ける。
- 今ある仕組み (空きの下限・共有の割り当て・`services::user_jobs`) の上に載せる。設定は 1 つにつき `settings!` の 1 行。誤りは、両方の言語の分かる文にする。
- 試験: 上限が効く。失敗・取り消しのときに枠が返る。

## 守ること

- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。
- 欠陥ごとに、直す前のコードで落ち、直した後に通る試験を足す。試験で再現できないもの (systemd・Samba の版など) は、何で確かめたかを行に書く。
- 読んで欠陥でないと分かったものは、根拠 (ファイル・関数) を行に書いて「✅ 欠陥なし」にする。
- 文書とコミットには、欠陥・根拠・直し方を書く。攻撃の手順は書かない。

## 終わったら

- 行ごとに prs を書く (欠陥なしで、コードを変えなかった行は不要)。
- 方針の全行が ✅ になったら、方針を `done/` に移す。
- 調査 `security-leftovers-remaining-2026-10-31.md` は、次の形に分ける (CLAUDE.md の分け方):
  - 済んだ部分は、元の名前のまま `done/` に置く。
  - 残る部分は、新しい `-remaining` に分ける。精査そのものの限界 (42 の最後の項目) は必ず残る。
- バックエンドを変えたら、dev の release を作り直す。
`````

## タスク 15: セキュリティ: クライアントの小さな欠陥 (47a〜e)

`````markdown
# タスク: セキュリティの精査の残りを直す (47a・47b・47c・47d・47e)

- 方針: `docs/AI/plan/open/security-leftovers-fixes-2026-10-30.md`。このセッションで行うのは **47a・47b・47c・47d・47e** の行だけ。
- 元の調査: `docs/AI/research/open/security-leftovers-remaining-2026-10-31.md` の同じ番号。詳しい事実は、`docs/AI/prs/security-review-fixes-2026-10-12.md` の該当する段の「気づいた別の問題」にある。
- 読む記憶: `security-audit-2026-09.md` と、下の行ごとの記憶。

## 行ごとの注意

- **47a** モバイルの自動削除 (SE-50): サーバーが、ファイルの中身のハッシュを返せるかを確かめる。返せて、安全に変えられるなら、自動削除の基準に使う。ここには Flutter の実行環境が無い。確かめられないなら「✅ 行わない」と理由を書く。読む記憶: `mobile-app-photo-sync.md`。
- **47b**: `USDComposer` が、USDZ の中に無い外部のテクスチャを取りに行かないようにする。three を上げたときの見直し (FBX・`usdParse.ts`) は、コメントに残す。
- **47c**:
  - Netron の DocumentationSidebar の `entry.title` を、`innerHTML` でなく文字として入れる。
  - `files.rs` の `guard_user_content_with` が、`Sec-Fetch-Dest: xslt` の同じオリジンの取得を拒む。
  - 根に名前空間の接頭辞が付いた XHTML の章で、`sanitizeBookSection` が例外にならず、本が表示される。
- **47d** Mermaid: 枠から返った SVG を、入れる前にアプリの側でも無害化する。読む記憶: `spa-csp-preview-frames.md`。
- **47e** ドラッグ (SE-49): dragend が届かないときも、記録が次の操作まで残らない。

## 守ること

- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。
- 欠陥ごとに、直す前のコードで落ち、直した後に通る試験を足す。試験で再現できないもの (systemd・Samba の版など) は、何で確かめたかを行に書く。
- 読んで欠陥でないと分かったものは、根拠 (ファイル・関数) を行に書いて「✅ 欠陥なし」にする。
- 文書とコミットには、欠陥・根拠・直し方を書く。攻撃の手順は書かない。

## 終わったら

- 行ごとに prs を書く (欠陥なしで、コードを変えなかった行は不要)。
- 方針の全行が ✅ になったら、方針を `done/` に移す。
- 調査 `security-leftovers-remaining-2026-10-31.md` は、次の形に分ける (CLAUDE.md の分け方):
  - 済んだ部分は、元の名前のまま `done/` に置く。
  - 残る部分は、新しい `-remaining` に分ける。精査そのものの限界 (42 の最後の項目) は必ず残る。
- バックエンドを変えたら、dev の release を作り直す。
`````

## タスク 16: セキュリティ: ビューアの負荷 (47f)

`````markdown
# タスク: セキュリティの精査の残りを直す (47f)

- 方針: `docs/AI/plan/open/security-leftovers-fixes-2026-10-30.md`。このセッションで行うのは **47f** の行だけ。
- 元の調査: `docs/AI/research/open/security-leftovers-remaining-2026-10-31.md` の同じ番号。詳しい事実は、`docs/AI/prs/security-review-fixes-2026-10-12.md` の該当する段の「気づいた別の問題」にある。
- 読む記憶: `security-audit-2026-09.md` と、下の行ごとの記憶。

## 行ごとの注意

- 方針 `frontend-state-owners-2026-10-30.md` の S6 (EcadPreview) が済んでから行う。同じファイルを触るため。
- EAGLE の回路図の予算を、ファイル全体でなくシートごとにする (記憶 `eagle-binary-format.md`)。
- KiCad PCB のフットプリントの polygon・poly の点を、`MAX_PACKAGE_SHAPES` の予算に入れる (記憶 `kicad-format-version-drift.md`)。
- VoxPreview: 遠く離れたモデルで精度が荒れないよう、中心を寄せる。XYZI チャンクの数に上限を付ける。
- GenBank: `readExpr` が演算子ごとに残りの文字列を切り出すのをやめる。location の継続行と feature の数に上限を付ける。
- VcdPreview: 見えている行だけを書式化する。
- 試験: 合成した大きな入力で上限が効くこと。時間に頼らない形にする。普通のサンプルでは、e2e の画面が差 0。

## 守ること

- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。
- 欠陥ごとに、直す前のコードで落ち、直した後に通る試験を足す。試験で再現できないもの (systemd・Samba の版など) は、何で確かめたかを行に書く。
- 読んで欠陥でないと分かったものは、根拠 (ファイル・関数) を行に書いて「✅ 欠陥なし」にする。
- 文書とコミットには、欠陥・根拠・直し方を書く。攻撃の手順は書かない。

## 終わったら

- 行ごとに prs を書く (欠陥なしで、コードを変えなかった行は不要)。
- 方針の全行が ✅ になったら、方針を `done/` に移す。
- 調査 `security-leftovers-remaining-2026-10-31.md` は、次の形に分ける (CLAUDE.md の分け方):
  - 済んだ部分は、元の名前のまま `done/` に置く。
  - 残る部分は、新しい `-remaining` に分ける。精査そのものの限界 (42 の最後の項目) は必ず残る。
- バックエンドを変えたら、dev の release を作り直す。
`````

## タスク 17: セキュリティ: 未精査の範囲 (42)

`````markdown
# タスク: セキュリティの精査の残りを直す (42a・42b・42c・42d)

- 方針: `docs/AI/plan/open/security-leftovers-fixes-2026-10-30.md`。このセッションで行うのは **42a・42b・42c・42d** の行だけ。
- 元の調査: `docs/AI/research/open/security-leftovers-remaining-2026-10-31.md` の同じ番号。詳しい事実は、`docs/AI/prs/security-review-fixes-2026-10-12.md` の該当する段の「気づいた別の問題」にある。
- 読む記憶: `security-audit-2026-09.md` と、下の行ごとの記憶。

## 行ごとの注意

- 4 回目の精査で、誰も読んでいない範囲を読む。欠陥が確かめられたら直し、行に「何を読み、何が分かったか」を書く。
- **42a**:
  - 動画のキーフレームを、1 回の AI 解析にまとめて送るときの大きさ (記憶 `ai-analysis-image-is-not-the-original.md`)。
  - 可視性の再計算が、SQLite の書き込みの接続 (`Database::writer()`) を占める時間 (記憶 `vfs-fsevent-sqlite-writer.md`)。
  - アップロードの後に作る派生物 (HEIC の PNG・プレビュー・サムネイル) が、容量の下限と共有の割り当てに数えられているか (記憶 `media-job-gate-and-derivatives.md`)。
- **42b**: 同じオリジンで配る外部のスクリプト (EmulatorJS・Ruffle・Scratch の GUI) が、DOM やファイルから設定を読む道具にならないか。埋め込み方 (iframe・sandbox・CSP) を見る (記憶 `spa-csp-preview-frames.md`・`scratch-editor-preview.md`)。
- **42c**:
  - DXF と 3MF の展開の予算が、点と三角形を数えているか。
  - 3D ビューアが、汚された `Object.prototype` から値を読む箇所 (SE-46 は書く側だけを塞いだ)。
  - fit-file-parser が書いた値を読む箇所。
- **42d**: WebDAV の Basic のサインインで、LDAP が確かめた名前と、uid を決める NSS の名前が、別のアカウントを指しうるか (大文字小文字・Unicode の正規化・空白・ドメインの接尾辞)。食い違いを断る形にする。
- 範囲が広いので、42a〜42d を 1 つずつ終えて、行を ✅ にしてから次へ進む。

## 守ること

- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。
- 欠陥ごとに、直す前のコードで落ち、直した後に通る試験を足す。試験で再現できないもの (systemd・Samba の版など) は、何で確かめたかを行に書く。
- 読んで欠陥でないと分かったものは、根拠 (ファイル・関数) を行に書いて「✅ 欠陥なし」にする。
- 文書とコミットには、欠陥・根拠・直し方を書く。攻撃の手順は書かない。

## 終わったら

- 行ごとに prs を書く (欠陥なしで、コードを変えなかった行は不要)。
- 方針の全行が ✅ になったら、方針を `done/` に移す。
- 調査 `security-leftovers-remaining-2026-10-31.md` は、次の形に分ける (CLAUDE.md の分け方):
  - 済んだ部分は、元の名前のまま `done/` に置く。
  - 残る部分は、新しい `-remaining` に分ける。精査そのものの限界 (42 の最後の項目) は必ず残る。
- バックエンドを変えたら、dev の release を作り直す。
`````

## タスク 18: 設計の監査: 大きさを測る土台 (AR-89)

`````markdown
# タスク: 設計の監査の残りを直す (AR-89)

- 方針: `docs/AI/plan/open/architecture-review-leftovers-2026-10-30.md`。このセッションで行うのは **AR-89** の行だけ。AR-8 と AR-110 は「行わない」で済んでいる。AR-84 は方針 `frontend-state-owners-2026-10-30.md` の S7 で行う。
- 元の調査: `docs/AI/research/open/architecture-review-remaining-2026-10-26.md` の同じ ID の節。各節の「過去の決定」も読む。
- 読む記憶: `architecture-review-2026-10.md` と、下の行ごとの記憶。

## 行ごとの注意

- 方針 `frontend-state-owners-2026-10-30.md` が全部済んでから行う。同じビューアを触るため。
- 大きさを測るだけのために自前で `ResizeObserver` を作っているファイルを、共有のフック (`useElementSize` / `useElementWidth`) にする。
- それ以上のことをしている観測 (複数の要素を見る、キャンバスの視点に渡す、など) と、`ZoomablePreviewImage` は残す。画像の部品が 2 系統なのは、10-18 に決めたとおり。
- 読む記憶: `pan-zoom-and-lightbox.md`・`preview-extension-conflicts.md` (headless の virtual-time-budget は ResizeObserver を止める)。
- 触ったビューアの e2e の画面が、全部前の版と差 0 になること。

## 守ること

- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。
- 新しい形の約束を作ったら、その約束が崩れたときに落ちる番人の試験を足す (この監査の段は、どれもそうしてきた)。

## 終わったら

- 行ごとに prs を書く。名前は、方針の行に合う slug にする。
- 方針の全行が ✅ になったら、方針と調査 `architecture-review-remaining-2026-10-26.md` を `done/` に移す。まだ残る行があれば動かさない。
`````

## タスク 19: 設計の監査: 要らない export (AR-116)

`````markdown
# タスク: 設計の監査の残りを直す (AR-116)

- 方針: `docs/AI/plan/open/architecture-review-leftovers-2026-10-30.md`。このセッションで行うのは **AR-116** の行だけ。AR-8 と AR-110 は「行わない」で済んでいる。AR-84 は方針 `frontend-state-owners-2026-10-30.md` の S7 で行う。
- 元の調査: `docs/AI/research/open/architecture-review-remaining-2026-10-26.md` の同じ ID の節。各節の「過去の決定」も読む。
- 読む記憶: `architecture-review-2026-10.md` と、下の行ごとの記憶。

## 行ごとの注意

- ほかのセッションの段が全部済んでから、いちばん最後に行う。
- `apps/frontend-web/src` で、ほかのファイルが import していない関数・定数の `export` を外す。
- 残すもの:
  - テストだけが使う口 (`sameSubject`・`resetRowDragForTest`・`readEagleBinRecords` など)
  - 型
  - barrel の再 export
  - 動的な import、`e2e/` や設定のファイル (`vite.config.ts` など) から使うもの
- 手で推測せず、`node_modules/typescript` のコンパイラ API を使うスクリプト (か、注意深い import のグラフ) で洗い出す。
- 確かめ方: tsc・eslint の全体・vitest の全件・本番の build (`e2e/build.sh WORKTREE`)。

## 守ること

- 1 行ずつ直す。直して確かめたら、✅ を付けてコミット・push してから、次の行へ進む。
- 新しい形の約束を作ったら、その約束が崩れたときに落ちる番人の試験を足す (この監査の段は、どれもそうしてきた)。

## 終わったら

- 行ごとに prs を書く。名前は、方針の行に合う slug にする。
- 方針の全行が ✅ になったら、方針と調査 `architecture-review-remaining-2026-10-26.md` を `done/` に移す。まだ残る行があれば動かさない。
`````
