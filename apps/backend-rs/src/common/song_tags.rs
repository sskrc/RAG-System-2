//! A song file's title, composer and memo as text: the metadata panel's
//! description of it and the words the full-text search finds it by
//! (fm-music-viewer-f12-2026-11-15.md, the plan fm-music-viewer-2026-11-14.md F12).
//!
//! The layout is read in `rag_core::song_text`, from the file's first bytes,
//! which are a stranger's. This is the second half: the song's own bytes
//! (Shift_JIS for the PC-98 formats) made text that is fit to show and to
//! index. What a line may carry is limited as strictly as what the file may
//! make of the reader: a control character or a character that hides or
//! reorders the text around it is dropped (a title with an escape code in it
//! is a title with the code gone), a line is cut to [`MAX_LINE_CHARS`]
//! characters, and the whole of the tags to [`MAX_TOTAL_CHARS`].
//!
//! It runs in the process that asks (the metadata worker, the index worker):
//! the input is at most 64 KiB of pure bytes, read through bounded loops,
//! with no third-party parser and no file name or path taken from it. That is
//! why it does not go through `rag_parse` or the converter's users, which
//! are for the formats whose readers are large (RAR, 7z, SQLite). A reader
//! that grows past that goes there.

use rag_core::song_text::{self, SongLines, PMD_HEAD_BYTES};
use serde_json::{json, Value};
use std::path::Path;

/// The longest a line is kept, in characters (the viewer keeps the same).
pub const MAX_LINE_CHARS: usize = 512;
/// The most characters of all the lines together.
pub const MAX_TOTAL_CHARS: usize = 8 * 1024;

/// A song's words, as text.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct SongTags {
    /// The song's format: what read it.
    pub format: &'static str,
    pub title: String,
    pub composer: String,
    pub arranger: String,
    pub memo: Vec<String>,
}

impl SongTags {
    /// No words at all.
    pub fn is_empty(&self) -> bool {
        self.title.is_empty() && self.composer.is_empty() && self.arranger.is_empty() && self.memo.is_empty()
    }

    /// The metadata panel's description: `{"song_tags": {...}}`, the keys
    /// the song has. Not the ffprobe object's keys (`format`, `streams`),
    /// which a reader of audio's description would take for its own.
    pub fn to_json(&self) -> Value {
        let mut tags = serde_json::Map::new();
        tags.insert("format".to_string(), json!(self.format));
        for (key, value) in [("title", &self.title), ("composer", &self.composer), ("arranger", &self.arranger)] {
            if !value.is_empty() {
                tags.insert(key.to_string(), json!(value));
            }
        }
        if !self.memo.is_empty() {
            tags.insert("memo".to_string(), json!(self.memo));
        }
        json!({ "song_tags": Value::Object(tags) })
    }

    /// The words the full-text search is given: a labelled line each.
    pub fn search_text(&self) -> String {
        let mut lines = Vec::new();
        for (label, value) in [("title", &self.title), ("composer", &self.composer), ("arranger", &self.arranger)] {
            if !value.is_empty() {
                lines.push(format!("{label}: {value}"));
            }
        }
        lines.extend(self.memo.iter().map(|line| format!("memo: {line}")));
        lines.join("\n")
    }
}

