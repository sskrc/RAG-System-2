# FFmpeg 変換の詳細モードの前に測ったこと (2026-10-23、段 Q0)

方針は [chat-features-2026-10-22.md](../../plan/open/chat-features-2026-10-22.md) の Q。ここには dev で測った事実だけを置く。
修正は [ffmpeg-advanced-conversion-mode-2026-10-23.md](../../prs/ffmpeg-advanced-conversion-mode-2026-10-23.md) (段 Q1・Q2) で入った。

## どの ffmpeg か

- バックエンドが使う ffmpeg は、コンテナの `/usr/bin/ffmpeg` (Ubuntu の 8.0.1-3ubuntu2)。native-stack (`/var/lib/rag-system/native-stack`) には llama.cpp と whisper.cpp だけがあり、ffmpeg は無い。
- このホスト (CI と同じ Ubuntu 24.04) の ffmpeg は 6.1.1。試験はこちらで走る。
- `Converter::new("ffmpeg")` は PATH の ffmpeg を、変換器の利用者 (rag-convert) で動かす。

## 一覧の数

| | 8.0.1 (dev) | 6.1.1 (ホスト) |
| --- | --- | --- |
| `-muxers` の行 (E の付くもの) | 188 | 186 |
| `-encoders` の行 | 226 (映像 132・音声 83・字幕 11) | 223 |

- 2 つの版を合わせた muxer の行は 192 種。`sdl,sdl2`・`stream_segment,ssegment`・`video4linux2,v4l2` のように、1 行に別名が並ぶものがある。
- 一覧の頭の凡例 (` E = Muxing supported`・` S..... = Subtitle`) は、区切りの行 (` --`・` ------`) より前にある。区切りの後だけを読めば混ざらない。
- 実験的 (`X`) のエンコーダ: 8.0.1 は avui・dca・mlp・opus・s302m・truehd・vorbis。6.1.1 はさらに sonic・sonicls。opus と vorbis は、実験的でない libopus・libvorbis がある。
- ハードウェアのエンコーダ (8.0.1): `*_nvenc` (h264・hevc・av1)、`*_vaapi` (h264・hevc・av1・vp8・vp9・mpeg2・mjpeg)、`*_qsv`、`*_vulkan`、`*_v4l2m2m`。dev の GPU (NVIDIA) で `h264_nvenc` は通った (3 秒の 320x240 を 0.53 秒)。

## 1 つのファイルに書ける muxer の見分け方

- `ffmpeg -h muxer=<名>` は、拡張子・既定のコーデック・AVOptions を出すが、「ファイルを自分で開く」(`AVFMT_NOFILE`) かどうかは出さない。hls・segment・image2・tee・null の出力を見ても、mp4 や matroska と見分ける項目が無い。
- そのため、**ffmpeg の答えからは機械的に見分けられない。** 入力の `DEMUXERS`・`LEFT_OUT` と同じく、名前の表で決めるしかない。
  - 複数のファイルを書く: hls・dash・hds・segment・stream_segment・smoothstreaming・webm_chunk・webm_dash_manifest・image2 (連番)・tee・fifo。
  - ネットワーク: rtp・rtp_mpegts・rtsp・sap。
  - 装置: alsa・caca・fbdev・opengl・oss・pulse・sdl・video4linux2・xv。
  - 中身を書かない: null・crc・framecrc・framehash・framemd5・hash・md5・streamhash・uncodedframecrc・ffmetadata・chromaprint・mkvtimestamp_v2。

## `ffmpeg_output` は書き戻しのできるファイルか

- できる。`ffmpeg_output` は、こちらが読み書きで開いた普通のファイルの記述子を `-fd N fd:` で渡す。`fd` プロトコルは普通のファイルなら seek する。
- 既存の試験 `every_conversion_target_is_written_through_a_descriptor` (`core/src/ffmpeg.rs`) が、mp4 の `moov`・WAV と FLAC の見出しの長さが後から書き戻されることを確かめている。
- 対照: 同じ mp4 をパイプ (`-`) に書くと `muxer does not support non seekable output` で止まる (exit 234)。

## 通常のモードに無い形式は通るか

dev の 8.0.1 で、映像・音声・字幕 (srt) を持つ 3 秒の mkv から、記述子 (`-f <muxer> -fd 3 fd: 3<>out`) へ書いた。どれも ffprobe で読めた。

| 出力 | コーデック | 時間 |
| --- | --- | --- |
| mov | libx264 + aac | 0.65 秒 |
| avi | mpeg4 + libmp3lame | 0.44 秒 |
| ogg (ogv) | libtheora + libvorbis | 0.36 秒 |
| matroska | libx265 + libopus + ass | 1.22 秒 |
| webm | libsvtav1 + libopus | 1.11 秒 |
| webm | libaom-av1 (cpu-used 8) + libopus | 1.94 秒 |
| mpegts | libx264 + aac | 0.39 秒 |
| flv | flv1 + libmp3lame | 0.30 秒 |
| asf (wmv) | wmv2 + wmav2 | 0.16 秒 |
| 3gp | libx264 + aac (176x144) | 0.44 秒 |
| mxf | mpeg2video + pcm_s16le | 0.32 秒 |
| aiff・ac3・wv・ogg (oga)・caf (alac)・ipod (alac) | | 0.06〜0.68 秒 |
| mp4 + 字幕 | libx264 + aac + mov_text | 0.16 秒 |
| matroska | `-c copy` | 0.05 秒 |
| srt・ass・webvtt | 字幕だけ | 0.05〜0.07 秒 |
| apng (10 枚)・avif (1 枚) | | 0.19・0.82 秒 |

通らなかった組み合わせと、ffmpeg が言う理由:

| 出力 | 理由 (最初の行) |
| --- | --- |
| mp4 + srt の字幕 | `Could not find tag for codec subrip in stream #2, codec not currently supported in container` |
| webm + libx264 | `Only VP8 or VP9 or AV1 video and Vorbis or Opus audio and WebVTT subtitles are supported for WebM.` |
| nut + srt の字幕 | `No codec tag defined for stream 2` |

- どれも、理由は stderr の**最初の**行にある。後ろには `Could not write header`・`Error sending frames`・`Nothing was written into output file` が続き、**最後の行は理由を言わない**。今の変換のジョブは最後の行を失敗の文にしている。
- 組み合わせの検査は、生成した入力 (`-f lavfi`、64x64 の黒 1 枚と無音) を同じコーデックと同じ muxer で記述子に書けば、同じ理由で落ちる。かかる時間は 0.06〜0.13 秒 (libsvtav1 でも 0.13 秒)。
- 字幕の組み合わせを確かめるには、字幕の入力が要る (lavfi は字幕を作れない)。小さい srt を 1 つ書いて入力にすれば足りる。
