//! The float TIFF JxrDecApp writes of a float JPEG XR in its own pixel format
//! (an HDR screenshot's 64bppRGBAHalf), which the image crate does not read
//! (it has no 16-bit float TIFF): uncompressed, interleaved, in strips. Only
//! the decoder's own output is read here, out of its workspace; JxrDecApp's
//! conversion to 128bppRGBAFloat (`-c 28`) is no way round it: it writes
//! every other pixel black (browser-unreadable-images-hdr-2026-12-01.md).

use image::{DynamicImage, Rgba, Rgba32FImage};

const MAX_PIXELS: u64 = 128 * 1024 * 1024;

/// A little- or big-endian reader of the file's words.
struct Words<'a> {
    bytes: &'a [u8],
    little: bool,
}

impl Words<'_> {
    fn u16(&self, at: usize) -> Option<u16> {
        let b = self.bytes.get(at..at + 2)?;
        Some(if self.little { u16::from_le_bytes([b[0], b[1]]) } else { u16::from_be_bytes([b[0], b[1]]) })
    }

    fn u32(&self, at: usize) -> Option<u32> {
        let b = self.bytes.get(at..at + 4)?;
        Some(if self.little { u32::from_le_bytes([b[0], b[1], b[2], b[3]]) } else { u32::from_be_bytes([b[0], b[1], b[2], b[3]]) })
    }
}

/// One entry of the first IFD: its values (SHORT or LONG), inline or at their offset.
fn values(words: &Words, entry: usize) -> Option<Vec<u32>> {
    let kind = words.u16(entry + 2)?;
    let count = words.u32(entry + 4)? as usize;
    let size = match kind {
        3 => 2,
        4 => 4,
        _ => return None,
    };
    if count == 0 || count > 1 << 20 {
        return None;
    }
    let start = if size * count <= 4 { entry + 8 } else { words.u32(entry + 8)? as usize };
    (0..count).map(|n| if size == 2 { words.u16(start + n * 2).map(u32::from) } else { words.u32(start + n * 4) }).collect()
}

/// A float TIFF (sample format 3, 16 or 32 bits, 3 or 4 samples a pixel,
/// uncompressed, interleaved) as an RGBA float picture; `None` for any other.
pub fn read(bytes: &[u8]) -> Option<DynamicImage> {
    let little = match bytes.get(..4)? {
        [b'I', b'I', 42, 0] => true,
        [b'M', b'M', 0, 42] => false,
        _ => return None,
    };
    let words = Words { bytes, little };
    let ifd = words.u32(4)? as usize;
    let entries = usize::from(words.u16(ifd)?);
    let tag = |wanted: u16| -> Option<Vec<u32>> {
        (0..entries).map(|n| ifd + 2 + n * 12).find(|entry| words.u16(*entry) == Some(wanted)).and_then(|entry| values(&words, entry))
    };
    let first = |found: Option<Vec<u32>>| found.and_then(|values| values.first().copied());
    let (width, height) = (first(tag(256))?, first(tag(257))?);
    let samples = first(tag(277)).unwrap_or(1) as usize;
    let bits = first(tag(258))?;
    let format = first(tag(339)).unwrap_or(1);
    let compression = first(tag(259)).unwrap_or(1);
    let planar = first(tag(284)).unwrap_or(1);
    if format != 3 || !(bits == 16 || bits == 32) || !(samples == 3 || samples == 4) || compression != 1 || planar != 1 {
        return None;
    }
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return None;
    }
    let (offsets, counts) = (tag(273)?, tag(279)?);
    if offsets.len() != counts.len() {
        return None;
    }
    let mut pixels = Vec::new();
    for (offset, count) in offsets.iter().zip(&counts) {
        pixels.extend_from_slice(bytes.get(*offset as usize..*offset as usize + *count as usize)?);
    }
    let step = bits as usize / 8;
    let needed = width as usize * height as usize * samples * step;
    if pixels.len() < needed {
        return None;
    }
    let sample = |at: usize| -> f32 {
        let b = &pixels[at..at + step];
        if step == 2 {
            super::linear_light::half(if little { u16::from_le_bytes([b[0], b[1]]) } else { u16::from_be_bytes([b[0], b[1]]) })
        } else if little {
            f32::from_le_bytes([b[0], b[1], b[2], b[3]])
        } else {
            f32::from_be_bytes([b[0], b[1], b[2], b[3]])
        }
    };
    let picture = Rgba32FImage::from_fn(width, height, |x, y| {
        let at = (y as usize * width as usize + x as usize) * samples * step;
        let alpha = if samples == 4 { sample(at + 3 * step) } else { 1.0 };
        Rgba([sample(at), sample(at + step), sample(at + 2 * step), alpha])
    });
    Some(DynamicImage::ImageRgba32F(picture))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A little-endian TIFF of `width` x 1 with these entries and `pixels` after them.
    fn tiff(width: u32, bits: u16, samples: u16, format: u16, pixels: &[u8]) -> Vec<u8> {
        let entries: [(u16, u16, u32); 9] = [(256, 4, width), (257, 4, 1), (258, 3, u32::from(bits)), (259, 3, 1), (273, 4, 0), (277, 3, u32::from(samples)), (279, 4, pixels.len() as u32), (284, 3, 1), (339, 3, u32::from(format))];
        let ifd_len = 2 + entries.len() * 12 + 4;
        let data_at = (8 + ifd_len) as u32;
        let mut out = b"II*\0".to_vec();
        out.extend(8u32.to_le_bytes());
        out.extend((entries.len() as u16).to_le_bytes());
        for (tag, kind, value) in entries {
            out.extend(tag.to_le_bytes());
            out.extend(kind.to_le_bytes());
            out.extend(1u32.to_le_bytes());
            let value = if tag == 273 { data_at } else { value };
            if kind == 3 {
                out.extend((value as u16).to_le_bytes());
                out.extend([0, 0]);
            } else {
                out.extend(value.to_le_bytes());
            }
        }
        out.extend(0u32.to_le_bytes());
        out.extend_from_slice(pixels);
        out
    }

    #[test]
    fn a_half_float_rgba_tiff_is_read() {
        let pixels: Vec<u8> = [0x3c00u16, 0x3800, 0x0000, 0x3c00, 0x4000, 0x3400, 0x3c00, 0x3c00].iter().flat_map(|v| v.to_le_bytes()).collect();
        let picture = read(&tiff(2, 16, 4, 3, &pixels)).unwrap().to_rgba32f();
        assert_eq!(picture.get_pixel(0, 0).0, [1.0, 0.5, 0.0, 1.0]);
        assert_eq!(picture.get_pixel(1, 0).0, [2.0, 0.25, 1.0, 1.0]);
    }

    #[test]
    fn a_float_rgb_tiff_is_read_and_others_are_left() {
        let pixels: Vec<u8> = [0.5f32, 1.0, 0.0].iter().flat_map(|v| v.to_le_bytes()).collect();
        assert_eq!(read(&tiff(1, 32, 3, 3, &pixels)).unwrap().to_rgba32f().get_pixel(0, 0).0, [0.5, 1.0, 0.0, 1.0]);
        assert!(read(&tiff(1, 16, 4, 1, &[0; 8])).is_none(), "integers: the image crate's");
        assert!(read(&tiff(4, 16, 4, 3, &[0; 8])).is_none(), "cut short");
        assert!(read(b"not a tiff").is_none());
    }
}