/// The song's words, for a file named `extension` whose bytes are `bytes`
/// (the first [`PMD_HEAD_BYTES`] of it at most): `None` for a type the server
/// reads no words of, or bytes that are not that type.
pub fn read(extension: &str, bytes: &[u8]) -> Option<SongTags> {
    if !song_text::reads_text(extension) {
        return None;
    }
    if extension.trim_start_matches('.').eq_ignore_ascii_case(song_text::SYX_EXTENSION) {
        return syx_tags(bytes);
    }
    if extension.trim_start_matches('.').eq_ignore_ascii_case(song_text::OPM_EXTENSION) {
        return opm_tags(&bytes[..bytes.len().min(song_text::OPM_HEAD_BYTES)]);
    }
    let bytes = &bytes[..bytes.len().min(PMD_HEAD_BYTES)];
    // MGS (MGSDRV's) has an extension of its own; its bytes still have to be an MGS song's text block.
    if song_text::is_mgs_extension(extension) {
        return Some(tags_of("mgs", &song_text::mgs_lines(bytes)?));
    }
    // Any text can be named `.mdx` (Markdown + JSX): its bytes have to be an MXDRV song's.
    if extension.trim_start_matches('.').eq_ignore_ascii_case(song_text::MDX_EXTENSION) {
        return Some(tags_of("mdx", &song_text::mdx_lines(bytes)?));
    }
    // Any text can be named `.muc`: its bytes have to be MML.
    if extension.trim_start_matches('.').eq_ignore_ascii_case(song_text::MUC_EXTENSION) {
        let lines = song_text::muc_lines(bytes)?;
        return Some(tags_of("muc", &lines));
    }
    // The name says only that it may be one: `.m` is MATLAB too.
    if !song_text::looks_like_pmd(bytes) {
        return None;
    }
    let lines = song_text::pmd_lines(bytes)?;
    Some(tags_of("pmd", &lines))
}

/// A SysEx bank's words: the names of its voices (a DX7 or TX81Z voice's name is ten characters of printable ASCII), in the memo, one voice a line; no title.
/// A name with a byte that is not printable ASCII is read with a space for it (a valid dump has none: its data bytes are seven bits).
fn syx_tags(bytes: &[u8]) -> Option<SongTags> {
    let (family, names) = song_text::syx_voice_names(bytes)?;
    let mut budget = MAX_TOTAL_CHARS;
    let mut memo = Vec::new();
    for name in names.iter().take(song_text::MAX_MEMO_LINES) {
        let text: String = name.iter().map(|&b| if (0x20..=0x7e).contains(&b) { char::from(b) } else { ' ' }).collect();
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.is_empty() || text.len() > budget {
            continue;
        }
        budget -= text.len();
        memo.push(text);
    }
    Some(SongTags { format: family.format(), memo, ..SongTags::default() })
}

/// A VOPM bank's words: the names of its voices (UTF-8, or else Shift_JIS), in the memo, one voice a line; no title.
fn opm_tags(head: &[u8]) -> Option<SongTags> {
    let names = song_text::opm_voice_names(head)?;
    let utf8 = std::str::from_utf8(head).is_ok();
    let mut budget = MAX_TOTAL_CHARS;
    let mut memo = Vec::new();
    for name in names.into_iter().take(song_text::MAX_MEMO_LINES) {
        let text = decode_line_as(name, budget.min(MAX_LINE_CHARS), utf8);
        if text.is_empty() {
            continue;
        }
        budget = budget.saturating_sub(text.chars().count());
        memo.push(text);
    }
    Some(SongTags { format: "opm", memo, ..SongTags::default() })
}

/// The words of `lines`, decoded as Shift_JIS, kept to the limits.
fn tags_of(format: &'static str, lines: &SongLines) -> SongTags {
    let mut budget = MAX_TOTAL_CHARS;
    let mut take = |bytes: &[u8]| -> String {
        let text = decode_line_as(bytes, budget.min(MAX_LINE_CHARS), lines.utf8);
        budget -= text.chars().count();
        text
    };
    let title = lines.title.as_deref().map(&mut take).unwrap_or_default();
    let composer = lines.composer.as_deref().map(&mut take).unwrap_or_default();
    let arranger = lines.arranger.as_deref().map(&mut take).unwrap_or_default();
    let memo = lines.memo.iter().map(|line| take(line)).filter(|line| !line.is_empty()).collect();
    SongTags { format, title, composer, arranger, memo }
}

