//! Extracts the primary application icon embedded in a Windows PE image
//! (`.exe`, `.dll`, `.scr`) without loading the whole file into memory.
//!
//! Windows Explorer shows the first `RT_GROUP_ICON` resource of an executable
//! (icon index 0). This module walks the PE resource directory, gathers the
//! `RT_ICON` frames referenced by that group, and returns the largest frame that
//! decodes successfully. Everything is read with seeks so a multi-hundred-MB
//! installer costs only a handful of small reads.

use image::DynamicImage;
use std::io::{Read, Seek, SeekFrom};

const RT_ICON: u32 = 3;
const RT_GROUP_ICON: u32 = 14;

/// Upper bound for one icon frame. Real-world 256x256 32bpp DIBs are ~270KB.
const MAX_ICON_FRAME_BYTES: u32 = 8 * 1024 * 1024;
/// Upper bound for the GRPICONDIR payload (6 + 14 * count bytes).
const MAX_GROUP_BYTES: u32 = 64 * 1024;
/// Sanity limit for resource directory entry counts.
const MAX_DIRECTORY_ENTRIES: usize = 4096;
/// Total bytes we are willing to pull out of one executable.
const MAX_TOTAL_ICON_BYTES: usize = 32 * 1024 * 1024;

#[derive(Debug, Clone, Copy)]
struct Section {
    virtual_address: u32,
    virtual_size: u32,
    raw_pointer: u32,
    raw_size: u32,
}

#[derive(Debug, Clone, Copy)]
struct DirectoryEntry {
    /// Integer ID, or the string-name offset when `is_named` is set.
    id: u32,
    is_named: bool,
    /// Offset relative to the start of the resource section.
    offset: u32,
    is_directory: bool,
}

/// One frame of an icon group as it will appear in the synthesized ICO file.
#[derive(Debug, Clone)]
struct IconFrame {
    width: u8,
    height: u8,
    color_count: u8,
    planes: u16,
    bit_count: u16,
    pixel_area: u32,
    data: Vec<u8>,
}

struct PeReader<R> {
    reader: R,
    sections: Vec<Section>,
    resource_size: u32,
    resource_file_offset: u64,
}

fn u16_at(buf: &[u8], offset: usize) -> Option<u16> {
    let bytes = buf.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([bytes[0], bytes[1]]))
}

