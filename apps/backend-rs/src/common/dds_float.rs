//! The DDS pictures neither the image crate nor ImageMagick (nor ffmpeg)
//! reads: the uncompressed float and 16-bit formats an engine writes its HDR
//! and data textures in (`D3DFMT_A16B16G16R16F` and its kin, and their DXGI
//! names under a `DX10` header). The first surface's top mip is read, a float
//! one as linear light made a picture a screen shows (`linear_light`), a
//! 16-bit one as it is (browser-unreadable-images-hdr-2026-12-01.md).
//!
//! It is called by `thumbnail::decode_image`, which the parser helper runs
//! on a stranger's bytes (`rag_parse`, a uid of its own): what is read is
//! bounded by the header's size and by the bytes there are.

use image::{DynamicImage, Rgba, Rgba32FImage};

/// The largest side and number of pixels read.
const MAX_SIDE: u32 = 32_768;
const MAX_PIXELS: u64 = 128 * 1024 * 1024;

/// How the samples of a pixel are laid out.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Sample {
    Half,
    Float,
    Unorm16,
}

/// A format: its samples and how many a pixel has (1 = grey, 2 = red and green, 3, 4).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Layout {
    sample: Sample,
    channels: usize,
}

impl Layout {
    fn bytes_per_pixel(self) -> usize {
        self.channels * if self.sample == Sample::Float { 4 } else { 2 }
    }
}

/// The layout of a legacy header's FourCC (a `D3DFORMAT` number).
fn legacy(fourcc: u32) -> Option<Layout> {
    let (sample, channels) = match fourcc {
        36 => (Sample::Unorm16, 4),  // D3DFMT_A16B16G16R16
        111 => (Sample::Half, 1),    // D3DFMT_R16F
        112 => (Sample::Half, 2),    // D3DFMT_G16R16F
        113 => (Sample::Half, 4),    // D3DFMT_A16B16G16R16F
        114 => (Sample::Float, 1),   // D3DFMT_R32F
        115 => (Sample::Float, 2),   // D3DFMT_G32R32F
        116 => (Sample::Float, 4),   // D3DFMT_A32B32G32R32F
        _ => return None,
    };
    Some(Layout { sample, channels })
}

/// The layout of a `DX10` header's `DXGI_FORMAT`.
fn dxgi(format: u32) -> Option<Layout> {
    let (sample, channels) = match format {
        2 => (Sample::Float, 4),    // R32G32B32A32_FLOAT
        6 => (Sample::Float, 3),    // R32G32B32_FLOAT
        10 => (Sample::Half, 4),    // R16G16B16A16_FLOAT
        11 => (Sample::Unorm16, 4), // R16G16B16A16_UNORM
        16 => (Sample::Float, 2),   // R32G32_FLOAT
        34 => (Sample::Half, 2),    // R16G16_FLOAT
        41 => (Sample::Float, 1),   // R32_FLOAT
        54 => (Sample::Half, 1),    // R16_FLOAT
        _ => return None,
    };
    Some(Layout { sample, channels })
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    bytes.get(at..at + 4).map(|word| u32::from_le_bytes([word[0], word[1], word[2], word[3]]))
}

/// A half-precision float (IEEE 754 binary16) as an `f32`.
fn half(bits: u16) -> f32 {
    let sign = if bits & 0x8000 != 0 { -1.0 } else { 1.0 };
    let exponent = (bits >> 10) & 0x1f;
    let fraction = f32::from(bits & 0x3ff);
    match exponent {
        0 => sign * fraction * 2f32.powi(-24),
        31 => if fraction == 0.0 { sign * f32::INFINITY } else { f32::NAN },
        _ => sign * (1.0 + fraction / 1024.0) * 2f32.powi(i32::from(exponent) - 15),
    }
}

