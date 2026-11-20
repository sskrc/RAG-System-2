# FM 音源ビューア F11 の続き: `.opm` の音色名を検索の索引に出す (2026-11-20)

[fm-music-viewer-f11-2026-11-20.md](fm-music-viewer-f11-2026-11-20.md) の「親に聞きたいこと」への答え。`.mdx` と同じ扱いで、`.opm` (VOPM の銀行) の `@:n 名前` の名前を `song_tags` に出す。

- `core/src/song_text.rs`: `opm_voice_names` (`looks_like_opm` が通った頭から、`@:` の行の番号の後ろを名前の bytes として取る。空の名前は出さない)・`OPM_EXTENSION`・`reads_text` に `opm`。
- `src/common/song_tags.rs`: `opm_tags` (UTF-8 で読めれば UTF-8、でなければ Shift_JIS。名前を 1 音色 1 行でメモに。題名・作者は無い。形式名は `opm`。`syx` と同じ上限)。`.tfi` `.dmp` `.y12` は名前を持たないので何も出さない。
- 試験: `rag-core` の `song_text` 39 件 (新しい `a_vopm_banks_voice_names_...` を含む)・`fs` の `song_tags` 14 件 (新しい `a_vopm_bank_has_its_voice_names_...` を含む) が通る。`media_types` の「共有の song の行は text を読む」の確認は、`opm` だけ読む側に入れた。
