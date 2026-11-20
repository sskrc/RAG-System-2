//! `speak`: words read aloud into a sound file of the conversation's, by AI-Router's
//! `POST /v1/audio/speech` (VOICEVOX and COEIROINK through `tts-wrapper`, or any
//! engine of the `tts` kind; new-backends-2026-11-15.md section 3, C1 and C4).
//!
//! The tool is in the table (`media::table`), offered when AI-Router says a `tts`
//! row of it answers. The sound comes back in the answer (no file of AI-Router's
//! store), so a call asks for nothing to be lent and removed: it is one request.
//!
//! - **What the model asks.** `text` (1 to 1,000 characters: AI-Router takes more
//!   and cuts it at its sentences, but `tts-wrapper`'s own limit is 1,000, and a
//!   longer text is **refused**, not cut: the model calls again with the parts),
//!   `voice` (AI-Router's voice id, passed on as it is, `voicevox.3` included; none:
//!   AI-Router's own choice of voice) and `speed` (0.5 to 2.0, refused outside it).
//!   Which voices there are is AI-Router's (`/v1/engines`, `tts.voices`; hundreds
//!   with VOICEVOX and COEIROINK): this tool does not choose among them or list them.
//! - **What comes back is not trusted.** The bytes are held to AI-Router's limit for a
//!   reply and to the holder's room, and must be a PCM WAV that says what it holds
//!   ([`checked_wav`]), of a length that fits a text of this size; otherwise nothing
//!   is kept.
//! - **What the model is told** is AI-Router's code, in words where the model can act
//!   on it (`unknown_voice`: that voice cannot be used), never AI-Router's message.
//! - The terms of each character's voice (VOICEVOX, COEIROINK) and the credit they ask
//!   for are the caller's to keep (the tool's description says it).

use super::media::{ChatMedia, Failure, Made};
use super::services::RouterFailure;
use crate::ai_chat::turns::files::Kind;
use ai_contract::engine::{SPEECH_MAX_BYTES, SPEECH_TEXT_MAX_CHARS};
use ai_harness::*;
use ai_router_client::services::SpeechRequest;
use serde_json::Value;

/// The range of `speed` (AI-Router's: `invalid_speed` outside it).
pub const SPEED_RANGE: std::ops::RangeInclusive<f64> = 0.5..=2.0;
/// The longest a voice id the model gives may be (AI-Router's are `voicevox.` and ten digits).
const VOICE_MAX_CHARS: usize = 100;
/// The longest a reply may sound: the slowest speed on the longest text is minutes.
pub const SPEECH_MAX_SECONDS: f64 = 15.0 * 60.0;
/// The name of the file made.
const FILE_NAME: &str = "speech.wav";

impl ChatMedia {
    /// The words of `text`, spoken, as a WAV kept as the holder's file.
    pub(super) async fn speak(&self, args: &Value) -> Result<Made, Failure> {
        let text = field_str(args, "text").unwrap_or_default().trim();
        let length = text.chars().count();
        if length == 0 {
            return Err(Failure::retryable("text が要ります"));
        }
        if length > SPEECH_TEXT_MAX_CHARS {
            return Err(Failure::retryable(format!("text は {SPEECH_TEXT_MAX_CHARS} 字までです ({length} 字ありました)。文の切れ目で分けて、何度かに分けて呼んでください")));
        }
        let voice = field_str(args, "voice").map(str::trim).filter(|voice| !voice.is_empty());
        if voice.is_some_and(|voice| voice.chars().count() > VOICE_MAX_CHARS || voice.chars().any(char::is_control)) {
            return Err(Failure::retryable(NO_SUCH_VOICE));
        }
        let speed = match args.get("speed").filter(|speed| !speed.is_null()) {
            None => None,
            Some(speed) => Some(speed.as_f64().filter(|speed| SPEED_RANGE.contains(speed)).ok_or_else(|| Failure::retryable("speed は 0.5 から 2.0 の数です"))?),
        };
        let router = self.router()?;
        let mut request = SpeechRequest::new(text);
        request.voice = voice;
        request.speed = speed.map(|speed| speed as f32);
        let bytes = router.speech(&request).await.map_err(told)?;
        if let Err(reason) = checked_wav(&bytes) {
            tracing::warn!(reason, bytes = bytes.len(), "AI-Router's speech was not a WAV the chat takes");
            return Err(Failure::fatal(RouterFailure { code: "unreadable_answer".to_string(), temporary: false }.told()));
        }
        let scratch = self.scratch()?;
        if bytes.len() as u64 > scratch.cap() {
            return Err(Failure::fatal("作ったファイルが大きすぎます"));
        }
        {
            use tokio::io::AsyncWriteExt;
            let file = ai_chat_base::converter::create_output(scratch.path()).map_err(|_| Failure::fatal("作業の置き場に書けませんでした"))?;
            let mut file = tokio::fs::File::from_std(file);
            file.write_all(&bytes).await.map_err(|_| Failure::fatal("作業の置き場に書けませんでした"))?;
            file.flush().await.map_err(|_| Failure::fatal("作業の置き場に書けませんでした"))?;
        }
        let record = self.keep(scratch, FILE_NAME, "audio/wav", Kind::Audio).await?;
        Ok(Made::of_files(vec![record], &[]))
    }
}

