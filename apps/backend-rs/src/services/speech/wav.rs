//! The header of a PCM WAV: what the router's reply is checked to be before it
//! is given to the user, and how long it is (for the logs). A long text is read
//! in pieces and joined by AI-Router (file-jobs-on-ai-router-2026-11-01.md).

#[cfg(test)]
#[derive(Debug, Clone, PartialEq, Eq)]
struct Format {
    /// The `fmt ` chunk's first 16 bytes: the tag, channels, rate, bytes per
    /// second, block size and bits.
    bytes: [u8; 16],
}

#[cfg(test)]
impl Format {
    fn channels(&self) -> u16 {
        u16::from_le_bytes([self.bytes[2], self.bytes[3]])
    }
    fn rate(&self) -> u32 {
        u32::from_le_bytes([self.bytes[4], self.bytes[5], self.bytes[6], self.bytes[7]])
    }
    fn bits(&self) -> u16 {
        u16::from_le_bytes([self.bytes[14], self.bytes[15]])
    }
    fn is_pcm(&self) -> bool {
        u16::from_le_bytes([self.bytes[0], self.bytes[1]]) == 1
    }
}

/// The format and the sample bytes of a PCM WAV.
#[cfg(test)]
fn parse(wav: &[u8]) -> Result<(Format, &[u8]), String> {
    if wav.len() < 12 || &wav[..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
        return Err("not a WAV".to_string());
    }
    let (mut format, mut at) = (None, 12);
    while at + 8 <= wav.len() {
        let id = &wav[at..at + 4];
        let size = u32::from_le_bytes([wav[at + 4], wav[at + 5], wav[at + 6], wav[at + 7]]) as usize;
        let body = at + 8;
        // A `data` chunk of a stream may claim more than there is: take what is there.
        let end = body.saturating_add(size).min(wav.len());
        match id {
            b"fmt " if end - body >= 16 => {
                let mut bytes = [0u8; 16];
                bytes.copy_from_slice(&wav[body..body + 16]);
                format = Some(Format { bytes });
            }
            b"data" => {
                let format = format.ok_or("the samples come before the format")?;
                if !format.is_pcm() || format.bits() == 0 || format.channels() == 0 {
                    return Err("not PCM".to_string());
                }
                let frame = usize::from(format.channels()) * usize::from(format.bits().div_ceil(8));
                let usable = (end - body) / frame * frame;
                return Ok((format, &wav[body..body + usable]));
            }
            _ => {}
        }
        at = end + (size & 1);
    }
    Err("no samples".to_string())
}

/// What a WAV that arrives as a stream says before its sound begins.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamHead {
    pub rate: u32,
    pub channels: u16,
    /// Where the sound begins in the bytes read so far.
    pub data_at: usize,
}

/// The longest a header is read for: a WAV that does not begin its sound by then is not
/// taken (the chunks before `data` are a few dozen bytes).
pub const HEAD_MAX_BYTES: usize = 64 * 1024;

