//! The one way stills are taken out of a video
//! (architecture-review-video-frames-2026-10-18.md).
//!
//! The photo index (the face frames, every keyframe for the image vectors),
//! the RAG index (the frames a vision model describes) and the chat (the
//! frame at a moment the model picked) each had their own ffprobe and ffmpeg
//! calls: three ways to read the length, two ways to stay off the end of the
//! file, full-size PNGs in one and scaled JPEGs in another, a finite-length
//! check in one only. A fix to one left the others, and the same video's
//! vectors and captions could come from frames taken differently.
//!
//! Every frame here is a JPEG whose long edge is bounded (never enlarged),
//! taken at the media-job gate under the caller's class, with a time limit
//! and the slot held until ffmpeg is gone (PA-249, PA-254).

use crate::common::arbiter::media::MediaJobClass;
use crate::common::converter::Workspace;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

/// One input-seeked frame: a fraction of a second even for 4K HEVC.
const FRAME_LIMIT: Duration = Duration::from_secs(120);
/// Every keyframe of the video in one pass: 8.6 s for 31 minutes measured.
const KEYFRAME_PASS_LIMIT: Duration = Duration::from_secs(30 * 60);
/// The largest frame read back from the keyframe pass.
const KEYFRAME_MAX_BYTES: u64 = 64 * 1024 * 1024;
/// The most frames one keyframe pass writes: four hours at two a second. A
/// video past it is read by its first four hours; one that is all keyframes
/// and long no longer fills the disk.
const KEYFRAME_PASS_MAX_FRAMES: usize = 4 * 60 * 60 * 2;
/// The most keyframes `keyframes` returns (read into memory, embedded, and
/// stored): a long video keeps an even sample of its frames rather than all
/// 28,800 a four-hour pass can write.
const KEYFRAME_KEPT_MAX: usize = 1200;
/// The fallback of the keyframe pass: at most this many frames, no closer
/// than this. A seek per frame, so this bounds the cost on a long file (60
/// seeks into a 67-minute webm) as much as the moments it finds.
const FALLBACK_FRAMES: usize = 60;
const FALLBACK_MIN_GAP_MS: i64 = 2_000;

/// One still of a video: when, and the JPEG.
#[derive(Debug, Clone, PartialEq)]
pub struct VideoFrame {
    pub frame_ms: i64,
    pub bytes: Vec<u8>,
}

/// The length of the video in seconds, when ffprobe reads a finite,
/// positive one.
pub async fn duration_seconds(path: &Path) -> Option<f64> {
    crate::common::media_probe::probe_media(path)
        .await?
        .duration
        .filter(|duration| duration.is_finite() && *duration > 0.0)
}

/// Where to seek for "the frame at `seconds`". A container's reported end is
/// exclusive, and a seek to it decodes nothing (or, for a variable-frame-rate
/// MOV, lands past the last decodable frame), so the last moment is taken a
/// little before it.
pub fn seek_for(seconds: f64, duration: Option<f64>) -> f64 {
    let seconds = seconds.max(0.0);
    match duration {
        Some(duration) if duration > 0.0 && seconds >= duration => (duration - 0.25).max(0.0),
        _ => seconds,
    }
}

/// The ffmpeg `scale` filter that bounds the long edge to `max_edge` without
/// ever enlarging, keeping the aspect ratio (and even dimensions).
pub fn bounded_scale_filter(max_edge: u32) -> String {
    format!("scale='if(gt(iw,ih),min(iw,{max_edge}),-2)':'if(gt(iw,ih),-2,min(ih,{max_edge}))'")
}

/// `count` moments of a video `duration_ms` long, no closer together than
/// `min_gap_ms`: the middles of as many equal parts. The middle keeps off
/// both the opening (often black or a title) and the exclusive end; one
/// moment is the middle of the video. An unknown length has the start only.
pub fn spaced_times_ms(duration_ms: Option<i64>, count: usize, min_gap_ms: i64) -> Vec<i64> {
    let Some(duration) = duration_ms.filter(|duration| *duration > 0) else {
        return vec![0];
    };
    let by_gap = if min_gap_ms > 0 { (duration / min_gap_ms).max(1) as usize } else { usize::MAX };
    let parts = count.max(1).min(by_gap) as i64;
    (0..parts).map(|index| duration * (2 * index + 1) / (2 * parts)).collect()
}