const NO_SUCH_VOICE: &str = "その声は使えません。voice を省略するか、使える声の id (例: voicevox.3) を渡してください";

/// What the model is told of a failure of AI-Router's: in words for the codes it
/// can act on, else the code alone (`RouterFailure::told`).
fn told(failure: RouterFailure) -> Failure {
    match failure.code.as_str() {
        "unknown_voice" => Failure::retryable(NO_SUCH_VOICE),
        "invalid_speed" => Failure::retryable("speed は 0.5 から 2.0 の数です"),
        "input_too_long" => Failure::retryable(format!("text は {SPEECH_TEXT_MAX_CHARS} 字までです")),
        _ => Failure { message: failure.told(), retryable: failure.temporary },
    }
}

/// Whether `bytes` are a PCM WAV (16 bit, one or two channels) that says what it holds:
/// its format, a sound of some length and no more of it than the file has, within the
/// limits of a reply. The length in seconds; or why not.
pub(super) fn checked_wav(bytes: &[u8]) -> Result<f64, &'static str> {
    if bytes.len() as u64 > SPEECH_MAX_BYTES {
        return Err("too large");
    }
    if bytes.len() < 12 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("not a WAV");
    }
    let le16 = |at: usize| u16::from_le_bytes([bytes[at], bytes[at + 1]]);
    let le32 = |at: usize| u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]);
    let mut at = 12usize;
    let mut format: Option<(u32, u32)> = None;
    // A few chunks at most (`fmt `, `data`, and what a writer puts between).
    for _ in 0..16 {
        if at + 8 > bytes.len() {
            return Err("no sound");
        }
        let (id, size) = (&bytes[at..at + 4], le32(at + 4) as usize);
        let body = at + 8;
        match id {
            b"fmt " => {
                if size < 16 || body + 16 > bytes.len() {
                    return Err("short format");
                }
                let (tag, channels, rate, byte_rate, block, bits) = (le16(body), u32::from(le16(body + 2)), le32(body + 4), le32(body + 8), u32::from(le16(body + 12)), le16(body + 14));
                if tag != 1 || bits != 16 || !(1..=2).contains(&channels) || !(8_000..=96_000).contains(&rate) || block != channels * 2 || byte_rate != rate * block {
                    return Err("not 16 bit PCM");
                }
                format = Some((byte_rate, block));
            }
            b"data" => {
                let (byte_rate, block) = format.ok_or("sound before its format")?;
                if size == 0 || size > bytes.len() - body || size % block as usize != 0 {
                    return Err("the sound does not fit the file");
                }
                let seconds = size as f64 / f64::from(byte_rate);
                return if seconds > SPEECH_MAX_SECONDS { Err("too long") } else { Ok(seconds) };
            }
            _ => {}
        }
        // A chunk is padded to an even size.
        at = body.checked_add(size).and_then(|end| end.checked_add(size & 1)).ok_or("a chunk past the file")?;
    }
    Err("no sound")
}
