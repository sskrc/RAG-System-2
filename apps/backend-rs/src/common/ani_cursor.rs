//! The frame an animated cursor (`.ani`, a RIFF `ACON`) shows first, for its
//! thumbnail. ImageMagick has no ANI reader (ani-thumbnail-imagemagick-2026-10-23.md),
//! so the file is walked here and that frame, an ICO or CUR, goes to the
//! `image` crate's ICO decoder.
//!
//! The browser's viewer reads the same format (`aniFormat.ts`) with the same
//! limits. The checks are the ones whose absence made the format a classic
//! hole (CVE-2007-0038 read a second `anih` into a fixed buffer without
//! looking at its length): every chunk stays inside its parent, `anih` comes
//! once and is 36 bytes, the frame and step counts are bounded, `rate` and
//! `seq ` are exactly one word per step and `seq ` names frames that exist.

use image::DynamicImage;
use std::io::Read;

/// A larger file is not read: real cursors are a few hundred KB at most.
pub const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
/// Frames and steps a cursor may have.
pub const MAX_FRAMES: u32 = 512;
/// Chunks in the whole file, at every level.
const MAX_CHUNKS: usize = 4096;
/// `RIFF` holds `LIST`, which holds the frames; nothing goes deeper.
const MAX_DEPTH: usize = 2;
/// Images in one frame's icon directory.
const MAX_ICON_ENTRIES: u16 = 64;
/// A cursor frame is at most 256×256 (the ICO directory cannot say more).
pub const MAX_FRAME_SIDE: u32 = 256;
/// `anih` flag: the frames are icons (not raw bitmaps).
const AF_ICON: u32 = 1;

/// The `anih` header (its default step time, `jifRate`, matters only to the viewer).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct AniHeader {
    frames: u32,
    steps: u32,
    flags: u32,
}

/// A parsed cursor: each frame's icon bytes, as stored, and the frame each
/// step shows. The step times (`rate`) are checked but matter only to the viewer.
#[derive(Debug)]
pub struct Ani<'a> {
    pub frames: Vec<&'a [u8]>,
    /// From `seq `; without it the steps show the frames in order.
    pub sequence: Option<Vec<u32>>,
}

impl Ani<'_> {
    /// The frame the cursor shows first.
    pub fn first_shown(&self) -> &[u8] {
        let index = self.sequence.as_ref().map_or(0, |s| s[0] as usize);
        self.frames[index]
    }
}

fn u16_at(buf: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(buf.get(at..at + 2)?.try_into().ok()?))
}

fn u32_at(buf: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(buf.get(at..at + 4)?.try_into().ok()?))
}

/// One word per step.
fn words(data: &[u8], steps: u32, what: &'static str) -> Result<Vec<u32>, &'static str> {
    if data.len() != steps as usize * 4 {
        return Err(what);
    }
    Ok(data.as_chunks::<4>().0.iter().map(|w| u32::from_le_bytes([w[0], w[1], w[2], w[3]])).collect())
}

#[derive(Default)]
struct Found<'a> {
    header: Option<AniHeader>,
    frames: Vec<&'a [u8]>,
    rate: Option<&'a [u8]>,
    seq: Option<&'a [u8]>,
    chunks: usize,
}

