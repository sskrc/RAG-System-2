# Issue #25 (画像生成に入力画像) と #30 (写真の背景を消すジョブ): AI-Router v0.11.0 と取り込み (2026-12-04)

方針は `github-issues-19-30-2026-12-04.md` (plan の #14・#15・#21・#22)。事実は同じ名前の research。
利用者は 12-04 に「両方のリポジトリで実装する」と決めた。AI-Router の側の記録は `img2img-2026-12-04.md` (plan・prs) と
`release-v0-11-0-2026-12-04.md` (prs)。

## AI-Router (sskrc/ai-router)

| コミット | 中身 |
| --- | --- |
| `2206eab` | 入力画像から作る `POST /v1/images/edits` と `JobKind::BackgroundRemoval` |
| `a0bb786` | 版を 0.11.0 にした (タグ `v0.11.0`) |
| `6d5d948` | Release の記録 |

`2206eab` の中身:

- `POST /v1/images/edits` (multipart。OpenAI の道)。
- エンジンの約束: `GET /api/ai/image` の `image_input` と、multipart の `generate` (`options`・`image`・`strength`)。
- 受けないと分かっている行は `400 image_input_not_supported`。プロンプトだけで作り直さない。
- `GET /v1/engines` の `image-gen.image_input`。
- `ai-router-client` の `ImageRequest::{picture, strength}`。

Release `v0.11.0` の資産:

| 資産 | sha256 |
| --- | --- |
| `ai-router-crates-v0.11.0.tar.gz` | `327c0854…` |
| `sskrc-ai-router-types-0.11.0.tgz` | `2a95ca2e…` |

## 取り込み (このリポジトリ)

- `ai-router-assets.manifest.json` を `v0.11.0` にした (`assets-dist.py pin`。types の行は手で同じ形に)。
- 版を上げた所:
  - `Cargo.lock` (`ai-contract`・`ai-router-client`・`llm-wire` の 0.11.0)。
  - `package.json` の overrides・`apps/frontend-web/package.json`・`pnpm-lock.yaml` (tgz の名前・integrity・`version: 0.11.0`)。
    integrity は tgz の sha512 で、前の版の値が lock と一致することを確かめてから書いた。
  - `CLAUDE.md` と `docs/assets-distribution.md` の版。
- dev コンテナの `node_modules` は、Vite のユニットと同じ `pnpm install --frozen-lockfile` (`rag-frontend-dev`) で 0.11.0 にした。
- `services/ai_router.rs` の試験の `ImageEngines` に `image_input: None` を足した。

## #30 写真の背景を消すジョブ

- ジョブの種類 `background-removal` を足した。
  - `services/user_jobs/background_removal.rs` を新しく置いた。
  - 元を PNG にする手順は、拡大と同じ `write_png_for_router` (HEIC・PSD なども読める)。
  - 背景を消すのは AI-Router の `POST /v1/images/background-removal` (`rgba`) への 1 回の要求。ジョブの取り消しで要求を捨てる。
  - 答えは PNG の署名と大きさ (512 MiB まで) を確かめてから置く。
- 出力は元の隣の `<名前>-nobg.png`。名前がぶつかれば、空いている名前にする (ジョブの枠組みの `create_unique`)。
- 始められるのは、AI-Router が `GET /v1/engines` で `background-removal` を言っているときだけ (`background_removal_served`)。
  `GET /jobs/capabilities` の `background_removal.extensions` は、拡大が読む拡張子と同じ。
- API: `POST /jobs` に `{"kind": "background-removal", "source_uuid", "save_to_storage"}` を足した (serde の名前は明示)。
  - 記録の出どころは `Source::BackgroundRemoval`。
  - チャットの `ChatJobKind` (`chatJobs.generated.ts`) と `useChatJobs` の `KINDS` にも足した。
- 画面:
  - エクスプローラーの詳細の ⋮ に「背景を削除」を足した。押すとすぐ始まる (選ぶものが無いので、窓を出さない)。
  - 写真のビューア (`FullPreviewOverlay` の見出し) に消しゴムのボタン (`RemoveBackgroundAction`) を足した。共有のページと、エクスプローラーの外のファイルには出さない。
  - ジョブの欄のアイコンは `Eraser`。ja・en の語を足した。

## #25 `generate_image` の入力画像

- 道具の引数に `image` (会話の画像 `chat:<id>`) と `strength` を足した。
- `image` があると、`ai-router-client` が `/v1/images/edits` へ送る。
- `image_input_not_supported` が返ったら、道具は「この機械は画像を元に作れない。黙って文字だけで作り直さず、利用者に伝える」とモデルに答える。
  道具の説明にも同じことを書いた。
- `strength` を `image` 無しで渡すと断る。

## 確かめたこと (試験は最小限、利用者の指示 12-04)

- AI-Router:
  - `cargo test -p ai-router --lib image_api` (新しい試験を含む 6 件)・`-p ai-contract -p ai-router-client`・`-p ai-router --lib engine_info` が通る。
  - clippy (`-D warnings`、触った 4 つのクレート) が通る。
- このリポジトリ:
  - `cargo check -p fs` が通る。
  - `--tests` は別の作業 (#28 の `ApprovalPolicy::places`) の途中で止まるので、流していない。
  - `cargo test -p ai-host-contract --all-features` のうち、ジョブの型の試験 `the_frontend_types_are_generated_from_the_chat_jobs` が通る。
    同じクレートの `chatApi.generated.ts` の試験は、別の作業の `chat_api.rs` の変更で落ちる (この変更とは関係ない)。
- 画面: `tsc -p tsconfig.app.json` と、`controlNames`・`translationKeys` の番人が通る。

## 残り (利用者の操作)

- `user-actions-2026-11-24.md` の U26: 写真の背景を消すジョブを dev で 1 度。
- 同じく U27: example-ai-router を v0.11.0 にし、画像のエンジンを `image_input` に対応させてから、チャットで入力画像から作る。
- example-ai-router と dev・demo には入れていない (この会話の指示)。
