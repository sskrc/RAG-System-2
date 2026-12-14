# 音だけの WebM を mp3 と同じに扱う (2026-12-15)

調査は [webm-audio-only-shown-as-video-2026-12-15.md](../../research/open/webm-audio-only-shown-as-video-2026-12-15.md)。
記録は [webm-audio-only-2026-12-15.md](../../prs/webm-audio-only-2026-12-15.md)。残り (エクスプローラーの外で名前で決めている所) は
[webm-audio-only-remaining-2026-12-15.md](../open/webm-audio-only-remaining-2026-12-15.md)。

## 方式

- **決めるのは 1 か所、先頭のバイト**: 種類の表の `SHARED` に `webm` の行 (`audio("webm").convert()`、写真ではない) を足し、
  EBML を要素ごとにたどって (バイトを探さない) Tracks の中に音の TrackEntry があり動画が無いときに音とする。Tracks が先頭に
  無いものは前のとおり動画。画面にも同じ見分け方 (`webmSniff.ts`) を置き、同じ見本のファイルで両方を試す。
- 先頭を読める所はそれを使う。名前しか無い所 (写真の索引・チャットの MIME・エクスプローラーの一覧のアイコン) は、
  ファイルを読める時に決めて持たせる。
- メタデータ (ffprobe の `streams`) で見分ける今の道 (`isWebmAudioOnly`) は、Tracks が先頭に無いものの受け皿として残す。

## W6 を変えた

チャットの部品 (`src/chat`) はアプリのコード (`webmSniff.ts`) を読めない (部品の境)。見分け方を部品の中にもう 1 つ写すと、
3 つ目の写しになってずれる。チャットの添付は `.webm` を先にアップロードするので、サーバー (W3) が先頭を読んで
`audio/webm`・`kind: audio` を返す。添付のカードはその答えの `kind` に替える (`useChatComposer.ts`)。アップロードが済むまでの
間だけ、ブラウザーの言う動画のまま。

## 段

| # | 内容 | 状態 |
| --- | --- | --- |
| W1 | サーバー: `media_types::is_audio_only_webm_head` と `SHARED` の `webm` 行。見本 (opus だけ・vorbis だけ・vp9+opus・動画だけ・切れたもの) で試す | ✅ `cargo test media_types` (見本 5 つと、大きさを偽る頭) |
| W2 | サーバー: 写真の索引が音だけの WebM を写真にしない (先頭を読んで決める) | ✅ `a_webm_of_sound_alone_is_no_photo`・前からの写真は `the_catch_up_pass_looks_again_at_a_video_with_no_picture` |
| W3 | サーバー: チャットのアップロード・中身の見分け (`sniff.rs`)・yt-dlp が、音だけの WebM を音 (`audio/webm`) にする | ✅ `a_webm` の 3 つ (アップロード・sniff・yt-dlp の道は ext_info_at_async) |
| W4 | 画面: `webmSniff.ts` (サーバーと同じ見分け方・同じ見本)。プレビューは先頭で音のプレーヤーを選ぶ (メタデータを待たず、`bytesOnly` でも) | ✅ `webmSniff.test.ts` (サーバーと同じ見本)・`webmViewer.test.ts` (先頭待ち → 音のプレーヤー、`bytesOnly` でも) |
| W5 | 画面: エクスプローラーの一覧・格子のアイコンが、`.webm` の先頭を読んで音のアイコンにする (読んだ結果は覚えておく) | ✅ `webmSound.test.tsx` (mp3 と同じアイコン・同じ中身は 1 回だけ読む・読めなければ動画のまま) |
| W6 | 画面: チャットの添付が、手元のファイルの先頭で音だけの WebM を `audio/webm` にする。カードは音のプレーヤー | ✅ `composerWebmSound.test.tsx` (下の「W6 を変えた」) |
| W7 | 試験・tsc・eslint・cargo test・clippy。dev に入れる。前からある音だけの WebM の扱い (読み直しが要るか) を見て書く。目で見るのは user-actions へ | ✅ cargo test (1758)・clippy・tsc・eslint・vitest (前からの番人だけ落ちる)。dev に 02:52 に入れた。前からの写真は拾う道で外す (`photo_needs`)。目で見るのは U72 |
