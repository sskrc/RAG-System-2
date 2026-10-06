# 段 B: 小さく独立したもの (2026-09-29)

方針: [research-open-backlog-2026-09-29.md](../plan/done/research-open-backlog-2026-09-29.md) の段 B。1 件ずつコミットし、ここに追記する。

## 36. AI チャットの道具定義の場所の引数

調査: remaining.md 36 (直したので本文から消した)。

| 何を変えたか | どこ |
| --- | --- |
| yt-dlp の 2 つ (`yt_dlp_download`・`yt_dlp_download_search`) は、保存先の引数を `output_path` だけにし、「既存のフォルダならその中・ファイル名まで含めた path ならその名前・省くと選択中のフォルダ・無いフォルダは先に create_directory」と説明した。ハンドラは `path` (同じもの) と `parent_path` (名前だけのときのフォルダ) も今までどおり読む | `ai_chat/schema.rs` |
| `image_upscale` は `source` と `output_path` だけにした (`source_uuid`・`path`・`parent_path` はハンドラだけが読む)。`output_path` の意味は道具の説明に元からある | `ai_chat/schema.rs` |
| `present_files` は `paths` と `note` だけにし、`paths` を必須にした (空ならハンドラが元から失敗を返す)。`path`・`target`・`targets`・`description` はハンドラだけが読む | `ai_chat/schema.rs` |
| `edit_file_replace` と `edit_file_lines` は別名を残し、「oldString と old は search、…の別名です」を道具の説明の 1 文にした。`oldString`・`newString` の引数ごとの説明はこの 1 文に移した | `ai_chat/schema.rs` |

### 決めたこと

- **編集の 2 つの別名は外さない。** 同じ日の [chat-prompt-fixed-overhead-2026-09-29.md](../plan/done/chat-prompt-fixed-overhead-2026-09-29.md) で、「他のハーネスで学習したモデルが使う引数名を受け止めるためにあり、何が効いているかを測る手段がまだ無い」として外さないと決めてある。計画の段 B を書いたときは、この判断を見落としていた。remaining.md 36 の懸念 (同じものか、組み合わせるものか、がスキーマから分からない) は、説明の 1 文で解く。
- **yt-dlp・image_upscale・present_files の別名は外す。** 上の理由は、このリポジトリが独自に付けた名前には当てはまらない。フォルダと名前が並んでいて、組み合わせるのかどうかが分からない形は、`write_file` を壊したもの (ai-chat-write-file-args-2026-09-27.md) と同じ。
- スキーマは `additionalProperties: false` なので、制約付きの生成では外した名前が出てこず、制約の無い生成ではハンドラが読む。どちらでも呼び出しは通る。
- 場所の引数が 1 つしか無い道具 (`list_files`・`inspect_file`・`delete_file`・`open_original_file` の `target`) には説明を足さない。組み合わせの曖昧さが無く、失敗も観測していないので、固定費を増やすだけになる。
- 引数ごとの説明より道具の説明の 1 文のほうが短い (別名 9 個で約半分)。固定費を増やさないために、そちらにした。

### 確認

- `cargo test --lib` 571 件通過 (1 件 ignored)。足したテスト: 場所の引数が 1 つずつであること (`save_and_present_tools_offer_one_location_argument`)、編集の別名の対応が説明にあり、その名前が全部スキーマにあること (`edit_tool_aliases_say_what_they_alias`)。
- 道具の定義の JSON (テスト用の state の 23 本。`native_tool_schema` を直列化した文字数) は 13,425 → 13,410 文字。引数ごとに説明を足した最初の版は 13,597 文字 (+172) だったので、上の形に直した。dev でチャットを送って測る方法は、共有の dev に会話を作るので使わなかった。

## W-25. CJK の強調が Markdown で閉じない

調査: remaining.md W-25 (直したので本文から消した)。

| 何を変えたか | どこ |
| --- | --- |
| `remark-cjk-friendly` と `remark-cjk-friendly-gfm-strikethrough` (tats-u/markdown-cjk-friendly、MIT、unified 11 用) を remark-gfm の後ろに足した。`**「…」**と`・`**重要です。**次`・`~~「旧説」~~は` が閉じる | `components/Markdown/remarkPipeline.ts`、`package.json` |
| remark のプラグインの並びを `GROWI_REMARK_PLUGINS` として別の .ts に出し、GrowiMarkdownPreview はそれを使う。テストが同じ並びで描けるようにするため (.tsx からは部品以外を export できない) | `components/Markdown/GrowiMarkdownPreview.tsx` |

Markdown を描くのは GrowiMarkdownPreview の 1 本だけなので、AI チャット・Markdown エディタのプレビュー・ipynb のセルが全部直る。

### どのくらい起きていたか

