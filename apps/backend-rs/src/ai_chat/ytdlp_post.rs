//! What is done to what yt-dlp downloaded: merging a video and its sound,
//! and taking the sound out (security-review-fixes-2026-10-10.md SD-20).
//!
//! yt-dlp is the one converter that keeps the network (it fetches, through
//! the egress proxy, SC-13). It also ran ffmpeg and ffprobe itself on what it
//! had fetched, to merge streams, extract audio and fix up containers: in the
//! same process tree, as the same uid, with the same network, on a file
//! that anyone on the web could have made. A crafted media file that took
//! ffmpeg over then reached the loopback and the LAN directly, past the proxy
//! that only a cooperative yt-dlp goes through.
//!
//! So yt-dlp is told to do none of it (`--ffmpeg-location` at a path with
//! nothing, `--fixup never`, no `--extract-audio`, no `--merge-output-format`):
//! it downloads, and where it would have merged, it leaves the streams as
//! files of their own. This does the rest, after yt-dlp has ended, with
//! converters of the workspace that have no network at all: ffprobe says what
//! each file holds, ffmpeg merges or extracts, each file handed over as a
//! descriptor opened without following links, written through a descriptor
//! made here.

use crate::common::converter::{Converter, Workspace};
use crate::common::arbiter::media::MediaJobClass;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

/// A path with nothing at it: yt-dlp finds no ffmpeg there, and does not look
/// on `PATH`, so it can start none.
pub(super) const NO_FFMPEG_FOR_YTDLP: &str = "/nonexistent/ffmpeg-is-not-for-yt-dlp";

/// How long a probe, a merge or an audio extraction may take.
const PROBE_LIMIT: Duration = Duration::from_secs(60);
const POST_LIMIT: Duration = Duration::from_secs(3600);

/// The most files one download may leave, of which each is probed.
const MAX_FILES: usize = 64;

/// What the caller wants of the download.
pub(super) enum Want<'a> {
    /// The picture and its sound together: in `container` when one was
    /// asked for (mp4, webm, mkv), else mkv, which holds any codec.
    Video { container: Option<&'a str> },
    /// The sound only, as this format (`mp3`, `m4a`, `wav`, `flac`, `opus`,
    /// or `best` for what was downloaded, unconverted).
    Audio(&'a str),
}

/// A downloaded file and what ffprobe found in it.
struct Found {
    name: String,
    has_video: bool,
    audio_codec: Option<String>,
}

impl Found {
    fn has_audio(&self) -> bool {
        self.audio_codec.is_some()
    }
}

/// Whether `name` is something yt-dlp downloaded for the caller (not a
/// partial file, a fragment list or a hidden file).
pub(super) fn is_download(name: &str) -> bool {
    !(name.starts_with('.')
        || name.ends_with(".part")
        || name.ends_with(".ytdl")
        || name.ends_with(".temp")
        || name.ends_with(".info.json"))
}

/// The name a download is under, without the `.f<format id>` that yt-dlp puts
/// before the extension of a stream it does not merge, and without the
/// extension: `Title.f137.mp4` and `Title.f140.m4a` are `Title`.
fn base_of(name: &str) -> String {
    let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
    match stem.rsplit_once(".f") {
        Some((base, id))
            if !base.is_empty()
                && !id.is_empty()
                && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '=')) =>
        {
            base.to_string()
        }
        _ => stem.to_string(),
    }
}

