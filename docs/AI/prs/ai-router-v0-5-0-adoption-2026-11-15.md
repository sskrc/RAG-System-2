# 取り込む AI-Router の Release を v0.4.0 から v0.5.0 に替えた (S2d、2026-11-15)

前の段は [ai-router-v0-4-0-s2b-2026-11-14.md](ai-router-v0-4-0-s2b-2026-11-14.md)。AI-Router の `v0.5.0` は新しいバックエンド 3 系統 (`video-gen`・`mesh-gen`・`tts-wrapper`) と `router_mode` のアンロードを足した版で、AI-Router 側の記録は `new-backends-release-v0-5-0-2026-11-15.md` (ai-router)。壊れる呼び出しは 1 件と記されていて、この段で直した。

RAG-System は AI らしい動作をしない。新しい 3 つはチャットの道具なので、**RAG-System は使わない**。互換・旧名を救うコードは書いていない。タグ・Release・push はしていない。dev には載せていない。

## manifest の値 (`ai-router-assets.manifest.json`)

`assets-dist.py pin` で `gh` から取った値。AI-Router の記録の表と一致した。

| 資産 | 行 | v0.4.0 | v0.5.0 |
| --- | --- | --- | --- |
| `ai-router-crates-v0.5.0.tar.gz` | `bundles` (`size`・`sha256`) | 150,096 | 154,456・`c44250d3082f495873a128a1480722255ea5f3c27eec07acbeb7824a27565350` |
| `sskrc-ai-router-types-0.5.0.tgz` | `files` (`size`・`sha256`) | 6,476 | 6,840・`ccd6696c80c51be8d6e5b435ef65e4e89c2847edd42dc2c6565026390318faaa` |

## 版を合わせた場所

| 場所 | 変更 |
| --- | --- |
| `apps/frontend-web/package.json`・`package.json` の `pnpm.overrides` | `@sskrc/ai-router-types` を 0.5.0 (`vendor-packages.py write`) |
| `pnpm-lock.yaml` | 6 行: `file:` の行・`integrity` (sha512)・**`version: 0.5.0`** (これを直し忘れると `pnpm install --frozen-lockfile` が「Package name mismatch」で止まる)。`--frozen-lockfile --offline` で入ることまで確かめた |
| `apps/backend-rs/Cargo.lock` | `ai-contract`・`ai-router-client` が 0.4.0 → 0.5.0 (2 行。`cargo check` が書いた) |
| `docs/architecture.md`・`docs/assets-distribution.md` | 「AI-Router の Release」を `v0.5.0` に |

## 直したもの

- `apps/backend-rs/src/services/ai_router.rs` の `test_engines()` (`#[cfg(test)]`): `Engines { … }` を全欄で並べていて `mesh_gen`・`video_gen` が足りず E0063 だった。`..Default::default()` を足した (2 欄は `None` で、RAG-System の試験の router は動画・メッシュのエンジンを持たない)。
- `ServiceKind`・`Family`・`capabilities` を網羅 (`match`) している所は RAG-System に無かった。使っているのは `ServiceKind::{Llm, Ocr, Whisper, Faces, Clip, Embedding, Tts, Separation, Upscale}` の個別の指名と `of_service` だけで、新しい種類は何も変わらない。`tsc -b` も通る (型の `Family`・`AI_SERVICE_TRAITS` を網羅する表が RAG-System の側に無い)。

## 使わないことの試験

`services::ai_router::tests::video_and_mesh_generation_are_not_used_here`: `test_engines()` の `video_gen`・`mesh_gen` が `None` なこと、と、本番の行 (`production_lines`) に `VideoGen`・`MeshGen`・`TtsWrapper`・`Triposr`・`Hyperflow`・`video_gen`・`mesh_gen`・`JobKind::Video/Mesh` が無いこと。将来 RAG-System がこれらを使いたくなったら、この番人が止める (使う方針に替えるなら、先にここを外す理由を記録に書く)。

## 検証

結果は下の表。Rust は `~/claude-heavy.sh` の枠 (6G・`CARGO_BUILD_JOBS=2`)、target は `~/rs-s2d-target` (終わったら消した)。

| 検査 | 結果 |
| --- | --- |
| `cargo check --lib --tests --workspace` | 通る |
| `cargo test -p fs --lib -- ai_router capabilities speech index_router` | 34 件が通る (新しい 1 件を含む) |
| `cargo test --workspace --locked --no-fail-fast` | fs 1,495 件・rag-core 303 件が通る。fs の 1 件 `api::files::delete_name_tests::a_folder_of_the_callers_own_is_deleted_whole` は全体の中で落ちたが、単独では通る (S2b の記録にある、前から揺れる試験。型の版とは関係ない) |
| `vendor-packages.py check`・`assets-dist.py verify` | OK |
| `pnpm install --frozen-lockfile --offline` → `tsc -b` | 通る |
| `python3 -I -m unittest discover -s scripts/tests` | 285 件が通る (skipped 28) |
| `check-doc-links.py` | 1 件切れ: `docs/native-stack-distribution.md` の `../native-stack.manifest.json`。HEAD (`b222238e`) の時点からあるもので、本物の作業ツリーでは別のセッションがその文書を消している最中。この段とは関係ない |
| `check-code-doc-refs.py` | `ui-kit-container-v0.2.0-2026-11-12.md` を指すコメント 2 つが切れている。HEAD からあり、この段とは関係ない |

## 見られなかったこと

- 実際の AI-Router v0.5.0 のサーバーとの結合は流していない (`example-ai-router` への反映の後に確かめる)。dev には載せていない。
- 実エンジン (VOICEVOX・COEIROINK・TripoSR・HyperFlow・llama.cpp router mode) は、AI-Router の記録のとおり未確認。RAG-System は使わないので影響しない。
- フロントの `eslint`・`vitest`・`vite build` は流していない (型の版だけの変更で、読むのは `./userJobs` だけ。`tsc -b` で型を見た)。

## dev に入れる順番

S2b と同じ。**取り込む側 (RAG-System・ai-chat) を先に dev に入れ**、最後に `example-ai-router` を v0.5.0 に替える (古い `ai-router-client` は新しい `capabilities` を読めない)。fs の release バイナリを作り直し、サイドバーの版 (`/system/version`) がコミットと同じか確かめる。
