//! What a generator's output is looked at for once it is fetched
//! (chat-features-2026-10-22.md N, R; docs/ai-service-protocols.md "形の確かめ").
//!
//! The fetch has checked the first bytes and the size. The engine is still a
//! machine on the network, so a picture is decoded here, with its own limits
//! and no larger than the row allows, and music is read to its end by ffmpeg
//! (the converter user, the media gate) and measured by ffprobe, before
//! either goes into anyone's folder.

use super::remote_ai::OutputCheck;
use crate::common::arbiter::media::MediaJobClass;
use std::path::Path;
use std::time::Duration;

/// The most memory decoding one picture may take: a 4096 x 4096 RGBA is
/// 64 MiB, and the decoder may hold a few copies.
const DECODE_MEMORY_MAX: u64 = 512 * 1024 * 1024;
/// How long ffmpeg may take to read a piece of music to its end (decoding
/// runs many times faster than real time).
const SOUND_DECODE_LIMIT: Duration = Duration::from_secs(300);
/// A piece may run this much past what was asked (engines round to frames)
/// before it is taken for one that ignored the request.
const SECONDS_SLACK: f64 = 2.0;

pub(super) async fn look(check: OutputCheck, path: &Path) -> Result<(), String> {
    match check {
        OutputCheck::None => Ok(()),
        OutputCheck::Picture { max_side } => {
            let path = path.to_path_buf();
            tokio::task::spawn_blocking(move || look_at_picture(&path, max_side))
                .await
                .map_err(|error| format!("the picture's check failed: {error}"))?
        }
        OutputCheck::Sound { max_seconds } => look_at_sound(path, max_seconds).await,
    }
}

/// A PNG that decodes, nonempty and within `max_side` each way. The header
/// is read first, so a picture that claims too much is refused before any
/// of it is decoded.
fn look_at_picture(path: &Path, max_side: u32) -> Result<(), String> {
    let open = || -> Result<_, String> {
        let file = std::fs::File::open(path).map_err(|error| format!("failed to read the picture: {error}"))?;
        let mut reader = image::ImageReader::with_format(std::io::BufReader::new(file), image::ImageFormat::Png);
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(max_side);
        limits.max_image_height = Some(max_side);
        limits.max_alloc = Some(DECODE_MEMORY_MAX);
        reader.limits(limits);
        Ok(reader)
    };
    let (width, height) = open()?.into_dimensions().map_err(|error| format!("the engine's picture is not a PNG within the limit: {error}"))?;
    if width == 0 || height == 0 || width > max_side || height > max_side {
        return Err(format!("the engine's picture is {width}x{height}, outside the {max_side} px the row allows"));
    }
    open()?.decode().map_err(|error| format!("the engine's picture does not decode: {error}"))?;
    Ok(())
}

async fn look_at_sound(path: &Path, max_seconds: u32) -> Result<(), String> {
    let probe = crate::common::media_probe::probe_media(path).await.ok_or("ffprobe cannot read the engine's music")?;
    if probe.audio_codec.is_none() || probe.has_video() {
        return Err("the engine's music has no audio stream, or has a picture".to_string());
    }
    let seconds = probe.duration.filter(|seconds| seconds.is_finite() && *seconds > 0.0).ok_or("the engine's music has no length")?;
    if seconds > f64::from(max_seconds) + SECONDS_SLACK {
        return Err(format!("the engine's music is {seconds:.0} s, longer than the {max_seconds} s the row allows"));
    }
    // Read to its end: a header that says more than the file holds is found
    // here, as ffmpeg's error.
    let mut command = crate::common::ffmpeg::ffmpeg();
    command
        .args(["-hide_banner", "-loglevel", "error", "-nostdin"])
        .ffmpeg_input(path)
        .args(["-vn", "-f", "null", "-"]);
    let output = command
        .run_media(SOUND_DECODE_LIMIT, MediaJobClass::ConvertMedia)
        .await
        .map_err(|error| format!("ffmpeg {error}"))?;
    if !output.status.success() || !output.stderr.is_empty() {
        let text = String::from_utf8_lossy(&output.stderr);
        let first = text.lines().find(|line| !line.trim().is_empty()).unwrap_or("it did not finish");
        return Err(format!("ffmpeg cannot read the engine's music to its end: {}", first.chars().take(200).collect::<String>()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch() -> crate::common::scratch::ScratchPath {
        crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-output-check").unwrap()
    }

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(width, height).write_to(&mut bytes, image::ImageFormat::Png).unwrap();
        bytes.into_inner()
    }

    /// A picture is let through when it decodes and is within the row's
    /// side; one too large, cut short or not a PNG is not.
    #[tokio::test]
    async fn a_picture_must_decode_and_be_within_the_limit() {
        let dir = scratch();
        let check = OutputCheck::Picture { max_side: 64 };
        let file = |name: &str, bytes: &[u8]| {
            let path = dir.path().join(name);
            std::fs::write(&path, bytes).unwrap();
            path
        };
        assert!(look(check, &file("fine.png", &png(64, 32))).await.is_ok());
        let too_big = look(check, &file("big.png", &png(80, 16))).await.unwrap_err();
        assert!(too_big.contains("limit") || too_big.contains("outside"), "{too_big}");
        let whole = png(64, 64);
        assert!(look(check, &file("cut.png", &whole[..whole.len() / 2])).await.is_err());
        assert!(look(check, &file("text.png", b"\x89PNG\r\n\x1a\nnot really")).await.is_err());
        assert!(look(check, &dir.path().join("missing.png")).await.is_err());
    }

    fn ffmpeg_makes(dir: &Path, name: &str, args: &[&str]) -> std::path::PathBuf {
        let path = dir.join(name);
        let made = std::process::Command::new("ffmpeg").args(["-hide_banner", "-loglevel", "error", "-y"]).args(args).arg(&path).status();
        assert!(made.is_ok_and(|status| status.success()), "ffmpeg made {name}");
        path
    }

    /// Music is let through when ffmpeg reads it and it is no longer than
    /// the row allows; a file that only starts like a WAV, one with a
    /// picture, and a piece too long are not.
    #[tokio::test]
    async fn music_must_be_read_by_ffmpeg_and_within_the_length() {
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("ffmpeg is not installed");
            return;
        }
        let dir = scratch();
        let tone = ffmpeg_makes(dir.path(), "tone.wav", &["-f", "lavfi", "-i", "sine=duration=5"]);
        assert!(look(OutputCheck::Sound { max_seconds: 5 }, &tone).await.is_ok());
        let long = look(OutputCheck::Sound { max_seconds: 1 }, &tone).await.unwrap_err();
        assert!(long.contains("longer"), "{long}");
        let whole = std::fs::read(&tone).unwrap();
        let cut = dir.path().join("cut.wav");
        // A header that promises more than the file holds.
        std::fs::write(&cut, &whole[..whole.len() / 2]).unwrap();
        assert!(look(OutputCheck::Sound { max_seconds: 5 }, &cut).await.is_err());
        let fake = dir.path().join("fake.wav");
        std::fs::write(&fake, b"RIFF\x24\x00\x00\x00WAVEnothing").unwrap();
        assert!(look(OutputCheck::Sound { max_seconds: 5 }, &fake).await.is_err());
        let clip = ffmpeg_makes(
            dir.path(),
            "clip.mkv",
            &["-f", "lavfi", "-i", "testsrc=size=64x48:rate=5:duration=2", "-f", "lavfi", "-i", "sine=duration=2", "-c:v", "mpeg4"],
        );
        assert!(look(OutputCheck::Sound { max_seconds: 5 }, &clip).await.is_err(), "a picture is not music");
    }
}
