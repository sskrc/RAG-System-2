//! A conversion's advanced mode: the container, and for each kind of stream
//! whether it is kept, copied, dropped or encoded with a named encoder, with
//! the sizes, rates and cut (ffmpeg-advanced-conversion-mode-2026-10-23.md).
//!
//! Nothing the user wrote reaches ffmpeg as it was written. The container and
//! the encoders are looked up by name in what this ffmpeg has
//! (`common::ffmpeg_capabilities`, from the table of
//! `common::ffmpeg_containers`); the numbers are numbers, checked against
//! the limits here, and written by this module. There is no free filter
//! string. The input stays the job's descriptor through the demuxer list,
//! the output the one file the job opened.
//!
//! Whether ffmpeg can write the chosen encoders into the chosen container is
//! asked of ffmpeg before the job starts ([`AdvancedPlan::check_combination`]):
//! a tenth of a second of generated picture and silence, written the same
//! way. Its answer is kept per combination.

use std::collections::HashMap;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use crate::common::ffmpeg_capabilities::{FfmpegCapabilities, StreamKind};
use crate::common::ffmpeg_containers::ContainerSpec;
use crate::common::hwaccel::FfmpegHwAccel;

pub const MIN_DIMENSION: u32 = 16;
pub const MAX_DIMENSION: u32 = 8192;
pub const MAX_FPS: f64 = 240.0;
pub const MAX_CRF: u8 = 63;
pub const MAX_VIDEO_BITRATE_KBPS: u32 = 500_000;
pub const MIN_AUDIO_BITRATE_KBPS: u32 = 8;
pub const MAX_AUDIO_BITRATE_KBPS: u32 = 1536;
pub const MAX_CHANNELS: u8 = 8;
pub const SAMPLE_RATES: &[u32] = &[8000, 11025, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 176400, 192000];
pub const MAX_EXCLUDED_STREAMS: usize = 64;
/// A stream index past any real file's.
const MAX_STREAM_INDEX: u32 = 1023;
/// A week: past any real recording's length.
const MAX_SECONDS: f64 = 7.0 * 24.0 * 3600.0;

/// How long the combination check may take (a tenth of a second of input;
/// a hardware encoder's start-up is the slow part).
const CHECK_LIMIT: std::time::Duration = std::time::Duration::from_secs(30);
/// How many combinations' answers are kept before they are asked again.
const CHECKED_KEEP: usize = 512;

/// What happens to one kind of stream.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "mode", rename_all = "lowercase")]
pub enum StreamPlan {
    /// As ffmpeg does by default for the container: its default encoder (or
    /// the one the container is named by), and nothing when the container
    /// holds no such stream.
    #[default]
    Keep,
    /// Copied without encoding.
    Copy,
    /// Left out.
    Drop,
    /// Encoded with this encoder.
    Encode { encoder: String },
}

/// The advanced mode's request: what the dialog and the chat's
/// `ffmpeg_convert` send.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
#[serde(deny_unknown_fields)]
pub struct AdvancedConversion {
    /// A container's id (its extension): `mkv`, `mp4`, `flac`, `png`…
    pub container: String,
    #[serde(default)]
    pub video: StreamPlan,
    #[serde(default)]
    pub audio: StreamPlan,
    #[serde(default)]
    pub subtitle: StreamPlan,
    /// Constant quality; not with a bitrate.
    pub crf: Option<u8>,
    pub video_bitrate_kbps: Option<u32>,
    /// The other side follows the picture's shape when one is left out.
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub audio_bitrate_kbps: Option<u32>,
    pub sample_rate: Option<u32>,
    pub channels: Option<u8>,
    /// Every stream of the kinds kept, not ffmpeg's one of each.
    #[serde(default)]
    pub all_tracks: bool,
    /// The source's streams (by index) left out; every other stream of the
    /// kinds kept is written.
    #[serde(default)]
    pub exclude_streams: Vec<u32>,
    /// The title, the tags and the chapters are not carried over.
    #[serde(default)]
    pub drop_metadata: bool,
    pub start_seconds: Option<f64>,
    pub end_seconds: Option<f64>,
}

/// One kind of stream, resolved against the container and the source.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Resolved {
    Default,
    Copy,
    Drop,
    Encode(String),
}

impl Resolved {
    /// Whether frames of it are encoded (so sizes and rates apply).
    fn encodes(&self) -> bool {
        matches!(self, Resolved::Default | Resolved::Encode(_))
    }
}

