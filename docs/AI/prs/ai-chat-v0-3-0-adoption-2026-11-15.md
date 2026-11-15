# ai-chat v0.3.0 を取り込んだ (S2e、2026-11-15)

前の段は [ai-chat-v0-2-0-adoption-2026-11-15.md](ai-chat-v0-2-0-adoption-2026-11-15.md)。ai-chat の `v0.3.0` は新しいバックエンドの道具 3 つ (`generate_3d`・`generate_video`・`speak`) と確認のカードの一般化を足した版で、ai-chat 側の記録は `ai-chat-release-v0-3-0-2026-11-15.md` (ai-chat)。壊れる呼び出しは 0。

RAG-System は AI らしい動作をしない。互換・旧名を救うコードは書いていない。push・タグ・Release はしていない。dev には載せていない。

## manifest の値 (`ai-chat-assets.manifest.json`)

`assets-dist.py pin` で `gh` から取った値 (4 つとも ai-chat の記録の表・`gh release view` の大きさと一致)。`release_tag` は `v0.3.0`。

| 資産 | 大きさ | sha256 |
| --- | --- | --- |
| `ai-chat-crates-v0.3.0.tar.gz` | 88,043 | `88e23173532e5a71c054aba398be9e11e2c14e5ee9d49ee1cd1b63f4b1305134` |
| `sskrc-chat-ui-0.3.0.tgz` | 2,267,626 | `29f7b75484326db1d86c2f39b0694d1be0c75f17f0d0f1ec04f0e0ee836ec296` |
| `sskrc-chat-types-0.3.0.tgz` | 14,017 | `5143450cef98f1a7538e94fb9809f68b0617947577f0d1c920a0f206d970aea3` |
| `sskrc-chat-sdk-0.3.0.tgz` | 96,216 | `f82cdeff81767f55c8b29fd140159f9afe9fdc9cbf014539e8a07d0e163559ce` |

(Python の SDK の 2 つと `SHA256SUMS` は RAG-System が読まないので manifest に入れない。)

版を合わせた場所: `package.json` の `pnpm.overrides` 3 つと `apps/frontend-web/package.json` の chat-ui・chat-types (`vendor-packages.py write`)・`pnpm-lock.yaml` (`pnpm install --lockfile-only`。`file:` の行・integrity・`version: 0.3.0`)・`apps/backend-rs/Cargo.lock` (`ai-host-contract` 0.2.0 → 0.3.0。`cargo check` が書いた)。

## `assets-dist.py pin` の件を直した

ai-chat の子は「`pin` は版つきの名前の束を探せず、`ai-chat-crates-v0.2.0.tar.gz` を `--tag v0.3.0` に pin しようとして落ちた」と報告した。

- 違い: `pin NAME` は manifest の行を **名前の完全一致**で探す。S2c・S2d では、先に manifest の行の `name`・`path`・`asset` を新しい版の名前に手で書き替えてから `pin` を流していた (S2c の記録に「行の name・path・asset を 0.2.0 の名前に替えて、pin で」とある) ので通った。ai-chat の子は古い名前のままの行に `pin` を向けたので「束がありません」で落ちた。`pin` 自体は版の名前の行を直さず、手で替えるのが前提だった。最上位の `release_tag` も `pin` は動かさず、手で替えていた。
- 直し (`scripts/assets-dist.py`): `pin` は、新しい名前 (`ai-chat-crates-v0.3.0.tar.gz`) の行が無ければ、**版の数字 (`\d+\.\d+\.\d+`) だけが違う行**を探して (2 つ以上当たれば止まる)、その行の `name` (束)・`asset` と `path` の末尾 (ファイル) を新しい名前に直す。manifest 自身のリポジトリの行を pin したとき、全部の行が `release_tag` を持つなら最上位の `release_tag` も動かす (どれかが最上位を引き継いでいるなら動かさない)。使い方は `pin <manifest> <新しい版の資産の名前> --tag <タグ>` を行ごとに流すだけで、手で替える所は無い。
- 試験 (`scripts/tests/test_assets_dist.py`): `test_pin_finds_a_row_by_the_name_of_the_new_version_and_renames_it` (束とファイルの 2 行・名前・path・`dir` が動かないこと・最上位の tag)。
- 今回はこの形で 4 行を流して通った (manifest を手で書いていない)。