/// The head of a WAV read so far (a reading arrives in pieces): `Ok(None)` when more bytes
/// are needed to see where the sound begins, `Ok(Some)` once its `data` chunk begins, and
/// `Err` for what is not a 16 bit PCM WAV of one or two channels, the only sound the screen
/// plays as it arrives. Its length fields may say `0xFFFFFFFF` (a reading of several pieces
/// has no length when it begins): the sound is read to the end of the stream.
pub fn head(bytes: &[u8]) -> Result<Option<StreamHead>, &'static str> {
    if bytes.len() >= 12 && (&bytes[..4] != b"RIFF" || &bytes[8..12] != b"WAVE") {
        return Err("not a WAV");
    }
    if bytes.len() < 12 {
        return Ok(None);
    }
    let (mut format, mut at) = (None, 12usize);
    loop {
        if at + 8 > bytes.len() {
            return Ok(None);
        }
        let id = &bytes[at..at + 4];
        let size = u32::from_le_bytes([bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]]) as usize;
        let body = at + 8;
        match id {
            b"data" => {
                let (rate, channels, bits, tag) = format.ok_or("the sound comes before its format")?;
                if tag != 1 || bits != 16 || !(1..=2).contains(&channels) || !(8_000..=96_000).contains(&rate) {
                    return Err("not 16 bit PCM");
                }
                return Ok(Some(StreamHead { rate, channels, data_at: body }));
            }
            b"fmt " => {
                if size < 16 {
                    return Err("short format");
                }
                if body + 16 > bytes.len() {
                    return Ok(None);
                }
                let tag = u16::from_le_bytes([bytes[body], bytes[body + 1]]);
                let channels = u16::from_le_bytes([bytes[body + 2], bytes[body + 3]]);
                let rate = u32::from_le_bytes([bytes[body + 4], bytes[body + 5], bytes[body + 6], bytes[body + 7]]);
                let bits = u16::from_le_bytes([bytes[body + 14], bytes[body + 15]]);
                format = Some((rate, channels, bits, tag));
            }
            _ => {}
        }
        // A chunk is padded to an even size; one that claims to go past the longest head is not one.
        at = body.checked_add(size).and_then(|end| end.checked_add(size & 1)).ok_or("a chunk past the head")?;
        if at > HEAD_MAX_BYTES {
            return Err("no sound in the head");
        }
    }
}

/// Seconds of sound in a PCM WAV: what the tests measure a reply by.
#[cfg(test)]
pub fn seconds(wav: &[u8]) -> Option<f64> {
    let (format, samples) = parse(wav).ok()?;
    let per_second = f64::from(format.rate()) * f64::from(format.channels()) * f64::from(format.bits().div_ceil(8));
    (per_second > 0.0).then_some(samples.len() as f64 / per_second)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ai_contract::testing::wav_bytes;

    #[test]
    fn the_length_of_a_pcm_wav_is_read_and_what_is_not_one_is_refused() {
        let wav = wav_bytes(2400);
        assert!((seconds(&wav).unwrap() - 0.1).abs() < 1e-9);
        assert!(seconds(b"ID3 not a wav at all").is_none());
        let mut float = wav_bytes(100);
        float[20] = 3;
        assert!(seconds(&float).is_none());
        assert!(seconds(&wav[..30]).is_none(), "cut inside the header");
    }

    /// The head of a streamed WAV is read as it arrives, however it is cut, and its length
    /// fields may be `0xFFFFFFFF`.
    #[test]
    fn the_head_of_a_streamed_wav_is_found_however_it_is_cut() {
        let mut wav = wav_bytes(100);
        wav[4..8].copy_from_slice(&u32::MAX.to_le_bytes());
        let data = wav.windows(4).position(|window| window == b"data").unwrap();
        wav[data + 4..data + 8].copy_from_slice(&u32::MAX.to_le_bytes());
        for cut in 0..data + 8 {
            assert_eq!(head(&wav[..cut]), Ok(None), "cut at {cut}");
        }
        let found = head(&wav[..data + 8]).unwrap().unwrap();
        assert_eq!((found.rate, found.channels, found.data_at), (24_000, 1, data + 8));
        assert_eq!(head(&wav).unwrap(), Some(found), "more bytes change nothing");
        assert_eq!(head(b"ID3 not a wav at all"), Err("not a WAV"));
        let mut float = wav_bytes(100);
        float[20] = 3;
        assert_eq!(head(&float), Err("not 16 bit PCM"));
        let mut deep = wav_bytes(100);
        deep[34] = 24;
        assert_eq!(head(&deep), Err("not 16 bit PCM"));
    }

    #[test]
    fn a_data_chunk_that_claims_more_than_there_is_gives_what_is_there() {
        let mut wav = wav_bytes(10);
        wav.truncate(44 + 7);
        let (_, samples) = parse(&wav).unwrap();
        assert_eq!(samples.len(), 6, "whole frames only");
    }
}
