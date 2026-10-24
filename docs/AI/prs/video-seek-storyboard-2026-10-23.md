# シークバーのホバーで場面を出す (2026-10-23、段 P1・P2)

方針: [chat-features-2026-10-22.md](../plan/open/chat-features-2026-10-22.md) の P。

## 入ったもの

| 何を変えたか | どこ |
| --- | --- |
| ストーリーボードを 1 回の ffmpeg で作る関数。`-skip_frame nokey` でキーフレームだけを読み、`select=key,fps=1000/<間隔>,showinfo,<長辺 160 の縮小>,tile=<列>x<行>` で 1 枚の JPEG にする。間隔は 1・2・5・10・15・30・60・120・300・600・1200・1800 秒の格子のうち、100 枚に収まる最短 (10 分の動画なら 10 秒ごと 60 枚)。何枚書いたかは `showinfo` の行で数える | `src/common/video_extract.rs` (`storyboard`・`storyboard_grid`) |
| メディアの順番待ちの種類 `Storyboard` (プレビューとインデックスの間) | `core/src/arbiter/media.rs` |
| 派生物の置き場 `PoolArea::Storyboard` (`video-storyboards/<uuid>.jpg` と `.json`)。ファイルを消すと一緒に消える。書き込みは一時の名前から置き換える `storage::area::replace_derivative` (サムネイルのワーカーから移した) | `src/storage/area.rs`・`storage/mod.rs` |
| 配置の記録 `StoryboardLayout` (内容の版・間隔・枚数・列・1 枚の寸法)。版が今の内容と合うときだけ使う。作れない動画 (長さ不明・失敗・中身が動画でない `.ts`) は枚数 0 の記録を残し、内容が変わるまで作り直さない | `src/services/storyboards.rs` (新) |
| FsEvent のワーカー。作成・変更・動画の名前への変更で作り、消えた内容は忘れる。起動時に木の走査を 1 回頼み、前からある動画の分を作る | `src/workers/storyboard_worker.rs` (新)・`common/catch_up.rs`・`app/workers.rs` |
| API `GET files/:uuid/storyboard` (配置の JSON) と `GET files/:uuid/storyboard/image` (JPEG)。所有者と共有の訪問者に同じハンドラ (`file_routes`)。作られるまで 404 で、要求では作らない。型は ts-rs で生成 | `src/api/storyboards.rs` (新)・`api/mod.rs`・`api/response_types.rs` |
| フロント: シークバーを部品 `VideoSeekBar` に分け、マウスはホバー中、タッチは押して動かしている間に `SeekPreview` (場面と時刻) を出す。場面は 1 枚の絵から `background-position` で切り出す。ストーリーボードは最初にホバーしたときに取り、404 なら時刻だけを出して 30 秒おきに取り直す | `Viewers/Video/VideoSeekBar.tsx`・`SeekPreview.tsx`・`useStoryboard.ts`・`storyboardMath.ts` (新)、`routes.ts`・`fileUrls.ts`・`ShareContext.ts` |
| `VideoPlayer.tsx` はシークバーの `<input>` を `<VideoSeekBar … />` の 1 行に替えた | `VideoPlayer.tsx` |

## 判断

- **キーフレームだけを読む。** 10 分の H.264 (キーフレーム 10 秒ごと) で 0.8 秒、90 秒の VP9 で 1.2 秒 (dev の ffmpeg 8.0.1)。全フレームを読む形より桁で速い。場面は格子の時刻の直前のキーフレームなので、キーフレームの間隔だけずれる (YouTube のストーリーボードと同じ程度の粗さ)。
- **格子は固定の段から選ぶ。** フレーム `k` は時刻 `k × 間隔` で、フロントは割り算だけで引ける。
- **作れない動画も記録する。** 起動のたびの木の走査で、同じ失敗を繰り返さないため。
- **ストーリーボードを使うかの設定は置かなかった。** メディアの順番待ちの下から 2 番目で走り、1 本は秒の単位で終わる。

## 検証

- `cargo test -p fs --lib -- storyboard …`: 格子 (`storyboard_grid`)・フィルタの形・`may_be_video`・版の合わない記録を使わないこと・イベントの振り分け・本物の ffmpeg で 25 秒の動画から 10 列 3 行の絵ができること (`a_storyboard_lays_out_a_frame_per_grid_moment`)・派生物が消えること・API の型の生成・層と重複の番人が通った。`cargo test -p rag-core --lib arbiter` (20 件、優先順の試験に `Storyboard` を足した) が通った。
- vitest: `storyboardMath.test.ts` (時刻と絵の中の位置・端・長さ不明・空の記録・壊れた応答)、API の契約 (`routes.ts` と `.route`)、スタイルの番人が通った。`tsc --noEmit` と ESLint が通った。

- 実画面: `e2e/build.sh WORKTREE` で配り、場面 `vwa-video-seek-preview` (シークバーの 62.5% にマウス、模擬の API が 4 枚のストーリーボードを返す) を撮った。0:02 の場面 (絵の 3 コマ目、`background-position: -320px 0`) と時刻がバーの上に出る。ストーリーボードが 404 のとき (既存の `vwa-video` など) は何も変わらない。

## 実機で確かめていないこと

- 共有 dev のバックエンドを差し替えていないので、dev でワーカーがストーリーボードを作ることと、前からある動画が起動時の走査で埋まることは見ていない ([device-verification-pending-2026-10-13.md](../research/open/device-verification-pending-2026-10-13.md))。