## RAG-System が持つ道具の名前の表

3 つの道具は RAG-System の側で足すものが無かった。確かめたこと:

- `RouterService` (チャットの契約の側) を自前の型で読む所は無い。`rg RouterService` が当たるのは AI-Router の状態を返す `AiRouterServiceStatus` (文字列の `kind`) だけで、網羅していない。`cargo check` が通ることで、型の 3 つの追加 (`Tts`・`MeshGen`・`VideoGen`) に壊れる呼び出しが無いことも確かめた。
- チャットの道具の出し分けは AI-Router の `/v1/capabilities` と ai-chat のサーバーが決める。RAG-System の `tool_policy.rs` は道具の名前でなく**提供元** (`CHAT_PROVIDERS` の 5 つ: `builtin:media`・`builtin:web`・`builtin:generate`・`builtin:code`・`builtin:agent`) の名簿を持つ。新しい 3 つは `builtin:generate` (`chat-types` の `chatTools.generated.ts`) で、提供元の名簿は増えない。
- フロントの `ragCardKinds.ts` は確認のカードの種類を `Object.keys(CHAT_TOOLS)` (`@sskrc/chat-types/chatTools` — パッケージ側の表) から作る。0.3.0 の表に 3 つが入っているので、足さなくても出る。手書きの `OTHER_KINDS` はサーバー自身の名前 (`web_search`・`mcp_call` ほか) だけで、3 つは入らない。
- `generate_image`・`generate_music` を名指す所はプロンプトの文章 (`ai_chat/host_schema.rs`・`fs_host.rs`) と試験だけで、「出す道具の一覧」ではない。新しい道具の出力を保存の案内に足すかは文章の判断なので、触っていない。
- 画面の文言は chat-ui の `locales` が持つ (ai-chat が足した)。RAG-System の `i18n.ts` に道具の訳の表は無い。

## 検証

結果は下の表。Rust は `~/claude-heavy.sh` の枠 (6G・`CARGO_BUILD_JOBS=2`)、target は `~/rs-s2e-target` (終わったら消した)。

| 検査 | 結果 |
| --- | --- |
| `cargo check --lib --tests --workspace` | 通る (壊れる呼び出し 0。`ai-host-contract` 0.3.0・`ai-contract` 0.5.0・`ai-router-client` 0.5.0) |
| `cargo test -p fs --lib -- ai_router chat_server capabilities ai_chat` | 301 件が通る (ignored 1・失敗 0) |
| `vendor-packages.py check`・`assets-dist.py verify` (ai-chat) | OK |
| `assets-dist.py ensure` (ai-chat・ai-router の 2 つ) | OK (v0.3.0 の実物を取り、sha256 が合う) |
| `pnpm install --frozen-lockfile` → `tsc -b` | 通る |
| `python3 -I -m unittest discover -s scripts/tests` | 287 件が通る (skipped 28。新しい 1 件を含む) |
| `check-doc-links.py` | 1 件切れ: `docs/native-stack-distribution.md` の `../native-stack.manifest.json` (HEAD から。既知) |
| `check-code-doc-refs.py` | OK |

## 見られなかったこと

- 実画面 (dev・ブラウザ) での新しい 3 つの道具のカード・音声・動画・3D の見た目。実エンジン (VOICEVOX・COEIROINK・TripoSR・HyperFlow) と本物の AI-Router v0.5.0 とのつなぎ (ai-chat の記録のとおり未確認)。
- `eslint`・`vitest`・`vite build`・e2e。