/// Walks the chunks of `buf[start..end]`. A chunk that claims more bytes than
/// its parent has left is an error, not a read past it.
fn walk<'a>(
    buf: &'a [u8],
    start: usize,
    end: usize,
    depth: usize,
    in_frames: bool,
    found: &mut Found<'a>,
) -> Result<(), &'static str> {
    let mut at = start;
    while end.saturating_sub(at) >= 8 {
        found.chunks += 1;
        if found.chunks > MAX_CHUNKS {
            return Err("too many chunks");
        }
        let id = &buf[at..at + 4];
        let len = u32_at(buf, at + 4).ok_or("truncated chunk")? as usize;
        let data_start = at + 8;
        if len > end - data_start {
            return Err("a chunk is longer than its parent");
        }
        let data = &buf[data_start..data_start + len];
        if in_frames {
            if id == b"icon" {
                if found.frames.len() as u32 >= MAX_FRAMES {
                    return Err("too many frames");
                }
                found.frames.push(data);
            }
        } else {
            match id {
                b"anih" => {
                    if found.header.is_some() {
                        return Err("a second anih");
                    }
                    if len != 36 || u32_at(data, 0) != Some(36) {
                        return Err("anih is not 36 bytes");
                    }
                    let word = |i: usize| u32_at(data, i * 4).unwrap_or(0);
                    found.header =
                        Some(AniHeader { frames: word(1), steps: word(2), flags: word(8) });
                }
                b"rate" => {
                    if found.rate.replace(data).is_some() {
                        return Err("a second rate");
                    }
                }
                b"seq " => {
                    if found.seq.replace(data).is_some() {
                        return Err("a second seq");
                    }
                }
                b"LIST" => {
                    if len < 4 {
                        return Err("a LIST without its type");
                    }
                    if depth >= MAX_DEPTH {
                        return Err("nested too deep");
                    }
                    let frames = &data[..4] == b"fram";
                    walk(buf, data_start + 4, data_start + len, depth + 1, frames, found)?;
                }
                _ => {}
            }
        }
        // Odd lengths are padded to even; the last pad may be missing.
        at = (data_start + len + (len & 1)).min(end);
    }
    Ok(())
}

/// Parses a whole `.ani` held in memory.
pub fn parse(buf: &[u8]) -> Result<Ani<'_>, &'static str> {
    if buf.len() as u64 > MAX_FILE_BYTES {
        return Err("too large");
    }
    if buf.len() < 12 || &buf[..4] != b"RIFF" || &buf[8..12] != b"ACON" {
        return Err("not an ANI");
    }
    let riff_len = u32_at(buf, 4).ok_or("not an ANI")? as usize;
    if riff_len < 4 || riff_len > buf.len() - 8 {
        return Err("the RIFF length runs past the file");
    }
    let mut found = Found::default();
    walk(buf, 12, 8 + riff_len, 1, false, &mut found)?;

    let header = found.header.ok_or("no anih")?;
    if !(1..=MAX_FRAMES).contains(&header.frames) || !(1..=MAX_FRAMES).contains(&header.steps) {
        return Err("frame or step count out of range");
    }
    if header.flags & AF_ICON == 0 {
        return Err("raw-bitmap frames are not read");
    }
    if found.frames.len() != header.frames as usize {
        return Err("the frame count does not match the icons");
    }
    if let Some(data) = found.rate {
        words(data, header.steps, "rate is not one word per step")?;
    }
    let sequence = found.seq.map(|data| words(data, header.steps, "seq is not one word per step")).transpose()?;
    if let Some(sequence) = &sequence {
        if sequence.iter().any(|&frame| frame >= header.frames) {
            return Err("seq names a frame that does not exist");
        }
    }
    Ok(Ani { frames: found.frames, sequence })
}

/// A frame's icon directory checked and made an ICO: a CUR differs only in
/// its type (2) and in hotspots where an ICO has planes and bit depth, which
/// the decoder would read as a depth.
pub fn frame_as_ico(frame: &[u8]) -> Result<Vec<u8>, &'static str> {
    let kind = u16_at(frame, 2).ok_or("truncated icon")?;
    let count = u16_at(frame, 4).ok_or("truncated icon")?;
    if u16_at(frame, 0) != Some(0) || !(kind == 1 || kind == 2) {
        return Err("not an icon");
    }
    if count == 0 || count > MAX_ICON_ENTRIES {
        return Err("icon entry count out of range");
    }
    let directory_end = 6 + usize::from(count) * 16;
    if frame.len() < directory_end {
        return Err("truncated icon directory");
    }
    let mut ico = frame.to_vec();
    for entry in 0..usize::from(count) {
        let at = 6 + entry * 16;
        let size = u32_at(frame, at + 8).unwrap_or(0) as usize;
        let offset = u32_at(frame, at + 12).unwrap_or(0) as usize;
        if size == 0 || offset < directory_end || offset.checked_add(size).is_none_or(|e| e > frame.len()) {
            return Err("an icon image lies outside the frame");
        }
        // The directory's one byte for a side says 256 at the most; the
        // image's own header can say more, and a decoder believes it.
        entry_within_cursor_size(&frame[offset..offset + size])?;
        if kind == 2 {
            ico[at + 4..at + 8].copy_from_slice(&[1, 0, 0, 0]);
        }
    }
    ico[2] = 1;
    Ok(ico)
}