/// A line of Shift_JIS as text of at most `max_chars` characters: undecodable
/// bytes and the characters of [`is_unprintable`] dropped, runs of white
/// space made one space, the ends trimmed. The tests' view of
/// [`decode_line_as`] for Shift_JIS.
#[cfg(test)]
pub fn decode_line(bytes: &[u8], max_chars: usize) -> String {
    decode_line_as(bytes, max_chars, false)
}

/// [`decode_line`] for a line that is UTF-8 (`utf8`) or Shift_JIS.
pub fn decode_line_as(bytes: &[u8], max_chars: usize, utf8: bool) -> String {
    let bytes = &bytes[..bytes.len().min(song_text::MAX_LINE_BYTES)];
    let decoded = if utf8 { String::from_utf8_lossy(bytes) } else { encoding_rs::SHIFT_JIS.decode_without_bom_handling(bytes).0 };
    let decoded = &*decoded;
    let mut out = String::new();
    let mut chars = 0usize;
    let mut space = false;
    for ch in decoded.chars() {
        if ch == '\u{fffd}' || is_unprintable(ch) {
            continue;
        }
        if ch.is_whitespace() {
            space = !out.is_empty();
            continue;
        }
        if chars >= max_chars {
            break;
        }
        if space {
            if chars + 1 >= max_chars {
                break;
            }
            out.push(' ');
            chars += 1;
            space = false;
        }
        out.push(ch);
        chars += 1;
    }
    out
}

/// A control character, or one that can hide or reorder what is around it
/// (zero-width and bidirectional controls, the line and paragraph
/// separators, the byte order mark, the annotation marks, the tag
/// characters). White space is not: it is made a space by the caller.
fn is_unprintable(ch: char) -> bool {
    if ch.is_whitespace() {
        return false;
    }
    let code = u32::from(ch);
    ch.is_control()
        || matches!(code,
            0x00ad | 0x034f | 0x061c | 0x180e | 0xfeff
            | 0x200b..=0x200f | 0x2028..=0x202e | 0x2060..=0x2064 | 0x2066..=0x206f
            | 0xfff9..=0xfffb | 0xe0000..=0xe007f)
}

/// The words of the file at `path` (named `extension`), read from its first
/// bytes. Blocking.
pub fn read_file(extension: &str, path: &Path) -> Option<SongTags> {
    if !song_text::reads_text(extension) {
        return None;
    }
    let mut bytes = Vec::with_capacity(PMD_HEAD_BYTES);
    {
        use std::io::Read;
        let file = std::fs::File::open(path).ok()?;
        file.take(PMD_HEAD_BYTES as u64).read_to_end(&mut bytes).ok()?;
    }
    read(extension, &bytes)
}

