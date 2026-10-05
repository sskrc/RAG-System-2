# research/open に残っているものの進め方 (2026-09-29)

> **2026-10-05 に分けた。** 済んだ段 A と段 B の 4 件 (36・W-25・W-21・W-23) をこの文書に残し、残り (段 B の 17・W-26、段 C〜G) は [research-open-backlog-remaining-2026-10-05.md](../open/research-open-backlog-remaining-2026-10-05.md) に移した。残りの直し方は、そちらの「決めたこと」で一部を改めた。

調査: [remaining.md](../../research/open/remaining.md) (常設の残課題表)・[project-audit-2026-09-25.md](../../research/open/project-audit-2026-09-25.md) (全体監査 PA-n)。
監査の直し方は、既にある [project-audit-fixes-remaining-2026-09-28.md](../open/project-audit-fixes-remaining-2026-09-28.md) (段 4〜21) にある。

この文書で決めるのは 2 つ。

1. remaining.md の未解決のうち、計画の無かった 17 節を、どう直すか (または直さないか)。
2. それと監査の計画を、どの順で進めるか。

PA-n の直し方はここに書き写さない。監査の計画の段番号 (段 4〜21) で指す。この文書の段は、番号とぶつからないように A〜G で呼ぶ。

## 今の状態 (2026-09-29 に今のコードと照らし合わせた)

| 文書 | 未解決 | 計画 |
| --- | --- | --- |
| remaining.md | 17 節と「実機確認が残っている修正」の 5 件。17 節のうち ⏸ が 2 (10・33)、実機の確認だけのものが 1 (35) | 無かった → この文書 |
| project-audit | 本文と計画の上では 275 件。実際には 274 件 (PA-33 は直っている。下の 1 つ目) | 監査の計画 |

照らし合わせで分かった、記録と今のコードのずれ (段 A で調査の側を直す):