/// A request checked against this ffmpeg and the source's kind: what the
/// job runs.
#[derive(Debug, Clone)]
pub struct AdvancedPlan {
    container: &'static ContainerSpec,
    video: Resolved,
    audio: Resolved,
    subtitle: Resolved,
    request: AdvancedConversion,
    hardware: Option<FfmpegHwAccel>,
}

fn kind_name(kind: StreamKind) -> &'static str {
    match kind {
        StreamKind::Video => "video",
        StreamKind::Audio => "audio",
        StreamKind::Subtitle => "subtitle",
    }
}

fn in_range<T: PartialOrd + std::fmt::Display + Copy>(name: &str, value: Option<T>, min: T, max: T) -> Result<(), String> {
    match value {
        Some(value) if !(min..=max).contains(&value) => Err(format!("{name} must be between {min} and {max}")),
        _ => Ok(()),
    }
}

fn seconds(name: &str, value: Option<f64>) -> Result<(), String> {
    match value {
        Some(value) if !value.is_finite() || !(0.0..=MAX_SECONDS).contains(&value) => {
            Err(format!("{name} must be a time from 0 to {MAX_SECONDS} seconds"))
        }
        _ => Ok(()),
    }
}

/// A number as ffmpeg reads it: up to three decimals, no trailing zeros.
fn number(value: f64) -> String {
    let text = format!("{value:.3}");
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

impl AdvancedConversion {
    /// The parts that do not depend on the source: the container and the
    /// encoders this ffmpeg has, the numbers in their ranges. The chat asks
    /// this before its card is shown.
    pub fn check(&self, capabilities: &FfmpegCapabilities) -> Result<&'static ContainerSpec, String> {
        let container = capabilities
            .container(self.container.trim())
            .ok_or_else(|| format!("{} is not a container this server's ffmpeg writes", self.container.trim()))?;
        for (kind, plan) in [(StreamKind::Video, &self.video), (StreamKind::Audio, &self.audio), (StreamKind::Subtitle, &self.subtitle)] {
            if let StreamPlan::Encode { encoder } = plan {
                let found = capabilities
                    .encoder(encoder)
                    .ok_or_else(|| format!("{encoder} is not an encoder this server's ffmpeg offers"))?;
                if found.kind != kind {
                    return Err(format!("{encoder} is not a {} encoder", kind_name(kind)));
                }
            }
        }
        in_range("crf", self.crf, 0, MAX_CRF)?;
        in_range("video_bitrate_kbps", self.video_bitrate_kbps, 1, MAX_VIDEO_BITRATE_KBPS)?;
        in_range("width", self.width, MIN_DIMENSION, MAX_DIMENSION)?;
        in_range("height", self.height, MIN_DIMENSION, MAX_DIMENSION)?;
        if let Some(fps) = self.fps {
            if !fps.is_finite() || !(1.0..=MAX_FPS).contains(&fps) {
                return Err(format!("fps must be between 1 and {MAX_FPS}"));
            }
        }
        in_range("audio_bitrate_kbps", self.audio_bitrate_kbps, MIN_AUDIO_BITRATE_KBPS, MAX_AUDIO_BITRATE_KBPS)?;
        in_range("channels", self.channels, 1, MAX_CHANNELS)?;
        if let Some(rate) = self.sample_rate {
            if !SAMPLE_RATES.contains(&rate) {
                return Err(format!("sample_rate must be one of {SAMPLE_RATES:?}"));
            }
        }
        if self.crf.is_some() && self.video_bitrate_kbps.is_some() {
            return Err("choose a crf or a video bitrate, not both".to_string());
        }
        if self.exclude_streams.len() > MAX_EXCLUDED_STREAMS {
            return Err(format!("at most {MAX_EXCLUDED_STREAMS} streams can be left out"));
        }
        if self.exclude_streams.iter().any(|index| *index > MAX_STREAM_INDEX) {
            return Err(format!("a stream index is at most {MAX_STREAM_INDEX}"));
        }
        seconds("start_seconds", self.start_seconds)?;
        seconds("end_seconds", self.end_seconds)?;
        if let (Some(start), Some(end)) = (self.start_seconds, self.end_seconds) {
            if end <= start {
                return Err("end_seconds must come after start_seconds".to_string());
            }
        }
        Ok(container)
    }

    /// The plan for a source that a conversion reads as `media_type`
    /// (`video`, `audio`, `image`).
    pub fn plan(&self, media_type: &str, capabilities: &FfmpegCapabilities) -> Result<AdvancedPlan, String> {
        let container = self.check(capabilities)?;
        // A picture has no sound or subtitles to keep.
        let source_has = |kind: StreamKind| media_type != "image" || kind == StreamKind::Video;
        let resolve = |kind: StreamKind, plan: &StreamPlan| -> Result<Resolved, String> {
            let holds = match kind {
                StreamKind::Video => container.video,
                StreamKind::Audio => container.audio,
                StreamKind::Subtitle => container.subtitle,
            };
            let named = if kind == StreamKind::Video { container.video_encoder } else { None };
            Ok(match plan {
                StreamPlan::Drop => Resolved::Drop,
                StreamPlan::Keep if !holds || !source_has(kind) => Resolved::Drop,
                StreamPlan::Keep => named.map_or(Resolved::Default, |encoder| Resolved::Encode(encoder.to_string())),
                _ if !holds => return Err(format!("{} holds no {} stream", container.id, kind_name(kind))),
                _ if !source_has(kind) => return Err(format!("the source has no {} stream", kind_name(kind))),
                StreamPlan::Copy if named.is_some() => {
                    return Err(format!("{} is written with its own encoder; copying is not possible", container.id))
                }
                StreamPlan::Copy => Resolved::Copy,
                StreamPlan::Encode { encoder } => match named {
                    Some(named) if named != encoder => {
                        return Err(format!("{} is written with {named}", container.id))
                    }
                    _ => Resolved::Encode(encoder.clone()),
                },
            })
        };
        let video = resolve(StreamKind::Video, &self.video)?;
        let audio = resolve(StreamKind::Audio, &self.audio)?;
        let subtitle = resolve(StreamKind::Subtitle, &self.subtitle)?;
        if [&video, &audio, &subtitle].iter().all(|plan| **plan == Resolved::Drop) {
            return Err(format!("nothing of the source would be written to {}", container.id));
        }
        let video_settings =
            self.crf.is_some() || self.video_bitrate_kbps.is_some() || self.width.is_some() || self.height.is_some() || self.fps.is_some();
        if video_settings && !video.encodes() {
            return Err("the video settings need the video encoded".to_string());
        }
        let audio_settings = self.audio_bitrate_kbps.is_some() || self.sample_rate.is_some() || self.channels.is_some();
        if audio_settings && !audio.encodes() {
            return Err("the audio settings need the audio encoded".to_string());
        }
        let hardware = match &video {
            Resolved::Encode(name) => capabilities.encoder(name).and_then(|encoder| encoder.hardware),
            _ => None,
        };
        let mut request = self.clone();
        request.container = container.id.to_string();
        request.exclude_streams.sort_unstable();
        request.exclude_streams.dedup();
        Ok(AdvancedPlan { container, video, audio, subtitle, request, hardware })
    }
}