/// The layout, the width and height and where the pixels start.
fn header(bytes: &[u8]) -> Option<(Layout, u32, u32, usize)> {
    if bytes.get(..4)? != b"DDS " || u32_at(bytes, 4)? != 124 {
        return None;
    }
    let (height, width) = (u32_at(bytes, 12)?, u32_at(bytes, 16)?);
    let fourcc = u32_at(bytes, 84)?;
    let (layout, start) = if fourcc == u32::from_le_bytes(*b"DX10") {
        (dxgi(u32_at(bytes, 128)?)?, 148)
    } else {
        (legacy(fourcc)?, 128)
    };
    Some((layout, width, height, start))
}

/// The DDS `bytes`, when they are of a format this reads: `None` for another
/// (the image crate or ImageMagick reads it), an error for one that is cut short
/// or too large.
pub fn decode(bytes: &[u8]) -> Option<Result<DynamicImage, String>> {
    let (layout, width, height, start) = header(bytes)?;
    Some(decode_surface(bytes, layout, width, height, start))
}

fn decode_surface(bytes: &[u8], layout: Layout, width: u32, height: u32, start: usize) -> Result<DynamicImage, String> {
    if width == 0 || height == 0 || width > MAX_SIDE || height > MAX_SIDE || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(format!("the DDS is {width}x{height}, outside what is read"));
    }
    let length = width as usize * height as usize * layout.bytes_per_pixel();
    let pixels = bytes.get(start..start + length).ok_or("the DDS is cut short")?;
    let sample = |at: usize| -> f32 {
        match layout.sample {
            Sample::Half => half(u16::from_le_bytes([pixels[at], pixels[at + 1]])),
            Sample::Unorm16 => f32::from(u16::from_le_bytes([pixels[at], pixels[at + 1]])) / 65535.0,
            Sample::Float => f32::from_le_bytes([pixels[at], pixels[at + 1], pixels[at + 2], pixels[at + 3]]),
        }
    };
    let step = layout.bytes_per_pixel() / layout.channels;
    let picture = Rgba32FImage::from_fn(width, height, |x, y| {
        let at = (y as usize * width as usize + x as usize) * layout.bytes_per_pixel();
        let channel = |n: usize| sample(at + n * step);
        Rgba(match layout.channels {
            1 => {
                let grey = channel(0);
                [grey, grey, grey, 1.0]
            }
            2 => [channel(0), channel(1), 0.0, 1.0],
            3 => [channel(0), channel(1), channel(2), 1.0],
            _ => [channel(0), channel(1), channel(2), channel(3)],
        })
    });
    if layout.sample == Sample::Unorm16 {
        // Stored values, not light: as they are, in 16 bits.
        return Ok(DynamicImage::ImageRgba16(image::ImageBuffer::from_fn(width, height, |x, y| {
            let [r, g, b, a] = picture.get_pixel(x, y).0;
            let unit = |value: f32| (value.clamp(0.0, 1.0) * 65535.0 + 0.5) as u16;
            Rgba([unit(r), unit(g), unit(b), unit(a)])
        })));
    }
    Ok(super::linear_light::to_display(DynamicImage::ImageRgba32F(picture)))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A DDS of `width` x `height` with a legacy `fourcc` (or, with `dxgi`, a DX10
    /// header naming it) and `pixels` after the header.
    pub(crate) fn dds(width: u32, height: u32, fourcc: u32, dxgi: Option<u32>, pixels: &[u8]) -> Vec<u8> {
        let mut bytes = vec![0u8; 128];
        bytes[..4].copy_from_slice(b"DDS ");
        bytes[4..8].copy_from_slice(&124u32.to_le_bytes());
        bytes[12..16].copy_from_slice(&height.to_le_bytes());
        bytes[16..20].copy_from_slice(&width.to_le_bytes());
        bytes[76..80].copy_from_slice(&32u32.to_le_bytes());
        bytes[80..84].copy_from_slice(&4u32.to_le_bytes());
        match dxgi {
            Some(format) => {
                bytes[84..88].copy_from_slice(b"DX10");
                let mut dx10 = vec![0u8; 20];
                dx10[..4].copy_from_slice(&format.to_le_bytes());
                dx10[4..8].copy_from_slice(&3u32.to_le_bytes());
                dx10[12..16].copy_from_slice(&1u32.to_le_bytes());
                bytes.extend(dx10);
            }
            None => bytes[84..88].copy_from_slice(&fourcc.to_le_bytes()),
        }
        bytes.extend_from_slice(pixels);
        bytes
    }

    fn halves(values: &[f32]) -> Vec<u8> {
        // Exact in binary16: 0, 0.5, 1, 2, 0.25.
        values
            .iter()
            .flat_map(|value| {
                let bits: u16 = [(0.0, 0x0000), (0.25, 0x3400), (0.5, 0x3800), (1.0, 0x3c00), (2.0, 0x4000)]
                    .iter()
                    .find(|(exact, _)| exact == value)
                    .map(|(_, bits)| *bits)
                    .expect("not in the table");
                bits.to_le_bytes()
            })
            .collect()
    }

    #[test]
    fn a_half_float_is_read() {
        assert_eq!(half(0x3c00), 1.0);
        assert_eq!(half(0xc000), -2.0);
        assert_eq!(half(0x3555), 0.333_251_95);
        assert_eq!(half(0x0001), 2f32.powi(-24));
        assert!(half(0x7c00).is_infinite() && half(0x7e00).is_nan());
    }

    /// `D3DFMT_A16B16G16R16F` (113), as the engines write HDR: linear light made sRGB;
    /// the same pixels under a DX10 header (R16G16B16A16_FLOAT) read the same.
    #[test]
    fn a_half_float_dds_is_made_a_picture_a_screen_shows() {
        let pixels = halves(&[1.0, 0.0, 0.0, 1.0, 2.0, 0.5, 0.25, 1.0]);
        for bytes in [dds(2, 1, 113, None, &pixels), dds(2, 1, 0, Some(10), &pixels)] {
            assert!(header(&bytes).is_some());
            let picture = decode(&bytes).unwrap().unwrap().to_rgba8();
            assert_eq!(picture.get_pixel(0, 0).0, [255, 0, 0, 255]);
            let [r, g, b, a] = picture.get_pixel(1, 0).0;
            assert_eq!((r, a), (255, 255), "a highlight past white is white");
            assert!((g as i32 - 188).abs() <= 1 && (b as i32 - 137).abs() <= 1, "{g} {b}: sRGB of 0.5 and 0.25");
        }
    }

    #[test]
    fn a_grey_float_and_a_16_bit_dds_are_read() {
        let grey = dds(1, 1, 114, None, &1.0f32.to_le_bytes());
        assert_eq!(decode(&grey).unwrap().unwrap().to_rgba8().get_pixel(0, 0).0, [255, 255, 255, 255]);
        let unorm: Vec<u8> = [65535u16, 0, 32768, 65535].iter().flat_map(|v| v.to_le_bytes()).collect();
        let picture = decode(&dds(1, 1, 36, None, &unorm)).unwrap().unwrap();
        assert!(matches!(picture, DynamicImage::ImageRgba16(_)), "stored values, not light");
        assert_eq!(picture.to_rgba8().get_pixel(0, 0).0, [255, 0, 128, 255]);
    }

    #[test]
    fn another_dds_is_left_and_a_short_one_is_refused() {
        let dxt1 = dds(4, 4, u32::from_le_bytes(*b"DXT1"), None, &[0; 8]);
        assert!(decode(&dxt1).is_none(), "the image crate reads it");
        assert!(decode(b"not a dds").is_none());
        assert!(decode(&dds(64, 64, 113, None, &[0; 16])).unwrap().is_err(), "cut short");
        assert!(decode(&dds(0, 4, 113, None, &[])).unwrap().is_err());
        assert!(decode(&dds(40_000, 1, 113, None, &[])).unwrap().is_err());
    }
}