/// One JPEG frame of `path` at `seconds`, long edge at most `max_edge`.
///
/// Software decode with an input-side seek: for a single frame the CUDA
/// context costs more than it saves (ffmpeg-vaapi-container-gap: 1080p SW
/// 0.25 s against CUDA 0.87 s).
pub async fn frame_at(
    path: &Path,
    seconds: f64,
    duration: Option<f64>,
    max_edge: u32,
    class: MediaJobClass,
) -> Result<Vec<u8>, String> {
    let seek = seek_for(seconds, duration);
    let mut command = crate::common::ffmpeg::ffmpeg();
    command
        .args(["-hide_banner", "-loglevel", "error", "-nostdin"])
        .args(["-ss", &format!("{seek:.3}")])
        .ffmpeg_input(path)
        .args(["-frames:v", "1", "-an", "-vf"])
        .arg(bounded_scale_filter(max_edge.max(64)))
        .args(["-f", "image2pipe", "-vcodec", "mjpeg", "-q:v", "3", "-"]);
    let output = command
        .run_media(FRAME_LIMIT, class)
        .await
        .map_err(|error| format!("ffmpeg {error}"))?;
    if !output.status.success() || output.stdout.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(match last_lines(&stderr, 2) {
            stderr if stderr.is_empty() => format!("no frame could be decoded at {seek:.3}s"),
            stderr => format!("ffmpeg failed to extract a frame at {seek:.3}s: {stderr}"),
        });
    }
    Ok(output.stdout)
}

/// The frames at `times_ms`, each by its own seek. A moment that decodes
/// nothing is left out; none at all is the last error.
pub async fn frames_at(
    path: &Path,
    times_ms: &[i64],
    duration: Option<f64>,
    max_edge: u32,
    class: MediaJobClass,
) -> Result<Vec<VideoFrame>, String> {
    let mut frames = Vec::with_capacity(times_ms.len());
    let mut last_error = None;
    for &frame_ms in times_ms {
        match frame_at(path, frame_ms as f64 / 1000.0, duration, max_edge, class).await {
            Ok(bytes) => frames.push(VideoFrame { frame_ms, bytes }),
            Err(error) => last_error = Some(error),
        }
    }
    if frames.is_empty() {
        return Err(last_error.unwrap_or_else(|| "no decodable frames".to_string()));
    }
    Ok(frames)
}

/// Every keyframe of a video worth keeping, at most `max_fps` a second of
/// video (zero or NaN keeps them all), long edge at most `max_edge`, as one
/// ffmpeg pass.
///
/// `-skip_frame nokey` decodes only keyframes, which is where the speed comes
/// from: measured on a 31-minute file, 390 frames in 8.6 s against 46 s for
/// one frame every ten seconds, because that has to decode everything in
/// between.
///
/// The VP9 decoder ignores `-skip_frame` and hands over every frame, so
/// `select=key` keeps only the keyframes whichever decoder ran, and
/// `showinfo` reports each kept frame's own time. Counting keyframes
/// separately and matching the two lists by position went wrong exactly
/// there: 996 decoded frames against 11 keyframes, so the times were spread
/// over the duration and landed seconds off. Passing every frame through
/// also broke the image muxer on a 67-minute webm (non-monotonic dts).
///
/// When the pass fails anyway, the video still gets frames seeked to at an
/// even spacing: fewer moments, but not none.
pub async fn keyframes(path: &Path, max_fps: f64, max_edge: u32) -> Result<Vec<VideoFrame>, String> {
    match keyframes_in_one_pass(path, max_fps, max_edge).await {
        Ok(frames) => Ok(frames),
        Err(error) => {
            tracing::warn!(
                path = %path.display(),
                %error,
                "keyframe pass failed; falling back to frames at an even spacing"
            );
            let duration = duration_seconds(path).await;
            let times = spaced_times_ms(duration.map(seconds_to_ms), FALLBACK_FRAMES, FALLBACK_MIN_GAP_MS);
            frames_at(path, &times, duration, max_edge, MediaJobClass::Index)
                .await
                .map_err(|fallback| format!("{error}; the even-spacing fallback failed too: {fallback}"))
        }
    }
}