/// [`read_file`] and the description's JSON, off the runtime's threads.
pub async fn describe_file(extension: &str, path: &Path) -> Option<String> {
    let (extension, path) = (extension.to_string(), path.to_path_buf());
    // A panic in the reader (there is none by construction; the fuzz test
    // looks for one) ends the blocking task, not the process: no words.
    let tags = tokio::task::spawn_blocking(move || read_file(&extension, &path)).await.ok().flatten()?;
    Some(tags.to_json().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOFI3: &[u8] = include_bytes!("../../../../scripts/fm-audio/pmd-test/fixtures/LOFI3.M2");

    #[test]
    fn a_real_songs_words_are_text_and_json() {
        let tags = read("M2", LOFI3).unwrap();
        assert_eq!((tags.format, tags.title.as_str(), tags.composer.as_str()), ("pmd", "A Day at the Beach", "Ian Johnson"));
        assert_eq!(tags.search_text(), "title: A Day at the Beach\ncomposer: Ian Johnson\narranger: Ian Johnson");
        assert_eq!(
            tags.to_json(),
            json!({"song_tags": {"format": "pmd", "title": "A Day at the Beach", "composer": "Ian Johnson", "arranger": "Ian Johnson"}})
        );
        // The name is not enough, and the bytes of a text are not a song.
        assert!(read("vgm", LOFI3).is_none() && read("mdx", LOFI3).is_none());
        assert!(read("m", b"x = 1;\n").is_none() && read("m", b"").is_none());
    }

    #[test]
    fn an_mgs_song_has_its_title_and_the_name_is_not_enough() {
        // the title in Shift_JIS ("テスト") with a bell and an escape in it
        let mut song = b"MGS313\r\n\x1b\x07".to_vec();
        song.extend_from_slice(&[0x83, 0x65, 0x83, 0x58, 0x83, 0x67]);
        song.extend_from_slice(b" 1\r\n\x1a");
        song.extend_from_slice(&[0u8; 40]);
        let tags = read("mgs", &song).unwrap();
        assert_eq!((tags.format, tags.title.as_str()), ("mgs", "テスト 1"));
        assert!(tags.composer.is_empty() && tags.arranger.is_empty() && tags.memo.is_empty());
        assert_eq!(tags.to_json(), json!({"song_tags": {"format": "mgs", "title": "テスト 1"}}));
        assert_eq!(tags.search_text(), "title: テスト 1");
        assert_eq!(read(".MGS", &song).map(|tags| tags.title), Some("テスト 1".to_string()));
        // an MGS file with no title has no words; bytes that are not an MGS song's text are none; another name does not read it
        let mut bare = b"MGS313\r\n\r\n\x1a".to_vec();
        bare.extend_from_slice(&[0u8; 40]);
        assert!(read("mgs", &bare).is_some_and(|tags| tags.is_empty()));
        assert!(read("mgs", b"not a song at all").is_none() && read("mgs", b"").is_none() && read("mgs", LOFI3).is_none());
        assert!(read("kss", &song).is_none() && read("vgm", &song).is_none());
        // and a PMD file under the name .mgs is not read as one
        assert!(read("mgs", LOFI3).is_none());
    }

    #[test]
    fn a_vopm_bank_has_its_voice_names_and_another_text_has_none() {
        let bank = "//MiOPMdrv\r\n@:0 Piano\r\nLFO: 0 0 0 0 0\r\nCH: 64 5 4 0 0 120 0\r\nM1: 1 1 1 1 1 1 1 1 1 1 1\r\nC1: 1 1 1 1 1 1 1 1 1 1 1\r\nM2: 1 1 1 1 1 1 1 1 1 1 1\r\nC2: 1 1 1 1 1 1 1 1 1 1 1\r\n@:1\r\n@:2   Strings  A \r\n";
        let tags = read("opm", bank.as_bytes()).unwrap();
        assert_eq!((tags.format, tags.memo.as_slice()), ("opm", &["Piano".to_string(), "Strings A".to_string()][..]));
        assert_eq!(read(".OPM", bank.as_bytes()).map(|tags| tags.memo.len()), Some(2));
        assert!(read("opm", b"@:0 Piano\n").is_none() && read("opm", b"").is_none() && read("tfi", bank.as_bytes()).is_none());
    }

    #[test]
    fn an_mdx_song_has_its_title_and_markdown_with_the_name_has_none() {
        let mut song = b"\x83e\x83X\x83g\r\n\x1a".to_vec();
        song.push(0);
        for _ in 0..10 {
            song.extend_from_slice(&20u16.to_be_bytes());
        }
        song.extend_from_slice(&[0xf1, 0x00]);
        let tags = read("mdx", &song).unwrap();
        assert_eq!((tags.format, tags.title.as_str()), ("mdx", "テスト"));
        assert_eq!(read(".MDX", &song).map(|tags| tags.title), Some("テスト".to_string()));
        assert!(read("mdx", b"# Title\n\n<Chart />\n").is_none() && read("mdx", b"").is_none());
        // `.bgm` has no words to read
        assert!(read("bgm", &song).is_none());
    }

    #[test]
    fn a_muc_files_words_are_text_and_json_in_either_encoding() {
        const SINGLE: &[u8] = include_bytes!("../../../../scripts/fm-audio/muc-test/songs/single.muc");
        const SJIS: &[u8] = include_bytes!("../../../../scripts/fm-audio/muc-test/songs/sjis.muc");
        const UTF8_BOM: &[u8] = include_bytes!("../../../../scripts/fm-audio/muc-test/songs/utf8-bom.muc");
        let single = read("muc", SINGLE).unwrap();
        assert_eq!((single.format, single.title.as_str(), single.composer.as_str()), ("muc", "Single note", "RAG-System tests"));
        assert_eq!(single.memo, vec!["one FM note, A4, in a sine".to_string()]);
        assert_eq!(single.search_text(), "title: Single note\ncomposer: RAG-System tests\nmemo: one FM note, A4, in a sine");
        assert_eq!(read("MUC", SJIS).unwrap().title, "日本語のタイトル");
        assert_eq!(read("muc", SJIS).unwrap().memo, vec!["コメント".to_string()]);
        assert_eq!(read("muc", UTF8_BOM).unwrap().composer, "作曲者");
        // a text that is not MML has no words, and the name of another type reads nothing of it
        assert!(read("muc", b"# a heading\nsome prose\n").is_none());
        assert!(read("mdx", SINGLE).is_none() && read("m", SINGLE).is_none());
        assert_eq!(read("muc", SINGLE).unwrap().to_json()["song_tags"]["format"], "muc");
    }

    /// The viewer and this read a `.muc` file's tags by one rule (`readTags` of `mucCompile.ts`): the same corpus, the same words. `mucSniffCorpus.test.ts` writes it
    /// from the viewer's reading: the bytes, then the title, the composer, the author and the comment as the page shows them (`-` where the sniff does not take the file).
    #[test]
    fn a_muc_files_tags_are_the_words_the_viewer_reads_of_the_shared_corpus() {
        const CORPUS: &str = include_str!("../../../../scripts/fm-audio/muc-test/tags-corpus.tsv");
        let (mut with_words, mut without) = (0usize, 0usize);
        for (number, line) in CORPUS.lines().enumerate() {
            let fields: Vec<&str> = line.split('\t').collect();
            let bytes: Vec<u8> = (0..fields[0].len() / 2).map(|at| u8::from_str_radix(&fields[0][at * 2..at * 2 + 2], 16).unwrap()).collect();
            let got = read("muc", &bytes);
            if fields[1] == "-" && fields.len() == 2 {
                assert!(got.is_none(), "line {}", number + 1);
                without += 1;
                continue;
            }
            let tags = got.unwrap_or_else(|| panic!("line {}: the viewer takes it and the server does not", number + 1));
            let words = [tags.title.as_str(), tags.composer.as_str(), tags.arranger.as_str(), tags.memo.first().map_or("", String::as_str)];
            assert_eq!(words.to_vec(), fields[1..5].to_vec(), "line {}: {:?}", number + 1, String::from_utf8_lossy(&bytes[..bytes.len().min(200)]));
            assert!(tags.memo.len() <= 1, "the memo is the first #comment and nothing else");
            with_words += 1;
        }
        assert!(with_words > 100 && without > 100, "{with_words} {without}");
    }

    /// The preview's 64 KiB do not stop at a character: a long UTF-8 file of Japanese text is read as UTF-8, whatever byte the cut falls on.
    #[test]
    fn a_long_utf8_muc_file_is_not_taken_for_shift_jis_where_the_head_is_cut() {
        let mut text = String::from("#title 長い日本語のタイトル\n#composer 作曲者\nA t200 @1 o4 c\n");
        while text.len() < 70_000 {
            text.push_str("; 注釈の行 日本語の文字が続く\n");
        }
        let bytes = text.as_bytes();
        // every cut of the first 64 KiB's last bytes: the title is the title, not what Shift_JIS makes of it
        for cut in (song_text::PMD_HEAD_BYTES - 6)..=song_text::PMD_HEAD_BYTES {
            let tags = read("muc", &bytes[..cut]).unwrap();
            assert_eq!((tags.title.as_str(), tags.composer.as_str()), ("長い日本語のタイトル", "作曲者"), "cut at {cut}");
        }
        // a head with a byte order mark is the same file
        let with_bom = [&[0xef, 0xbb, 0xbf][..], bytes].concat();
        assert_eq!(read("muc", &with_bom).unwrap().title, "長い日本語のタイトル");
    }

    #[test]
    fn shift_jis_is_decoded_and_what_hides_text_is_dropped() {
        // 「作曲」 in Shift_JIS, with a control and a bell and white space around other text.
        let sjis = b"\x8d\xec\x8b\xc8";
        assert_eq!(decode_line(sjis, 100), "作曲");
        let mut hostile = b"\x1b[31m".to_vec();
        hostile.extend_from_slice(sjis);
        hostile.extend_from_slice(b"\x00\x07  x\t\ty \r\n");
        assert_eq!(decode_line(&hostile, 100), "[31m作曲 x y");
        // What the filter drops (the decoder makes few of these, but it is the filter that is relied on).
        for ch in ['\u{202e}', '\u{200b}', '\u{2066}', '\u{206a}', '\u{feff}', '\u{e0041}', '\u{9f}', '\u{7f}', '\u{0}', '\u{ad}', '\u{fff9}'] {
            assert!(is_unprintable(ch), "{ch:?}");
        }
        for ch in ['a', 'あ', '曲', ' ', '\u{3000}', '\n', '\u{fffd}'.to_owned()] {
            // White space is the caller's; the replacement character is dropped by the caller too.
            assert!(!is_unprintable(ch) || ch == '\u{fffd}', "{ch:?}");
        }
        // Bytes Shift_JIS cannot make a character of are gone, not a replacement.
        assert_eq!(decode_line(b"a\xff\xffb\x81", 10), "ab");
        // Cut by characters, never in the middle of one.
        let sjis_long: Vec<u8> = b"\x82\xa0".repeat(100);
        assert_eq!(decode_line(&sjis_long, 7), "あ".repeat(7));
        assert_eq!(decode_line(&sjis_long, 0), "");
        assert_eq!(decode_line(&[b'x'; 5000], MAX_LINE_CHARS).chars().count(), song_text::MAX_LINE_BYTES.min(MAX_LINE_CHARS));
    }

    #[test]
    fn the_tags_are_kept_to_their_limits() {
        let lines = SongLines {
            title: Some(vec![b'T'; song_text::MAX_LINE_BYTES]),
            composer: None,
            arranger: Some(b"A".to_vec()),
            memo: (0..song_text::MAX_MEMO_LINES).map(|_| vec![b'm'; song_text::MAX_LINE_BYTES]).collect(),
            utf8: false,
        };
        let tags = tags_of("pmd", &lines);
        assert_eq!(tags.title.chars().count(), MAX_LINE_CHARS);
        assert!(tags.composer.is_empty() && tags.arranger == "A");
        let total = tags.title.chars().count() + tags.arranger.chars().count() + tags.memo.iter().map(|line| line.chars().count()).sum::<usize>();
        assert!(total <= MAX_TOTAL_CHARS, "{total}");
        assert!(tags.memo.iter().all(|line| line.chars().count() <= MAX_LINE_CHARS));
        assert!(tags.search_text().chars().count() <= MAX_TOTAL_CHARS + 16 * (3 + song_text::MAX_MEMO_LINES));
    }

    #[test]
    fn a_file_is_read_only_as_far_as_the_head() {
        let dir = rag_core::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-song-tags").unwrap();
        let path = dir.path().join("lofi3.m2");
        std::fs::write(&path, LOFI3).unwrap();
        assert_eq!(read_file("m2", &path).map(|tags| tags.title), Some("A Day at the Beach".to_string()));
        assert!(read_file("m2", &dir.path().join("missing.m2")).is_none());
        assert!(read_file("vgm", &path).is_none());
        // A directory is not a song.
        assert!(read_file("m", dir.path()).is_none());
        // A file past the engine's limit, with a song's first bytes: not one.
        let mut big = LOFI3.to_vec();
        big.resize(song_text::PMD_SONG_MAX + 5000, 0);
        std::fs::write(&path, &big).unwrap();
        assert!(read_file("m2", &path).is_none());
    }

    /// Hostile bytes: no panic, no hang, nothing past the limits. Random
    /// bytes, real songs with bytes changed (so the layout is right often
    /// enough for the table to be reached), every cut of a song, and songs
    /// whose table is as long as the file and points at one long string.
    #[test]
    fn no_bytes_make_the_reader_panic_hang_or_grow() {
        const LOFI5: &[u8] = include_bytes!("../../../../scripts/fm-audio/pmd-test/fixtures/LOFI5.M2");
        let started = std::time::Instant::now();
        let mut state = 0x9e37_79b9_7f4a_7c15u64;
        let mut next = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        let mut songs = 0usize;
        let mut check = |extension: &str, bytes: &[u8]| {
            if let Some(tags) = read(extension, bytes) {
                songs += 1;
                let total: usize = [&tags.title, &tags.composer, &tags.arranger].iter().map(|text| text.chars().count()).sum::<usize>()
                    + tags.memo.iter().map(|line| line.chars().count()).sum::<usize>();
                assert!(total <= MAX_TOTAL_CHARS, "{total}");
                assert!(tags.title.chars().count() <= MAX_LINE_CHARS && tags.memo.len() <= song_text::MAX_MEMO_LINES);
                assert!(tags.search_text().chars().all(|ch| !is_unprintable(ch) || ch == '\n'));
                let _ = tags.to_json().to_string();
            }
        };
        for cut in 0..=LOFI3.len() {
            check("m", &LOFI3[..cut]);
        }
        for _ in 0..4000 {
            let length = (next() % 4000) as usize;
            let bytes: Vec<u8> = (0..length).map(|_| next() as u8).collect();
            check("m2", &bytes);
        }
        for _ in 0..12000 {
            let mut bytes = if next() % 2 == 0 { LOFI3.to_vec() } else { LOFI5.to_vec() };
            for _ in 0..1 + next() % 8 {
                let index = (next() as usize) % bytes.len();
                bytes[index] = next() as u8;
            }
            check("mz", &bytes);
        }
        // A table as long as the file, pointing at strings that never end or are all very long.
        for fill in [0xffu8, 0x41, 0x00] {
            let mut bytes = LOFI3.to_vec();
            let tone_ptr = usize::from(bytes[1 + 0x18]) | usize::from(bytes[2 + 0x18]) << 8;
            bytes.resize(song_text::PMD_SONG_MAX, fill);
            // The memo table now at the end of the part data, with the address of the long area in every entry.
            let table = tone_ptr + 0x40;
            bytes[1 + tone_ptr - 4] = table as u8;
            bytes[2 + tone_ptr - 4] = (table >> 8) as u8;
            for entry in 0..20000 {
                let at = 1 + table + entry * 2;
                if at + 1 >= bytes.len() {
                    break;
                }
                bytes[at] = 0x00;
                bytes[at + 1] = 0x04;
            }
            check("m", &bytes);
        }
        // Shift_JIS of any bytes.
        for _ in 0..3000 {
            let length = (next() % 3000) as usize;
            let bytes: Vec<u8> = (0..length).map(|_| next() as u8).collect();
            let text = decode_line(&bytes, MAX_LINE_CHARS);
            assert!(text.chars().count() <= MAX_LINE_CHARS && text == text.trim() && !text.contains("  "));
        }
        assert!(songs > 1000, "the fuzz must reach the table: {songs}");
        assert!(started.elapsed() < std::time::Duration::from_secs(60), "{:?}", started.elapsed());
    }

    #[tokio::test]
    async fn the_description_is_made_off_the_runtime_s_threads() {
        let dir = rag_core::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-song-tags").unwrap();
        let path = dir.path().join("lofi3.mz");
        std::fs::write(&path, LOFI3).unwrap();
        let json: Value = serde_json::from_str(&describe_file("mz", &path).await.unwrap()).unwrap();
        assert_eq!(json["song_tags"]["title"], "A Day at the Beach");
        assert!(describe_file("m", &dir.path().join("none")).await.is_none());
    }

    #[test]
    fn a_banks_voice_names_are_its_words() {
        let mut bank = vec![0xf0, 0x43, 0x00, 0x09, 0x20, 0x00];
        for voice in 0..32 {
            let mut v = vec![0u8; 128];
            let name: &[u8] = match voice {
                0 => b"E.PIANO 1 ",
                1 => b"          ",
                2 => b"A\x00B\x1b\x7fC   ",
                _ => b"BRASS   1",
            };
            v[118..118 + name.len().min(10)].copy_from_slice(&name[..name.len().min(10)]);
            bank.extend(v);
        }
        bank.extend([0, 0xf7]);
        let tags = read("syx", &bank).unwrap();
        assert_eq!(tags.format, "syx-dx7");
        assert!(tags.title.is_empty() && tags.composer.is_empty());
        // the blank name is left out, a control character is a space, runs of spaces are one
        assert_eq!(tags.memo[..3], ["E.PIANO 1", "A B C", "BRASS 1"]);
        assert_eq!(tags.memo.len(), 31);
        assert_eq!(tags.to_json()["song_tags"]["format"], "syx-dx7");
        assert!(tags.search_text().starts_with("memo: E.PIANO 1\nmemo: A B C"));
        // the name is not enough, and the bytes of a text are not a bank
        assert!(read("m", &bank).is_none() && read("vgm", &bank).is_none());
        assert!(read("syx", b"just some text").is_none() && read("SYX", b"").is_none());
        assert!(read("SYX", &bank).is_some());
        // four operators
        let mut four = vec![0xf0, 0x43, 0x00, 0x04, 0x20, 0x00];
        four.extend(vec![0u8; 32 * 128]);
        four.extend([0, 0xf7]);
        four[6 + 57..6 + 67].copy_from_slice(b"TX81Z VOX ");
        assert_eq!(read("syx", &four).unwrap().format, "syx-tx81z");
        assert_eq!(read("syx", &four).unwrap().memo, ["TX81Z VOX"]);
    }

    /// Whatever the bytes of a bank are: no panic, and the words stay within their limits.
    #[test]
    fn nothing_a_bank_says_panics_or_grows() {
        let mut state = 0x1234_5678_9abc_def1u64;
        let mut next = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        let mut bank = vec![0xf0, 0x43, 0x00, 0x09, 0x20, 0x00];
        // seven-bit bytes and a closing F7, so that a bank the reader takes is reached (a byte with the high bit ends a message)
        bank.extend((0..32 * 128 + 1).map(|_| (next() as u8) & 0x7f));
        bank.push(0xf7);
        let mut reached = 0;
        for _ in 0..4000 {
            let mut bytes = bank.clone();
            for _ in 0..next() % 5 {
                let index = (next() as usize) % 6;
                bytes[index] = if next() % 2 == 0 { [0xf0, 0x43, 0x00, 0x09, 0x20, 0x00][index] } else { next() as u8 };
            }
            if next() % 4 == 0 {
                bytes.truncate((next() as usize) % (bytes.len() + 1));
            }
            if let Some(tags) = read("syx", &bytes) {
                reached += 1;
                assert!(tags.memo.len() <= song_text::MAX_MEMO_LINES);
                assert!(tags.memo.iter().all(|line| line.chars().count() <= 10 && line.chars().all(|c| (' '..='~').contains(&c))));
                assert!(tags.memo.iter().map(|line| line.chars().count()).sum::<usize>() <= MAX_TOTAL_CHARS);
            }
        }
        assert!(reached > 500, "the fuzz must reach the names: {reached}");
    }
}