impl AdvancedPlan {
    /// The output's extension.
    pub fn extension(&self) -> &'static str {
        self.container.id
    }

    /// The output options that name the muxer ([`crate::common::ffmpeg::output_format_args`]'s counterpart).
    pub fn format_args(&self) -> [&'static str; 2] {
        ["-f", self.container.muxer]
    }

    /// The accelerator its video encoder needs.
    pub fn hardware(&self) -> Option<FfmpegHwAccel> {
        self.hardware
    }

    /// Global options for the encoder's device: VAAPI's render node.
    fn device_args(&self) -> Vec<String> {
        match self.hardware {
            Some(FfmpegHwAccel::Vaapi(node)) => vec!["-vaapi_device".to_string(), node.to_string()],
            _ => Vec::new(),
        }
    }

    /// The options before the source's input: the device, and where the
    /// cut starts (a seek, not a decode from the start).
    pub fn input_args(&self) -> Vec<String> {
        let mut args = self.device_args();
        if let Some(start) = self.request.start_seconds.filter(|start| *start > 0.0) {
            args.extend(["-ss".to_string(), number(start)]);
        }
        args
    }

    /// The options after the source's input: which streams, encoded how,
    /// cut where, with or without the metadata.
    pub fn output_args(&self) -> Vec<String> {
        let mut args: Vec<String> = Vec::new();
        let kinds = [(&self.video, "v"), (&self.audio, "a"), (&self.subtitle, "s")];
        if self.request.all_tracks || !self.request.exclude_streams.is_empty() {
            for (plan, letter) in kinds {
                if *plan != Resolved::Drop {
                    args.extend(["-map".to_string(), format!("0:{letter}?")]);
                }
            }
            for index in &self.request.exclude_streams {
                args.extend(["-map".to_string(), format!("-0:{index}")]);
            }
        } else {
            for (plan, letter) in kinds {
                if *plan == Resolved::Drop {
                    args.push(format!("-{letter}n"));
                }
            }
            args.push("-dn".to_string());
        }
        args.extend(self.encoding_args());
        if self.request.drop_metadata {
            args.extend(["-map_metadata", "-1", "-map_chapters", "-1"].map(str::to_string));
        }
        if let Some(end) = self.request.end_seconds {
            let length = end - self.request.start_seconds.unwrap_or(0.0);
            args.extend(["-t".to_string(), number(length)]);
        }
        args
    }

    /// The encoders, sizes and rates: the same for the source and for the
    /// combination check.
    fn encoding_args(&self) -> Vec<String> {
        let mut args: Vec<String> = Vec::new();
        let request = &self.request;
        for (plan, codec) in [(&self.video, "-c:v"), (&self.audio, "-c:a"), (&self.subtitle, "-c:s")] {
            match plan {
                Resolved::Copy => args.extend([codec.to_string(), "copy".to_string()]),
                Resolved::Encode(encoder) => args.extend([codec.to_string(), encoder.clone()]),
                Resolved::Default | Resolved::Drop => {}
            }
        }
        if self.video.encodes() {
            if let Some(crf) = request.crf {
                args.extend(["-crf".to_string(), crf.to_string()]);
            }
            if let Some(kbps) = request.video_bitrate_kbps {
                args.extend(["-b:v".to_string(), format!("{kbps}k")]);
            }
            let mut filters = Vec::new();
            if request.width.is_some() || request.height.is_some() {
                let side = |value: Option<u32>| value.map_or_else(|| "-2".to_string(), |value| value.to_string());
                filters.push(format!("scale={}:{}", side(request.width), side(request.height)));
            }
            if matches!(self.hardware, Some(FfmpegHwAccel::Vaapi(_))) {
                // A VAAPI encoder reads frames on the GPU.
                filters.extend(["format=nv12".to_string(), "hwupload".to_string()]);
            }
            if !filters.is_empty() {
                args.extend(["-vf".to_string(), filters.join(",")]);
            }
            if let Some(fps) = request.fps {
                args.extend(["-r".to_string(), number(fps)]);
            }
            if self.container.still {
                args.extend(["-frames:v".to_string(), "1".to_string()]);
            }
        }
        if self.audio.encodes() {
            if let Some(kbps) = request.audio_bitrate_kbps {
                args.extend(["-b:a".to_string(), format!("{kbps}k")]);
            }
            if let Some(rate) = request.sample_rate {
                args.extend(["-ar".to_string(), rate.to_string()]);
            }
            if let Some(channels) = request.channels {
                args.extend(["-ac".to_string(), channels.to_string()]);
            }
        }
        args
    }

    /// Whether ffmpeg writes these encoders, sizes and rates into this
    /// container: asked with generated input before the job starts, and the
    /// answer kept. `Err` holds ffmpeg's reason. A copied stream is the
    /// source's own and is not asked about here; a stream kept as the
    /// container's default is asked about for picture and sound only (the
    /// source may have no subtitles at all).
    pub async fn check_combination(&self, answers: &CombinationAnswers) -> Result<(), String> {
        let video = self.container.video && self.video.encodes();
        let audio = self.container.audio && self.audio.encodes();
        let subtitle = matches!(self.subtitle, Resolved::Encode(_));
        if !video && !audio && !subtitle {
            return Ok(());
        }
        let key = format!(
            "{}|{video}{audio}{subtitle}|{}|{}",
            self.container.muxer,
            self.device_args().join(" "),
            self.encoding_args().join(" ")
        );
        if let Some(answer) = answers.0.lock().get(&key) {
            return answer.clone();
        }
        let answer = self.ask_ffmpeg(video, audio, subtitle).await?;
        let mut checked = answers.0.lock();
        if checked.len() >= CHECKED_KEEP {
            checked.clear();
        }
        checked.insert(key, answer.clone());
        answer
    }

    /// The check itself. The outer `Err` is a check that could not run (not
    /// kept); the inner one ffmpeg's answer.
    async fn ask_ffmpeg(&self, video: bool, audio: bool, subtitle: bool) -> Result<Result<(), String>, String> {
        let dir = crate::common::scratch::ScratchPath::directory_in(
            &crate::common::scratch::work_dir(super::USER_JOBS_WORK_KIND),
            "check",
        )
        .map_err(|error| format!("the combination could not be checked: {error}"))?;
        let mut command = crate::common::ffmpeg::ffmpeg();
        if self.hardware.is_some() {
            command.with_gpu();
        }
        command.args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
        command.args(self.device_args());
        let mut maps: Vec<String> = Vec::new();
        let mut input = 0;
        if video {
            // Large enough for a hardware encoder's least size.
            command.args(crate::common::ffmpeg::generated_input_args("color=black:s=256x144:r=25:d=0.2"));
            maps.extend(["-map".to_string(), format!("{input}:v")]);
            input += 1;
        }
        if audio {
            command.args(crate::common::ffmpeg::generated_input_args("anullsrc=r=48000:cl=stereo:d=0.2"));
            maps.extend(["-map".to_string(), format!("{input}:a")]);
            input += 1;
        }
        if subtitle {
            let cues = dir.path().join("cues.srt");
            std::fs::write(&cues, "1\n00:00:00,000 --> 00:00:00,100\nx\n\n")
                .map_err(|error| format!("the combination could not be checked: {error}"))?;
            command.ffmpeg_input(&cues);
            maps.extend(["-map".to_string(), format!("{input}:s")]);
        }
        command.args(maps);
        command.args(self.encoding_args());
        let output = crate::common::converter::create_output(&dir.path().join("out"))
            .map_err(|error| format!("the combination could not be checked: {error}"))?;
        command.ffmpeg_output(&output, &self.format_args());
        // At the media gate, where every ffmpeg of a user's asking waits its
        // turn: the answers are kept by combination, but a user who varies a
        // bitrate asks a new one each time, and without the gate that is as
        // many ffmpegs at once as they send requests.
        let ran = command
            .run_media(CHECK_LIMIT, crate::common::arbiter::media::MediaJobClass::ConvertMedia)
            .await
            .map_err(|error| format!("the combination could not be checked: {error}"))?;
        if ran.status.success() {
            return Ok(Ok(()));
        }
        let stderr = String::from_utf8_lossy(&ran.stderr);
        Ok(Err(failure_reason(&stderr).unwrap_or_else(|| format!("ffmpeg cannot write this into {}", self.container.id))))
    }
}

