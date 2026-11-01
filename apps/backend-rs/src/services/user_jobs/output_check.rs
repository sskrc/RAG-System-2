//! What a generator's output is looked at for once it is fetched
//! (chat-features-2026-10-22.md N, R; docs/ai-service-protocols.md "形の確かめ").
//!
//! The fetch has checked the first bytes and the size. The engine is still a
//! machine on the network, so a picture is made again by ImageMagick (the
//! converter user, the media gate), no larger than the row allows, and only
//! that new PNG is kept; music is read to its end by ffmpeg and measured by
//! ffprobe. Either is checked before it goes into anyone's folder.

use super::router_job::OutputCheck;
use crate::common::arbiter::media::MediaJobClass;
use std::path::Path;
use std::time::Duration;

/// How long ImageMagick may take to make one picture again.
const REBUILD_LIMIT: Duration = Duration::from_secs(120);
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
            tokio::task::spawn_blocking(move || rebuild_picture(&path, max_side))
                .await
                .map_err(|error| format!("the picture's check failed: {error}"))?
        }
        OutputCheck::Sound { max_seconds } => look_at_sound(path, max_seconds).await,
    }
}

/// The width and height a PNG says in its header, read from the first 24
/// bytes and nothing else of it (nothing is decoded in this process).
fn png_dimensions(path: &Path) -> Result<(u32, u32), String> {
    use std::io::Read;
    let mut head = [0u8; 24];
    std::fs::File::open(path)
        .and_then(|mut file| file.read_exact(&mut head))
        .map_err(|error| format!("failed to read the picture's header: {error}"))?;
    if head[..8] != *b"\x89PNG\r\n\x1a\n" || head[12..16] != *b"IHDR" {
        return Err("the engine's picture is not a PNG".to_string());
    }
    let word = |at: usize| u32::from_be_bytes([head[at], head[at + 1], head[at + 2], head[at + 3]]);
    Ok((word(16), word(20)))
}

/// A PNG made again by ImageMagick, as the converter user: the picture the
/// engine sent is never decoded by this process, which handles every user's
/// files, and only what the converter wrote goes on
/// (open-research-priority-fixes-2026-10-26.md). The header's size is held to
/// `max_side` first, so a picture that claims
/// too much is refused before ImageMagick reads it; the new file's header is
/// looked at again, and `-strip` leaves no metadata or odd chunk of the
/// engine's. The new file takes the old one's place.
fn rebuild_picture(path: &Path, max_side: u32) -> Result<(), String> {
    let within = |(width, height): (u32, u32)| width > 0 && height > 0 && width <= max_side && height <= max_side;
    let claimed = png_dimensions(path)?;
    if !within(claimed) {
        return Err(format!("the engine's picture is {}x{}, outside the {max_side} px limit the row allows", claimed.0, claimed.1));
    }
    let name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let rebuilt = path.with_file_name(format!("{name}.rebuilt"));
    let result = (|| {
        let output = crate::common::converter::create_output(&rebuilt).map_err(|error| format!("the picture could not be made again: {error}"))?;
        crate::common::imagemagick::run(
            &crate::common::imagemagick::Source::File { path, extension: "png", first_frame: true },
            &["-strip".to_string()],
            &crate::common::imagemagick::Sink::File(&output, "png"),
            REBUILD_LIMIT,
            Some(MediaJobClass::ConvertImage),
        )
        .map_err(|error| format!("the engine's picture does not decode: {error}"))?;
        let made = png_dimensions(&rebuilt)?;
        if !within(made) {
            return Err(format!("the engine's picture came out {}x{}, outside the {max_side} px limit the row allows", made.0, made.1));
        }
        std::fs::rename(&rebuilt, path).map_err(|error| format!("the new picture could not take the old one's place: {error}"))
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&rebuilt);
    }
    result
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

    /// `png` with a `tEXt` chunk of `text` before its data (a chunk's CRC is
    /// over its type and data).
    fn with_text_chunk(png: &[u8], text: &[u8]) -> Vec<u8> {
        fn crc32(bytes: &[u8]) -> u32 {
            let mut crc = 0xFFFF_FFFFu32;
            for byte in bytes {
                crc ^= u32::from(*byte);
                for _ in 0..8 {
                    crc = if crc & 1 == 1 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
                }
            }
            !crc
        }
        let mut chunk = Vec::new();
        chunk.extend_from_slice(&(text.len() as u32).to_be_bytes());
        let mut body = b"tEXt".to_vec();
        body.extend_from_slice(text);
        chunk.extend_from_slice(&body);
        chunk.extend_from_slice(&crc32(&body).to_be_bytes());
        // After the signature (8) and the IHDR chunk (4 + 4 + 13 + 4).
        let mut out = png[..33].to_vec();
        out.extend_from_slice(&chunk);
        out.extend_from_slice(&png[33..]);
        out
    }

    fn imagemagick_installed() -> bool {
        crate::common::converter::installed("magick") || crate::common::converter::installed("convert")
    }

    /// A picture is made again when it is a PNG within the row's side, and
    /// what is kept is the converter's new file, without the engine's
    /// metadata; one too large, cut short or not a PNG is refused, and what
    /// the engine sent is not left in its place half done.
    #[tokio::test]
    async fn a_picture_is_made_again_within_the_limit() {
        let dir = scratch();
        let check = OutputCheck::Picture { max_side: 64 };
        let file = |name: &str, bytes: &[u8]| {
            let path = dir.path().join(name);
            std::fs::write(&path, bytes).unwrap();
            path
        };
        // Refused from the header alone, with no converter.
        let too_big = look(check, &file("big.png", &png(80, 16))).await.unwrap_err();
        assert!(too_big.contains("outside") && too_big.contains("limit"), "{too_big}");
        assert!(look(check, &file("text.png", b"\x89PNG\r\n\x1a\nnot really")).await.is_err());
        assert!(look(check, &file("jpeg.png", b"\xff\xd8\xff\xe0 not a png at all, but longer than a header is")).await.is_err());
        assert!(look(check, &dir.path().join("missing.png")).await.is_err());
        if !imagemagick_installed() || !crate::common::converter::can_start() {
            crate::common::converter::skipped("ImageMagick or the converter user is not there");
            return;
        }
        let secret = b"Comment\0an engine's metadata";
        let sent = with_text_chunk(&png(64, 32), secret);
        assert!(sent.windows(secret.len()).any(|window| window == secret));
        let path = file("fine.png", &sent);
        look(check, &path).await.unwrap();
        let kept = std::fs::read(&path).unwrap();
        assert_eq!(png_dimensions(&path).unwrap(), (64, 32));
        assert!(!kept.windows(secret.len()).any(|window| window == secret), "the engine's chunk is not kept");
        assert!(!dir.path().join("fine.png.rebuilt").exists());
        // A header that is right over data that is not: the converter refuses it.
        let whole = png(64, 64);
        let cut = file("cut.png", &whole[..whole.len() / 2]);
        let cut_error = look(check, &cut).await;
        assert!(cut_error.is_err(), "a PNG cut short does not come out as a picture");
        assert!(!dir.path().join("cut.png.rebuilt").exists());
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
