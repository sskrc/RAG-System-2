# アニメーションカーソル (`.ani`) のプレビューとサムネイル (2026-10-23、段 Y0・Y1)

方針: [chat-features-2026-10-22.md](../plan/done/chat-features-2026-10-22.md) の Y。
調査: [ani-thumbnail-imagemagick-2026-10-23.md](../research/done/ani-thumbnail-imagemagick-2026-10-23.md) (ImageMagick は `.ani` を読めない)。

## 入ったもの

| 何を変えたか | どこ |
| --- | --- |
| 形式のパーサ。RIFF `ACON` のチャンクを、親の残りの長さを越えないように歩く。`anih` は 1 回だけで 36 バイト、フレームとコマの数は 1〜512、`rate`・`seq ` はコマの数 × 4 バイト、`seq ` の値はフレームの数未満、チャンクは全部で 4,096 まで、入れ子は `LIST` の 1 段まで、ファイルは 16 MB まで。CUR のフレームは型を 1 にし、ホットスポットの欄を面の数と色の深さに書き換えて ICO にする | `Viewers/Image/aniFormat.ts` (新) |
| ビューア。フレームをブラウザの ICO のデコーダ (`createImageBitmap`) で読み、256×256 を越えるフレームは断る。ファイルの速さ (`rate`、0 なら `anih` の既定、それも 0 なら 10/60 秒) と順 (`seq `) で再生する | `Viewers/Image/AniPreview.tsx` (新) |
| 再生のフック (1 コマに 1 つのタイマー、手で送ると一時停止) と、下の帯 (前のコマ・再生/一時停止・次のコマ・速さ 1×/2×/0.5×・コマとフレームの番号) | `useFramePlayback.ts`・`FramePlaybackControls.tsx` (新) |
| `ImageStage` に、外から 1 枚ずつ渡すフレーム (`source: { frame: ImageBitmap }`) を描く口を足した | `Viewers/Image/ImageStage.tsx` |
| サムネイル。同じ上限のパーサで、最初に見せるフレーム (`seq ` の先頭) を `image` クレートの ICO のデコーダに渡す | `src/common/ani_cursor.rs` (新)・`thumbnail_maker.rs` |
| 形式の表の行 `image("ani").photo()` (`.cur`・`.ico` と同じく写真に並ぶ。ImageMagick でも ffmpeg でも読めないので `convert` も `magick` も付けない) | `core/src/media_types.rs` |
| 配線: 種別 `ani` と `image` の一覧・サーバーのサムネイルの一覧・`isAniFile`・Registry の行・アイコンの規則・文言 (ja/en)・文書 | `fileExtensions.ts`・`fileUtils.ts`・`Registry.tsx`・`fileIconRules.ts`・`locales/*`・`docs/frontend-preview.md` |
| 画面の台本 `vwa-ani` (CUR の 3 フレームを `seq ` の 4 コマで見せる合成の見本 `samples/vwa/busy.ani`) | `e2e/scenarios/viewers-a.mjs` |

## 判断

- **パーサはフロントとバックエンドに 1 つずつ。** プレビューはブラウザで読み (方針の Y)、サムネイルはサーバーが作る (リクエストで派生物を作らない規則)。2 つは同じ上限と同じ誤りの文を持ち、試験も同じ組 (正しいファイル・`anih` 2 つ・長さの偽り・`seq` の範囲外・0 フレーム・巨大な `nFrames`・切れたファイル・深い入れ子) にした。
- **置き場は fs のクレート。** 方針は「`core` に」と書いたが、サムネイルの作り手 (`thumbnail_maker`) と、同じ種類の `pe_icon` が fs の側にあるので、その隣にした。
- **`seq ` の無いファイルは、フレームを順に見せる。** `nSteps` が `nFrames` と違っても、コマ i はフレーム i mod nFrames にする (範囲の外を読まない)。
- **生のビットマップのフレーム (`anih` の flags の bit 0 が 0) は読まない。** 実物でほぼ見ない形で、誤りとして出す。
- **フレームの寸法の違うファイル** は、舞台の大きさを全フレームの最大にする。

## 検証

- `cargo test -p fs --lib ani_cursor`: 13 件が通った。`cargo test -p fs --lib -- media_types thumbnail` (30 件) と `-p rag-core --lib media_types` (8 件、表の並びの試験を含む) が通った。
- `cargo clippy --workspace --all-targets -- -D warnings`: このホストの clippy (1.93) が、触っていないファイル (`core/src/openai_compat.rs:788`・`core/src/scratch.rs:138`・`src/vfs/link.rs:31`) で落ちる。その 3 つの lint を外して流し、警告 0 件だった。
- vitest: `aniFormat.test.ts` (16 件)・`useFramePlayback.test.ts`・registry・アイコンの規則・拡張子・サーバーのサムネイルの一覧 (Rust の表と突き合わせる) が通った。`tsc --noEmit` が通り、ESLint は触ったファイルで新しい警告 0 件。
- 実画面: `e2e/build.sh WORKTREE` → `screens.mjs vwa-ani` を両方のテーマで撮った。CUR のフレームがブラウザで読め、一時停止・コマ送りでコマ 2/4・フレーム 2/3 (緑) が出る。
- dev の ImageMagick (7.1.2-18) は ANI の読み手を持たない (調査の文書)。

## 実機で確かめていないこと

- 共有 dev のバックエンドを差し替えていないので、サーバーのサムネイルが dev で作られることは見ていない。次のデプロイのあとに、実物の `.ani` (Windows の `aero_busy.ani` など) を置いて、一覧のサムネイルとプレビューを見ること。
- 実物のカーソルは試していない (見本は合成)。PNG を含む ICO のフレームは、ブラウザと `image` クレートが読める前提。