/// ffmpeg's answers, by combination: whether it writes it, or why not.
#[derive(Default)]
pub struct CombinationAnswers(Mutex<HashMap<String, Result<(), String>>>);

/// The lines ffmpeg writes after the one that says why it failed: they name
/// no reason.
const FOLLOW_UPS: &[&str] = &[
    "Nothing was written into output file",
    "Could not write header",
    "Error sending frames to consumers",
    // ffmpeg 6.1's words for the same.
    "Error while filtering",
    "Error while processing the decoded data",
    "Error marking filters as finished",
    "Task finished with error code",
    "Terminating thread with return code",
    "Conversion failed",
    "Error while opening encoder",
    "Error opening output file",
    "Error initializing output stream",
    "Could not open encoder before EOF",
    "Exiting with exit code",
];

/// The longest reason passed on.
const REASON_MAX: usize = 300;

/// Why ffmpeg failed, from its stderr (at `-loglevel error`): the last line
/// that is not one of the follow-ups, without its `[muxer @ 0x…]` prefix.
/// The last line alone is a follow-up ("Nothing was written into output
/// file") when a muxer refuses a codec.
pub fn failure_reason(stderr: &str) -> Option<String> {
    let reason = stderr
        .lines()
        .map(|line| {
            let line = line.trim();
            match line.strip_prefix('[').and_then(|rest| rest.split_once("] ")) {
                Some((_, said)) => said.trim(),
                None => line,
            }
        })
        .rfind(|line| !line.is_empty() && !FOLLOW_UPS.iter().any(|follow_up| line.contains(follow_up)))?;
    Some(reason.chars().take(REASON_MAX).collect())
}