/// The most frames a storyboard holds.
pub const STORYBOARD_MAX_FRAMES: usize = 100;
/// Frames per row of the sprite (fewer for a storyboard of fewer frames).
pub const STORYBOARD_COLUMNS: usize = 10;
/// The long edge of one frame of the sprite.
const STORYBOARD_FRAME_EDGE: u32 = 160;
/// The intervals a storyboard's grid can have: the shortest that keeps the
/// video within [`STORYBOARD_MAX_FRAMES`]. A fixed ladder, so a frame's time
/// is a round number (every 10 s for a ten-minute video).
const STORYBOARD_INTERVALS_S: [i64; 12] = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 1800];
/// One pass of keyframes: 0.8 s for a 10-minute H.264 measured.
const STORYBOARD_LIMIT: Duration = Duration::from_secs(10 * 60);

/// The grid of a storyboard for a video `duration_ms` long: its interval and
/// how many frames it has (the frame `k` is the moment `k × interval`).
/// `None` for a length that is unknown or not positive.
pub fn storyboard_grid(duration_ms: i64) -> Option<(i64, usize)> {
    if duration_ms <= 0 {
        return None;
    }
    let max = STORYBOARD_MAX_FRAMES as u64;
    let duration_ms = duration_ms as u64;
    let interval_s = STORYBOARD_INTERVALS_S
        .into_iter()
        .find(|interval| duration_ms.div_ceil(*interval as u64 * 1000) <= max)
        // Past 50 hours: the longest interval, the frames still bounded.
        .unwrap_or(STORYBOARD_INTERVALS_S[STORYBOARD_INTERVALS_S.len() - 1]);
    let count = duration_ms.div_ceil(interval_s as u64 * 1000).clamp(1, max) as usize;
    Some((interval_s * 1000, count))
}

/// A video's storyboard: its frames on a fixed grid, as one JPEG of
/// `columns` per row, and where they are in it.
#[derive(Debug, Clone, PartialEq)]
pub struct Storyboard {
    pub jpeg: Vec<u8>,
    pub interval_ms: i64,
    /// The frames ffmpeg wrote; the sprite's cells past them are empty.
    pub count: usize,
    pub columns: usize,
    pub frame_width: u32,
    pub frame_height: u32,
}

/// The `-vf` of the storyboard pass: the keyframes (the VP9 decoder ignores
/// `-skip_frame`, see [`keyframes`]), one per grid moment (the nearest
/// before it is repeated where keyframes are sparse), each counted by
/// `showinfo`, shrunk, and laid out as one picture.
fn storyboard_filter(interval_ms: i64, count: usize) -> String {
    let (columns, rows) = storyboard_cells(count);
    format!(
        "select=key,fps=1000/{interval_ms},showinfo,{},tile={columns}x{rows}",
        bounded_scale_filter(STORYBOARD_FRAME_EDGE)
    )
}

/// The sprite's columns and rows for `count` frames.
fn storyboard_cells(count: usize) -> (usize, usize) {
    let columns = count.clamp(1, STORYBOARD_COLUMNS);
    (columns, count.div_ceil(columns).max(1))
}

/// ffmpeg input options of a pass over the keyframes: only their packets reach
/// the decoder, which with `-skip_frame` alone was handed every packet and
/// took the keyframes one at a time (4K HEVC: 5.0 s, against 1.0 s). Dropped
/// after the demuxer and not by it (`-discard nokey`), which gives an MP4's
/// keyframes the times of their neighbours (performance-2026-12-26.md).
const KEYFRAME_PACKETS: [&str; 4] = ["-skip_frame", "nokey", "-bsf:v", "noise=drop=not(key)"];
/// The same frames by the decoder alone: for an ffmpeg before 7.1, which has no
/// `-bsf` for an input, and a file whose container marks no packet as a
/// keyframe.
const KEYFRAMES_DECODED: [&str; 2] = ["-skip_frame", "nokey"];