/// An icon image's own sides, read from its header before any decoder is
/// asked: a PNG's IHDR, or a bitmap's header (whose height counts the mask
/// too, so twice).
fn entry_within_cursor_size(image: &[u8]) -> Result<(), &'static str> {
    const PNG: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    let side = MAX_FRAME_SIDE;
    if image.starts_with(PNG) {
        let be = |at: usize| image.get(at..at + 4).map(|bytes| u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]));
        let (width, height) = (be(16).ok_or("a truncated PNG frame")?, be(20).ok_or("a truncated PNG frame")?);
        if width == 0 || height == 0 || width > side || height > side {
            return Err("an icon image is larger than a cursor");
        }
        return Ok(());
    }
    let header = u32_at(image, 0).ok_or("a truncated bitmap frame")?;
    if header < 12 {
        return Err("a bitmap frame without its header");
    }
    let signed = |at: usize| u32_at(image, at).map(|value| i64::from(value as i32));
    let (width, height) = (signed(4).ok_or("a truncated bitmap frame")?, signed(8).ok_or("a truncated bitmap frame")?);
    if width <= 0 || width > i64::from(side) || height == 0 || height.abs() > 2 * i64::from(side) {
        return Err("an icon image is larger than a cursor");
    }
    Ok(())
}

/// Decodes the frame shown first, refusing one larger than a cursor can be.
pub fn first_frame_from_bytes(buf: &[u8]) -> Result<DynamicImage, &'static str> {
    let ani = parse(buf)?;
    let ico = frame_as_ico(ani.first_shown())?;
    let image = image::load_from_memory_with_format(&ico, image::ImageFormat::Ico)
        .map_err(|_| "the first frame does not decode")?;
    if image.width() > MAX_FRAME_SIDE || image.height() > MAX_FRAME_SIDE {
        return Err("the first frame is larger than a cursor");
    }
    Ok(image)
}

