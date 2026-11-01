//! The header of a PCM WAV: what the router's reply is checked to be before it
//! is given to the user, and how long it is (for the logs). A long text is read
//! in pieces and joined by AI-Router (file-jobs-on-ai-router-2026-11-01.md).

#[derive(Debug, Clone, PartialEq, Eq)]
struct Format {
    /// The `fmt ` chunk's first 16 bytes: the tag, channels, rate, bytes per
    /// second, block size and bits.
    bytes: [u8; 16],
}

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

/// Seconds of sound in a PCM WAV, for the logs.
pub fn seconds(wav: &[u8]) -> Option<f64> {
    let (format, samples) = parse(wav).ok()?;
    let per_second = f64::from(format.rate()) * f64::from(format.channels()) * f64::from(format.bits().div_ceil(8));
    (per_second > 0.0).then(|| samples.len() as f64 / per_second)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::ai_service_client::mock::wav_bytes;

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

    #[test]
    fn a_data_chunk_that_claims_more_than_there_is_gives_what_is_there() {
        let mut wav = wav_bytes(10);
        wav.truncate(44 + 7);
        let (_, samples) = parse(&wav).unwrap();
        assert_eq!(samples.len(), 6, "whole frames only");
    }
}