- **PA-33 は e6e9485 で直っている**。サーバーのセッションに `session_id` を持たせ、系統が変わったらクライアントが乗り換えて手元の差分を載せ直す ([collab-edit-doubling-on-restart-2026-09-29.md](../../prs/collab-edit-doubling-on-restart-2026-09-29.md))。監査の計画に書いた直し方 (エポック → 退避して載せ直す) そのものだが、調査にも計画にも反映されていない。段 5 の順序の「PA-33 (エポック) → PA-217」の前提は、もう満たされている。
- **PA-107 の前半は e6f06a8 で消えた**。本文を読むのが FullPreviewOverlay の 1 か所 (AbortController と key 付き) になり、FileExplorer.tsx の該当箇所は無くなった。後半 (CollaborativeMonacoEditor の `model.setValue` → onChange → `typedBeforeReadyRef`) は [CollaborativeMonacoEditor.tsx:502-518](../../../../apps/frontend-web/src/components/FileExplorer/Viewers/Code/CollaborativeMonacoEditor.tsx#L502-L518) に残っている。
- **remaining.md 28**: `AIChat.tsx` が 2,875 → **3,923 行** (useState 12 → 21、useRef 19 → 25)。「3,000 行超は 0」が崩れた。ほかは FileExplorer 2,807・PeopleWorkspace 2,560・FullPreviewOverlay 2,062・PhotoExplorer 1,988。
- **remaining.md W-22**: アイドル時は、delete・repath・index の 3 キューを 1 回の長ポーリング (20 秒) で待つようになっている ([rag_index_worker/mod.rs](../../../../apps/backend-rs/src/workers/rag_index_worker/mod.rs))。毎周 claim するのは、モデルの 3 キュー (dispatch_stages) と上の 3 キュー。「6 キューを順に」という記述と「96/分」は古い。
- **remaining.md W-23**: rand は 0.8.6 と 0.10.2 の 2 つ (0.9 は消えた)。sha1 0.10/0.11・hmac 0.12/0.13・digest 0.10/0.11 は残っている。
- [ci.yml](../../../../.github/workflows/ci.yml) のコメント 2 か所が、無い番号 (`remaining.md 30`) と古いパス (`docs/problem/`) を指している。clippy の話は今は W-21 にある。
- `vision-model-fallback-2026-09-21.md` は、作業ツリーでは research/open から done に移してあるが、コミットされていない (このセッションの変更ではない)。README の research/open の表にも残っている。中身は「今どうなっているか」の確認で、残りの 1 件 (既定値の複製) は remaining.md 8 にある。

変わっていないことを確かめたもの: W-1 (TTL の既定は 1 秒・Notifier も LRU も無い・`mount2` のまま)、4、W-4 (`reqwest::blocking`・timeout 120 秒)、8 (既定モデル名が 4 か所・`score_threshold` 0 件)、36 (別名がスキーマに並んだまま。photo_search だけは PA-308 で直した)、W-19 (root 所有のディレクトリがある)、W-24、W-25 (Markdown はどこも `GrowiMarkdownPreview` の 1 本。CJK の強調の対策は無い)、W-26、17、W-21。

## 決めること (着手の前に)

推奨を先に書いた。異論が無ければ推奨で進める。

| # | 項目 | 選択肢 | 推奨 |
| --- | --- | --- | --- |
| 1 | W-19 `apps/backend-rs/branding.__root_backup/` (root 所有。2026-07-25 の古いロゴ 9 個) | 捨てる / 作業ツリーの外へ退避する | 退避する (`sudo mv`。後で戻せる)。どちらも sudo が要るので、ユーザーが実行する |
| 2 | W-4 gdrive バックエンドを実際に使う予定 | ある → クライアントを async にし、バックエンドの境界を `async_trait` にする (L) / ない → gdrive に触れうるハンドラを `spawn_blocking` に包み、timeout を 120 → 30 秒にする (M) | 予定が無ければ後者。どちらも段 12 (PA-32・PA-73〜76) と同じ PR |
| 3 | 使い捨ての dev (LXD コンテナ) を 1 台作る | 作る / 作らない (書き込みの要る確認は単体テストだけ) | 作る。ホストの空きは 112 GB (使用率 88%) なので、AI のネイティブスタックを入れない最小構成にする。段 E・段 C の 4・監査の段 18 の確認で同じ台を使う |
| 4 | `vision-model-fallback-2026-09-21.md` の移動 (コミットされていない) | done のままコミットする / open に戻す | done のまま、段 A でコミットする |
| 5 | W-26 入れ子のスクロール領域 | 広げて機械検査を足す / 行わない | 広げる。変更の大きさは理由にしない (2026-09-19 のユーザーの指示)。代わりに、`overflow: auto` を書いたら `.ui-oscroll` も書くことをテストで固定する |
| 6 | 8 の後半 (Qdrant の `score_threshold`・リランカ) | 判定済みのクエリ集で測ってから決める / 行わない | 測る。写真検索の 20 クエリと同じ形で、文書の 20 クエリを作る |

**決めたこと (2026-09-29、ユーザーから一任された)**: 1 は退避。ただしこのセッションには sudo が無いので、ユーザーが `sudo mv apps/backend-rs/branding.__root_backup <作業ツリーの外>` を実行するまで W-19 は残る。2 は実運用の予定が分からないので後者 (spawn_blocking + timeout 30 秒)。3・4・5・6 は推奨どおり。別のセッションが書きかけで残した Monaco のローカル化 (17 の途中) は、確かめて入れた。

## 全体の順番

1. **段 A** (文書だけ)。最初の 1 コミット。
2. **段 B の 36・W-25・W-21**。小さく、ほかと独立している。W-21 で CI の clippy を fatal にしておくと、この後の数百件の修正で警告が増えない。
3. **監査の計画の段 4 → 5 → 6 → …**。順番と理由は監査の計画の「順番の理由」のとおり (critical の PA-186 を含む段 5 と、認可の段 6・7 が先)。その途中に次を挟む。
   - 段 E-0 (使い捨ての dev) は、段 6 に入る前に作る。認可・共有・上書きの段は、書き込みの要る確認が多い。
   - 段 C の 4 は、監査の段 10 の前に基準を測り、段 10 の後にもう一度測る。
   - 段 D の各項目は、前提の段の後 (段 D の各行に書いた)。
   - 段 E の各確認は、関係する監査の段の後 (段 E の各行に書いた)。
4. **段 B の W-23・17・W-26 と段 C の W-22・8** は、監査の段の合間に 1 件ずつ入れる。
5. **段 G** (記録) は最後。

## 検証

監査の計画の「検証」の節と同じ (Rust は `rag-system-dev` で `cargo test --lib`・release ビルド・再起動。フロントは eslint・tsc はホスト、vitest はコンテナ。画面は /api/* を CDP で模擬する)。この文書に固有のもの:

- 共有の dev にはリクエストで書き込まない。書き込みの要る確認 (共有リンクの作成・Collabora での保存・写真の全再索引・ミラー) は、段 E-0 の使い捨ての dev でやる。
- 計測 (段 C) は、測った条件と数字を prs に残す。数字が問題にならなければ、理由を書いて閉じる (remaining.md から消す)。
- 直した節は remaining.md から消す (番号は振り直さない)。部分だけ済んだ節は `[~]` にして残りだけに縮める。

## 進捗

| 段 | 内容 | 件数 | 状態 |
| --- | --- | --- | --- |
| A | 記録を今のコードに合わせる | 5 | ✅ 2026-09-29 |
| B | 小さく独立したもの | 6 | 36・W-25・W-21・W-23 は ✅。17・W-26 は残りの文書へ |
| C | 測ってから決めるもの | 3 | 残りの文書へ |
| D | 設計の変更 (着手のときに別の plan に切り出す) | 4 | 残りの文書へ |
| E | 実機での確認 | 7 | 残りの文書へ |
| F | 監査の計画 (段 4〜21) | 件数は監査の計画の冒頭 | 監査の計画の進捗表で追う (2026-09-29 に段 4 の PA-38・PA-189、段 5 の PA-186・PA-34・PA-217・PA-40) |
| G | 記録 | — | 残りの文書へ |

規模: S = 1 か所・数十行、M = 数か所・テスト込み、L = 設計の変更。

---

## 段 A. 記録を今のコードに合わせる

文書だけのコミット。コードは触らない。

- [x] ✅ PA-33 を監査の計画で ✅ にし (e6e9485 と、その prs を指す)、調査の本文から消す。件数を 275 → 274 (high 46 → 45) に直す。段 5 の「順序」の文から PA-33 を外す。
- [x] ✅ PA-107 の本文を今の場所に書き直す (前半は e6f06a8 で消えた・後半は CollaborativeMonacoEditor に残る)。監査の計画の PA-107 の直し方も、後半だけにする。
- [x] ✅ remaining.md の 28・W-22・W-23 の数字と記述を、上の「今の状態」の値にする。28 の本文に「AIChat.tsx が 3,000 行を超えた。段 D の 28 で分ける」を足す。
- [x] ✅ `vision-model-fallback-2026-09-21.md` の移動をコミットし、README の research/open の表から外す (決めること 4)。
- [x] ✅ 監査の計画の「進め方」に、「各段の着手のときに、その段の項目を今のコードと照らし合わせる」を足す。09-28 以降のコミット (段の外で入った修正) で、PA-33・PA-107 のように、記録されないまま直った項目があったため。

## 段 B. 小さく独立したもの

- [x] ✅ **36** (M) AI チャットの道具定義。別名をスキーマから外し (ハンドラは今までどおり別名も読む。PA-308 と `write_file` と同じ形)、場所の引数にだけ 1 行の説明を足す。 **→ 2026-09-29**: 場所の引数は 1 つにした (yt-dlp の 2 つは `output_path` だけ・image_upscale は `source` と `output_path`・present_files は `paths` と `note`)。編集の 2 つは、09-29 の固定費の判断 (chat-prompt-fixed-overhead-2026-09-29.md で「他の道具の別名は外さない」) に従って別名を残し、どれが何の別名かを説明の 1 文にした。定義の JSON は 13,425 → 13,410 文字。上の箇条のうち編集の 2 つは、この判断で置き換えた ([research-open-backlog-small-fixes-2026-09-29.md](../../prs/research-open-backlog-small-fixes-2026-09-29.md))
  - `edit_file_replace`: 11 → 5 (`target`・`search`・`replace`・`patch`・`replace_all`)。
  - `edit_file_lines`: 8 → 5 (`target`・`start_line`・`end_line`・`replacement`・`expected_text`)。
  - `present_files`: `paths` と `note` だけにする (1 件のときも `paths`)。
  - `image_upscale`: `source`・`model_id`・`output_path`・`save_to_storage`。`output_path` に「保存先のファイルの path か、既存のフォルダの path」と書く。
  - yt-dlp の 2 つ: 保存先の引数を 1 つにする。どれにするかは、ハンドラの読み方 (無いフォルダ名はファイル名として読み、拡張子を補う) を見て決め、説明に書く。
  - 検証: 固定費を dev で測る (PA-308 と同じ測り方。今は 7,430 トークン)。増えていないこと。スキーマに別名が無いことと、ハンドラが別名を読むことの単体テスト。
- [x] ✅ **W-25** (S) CJK の強調。`GrowiMarkdownPreview` の remarkPlugins に `remark-cjk-friendly` を足す (AI チャット・Markdown エディタ・ipynb はどれもこの 1 本を通る)。`**「…」**と` が強調になることを vitest で固定する。gfm の打ち消し線 (`~~`) にも同じ穴があれば、同じ作者の gfm 用のプラグインも足す。 **→ 2026-09-29**: `remark-cjk-friendly` と `remark-cjk-friendly-gfm-strikethrough` (2.3.1) を足し、remark の並びを `remarkPipeline.ts` に出した。dev のチャットの回答 72 件 (`**` を含むもの) のうち 22 件・36 か所が閉じていなかった ([research-open-backlog-small-fixes-2026-09-29.md](../../prs/research-open-backlog-small-fixes-2026-09-29.md))
- [x] ✅ **W-21** (M) clippy。測り直す → `cargo clippy --fix` で機械的に直せるものを直す → 残り (`too_many_arguments` など) は、直すか、理由を書いて allow する → CI の clippy を fatal にし、ci.yml のコメントを W-21 とファイル名だけに直す。`unwrap()` の数は、監査の段 10 の PA-28 (VirtualFS の unwrap を洗う) に任せ、ここでは数えない。 **→ 2026-09-29**: `clippy --fix` で 44 件、手で 36 件を直し、`too_many_arguments` 41・`result_large_err` 9 は Cargo.toml の `[lints.clippy]` で理由付きで切った。`clippy --all-targets -D warnings` は 0 件で、CI の clippy を失敗扱いにした ([research-open-backlog-small-fixes-2026-09-29.md](../../prs/research-open-backlog-small-fixes-2026-09-29.md))
- [x] ✅ **W-23** (S) Cargo.lock の重複。直接依存の rand を 0.8 → 0.10 に上げる (`thread_rng` → `rng`、`gen_range` → `random_range`)。sha1・hmac・digest は `cargo tree -d` で親を確かめ、直接依存を上げれば消えるものだけ消す。上流が RC に依存していて消せないものは、理由を書いて残す。 **→ 2026-09-29**: 上の見立ては違った。rand 0.8 は cookie・jsonwebtoken・rsa・oauth2 も使うので、直接依存を 0.10 に上げると、今は 1 つしかコンパイルされていない rand が 2 つになる (0.10.2 は Cargo.lock にあるだけでビルドされない)。上げない。sha1・hmac・digest の新しい版は zip の `aes-crypto` だけが引いていたので、それを外して 15 パッケージを落とした。途中で見つけた「暗号化された ZIP は一覧ごと失敗する」を remaining.md W-27 に足した ([research-open-backlog-small-fixes-2026-09-29.md](../../prs/research-open-backlog-small-fixes-2026-09-29.md))
- 17・W-26 は残りの文書へ移した。

## 段 C〜G

[research-open-backlog-remaining-2026-10-05.md](../open/research-open-backlog-remaining-2026-10-05.md) へ移した。
