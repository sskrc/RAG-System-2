# チャットの曲の道具を AI-Router v0.14.0 に合わせた (2026-12-14)

方針は plan `music-chat-quality-2026-12-14.md`。AI-Router の側は sskrc/ai-router#27 (向こうの `music-gen-quality-2026-12-14.md`・`release-v0-14-0-2026-12-14.md`)。

## 変えたこと

- **AI-Router v0.14.0 を取り込んだ**: `ai-router-assets.manifest.json` を `assets-dist.py pin` で v0.14.0 に (sha256 は向こうの記録の表と一致: crate の束 `3c5582fb…`・types の tgz `61d18d7e…`)。`package.json` の override と `apps/frontend-web/package.json`、`pnpm-lock.yaml` (tgz の名前・integrity `sha512-V9weV86K…`。0.13.0 の tgz で同じ計算が前の integrity と合うことを見た)、`apps/backend-rs/Cargo.lock` (`ai-router-client`・`ai-contract`・`llm-wire`)、CLAUDE.md の版。
  - `MusicCapabilities` に `qualities` が増えた。`api.generated.ts` を書き直し、生成の一覧 (`response_types.rs`) に `MusicQuality` を足した (足さないと `Array<MusicQuality>` の型が無い)。
- **`quality`** (`media.rs`):
  - `music_qualities`: エンジンが `qualities` で言った段。`quality_property` は、その段だけを `enum` にした任意の欄。
  - `generate_music`・`generate_music_ace_step` は `music_properties` で、`cover_music` はカバーの行く先 (`cover_engine`: YuE2-Turbo の行があればそれ、無ければ `music-gen`。実行の選び方と同じ) のエンジンで出す。`generate_music_turbo`・`transcribe_music` には出さない。
  - `check_quality`: 言っていない段は、AI-Router に頼む前にモデルへ直させる (`duration` と同じ)。実行では `quality` を `params` にそのまま入れる。
- **`transcribe_music` の既定の `plan`**: `plan` を省いたら、エンジンが `full` を受けるとき `full` を送る。YuE2-V100 が参照音声付きの既定を `melody` (コード記号なし) にしたため、送らないと前と違う楽譜になる。説明も「melody は旋律だけ (コード記号なし)、full は旋律とコード記号。省くと full。」にした。

## 試験

- 新しい試験 `a_song_tool_offers_the_qualities_its_engine_says` (言わなければ出さない・言った段だけの `enum`・必須にしない・言っていない段と言わないエンジンへの段は直させる・`music-gen` のカバーには出し YuE2-Turbo のカバーには出さない・ACE-Step・何も言われていなければ出さない)。
- `a_transcription_asks_a_score_alone_with_a_plan_the_engine_takes` に、省いたら `full`・説明の「省くと full」。
- `cargo test --workspace` (`RAG_WRITE_GENERATED=1`): `fs` 1,745 通過 (2 ignored) ほか全部通った。落ちたのは `rag-core` の `logging::tests::source_tree_logs_through_tracing_not_the_console` の 1 つだけで、この変更の前から落ちている (12-11 の `682fd810` が `src/ai_chat/design/import/tests.rs` に足した `println!` が許しの一覧に無い)。この変更では触っていない。
- `cargo clippy --workspace --all-targets`: 出たのは既存の `design_page.rs` の 1 件だけ。

## dev に入れた (2026-12-14)

| | 前 | 後 | 流した回 |
| --- | --- | --- | --- |
| dev (`example-dev`) | 12-14 00:10 に起動したもの | `facbb90b` | `./async-setup.sh --dev rag-dev.toml` 1 回 (11:25:06〜11:31:28、6 分 21 秒、終了コード 0) |

- `systemd-run --user` の一時ユニットで流した。DB の形の変更は無いので、DB は触っていない。demo・lan には触っていない (利用者の指示は dev だけ)。
- 確かめたこと: `rag-backend`・`rag-index-worker`・`caddy` が active。`fs` は 11:31:26 のビルドで、起動後の journal に warning 以上は無い。
  `:28080/` は 200。dev の AI-Router のトークンで `example-ai-router` (v0.14.0) の `/v1/engines` を読むと、`music-gen`・`ace-step` の `qualities` はどちらも `[]`
  (YuE2-V100・ACE-Step の層がまだ言わない) なので、dev のチャットの道具に `quality` はまだ出ない。
- `example-ai-router` は先に v0.14.0 に入れ替わっている (向こうの `release-v0-14-0-2026-12-14.md`)。古い `ai-router-client` (0.13.0) は知らない欄 `qualities` を読み飛ばすので、入れ替えの間も壊れない。

## 残り

- YuE2-V100 が `qualities` を言うまでは、dev の `generate_music` に `quality` は出ない (sskrc/ai-router#27 に YuE2-V100 がすることを書いた)。言ったあと、品質ごとに作って聴き比べるのは利用者 (user-actions の U60 へ移した)。
- 画面の型: dev の画面は vite の開発サーバーで、型の確かめはしない。dev のコンテナで `rag-frontend-dev` として `tsc -b --noEmit` を流し、通った (`node_modules` の `@sskrc/ai-router-types` は 0.14.0)。
- demo・lan は入れ替えていない。そちらの `transcribe_music` は、まだ `plan` を省いて頼む (YuE2-V100 の既定が `melody` になったので、コード記号の無い楽譜になる)。
- 採譜の `json`・`midi` (YuE2-V100 の `/api/ai/transcribe` の `format`) は AI-Router の約束に入れていない。研究 `chat-transcribe-music-lead-sheet-only-2026-12-14.md` (採譜が旋律だけ) と関わるので、取り込むかは利用者が決める。