/// The streams of `name` in the workspace, from ffprobe (no network, the file
/// opened here without following links and handed over). `None` when ffprobe
/// cannot read it as media.
async fn probe(download: &Arc<Workspace>, name: &str) -> Option<Found> {
    let file = download.open(name).ok()?;
    let mut ffprobe = crate::common::ffmpeg::ffprobe_in(download);
    ffprobe
        .args(["-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "json"])
        .ffmpeg_input_file(file)
        .limit_stdout(1 << 20);
    let output = ffprobe.run(PROBE_LIMIT).await.ok()?;
    if !output.status.success() {
        return None;
    }
    let json: Value = serde_json::from_slice(&output.stdout).ok()?;
    let streams = json.get("streams")?.as_array()?;
    let mut found = Found { name: name.to_string(), has_video: false, audio_codec: None };
    for stream in streams {
        let codec = stream.get("codec_name").and_then(Value::as_str).unwrap_or_default().to_string();
        match stream.get("codec_type").and_then(Value::as_str) {
            Some("video") => found.has_video = true,
            Some("audio") if found.audio_codec.is_none() => found.audio_codec = Some(codec),
            _ => {}
        }
    }
    Some(found)
}

/// The ffmpeg arguments that write the sound as `format`, and whether the
/// stream is copied (it is already that codec).
fn audio_arguments(format: &str, source_codec: &str) -> Option<(Vec<&'static str>, bool)> {
    let (codec, encode): (&str, &[&str]) = match format {
        "mp3" => ("mp3", &["-c:a", "libmp3lame", "-q:a", "2"]),
        "m4a" => ("aac", &["-c:a", "aac", "-b:a", "192k"]),
        "wav" => ("pcm_s16le", &["-c:a", "pcm_s16le"]),
        "flac" => ("flac", &["-c:a", "flac"]),
        "opus" => ("opus", &["-c:a", "libopus", "-b:a", "128k"]),
        _ => return None,
    };
    if codec == source_codec {
        return Some((vec!["-vn", "-c:a", "copy"], true));
    }
    let mut args = vec!["-vn"];
    args.extend(encode);
    Some((args, false))
}

/// A name for a result in the workspace, not one it already has.
fn free_name(taken: &[String], base: &str, extension: &str) -> String {
    let mut name = format!("{base}.{extension}");
    let mut tried = 1;
    while taken.contains(&name) {
        tried += 1;
        name = format!("{base} ({tried}).{extension}");
    }
    name
}

/// Run ffmpeg (no network, the workspace's uid) with what `arrange` adds to
/// its command, writing `output_name` through a descriptor made here. The
/// output is removed when ffmpeg fails.
async fn run_ffmpeg(
    download: &Arc<Workspace>,
    output_name: &str,
    format: &str,
    arrange: impl FnOnce(&mut Converter) -> Result<(), String>,
) -> Result<(), String> {
    let format_args = crate::common::ffmpeg::output_format_args(format).ok_or_else(|| format!("no output format for .{format}"))?;
    let output = download.create_file(output_name).map_err(|error| format!("{output_name}: {error}"))?;
    let mut ffmpeg = crate::common::ffmpeg::ffmpeg_in(download);
    ffmpeg.args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
    arrange(&mut ffmpeg)?;
    ffmpeg.ffmpeg_output(&output, format_args);
    let result = ffmpeg.run_media(POST_LIMIT, MediaJobClass::ConvertMedia).await;
    drop(output);
    match result {
        Ok(done) if done.status.success() => Ok(()),
        Ok(done) => {
            let _ = download.remove_file(output_name);
            let detail = String::from_utf8_lossy(&done.stderr);
            Err(format!("ffmpeg: {}", detail.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("failed").trim()))
        }
        Err(error) => {
            let _ = download.remove_file(output_name);
            Err(format!("ffmpeg {error}"))
        }
    }
}

/// Merge or extract, as `want` says, over what yt-dlp left in `download`: the
/// streams of one download, which share a name before the `.f<id>`, go into
/// one file (or the sound comes out of it); the files used go.
pub(super) async fn finish_download(download: &Arc<Workspace>, want: Want<'_>) -> Result<(), String> {
    let mut names: Vec<String> = download.names().map_err(|error| error.to_string())?.into_iter().filter(|name| is_download(name)).collect();
    if names.len() > MAX_FILES {
        return Err(format!("yt-dlp left {} files; at most {MAX_FILES} are taken", names.len()));
    }
    let mut groups: BTreeMap<String, Vec<Found>> = BTreeMap::new();
    for name in &names {
        if let Some(found) = probe(download, name).await {
            groups.entry(base_of(name)).or_default().push(found);
        }
    }
    for (base, files) in groups {
        match &want {
            Want::Audio(format) => {
                let Some(source) = files.iter().find(|file| file.has_audio() && !file.has_video).or_else(|| files.iter().find(|file| file.has_audio())) else {
                    continue;
                };
                let codec = source.audio_codec.clone().unwrap_or_default();
                if *format != "best" {
                    let (arguments, _copy) = audio_arguments(format, &codec).ok_or_else(|| format!("unsupported audio format: {format}"))?;
                    let already = source.name.rsplit_once('.').is_some_and(|(_, ext)| ext.eq_ignore_ascii_case(format)) && arguments.contains(&"copy");
                    if !already {
                        let output_name = free_name(&names, &base, format);
                        let input = download.open(&source.name).map_err(|error| format!("{}: {error}", source.name))?;
                        run_ffmpeg(download, &output_name, format, |ffmpeg| {
                            ffmpeg.ffmpeg_input_file(input).args(&arguments);
                            Ok(())
                        })
                        .await?;
                        names.push(output_name);
                        // The source and the rest go: what stays is the result.
                        for file in &files {
                            let _ = download.remove_file(&file.name);
                        }
                        continue;
                    }
                }
                // As downloaded: only the sound stays.
                for file in files.iter().filter(|file| file.name != source.name) {
                    let _ = download.remove_file(&file.name);
                }
            }
            Want::Video { container } => {
                let video = files.iter().find(|file| file.has_video && !file.has_audio());
                let sound = files.iter().find(|file| file.has_audio() && !file.has_video);
                let (Some(video), Some(sound)) = (video, sound) else { continue };
                let container = container.unwrap_or("mkv");
                let output_name = free_name(&names, &base, container);
                let (video_file, sound_file) = (
                    download.open(&video.name).map_err(|error| format!("{}: {error}", video.name))?,
                    download.open(&sound.name).map_err(|error| format!("{}: {error}", sound.name))?,
                );
                run_ffmpeg(download, &output_name, container, |ffmpeg| {
                    ffmpeg
                        .ffmpeg_input_file(video_file)
                        .ffmpeg_input_file(sound_file)
                        .args(["-map", "0:v:0", "-map", "1:a:0", "-c", "copy"]);
                    Ok(())
                })
                .await?;
                names.push(output_name);
                let _ = download.remove_file(&video.name);
                let _ = download.remove_file(&sound.name);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};

    fn made(dir: &Path, name: &str, args: &[&str]) -> PathBuf {
        let path = dir.join(name);
        let status = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y"])
            .args(args)
            .arg(&path)
            .status()
            .unwrap();
        assert!(status.success(), "{name}");
        path
    }

    /// `path` copied into the workspace as `name`, the converter's own.
    fn put(download: &Arc<Workspace>, name: &str, path: &Path) {
        use std::io::Write;
        let mut file = download.create_file(name).unwrap();
        file.write_all(&std::fs::read(path).unwrap()).unwrap();
    }

    async fn streams(download: &Arc<Workspace>, name: &str) -> (bool, Option<String>) {
        let found = probe(download, name).await.expect("a media file");
        (found.has_video, found.audio_codec)
    }

    /// yt-dlp's own names for streams it does not merge.
    #[test]
    fn the_streams_of_one_download_share_a_base() {
        assert_eq!(base_of("Title.f137.mp4"), "Title");
        assert_eq!(base_of("Title.f140.m4a"), "Title");
        assert_eq!(base_of("Title.fdash-video=1000.webm"), "Title");
        assert_eq!(base_of("Title.mp4"), "Title");
        assert_eq!(base_of("Title v1.5.mp4"), "Title v1.5");
        assert_eq!(base_of("a.b.fc d.mp4"), "a.b.fc d", "a space is not a format id");
        assert_eq!(base_of("noext"), "noext");
        assert!(is_download("Title.mp4") && !is_download("Title.mp4.part") && !is_download(".hidden") && !is_download("x.info.json"));
    }

    #[test]
    fn the_audio_formats_copy_what_is_already_theirs() {
        assert_eq!(audio_arguments("mp3", "mp3").unwrap(), (vec!["-vn", "-c:a", "copy"], true));
        let (arguments, copy) = audio_arguments("mp3", "aac").unwrap();
        assert!(!copy && arguments.contains(&"libmp3lame"), "{arguments:?}");
        assert!(audio_arguments("m4a", "aac").unwrap().1);
        assert!(audio_arguments("opus", "opus").unwrap().1);
        assert!(audio_arguments("ogg", "vorbis").is_none());
    }

    /// The merge and the extraction yt-dlp no longer does: a video-only
    /// stream and a sound-only stream become one file with both; a sound
    /// becomes the format asked; the files used go, and a download that
    /// needs neither is not touched.
    #[tokio::test]
    async fn the_streams_are_merged_and_the_sound_is_taken_out_without_yt_dlp() {
        use crate::common::converter::installed;
        if !installed("ffmpeg") || !installed("ffprobe") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-sd20").unwrap();
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        let video = made(dir.path(), "v.mp4", &["-f", "lavfi", "-i", "testsrc=size=64x48:rate=5:duration=2", "-an", "-c:v", "mpeg4", "-f", "mp4"]);
        let sound = made(dir.path(), "a.m4a", &["-f", "lavfi", "-i", "sine=duration=2", "-vn", "-c:a", "aac", "-f", "ipod"]);
        let both = made(dir.path(), "b.mp4", &["-f", "lavfi", "-i", "testsrc=size=64x48:rate=5:duration=1", "-f", "lavfi", "-i", "sine=duration=1", "-c:v", "mpeg4", "-c:a", "aac", "-f", "mp4"]);

        // A video with its sound as two files: one comes out.
        let download = Workspace::new().unwrap();
        put(&download, "Clip.f137.mp4", &video);
        put(&download, "Clip.f140.m4a", &sound);
        put(&download, "Whole.mp4", &both);
        finish_download(&download, Want::Video { container: Some("mp4") }).await.unwrap();
        let mut left = download.names().unwrap();
        left.sort();
        assert_eq!(left, vec!["Clip.mp4".to_string(), "Whole.mp4".to_string()], "the two streams are one file; the other is as it was");
        let (has_video, audio) = streams(&download, "Clip.mp4").await;
        assert!(has_video && audio.as_deref() == Some("aac"), "{has_video} {audio:?}");

        // No container asked for: mkv, which holds any codec.
        let download = Workspace::new().unwrap();
        put(&download, "Clip.f1.mp4", &video);
        put(&download, "Clip.f2.m4a", &sound);
        finish_download(&download, Want::Video { container: None }).await.unwrap();
        assert_eq!(download.names().unwrap(), vec!["Clip.mkv".to_string()]);

        // The sound of a download, as mp3; a stream with no sound is left to go.
        let download = Workspace::new().unwrap();
        put(&download, "Song.m4a", &sound);
        finish_download(&download, Want::Audio("mp3")).await.unwrap();
        assert_eq!(download.names().unwrap(), vec!["Song.mp3".to_string()]);
        let (has_video, audio) = streams(&download, "Song.mp3").await;
        assert!(!has_video && audio.as_deref() == Some("mp3"));

        // The sound out of a video with its own sound; already the format: kept; "best": kept as it is.
        let download = Workspace::new().unwrap();
        put(&download, "Talk.mp4", &both);
        finish_download(&download, Want::Audio("m4a")).await.unwrap();
        assert_eq!(download.names().unwrap(), vec!["Talk.m4a".to_string()], "the sound is the result, the video goes");
        let download = Workspace::new().unwrap();
        put(&download, "Song.m4a", &sound);
        finish_download(&download, Want::Audio("m4a")).await.unwrap();
        assert_eq!(download.names().unwrap(), vec!["Song.m4a".to_string()], "already aac in m4a");
        let download = Workspace::new().unwrap();
        put(&download, "Song.m4a", &sound);
        finish_download(&download, Want::Audio("best")).await.unwrap();
        assert_eq!(download.names().unwrap(), vec!["Song.m4a".to_string()]);

        // A file that is not media is left alone, and no ffmpeg runs on it.
        let download = Workspace::new().unwrap();
        put(&download, "Page.f1.mp4", &dir.path().join("a.m4a"));
        let mut notes = download.create_file("notes.txt").unwrap();
        std::io::Write::write_all(&mut notes, b"not media").unwrap();
        finish_download(&download, Want::Video { container: None }).await.unwrap();
        let mut left = download.names().unwrap();
        left.sort();
        assert_eq!(left, vec!["Page.f1.mp4".to_string(), "notes.txt".to_string()]);
    }

    /// The post-processing runs with no network at all, as the workspace's
    /// other converters do.
    #[tokio::test]
    async fn the_postprocessing_has_no_network() {
        if unsafe { libc::geteuid() } != 0 {
            return;
        }
        let download = Workspace::new().unwrap();
        let mut command = Converter::in_workspace("sh", &download);
        command.args(["-c", "cat /proc/net/dev | tail -n +3 | cut -d: -f1 | tr -d ' '"]);
        let output = command.run(Duration::from_secs(30)).await.unwrap();
        assert_eq!(String::from_utf8_lossy(&output.stdout), "lo\n");
    }
}