dev の `ai_chat_messages` を読み取り専用で数えた。回答 (assistant) で `**` を含む 72 件のうち、**22 件 (31%) に閉じない強調があった (36 か所)**。
数え方: `**…**` の内側の端が約物 (Unicode の P・S) で、外側が文字 (L・N) のもの。例: `**「一般的には東京が首都とされていますが、…」**と` (2026-09-23 に見つけた文そのもの)、`**音声ファイル（MP3）**で`、`**「アニメーションの概念」**を`。

### 確認

- `cjkEmphasis.test.tsx` 5 件 (react-markdown に同じ並びを渡して `renderToStaticMarkup`)。2 つのプラグインを外すと 4 件が落ち、戻すと通る。ASCII の強調・`2 ** 3`・`snake_case_name` は変わらない。
- vitest 全体 65 ファイル / 948 件、tsc・eslint のエラー 0。
- dev の実画面: /api/* を CDP で全部模擬し、上の文を含む会話を 1 つ返して AI チャットで開いた (共有の dev の会話は読まない)。`<strong>` が 3 つ (「…」・重要です。・b)、`<del>` が 1 つ、画面に残る `**` は `2 ** 3` の 1 か所だけ。

## W-21. clippy の警告を 0 にし、CI で失敗扱いにする

調査: remaining.md W-21 (clippy の部分を消した。`unwrap()` の数は残る)。

2026-09-29 に測り直すと、`cargo clippy --all-targets` の警告は 130 件 (場所の重複を除く)。

| 何をしたか | 件数 |
| --- | --- |
| `cargo clippy --fix` (機械的に直せるもの)。1 回目は、`chunks_exact(4)` → `as_chunks::<4>()` の書き換えが型の合わない関数を渡してコンパイルできず、全部が巻き戻った。その 1 か所を手で直してから通した | 44 |
| 手で直した: 引数の説明の字下げ、`Default::default()` の後の代入 → 構造体の初期化子、`sort_by` → `sort_by_key(Reverse)`、定数の `assert!` → `const _: () = assert!`、同じ中身の `if` の枝、`match` 1 本 → `if` / `if let`、`if let Err(_)` → `.is_err()`、`create(true)` に `truncate(true)`、複雑な型に名前 (`FaceMoveContext`・`FrameVector`・`SearchTextRow`・`NamedInodes`・`CachedQueryVector`) ほか | 36 |
| `Cargo.toml` の `[lints.clippy]` で切った: `too_many_arguments` (41。うち 7 は fuser の `Filesystem` の trait が決める引数)、`result_large_err` (9。Err は handler がそのまま返す axum の `Response`) | 50 |

CI (`.github/workflows/ci.yml`) の clippy は `--all-targets --no-deps --locked -- -D warnings` にして、`continue-on-error` を外した。
コメントが指していた `remaining.md 30` (無い番号) と `docs/problem/` (古いパス) も直した。

### `--fix` の書き換えで見直したもの

- **`collapsible_match` は、腕の中の `if` を match の guard に移す。** `FsEvent::FileDeleted { .. } if queue_tx.send(..).await.is_err() => { break }` のように、送信 (副作用のある `.await`) が guard に入った。後ろの腕が `_ => {}` なので動きは同じだが、guard が送るのは読み違えやすいので、送った結果を変数に受けてから `if` で見る形に戻した (`photo_event_worker.rs`)。`Some("audio") if whisper_enabled` のほうは guard がただの bool なのでそのまま使った。
- `collapsible_if` で結合した条件は、どれも `else` の無い入れ子だったので同じ意味。`{` の位置と字下げだけ rustfmt の形に直した (`cargo fmt` はリポジトリ全体がまだ整形されていないので、ファイル単位でも当てていない)。
- `is_multiple_of` (Rust 1.87) と `as_chunks` (1.88) は、依存がすでに 1.93 を要るので、要る版を上げない (監査の PA-314)。

### 確認

- `cargo clippy --all-targets --no-deps --locked -- -D warnings` が 0 件で通る。
- `cargo test --lib` 571 件通過、`cargo check --bins` 通過。
- dev の release ビルドと `rag-backend`・`rag-index-worker` の再起動。起動のログに error / panic は無い。
- VFS の回帰確認 (remaining.md の手順に xattr と rename を足したもの): git clone OK、create → unlink 300 回で EIO 0・p99 10.5 ms、`user.*` の set / get / remove、ディレクトリ内の rename。

### 気づいたこと

- セットアップは既存の Rust を上げない (`install_rust` は cargo があれば何もしない)。依存は 1.93 を要るので、古いホストでは再セットアップのビルドが止まる。同じ日に別のセッションも見つけて、監査の PA-314 (段 18) として足してある。

## W-23. Cargo.lock の重複バージョン

調査: remaining.md W-23 (閉じたので本文から消した)。

計画では「直接依存の rand を 0.8 → 0.10 に上げる」としていたが、測ると逆効果だった。

| クレート | 今コンパイルされている版 | 分かったこと | したこと |
| --- | --- | --- | --- |
| rand | 0.8.6 だけ | 0.8 は cookie・jsonwebtoken・rsa (num-bigint-dig)・oauth2 も使う。0.10.2 は Cargo.lock に載っているだけで (quinn-proto・zip の使っていない経路)、`cargo tree --target all -e all` にも release の成果物にも出てこない | 上げない。上げると 0.10 が 2 つ目としてコンパイルされる |
| sha1・hmac・digest | 0.10 / 0.11・0.12 / 0.13・0.10 / 0.11 の 2 つずつ | 新しい版は zip 8.6 の `aes-crypto` (pbkdf2 0.13・aes 0.9) だけが引いていた。残りの木 (axum 0.7・tungstenite・argon2・jsonwebtoken・hkdf) は 0.10 の世代 | zip の既定の機能から `aes-crypto` だけを外した |

Cargo.lock から 15 パッケージが消え、足されたものは無い (aes 0.9・block-buffer 0.12・cipher 0.5・cmov・const-oid 0.10・constant_time_eq・cpubits・crypto-common 0.2・ctutils・digest 0.11・hmac 0.13・hybrid-array・inout 0.2・pbkdf2 0.13・sha1 0.11)。
ほかの行の差分は、版が 1 つになった依存を名前だけで指すようになった分。

### `aes-crypto` を外しても変わらないこと

このリポジトリは `*_decrypt` を呼ばないので、暗号化されたエントリは機能の有無にかかわらず `by_index` が `Password required to decrypt file` で断る。
7z (`-mem=AES256`) と `zip -P` (ZipCrypto) で作った ZIP と、暗号化していない ZIP を、使い捨てのテストで両方の設定で開き、
`by_index_raw` の名前・圧縮方式・暗号化の印と、`by_index` の結果が同じであることを確かめた (テストはコミットしていない)。

### 確認

- `cargo test --lib` は既存の 571 件が通過 (同じ作業ツリーで別のセッションが書いている途中の PA-38 のテスト 1 件は、その変更の側のもの)。
- `cargo clippy --all-targets -D warnings` と `cargo check --bins` が通る。

### 気づいたこと

- 暗号化されたエントリが 1 つでもある ZIP は、一覧 (`archive/list`) も ROM の判定も全体が失敗する (`by_index(i)?`)。上の確認で、AES でも ZipCrypto でも起きることが分かった。remaining.md に W-27 として足した。

## 17 の途中: Monaco を CDN ではなくこのビルドから読む

調査: remaining.md 17 (同じ節に追記した)。別のセッションが書きかけで残したもの (`lib/monacoLoader.ts` と import 2 行) を、確かめてから入れた。

`@monaco-editor/react` はエディタを `@monaco-editor/loader` で読み、その既定は `https://cdn.jsdelivr.net/npm/monaco-editor@<版>/min/vs` だった。
どこも `loader.config` を呼んでいなかったので、エディタを開くたびに jsdelivr へ十数本の要求が出ていた。開いたファイルの種類が第三者に届き、
インターネットの無い環境ではエディタが開かず、第三者のスクリプトがこのオリジンで動く。y-monaco はこのビルドの Monaco を import するので、2 つが同時に動いていた。

| 何を変えたか | どこ |
| --- | --- |
| `loader.config({ monaco })` で、このビルドの `monaco-editor` を渡す。ワーカー (editor / ts / json / css / html) は Vite の `?worker` の chunk にし、`MonacoEnvironment.getWorker` で言語ごとに選ぶ | `lib/monacoLoader.ts` |
| 最初の `<Editor>` より前に import する (TextEditor・IpynbPreview。CollaborativeMonacoEditor は TextEditor の中でしか描かれない) | `Viewers/Code/TextEditor.tsx`、`IpynbPreview.tsx` |

### 確認

- dev の実画面 (/api/* を CDP で模擬): `.js` と `.json` を開いて、要求の宛先はこのアプリのオリジンだけ (jsdelivr は 0 本)。ワーカーは `.js` で ts.worker と editor.worker、`.json` で json.worker と editor.worker がこのビルドから起動し、構文の色分けと JSON の構文エラーの波線が出る。
- `vite build` が通り、ワーカーは別の chunk として出る (ts.worker 7.0 MB、css 1.0 MB、html 0.7 MB、json 0.4 MB、editor 0.25 MB。Monaco 本体の chunk は 3.8 MB)。どれもエディタを開いたときにだけ読まれる。chunk に残る `cdn.jsdelivr.net` の文字列は loader の既定値で、`loader.config` が上書きするので読まれない。
- vitest 67 ファイル / 975 件、tsc・eslint のエラー 0。