/// The first frame of the cursor in `file`, or why it is not one this reads.
/// Read in the parser helper (`common::parse_run`), not in the backend.
pub fn first_frame_from_file(file: std::fs::File) -> Result<DynamicImage, String> {
    let mut buf = Vec::new();
    file.take(MAX_FILE_BYTES + 1).read_to_end(&mut buf).map_err(|error| error.to_string())?;
    first_frame_from_bytes(&buf).map_err(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 32-bit BMP icon of one colour, as an ICO (or a CUR).
    fn icon(side: u32, cur: bool) -> Vec<u8> {
        let mut dib = Vec::new();
        for v in [40u32, side, side * 2] {
            dib.extend_from_slice(&v.to_le_bytes());
        }
        dib.extend_from_slice(&1u16.to_le_bytes());
        dib.extend_from_slice(&32u16.to_le_bytes());
        dib.extend_from_slice(&[0u8; 24]);
        for _ in 0..side * side {
            dib.extend_from_slice(&[0, 0, 255, 255]);
        }
        let mask_row = side.div_ceil(32) * 4;
        dib.extend(std::iter::repeat_n(0u8, (mask_row * side) as usize));
        let mut out = vec![0, 0, if cur { 2 } else { 1 }, 0, 1, 0];
        out.extend_from_slice(&[(side % 256) as u8, (side % 256) as u8, 0, 0]);
        let (a, b) = if cur { (3u16, 300u16) } else { (1, 32) };
        out.extend_from_slice(&a.to_le_bytes());
        out.extend_from_slice(&b.to_le_bytes());
        out.extend_from_slice(&(dib.len() as u32).to_le_bytes());
        out.extend_from_slice(&22u32.to_le_bytes());
        out.extend(dib);
        out
    }

    fn chunk(id: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut out = id.to_vec();
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(data);
        if data.len() % 2 == 1 {
            out.push(0);
        }
        out
    }

    fn anih(frames: u32, steps: u32) -> Vec<u8> {
        [36, frames, steps, 0, 0, 0, 0, 10, AF_ICON].iter().flat_map(|w: &u32| w.to_le_bytes()).collect()
    }

    fn words_of(values: &[u32]) -> Vec<u8> {
        values.iter().flat_map(|w| w.to_le_bytes()).collect()
    }

    fn riff(chunks: &[Vec<u8>]) -> Vec<u8> {
        let mut body = b"ACON".to_vec();
        for c in chunks {
            body.extend_from_slice(c);
        }
        let mut out = b"RIFF".to_vec();
        out.extend_from_slice(&(body.len() as u32).to_le_bytes());
        out.extend(body);
        out
    }

    fn frames(icons: &[Vec<u8>]) -> Vec<u8> {
        let mut data = b"fram".to_vec();
        for i in icons {
            data.extend(chunk(b"icon", i));
        }
        chunk(b"LIST", &data)
    }

    fn cursor(frames_n: u32, cur: bool) -> Vec<u8> {
        let icons: Vec<_> = (0..frames_n).map(|_| icon(32, cur)).collect();
        riff(&[chunk(b"anih", &anih(frames_n, frames_n)), frames(&icons)])
    }

    #[test]
    fn reads_the_first_frame_of_a_cursor() {
        let image = first_frame_from_bytes(&cursor(3, false)).expect("decodes");
        assert_eq!((image.width(), image.height()), (32, 32));
        let pixel = image.to_rgba8().get_pixel(0, 0).0;
        assert_eq!(pixel, [255, 0, 0, 255]);
    }

    #[test]
    fn reads_the_first_frame_from_a_file_and_not_a_file_that_is_not_one() {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "ani-cursor").unwrap();
        let good = dir.path().join("busy.ani");
        std::fs::write(&good, cursor(2, false)).expect("write");
        assert_eq!(first_frame_from_file(std::fs::File::open(&good).unwrap()).map(|i| i.width()), Ok(32));
        // And as the parser helper reads it for the backend.
        assert_eq!(crate::common::parse_helper::ani_frame(&good).map(|frame| frame.image.width()), Ok(32));
        let bad = dir.path().join("fake.ani");
        std::fs::write(&bad, b"RIFF\x04\x00\x00\x00WAVE").expect("write");
        assert!(first_frame_from_file(std::fs::File::open(&bad).unwrap()).is_err());
        assert!(crate::common::parse_helper::ani_frame(&bad).is_err());
    }

    #[test]
    fn reads_cur_frames_whose_hotspot_would_read_as_a_depth() {
        let image = first_frame_from_bytes(&cursor(2, true)).expect("decodes");
        assert_eq!(image.width(), 32);
    }

    #[test]
    fn reads_rate_and_seq_one_word_per_step() {
        let file = riff(&[
            chunk(b"anih", &anih(2, 3)),
            chunk(b"rate", &words_of(&[5, 6, 7])),
            chunk(b"seq ", &words_of(&[1, 0, 1])),
            frames(&[icon(16, false), icon(16, false)]),
        ]);
        let ani = parse(&file).expect("parses");
        assert_eq!(ani.sequence.as_deref(), Some(&[1, 0, 1][..]));
        assert!(std::ptr::eq(ani.first_shown(), ani.frames[1]));
    }

    #[test]
    fn refuses_a_second_anih() {
        let file = riff(&[chunk(b"anih", &anih(1, 1)), chunk(b"anih", &anih(1, 1)), frames(&[icon(16, false)])]);
        assert_eq!(parse(&file).unwrap_err(), "a second anih");
    }

    #[test]
    fn refuses_an_anih_of_another_length() {
        let mut long = anih(1, 1);
        long.extend_from_slice(&[0; 64]);
        let file = riff(&[chunk(b"anih", &long), frames(&[icon(16, false)])]);
        assert_eq!(parse(&file).unwrap_err(), "anih is not 36 bytes");
    }

    #[test]
    fn refuses_a_chunk_longer_than_its_parent() {
        let mut file = cursor(1, false);
        // The anih chunk's length, right after "RIFF....ACONanih".
        file[16..20].copy_from_slice(&0xFFFF_FFF0u32.to_le_bytes());
        assert_eq!(parse(&file).unwrap_err(), "a chunk is longer than its parent");
        let mut file = cursor(1, false);
        file[4..8].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(parse(&file).unwrap_err(), "the RIFF length runs past the file");
    }

    #[test]
    fn refuses_a_seq_naming_a_missing_frame() {
        let file = riff(&[
            chunk(b"anih", &anih(1, 2)),
            chunk(b"seq ", &words_of(&[0, 1])),
            frames(&[icon(16, false)]),
        ]);
        assert_eq!(parse(&file).unwrap_err(), "seq names a frame that does not exist");
    }

    #[test]
    fn refuses_a_rate_of_the_wrong_length() {
        let file = riff(&[chunk(b"anih", &anih(1, 2)), chunk(b"rate", &words_of(&[1])), frames(&[icon(16, false)])]);
        assert_eq!(parse(&file).unwrap_err(), "rate is not one word per step");
    }

    #[test]
    fn refuses_zero_and_huge_frame_counts() {
        let file = riff(&[chunk(b"anih", &anih(0, 0)), frames(&[])]);
        assert_eq!(parse(&file).unwrap_err(), "frame or step count out of range");
        let file = riff(&[chunk(b"anih", &anih(1_000_000, 1)), frames(&[icon(16, false)])]);
        assert_eq!(parse(&file).unwrap_err(), "frame or step count out of range");
    }

    #[test]
    fn refuses_a_truncated_file() {
        let file = cursor(2, false);
        for cut in [3, 11, 20, file.len() / 2, file.len() - 1] {
            assert!(parse(&file[..cut]).is_err() || first_frame_from_bytes(&file[..cut]).is_err(), "cut at {cut}");
        }
    }

    #[test]
    fn refuses_lists_nested_deeper_than_the_frames() {
        let inner = chunk(b"LIST", b"fram");
        let mut outer = b"INFO".to_vec();
        outer.extend(inner);
        let file = riff(&[chunk(b"anih", &anih(1, 1)), chunk(b"LIST", &outer), frames(&[icon(16, false)])]);
        assert_eq!(parse(&file).unwrap_err(), "nested too deep");
    }

    /// The image inside an icon says its own sides; one beyond a cursor's is
    /// refused before a decoder allocates for it.
    #[test]
    fn refuses_an_icon_image_whose_own_header_claims_more_than_a_cursor() {
        let mut bitmap = icon(16, false);
        bitmap[22 + 4..22 + 8].copy_from_slice(&60_000i32.to_le_bytes());
        assert_eq!(frame_as_ico(&bitmap).unwrap_err(), "an icon image is larger than a cursor");
        let mut tall = icon(16, false);
        tall[22 + 8..22 + 12].copy_from_slice(&(-1_000_000i32).to_le_bytes());
        assert!(frame_as_ico(&tall).is_err());
        // A PNG whose IHDR says 70000 x 70000 (nothing after it is read).
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        png.extend_from_slice(&70_000u32.to_be_bytes());
        png.extend_from_slice(&70_000u32.to_be_bytes());
        png.extend_from_slice(&[8, 6, 0, 0, 0]);
        let mut frame = vec![0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 32, 0];
        frame.extend_from_slice(&(png.len() as u32).to_le_bytes());
        frame.extend_from_slice(&22u32.to_le_bytes());
        frame.extend_from_slice(&png);
        assert_eq!(frame_as_ico(&frame).unwrap_err(), "an icon image is larger than a cursor");
    }

    #[test]
    fn refuses_an_icon_image_outside_its_frame() {
        let mut bad = icon(16, false);
        bad[18..22].copy_from_slice(&10_000u32.to_le_bytes());
        assert_eq!(frame_as_ico(&bad).unwrap_err(), "an icon image lies outside the frame");
    }
}
