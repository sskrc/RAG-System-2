# 音だけの WebM の残り (2026-12-15)

[webm-audio-only-2026-12-15.md](../done/webm-audio-only-2026-12-15.md) (W1〜W7、済み) の残り。調査は
[webm-audio-only-shown-as-video-2026-12-15.md](../../research/open/webm-audio-only-shown-as-video-2026-12-15.md)、
済んだ分の記録は [webm-audio-only-2026-12-15.md](../../prs/webm-audio-only-2026-12-15.md)。

依頼の「その他すべて」のうち、W1〜W7 の後も名前で動画と決めている所。

| # | 内容 | 状態 |
| --- | --- | --- |
| R1 | チャットの道具が見せるエクスプローラーのファイル: サーバー (`fs_helpers.rs` の行) は種類を付けず、チャットの部品が名前で動画のタイルにする (`appFileKind`)。音だけの `.webm` は先頭を読んで `kind: audio` を付ける (今の試験「a file says no kind」を改める) か、アプリ (`RagSystemChat`) の側で `useWebmSound` を使う | ✅ 2026-12-20 (`code-leftovers-2026-12-20.md` の L5) |
| R2 | チャットに前に上げた `.webm` の記録 (`UploadMeta`・添付の行の MIME が `video/webm`): 読み直して `audio/webm` にするか、カードを描くときに先頭で決めるか | ✅ 2026-12-20 (`code-leftovers-2026-12-20.md` の L6) |
| R3 | メディアのメタデータの種類 (`services/media_metadata.rs` などの `media_kind_for_name`): 写真の絞り込みの `video`・詳しい情報の `mediaType` が、音だけの `.webm` を動画と言う | ✅ 2026-12-20 (`code-leftovers-2026-12-20.md` の L7) |
