# 音だけの WebM が動画として扱われる (2026-12-15)

**2026-12-20 済み**: 出た修正は全部入った (`webm-audio-only-2026-12-15.md` の W1〜W7、残りの R1〜R3 は `code-leftovers-2026-12-20.md` の L5〜L7)。

利用者の依頼 (2026-12-15): 「AIChat、エクスプローラー、その他すべての中で音楽しかない WebM は mp3 などと同じような表示にする」。

## 何が起きているか

`.webm` は動画の入れ物だが、音だけのもの (yt-dlp で落とした曲、ブラウザーの録音 `MediaRecorder` の `audio/webm`) も多い。
アプリは名前で `.webm` を動画と決めているので、音だけの WebM が動画として出る。

## サーバー

- 種類の表 (`core/src/media_types.rs`): `video("webm").photo().convert()`。名前の拡張子が同じで中身が違うものは、
  先頭のバイトで分ける仕組み `SHARED` (`classify`・`head_needed`・`ext_info_at`) があり、`.ts` (TypeScript か MPEG-TS) などが
  使っている。`.webm` はそこに無い。
- 先頭を読む道 (`ext_info_at`・`ext_info_at_async`・`classify`・`ext_rows`) を使うのは、サムネイル (`thumbnail_maker`・
  `thumbnail_worker`)・メタデータの抜き出し (`metadata_extractor`)・チャットのファイル (`chat_files.rs`・`fs_helpers.rs`)・
  ストーリーボード・RAG の索引の計画 (`rag_index_worker/plan.rs`)。`SHARED` に行を足せば、これらは音として扱う。
- 名前だけで決める道 (`media_kind_for_name`) は、写真の索引 (`photo_index_worker` の `is_supported_photo_media`・
  `normalize_media_type`、`photo_event_worker`)・メディアのメタデータ (`services/media_metadata.rs`・`stores/media_metadata.rs`・
  `media_metadata_event_worker`)。音だけの WebM も写真 (動画) のギャラリーに入る。
- 返す Content-Type は名前で `video/webm` (`content_type_override`)。ブラウザーの `<audio>` はこれでも鳴らす。
- チャット:
  - アップロード (`ai_chat/uploads.rs`): 種類はブラウザーの MIME (`.webm` のファイルは `video/webm`) と名前で決める
    (`StagedKind::of` → `media_kind_of`)。ffprobe の結果 `has_video` は返すが、種類と MIME は替えない。
  - 中身から決める道 (`turns/files/sniff.rs`): EBML の頭 (`1A 45 DF A3`) を見たら動画 (`video/webm`)。
  - yt-dlp (`turns/ytdlp.rs`): できたファイルの拡張子で決め、`webm` は動画。音だけ落としても動画になる。

## 画面

- 種類は名前で決める (`utils/fileExtensions.ts` の `video` に `webm`、`isVideoFile`)。エクスプローラーの一覧・格子の
  アイコンも名前だけ。一覧の行 (`Inode`) には中身の種類が無い (サーバーの `Inode` にもその欄は無い)。
- プレビュー: 音の解析プレーヤー (`Registry.tsx` の `audio-analysis`) は、`.webm` をメタデータの `streams` に動画が無いときだけ
  受ける (`isWebmAudioOnly`)。メタデータが来るまでは動画の頁 (`planPreviewBody` の `inline-media`) になり、メタデータの無い
  ファイル (`bytesOnly`、書庫の中・チャットの添付) ではずっと動画。ビューアーの選び方には、先頭のバイトで選ぶ仕組み
  (`sniff`) がある (`.ts` の `mpegTsSniff.ts` など)。
- チャット: 添付の MIME の表 (`chat/chatAttachments.ts`) で `webm` は `video/webm`、ファイルの種類の表 (`chat/ui/fileKind.ts`)
  でも動画。アップロードの答えの `has_video` は使っていない。

## WebM の中身の見分け方

EBML: 頭 `1A 45 DF A3` → Segment (`18 53 80 67`) の中の Tracks (`16 54 AE 6B`) → TrackEntry (`AE`) → TrackType (`83`、1 が
動画・2 が音)。要素は id (可変長) と大きさ (可変長、全部 1 は「不明」) の並び。Tracks はふつう先頭の数 KB にある (前に
SeekHead・Info があり、Vorbis の CodecPrivate は数 KB になる)。
