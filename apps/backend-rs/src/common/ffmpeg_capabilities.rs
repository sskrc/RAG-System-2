//! What this machine's ffmpeg can write: the containers of
//! `common::ffmpeg_containers` its build has, and its encoders, asked once
//! at start-up (ffmpeg-advanced-conversion-mode-2026-10-23.md). A request reads
//! the answer and never runs ffmpeg to list them.
//!
//! Left out of the encoders: the experimental ones (ffmpeg refuses them
//! without `-strict`, and each has a stable one beside it), the hardware ones
//! but those of the accelerator the probe found working (`common::hwaccel`),
//! and the ones that make no file (`wrapped_avframe`).

use std::sync::OnceLock;

use super::ffmpeg_containers::{self, ContainerSpec};
use super::hwaccel::FfmpegHwAccel;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StreamKind {
    Video,
    Audio,
    Subtitle,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Encoder {
    pub name: String,
    pub kind: StreamKind,
    /// ffmpeg's own words for it.
    pub description: String,
    /// The accelerator it needs, when it is a hardware one.
    pub hardware: Option<FfmpegHwAccel>,
}

/// The answer: empty when ffmpeg is not there or did not answer.
#[derive(Debug, Clone, Default)]
pub struct FfmpegCapabilities {
    pub containers: Vec<&'static ContainerSpec>,
    pub encoders: Vec<Encoder>,
}

/// Whether an accelerator is the one a hardware encoder needs.
type NeedsAccel = fn(&FfmpegHwAccel) -> bool;

/// The suffixes of hardware encoders, and the accelerator each needs (`None`:
/// one this app never sets up).
const HARDWARE_SUFFIXES: &[(&str, Option<NeedsAccel>)] = &[
    ("_nvenc", Some(|accel| matches!(accel, FfmpegHwAccel::Cuda))),
    ("_vaapi", Some(|accel| matches!(accel, FfmpegHwAccel::Vaapi(_)))),
    ("_amf", None),
    ("_d3d12va", None),
    ("_mediacodec", None),
    ("_mf", None),
    ("_oh", None),
    ("_omx", None),
    ("_qsv", None),
    ("_rkmpp", None),
    ("_v4l2m2m", None),
    ("_videotoolbox", None),
    ("_vulkan", None),
];

/// Encoders that write no stream a file keeps.
const NOT_FOR_FILES: &[&str] = &["wrapped_avframe"];

impl FfmpegCapabilities {
    /// The answer from a `-muxers` and an `-encoders` listing, with `accel`
    /// the accelerator the probe found working.
    pub fn from_listings(muxers: &str, encoders: &str, accel: Option<FfmpegHwAccel>) -> Self {
        let muxers = ffmpeg_containers::listed_muxers(muxers);
        let encoders: Vec<Encoder> = listed_encoders(encoders)
            .into_iter()
            .filter_map(|(flags, name, description)| {
                let kind = match flags.chars().next()? {
                    'V' => StreamKind::Video,
                    'A' => StreamKind::Audio,
                    'S' => StreamKind::Subtitle,
                    _ => return None,
                };
                // `X`: experimental.
                if flags.chars().nth(3) == Some('X') || NOT_FOR_FILES.contains(&name) {
                    return None;
                }
                let hardware = match HARDWARE_SUFFIXES.iter().find(|(suffix, _)| name.ends_with(suffix)) {
                    None => None,
                    Some((_, Some(needs))) => match accel {
                        Some(accel) if needs(&accel) => Some(accel),
                        _ => return None,
                    },
                    Some((_, None)) => return None,
                };
                Some(Encoder { name: name.to_string(), kind, description: description.to_string(), hardware })
            })
            .collect();
        let containers = ffmpeg_containers::CONTAINERS
            .iter()
            .filter(|spec| muxers.contains(&spec.muxer))
            .filter(|spec| spec.video_encoder.is_none_or(|needed| encoders.iter().any(|encoder| encoder.name == needed)))
            .collect();
        Self { containers, encoders }
    }

    pub fn container(&self, id: &str) -> Option<&'static ContainerSpec> {
        self.containers.iter().copied().find(|spec| spec.id == id)
    }

    pub fn encoder(&self, name: &str) -> Option<&Encoder> {
        self.encoders.iter().find(|encoder| encoder.name == name)
    }
}

/// `(flags, name, description)` of each line of an `ffmpeg -encoders`
/// listing, after its legend (` V..... = Video` comes before the ` ------`
/// rule).
fn listed_encoders(listing: &str) -> Vec<(&str, &str, &str)> {
    listing
        .lines()
        .skip_while(|line| !line.trim_start().starts_with("--"))
        .skip(1)
        .filter_map(|line| {
            let line = line.trim_start();
            let (flags, rest) = line.split_once(char::is_whitespace)?;
            let rest = rest.trim_start();
            let (name, description) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
            (flags.len() == 6).then_some((flags, name, description.trim()))
        })
        .collect()
}

static SNAPSHOT: OnceLock<FfmpegCapabilities> = OnceLock::new();

/// How long one listing may take.
const LISTING_LIMIT: std::time::Duration = std::time::Duration::from_secs(30);