fn u32_at(buf: &[u8], offset: usize) -> Option<u32> {
    let bytes = buf.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn i32_at(buf: &[u8], offset: usize) -> Option<i32> {
    u32_at(buf, offset).map(|value| value as i32)
}

impl<R: Read + Seek> PeReader<R> {
    fn read_at(&mut self, offset: u64, len: usize) -> Option<Vec<u8>> {
        self.reader.seek(SeekFrom::Start(offset)).ok()?;
        let mut buf = vec![0u8; len];
        self.reader.read_exact(&mut buf).ok()?;
        Some(buf)
    }

    fn open(mut reader: R) -> Option<Self> {
        // IMAGE_DOS_HEADER: "MZ" magic and e_lfanew at 0x3C.
        reader.seek(SeekFrom::Start(0)).ok()?;
        let mut dos = [0u8; 64];
        reader.read_exact(&mut dos).ok()?;
        if &dos[0..2] != b"MZ" {
            return None;
        }
        let pe_offset = u32_at(&dos, 0x3C)? as u64;

        // "PE\0\0" + IMAGE_FILE_HEADER (20 bytes).
        reader.seek(SeekFrom::Start(pe_offset)).ok()?;
        let mut coff = [0u8; 24];
        reader.read_exact(&mut coff).ok()?;
        if &coff[0..4] != b"PE\0\0" {
            return None;
        }
        let section_count = u16_at(&coff, 4 + 2)? as usize;
        let optional_header_size = u16_at(&coff, 4 + 16)? as usize;
        if section_count == 0 || section_count > 256 || optional_header_size < 96 {
            return None;
        }

        // IMAGE_OPTIONAL_HEADER: PE32 (0x10b) or PE32+ (0x20b).
        let optional_offset = pe_offset + 24;
        let mut optional = vec![0u8; optional_header_size];
        reader.read_exact(&mut optional).ok()?;
        let magic = u16_at(&optional, 0)?;
        let (rva_count_offset, data_directory_offset) = match magic {
            0x10b => (92usize, 96usize),
            0x20b => (108usize, 112usize),
            _ => return None,
        };
        let rva_count = u32_at(&optional, rva_count_offset)?;
        if rva_count < 3 {
            return None;
        }
        // IMAGE_DIRECTORY_ENTRY_RESOURCE is index 2.
        let resource_rva = u32_at(&optional, data_directory_offset + 2 * 8)?;
        let resource_size = u32_at(&optional, data_directory_offset + 2 * 8 + 4)?;
        if resource_rva == 0 || resource_size < 16 {
            return None;
        }

        // Section table follows the optional header: 40 bytes per entry.
        let section_table_offset = optional_offset + optional_header_size as u64;
        reader.seek(SeekFrom::Start(section_table_offset)).ok()?;
        let mut table = vec![0u8; section_count * 40];
        reader.read_exact(&mut table).ok()?;
        let mut sections = Vec::with_capacity(section_count);
        for index in 0..section_count {
            let base = index * 40;
            sections.push(Section {
                virtual_size: u32_at(&table, base + 8)?,
                virtual_address: u32_at(&table, base + 12)?,
                raw_size: u32_at(&table, base + 16)?,
                raw_pointer: u32_at(&table, base + 20)?,
            });
        }

        let mut pe = PeReader {
            reader,
            sections,
            resource_size,
            resource_file_offset: 0,
        };
        pe.resource_file_offset = pe.rva_to_file_offset(resource_rva)?;
        Some(pe)
    }

    fn rva_to_file_offset(&self, rva: u32) -> Option<u64> {
        for section in &self.sections {
            let extent = section.virtual_size.max(section.raw_size);
            let start = section.virtual_address;
            let end = start.checked_add(extent)?;
            if rva >= start && rva < end {
                let delta = rva - start;
                if delta >= section.raw_size {
                    // Points into zero-filled tail of the section (no file data).
                    return None;
                }
                return Some(section.raw_pointer as u64 + delta as u64);
            }
        }
        None
    }

    fn resource_offset(&self, relative: u32) -> Option<u64> {
        if relative >= self.resource_size {
            return None;
        }
        Some(self.resource_file_offset + relative as u64)
    }

    /// Reads an IMAGE_RESOURCE_DIRECTORY and its entry table.
    fn read_directory(&mut self, relative: u32) -> Option<Vec<DirectoryEntry>> {
        let offset = self.resource_offset(relative)?;
        let header = self.read_at(offset, 16)?;
        let named_count = u16_at(&header, 12)? as usize;
        let id_count = u16_at(&header, 14)? as usize;
        let total = named_count + id_count;
        if total == 0 || total > MAX_DIRECTORY_ENTRIES {
            return None;
        }
        let table = self.read_at(offset + 16, total * 8)?;
        let mut entries = Vec::with_capacity(total);
        for index in 0..total {
            let name = u32_at(&table, index * 8)?;
            let data = u32_at(&table, index * 8 + 4)?;
            entries.push(DirectoryEntry {
                id: name & 0x7FFF_FFFF,
                is_named: name & 0x8000_0000 != 0,
                offset: data & 0x7FFF_FFFF,
                is_directory: data & 0x8000_0000 != 0,
            });
        }
        Some(entries)
    }

    /// Follows a leaf (language) directory to its IMAGE_RESOURCE_DATA_ENTRY and
    /// returns the raw resource bytes.
    fn read_leaf_data(&mut self, entry: DirectoryEntry, max_len: u32) -> Option<Vec<u8>> {
        let data_entry = if entry.is_directory {
            // Language level: take the first available language.
            let languages = self.read_directory(entry.offset)?;
            let first = languages.into_iter().find(|leaf| !leaf.is_directory)?;
            first.offset
        } else {
            entry.offset
        };
        let offset = self.resource_offset(data_entry)?;
        let record = self.read_at(offset, 16)?;
        let data_rva = u32_at(&record, 0)?;
        let size = u32_at(&record, 4)?;
        if size == 0 || size > max_len {
            return None;
        }
        let file_offset = self.rva_to_file_offset(data_rva)?;
        self.read_at(file_offset, size as usize)
    }

    fn find_type_directory(&mut self, resource_type: u32) -> Option<u32> {
        let root = self.read_directory(0)?;
        root.into_iter()
            .find(|entry| !entry.is_named && entry.id == resource_type && entry.is_directory)
            .map(|entry| entry.offset)
    }

    fn extract_primary_group_frames(&mut self) -> Option<Vec<IconFrame>> {
        let group_dir = self.find_type_directory(RT_GROUP_ICON)?;
        let groups = self.read_directory(group_dir)?;
        // Entries are stored named-first then by ascending ID, which is the
        // order Windows uses for icon index 0.
        let primary_group = *groups.first()?;
        let group_data = self.read_leaf_data(primary_group, MAX_GROUP_BYTES)?;

        // GRPICONDIR: idReserved u16, idType u16, idCount u16, then 14-byte entries.
        let count = u16_at(&group_data, 4)? as usize;
        if count == 0 {
            return None;
        }

        let icon_dir = self.find_type_directory(RT_ICON)?;
        let icon_entries = self.read_directory(icon_dir)?;

        let mut frames = Vec::with_capacity(count);
        let mut total_bytes = 0usize;
        for index in 0..count {
            let base = 6 + index * 14;
            let Some(record) = group_data.get(base..base + 14) else {
                break;
            };
            let planes = u16_at(record, 4)?;
            let bit_count = u16_at(record, 6)?;
            let icon_id = u16_at(record, 12)? as u32;
            let Some(icon_entry) = icon_entries
                .iter()
                .copied()
                .find(|entry| !entry.is_named && entry.id == icon_id)
            else {
                continue;
            };
            let Some(data) = self.read_leaf_data(icon_entry, MAX_ICON_FRAME_BYTES) else {
                continue;
            };
            total_bytes = total_bytes.saturating_add(data.len());
            if total_bytes > MAX_TOTAL_ICON_BYTES {
                break;
            }
            let Some((width, height, frame_bits)) = probe_frame_dimensions(&data) else {
                continue;
            };
            let bit_count = if frame_bits > 0 { frame_bits } else { bit_count };
            frames.push(IconFrame {
                width: if width >= 256 { 0 } else { width as u8 },
                height: if height >= 256 { 0 } else { height as u8 },
                color_count: record[2],
                planes: if planes == 0 { 1 } else { planes },
                bit_count,
                pixel_area: width.saturating_mul(height),
                data,
            });
        }

        if frames.is_empty() {
            None
        } else {
            Some(frames)
        }
    }
}

/// Returns `(width, height, bits_per_pixel)` for a PNG or DIB icon frame.
/// Dimensions come from the pixel data itself because the GRPICONDIR entry is
/// frequently wrong (0/garbage) and the ICO decoder refuses mismatched entries.
fn probe_frame_dimensions(data: &[u8]) -> Option<(u32, u32, u16)> {
    const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
    if data.starts_with(PNG_SIGNATURE) {
        // IHDR immediately follows the signature: length(4) "IHDR"(4) width(4) height(4).
        let width = u32::from_be_bytes(data.get(16..20)?.try_into().ok()?);
        let height = u32::from_be_bytes(data.get(20..24)?.try_into().ok()?);
        if width == 0 || height == 0 || width > 1024 || height > 1024 {
            return None;
        }
        return Some((width, height, 32));
    }

    // BITMAPINFOHEADER: biSize u32, biWidth i32, biHeight i32, biPlanes u16, biBitCount u16.
    let header_size = u32_at(data, 0)?;
    if header_size < 40 {
        return None;
    }
    let width = i32_at(data, 4)?;
    let height = i32_at(data, 8)?;
    let bit_count = u16_at(data, 14)?;
    if width <= 0 || height == 0 {
        return None;
    }
    // The DIB height covers both the XOR (color) and AND (mask) bitmaps.
    let height = (height.unsigned_abs() / 2).max(1);
    let width = width as u32;
    if width > 1024 || height > 1024 {
        return None;
    }
    Some((width, height, bit_count))
}

/// Wraps a single frame into an ICO container the `image` crate can decode.
fn build_single_frame_ico(frame: &IconFrame) -> Vec<u8> {
    let mut ico = Vec::with_capacity(6 + 16 + frame.data.len());
    ico.extend_from_slice(&0u16.to_le_bytes()); // idReserved
    ico.extend_from_slice(&1u16.to_le_bytes()); // idType = ICON
    ico.extend_from_slice(&1u16.to_le_bytes()); // idCount
    ico.push(frame.width);
    ico.push(frame.height);
    ico.push(frame.color_count);
    ico.push(0);
    ico.extend_from_slice(&frame.planes.to_le_bytes());
    ico.extend_from_slice(&frame.bit_count.to_le_bytes());
    ico.extend_from_slice(&(frame.data.len() as u32).to_le_bytes());
    ico.extend_from_slice(&22u32.to_le_bytes()); // image offset: 6 + 16
    ico.extend_from_slice(&frame.data);
    ico
}

fn decode_largest_frame(frames: &[IconFrame]) -> Option<DynamicImage> {
    let mut order: Vec<&IconFrame> = frames.iter().collect();
    // Largest first; on equal size prefer deeper color.
    order.sort_by(|a, b| {
        b.pixel_area
            .cmp(&a.pixel_area)
            .then(b.bit_count.cmp(&a.bit_count))
    });
    for frame in order {
        let ico = build_single_frame_ico(frame);
        if let Ok(image) = image::load_from_memory_with_format(&ico, image::ImageFormat::Ico) {
            if image.width() > 0 && image.height() > 0 {
                return Some(image);
            }
        }
    }
    None
}

/// Extracts the primary icon (icon index 0) from a PE executable as an RGBA
/// image. Returns `None` when the file is not a PE image, has no icon group,
/// or none of the frames can be decoded.
pub fn extract_primary_icon_from_reader<R: Read + Seek>(reader: R) -> Option<DynamicImage> {
    let mut pe = PeReader::open(reader)?;
    let frames = pe.extract_primary_group_frames()?;
    decode_largest_frame(&frames)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
    use std::io::Cursor;
    use std::path::Path;

    /// Builds a minimal PE32 image with a single `.rsrc` section containing one
    /// icon group that references the supplied icon frames.
    fn build_test_pe(frames: &[(u8, u8, u16, Vec<u8>)]) -> Vec<u8> {
        const RSRC_RVA: u32 = 0x1000;
        const RSRC_RAW: u32 = 0x200;

        // ---- resource section body ----
        let mut rsrc = Vec::new();
        let push_dir = |buf: &mut Vec<u8>, entries: &[(u32, u32)]| {
            buf.extend_from_slice(&[0u8; 12]);
            buf.extend_from_slice(&0u16.to_le_bytes());
            buf.extend_from_slice(&(entries.len() as u16).to_le_bytes());
            for (name, data) in entries {
                buf.extend_from_slice(&name.to_le_bytes());
                buf.extend_from_slice(&data.to_le_bytes());
            }
        };

        // Layout (relative offsets):
        // root dir (16 + 2*8 = 32) at 0
        // RT_ICON dir (16 + n*8) at 32
        // RT_GROUP_ICON dir (16 + 8) at 32 + 16 + n*8
        // language dirs for each icon (24 each) then for the group
        // data entries (16 each)
        // payloads
        let n = frames.len() as u32;
        let icon_dir = 32u32;
        let group_dir = icon_dir + 16 + n * 8;
        let lang_dirs = group_dir + 24;
        let data_entries = lang_dirs + 24 * (n + 1);
        let payload_start = data_entries + 16 * (n + 1);

        push_dir(
            &mut rsrc,
            &[
                (RT_ICON, icon_dir | 0x8000_0000),
                (RT_GROUP_ICON, group_dir | 0x8000_0000),
            ],
        );
        let icon_entries: Vec<(u32, u32)> = (0..n)
            .map(|i| (i + 1, (lang_dirs + 24 * i) | 0x8000_0000))
            .collect();
        push_dir(&mut rsrc, &icon_entries);
        push_dir(&mut rsrc, &[(1, (lang_dirs + 24 * n) | 0x8000_0000)]);
        for i in 0..=n {
            push_dir(&mut rsrc, &[(0x0409, data_entries + 16 * i)]);
        }

        // Group payload
        let mut group = Vec::new();
        group.extend_from_slice(&0u16.to_le_bytes());
        group.extend_from_slice(&1u16.to_le_bytes());
        group.extend_from_slice(&(frames.len() as u16).to_le_bytes());
        for (i, (w, h, bits, data)) in frames.iter().enumerate() {
            group.push(*w);
            group.push(*h);
            group.push(0);
            group.push(0);
            group.extend_from_slice(&1u16.to_le_bytes());
            group.extend_from_slice(&bits.to_le_bytes());
            group.extend_from_slice(&(data.len() as u32).to_le_bytes());
            group.extend_from_slice(&((i + 1) as u16).to_le_bytes());
        }

        let mut payloads: Vec<&[u8]> = frames.iter().map(|f| f.3.as_slice()).collect();
        payloads.push(&group);
        let mut cursor = payload_start;
        for payload in &payloads {
            rsrc.extend_from_slice(&(RSRC_RVA + cursor).to_le_bytes());
            rsrc.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            rsrc.extend_from_slice(&0u32.to_le_bytes());
            rsrc.extend_from_slice(&0u32.to_le_bytes());
            cursor += payload.len() as u32;
        }
        assert_eq!(rsrc.len() as u32, payload_start);
        for payload in &payloads {
            rsrc.extend_from_slice(payload);
        }

        // ---- headers ----
        let mut pe = vec![0u8; RSRC_RAW as usize];
        pe[0] = b'M';
        pe[1] = b'Z';
        let pe_offset = 0x40u32;
        pe[0x3C..0x40].copy_from_slice(&pe_offset.to_le_bytes());
        let mut h = pe_offset as usize;
        pe[h..h + 4].copy_from_slice(b"PE\0\0");
        h += 4;
        pe[h..h + 2].copy_from_slice(&0x014cu16.to_le_bytes()); // i386
        pe[h + 2..h + 4].copy_from_slice(&1u16.to_le_bytes()); // one section
        pe[h + 16..h + 18].copy_from_slice(&224u16.to_le_bytes()); // optional header size
        h += 20;
        let opt = h;
        pe[opt..opt + 2].copy_from_slice(&0x10bu16.to_le_bytes());
        pe[opt + 92..opt + 96].copy_from_slice(&16u32.to_le_bytes());
        pe[opt + 96 + 16..opt + 96 + 20].copy_from_slice(&RSRC_RVA.to_le_bytes());
        pe[opt + 96 + 20..opt + 96 + 24].copy_from_slice(&(rsrc.len() as u32).to_le_bytes());
        let sect = opt + 224;
        pe[sect..sect + 5].copy_from_slice(b".rsrc");
        pe[sect + 8..sect + 12].copy_from_slice(&(rsrc.len() as u32).to_le_bytes());
        pe[sect + 12..sect + 16].copy_from_slice(&RSRC_RVA.to_le_bytes());
        pe[sect + 16..sect + 20].copy_from_slice(&(rsrc.len() as u32).to_le_bytes());
        pe[sect + 20..sect + 24].copy_from_slice(&RSRC_RAW.to_le_bytes());
        pe.extend_from_slice(&rsrc);
        pe
    }

    fn png_frame(size: u32, rgba: [u8; 4]) -> Vec<u8> {
        let img = image::RgbaImage::from_pixel(size, size, image::Rgba(rgba));
        let mut buf = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut buf, image::ImageFormat::Png)
            .unwrap();
        buf.into_inner()
    }

    /// 32bpp BGRA DIB with a doubled height and an all-zero AND mask.
    fn dib_frame(size: u32, bgra: [u8; 4]) -> Vec<u8> {
        let mut dib = Vec::new();
        dib.extend_from_slice(&40u32.to_le_bytes());
        dib.extend_from_slice(&(size as i32).to_le_bytes());
        dib.extend_from_slice(&((size * 2) as i32).to_le_bytes());
        dib.extend_from_slice(&1u16.to_le_bytes());
        dib.extend_from_slice(&32u16.to_le_bytes());
        dib.extend_from_slice(&[0u8; 24]);
        for _ in 0..size * size {
            dib.extend_from_slice(&bgra);
        }
        let mask_row = (size.div_ceil(32) * 4) as usize;
        dib.extend(std::iter::repeat_n(0u8, mask_row * size as usize));
        dib
    }

    #[test]
    fn picks_the_largest_frame_of_the_first_group() {
        let pe = build_test_pe(&[
            (16, 16, 32, dib_frame(16, [0, 0, 255, 255])),
            (0, 0, 32, png_frame(256, [10, 200, 30, 255])),
            (48, 48, 32, dib_frame(48, [255, 0, 0, 255])),
        ]);
        let icon = extract_primary_icon_from_reader(Cursor::new(pe)).expect("icon");
        assert_eq!((icon.width(), icon.height()), (256, 256));
        let pixel = icon.to_rgba8().get_pixel(0, 0).0;
        assert_eq!(pixel, [10, 200, 30, 255]);
    }

    /// The backend reads the icon through the parser helper, reduced to the
    /// edge it asks for, and a file that is no program has none.
    #[test]
    fn the_parser_helper_sends_the_icon_reduced() {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-pe-icon").unwrap();
        let program = dir.path().join("a.exe");
        std::fs::write(&program, build_test_pe(&[(0, 0, 32, png_frame(256, [10, 200, 30, 255]))])).unwrap();
        let whole = crate::common::parse_helper::pe_icon(&program, 0).unwrap();
        assert_eq!((whole.image.width(), whole.image.height()), (256, 256));
        assert!(whole.image.color().has_alpha());
        assert_eq!(whole.image.to_rgba8().get_pixel(0, 0).0, [10, 200, 30, 255]);
        let small = crate::common::parse_helper::pe_icon(&program, 64).unwrap();
        assert_eq!((small.image.width(), small.image.height()), (64, 64));
        let text = dir.path().join("b.exe");
        std::fs::write(&text, b"MZ not a program").unwrap();
        assert!(crate::common::parse_helper::pe_icon(&text, 0).is_err());
    }

    #[test]
    fn decodes_dib_frames_with_correct_colors() {
        let pe = build_test_pe(&[(32, 32, 32, dib_frame(32, [0, 0, 255, 255]))]);
        let icon = extract_primary_icon_from_reader(Cursor::new(pe)).expect("icon");
        assert_eq!((icon.width(), icon.height()), (32, 32));
        // BGRA (0,0,255) is red.
        let pixel = icon.to_rgba8().get_pixel(5, 5).0;
        assert_eq!(&pixel[..3], &[255, 0, 0]);
    }

    #[test]
    fn ignores_wrong_group_dimensions() {
        // Group entry claims 16x16 but the PNG is 64x64.
        let pe = build_test_pe(&[(16, 16, 0, png_frame(64, [1, 2, 3, 255]))]);
        let icon = extract_primary_icon_from_reader(Cursor::new(pe)).expect("icon");
        assert_eq!((icon.width(), icon.height()), (64, 64));
    }

    /// Manual check against real executables:
    /// `PE_ICON_SAMPLES=/a.exe:/b.exe PE_ICON_OUT=/tmp/out cargo test --lib pe_icon -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn extracts_icons_from_sample_executables() {
        let Some(samples) = crate::common::env::env_optional_string("PE_ICON_SAMPLES") else {
            return;
        };
        let out_dir = crate::common::env::env_string("PE_ICON_OUT", "/tmp/pe-icon-out");
        std::fs::create_dir_all(&out_dir).unwrap();
        for sample in samples.split(':').filter(|s| !s.is_empty()) {
            let path = Path::new(sample);
            let started = std::time::Instant::now();
            let icon = extract_primary_icon_from_reader(File::open(path).unwrap());
            let elapsed = started.elapsed();
            match icon {
                Some(icon) => {
                    let name = path.file_stem().unwrap().to_string_lossy();
                    let out = Path::new(&out_dir).join(format!("{name}.png"));
                    icon.save(&out).unwrap();
                    println!(
                        "{sample}: {}x{} in {:?} -> {}",
                        icon.width(),
                        icon.height(),
                        elapsed,
                        out.display()
                    );
                }
                None => println!("{sample}: no icon ({elapsed:?})"),
            }
        }
    }

    #[test]
    fn rejects_non_pe_input() {
        assert!(extract_primary_icon_from_reader(Cursor::new(b"not an exe".to_vec())).is_none());
        assert!(extract_primary_icon_from_reader(Cursor::new(vec![b'M', b'Z'])).is_none());
    }

    #[test]
    fn returns_none_without_icon_group() {
        let pe = build_test_pe(&[]);
        assert!(extract_primary_icon_from_reader(Cursor::new(pe)).is_none());
    }
}