/// The advanced mode's choices, for the dialog.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AdvancedCapabilities {
    pub containers: Vec<ContainerOption>,
    pub encoders: Vec<EncoderOption>,
    pub limits: AdvancedLimits,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
pub struct ContainerOption {
    pub id: String,
    pub label: String,
    pub video: bool,
    pub audio: bool,
    pub subtitle: bool,
    pub still: bool,
    /// The video encoder it is always written with.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_encoder: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "lowercase")]
pub enum EncoderKind {
    Video,
    Audio,
    Subtitle,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct EncoderOption {
    pub name: String,
    pub kind: EncoderKind,
    pub description: String,
    pub hardware: bool,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AdvancedLimits {
    pub min_dimension: u32,
    pub max_dimension: u32,
    pub max_fps: f64,
    pub max_crf: u8,
    pub max_video_bitrate_kbps: u32,
    pub min_audio_bitrate_kbps: u32,
    pub max_audio_bitrate_kbps: u32,
    pub max_channels: u8,
    pub sample_rates: Vec<u32>,
    pub max_excluded_streams: u32,
}

impl AdvancedCapabilities {
    pub fn from(capabilities: &FfmpegCapabilities) -> Self {
        Self {
            containers: capabilities
                .containers
                .iter()
                .map(|spec| ContainerOption {
                    id: spec.id.to_string(),
                    label: spec.label.to_string(),
                    video: spec.video,
                    audio: spec.audio,
                    subtitle: spec.subtitle,
                    still: spec.still,
                    video_encoder: spec.video_encoder.map(str::to_string),
                })
                .collect(),
            encoders: capabilities
                .encoders
                .iter()
                .map(|encoder| EncoderOption {
                    name: encoder.name.clone(),
                    kind: match encoder.kind {
                        StreamKind::Video => EncoderKind::Video,
                        StreamKind::Audio => EncoderKind::Audio,
                        StreamKind::Subtitle => EncoderKind::Subtitle,
                    },
                    description: encoder.description.clone(),
                    hardware: encoder.hardware.is_some(),
                })
                .collect(),
            limits: AdvancedLimits {
                min_dimension: MIN_DIMENSION,
                max_dimension: MAX_DIMENSION,
                max_fps: MAX_FPS,
                max_crf: MAX_CRF,
                max_video_bitrate_kbps: MAX_VIDEO_BITRATE_KBPS,
                min_audio_bitrate_kbps: MIN_AUDIO_BITRATE_KBPS,
                max_audio_bitrate_kbps: MAX_AUDIO_BITRATE_KBPS,
                max_channels: MAX_CHANNELS,
                sample_rates: SAMPLE_RATES.to_vec(),
                max_excluded_streams: MAX_EXCLUDED_STREAMS as u32,
            },
        }
    }
}

/// What the advanced mode offers on this server: `None` until start-up has
/// asked ffmpeg, or when it writes nothing (no ffmpeg).
pub fn capabilities() -> Option<AdvancedCapabilities> {
    crate::common::ffmpeg_capabilities::snapshot()
        .filter(|answer| !answer.containers.is_empty())
        .map(AdvancedCapabilities::from)
}

/// The plan for `request` on a source of `media_type`, checked against this
/// server's ffmpeg and then by ffmpeg itself.
pub async fn plan_checked(
    request: &AdvancedConversion,
    media_type: &str,
    answers: &CombinationAnswers,
) -> Result<AdvancedPlan, String> {
    let capabilities = crate::common::ffmpeg_capabilities::snapshot()
        .ok_or_else(|| "the advanced conversion is not ready yet; try again in a moment".to_string())?;
    let plan = request.plan(media_type, capabilities)?;
    plan.check_combination(answers).await?;
    Ok(plan)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MUXERS: &str = " --\n  E matroska        Matroska\n  E mp4             MP4\n  E webm            WebM\n  E mp3             MP3\n  E image2pipe      piped\n  E srt             SubRip\n";
    const ENCODERS: &str = " ------\n V....D libx264              H.264\n V....D h264_vaapi           VAAPI H.264\n V....D png                  PNG\n V....D mjpeg                MJPEG\n A....D aac                  AAC\n A....D libmp3lame           MP3\n S..... srt                  SubRip\n S..... mov_text             3GPP Timed Text\n";

    fn ours() -> FfmpegCapabilities {
        FfmpegCapabilities::from_listings(MUXERS, ENCODERS, None)
    }

    fn request(container: &str) -> AdvancedConversion {
        AdvancedConversion { container: container.to_string(), ..Default::default() }
    }

    fn encode(encoder: &str) -> StreamPlan {
        StreamPlan::Encode { encoder: encoder.to_string() }
    }

    fn args(plan: &AdvancedPlan) -> String {
        plan.output_args().join(" ")
    }

    /// Names are looked up, never passed on: a container or an encoder this
    /// ffmpeg does not offer (or a string made to look like options) is
    /// refused, and so is an encoder of the wrong kind.
    #[test]
    fn only_offered_names_reach_ffmpeg() {
        let capabilities = ours();
        assert!(request("mkv -y /etc/x").check(&capabilities).is_err());
        assert!(request("hls").check(&capabilities).is_err(), "not a container of the table");
        assert!(request("ogg").check(&capabilities).is_err(), "not in this ffmpeg");
        let wrong = AdvancedConversion { video: encode("libx264 -f null"), ..request("mkv") };
        assert!(wrong.check(&capabilities).is_err());
        let kind = AdvancedConversion { video: encode("aac"), ..request("mkv") };
        assert_eq!(kind.check(&capabilities).unwrap_err(), "aac is not a video encoder");
        assert!(AdvancedConversion { video: encode("h264_vaapi"), ..request("mkv") }.check(&capabilities).is_err(), "no VAAPI found");
    }

    #[test]
    fn the_numbers_are_in_their_ranges() {
        let capabilities = ours();
        let with = |change: fn(&mut AdvancedConversion)| {
            let mut request = request("mkv");
            change(&mut request);
            request.check(&capabilities)
        };
        assert!(with(|r| r.crf = Some(64)).is_err());
        assert!(with(|r| r.width = Some(8)).is_err());
        assert!(with(|r| r.height = Some(9000)).is_err());
        assert!(with(|r| r.fps = Some(f64::NAN)).is_err());
        assert!(with(|r| r.fps = Some(0.5)).is_err());
        assert!(with(|r| r.sample_rate = Some(12345)).is_err());
        assert!(with(|r| r.channels = Some(0)).is_err());
        assert!(with(|r| r.audio_bitrate_kbps = Some(4)).is_err());
        assert!(with(|r| {
            r.crf = Some(20);
            r.video_bitrate_kbps = Some(2000)
        })
        .is_err());
        assert!(with(|r| r.exclude_streams = (0..65).collect()).is_err());
        assert!(with(|r| r.exclude_streams = vec![5000]).is_err());
        assert!(with(|r| r.start_seconds = Some(-1.0)).is_err());
        assert!(with(|r| {
            r.start_seconds = Some(10.0);
            r.end_seconds = Some(5.0)
        })
        .is_err());
        assert!(with(|r| {
            r.crf = Some(23);
            r.width = Some(1280);
            r.fps = Some(29.97);
            r.sample_rate = Some(48000);
            r.channels = Some(2);
            r.start_seconds = Some(1.5);
            r.end_seconds = Some(9.0)
        })
        .is_ok());
    }

    /// What a container cannot hold is dropped when kept by default and
    /// refused when asked for; a source's missing kinds likewise.
    #[test]
    fn the_streams_follow_the_container_and_the_source() {
        let capabilities = ours();
        let mp3 = request("mp3").plan("video", &capabilities).unwrap();
        assert_eq!(args(&mp3), "-vn -sn -dn");
        assert!(AdvancedConversion { video: encode("libx264"), ..request("mp3") }.plan("video", &capabilities).is_err());
        assert!(AdvancedConversion { audio: encode("aac"), ..request("mkv") }.plan("image", &capabilities).is_err());
        let picture = request("mkv").plan("image", &capabilities).unwrap();
        assert_eq!(args(&picture), "-an -sn -dn");
        let nothing = AdvancedConversion { audio: StreamPlan::Drop, ..request("mp3") };
        assert!(nothing.plan("audio", &capabilities).is_err());
        let copied = AdvancedConversion { video: StreamPlan::Copy, crf: Some(20), ..request("mkv") };
        assert_eq!(copied.plan("video", &capabilities).unwrap_err(), "the video settings need the video encoded");
    }

    /// A still is written with the encoder its container is named by, one
    /// frame of it.
    #[test]
    fn a_still_is_one_frame_of_its_encoder() {
        let capabilities = ours();
        let png = request("png").plan("video", &capabilities).unwrap();
        assert_eq!(png.format_args(), ["-f", "image2pipe"]);
        assert_eq!(args(&png), "-an -sn -dn -c:v png -frames:v 1");
        assert!(AdvancedConversion { video: encode("mjpeg"), ..request("png") }.plan("video", &capabilities).is_err());
        assert!(AdvancedConversion { video: StreamPlan::Copy, ..request("png") }.plan("video", &capabilities).is_err());
        assert_eq!(png.extension(), "png");
    }

    #[test]
    fn the_arguments_are_built_from_the_checked_values() {
        let capabilities = ours();
        let full = AdvancedConversion {
            video: encode("libx264"),
            audio: encode("aac"),
            subtitle: StreamPlan::Copy,
            crf: Some(23),
            width: Some(1280),
            fps: Some(29.970),
            audio_bitrate_kbps: Some(192),
            sample_rate: Some(48000),
            channels: Some(2),
            all_tracks: true,
            exclude_streams: vec![3, 1, 3],
            drop_metadata: true,
            start_seconds: Some(1.5),
            end_seconds: Some(10.0),
            ..request("mkv")
        }
        .plan("video", &capabilities)
        .unwrap();
        assert_eq!(full.input_args(), vec!["-ss", "1.5"]);
        assert_eq!(
            args(&full),
            "-map 0:v? -map 0:a? -map 0:s? -map -0:1 -map -0:3 -c:v libx264 -c:a aac -c:s copy -crf 23 \
             -vf scale=1280:-2 -r 29.97 -b:a 192k -ar 48000 -ac 2 -map_metadata -1 -map_chapters -1 -t 8.5"
        );
        let vaapi = FfmpegCapabilities::from_listings(MUXERS, ENCODERS, Some(FfmpegHwAccel::Vaapi("/dev/dri/renderD128")));
        let hardware = AdvancedConversion { video: encode("h264_vaapi"), ..request("mp4") }.plan("video", &vaapi).unwrap();
        assert_eq!(hardware.hardware(), Some(FfmpegHwAccel::Vaapi("/dev/dri/renderD128")));
        assert_eq!(hardware.input_args(), vec!["-vaapi_device", "/dev/dri/renderD128"]);
        assert!(args(&hardware).contains("-vf format=nv12,hwupload"));
    }

    #[test]
    fn the_reason_is_the_line_before_the_follow_ups() {
        let stderr = "[mp4 @ 0x64644c2e6e40] Could not find tag for codec subrip in stream #2, codec not currently supported in container\n\
            [out#0/mp4 @ 0x64644c2c73c0] Could not write header (incorrect codec parameters ?): Invalid argument\n\
            [vf#0:0 @ 0x64644c30abc0] Error sending frames to consumers: Invalid argument\n\
            [vf#0:0 @ 0x64644c30abc0] Task finished with error code: -22 (Invalid argument)\n\
            [vf#0:0 @ 0x64644c30abc0] Terminating thread with return code -22 (Invalid argument)\n\
            [out#0/mp4 @ 0x64644c2c73c0] Nothing was written into output file, because at least one of its streams received no packets.\n";
        assert_eq!(
            failure_reason(stderr).as_deref(),
            Some("Could not find tag for codec subrip in stream #2, codec not currently supported in container")
        );
        assert_eq!(failure_reason("plain line\n").as_deref(), Some("plain line"));
        assert_eq!(failure_reason("\n\n"), None);
        assert_eq!(failure_reason(&"x".repeat(1000)).map(|reason| reason.len()), Some(REASON_MAX));
    }

    /// The installed ffmpeg's answers: mp4 takes mov_text and not SubRip,
    /// WebM takes no H.264; and the answer is kept.
    #[tokio::test]
    async fn ffmpeg_is_asked_whether_the_combination_works() {
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let listing = |flag: &str| {
            let output = std::process::Command::new("ffmpeg").args(["-hide_banner", flag]).output().unwrap();
            String::from_utf8_lossy(&output.stdout).into_owned()
        };
        let capabilities = FfmpegCapabilities::from_listings(&listing("-muxers"), &listing("-encoders"), None);
        let plan = |request: AdvancedConversion| request.plan("video", &capabilities).unwrap();
        let answers = CombinationAnswers::default();
        let good = plan(AdvancedConversion { video: encode("libx264"), audio: encode("aac"), subtitle: encode("mov_text"), ..request("mp4") });
        assert_eq!(good.check_combination(&answers).await, Ok(()));
        let subrip = plan(AdvancedConversion { video: encode("libx264"), subtitle: encode("srt"), ..request("mp4") });
        let reason = subrip.check_combination(&answers).await.unwrap_err();
        assert!(reason.contains("not currently supported in container"), "{reason}");
        assert_eq!(answers.0.lock().len(), 2);
        assert_eq!(subrip.check_combination(&answers).await.unwrap_err(), reason, "kept");
        assert_eq!(answers.0.lock().len(), 2, "not asked again");
        let webm = plan(AdvancedConversion { video: encode("libx264"), ..request("webm") });
        assert!(webm.check_combination(&answers).await.unwrap_err().contains("VP8"));
        let copy_only = plan(AdvancedConversion { video: StreamPlan::Copy, audio: StreamPlan::Copy, ..request("mkv") });
        assert_eq!(copy_only.check_combination(&answers).await, Ok(()), "nothing to ask");
    }
}