fn listing(flag: &str) -> String {
    let mut command = crate::common::ffmpeg::ffmpeg();
    command.args(["-hide_banner", flag]);
    match command.run_blocking(LISTING_LIMIT) {
        Ok(output) if output.status.success() => String::from_utf8_lossy(&output.stdout).into_owned(),
        _ => String::new(),
    }
}

/// Ask ffmpeg, once per process (start-up calls it, off the runtime). Blocks
/// on the hardware probe too.
pub fn warm() -> &'static FfmpegCapabilities {
    SNAPSHOT.get_or_init(|| {
        let answer =
            FfmpegCapabilities::from_listings(&listing("-muxers"), &listing("-encoders"), super::hwaccel::ffmpeg_hwaccel());
        tracing::info!(containers = answer.containers.len(), encoders = answer.encoders.len(), "ffmpeg's outputs");
        answer
    })
}

/// The answer, once start-up has it.
pub fn snapshot() -> Option<&'static FfmpegCapabilities> {
    SNAPSHOT.get()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ENCODERS: &str = "Encoders:\n V..... = Video\n A..... = Audio\n S..... = Subtitle\n ------\n \
        V....D libx264              libx264 H.264 / AVC\n \
        V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)\n \
        V....D h264_vaapi           H.264/AVC (VAAPI) (codec h264)\n \
        V....D h264_qsv             H.264 (Intel Quick Sync Video acceleration) (codec h264)\n \
        V....D png                  PNG (Portable Network Graphics) image\n \
        V..... wrapped_avframe      AVFrame to AVPacket passthrough\n \
        A....D aac                  AAC (Advanced Audio Coding)\n \
        A..X.D opus                 Opus\n \
        S..... srt                  SubRip subtitle\n";
    const MUXERS: &str = " --\n  E mp4             MP4\n  E image2pipe      piped image2 sequence\n  E hls             HLS\n  E srt             SubRip\n";

    fn names(answer: &FfmpegCapabilities) -> Vec<&str> {
        answer.encoders.iter().map(|encoder| encoder.name.as_str()).collect()
    }

    #[test]
    fn experimental_and_unusable_encoders_are_left_out() {
        let answer = FfmpegCapabilities::from_listings(MUXERS, ENCODERS, None);
        assert_eq!(names(&answer), vec!["libx264", "png", "aac", "srt"]);
        assert_eq!(answer.encoder("srt").map(|encoder| encoder.kind), Some(StreamKind::Subtitle));
        assert_eq!(answer.encoder("libx264").map(|encoder| encoder.description.as_str()), Some("libx264 H.264 / AVC"));
    }

    /// A hardware encoder is offered with the accelerator the probe found,
    /// and no other.
    #[test]
    fn hardware_encoders_follow_the_probe() {
        let cuda = FfmpegCapabilities::from_listings(MUXERS, ENCODERS, Some(FfmpegHwAccel::Cuda));
        assert!(names(&cuda).contains(&"h264_nvenc") && !names(&cuda).contains(&"h264_vaapi"));
        assert_eq!(cuda.encoder("h264_nvenc").and_then(|encoder| encoder.hardware), Some(FfmpegHwAccel::Cuda));
        let vaapi = FfmpegCapabilities::from_listings(MUXERS, ENCODERS, Some(FfmpegHwAccel::Vaapi("/dev/dri/renderD128")));
        assert!(names(&vaapi).contains(&"h264_vaapi") && !names(&vaapi).contains(&"h264_nvenc"));
        assert!(!names(&vaapi).contains(&"h264_qsv"));
    }

    /// Only the table's containers whose muxer (and named encoder) this
    /// ffmpeg has; hls is never one.
    #[test]
    fn the_containers_are_the_tables_this_ffmpeg_has() {
        let answer = FfmpegCapabilities::from_listings(MUXERS, ENCODERS, None);
        let ids: Vec<&str> = answer.containers.iter().map(|spec| spec.id).collect();
        assert_eq!(ids, vec!["mp4", "png", "srt"]);
        assert!(answer.container("jpg").is_none(), "no mjpeg encoder in this listing");
    }

    #[test]
    fn no_ffmpeg_is_an_empty_answer() {
        let answer = FfmpegCapabilities::from_listings("", "", Some(FfmpegHwAccel::Cuda));
        assert!(answer.containers.is_empty() && answer.encoders.is_empty());
    }

    /// The installed ffmpeg's answer has the common containers and encoders.
    #[test]
    fn the_installed_ffmpeg_is_read() {
        if !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("no ffmpeg");
            return;
        }
        let answer = FfmpegCapabilities::from_listings(&listing("-muxers"), &listing("-encoders"), None);
        for id in ["mp4", "mkv", "webm", "mp3", "wav", "flac", "png", "srt"] {
            assert!(answer.container(id).is_some(), "{id}");
        }
        for name in ["libx264", "aac", "libopus", "flac", "png", "srt"] {
            assert!(answer.encoder(name).is_some(), "{name}");
        }
        assert!(answer.encoder("vorbis").is_none(), "experimental");
    }
}
