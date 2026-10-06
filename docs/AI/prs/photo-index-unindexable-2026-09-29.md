# 写真の索引: 作れないものは作れないと記録し、VP9 の時刻をデコーダから取る (2026-09-29)

監査の PA-305・PA-310・PA-311・PA-312・PA-313。方針は [project-audit-fixes-remaining-2026-09-28.md](../plan/done/project-audit-fixes-remaining-2026-09-28.md) の段 13。
PA-310〜313 は、画像検索と動画の検索の実機検証 (2026-09-28) で見つけたもの。

## 何が起きていたか

- **PA-305**: 静止画の clip の子は類似検出が ON のときだけ作られていた。意味検索だけを ON にすると、静止画にベクトルが付かない。
  一方、起動時の走査は「意味検索か類似検出が ON でベクトルが無い」ものを陳腐化と見なすので、全静止画が起動のたびに再索引に回った。
- **PA-310**: 音声だけの webm (dev の ino 8) を動画として扱い、フレームの抽出が毎回失敗していた。
- **PA-312**: ラスタ化できない SVG (dev の ino 880) は、顔と clip の子が再試行を使い切って `error` になる。`error` は起動時に再試行されるので、起動のたびに同じことが起きた。
- **PA-313**: VP9 のデコーダは `-skip_frame nokey` を無視して全フレームを出す。キーフレームの数と枚数が合わないので、時刻は尺の均等割りになっていた。ino 6 で 5 秒ずれた。
- **PA-311**: 全フレームを muxer に通すので、67 分の VP9 (dev の ino 7) は `non monotonically increasing dts` で失敗し、ベクトルが 1 つも付かなかった。

## 入ったもの

| 項目 | 何を変えたか | どこ |
| --- | --- | --- |
| PA-305 | 資産ごとに何を解析するかを `photo_index_work` 1 つで決める。子を作るコーディネータ、投入の入口 2 か所、起動時の陳腐化の判定 (`embedding_is_stale`) が同じ答えを読む。静止画も類似検出か意味検索のどちらかで clip の子を作る | `workers/photo_index_worker.rs`、`api/photos/assets.rs`、`workers/photo_event_worker.rs` |
| PA-310 | コーディネータが ffprobe で映像ストリームの有無を確かめ (カバー画像は数えない)、無ければ `skipped` (「no video stream」) にする | `workers/photo_index_worker.rs` の `video_stream_present` |
| PA-312 | 入力を作れない失敗 (ラスタ化・フレームの抽出) は、`input unavailable:` を付けて再試行する。使い切ったら、どの子も読めなければ `skipped`、他の子が成功していれば「今のモデルで解析済み・ベクトル無し」として記録する。モデルが変わればまた試す | `workers/photo_index_worker.rs` の `combine_child_results` |
| PA-313 | キーフレームの 1 パスを `select=key,showinfo` にした。VP9 でもキーフレームだけが残り、時刻は showinfo の `pts_time` から取る | `workers/photo_index_worker.rs` の `extract_keyframes_in_one_pass` |
| PA-311 | 1 パスが失敗したら、シークで均等な間隔の最大 60 枚 (2 秒より詰めない) に落とす | `workers/photo_index_worker.rs` の `extract_evenly_spaced_frames` |

子の結果を組み立てる部分を `combine_child_results` に切り出してテストした。テストは 6 本足した:
- 意味検索だけで静止画にベクトルを作る
- 全部の子が読めなければ skipped
- ベクトルだけ作れなければ今のモデルで記録
- モデルの失敗は error のまま
- showinfo の時刻を順に読む
- 代わりの抽出の枚数と間隔

## 判断

- **入力を作れない失敗も、すぐには確定しない。** ffmpeg が混んでいて失敗することもあるので、今までどおり 5 回試す。確定するのは試し切った後だけ。
- **モデルの失敗 (ai-worker が 500 を返すなど) は `error` のまま。** ファイルの性質ではないので、次の起動でまた試す。
- **ベクトル無しの記録には、今のモデルの名前を使う。** `image_embedding_model` だけを入れ、`image_embedding` は NULL にする。起動時の走査はモデルが同じなら陳腐化と見なさず、モデルを替えればもう一度試す。
- **VP9 の長い動画は、1 パスでも全フレームをデコードする。** 67 分の ino 7 で 262 秒 (15.4 倍速) かかる。1 本ごとに 1 回だけで、以前は失敗まで 18〜64 秒を 5 回繰り返していた。

## 確認

- `cargo test --lib` 564 件通過。
- dev の実ファイルで確かめた (利用者の許可の範囲で、再索引と再起動をした)。
  - `select=key,showinfo` の枚数は、ffprobe の K フラグの数と一致した。ino 6 (VP9) が 11/11、ino 961 (VP9) が 45/45、ino 2 (h264) が 106/106、ino 7 (VP9 67 分) が 945/945。
  - ino 6 を再索引すると、保存された時刻が ffprobe のキーフレームの時刻と同じになった (0・3.203・9.843・14.381 秒 …)。
  - ino 7 に初めて 187 点が付いた。動画のクエリ 10 本で、CLIP の 1 位が全キーフレームの答えと一致したのは 6/10 → 10/10 (外れていた 4 本はどれも ino 7)。
  - ino 8 は `skipped` (「no video stream」)、ino 880 は再試行を使い切った後に `skipped` になった。
  - 再起動したときの写真の走査は `queued=0` (直す前は、この 3 件が起動のたびに `queued=3`)。