/// The storyboard of `path`, in one ffmpeg pass over its keyframes (never a
/// process per frame). `None` when the length is unknown: there is no grid
/// to lay out.
pub async fn storyboard(path: &Path, class: MediaJobClass) -> Result<Option<Storyboard>, String> {
    let Some(duration) = duration_seconds(path).await else {
        return Ok(None);
    };
    let Some((interval_ms, count)) = storyboard_grid(seconds_to_ms(duration)) else {
        return Ok(None);
    };
    let pass = async |reading: &[&str]| {
        let mut command = crate::common::ffmpeg::ffmpeg();
        command
            .args(["-hide_banner", "-nostats", "-nostdin", "-loglevel", "info"])
            .args(reading)
            .ffmpeg_input(path)
            .args(["-an", "-sn", "-dn", "-vf"])
            .arg(storyboard_filter(interval_ms, count))
            .args(["-frames:v", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "-q:v", "5", "-"]);
        command.run_media(STORYBOARD_LIMIT, class).await.map_err(|error| format!("ffmpeg {error}"))
    };
    let mut output = pass(&KEYFRAME_PACKETS).await?;
    if !output.status.success() || output.stdout.is_empty() {
        output = pass(&KEYFRAMES_DECODED).await?;
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() || output.stdout.is_empty() {
        return Err(format!("ffmpeg made no storyboard: {}", last_lines(&stderr, 2)));
    }
    let written = showinfo_times_ms(&stderr).len().min(count);
    if written == 0 {
        return Err("no keyframe reached the storyboard".to_string());
    }
    let (width, height) = image::ImageReader::with_format(std::io::Cursor::new(&output.stdout), image::ImageFormat::Jpeg)
        .into_dimensions()
        .map_err(|error| format!("the storyboard is not a JPEG: {error}"))?;
    let (columns, rows) = storyboard_cells(count);
    Ok(Some(Storyboard {
        jpeg: output.stdout,
        interval_ms,
        count: written,
        columns,
        frame_width: width / columns as u32,
        frame_height: height / rows as u32,
    }))
}

fn seconds_to_ms(seconds: f64) -> i64 {
    (seconds * 1000.0).round() as i64
}

/// The `select` filter of the keyframe pass. It does
/// [`crate::common::video_frames::thin_by_rate`]'s work as ffmpeg decodes,
/// keeping a keyframe only when it is at least `1 / max_fps` seconds after
/// the last one kept, so the frames thinning would drop are never written.
/// `max_fps` of zero (or NaN) keeps every keyframe, as thinning does.
fn keyframe_select_filter(max_fps: f64) -> String {
    if max_fps.is_nan() || max_fps <= 0.0 {
        return "select=key".to_string();
    }
    let gap = 1.0 / max_fps;
    format!("select='key*if(isnan(prev_selected_t),1,gte(t-prev_selected_t,{gap:.6}))'")
}

/// The names of the frames [`write_keyframes`] wrote and ffmpeg's stderr, or
/// what ffmpeg failed with.
type KeyframesWritten = Result<(Vec<String>, String), String>;

/// Write the keyframes of `path` worth keeping as JPEGs into `workspace`
/// (ffmpeg's, as the converter user), at most `max_frames`, never enlarged.
/// `reading` is [`KEYFRAME_PACKETS`] or [`KEYFRAMES_DECODED`].
/// Returns their names in order and ffmpeg's stderr (where `showinfo`
/// reports their times).
///
/// `Err`: ffmpeg did not run to its end. What it said when it failed by itself
/// is the inner one, for another way of reading to be tried.
async fn write_keyframes(
    path: &Path,
    workspace: &Arc<Workspace>,
    max_fps: f64,
    max_edge: u32,
    max_frames: usize,
    reading: &[&str],
) -> Result<KeyframesWritten, String> {
    // `info`, because that is the level `showinfo` reports at; it comes after
    // the select, so it reports only the frames written.
    let mut command = crate::common::ffmpeg::ffmpeg_in(workspace);
    command
        .args(["-hide_banner", "-nostats", "-nostdin", "-loglevel", "info"])
        .args(reading)
        .ffmpeg_input(path)
        .args([
            "-an",
            "-fps_mode",
            "passthrough",
            "-vf",
            &format!("{},showinfo,{}", keyframe_select_filter(max_fps), bounded_scale_filter(max_edge)),
            "-frames:v",
            &max_frames.max(1).to_string(),
            "-q:v",
            "4",
            // In the workspace, ffmpeg's working directory.
            "f_%06d.jpg",
        ]);
    let output = command
        .run_media(KEYFRAME_PASS_LIMIT, MediaJobClass::Index)
        .await
        .map_err(|error| format!("ffmpeg {error}"))?;
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    if !output.status.success() {
        return Ok(Err(format!("ffmpeg failed to extract keyframes: {}", last_lines(&stderr, 3))));
    }
    let files: Vec<String> = workspace
        .names()
        .map_err(|error| format!("failed to read the frame directory: {error}"))?
        .into_iter()
        .filter(|name| name.starts_with("f_") && name.ends_with(".jpg"))
        .collect();
    Ok(Ok((files, stderr)))
}

async fn keyframes_in_one_pass(path: &Path, max_fps: f64, max_edge: u32) -> Result<Vec<VideoFrame>, String> {
    let workspace = Workspace::new().map_err(|error| format!("failed to create a frame directory: {error}"))?;
    let pass = async |reading| write_keyframes(path, &workspace, max_fps, max_edge, KEYFRAME_PASS_MAX_FRAMES, reading).await;
    let (files, stderr) = match pass(&KEYFRAME_PACKETS).await? {
        Ok((files, stderr)) if !files.is_empty() => (files, stderr),
        _ => pass(&KEYFRAMES_DECODED).await??,
    };
    if files.is_empty() {
        return Err("no decodable keyframes".to_string());
    }

    let shown = showinfo_times_ms(&stderr);
    let timestamps: Vec<i64> = if shown.len() == files.len() {
        shown
    } else {
        // Should not happen: every frame the muxer wrote passed showinfo.
        // Spreading the times over the duration is wrong by a fraction of a
        // shot, which still points the viewer near the moment; refusing to
        // index would lose the video entirely.
        let duration_ms = duration_seconds(path).await.map(seconds_to_ms).unwrap_or(0);
        tracing::warn!(
            shown = shown.len(),
            extracted = files.len(),
            path = %path.display(),
            "keyframe times did not line up; spreading them over the duration"
        );
        spread_over(files.len(), duration_ms)
    };

    let keep = crate::common::video_frames::thin_by_rate(&timestamps, max_fps);
    let keep = evenly_at_most(keep, KEYFRAME_KEPT_MAX);
    let mut frames = Vec::with_capacity(keep.len());
    for index in keep {
        let bytes = workspace
            .read(&files[index], KEYFRAME_MAX_BYTES)
            .map_err(|error| format!("failed to read a frame: {error}"))?;
        frames.push(VideoFrame { frame_ms: timestamps[index], bytes });
    }
    if frames.is_empty() {
        return Err("no keyframes survived thinning".to_string());
    }
    Ok(frames)
}

/// `items` itself, or `limit` of them at an even spacing (the first kept).
fn evenly_at_most<T: Copy>(items: Vec<T>, limit: usize) -> Vec<T> {
    if items.len() <= limit || limit == 0 {
        return items;
    }
    (0..limit).map(|n| items[n * items.len() / limit]).collect()
}

fn spread_over(count: usize, duration_ms: i64) -> Vec<i64> {
    (0..count)
        .map(|index| {
            if count <= 1 || duration_ms <= 0 {
                0
            } else {
                duration_ms * index as i64 / (count as i64 - 1)
            }
        })
        .collect()
}

/// The `pts_time` of every frame `showinfo` passed, in order, in ms.
fn showinfo_times_ms(stderr: &str) -> Vec<i64> {
    stderr
        .lines()
        .filter(|line| line.contains("Parsed_showinfo") && line.contains(" n:"))
        .filter_map(|line| {
            let rest = &line[line.find("pts_time:")? + "pts_time:".len()..];
            let value = rest.split_whitespace().next()?;
            value.parse::<f64>().ok().map(seconds_to_ms)
        })
        .collect()
}

fn last_lines(text: &str, count: usize) -> String {
    let lines: Vec<&str> = text.lines().filter(|line| !line.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(count)..].join(" / ")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The storyboard's grid is the shortest round interval that keeps the
    /// frames within the cap, and the frame `k` is the moment `k × interval`.
    #[test]
    fn too_many_keyframes_are_sampled_evenly() {
        let all: Vec<usize> = (0..10).collect();
        assert_eq!(evenly_at_most(all.clone(), 10), all);
        assert_eq!(evenly_at_most(all.clone(), 5), vec![0, 2, 4, 6, 8]);
        assert_eq!(evenly_at_most(all, 1), vec![0]);
    }

    #[test]
    fn a_storyboard_grid_is_a_round_interval_within_the_cap() {
        assert_eq!(storyboard_grid(4_000), Some((1_000, 4)));
        assert_eq!(storyboard_grid(4_200), Some((1_000, 5)), "the last part second has a frame");
        assert_eq!(storyboard_grid(100_000), Some((1_000, 100)));
        assert_eq!(storyboard_grid(100_001), Some((2_000, 51)));
        assert_eq!(storyboard_grid(600_000), Some((10_000, 60)), "every 10 s for ten minutes");
        assert_eq!(storyboard_grid(2 * 3_600_000), Some((120_000, 60)));
        assert_eq!(storyboard_grid(100 * 3_600_000).map(|(_, count)| count), Some(STORYBOARD_MAX_FRAMES));
        assert_eq!(storyboard_grid(0), None);
        assert_eq!(storyboard_grid(-5), None);
    }

    #[test]
    fn a_storyboard_is_one_filter_graph_of_keyframes_into_one_tile() {
        let filter = storyboard_filter(10_000, 60);
        assert!(filter.starts_with("select=key,fps=1000/10000,showinfo,scale="), "{filter}");
        assert!(filter.ends_with(",tile=10x6"), "{filter}");
        assert!(storyboard_filter(1_000, 4).ends_with(",tile=4x1"), "a short video's sprite is one row of its frames");
        assert_eq!(storyboard_cells(51), (10, 6));
    }

    #[test]
    fn the_last_moment_is_taken_before_the_end() {
        assert_eq!(seek_for(10.0, Some(10.0)), 9.75);
        assert_eq!(seek_for(12.0, Some(10.0)), 9.75);
        assert_eq!(seek_for(4.0, Some(10.0)), 4.0);
        assert_eq!(seek_for(-1.0, None), 0.0);
        assert_eq!(seek_for(0.1, Some(0.1)), 0.0, "never before the start");
    }

    /// The moments are the middles of equal parts: one is the middle, the
    /// gap bounds how many, and none is at the start or the end.
    #[test]
    fn moments_are_the_middles_of_equal_parts() {
        assert_eq!(spaced_times_ms(Some(10_000), 1, 0), vec![5_000]);
        assert_eq!(spaced_times_ms(Some(9_000), 3, 0), vec![1_500, 4_500, 7_500]);
        assert_eq!(spaced_times_ms(Some(120_000), 12, 60_000), vec![30_000, 90_000], "no closer than the gap");
        assert_eq!(spaced_times_ms(Some(30_000), 12, 60_000), vec![15_000], "shorter than one gap: the middle");
        let long = spaced_times_ms(Some(67 * 60 * 1000), FALLBACK_FRAMES, FALLBACK_MIN_GAP_MS);
        assert_eq!(long.len(), FALLBACK_FRAMES);
        assert!(long.windows(2).all(|pair| pair[1] - pair[0] >= FALLBACK_MIN_GAP_MS));
        assert!(long.iter().all(|ms| *ms > 0 && *ms < 67 * 60 * 1000));
        assert_eq!(spaced_times_ms(None, 3, 0), vec![0], "no length: the start");
        assert_eq!(spaced_times_ms(Some(0), 3, 0), vec![0]);
    }

    /// The time of each kept frame comes from the decoder, not from matching
    /// a separate keyframe list by position.
    #[test]
    fn showinfo_times_are_read_in_order() {
        let stderr = "\
[Parsed_showinfo_1 @ 0x5d] config in time_base: 1/1000, frame_rate: 30/1
[Parsed_showinfo_1 @ 0x5d] n:   0 pts:      0 pts_time:0       duration:     33 key:1
[Parsed_showinfo_1 @ 0x5d] n:   1 pts:    334 pts_time:0.334   duration:     33 key:1
[opus @ 0x58] Error parsing Opus packet header.
[Parsed_showinfo_1 @ 0x5d] n:   2 pts:   9843 pts_time:9.843   duration:     33 key:1
";
        assert_eq!(showinfo_times_ms(stderr), vec![0, 334, 9843]);
    }

    fn test_video(name: &str, lavfi: &str, codec: &[&str]) -> (crate::common::scratch::ScratchPath, std::path::PathBuf) {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), name).unwrap();
        let video = dir.path().join("v.mp4");
        let made = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", lavfi])
            .args(codec)
            .arg(&video)
            .status()
            .unwrap();
        assert!(made.success());
        (dir, video)
    }

    /// An all-keyframe video (four seconds at 25 frames a second, 100
    /// keyframes): ffmpeg writes only the frames thinning would keep, at most
    /// the cap, never enlarged, and the times it reports line up with them
    /// (security-review-fixes-2026-10-06.md SR-32).
    #[tokio::test]
    async fn the_keyframe_pass_writes_only_what_it_keeps() {
        let (_dir, video) = test_video("keyframe-test", "testsrc=size=32x24:rate=25:duration=4", &["-c:v", "mpeg4", "-g", "1"]);

        let thinned = Workspace::new().unwrap();
        let (files, stderr) = write_keyframes(&video, &thinned, 2.0, 256, 1000, &KEYFRAMES_DECODED).await.unwrap().unwrap();
        assert_eq!(files.len(), 8, "two a second over four seconds, not 100");
        // Frames come every 40 ms, so each kept one is the first at least
        // 500 ms after the last: 0, 520, 1040, ...
        let times = showinfo_times_ms(&stderr);
        assert_eq!(times.len(), 8);
        assert!(times.windows(2).all(|pair| (500..540).contains(&(pair[1] - pair[0]))), "{times:?}");
        assert_eq!(crate::common::video_frames::thin_by_rate(&times, 2.0).len(), 8, "thinning keeps them all");
        let frame = image::load_from_memory(&thinned.read(&files[0], KEYFRAME_MAX_BYTES).unwrap()).unwrap();
        assert_eq!((frame.width(), frame.height()), (32, 24), "a small frame is not enlarged");
        let workspace = thinned.path().to_path_buf();
        drop(thinned);
        assert!(!workspace.exists(), "the frames go with the workspace");

        let capped = Workspace::new().unwrap();
        let (files, _) = write_keyframes(&video, &capped, 0.0, 256, 3, &KEYFRAMES_DECODED).await.unwrap().unwrap();
        assert_eq!(files.len(), 3, "the cap holds when thinning is off");

        assert_eq!(keyframe_select_filter(0.0), "select=key");
        assert_eq!(keyframe_select_filter(f64::NAN), "select=key");
        assert!(keyframe_select_filter(4.0).contains("gte(t-prev_selected_t,0.250000)"));
    }

    /// Dropping the other packets before the decoder finds the same keyframes
    /// at the same times, in an MP4 whose frames are not in the order they are
    /// shown (where dropping them in the demuxer shifts the times).
    #[tokio::test]
    async fn the_keyframe_packets_alone_give_the_same_frames() {
        let (_dir, video) = test_video("keyframe-packets", "testsrc=size=64x48:rate=25:duration=6", &["-c:v", "mpeg4", "-bf", "2", "-g", "20"]);
        let mut found = Vec::new();
        for reading in [&KEYFRAME_PACKETS[..], &KEYFRAMES_DECODED[..]] {
            let workspace = Workspace::new().unwrap();
            match write_keyframes(&video, &workspace, 0.0, 256, 1000, reading).await.unwrap() {
                Ok((files, stderr)) => {
                    let frames: Vec<Vec<u8>> = files.iter().map(|name| workspace.read(name, KEYFRAME_MAX_BYTES).unwrap()).collect();
                    found.push((showinfo_times_ms(&stderr), frames));
                }
                Err(error) if reading.len() > 2 && error.contains("bsf") => {
                    crate::common::converter::skipped("this ffmpeg has no -bsf for an input (before 7.1)");
                    return;
                }
                Err(error) => panic!("{error}"),
            }
        }
        assert!(found[0].0.len() >= 7, "{:?}", found[0].0);
        assert!(found[0] == found[1], "{:?} and {:?}", found[0].0, found[1].0);
    }

    /// A portrait and a landscape video are bounded by the long edge alike,
    /// and the frame at the reported end decodes.
    #[tokio::test]
    async fn a_frame_is_bounded_by_its_long_edge() {
        let (_dir, video) = test_video("frame-test", "testsrc=size=320x640:rate=10:duration=2", &["-c:v", "mpeg4"]);
        let duration = duration_seconds(&video).await;
        assert!(duration.is_some_and(|seconds| (seconds - 2.0).abs() < 0.2), "{duration:?}");
        let bytes = frame_at(&video, 2.0, duration, 160, MediaJobClass::Index).await.unwrap();
        let frame = image::load_from_memory(&bytes).unwrap();
        assert_eq!((frame.width(), frame.height()), (80, 160));
        let frames = keyframes(&video, 0.0, 160).await.unwrap();
        assert!(!frames.is_empty());
        assert!(frames.iter().all(|frame| image::load_from_memory(&frame.bytes).unwrap().height() == 160));
    }
}
